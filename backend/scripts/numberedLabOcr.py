"""Transcribe one ruled, numbered lab form. All OCR runs on the report server."""
import contextlib
import json
import re
import sys

import cv2
import numpy as np


def runs(mask, gap=0):
    groups = []
    for index in np.flatnonzero(mask):
        index = int(index)
        if groups and index - groups[-1][1] <= gap + 1:
            groups[-1][1] = index
        else:
            groups.append([index, index])
    return groups


def printed_flag(ink):
    ys, xs = np.nonzero(ink)
    if len(ys) == 0:
        return ''
    h, w = np.ptp(ys) + 1, np.ptp(xs) + 1
    if h < 6 or w > .8 * h:
        return '?'
    widths = ink[min(ys):max(ys)+1].sum(axis=1)
    half = len(widths) // 2
    upper, lower = max(widths[:half]), max(widths[-half:])
    if upper >= lower + 2:
        return '↑'
    if lower >= upper + 2:
        return '↓'
    return '?'


def read_page(image):
    height, width = image.shape[:2]
    ink = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) < 145
    rules = runs(ink.sum(axis=1) > width * .48, 2)
    # Avoid the cost of loading the OCR model for ordinary narrative pages.
    pairs = [(i, a, b) for i, (a, b) in enumerate(zip(rules, rules[1:]))
             if height * .009 < b[0] - a[1] < height * .033 and a[0] < height * .45]
    if not pairs:
        return None
    from rapidocr import RapidOCR
    engine = RapidOCR()
    for i, a, b in pairs:
        if i + 2 >= len(rules):
            continue
        top, bottom = a[1] + 1, rules[i + 2][0]
        result = engine(image[top:bottom])
        if result.boxes is None:
            continue
        cells = []
        for box, text, score in zip(result.boxes, result.txts, result.scores):
            left, y = box.min(axis=0)
            right, end = box.max(axis=0)
            cells.append((float(left), float((y + end) / 2) + top, text.strip(), float(score), float(right)))
        headers = {t: x for x, y, t, _, _ in cells if y < b[0]}
        labels = ['检验项目', '结果', '提示', '参考范围', '单位', '检测仪器', '检测方法']
        if not all(t in headers for t in labels):
            continue
        cols = [headers[t] for t in labels]
        if sorted(cols) != cols:
            continue
        # Require a standalone laboratory form. Mixed narrative pages use the
        # existing whole-page parser so other sections cannot be discarded.
        heading = engine(image[:top])
        title = ''.join(heading.txts or ()).replace(' ', '')
        if '检验报告单' not in title:
            continue
        y0 = b[1] + 1
        body = ink[y0:bottom, :int(cols[5] - width * .02)]
        bands = [(y0 + lo, y0 + hi) for lo, hi in runs(body.sum(axis=1) >= 3, max(1, round(height / 1000)))
                 if hi - lo >= height * .003]
        if not 1 <= len(bands) <= 100:
            continue
        items, missing = [], []
        for number, (lo, hi) in enumerate(bands, 1):
            row = sorted((x,t,s) for x,y,t,s,_ in cells if lo-2 <= y <= hi+2)
            fields = [[] for _ in cols]
            for x,t,s in row:
                col = max([0] + [k for k in range(1,len(cols)) if x >= cols[k] - width * .025])
                fields[col].append((t,s))
            name, value, flag, ref, unit = [''.join(t for t,_ in field).replace(' ','') for field in fields[:5]]
            match = re.fullmatch(r'(\d+)[△Δ▲*＊]*(.+)', name)
            if (not match or int(match[1]) != number or not re.search(r'[A-Za-z\u4e00-\u9fff]', match[2])
                    or not re.fullmatch(r'[<>≤≥]?[+-]?\d+(?:\.\d+)?',value)
                    or any(s < .85 for k in (0,1,3,4) for _,s in fields[k])):
                missing.append(number)
                continue
            marker = printed_flag(ink[lo:hi+1, int(cols[2]-width*.008):int(cols[3]-width*.025)])
            # On these scans the text recognizer frequently reads a down arrow
            # as an up arrow. Read the arrowhead from the printed pixels.
            flag = marker or ('?' if flag else '')
            items.append(dict(name=match[2], value=value, unit=unit, referenceRange=ref,
                              sourceRowOrder=number, itemType='lab', status='abnormal' if flag in ('↑','↓') else 'unknown',
                              reviewIssues=(['请对照原件核对异常提示'] if flag == '?' else ['原件提示 '+flag]) if flag else []))
        institution = next((m for t in heading.txts or () if
                            (m := re.fullmatch(r'([\u4e00-\u9fff]{3,30}医院)检验报告单',t.replace(' ','')))), None)
        return dict(items=items,missing=missing,rowCount=len(bands),
                    institution=institution[1] if institution else '')
    return None


if __name__ == '__main__':
    image = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(),np.uint8),cv2.IMREAD_COLOR)
    if image is None or image.shape[0]*image.shape[1] > 18000000:
        raise ValueError('invalid image size')
    with contextlib.redirect_stdout(sys.stderr):
        page = read_page(image)
    print(json.dumps(page,ensure_ascii=False))

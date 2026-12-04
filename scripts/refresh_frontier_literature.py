"""Refresh the public staff literature index. Run from the server timer."""
from datetime import date, datetime, timedelta, timezone
from html import unescape
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.parse import urlencode
from urllib.request import Request, urlopen

STAFF = Path(__file__).resolve().parents[1] / 'staff'
NAME = 'frontier-literature.json'
TOPICS = {
    '乙肝治疗': '(TITLE:"chronic hepatitis B" OR TITLE:"chronic HBV") AND (TITLE_ABS:bepirovirsen OR TITLE_ABS:pradefovir OR TITLE_ABS:xalnesiran OR TITLE_ABS:imdusiran OR TITLE:"functional cure" OR TITLE:"phase 2" OR TITLE:"phase 3")',
    '降尿酸药物': '(TITLE:gout OR TITLE:hyperuricemia OR TITLE:hyperuricaemia) AND (TITLE_ABS:URAT1 OR TITLE_ABS:uricosuric OR TITLE_ABS:"urate lowering" OR TITLE_ABS:"urate-lowering" OR TITLE_ABS:dotinurad OR TITLE_ABS:ruzinurad OR TITLE_ABS:tigulixostat OR TITLE_ABS:pegloticase)',
}


def fetch_topic(topic, today):
    since = today - timedelta(days=730)
    criteria = f'({TOPICS[topic]}) AND SRC:MED AND (PUB_TYPE:"clinical trial" OR PUB_TYPE:"randomized controlled trial" OR TITLE:randomized OR TITLE:randomised) AND FIRST_PDATE:[{since} TO {today}]'
    params = urlencode(dict(query=criteria, sort='P_PDATE_D desc', format='json', pageSize=20))
    request = Request('https://www.ebi.ac.uk/europepmc/webservices/rest/search?' + params,
                      headers={'User-Agent': 'JiayiCare-Staff-Literature/1.0'})
    with urlopen(request, timeout=30) as response:
        payload = json.load(response)
    records = {}
    for row in payload['resultList']['result']:
        pmid = row.get('pmid', '')
        published = row.get('firstPublicationDate', '')
        title = unescape(re.sub('<[^>]+>', '', row.get('title', ''))).strip()
        if not pmid.isdigit() or not title or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', published):
            continue
        url = f'https://pubmed.ncbi.nlm.nih.gov/{pmid}/'
        records[url] = dict(topic=topic, category='治疗进展', title=title, date=published,
                            source=row.get('journalTitle') or 'PubMed', summary='', url=url)
    if payload['hitCount'] and not records:
        raise ValueError('No usable publication metadata')
    return sorted(records.values(), key=lambda row: row['date'], reverse=True)[:12]


def publish(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', encoding='utf-8', delete=False) as stream:
        json.dump(payload, stream, ensure_ascii=False)
    os.chmod(stream.name, 0o644)
    os.replace(stream.name, path)


def main():
    cache = STAFF / 'public' / NAME
    topics = json.loads(cache.read_text(encoding='utf-8')) if cache.exists() else {}
    now = datetime.now(timezone.utc)
    failed = []
    for topic in TOPICS:
        try:
            items = fetch_topic(topic, now.date())
            topics[topic] = dict(checkedAt=now.isoformat(), items=items)
            print(topic, len(items))
        except Exception as exc:
            failed.append(topic)
            print(topic, str(exc), file=sys.stderr)
    if topics:
        publish(cache, topics)
        if (STAFF / 'dist').is_dir():
            publish(STAFF / 'dist' / NAME, topics)
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main())

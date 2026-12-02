"""Synthetic full-page tests with an independent ink row and OCR row stream."""
import contextlib
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import patch
import numpy as np

spec = importlib.util.spec_from_file_location('parser', pathlib.Path(__file__).resolve().parents[1] / 'scripts/numberedLabOcr.py')
parser = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parser)


class NumberedLabTest(unittest.TestCase):
    def read(self, ids, title='检验报告单'):
        img = np.full((1000, 800, 3), 255, dtype=np.uint8)
        img[[130, 150, 850], 20:780] = 0
        labels = ['检验项目','结果','提示','参考范围','单位','检测仪器','检测方法']
        entries = [(x,8,label) for x,label in zip([60,260,320,396,480,560,680],labels)]
        for i, n in enumerate(ids):
            y = 172 + i*18
            img[y:y+9,60:95] = 0
            for x,txt in [(55,str(n)+'试验项目'),(260,'1.05'),(395,'0.5~1.5'),(480,'g/L')]:
                entries.append((x,y-131,txt))
        result = types.SimpleNamespace(boxes=np.array([[[x,y],[x+14,y],[x+14,y+6],[x,y+6]] for x,y,_ in entries]),
                                       txts=[v for _,_,v in entries],scores=[1]*len(entries))
        calls = iter([result,types.SimpleNamespace(txts=[title])])
        with patch.dict(sys.modules,{'rapidocr':types.SimpleNamespace(RapidOCR=lambda:lambda _:next(calls))}):
            return parser.read_page(img)

    def test_complete(self):
        result = self.read([1,2,3])
        self.assertEqual([x['sourceRowOrder'] for x in result['items']], [1,2,3])
        self.assertEqual(result['missing'], [])
        self.assertEqual(result['items'][0]['referenceRange'], '0.5~1.5')

    def test_duplicate_does_not_fill_other_row(self):
        result = self.read([1,1,3])
        self.assertEqual(result['missing'], [2])
        self.assertEqual([x['sourceRowOrder'] for x in result['items']], [1,3])

    def test_mixed_page(self):
        self.assertIsNone(self.read([1,2],title='检查综述'))

    def test_arrows(self):
        mark = np.zeros((16,7), bool)
        mark[:,3] = True
        mark[2,2:5] = True
        mark[3,1:6] = True
        self.assertEqual(parser.printed_flag(mark),'↑')
        self.assertEqual(parser.printed_flag(mark[::-1]),'↓')
        self.assertEqual(parser.printed_flag(mark & False),'')


if __name__ == '__main__':
    unittest.main()

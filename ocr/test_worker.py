"""Tests for the OCR worker's reading (no OBS, no server). Run: npm run test:ocr"""
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cv2  # noqa: E402

import fixtures  # noqa: E402
import worker  # noqa: E402
import json  # noqa: E402
import table_ocr  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TABLE_FRAME = os.path.join(ROOT, "test", "fixtures", "table-frame.jpg")  # from the sample video, 0:35
FIELDS = ["pos", "played", "w", "d", "l", "gf", "ga", "gd", "pts"]


def score_of(text):
    m = re.match(r"^\s*(\d{1,2})\s*[-:]\s*(\d{1,2})\s*$", text)
    return (int(m.group(1)), int(m.group(2))) if m else None


class ReadFrameTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cal = fixtures.calibration()
        cls.tpl = worker.decode_image(cls.cal["anchor"])

    def test_reads_score_and_clock(self):
        for home, away, clock in [(0, 0, "00:12"), (1, 0, "23:10"), (2, 1, "67:45"), (3, 3, "90:00"), (1, 2, "45+2")]:
            r = worker.read_frame(fixtures.match_frame(home, away, clock), self.cal, self.tpl)
            self.assertEqual(score_of(r["fields"]["score"]["text"]), (home, away), r)
            self.assertGreater(r["fields"]["score"]["conf"], 0.4)  # config.ocr.minConfidence
            self.assertEqual(r["fields"]["clock"]["text"].replace(" ", ""), clock, r)
            self.assertGreater(r["anchor"], 0.9)

    def test_anchor_rejects_other_screens(self):
        r = worker.read_frame(fixtures.menu_frame(), self.cal, self.tpl)
        self.assertLess(r["anchor"], 0.6, r)

    def test_works_at_another_capture_size(self):
        small = fixtures.match_frame(2, 0, "55:01", size=(1280, 720))
        r = worker.read_frame(small, self.cal, self.tpl)
        self.assertEqual(score_of(r["fields"]["score"]["text"]), (2, 0), r)
        self.assertGreater(r["anchor"], 0.8, r)

    def test_jpeg_round_trip(self):
        img = fixtures.match_frame(1, 1, "12:00")
        back = worker.decode_image(worker.encode_jpeg(img))
        self.assertEqual(back.shape, img.shape)

    def test_file_capture_replays_in_order(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            fixtures.write_match(d)
            cap = worker.FileCapture(d)
            first = cap.grab()
            self.assertEqual(first.shape[:2], (fixtures.H, fixtures.W))
            for _ in range(len(fixtures.SCRIPT) + 3):
                cap.grab()  # stays on the last frame instead of failing

    def test_boxes_outside_frame_are_skipped(self):
        cal = {"regions": {"score": {"x": 0.99, "y": 0.99, "w": 0.0001, "h": 0.0001}}}
        r = worker.read_frame(fixtures.match_frame(0, 0, "00:00"), cal)
        self.assertEqual(r["fields"]["score"]["text"], "")



class TableReadTest(unittest.TestCase):
    """The local table reader on FM's real league table (ground truth: data/stream-data.json,
    read from the same video by Claude and checked)."""

    @classmethod
    def setUpClass(cls):
        cls.frame = cv2.imread(TABLE_FRAME)
        with open(os.path.join(ROOT, "data", "stream-data.json"), encoding="utf-8") as f:
            cls.truth = json.load(f)["table"]

    def score(self, rows, offset=0):
        good = sum(1 for i, r in enumerate(rows) for k in FIELDS if r.get(k) == self.truth[i + offset][k])
        return good, len(rows) * len(FIELDS)

    def test_full_table_with_header(self):
        r = table_ocr.read_table(self.frame[195:822, 40:1500])
        self.assertTrue(r["header"])
        self.assertEqual(len(r["rows"]), 22)
        good, total = self.score(r["rows"])
        self.assertGreaterEqual(good, total - 2, r["rows"])  # 198/198 when measured
        self.assertIn("Andorra", r["rows"][9]["team"])

    def test_without_header_and_at_720p(self):
        r = table_ocr.read_table(self.frame[212:822, 40:1500])  # header cut off
        self.assertFalse(r["header"])
        self.assertEqual(len(r["rows"]), 22)
        good, total = self.score(r["rows"])
        self.assertGreaterEqual(good, total - 4)
        small = cv2.resize(self.frame, (1280, 720), interpolation=cv2.INTER_AREA)
        r = table_ocr.read_table(small[130:548, 27:1000])
        good, total = self.score(r["rows"])
        self.assertGreaterEqual(good, total - 6)

    def test_numbers_are_split_using_the_table_arithmetic(self):
        # Separated read slipped ("11" → "1"); the unseparated digits give the only split that adds up.
        vals, how = table_ocr._numbers("#1#24#1#9#4#30#23#7#42#", "52411943023742", True)
        self.assertEqual(vals, [5, 24, 11, 9, 4, 30, 23, 7, 42])
        vals, how = table_ocr._numbers("#24#11#9#4#30#23#1#42#", "", False)
        self.assertEqual(vals[6], 7)
        self.assertEqual(how, "GD from GF−GA")
        self.assertEqual(table_ocr._numbers("", "", False)[1], "unreadable")

    def test_not_a_table(self):
        r = table_ocr.read_table(fixtures.menu_frame())
        self.assertEqual(r["rows"], [])
        self.assertIn("error", r)


if __name__ == "__main__":
    unittest.main()

"""Tests for the OCR worker's reading (no OBS, no server). Run: npm run test:ocr"""
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cv2  # noqa: E402

import fixtures  # noqa: E402
import worker  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()

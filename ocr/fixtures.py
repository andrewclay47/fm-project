"""Synthetic match-screen frames for testing the OCR worker without FM or OBS.

They are not FM's real look (that waits for a real screenshot); they have the same ingredients:
a dark screen, a score box with white digits, a clock, and a fixed header used as the anchor.

  python ocr/fixtures.py out_dir     writes a short match as numbered PNGs + calibration.json
"""
import json
import os
import sys

import cv2
import numpy as np

W, H = 1920, 1080

# Where things are drawn, as fractions of the frame (what you'd draw on /calibrate).
REGIONS = {
    "score": {"x": 880 / W, "y": 28 / H, "w": 160 / W, "h": 56 / H},
    "clock": {"x": 905 / W, "y": 92 / H, "w": 110 / W, "h": 36 / H},
    "anchor": {"x": 40 / W, "y": 960 / H, "w": 320 / W, "h": 80 / H},
}


def _text(img, text, center, scale, thick, color=(245, 245, 245), font=cv2.FONT_HERSHEY_DUPLEX):
    (tw, th), _ = cv2.getTextSize(text, font, scale, thick)
    x = int(center[0] - tw / 2)
    y = int(center[1] + th / 2)
    cv2.putText(img, text, (x, y), font, scale, color, thick, cv2.LINE_AA)


def match_frame(home, away, clock, seed=0, size=(W, H)):
    rng = np.random.default_rng(seed)
    img = np.full((H, W, 3), (34, 52, 30), np.uint8)  # pitch-ish green
    # pitch stripes and some "players" so the frame isn't flat
    for i in range(0, W, 160):
        cv2.rectangle(img, (i, 160), (i + 80, 940), (38, 60, 34), -1)
    for _ in range(22):
        x, y = int(rng.integers(100, W - 100)), int(rng.integers(220, 900))
        cv2.circle(img, (x, y), 9, (40, 40, 200) if rng.random() < 0.5 else (230, 230, 230), -1)
    # top score bar
    cv2.rectangle(img, (560, 20), (1360, 92), (25, 18, 12), -1)
    _text(img, "ANDORRA", (720, 56), 1.0, 2)
    _text(img, "LEVANTE B", (1200, 56), 1.0, 2)
    cv2.rectangle(img, (880, 28), (1040, 84), (60, 40, 20), -1)
    _text(img, f"{home} - {away}", (960, 56), 1.3, 3)
    cv2.rectangle(img, (905, 92), (1015, 128), (25, 18, 12), -1)
    _text(img, clock, (960, 110), 0.85, 2)
    # anchor: a fixed panel header bottom-left
    cv2.rectangle(img, (40, 960), (360, 1040), (90, 30, 10), -1)
    cv2.rectangle(img, (40, 960), (360, 968), (0, 200, 255), -1)
    _text(img, "MATCH STATS", (200, 1004), 0.9, 2, (255, 255, 255))
    img = cv2.add(img, rng.integers(0, 6, img.shape, dtype=np.uint8))
    if size != (W, H):
        img = cv2.resize(img, size, interpolation=cv2.INTER_AREA)
    return img


def menu_frame(seed=1):
    """A non-match screen (tactics/menus): no anchor, and numbers that must not be read as a score."""
    rng = np.random.default_rng(seed)
    img = np.full((H, W, 3), (48, 40, 36), np.uint8)
    for r in range(12):
        y = 160 + r * 60
        cv2.rectangle(img, (300, y), (1600, y + 50), (60, 52, 48) if r % 2 else (70, 60, 55), -1)
        _text(img, f"{int(rng.integers(0, 9))} - {int(rng.integers(0, 9))}", (960, y + 25), 1.0, 2)
    _text(img, "TACTICS", (200, 1004), 0.9, 2)
    return img


def calibration(frame_size=(W, H)):
    """The calibration the /calibrate page would save for these frames (anchor image included)."""
    img = match_frame(0, 0, "00:00")
    r = REGIONS["anchor"]
    x0, y0 = int(round(r["x"] * W)), int(round(r["y"] * H))
    x1, y1 = int(round((r["x"] + r["w"]) * W)), int(round((r["y"] + r["h"]) * H))
    ok, png = cv2.imencode(".png", img[y0:y1, x0:x1])
    import base64
    return {"frame": {"w": W, "h": H}, "regions": REGIONS,
            "anchor": "data:image/png;base64," + base64.b64encode(png.tobytes()).decode("ascii")}


# A short match: kick-off, our goal at 23', a menu detour, their goal, half time.
SCRIPT = [
    (0, 0, "00:12"), (0, 0, "05:40"), (0, 0, "12:03"), (0, 0, "22:51"),
    (1, 0, "23:10"), (1, 0, "23:34"), (1, 0, "24:02"), ("menu",), ("menu",),
    (1, 0, "31:20"), (1, 1, "38:44"), (1, 1, "39:05"), (1, 1, "39:30"), (1, 1, "HT"), (1, 1, "HT"),
]


def write_match(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    for i, step in enumerate(SCRIPT):
        img = menu_frame(i) if step[0] == "menu" else match_frame(step[0], step[1], step[2], seed=i)
        cv2.imwrite(os.path.join(out_dir, f"{i:03d}.png"), img)
    with open(os.path.join(out_dir, "calibration.json"), "w", encoding="utf-8") as f:
        json.dump(calibration(), f)
    return out_dir


if __name__ == "__main__":
    print(write_match(sys.argv[1] if len(sys.argv) > 1 else "ocr-fixtures"))

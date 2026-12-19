#!/usr/bin/env python3
"""Extract one sharp frame per distinct screen / scroll position from an FM walkthrough video.

Pipeline:
  1. ffmpeg keeps frames on scene changes plus a steady sample (default 2 fps).
  2. Each frame gets a sharpness score (variance of the Laplacian) and a 16x16 dHash.
  3. Consecutive frames whose hashes are close are clustered; the sharpest frame wins.
  4. Clusters that look the same as an earlier cluster (screen revisited) are merged.
  5. Blurry leftovers (transitions, mid-scroll motion blur) are dropped.

Usage:
  python scripts/frames.py                 # newest video under ./videos, temp output folder
  python scripts/frames.py --video path.mp4 --out .frames
Prints the output folder; manifest.json inside lists the kept frames.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    import cv2
    import numpy as np
except ImportError:
    sys.exit("Missing opencv/numpy. Run: .venv\\Scripts\\pip install -r ocr/requirements.txt")

ROOT = Path(__file__).resolve().parent.parent
VIDEO_EXTS = {".mp4", ".mkv", ".mov", ".webm", ".avi", ".flv"}


def newest_video(folder: Path) -> Path:
    vids = [p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in VIDEO_EXTS]
    if not vids:
        sys.exit(f"No videos found under {folder}")
    return max(vids, key=lambda p: p.stat().st_mtime)


def probe(video: Path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=r_frame_rate,width,height:format=duration", "-of", "json", str(video)],
        capture_output=True, text=True, check=True).stdout
    info = json.loads(out)
    num, den = info["streams"][0]["r_frame_rate"].split("/")
    return {
        "fps": float(num) / float(den or 1),
        "width": info["streams"][0]["width"],
        "height": info["streams"][0]["height"],
        "duration": float(info["format"]["duration"]),
    }


def extract(video: Path, raw_dir: Path, fps: float, scene: float, sample_fps: float):
    step = max(1, round(fps / sample_fps))
    vf = f"select='gt(scene\\,{scene})+not(mod(n\\,{step}))',showinfo"
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "info", "-i", str(video), "-vf", vf,
           "-fps_mode", "vfr", "-an", str(raw_dir / "%05d.png")]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        sys.exit("ffmpeg failed:\n" + proc.stderr[-2000:])
    times = [float(m) for m in re.findall(r"pts_time:([0-9.]+)", proc.stderr)]
    files = sorted(raw_dir.glob("*.png"))
    if len(times) != len(files):  # should not happen, but never mis-label timestamps
        times = [None] * len(files)
    return list(zip(files, times))


def dhash(gray, size=16):
    small = cv2.resize(gray, (size + 1, size), interpolation=cv2.INTER_AREA)
    return (small[:, 1:] > small[:, :-1]).flatten()


def sharpness(gray):
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", type=Path)
    ap.add_argument("--videos-dir", type=Path, default=ROOT / "videos")
    ap.add_argument("--out", type=Path)
    ap.add_argument("--scene", type=float, default=0.08, help="ffmpeg scene-change threshold")
    ap.add_argument("--sample-fps", type=float, default=2.0, help="steady sampling rate")
    ap.add_argument("--dup-bits", type=int, default=10, help="max dHash bit difference (of 256) for a duplicate")
    ap.add_argument("--blur-ratio", type=float, default=0.35, help="drop frames below this fraction of median sharpness")
    ap.add_argument("--classify", action="store_true", help="OCR each frame to label its screen and drop repeats")
    ap.add_argument("--min-new-lines", type=int, default=2,
                    help="with --classify: drop a frame unless it shows this many text rows not seen before")
    ap.add_argument("--classify-only", type=Path, metavar="DIR",
                    help="re-run classification on an existing output folder (uses its OCR cache, keeps files)")
    args = ap.parse_args()

    if args.classify_only:
        out = args.classify_only.resolve()
        manifest = json.loads((out / "manifest.json").read_text())
        manifest["frames"] = manifest.get("allFrames", manifest["frames"])
        classify(out, manifest, args.min_new_lines, delete=False)
        (out / "manifest.classified.json").write_text(json.dumps(manifest, indent=2))
        print(f"{len(manifest['frames'])} frames kept: {manifest['screens']}", file=sys.stderr)
        return

    video = (args.video or newest_video(args.videos_dir)).resolve()
    out = (args.out or Path(tempfile.gettempdir()) / f"fm-frames-{int(time.time())}").resolve()
    if out.exists():
        shutil.rmtree(out)
    raw_dir, keep_dir = out / "raw", out / "frames"
    raw_dir.mkdir(parents=True)
    keep_dir.mkdir()

    info = probe(video)
    print(f"Video: {video.name} {info['width']}x{info['height']} {info['fps']:.0f}fps {info['duration']:.0f}s", file=sys.stderr)
    raw = extract(video, raw_dir, info["fps"], args.scene, args.sample_fps)
    print(f"Sampled {len(raw)} candidate frames", file=sys.stderr)

    items = []
    for path, t in raw:
        img = cv2.imread(str(path))
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        items.append({"path": path, "t": t, "sharp": sharpness(gray), "hash": dhash(gray)})

    # Sequential clustering: a run of near-identical frames is one screen / scroll position.
    clusters = []
    for it in items:
        if clusters and int(np.count_nonzero(clusters[-1]["rep"]["hash"] != it["hash"])) <= args.dup_bits:
            c = clusters[-1]
            c["members"].append(it)
            if it["sharp"] > c["rep"]["sharp"]:
                c["rep"] = it
        else:
            clusters.append({"rep": it, "members": [it]})

    # Global merge: the same screen visited twice.
    merged = []
    for c in clusters:
        twin = next((m for m in merged
                     if int(np.count_nonzero(m["rep"]["hash"] != c["rep"]["hash"])) <= args.dup_bits // 2), None)
        if twin:
            twin["members"] += c["members"]
            twin["revisits"] = twin.get("revisits", 0) + 1
            if c["rep"]["sharp"] > twin["rep"]["sharp"]:
                twin["rep"] = c["rep"]
        else:
            merged.append(c)

    median = float(np.median([c["rep"]["sharp"] for c in merged])) if merged else 0
    kept, dropped = [], []
    for c in merged:
        (kept if c["rep"]["sharp"] >= args.blur_ratio * median else dropped).append(c)
    kept.sort(key=lambda c: c["rep"]["t"] or 0)

    manifest = {
        "video": str(video), "videoFile": video.name, **info,
        "candidates": len(items), "droppedBlurry": len(dropped), "frames": [],
    }
    for i, c in enumerate(kept, 1):
        r = c["rep"]
        name = f"f{i:03d}_t{(r['t'] or 0):07.2f}.png"
        shutil.copy(r["path"], keep_dir / name)
        manifest["frames"].append({
            "file": f"frames/{name}", "t": r["t"], "sharpness": round(r["sharp"], 1),
            "clusterSize": len(c["members"]), "revisits": c.get("revisits", 0),
            "span": [min(m["t"] or 0 for m in c["members"]), max(m["t"] or 0 for m in c["members"])],
        })
    shutil.rmtree(raw_dir)
    manifest["allFrames"] = list(manifest["frames"])
    if args.classify:
        classify(out, manifest, args.min_new_lines)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(f"Kept {len(manifest['frames'])} frames ({len(dropped)} blurry dropped) -> {out}", file=sys.stderr)
    print(out)


# ---------------------------------------------------------------------------
# OCR classification. OCR is only used to label screens and spot repeats;
# the numbers themselves are read by Claude from the images.

SKIP_TYPES = {"analytics", "transition"}


def norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def guess_type(lines):
    """lines: list of (x, y, text). Returns (screenType, title, view)."""
    txt = " ".join(t for _, _, t in lines)
    n = norm(txt)
    crumb = norm(" ".join(t for x, y, t in lines if x < 160 and 55 < y < 95))
    title = next((t for x, y, t in sorted(lines, key=lambda l: l[1])
                  if 420 < x < 900 and 140 < y < 190), "")
    view = next((t for x, y, t in lines if 340 < x < 620 and 150 < y < 190), "")
    header_row = norm(" ".join(t for x, y, t in lines if 190 < y < 230 and x > 420))
    if "seniorsquadplayers" in n:
        return "squad", None, re.sub(r"^[o0\s]+|\s*v$", "", view).strip()
    if "leaguetable" in n and "pld" in n and "won" in n:
        return "leagueTable", None, None
    if "nextoppositionreport" in n or ("news" in n and "fixtureschedule" in n and "leaguetable" in n):
        return "portal", None, None
    if "fixtureschedule" in n:
        return "fixtures", "Fixture Schedule", None
    if "teamshape" in n or (crumb.startswith("tactics") and "teaminstructions" in n):
        return "tactics", None, None
    if "teamanalytics" in n or "thisseason" in n and "pld" not in n:
        return "analytics", None, None
    if "leaguetable" in n and "pld" in n and "won" in n:
        return "leagueTable", None, None
    if "messages" in crumb or crumb.startswith("portal") or ("nextoppositionreport" in n):
        return "portal", None, None
    if "player" in header_row and "team" in header_row:
        return "playerStats", title, None
    if "team" in header_row and "pos" in header_row:
        return "teamStats", title, None
    if "clubvision" in n or "overview" in crumb:
        return "clubOverview", None, None
    return "unknown", title or None, None


CONTENT_REGION = {  # (x0, y0, x1, y1) used for the "did this frame add new rows?" check
    "playerStats": (420, 230, 1880, 1040), "teamStats": (420, 230, 1880, 1040),
    "squad": (40, 290, 1880, 980), "fixtures": (30, 290, 1330, 1010),
    "portal": (30, 200, 1900, 1050), "tactics": (590, 320, 1880, 1000),
}


MIN_NEW = {"portal": 4, "fixtures": 3}


def group_key(groups, stype, label):
    """OCR spells the same title slightly differently between frames ("Copyof General Inf" vs
    "Copy of General Info v"), so titles within a screen type are grouped by similarity."""
    from difflib import SequenceMatcher
    lab = norm(label or "")
    for g in groups.setdefault(stype, []):
        if lab == g or (lab and g and (SequenceMatcher(None, lab, g).ratio() >= 0.8 or lab.startswith(g) or g.startswith(lab))):
            return (stype, g)
    groups[stype].append(lab)
    return (stype, lab)


def ocr_lines(eng, path, cache):
    key = path.name
    if key not in cache:
        res, _ = eng(str(path))
        cache[key] = [(round(float(b[0][0])), round(float(b[0][1] + b[2][1]) / 2), t) for b, t, _c in (res or [])]
    return cache[key]


def classify(out, manifest, min_new_lines, delete=True):
    try:
        from rapidocr_onnxruntime import RapidOCR
    except ImportError:
        sys.exit("Missing rapidocr_onnxruntime. Run: .venv\\Scripts\\pip install -r ocr/requirements.txt")
    eng = RapidOCR()
    cache_file = out / "ocr-cache.json"
    cache = json.loads(cache_file.read_text()) if cache_file.exists() else {}
    seen = {}  # (type, title group) -> set of normalized content lines already covered
    groups = {}
    kept = []
    for i, fr in enumerate(manifest["frames"], 1):
        path = out / fr["file"]
        lines = ocr_lines(eng, path, cache)
        if i % 10 == 0:
            cache_file.write_text(json.dumps(cache))
        stype, title, view = guess_type(lines)
        fr.update({"screen": stype, "title": title, "view": view})
        date = next((t for x, y, t in lines if x > 1400 and y < 30 and re.search(r"\d+/\d+/\d{4}", t)), None)
        if date:
            fr["inGameDate"] = date
        print(f"  [{i}/{len(manifest['frames'])}] {fr['file']}: {stype} {title or ''}", file=sys.stderr)
        if stype in SKIP_TYPES:
            if delete:
                path.unlink()
            continue
        region = CONTENT_REGION.get(stype)
        if region:
            x0, y0, x1, y1 = region
            content = {norm(t) for x, y, t in lines
                       if x0 <= x <= x1 and y0 <= y <= y1 and len(re.sub(r"[^A-Za-z]", "", t)) >= 3}
            key = group_key(groups, stype, (title or "") + (view or ""))
            new = content - seen.setdefault(key, set())
            if seen[key] and len(new) < MIN_NEW.get(stype, min_new_lines):
                if delete:
                    path.unlink()
                continue
            seen[key] |= content
            fr["newLines"] = len(new)
        kept.append(fr)
    cache_file.write_text(json.dumps(cache))
    manifest["frames"] = kept
    counts = {}
    for fr in kept:
        counts[fr["screen"]] = counts.get(fr["screen"], 0) + 1
    manifest["screens"] = counts


if __name__ == "__main__":
    main()

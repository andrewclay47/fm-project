"""Read a Football Manager league table crop with RapidOCR (no network, no API key).

How: the text detector finds the header (Pos, Team, Pld, Won, Drn, Lst, For, Ag, GD, Pts) and the
team names; their positions give the column centres and the row bands. Every number cell is then
cropped and read by the recogniser on its own, because the detector misses lone digits.
Without a header in the crop, the columns come from the numbers the detector did find.

    python ocr/table_ocr.py --image crop.png      # prints the rows as JSON
"""

import argparse
import difflib
import json
import re
import statistics
import sys
import time

import cv2
import numpy as np

from worker import engine, normalise_text, prepare

COLUMNS = ["played", "w", "d", "l", "gf", "ga", "gd", "pts"]
HEADER_WORDS = {
    "pos": "pos", "#": "pos",
    "team": "team", "club": "team",
    "pld": "played", "pid": "played", "pl": "played", "p": "played", "mp": "played", "gp": "played",
    "won": "w", "w": "w",
    "drn": "d", "drw": "d", "d": "d",
    "lst": "l", "lost": "l", "l": "l",
    "for": "gf", "f": "gf", "gf": "gf",
    "ag": "ga", "agn": "ga", "a": "ga", "ga": "ga", "agst": "ga",
    "gd": "gd", "+/-": "gd", "dif": "gd",
    "pts": "pts", "pt": "pts",
}
DIGIT_FIX = str.maketrans({"O": "0", "o": "0", "D": "0", "Q": "0", "I": "1", "l": "1", "|": "1", "i": "1",
                           "S": "5", "s": "5", "B": "8", "Z": "2", "z": "2", "G": "6", "T": "7", "—": "-", "–": "-"})


def _centre(box):
    xs = [p[0] for p in box]
    ys = [p[1] for p in box]
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, max(xs) - min(xs), max(ys) - min(ys)


def parse_int(text, allow_negative=False):
    t = normalise_text(text or "").strip().translate(DIGIT_FIX).replace(" ", "")
    m = re.search(r"[-+]?\d{1,3}" if allow_negative else r"\d{1,3}", t)
    if not m:
        return None
    try:
        return int(m.group(0))
    except ValueError:
        return None


def clean_team(text):
    t = normalise_text(text or "").strip()
    t = re.sub(r"^[^A-Za-zÀ-ÿ]+", "", t)  # club badge read as "@", "©", "8"…
    return re.sub(r"\s+", " ", t).strip()


def header_key(text):
    """'Pld' → 'played'; tolerates one misread letter in longer words ('Teom' → 'team')."""
    word = normalise_text(text).strip().lower().rstrip(".")
    if word in HEADER_WORDS:
        return HEADER_WORDS[word]
    if len(word) >= 3:
        close = difflib.get_close_matches(word, [w for w in HEADER_WORDS if len(w) >= 3], n=1, cutoff=0.7)
        if close:
            return HEADER_WORDS[close[0]]
    return None


def _header(tokens):
    """Header tokens → {field: x centre}, header bottom y. Needs at least 5 of the number columns."""
    found = {}
    ys = []
    for box, text, _conf in tokens:
        key = header_key(text)
        if not key:
            continue
        cx, cy, _w, h = _centre(box)
        if key in found:
            continue
        found[key] = cx
        ys.append(cy + h / 2)
    if sum(1 for c in COLUMNS if c in found) < 5:
        return None, None
    # Fill a missing column halfway between its neighbours.
    for i, c in enumerate(COLUMNS):
        if c in found:
            continue
        left = next((found[COLUMNS[j]] for j in range(i - 1, -1, -1) if COLUMNS[j] in found), None)
        right = next((found[COLUMNS[j]] for j in range(i + 1, len(COLUMNS)) if COLUMNS[j] in found), None)
        if left is not None and right is not None:
            found[c] = (left + right) / 2
    if not all(c in found for c in COLUMNS):
        return None, None
    return found, statistics.median(ys)


def _columns_from_numbers(tokens):
    """No header: cluster the x centres of numeric tokens and keep the rightmost 8 clusters."""
    xs = sorted(_centre(b)[0] for b, t, _c in tokens if re.fullmatch(r"[-+]?\d{1,3}", normalise_text(t).strip()))
    if len(xs) < 16:
        return None
    clusters = [[xs[0]]]
    for x in xs[1:]:
        if x - clusters[-1][-1] > 12:
            clusters.append([x])
        else:
            clusters[-1].append(x)
    big = [c for c in clusters if len(c) >= 3]
    if len(big) < 8:
        return None
    return {name: statistics.mean(c) for name, c in zip(COLUMNS, big[-8:])}


def _strip(cells, band, sep="#"):
    """Cells side by side with a gap (and a separator mark) between them. The recogniser reads a
    whole line far better than lone digits; the mark tells where one number ends."""
    bh = band.shape[0]
    bg = int(np.median(band[:, : max(1, band.shape[1] // 50)]))
    gap_w = max(18, int(bh * 1.3))
    def gap():
        g = np.full((bh, gap_w, 3), bg, np.uint8)
        if sep:
            scale = bh / 40.0
            (tw, th), _ = cv2.getTextSize(sep, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
            cv2.putText(g, sep, ((gap_w - tw) // 2, (bh + th) // 2), cv2.FONT_HERSHEY_SIMPLEX, scale,
                        (225, 225, 225) if bg < 128 else (30, 30, 30), 1, cv2.LINE_AA)
        return g
    parts = [gap()]
    for c in cells:
        if c.shape[0] != bh:
            c = cv2.resize(c, (c.shape[1], bh))
        parts += [c, gap()]
    return np.hstack(parts)


def _consistent(v):
    """P = W+D+L, Pts = 3W+D, GD = GF−GA for [played, w, d, l, gf, ga, gd, pts]."""
    if len(v) != 8 or any(x is None for x in v):
        return False
    p, w, d, l, gf, ga, gd, pts = v
    return p == w + d + l and pts == 3 * w + d and gd == gf - ga


def _splits(digits, n, neg_at, has_pos=False):
    """Every way to cut a digit string into n numbers of 1–3 digits that adds up (P = W+D+L,
    Pts = 3W+D, GD = GF−GA). Only index neg_at may carry a minus sign."""
    off = 1 if has_pos else 0
    out = []

    def ok_so_far(acc):
        k = len(acc) - off  # stats read so far
        if k == 4 and acc[off] != acc[off + 1] + acc[off + 2] + acc[off + 3]:
            return False
        if k == 7 and acc[off + 6] != acc[off + 4] - acc[off + 5]:
            return False
        if k == 8 and acc[off + 7] != 3 * acc[off + 1] + acc[off + 2]:
            return False
        return True

    def go(i, acc):
        if len(acc) == n:
            if i == len(digits):
                out.append(list(acc))
            return
        rest = n - len(acc)
        for size in (1, 2, 3, 4):
            part = digits[i:i + size]
            if len(part) < size:
                break
            body = part.lstrip("-")
            if part.startswith("-") and (len(acc) != neg_at or not body):
                continue
            if "-" in body or len(body) > 3 or (len(body) > 1 and body[0] == "0"):
                continue
            if len(digits) - (i + size) < rest - 1 or len(digits) - (i + size) > (rest - 1) * 4:
                continue
            acc.append(int(part))
            if ok_so_far(acc):
                go(i + size, acc)
            acc.pop()

    go(0, [])
    return out


def _numbers(sep_text, flat_text, has_pos):
    """Numbers for one row from the separated and the unseparated read."""
    n = 9 if has_pos else 8
    t = normalise_text(sep_text or "").translate(DIGIT_FIX)
    toks = [x for x in re.split(r"[^0-9\-]+", t) if re.search(r"\d", x)]
    toks = [parse_int(x, allow_negative=True) for x in toks]
    stats = lambda v: v[1:] if has_pos else v
    if len(toks) == n and _consistent(stats(toks)):
        return toks, "separated"
    # Try every split of the digit string that adds up (P, Pts and GD are all checks).
    gd_at = 7 if has_pos else 6
    for text in (flat_text, sep_text):
        digits = re.sub(r"[^0-9\-]", "", normalise_text(text or "").translate(DIGIT_FIX))
        digits = re.sub(r"-(?=-)", "", digits)
        options = {tuple(v) for v in _splits(digits, n, gd_at, has_pos)}
        if len(options) == 1:
            return list(options.pop()), "split"
    if len(toks) == n and None not in toks:
        # "11" read as "1" is the usual slip: try doubling one "1", keep it if the row then adds up.
        fixes = []
        for i, x in enumerate(toks):
            sx = str(x)
            for j, ch in enumerate(sx):
                if ch == "1":
                    alt = list(toks)
                    alt[i] = int(sx[:j] + "1" + sx[j:])
                    if _consistent(stats(alt)):
                        fixes.append(alt)
        if len({tuple(f) for f in fixes}) == 1:
            return fixes[0], "fixed 1→11"
    if len(toks) == n:
        v = stats(toks)
        # "11" read as "1" is the usual slip; GD is GF − GA, so when P and Pts add up, work it out.
        if None not in v and v[0] == v[1] + v[2] + v[3] and v[7] == 3 * v[1] + v[2] and v[6] != v[4] - v[5]:
            toks[gd_at] = v[4] - v[5]
            return toks, "GD from GF−GA"
        return toks, "separated (does not add up)"
    return [None] * n, "unreadable"


def read_table(img):
    t0 = time.time()
    if img is None or img.size == 0:
        return {"rows": [], "error": "empty image"}
    h, w = img.shape[:2]
    scale = 1.0
    if h < 500:  # small crops (720p, or a tight box): bigger reads better
        scale = 2.0
        img = cv2.resize(img, (w * 2, h * 2), interpolation=cv2.INTER_CUBIC)
        h, w = img.shape[:2]
    tokens, _ = engine()(img)
    tokens = tokens or []

    cols, header_bottom = _header(tokens)
    has_header = cols is not None
    if not has_header:
        cols = _columns_from_numbers(tokens)
        header_bottom = 0
    if not cols:
        return {"rows": [], "error": "could not find the table columns (is the table box on the table?)", "ms": int((time.time() - t0) * 1000)}

    xs = [cols[c] for c in COLUMNS]
    gap = statistics.median([b - a for a, b in zip(xs, xs[1:])])
    first_num = xs[0] - gap * 0.7
    team_x = cols.get("team")

    # Rows: team names (text left of the numbers, below the header).
    names = []
    for box, text, conf in tokens:
        cx, cy, bw, bh = _centre(box)
        if cy <= header_bottom + 2 or cx >= first_num:
            continue
        team = clean_team(text)
        if len(re.sub(r"[^A-Za-zÀ-ÿ]", "", team)) < 2:
            continue
        if all(header_key(wd) or wd.lower() in ("inf", "info") for wd in team.split()):
            continue  # the header row ("Pos Inf Team") when the header itself wasn't recognised
        if team_x is not None and cx + bw / 2 < team_x - gap:
            continue
        names.append({"y": cy, "h": bh, "x": cx - bw / 2, "text": team, "conf": float(conf)})
    names.sort(key=lambda n: n["y"])
    # Merge pieces of one name on the same line ("Real", "Madrid B").
    rows = []
    for n in names:
        if rows and abs(rows[-1]["y"] - n["y"]) < max(6, n["h"] * 0.5):
            rows[-1]["parts"].append(n)
        else:
            rows.append({"y": n["y"], "h": n["h"], "parts": [n]})
    if not rows:
        return {"rows": [], "error": "no team names found", "ms": int((time.time() - t0) * 1000)}
    pitch = statistics.median([b["y"] - a["y"] for a, b in zip(rows, rows[1:])]) if len(rows) > 1 else rows[0]["h"] * 2

    # A team name the detector missed leaves a double gap: put the row back.
    filled = []
    for r in rows:
        while filled and r["y"] - filled[-1]["y"] > pitch * 1.6:
            filled.append({"y": filled[-1]["y"] + pitch, "h": r["h"], "parts": []})
        filled.append(r)
    rows = filled

    half_w = min(gap * 0.45, 22)
    half_h = pitch * 0.43
    if "pos" in cols:
        pos_box = (max(0, cols["pos"] - gap * 0.9), cols["pos"] + gap * 0.9)
    elif team_x is not None:
        pos_box = (0, team_x - gap * 0.6)
    else:
        pos_box = (0, min(p["x"] for r in rows for p in r["parts"] if r["parts"]) - 4)
    left_edge = 6  # skip FM's coloured zone bar at the very left

    crops, kinds = [], []
    for r in rows:
        y0 = int(max(0, r["y"] - half_h))
        y1 = int(min(h, r["y"] + half_h))
        cells = []
        if pos_box[1] - pos_box[0] > 8:
            cells.append(img[y0:y1, int(max(left_edge, pos_box[0])):int(pos_box[1])])
        for c in COLUMNS:
            cells.append(img[y0:y1, int(max(0, cols[c] - half_w)):int(min(w, cols[c] + half_w))])
        crops.append(prepare(_strip(cells, img[y0:y1], sep="#")))
        crops.append(prepare(_strip(cells, img[y0:y1], sep=None)))
        kinds.append(len(cells) == 9)
        if not r["parts"]:  # recover the team name too
            x1 = int(xs[0] - gap * 0.8)
            x0 = int(team_x - gap * 0.5) if team_x is not None else int(pos_box[1])
            crops.append(prepare(img[y0:y1, max(0, x0):max(x0 + 10, x1)]))
    rec, _ = engine().text_recognizer(crops)

    out = []
    k = 0
    for r, has_pos in zip(rows, kinds):
        sep_text, sep_conf = rec[k]
        flat_text, flat_conf = rec[k + 1]
        k += 2
        if r["parts"]:
            team = " ".join(p["text"] for p in sorted(r["parts"], key=lambda p: p["x"]))
            team_conf = min(p["conf"] for p in r["parts"])
        else:
            team, team_conf = clean_team(rec[k][0]), float(rec[k][1] or 0)
            k += 1
        row = {"team": team, "conf": {"team": round(team_conf, 3)}}
        values, how = _numbers(sep_text, flat_text, has_pos)
        fields = (["pos"] if has_pos else []) + COLUMNS
        for f, v in zip(fields, values):
            row[f] = v
        row["conf"]["numbers"] = round(float(min(sep_conf or 0, flat_conf or 0)), 3)
        row["read"] = how
        out.append(row)
    # Rows at the edges with no numbers at all are headers or footers, not teams.
    while out and all(out[0].get(c) is None for c in COLUMNS):
        out.pop(0)
    while out and all(out[-1].get(c) is None for c in COLUMNS):
        out.pop()
    if not out:
        return {"rows": [], "error": "no table rows could be read", "ms": int((time.time() - t0) * 1000)}

    # Positions in one crop run on without gaps: take the most common start and number from there.
    starts = [row["pos"] - i for i, row in enumerate(out) if isinstance(row.get("pos"), int)]
    start = statistics.mode(starts) if starts else 1
    for i, row in enumerate(out):
        if row.get("pos") != start + i:
            row["pos"] = start + i
            row["conf"]["pos"] = 0.0
    return {"rows": out, "header": has_header, "scale": scale, "ms": int((time.time() - t0) * 1000)}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--image", required=True)
    args = ap.parse_args()
    img = cv2.imread(args.image)
    if img is None:
        sys.exit(f"Could not read {args.image}")
    print(json.dumps(read_table(img), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""OCR worker: reads the score and clock off FM's match screen and posts them to the local server.

Frames come from OBS (obs-websocket v5, GetSourceScreenshot on your game capture source) or, if OBS
isn't reachable, a screen grab of the monitor in config.json (mss). The boxes to read come from the
calibration page (/calibrate) and are stored as fractions of the frame, so they work at any size.

The worker only reports what it sees. The server decides what to believe (src/ocr/scoreState.js):
a value has to be read the same way twice in a row, scores never go down, and nothing counts unless
the anchor (a fixed bit of the match screen) is visible.

It also does table scans: when the server asks (Scan table on the phone, or ctrl+alt+t, which this
worker listens for), it crops the calibrated table box, reads it with ocr/table_ocr.py and sends the
crop and rows to the server.

Usage
  python ocr/worker.py                      run against the server (started by npm start)
  python ocr/worker.py --image shot.png     read one image with the saved calibration and print JSON
  python ocr/worker.py --image shot.png --calibration my-calibration.json
  python ocr/worker.py --frames folder/     replay screenshots as if they were the game (for testing)
"""
import argparse
import base64
import json
import os
import sys
import time
import unicodedata
import urllib.error
import urllib.request

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIELDS = ("score", "homeScore", "awayScore", "clock")

_engine = None


def engine():
    """RapidOCR is slow to load, so create it once."""
    global _engine
    if _engine is None:
        from rapidocr_onnxruntime import RapidOCR
        _engine = RapidOCR()
    return _engine


def read_json(path, fallback=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return fallback


# ---------------------------------------------------------------- image helpers

def decode_image(data):
    """bytes or 'data:image/...;base64,...' → BGR array."""
    if isinstance(data, str):
        data = base64.b64decode(data.split(",", 1)[1] if data.startswith("data:") else data)
    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("could not decode image")
    return img


def encode_jpeg(img, quality=85):
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("could not encode frame")
    return base64.b64encode(buf.tobytes()).decode("ascii")


def box_px(region, w, h, grow=0.0):
    """Normalised {x,y,w,h} → pixel (x0, y0, x1, y1), optionally grown by a fraction on each side."""
    x, y, rw, rh = region["x"], region["y"], region["w"], region["h"]
    gx, gy = rw * grow, rh * grow
    x0 = max(0, int(round((x - gx) * w)))
    y0 = max(0, int(round((y - gy) * h)))
    x1 = min(w, int(round((x + rw + gx) * w)))
    y1 = min(h, int(round((y + rh + gy) * h)))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    return x0, y0, x1, y1


def crop(frame, region, grow=0.0):
    h, w = frame.shape[:2]
    b = box_px(region, w, h, grow)
    if not b:
        return None
    x0, y0, x1, y1 = b
    return frame[y0:y1, x0:x1]


def prepare(img):
    """Small crops are upscaled so the recogniser sees text at a useful size (it works at 48 px high)."""
    h = img.shape[0]
    if h < 32:
        f = 40.0 / h
        img = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
    return img


def normalise_text(text):
    # Full-width digits ("１") and odd spaces from the recogniser.
    return unicodedata.normalize("NFKC", text or "").strip()


def recognise(img):
    """Text + confidence for one tight box (recognition only, no text detection)."""
    if img is None or img.size == 0:
        return "", 0.0
    res, _ = engine().text_recognizer([prepare(img)])
    if not res:
        return "", 0.0
    text, conf = res[0]
    return normalise_text(text), float(conf)


def anchor_similarity(frame, calibration, template):
    """How well the saved anchor matches the same place in this frame (0..1). None when not calibrated."""
    region = (calibration.get("regions") or {}).get("anchor")
    if template is None or not region:
        return None
    h, w = frame.shape[:2]
    cal = calibration.get("frame") or {}
    scale = w / float(cal.get("w") or w)
    tpl = template
    if abs(scale - 1.0) > 0.01:
        tpl = cv2.resize(template, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    area = crop(frame, region, grow=0.25)
    if area is None or area.shape[0] < tpl.shape[0] or area.shape[1] < tpl.shape[1]:
        return 0.0
    g_area = cv2.cvtColor(area, cv2.COLOR_BGR2GRAY)
    g_tpl = cv2.cvtColor(tpl, cv2.COLOR_BGR2GRAY)
    if float(g_tpl.std()) < 1.0:
        # A flat template can't be matched by correlation: compare brightness instead.
        diff = abs(float(g_area.mean()) - float(g_tpl.mean())) / 255.0
        return round(max(0.0, 1.0 - diff * 4), 3)
    res = cv2.matchTemplate(g_area, g_tpl, cv2.TM_CCOEFF_NORMED)
    return round(float(max(0.0, res.max())), 3)


def read_frame(frame, calibration, template=None):
    """Everything we read from one frame, for the server's /api/ocr/reading."""
    regions = calibration.get("regions") or {}
    fields = {}
    for name in FIELDS:
        r = regions.get(name)
        if not r:
            continue
        text, conf = recognise(crop(frame, r))
        fields[name] = {"text": text, "conf": round(conf, 3)}
    h, w = frame.shape[:2]
    return {"fields": fields, "anchor": anchor_similarity(frame, calibration, template), "frame": {"w": w, "h": h}}


# ---------------------------------------------------------------- capture

class ObsCapture:
    """Frames from OBS's built-in websocket server (Tools → WebSocket Server Settings)."""

    name = "obs"

    def __init__(self, host, port, password, source):
        import obsws_python as obs  # imported here so --image works without it
        self.client = obs.ReqClient(host=host, port=port, password=password or "", timeout=3)
        self.source = source
        if not self.source:
            # No source named: fall back to the program scene (your overlays will be in the frame too).
            self.source = self.client.get_current_program_scene().current_program_scene_name
            self.label = f"OBS scene '{self.source}' (set obs.source in config.json to your game capture)"
        else:
            self.label = f"OBS source '{self.source}'"

    def grab(self):
        r = self.client.get_source_screenshot(self.source, "jpg", None, None, 90)
        return decode_image(r.image_data)


class ScreenCapture:
    """Fallback: grab a monitor directly (only when the game is on screen, uncovered)."""

    name = "screen"

    def __init__(self, monitor):
        import mss
        self.sct = mss.mss()
        mons = self.sct.monitors
        self.monitor = mons[monitor] if 0 < monitor < len(mons) else mons[1 if len(mons) > 1 else 0]
        self.label = f"screen grab of monitor {monitor}"

    def grab(self):
        shot = np.array(self.sct.grab(self.monitor))
        return cv2.cvtColor(shot, cv2.COLOR_BGRA2BGR)


class FileCapture:
    """Replays image files in name order, one per read (testing without OBS). Stays on the last one."""

    name = "files"

    def __init__(self, path):
        if os.path.isdir(path):
            self.files = sorted(os.path.join(path, f) for f in os.listdir(path) if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp")))
        else:
            self.files = [path]
        if not self.files:
            raise FileNotFoundError(f"no images in {path}")
        self.i = 0
        self.label = f"replaying {len(self.files)} image(s) from {path}"

    def grab(self):
        f = self.files[min(self.i, len(self.files) - 1)]
        self.i += 1
        img = cv2.imread(f)
        if img is None:
            raise ValueError(f"could not read {f}")
        return img


def open_capture(config, secrets, log, frames=None):
    if frames:
        return FileCapture(frames), None
    obs_cfg = config.get("obs") or {}
    prefer = (config.get("ocr") or {}).get("capture", "obs")
    errors = []
    if prefer in ("obs", "auto"):
        try:
            return ObsCapture(obs_cfg.get("host", "localhost"), int(obs_cfg.get("port", 4455)),
                              secrets.get("obsPassword", ""), obs_cfg.get("source", "")), None
        except Exception as e:  # noqa: BLE001 - any failure means "OBS not reachable"
            errors.append(f"OBS: {type(e).__name__}: {e}".strip())
    try:
        return ScreenCapture(int((config.get("ocr") or {}).get("monitor", 1))), "; ".join(errors) or None
    except Exception as e:  # noqa: BLE001
        errors.append(f"screen: {type(e).__name__}: {e}")
    return None, "; ".join(errors)


# ---------------------------------------------------------------- server link

class Server:
    def __init__(self, base):
        self.base = base.rstrip("/")

    def _req(self, method, path, body=None, raw=False, timeout=5):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"content-type": "application/json"} if data else {})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            payload = r.read()
        return payload if raw else (json.loads(payload) if payload else None)

    def get(self, path, raw=False):
        return self._req("GET", path, raw=raw)

    def post(self, path, body):
        return self._req("POST", path, body, timeout=15)


def table_reader():
    """ocr/table_ocr.py, sharing this module's RapidOCR instance (it's slow to load)."""
    import table_ocr
    table_ocr.engine = engine
    return table_ocr


def do_table_scan(srv, job, capture, calibration, log, frame=None):
    """A table scan from the phone/hotkey: crop the table box (or read the uploaded screenshot),
    read it locally and send both to the server, which may ask Claude as well."""
    scan_id = job["id"]
    path = f"/api/table/scan/{scan_id}/frame"
    t0 = time.time()
    try:
        if job.get("mode") == "read":
            img = decode_image(srv.get("/api/table/scan/image", raw=True))
            body = {}
        else:
            region = (calibration.get("regions") or {}).get("table")
            if not region:
                raise RuntimeError("no table box: draw it on /calibrate")
            if frame is None:
                if capture is None:
                    raise RuntimeError("no capture available (is OBS running?)")
                frame = capture.grab()
            img = crop(frame, region)
            ok, buf = cv2.imencode(".png", img)
            body = {"image": "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")}
        try:
            local = table_reader().read_table(img)
        except Exception as e:  # noqa: BLE001 - still send the image so Claude can read it
            local = {"rows": [], "error": f"{type(e).__name__}: {e}"}
        body["local"] = local
        body["ms"] = int((time.time() - t0) * 1000)
        srv.post(path, body)
        log(f"[ocr] table scan sent ({len(local.get('rows') or [])} rows read locally, {body['ms']} ms)")
    except Exception as e:  # noqa: BLE001
        log(f"[ocr] table scan failed: {e}")
        try:
            srv.post(path, {"error": f"{e}"})
        except Exception:  # noqa: BLE001
            pass


def start_hotkey(srv, config, log):
    """Global hotkey (config.tableScan.hotkey, default ctrl+alt+t) → POST /api/table/scan.
    OBS hotkeys can't call other apps, so the worker listens instead. Optional: needs pynput."""
    combo = ((config.get("tableScan") or {}).get("hotkey") or "ctrl+alt+t").strip()
    if not combo or combo.lower() in ("off", "none"):
        return None
    keys = []
    for part in combo.lower().replace(" ", "").split("+"):
        keys.append(f"<{part}>" if len(part) > 1 else part)
    spec = "+".join(keys)
    try:
        from pynput import keyboard
    except Exception as e:  # noqa: BLE001 - not installed, or no desktop (Linux servers)
        log(f"[ocr] table-scan hotkey off ({type(e).__name__}: {e}); use the Scan table button instead")
        return None

    def fire():
        try:
            srv.post("/api/table/scan", {"trigger": "hotkey"})
            log("[ocr] table scan requested (hotkey)")
        except urllib.error.HTTPError as e:
            log(f"[ocr] table scan not started: {e.read().decode('utf-8', 'replace')[:200]}")
        except Exception as e:  # noqa: BLE001
            log(f"[ocr] table scan not started: {e}")

    try:
        listener = keyboard.GlobalHotKeys({spec: fire})
        listener.daemon = True
        listener.start()
        log(f"[ocr] press {combo} to scan the league table")
        return listener
    except Exception as e:  # noqa: BLE001
        log(f"[ocr] table-scan hotkey off ({type(e).__name__}: {e})")
        return None


def run(server_url, log=print, frames=None, hotkey=True):
    srv = Server(server_url)
    capture, capture_error, capture_tried = None, None, 0
    template, template_version = None, None
    status_sent = 0
    backoff = 1.0
    log(f"[ocr] worker started, talking to {server_url}")
    if hotkey:
        start_hotkey(srv, read_json(os.path.join(ROOT, "config.json"), {}) or {}, log)
    while True:
        try:
            job = srv.get("/api/ocr/worker")
            backoff = 1.0
        except (urllib.error.URLError, ConnectionError, TimeoutError, OSError):
            time.sleep(backoff)
            backoff = min(backoff * 2, 10)
            continue

        calibration = job.get("calibration") or {}
        interval = max(0.25, (job.get("intervalMs") or 1000) / 1000.0)

        # Anchor template changes whenever you recalibrate.
        if job.get("anchorVersion") != template_version:
            template_version = job.get("anchorVersion")
            template = None
            if template_version:
                try:
                    template = decode_image(srv.get("/api/ocr/anchor.png", raw=True))
                except Exception as e:  # noqa: BLE001
                    log(f"[ocr] could not load the anchor image: {e}")

        # A test read of the frame stored on the server (from the calibration page).
        if job.get("testFrame"):
            try:
                frame = decode_image(srv.get("/api/ocr/frame", raw=True))
                reading = read_frame(frame, calibration, template)
                srv.post("/api/ocr/reading", {**reading, "test": True})
            except Exception as e:  # noqa: BLE001
                srv.post("/api/ocr/reading", {"test": True, "error": f"{type(e).__name__}: {e}", "fields": {}})

        scan = job.get("tableScan")
        needs_capture = job.get("enabled") or job.get("wantFrame") or (scan and scan.get("mode") == "capture")
        if needs_capture and capture is None and time.time() - capture_tried > 10:
            capture_tried = time.time()
            config = read_json(os.path.join(ROOT, "config.json"), {}) or {}
            secrets = read_json(os.path.join(ROOT, "secrets.json"), {}) or {}
            capture, capture_error = open_capture(config, secrets, log, frames)
            if capture:
                log(f"[ocr] capturing from {capture.label}" + (f" ({capture_error})" if capture_error else ""))
            else:
                log(f"[ocr] no capture available: {capture_error}")

        frame, grab_error, t0 = None, None, time.time()
        if needs_capture and capture is not None:
            try:
                frame = capture.grab()
            except Exception as e:  # noqa: BLE001 - OBS closed, source renamed…
                grab_error = f"{type(e).__name__}: {e}"
                log(f"[ocr] capture failed, will retry: {grab_error}")
                capture = None

        if scan:
            do_table_scan(srv, scan, capture, calibration, log, frame=frame)

        if frame is not None and job.get("wantFrame"):
            h, w = frame.shape[:2]
            try:
                srv.post("/api/ocr/frame", {"image": encode_jpeg(frame), "w": w, "h": h, "source": capture.name if capture else "?"})
            except Exception as e:  # noqa: BLE001
                log(f"[ocr] could not send the frame: {e}")

        if frame is not None and job.get("enabled") and calibration.get("regions"):
            reading = read_frame(frame, calibration, template)
            reading["ms"] = int((time.time() - t0) * 1000)
            try:
                srv.post("/api/ocr/reading", reading)
            except Exception:  # noqa: BLE001 - server restarting
                pass

        if time.time() - status_sent > 2 or grab_error:
            status_sent = time.time()
            try:
                srv.post("/api/ocr/status", {
                    "capture": capture.name if capture else "none",
                    "label": capture.label if capture else None,
                    "error": grab_error or (capture_error if capture is None else None),
                })
            except Exception:  # noqa: BLE001
                pass

        time.sleep(max(0.05, interval - (time.time() - t0)))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--server", default=None, help="server address (default http://127.0.0.1:<port from config.json>)")
    ap.add_argument("--image", help="read one image file and print the result instead of running")
    ap.add_argument("--calibration", help="calibration JSON (default data/state/calibration.json)")
    ap.add_argument("--frames", help="replay these image files (a folder or one file) instead of OBS / the screen")
    ap.add_argument("--no-hotkey", action="store_true", help="don't listen for the table-scan hotkey")
    args = ap.parse_args()

    if args.image:
        cal = read_json(args.calibration or os.path.join(ROOT, "data", "state", "calibration.json"))
        if not cal or not cal.get("regions"):
            sys.exit("No calibration yet: open /calibrate and save the boxes first (or pass --calibration).")
        frame = cv2.imread(args.image)
        if frame is None:
            sys.exit(f"Could not read {args.image}")
        template = decode_image(cal["anchor"]) if cal.get("anchor") else None
        print(json.dumps(read_frame(frame, cal, template), indent=2))
        return

    config = read_json(os.path.join(ROOT, "config.json"), {}) or {}
    url = args.server or f"http://127.0.0.1:{int(os.environ.get('PORT') or config.get('port', 3030))}"
    try:
        run(url, frames=args.frames, hotkey=not args.no_hotkey and not args.frames)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

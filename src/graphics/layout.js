'use strict';
// Where each overlay element sits on the 1920x1080 canvas, kept clear of the safe zones
// (webcam etc.). Pure: computeLayout(config.layout) → boxes + warnings.

const CANVAS = { w: 1920, h: 1080 };

const DEFAULTS = {
  safeZones: [{ name: 'webcam', x: 0, y: 700, w: 520, h: 380 }],
  ticker: { anchor: 'bottom-right', width: 640, height: 76, margin: 40 },
  stage: { anchor: 'bottom-right', width: 640, maxHeight: 560, margin: 40, gap: 18 },
  scoreboard: { anchor: 'top-left', width: 460, height: 64, margin: 32 },
};

const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function anchorBox(anchor, w, h, margin, canvas = CANVAS) {
  const [v, hz] = String(anchor || 'bottom-right').split('-');
  const x = hz === 'left' ? margin : hz === 'center' ? Math.round((canvas.w - w) / 2) : canvas.w - margin - w;
  const y = v === 'top' ? margin : canvas.h - margin - h;
  return { x, y, w, h };
}

/** Move a box up (bottom anchors) or down (top anchors) until it clears every safe zone. */
function clear(box, zones, fromTop) {
  let b = { ...box };
  for (let guard = 0; guard < 20; guard += 1) {
    const hit = zones.find((z) => intersects(b, z));
    if (!hit) return { box: b, moved: guard > 0 };
    b = fromTop ? { ...b, y: hit.y + hit.h + 8 } : { ...b, y: hit.y - b.h - 8 };
  }
  return { box: b, moved: true, failed: true };
}

function computeLayout(layout = {}) {
  const cfg = {
    safeZones: layout.safeZones || DEFAULTS.safeZones,
    ticker: { ...DEFAULTS.ticker, ...(layout.ticker || {}) },
    stage: { ...DEFAULTS.stage, ...(layout.stage || {}) },
    scoreboard: { ...DEFAULTS.scoreboard, ...(layout.scoreboard || {}) },
  };
  const zones = cfg.safeZones.filter((z) => z && z.w > 0 && z.h > 0);
  const warnings = [];
  const place = (name, box, anchor) => {
    const fromTop = String(anchor).startsWith('top');
    const r = clear(box, zones, fromTop);
    if (r.moved) warnings.push(`${name} moved to stay out of a safe zone`);
    if (r.failed || r.box.y < 0 || r.box.y + r.box.h > CANVAS.h) warnings.push(`${name} could not be placed clear of the safe zones`);
    return r.box;
  };

  const t = cfg.ticker;
  const ticker = place('ticker', anchorBox(t.anchor, t.width, t.height, t.margin), t.anchor);

  // The stage sits directly above (or below, for top anchors) the ticker on the same side.
  const s = cfg.stage;
  const sameSide = String(s.anchor) === String(t.anchor);
  let stageBox = anchorBox(s.anchor, s.width, s.maxHeight, s.margin);
  if (sameSide) {
    stageBox = String(s.anchor).startsWith('top')
      ? { ...stageBox, y: ticker.y + ticker.h + s.gap }
      : { ...stageBox, y: ticker.y - s.gap - s.maxHeight };
    stageBox.x = ticker.x + ticker.w - s.width; // right edges line up
  }
  const stage = place('stage', stageBox, s.anchor);

  const sb = cfg.scoreboard;
  const scoreboard = place('scoreboard', anchorBox(sb.anchor, sb.width, sb.height, sb.margin), sb.anchor);

  for (const [a, b] of [['ticker', 'stage'], ['ticker', 'scoreboard'], ['stage', 'scoreboard']]) {
    const boxes = { ticker, stage, scoreboard };
    if (intersects(boxes[a], boxes[b])) warnings.push(`${a} overlaps ${b}`);
  }
  return {
    canvas: CANVAS,
    safeZones: zones,
    ticker,
    stage: { ...stage, anchor: s.anchor },
    scoreboard,
    warnings,
  };
}

module.exports = { computeLayout, intersects, anchorBox, CANVAS, DEFAULTS };

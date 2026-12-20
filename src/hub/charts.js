'use strict';
// Hand-built SVG line charts for the hub: no libraries, no scripts, works in the static export.
// lineChart({ series, ... }) → an <svg> string that scales to its container.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;

function niceStep(range, target = 5) {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

/**
 * @param {object} o
 * @param {{name:string, cls?:string, points:{x:number,y:number,tip?:string}[]}[]} o.series
 * @param {number} [o.yMin] @param {number} [o.yMax]
 * @param {boolean} [o.invert]   position charts: 1st at the top
 * @param {{y:number,label:string,cls?:string}[]} [o.bands]  reference lines (e.g. play-off line)
 * @param {string} [o.xTitle] @param {string} [o.yTitle]
 * @param {(v:number)=>string} [o.yFormat]
 * @param {string} [o.label]  accessible description
 */
function lineChart({ series, yMin, yMax, invert = false, bands = [], xTitle = '', yTitle = '', yFormat = (v) => String(r1(v)), label = '', width = 720, height = 260 }) {
  const all = series.flatMap((s) => s.points).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!all.length) return '';
  const pad = { l: 54, r: 16, t: 16, b: xTitle ? 50 : 30 };
  const xs = all.map((p) => p.x);
  let x0 = Math.min(...xs);
  let x1 = Math.max(...xs);
  if (x0 === x1) { x0 -= 1; x1 += 1; }
  let y0 = yMin ?? Math.min(...all.map((p) => p.y), ...bands.map((b) => b.y));
  let y1 = yMax ?? Math.max(...all.map((p) => p.y), ...bands.map((b) => b.y));
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const W = width - pad.l - pad.r;
  const H = height - pad.t - pad.b;
  const sx = (x) => pad.l + ((x - x0) / (x1 - x0)) * W;
  const sy = (y) => (invert ? pad.t + ((y - y0) / (y1 - y0)) * H : pad.t + H - ((y - y0) / (y1 - y0)) * H);

  const yStep = niceStep(y1 - y0, 5);
  const yTicks = [];
  for (let v = Math.ceil(y0 / yStep) * yStep; v <= y1 + 1e-9; v += yStep) yTicks.push(r1(v));
  if (invert && !yTicks.includes(y0)) yTicks.unshift(y0);
  const xStep = Math.max(1, niceStep(x1 - x0, 8));
  const xTicks = [];
  for (let v = Math.ceil(x0 / xStep) * xStep; v <= x1 + 1e-9; v += xStep) xTicks.push(r1(v));

  // Drop ticks whose labels would repeat (a narrow range with a coarse format).
  const seen = new Set();
  for (let i = yTicks.length - 1; i >= 0; i--) { const k = yFormat(yTicks[i]); if (seen.has(k)) yTicks.splice(i, 1); else seen.add(k); }
  const grid = yTicks.map((v) => `<line class="grid" x1="${pad.l}" x2="${pad.l + W}" y1="${r1(sy(v))}" y2="${r1(sy(v))}"/><text class="tick" x="${pad.l - 8}" y="${r1(sy(v)) + 5}" text-anchor="end">${esc(yFormat(v))}</text>`).join('');
  const xt = xTicks.map((v) => `<text class="tick" x="${r1(sx(v))}" y="${pad.t + H + 22}" text-anchor="middle">${esc(v)}</text>`).join('');
  const bandLines = bands.map((b) => `<line class="band ${esc(b.cls || '')}" x1="${pad.l}" x2="${pad.l + W}" y1="${r1(sy(b.y))}" y2="${r1(sy(b.y))}"/><text class="band-label ${esc(b.cls || '')}" x="${pad.l + W - 4}" y="${r1(sy(b.y)) - 5}" text-anchor="end">${esc(b.label)}</text>`).join('');
  const lines = series.map((s, i) => {
    const pts = s.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.x - b.x);
    const d = pts.map((p, j) => `${j ? 'L' : 'M'}${r1(sx(p.x))},${r1(sy(p.y))}`).join(' ');
    const dots = pts.map((p) => `<circle class="dot" cx="${r1(sx(p.x))}" cy="${r1(sy(p.y))}" r="${pts.length > 30 ? 2.5 : 4}"><title>${esc(p.tip || `${s.name}: ${yFormat(p.y)}`)}</title></circle>`).join('');
    return `<g class="series s${i} ${esc(s.cls || '')}">${pts.length > 1 ? `<path d="${d}"/>` : ''}${dots}</g>`;
  }).join('');
  const titles = `${xTitle ? `<text class="axis-title" x="${pad.l + W / 2}" y="${height - 6}" text-anchor="middle">${esc(xTitle)}</text>` : ''}${yTitle ? `<text class="axis-title" transform="translate(12 ${pad.t + H / 2}) rotate(-90)" text-anchor="middle">${esc(yTitle)}</text>` : ''}`;
  const legend = series.length > 1 ? `<div class="legend">${series.map((s, i) => `<span class="key s${i} ${esc(s.cls || '')}">${esc(s.name)}</span>`).join('')}</div>` : '';
  return `<figure class="chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${grid}${xt}${bandLines}${lines}${titles}</svg>${legend}</figure>`;
}

module.exports = { lineChart, niceStep };

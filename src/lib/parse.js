'use strict';
// Parsers for values as FM shows them on screen.

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const pad = (n) => String(n).padStart(2, '0');

/** Strip accents, lowercase, collapse to letters/digits/spaces. */
function plain(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function slug(s) {
  return plain(s).replace(/ /g, '-');
}

/** "1/18/2032" (US), "Sun 18 Jan 2032", "Saturday January 24th 2032", "1/24/32", "2032-01-18" → "2032-01-18" */
function parseDate(s, { dateOrder = 'MDY' } = {}) {
  if (!s) return null;
  const t = String(s).trim();
  if (/…|\.\.\./.test(t)) return null; // cut off on screen ("6/30/20…"): don't guess the year
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return t;
  m = t.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    let [, a, b, y] = m.map(Number);
    if (y < 100) y += 2000;
    const [mo, d] = dateOrder === 'DMY' ? [b, a] : [a, b];
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  // "18 Jan 2032" or "January 24th 2032" (weekday optional)
  m = t.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,})\.?,?\s+(\d{4})/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].slice(0, 3).toLowerCase()])}-${pad(+m[1])}`;
  m = t.match(/([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].slice(0, 3).toLowerCase()])}-${pad(+m[2])}`;
  return null;
}

/** FM season runs July→June: 2032-01-18 → "2031/32" */
function seasonFor(isoDate) {
  if (!isoDate) return null;
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 7 ? y : y - 1;
  return `${start}/${pad((start + 1) % 100)}`;
}

/** "$1.2M" → 1200000, "$375K" → 375000, "£16K" → 16000, "$0" → 0 */
function parseAmount(s) {
  const m = String(s).replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)\s*([KMB])?/i);
  if (!m) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(parseFloat(m[1]) * mult);
}

/** "$6M - $7.2M", "$225K p/a", "$375K - $65…", "$550K" → money object (null for "-" / empty). */
function parseMoney(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text || text === '-' || text === '—') return null;
  // Only a cut inside an amount matters ("$65…"); "$275K p…" lost just the "p/a" suffix.
  const truncated = /\$?\d+(?:\.\d+)?(…|\.\.\.)/.test(text.replace(/\s+/g, ''))
    && !/\d[KMB](…|\.\.\.)/i.test(text.replace(/\s+/g, ''));
  const per = /p\/a|per year|\/yr/i.test(text) ? 'year' : /p\/w|per week/i.test(text) ? 'week' : /p\/m/i.test(text) ? 'month' : null;
  const cleaned = text.replace(/(…|\.\.\.).*$/, '').replace(/\s*p\/?[awm]?.*$/i, (x) => (/\d/.test(x) ? x : ''));
  const parts = cleaned.split(/\s+-\s+|\s*–\s*/).map((p) => p.trim()).filter((p) => /\d/.test(p));
  const nums = parts.map(parseAmount);
  const min = nums[0] ?? null;
  // A cut-off upper bound ("$375K - $65…") is unreliable, so keep only the lower bound.
  let max = nums.length > 1 ? nums[1] : min;
  if (truncated && parts.length > 1) max = null;
  // Normalise a cut-off suffix so "$898K…", "$898K …" and "$898K p…" compare equal across frames.
  const rawNorm = truncated ? text : text.replace(/\s*(?:p\/?[a-z]?)?\s*(…|\.\.\.)$/i, '…');
  return { raw: rawNorm, min, max, per, truncated };
}

/** "16 (3)" → { apps: 16, subApps: 3 }, "0" → { apps: 0, subApps: 0 }, "-" → nulls */
function parseApps(s) {
  if (s == null) return { apps: null, subApps: null };
  const m = String(s).match(/^\s*(\d+)\s*(?:\((\d+)\))?\s*$/);
  if (!m) return { apps: null, subApps: null };
  return { apps: +m[1], subApps: m[2] ? +m[2] : 0 };
}

/** Numeric cell: "6.84" → 6.84, "85%" → 85, "-" → null, "1,234" → 1234 */
function parseNum(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const t = String(s).trim().replace(/,/g, '');
  if (!t || t === '-' || t === '—') return null;
  const m = t.match(/^-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

/** "1st", "2nd", "=" → number or null (null means "tied with the row above"). */
function parseRank(s) {
  if (typeof s === 'number') return s;
  const m = String(s || '').match(/\d+/);
  return m ? +m[0] : null;
}

module.exports = { plain, slug, parseDate, seasonFor, parseMoney, parseAmount, parseApps, parseNum, parseRank, pad };

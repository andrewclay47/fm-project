'use strict';
// Turn OCR text into numbers. OCR confuses a few letters with digits; we only map those inside
// otherwise-numeric text, so a real word never turns into a score.

const LOOKALIKE = { O: '0', o: '0', D: '0', Q: '0', l: '1', I: '1', i: '1', '|': '1', '!': '1', Z: '2', z: '2', S: '5', s: '5', B: '8', g: '9', q: '9' };

function clean(text) {
  return String(text || '').normalize('NFKC').replace(/[\u2012-\u2015\u2212]/g, '-').trim();
}

/** Map look-alike letters to digits, but only when the text is mostly digits already. */
function digitsOnly(text) {
  const t = clean(text).replace(/\s+/g, '');
  if (!t) return '';
  const mapped = [...t].map((c) => (/\d/.test(c) ? c : LOOKALIKE[c] ?? c)).join('');
  return mapped;
}

/** "1" → 1. Scores above 30 are a misread. */
function parseScore(text) {
  const t = digitsOnly(text);
  if (!/^\d{1,2}$/.test(t)) return null;
  const n = Number(t);
  return n <= 30 ? n : null;
}

/** Combined score box: "1 - 0", "1-0", "1:0", "1 0" → [1, 0]. */
function parseScorePair(text) {
  const t = clean(text);
  const m = t.match(/^\D{0,3}?([0-9OoIlSZB|]{1,2})\s*[-:–—.\s]\s*([0-9OoIlSZB|]{1,2})\D{0,3}$/);
  if (!m) return null;
  const a = parseScore(m[1]);
  const b = parseScore(m[2]);
  return a == null || b == null ? null : [a, b];
}

/**
 * Match clock: "34:12" → { minute: 34 }, "45+2" / "45:00 +2" → { minute: 45, extra: 2 },
 * "HT" / "Half Time" → { token: 'HT' }, "FT" / "Full Time" → { token: 'FT' }.
 * `display` is what the scoreboard shows: "34", "45+2".
 */
function parseClock(text) {
  const t = clean(text);
  if (!t) return null;
  const up = t.toUpperCase().replace(/[^A-Z]/g, '');
  if (/^(HT|HALFTIME|HALF)$/.test(up)) return { token: 'HT', display: 'HT' };
  if (/^(FT|FULLTIME|FULL|END)$/.test(up)) return { token: 'FT', display: 'FT' };
  const d = digitsOnly(t).replace(/['’`]/g, '');
  let m = d.match(/^(\d{1,3})(?::(\d{2}))?\+(\d{1,2})(?::\d{2})?$/);
  if (m) {
    const minute = Number(m[1]);
    const extra = Number(m[3]);
    if (minute > 130 || extra > 30) return null;
    return { minute, extra, display: `${minute}+${extra}` };
  }
  m = d.match(/^(\d{1,3})(?::(\d{2}))?$/);
  if (m) {
    const minute = Number(m[1]);
    if (minute > 130 || (m[2] && Number(m[2]) > 59)) return null;
    return { minute, extra: 0, display: String(minute) };
  }
  return null;
}

/** Comparable value for "has the clock moved forward?" (45+2 sorts between 45 and 46). */
function clockValue(c) {
  if (!c || c.minute == null) return null;
  return c.minute + Math.min(c.extra || 0, 30) / 31;
}

module.exports = { parseScore, parseScorePair, parseClock, clockValue, clean };

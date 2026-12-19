'use strict';
// Loose team-name matching for table scans: "Cordoba" → "Córdoba", "Sporting Gijón" → "S. Gijón",
// "FC Andorra" → "F.C. Andorra". Accent-, case- and punctuation-insensitive.

const PREFIX = /^(?:f\s*c|c\s*d|s\s*d|u\s*d|r\s*c\s*d|c\s*f|c\s*p|a\s*d|s\s*a\s*d)\s+/;

function normaliseTeam(name) {
  return String(name || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[._'’\-]/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(PREFIX, '')
    .trim();
}

/** Edit distance; swapping two neighbouring letters ("Almeira" / "Almeria") counts as one edit. */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let before = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (before && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cur[j] = Math.min(cur[j], before[j - 2] + 1);
      }
    }
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** 0..1, 1 = same after normalising. */
function similarity(a, b) {
  const x = normaliseTeam(a);
  const y = normaliseTeam(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
}

/** "r madrid b" fits "real madrid b": each word is the same or an initial of the other's word. */
function abbreviates(a, b) {
  const wa = normaliseTeam(a).split(' ');
  const wb = normaliseTeam(b).split(' ');
  if (wa.length !== wb.length || wa.length < 2) return false;
  let initials = 0;
  for (let i = 0; i < wa.length; i++) {
    const [s, l] = wa[i].length <= wb[i].length ? [wa[i], wb[i]] : [wb[i], wa[i]];
    if (s === l) continue;
    if (s.length === 1 && l.startsWith(s)) { initials++; continue; }
    return false;
  }
  return initials > 0;
}

/**
 * Best known team for a scanned name, or null when nothing is close enough or two teams are
 * equally close. Returns { team, score }.
 */
function matchTeam(name, known, { min = 0.8 } = {}) {
  const scored = (known || []).map((team) => ({ team, score: abbreviates(name, team) ? 0.95 : similarity(name, team) }))
    .sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score < min) return null;
  if (next && next.score === best.score && next.team !== best.team) return null;
  return best;
}

module.exports = { normaliseTeam, similarity, matchTeam, levenshtein };

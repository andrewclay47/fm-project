'use strict';
// Brief news blurbs from the portal: news headlines and the newsworthy inbox subjects.

const { plain } = require('../../lib/parse');
const { renameClub } = require('../util');

// Inbox items that are admin, not news.
const SKIP_INBOX = /^(match preparation|question from|.*training schedule|.*scouting|.*report:|.*board|.*meeting|fitness tests|two players in need|expectations for|.*key findings)/i;
// Portal lists are newest first; older items go stale fast, so keep only the latest few.
const MAX_CLUB = 6;
const MAX_LEAGUE = 2;
const NEWS_TAGS = /media|match|injur|transfer|contract|award|news|second division|cup/i;

/**
 * Squad players named in a headline. A surname only counts if the word before it isn't a
 * different first name ("Víctor Manuel Hernández" is not our Javi Hernández).
 */
function mentions(text, squad, clubWords) {
  const words = String(text).split(/\s+/).map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''));
  const ids = [];
  for (const p of squad) {
    const parts = String(p.name).split(/\s+/).map(plain);
    const last = parts[parts.length - 1];
    if (last.length < 3) continue;
    const i = words.findIndex((w) => plain(w.replace(/'s$/, '')) === last);
    if (i < 0) continue;
    const prev = i > 0 ? words[i - 1] : '';
    const prevPlain = plain(prev.replace(/'s$/, ''));
    const isOtherFirstName = /^\p{Lu}/u.test(prev) && !parts.includes(prevPlain) && !clubWords.has(prevPlain);
    if (!isOtherFirstName) ids.push(p.id);
  }
  return ids;
}

const topic = (text, tag) => (/injur/i.test(`${text} ${tag}`) ? 'injury'
  : /sign|transfer|join|bid|loan/i.test(`${text} ${tag}`) ? 'transfer'
    : /debut/i.test(text) ? 'debut'
      : /contract/i.test(`${text} ${tag}`) ? 'contract' : 'general');

module.exports = function news(ctx) {
  const { cur, config, fact } = ctx;
  const squad = cur.squad || [];
  const out = [];
  const items = [
    ...(cur.news || []).map((n, i) => ({ text: n.headline, tag: n.tag || '', path: `news[${i}]` })),
    ...(cur.inbox || [])
      .map((m, i) => ({ text: m.subject, tag: m.tag || '', path: `inbox[${i}]` }))
      .filter((m) => m.text && !SKIP_INBOX.test(m.text) && NEWS_TAGS.test(m.tag)),
  ].filter((x) => x.text && !/…$/.test(x.text.trim()));

  const clubWords = new Set([ctx.club, cur.club?.name, ...(config?.club?.aliases || [])]
    .filter(Boolean).flatMap((n) => n.split(/\s+/)).map((w) => plain(w)).filter(Boolean));
  let club = 0;
  let league = 0;
  for (const item of items) {
    const text = renameClub(item.text.trim(), cur, config);
    const subjects = mentions(item.text, squad, clubWords);
    const aboutUs = subjects.length > 0 || text.includes(ctx.club);
    if (aboutUs ? club >= MAX_CLUB : league >= MAX_LEAGUE) continue;
    const rank = aboutUs ? club++ : league++;
    const tp = topic(item.text, item.tag);
    const key = subjects.length ? `news:${subjects[0]}:${tp}` : `news:${plain(text).slice(0, 40)}`;
    out.push(fact('news', key, (aboutUs ? 76 : 40) - rank * 4, text, {
      subjects: subjects.length ? subjects : aboutUs ? ['club'] : [],
      sourcePaths: [item.path],
    }));
  }
  return out;
};

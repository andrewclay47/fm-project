'use strict';
// Chat polls: you start one on the phone, chat votes !1–!4 (one vote each, the latest counts),
// the stage shows live bars and holds the rotation until the poll ends, then shows the result
// for a few seconds. Pure poll state functions + createPolls() which wires them to the stage.

const DURATIONS = [0, 60, 120, 300];
const RESULT_MS = 10000;
const UPDATE_MS = 500;
const LOG_MAX = 50;

function newPoll(body = {}, now = Date.now()) {
  const question = String(body.question || '').trim().slice(0, 120);
  if (!question) throw new Error('Type a question');
  const options = (Array.isArray(body.options) ? body.options : []).map((o) => String(o || '').trim().slice(0, 40));
  if (options.length < 2 || options.length > 4) throw new Error('A poll needs 2 to 4 options');
  if (options.some((o) => !o)) throw new Error('Fill in every option (or remove the empty one)');
  const durationSec = DURATIONS.includes(Number(body.durationSec)) ? Number(body.durationSec) : 0;
  return {
    id: `poll-${now}`,
    question,
    options,
    votes: {}, // userId → option number (1-based); a new vote replaces the old one
    durationSec,
    startedAt: new Date(now).toISOString(),
    endsAt: durationSec ? new Date(now + durationSec * 1000).toISOString() : null,
    status: 'open',
  };
}

function vote(poll, userId, n) {
  if (!poll || poll.status !== 'open' || !userId) return poll;
  if (!Number.isInteger(n) || n < 1 || n > poll.options.length) return poll;
  if (poll.votes[userId] === n) return poll;
  return { ...poll, votes: { ...poll.votes, [userId]: n } };
}

function tally(poll) {
  const counts = poll.options.map(() => 0);
  for (const n of Object.values(poll.votes || {})) if (counts[n - 1] != null) counts[n - 1] += 1;
  const total = counts.reduce((a, b) => a + b, 0);
  const top = Math.max(...counts);
  const winners = total ? counts.map((c, i) => (c === top ? i + 1 : null)).filter(Boolean) : [];
  return { counts, total, pct: counts.map((c) => (total ? Math.round((c / total) * 100) : 0)), winners };
}

/** What the panel and the stage see: totals only, never who voted. */
function publicPoll(poll) {
  if (!poll) return null;
  const t = tally(poll);
  const closed = poll.status !== 'open';
  return {
    id: poll.id,
    question: poll.question,
    status: poll.status,
    startedAt: poll.startedAt,
    endsAt: poll.endsAt,
    endedAt: poll.endedAt || null,
    total: t.total,
    tie: closed && t.winners.length > 1,
    options: poll.options.map((label, i) => ({ n: i + 1, label, votes: t.counts[i], pct: t.pct[i], winner: closed && t.winners.includes(i + 1) })),
  };
}

function pollGraphic(poll) {
  const p = publicPoll(poll);
  return { type: 'poll', key: 'poll', title: p.question, poll: p };
}

function resultText(poll) {
  const p = publicPoll(poll);
  if (!p.total) return `Poll closed: ${p.question} (no votes)`;
  const win = p.options.filter((o) => o.winner);
  const lead = win.length > 1 ? `Tie: ${win.map((o) => o.label).join(' / ')}` : `${win[0].label} wins`;
  return `Poll closed: ${p.question} ${lead} (${win[0].pct}%, ${p.total} vote${p.total === 1 ? '' : 's'})`;
}

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };

function createPolls({ store, rotation, broadcast, say = () => false, clock = realClock, resultMs = RESULT_MS }) {
  let poll = null; // the open poll, or the closed one while its result is on screen
  let last = store.readState('poll-log', { polls: [] })?.polls?.[0] || null;
  let endTimer = null;
  let resultTimer = null;
  let updateTimer = null;
  let dirty = false;

  const save = () => store.saveState('poll', poll && poll.status === 'open' ? poll : null);
  const emit = () => broadcast('poll', { poll: publicPoll(poll), last });
  const clearTimers = () => {
    for (const t of [endTimer, resultTimer, updateTimer]) if (t) clock.clearTimeout(t);
    endTimer = resultTimer = updateTimer = null;
  };

  function armEnd() {
    if (endTimer) clock.clearTimeout(endTimer);
    endTimer = null;
    if (!poll?.endsAt) return;
    endTimer = clock.setTimeout(() => { endTimer = null; stop(); }, Math.max(0, Date.parse(poll.endsAt) - clock.now()));
  }

  // Live bars: at most two stage updates a second however fast chat votes.
  function scheduleUpdate() {
    dirty = true;
    if (updateTimer) return;
    updateTimer = clock.setTimeout(() => {
      updateTimer = null;
      if (!dirty || !poll) return;
      dirty = false;
      rotation.updateHeld(pollGraphic(poll));
      emit();
    }, UPDATE_MS);
  }

  function start(body) {
    if (poll && poll.status === 'open') { const e = new Error('A poll is already running: end it first'); e.status = 409; throw e; }
    const next = newPoll(body, clock.now());
    clearTimers();
    poll = next;
    save();
    rotation.hold(pollGraphic(poll));
    armEnd();
    emit();
    say(`Poll: ${poll.question} ${poll.options.map((o, i) => `!${i + 1} ${o}`).join(' · ')}`);
    return publicPoll(poll);
  }

  function castVote(userId, n) {
    if (!poll || poll.status !== 'open') return false;
    const next = vote(poll, String(userId), n);
    if (next === poll) return poll.votes[String(userId)] === n;
    poll = next;
    save();
    scheduleUpdate();
    return true;
  }

  function stop() {
    if (!poll || poll.status !== 'open') { const e = new Error('No poll is running'); e.status = 409; throw e; }
    clearTimers();
    poll = { ...poll, status: 'closed', endedAt: new Date(clock.now()).toISOString() };
    last = publicPoll(poll);
    const log = store.readState('poll-log', { polls: [] }) || { polls: [] };
    store.saveState('poll-log', { polls: [last, ...(log.polls || [])].slice(0, LOG_MAX) });
    save();
    rotation.updateHeld(pollGraphic(poll));
    emit();
    say(resultText(poll));
    resultTimer = clock.setTimeout(() => {
      resultTimer = null;
      poll = null;
      rotation.release();
      emit();
    }, resultMs);
    return last;
  }

  function cancel() {
    if (!poll) { const e = new Error('No poll is running'); e.status = 409; throw e; }
    clearTimers();
    poll = null;
    save();
    rotation.release();
    emit();
  }

  /** After a restart: carry on with a poll that was running (or close it if its time ran out). */
  function restore() {
    const saved = store.readState('poll', null);
    if (!saved || saved.status !== 'open' || !Array.isArray(saved.options)) return null;
    poll = { ...saved, votes: saved.votes || {} };
    rotation.hold(pollGraphic(poll));
    if (poll.endsAt && Date.parse(poll.endsAt) <= clock.now()) stop();
    else armEnd();
    return publicPoll(poll);
  }

  return {
    start, vote: castVote, stop, cancel, restore,
    isOpen: () => !!poll && poll.status === 'open',
    status: () => ({ poll: publicPoll(poll), last }),
    close: clearTimers,
  };
}

module.exports = { createPolls, newPoll, vote, tally, publicPoll, pollGraphic, resultText, DURATIONS };

'use strict';
// Chat polls: poll state, the timer, restart, and holding the graphics stage while a poll runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Rotation } = require('../src/graphics/rotation');
const { createPolls, newPoll, vote, tally, publicPoll, resultText } = require('../src/twitch/poll');
const { fakeClock } = require('./helpers/fake-clock');

const START = Date.parse('2026-12-20T20:00:00Z');

function memStore() {
  const state = {};
  return {
    state,
    readState: (k, fb = null) => (k in state ? JSON.parse(JSON.stringify(state[k])) : fb),
    saveState: (k, v) => { state[k] = JSON.parse(JSON.stringify(v)); },
  };
}

function setup({ store = memStore(), clock = fakeClock(START), started = true } = {}) {
  const shown = [];
  const rotation = new Rotation({
    build: (type, o) => ({ key: `${type}:${o.playerId || ''}`, title: type }),
    players: () => [{ id: 'a', weight: 1 }],
    settings: { showSec: 10, gapSec: 20 },
    clock,
  });
  for (const ev of ['show', 'hide', 'update']) rotation.on(ev, (g) => shown.push([ev, g.type, g.poll ? g.poll.total : null]));
  if (started) { rotation.start(); clock.advance(6000); }
  const events = [];
  const said = [];
  const polls = createPolls({ store, rotation, broadcast: (type, p) => events.push([type, p]), say: (t) => { said.push(t); return true; }, clock });
  return { store, clock, rotation, polls, shown, events, said };
}

test('poll state: validation, one vote per viewer (latest counts), tally, tie', () => {
  assert.throws(() => newPoll({ question: '', options: ['a', 'b'] }), /question/);
  assert.throws(() => newPoll({ question: 'Q', options: ['a'] }), /2 to 4/);
  assert.throws(() => newPoll({ question: 'Q', options: ['a', 'b', 'c', 'd', 'e'] }), /2 to 4/);
  assert.throws(() => newPoll({ question: 'Q', options: ['a', ' '] }), /Fill in every option/);
  let p = newPoll({ question: 'Formation?', options: ['3-5-2', '4-3-3', '4-2-3-1'], durationSec: 60 }, START);
  assert.equal(p.endsAt, new Date(START + 60000).toISOString());
  assert.equal(newPoll({ question: 'Q', options: ['a', 'b'], durationSec: 45 }).endsAt, null, 'only the offered lengths');
  p = vote(p, 'u1', 1);
  p = vote(p, 'u2', 2);
  p = vote(p, 'u1', 2); // changed their mind
  p = vote(p, 'u3', 9); // not an option
  assert.deepEqual(tally(p), { counts: [0, 2, 0], total: 2, pct: [0, 100, 0], winners: [2] });
  p = vote(p, 'u3', 1);
  p = vote(p, 'u4', 1);
  const closed = publicPoll({ ...p, status: 'closed' });
  assert.equal(closed.tie, true);
  assert.deepEqual(closed.options.filter((o) => o.winner).map((o) => o.label), ['3-5-2', '4-3-3']);
  assert.ok(!('votes' in closed), 'who voted never leaves the server');
  assert.match(resultText({ ...p, status: 'closed' }), /Tie: 3-5-2 \/ 4-3-3 \(50%, 4 votes\)/);
});

test('poll on the stage: holds the rotation, live bars, result, then the rotation carries on', () => {
  const s = setup();
  const p = s.polls.start({ question: 'Who starts up front?', options: ['Lima', 'Sibo'] });
  assert.equal(p.status, 'open');
  assert.equal(s.rotation.phase, 'held');
  assert.equal(s.rotation.current.type, 'poll');
  assert.match(s.said[0], /^Poll: Who starts up front\? !1 Lima · !2 Sibo$/);
  assert.throws(() => s.polls.start({ question: 'Another', options: ['a', 'b'] }), /already running/);

  // The rotation doesn't move on, however long the poll runs; queued graphics wait.
  s.rotation.queueNow({ type: 'player', playerId: 'a' });
  s.clock.advance(120000);
  assert.equal(s.rotation.current.type, 'poll');

  // Votes update the bars at most twice a second.
  for (let i = 0; i < 30; i++) s.polls.vote(`u${i}`, i % 3 === 0 ? 2 : 1);
  assert.equal(s.shown.filter(([e]) => e === 'update').length, 0);
  s.clock.advance(500);
  const updates = s.shown.filter(([e]) => e === 'update');
  assert.equal(updates.length, 1);
  assert.equal(updates[0][2], 30);

  const last = s.polls.stop();
  assert.deepEqual(last.options.map((o) => [o.label, o.votes, o.winner]), [['Lima', 20, true], ['Sibo', 10, false]]);
  assert.equal(s.polls.isOpen(), false);
  assert.equal(s.polls.vote('late', 2), false, 'no votes after the end');
  assert.match(s.said.at(-1), /Lima wins \(67%, 30 votes\)/);
  assert.equal(s.store.state['poll-log'].polls[0].question, 'Who starts up front?');
  assert.equal(s.store.state.poll, null, 'nothing left to restore');

  // Result for 10 s, then the stage is released and the queued player card is next.
  s.clock.advance(9000);
  assert.equal(s.rotation.current.type, 'poll');
  s.clock.advance(1000);
  assert.equal(s.rotation.held, null);
  s.clock.advance(2000);
  assert.equal(s.rotation.current?.type, 'player');
});

test('poll timer ends it; cancel drops it without a result', () => {
  const s = setup();
  s.polls.start({ question: 'Q?', options: ['a', 'b'], durationSec: 60 });
  s.polls.vote('u1', 2);
  s.clock.advance(59000);
  assert.equal(s.polls.isOpen(), true);
  s.clock.advance(1000);
  assert.equal(s.polls.isOpen(), false);
  assert.equal(s.polls.status().last.options[1].winner, true);
  s.clock.advance(10000);

  s.polls.start({ question: 'Again?', options: ['a', 'b'] });
  s.polls.cancel();
  assert.equal(s.rotation.held, null);
  assert.equal(s.polls.status().poll, null);
  assert.equal(s.polls.status().last.question, 'Q?', 'a cancelled poll leaves no result');
  assert.throws(() => s.polls.stop(), /No poll/);
});

test('a running poll survives a restart (and one whose time ran out is closed)', () => {
  const store = memStore();
  const a = setup({ store });
  a.polls.start({ question: 'Keep?', options: ['yes', 'no'], durationSec: 120 });
  a.polls.vote('u1', 1);
  a.polls.close();

  const b = setup({ store, clock: fakeClock(START + 30000) });
  const p = b.polls.restore();
  assert.equal(p.total, 1);
  assert.equal(b.rotation.current.type, 'poll');
  b.clock.advance(90000);
  assert.equal(b.polls.isOpen(), false, 'the timer carried on from where it was');

  store.saveState('poll', { ...newPoll({ question: 'Old', options: ['a', 'b'], durationSec: 60 }, START) });
  const c = setup({ store, clock: fakeClock(START + 600000) });
  c.polls.restore();
  assert.equal(c.polls.isOpen(), false);
  assert.equal(c.polls.status().last.question, 'Old');
});

test('stage hold: a goal alert hides the poll and it comes back; hide-now leaves it up', () => {
  const s = setup();
  s.polls.start({ question: 'Q?', options: ['a', 'b'] });
  s.rotation.pauseFor(9000); // goal celebration
  assert.equal(s.rotation.current, null);
  s.clock.advance(9000 + 2500);
  assert.equal(s.rotation.current.type, 'poll', 'back after the goal');
  assert.equal(s.rotation.queue.length, 0, 'not queued a second time');
  s.rotation.hideNow();
  assert.equal(s.rotation.current.type, 'poll');
  s.polls.cancel();
  s.clock.advance(25000);
  assert.notEqual(s.rotation.current?.type, 'poll');
});

test('a poll takes over at once during a chant banner, but waits for a goal celebration', () => {
  const s = setup();
  s.rotation.pauseFor(6000, { banner: true });
  s.polls.start({ question: 'Q?', options: ['a', 'b'] });
  assert.equal(s.rotation.current.type, 'poll', 'banners sit top centre: no need to wait');
  s.polls.cancel();
  s.clock.advance(30000);
  s.rotation.pauseFor(9000); // goal
  s.polls.start({ question: 'Q2?', options: ['a', 'b'] });
  assert.equal(s.rotation.current, null);
  s.clock.advance(9000 + 2500);
  assert.equal(s.rotation.current.type, 'poll');
});

test('a poll started before the rotation starts shows once it does', () => {
  const s = setup({ started: false });
  s.polls.start({ question: 'Q?', options: ['a', 'b'] });
  assert.equal(s.rotation.current, null);
  s.rotation.start();
  s.clock.advance(5000);
  assert.equal(s.rotation.current.type, 'poll');
});

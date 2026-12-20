// Stage overlay: one graphic at a time, bottom-right above the fact ticker.
(function () {
  'use strict';
  const { esc, ord } = Overlay;
  const root = document.getElementById('stage');
  if (!root) return;

  const chips = (form) => `<span class="chips">${(form || []).slice(-5).map((r) => `<span class="chip ${esc(r)}">${esc(r)}</span>`).join('')}</span>`;
  const head = (kicker, title, sub, extra = '') => `
    <div class="card-head"><div><div class="kicker">${esc(kicker)}</div><h2 class="card-title">${esc(title)}</h2>${sub ? `<div class="card-sub">${esc(sub)}</div>` : ''}</div>${extra}</div>`;
  const fmtDate = (iso) => {
    if (!iso) return '';
    const d = new Date(`${iso}T12:00:00Z`);
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  };

  const R = {
    player(g) {
      const p = g.player;
      const sub = [p.position, p.age != null ? `${p.age} yrs` : null, p.nationality].filter(Boolean).join(' · ');
      return `
        <div class="card-head"><div class="head-row">${p.number != null ? `<div class="num">${esc(p.number)}</div>` : ''}
          <div><div class="kicker">${p.inXi ? 'In the XI' : 'Squad'}</div><h2 class="card-title">${esc(p.name)}</h2><div class="card-sub">${esc(sub)}</div></div></div></div>
        <div class="card-body stagger">
          <div class="tiles">${g.stats.map((s) => `<div class="tile"><b>${esc(s.value)}</b><span>${esc(s.label)}</span></div>`).join('')}</div>
          ${g.lines.length ? `<ul class="lines">${g.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
        </div>
        ${g.requestedBy ? `<div class="card-foot asked">!stats from <b>${esc(g.requestedBy)}</b></div>`
          : g.value ? `<div class="card-foot">Valued at ${esc(g.value)}</div>` : ''}`;
    },

    poll(g) {
      const p = g.poll;
      const closed = p.status !== 'open';
      const lead = closed ? (p.total ? (p.tie ? "It's a tie" : 'Result') : 'No votes') : 'Vote in chat';
      return `${head(closed ? 'Poll closed' : 'Chat poll', p.question, null, closed ? '' : '<span class="tag live">Live</span>')}
        <div class="card-body"><div class="poll-lead">${esc(lead)}</div>${pollRows(p)}</div>
        <div class="card-foot poll-foot"><span data-total>${p.total} vote${p.total === 1 ? '' : 's'}</span><span data-left>${closed ? '' : esc(pollLeft(p))}</span></div>`;
    },

    team(g) {
      const c = g.club;
      return `${head('Club', c.name, `${ord(c.pos)} of ${c.teams} · ${c.pts} pts`, chips(c.form))}
        <div class="card-body stagger">
          <div class="tiles">${[['P', c.played], ['W', c.w], ['D', c.d], ['L', c.l], ['GF', c.gf], ['GA', c.ga]]
            .map(([k, v]) => `<div class="tile"><b>${esc(v ?? '–')}</b><span>${k}</span></div>`).join('')}</div>
          ${g.lines.length ? `<ul class="lines">${g.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
        </div>`;
    },

    leaders(g) {
      const max = Math.max(...g.rows.map((r) => r.value));
      return `${head('This season', g.title)}
        <div class="card-body"><table class="rows"><tbody class="stagger-rows">${g.rows.map((r, i) => `
          <tr><td class="pos">${i + 1}</td><td class="grow">${esc(r.name)}<div class="bar" style="width:${Math.round((r.value / max) * 100)}%;animation-delay:${300 + i * 80}ms"></div></td>
          <td class="n" style="font-size:32px;font-weight:600;color:var(--secondary)">${esc(r.value)}</td></tr>`).join('')}</tbody></table></div>
        ${g.footer ? `<div class="card-foot">${esc(g.footer)}</div>` : ''}`;
    },

    form(g) {
      return `${head('Last 5', g.title, g.summary)}
        <div class="card-body"><table class="rows"><tbody>${g.games.slice().reverse().map((r) => `
          <tr><td><span class="chip ${esc(r.outcome)}">${esc(r.outcome)}</span></td>
          <td class="pos" style="color:var(--muted)">${r.venue === 'H' ? 'H' : 'A'}</td>
          <td class="grow">${esc(r.opponent)}</td>
          <td class="n" style="font-weight:600">${esc(r.us)}–${esc(r.them)}${r.note ? ` <small style="font-size:15px;color:var(--muted)">${esc(r.note)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    },

    xi(g) {
      // Our goal at the bottom: y from the slot map (0 = attack, 1 = own goal), stretched to use the
      // whole pitch so neighbouring lines don't collide.
      const ys = g.players.map((p) => p.y);
      const minY = Math.min(...ys); const maxY = Math.max(...ys);
      const top = (y) => (maxY > minY ? 6 + ((y - minY) / (maxY - minY)) * 83 : 50);
      const dots = g.players.map((p) => `<div class="dot" style="left:${(6 + p.x * 88).toFixed(1)}%;top:${top(p.y).toFixed(1)}%"><i>${esc(p.number ?? '')}</i><span>${esc(p.short)}</span></div>`).join('');
      const lines = `<div class="ln" style="left:-2px;right:-2px;top:50%;height:0"></div>
        <div class="ln" style="left:50%;top:50%;width:110px;height:110px;margin:-55px 0 0 -55px;border-radius:50%"></div>
        <div class="ln" style="left:25%;right:25%;bottom:-2px;height:70px"></div>
        <div class="ln" style="left:25%;right:25%;top:-2px;height:70px"></div>`;
      return `${head(g.formation || 'Formation', g.title)}
        <div class="card-body"><div class="pitch">${lines}${dots}</div>
        ${g.subs.length ? `<div class="subs"><span class="kicker" style="font-size:14px">Bench</span>&nbsp; ${g.subs.map(esc).join(' · ')}</div>` : ''}</div>`;
    },

    table(g, kicker = 'League table') {
      return `${head(kicker, g.title, null, g.provisional ? '<span class="tag">Provisional</span>' : '')}
        <div class="card-body">${g.change ? move(g.change) : ''}<table class="rows">
          <thead><tr><th></th><th class="l">Team</th><th>P</th><th>GD</th><th>Pts</th></tr></thead>
          <tbody>${g.rows.map((r) => `
          <tr class="${r.ours ? 'ours' : ''} ${r.zone ? `zone-${r.zone}` : ''}"><td class="pos">${r.pos}</td><td class="grow">${esc(r.team)}</td>
          <td class="n">${esc(r.played)}</td><td class="n">${r.gd > 0 ? '+' : ''}${esc(r.gd)}</td><td class="n" style="font-weight:600">${esc(r.pts)}</td></tr>`).join('')}</tbody></table></div>
        ${g.change && g.provisional ? '<div class="card-foot">Other results this round not in yet</div>' : ''}`;
    },

    fact(g) {
      return `${head(g.fact.badge, 'Did you know?')}<div class="card-body"><div class="fact-text">${esc(g.fact.text)}</div></div>`;
    },

    nextFixture(g) {
      const f = g.fixture;
      const side = (name, info) => `<div class="side"><b>${esc(name)}</b>${info ? `<span>${ord(info.pos)} · ${esc(info.pts)} pts</span>${chips(info.form)}` : ''}</div>`;
      const usInfo = g.us; const themInfo = g.them;
      const homeInfo = f.venue === 'H' ? usInfo : themInfo;
      const awayInfo = f.venue === 'H' ? themInfo : usInfo;
      const when = [fmtDate(f.date), f.time, f.competition].filter(Boolean).join(' · ');
      const last = g.lastMeeting ? `Last meeting: ${g.lastMeeting.us}–${g.lastMeeting.them} ${g.lastMeeting.outcome === 'W' ? 'win' : g.lastMeeting.outcome === 'L' ? 'defeat' : 'draw'} (${g.lastMeeting.venue === 'H' ? 'home' : 'away'})` : null;
      return `${head(g.title, f.venue === 'H' ? 'Home' : 'Away', when)}
        <div class="card-body"><div class="versus">${side(g.home, homeInfo)}<div class="v">V</div>${side(g.away, awayInfo)}</div></div>
        ${last ? `<div class="card-foot">${esc(last)}</div>` : ''}`;
    },

    tableUpdate(g) { return R.table(g, 'Table update'); },
  };
  R.topScorers = R.leaders;
  R.topAssisters = R.leaders;

  function pollRows(p) {
    return `<div class="poll-rows">${p.options.map((o) => `
      <div class="poll-row ${o.winner ? 'win' : ''}" data-n="${o.n}"><div class="bar" style="width:${o.pct}%"></div>
        <span class="key">!${o.n}</span><span class="label">${esc(o.label)}</span><span class="pct">${o.pct}%</span></div>`).join('')}</div>`;
  }
  function pollLeft(p) {
    if (!p.endsAt || p.status !== 'open') return '';
    const s = Math.max(0, Math.round((Date.parse(p.endsAt) - Date.now()) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  /** Live poll: move the bars and numbers in place, no re-entry animation. */
  function updatePoll(el, g) {
    const p = g.poll;
    const head = el.querySelector('.card-head');
    const closedNow = p.status !== 'open';
    if (closedNow && !el.classList.contains('closed')) { el.classList.add('closed'); el.innerHTML = R.poll(g); return; }
    for (const o of p.options) {
      const row = el.querySelector(`.poll-row[data-n="${o.n}"]`);
      if (!row) { el.innerHTML = R.poll(g); return; }
      row.querySelector('.bar').style.width = `${o.pct}%`;
      row.querySelector('.pct').textContent = `${o.pct}%`;
    }
    const t = el.querySelector('[data-total]');
    if (t) t.textContent = `${p.total} vote${p.total === 1 ? '' : 's'}`;
    if (head) el.dataset.endsAt = p.endsAt || '';
  }
  setInterval(() => {
    if (!currentEl || !currentG || currentG.type !== 'poll') return;
    const n = currentEl.querySelector('[data-left]');
    if (n && currentG.poll.status === 'open') n.textContent = pollLeft(currentG.poll);
  }, 1000);

  function move(c) {
    if (!c || c.from == null || c.to == null) return '';
    const d = c.from - c.to;
    const cls = d > 0 ? 'up' : d < 0 ? 'down' : 'same';
    const arrow = d > 0 ? '▲' : d < 0 ? '▼' : '●';
    const words = d > 0 ? `Up ${d} to ${ord(c.to)}` : d < 0 ? `Down ${-d} to ${ord(c.to)}` : `Stay ${ord(c.to)}`;
    return `<div class="move"><span class="arrow ${cls}">${arrow}</span><span>${esc(words)}</span></div>`;
  }

  let currentEl = null;
  let currentId = null;
  let currentG = null;

  function show(g) {
    const render = R[g.type];
    if (!render) return;
    hide();
    const el = document.createElement('div');
    el.className = `card enter type-${g.type}`;
    el.innerHTML = render(g);
    root.appendChild(el);
    currentEl = el;
    currentId = g.id;
    currentG = g;
  }

  function update(g) {
    if (!currentEl || g.id !== currentId) { show(g); return; }
    currentG = g;
    if (g.type === 'poll') updatePoll(currentEl, g);
    else currentEl.innerHTML = R[g.type](g);
  }

  function hide(id) {
    if (!currentEl || (id && id !== currentId)) return;
    const el = currentEl;
    currentEl = null;
    currentId = null;
    currentG = null;
    el.classList.remove('enter');
    el.classList.add('leave');
    setTimeout(() => el.remove(), 420);
  }

  Overlay.on('hello', (m) => { if (m.graphic) show(m.graphic); else hide(); });
  Overlay.on('graphic', (m) => {
    if (m.action === 'show') show(m.graphic);
    else if (m.action === 'update') update(m.graphic);
    else hide(m.graphic && m.graphic.id);
  });
  // A poll held on the stage stays up under chant/info banners (they sit top centre).
  Overlay.on('alert', (m) => { if (!(currentG && currentG.held && m.alert && m.alert.kind !== 'goal')) hide(); });
  window.StageRender = R; // used by the control panel preview later
})();

// Checks the app against its state-machine models, plus scheduling invariants.
// Run from the repository root:  node tests/run.js   (needs Playwright: npm i playwright)
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const SM = require('./state-machines.js');

const root = path.resolve(__dirname, '..');
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': p.endsWith('.html') ? 'text/html' : p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});

let fails = 0, checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) { fails++; console.log('  FAIL', msg); } };
// A small seeded random generator, so a failing walk can be replayed.
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/index.html`;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  const load = async profile => {
    await page.evaluate(p => { localStorage.clear(); localStorage.setItem('fpp:profile', JSON.stringify(p)); }, profile);
    await page.reload();
    await page.waitForFunction(() => typeof M !== 'undefined' && M);
  };

  // ---------- 1. The clock against its model ----------
  console.log('Clock: random walks against the model');
  await load({ athlete: 'hybrid' });
  for (let w = 0; w < 300; w++) {
    const R = rng(1000 + w);
    const durs = Array.from({ length: 1 + Math.floor(R() * 8) }, () => R() < 0.3 ? 0 : 1000 * (1 + Math.floor(R() * 20)));
    let model = SM.clockModel(durs), now = 1e6;
    const events = [];
    for (let k = 0; k < 60; k++) {
      const r = R();
      now += Math.floor(R() * 6000);
      const e = r < 0.12 ? { t: 'start' } : r < 0.22 ? { t: 'pause' } : r < 0.32 ? { t: 'resume' } : r < 0.6 ? { t: 'tick' } : r < 0.72 ? { t: 'next' } : r < 0.8 ? { t: 'back' }
        : r < 0.88 ? { t: 'check', k: Math.floor(R() * durs.length), v: R() < 0.5 } : r < 0.94 ? { t: 'vary', k: Math.floor(R() * durs.length), v: 1, dur: R() < 0.3 ? 0 : 1000 * (1 + Math.floor(R() * 10)) } : { t: 'restart' };
      events.push({ ...e, now });
    }
    const appStates = await page.evaluate(([durs, events]) => {
      let c = clockNew('2026-01-01|', durs.map(d => d ? { duration: d / 1000 } : { open: true, duration: 30 }));
      return events.map(e => (c = clockStep(c, e), { st: c.st, i: c.i, acc: c.acc, t0: c.t0, checks: c.checks, durs: c.durs }));
    }, [durs, events]);
    let prev = model, bad = null;
    events.forEach((e, k) => {
      model = SM.modelStep(model, e);
      const app = SM.fromApp(appStates[k]);
      const same = JSON.stringify([app.phase, app.pos, app.banked, app.since, app.ticked, app.durs]) === JSON.stringify([model.phase, model.pos, model.banked, model.since, model.ticked, model.durs]);
      const inv = SM.clockInvariants(app, prev, e);
      if (e.t === 'tick' && !SM.tickInvariant(app, e.now)) inv.push('tick left a finished interval running');
      if (!bad && (!same || inv.length)) bad = `walk ${w}, step ${k} (${e.t}): ${same ? '' : 'differs from model; '}${inv.join(', ')}`;
      prev = model;
    });
    ok(!bad, bad);
  }

  // ---------- 2. Starting on any weekday ----------
  console.log('Plan weeks start on any weekday');
  for (let back = 0; back < 7; back++) {
    for (const wk of [1, 2, 5]) {
      const r = await page.evaluate(([back, wk]) => {
        const t = new Date(); t.setDate(t.getDate() - back - (wk - 1) * 7);
        P.planStart = isoDate(t); renderOutputs();
        const plan = planWeek(M, wk), ord = inOrder(plan);
        const first = new Date(M.planStart); first.setDate(first.getDate() + (wk - 1) * 7);
        const dates = ord.map((d, k) => { const x = new Date(first); x.setDate(x.getDate() + k); return d.date === isoDate(x); });
        const nos = ord.flatMap(d => d.sessions.map(s => s.no));
        return { week: M.todayWeek, off: offOf(M.todayIdx), dates: dates.every(Boolean), nos: nos.every((n, i) => n === i + 1), startWd: M.startWd };
      }, [back, wk]);
      ok(r.week === wk && r.off === back, `start ${back} days ago, week ${wk}: today is week ${r.week} day ${r.off + 1}`);
      ok(r.dates, `week ${wk} days follow on from the start date`);
      ok(r.nos, `sessions numbered in order in week ${wk}`);
    }
  }

  // ---------- 3. IntervalTimer files don't name weekdays or dates ----------
  console.log('IntervalTimer exports are generic');
  const names = await page.evaluate(() => {
    P.planStart = isoDate(new Date()); renderOutputs();
    const f = folderFile(out => weekFolder(2, null, out));
    const one = routinesFile(PLAN.days.flatMap(d => d.sessions).map(s => sessionToRoutine(s, routineName(s, 1), '#fff')));
    const d = PLAN.days.find(x => x.sessions.length);
    return [...f.folders.map(x => x.name), ...f.routines.map(x => x.name), ...one.routines.map(x => x.name), ...dayRoutines(d, 1, dayTimeline(d, M, d.sessions)).routines.map(x => x.name)];
  });
  const weekday = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(day)?\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|\d{4}-\d\d-\d\d/;
  const named = names.filter(n => weekday.test(n));
  ok(!named.length, `names with weekdays or dates: ${named.slice(0, 3).join('; ')}`);

  // ---------- 4. Days with family, time blocks and kits ----------
  console.log('Scheduling: random households');
  for (let h = 0; h < 40; h++) {
    const R = rng(77 + h), pick = a => a[Math.floor(R() * a.length)];
    const kids = Array.from({ length: 1 + Math.floor(R() * 3) }, () => ({ age: Math.floor(R() * 17) }));
    const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const bs = 6 * 60 + Math.floor(R() * 14) * 60;
    const profile = {
      athlete: pick(['marathon', 'hybrid', 'court', 'sprinter', 'climber']), days: [0, 1, 2, 3, 4, 5, 6].filter(() => R() < 0.7), doubles: R() < 0.3,
      sessionTime: pick(['06:00', '07:00', '12:00', '17:30', '19:00']), wake: pick(['05:30', '06:00', '06:30', '07:00']), minutes: pick([30, 45, 60, 90]),
      planStart: (() => { const t = new Date(); t.setDate(t.getDate() - Math.floor(R() * 20)); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; })(),
      desk: R() < 0.7, fam: { on: R() < 0.8, kids, partner: R() < 0.5, travel: pick([0, 10, 20]), kidMeals: pick(['steal', 'own', 'off']) },
      blocks: R() < 0.7 ? [{ id: 'x', name: 'Block', days: [0, 1, 2, 3, 4], s: hhmm(bs), e: hhmm(bs + 30 + Math.floor(R() * 4) * 30) }] : [],
      kits: R() < 0.5 ? [{ id: 'g', name: 'Gym', equip: 2, bar: true }, { id: 't', name: 'Travel', equip: 0, bar: false }] : [], kitDays: { 2: 'g', 5: 't' },
    };
    await load(profile);
    const res = await page.evaluate(() => {
      const errs = [];
      for (const d of inOrder(PLAN)) {
        const tl = dayTimeline(d, M, d.sessions), wake = tl.wake, bed = tl.bed;
        const fixed = tl.ev.filter(x => x.kind === 'block' || (LIFE_KINDS.has(x.kind) && x.fam && !Array.isArray(x.fam.at?.(famCtx(d, wake, bed)))));
        const life = tl.ev.filter(x => LIFE_KINDS.has(x.kind));
        for (const x of tl.ev) {
          if (!['sleep', 'wake', 'block'].includes(x.kind) && x.s < wake) errs.push(`${d.date} ${x.kind} ${x.title} before waking`);
          if (x.kind === 'train') {
            const hit = fixed.find(b => x.s < b.e && b.s < x.e);
            // Allowed only if there was nowhere else to put it.
            const busy = lifeFixed(d, wake, bed, weekOfDate(d.date)).map(b => ({ s: b.s, e: b.e }));
            if (P.desk && P.workDays.includes(d.idx)) busy.push({ s: toMin(P.workStart), e: toMin(P.workEnd) });
            tl.ev.filter(y => y.kind === 'train' && y !== x).forEach(y => busy.push({ s: y.s, e: y.e }));
            if (hit && nearestFree(x.s, x.e - x.s, busy, wake + 10, bed - 30, 10, 15) !== null) errs.push(`${d.date} training ${hm(x.s)} overlaps ${hit.title}`);
            if (hit && !x.clash) errs.push(`${d.date} training clash not shown`);
          }
          if (x.kind === 'meal' && !x.meal.fam) { const hit = tl.ev.find(b => b.kind === 'block' && x.s >= b.s && x.s < b.e); if (hit) errs.push(`${d.date} meal ${hm(x.s)} inside ${hit.title}`); }
        }
        // Flexible family jobs never overlap anything else that takes your time.
        for (const x of life.filter(y => y.fam && Array.isArray(y.fam.at?.(famCtx(d, wake, bed))))) {
          const hit = tl.ev.find(b => b !== x && ['train', 'meal', 'prep', ...LIFE_KINDS].includes(b.kind) && x.s < b.e && b.s < x.e);
          if (hit) errs.push(`${d.date} ${x.title} ${hm(x.s)} overlaps ${hit.title} ${hm(hit.s)}`);
          if (P.desk && P.workDays.includes(d.idx) && x.s < toMin(P.workEnd) && toMin(P.workStart) < x.e && !x.fam.adult) {
            // in work hours only if it was the fallback (outside its window)
          }
          if (!x.fam.adult && x.e > famCtx(d, wake, bed).kidBed + 60) errs.push(`${d.date} ${x.title} after the kids' bedtime`);
        }
        // Focus blocks never overlap family jobs or time blocks.
        for (const w of tl.ev.filter(y => y.kind === 'work')) { const hit = life.find(b => w.s < b.e && b.s < w.e); if (hit) errs.push(`${d.date} focus ${hm(w.s)} overlaps ${hit.title}`); }
        // Each session is built for the kit of its day.
        for (const s of d.sessions) for (const b of s.blocks) if (b.kind === 'S') for (const it of b.items) {
          const k = kitFor(d);
          if (k.equip === 0 && LOADED.has(it.ex)) errs.push(`${d.date} ${it.ex} needs weights on a ${k.name} day`);
        }
      }
      return errs;
    });
    ok(!res.length, `household ${h}: ${res.slice(0, 3).join('; ')}`);
  }

  // ---------- 5. Missed sessions ----------
  console.log('Missed sessions: random histories');
  for (let h = 0; h < 60; h++) {
    const R = rng(500 + h);
    const back = 3 + Math.floor(R() * 45), stop = Math.floor(R() * back);
    await load({ athlete: ['marathon', 'hybrid', 'court'][h % 3], days: [0, 1, 2, 3, 4, 5, 6].filter(() => R() < 0.75), doubles: R() < 0.3,
      planStart: (() => { const t = new Date(); t.setDate(t.getDate() - back); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; })() });
    const res = await page.evaluate(([stop, seed]) => {
      let s = seed; const R = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
      const today = isoDate(new Date());
      P.trackFrom = P.planStart;
      // Train (mostly) until `stop` days ago, then nothing.
      for (let date = P.planStart; date < today; date = addDays(date, 1)) {
        const d = dayOfDate(date);
        if (!d) continue;
        for (const x of d.sessions) if (daysBetween(date, today) > stop && R() < 0.8) markDone(x.key, 'done', date);
      }
      P.trackFrom = P.planStart; save(); renderOutputs();
      const a = missedAdvice(M, today);
      const done = Object.values(P.doneOn).sort();
      const last = done.length ? done[done.length - 1] : P.trackFrom;
      const gap = daysBetween(last > P.trackFrom ? last : P.trackFrom, today);
      const out = { kind: a ? a.kind : null, gap, missed: a ? (a.missed || [...a.list, ...a.older]).length : 0, errs: [] };
      if (a && a.kind === 'sessions') {
        const moved = new Set();
        for (const x of a.list) {
          if (!x.to) continue;
          if (x.to < today) out.errs.push('moves into the past');
          if (weekOfDate(x.to) !== weekOfDate(x.date)) out.errs.push('moves out of its plan week');
          if (moved.has(x.to)) continue; // each is offered on its own; only one is taken
          // Take the move and check the new week.
          P.moves.push({ key: x.s.key, to: x.to }); renderOutputs();
          const d = dayOfDate(x.to);
          if (!d.sessions.some(y => y.key === x.s.key)) out.errs.push('moved session not on its new day');
          if (d.sessions.filter(y => y.movedFrom).length > 1) out.errs.push('two moved sessions on one day');
          if (x.s.hard) for (const k of [-1, 1]) { const n = dayOfDate(addDays(x.to, k)); if (n && n.sessions.some(y => y.hard && y.key !== x.s.key && P.done[y.key] !== 'skip')) out.errs.push(`hard session moved next to a hard day (${x.to})`); }
          if (d.sessions.filter(y => y.key !== x.s.key).some(y => y.hard) && x.s.hard) out.errs.push('hard moved onto a hard day');
          P.moves.pop(); renderOutputs();
          moved.add(x.to);
        }
      }
      if (a && (a.kind === 'repeat' || a.kind === 'restart')) {
        restartAt(a.week, 0.9); renderOutputs();
        if (M.todayWeek !== a.week || offOf(M.todayIdx) !== 0) out.errs.push(`after ${a.kind}, today is week ${M.todayWeek} day ${offOf(M.todayIdx) + 1}`);
        if (missedAdvice(M, today)) out.errs.push(`still advising after ${a.kind}`);
        if (a.kind === 'restart' && (a.week - 1) % 4) out.errs.push('restart is not at the start of a block');
      }
      return out;
    }, [stop, 900 + h]);
    const want = SM.adviceKind(res.gap, res.missed);
    ok(res.kind === want, `history ${h}: gap ${res.gap}, ${res.missed} missed: advice ${res.kind}, model says ${want}`);
    ok(!res.errs.length, `history ${h}: ${res.errs.join('; ')}`);
  }

  // ---------- 6. Stepping through days, and the warnings tabs ----------
  console.log('Day stepping and warnings');
  for (let back = 0; back <= 20; back += 4) {
    const start = new Date(); start.setDate(start.getDate() - back);
    const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await load({ athlete: 'hybrid', planStart: iso(start), trackFrom: iso(start), meds: ['stim', 'vilox', 'atomox'] });
    const res = await page.evaluate(() => {
      const out = [], click = sel => document.querySelector(sel).click();
      click('[data-tab=today]');
      // Back as far as it goes: never before the plan's first day.
      let guard = 0;
      while (!document.querySelector('[data-act=dayPrev]').disabled && guard++ < 40) click('[data-act=dayPrev]');
      out.push({ k: 'first', v: viewIso(), want: isoDate(M.planStart) < isoDate(new Date()) ? isoDate(M.planStart) : isoDate(new Date()) });
      // Then forward 16 days, across week ends; Timeline and Warnings follow the same day.
      for (let i = 0; i < 16; i++) {
        click('[data-act=dayNext]');
        const v = viewIso(), x = parseDate(v), w = weekOfDate(v);
        out.push({ k: 'today', v, label: document.querySelector('#todayTabs .daystep [data-go]').textContent, name: dayName(v), medn: document.querySelectorAll('#today .medn').length - document.querySelectorAll('#today .sess-body > .medn').length });
        click('[data-go="day:line"]');
        out.push({ k: 'line', v, week: VIEW.week, day: VIEW.day, w, idx: (x.getDay() + 6) % 7, head: document.querySelector('#dayPane b').textContent });
        const n = dayWarnings(v).n, tab = [...document.querySelectorAll('#dayTabs button')].find(b => b.dataset.go === 'day:warn');
        out.push({ k: 'warn', v, n, tab: tab ? tab.textContent : '' });
        click('#dayTabs [data-go="today:"]');
      }
      if (VIEW.vDate) { click('[data-act=dayToday]'); out.push({ k: 'back', v: VIEW.vDate }); }
      return out;
    });
    for (const r of res) {
      if (r.k === 'first') ok(r.v === r.want, `started ${back} days ago: stepping back stops at ${r.v}, expected ${r.want}`);
      if (r.k === 'today') ok(r.label === r.name, `${r.v}: tab says ${r.label}, expected ${r.name}`);
      if (r.k === 'line' && r.w >= 1) ok(r.week === r.w && r.day === r.idx, `${r.v}: Timeline shows week ${r.week} day ${r.day}, expected ${r.w}/${r.idx}`);
      if (r.k === 'warn') ok(r.n ? r.tab === `Warnings · ${r.n}` : r.tab === '', `${r.v}: warnings tab "${r.tab}" for ${r.n} warnings`);
      if (r.k === 'back') ok(r.v === null, 'Back to today clears the stepped day');
    }
  }
  // Medicine notes are written out on the Warnings tabs only, never as boxes on Today or Fuel.
  await page.evaluate(() => { document.querySelector('[data-tab=today]').click(); });
  ok(!(await page.$$eval('#today .medn, #dayPane .medn', a => a.filter(x => !/kit:|Moved|Family|Playground/.test(x.textContent)).length)), 'no medicine boxes on Today');
  for (const sub of ['today', 'meals', 'supps']) {
    const n = await page.evaluate(sub => { VIEW.sub.fuel = sub; renderFuel(); return document.querySelectorAll('#fuelPane .medn').length; }, sub);
    ok(n === 0, `no medicine boxes on Fuel ${sub}`);
  }
  const fw = await page.evaluate(() => { VIEW.sub.fuel = 'warn'; renderFuel(); return { notes: document.querySelectorAll('#fuelPane .note').length, tab: document.querySelector('[data-sub="fuel:warn"]')?.textContent }; });
  ok(fw.notes > 0 && /^Warnings · \d+$/.test(fw.tab || ''), `Fuel warnings tab lists notes (${fw.notes}, "${fw.tab}")`);

  ok(!errors.length, `page errors: ${errors.join('; ')}`);
  await browser.close(); server.close();
  console.log(`${checks - fails} of ${checks} checks passed`);
  process.exit(fails ? 1 : 0);
})();

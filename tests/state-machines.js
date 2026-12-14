// Reference models of the app's state machines, written separately from the app so
// the two can be checked against each other. Nothing here is loaded by the app.
//
// 1. The interval clock (clockStep in index.html)
//
//    idle --start--> run <--pause/resume--> pause
//    run  --tick (timed interval ends)-->  run (next interval, ticked) | done
//    run|pause --next--> run|pause (next interval) | done
//    run|pause --back--> same interval from 0, or the one before within 3 s
//    done --back--> pause on the last interval;  any --restart--> run at 0, unticked
//    check(k, v) and vary(k, v, dur) change one interval and never the state.
//
// 2. Missed sessions (missedAdvice in index.html), by days since the last session
//    done (the gap) once tracking is on:
//
//    gap < 10, nothing missed      -> on track (no advice)
//    gap < 10, sessions missed     -> per session: move (key sessions with a valid
//                                     day this plan week) or let go
//    10 <= gap < 28, missed        -> repeat the week last trained in, from today
//    gap >= 28, missed             -> restart that block from its first week, lighter
//    after repeat/restart          -> today is day 1 of that week; tracking restarts
'use strict';

// ---------- 1. Clock model ----------
// The state is written out longhand: phase, position, elapsed before the last
// resume, when it was resumed, ticks. It is deliberately not clockStep's code.
function clockModel(durs) {
  return { phase: 'idle', pos: 0, banked: 0, since: null, ticked: durs.map(() => false), durs: durs.slice() };
}
const elapsed = (s, now) => s.banked + (s.since === null ? 0 : now - s.since);
function modelStep(s0, e) {
  const s = { ...s0, ticked: s0.ticked.slice(), durs: s0.durs.slice() };
  const n = s.durs.length, now = e.now;
  const toDone = () => Object.assign(s, { phase: 'done', pos: n, banked: 0, since: null });
  const moveOn = carry => {
    s.pos += 1;
    if (s.pos === n) return toDone();
    s.banked = carry;
    s.since = s.phase === 'run' ? now : null;
  };
  const going = s.phase === 'run' || s.phase === 'pause';
  if (e.t === 'start') {
    if (s.phase !== 'idle') return s;
    if (n === 0) return toDone();
    return Object.assign(s, { phase: 'run', pos: 0, banked: 0, since: now });
  }
  if (e.t === 'restart') {
    s.ticked = s.ticked.map(() => false);
    if (n === 0) return toDone();
    return Object.assign(s, { phase: 'run', pos: 0, banked: 0, since: now });
  }
  if (e.t === 'pause') { if (s.phase === 'run') Object.assign(s, { banked: elapsed(s, now), since: null, phase: 'pause' }); return s; }
  if (e.t === 'resume') { if (s.phase === 'pause') Object.assign(s, { since: now, phase: 'run' }); return s; }
  if (e.t === 'tick') {
    // Timed intervals only; an open one (0) waits for next.
    while (s.phase === 'run' && s.durs[s.pos] > 0 && elapsed(s, now) >= s.durs[s.pos]) {
      const over = elapsed(s, now) - s.durs[s.pos];
      s.ticked[s.pos] = true;
      moveOn(over);
    }
    return s;
  }
  if (e.t === 'next') {
    if (!going) return s;
    if (s.durs[s.pos] === 0 || elapsed(s, now) >= s.durs[s.pos]) s.ticked[s.pos] = true;
    moveOn(0);
    return s;
  }
  if (e.t === 'back') {
    if (going) {
      if (elapsed(s, now) < 3000 && s.pos > 0) s.pos -= 1;
      s.banked = 0; s.since = s.phase === 'run' ? now : null;
    } else if (s.phase === 'done' && n > 0) Object.assign(s, { phase: 'pause', pos: n - 1, banked: 0, since: null });
    return s;
  }
  if (e.t === 'check') { if (e.k >= 0 && e.k < n) s.ticked[e.k] = !!e.v; return s; }
  if (e.t === 'vary') { if (e.k >= 0 && e.k < n) s.durs[e.k] = e.dur; return s; }
  return s;
}
// The app's run, in the model's words.
const fromApp = c => ({ phase: c.st, pos: c.i, banked: c.acc, since: c.t0, ticked: c.checks, durs: c.durs });
// What must hold after every step, whatever happened before.
function clockInvariants(s, prev, e) {
  const n = s.durs.length, errs = [];
  if (!(s.pos >= 0 && s.pos <= n)) errs.push('position out of range');
  if ((s.phase === 'done') !== (s.pos === n && (n > 0 || s.phase === 'done'))) errs.push('done exactly when past the last interval');
  if ((s.phase === 'run') !== (s.since !== null)) errs.push('a resume time only while running');
  if (s.banked < 0) errs.push('negative elapsed time');
  // The clock ticks off only intervals it ran through; anything else is by hand.
  if (prev && e) for (let k = 0; k < n; k++) {
    const ran = k >= prev.pos && (k < s.pos || k === prev.pos);
    if (!prev.ticked[k] && s.ticked[k] && !(e.t === 'check' ? k === e.k : (e.t === 'tick' || e.t === 'next') && ran)) errs.push(`interval ${k} ticked by ${e.t}`);
    if (prev.ticked[k] && !s.ticked[k] && !(e.t === 'restart' || (e.t === 'check' && k === e.k))) errs.push(`interval ${k} unticked by ${e.t}`);
  }
  return errs;
}
// Right after a tick, a running timed interval has time left.
const tickInvariant = (s, now) => !(s.phase === 'run' && s.durs[s.pos] > 0 && elapsed(s, now) >= s.durs[s.pos]);

// ---------- 2. Missed-session policy ----------
const GAP_REPEAT = 10, GAP_RESTART = 28;
function adviceKind(gap, missedCount) {
  if (!missedCount) return null;
  if (gap >= GAP_RESTART) return 'restart';
  if (gap >= GAP_REPEAT) return 'repeat';
  return 'sessions';
}

if (typeof module !== 'undefined') module.exports = { clockModel, modelStep, fromApp, clockInvariants, tickInvariant, elapsed, adviceKind, GAP_REPEAT, GAP_RESTART };

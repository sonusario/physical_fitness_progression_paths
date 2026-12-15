# Tests

`node tests/run.js` (needs Playwright: `npm i playwright`) serves the app, loads it in Chromium and checks:

1. **Clock**: 300 seeded random walks of start, pause, resume, tick, next, back, check, vary and restart, run through the app's `clockStep` and through the separate model in `state-machines.js`. Every state must match, and invariants hold after every step (done exactly past the last interval; a resume time only while running; only intervals the clock ran through get ticked; a tick never leaves a finished timed interval running).
2. **Any weekday**: plans started 0 to 6 days ago land today on the right week and day, dates follow on, sessions are numbered in order.
3. **Generic exports**: no weekday names or dates in IntervalTimer folder or routine names.
4. **Scheduling**: 40 random households (children, partner, school, time blocks, kits). Nothing before waking; training never overlaps a fixed block when a free window exists, and says so when it can't move; meals never inside your time blocks; flexible family jobs never overlap anything; children's jobs end by their bedtime; focus blocks never overlap family jobs; no weighted exercise on a bodyweight-kit day.
5. **Missed sessions**: 60 random training histories. The advice matches the model (gap under 10 days: per session; 10 to 27: repeat the week; 28+: restart the block), moves stay in the plan week and never into the past, a moved hard session never lands on or beside a hard day, and after repeat or restart today is day 1 of that week with no advice left.
6. **Day stepping and warnings**: for plans started 0 to 20 days ago, the Today arrows stop at the plan's first day, the tab names the day shown, Timeline follows the same week and day across week ends, the Warnings tab count matches the day's warnings (and the tab hides when there are none), Back to today returns, and medicine notes appear only on the Warnings tabs, not as boxes on Today or Fuel.

## The state machines

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> run: start
  run --> pause: pause
  pause --> run: resume
  run --> run: tick (timed interval ends, ticked) / next / back
  pause --> pause: next / back
  run --> done: tick or next past the last
  pause --> done: next past the last
  done --> pause: back
  idle --> run: restart
  run --> run: restart
  pause --> run: restart
  done --> run: restart
```

```mermaid
stateDiagram-v2
  [*] --> untracked
  untracked --> onTrack: tick a session (or switch tracking on)
  onTrack --> missed: a planned day passes without a tick (gap < 10)
  missed --> onTrack: move it / let it go / tick it
  onTrack --> repeatWeek: gap 10–27 days
  onTrack --> restartBlock: gap 28+ days
  repeatWeek --> onTrack: repeat the week from today (or carry on)
  restartBlock --> onTrack: restart the block, first week lighter (or carry on)
```

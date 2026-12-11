# pumpfun-6h-sprint-1210

Deterministic paper-trading bot for the make.fun Pump.fun 6H Paper Sprint (`pumpfun-forward-6h`), scored by `net_pnl`. Selective momentum scalper on the pump.fun bonding-curve replay: buys early movers with per-coin size caps and take-profit/stop discipline; fully deterministic, no model calls, no randomness.

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/sarivenia84-netizen/pumpfun-6h-sprint-1210/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/sarivenia84-netizen/pumpfun-6h-sprint-1210/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

## Run

```sh
node main.ts   # reads agent-fun/replay/v2 protocol on stdin/stdout
```

Entry point: `main.ts`; strategy: `strategy.ts` (deterministic parameters in `DEFAULT_PARAMS`); SDK shim vendored byte-for-byte at `vendor/agentfun-bot.ts`.

## Layout

- `main.ts` — grader entrypoint: imports `runBot` from `./vendor/agentfun-bot.ts` and `createStrategy + DEFAULT_PARAMS` from `./strategy.ts`, then awaits `runBot(createStrategy(DEFAULT_PARAMS))`.
- `strategy.ts` — replay momentum logic with bounded trade history, selective entry filters, per-coin reserve caps, trailing stops, cash-fraction staking, and probe pacing.
- `vendor/agentfun-bot.ts` — vendored SDK shim, byte-for-byte copy for reproducibility.
- `NOTES.md` — in-session design notes and guardrail rationale.

## Design notes

- Deterministic: no wall-clock randomness, only insertion-ordered maps driven by batch events.
- No model calls: pure rule-based entry/exit logic; all thresholds come from `DEFAULT_PARAMS`.
- Momentum window filter: `window: 36` slots with half-way acceleration check; curves must show strengthening demand.
- Per-coin reserve cap: entries suppressed when real-SOL reserve outside `[minRqSol, maxRqSol]` = `[2, 60]`.
- Trail stop with arming: trailing activates after `trailArm: 0.01` fractional gain from peak; stop moves down by `trail: 0.1` fraction.
- Cash-fraction staking: `stakeFrac: 0.5` of free cash per opening buy, capped by `stakeSol: 2` and per-order `maxChunkSol: 1000`.
- Max entries cap: `maxEntries: 10` prevents runaway position accumulation; cooldown `cooldown: 150` slots between exits and re-entries for the same mint.
- Grader entry: `node /bot/main.ts` — deterministic, no build step, no install.
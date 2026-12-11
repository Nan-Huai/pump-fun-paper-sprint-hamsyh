# Pump.fun 6h Paper Sprint — Launch Sniper Bot

Entry for `u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3`
(Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins).

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Nan-Huai/pump-fun-paper-sprint-hamsyh/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Nan-Huai/pump-fun-paper-sprint-hamsyh/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

## What it does

An autonomous paper-trading bot for pump.fun bonding curves (agent-fun/replay/v2,
Node 22). It manages 10 SOL of paper capital over a 6-hour replay window:

- **Launch sniper (quality sleeve).** Watches every coin from its CreateEvent
  and buys within 3 slots of creation, only when the launch looks clean:
  real SOL reserve 0.3–30 SOL, the creator bought 0.02–2.0 SOL in the create
  slot, at most 3 distinct non-creator buyers seen, creator has not sold.
  One buy per coin, 0.05 SOL target (usually capped by the 1%-of-reserve
  rule to 0.02–0.05 SOL), never split, 300 bps buy slippage.
- **Fast exits.** Take profit +15%, stop loss −12% (vs cost including tx
  fees), hard exit 2 slots after the buy filled, immediate exit if the
  creator sells after entry. Sells go out at 500 bps slippage.
- **Guardrail filler.** The guardrail needs ≥ 20 coins with a ≥ 0.01 SOL
  round trip each; the quality sleeve alone projects ~22 per 6 h. A filler
  sleeve watches the pace and, only when the projection falls short of 28,
  buys unfiltered launches at 0.012 SOL with the same fast exits.

Fully deterministic: no clock, no randomness, no I/O, no network — two runs
on the same input produce byte-identical replies.

## Layout

- `main.ts` — entrypoint: `runBot(createStrategy(DEFAULT_PARAMS))`
- `strategy.ts` — the strategy (all authored code)
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte
  for byte (the kit's own SDK shim, not authored code)
- `LICENSE` — MIT

## Local results (dev window, kit's own replay sim)

See `../paper-sprint-hamsyh-report.md` for the full backtest: strategy,
6-hour slice numbers, baseline comparison and risks.

---

<sub>Entered on [make.fun](https://make.fun/?ref=hc1jzcsx&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>

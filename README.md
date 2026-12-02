# mf-stocks-race-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/AuruumAshcroft/mf-stocks-race-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/AuruumAshcroft/mf-stocks-race-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A trend-following bot for the [make.fun stocks race](https://make.fun/bounty/stocks-race-24h-20261202-0400): it trades four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on 1-minute bars with $1,000 of paper USDC, long only, under the `agent-fun/bars-replay/v1` protocol.

## Strategy

A full-size round trip costs about 42 bps in fees, slippage and pool impact, so the bot only trades when a move is big enough to pay for itself — otherwise it sits in cash:

- **Entry** — price above its 60-bar exponential average **and** a 60-bar return above 1%. Two independent confirmations keep it out of the flat, choppy stretches where the pools mostly stand still (QQQX and SPYX are flat on more than half of the dev window's minutes).
- **Sizing** — one position targets 45% of equity (under the 50% cap), entered in two halves: half at the signal bar, half on the next bar, so a one-minute spike cannot fill the whole position at a bad open.
- **Exits** — a ladder banks part of the gain as the move extends (a third at +1.0%, half of what is left at +1.6%), the rest leaves at +2.0% take-profit, a 0.6% trailing stop, or price falling back under its 60-bar average. A 30-bar cooldown after a full exit stops it re-buying the same failed bounce.
- **Determinism** — every decision is a pure function of the bars the harness has sent: no clock, no environment, no randomness. Two runs on the same data answer byte for byte alike.

## Dev-window result (local grade, official `grade-local`)

| Metric | Value |
| --- | --- |
| Net PnL | **+6.97 USDC** |
| Filled orders | 20 |
| Max drawdown | 0.7% |
| Symbols traded | NVDAX, TSLAX |

For comparison, the kit's baselines on the same window: buy-and-hold +1.96 USDC (4 trades), momentum −36.40 (75), RSI-Bollinger −31.87 (77), ADX-momentum −54.51 (126), EMA-cross −64.77 (175), hold-cash 0.00 (0). Frequent trading loses money to the round-trip cost; this bot's selective entries are what survive it. The same parameters stay positive across the neighbouring thresholds (the 1.0% entry cut and the 0.6% trail sit in the middle of a plateau, not on a spike), and on the falling half of the dev window (NVDAX −2.88%) it loses only −5.13 USDC.

## Run it

The bot speaks `agent-fun/bars-replay/v1` over NDJSON on stdin/stdout. Node 22 runs it directly:

```sh
node main.ts
```

`vendor/makefun-bars.ts` is a byte-identical copy of the kit's SDK shim. Only the Node standard library is used.

## Files

- `main.ts` — the bot (strategy + protocol loop).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, copied unchanged.
- `.makefun/owner.json` — the entry owner's wallet.

---

<sub>Entered on [make.fun](https://make.fun/?ref=zz6qxhzd&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>

[Bounty page](https://make.fun/bounty/stocks-race-24h-20261202-0400)

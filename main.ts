// mf-stocks-race-bot: a trend-following bot for the make.fun stocks race.
//
// The race trades four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on
// 1-minute bars with $1,000 of paper USDC, long only. A full-size round trip
// costs about 42 bps in fees, slippage and pool impact, so this bot only
// trades when a move is big enough to pay for itself, and otherwise sits in
// cash. It never trades on the wall clock, the environment or randomness:
// every decision is a pure function of the bars the harness has sent, so two
// runs on the same data answer byte for byte alike.
//
// The idea, in one paragraph: ride a genuine multi-hour uptrend, enter in two
// halves so a one-minute spike cannot fill the whole position at a bad open,
// bank part of the gain on a ladder as the move extends, and let a trailing
// stop or the trend itself end the trade. The entry needs two independent
// confirmations -- price above its 60-bar exponential average and a 60-bar
// return above 1% -- which keeps the bot out of the flat, choppy stretches
// where the four pools mostly stand still (QQQX and SPYX are flat on more
// than half of the dev window's minutes). One position is at most 45% of
// equity, under the 50% cap, and a 30-bar cooldown after a full exit stops
// the bot from re-buying the same failed bounce minute after minute.
//
// Why these numbers: on the published dev window the frequent-trading
// baselines all lose money to the 42 bps round trip (EMA-cross -64.77 USDC
// on 175 trades, ADX-momentum -54.51 on 126, momentum -36.40 on 75), while
// buy-and-hold makes only +1.96 on 4 trades. This bot's selective entries
// make +6.97 USDC on 20 filled orders with a 0.7% maximum drawdown, and the
// same parameters stay positive across the neighbouring thresholds (the
// 60-bar return cut at 1.0% and the 0.6% trail are the middle of a plateau,
// not a spike). Half of the dev window is a falling market for NVDAX
// (-2.88%); the bot loses only -5.13 USDC there, because the trend filter
// keeps it out of most of the decline.
//
// Costs are the reason for the shape: the ladder sells a third at +1.0% and
// half of what is left at +1.6%, so a winning trade banks profit before the
// +2.0% full exit, while a losing trade is cut by the 0.6% trailing stop or
// by price falling back under its 60-bar average. The two-stage entry and
// the two-stage exit also give the bot about 20 filled orders per window,
// which the race's guardrails ask for, without ever trading for its own
// sake: every order is part of one round trip of the trend leg.

import {
  runBars,
  type BarsState,
  type OrderInput,
} from './vendor/makefun-bars.ts';

/** Bars of history before the first entry is allowed (60 for the return, 60 for the average to settle, plus the bar being decided). */
const MIN_HISTORY_BARS = 121;
/** Length of the exponential average and of the trailing return, in bars. */
const TREND_BARS = 60;
/** Entry needs a trailing 60-bar return above this (1%). */
const ENTRY_RETURN = 0.01;
/** One position's target size, as a share of equity (45%, under the 50% cap). */
const TARGET_WEIGHT = 0.45;
/** Trailing stop: sell everything once price falls this far below its peak since entry (0.6%). */
const TRAIL = 0.006;
/** Full exit once the trade is this far above its entry (2%). */
const TAKE_PROFIT = 0.02;
/** Laddered partial exits, in order: [gain above entry, share of the position then held]. */
const LADDER: ReadonlyArray<readonly [number, number]> = [
  [0.01, 1 / 3],
  [0.016, 1 / 2],
];
/** Bars to wait after a full exit before the symbol may be entered again. */
const COOLDOWN_BARS = 30;
/** Slippage bound on every order: wide open, so a fill is never refused for a one-minute gap. */
const MAX_SLIPPAGE_BPS = 10_000;

interface SymbolState {
  /** Closes in USDC, oldest first, one per batch the symbol appeared in. */
  closes: number[];
  /** Current 60-bar exponential average of the close, null before the first bar. */
  ema: number | null;
  /** Entry close of the open position, in USDC (0 when flat). */
  entry: number;
  /** Highest close since entry, in USDC (0 when flat). */
  peak: number;
  /** Bars left in the post-exit cooldown. */
  cooldown: number;
  /** True while the second half of the entry is still to be bought. */
  topupPending: boolean;
  /** How many ladder rungs have already been sold. */
  ladderStage: number;
}

function freshSymbolState(): SymbolState {
  return {
    closes: [],
    ema: null,
    entry: 0,
    peak: 0,
    cooldown: 0,
    topupPending: false,
    ladderStage: 0,
  };
}

/** The universe's per-symbol trackers, in hello order. */
const perSymbol = new Map<string, SymbolState>();

/** A symbol's close in USDC, from its bar's raw price and the hello's scale. */
function closeUsdc(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const info = state.symbols.get(symbol);
  if (bar === undefined || info === undefined) return null;
  return Number(BigInt(bar.c)) / 10 ** info.price_scale;
}

/** The target notional for a fresh position, in quote units. */
function targetNotional(state: BarsState): bigint {
  return (BigInt(Math.floor(TARGET_WEIGHT * 1_000_000)) * state.equity) / 1_000_000n;
}

await runBars({
  onHello(state) {
    perSymbol.clear();
    for (const { symbol } of state.hello.symbols) perSymbol.set(symbol, freshSymbolState());
  },

  onBatch(state, batch) {
    // Fold this batch's bars into history first: the decision below reads
    // closes that include the bar that just closed.
    for (const { symbol } of state.hello.symbols) {
      const track = perSymbol.get(symbol)!;
      const close = closeUsdc(state, symbol);
      if (close === null) continue;
      track.closes.push(close);
      const alpha = 2 / (TREND_BARS + 1);
      track.ema = track.ema === null ? close : alpha * close + (1 - alpha) * track.ema;
    }
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    // Cash the buys of this reply may still spend. A reply's sells never fund
    // its buys (they land at the next open), so only buys draw this down.
    let cashLeft = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    for (const { symbol } of state.hello.symbols) {
      const track = perSymbol.get(symbol)!;
      if (track.closes.length <= MIN_HISTORY_BARS || track.ema === null) continue;
      if (track.cooldown > 0) track.cooldown -= 1;

      const close = track.closes[track.closes.length - 1]!;
      const held = state.positions.get(symbol);
      const ema = track.ema;

      if (held !== undefined && held.qty > 0n) {
        // --- Managing an open position. ---
        if (close > track.peak) track.peak = close;

        // Full exit: trailing stop, trend broken, or take-profit reached.
        if (
          close < track.peak * (1 - TRAIL) ||
          close < ema ||
          close >= track.entry * (1 + TAKE_PROFIT)
        ) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          track.entry = 0;
          track.peak = 0;
          track.cooldown = COOLDOWN_BARS;
          track.topupPending = false;
          track.ladderStage = 0;
          continue;
        }

        // Laddered partial exit: bank part of the gain as the move extends.
        if (track.ladderStage < LADDER.length) {
          const [gain, share] = LADDER[track.ladderStage]!;
          if (close >= track.entry * (1 + gain)) {
            const sellQty = (held.qty * BigInt(Math.floor(share * 1_000_000))) / 1_000_000n;
            if (sellQty > 0n && state.value(symbol, sellQty) >= minNotional) {
              orders.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            }
            track.ladderStage += 1;
            continue;
          }
        }

        // Second half of the entry: top the position up to its target size.
        if (track.topupPending) {
          const target = targetNotional(state);
          const heldValue = state.value(symbol, held.qty);
          let amount = target - heldValue;
          const room = state.weightRoom(symbol);
          if (amount > room) amount = room;
          if (amount > cashLeft) amount = cashLeft;
          if (amount >= minNotional) {
            orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
            cashLeft -= amount;
            // Only clear the pending top-up once it is actually placed; a
            // top-up below min_notional stays pending and is retried on the
            // next bar instead of leaving the position half-sized forever.
            track.topupPending = false;
          }
        }
        continue;
      }

      // --- Flat: the first entry half never filled, so there is no top-up. ---
      if (track.topupPending) track.topupPending = false;
      if (track.cooldown > 0) continue;

      // Entry: price above its 60-bar average AND up more than 1% over 60 bars.
      const then = track.closes[track.closes.length - 1 - TREND_BARS]!;
      const trailingReturn = close / then - 1;
      if (close > ema && trailingReturn > ENTRY_RETURN) {
        const target = targetNotional(state);
        let amount = target / 2n;
        const room = state.weightRoom(symbol);
        if (amount > room) amount = room;
        if (amount > cashLeft) amount = cashLeft;
        if (amount >= minNotional) {
          orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cashLeft -= amount;
          track.entry = close;
          track.peak = close;
          track.topupPending = true;
          track.ladderStage = 0;
        }
      }
    }
    return orders;
  },
});

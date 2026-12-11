// Launch sniper for the pump.fun paper sprint (agent-fun/replay/v2).
//
// What the dev window (24 h, 1222 sampled mints, same dataset as the
// azazex paper sprint) actually shows, measured before this bot was written:
//
//  - A fresh coin's price jumps in its first few slots after creation
//    (median about +17% by +3 slots) and then mean-reverts. Buying at
//    +10 slots and holding to +300 slots loses money in every early-signal
//    bucket. Chasing momentum after a run-up loses badly (11-15% win
//    rate); buying the dip after a 30-45% pullback loses too. The only
//    regime that gets near breakeven is: buy at launch, sell within a few
//    slots. Every round trip costs ~2.5% in curve fees (95 + 30 bps per
//    side) plus two tx fees (105k lamports each), so the whole game is:
//    (a) pay as little fee per trade as possible, (b) skip the coins
//    that dump hardest, (c) leave before mean reversion.
//  - Fees dominate the small sizes this game forces on us, so: never
//    split an order (each piece pays its own tx fee), never send a buy
//    under 0.02 SOL (the tx fee alone would be >1% of it), keep buy
//    slippage tight (300 bps) so a fill that jumped during the 2-slot
//    latency is refused instead of chasing the top of the spike, and
//    sell with 500 bps so a crash does not leave us holding the bag
//    while a retry is cheap.
//  - Filters that helped on dev, each checked alone and in combination:
//    the creator bought something in the create slot (devBuy >= 0.02 SOL;
//    a creator with nothing in is a strong dump signal) but not a whale
//    (devBuy <= 2.0 SOL; big creator buys precede dumps — the 2.0 cap
//    beat 2.5 and 1.0 on the 6 h slices), and at most 3
//    distinct non-creator buyers seen before entry (more = bundled
//    launch, a dump in waiting). Real SOL reserve at decision time must
//    sit in 0.3-30 SOL (too thin = untradeable, too fat = not a launch).
//  - Exits are fast by design: take profit +15%, stop loss -12% (both
//    vs cost including tx fees paid), hard exit 2 slots after the buy
//    filled, exit at once if the creator sells after we entered. A 0.05
//    SOL stake (rather than 0.1) and a 2-slot hold (rather than 5) both
//    tested better on the 6 h slices. Letting
//    a winner ride (partial take-profit + trailing stop, holds of
//    300-1000 slots) tested much worse: the tail does not pay for the
//    bleed.
//  - Guardrail insurance: the final window is 6 h and the guardrail
//    needs >= 20 coins with a >= 0.01 SOL round trip each. The quality
//    sleeve trades ~22 coins per 6 h on dev pace, too close to 20. A
//    filler sleeve watches the pace (qualifying coins vs elapsed block
//    time over a 6 h horizon) and, only when the projection falls short
//    of 28, buys unfiltered launches at 0.012 SOL (a hair above the
//    0.01 SOL guardrail minimum, so rounding can never push a filler
//    round trip below it) with the same fast exits. It costs a little
//    expected value and buys a lot of guardrail safety.
//
// Deterministic: no clock, no randomness, no I/O, no environment reads;
// iteration only over insertion-ordered maps fed by the batch stream, so
// two runs on the same input produce byte-identical replies.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since create) at which a first buy may be decided. */
  minAgeSlots: number;
  maxAgeSlots: number;
  /** SOL to aim for per quality coin (one buy; the 1%-of-reserve cap usually binds first). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuyLamports: number;
  maxDevBuyLamports: number;
  /** Distinct non-creator buyers seen before entry, at most. */
  maxBuyers: number;
  /** Trades seen before entry, at least (0 = off). */
  minTrades: number;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Slippage allowed on sells (bps): wide, exits must land. */
  sellSlippageBps: number;
  /** Take profit / stop loss vs cost incl. tx fees paid (bps). */
  takeProfitBps: number;
  stopLossBps: number;
  /** Hard exit this many slots after the buy filled. */
  maxHoldSlots: number;
  /** Exit if the creator sells after we entered. */
  exitOnDevSell: boolean;
  /** Filler sleeve: buy size (SOL), pace horizon (s), projection target, activation delay (s). */
  fillerBuySol: number;
  fillerHorizonSecs: number;
  fillerTargetCoins: number;
  fillerArmSecs: number;
}

export const DEFAULT_PARAMS: Params = {
  minAgeSlots: 0,
  maxAgeSlots: 3,
  stakeSol: 0.05,
  minBuySol: 0.02,
  minRealSol: 0.3,
  maxRealSol: 30,
  minDevBuyLamports: 20_000_000,
  maxDevBuyLamports: 2_000_000_000,
  maxBuyers: 3,
  minTrades: 0,
  buySlippageBps: 300,
  sellSlippageBps: 500,
  takeProfitBps: 1500,
  stopLossBps: 1200,
  maxHoldSlots: 2,
  exitOnDevSell: true,
  fillerBuySol: 0.012,
  fillerHorizonSecs: 21_600,
  fillerTargetCoins: 28,
  fillerArmSecs: 3600,
};

const LAMPORTS_PER_SOL = 1_000_000_000;
const CURVE_FEE_BPS = 125n; // protocol 95 + creator 30 bps, charged on each side
const BPS = 10_000n;
const GUARDRAIL_MIN_LAMPORTS = 10_000_000n; // 0.01 SOL round trip per coin

/** One coin watched from its CreateEvent. */
interface WatchedCoin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: only used for run-up math if a filter needs it. */
  vq0: bigint;
  vt0: bigint;
  /** SOL the creator bought in the create slot. */
  devBuyLamports: bigint;
  devSold: boolean;
  /** Distinct non-creator wallets that bought before we entered. */
  buyers: Set<Pubkey>;
  trades: number;
  boughtLamports: bigint;
  soldByOthersLamports: bigint;
  /** Largest single non-creator sell, as bps of the real SOL reserve before it. */
  biggestSellBps: bigint;
  lastTradeSlot: number;
  buysSent: number;
  spentSentLamports: bigint;
  /** Never buy it again (exited, aged out, filtered out for good, completed). */
  done: boolean;
  complete: boolean;
  /** A >= 0.01 SOL buy of it filled (counts toward the guardrail pace). */
  counted: boolean;
}

/** One open position, as far as exits care. */
interface OpenPosition {
  openedSlot: number;
  txFeesPaidLamports: bigint;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against reserves (vq, vt) would pay after curve fees. */
function sellValueLamports(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, WatchedCoin>();
  const open = new Map<Pubkey, OpenPosition>();
  /** Mints with a sell already in flight (do not send a second one). */
  const selling = new Set<Pubkey>();

  const stake = BigInt(Math.round(p.stakeSol * LAMPORTS_PER_SOL));
  const minBuy = BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL));
  const fillerBuy = BigInt(Math.round(p.fillerBuySol * LAMPORTS_PER_SOL));
  const minReal = BigInt(Math.round(p.minRealSol * LAMPORTS_PER_SOL));
  const maxReal = BigInt(Math.round(p.maxRealSol * LAMPORTS_PER_SOL));
  const minDevBuy = BigInt(p.minDevBuyLamports);
  const maxDevBuy = BigInt(p.maxDevBuyLamports);

  let firstBlockTime: number | null = null;
  let latestBlockTime = 0;
  let countedCoins = 0;

  function ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstBlockTime === null) firstBlockTime = e.block_time;
        if (e.block_time > latestBlockTime) latestBlockTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuyLamports: 0n,
          devSold: false,
          buyers: new Set(),
          trades: 0,
          boughtLamports: 0n,
          soldByOthersLamports: 0n,
          biggestSellBps: 0n,
          lastTradeSlot: e.slot,
          buysSent: 0,
          spentSentLamports: 0n,
          done: false,
          complete: false,
          counted: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        const isCreator = e.user === c.creator;
        if (e.is_buy) {
          c.boughtLamports += sol;
          if (isCreator && e.slot === c.createSlot) c.devBuyLamports += sol;
          else if (!isCreator) c.buyers.add(e.user);
        } else if (isCreator) {
          c.devSold = true;
        } else {
          c.soldByOthersLamports += sol;
          const reserveBefore = BigInt(e.real_quote_reserves) + sol;
          if (reserveBefore > 0n) {
            const bps = (sol * BPS) / reserveBefore;
            if (bps > c.biggestSellBps) c.biggestSellBps = bps;
          }
        }
      } else {
        // CompleteEvent: the curve migrated, its tradable life is over.
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const po of state.pending.values()) {
      if (po.order.mint === mint && po.order.side === side) return true;
    }
    return false;
  }

  /** The quality sleeve's entry test (launch-sniper rug filter). */
  function passesQuality(c: WatchedCoin, realSolReserve: bigint): boolean {
    if (realSolReserve < minReal || realSolReserve > maxReal) return false;
    if (c.devBuyLamports < minDevBuy || c.devBuyLamports > maxDevBuy) return false;
    if (c.buyers.size > p.maxBuyers) return false;
    if (c.trades < p.minTrades) return false;
    if (c.devSold) return false;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      ingest(batch);
      const orders: OrderInput[] = [];
      const perBatchCap = state.hello.caps.max_orders_per_batch;
      const txFee = state.txFeeLamports();

      // Latest known reserves per mint, from this batch's marks.
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Reconcile fills: track tx fees paid per position, open new positions,
      // count coins that reached the guardrail's 0.01 SOL round-trip size.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          // Harness close (complete / flatten / writeoff): position is gone.
          open.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = open.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txFeesPaidLamports += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          const c = coins.get(f.mint);
          open.set(f.mint, {
            openedSlot: f.slot,
            txFeesPaidLamports: BigInt(f.tx_fee_lamports),
            devSoldAtOpen: c?.devSold ?? false,
          });
          if (c !== undefined && !c.counted && BigInt(f.quote_lamports) >= GUARDRAIL_MIN_LAMPORTS) {
            c.counted = true;
            countedCoins += 1;
          }
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) open.delete(mint);
      }

      // ---- Exits first: fast by design (TP / SL / max-hold / creator sold).
      for (const [mint, pos] of state.positions) {
        if (orders.length >= perBatchCap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = open.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txFeesPaidLamports: txFee, devSoldAtOpen: c?.devSold ?? false };
          open.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValueLamports(pos.token_amount, mk.vq, mk.vt) - txFee;
        const basis = pos.cost_lamports + h.txFeesPaidLamports;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(p.takeProfitBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(p.stopLossBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= p.maxHoldSlots) exit = true;
        if (c !== undefined && p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // ---- Filler sleeve: only when the quality pace projects short of the guardrail.
      let fillerOn = false;
      if (firstBlockTime !== null && latestBlockTime - firstBlockTime >= p.fillerArmSecs) {
        const elapsed = Math.max(1, latestBlockTime - firstBlockTime);
        const projected = (countedCoins * p.fillerHorizonSecs) / elapsed;
        fillerOn = projected < p.fillerTargetCoins;
      }

      // ---- Entries.
      let free = state.freeCashLamports() - txFee * BigInt(orders.length);
      let openCount = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= perBatchCap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age < p.minAgeSlots) continue;
        if (age > p.maxAgeSlots) {
          c.done = true;
          continue;
        }
        if (c.buysSent > 0) continue; // one buy per coin; adds tested worse
        if (openCount >= state.hello.caps.max_open_positions) continue;
        if (hasPending(state, c.mint, 'buy') || selling.has(c.mint)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const isQuality = passesQuality(c, curve.real_quote_reserves);
        if (!isQuality && !fillerOn) continue;
        if (!isQuality && c.devSold) continue; // filler still skips creator dumps
        const want = isQuality ? stake : fillerBuy;
        const room = want - c.spentSentLamports;
        const floor = isQuality ? minBuy : fillerBuy;
        if (room < floor) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < floor) continue;
        if (free < amount + txFee) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + txFee;
        c.buysSent += 1;
        c.spentSentLamports += amount;
        openCount += 1;
      }
      return orders;
    },
  };
}

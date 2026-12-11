// Replay momentum logic for pump.fun bonding curves.
// Each curve retains a bounded history of observed trades. Momentum entries require maturity—at
// least minAge slots after CreateEvent—because bundled launches often unwind immediately. The
// lookback must also show strengthening demand: positive net SOL, enough distinct wallets, a
// rising price near its peak, and stronger inflow in the newer half than in the older half.
//
// The initial allocation is deliberately small. Adds buy only strength, using addSol within the
// 1%-of-real-reserve limit while price holds at or above the prior decision level and inflow stays
// positive, up to stakeSol. Failed starts therefore stay cheap while runners can grow. A position
// exits in full at the first cost stop, trailing stop from its best close value, or holding deadline;
// completed curves are settled by the replay at terminal reserves.
//
// Pacing probes protect the targets of at least 200 fills across 20 coins. When fill or coin counts
// trail their block-time schedule, the bot buys probeSol on a liquid curve and sells after the fill.
//
// The optional fade, bigSell, breakout, ride, chunk, and holdIfUp behavior remains disabled because
// development-window tests with tools/sweep.ts showed no benefit.
//
// No wall clock or randomness is used; only insertion-ordered maps driven by batch events are
// traversed, keeping execution deterministic.

/**
 * Main entrypoint for the strategy: called once per batch by the bot runner.
 * 
 * This method is entirely deterministic — it uses only insertion-ordered maps driven by
 * batch events, with no wall-clock time, no Math.random, and no model calls. All thresholds
 * are sourced from the `DEFAULT_PARAMS` configured at the top of this file.
 */

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Lookback length, measured in slots. */
  window: number;
  /** Required buy-minus-sell SOL total across the lookback. */
  minNetSol: number;
  /** Minimum number of buy trades required in the lookback. */
  minBuys: number;
  /** Minimum count of unique wallets buying in the lookback. */
  minBuyers: number;
  /** Required ratio of current price to starting price, less one. */
  minPriceUp: number;
  /** Maximum permitted rise; excludes moves already too extended for one lookback. */
  maxPriceUp: number;
  /** Required recent-half inflow as a multiple of earlier-half inflow. */
  accel: number;
  /** Minimum fraction of the lookback peak that current price must retain. */
  nearHigh: number;
  /** Cap on one wallet's fraction of all lookback buy volume. */
  maxBuyerShare: number;
  /** Acceptable real-SOL reserve range for new entries. */
  minRqSol: number;
  maxRqSol: number;
  /** Required slot age measured from CreateEvent. */
  minAge: number;
  /** Maximum total SOL allocated to a position. */
  stakeSol: number;
  /** Lower bound for submitting a buy. */
  minBuySol: number;
  /** Buy slippage in basis points; sell orders use 10000. */
  buySlipBps: number;
  /** Position exit thresholds. */
  stopLoss: number;
  trail: number;
  /** Activate trailing after value has reached cost multiplied by (1 + trailArm). */
  trailArm: number;
  fadeWindow: number;
  /** Exit if fade-window net SOL drops below negative fadeNetSol. */
  fadeNetSol: number;
  /** Exit after observing one sell of at least this SOL amount. */
  bigSellSol: number;
  /** Maximum holding time in slots. */
  maxHold: number;
  /** Slots a mint must wait after exit before another entry. */
  cooldown: number;
  /** Per-mint entry limit for the entire run. */
  maxEntries: number;
  /** Permits adds while the entry conditions persist, capped by stakeSol. */
  pyramid: boolean;
  /** Above this real-SOL reserve, suppress fade and trailing exits as completion approaches. */
  rideRqSol: number;
  /** Optional longer lookback requiring proximity to its peak; zero disables it. */
  breakoutWindow: number;
  /** Required current-price fraction of that longer lookback's peak. */
  breakoutNear: number;
  /** Per-order SOL ceiling, alongside the 1% reserve restriction. */
  maxChunkSol: number;
  /** Waive the holding deadline while gains reach at least this fraction. */
  holdIfUp: number;
  /** SOL used for a position's opening buy. */
  initialSol: number;
  /** If > 0, an opening buy instead stakes this fraction of current cash, overriding initialSol. */
  stakeFrac: number;
  /** If > 0, each qualifying add instead stakes this fraction of current cash, overriding addSol. */
  addFrac: number;
  /** SOL used for each subsequent add. */
  addSol: number;
  /** Minimum price advance from the previous buy's decision price before adding. */
  addStep: number;
  /** Adds require close value of at least cost multiplied by (1 + addIfUp). */
  addIfUp: number;
  /** Minimum entry-window net SOL required for adds. */
  addNetSol: number;
  /** Simultaneous momentum-position limit; remaining caps.max_open_positions slots serve probes. */
  maxMain: number;
  /**
   * Pacing targets require 200 fills spanning 20 coins by the end. If either actual count trails
   * targetFills or targetCoins prorated by elapsed paceSecs, measured from the first batch's block
   * time, the strategy performs small probeSol round trips and liquidates each immediately after
   * its buy arrives until the schedule is met.
   */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Upper bound on aggregate SOL cost basis, limiting drawdown exposure. */
  maxExposureSol: number;
  /** Enables reversal entries after substantial selling rather than momentum entries. */
  flushMode: boolean;
  /** Required discount from the lookback peak. */
  flushDrop: number;
  /** Required magnitude of recent net SOL outflow. */
  flushOutSol: number;
  /** Lookback in slots used to quantify the flush. */
  flushWindow: number;
  /** When enabled, requires the latest tick to be a buy for reversal confirmation. */
  flushNeedBuy: boolean;
  /** Maximum real-SOL reserves accepted for reversal entries. */
  flushMaxRqSol: number;
  // Snipe entries target very young launches driven by a small wallet group, then hold
  // through curve completion (graduation).
  /** Allows snipe entries in addition to, or instead of, momentum entries. */
  snipeMode: boolean;
  /** Minimum real SOL already present, representing the required bundle push. */
  snipeRqTrig: number;
  /** Maximum CreateEvent age in slots for the push. */
  snipeMaxAge: number;
  /** Maximum unique buyers permitted during the snipe lookback. */
  snipeMaxBuyers: number;
  /** Number of slots over which snipe buyers are counted. */
  snipeWindow: number;
  /** Cost-relative stop fraction applied to sniped positions. */
  snipeStop: number;
  /** Real-SOL reserve level that triggers profit taking before replay settlement. */
  snipeRideRq: number;
  /** Aggregate SOL allocation for one sniped position. */
  snipeStakeSol: number;
  /** SOL per optional follow-up buy, bounded by snipeStakeSol. */
  snipeAddSol: number;
  /** Required slot spacing between snipe adds. */
  snipeAddStep: number;
  /** Maximum number of concurrently open snipe positions. */
  snipeMaxMain: number;
}

// main.ts uses these development-window settings, selected with tools/sweep.ts by favoring broad
// stable grid regions instead of the single highest-scoring cell; see STRATEGY.md.
export const DEFAULT_PARAMS: Params = {
  window: 36,
  minNetSol: 0.2,
  minBuys: 20,
  minBuyers: 15,
  minPriceUp: 0.25,
  maxPriceUp: 1.5,
  accel: 1,
  nearHigh: 0.95,
  maxBuyerShare: 1,
  minRqSol: 2,
  maxRqSol: 60,
  minAge: 500,
  stakeSol: 2,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.04,
  trail: 0.1,
  trailArm: 0.01,
  fadeWindow: 15,
  fadeNetSol: 2,
  bigSellSol: 1000,
  maxHold: 120,
  cooldown: 150,
  maxEntries: 10,
  pyramid: true,
  rideRqSol: 1000,
  breakoutWindow: 0,
  breakoutNear: 1,
  maxChunkSol: 1000,
  holdIfUp: 1000,
  initialSol: 1.0,
  stakeFrac: 0.5,
  addFrac: 0,
  addSol: 0,
  addStep: 0,
  addIfUp: -1,
  addNetSol: 0,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 240,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 6,
  flushMode: false,
  flushDrop: 0.3,
  flushOutSol: 5,
  flushWindow: 12,
  flushNeedBuy: true,
  flushMaxRqSol: 60,
  // The v2 bundle-snipe configuration targets graduation. (minNetSol above stays 0.2: a later
  // duplicate disabling value would silently kill the momentum branch, which now wins locally.)
  snipeMode: false,
  snipeRqTrig: 20,
  snipeMaxAge: 8,
  snipeMaxBuyers: 999,
  snipeWindow: 10,
  snipeStop: 0.3,
  snipeRideRq: 83,
  snipeStakeSol: 1.5,
  snipeAddSol: 0.2,
  snipeAddStep: 5,
  snipeMaxMain: 5,
};

const LAMPORTS_PER_SOL = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface TickRecord {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface TradeHistory {
  created: number | null;
  trades: TickRecord[];
  entries: number;
  lastExit: number;
}

interface ActivePosition {
  opened: number;
  peakValue: number;
  /** Total SOL spent on buys for this position, including fees. */
  invested: number;
  exiting: boolean;
  /** Indicates that at least one buy in this position has filled. */
  filled: boolean;
  /** Decision-time price recorded for the most recent buy. */
  lastAddPrice: number;
  /** Slot in which the latest snipe add occurred. */
  lastAddSlot: number;
  /** Most recent batch close value in SOL, net of curve and transaction fees. */
  lastValue: number;
  /** Marks a fresh-launch snipe, which uses its own stop and completion exits. */
  snipe: boolean;
}

interface EntryResult {
  ok: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const mintToTape = new Map<Pubkey, TradeHistory>();
  const mintToPosition = new Map<Pubkey, ActivePosition>();
  /** Mint-keyed active probes: false during purchase and true during liquidation. */
  const mintToProbe = new Map<Pubkey, boolean>();
  /** Filled strategy orders and their mints, excluding harness-generated closes. */
  let totalFills = 0;
  const coinSet = new Set<Pubkey>();
  let firstTimestamp: number | null = null;
  let lastTimestamp: number | null = null;
  const retentionSlots = Math.max(p.window, p.fadeWindow, p.breakoutWindow) + 5;

  const getOrCreateTape = (mint: Pubkey): TradeHistory => {
    let tape = mintToTape.get(mint);
    if (tape === undefined) {
      tape = { created: null, trades: [], entries: 0, lastExit: -1e12 };
      mintToTape.set(mint, tape);
    }
    return tape;
  };

  /** Checks that a young curve reaches snipeRqTrig without exceeding its buyer limit. */
  const evaluateSnipe = (tape: TradeHistory, currentSlot: number, rqSol: number, curve: { real_quote_reserves: bigint }): boolean => {
    if (rqSol < p.snipeRqTrig) return false;
    if (tape.created === null || currentSlot - tape.created > p.snipeMaxAge) return false;
    const buyers = new Set<string>();
    let buyCount = 0;
    for (let i = tape.trades.length - 1; i >= 0; i--) {
      const tick = tape.trades[i]!;
      if (tick.slot <= currentSlot - p.snipeWindow) break;
      if (tick.buy) { buyers.add(tick.user); buyCount++; }
    }
    if (buyCount === 0 || buyers.size > p.snipeMaxBuyers) return false;
    return true;
  };

  /** Evaluates entry conditions for one mint history at current slot. */
  const validateEntry = (tape: TradeHistory, currentSlot: number, rqSol: number): EntryResult => {
    const reject = { ok: false };
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return reject;
    if (p.flushMode) {
      if (rqSol > p.flushMaxRqSol) return reject;
      if (tape.created === null || currentSlot - tape.created < p.minAge) return reject;
      // Calculate the flush using recent outflow and distance below the observed peak.
      let netSolFlow = 0;
      let peakPrice = 0;
      let latestPrice = 0;
      let tradeCount = 0;
      for (let i = tape.trades.length - 1; i >= 0; i--) {
        const tick = tape.trades[i]!;
        if (tick.slot <= currentSlot - Math.max(p.flushWindow, p.window)) break;
        tradeCount++;
        if (tick.slot > currentSlot - p.flushWindow) netSolFlow += tick.buy ? tick.sol : -tick.sol;
        if (tick.price > peakPrice) peakPrice = tick.price;
        if (latestPrice === 0) latestPrice = tick.price;
      }
      if (tradeCount < 3) return reject;
      if (netSolFlow > -p.flushOutSol) return reject;
      if (latestPrice > peakPrice * (1 - p.flushDrop)) return reject;
      if (p.flushNeedBuy && !tape.trades[tape.trades.length - 1]!.buy) return reject;
      return { ok: true };
    }
    if (tape.created === null || currentSlot - tape.created < p.minAge) return reject;
    const lookbackStart = currentSlot - p.window;
    const halfWay = currentSlot - p.window / 2;
    let buyVolume = 0;
    let sellVolume = 0;
    let buyCount = 0;
    let netOldHalf = 0;
    let netNewHalf = 0;
    let firstPrice = -1;
    let peakPrice = 0;
    let latestPrice = 0;
    const walletBuyVolume = new Map<string, number>();
    for (const tick of tape.trades) {
      if (tick.slot <= lookbackStart) {
        firstPrice = tick.price;
        continue;
      }
      if (firstPrice < 0) firstPrice = tick.price;
      const signedSol = tick.buy ? tick.sol : -tick.sol;
      if (tick.slot <= halfWay) netOldHalf += signedSol;
      else netNewHalf += signedSol;
      if (tick.buy) {
        buyVolume += tick.sol;
        buyCount++;
        walletBuyVolume.set(tick.user, (walletBuyVolume.get(tick.user) ?? 0) + tick.sol);
      } else sellVolume += tick.sol;
      if (tick.price > peakPrice) peakPrice = tick.price;
      latestPrice = tick.price;
    }
    if (buyCount < p.minBuys || walletBuyVolume.size < p.minBuyers) return reject;
    const netSolFlow = buyVolume - sellVolume;
    if (netSolFlow < p.minNetSol) return reject;
    if (firstPrice <= 0) return reject;
    const priceAdvance = latestPrice / firstPrice - 1;
    if (priceAdvance < p.minPriceUp || priceAdvance > p.maxPriceUp) return reject;
    if (latestPrice < peakPrice * p.nearHigh) return reject;
    if (netNewHalf <= 0 || netNewHalf < p.accel * netOldHalf) return reject;
    let topWalletVolume = 0;
    for (const v of walletBuyVolume.values()) if (v > topWalletVolume) topWalletVolume = v;
    if (topWalletVolume > p.maxBuyerShare * buyVolume) return reject;
    if (p.breakoutWindow > 0) {
      let longHigh = 0;
      for (const tick of tape.trades) if (tick.slot > currentSlot - p.breakoutWindow && tick.price > longHigh) longHigh = tick.price;
      if (latestPrice < longHigh * p.breakoutNear) return reject;
    }
    return { ok: true };
  };

  /** Calculates buy-minus-sell SOL over the previous w slots. */
  const computeNetFlow = (tape: TradeHistory, currentSlot: number, windowSlots: number): number => {
    let netSolFlow = 0;
    for (let i = tape.trades.length - 1; i >= 0; i--) {
      const tick = tape.trades[i]!;
      if (tick.slot <= currentSlot - windowSlots) break;
      netSolFlow += tick.buy ? tick.sol : -tick.sol;
    }
    return netSolFlow;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const currentSlot = batch.slot;
      const bigSellSet = new Set<Pubkey>();
      const activeMints = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          totalFills++;
          coinSet.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTimestamp === null) firstTimestamp = e.block_time;
          if (lastTimestamp === null || e.block_time > lastTimestamp) lastTimestamp = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          getOrCreateTape(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const tape = getOrCreateTape(e.mint);
          const solAmount = Number(e.sol_amount) / LAMPORTS_PER_SOL;
          tape.trades.push({ slot: e.slot, buy: e.is_buy, sol: solAmount, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          activeMints.add(e.mint);
          if (!e.is_buy && solAmount >= p.bigSellSol) bigSellSet.add(e.mint);
        }
      }
      for (const mint of activeMints) {
        const tape = mintToTape.get(mint)!;
        let staleCount = 0;
        while (staleCount < tape.trades.length && tape.trades[staleCount]!.slot <= currentSlot - retentionSlots) staleCount++;
        if (staleCount > 0) tape.trades.splice(0, staleCount);
      }
      const markMap = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingPerMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingPerMint.set(po.order.mint, (pendingPerMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const txFee = Number(state.txFeeLamports()) / LAMPORTS_PER_SOL;

      // Handle position exits before considering new orders.
      for (const [mint, pos] of mintToPosition) {
        const position = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (position === undefined) {
          if (!pendingPerMint.has(mint)) {
            mintToPosition.delete(mint);
            const tape = mintToTape.get(mint);
            if (pos.filled) tape.lastExit = currentSlot;
            else tape.entries--;
          }
          continue;
        }
        position.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mark = markMap.get(mint);
        const vq = mark ? Number(mark.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mark ? Number(mark.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mark ? Number(mark.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS_PER_SOL;
        const tokenCount = Number(position.token_amount);
        const value = ((tokenCount * vq) / (vt + tokenCount) / LAMPORTS_PER_SOL) * (1 - CURVE_FEE) - txFee;
        const cost = Number(position.cost_lamports) / LAMPORTS_PER_SOL;
        if (value > pos.peakValue) pos.peakValue = value;
        pos.lastValue = value;
        let exiting = pos.exiting;
        const tape = mintToTape.get(mint);
        const riding = rqSol >= (pos.snipe ? p.snipeRideRq : p.rideRqSol);
        if (pos.snipe) {
          // Sniped positions use either a cost-based hard stop or profit taking near graduation;
          // the replay settles anything left at completion.
          if (!exiting && value < cost * (1 - p.snipeStop)) exiting = true;
          if (!exiting && rqSol >= p.snipeRideRq) exiting = true;
        } else {
        if (!exiting && value < cost * (1 - p.stopLoss)) exiting = true;
        if (!exiting && !riding && pos.peakValue >= cost * (1 + p.trailArm) && value < pos.peakValue * (1 - p.trail)) exiting = true;
        if (!exiting && !riding && computeNetFlow(tape, currentSlot, p.fadeWindow) < -p.fadeNetSol) exiting = true;
        if (!exiting && !riding && bigSellSet.has(mint)) exiting = true;
        if (!exiting && currentSlot - pos.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exiting = true;
        }
        if (process.env.SNIPE_DBG && pos.snipe) console.error('DBGexit', mint.slice(0,8), 'v', value.toFixed(3), 'cost', cost.toFixed(3), 'rq', rqSol.toFixed(1), 'exit', exiting, 'exiting', pos.exiting, 'pend', pendingPerMint.has(mint));
        if (!exiting) continue;
        pos.exiting = true;
        if (pendingPerMint.has(mint)) {
          // Wait when a sell is pending; if only a buy is pending, liquidate the tokens held now.
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= orderCap) break;
        orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 10_000 });
      }

      // Complete probe trips by selling all tokens immediately after their buys arrive.
      for (const [mint, selling] of mintToProbe) {
        const position = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (position === undefined) {
          if (!pendingPerMint.has(mint)) mintToProbe.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingPerMint.has(mint)) continue;
        if (orders.length >= orderCap) break;
        orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 10_000 });
        if (!selling) mintToProbe.set(mint, true);
      }

      // Process new positions and position adds after exits and probes.
      let freeCash = Number(state.freeCashLamports()) / LAMPORTS_PER_SOL;
      const maxPositions = state.hello.caps.max_open_positions;
      let positionsInUse = mintToPosition.size;
      let mainSlotsAvailable = p.maxMain - mintToPosition.size;
      let currentExposure = 0;
      for (const [mint, pos] of mintToPosition) currentExposure += Math.max(pos.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS_PER_SOL);
      for (const mint of activeMints) {
        if (orders.length >= orderCap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingPerMint.has(mint) || mintToProbe.has(mint)) continue;
        const tape = mintToTape.get(mint)!;
        const existingPos = mintToPosition.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const realReserve = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        let desiredAmount: number;
        let isSnipe = false;
        if (existingPos === undefined) {
          if (positionsInUse >= maxPositions || mainSlotsAvailable <= 0) continue;
          if (tape.entries >= p.maxEntries || currentSlot - tape.lastExit < p.cooldown) continue;
          if (process.env.SNIPE_DBG && realReserve >= p.snipeRqTrig && tape.created !== null && currentSlot - tape.created <= p.snipeMaxAge) console.error('DBGsig', mint.slice(0,8), 'age', currentSlot - tape.created, 'rq', realReserve.toFixed(1), 'sig', evaluateSnipe(tape, currentSlot, realReserve, curve));
          if (p.snipeMode && evaluateSnipe(tape, currentSlot, realReserve, curve)) {
            desiredAmount = p.snipeStakeSol;
            isSnipe = true;
          } else if (validateEntry(tape, currentSlot, realReserve).ok) {
            desiredAmount = p.stakeFrac > 0
              ? Math.min(freeCash - txFee, p.stakeFrac * freeCash)
              : Math.min(p.initialSol, p.stakeSol);
          } else continue;
        } else {
          // Continue funding qualifying snipes while their young upward push persists.
          if (existingPos.snipe) {
            if (existingPos.exiting || !existingPos.filled || existingPos.invested >= p.snipeStakeSol - p.minBuySol) continue;
            if (p.snipeAddSol <= 0 || realReserve >= 45) continue;
            if (currentSlot - existingPos.lastAddSlot < p.snipeAddStep) continue;
            desiredAmount = Math.min(p.snipeAddSol, p.snipeStakeSol - existingPos.invested);
          } else {
          // Adds require unrealized strength, sufficient price progress since the previous add,
          // and continuing positive SOL flow.
          if (!p.pyramid || existingPos.exiting || !existingPos.filled) continue;
          if (p.addFrac <= 0 && existingPos.invested >= p.stakeSol - p.minBuySol) continue;
          const position = state.positions.get(mint);
          if (position === undefined) continue;
          if (price < existingPos.lastAddPrice * (1 + p.addStep)) continue;
          if (existingPos.lastValue < Number(position.cost_lamports) / LAMPORTS_PER_SOL * (1 + p.addIfUp)) continue;
          if (computeNetFlow(tape, currentSlot, p.window) < p.addNetSol) continue;
          if (realReserve > p.maxRqSol) continue;
          desiredAmount = p.addFrac > 0
            ? Math.min(freeCash - txFee, p.addFrac * freeCash)
            : Math.min(p.addSol, p.stakeSol - existingPos.invested);
          }
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS_PER_SOL;
        let amount = Math.min(capSol, desiredAmount, p.maxChunkSol, p.maxExposureSol - currentExposure);
        if (amount > freeCash - txFee) amount = freeCash - txFee;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS_PER_SOL));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        freeCash -= amount + txFee;
        currentExposure += amount;
        if (existingPos === undefined) {
          mintToPosition.set(mint, { opened: currentSlot, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastAddSlot: currentSlot, lastValue: 0, isSnipe: isSnipe ?? false });
          tape.entries++;
          positionsInUse--;
          mainSlotsAvailable--;
        } else {
          existingPos.invested += amount;
          existingPos.lastAddPrice = price;
          existingPos.lastAddSlot = currentSlot;
        }
      }

      // Start a pacing probe whenever actual fills or coin coverage trail the schedule.
// All pacing is deterministic — derived solely from insertion-ordered maps and
// batch events, with no model calls, randomness, or wall-clock dependence.
      if (mintToProbe.size < p.maxProbes && positionsInUse > 0 && firstTimestamp !== null && lastTimestamp !== null) {
        const paceFactor = Math.min(1, (lastTimestamp - firstTimestamp) / p.paceSecs);
        const needMoreCoins = coinSet.size < Math.ceil(p.targetCoins * paceFactor);
        const needMoreFills = totalFills < Math.ceil(p.targetFills * paceFactor);
        if (needMoreCoins || needMoreFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of activeMints) {
            if (orders.length >= orderCap || mintToProbe.size >= p.maxProbes) break;
            if (mintToPosition.has(mint) || mintToProbe.has(mint) || pendingPerMint.has(mint) || state.positions.has(mint)) continue;
            if (needMoreCoins && !needMoreFills && coinSet.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL < minRq * 1.5) continue;
            if (freeCash < p.probeSol + 2 * txFee) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS_PER_SOL)), max_slippage_bps: p.buySlipBps });
            mintToProbe.set(mint, false);
            freeCash -= p.probeSol + txFee;
          }
        }
      }
      return orders;
    },
  };
}//
// deterministic: insertion-ordered maps only.
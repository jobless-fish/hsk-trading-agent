// Signal engine + off-chain mirror of HSKGuardVault.checkGuard + PAPER portfolio + audit log.
export const PRESETS = {
  conservative: { maxTradeSize: 50, maxTradeBps: 1000, dailyVolumeLimit: 300, dailyLossLimit: 20, minEdgeBps: 40, maxSlippageBps: 50, stopLossBps: 300 },
  balanced:     { maxTradeSize: 100, maxTradeBps: 2000, dailyVolumeLimit: 500, dailyLossLimit: 50, minEdgeBps: 20, maxSlippageBps: 100, stopLossBps: 500 },
  aggressive:   { maxTradeSize: 200, maxTradeBps: 3500, dailyVolumeLimit: 1500, dailyLossLimit: 120, minEdgeBps: 8, maxSlippageBps: 200, stopLossBps: 900 },
};

export const state = {
  strategy: 'balanced',
  policy: { ...PRESETS.balanced },
  paused: false,
  autopilot: true,
  intervalSec: 6,
  targets: ['WHSK', 'WETH'],
  simVolatility: true, // labelled SIM overlay so the demo produces signals; real on-chain mid shown separately
  allowedTokens: ['USDT', 'USDC', 'WHSK', 'WETH'],
  cash: 1000, startEquity: 1000, peakEquity: 1000, dayStartEquity: 1000, dailyVolume: 0,
  positions: {}, // sym -> { qty, avgCost }
  prices: {},    // sym -> { real, sim, history: [] }
  equitySeries: [],
  log: [],       // audit log
  signals: {},
  market: null,
  tradeCount: 0, blockedCount: 0,
};

let logId = 0;
export function log(type, msg, extra = {}) {
  state.log.unshift({ id: ++logId, ts: Date.now(), type, msg, ...extra });
  state.log = state.log.slice(0, 200);
}

export const priceOf = (sym) => state.prices[sym]?.sim ?? state.prices[sym]?.real;

export function equity() {
  let e = state.cash;
  for (const [s, p] of Object.entries(state.positions)) e += p.qty * (priceOf(s) || p.avgCost);
  return e;
}

export function positionsView() {
  return Object.entries(state.positions).filter(([, p]) => p.qty > 1e-12).map(([sym, p]) => {
    const px = priceOf(sym) || p.avgCost;
    return { sym, qty: p.qty, avgCost: p.avgCost, price: px, value: p.qty * px, pnl: (px - p.avgCost) * p.qty, pnlPct: (px / p.avgCost - 1) * 100 };
  });
}

/** Exact mirror of HSKGuardVault.checkGuard ordering (quote units = USDT). */
export function checkGuard({ tokenIn, tokenOut, amountInQuote, notional, expectedOut, minOut, edgeBps, balanceInQuote }) {
  const p = state.policy;
  if (state.paused) return 'PAUSED';
  if (!state.allowedTokens.includes(tokenIn) || !state.allowedTokens.includes(tokenOut)) return 'TOKEN_NOT_ALLOWED';
  if (!(tokenIn === 'USDT' || tokenOut === 'USDT' || tokenIn === 'USDC' || tokenOut === 'USDC')) return 'NOT_QUOTE_PAIR';
  if (!(amountInQuote > 0) || !(expectedOut > 0)) return 'ZERO_AMOUNT';
  if (balanceInQuote < amountInQuote - 1e-9) return 'INSUFFICIENT_BALANCE';
  if (notional > p.maxTradeSize + 1e-9) return 'TRADE_TOO_LARGE';
  if (amountInQuote * 10000 > balanceInQuote * p.maxTradeBps + 1e-6) return 'TRADE_BPS_EXCEEDED';
  if (state.dailyVolume + notional > p.dailyVolumeLimit + 1e-9) return 'DAILY_VOLUME_EXCEEDED';
  if (edgeBps < p.minEdgeBps) return 'EDGE_TOO_LOW';
  if (minOut > expectedOut || (expectedOut - minOut) * 10000 > expectedOut * p.maxSlippageBps + 1e-9) return 'SLIPPAGE_TOO_HIGH';
  return 'OK';
}

/** Signal: momentum (short vs long MA) minus executable round-trip cost from QuoterV2 => net edge. */
export function computeSignal(sym) {
  const pr = state.prices[sym]; const pool = state.market?.pools?.[sym];
  if (!pr || pr.history.length < 3) return { sym, side: 'HOLD', grossBps: 0, costBps: 0, netEdgeBps: 0, note: 'warming up' };
  const h = pr.history.map((x) => x.p);
  const ma = (n) => { const s = h.slice(-n); return s.reduce((a, b) => a + b, 0) / s.length; };
  const grossBps = ((ma(3) - ma(Math.min(12, h.length))) / ma(Math.min(12, h.length))) * 10000;
  const rt = pool?.quote?.roundTripCostBps;
  const costBps = Number.isFinite(rt) ? Math.max(rt / 2, 0) : 30; // one-way cost ≈ half of executable round trip (fee + impact)
  const netEdgeBps = Math.abs(grossBps) - costBps;
  const side = netEdgeBps <= 0 ? 'HOLD' : grossBps > 0 ? 'BUY' : 'SELL';
  return { sym, side, grossBps, costBps, netEdgeBps, costSource: Number.isFinite(rt) ? 'HSKSwap QuoterV2' : 'fee estimate', ts: Date.now() };
}

/** Try a trade through the guard; PAPER fill at the executable price. */
export function tryTrade(sym, side, usd, edgeBps, origin) {
  const px = priceOf(sym); const p = state.policy;
  if (!px) { log('BLOCK', `${sym}: no price`, { reason: 'NO_PRICE', origin }); return { ok: false, reason: 'NO_PRICE' }; }
  const pos = state.positions[sym] || { qty: 0, avgCost: px };
  const slip = Math.min(p.maxSlippageBps, 50) / 10000; // minOut tolerance we submit (≤ policy)
  let r;
  if (side === 'BUY') {
    const amt = usd ?? Math.min(p.maxTradeSize, state.cash * p.maxTradeBps / 10000);
    const expectedOut = amt / px;
    r = checkGuard({ tokenIn: 'USDT', tokenOut: sym, amountInQuote: amt, notional: amt, expectedOut, minOut: expectedOut * (1 - slip), edgeBps, balanceInQuote: state.cash });
    if (r === 'OK') {
      const fill = expectedOut * (1 - (state.market?.pools?.[sym]?.quote?.roundTripCostBps ?? 60) / 20000);
      pos.avgCost = (pos.qty * pos.avgCost + amt) / (pos.qty + fill); pos.qty += fill; state.cash -= amt;
      state.positions[sym] = pos; state.dailyVolume += amt; state.tradeCount++;
      log('TRADE', `BUY ${fill.toFixed(4)} ${sym} for ${amt.toFixed(2)} USDT @ ${px.toFixed(4)} (edge ${edgeBps.toFixed(1)} bps)`, { origin, side, sym, usd: amt });
      return { ok: true, side, sym, usd: amt, qty: fill };
    }
    state.blockedCount++;
    log('BLOCK', `BUY ${sym} ${amt.toFixed(2)} USDT blocked: ${r}`, { reason: r, origin, sym, edgeBps });
    return { ok: false, reason: r, usd: amt };
  }
  const qtyAvail = pos.qty;
  const wantUsd = usd ?? qtyAvail * px;
  const qty = Math.min(qtyAvail, wantUsd / px);
  const notional = qty * px;
  r = qty <= 0 ? 'INSUFFICIENT_BALANCE' : checkGuard({ tokenIn: sym, tokenOut: 'USDT', amountInQuote: notional, notional, expectedOut: notional, minOut: notional * (1 - slip), edgeBps, balanceInQuote: qtyAvail * px });
  if (r === 'OK') {
    const out = notional * (1 - (state.market?.pools?.[sym]?.quote?.roundTripCostBps ?? 60) / 20000);
    pos.qty -= qty; state.cash += out; state.positions[sym] = pos; state.dailyVolume += notional; state.tradeCount++;
    log('TRADE', `SELL ${qty.toFixed(4)} ${sym} for ${out.toFixed(2)} USDT @ ${px.toFixed(4)} (realized ${((px - pos.avgCost) * qty).toFixed(2)})`, { origin, side, sym, usd: out });
    return { ok: true, side, sym, usd: out, qty };
  }
  state.blockedCount++;
  log('BLOCK', `SELL ${sym} blocked: ${r}`, { reason: r, origin, sym, edgeBps });
  return { ok: false, reason: r };
}

/** Mirror of HSKGuardVault.reportEquity: stop-loss & daily-loss pause. */
export function riskCheck() {
  const e = equity();
  state.peakEquity = Math.max(state.peakEquity, e);
  const dd = (state.peakEquity - e) / state.peakEquity * 10000;
  if (!state.paused && dd >= state.policy.stopLossBps) {
    state.paused = true; log('PAUSE', `STOP-LOSS: drawdown ${(dd / 100).toFixed(2)}% ≥ ${(state.policy.stopLossBps / 100).toFixed(2)}% → closing positions & pausing`);
    for (const s of Object.keys(state.positions)) closeAll(s, 'stop-loss');
  } else if (!state.paused && state.dayStartEquity - e > state.policy.dailyLossLimit) {
    state.paused = true; log('PAUSE', `DAILY LOSS LIMIT: -${(state.dayStartEquity - e).toFixed(2)} USDT > ${state.policy.dailyLossLimit}`);
  }
}

function closeAll(sym, why) {
  const pos = state.positions[sym]; const px = priceOf(sym);
  if (!pos || pos.qty <= 0 || !px) return;
  const out = pos.qty * px * (1 - 0.003);
  log('TRADE', `RISK-EXIT ${pos.qty.toFixed(4)} ${sym} → ${out.toFixed(2)} USDT (${why})`, { origin: 'risk', side: 'SELL', sym });
  state.cash += out; pos.qty = 0; state.tradeCount++;
}

export function autopilotStep() {
  for (const sym of state.targets) {
    const sig = computeSignal(sym); state.signals[sym] = sig;
    if (!state.autopilot || sig.note) continue;
    if (sig.side === 'HOLD') {
      if (Math.abs(sig.grossBps) > 1) log('SKIP', `${sym}: gross ${sig.grossBps.toFixed(1)} bps − cost ${sig.costBps.toFixed(1)} bps = net ${sig.netEdgeBps.toFixed(1)} bps → fail-closed skip`, { sym, reason: 'NO_NET_EDGE' });
      continue;
    }
    if (sig.side === 'SELL' && !(state.positions[sym]?.qty > 0)) continue;
    tryTrade(sym, sig.side, undefined, sig.netEdgeBps, 'autopilot');
  }
  riskCheck();
}

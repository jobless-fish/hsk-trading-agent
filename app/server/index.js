import 'node:process';
try { process.loadEnvFile(new URL('../.env', import.meta.url)); } catch {}
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readMarket, HSKSWAP, TOKENS, POOLS, NETWORKS } from './chain.js';
import { state, autopilotStep, equity, positionsView, log } from './agent.js';
import { handleChat } from './chat.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vaultAbi = JSON.parse(fs.readFileSync(path.join(__dirname, 'vaultAbi.json'), 'utf8'));
const app = express();
app.use(express.json());

let lastError = null; let ticks = 0;
async function tick() {
  try {
    const m = await readMarket(Math.max(10, Math.min(state.policy.maxTradeSize, 100)));
    state.market = m; lastError = null; ticks++;
    for (const [sym, pool] of Object.entries(m.pools)) {
      if (!pool.mid) continue;
      const pr = (state.prices[sym] ??= { real: pool.mid, sim: null, history: [] });
      pr.real = pool.mid;
      if (state.simVolatility) {
        // SIM overlay: mean-reverting random walk with momentum bursts around the REAL on-chain mid (clearly labelled)
        const prev = pr.sim ?? pool.mid; const drift = (pool.mid - prev) / pool.mid * 0.15;
        pr.trend = (pr.trend ?? 0) * 0.8 + (Math.random() - 0.5) * 0.007;
        pr.sim = prev * (1 + drift + pr.trend + (Math.random() - 0.5) * 0.002);
      } else pr.sim = null;
      pr.history.push({ t: m.ts, p: pr.sim ?? pr.real, real: pr.real });
      pr.history = pr.history.slice(-240);
    }
    autopilotStep();
    state.equitySeries.push({ t: Date.now(), e: equity() });
    state.equitySeries = state.equitySeries.slice(-600);
  } catch (e) {
    lastError = String(e.shortMessage || e.message).slice(0, 200);
    log('SKIP', `RPC error → fail-closed, no trading this tick: ${lastError}`, { reason: 'RPC_ERROR' });
  }
  setTimeout(tick, state.intervalSec * 1000);
}

app.get('/api/health', (_, res) => res.json({ ok: true, ticks, lastError, blockNumber: state.market?.blockNumber ?? null, uptimeSec: Math.round(process.uptime()) }));
app.get('/api/state', (_, res) => res.json({
  market: state.market, policy: state.policy, strategy: state.strategy, paused: state.paused, autopilot: state.autopilot,
  intervalSec: state.intervalSec, targets: state.targets, simVolatility: state.simVolatility, cash: state.cash, equity: equity(),
  startEquity: state.startEquity, peakEquity: state.peakEquity, dailyVolume: state.dailyVolume, positions: positionsView(),
  equitySeries: state.equitySeries, signals: state.signals, log: state.log.slice(0, 80), tradeCount: state.tradeCount, blockedCount: state.blockedCount,
  prices: Object.fromEntries(Object.entries(state.prices).map(([k, v]) => [k, { real: v.real, sim: v.sim, history: v.history.slice(-120) }])), lastError,
}));
app.get('/api/config', (_, res) => res.json({ hskswap: HSKSWAP, tokens: TOKENS, pools: POOLS, networks: NETWORKS, vaultAbi,
  vaults: { 177: process.env.VAULT_ADDRESS_MAINNET || '', 133: process.env.VAULT_ADDRESS_TESTNET || '' } }));
app.post('/api/chat', async (req, res) => {
  const text = String(req.body?.message || '').slice(0, 500);
  if (!text) return res.status(400).json({ error: 'message required' });
  res.json(await handleChat(text));
});

const dist = path.join(__dirname, '..', 'dist');
if (fs.existsSync(dist)) { app.use(express.static(dist)); app.get(/^\/(?!api).*/, (_, res) => res.sendFile(path.join(dist, 'index.html'))); }

const PORT = process.env.PORT || 8787;
app.listen(PORT, () => { console.log(`HSK Guard Agent on http://localhost:${PORT}`); log('POLICY', 'Agent started: PAPER mode, balanced preset, autopilot ON'); tick(); });

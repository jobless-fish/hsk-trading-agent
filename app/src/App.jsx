import React, { useEffect, useRef, useState } from 'react';
import { connect, toPolicyTuple, vault, ethers } from './wallet.js';

const f = (n, d = 2) => (n == null || !Number.isFinite(+n) ? '—' : (+n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const time = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false });

function Spark({ data, color = '#3ddc97', height = 140, labels = true, second }) {
  if (!data || data.length < 2) return <div className="empty" style={{ height }}>waiting for data…</div>;
  const w = 600; const all = second ? data.concat(second) : data;
  const min = Math.min(...all), max = Math.max(...all), pad = (max - min) * 0.1 || max * 0.001 || 1;
  const y = (v) => height - ((v - (min - pad)) / (max - min + 2 * pad)) * height;
  const path = (arr) => arr.map((v, i) => `${i ? 'L' : 'M'}${(i / (arr.length - 1)) * w},${y(v)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="spark" style={{ height }}>
      <defs><linearGradient id={`g${color.slice(1)}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".35" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${path(data)} L${w},${height} L0,${height} Z`} fill={`url(#g${color.slice(1)})`} />
      {second && <path d={path(second)} stroke="#8a93a6" strokeDasharray="4 4" fill="none" strokeWidth="1.5" />}
      <path d={path(data)} stroke={color} fill="none" strokeWidth="2" />
      {labels && <><text x="4" y="12" className="axis">{f(max, 4)}</text><text x="4" y={height - 4} className="axis">{f(min, 4)}</text></>}
    </svg>
  );
}

const POLICY_LABELS = [
  ['maxTradeSize', 'Max trade / 건당 한도', 'USDT'], ['maxTradeBps', 'Max share of balance', 'bps'], ['dailyVolumeLimit', 'Daily volume / 일일 거래량', 'USDT'],
  ['dailyLossLimit', 'Daily loss / 일일 손실', 'USDT'], ['minEdgeBps', 'Min net edge / 최소 엣지', 'bps'], ['maxSlippageBps', 'Max slippage / 슬리피지', 'bps'], ['stopLossBps', 'Stop-loss / 손절', 'bps'],
];

const SUGGEST = ['내 포지션이랑 손익 보여줘', '최대 거래 한도 50 USDT로 줄여줘', '손절선 3%로 바꿔줘', 'WHSK/USDT 지금 진입해봐', '전략 공격적으로 바꿔줘', '비상정지 켜줘', '정지 해제', 'show signals', 'switch to conservative'];

export default function App() {
  const [s, setS] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [chat, setChat] = useState([{ who: 'agent', text: '안녕하세요! HSK Guard Agent입니다. 한국어/English 모두 가능해요. "도움말" 또는 "help"를 입력해 보세요.' }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [wallet, setWallet] = useState(null);
  const [chainId, setChainId] = useState(177);
  const [vaultAddr, setVaultAddr] = useState('');
  const [txs, setTxs] = useState([]);
  const [sym, setSym] = useState('WHSK');
  const chatRef = useRef();

  const load = () => fetch('/api/state').then((r) => r.json()).then(setS).catch(() => {});
  useEffect(() => { load(); const id = setInterval(load, 2000); fetch('/api/config').then((r) => r.json()).then((c) => { setCfg(c); setVaultAddr(c.vaults[177] || c.vaults[133] || ''); }); return () => clearInterval(id); }, []);
  useEffect(() => { chatRef.current?.scrollTo(0, 1e9); }, [chat]);

  async function send(text) {
    const msg = (text ?? input).trim(); if (!msg) return;
    setInput(''); setChat((c) => [...c, { who: 'user', text: msg }]); setBusy(true);
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: msg }) }).then((x) => x.json());
      setChat((c) => [...c, { who: 'agent', text: r.reply, via: r.via, intent: r.intent?.intent }]);
      if (['set', 'strategy', 'pause', 'unpause'].includes(r.intent?.intent)) { setFlash(true); setTimeout(() => setFlash(false), 1200); }
      load();
    } finally { setBusy(false); }
  }

  const addTx = (t) => setTxs((x) => [t, ...x].slice(0, 8));
  async function doConnect() { try { setWallet(await connect(chainId)); } catch (e) { addTx({ label: 'connect', err: e.shortMessage || e.message }); } }
  async function onchain(label, fn) {
    try {
      if (!wallet) throw new Error('Connect wallet first'); if (!ethers.isAddress(vaultAddr)) throw new Error('Enter deployed HSKGuardVault address');
      const v = vault(vaultAddr, cfg.vaultAbi, wallet.signer); const tx = await fn(v);
      addTx({ label, hash: tx.hash, pending: true }); const rc = await tx.wait();
      addTx({ label: `${label} ✓ block ${rc.blockNumber}`, hash: tx.hash });
    } catch (e) { addTx({ label, err: (e.shortMessage || e.message).slice(0, 140) }); }
  }
  const explorer = cfg?.networks?.[chainId]?.explorer;
  const tokenAddr = (t) => cfg.tokens[t].address;

  async function guardedSwap() {
    const pool = s.market?.pools?.[sym]; const usd = Math.min(s.policy.maxTradeSize, 5);
    const exp = usd / (pool.quote?.buyPrice || pool.mid); const minOut = exp * (1 - Math.min(s.policy.maxSlippageBps, 50) / 10000);
    const sig = s.signals?.[sym]; const edge = Math.max(0, Math.round(sig?.netEdgeBps || 0));
    await onchain(`executeGuardedSwap ${usd} USDT→${sym}`, (v) => v.executeGuardedSwap(cfg.hskswap.router, tokenAddr('USDT'), tokenAddr(sym), 3000,
      ethers.parseUnits(String(usd), 6), ethers.parseUnits(exp.toFixed(18), 18), ethers.parseUnits(minOut.toFixed(18), 18), edge));
  }
  async function simulateGuard() {
    try {
      const pool = s.market?.pools?.[sym]; const usd = Math.min(s.policy.maxTradeSize, 5); const exp = usd / pool.mid;
      const p = wallet?.provider || new ethers.JsonRpcProvider(cfg.networks[chainId].rpc);
      const v = vault(vaultAddr, cfg.vaultAbi, p);
      const [ok, reason] = await v.checkGuard(cfg.hskswap.router, tokenAddr('USDT'), tokenAddr(sym), ethers.parseUnits(String(usd), 6),
        ethers.parseUnits(exp.toFixed(18), 18), ethers.parseUnits((exp * 0.995).toFixed(18), 18), Math.max(0, Math.round(s.signals?.[sym]?.netEdgeBps || 0)));
      const txt = await v.reasonText(reason); addTx({ label: `checkGuard → ${ok ? 'PASS' : 'BLOCK'} (${txt})` });
    } catch (e) { addTx({ label: 'checkGuard', err: (e.shortMessage || e.message).slice(0, 140) }); }
  }

  if (!s) return <div className="loading">Connecting to HSK Chain mainnet…</div>;
  const pnl = s.equity - s.startEquity; const m = s.market;
  const pr = s.prices?.[sym];
  return (
    <div className="app">
      <header>
        <div className="brand"><span className="logo">◆</span> HSK Guard Agent <span className="tag">Track 1 · AI Agent Trading</span></div>
        <div className="stats">
          <span className="live"><i /> HSK Chain Mainnet · 177</span>
          <span>Block <b>#{m?.blockNumber?.toLocaleString() ?? '—'}</b></span>
          <span>Gas <b>{f(m?.gasPriceGwei, 3)}</b> gwei</span>
          <span>RPC <b>{m?.latencyMs ?? '—'}ms</b></span>
          <span className={s.paused ? 'pill red' : 'pill green'}>{s.paused ? '⛔ PAUSED' : '● GUARD ARMED'}</span>
          <span className="pill">PAPER EXECUTION</span>
        </div>
      </header>

      <main>
        <section className="col left">
          <div className="card">
            <h3>HSKSwap Market <small>on-chain · slot0 + QuoterV2</small></h3>
            {Object.entries(m?.pools || {}).map(([k, p]) => (
              <div key={k} className={`mkt ${sym === k ? 'sel' : ''}`} onClick={() => setSym(k)}>
                <div><b>{p.pair}</b><span className="src">REAL</span></div>
                <div className="px">{f(p.mid, k === 'WHSK' ? 5 : 2)}</div>
                <div className="sub">bid {f(p.quote?.sellPrice, k === 'WHSK' ? 5 : 2)} · ask {f(p.quote?.buyPrice, k === 'WHSK' ? 5 : 2)} · RT cost {f(p.quote?.roundTripCostBps, 1)} bps · tick {p.tick}</div>
                {s.prices?.[k]?.sim && <div className="sub sim">SIM overlay {f(s.prices[k].sim, k === 'WHSK' ? 5 : 2)} (demo volatility)</div>}
              </div>))}
          </div>
          <div className="card">
            <h3>Signal Scanner <small>momentum − executable cost = net edge</small></h3>
            <table><thead><tr><th>Asset</th><th>Side</th><th>Gross</th><th>Cost</th><th>Net</th></tr></thead><tbody>
              {s.targets.map((k) => { const g = s.signals?.[k] || {}; const pass = g.netEdgeBps >= s.policy.minEdgeBps;
                return <tr key={k}><td>{k}</td><td className={g.side === 'BUY' ? 'up' : g.side === 'SELL' ? 'down' : ''}>{g.side || '…'}</td><td>{f(g.grossBps, 1)}</td><td>{f(g.costBps, 1)}</td><td className={pass ? 'up' : 'muted'}>{f(g.netEdgeBps, 1)} {pass ? '✓' : '✗'}</td></tr>; })}
            </tbody></table>
            <div className="sub">min edge {s.policy.minEdgeBps} bps · scan every {s.intervalSec}s · autopilot {s.autopilot ? 'ON' : 'OFF'}</div>
          </div>
          <div className="card">
            <h3>Positions <small>PAPER fills at QuoterV2 prices</small></h3>
            {s.positions.length === 0 && <div className="muted">No open positions · 보유 포지션 없음</div>}
            {s.positions.map((p) => <div key={p.sym} className="pos"><b>{p.sym}</b> {f(p.qty, 4)} @ {f(p.avgCost, 4)} <span className={p.pnl >= 0 ? 'up' : 'down'}>{p.pnl >= 0 ? '+' : ''}{f(p.pnl)} ({f(p.pnlPct)}%)</span></div>)}
            <div className="sub">Cash {f(s.cash)} USDT · fills {s.tradeCount} · guard blocks {s.blockedCount}</div>
          </div>
        </section>

        <section className="col mid">
          <div className="card kpis">
            <div><label>Equity</label><b>{f(s.equity)} <small>USDT</small></b></div>
            <div><label>PnL</label><b className={pnl >= 0 ? 'up' : 'down'}>{pnl >= 0 ? '+' : ''}{f(pnl)} ({f(pnl / s.startEquity * 100)}%)</b></div>
            <div><label>Drawdown</label><b>{f((s.peakEquity - s.equity) / s.peakEquity * 100)}%</b></div>
            <div><label>Daily volume</label><b>{f(s.dailyVolume)} / {f(s.policy.dailyVolumeLimit, 0)}</b></div>
          </div>
          <div className="card"><h3>Equity curve <small>real-time PnL</small></h3><Spark data={s.equitySeries.map((x) => x.e)} color={pnl >= 0 ? '#3ddc97' : '#ff5c7a'} /></div>
          <div className="card"><h3>{sym}/USDT price <small>{pr?.sim ? 'green = SIM overlay · dashed = REAL on-chain' : 'REAL on-chain mid'}</small></h3>
            <Spark data={pr?.history?.map((x) => x.p)} color="#5aa9ff" height={110} second={pr?.sim ? pr.history.map((x) => x.real) : null} /></div>
          <div className="card log">
            <h3>Audit log <small>trades · fail-closed blocks · policy changes</small></h3>
            <div className="logs">{s.log.map((l) => <div key={l.id} className={`l ${l.type}`}><span className="t">{time(l.ts)}</span><span className="ty">{l.type}</span><span>{l.msg}</span></div>)}</div>
          </div>
        </section>

        <section className="col right">
          <div className={`card guard ${flash ? 'flash' : ''}`}>
            <h3>On-chain Risk Guard <small>HSKGuardVault · {s.strategy}</small></h3>
            {POLICY_LABELS.map(([k, l, u]) => <div key={k} className="row"><span>{l}</span><b>{f(s.policy[k], u === 'bps' ? 0 : 2)} <small>{u}</small></b></div>)}
            <div className="row"><span>Kill switch</span><b className={s.paused ? 'down' : 'up'}>{s.paused ? 'PAUSED' : 'armed'}</b></div>
            <div className="row"><span>Whitelist</span><b><small>USDT USDC WHSK WETH · HSKSwap router</small></b></div>
            <div className="wallet">
              <div className="wrow">
                <select value={chainId} onChange={(e) => setChainId(+e.target.value)}><option value={177}>Mainnet 177</option><option value={133}>Testnet 133</option></select>
                <button onClick={doConnect}>{wallet ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : 'Connect wallet'}</button>
              </div>
              <input placeholder="HSKGuardVault address 0x…" value={vaultAddr} onChange={(e) => setVaultAddr(e.target.value.trim())} />
              <div className="btns">
                <button onClick={() => onchain('updatePolicy', (v) => v.updatePolicy(toPolicyTuple(s.policy)))}>Sync policy on-chain</button>
                <button onClick={simulateGuard}>checkGuard()</button>
                <button onClick={guardedSwap}>executeGuardedSwap</button>
                <button className="danger" onClick={() => onchain('emergencyPause', (v) => v.emergencyPause('kill switch from dashboard'))}>Emergency pause</button>
              </div>
              {txs.map((t, i) => <div key={i} className={`tx ${t.err ? 'down' : ''}`}>{t.label}{t.hash && <> · <a href={`${explorer}/tx/${t.hash}`} target="_blank" rel="noreferrer">{t.hash.slice(0, 10)}…</a></>}{t.err && ` — ${t.err}`}</div>)}
            </div>
          </div>
          <div className="card chat">
            <h3>Agent chat <small>KR / EN · deterministic + optional LLM</small></h3>
            <div className="msgs" ref={chatRef}>{chat.map((c, i) => <div key={i} className={`msg ${c.who}`}>{c.text}{c.via && <em>{c.intent} · {c.via}</em>}</div>)}</div>
            <div className="chips">{SUGGEST.map((x) => <button key={x} onClick={() => send(x)}>{x}</button>)}</div>
            <form onSubmit={(e) => { e.preventDefault(); send(); }}><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="예: 손절선 3%로 바꿔줘 / stop loss 3%" disabled={busy} /><button disabled={busy}>Send</button></form>
          </div>
        </section>
      </main>
      <footer>Real data: HSK Chain mainnet RPC, HSKSwap V3 pools &amp; QuoterV2 · Simulated: PAPER fills and optional SIM volatility overlay (labelled) · On-chain execution via HSKGuardVault + your wallet</footer>
    </div>
  );
}

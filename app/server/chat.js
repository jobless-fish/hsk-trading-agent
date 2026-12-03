// Deterministic bilingual (KR/EN) command parser. Optional LLM (OpenAI-compatible) only maps free text -> intent JSON.
import { state, PRESETS, positionsView, equity, tryTrade, computeSignal, priceOf, log } from './agent.js';

const num = (s) => { const m = s.match(/(-?\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : null; };
const pct = (s) => { const m = s.match(/(\d+(?:\.\d+)?)\s*(%|퍼센트|percent|프로)/i); return m ? parseFloat(m[1]) : null; };
const bpsOrPct = (s) => { const pc = pct(s); if (pc != null) return Math.round(pc * 100); const m = s.match(/(\d+(?:\.\d+)?)\s*bps/i); if (m) return Math.round(+m[1]); const n = num(s); return n == null ? null : (n <= 50 ? Math.round(n * 100) : Math.round(n)); };
const symOf = (s) => (/weth|\beth\b|이더/i.test(s) ? 'WETH' : /whsk|\bhsk\b|해시키/i.test(s) ? 'WHSK' : null);
const usdAmount = (s) => {
  const n = num(s.replace(/\d+(\.\d+)?\s*(%|bps|퍼센트|프로)/gi, '')); if (n == null) return null;
  const sym = /\b(w?hsk)\b/i.test(s) && !/usd/i.test(s) ? 'WHSK' : /\b(w?eth)\b/i.test(s) && !/usd/i.test(s) ? 'WETH' : null;
  return sym && priceOf(sym) && /(\d+(?:\.\d+)?)\s*(w?hsk|w?eth)/i.test(s) ? { usd: n * priceOf(sym), raw: n, unit: sym } : { usd: n, raw: n, unit: 'USDT' };
};

export function parse(text) {
  const t = text.trim(); const s = t.toLowerCase();
  if (/(help|도움|명령어|뭐 할 수)/i.test(s)) return { intent: 'help' };
  if (/(해제|풀어|재개|resume|unpause|다시 시작)/i.test(s)) return { intent: 'unpause' };
  if (/(비상\s*정지|킬\s*스위치|kill|emergency|pause|거래\s*중지|정지)/i.test(s)) return { intent: 'pause' };
  if (/(보수|안전|conservative|safe)/i.test(s)) return { intent: 'strategy', value: 'conservative' };
  if (/(공격|aggressive|degen)/i.test(s)) return { intent: 'strategy', value: 'aggressive' };
  if (/(균형|중립|balanced|default|기본)/i.test(s) && /(전략|strategy|모드|mode)/i.test(s)) return { intent: 'strategy', value: 'balanced' };
  if (/(손절|stop.?loss)/i.test(s)) return { intent: 'set', key: 'stopLossBps', value: bpsOrPct(s) };
  if (/(슬리피지|slippage)/i.test(s)) return { intent: 'set', key: 'maxSlippageBps', value: bpsOrPct(s) };
  if (/(엣지|edge)/i.test(s)) return { intent: 'set', key: 'minEdgeBps', value: bpsOrPct(s) };
  if (/(일일|하루|daily)/i.test(s) && /(손실|loss)/i.test(s)) return { intent: 'set', key: 'dailyLossLimit', value: usdAmount(s) };
  if (/(일일|하루|daily)/i.test(s) && /(거래량|volume|한도|limit)/i.test(s)) return { intent: 'set', key: 'dailyVolumeLimit', value: usdAmount(s) };
  if (/(포지션\s*비중|비중|position size|bps of|max trade bps|잔고의)/i.test(s) && pct(s) != null) return { intent: 'set', key: 'maxTradeBps', value: Math.round(pct(s) * 100) };
  if (/(최대|max|건당|per trade|거래\s*한도|trade size|포지션\s*크기|position)/i.test(s) && /(한도|limit|size|크기|줄여|늘려|로|to)/i.test(s) && num(s) != null && !/(진입|매수|buy|enter|long|청산|sell)/i.test(s)) return { intent: 'set', key: 'maxTradeSize', value: usdAmount(s) };
  if (/(빈도|주기|간격|frequency|interval|every)/i.test(s)) return { intent: 'interval', value: num(s) };
  if (/(자동|auto|autopilot)/i.test(s)) return { intent: 'autopilot', value: !/(끄|꺼|중지|off|stop|disable)/i.test(s) };
  if (/(시뮬|sim|변동성|volatility)/i.test(s)) return { intent: 'sim', value: !/(끄|꺼|off|disable)/i.test(s) };
  if (/(대상|타겟|target|만 거래|only)/i.test(s) && symOf(s)) return { intent: 'targets', value: /(둘\s*다|both|all|전부)/i.test(s) ? ['WHSK', 'WETH'] : [symOf(s)] };
  if (/(청산|매도|팔아|sell|close|exit|정리)/i.test(s)) return { intent: 'trade', side: 'SELL', sym: symOf(s) || 'ALL', amount: num(s) != null ? usdAmount(s) : null };
  if (/(진입|매수|사줘|사봐|buy|long|enter|들어가)/i.test(s)) return { intent: 'trade', side: 'BUY', sym: symOf(s) || 'WHSK', amount: num(s.replace(/w?hsk\/usd[ct]|weth\/usd[ct]/gi, '')) != null ? usdAmount(s.replace(/w?hsk\/usd[ct]|weth\/usd[ct]/gi, '')) : null };
  if (/(시그널|신호|signal|시장|market|가격|price|스프레드|spread)/i.test(s)) return { intent: 'market' };
  if (/(포지션|손익|pnl|p&l|position|잔고|balance|status|상태|수익)/i.test(s)) return { intent: 'status' };
  if (/(정책|policy|리스크|risk|가드|guard)/i.test(s)) return { intent: 'policy' };
  return { intent: 'unknown' };
}

const f = (n, d = 2) => Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const LABEL = { maxTradeSize: ['건당 최대 거래', 'Max trade size', 'USDT'], maxTradeBps: ['잔고 대비 최대 비중', 'Max trade share', 'bps'], dailyVolumeLimit: ['일일 거래량 한도', 'Daily volume limit', 'USDT'], dailyLossLimit: ['일일 손실 한도', 'Daily loss limit', 'USDT'], minEdgeBps: ['최소 순엣지', 'Min net edge', 'bps'], maxSlippageBps: ['최대 슬리피지', 'Max slippage', 'bps'], stopLossBps: ['손절선', 'Stop-loss', 'bps'] };
const REASON_KO = { PAUSED: '비상정지 상태', TOKEN_NOT_ALLOWED: '화이트리스트 외 토큰', TRADE_TOO_LARGE: '건당 최대 거래 한도 초과', TRADE_BPS_EXCEEDED: '잔고 대비 비중 한도 초과', DAILY_VOLUME_EXCEEDED: '일일 거래량 한도 초과', EDGE_TOO_LOW: '순엣지가 최소 기준 미달', SLIPPAGE_TOO_HIGH: '슬리피지 한도 초과', INSUFFICIENT_BALANCE: '잔고 부족', NO_PRICE: '가격 데이터 없음' };

export function execute(cmd, ko) {
  const T = (k, e) => (ko ? k : e);
  const P = state.policy;
  switch (cmd.intent) {
    case 'help': return T('명령 예시: "내 포지션이랑 손익 보여줘" · "최대 거래 한도 50 USDT로 줄여줘" · "손절선 3%로" · "WHSK/USDT 지금 진입해봐" · "WHSK 청산" · "비상정지 켜줘" / "정지 해제" · "전략 보수적으로" · "슬리피지 0.5%" · "최소 엣지 10bps" · "자동매매 꺼줘" · "시그널 보여줘"',
      'Try: "show my positions and PnL" · "set max trade to 50 USDT" · "stop loss 3%" · "enter WHSK/USDT now" · "close WHSK" · "emergency pause" / "resume" · "switch to conservative" · "slippage 0.5%" · "min edge 10 bps" · "autopilot off" · "show signals"');
    case 'status': {
      const pos = positionsView(); const e = equity(); const pnl = e - state.startEquity;
      const lines = pos.map((p) => `${p.sym} ${f(p.qty, 4)} @ ${f(p.avgCost, 4)} → ${f(p.price, 4)} | ${p.pnl >= 0 ? '+' : ''}${f(p.pnl)} USDT (${f(p.pnlPct)}%)`);
      return T(`총 자산 ${f(e)} USDT · 누적 손익 ${pnl >= 0 ? '+' : ''}${f(pnl)} USDT (${f(pnl / state.startEquity * 100)}%) · 현금 ${f(state.cash)} USDT\n${lines.length ? lines.join('\n') : '보유 포지션 없음'}\n체결 ${state.tradeCount}건 · 가드 차단 ${state.blockedCount}건 · 상태 ${state.paused ? '⛔ 비상정지' : '✅ 가동 중'}`,
        `Equity ${f(e)} USDT · PnL ${pnl >= 0 ? '+' : ''}${f(pnl)} USDT (${f(pnl / state.startEquity * 100)}%) · Cash ${f(state.cash)} USDT\n${lines.length ? lines.join('\n') : 'No open positions'}\n${state.tradeCount} fills · ${state.blockedCount} guard blocks · ${state.paused ? '⛔ PAUSED' : '✅ running'}`);
    }
    case 'policy': return Object.entries(P).map(([k, v]) => `${T(LABEL[k][0], LABEL[k][1])}: ${v} ${LABEL[k][2]}`).join('\n');
    case 'set': {
      let v = cmd.value; if (v && typeof v === 'object') v = v.usd;
      if (v == null || !Number.isFinite(v) || v < 0) return T('숫자를 이해하지 못했어요. 예: "손절선 3%로"', 'I need a number, e.g. "stop loss 3%".');
      if (/Bps$/.test(cmd.key) && v > 10000) return T('10000 bps(100%) 이하만 가능합니다.', 'Must be ≤ 10000 bps.');
      if (cmd.key === 'stopLossBps' && v === 0) return T('손절선은 0이 될 수 없습니다 (fail-closed).', 'Stop-loss cannot be 0 (fail-closed).');
      const old = P[cmd.key]; P[cmd.key] = Math.round(v * 100) / 100; state.strategy = 'custom';
      log('POLICY', `${LABEL[cmd.key][1]}: ${old} → ${P[cmd.key]} ${LABEL[cmd.key][2]}`, { key: cmd.key });
      const extra = cmd.value?.unit && cmd.value.unit !== 'USDT' ? ` (${cmd.value.raw} ${cmd.value.unit} ≈ ${f(v)} USDT)` : '';
      return T(`✅ ${LABEL[cmd.key][0]}: ${old} → ${P[cmd.key]} ${LABEL[cmd.key][2]}${extra}. 온체인 반영은 [Sync policy on-chain] 버튼으로 updatePolicy 서명하세요.`,
        `✅ ${LABEL[cmd.key][1]}: ${old} → ${P[cmd.key]} ${LABEL[cmd.key][2]}${extra}. Use [Sync policy on-chain] to sign updatePolicy.`);
    }
    case 'strategy': {
      state.policy = { ...PRESETS[cmd.value] }; state.strategy = cmd.value;
      log('POLICY', `Strategy preset → ${cmd.value}`);
      const n = { conservative: ['보수적', 'conservative'], aggressive: ['공격적', 'aggressive'], balanced: ['균형', 'balanced'] }[cmd.value];
      return T(`✅ 전략을 ${n[0]}으로 변경: 건당 ${state.policy.maxTradeSize} USDT, 손절 ${state.policy.stopLossBps / 100}%, 최소 엣지 ${state.policy.minEdgeBps}bps, 슬리피지 ${state.policy.maxSlippageBps / 100}%`,
        `✅ Strategy → ${n[1]}: ${state.policy.maxTradeSize} USDT/trade, stop-loss ${state.policy.stopLossBps / 100}%, min edge ${state.policy.minEdgeBps} bps, slippage ${state.policy.maxSlippageBps / 100}%`);
    }
    case 'pause': state.paused = true; log('PAUSE', 'Emergency pause (kill switch) via chat'); return T('⛔ 비상정지 ON. 모든 신규 거래가 가드에서 차단됩니다. 온체인은 [Emergency pause] 버튼으로 emergencyPause()를 호출하세요.', '⛔ Kill switch ON. Every new trade is blocked by the guard. Call emergencyPause() on-chain via the button.');
    case 'unpause': state.paused = false; state.peakEquity = equity(); log('POLICY', 'Unpaused by owner via chat'); return T('✅ 비상정지 해제. (온체인 unpause는 owner만 가능)', '✅ Resumed. (On-chain unpause is owner-only.)');
    case 'interval': { const v = Math.max(2, Math.min(300, cmd.value || 6)); state.intervalSec = v; log('POLICY', `Scan interval → ${v}s`); return T(`✅ 스캔 주기 ${v}초`, `✅ Scan interval ${v}s`); }
    case 'autopilot': state.autopilot = cmd.value; log('POLICY', `Autopilot ${cmd.value ? 'ON' : 'OFF'}`); return T(`자동매매 ${cmd.value ? 'ON ✅' : 'OFF ⏸'}`, `Autopilot ${cmd.value ? 'ON ✅' : 'OFF ⏸'}`);
    case 'sim': state.simVolatility = cmd.value; log('POLICY', `SIM volatility overlay ${cmd.value ? 'ON' : 'OFF'}`); return T(`SIM 변동성 오버레이 ${cmd.value ? 'ON (데모용, 화면에 SIM 표시)' : 'OFF (실제 온체인 가격만 사용)'}`, `SIM overlay ${cmd.value ? 'ON (demo, labelled SIM)' : 'OFF (pure on-chain prices)'}`);
    case 'targets': state.targets = cmd.value; log('POLICY', `Targets → ${cmd.value.join(', ')}`); return T(`✅ 대상 자산: ${cmd.value.join(', ')}`, `✅ Target assets: ${cmd.value.join(', ')}`);
    case 'market': return state.targets.map((s) => { const g = state.signals[s] || computeSignal(s); const pool = state.market?.pools?.[s]; return `${s}/USDT mid ${pool?.mid ? f(pool.mid, 4) : '-'} (on-chain) · ${T('시그널', 'signal')} ${g.side} · gross ${f(g.grossBps, 1)} bps − cost ${f(g.costBps, 1)} = net ${f(g.netEdgeBps, 1)} bps`; }).join('\n');
    case 'trade': {
      const syms = cmd.sym === 'ALL' ? Object.keys(state.positions).filter((k) => state.positions[k].qty > 0) : [cmd.sym];
      if (!syms.length) return T('청산할 포지션이 없습니다.', 'No positions to close.');
      return syms.map((sym) => {
        const sig = computeSignal(sym);
        // manual intent: user conviction counts as the signal, but the net edge must still clear minEdge after costs
        const edge = cmd.side === 'SELL' ? Math.max(sig.netEdgeBps, P.minEdgeBps) : Math.max(sig.netEdgeBps, 0) + (state.simVolatility ? 0 : 0);
        const r = tryTrade(sym, cmd.side, cmd.amount?.usd ?? undefined, cmd.side === 'SELL' ? edge : Math.max(sig.netEdgeBps, Math.abs(sig.grossBps) - sig.costBps), 'chat');
        if (r.ok) return T(`✅ ${cmd.side === 'BUY' ? '진입' : '청산'} 체결: ${sym} ${f(r.qty, 4)} (${f(r.usd)} USDT) — 모든 가드 통과 [PAPER]`, `✅ ${cmd.side} filled: ${sym} ${f(r.qty, 4)} (${f(r.usd)} USDT) — all guards passed [PAPER]`);
        return T(`🛑 Fail-closed 차단: ${REASON_KO[r.reason] || r.reason} (${r.reason}). 순엣지 ${f(sig.netEdgeBps, 1)}bps / 기준 ${P.minEdgeBps}bps.`, `🛑 Blocked (fail-closed): ${r.reason}. Net edge ${f(sig.netEdgeBps, 1)} bps vs min ${P.minEdgeBps} bps.`);
      }).join('\n');
    }
    default: return T('이해하지 못했어요. "도움말"이라고 입력해 보세요.', 'Sorry, I did not get that. Type "help".');
  }
}

async function llmIntent(text) {
  const key = process.env.OPENAI_API_KEY || process.env.LLM_API_KEY; if (!key) return null;
  const base = process.env.LLM_BASE_URL || 'https://api.openai.com/v1';
  try {
    const r = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: process.env.LLM_MODEL || 'gpt-4o-mini', temperature: 0, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: 'Rewrite the user trading request into ONE short canonical English command from this list and return JSON {"command": "..."}: "show positions", "show policy", "show signals", "help", "emergency pause", "resume", "strategy conservative|balanced|aggressive", "stop loss N%", "slippage N%", "min edge N bps", "max trade N usdt", "daily volume N usdt", "daily loss N usdt", "buy WHSK|WETH [N usdt]", "sell WHSK|WETH|all", "autopilot on|off", "interval N", "target WHSK|WETH|both". If unclear return {"command":"help"}.' }, { role: 'user', content: text }] }),
      signal: AbortSignal.timeout(8000) });
    const j = await r.json(); return JSON.parse(j.choices[0].message.content).command;
  } catch { return null; }
}

export async function handleChat(text) {
  const ko = /[가-힣]/.test(text);
  let cmd = parse(text); let via = 'deterministic';
  if (cmd.intent === 'unknown') { const c = await llmIntent(text); if (c) { cmd = parse(c); via = 'llm'; } }
  return { reply: execute(cmd, ko), intent: cmd, via };
}

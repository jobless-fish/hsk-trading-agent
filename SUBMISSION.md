# DoraHacks BUIDL submission — HSK Guard Agent

**Track:** AI Agent Trading
**Name:** HSK Guard Agent
**Tagline (≤ 140 chars):** A conversational AI trading agent for HSKSwap that can only trade through a fail-closed on-chain risk guard on HSK Chain.

**GitHub:** https://github.com/jobless-fish/hsk-trading-agent
**Demo video:** https://youtu.be/<id>
**Mainnet contract (HSK Chain 177):** `0x…` — https://hsk.blockscout.com/address/0x…
**Testnet contract (HSK Chain 133):** [`0x2127512D2EDc11FE425Da9914C6f45Abaf81Ad7d`](https://testnet-explorer.hsk.xyz/address/0x2127512D2EDc11FE425Da9914C6f45Abaf81Ad7d) — deploy tx [`0x693372d0225a998301f6c0c15f8f9f60fab5aa4baddbf55915e4d0ddd37644b0`](https://testnet-explorer.hsk.xyz/tx/0x693372d0225a998301f6c0c15f8f9f60fab5aa4baddbf55915e4d0ddd37644b0)

## Short description
HSK Guard Agent monitors real HSKSwap pools on HSK Chain mainnet. It prices every opportunity net of executable costs (QuoterV2 fee + impact) and trades only through HSKGuardVault, an on-chain policy contract with trade and daily limits, min-edge and slippage checks, stop-loss, whitelists and a kill switch. Users steer it in Korean or English chat.

## Long description
**Problem.** Autonomous trading agents need keys, and a key with no limits is a liability: a hallucination, a prompt injection, a stale quote or a bug can drain a wallet in one transaction. Most "AI trading bots" put the risk checks in the same off-chain process that makes the decisions.

**Solution.** HSK Guard Agent separates *decision* from *permission*.
- **Decision (off-chain):** the agent reads HSK Chain mainnet every few seconds: block, gas, HSKSwap V3 `slot0`, tick and liquidity for WHSK/USDT and WETH/USDT. It also requests two-way QuoterV2 quotes to get the real bid/ask and round-trip cost. A momentum signal is converted into a **net edge after executable cost**. If the net edge is below the policy's minimum, the agent logs a fail-closed SKIP instead of trading.
- **Permission (on-chain):** `HSKGuardVault` holds the funds. The agent key can only call `executeGuardedSwap`, which checks paused state, token and router whitelists, quote-pair, balance, per-trade notional, % of balance, daily volume, minimum edge and slippage budget before calling the HSKSwap SwapRouter02. A failing trade is **not executed**. It emits `TradeBlockedByGuard(reason)`, leaving an auditable on-chain refusal trail. `reportEquity` triggers stop-loss and daily-loss auto-pause. The agent or owner can hit the kill switch, but only the owner can unpause, withdraw or change policy.
- **Human control through conversation:** a bilingual (KR/EN) deterministic command parser handles commands such as "내 포지션이랑 손익 보여줘", "최대 거래 한도 50 USDT로 줄여줘", "손절선 3%로", "전략 보수적으로", "WHSK/USDT 지금 진입해봐" and "비상정지 켜줘". It works with no API key. An optional OpenAI-compatible LLM only rewrites free text into those canonical commands, so it can never bypass a guard. Policy changes show up instantly in the guard panel and can be pushed on-chain with one wallet signature (`updatePolicy`).

**Transparency.** The UI labels what is real (mainnet RPC, HSKSwap pool state, QuoterV2 quotes, wallet transactions) and what is simulated (PAPER portfolio fills, optional SIM volatility overlay for demos).

**Testing.** 11 Foundry tests cover passing trades, size, daily volume, slippage, edge, pause, token and router whitelist, stop-loss, role separation, policy validation and router minOut failure.

## Tech stack
Solidity 0.8.24 · Foundry (forge test / forge script) · HSK Chain Mainnet 177 & Testnet 133 · HSKSwap V3 (Factory, SwapRouter02, QuoterV2) · Node.js + Express · ethers v6 · React + Vite · optional OpenAI-compatible LLM

## Track 1 highlights
- Real HSKSwap mainnet market data: pool state + executable QuoterV2 bid/ask.
- Spread- and cost-aware signal engine. Opportunities are measured **after** fees and price impact.
- Autonomous execution loop with a configurable scan interval and target assets.
- On-chain fail-closed guard: max trade size and %, daily volume/loss, min edge, max slippage, stop-loss, whitelists, kill switch, owner/agent role split.
- Conversational control (Korean + English) for positions, PnL, position size, frequency, risk appetite and target assets.
- Auditable: on-chain `TradeExecuted` / `TradeBlockedByGuard` / `RiskPolicyUpdated` / `EmergencyPaused` + live audit log.

## Seoul Demo Day
Our team is based in Seoul and **can present in person at the Seoul Demo Day on December 5, 2026**.

---

# 3-minute demo video script

| Time | Screen | Narration (EN; Korean optional) |
|---|---|---|
| 0:00–0:15 | Title → dashboard header (live block, gas, "GUARD ARMED") | "This is HSK Guard Agent, an AI trading agent for HSKSwap that can only trade through a fail-closed risk guard on HSK Chain." |
| 0:15–0:40 | Left: HSKSwap Market cards (REAL badge, bid/ask, RT cost) | "Everything here is live from HSK Chain mainnet: block height, gas, the WHSK/USDT and WETH/USDT pool state, and executable bid/ask from HSKSwap's QuoterV2. That gives us the real round-trip cost." |
| 0:40–1:05 | Signal Scanner + audit log SKIP lines | "The agent turns momentum into a net edge after fees and price impact. When the edge doesn't clear the bar, it doesn't trade. It writes a fail-closed SKIP instead." |
| 1:05–1:30 | Chat: "WHSK/USDT 지금 진입해봐" → 🛑 EDGE_TOO_LOW | "Even when I ask it to buy, the guard says no: the edge is negative after costs." |
| 1:30–1:55 | Chat: "전략 공격적으로 바꿔줘", "손절선 3%로 바꿔줘", "최대 거래 한도 50 USDT로 줄여줘" → guard panel flashes; autopilot fills appear; "내 포지션이랑 손익 보여줘" | "I steer it in Korean or English. Risk appetite, stop-loss and position size update instantly, and the agent reports positions and PnL in real time." |
| 1:55–2:25 | Connect wallet → [Sync policy on-chain] → Blockscout tx; [checkGuard()] result | "The same policy lives on-chain in HSKGuardVault. One signature pushes it with updatePolicy, and checkGuard simulates any trade before it's sent." |
| 2:25–2:45 | Chat: "비상정지 켜줘" → PAUSED, next entry blocked; [Emergency pause] tx | "Kill switch: the agent or the owner can pause. Only the owner can unpause or withdraw. The agent key can never move funds out." |
| 2:45–3:00 | README requirement table / `forge test` 11 passed | "Eleven contract tests pass, and the vault is deployed on HSK Chain mainnet. Safe autonomy for on-chain trading. Thank you, and see you at Demo Day in Seoul." |

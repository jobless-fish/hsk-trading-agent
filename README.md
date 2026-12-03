# HSK Guard Agent — conversational AI trading on HSKSwap with a fail-closed on-chain risk guard

> **HSK Chain Horizon Hackathon · Seoul — Track 1: AI Agent Trading**

An AI trading agent that watches **real HSKSwap pools on HSK Chain mainnet**, computes a **net edge after executable costs** (fee + price impact from HSKSwap QuoterV2), and can only trade through **`HSKGuardVault`**, a smart contract that enforces per-trade size, daily volume, daily loss, minimum edge, maximum slippage, stop-loss, token and router whitelists, and a kill switch. Everything fails closed. Users steer the agent in **Korean or English chat**: "손절선 3%로 바꿔줘", "WHSK/USDT 지금 진입해봐", "emergency pause". The guard panel, PnL chart and audit log update instantly. A connected wallet can push the same policy on-chain with `updatePolicy`.

## Why it matters
Autonomous agents that hold keys are dangerous. A prompt injection, a bug or a bad quote can drain a wallet. HSK Guard Agent splits **decision** (off-chain AI and signals) from **permission** (on-chain policy):
- the **agent key can only call `executeGuardedSwap`**. It can never withdraw or loosen the policy.
- every guard failure is **logged on-chain** (`TradeBlockedByGuard`) instead of silently reverting, which gives an auditable refusal trail.
- the **owner** (human / multisig) owns the funds, the policy, the whitelist and unpausing.

## Architecture
```mermaid
flowchart LR
  subgraph HSK["HSK Chain Mainnet (177)"]
    P1[(HSKSwap V3 pool<br/>WHSK/USDT 0.3%)]
    P2[(HSKSwap V3 pool<br/>WETH/USDT 0.3%)]
    Q[QuoterV2]
    R[SwapRouter02]
    V[[HSKGuardVault<br/>fail-closed risk guard]]
  end
  subgraph Agent["Agent server (Node/Express)"]
    M[Market monitor<br/>slot0 · liquidity · block · gas]
    S[Signal engine<br/>momentum − executable cost = net edge]
    G[Guard mirror<br/>same rules as checkGuard]
    C[KR/EN chat parser<br/>+ optional LLM]
    L[(Audit log · PnL)]
  end
  UI[Trading terminal UI<br/>React + ethers]
  W[Owner wallet<br/>MetaMask / OKX]
  P1 & P2 --> M --> S --> G --> L
  Q --> S
  C --> G
  UI <--> C
  UI <--> L
  W -- updatePolicy / emergencyPause --> V
  W -- executeGuardedSwap --> V -- only if all guards pass --> R --> P1
```

## Track 1 requirement mapping
| Track 1 asks for | Where it lives |
|---|---|
| AI agent trading on a DEX such as HSKSwap | `app/server/chain.js` reads the HSKSwap Factory `0x972c…c742`, SwapRouter02 `0x2c16…D8F3`, QuoterV2 `0x603f…BbFDD` and pools on mainnet. `HSKGuardVault.executeGuardedSwap` calls SwapRouter02 `exactInputSingle` |
| Monitor markets, analyze on-chain data | Every N seconds: block height, gas, `slot0` mid, tick, liquidity, and a two-way **QuoterV2 executable quote** that gives the real bid/ask and round-trip cost |
| Identify signals, execute autonomously | `agent.js`: momentum (MA3 vs MA12) minus one-way executable cost gives the **net edge**. Autopilot executes when net edge ≥ `minEdgeBps` and every guard passes |
| Arbitrage / spread opportunities in real time | Bid/ask spread from QuoterV2 per pool. Opportunities only count **after** fees + impact. Anything below threshold is logged as a `SKIP` (fail-closed) |
| Strict risk control & stop-loss | On-chain `HSKGuardVault`: max trade size, max % of balance, daily volume, daily loss, min edge, max slippage, stop-loss (auto-pause + close in the agent), token and router whitelist, kill switch |
| Conversational interface: positions & PnL in real time | Chat: "내 포지션이랑 손익 보여줘" / "show my positions and PnL" + live equity curve and KPIs |
| Adjust position size, frequency, risk appetite, target assets | Chat: "최대 거래 한도 50 USDT로", "스캔 주기 10초", "전략 보수적으로", "WETH만 거래" |

## Smart contract: `contracts/HSKGuardVault.sol`
| Guard | Field | Behaviour |
|---|---|---|
| Per-trade size | `maxTradeSize`, `maxTradeBps` | notional (quote units) and % of the vault's tokenIn balance |
| Daily limits | `dailyVolumeLimit`, `dailyLossLimit` | UTC-day buckets. A daily-loss breach auto-pauses |
| Edge / slippage | `minEdgeBps`, `maxSlippageBps` | the signal's net edge must clear the bar. `minOut` must sit within the slippage budget, and the router enforces `amountOutMinimum` |
| Stop-loss | `stopLossBps` | `reportEquity()` drawdown from peak ≥ threshold → `StopLossTriggered` + pause |
| Whitelists | `allowedTokens`, `allowedRouters` | only USDT/USDC/WHSK/WETH and the HSKSwap router (set at deploy) |
| Kill switch | `paused` | agent **or** owner can pause. Only the owner can unpause |
| Roles | `owner` / `agent` | the agent cannot withdraw, change the policy or the whitelist |

Events: `TradeExecuted`, `TradeBlockedByGuard`, `RiskPolicyUpdated`, `EmergencyPaused`, `StopLossTriggered`, `DailyLossLimitHit`.
View: `checkGuard(...)` returns `(ok, reason)` for pre-trade simulation. `reasonText(reason)` gives a human-readable reason.

### Test & deploy (Foundry)
```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup
forge build && forge test -vv          # 11 tests: pass, size, daily volume, slippage, edge, pause, whitelist, stop-loss, roles, policy, minOut
cp .env.example .env                   # put PRIVATE_KEY (and optional AGENT_ADDRESS)
./scripts/deploy.sh testnet            # HSK Chain Testnet (133)
./scripts/deploy.sh mainnet            # HSK Chain Mainnet (177) — prints address + explorer link
```
Mainnet deploy dry-run: about 2.27M gas. At the current ~500 gwei that is about 1.1 HSK.

| Network | HSKGuardVault | Explorer |
|---|---|---|
| HSK Chain Mainnet (177) | `TBD — fill after ./scripts/deploy.sh mainnet` | https://hsk.blockscout.com |
| HSK Chain Testnet (133) | [`0x2127512D2EDc11FE425Da9914C6f45Abaf81Ad7d`](https://testnet-explorer.hsk.xyz/address/0x2127512D2EDc11FE425Da9914C6f45Abaf81Ad7d) | https://testnet-explorer.hsk.xyz |

Testnet deploy tx (CREATE): [`0x693372d0225a998301f6c0c15f8f9f60fab5aa4baddbf55915e4d0ddd37644b0`](https://testnet-explorer.hsk.xyz/tx/0x693372d0225a998301f6c0c15f8f9f60fab5aa4baddbf55915e4d0ddd37644b0). Owner/agent: `0x76930ad2af67Ce6060C8d9F867f4AdC74Decf484`.

## Run the agent + dashboard
```bash
cd app && npm install
npm run build && npm start              # http://localhost:8787  (API + UI)
# dev: npm start (API :8787) + npm run dev (Vite :5173, proxies /api)
```
Optional `app/.env`: `VAULT_ADDRESS_MAINNET`, `VAULT_ADDRESS_TESTNET`, `OPENAI_API_KEY` (any OpenAI-compatible endpoint via `LLM_BASE_URL`, `LLM_MODEL`). Without a key the **deterministic KR/EN parser** handles every command. The LLM is only used to map free-form text to a canonical command, so it can never bypass a guard.

API: `GET /api/health`, `GET /api/state`, `GET /api/config`, `POST /api/chat {message}`.

### What is real vs simulated (transparent by design)
- **REAL**: HSK mainnet block, gas, HSKSwap pool `slot0`/liquidity/tick, QuoterV2 bid/ask and round-trip cost. On-chain `updatePolicy` / `checkGuard` / `executeGuardedSwap` / `emergencyPause` run from your wallet.
- **SIMULATED (labelled)**: the autopilot portfolio is **PAPER**: fills at QuoterV2-derived prices. An optional **SIM volatility overlay** (yellow, toggle with "시뮬 꺼줘" / "sim off") adds a random walk around the real mid so the demo produces signals. The real on-chain mid is always drawn as the dashed line.

## Demo scenario (3 min)
1. Dashboard: live block/gas, WHSK/USDT and WETH/USDT mid + bid/ask from HSKSwap.
2. "show signals" → net edge after costs, then fail-closed `SKIP` lines in the audit log.
3. "WHSK/USDT 지금 진입해봐" → **blocked: EDGE_TOO_LOW**. "전략 공격적으로 바꿔줘" → the guard panel flashes and the policy changes.
4. Autopilot fills a trade when the net edge clears the bar. "내 포지션이랑 손익 보여줘".
5. "손절선 3%로 바꿔줘", "최대 거래 한도 50 USDT로 줄여줘" → [Sync policy on-chain] (wallet `updatePolicy`).
6. "비상정지 켜줘" → every trade is blocked (`PAUSED`). [Emergency pause] → on-chain tx on Blockscout.

## Repo layout
```
contracts/HSKGuardVault.sol   on-chain fail-closed guard
test/HSKGuardVault.t.sol      Foundry tests (11)
script/Deploy.s.sol           testnet/mainnet deploy (HSKSwap router + tokens whitelisted)
scripts/deploy.sh             one-command deploy wrapper
app/server/                   chain reader, signal engine, guard mirror, KR/EN chat, Express API
app/src/                      React trading terminal + wallet (ethers v6)
SUBMISSION.md                 DoraHacks copy + demo video script
```

---

## 한국어 요약
**HSK Guard Agent**는 HSK Chain 메인넷의 **실제 HSKSwap 풀**(WHSK/USDT, WETH/USDT)을 실시간으로 읽고, QuoterV2 실행 견적으로 **수수료와 가격충격을 뺀 순엣지**를 계산하는 AI 트레이딩 에이전트입니다. 거래는 반드시 온체인 **`HSKGuardVault`**의 리스크 가드를 통과해야 합니다. 가드 항목은 건당·일일 한도, 일일 손실, 최소 엣지, 슬리피지, 손절, 토큰·라우터 화이트리스트, 비상정지입니다. 조건을 하나라도 못 맞추면 거래하지 않고 사유를 온체인/감사 로그에 남깁니다(fail-closed). 에이전트 키는 가드를 통과한 스왑만 실행할 수 있고, 출금이나 정책 변경은 할 수 없습니다.

한국어/영어 채팅으로 포지션·손익을 조회하고 한도·손절·전략·대상 자산·주기를 바꿀 수 있습니다. 바뀐 정책은 지갑으로 `updatePolicy`에 서명해 온체인에 반영합니다. 실제 온체인 데이터와 시뮬레이션(PAPER 체결, SIM 변동성)은 화면에 구분해서 표시합니다.

- 테스트: `forge test` (11/11 통과)
- 배포: `.env`에 `PRIVATE_KEY` → `./scripts/deploy.sh mainnet`
- 실행: `cd app && npm i && npm run build && npm start` → http://localhost:8787

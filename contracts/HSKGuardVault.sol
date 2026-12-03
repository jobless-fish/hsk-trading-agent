// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}

/// @notice HSKSwap (Uniswap V3 fork) SwapRouter02 interface.
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title HSKGuardVault — fail-closed on-chain risk guard for an AI trading agent on HSKSwap
/// @notice The owner deposits funds and sets a risk policy. The agent can ONLY execute swaps that pass every
///         guard; it can never withdraw. Trades that fail a guard are not executed and are logged on-chain.
///         All notional limits are denominated in `quoteToken` raw units (e.g. USDT, 6 decimals).
contract HSKGuardVault {
    struct Policy {
        uint256 maxTradeSize;      // max notional per trade (quote units)
        uint16 maxTradeBps;        // max share of vault's tokenIn balance per trade
        uint256 dailyVolumeLimit;  // max notional per UTC day (quote units)
        uint256 dailyLossLimit;    // max equity drawdown per UTC day (quote units)
        uint16 minEdgeBps;         // min net edge (after fees + slippage) the signal must claim
        uint16 maxSlippageBps;     // max (expectedOut - minOut) / expectedOut
        uint16 stopLossBps;        // drawdown from peak equity that triggers stop-loss pause
    }

    enum Reason { OK, PAUSED, TOKEN_NOT_ALLOWED, ROUTER_NOT_ALLOWED, NOT_QUOTE_PAIR, ZERO_AMOUNT,
                  TRADE_TOO_LARGE, TRADE_BPS_EXCEEDED, DAILY_VOLUME_EXCEEDED, EDGE_TOO_LOW, SLIPPAGE_TOO_HIGH,
                  INSUFFICIENT_BALANCE }

    address public owner;
    address public agent;
    address public quoteToken;
    bool public paused;
    Policy public policy;

    mapping(address => bool) public allowedTokens;
    mapping(address => bool) public allowedRouters;

    uint256 public currentDay;
    uint256 public dailyVolume;
    uint256 public dayStartEquity;
    uint256 public peakEquity;
    uint256 public lastEquity;
    uint256 public tradeCount;
    uint256 public blockedCount;

    event TradeExecuted(uint256 indexed id, address indexed tokenIn, address indexed tokenOut, uint256 amountIn,
                        uint256 amountOut, uint256 notional, uint16 edgeBps, address router);
    event TradeBlockedByGuard(address indexed tokenIn, address indexed tokenOut, uint256 amountIn, Reason reason, string reasonText);
    event RiskPolicyUpdated(Policy policy);
    event EmergencyPaused(address indexed by, string reason);
    event Unpaused(address indexed by);
    event StopLossTriggered(uint256 equity, uint256 peakEquity, uint256 drawdownBps);
    event DailyLossLimitHit(uint256 equity, uint256 dayStartEquity);
    event EquityReported(uint256 equity, uint256 peakEquity);
    event TokenAllowed(address token, bool allowed);
    event RouterAllowed(address router, bool allowed);
    event AgentUpdated(address agent);
    event Withdrawn(address token, uint256 amount, address to);

    error NotOwner();
    error NotAgent();
    error InvalidPolicy();

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }
    modifier onlyAgentOrOwner() { if (msg.sender != agent && msg.sender != owner) revert NotAgent(); _; }

    constructor(address _agent, address _quoteToken, Policy memory _policy) {
        owner = msg.sender;
        agent = _agent;
        quoteToken = _quoteToken;
        allowedTokens[_quoteToken] = true;
        _setPolicy(_policy);
        currentDay = block.timestamp / 1 days;
    }

    // ---------------- owner controls ----------------
    function updatePolicy(Policy calldata p) external onlyOwner { _setPolicy(p); }

    function _setPolicy(Policy memory p) internal {
        if (p.maxTradeBps > 10_000 || p.maxSlippageBps > 10_000 || p.stopLossBps > 10_000 || p.stopLossBps == 0) revert InvalidPolicy();
        policy = p;
        emit RiskPolicyUpdated(p);
    }

    function setAllowedToken(address t, bool a) external onlyOwner { allowedTokens[t] = a; emit TokenAllowed(t, a); }
    function setAllowedRouter(address r, bool a) external onlyOwner { allowedRouters[r] = a; emit RouterAllowed(r, a); }
    function setAgent(address a) external onlyOwner { agent = a; emit AgentUpdated(a); }
    function unpause() external onlyOwner { paused = false; emit Unpaused(msg.sender); }

    function withdraw(address token, uint256 amount, address to) external onlyOwner {
        require(IERC20(token).transfer(to, amount), "transfer failed");
        emit Withdrawn(token, amount, to);
    }

    /// @notice Kill switch — the owner OR the agent can pause; only the owner can unpause.
    function emergencyPause(string calldata reason) external onlyAgentOrOwner { _pause(reason); }

    function _pause(string memory reason) internal { paused = true; emit EmergencyPaused(msg.sender, reason); }

    // ---------------- guard ----------------
    function _notional(address tokenIn, address tokenOut, uint256 amountIn, uint256 expectedOut) internal view returns (bool, uint256) {
        if (tokenIn == quoteToken) return (true, amountIn);
        if (tokenOut == quoteToken) return (true, expectedOut);
        return (false, 0);
    }

    function _projectedVolume() internal view returns (uint256) {
        return (block.timestamp / 1 days == currentDay) ? dailyVolume : 0;
    }

    /// @notice Pure simulation of every guard. Use it off-chain before sending a trade.
    function checkGuard(address router, address tokenIn, address tokenOut, uint256 amountIn, uint256 expectedOut,
                        uint256 minOut, uint16 edgeBps) public view returns (bool ok, Reason reason) {
        Policy memory p = policy;
        if (paused) return (false, Reason.PAUSED);
        if (!allowedTokens[tokenIn] || !allowedTokens[tokenOut]) return (false, Reason.TOKEN_NOT_ALLOWED);
        if (!allowedRouters[router]) return (false, Reason.ROUTER_NOT_ALLOWED);
        (bool isQuotePair, uint256 notional) = _notional(tokenIn, tokenOut, amountIn, expectedOut);
        if (!isQuotePair) return (false, Reason.NOT_QUOTE_PAIR);
        if (amountIn == 0 || expectedOut == 0) return (false, Reason.ZERO_AMOUNT);
        uint256 bal = IERC20(tokenIn).balanceOf(address(this));
        if (bal < amountIn) return (false, Reason.INSUFFICIENT_BALANCE);
        if (notional > p.maxTradeSize) return (false, Reason.TRADE_TOO_LARGE);
        if (amountIn * 10_000 > bal * p.maxTradeBps) return (false, Reason.TRADE_BPS_EXCEEDED);
        if (_projectedVolume() + notional > p.dailyVolumeLimit) return (false, Reason.DAILY_VOLUME_EXCEEDED);
        if (edgeBps < p.minEdgeBps) return (false, Reason.EDGE_TOO_LOW);
        if (minOut > expectedOut || (expectedOut - minOut) * 10_000 > expectedOut * p.maxSlippageBps) return (false, Reason.SLIPPAGE_TOO_HIGH);
        return (true, Reason.OK);
    }

    /// @notice Executes a swap on an allow-listed HSKSwap router only if every guard passes.
    ///         A blocked trade does NOT revert: it emits TradeBlockedByGuard so the refusal is auditable on-chain.
    function executeGuardedSwap(address router, address tokenIn, address tokenOut, uint24 fee, uint256 amountIn,
                                uint256 expectedOut, uint256 minOut, uint16 edgeBps)
        external onlyAgentOrOwner returns (bool executed, uint256 amountOut)
    {
        (bool ok, Reason reason) = checkGuard(router, tokenIn, tokenOut, amountIn, expectedOut, minOut, edgeBps);
        if (!ok) {
            blockedCount++;
            emit TradeBlockedByGuard(tokenIn, tokenOut, amountIn, reason, reasonText(reason));
            return (false, 0);
        }
        _rollDay();
        (, uint256 notional) = _notional(tokenIn, tokenOut, amountIn, expectedOut);
        dailyVolume += notional;

        IERC20(tokenIn).approve(router, amountIn);
        amountOut = ISwapRouter02(router).exactInputSingle(ISwapRouter02.ExactInputSingleParams({
            tokenIn: tokenIn, tokenOut: tokenOut, fee: fee, recipient: address(this),
            amountIn: amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0
        }));
        IERC20(tokenIn).approve(router, 0);
        require(amountOut >= minOut, "minOut");
        tradeCount++;
        emit TradeExecuted(tradeCount, tokenIn, tokenOut, amountIn, amountOut, notional, edgeBps, router);
        return (true, amountOut);
    }

    /// @notice Agent reports mark-to-market equity (quote units). Stop-loss / daily-loss breaches pause trading.
    ///         Reporting can only make the vault stricter (pause); it can never move funds.
    function reportEquity(uint256 equity) external onlyAgentOrOwner {
        _rollDay();
        if (dayStartEquity == 0) dayStartEquity = equity;
        if (equity > peakEquity) peakEquity = equity;
        lastEquity = equity;
        emit EquityReported(equity, peakEquity);
        uint256 dd = peakEquity == 0 ? 0 : (peakEquity - equity) * 10_000 / peakEquity;
        if (dd >= policy.stopLossBps) {
            emit StopLossTriggered(equity, peakEquity, dd);
            _pause("stop-loss");
        } else if (dayStartEquity > equity && dayStartEquity - equity > policy.dailyLossLimit) {
            emit DailyLossLimitHit(equity, dayStartEquity);
            _pause("daily-loss-limit");
        }
    }

    function _rollDay() internal {
        uint256 d = block.timestamp / 1 days;
        if (d != currentDay) { currentDay = d; dailyVolume = 0; dayStartEquity = lastEquity; }
    }

    function reasonText(Reason r) public pure returns (string memory) {
        string[12] memory t = ["OK", "PAUSED", "TOKEN_NOT_ALLOWED", "ROUTER_NOT_ALLOWED", "NOT_QUOTE_PAIR", "ZERO_AMOUNT",
            "TRADE_TOO_LARGE", "TRADE_BPS_EXCEEDED", "DAILY_VOLUME_EXCEEDED", "EDGE_TOO_LOW", "SLIPPAGE_TOO_HIGH", "INSUFFICIENT_BALANCE"];
        return t[uint8(r)];
    }

    function getPolicy() external view returns (Policy memory) { return policy; }
}

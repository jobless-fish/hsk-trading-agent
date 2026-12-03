// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../contracts/HSKGuardVault.sol";

contract MockERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

/// Fixed-price router: 1 tokenIn -> `rateBps`/10000 tokenOut
contract MockRouter {
    uint256 public rateBps = 10_000;
    function setRate(uint256 r) external { rateBps = r; }
    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        MockERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        out = p.amountIn * rateBps / 10_000;
        require(out >= p.amountOutMinimum, "Too little received");
        MockERC20(p.tokenOut).mint(p.recipient, out);
    }
}

contract HSKGuardVaultTest is Test {
    HSKGuardVault vault;
    MockERC20 usdt; MockERC20 whsk; MockERC20 rogue;
    MockRouter router; MockRouter rogueRouter;
    address agent = address(0xA11CE);
    address owner = address(this);

    function _policy() internal pure returns (HSKGuardVault.Policy memory) {
        return HSKGuardVault.Policy({ maxTradeSize: 100e6, maxTradeBps: 2_000, dailyVolumeLimit: 250e6,
            dailyLossLimit: 50e6, minEdgeBps: 20, maxSlippageBps: 100, stopLossBps: 500 });
    }

    function setUp() public {
        usdt = new MockERC20(); whsk = new MockERC20(); rogue = new MockERC20();
        router = new MockRouter(); rogueRouter = new MockRouter();
        vault = new HSKGuardVault(agent, address(usdt), _policy());
        vault.setAllowedToken(address(whsk), true);
        vault.setAllowedRouter(address(router), true);
        usdt.mint(address(vault), 1_000e6);
        whsk.mint(address(vault), 1_000e6);
        rogue.mint(address(vault), 1_000e6);
    }

    function _swap(address r, address tIn, address tOut, uint256 amt, uint256 exp, uint256 minOut, uint16 edge)
        internal returns (bool ok, uint256 out) {
        vm.prank(agent);
        return vault.executeGuardedSwap(r, tIn, tOut, 3000, amt, exp, minOut, edge);
    }

    function test_PassingTradeExecutes() public {
        (bool ok, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.8e6, 35);
        assertTrue(ok); assertEq(uint8(r), 0);
        vm.expectEmit(true, true, true, true);
        emit HSKGuardVault.TradeExecuted(1, address(usdt), address(whsk), 50e6, 50e6, 50e6, 35, address(router));
        (bool exec, uint256 out) = _swap(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.8e6, 35);
        assertTrue(exec); assertEq(out, 50e6);
        assertEq(vault.tradeCount(), 1); assertEq(vault.dailyVolume(), 50e6);
        assertEq(usdt.balanceOf(address(vault)), 950e6);
        assertEq(usdt.allowance(address(vault), address(router)), 0);
    }

    function test_BlocksTradeTooLarge() public {
        (bool exec,) = _swap(address(router), address(usdt), address(whsk), 150e6, 150e6, 149e6, 50);
        assertFalse(exec); assertEq(vault.blockedCount(), 1); assertEq(usdt.balanceOf(address(vault)), 1_000e6);
        (, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(whsk), 150e6, 150e6, 149e6, 50);
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.TRADE_TOO_LARGE));
    }

    function test_BlocksDailyVolumeLimit() public {
        _swap(address(router), address(usdt), address(whsk), 100e6, 100e6, 99.5e6, 50);
        _swap(address(router), address(usdt), address(whsk), 100e6, 100e6, 99.5e6, 50);
        (, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(whsk), 60e6, 60e6, 59.5e6, 50);
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.DAILY_VOLUME_EXCEEDED));
        (bool exec,) = _swap(address(router), address(usdt), address(whsk), 60e6, 60e6, 59.5e6, 50);
        assertFalse(exec);
        vm.warp(block.timestamp + 1 days);
        (bool ok,) = vault.checkGuard(address(router), address(usdt), address(whsk), 60e6, 60e6, 59.5e6, 50);
        assertTrue(ok);
    }

    function test_BlocksSlippageTooHigh() public {
        (, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(whsk), 50e6, 50e6, 49e6, 50); // 2% > 1%
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.SLIPPAGE_TOO_HIGH));
        (bool exec,) = _swap(address(router), address(usdt), address(whsk), 50e6, 50e6, 49e6, 50);
        assertFalse(exec);
    }

    function test_BlocksEdgeTooLow() public {
        (bool exec,) = _swap(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.9e6, 5);
        assertFalse(exec);
        (, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.9e6, 5);
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.EDGE_TOO_LOW));
    }

    function test_BlocksWhenPaused() public {
        vm.prank(agent); vault.emergencyPause("kill switch");
        assertTrue(vault.paused());
        (bool exec,) = _swap(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.8e6, 50);
        assertFalse(exec);
        vm.prank(agent); vm.expectRevert(HSKGuardVault.NotOwner.selector); vault.unpause();
        vault.unpause();
        (bool exec2,) = _swap(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.8e6, 50);
        assertTrue(exec2);
    }

    function test_BlocksUnallowedTokenAndRouter() public {
        (, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(rogue), 50e6, 50e6, 49.8e6, 50);
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.TOKEN_NOT_ALLOWED));
        (bool exec,) = _swap(address(router), address(usdt), address(rogue), 50e6, 50e6, 49.8e6, 50);
        assertFalse(exec);
        (, r) = vault.checkGuard(address(rogueRouter), address(usdt), address(whsk), 50e6, 50e6, 49.8e6, 50);
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.ROUTER_NOT_ALLOWED));
    }

    function test_StopLossPausesVault() public {
        vm.startPrank(agent);
        vault.reportEquity(1_000e6);
        vault.reportEquity(980e6);   // -2%: fine
        assertFalse(vault.paused());
        vault.reportEquity(940e6);   // -6% > 5% stop-loss
        vm.stopPrank();
        assertTrue(vault.paused());
    }

    function test_AgentCannotWithdrawOrChangePolicy() public {
        vm.startPrank(agent);
        vm.expectRevert(HSKGuardVault.NotOwner.selector); vault.withdraw(address(usdt), 1, agent);
        vm.expectRevert(HSKGuardVault.NotOwner.selector); vault.updatePolicy(_policy());
        vm.expectRevert(HSKGuardVault.NotOwner.selector); vault.setAllowedToken(address(rogue), true);
        vm.stopPrank();
        vm.prank(address(0xBAD)); vm.expectRevert(HSKGuardVault.NotAgent.selector);
        vault.executeGuardedSwap(address(router), address(usdt), address(whsk), 3000, 1e6, 1e6, 1e6, 50);
    }

    function test_OwnerUpdatesPolicy() public {
        HSKGuardVault.Policy memory p = _policy(); p.maxTradeSize = 10e6;
        vault.updatePolicy(p);
        (, HSKGuardVault.Reason r) = vault.checkGuard(address(router), address(usdt), address(whsk), 50e6, 50e6, 49.8e6, 50);
        assertEq(uint8(r), uint8(HSKGuardVault.Reason.TRADE_TOO_LARGE));
        p.maxSlippageBps = 20_000; vm.expectRevert(HSKGuardVault.InvalidPolicy.selector); vault.updatePolicy(p);
    }

    function test_RouterMinOutFailClosed() public {
        router.setRate(9_000); // real fill much worse than quoted -> router reverts, funds stay
        vm.prank(agent); vm.expectRevert();
        vault.executeGuardedSwap(address(router), address(usdt), address(whsk), 3000, 50e6, 50e6, 49.8e6, 50);
        assertEq(usdt.balanceOf(address(vault)), 1_000e6);
    }
}

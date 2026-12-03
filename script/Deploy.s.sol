// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../contracts/HSKGuardVault.sol";

/// forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast   (chain 133)
/// forge script script/Deploy.s.sol --rpc-url hsk_mainnet --broadcast   (chain 177)
contract Deploy is Script {
    // HSK Chain mainnet (177) — HSKSwap (Uniswap V3 fork) + official tokens
    address constant MAIN_ROUTER = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    address constant MAIN_WHSK   = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address constant MAIN_USDT   = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address constant MAIN_USDC   = 0x054ed45810DbBAb8B27668922D110669c9D88D0a;
    // HSK Chain testnet (133) — community-deployed Uniswap V3 stack + test tokens (HSKSwap is mainnet-only)
    address constant TEST_ROUTER = 0x7Ca4972B9a8b2D882c2D84c3e9217AD1753FfEE6;
    address constant TEST_WHSK   = 0xb8c7e1f97C2D6C1893B1fEe7D0c42A9468761908;
    address constant TEST_USDT   = 0x9768C04C9bC6297bB97ebc7FdE519018A693Bc86;

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address agent = vm.envOr("AGENT_ADDRESS", deployer);
        bool main = block.chainid == 177;
        require(block.chainid == 177 || block.chainid == 133, "unsupported chain");

        HSKGuardVault.Policy memory p = HSKGuardVault.Policy({
            maxTradeSize: 100e6, maxTradeBps: 2_000, dailyVolumeLimit: 500e6, dailyLossLimit: 50e6,
            minEdgeBps: 20, maxSlippageBps: 100, stopLossBps: 500
        });

        vm.startBroadcast(pk);
        HSKGuardVault v = new HSKGuardVault(agent, main ? MAIN_USDT : TEST_USDT, p);
        v.setAllowedToken(main ? MAIN_WHSK : TEST_WHSK, true);
        if (main) v.setAllowedToken(MAIN_USDC, true);
        v.setAllowedRouter(main ? MAIN_ROUTER : TEST_ROUTER, true);
        vm.stopBroadcast();

        string memory explorer = main ? "https://hsk.blockscout.com/address/" : "https://testnet-explorer.hsk.xyz/address/";
        console2.log("HSKGuardVault deployed on chain", block.chainid);
        console2.log("Address:", address(v));
        console2.log(string.concat("Explorer: ", explorer, vm.toString(address(v))));
        console2.log("Owner:", deployer);
        console2.log("Agent:", agent);
    }
}

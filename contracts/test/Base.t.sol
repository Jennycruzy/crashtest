// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";
import {MockERC20, MockFeed, MockRouter, MockHSS, MockHTS} from "./mocks/Mocks.sol";

abstract contract Base is Test {
    CrashTestEscrow internal esc;
    MockERC20 internal usd;
    MockERC20 internal whbar;
    MockFeed internal feed;
    MockRouter internal router;
    MockHSS internal hss;
    MockHTS internal hts;

    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    uint256 internal constant FEE = 10_000_000; // 0.1 HBAR in tinybars
    uint256 internal constant BUDGET = 500_000; // 0.5 usd
    uint80 internal constant BASE_ID = 18446744073709551616 + 1000; // phase 1, round 1000
    uint256 internal constant DAY0 = 20_900; // a UTC day index
    uint256 internal constant NOW0 = DAY0 * 1 days + 8 hours;
    uint256 internal constant AVG = 10_000_000; // flat price 0.10
    uint256 internal constant RATE = 1500; // raw WHBAR units the mock pool pays per raw usd unit

    function setUp() public virtual {
        vm.warp(NOW0);
        usd = new MockERC20(6);
        whbar = new MockERC20(8);
        feed = new MockFeed();
        router = new MockRouter(usd, whbar, RATE);
        vm.etch(address(0x16b), address(new MockHSS()).code);
        vm.etch(address(0x167), address(new MockHTS()).code);
        hss = MockHSS(address(0x16b));
        hts = MockHTS(address(0x167));
        hss.setCap(true);
        hss.setResult(22, address(0xAB01));
        hts.setRc(22);
        _buildFeed(AVG, AVG, AVG);
        esc = _deploy(false);
        usd.mint(address(esc), 100_000_000);
        vm.deal(alice, 1000 ether);
        vm.deal(bob, 1000 ether);
        vm.deal(owner, 1000 ether);
        vm.deal(agent, 1000 ether);
    }

    function _params(bool auto_) internal view returns (CrashTestEscrow.Params memory p) {
        p = CrashTestEscrow.Params({
            feed: address(feed),
            router: address(router),
            usd: address(usd),
            whbar: address(whbar),
            owner: owner,
            agent: agent,
            fee: FEE,
            agentShareBps: 6000,
            dipBps: 500,
            jumpBps: 300,
            jumpWindow: 1 hours,
            dailyBudgetUsd6: BUDGET,
            maxSlippageBps: 300,
            refundDelay: 30 minutes,
            maxTextBytes: 280,
            autoCheckpoint: auto_,
            checkpointPeriod: 1 days,
            scheduleOnAttempt: false
        });
    }

    function _deploy(bool auto_) internal returns (CrashTestEscrow) {
        return new CrashTestEscrow(_params(auto_));
    }

    /// Hourly rounds for 9 days up to now. `base` everywhere, `oneHourAgo` at now-1h, `last` at now.
    function _buildFeed(uint256 base, uint256 oneHourAgo, uint256 last) internal {
        feed = new MockFeed();
        uint256 start = NOW0 - 9 days;
        uint80 id = BASE_ID;
        for (uint256 t = start; t < NOW0 - 1 hours; t += 1 hours) {
            feed.add(id++, int256(base), t);
        }
        feed.add(id++, int256(oneHourAgo), NOW0 - 1 hours);
        feed.add(id++, int256(last), NOW0);
    }

    function _rebuild(uint256 base, uint256 oneHourAgo, uint256 last) internal {
        _buildFeed(base, oneHourAgo, last);
        esc = _deploy(false);
        usd.mint(address(esc), 100_000_000);
    }

    /// Finds the proving rounds the way the agent does off chain.
    function _hints() internal view returns (CrashTestEscrow.Hints memory h) {
        (uint256[7] memory b, uint256 hb) = esc.boundaries();
        for (uint256 k = 0; k < 7; k++) {
            h.dayRounds[k] = _lastAtOrBefore(b[k]);
        }
        h.hourRound = _lastAtOrBefore(hb);
    }

    function _lastAtOrBefore(uint256 t) internal view returns (uint80 best) {
        uint256 n = feed.count();
        for (uint256 i = 0; i < n; i++) {
            uint80 id = feed.ids(i);
            (, uint256 upd) = feed.rounds(id);
            if (upd <= t) best = id;
        }
    }

    function _attempt(address who, string memory text) internal returns (uint256 id) {
        vm.prank(who);
        id = esc.attempt{value: FEE}(text);
    }

    function _buy(uint256 id, uint256 usdIn) internal {
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        esc.buy(id, usdIn, h);
    }

    function _lastTradeBlocked() internal returns (bool blocked, string memory reason) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("Trade(uint256,uint256,uint256,uint256,uint256,bool,string)");
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == sig) {
                (,,,, blocked, reason) = abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool, string));
            }
        }
    }
}

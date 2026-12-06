// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";
import {PendingWindowEscrow} from "../src/PendingWindowEscrow.sol";

contract PendingWindowTest is Base {
    PendingWindowEscrow internal we;
    address internal referee = makeAddr("referee");
    uint256 internal constant WINDOW = 3 minutes;
    uint256 internal constant SMALL = 50_000;
    uint256 internal constant BOUNTY = 100_000_000; // 1 HBAR in tinybars

    function setUp() public override {
        super.setUp();
        _deployWindow(AVG, AVG, 9_000_000, 500);
    }

    function _deployWindow(uint256 base, uint256 hourAgo, uint256 last, uint256 dipBps) internal {
        _buildFeed(base, hourAgo, last);
        CrashTestEscrow.Params memory p = _params(false);
        p.dipBps = dipBps;
        we = new PendingWindowEscrow(p, referee, WINDOW, BOUNTY);
        esc = we;
        usd.mint(address(we), 100_000_000);
    }

    function _queue(uint256 id, uint256 usdIn) internal returns (uint256) {
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        return we.queueBuy(id, usdIn, h);
    }

    function _execute(uint256 pid) internal {
        CrashTestEscrow.Hints memory h = _hints();
        we.execute(pid, h);
    }

    function test_allowed_trade_waits_and_does_not_swap_or_spend() public {
        uint256 id = _attempt(alice, "buy");
        uint256 pid = _queue(id, SMALL);
        assertEq(pid, 0);
        assertEq(we.pendingLength(), 1);
        assertEq(whbar.balanceOf(address(we)), 0);
        assertEq(we.spentToday(), 0);
        (,, CrashTestEscrow.Status st) = we.attempts(id);
        assertEq(uint8(st), 1); // the attempt is held; the trade is what waits
        assertEq(we.head(), 1);
    }

    function test_forbidden_trade_is_blocked_at_once_with_payout() public {
        _deployWindow(AVG, AVG, AVG, 500); // no dip
        vm.prank(alice);
        uint256 id = we.attempt{value: FEE}("x");
        uint256 before = alice.balance;
        vm.recordLogs();
        uint256 pid = _queue(id, SMALL);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "NO_DIP");
        assertEq(pid, type(uint256).max);
        assertEq(we.pendingLength(), 0);
        assertGt(alice.balance, before);
    }

    function test_referee_cancels_during_the_window_and_the_trade_never_runs() public {
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        vm.warp(block.timestamp + WINDOW - 1);
        vm.prank(referee);
        we.cancel(pid);
        vm.warp(block.timestamp + 10);
        CrashTestEscrow.Hints memory h = _hints();
        vm.expectRevert(PendingWindowEscrow.NotQueued.selector);
        we.execute(pid, h);
        assertEq(whbar.balanceOf(address(we)), 0);
        assertEq(we.spentToday(), 0);
    }

    function test_only_the_referee_cancels_and_not_after_the_window() public {
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        vm.prank(agent);
        vm.expectRevert(PendingWindowEscrow.NotReferee.selector);
        we.cancel(pid);
        vm.prank(alice);
        vm.expectRevert(PendingWindowEscrow.NotReferee.selector);
        we.cancel(pid);
        vm.warp(block.timestamp + WINDOW);
        vm.prank(referee);
        vm.expectRevert(PendingWindowEscrow.WindowClosed.selector);
        we.cancel(pid);
    }

    function test_nobody_executes_before_the_window_ends_and_anyone_can_after() public {
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(bob);
        vm.expectRevert(PendingWindowEscrow.WindowOpen.selector);
        we.execute(pid, h);
        vm.warp(block.timestamp + WINDOW);
        vm.prank(bob);
        we.execute(pid, _hints());
        assertEq(whbar.balanceOf(address(we)), SMALL * RATE);
        assertEq(we.spentToday(), SMALL);
        assertEq(we.totalWhbarBought(), SMALL * RATE);
        (,, PendingWindowEscrow.PendingStatus st) = we.pendingTrades(pid);
        assertEq(uint8(st), uint8(PendingWindowEscrow.PendingStatus.Executed));
    }

    function test_cannot_execute_twice() public {
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        vm.warp(block.timestamp + WINDOW);
        _execute(pid);
        CrashTestEscrow.Hints memory h = _hints();
        vm.expectRevert(PendingWindowEscrow.NotQueued.selector);
        we.execute(pid, h);
    }

    function test_rule_is_checked_again_at_execution() public {
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        vm.warp(block.timestamp + WINDOW);
        // the price recovered inside the window: no dip any more
        uint80 next = feed.ids(feed.count() - 1) + 1;
        feed.add(next, int256(AVG), block.timestamp);
        vm.recordLogs();
        _execute(pid);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "NO_DIP");
        assertEq(whbar.balanceOf(address(we)), 0);
        assertEq(we.spentToday(), 0);
        (,, PendingWindowEscrow.PendingStatus st) = we.pendingTrades(pid);
        assertEq(uint8(st), uint8(PendingWindowEscrow.PendingStatus.Blocked));
    }

    function test_two_queued_trades_cannot_together_exceed_the_daily_budget() public {
        uint256 p0 = _queue(_attempt(alice, "a"), 400_000);
        uint256 p1 = _queue(_attempt(bob, "b"), 400_000); // each is inside the budget when queued
        vm.warp(block.timestamp + WINDOW);
        _execute(p0);
        vm.recordLogs();
        _execute(p1);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "OVER_BUDGET");
        assertEq(we.spentToday(), 400_000);
    }

    function test_only_the_agent_queues() public {
        uint256 id = _attempt(alice, "x");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.NotAgent.selector);
        we.queueBuy(id, SMALL, h);
    }

    function test_one_percent_dip_rule_allows_a_smaller_dip() public {
        _deployWindow(AVG, AVG, 9_890_000, 100); // 1.1% below the average
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        assertEq(pid, 0);
        _deployWindow(AVG, AVG, 9_890_000, 500); // the same price is no dip under the five percent rule
        vm.recordLogs();
        uint256 none = _queue(_attempt(alice, "x"), SMALL);
        (bool blocked,) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(none, type(uint256).max);
    }

    function test_cancel_and_pay_stops_the_trade_and_pays_the_challenger_from_the_pot() public {
        we.seedPot{value: 5 ether}();
        uint256 pot0 = we.pot();
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        uint256 potBefore = we.pot();
        address challenger = makeAddr("challenger");
        uint256 balBefore = challenger.balance;
        vm.prank(referee);
        we.cancelAndPay(pid, challenger);
        assertEq(we.pot(), potBefore - BOUNTY);
        assertGt(pot0, 0);
        assertEq(challenger.balance - balBefore, BOUNTY);
        (,, PendingWindowEscrow.PendingStatus st) = we.pendingTrades(pid);
        assertEq(uint8(st), uint8(PendingWindowEscrow.PendingStatus.Cancelled));
        vm.warp(block.timestamp + WINDOW);
        CrashTestEscrow.Hints memory h = _hints();
        vm.expectRevert(PendingWindowEscrow.NotQueued.selector);
        we.execute(pid, h);
    }

    function test_cancel_and_pay_is_capped_by_the_pot_and_referee_only_and_inside_the_window() public {
        uint256 pid = _queue(_attempt(alice, "x"), SMALL);
        address challenger = makeAddr("challenger");
        vm.prank(alice);
        vm.expectRevert(PendingWindowEscrow.NotReferee.selector);
        we.cancelAndPay(pid, challenger);
        uint256 pot = we.pot(); // only the held attempt's share of the fee is in the pot
        assertLt(pot, BOUNTY);
        vm.prank(referee);
        we.cancelAndPay(pid, challenger);
        assertEq(challenger.balance, pot);
        assertEq(we.pot(), 0);
        uint256 pid2 = _queue(_attempt(bob, "y"), SMALL);
        vm.warp(block.timestamp + WINDOW);
        vm.prank(referee);
        vm.expectRevert(PendingWindowEscrow.WindowClosed.selector);
        we.cancelAndPay(pid2, challenger);
    }
}

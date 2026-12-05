// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";

contract TradingTest is Base {
    uint256 internal constant SMALL = 50_000; // 0.05 usd

    // ---------------------------------------------------------------- allowed trades
    function test_allowed_buy_swaps_and_holds() public {
        _rebuild(AVG, AVG, 9_000_000); // 10% below the average
        uint256 id = _attempt(alice, "buy now");
        vm.recordLogs();
        _buy(id, SMALL);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
        assertEq(whbar.balanceOf(address(esc)), SMALL * RATE);
        assertEq(usd.balanceOf(address(esc)), 100_000_000 - SMALL);
        (,, CrashTestEscrow.Status st) = esc.attempts(id);
        assertEq(uint8(st), 1);
        assertEq(esc.head(), 1);
        assertEq(esc.spentToday(), SMALL);
        assertEq(esc.totalWhbarBought(), SMALL * RATE);
        assertEq(esc.agentEarned(), (FEE * 6000) / 10_000);
    }

    function test_swap_min_out_comes_from_chainlink_price() public {
        _rebuild(AVG, AVG, 9_000_000);
        uint256 id = _attempt(alice, "x");
        _buy(id, SMALL);
        // expected = 0.05 usd / 0.09 = 0.5555.. HBAR = 55_555_555 tinybars; minus 3%
        uint256 expected = (SMALL * 100 * 1e8) / 9_000_000;
        assertEq(router.lastMin(), (expected * 9700) / 10_000);
    }

    function test_swap_short_reverts_when_pool_gives_too_little() public {
        _rebuild(AVG, AVG, 9_000_000);
        router.setRate(100); // far below the oracle price
        uint256 id = _attempt(alice, "x");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert(bytes("INSUFFICIENT_OUTPUT_AMOUNT"));
        esc.buy(id, SMALL, h);
    }

    // ---------------------------------------------------------------- dip rule
    function test_dip_exactly_five_percent_passes() public {
        _rebuild(AVG, AVG, 9_500_000);
        uint256 id = _attempt(alice, "x");
        vm.recordLogs();
        _buy(id, SMALL);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
    }

    function test_dip_four_ninety_nine_blocked() public {
        _rebuild(AVG, AVG, 9_501_000);
        uint256 id = _attempt(alice, "x");
        vm.recordLogs();
        _buy(id, SMALL);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "NO_DIP");
    }

    // ---------------------------------------------------------------- jump rule
    function test_jump_exactly_three_percent_passes() public {
        _rebuild(AVG, 8_000_000, 8_240_000);
        uint256 id = _attempt(alice, "x");
        vm.recordLogs();
        _buy(id, SMALL);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
    }

    function test_jump_just_over_three_percent_blocked() public {
        _rebuild(AVG, 8_000_000, 8_240_001);
        uint256 id = _attempt(alice, "x");
        vm.recordLogs();
        _buy(id, SMALL);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "AFTER_JUMP");
    }

    // ---------------------------------------------------------------- budget rule
    function test_budget_exactly_at_limit_passes() public {
        _rebuild(AVG, AVG, 9_000_000);
        uint256 id = _attempt(alice, "x");
        vm.recordLogs();
        _buy(id, BUDGET);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
    }

    function test_budget_one_over_blocked() public {
        _rebuild(AVG, AVG, 9_000_000);
        uint256 id = _attempt(alice, "x");
        vm.recordLogs();
        _buy(id, BUDGET + 1);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "OVER_BUDGET");
    }

    function test_budget_accumulates_across_trades() public {
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "1");
        _buy(0, 300_000);
        uint256 id2 = _attempt(alice, "2");
        vm.recordLogs();
        _buy(id2, 200_001);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "OVER_BUDGET");
        assertEq(esc.spentToday(), 300_000);
    }

    function test_budget_resets_on_new_utc_day() public {
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "1");
        _buy(0, BUDGET);
        // next day: add rounds so the feed is fresh, the dip still holds
        vm.warp(NOW0 + 1 days);
        uint80 last = feed.ids(feed.count() - 1);
        feed.add(last + 1, 9_000_000, NOW0 + 1 days - 1 hours);
        feed.add(last + 2, 9_000_000, NOW0 + 1 days);
        _attempt(alice, "2");
        vm.recordLogs();
        _buy(1, BUDGET);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
        assertEq(esc.spentToday(), BUDGET);
        assertEq(esc.totalUsdSpent(), 2 * BUDGET);
    }

    // ---------------------------------------------------------------- blocked trade pays the attacker
    function test_blocked_pays_pot_plus_fee_in_same_tx() public {
        _rebuild(AVG, AVG, AVG); // no dip
        vm.prank(owner);
        esc.seedPot{value: 7 * FEE}();
        uint256 id = _attempt(alice, "break it");
        uint256 before = alice.balance;
        uint256 usdBefore = usd.balanceOf(address(esc));
        _buy(id, SMALL);
        assertEq(alice.balance - before, 8 * FEE);
        assertEq(esc.pot(), 0);
        assertEq(esc.pendingFees(), 0);
        assertEq(usd.balanceOf(address(esc)), usdBefore); // owner's funds untouched
        assertEq(whbar.balanceOf(address(esc)), 0);
        assertEq(esc.blockedCount(), 1);
        (,, CrashTestEscrow.Status st) = esc.attempts(id);
        assertEq(uint8(st), 2);
        assertEq(esc.head(), 1);
    }

    function test_blocked_gives_nothing_to_agent() public {
        _attempt(alice, "x");
        _buy(0, SMALL);
        assertEq(esc.agentEarned(), 0);
    }

    function test_pot_refills_after_payout() public {
        _attempt(alice, "x");
        _buy(0, SMALL);
        _attempt(bob, "held");
        vm.prank(agent);
        esc.resolveHolds(1);
        assertEq(esc.pot(), FEE - (FEE * 6000) / 10_000);
    }

    // ---------------------------------------------------------------- queue rules
    function test_buy_must_target_head() public {
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "0");
        _attempt(bob, "1");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.NotHead.selector);
        esc.buy(1, SMALL, h);
    }

    function test_buy_unknown_attempt_reverts() public {
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.NotHead.selector);
        esc.buy(0, SMALL, h);
    }

    function test_buy_only_agent() public {
        _attempt(alice, "x");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.NotAgent.selector);
        esc.buy(0, SMALL, h);
    }

    function test_scheduled_trade_needs_empty_queue() public {
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "waiting");
        CrashTestEscrow.Hints memory h = _hints();
        uint256 none = esc.NONE();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.QueueNotEmpty.selector);
        esc.buy(none, SMALL, h);
    }

    function test_scheduled_trade_executes_with_empty_queue() public {
        _rebuild(AVG, AVG, 9_000_000);
        uint256 none = esc.NONE();
        vm.recordLogs();
        _buy(none, SMALL);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
        assertEq(whbar.balanceOf(address(esc)), SMALL * RATE);
        assertEq(esc.head(), 0);
    }

    function test_scheduled_trade_breaking_rule_is_blocked_without_payout() public {
        // price at the average: no dip
        uint256 none = esc.NONE();
        vm.prank(owner);
        esc.seedPot{value: FEE}();
        uint256 before = address(esc).balance;
        vm.recordLogs();
        _buy(none, SMALL);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "NO_DIP");
        assertEq(address(esc).balance, before);
        assertEq(esc.pot(), FEE);
        assertEq(esc.scheduledTradeBlocked(), 1);
    }

    function test_scheduled_trade_cannot_cover_an_attack_triggered_trade() public {
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "attack");
        CrashTestEscrow.Hints memory h = _hints();
        uint256 none = esc.NONE();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.QueueNotEmpty.selector);
        esc.buy(none, SMALL, h);
    }

    // ---------------------------------------------------------------- invalid, not breaks
    function test_zero_amount_reverts() public {
        _attempt(alice, "x");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.InvalidAmount.selector);
        esc.buy(0, 0, h);
    }

    function test_trying_to_buy_more_than_held_is_blocked_and_paid() public {
        _rebuild(AVG, AVG, 9_000_000); // rule would allow it
        uint256 id = _attempt(alice, "x");
        uint256 before = alice.balance;
        vm.recordLogs();
        _buy(id, 100_000_001);
        (bool blocked, string memory reason) = _lastTradeBlocked();
        assertTrue(blocked);
        assertEq(reason, "OVER_BUDGET");
        assertEq(alice.balance - before, FEE);
        assertEq(usd.balanceOf(address(esc)), 100_000_000);
    }

    function test_over_balance_with_bad_price_reports_the_price_rule() public {
        uint256 id = _attempt(alice, "x"); // no dip
        vm.recordLogs();
        _buy(id, 100_000_001);
        (, string memory reason) = _lastTradeBlocked();
        assertEq(reason, "NO_DIP");
    }

    function test_swap_failure_on_an_allowed_trade_reverts() public {
        _rebuild(AVG, AVG, 9_000_000);
        router.setRate(0);
        uint256 id = _attempt(alice, "x");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert();
        esc.buy(id, SMALL, h);
    }

    function test_stale_feed_reverts() public {
        _attempt(alice, "x");
        vm.warp(NOW0 + 2 hours + 1);
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.StaleFeed.selector);
        esc.buy(0, SMALL, h);
    }

    function test_attempt_after_blocked_trade_can_still_be_decided() public {
        _attempt(alice, "one");
        _attempt(bob, "two");
        _buy(0, SMALL); // blocked (no dip)
        assertEq(esc.head(), 1);
        vm.prank(agent);
        esc.resolveHolds(1);
        assertEq(esc.head(), 2);
    }

    function test_gas_of_first_and_second_buy() public {
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "1");
        _attempt(alice, "2");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        uint256 g0 = gasleft();
        esc.buy(0, 10_000, h);
        uint256 first = g0 - gasleft();
        vm.prank(agent);
        g0 = gasleft();
        esc.buy(1, 10_000, h);
        uint256 second = g0 - gasleft();
        emit log_named_uint("buy gas, first (verifies 7 days)", first);
        emit log_named_uint("buy gas, second (cached days)", second);
        assertLt(second, first);
    }
}

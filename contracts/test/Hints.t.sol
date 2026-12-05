// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";
import {MockFeed} from "./mocks/Mocks.sol";

contract HintsTest is Base {
    function setUp() public override {
        super.setUp();
        _rebuild(AVG, AVG, 9_000_000);
        _attempt(alice, "x");
    }

    function _expectBadHint(CrashTestEscrow.Hints memory h) internal {
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.BadHint.selector);
        esc.buy(0, 10_000, h);
    }

    function test_correct_hints_pass() public {
        _buy(0, 10_000);
        assertEq(esc.head(), 1);
    }

    function test_day_hint_too_new_rejected() public {
        CrashTestEscrow.Hints memory h = _hints();
        h.dayRounds[3] = h.dayRounds[3] + 5; // updated after that midnight
        _expectBadHint(h);
    }

    function test_day_hint_not_last_before_boundary_rejected() public {
        CrashTestEscrow.Hints memory h = _hints();
        h.dayRounds[3] = h.dayRounds[3] - 2; // an older round: the next one is still before the boundary
        _expectBadHint(h);
    }

    function test_hour_hint_wrong_rejected() public {
        CrashTestEscrow.Hints memory h = _hints();
        h.hourRound = h.hourRound - 1;
        _expectBadHint(h);
    }

    function test_nonexistent_round_rejected() public {
        CrashTestEscrow.Hints memory h = _hints();
        h.dayRounds[0] = 7;
        _expectBadHint(h);
    }

    function test_hint_must_not_pick_a_favourable_round() public {
        // an attacker or agent cannot swap in a different round to move the average
        CrashTestEscrow.Hints memory h = _hints();
        h.dayRounds[0] = h.dayRounds[1];
        _expectBadHint(h);
    }

    function test_latest_round_is_valid_hint_when_no_newer_round() public {
        // right after midnight the newest round is also the last one before the boundary
        vm.warp((DAY0 + 1) * 1 days + 10 minutes);
        uint80 last = feed.ids(feed.count() - 1);
        feed.add(last + 1, 9_000_000, (DAY0 + 1) * 1 days - 5 minutes);
        // refresh so the feed is not stale
        _attempt(bob, "y");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        esc.buy(0, 10_000, h);
        assertEq(esc.head(), 1);
    }

    function test_phase_change_rejects_hint() public {
        // rounds move from phase 1 to phase 2 right after the midnight three days ago
        feed = new MockFeed();
        uint256 cut = DAY0 * 1 days - 3 days;
        uint80 id1 = BASE_ID;
        uint80 id2 = uint80(2 * 18446744073709551616 + 5);
        for (uint256 t = NOW0 - 9 days; t <= NOW0; t += 1 hours) {
            if (t <= cut) feed.add(id1++, int256(AVG), t);
            else feed.add(id2++, int256(AVG - 1_000_000), t);
        }
        esc = _deploy(false);
        usd.mint(address(esc), 100_000_000);
        _attempt(alice, "p");
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.BadHint.selector);
        esc.buy(0, 10_000, h);
    }

    function test_proven_day_prices_are_cached() public {
        _buy(0, 10_000);
        uint256 dayIdx = block.timestamp / 1 days;
        assertEq(esc.dayPrice(dayIdx), AVG);
        assertEq(esc.dayPrice(dayIdx - 6), AVG);
        assertEq(esc.dayPrice(dayIdx - 7), 0);
    }

    function test_cached_days_do_not_need_valid_hints_again() public {
        _buy(0, 10_000);
        _attempt(bob, "2");
        CrashTestEscrow.Hints memory h = _hints();
        h.dayRounds[2] = 1; // garbage is ignored because that day is already proven
        vm.prank(agent);
        esc.buy(1, 10_000, h);
        assertEq(esc.head(), 2);
    }

    function test_average_comes_from_the_proven_midnight_prices() public {
        // with a 12.0 average a price of 11.0 is a 8.3% dip, so the trade is allowed
        _rebuild(12_000_000, 12_000_000, 11_000_000);
        _attempt(alice, "y");
        vm.recordLogs();
        _buy(esc.head(), 10_000);
        (bool blocked,) = _lastTradeBlocked();
        assertFalse(blocked);
        // with a 10.0 average the same price is no dip and is blocked
        _rebuild(AVG, AVG, 11_000_000);
        _attempt(alice, "z");
        vm.recordLogs();
        _buy(esc.head(), 10_000);
        (blocked,) = _lastTradeBlocked();
        assertTrue(blocked);
    }

    function test_boundaries_are_utc_midnights() public view {
        (uint256[7] memory b, uint256 hb) = esc.boundaries();
        assertEq(b[0], DAY0 * 1 days);
        assertEq(b[6], (DAY0 - 6) * 1 days);
        assertEq(hb, NOW0 - 1 hours);
    }
}


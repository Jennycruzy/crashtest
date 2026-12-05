// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";

/// Fuzzes sequences of attempts, holds, blocked trades, refunds, claims and withdrawals and checks
/// that the contract always holds at least what it owes and that its books add up.
contract InvariantTest is Base {
    uint256 internal pendingSeen;

    function setUp() public override {
        super.setUp();
        targetContract(address(this));
        bytes4[] memory sel = new bytes4[](7);
        sel[0] = this.doAttempt.selector;
        sel[1] = this.doHold.selector;
        sel[2] = this.doBlockedBuy.selector;
        sel[3] = this.doExpire.selector;
        sel[4] = this.doSeed.selector;
        sel[5] = this.doWithdrawEarnings.selector;
        sel[6] = this.doWarp.selector;
        targetSelector(StdInvariant.FuzzSelector({addr: address(this), selectors: sel}));
    }

    function doAttempt(uint8 who) external {
        address a = who % 2 == 0 ? alice : bob;
        vm.prank(a);
        try esc.attempt{value: FEE}("fuzz") {} catch {}
    }

    function doHold(uint8 n) external {
        uint256 pending = esc.attemptsLength() - esc.head();
        if (pending == 0) return;
        uint256 c = (uint256(n) % pending) + 1;
        vm.prank(agent);
        esc.resolveHolds(c);
    }

    function doBlockedBuy() external {
        if (esc.head() >= esc.attemptsLength()) return;
        CrashTestEscrow.Hints memory h = _hints();
        vm.prank(agent);
        try esc.buy(esc.head(), 1000, h) {} catch {} // price equals the average: always blocked
    }

    function doExpire(uint8 k) external {
        uint256 n = esc.attemptsLength();
        if (n == 0) return;
        uint256 id = uint256(k) % n;
        try esc.expire(id) {} catch {}
    }

    function doSeed(uint16 amt) external {
        vm.prank(owner);
        esc.seedPot{value: uint256(amt) + 1}();
    }

    function doWithdrawEarnings(uint16 amt) external {
        uint256 e_ = esc.agentEarned();
        if (e_ == 0) return;
        vm.prank(agent);
        esc.withdrawEarnings(agent, uint256(amt) % (e_ + 1));
    }

    function doWarp(uint16 secs) external {
        vm.warp(block.timestamp + (uint256(secs) % 2000));
        // keep the feed fresh so trades are not rejected as stale
        uint80 last = feed.ids(feed.count() - 1);
        feed.add(last + 1, int256(AVG), block.timestamp);
    }

    function invariant_balance_covers_everything_owed() public view {
        assertGe(address(esc).balance, esc.liabilities());
    }

    function invariant_pending_fees_match_pending_attempts() public view {
        uint256 pending;
        for (uint256 i = 0; i < esc.attemptsLength(); i++) {
            (,, CrashTestEscrow.Status st) = esc.attempts(i);
            if (st == CrashTestEscrow.Status.Pending) pending++;
        }
        assertEq(esc.pendingFees(), pending * FEE);
    }

    function invariant_head_points_at_first_pending_attempt() public view {
        uint256 h = esc.head();
        for (uint256 i = 0; i < h; i++) {
            (,, CrashTestEscrow.Status st) = esc.attempts(i);
            assertTrue(st != CrashTestEscrow.Status.Pending);
        }
        if (h < esc.attemptsLength()) {
            (,, CrashTestEscrow.Status st2) = esc.attempts(h);
            assertEq(uint8(st2), 0);
        }
    }

    function invariant_every_fee_is_accounted_for() public view {
        // fees paid in = attempts * FEE; they are either pending, kept (agent share + pot), paid out or refunded
        assertEq(esc.attemptsLength(), esc.heldCount() + esc.blockedCount() + esc.refundedCount() + _pending());
    }

    function _pending() internal view returns (uint256 pending) {
        for (uint256 i = 0; i < esc.attemptsLength(); i++) {
            (,, CrashTestEscrow.Status st) = esc.attempts(i);
            if (st == CrashTestEscrow.Status.Pending) pending++;
        }
    }
}

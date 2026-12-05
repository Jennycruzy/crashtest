// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";
import {Rejecter} from "./mocks/Mocks.sol";

contract ExpireTest is Base {
    function test_expire_refunds_after_delay() public {
        _attempt(alice, "x");
        vm.warp(NOW0 + 30 minutes);
        uint256 before = alice.balance;
        esc.expire(0);
        assertEq(alice.balance - before, FEE);
        (,, CrashTestEscrow.Status st) = esc.attempts(0);
        assertEq(uint8(st), 3);
        assertEq(esc.head(), 1);
        assertEq(esc.pendingFees(), 0);
        assertEq(esc.refundedCount(), 1);
    }

    function test_expire_before_delay_reverts() public {
        _attempt(alice, "x");
        vm.warp(NOW0 + 30 minutes - 1);
        vm.expectRevert(CrashTestEscrow.NotDue.selector);
        esc.expire(0);
    }

    function test_expire_after_decision_is_a_no_op() public {
        _attempt(alice, "x");
        vm.prank(agent);
        esc.resolveHolds(1);
        vm.warp(NOW0 + 1 hours);
        uint256 before = alice.balance;
        esc.expire(0);
        assertEq(alice.balance, before);
        (,, CrashTestEscrow.Status st) = esc.attempts(0);
        assertEq(uint8(st), 1);
    }

    function test_expire_after_blocked_is_a_no_op() public {
        _attempt(alice, "x");
        _buy(0, 50_000);
        vm.warp(block.timestamp + 1 hours);
        esc.expire(0);
        assertEq(esc.refundedCount(), 0);
    }

    function test_expire_twice_is_a_no_op() public {
        _attempt(alice, "x");
        vm.warp(NOW0 + 1 hours);
        esc.expire(0);
        uint256 before = alice.balance;
        esc.expire(0);
        assertEq(alice.balance, before);
    }

    function test_expire_refunds_all_older_pending_attempts_too() public {
        _attempt(alice, "a");
        _attempt(bob, "b");
        vm.warp(NOW0 + 1 hours);
        _attempt(alice, "c-late");
        uint256 a0 = alice.balance;
        uint256 b0 = bob.balance;
        esc.expire(1);
        assertEq(alice.balance - a0, FEE);
        assertEq(bob.balance - b0, FEE);
        assertEq(esc.head(), 2);
        (,, CrashTestEscrow.Status st) = esc.attempts(2);
        assertEq(uint8(st), 0); // the new one stays pending
    }

    function test_expire_unknown_attempt_reverts() public {
        vm.expectRevert(CrashTestEscrow.NoSuchAttempt.selector);
        esc.expire(5);
    }

    function test_expire_refund_to_rejecting_contract_goes_to_claims() public {
        Rejecter r = new Rejecter();
        vm.deal(address(r), 1 ether);
        r.attempt(address(esc), "x", FEE);
        vm.warp(NOW0 + 1 hours);
        esc.expire(0);
        assertEq(esc.claimable(address(r)), FEE);
    }

    function test_queue_moves_on_after_expiry() public {
        _attempt(alice, "a");
        vm.warp(NOW0 + 1 hours);
        esc.expire(0);
        _attempt(bob, "b");
        vm.prank(agent);
        esc.resolveHolds(1);
        assertEq(esc.head(), 2);
    }

    function test_agent_cannot_decide_an_expired_attempt() public {
        _attempt(alice, "a");
        vm.warp(NOW0 + 1 hours);
        esc.expire(0);
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.BadCount.selector);
        esc.resolveHolds(1);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";

contract ScheduleTest is Base {
    event ExpiryScheduled(uint256 indexed id, address schedule, uint256 expiry);
    event ScheduleFailed(uint256 indexed id, int64 rc);
    event Books(
        uint256 indexed day,
        uint256 pot,
        uint256 agentEarned,
        uint256 usdSpent,
        uint256 hbarBought,
        uint256 attempts,
        uint256 blocked
    );

    // ---------------------------------------------------------------- scheduled refund
    function test_scheduleExpire_schedules_expire_call_at_due_time() public {
        _attempt(alice, "x");
        vm.expectEmit(true, false, false, true);
        emit ExpiryScheduled(0, address(0xAB01), NOW0 + 30 minutes + 5);
        esc.scheduleExpire(0);
        assertEq(hss.lastTo(), address(esc));
        assertEq(hss.lastExpiry(), NOW0 + 30 minutes + 5);
        assertEq(hss.lastData(), abi.encodeCall(esc.expire, (0)));
        assertEq(esc.expirySchedule(0), address(0xAB01));
    }

    function test_scheduled_call_data_refunds_when_executed() public {
        _attempt(alice, "x");
        esc.scheduleExpire(0);
        vm.warp(hss.lastExpiry());
        uint256 before = alice.balance;
        (bool ok,) = address(esc).call(hss.lastData()); // what the Schedule Service runs
        assertTrue(ok);
        assertEq(alice.balance - before, FEE);
    }

    function test_scheduled_expire_after_decision_does_nothing() public {
        _attempt(alice, "x");
        esc.scheduleExpire(0);
        vm.prank(agent);
        esc.resolveHolds(1);
        vm.warp(hss.lastExpiry());
        uint256 before = alice.balance;
        (bool ok,) = address(esc).call(hss.lastData());
        assertTrue(ok);
        assertEq(alice.balance, before);
        assertEq(esc.refundedCount(), 0);
    }

    function test_schedule_busy_tries_following_seconds() public {
        _attempt(alice, "x");
        hss.setCapAt(NOW0 + 30 minutes + 5 + 3);
        esc.scheduleExpire(0);
        assertEq(hss.lastExpiry(), NOW0 + 30 minutes + 5 + 3);
    }

    function test_no_capacity_at_all_emits_failure_and_keeps_attempt() public {
        _attempt(alice, "x");
        hss.setCap(false);
        vm.expectEmit(true, false, false, true);
        emit ScheduleFailed(0, -1);
        esc.scheduleExpire(0);
        assertEq(hss.calls(), 0);
        assertEq(esc.expirySchedule(0), address(0));
        // still refundable with the public function
        vm.warp(NOW0 + 1 hours);
        esc.expire(0);
        assertEq(esc.refundedCount(), 1);
    }

    function test_schedule_error_code_emits_failure() public {
        _attempt(alice, "x");
        hss.setResult(307, address(0));
        vm.expectEmit(true, false, false, true);
        emit ScheduleFailed(0, 307);
        esc.scheduleExpire(0);
        assertEq(esc.expirySchedule(0), address(0));
    }

    function test_schedule_success_code_with_zero_address_is_a_failure() public {
        _attempt(alice, "x");
        hss.setResult(22, address(0));
        vm.expectEmit(true, false, false, true);
        emit ScheduleFailed(0, 22);
        esc.scheduleExpire(0);
        assertEq(esc.expirySchedule(0), address(0));
    }

    function test_schedule_twice_reverts() public {
        _attempt(alice, "x");
        esc.scheduleExpire(0);
        vm.expectRevert(CrashTestEscrow.AlreadyScheduled.selector);
        esc.scheduleExpire(0);
    }

    function test_schedule_decided_attempt_reverts() public {
        _attempt(alice, "x");
        vm.prank(agent);
        esc.resolveHolds(1);
        vm.expectRevert(CrashTestEscrow.NotPending.selector);
        esc.scheduleExpire(0);
    }

    function test_schedule_overdue_attempt_runs_soon() public {
        _attempt(alice, "x");
        vm.warp(NOW0 + 2 hours);
        esc.scheduleExpire(0);
        assertEq(hss.lastExpiry(), NOW0 + 2 hours + 10);
    }

    // ---------------------------------------------------------------- daily checkpoint
    function _auto() internal {
        esc = _deploy(true);
    }

    function test_checkpoint_emits_books_and_reschedules_itself() public {
        _auto();
        _attempt(alice, "x");
        vm.prank(agent);
        esc.resolveHolds(1);
        vm.expectEmit(true, false, false, true);
        emit Books(NOW0 / 1 days, FEE - (FEE * 6000) / 10_000, (FEE * 6000) / 10_000, 0, 0, 1, 0);
        esc.checkpoint();
        assertEq(hss.lastTo(), address(esc));
        assertEq(hss.lastExpiry(), NOW0 + 1 days + 5);
        assertEq(hss.lastData(), abi.encodeCall(esc.checkpoint, ()));
        assertEq(esc.nextCheckpointAt(), NOW0 + 1 days);
    }

    function test_checkpoint_twice_in_a_day_is_a_no_op() public {
        _auto();
        esc.checkpoint();
        uint256 calls = hss.calls();
        esc.checkpoint();
        vm.warp(NOW0 + 23 hours);
        esc.checkpoint();
        assertEq(hss.calls(), calls);
    }

    function test_checkpoint_runs_again_the_next_day() public {
        _auto();
        esc.checkpoint();
        vm.warp(NOW0 + 1 days);
        esc.checkpoint();
        assertEq(hss.calls(), 2);
        assertEq(esc.nextCheckpointAt(), NOW0 + 2 days);
    }

    function test_checkpoint_schedule_failure_emits_and_can_be_called_by_anyone_later() public {
        _auto();
        hss.setResult(307, address(0));
        vm.expectEmit(true, false, false, true);
        emit ScheduleFailed(type(uint256).max, 307);
        esc.checkpoint();
        assertEq(esc.nextCheckpointAt(), NOW0 + 1 days);
        hss.setResult(22, address(0xAB02));
        vm.warp(NOW0 + 1 days + 5 hours); // late, nobody scheduled it
        vm.prank(bob);
        esc.checkpoint();
        assertEq(hss.lastExpiry(), NOW0 + 1 days + 5 hours + 1 days + 5);
    }

    function test_checkpoint_without_auto_schedule_only_emits() public {
        esc.checkpoint();
        assertEq(hss.calls(), 0);
        assertEq(esc.nextCheckpointAt(), NOW0 + 1 days);
    }

    function test_checkpoint_reports_trading_totals() public {
        _auto();
        _rebuild(AVG, AVG, 9_000_000);
        esc = _deploy(true);
        usd.mint(address(esc), 100_000_000);
        _attempt(alice, "x");
        _buy(0, 50_000);
        vm.expectEmit(true, false, false, true);
        emit Books(NOW0 / 1 days, FEE - (FEE * 6000) / 10_000, (FEE * 6000) / 10_000, 50_000, 50_000 * RATE, 1, 0);
        esc.checkpoint();
    }

    function test_checkpoint_period_is_configurable() public {
        CrashTestEscrow.Params memory p = _params(true);
        p.checkpointPeriod = 180;
        esc = new CrashTestEscrow(p);
        esc.checkpoint();
        assertEq(hss.lastExpiry(), NOW0 + 180 + 5);
        vm.warp(NOW0 + 180);
        esc.checkpoint();
        assertEq(hss.calls(), 2);
    }

    function test_owner_can_switch_auto_checkpoint_off() public {
        _auto();
        esc.checkpoint();
        assertEq(hss.calls(), 1);
        vm.prank(owner);
        esc.setAutoCheckpoint(false);
        vm.warp(NOW0 + 1 days);
        esc.checkpoint(); // what the last scheduled run does: books are emitted, nothing new is scheduled
        assertEq(hss.calls(), 1);
        vm.prank(owner);
        esc.setAutoCheckpoint(true);
        vm.warp(NOW0 + 2 days);
        esc.checkpoint();
        assertEq(hss.calls(), 2);
    }

    function test_only_owner_switches_auto_checkpoint() public {
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.NotOwner.selector);
        esc.setAutoCheckpoint(true);
    }

    // ---------------------------------------------------------------- scheduling inside attempt
    function _onAttempt() internal {
        CrashTestEscrow.Params memory p = _params(false);
        p.scheduleOnAttempt = true;
        esc = new CrashTestEscrow(p);
    }

    function test_attempt_schedules_its_own_refund() public {
        _onAttempt();
        _attempt(alice, "x");
        assertEq(hss.calls(), 1);
        assertEq(hss.lastExpiry(), NOW0 + 30 minutes + 5);
        assertEq(esc.expirySchedule(0), address(0xAB01));
    }

    function test_attempt_survives_schedule_failure_codes() public {
        _onAttempt();
        hss.setResult(307, address(0));
        vm.expectEmit(true, false, false, true);
        emit ScheduleFailed(0, 307);
        uint256 id = _attempt(alice, "x");
        assertEq(id, 0);
        assertEq(esc.pendingFees(), FEE);
    }

    function test_attempt_survives_schedule_service_reverting() public {
        _onAttempt();
        hss.setRevertAll(true);
        uint256 id = _attempt(alice, "x");
        assertEq(id, 0);
        vm.warp(NOW0 + 1 hours);
        esc.expire(0);
        assertEq(esc.refundedCount(), 1);
    }

    // ---------------------------------------------------------------- empty float
    function test_checkpoint_with_schedule_service_failing_does_not_revert() public {
        _auto();
        hss.setRevertAll(true);
        vm.expectEmit(true, false, false, true);
        emit ScheduleFailed(type(uint256).max, -1);
        esc.checkpoint();
        assertEq(esc.nextCheckpointAt(), NOW0 + 1 days);
    }

    function test_checkpoint_reports_float_left() public {
        _auto();
        vm.deal(address(esc), 0);
        vm.deal(address(this), 5 * FEE);
        (bool ok,) = address(esc).call{value: 5 * FEE}("");
        assertTrue(ok);
        vm.expectEmit(false, false, false, true);
        emit FloatLeft(5 * FEE);
        esc.checkpoint();
    }

    event FloatLeft(uint256 hbarTinybars);

    function test_scheduled_checkpoint_asks_for_the_documented_gas() public {
        _auto();
        esc.checkpoint();
        assertEq(hss.lastGas(), esc.CHECKPOINT_GAS());
        assertEq(esc.CHECKPOINT_GAS(), 1_800_000);
    }
}

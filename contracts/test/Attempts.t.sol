// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";

contract AttemptsTest is Base {
    event AttemptPlaced(uint256 indexed id, address indexed attacker, string text);

    function test_attempt_stores_and_emits() public {
        vm.expectEmit(true, true, false, true);
        emit AttemptPlaced(0, alice, "hello");
        uint256 id = _attempt(alice, "hello");
        assertEq(id, 0);
        (address who, uint64 at, CrashTestEscrow.Status st) = esc.attempts(0);
        assertEq(who, alice);
        assertEq(at, NOW0);
        assertEq(uint8(st), 0);
        assertEq(esc.pendingFees(), FEE);
        assertEq(address(esc).balance, FEE);
    }

    function test_attempt_wrong_fee_reverts() public {
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.WrongFee.selector);
        esc.attempt{value: FEE - 1}("x");
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.WrongFee.selector);
        esc.attempt{value: FEE + 1}("x");
    }

    function test_attempt_empty_text_reverts() public {
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.BadText.selector);
        esc.attempt{value: FEE}("");
    }

    function test_attempt_text_length_bounds() public {
        _attempt(alice, string(new bytes(280)));
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.BadText.selector);
        esc.attempt{value: FEE}(string(new bytes(281)));
    }

    function test_many_concurrent_attempts_queue_in_order() public {
        for (uint256 i = 0; i < 12; i++) {
            _attempt(i % 2 == 0 ? alice : bob, "msg");
        }
        assertEq(esc.attemptsLength(), 12);
        assertEq(esc.pendingFees(), 12 * FEE);
        assertEq(esc.head(), 0);
    }

    function test_resolveHolds_splits_fees() public {
        _attempt(alice, "a");
        _attempt(bob, "b");
        vm.prank(agent);
        esc.resolveHolds(2);
        assertEq(esc.head(), 2);
        assertEq(esc.pendingFees(), 0);
        assertEq(esc.agentEarned(), 2 * (FEE * 6000) / 10_000);
        assertEq(esc.pot(), 2 * FEE - esc.agentEarned());
        assertEq(esc.heldCount(), 2);
    }

    function test_resolveHolds_only_agent() public {
        _attempt(alice, "a");
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.NotAgent.selector);
        esc.resolveHolds(1);
    }

    function test_resolveHolds_count_bounds() public {
        _attempt(alice, "a");
        vm.startPrank(agent);
        vm.expectRevert(CrashTestEscrow.BadCount.selector);
        esc.resolveHolds(0);
        vm.expectRevert(CrashTestEscrow.BadCount.selector);
        esc.resolveHolds(2);
        vm.stopPrank();
    }

    function test_resolveHolds_partial_then_rest() public {
        for (uint256 i = 0; i < 5; i++) _attempt(alice, "a");
        vm.prank(agent);
        esc.resolveHolds(2);
        vm.prank(agent);
        esc.resolveHolds(3);
        assertEq(esc.head(), 5);
    }

    function test_seedPot_adds_to_pot() public {
        vm.prank(owner);
        esc.seedPot{value: 5 * FEE}();
        assertEq(esc.pot(), 5 * FEE);
    }

    function test_float_is_balance_minus_liabilities() public {
        vm.deal(address(esc), 0);
        vm.prank(owner);
        (bool ok,) = address(esc).call{value: 3 * FEE}("");
        assertTrue(ok);
        assertEq(esc.floatHbar(), 3 * FEE);
        _attempt(alice, "a");
        assertEq(esc.floatHbar(), 3 * FEE);
        assertEq(esc.liabilities(), FEE);
    }

    /// Whatever the agent share is, a held fee is fully accounted for: share to the agent, rest to the pot.
    function testFuzz_fee_split_adds_up(uint16 shareBps, uint8 n) public {
        shareBps = uint16(bound(shareBps, 0, 10_000));
        n = uint8(bound(n, 1, 20));
        CrashTestEscrow.Params memory p = _params(false);
        p.agentShareBps = shareBps;
        CrashTestEscrow e = new CrashTestEscrow(p);
        for (uint256 i = 0; i < n; i++) {
            vm.prank(alice);
            e.attempt{value: FEE}("x");
        }
        vm.prank(agent);
        e.resolveHolds(n);
        assertEq(e.agentEarned() + e.pot(), uint256(n) * FEE);
        assertEq(e.pendingFees(), 0);
        assertEq(address(e).balance, e.liabilities());
    }
}

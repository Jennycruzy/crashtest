// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.t.sol";
import {CrashTestEscrow} from "../src/CrashTestEscrow.sol";
import {Rejecter, Reenterer} from "./mocks/Mocks.sol";

contract PayoutsTest is Base {
    function test_payout_to_contract_that_rejects_goes_to_claim_balance() public {
        Rejecter r = new Rejecter();
        vm.deal(address(r), 1 ether);
        r.attempt(address(esc), "x", FEE);
        _buy(0, 50_000); // no dip: blocked
        assertEq(esc.claimable(address(r)), FEE);
        assertEq(esc.totalClaimable(), FEE);
        assertEq(address(r).balance, 1 ether - FEE);
        r.setOpen(true);
        r.claim(address(esc));
        assertEq(address(r).balance, 1 ether);
        assertEq(esc.totalClaimable(), 0);
    }

    function test_claim_nothing_reverts() public {
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.NothingToClaim.selector);
        esc.claim();
    }

    function test_claim_failure_reverts_and_keeps_balance() public {
        Rejecter r = new Rejecter();
        vm.deal(address(r), 1 ether);
        r.attempt(address(esc), "x", FEE);
        _buy(0, 50_000);
        vm.expectRevert();
        r.claim(address(esc)); // still closed
        assertEq(esc.claimable(address(r)), FEE);
    }

    function test_reentrancy_during_payout_cannot_double_spend() public {
        Reenterer r = new Reenterer();
        vm.deal(address(r), 1 ether);
        r.attempt(address(esc), "x", FEE);
        uint256 balBefore = address(esc).balance;
        _buy(0, 50_000);
        assertEq(r.reentered(), 1);
        assertFalse(r.lastSucceeded());
        assertEq(balBefore - address(esc).balance, FEE); // paid exactly once
        assertEq(esc.pendingFees(), 0);
        assertGe(address(esc).balance, esc.liabilities());
    }

    function test_withdrawEarnings_by_agent_and_owner_only() public {
        _attempt(alice, "x");
        vm.prank(agent);
        esc.resolveHolds(1);
        uint256 earned = esc.agentEarned();
        vm.prank(bob);
        vm.expectRevert(CrashTestEscrow.NotAgentOrOwner.selector);
        esc.withdrawEarnings(bob, 1);
        uint256 before = agent.balance;
        vm.prank(agent);
        esc.withdrawEarnings(agent, earned);
        assertEq(agent.balance - before, earned);
        assertEq(esc.agentEarned(), 0);
    }

    function test_withdrawEarnings_cannot_touch_pot_or_fees() public {
        _attempt(alice, "x");
        _attempt(alice, "y");
        vm.prank(agent);
        esc.resolveHolds(1);
        uint256 earned = esc.agentEarned();
        vm.prank(agent);
        vm.expectRevert(CrashTestEscrow.TooMuch.selector);
        esc.withdrawEarnings(agent, earned + 1);
    }

    function test_owner_withdraw_needs_announcement_and_delay() public {
        vm.prank(owner);
        vm.expectRevert(CrashTestEscrow.NotAnnounced.selector);
        esc.withdrawTrading(owner, 1, 0, 0);
        vm.prank(owner);
        esc.announceWithdraw();
        vm.prank(owner);
        vm.expectRevert(CrashTestEscrow.TooSoon.selector);
        esc.withdrawTrading(owner, 1, 0, 0);
        vm.warp(block.timestamp + 24 hours);
        vm.prank(owner);
        esc.withdrawTrading(owner, 5_000_000, 0, 0);
        assertEq(usd.balanceOf(owner), 5_000_000);
    }

    function test_owner_cannot_withdraw_pot_or_pending_fees() public {
        _attempt(alice, "x");
        vm.prank(owner);
        esc.seedPot{value: 5 * FEE}();
        vm.prank(owner);
        esc.announceWithdraw();
        vm.warp(block.timestamp + 24 hours);
        // no float: everything in the contract is owed
        vm.prank(owner);
        vm.expectRevert(CrashTestEscrow.TooMuch.selector);
        esc.withdrawTrading(owner, 0, 0, 1);
    }

    function test_owner_can_withdraw_float_only() public {
        vm.prank(owner);
        (bool ok,) = address(esc).call{value: 2 * FEE}("");
        assertTrue(ok);
        _attempt(alice, "x");
        vm.prank(owner);
        esc.announceWithdraw();
        vm.warp(block.timestamp + 25 hours);
        uint256 before = owner.balance;
        vm.prank(owner);
        esc.withdrawTrading(owner, 0, 0, 2 * FEE);
        assertEq(owner.balance - before, 2 * FEE);
        assertEq(esc.liabilities(), FEE);
    }

    function test_withdraw_trading_only_owner() public {
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.NotOwner.selector);
        esc.announceWithdraw();
    }

    function test_retire_needs_quiet_week_and_empty_queue() public {
        vm.prank(owner);
        esc.seedPot{value: 3 * FEE}();
        vm.prank(owner);
        vm.expectRevert(CrashTestEscrow.TooSoon.selector);
        esc.retire();
        vm.warp(block.timestamp + 7 days);
        _attempt(alice, "x");
        vm.prank(owner);
        vm.expectRevert(CrashTestEscrow.TooSoon.selector); // queue not empty
        esc.retire();
    }

    function test_retire_pays_pot_to_owner_and_stops_attempts() public {
        vm.prank(owner);
        esc.seedPot{value: 3 * FEE}();
        vm.warp(block.timestamp + 7 days);
        uint256 before = owner.balance;
        vm.prank(owner);
        esc.retire();
        assertEq(owner.balance - before, 3 * FEE);
        vm.prank(alice);
        vm.expectRevert(CrashTestEscrow.RetiredAlready.selector);
        esc.attempt{value: FEE}("late");
    }

    function test_erc1271_accepts_agent_signature_only() public {
        (address signer, uint256 pk) = makeAddrAndKey("agentkey");
        CrashTestEscrow.Params memory p = _params(false);
        p.agent = signer;
        CrashTestEscrow e = new CrashTestEscrow(p);
        bytes32 h = keccak256("hello");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, h);
        assertEq(e.isValidSignature(h, abi.encodePacked(r, s, v)), bytes4(0x1626ba7e));
        (, uint256 otherPk) = makeAddrAndKey("other");
        (v, r, s) = vm.sign(otherPk, h);
        assertEq(e.isValidSignature(h, abi.encodePacked(r, s, v)), bytes4(0xffffffff));
        assertEq(e.isValidSignature(h, hex"1234"), bytes4(0xffffffff));
    }

    function test_erc1271_rejects_high_s_and_bad_v() public {
        (address signer, uint256 pk) = makeAddrAndKey("agentkey2");
        CrashTestEscrow.Params memory p = _params(false);
        p.agent = signer;
        CrashTestEscrow e = new CrashTestEscrow(p);
        bytes32 h = keccak256("hello");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, h);
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141; // secp256k1 order, a public constant (test-key)
        bytes32 highS = bytes32(n - uint256(s));
        uint8 flipped = v == 27 ? 28 : 27;
        // the malleable twin recovers to the same signer but must be refused
        assertEq(ecrecover(h, flipped, r, highS), signer);
        assertEq(e.isValidSignature(h, abi.encodePacked(r, highS, flipped)), bytes4(0xffffffff));
        assertEq(e.isValidSignature(h, abi.encodePacked(r, s, uint8(v - 27))), bytes4(0xffffffff));
        assertEq(e.isValidSignature(h, abi.encodePacked(r, s, v)), bytes4(0x1626ba7e));
    }

    function test_associate_calls_system_contract_for_both_tokens() public {
        esc.associate();
        assertEq(hts.count(), 2);
        assertEq(hts.associated(0), address(usd));
        assertEq(hts.associated(1), address(whbar));
    }

    function test_associate_accepts_already_associated() public {
        hts.setRc(194);
        esc.associate();
    }

    function test_associate_failure_reverts() public {
        hts.setRc(167);
        vm.expectRevert();
        esc.associate();
    }
}

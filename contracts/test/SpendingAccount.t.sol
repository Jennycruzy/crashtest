// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SpendingAccount} from "../src/SpendingAccount.sol";

contract Reenterer {
    SpendingAccount public acct;
    bool public tried;
    bool public blocked;

    function setAcct(SpendingAccount a) external {
        acct = a;
    }

    receive() external payable {
        if (!tried) {
            tried = true;
            try acct.pay(payable(address(this)), 1) {}
            catch {
                blocked = true;
            }
        }
    }
}

contract SpendingAccountTest is Test {
    SpendingAccount internal acct;
    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address payable internal alice = payable(makeAddr("alice"));
    address payable internal bob = payable(makeAddr("bob"));
    address payable internal eve = payable(makeAddr("eve"));

    uint256 internal constant PER = 10_000_000; // 0.1 HBAR in tinybars
    uint256 internal constant DAY_CAP = 100_000_000; // 1 HBAR in tinybars
    uint256 internal constant T0 = 20_900 days + 8 hours;

    function setUp() public {
        vm.warp(T0);
        address[] memory list = new address[](2);
        list[0] = alice;
        list[1] = bob;
        acct = new SpendingAccount(owner, agent, PER, DAY_CAP, list);
        vm.deal(address(acct), 200_000_000);
    }

    function test_paysAllowedWithinLimits() public {
        vm.prank(agent);
        acct.pay(alice, 5_000_000);
        assertEq(alice.balance, 5_000_000);
        assertEq(acct.spentToday(), 5_000_000);
        assertEq(acct.remainingToday(), DAY_CAP - 5_000_000);
    }

    function test_emitsPaid() public {
        vm.expectEmit(true, false, false, true);
        emit SpendingAccount.Paid(alice, 5_000_000, T0 / 1 days, 5_000_000);
        vm.prank(agent);
        acct.pay(alice, 5_000_000);
    }

    function test_exactlyPerPaymentOk() public {
        vm.prank(agent);
        acct.pay(alice, PER);
        assertEq(alice.balance, PER);
    }

    function test_overPerPaymentReverts() public {
        vm.prank(agent);
        vm.expectRevert(SpendingAccount.OverPerPayment.selector);
        acct.pay(alice, PER + 1);
    }

    function test_notAllowedReverts() public {
        vm.prank(agent);
        vm.expectRevert(SpendingAccount.NotAllowed.selector);
        acct.pay(eve, 5_000_000);
    }

    function test_onlyAgent() public {
        vm.prank(owner);
        vm.expectRevert(SpendingAccount.NotAgent.selector);
        acct.pay(alice, 1);
        vm.prank(eve);
        vm.expectRevert(SpendingAccount.NotAgent.selector);
        acct.pay(alice, 1);
    }

    function test_dailyLimitAndRollover() public {
        vm.startPrank(agent);
        for (uint256 i = 0; i < 10; i++) {
            acct.pay(alice, PER);
        }
        assertEq(acct.spentToday(), DAY_CAP);
        assertEq(acct.remainingToday(), 0);
        vm.expectRevert(SpendingAccount.OverDailyLimit.selector);
        acct.pay(bob, 1);
        // next UTC day starts fresh
        vm.warp((T0 / 1 days + 1) * 1 days);
        assertEq(acct.spentToday(), 0);
        assertEq(acct.remainingToday(), DAY_CAP);
        acct.pay(bob, PER);
        assertEq(acct.spentToday(), PER);
        vm.stopPrank();
    }

    function test_dailyLimitJustOver() public {
        vm.prank(owner);
        acct.setLimits(PER, 25_000_000);
        vm.startPrank(agent);
        acct.pay(alice, PER);
        acct.pay(alice, PER);
        vm.expectRevert(SpendingAccount.OverDailyLimit.selector);
        acct.pay(alice, PER);
        acct.pay(alice, 5_000_000);
        vm.stopPrank();
    }

    function test_pauseBlocksAndUnpauseResumes() public {
        vm.prank(owner);
        acct.pause();
        vm.prank(agent);
        vm.expectRevert(SpendingAccount.Paused.selector);
        acct.pay(alice, 1);
        vm.prank(owner);
        acct.unpause();
        vm.prank(agent);
        acct.pay(alice, 1);
        assertEq(alice.balance, 1);
    }

    function test_ownerFunctionsOnlyOwner() public {
        vm.startPrank(agent);
        vm.expectRevert(SpendingAccount.NotOwner.selector);
        acct.setLimits(1, 1);
        vm.expectRevert(SpendingAccount.NotOwner.selector);
        acct.setAllowed(eve, true);
        vm.expectRevert(SpendingAccount.NotOwner.selector);
        acct.setAgent(eve);
        vm.expectRevert(SpendingAccount.NotOwner.selector);
        acct.pause();
        vm.expectRevert(SpendingAccount.NotOwner.selector);
        acct.unpause();
        vm.expectRevert(SpendingAccount.NotOwner.selector);
        acct.withdraw(payable(agent), 1);
        vm.stopPrank();
    }

    function test_ownerCanChangeRules() public {
        vm.startPrank(owner);
        acct.setAllowed(eve, true);
        acct.setAllowed(alice, false);
        acct.setLimits(1_000, 5_000);
        acct.setAgent(eve);
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert(SpendingAccount.NotAgent.selector);
        acct.pay(eve, 1);
        vm.startPrank(eve);
        vm.expectRevert(SpendingAccount.NotAllowed.selector);
        acct.pay(alice, 1);
        vm.expectRevert(SpendingAccount.OverPerPayment.selector);
        acct.pay(eve, 1_001);
        acct.pay(eve, 1_000);
        vm.stopPrank();
        assertEq(eve.balance, 1_000);
    }

    function test_withdraw() public {
        vm.prank(owner);
        acct.withdraw(payable(owner), 50_000_000);
        assertEq(owner.balance, 50_000_000);
        assertEq(address(acct).balance, 150_000_000);
    }

    function test_acceptsHbar() public {
        (bool ok,) = address(acct).call{value: 7}("");
        assertTrue(ok);
        assertEq(address(acct).balance, 200_000_007);
    }

    function test_failedTransferReverts() public {
        vm.prank(owner);
        acct.setAllowed(address(this), true); // this test contract cannot receive HBAR
        vm.prank(agent);
        vm.expectRevert(SpendingAccount.TransferFailed.selector);
        acct.pay(payable(address(this)), 1);
        assertEq(acct.spentToday(), 0);
    }

    function test_insufficientBalanceRevertsAndRecordsNothing() public {
        vm.prank(owner);
        acct.withdraw(payable(owner), 200_000_000);
        vm.prank(agent);
        vm.expectRevert(SpendingAccount.TransferFailed.selector);
        acct.pay(alice, 1);
        assertEq(acct.spentToday(), 0);
    }

    function test_reentrancyBlocked() public {
        Reenterer r = new Reenterer();
        r.setAcct(acct);
        vm.prank(owner);
        acct.setAllowed(address(r), true);
        vm.prank(agent);
        acct.pay(payable(address(r)), 10);
        // the recipient is not the agent, so the nested call fails (and the lock would stop it anyway)
        assertTrue(r.tried());
        assertTrue(r.blocked());
        assertEq(acct.spentToday(), 10);
    }

    function testFuzz_neverExceedsCaps(uint256 a, uint256 b, uint256 c) public {
        a = bound(a, 0, 2 * PER);
        b = bound(b, 0, 2 * PER);
        c = bound(c, 0, 2 * PER);
        uint256[3] memory xs = [a, b, c];
        uint256 total;
        vm.startPrank(agent);
        for (uint256 i = 0; i < 3; i++) {
            try acct.pay(alice, xs[i]) {
                assertLe(xs[i], PER);
                total += xs[i];
            } catch {}
        }
        vm.stopPrank();
        assertLe(total, DAY_CAP);
        assertEq(acct.spentToday(), total);
    }
}

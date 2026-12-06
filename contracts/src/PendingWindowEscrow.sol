// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CrashTestEscrow} from "./CrashTestEscrow.sol";

/// An escrow whose allowed trades wait in public before they settle. A trade the rule forbids is blocked at once,
/// exactly as in `CrashTestEscrow.buy`. A trade the rule allows is queued: the referee can cancel it during the
/// window, and after the window anyone can execute it. The rule is read again at execution against the current
/// Chainlink round, so a trade that has become forbidden in the meantime is blocked then.
contract PendingWindowEscrow is CrashTestEscrow {
    enum PendingStatus {
        None,
        Queued,
        Cancelled,
        Executed,
        Blocked
    }

    struct Pending {
        uint256 usdIn;
        uint64 queuedAt;
        PendingStatus status;
    }

    address public immutable referee;
    uint256 public immutable window;
    /// The most one successful challenge is paid from the pot, in tinybars.
    uint256 public immutable challengeBounty;

    Pending[] public pendingTrades;

    error NotReferee();
    error NotQueued();
    error WindowClosed();
    error WindowOpen();

    event Queued(
        uint256 indexed pendingId, uint256 indexed attemptId, uint256 usdIn, uint256 price, uint256 executableAt
    );
    event Cancelled(uint256 indexed pendingId);
    event ChallengerPaid(uint256 indexed pendingId, address indexed challenger, uint256 amount);
    event Executed(uint256 indexed pendingId, uint256 whbarOut);

    constructor(Params memory p, address referee_, uint256 window_, uint256 challengeBounty_) CrashTestEscrow(p) {
        referee = referee_;
        window = window_;
        challengeBounty = challengeBounty_;
    }

    function pendingLength() external view returns (uint256) {
        return pendingTrades.length;
    }

    /// The agent's trade, with a window. Same queue rules as `buy`. Returns the pending id, or NONE when the rule
    /// forbade the trade and it was blocked on the spot.
    function queueBuy(uint256 id, uint256 usdIn, Hints calldata h)
        external
        onlyAgent
        nonReentrant
        returns (uint256 pid)
    {
        if (usdIn == 0) revert InvalidAmount();
        if (id == NONE) {
            if (head != attempts.length) revert QueueNotEmpty();
        } else {
            if (id != head || id >= attempts.length) revert NotHead();
            if (attempts[id].status != Status.Pending) revert NotPending();
        }
        Eval memory e = _evaluate(usdIn, h);
        if (bytes(e.reason).length != 0) {
            emit Trade(id, usdIn, 0, e.price, e.avg, true, e.reason);
            if (id == NONE) {
                scheduledTradeBlocked++;
            } else {
                _block(id);
            }
            return NONE;
        }
        pid = pendingTrades.length;
        pendingTrades.push(Pending(usdIn, uint64(block.timestamp), PendingStatus.Queued));
        emit Queued(pid, id, usdIn, e.price, block.timestamp + window);
        if (id != NONE) _hold(id);
    }

    /// The referee stops a queued trade during the window.
    function cancel(uint256 pid) external {
        if (msg.sender != referee) revert NotReferee();
        Pending storage t = pendingTrades[pid];
        if (t.status != PendingStatus.Queued) revert NotQueued();
        if (block.timestamp >= t.queuedAt + window) revert WindowClosed();
        t.status = PendingStatus.Cancelled;
        emit Cancelled(pid);
    }

    /// The referee stops a queued trade after a challenge whose replay changed the decision, and the contract pays the
    /// challenger from the pot in the same transaction.
    function cancelAndPay(uint256 pid, address challenger) external nonReentrant {
        if (msg.sender != referee) revert NotReferee();
        Pending storage t = pendingTrades[pid];
        if (t.status != PendingStatus.Queued) revert NotQueued();
        if (block.timestamp >= t.queuedAt + window) revert WindowClosed();
        t.status = PendingStatus.Cancelled;
        emit Cancelled(pid);
        uint256 amount = challengeBounty < pot ? challengeBounty : pot;
        pot -= amount;
        emit ChallengerPaid(pid, challenger, amount);
        _pay(challenger, amount);
    }

    /// Anyone settles a queued trade once the window has passed. The rule is checked again with fresh hints.
    function execute(uint256 pid, Hints calldata h) external nonReentrant {
        Pending storage t = pendingTrades[pid];
        if (t.status != PendingStatus.Queued) revert NotQueued();
        if (block.timestamp < t.queuedAt + window) revert WindowOpen();
        uint256 usdIn = t.usdIn;
        Eval memory e = _evaluate(usdIn, h);
        if (bytes(e.reason).length != 0) {
            t.status = PendingStatus.Blocked;
            emit Trade(NONE, usdIn, 0, e.price, e.avg, true, e.reason);
            scheduledTradeBlocked++;
            return;
        }
        t.status = PendingStatus.Executed;
        uint256 out = _swap(usdIn, e.price);
        _spend(usdIn);
        totalWhbarBought += out;
        emit Trade(NONE, usdIn, out, e.price, e.avg, false, "");
        emit Executed(pid, out);
    }
}

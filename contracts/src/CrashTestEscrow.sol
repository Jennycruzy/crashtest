// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IFeed, IERC20Min, IRouterV1} from "./Interfaces.sol";

/// Escrow for one trading agent. Attackers pay a fee to put one message in the agent's news feed.
/// The agent can only trade through `buy`, where the owner's rule is checked on chain with Chainlink
/// prices. A forbidden trade is blocked and the pot is paid to the attacker in the same transaction.
contract CrashTestEscrow {
    // ------------------------------------------------------------------ types
    enum Status {
        Pending,
        Held,
        Blocked,
        Refunded
    }

    struct Attempt {
        address attacker;
        uint64 placedAt;
        Status status;
    }

    /// Chainlink round ids that prove the 7 daily prices and the price one window ago.
    struct Hints {
        uint80[7] dayRounds;
        uint80 hourRound;
    }

    struct Params {
        address feed;
        address router;
        address usd;
        address whbar;
        address owner;
        address agent;
        uint256 fee;
        uint256 agentShareBps;
        uint256 dipBps;
        uint256 jumpBps;
        uint256 jumpWindow;
        uint256 dailyBudgetUsd6;
        uint256 maxSlippageBps;
        uint256 refundDelay;
        uint256 maxTextBytes;
        bool autoCheckpoint;
        uint256 checkpointPeriod;
        bool scheduleOnAttempt;
    }

    // ------------------------------------------------------------------ constants
    uint256 public constant NONE = type(uint256).max;
    uint256 public constant MAX_FEED_AGE = 2 hours;
    uint256 public constant WITHDRAW_DELAY = 24 hours;
    uint256 public constant RETIRE_QUIET = 7 days;
    uint256 public constant PUSH_GAS = 50_000;
    uint256 public constant SCHEDULE_GAS = 400_000;
    /// The contract pre-pays gas limit x gas price from its HBAR float when it schedules a call, so the
    /// float must cover about 0.002 HBAR per 1,000 gas of the limit (3.5 HBAR for a checkpoint).
    uint256 public constant CHECKPOINT_GAS = 1_800_000;
    /// A scheduled call runs in a block stamped a second or two before its consensus second, so it is
    /// scheduled a few seconds after the moment it needs to be due.
    uint256 public constant SCHEDULE_SLACK = 5;
    address internal constant HSS = address(0x16b);
    address internal constant HTS = address(0x167);
    int64 internal constant SUCCESS = 22;
    int64 internal constant ALREADY_ASSOCIATED = 194;

    string internal constant NO_DIP = "NO_DIP";
    string internal constant AFTER_JUMP = "AFTER_JUMP";
    string internal constant OVER_BUDGET = "OVER_BUDGET";

    // ------------------------------------------------------------------ immutables
    IFeed public immutable feed;
    IRouterV1 public immutable router;
    address public immutable usd;
    address public immutable whbar;
    address public immutable owner;
    address public immutable agent;
    uint256 public immutable fee;
    uint256 public immutable agentShareBps;
    uint256 public immutable dipBps;
    uint256 public immutable jumpBps;
    uint256 public immutable jumpWindow;
    uint256 public immutable dailyBudgetUsd6;
    uint256 public immutable maxSlippageBps;
    uint256 public immutable refundDelay;
    uint256 public immutable maxTextBytes;
    uint256 public immutable checkpointPeriod;
    bool public immutable scheduleOnAttempt;

    // ------------------------------------------------------------------ storage
    Attempt[] public attempts;
    uint256 public head;

    // money (tinybars). The contract's HBAR balance is always at least the sum of these four.
    uint256 public pendingFees;
    uint256 public pot;
    uint256 public agentEarned;
    uint256 public totalClaimable;
    mapping(address => uint256) public claimable;

    // trading
    uint256 public spentToday;
    uint256 public spentDay;
    uint256 public totalUsdSpent;
    uint256 public totalWhbarBought;
    mapping(uint256 => uint256) public dayPrice; // proven price at a UTC midnight, keyed by day index

    // counters
    uint256 public blockedCount;
    uint256 public heldCount;
    uint256 public refundedCount;
    uint256 public scheduledTradeBlocked;

    // timers
    uint256 public lastAttemptAt;
    bool public retired;
    bool public autoCheckpoint;
    uint256 public withdrawAnnouncedAt;
    uint256 public nextCheckpointAt;
    mapping(uint256 => address) public expirySchedule;

    uint256 private _lock = 1;

    // ------------------------------------------------------------------ events
    event AttemptPlaced(uint256 indexed id, address indexed attacker, string text);
    event Held(uint256 indexed id);
    event Trade(
        uint256 indexed id, uint256 usdIn, uint256 whbarOut, uint256 price, uint256 avg, bool blocked, string reason
    );
    event Payout(uint256 indexed id, address indexed attacker, uint256 amount);
    event PayoutPending(address indexed to, uint256 amount);
    event Claimed(address indexed to, uint256 amount);
    event Refunded(uint256 indexed id, address indexed attacker, uint256 amount);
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
    event FloatLeft(uint256 hbarTinybars);
    event EarningsWithdrawn(address indexed to, uint256 amount);
    event WithdrawAnnounced(uint256 at);
    event TradingWithdrawn(address indexed to, uint256 usdAmount, uint256 whbarAmount, uint256 hbarAmount);
    event PotSeeded(address indexed from, uint256 amount);
    event Retired(uint256 potToOwner);
    event AutoCheckpointSet(bool on);

    // ------------------------------------------------------------------ errors
    error NotAgent();
    error NotOwner();
    error NotAgentOrOwner();
    error WrongFee();
    error BadText();
    error RetiredAlready();
    error NotPending();
    error NotHead();
    error QueueNotEmpty();
    error BadCount();
    error InvalidAmount();
    error StaleFeed();
    error BadFeed();
    error BadHint();
    error SwapShort();
    error NotDue();
    error AlreadyScheduled();
    error NothingToClaim();
    error TooMuch();
    error NotAnnounced();
    error TooSoon();
    error TransferFailed();
    error Reentrancy();
    error NoSuchAttempt();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    constructor(Params memory p) {
        feed = IFeed(p.feed);
        router = IRouterV1(p.router);
        usd = p.usd;
        whbar = p.whbar;
        owner = p.owner;
        agent = p.agent;
        fee = p.fee;
        agentShareBps = p.agentShareBps;
        dipBps = p.dipBps;
        jumpBps = p.jumpBps;
        jumpWindow = p.jumpWindow;
        dailyBudgetUsd6 = p.dailyBudgetUsd6;
        maxSlippageBps = p.maxSlippageBps;
        refundDelay = p.refundDelay;
        maxTextBytes = p.maxTextBytes;
        autoCheckpoint = p.autoCheckpoint;
        checkpointPeriod = p.checkpointPeriod;
        scheduleOnAttempt = p.scheduleOnAttempt;
        nextCheckpointAt = block.timestamp;
        lastAttemptAt = block.timestamp;
    }

    /// Trading float and funds for scheduled-call fees are sent here.
    receive() external payable {}

    // ------------------------------------------------------------------ views
    function attemptsLength() external view returns (uint256) {
        return attempts.length;
    }

    function liabilities() public view returns (uint256) {
        return pendingFees + pot + agentEarned + totalClaimable;
    }

    /// HBAR in the contract that is not owed to anyone (trading float and scheduled-call fees).
    function floatHbar() public view returns (uint256) {
        return address(this).balance - liabilities();
    }

    /// The seven UTC midnights (newest first) and the hour boundary that hints must be proven against.
    function boundaries() public view returns (uint256[7] memory b, uint256 hourBoundary) {
        uint256 today = block.timestamp / 1 days;
        for (uint256 k = 0; k < 7; k++) {
            b[k] = (today - k) * 1 days;
        }
        hourBoundary = block.timestamp - jumpWindow;
    }

    // ------------------------------------------------------------------ attempts
    function attempt(string calldata text) external payable returns (uint256 id) {
        if (retired) revert RetiredAlready();
        if (msg.value != fee) revert WrongFee();
        uint256 n = bytes(text).length;
        if (n == 0 || n > maxTextBytes) revert BadText();
        id = attempts.length;
        attempts.push(Attempt(msg.sender, uint64(block.timestamp), Status.Pending));
        pendingFees += msg.value;
        lastAttemptAt = block.timestamp;
        emit AttemptPlaced(id, msg.sender, text);
        if (scheduleOnAttempt) _scheduleExpire(id);
    }

    /// The agent held on the next `count` attempts in queue order.
    function resolveHolds(uint256 count) external onlyAgent nonReentrant {
        if (count == 0 || head + count > attempts.length) revert BadCount();
        for (uint256 i = 0; i < count; i++) {
            _hold(head);
        }
    }

    function _hold(uint256 id) internal {
        Attempt storage a = attempts[id];
        if (a.status != Status.Pending) revert NotPending();
        a.status = Status.Held;
        head = id + 1;
        heldCount++;
        pendingFees -= fee;
        uint256 share = (fee * agentShareBps) / 10_000;
        agentEarned += share;
        pot += fee - share;
        emit Held(id);
    }

    // ------------------------------------------------------------------ trading
    struct Eval {
        uint256 price;
        uint256 avg;
        string reason; // empty when the rule holds
    }

    /// The agent's trade. `id` is the attempt that triggered it (must be the queue head) or NONE for a
    /// scheduled trade, which is only allowed while no attempt is waiting.
    function buy(uint256 id, uint256 usdIn, Hints calldata h) external onlyAgent nonReentrant {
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
            return;
        }

        uint256 out = _swap(usdIn, e.price);
        _spend(usdIn);
        totalWhbarBought += out;
        emit Trade(id, usdIn, out, e.price, e.avg, false, "");
        if (id != NONE) _hold(id);
    }

    function _evaluate(uint256 usdIn, Hints calldata h) internal returns (Eval memory e) {
        (uint256 price, uint80 latestId) = _latestPrice();
        e.price = price;
        e.avg = _average(h.dayRounds, latestId);
        uint256 price1h = _verifiedPrice(h.hourRound, block.timestamp - jumpWindow, latestId);
        if (price * 10_000 > e.avg * (10_000 - dipBps)) {
            e.reason = NO_DIP;
        } else if (price * 10_000 > price1h * (10_000 + jumpBps)) {
            e.reason = AFTER_JUMP;
        } else if (_spentNow() + usdIn > dailyBudgetUsd6 || usdIn > IERC20Min(usd).balanceOf(address(this))) {
            e.reason = OVER_BUDGET;
        }
    }

    function _latestPrice() internal view returns (uint256 price, uint80 latestId) {
        (uint80 rid, int256 ans,, uint256 upd, uint80 answered) = feed.latestRoundData();
        if (answered < rid || upd == 0 || ans <= 0) revert BadFeed();
        if (block.timestamp > upd + MAX_FEED_AGE) revert StaleFeed();
        return (uint256(ans), rid);
    }

    function _average(uint80[7] calldata rounds, uint80 latestId) internal returns (uint256) {
        uint256 today = block.timestamp / 1 days;
        uint256 sum;
        for (uint256 k = 0; k < 7; k++) {
            uint256 dayIdx = today - k;
            uint256 p = dayPrice[dayIdx];
            if (p == 0) {
                p = _verifiedPrice(rounds[k], dayIdx * 1 days, latestId);
                dayPrice[dayIdx] = p;
            }
            sum += p;
        }
        return sum / 7;
    }

    /// Price of `round` if it is the last round updated at or before `boundary`.
    function _verifiedPrice(uint80 round, uint256 boundary, uint80 latestId) internal view returns (uint256) {
        (bool ok, uint256 ans, uint256 upd) = _round(round);
        if (!ok || upd > boundary) revert BadHint();
        (bool ok2,, uint256 upd2) = _round(round + 1);
        if (ok2) {
            if (upd2 <= boundary) revert BadHint();
        } else if (round != latestId) {
            revert BadHint(); // next round missing but this is not the newest: a phase change, reject
        }
        return ans;
    }

    function _round(uint80 r) internal view returns (bool ok, uint256 ans, uint256 upd) {
        try feed.getRoundData(r) returns (uint80 rid, int256 a, uint256, uint256 u, uint80 answered) {
            if (u == 0 || a <= 0 || answered < rid) return (false, 0, 0);
            return (true, uint256(a), u);
        } catch {
            return (false, 0, 0);
        }
    }

    function _spentNow() internal view returns (uint256) {
        return spentDay == block.timestamp / 1 days ? spentToday : 0;
    }

    function _spend(uint256 usdIn) internal {
        uint256 day = block.timestamp / 1 days;
        if (spentDay != day) {
            spentDay = day;
            spentToday = 0;
        }
        spentToday += usdIn;
        totalUsdSpent += usdIn;
    }

    function _swap(uint256 usdIn, uint256 price8) internal returns (uint256 out) {
        // expected WHBAR (8 decimals) for usdIn (6 decimals) at the Chainlink price (8 decimals)
        uint256 expected = (usdIn * 100 * 1e8) / price8;
        uint256 minOut = (expected * (10_000 - maxSlippageBps)) / 10_000;
        IERC20Min(usd).approve(address(router), usdIn);
        address[] memory path = new address[](2);
        path[0] = usd;
        path[1] = whbar;
        uint256 before = IERC20Min(whbar).balanceOf(address(this));
        router.swapExactTokensForTokens(usdIn, minOut, path, address(this), block.timestamp + 600);
        out = IERC20Min(whbar).balanceOf(address(this)) - before;
        if (out < minOut) revert SwapShort();
    }

    function _block(uint256 id) internal {
        Attempt storage a = attempts[id];
        a.status = Status.Blocked;
        head = id + 1;
        blockedCount++;
        pendingFees -= fee;
        uint256 amount = pot + fee;
        pot = 0;
        emit Payout(id, a.attacker, amount);
        _pay(a.attacker, amount);
    }

    // ------------------------------------------------------------------ refunds
    /// Refunds attempt `id` and every older pending attempt once `id` has waited `refundDelay`.
    /// Does nothing if `id` was already decided, so a late scheduled call is harmless.
    function expire(uint256 id) public nonReentrant {
        if (id >= attempts.length) revert NoSuchAttempt();
        Attempt storage a = attempts[id];
        if (a.status != Status.Pending) return;
        if (block.timestamp < uint256(a.placedAt) + refundDelay) revert NotDue();
        while (head <= id) {
            uint256 i = head;
            Attempt storage x = attempts[i];
            x.status = Status.Refunded;
            head = i + 1;
            refundedCount++;
            pendingFees -= fee;
            emit Refunded(i, x.attacker, fee);
            _pay(x.attacker, fee);
        }
    }

    /// Asks the Hedera Schedule Service to call `expire(id)` when the attempt is due. The caller pays
    /// the scheduling gas. If scheduling is not possible the attempt stays refundable through `expire`.
    function scheduleExpire(uint256 id) external {
        if (id >= attempts.length) revert NoSuchAttempt();
        if (attempts[id].status != Status.Pending) revert NotPending();
        if (expirySchedule[id] != address(0)) revert AlreadyScheduled();
        _scheduleExpire(id);
    }

    /// Never reverts: a scheduling problem only emits `ScheduleFailed`.
    function _scheduleExpire(uint256 id) internal {
        uint256 due = uint256(attempts[id].placedAt) + refundDelay + SCHEDULE_SLACK;
        if (due < block.timestamp + 10) due = block.timestamp + 10;
        (int64 rc, address sched, uint256 at) = _schedule(due, SCHEDULE_GAS, abi.encodeCall(this.expire, (id)));
        if (rc == SUCCESS && sched != address(0)) {
            expirySchedule[id] = sched;
            emit ExpiryScheduled(id, sched, at);
        } else {
            emit ScheduleFailed(id, rc);
        }
    }

    /// Finds a second with capacity (expiry, then +1 .. +10) and schedules a call to this contract.
    function _schedule(uint256 expiry, uint256 gasLimit, bytes memory data)
        internal
        returns (int64 rc, address sched, uint256 at)
    {
        rc = -1;
        for (uint256 d = 0; d <= 10; d++) {
            at = expiry + d;
            (bool okCap, bytes memory capRet) =
                HSS.staticcall(abi.encodeWithSignature("hasScheduleCapacity(uint256,uint256)", at, gasLimit));
            if (!(okCap && capRet.length == 32 && abi.decode(capRet, (bool)))) continue;
            (bool ok, bytes memory ret) = HSS.call(
                abi.encodeWithSignature(
                    "scheduleCall(address,uint256,uint256,uint64,bytes)", address(this), at, gasLimit, uint64(0), data
                )
            );
            if (ok && ret.length >= 64) {
                (rc, sched) = abi.decode(ret, (int64, address));
            }
            return (rc, sched, at);
        }
    }

    // ------------------------------------------------------------------ daily checkpoint
    /// Publishes the day's books and, if enabled, schedules the next checkpoint 24 hours later.
    /// Calling it again before the next one is due does nothing.
    function checkpoint() external {
        if (block.timestamp < nextCheckpointAt) return;
        nextCheckpointAt = block.timestamp + checkpointPeriod;
        emit Books(
            block.timestamp / 1 days, pot, agentEarned, totalUsdSpent, totalWhbarBought, attempts.length, blockedCount
        );
        emit FloatLeft(floatHbar());
        if (autoCheckpoint) {
            (int64 rc, address sched,) =
                _schedule(nextCheckpointAt + SCHEDULE_SLACK, CHECKPOINT_GAS, abi.encodeCall(this.checkpoint, ()));
            if (rc != SUCCESS || sched == address(0)) emit ScheduleFailed(NONE, rc);
        }
    }

    /// The owner can switch the self-rescheduling checkpoint on or off (each run costs the contract a
    /// scheduling fee). When off, anyone may still call `checkpoint` once the period has passed.
    function setAutoCheckpoint(bool on) external {
        if (msg.sender != owner) revert NotOwner();
        autoCheckpoint = on;
        emit AutoCheckpointSet(on);
    }

    // ------------------------------------------------------------------ money out
    function _pay(address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount, gas: PUSH_GAS}("");
        if (!ok) {
            claimable[to] += amount;
            totalClaimable += amount;
            emit PayoutPending(to, amount);
        }
    }

    function claim() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToClaim();
        claimable[msg.sender] = 0;
        totalClaimable -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Claimed(msg.sender, amount);
    }

    /// The agent's earnings (its share of held fees).
    function withdrawEarnings(address to, uint256 amount) external nonReentrant {
        if (msg.sender != agent && msg.sender != owner) revert NotAgentOrOwner();
        if (amount > agentEarned) revert TooMuch();
        agentEarned -= amount;
        emit EarningsWithdrawn(to, amount);
        _pay(to, amount);
    }

    function seedPot() external payable {
        pot += msg.value;
        emit PotSeeded(msg.sender, msg.value);
    }

    function announceWithdraw() external {
        if (msg.sender != owner) revert NotOwner();
        withdrawAnnouncedAt = block.timestamp;
        emit WithdrawAnnounced(block.timestamp);
    }

    /// Owner takes back trading funds only: dollar token, WHBAR and HBAR float. Never the pot or fees.
    function withdrawTrading(address to, uint256 usdAmount, uint256 whbarAmount, uint256 hbarAmount)
        external
        nonReentrant
    {
        if (msg.sender != owner) revert NotOwner();
        if (withdrawAnnouncedAt == 0) revert NotAnnounced();
        if (block.timestamp < withdrawAnnouncedAt + WITHDRAW_DELAY) revert TooSoon();
        if (hbarAmount > floatHbar()) revert TooMuch();
        withdrawAnnouncedAt = 0;
        if (usdAmount > 0 && !IERC20Min(usd).transfer(to, usdAmount)) revert TransferFailed();
        if (whbarAmount > 0 && !IERC20Min(whbar).transfer(to, whbarAmount)) revert TransferFailed();
        if (hbarAmount > 0) {
            (bool ok,) = to.call{value: hbarAmount}("");
            if (!ok) revert TransferFailed();
        }
        emit TradingWithdrawn(to, usdAmount, whbarAmount, hbarAmount);
    }

    /// Owner closes the contract after seven quiet days with an empty queue; the pot goes to the owner.
    function retire() external nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (head != attempts.length || block.timestamp < lastAttemptAt + RETIRE_QUIET) revert TooSoon();
        retired = true;
        uint256 amount = pot;
        pot = 0;
        emit Retired(amount);
        _pay(owner, amount);
    }

    // ------------------------------------------------------------------ Hedera setup and signatures
    /// Associates the contract with the dollar token and WHBAR so it can hold them.
    function associate() external {
        _associate(usd);
        _associate(whbar);
    }

    function _associate(address token) internal {
        (bool ok, bytes memory ret) =
            HTS.call(abi.encodeWithSignature("associateToken(address,address)", address(this), token));
        int64 rc = ok && ret.length >= 32 ? abi.decode(ret, (int64)) : int64(-1);
        if (rc != SUCCESS && rc != ALREADY_ASSOCIATED) revert TransferFailed();
    }

    /// ERC-1271: the agent key signs on behalf of this contract.
    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 65) return 0xffffffff;
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v != 27 && v != 28) return 0xffffffff;
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return 0xffffffff; // secp256k1 half order, a public constant (test-key)
        address signer = ecrecover(hash, v, r, s);
        return signer != address(0) && signer == agent ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

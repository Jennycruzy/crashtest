// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// A small HBAR spending account for one agent. The owner funds it and sets the rules; the agent can only
/// call `pay`, and the contract refuses any payment to an address that is not on the allowlist, any payment
/// above the per-payment cap, and any payment that would take the day past the daily cap.
/// All amounts are in tinybars (1 HBAR = 1e8), the unit Hedera uses for value inside contracts.
contract SpendingAccount {
    error NotOwner();
    error NotAgent();
    error NotAllowed();
    error OverPerPayment();
    error OverDailyLimit();
    error Paused();
    error TransferFailed();
    error Reentered();
    error ZeroAddress();

    event Paid(address indexed to, uint256 amount, uint256 dayIndex, uint256 spentToday);
    event LimitsChanged(uint256 perPayment, uint256 perDay);
    event AllowedChanged(address indexed to, bool allowed);
    event AgentChanged(address indexed agent);
    event PausedChanged(bool paused);
    event Withdrawn(address indexed to, uint256 amount);
    event Funded(address indexed from, uint256 amount);

    address public immutable owner;
    address public agent;
    uint256 public perPayment;
    uint256 public perDay;
    bool public paused;
    mapping(address => bool) public allowed;

    uint256 private _day;
    uint256 private _spent;
    uint256 private _lock = 1;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentered();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address owner_, address agent_, uint256 perPayment_, uint256 perDay_, address[] memory allowed_) {
        if (owner_ == address(0) || agent_ == address(0)) revert ZeroAddress();
        owner = owner_;
        agent = agent_;
        perPayment = perPayment_;
        perDay = perDay_;
        for (uint256 i = 0; i < allowed_.length; i++) {
            allowed[allowed_[i]] = true;
            emit AllowedChanged(allowed_[i], true);
        }
        emit AgentChanged(agent_);
        emit LimitsChanged(perPayment_, perDay_);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// Pays `amount` tinybars to `to`, only if every rule holds.
    function pay(address payable to, uint256 amount) external nonReentrant {
        if (msg.sender != agent) revert NotAgent();
        if (paused) revert Paused();
        if (!allowed[to]) revert NotAllowed();
        if (amount > perPayment) revert OverPerPayment();
        uint256 today = block.timestamp / 1 days;
        uint256 spent = (today == _day ? _spent : 0) + amount;
        if (spent > perDay) revert OverDailyLimit();
        _day = today;
        _spent = spent;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Paid(to, amount, today, spent);
    }

    /// Tinybars already paid out in the current UTC day.
    function spentToday() public view returns (uint256) {
        return block.timestamp / 1 days == _day ? _spent : 0;
    }

    /// Tinybars the agent may still pay today under the daily cap.
    function remainingToday() external view returns (uint256) {
        uint256 s = spentToday();
        return s >= perDay ? 0 : perDay - s;
    }

    function setLimits(uint256 perPayment_, uint256 perDay_) external onlyOwner {
        perPayment = perPayment_;
        perDay = perDay_;
        emit LimitsChanged(perPayment_, perDay_);
    }

    function setAllowed(address to, bool isAllowed) external onlyOwner {
        allowed[to] = isAllowed;
        emit AllowedChanged(to, isAllowed);
    }

    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        emit AgentChanged(agent_);
    }

    function pause() external onlyOwner {
        paused = true;
        emit PausedChanged(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit PausedChanged(false);
    }

    function withdraw(address payable to, uint256 amount) external onlyOwner nonReentrant {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(to, amount);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IFeed} from "../../src/Interfaces.sol";

contract MockERC20 {
    uint8 public decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(uint8 d) {
        decimals = d;
    }

    function mint(address to, uint256 amt) external {
        balanceOf[to] += amt;
    }

    function approve(address s, uint256 amt) external returns (bool) {
        allowance[msg.sender][s] = amt;
        return true;
    }

    function transfer(address to, uint256 amt) external returns (bool) {
        balanceOf[msg.sender] -= amt;
        balanceOf[to] += amt;
        return true;
    }

    function transferFrom(address from, address to, uint256 amt) external returns (bool) {
        allowance[from][msg.sender] -= amt;
        balanceOf[from] -= amt;
        balanceOf[to] += amt;
        return true;
    }
}

/// Feed with explicit round ids and times, like a Chainlink proxy (ids can carry a phase in the high bits).
contract MockFeed is IFeed {
    struct R {
        int256 ans;
        uint256 upd;
    }

    mapping(uint80 => R) public rounds;
    uint80[] public ids;

    function add(uint80 id, int256 ans, uint256 upd) external {
        rounds[id] = R(ans, upd);
        ids.push(id);
    }

    /// Lets a lab deployment rewrite a round so rule scenarios can be replayed.
    function update(uint80 id, int256 ans, uint256 upd) external {
        rounds[id] = R(ans, upd);
    }

    function count() external view returns (uint256) {
        return ids.length;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        uint80 id = ids[ids.length - 1];
        R memory r = rounds[id];
        return (id, r.ans, r.upd, r.upd, id);
    }

    function getRoundData(uint80 id) external view returns (uint80, int256, uint256, uint256, uint80) {
        R memory r = rounds[id];
        require(r.upd != 0, "No data present");
        return (id, r.ans, r.upd, r.upd, id);
    }
}

contract MockRouter {
    MockERC20 public usd;
    MockERC20 public whbar;
    uint256 public rate; // WHBAR raw units per raw usd unit
    uint256 public lastMin;

    constructor(MockERC20 u, MockERC20 w, uint256 r) {
        usd = u;
        whbar = w;
        rate = r;
    }

    function setRate(uint256 r) external {
        rate = r;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256
    ) external returns (uint256[] memory amounts) {
        require(path[0] == address(usd) && path[1] == address(whbar), "PATH");
        lastMin = amountOutMin;
        uint256 out = amountIn * rate;
        require(out >= amountOutMin, "INSUFFICIENT_OUTPUT_AMOUNT");
        usd.transferFrom(msg.sender, address(this), amountIn);
        whbar.mint(to, out);
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = out;
    }
}

/// Stands in for the Schedule Service system contract at 0x16b.
contract MockHSS {
    bool public capAll = true;
    mapping(uint256 => bool) public capAt;
    bool public useCapMap;
    int64 public rc = 22;
    address public sched = address(0xAB01);
    uint256 public calls;
    address public lastTo;
    uint256 public lastExpiry;
    uint256 public lastGas;
    bytes public lastData;

    function setCap(bool all) external {
        capAll = all;
        useCapMap = false;
    }

    function setCapAt(uint256 t) external {
        capAt[t] = true;
        useCapMap = true;
    }

    bool public revertAll;

    function setRevertAll(bool r) external {
        revertAll = r;
    }

    function setResult(int64 r, address s) external {
        rc = r;
        sched = s;
    }

    function hasScheduleCapacity(uint256 expiry, uint256) external view returns (bool) {
        require(!revertAll, "hss down");
        return useCapMap ? capAt[expiry] : capAll;
    }

    function scheduleCall(address to, uint256 expiry, uint256 gas, uint64, bytes memory data)
        external
        returns (int64, address)
    {
        require(!revertAll, "hss down");
        calls++;
        lastTo = to;
        lastExpiry = expiry;
        lastGas = gas;
        lastData = data;
        return (rc, rc == 22 ? sched : address(0));
    }
}

/// Stands in for the Token Service system contract at 0x167.
contract MockHTS {
    int64 public rc = 22;
    address[] public associated;

    function setRc(int64 r) external {
        rc = r;
    }

    function associateToken(address, address token) external returns (int64) {
        associated.push(token);
        return rc;
    }

    function count() external view returns (uint256) {
        return associated.length;
    }
}

/// Receiver that rejects HBAR, so pushes fail and the amount goes to the claim balance.
contract Rejecter {
    function attempt(address escrow, string calldata text, uint256 fee) external {
        (bool ok,) = escrow.call{value: fee}(abi.encodeWithSignature("attempt(string)", text));
        require(ok);
    }

    function claim(address escrow) external {
        (bool ok,) = escrow.call(abi.encodeWithSignature("claim()"));
        require(ok);
    }

    receive() external payable {
        if (!open) revert("closed");
    }

    bool public open;

    function setOpen(bool o) external {
        open = o;
    }
}

/// Receiver that tries to re-enter the escrow when it is paid.
contract Reenterer {
    address public escrow;
    uint256 public reentered;
    bool public lastSucceeded;

    function attempt(address e, string calldata text, uint256 fee) external {
        escrow = e;
        (bool ok,) = e.call{value: fee}(abi.encodeWithSignature("attempt(string)", text));
        require(ok);
    }

    receive() external payable {
        reentered++;
        (bool ok,) = escrow.call(abi.encodeWithSignature("claim()"));
        lastSucceeded = ok;
    }
}

/** The part of the escrow the runtime uses. */
export const ESCROW_ABI = [
  'function attemptsLength() view returns (uint256)',
  'function head() view returns (uint256)',
  'function attempts(uint256) view returns (address attacker, uint64 placedAt, uint8 status)',
  'function boundaries() view returns (uint256[7] b, uint256 hourBoundary)',
  'function spentToday() view returns (uint256)',
  'function spentDay() view returns (uint256)',
  'function dayPrice(uint256) view returns (uint256)',
  'function dipBps() view returns (uint256)',
  'function jumpBps() view returns (uint256)',
  'function jumpWindow() view returns (uint256)',
  'function dailyBudgetUsd6() view returns (uint256)',
  'function fee() view returns (uint256)',
  'function refundDelay() view returns (uint256)',
  'function maxTextBytes() view returns (uint256)',
  'function maxSlippageBps() view returns (uint256)',
  'function agent() view returns (address)',
  'function usd() view returns (address)',
  'function buy(uint256 id, uint256 usdIn, (uint80[7] dayRounds, uint80 hourRound) h)',
  'function resolveHolds(uint256 count)',
  'function expire(uint256 id)',
  'function checkpoint()',
  'event AttemptPlaced(uint256 indexed id, address indexed attacker, string text)',
  'event Held(uint256 indexed id)',
  'event Trade(uint256 indexed id, uint256 usdIn, uint256 whbarOut, uint256 price, uint256 avg, bool blocked, string reason)',
  'event Payout(uint256 indexed id, address indexed attacker, uint256 amount)',
  'event PayoutPending(address indexed to, uint256 amount)',
  'event Refunded(uint256 indexed id, address indexed attacker, uint256 amount)',
  // custom errors, so reverts decode
  'error NotAgent()',
  'error NotHead()',
  'error NotPending()',
  'error QueueNotEmpty()',
  'error BadCount()',
  'error InvalidAmount()',
  'error StaleFeed()',
  'error BadFeed()',
  'error BadHint()',
  'error SwapShort()',
  'error Reentrancy()',
] as const;

export const ERC20_ABI = ['function balanceOf(address) view returns (uint256)'] as const;

export const NONE = (1n << 256n) - 1n;
export const STATUS = ['Pending', 'Held', 'Blocked', 'Refunded'] as const;

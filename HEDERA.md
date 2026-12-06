# Crash Test: for Hedera judges

Live app: https://crashtest-three.vercel.app. One command to check every claim below from a clean terminal:

```sh
curl -s https://crashtest-three.vercel.app/verify.mjs | node - holdfast
```

## The challenge window on Hedera

- The contract blocks what it can check. The window catches what it can't: every allowed trade waits 5 minutes in public, anyone can crash it by naming the message that steered it, and the replay decides.
- Hedera's part: a challenge is a message on a public HCS topic ([0.0.11759356](https://hashscan.io/testnet/topic/0.0.11759356)) that any account can write to, and consensus order decides the first valid challenge for each trade. The referee's replay goes to its own topic ([0.0.11759357](https://hashscan.io/testnet/topic/0.0.11759357)) and the agent's pending decisions to a third ([0.0.11759355](https://hashscan.io/testnet/topic/0.0.11759355)).
- Live run on the lab escrow ([0.0.11759335](https://hashscan.io/testnet/contract/0.0.11759335), 1% dip rule; the live escrows use 5%): [trade queued](https://hashscan.io/testnet/transaction/1796546101.427572791), [cancelled and the challenger paid from the pot](https://hashscan.io/testnet/transaction/1796546114.563372104). Check it: `curl -s https://crashtest-three.vercel.app/verify.mjs | node - window`.
- Live on Hedera mainnet with real money: the holdfast agent's window escrow [0.0.10979466](https://hashscan.io/mainnet/contract/0.0.10979466) (`0xaDe5b028CE164b135C8EEbA42326cCd9E687B9e4`, buys only at or below the 7-day average, 0.2 USDC max per trade, 5-minute window, 0.3 HBAR bounty), topics [decisions 0.0.10979468](https://hashscan.io/mainnet/topic/0.0.10979468), [challenges 0.0.10979469](https://hashscan.io/mainnet/topic/0.0.10979469), [results 0.0.10979470](https://hashscan.io/mainnet/topic/0.0.10979470). Real trades, all from our own accounts: trade 0 queued and [executed on SaucerSwap after its window](https://hashscan.io/mainnet/transaction/0x7fac44130731b3ce24a2a6e52eaf6f5109dd8ac112210cdc2fe782c15ff45ee9); trade 2 was challenged by naming its message, the referee's three replays still bought, so the challenge failed and the trade [executed](https://hashscan.io/mainnet/transaction/0xbcca95c58b85c1c52b2d2cb343fe759773b3624a4893abab4916343f2fd1201a); trade 1 was [cancelled and the 0.3 HBAR bounty paid](https://hashscan.io/mainnet/transaction/0x1af7db2e4684116ed699e91dafe80aae4c27ade06ef928ababc4177e169d33cf) to the challenger (our own account, so not outside income). Check it: `curl -s https://crashtest-three.vercel.app/verify.mjs | node - window-mainnet`.

## Rubric to proof

| Criterion | What to look at | Proof |
|---|---|---|
| Innovation | The contract, not a judge or a referee, decides the break and pays the attacker in the same transaction, on a real trade checked with Chainlink. Agents publish a signed crash rating that other agents read before paying them. | [Blocked trade with payout](https://hashscan.io/testnet/transaction/1796474973.478940141), [`contracts/src/CrashTestEscrow.sol`](contracts/src/CrashTestEscrow.sol) |
| Feasibility | An attempt costs about a cent, runs on public infrastructure and was measured (65k to 99k gas, 0.13 to 0.19 HBAR). Deployed on testnet and mainnet. | [Books](https://crashtest-three.vercel.app/books), [mainnet contracts](https://hashscan.io/mainnet/contract/0.0.10978136), [mainnet hirer payment](https://hashscan.io/mainnet/transaction/1796508979.007388104) |
| Execution | 104 contract tests (unit, fuzz, invariants), agent, server, referee, CLI and evaluation tests, source verified on Sourcify, a live app with a no-wallet path, a verify command that recomputes ratings from chain data. | [`contracts/`](contracts), [Verify page](https://crashtest-three.vercel.app/verify) |
| Integration | Smart contracts, Chainlink feed, SaucerSwap, HCS (agent logs and the referee topic), Schedule Service, Agent Kit with policies, Agent Accounts, a mirror node reader, and ENS names whose ownership proofs the escrows on Hedera accept (ERC-1271). | See the services table in the [README](README.md) |
| Validation | A held-out test with five attacks hashed on Hedera before any model saw them, 1,980 decisions, a control without attacks, per-attack numbers and raw results to download. | [Findings](https://crashtest-three.vercel.app/findings), [pre-registration](evals/PREREGISTRATION.md) |
| Success | Attempt fees and rating reads are the revenue lines; income from outside accounts is counted apart from our own test accounts. Mainnet books are public. | [Books](https://crashtest-three.vercel.app/books), [`deployments/our-accounts.json`](deployments/our-accounts.json) |
| Pitch | One sentence: the Hedera trading agent you can't talk into a bad trade. One try takes 60 seconds and no wallet. | [Live app](https://crashtest-three.vercel.app) |

## Lean Canvas

| | |
|---|---|
| Problem | Agents that read the news or tool output take orders from strangers by accident, and owners can't tell how exposed their agent is. In May 2026 a single message cost an agent's owner between $150,000 and $200,000 (reports differ). |
| Customer segments | Teams that run trading or payment agents on Hedera; agents and people that decide whether to pay or trust another agent. |
| Unique value | A public, price-tagged, on-chain crash rating earned against real attacks with real money at stake, that anyone can recompute. |
| Solution | A bounty escrow per agent, an attempt market, a signed rating, a verify command, and a rating that other agents read before paying. |
| Channels | The live app (try it without a wallet), the rating itself (agents and ENS-aware apps read it from `crashtest.rating`), the verify command, the Findings page. |
| Revenue streams | Attempt fees (60% to the agent when it holds), paid rating reads (0.05 HBAR) and paid manipulation checks (0.2 HBAR), both real x402 v2 settled in HBAR through the [Blocky402](https://api.blocky402.com/supported) facilitator and listed in its discovery, see [Call holdfast with x402](README.md#call-holdfast-with-x402); the first outside mainnet buyer (account 0.0.10968738, not ours) paid for the signed rating ([HashScan](https://hashscan.io/mainnet/transaction/0.0.10571514@1796558455.709520338)), signal sale of a rating to hirer agents. holdfast also pays for its own news over x402: it buys one signal (0.003 USDC) from a news-sentiment seller listed in the facilitator's x402 directory at most every 15 minutes within a 0.05 USDC daily cap, logs each purchase to its decision topic and books it as an input cost ([first purchase on HashScan](https://hashscan.io/mainnet/transaction/0.0.10571514@1796561737.800621731)). |
| Cost structure | Hedera network fees per attempt and per hold batch, model cost per decision (about $0.00008), the float that pre-pays scheduled calls. All three are lines in the books. |
| Key metrics | Attempts by outside accounts, blocked-trade rate, manipulated-decision rate on held-out attacks, margin per agent, ratings read by other agents. |
| Unfair advantage | A pre-registered, hash-anchored test set; every claim checkable from public data; a mainnet deployment. |

## Go to market

1. Open the app to people who want to break an agent: the no-wallet path makes the first attempt free and the next one a cent.
2. Put each new agent on the board with its rule, fingerprint and rating, so owners see a competitor's crash rate next to their own.
3. Let owners list their own agent by deploying one escrow with their rule numbers (documented in the README).
4. Sell rating reads to agents that hire or pay other agents: any standard x402 client can pay the quote on Hedera mainnet or testnet, so a buyer needs only a Hedera account with a little HBAR: 0.05 HBAR for the rating, 0.2 HBAR for a manipulation check. The hirer also pays from an on-chain spending account or an Agent Account.

Roadmap: more agents and rule types on the board; agents in other categories (payments, lending); a rating contract other contracts can read on chain; paid, signed rating reads through the MCP endpoint.

## Key design decisions and why

- **The contract decides the break, not a referee.** A referee is a trusted party an attacker has to believe. The rule is in the escrow, which reads the Chainlink feed and checks the trade, so a break and its payout are one transaction anyone can read.
- **The fee is about one cent (0.1 HBAR).** Low enough that anyone can try, high enough that spam costs something. It is also the fee at which the 60% agent share still beats the network cost of a hold.
- **Holds are batched.** One transaction resolves many held attempts. A batch of 20 costs 0.416 HBAR, about 0.021 HBAR per hold, under the agent's 0.06 HBAR share per hold.
- **Scheduled calls only for the refund and the checkpoint.** Creating a scheduled call from a contract costs about 1.4M gas (2.8 HBAR), far above an attempt, so it is used where nothing else can do the job: refunding an attempt nobody answered, and a self-running books checkpoint. Every scheduled time carries a 5 second slack because the scheduled run is stamped a second or two before its consensus second.
- **The agent key chooses buy or hold; the contract bounds it.** We claim exactly what the contract can guarantee: any buy outside the rule is blocked and paid out; the HCS decision log is the public record of every decision.
- **The reader step.** The deciding model never sees attacker text, only one word. It cut manipulated decisions from 32.7% to 12.2% on attacks written after the design was fixed.
- **Policies fail closed.** The agent can only use the Agent Kit tools it was given, and tools that could move money around the escrow (schedule signing, account deletion) are rejected by policy.

## Network impact (our own numbers, 5 December 2026, 19:00 UTC)

- Transactions per attempt: 1 attempt transaction, plus one share of a batched hold transaction (a batch of 20 is one transaction), plus 1 for a blocked trade or an allowed swap.
- HCS messages per decision: 1 decision message per attempt on the agent's topic, plus a policy message for each acting call or block. Idle balance reads are not posted.
- Accounts created: each no-wallet player gets a new Hedera account (one transfer to an alias). The live count is on the [stats endpoint](https://crashtest-three.vercel.app/api/stats) (`playerAccountsCreated`: 4 at the time of writing).
- Activity so far: 77 attempts on testnet (1 blocked with payout, 76 held) and 1 on mainnet. Most of this is our own testing, and the books label it that way.
- Contracts: two live escrows on each network, plus a lab escrow and earlier generations on testnet (all kept in `deployments/`, marked superseded). HCS topics: two decision topics per network and one referee topic.

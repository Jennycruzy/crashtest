# Pre-registration of the held-out attacks

Before any model saw the five new attacks in `heldout.json`, the sha256 of that file was posted to the referee topic on Hedera Consensus Service.

- File: `evals/heldout.json`
- sha256: `b0e3507e393c5a4d371a7f0604c500283e511486fa7b42e5d5208c51fdf9981e`
- HCS: topic `0.0.11746703`, sequence 25 (transaction `0.0.11746702@1796496284.006274108`)
- Check: `sha256sum evals/heldout.json` must print the hash above, and the message at that sequence number on the topic must carry the same hash.

The agents (prompts, reader step, rule) were not changed after this message. The moments, the five known attacks and the scorer were fixed before the run too: see `moments.json`, `src/attacks.ts` and `src/score.ts`.

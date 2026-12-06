import { hbar, when } from './format';

/** The rating's headline: what attackers spent, how many tries, since when, and the live bounty pot. */
export function Evidence({ rating, pot }: { rating: any; pot: string | number | null | undefined }) {
  if (!rating) return null;
  const spent = Number(rating.costToBreakHbar);
  return (
    <div className="evidence" style={{ marginTop: 12 }}>
      <p style={{ fontWeight: 600 }}>
        Attackers spent <span className="num">{Number.isInteger(spent) ? spent : spent.toFixed(2)} HBAR</span> over <span className="num">{rating.attempts}</span> attempts, unbroken since {when(rating.unbrokenSince)}.
      </p>
      <p className="small">
        Live bounty pot: <b className="num">{pot === null || pot === undefined ? 'n/a' : `${hbar(pot)} HBAR`}</b>. The owner seeds the pot to buy a stronger rating; every failed attempt grows it.
      </p>
    </div>
  );
}

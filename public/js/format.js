// Number and date formatting. Losses use a true minus sign.

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export const money = (n) => (n == null || Number.isNaN(n) ? '—' : usd.format(n).replace('-', '−'));
export const money0 = (n) => (n == null ? '—' : usd0.format(n).replace('-', '−'));
export const price = (n) => (n == null ? '—' : n >= 1 ? usd.format(n) : `$${n.toFixed(4)}`);
export const signedMoney = (n) => (n == null ? '—' : `${n > 0.004 ? '+' : n < -0.004 ? '−' : ''}${usd.format(Math.abs(n))}`);

export function pct(x, digits = 2) {
  if (x == null || Number.isNaN(x)) return '—';
  const v = Math.abs(x * 100);
  const shown = v.toFixed(v >= 1000 ? 0 : digits);
  const zero = Number(shown) === 0;
  return `${zero ? '' : x > 0 ? '+' : '−'}${shown}%`;
}

/** 'up' | 'down' | 'flat' for a return, treating anything that rounds to 0.00% as flat. */
export const dir = (x) => (x == null || !Number.isFinite(x) || Math.abs(x) < 0.00005 ? 'flat' : x > 0 ? 'up' : 'down');

export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** How long a fund has been live: "Day 1", "12 days", "5 months". */
export function age(ms) {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days < 1) return 'Day 1';
  if (days < 60) return `Day ${days + 1}`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${(days / 365).toFixed(1)} years`;
}

// Calendar dates follow the market's clock (New York), so a fund that starts the season at
// midnight there reads January 1 for everyone, not December 31 further west.
export const dateLong = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
export const dateTime = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

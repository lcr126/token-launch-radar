// fetch-snapshot.mjs — one-off data fetch (NOT run by main.ts).
// Fetches the live DefiLlama protocols list and writes it in the sealed
// snapshot shape the bounty describes:
//   { as_of, source, floor_usd, protocols[], watchlist[] }
// protocols: every protocol at or above $5,000,000 TVL, ten fields each,
// sorted by slug. gecko_id / symbol "-" placeholders become null.
// watchlist: the house rule — TVL >= floor_usd, no token recorded,
// no parent protocol, category not Bridge / Canonical Bridge /
// Liquid Staking / Liquid Restaking / Restaked BTC / CEX, name without a
// version marker or a whole word wrapped/staked/staking, and not starting
// with an exchange name.
// main.ts never fetches: in the grader it reads /input/snapshot.json, and
// locally it reads data/defillama-protocols-snapshot.json.
import { writeFileSync } from "node:fs";

const ENDPOINT = "https://api.llama.fi/protocols";
const FLOOR_USD = 50_000_000;
const MIN_TVL_USD = 5_000_000;
const EXCLUDED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);
const EXCHANGE_PREFIXES = [
  "Binance",
  "Coinbase",
  "Bybit",
  "Kraken",
  "Bitget",
  "OKX",
  "Bitfinex",
  "Gemini",
];
const VERSION_MARKER = / (V\d+|v\d+|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

function hasToken(p) {
  const g = p.gecko_id;
  const s = p.symbol;
  const gecko = g !== null && g !== undefined && g !== "-";
  const symbol = s !== null && s !== undefined && s !== "-";
  return gecko || symbol;
}

function isWatchlist(p) {
  if ((p.tvl || 0) < FLOOR_USD) return false;
  if (hasToken(p)) return false;
  if (p.parentProtocol) return false;
  if (EXCLUDED_CATEGORIES.has(p.category || "")) return false;
  const name = p.name || "";
  if (VERSION_MARKER.test(name)) return false;
  if (WRAPPED_WORD.test(name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => name.startsWith(x))) return false;
  return true;
}

const fetchedAt = new Date();
const res = await fetch(ENDPOINT, {
  headers: { accept: "application/json", "user-agent": "token-launch-radar/1.0" },
});
if (!res.ok) throw new Error(`DefiLlama fetch failed: ${res.status}`);
const all = await res.json();

const protocols = all
  .filter((p) => (p.tvl || 0) >= MIN_TVL_USD)
  .map((p) => {
    const token = hasToken(p);
    return {
      slug: p.slug,
      name: p.name,
      category: p.category ?? null,
      chains: Array.isArray(p.chains) ? p.chains : [],
      tvl_usd: Math.trunc(p.tvl || 0),
      change_7d:
        typeof p.change_7d === "number" ? Math.round(p.change_7d * 100) / 100 : null,
      mcap_usd: token && p.mcap ? Math.trunc(p.mcap) : null,
      listed_at: p.listedAt
        ? new Date(p.listedAt * 1000).toISOString().slice(0, 10)
        : null,
      gecko_id: token && p.gecko_id && p.gecko_id !== "-" ? p.gecko_id : null,
      symbol: token && p.symbol && p.symbol !== "-" ? p.symbol : null,
    };
  })
  .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

const watchlist = all
  .filter(isWatchlist)
  .map((p) => p.slug)
  .sort();

const snapshot = {
  as_of: fetchedAt.toISOString().slice(0, 10),
  source: `${ENDPOINT} fetched ${fetchedAt.toISOString()}`,
  floor_usd: FLOOR_USD,
  protocols,
  watchlist,
  // Extra annotation beyond the sealed snapshot's ten fields: parent
  // protocol slug per protocol (or null). main.ts uses it when present to
  // apply the house "no parent protocol" rule exactly; the sealed snapshot
  // does not carry it, so main.ts falls back to the watchlist +
  // below-floor rule there.
  parent_protocol: Object.fromEntries(
    all.map((p) => [
      p.slug,
      p.parentProtocol ? String(p.parentProtocol).split("#").pop() : null,
    ])
  ),
};

const out = process.argv[2] || "data/defillama-protocols-snapshot.json";
writeFileSync(out, JSON.stringify(snapshot, null, 1) + "\n");
console.log(
  `wrote ${out}: ${protocols.length} protocols >= $5M TVL, watchlist ${watchlist.length}, as_of ${snapshot.as_of}`
);

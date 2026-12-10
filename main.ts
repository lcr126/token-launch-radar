// main.ts — Token Launch Radar for make.fun bounty token-radar-01.
//
// Reads a sealed snapshot of every protocol DefiLlama tracks, works out
// which ones still record no token and are not a wrapped / staked product
// of one that trades, ranks them by implied launch value, and writes
// board.json + data.js + dashboard/ + dossier.json.
//
// Inputs:  /input/snapshot.json in the grader sandbox (or
//          $MAKEFUN_INPUT_DIR/snapshot.json), otherwise
//          data/defillama-protocols-snapshot.json in this repository.
// Outputs: $MAKEFUN_OUTPUT_DIR, or /output when the input came from
//          /input, otherwise this repository root.
// Runs with no network and no dependencies: `node main.ts` (Node 22.18+).
//
// Methodology (all figures come from the snapshot itself, no hardcoded
// names): a pre-token protocol's implied value is its TVL times a
// multiple, where the multiple is the median market-cap/TVL of tokenized
// protocols in the same category (falling back to a sector group, then to
// all tokenized protocols), adjusted for 7-day TVL growth, for how long
// the protocol has run with no token, and for chain diversity. The board
// covers every slug on the snapshot's watchlist, plus the early ones
// below the watchlist floor. Implied values are this entry's own claim,
// never a prediction that a token will be issued or when.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDossier,
  validateBoard,
  type BoardRow,
  type Comparable,
  type Snapshot,
  type SnapshotProtocol,
} from "./vendor/makefun-board.ts";

const ROOT = dirname(fileURLToPath(import.meta.url));
const COMPETITION = "token-radar-01";
const WALLET = "34912DeFRNdie3yR7i8idA9XrPoSsawcF182LxEXsZyH";
const IMPLIED_CAP_USD = 15_000_000_000;
const IMPLIED_FLOOR_USD = 1_000_000;

const EXCLUDED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);
const STAKING_CATEGORIES = new Set([
  "Liquid Staking",
  "Liquid Restaking",
  "Restaking",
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

// Sector groups used when a category has too few tokenized comparables.
const SECTORS: Record<string, string[]> = {
  credit: ["Lending", "CDP", "Collateral Markets", "Collateral Management", "Leveraged Farming"],
  trading: ["Dexs", "Derivatives", "Basis Trading", "Prediction Market", "DEX Aggregator", "Options", "Perps"],
  yield: ["Yield", "Yield Aggregator", "Farm"],
  allocators: ["RWA", "Onchain Capital Allocator", "Risk Curators", "Indexes", "Token Locker", "Vaults"],
  bridges: ["Bridge", "Canonical Bridge", "Cross Chain Bridge", "Cross Chain"],
  staking: ["Liquid Staking", "Liquid Restaking", "Restaking", "Staking Pool"],
  payments: ["Payments", "Privacy", "Chain", "Stablecoin Issuer", "Reserve Currency", "DOR"],
  infra: ["Oracle", "NFT Marketplace", "Launchpad", "Gaming", "AI Agents", "Decentralized AI", "Social", "Gaming"],
};

const GAS_USD: Record<string, number> = {
  Ethereum: 8,
  Solana: 0.05,
  Base: 0.15,
  Arbitrum: 0.3,
  Optimism: 0.2,
  "BNB Chain": 0.3,
  Binance: 0.3,
  Polygon: 0.05,
  Avalanche: 0.5,
  Sui: 0.05,
  Aptos: 0.05,
  Tron: 1,
  Ton: 0.1,
  TON: 0.1,
  Starknet: 0.5,
  zkSync: 0.3,
  "zkSync Era": 0.3,
  Linea: 0.2,
  Scroll: 0.2,
  Mantle: 0.1,
  Berachain: 0.2,
  Sonic: 0.1,
  Hyperliquid: 0.2,
};

function sectorOf(category: string | null): string | null {
  if (!category) return null;
  for (const [sector, cats] of Object.entries(SECTORS)) {
    if (cats.includes(category)) return sector;
  }
  return null;
}

function hasToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

function nameIsClean(p: SnapshotProtocol): boolean {
  const name = p.name || "";
  if (VERSION_MARKER.test(name)) return false;
  if (WRAPPED_WORD.test(name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => name.startsWith(x))) return false;
  return true;
}

function parentOf(
  p: SnapshotProtocol,
  snapshot: Snapshot
): string | null | undefined {
  const extra = (snapshot as unknown as { parent_protocol?: Record<string, string | null> })
    .parent_protocol;
  if (!extra) return undefined; // sealed snapshots carry no parent data
  return extra[p.slug] ?? null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function fmtUsd(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${Math.round(v)}`;
}

function yearsSince(listedAt: string | null, asOf: string): number | null {
  if (!listedAt) return null;
  const ms = Date.parse(asOf + "T00:00:00.000Z") - Date.parse(listedAt + "T00:00:00.000Z");
  if (Number.isNaN(ms) || ms < 0) return null;
  return ms / (365.25 * 24 * 3600 * 1000);
}

// --- farm plans -------------------------------------------------------

const CORE_ACTION: Record<string, string> = {
  Lending: "supply stablecoins and borrow a small amount against them",
  Dexs: "swap a modest amount and add liquidity to the busiest pool",
  Yield: "deposit into the highest-yield vault and leave it compounding",
  RWA: "mint or hold a position in the tokenized asset and keep it through a full cycle",
  CDP: "open a collateralized debt position with a conservative collateral ratio",
  Derivatives: "open small, hedged perpetual positions and close them within the week",
  "Yield Aggregator": "deposit into the auto-compounding vault and top it up weekly",
  Farm: "stake LP tokens in the farm and harvest rewards weekly",
  "Onchain Capital Allocator": "allocate capital to a vault and keep the allocation live",
  "Risk Curators": "allocate to a curated vault and keep the allocation live",
  "Liquid Staking": "stake the native asset through the protocol and hold the receipt token",
  "Liquid Restaking": "restake the receipt token and hold the position",
  Restaking: "restake the native asset and hold the position",
  Payments: "route a weekly payment through the protocol",
  "Prediction Market": "place small, regular trades on markets you follow",
};

function coreActionFor(p: SnapshotProtocol): string {
  return CORE_ACTION[p.category ?? ""] ?? "use the protocol's core product with real funds";
}

function gasFor(chain: string): number {
  return GAS_USD[chain] ?? 1;
}

function farmSteps(p: SnapshotProtocol): string[] {
  const chain = p.chains[0] ?? "Ethereum";
  const chain2 = p.chains[1] ?? null;
  const gas = gasFor(chain);
  const tvlM = p.tvl_usd / 1e6;
  const size = tvlM >= 500 ? 500 : tvlM >= 100 ? 250 : tvlM >= 20 ? 100 : 50;
  const weekly = Math.max(2, Math.round(gas * 4 * 10) / 10);
  const action = coreActionFor(p);
  const steps: string[] = [
    `Set up a fresh wallet just for farming ${p.name}, fund it with about $${size} in a stablecoin on ${chain} (around $${gas} in gas per transaction there), and connect it to the protocol's app. Keep your long-term funds in a separate wallet.`,
    `Do the core action: ${action} with about $${size}, sized so one transaction costs roughly $${gas} on ${chain}. Leave the position open afterwards, because snapshots reward time in the protocol, not one-off deposits.`,
    `Repeat the core action once a week for 8 to 12 weeks, keeping at least $${size} in the position and using two or three of the protocol's features. Budget about $${weekly} a week in gas plus normal price moves on your position.`,
  ];
  if (chain2) {
    steps.push(
      `Use the protocol on a second chain it supports, ${chain2}, at least twice during the farming window, so your address is counted as an active cross-chain user instead of a single-chain deposit.`
    );
  } else {
    steps.push(
      `Complete any points, quests or profile page the protocol shows, and keep the position above $${size} through each weekly snapshot, so your address is counted as an active user rather than a passive deposit.`
    );
  }
  steps.push(
    `Risks: smart-contract risk on ${chain}, the protocol may never issue a token, and a points program can change its rules without notice. Do not borrow more than 30 percent of your collateral, never use leverage to chase a multiplier, and exit if TVL falls 30 percent in a week or deposits are paused.`
  );
  return steps.map((s) => s.trim());
}

function farmPlan(p: SnapshotProtocol): BoardRow["farmPlan"] {
  const chain = p.chains[0] ?? "Ethereum";
  const gas = gasFor(chain);
  const tvlM = p.tvl_usd / 1e6;
  const size = tvlM >= 500 ? 500 : tvlM >= 100 ? 250 : tvlM >= 20 ? 100 : 50;
  return {
    steps: farmSteps(p),
    cadence: "Weekly, for 8 to 12 weeks",
    estimatedCostUsd: `$${size} working capital, plus about $${Math.max(2, Math.round(gas * 4 * 10) / 10)} a week in gas on ${chain}`,
    estimatedTimeWeeks: "8–12",
    risks: [
      "Smart-contract risk: funds are locked in unaudited or partially audited contracts.",
      "No token may ever be issued, and a points program can change its rules without notice.",
      "Price risk on the position itself, and exit liquidity can thin out if TVL drops fast.",
    ],
  };
}

// --- value model ------------------------------------------------------

interface Multiple {
  value: number;
  source: string;
  count: number;
}

function buildMultiples(tokenized: SnapshotProtocol[]): {
  byCategory: Map<string, Multiple>;
  bySector: Map<string, Multiple>;
  global: Multiple;
} {
  const ratio = (p: SnapshotProtocol) => {
    const r = (p.mcap_usd ?? 0) / Math.max(1, p.tvl_usd);
    return clamp(r, 0.005, 10);
  };
  const byCategory = new Map<string, Multiple>();
  const bySector = new Map<string, Multiple>();
  const cats = new Map<string, number[]>();
  const sects = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of tokenized) {
    const r = ratio(p);
    all.push(r);
    const cat = p.category ?? "Unknown";
    if (!cats.has(cat)) cats.set(cat, []);
    cats.get(cat)!.push(r);
    const s = sectorOf(p.category);
    if (s) {
      if (!sects.has(s)) sects.set(s, []);
      sects.get(s)!.push(r);
    }
  }
  for (const [cat, rs] of cats) {
    // A category multiple needs at least 5 priced peers; with fewer, one
    // outlier fund dominates the median (e.g. capital allocators at 0.03x),
    // so those categories fall back to their sector median instead.
    if (rs.length >= 5) byCategory.set(cat, { value: median(rs), source: `category:${cat}`, count: rs.length });
  }
  for (const [s, rs] of sects) {
    if (rs.length >= 3) bySector.set(s, { value: median(rs), source: `sector:${s}`, count: rs.length });
  }
  return { byCategory, bySector, global: { value: median(all), source: "global", count: all.length } };
}

function multipleFor(
  p: SnapshotProtocol,
  multiples: ReturnType<typeof buildMultiples>
): Multiple {
  const cat = p.category ?? "";
  if (cat && multiples.byCategory.has(cat)) return multiples.byCategory.get(cat)!;
  const s = sectorOf(p.category);
  if (s && multiples.bySector.has(s)) return multiples.bySector.get(s)!;
  return multiples.global;
}

function nearestComparables(
  p: SnapshotProtocol,
  tokenized: SnapshotProtocol[],
  n: number
): Comparable[] {
  const sameCat = tokenized.filter((t) => (t.category ?? "") === (p.category ?? ""));
  const pool = sameCat.length >= n ? sameCat : tokenized;
  const logTvl = Math.log(Math.max(1, p.tvl_usd));
  return [...pool]
    .sort(
      (a, b) =>
        Math.abs(Math.log(Math.max(1, a.tvl_usd)) - logTvl) -
        Math.abs(Math.log(Math.max(1, b.tvl_usd)) - logTvl)
    )
    .slice(0, n)
    .map((t) => ({
      slug: t.slug,
      name: t.name,
      tvlUsd: t.tvl_usd,
      mcapUsd: t.mcap_usd ?? 0,
      ratio: Math.round(((t.mcap_usd ?? 0) / Math.max(1, t.tvl_usd)) * 1000) / 1000,
    }));
}

// --- board selection --------------------------------------------------
// Tier A: pre-token, clean name, category the house does not exclude.
// When the snapshot carries parent data, a protocol with a parent is out
// (it is a product of another protocol). When it does not (the sealed
// snapshot), the watchlist itself is the authority for the big names and
// only below-floor protocols extend it, so a large child vault cannot
// take the top of the board on its parent's TVL.
// Tier S: standalone liquid-staking / restaking protocols with a clean
// name. The house leaves the whole staking category off its watchlist,
// but a standalone staking protocol with no parent and no token recorded
// is a genuine launch candidate, so it is included as extended coverage.
function selectBoard(snapshot: Snapshot): { rows: SnapshotProtocol[]; watchlist: string[] } {
  const hasParentData =
    (snapshot as unknown as { parent_protocol?: unknown }).parent_protocol !== undefined;
  const watchlist = new Set<string>(snapshot.watchlist || []);
  // Recompute the house rule only when parent data is available; without
  // it the sealed snapshot's own watchlist is the authority, and
  // recomputing would let a large child vault back onto the board.
  if (hasParentData) {
    for (const p of snapshot.protocols) {
      if (p.tvl_usd < snapshot.floor_usd) continue;
      if (hasToken(p)) continue;
      if (EXCLUDED_CATEGORIES.has(p.category ?? "")) continue;
      if (!nameIsClean(p)) continue;
      if (parentOf(p, snapshot)) continue;
      watchlist.add(p.slug);
    }
  }

  const picked = new Map<string, { p: SnapshotProtocol; tier: string }>();
  for (const p of snapshot.protocols) {
    if (hasToken(p)) continue;
    if (!nameIsClean(p)) continue;
    const parent = parentOf(p, snapshot);
    if (parent) continue; // a product of another protocol, whatever its size
    const inWatchlist = watchlist.has(p.slug);
    const belowFloor = p.tvl_usd < snapshot.floor_usd;
    if (!hasParentData && !inWatchlist && !belowFloor) continue;
    if (EXCLUDED_CATEGORIES.has(p.category ?? "")) {
      if (STAKING_CATEGORIES.has(p.category ?? "")) {
        picked.set(p.slug, { p, tier: "S-extended-staking" });
      }
      continue;
    }
    picked.set(p.slug, { p, tier: inWatchlist ? "A-watchlist" : "A-below-floor" });
  }
  // The watchlist is the floor, never the ceiling: every watchlist slug
  // must be on the board even if another rule above left it out.
  for (const slug of watchlist) {
    if (picked.has(slug)) continue;
    const p = snapshot.protocols.find((x) => x.slug === slug);
    if (p && !hasToken(p)) picked.set(slug, { p, tier: "A-watchlist" });
  }
  const rows = [...picked.values()]
    .sort((a, b) => b.p.tvl_usd - a.p.tvl_usd)
    .map((x) => x.p);
  const tiers = new Map([...picked.entries()].map(([slug, v]) => [slug, v.tier]));
  return { rows, watchlist: [...watchlist], tiers } as unknown as {
    rows: SnapshotProtocol[];
    watchlist: string[];
  };
}

function buildRows(snapshot: Snapshot): BoardRow[] {
  const { rows: picked, watchlist, tiers } = selectBoard(snapshot) as unknown as {
    rows: SnapshotProtocol[];
    watchlist: string[];
    tiers: Map<string, string>;
  };
  const tokenized = snapshot.protocols.filter(
    (p) => hasToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0
  );
  const multiples = buildMultiples(tokenized);

  const built: BoardRow[] = picked.map((p) => {
    const mult = multipleFor(p, multiples);
    const growth =
      p.change_7d === null ? 1 : 1 + (clamp(p.change_7d, -30, 60) / 100) * 0.6;
    const age = yearsSince(p.listed_at, snapshot.as_of);
    const maturity = age === null ? 1 : 0.9 + Math.min(age, 4) * 0.05;
    const chainFactor = 1 + Math.min(Math.max(0, p.chains.length - 1), 5) * 0.02;
    const raw = p.tvl_usd * mult.value * growth * maturity * chainFactor;
    const implied = Math.max(
      IMPLIED_FLOOR_USD,
      Math.min(IMPLIED_CAP_USD, Math.round(raw))
    );
    const comps = nearestComparables(p, tokenized, 3);
    const compCount =
      mult.source.startsWith("category:") && p.category
        ? (multiples.byCategory.get(p.category)?.count ?? mult.count)
        : mult.count;
    let confidence = 40 + Math.min(30, compCount * 5);
    confidence += Math.min(15, Math.log10(Math.max(1, p.tvl_usd / 1e6)) * 5);
    if (p.change_7d !== null) confidence += 5;
    if (p.listed_at !== null) confidence += 5;
    if (p.chains.length > 1) confidence += 5;
    confidence = Math.round(clamp(confidence, 5, 97));

    const plan = farmPlan(p);
    const narrative =
      `${p.name} records no token on DefiLlama and holds ${fmtUsd(p.tvl_usd)} of TVL` +
      (p.chains.length ? ` across ${p.chains.slice(0, 3).join(", ")}${p.chains.length > 3 ? ` and ${p.chains.length - 3} more chains` : ""}` : "") +
      (p.category ? ` as a ${p.category} protocol` : "") +
      (age !== null ? `, tracked since ${p.listed_at} (${age.toFixed(1)} years with no token recorded)` : ", with no token recorded") +
      `. At the ${mult.source} median of ${mult.value.toFixed(2)}x market cap to TVL, its TVL alone supports an implied launch value of ${fmtUsd(implied)}. ` +
      `This is the entry's own valuation claim from the snapshot's figures, not a prediction that ${p.name} will issue a token or when.`;
    const reasoning =
      `TVL ${fmtUsd(p.tvl_usd)} x ${mult.value.toFixed(2)}x (${mult.source}, n=${mult.count} tokenized peers)` +
      ` x growth ${growth.toFixed(2)} (7d ${p.change_7d === null ? "n/a" : p.change_7d + "%"})` +
      ` x maturity ${maturity.toFixed(2)} x chains ${chainFactor.toFixed(2)} = ${fmtUsd(implied)}. ` +
      `Confidence ${confidence}/100: ${compCount} comparables behind the multiple, TVL ${fmtUsd(p.tvl_usd)}, ` +
      `${p.change_7d === null ? "no 7d change reported" : "7d change reported"}, ${p.listed_at ? "tracked since " + p.listed_at : "no listing date"}.`;

    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: implied,
      impliedValueUsd: implied,
      farm_steps: plan.steps,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      tvlUsd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      hasToken: false,
      tier: tiers.get(p.slug) ?? "A",
      comparables: comps,
      multipleUsed: Math.round(mult.value * 1000) / 1000,
      multipleSource: `${mult.source} (n=${mult.count})`,
      confidence,
      farmPlan: plan,
      narrative,
      reasoning,
    };
  });

  built.sort((a, b) => b.implied_value_usd - a.implied_value_usd);
  // Enforce strictly non-increasing implied values by rank.
  for (let i = 1; i < built.length; i++) {
    if (built[i].implied_value_usd >= built[i - 1].implied_value_usd) {
      built[i].implied_value_usd = Math.max(
        IMPLIED_FLOOR_USD,
        built[i - 1].implied_value_usd - 1
      );
      built[i].impliedValueUsd = built[i].implied_value_usd;
    }
  }
  built.forEach((r, i) => {
    r.rank = i + 1;
  });
  return built;
}

// --- main -------------------------------------------------------------

function loadSnapshot(): { snapshot: Snapshot; inputPath: string; fromSealed: boolean } {
  const candidates: { path: string; sealed: boolean }[] = [];
  if (process.env.MAKEFUN_INPUT_DIR) {
    candidates.push({ path: join(process.env.MAKEFUN_INPUT_DIR, "snapshot.json"), sealed: true });
  }
  candidates.push({ path: "/input/snapshot.json", sealed: true });
  candidates.push({
    path: join(ROOT, "data", "defillama-protocols-snapshot.json"),
    sealed: false,
  });
  for (const c of candidates) {
    if (existsSync(c.path)) {
      const snapshot = JSON.parse(readFileSync(c.path, "utf8")) as Snapshot;
      return { snapshot, inputPath: c.path, fromSealed: c.sealed };
    }
  }
  throw new Error("no snapshot found: /input/snapshot.json or data/defillama-protocols-snapshot.json");
}

function main(): void {
  const { snapshot, inputPath, fromSealed } = loadSnapshot();
  const outputDir =
    process.env.MAKEFUN_OUTPUT_DIR || (fromSealed ? "/output" : ROOT);
  mkdirSync(outputDir, { recursive: true });

  const rows = buildRows(snapshot);
  const errors = validateBoard(rows, snapshot);
  if (errors.length > 0) {
    throw new Error(`board validation failed:\n- ${errors.slice(0, 20).join("\n- ")}`);
  }

  const totalImplied = rows.reduce((n, r) => n + r.implied_value_usd, 0);
  const generatedAt = `${snapshot.as_of}T00:00:00.000Z`; // deterministic: from the snapshot
  const meta = {
    competition: COMPETITION,
    title: "Token Launch Radar",
    generated_at: generatedAt,
    snapshot_as_of: snapshot.as_of,
    snapshot_source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    payout_wallet: WALLET,
    rows: rows.length,
    watchlist_total: snapshot.watchlist.length,
    watchlist_covered: snapshot.watchlist.filter((s) => rows.some((r) => r.slug === s)).length,
    total_implied_value_usd: totalImplied,
    methodology:
      "Implied value = TVL x median market-cap/TVL of tokenized peers in the same category " +
      "(sector group, then all tokenized protocols, when a category has fewer than 5 priced peers), " +
      "adjusted for 7-day TVL growth, years tracked with no token recorded, and chain diversity. " +
      "Board covers every watchlist slug plus clean pre-token protocols below the floor and " +
      "standalone liquid-staking/restaking protocols as extended coverage. " +
      "Implied values are this entry's own claim, not a prediction of a token launch.",
  };
  const board = { meta, rows };

  const boardJson = JSON.stringify(board, null, 1) + "\n";
  if (Buffer.byteLength(boardJson, "utf8") > 8 * 1024 * 1024) {
    throw new Error("board.json is over the 8 MiB cap");
  }
  writeFileSync(join(outputDir, "board.json"), boardJson);
  writeFileSync(
    join(outputDir, "data.js"),
    `window.TOKEN_RADAR_BOARD = ${JSON.stringify(board)};\n`
  );

  // Copy the dashboard and screenshots into the output dir (no-op locally).
  for (const dir of ["dashboard", "screenshots"]) {
    const src = join(ROOT, dir);
    const dst = join(outputDir, dir);
    if (src !== dst && existsSync(src)) {
      mkdirSync(dst, { recursive: true });
      cpSync(src, dst, { recursive: true });
    }
  }

  const shots = existsSync(join(outputDir, "screenshots"))
    ? readdirSync(join(outputDir, "screenshots")).filter((n) => !n.startsWith("."))
    : [];
  if (shots.length >= 3) {
    const dossier = buildDossier(outputDir, {
      text_max_bytes: 65536,
      generated_at: generatedAt,
    });
    console.log(
      `dossier.json written: ${dossier.screenshots.length} screenshots, text ${dossier.text.length} chars`
    );
  } else {
    console.log(
      `WARNING: only ${shots.length} screenshot(s) in screenshots/ — dossier.json skipped. Take the 3 screenshots, then run main.ts again.`
    );
  }

  console.log(`snapshot: ${inputPath} (as_of ${snapshot.as_of}, ${snapshot.protocols.length} protocols, watchlist ${snapshot.watchlist.length})`);
  console.log(`board: ${rows.length} rows, total implied value ${fmtUsd(totalImplied)}`);
  console.log("top 5:");
  for (const r of rows.slice(0, 5)) {
    console.log(
      `  #${r.rank} ${r.name} (${r.slug}) TVL ${fmtUsd(r.tvl_usd)} -> implied ${fmtUsd(r.implied_value_usd)} [${r.multipleSource}, conf ${r.confidence}]`
    );
  }
  console.log(`wrote ${join(outputDir, "board.json")} and ${join(outputDir, "data.js")}`);
}

main();

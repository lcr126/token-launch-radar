// vendor/makefun-board.ts — board schema, validation and dossier builder
// for the make.fun token-radar-01 entry.
//
// buildDossier(outputDir, { text_max_bytes }) reads outputDir/dashboard/
// and outputDir/screenshots/, builds the judge dossier and writes
// outputDir/dossier.json. The dossier carries the screenshots (base64) and
// a text of the dashboard source: a "## Dashboard" block (file count,
// total bytes, every file path with its size), then "## Source" with every
// text file's path, size, line count and contents in a fenced block, in
// path order, cut to text_max_bytes (default 65536) at a complete line.
// Files whose extension is not .html .css .js .json .mjs .svg .md .txt are
// named in the Dashboard block and not shown in Source.
// Refuses: an empty screenshots/ dir, a bad screenshot name, a screenshot
// that is not a whole PNG/JPEG, a screenshot past its byte or count cap,
// a dashboard file that is not a plain regular file, a dashboard over its
// file/byte caps, or a dossier past 1.5 MiB.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface FarmPlan {
  steps: string[];
  cadence: string;
  estimatedCostUsd: string;
  estimatedTimeWeeks: string;
  risks: string[];
}

export interface Comparable {
  slug: string;
  name: string;
  tvlUsd: number;
  mcapUsd: number;
  ratio: number;
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  impliedValueUsd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  tvlUsd: number;
  change_7d: number | null;
  listed_at: string | null;
  hasToken: boolean;
  tier: string;
  comparables: Comparable[];
  multipleUsed: number;
  multipleSource: string;
  confidence: number;
  farmPlan: FarmPlan;
  narrative: string;
  reasoning: string;
}

export interface DossierScreenshot {
  name: string;
  mediaType: string;
  width: number;
  height: number;
  bytes: number;
  data: string;
}

export interface Dossier {
  version: number;
  generated_at: string;
  dashboard: { files: number; bytes: number };
  screenshots: DossierScreenshot[];
  text: string;
}

const TEXT_EXTS = new Set([
  ".html",
  ".css",
  ".js",
  ".json",
  ".mjs",
  ".svg",
  ".md",
  ".txt",
]);
const NAME_OK = /^[A-Za-z0-9._-]+$/;
const SCREENSHOT_OK = /^[A-Za-z0-9._-]+\.(png|jpg|jpeg)$/i;
const MAX_DASHBOARD_FILES = 400;
const MAX_DASHBOARD_BYTES = 4 * 1024 * 1024;
const MAX_BOARD_BYTES = 8 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 512 * 1024;
const MAX_SCREENSHOTS = 4;
const MIN_SCREENSHOTS = 3;
const MAX_DOSSIER_BYTES = 1.5 * 1024 * 1024;
const MAX_IMPLIED_VALUE_USD = 100_000_000_000_000;

function validFileName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= 128 &&
    NAME_OK.test(name) &&
    !name.startsWith(".") &&
    !name.startsWith("-")
  );
}

function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  )
    return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) return null;
    const marker = buf[off + 1];
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = buf.readUInt16BE(off + 2);
    if (len < 2 || off + 2 + len > buf.length) return null;
    if (
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2 ||
      marker === 0xc3 ||
      marker === 0xc5 ||
      marker === 0xc6 ||
      marker === 0xc7 ||
      marker === 0xc9 ||
      marker === 0xca ||
      marker === 0xcb ||
      marker === 0xcd ||
      marker === 0xce ||
      marker === 0xcf
    ) {
      return {
        height: buf.readUInt16BE(off + 5),
        width: buf.readUInt16BE(off + 7),
      };
    }
    off += 2 + len;
  }
  return null;
}

function imageSize(
  buf: Buffer
): { mediaType: string; width: number; height: number } | null {
  const png = pngSize(buf);
  if (png) return { mediaType: "image/png", ...png };
  const jpeg = jpegSize(buf);
  if (jpeg) return { mediaType: "image/jpeg", ...jpeg };
  return null;
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".")) {
          throw new Error(`dashboard directory starts with a dot: ${entry.name}`);
        }
        walk(full);
      } else if (entry.isFile()) {
        out.push(full);
      } else {
        throw new Error(`dashboard file is not a plain file: ${full}`);
      }
    }
  };
  walk(dir);
  return out.sort();
}

export function validateBoard(rows: BoardRow[], snapshot: Snapshot): string[] {
  const errors: string[] = [];
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  if (!Array.isArray(rows)) return ["board rows is not an array"];
  if (rows.length < 100) errors.push(`board has ${rows.length} rows, fewer than 100`);
  if (rows.length > 4000) errors.push(`board has ${rows.length} rows, more than 4000`);
  const seenSlugs = new Set<string>();
  const seenRanks = new Set<number>();
  let prevValue: number | null = null;
  let allEqual = rows.length >= 2;
  let firstValue: number | null = null;
  rows.forEach((row, i) => {
    const at = `row ${i} (${row?.slug ?? "?"})`;
    if (!row || typeof row.slug !== "string" || row.slug.length < 1 || row.slug.length > 128 || /\s/.test(row.slug)) {
      errors.push(`${at}: bad slug`);
    } else {
      if (seenSlugs.has(row.slug)) errors.push(`${at}: duplicate slug`);
      seenSlugs.add(row.slug);
      if (!known.has(row.slug)) errors.push(`${at}: slug is not one of the snapshot protocols`);
    }
    if (!row || typeof row.name !== "string" || row.name.trim() === "") {
      errors.push(`${at}: empty name`);
    }
    if (!Number.isInteger(row?.rank) || row.rank < 1) {
      errors.push(`${at}: rank is not a positive whole number`);
    } else {
      if (seenRanks.has(row.rank)) errors.push(`${at}: duplicate rank ${row.rank}`);
      seenRanks.add(row.rank);
    }
    if (
      !Number.isInteger(row?.implied_value_usd) ||
      row.implied_value_usd <= 0 ||
      row.implied_value_usd > MAX_IMPLIED_VALUE_USD
    ) {
      errors.push(`${at}: implied_value_usd is not a positive whole number within the cap`);
    } else {
      if (firstValue === null) firstValue = row.implied_value_usd;
      if (row.implied_value_usd !== firstValue) allEqual = false;
      if (prevValue !== null && row.implied_value_usd > prevValue) {
        errors.push(`${at}: implied value rises as rank ascends`);
      }
      prevValue = row.implied_value_usd;
    }
    const steps = row?.farm_steps;
    if (!Array.isArray(steps) || steps.length < 3 || steps.length > 12) {
      errors.push(`${at}: farm_steps must hold 3 to 12 strings`);
    } else {
      steps.forEach((s, j) => {
        if (typeof s !== "string") {
          errors.push(`${at}: farm step ${j} is not a string`);
        } else {
          const t = s.trim();
          if (t.length < 20 || t.length > 600) {
            errors.push(`${at}: farm step ${j} is ${t.length} chars, must be 20 to 600`);
          }
        }
      });
    }
  });
  for (let r = 1; r <= rows.length; r++) {
    if (!seenRanks.has(r)) errors.push(`rank ${r} is missing`);
  }
  if (allEqual) errors.push("all implied values are the same, so the board ranks nothing");
  for (const slug of snapshot.watchlist || []) {
    if (!seenSlugs.has(slug)) errors.push(`watchlist slug ${slug} is not on the board`);
  }
  return errors;
}

export function buildDossier(
  outputDir: string,
  opts: { text_max_bytes?: number; generated_at?: string } = {}
): Dossier {
  const textMax = opts.text_max_bytes ?? 65536;
  const dashboardDir = join(outputDir, "dashboard");
  const screenshotsDir = join(outputDir, "screenshots");
  if (!existsSync(dashboardDir)) throw new Error("dashboard/ is missing");
  if (!existsSync(screenshotsDir)) throw new Error("screenshots/ is missing");

  const dashFiles = collectFiles(dashboardDir);
  if (dashFiles.length > MAX_DASHBOARD_FILES) {
    throw new Error(`dashboard holds ${dashFiles.length} files, over the cap of ${MAX_DASHBOARD_FILES}`);
  }
  let dashBytes = 0;
  const dashList: { rel: string; size: number; full: string }[] = [];
  for (const full of dashFiles) {
    const rel = relative(dashboardDir, full).split(sep).join("/");
    for (const part of rel.split("/")) {
      if (!validFileName(part)) throw new Error(`bad dashboard file name: ${rel}`);
    }
    const size = statSync(full).size;
    dashBytes += size;
    dashList.push({ rel, size, full });
  }
  if (dashBytes > MAX_DASHBOARD_BYTES) {
    throw new Error(`dashboard is ${dashBytes} bytes, over the cap of ${MAX_DASHBOARD_BYTES}`);
  }

  const shotNames = readdirSync(screenshotsDir)
    .filter((n) => !n.startsWith("."))
    .sort();
  if (shotNames.length < MIN_SCREENSHOTS) {
    throw new Error(`screenshots/ holds ${shotNames.length} images, fewer than ${MIN_SCREENSHOTS}`);
  }
  if (shotNames.length > MAX_SCREENSHOTS) {
    throw new Error(`screenshots/ holds ${shotNames.length} images, over the cap of ${MAX_SCREENSHOTS}`);
  }
  const shots: DossierScreenshot[] = [];
  for (const name of shotNames) {
    if (!SCREENSHOT_OK.test(name)) throw new Error(`screenshot name refused: ${name}`);
    const full = join(screenshotsDir, name);
    if (!statSync(full).isFile()) throw new Error(`screenshot is not a regular file: ${name}`);
    const buf = readFileSync(full);
    if (buf.length > MAX_SCREENSHOT_BYTES) {
      throw new Error(`screenshot ${name} is ${buf.length} bytes, over the cap of ${MAX_SCREENSHOT_BYTES}`);
    }
    const size = imageSize(buf);
    if (!size) throw new Error(`screenshot ${name} is not a whole PNG or JPEG`);
    const longSide = Math.max(size.width, size.height);
    const shortSide = Math.min(size.width, size.height);
    if (longSide > 1440) throw new Error(`screenshot ${name} long side is ${longSide}, over 1440`);
    if (shortSide < 800) throw new Error(`screenshot ${name} short side is ${shortSide}, under 800`);
    shots.push({
      name,
      mediaType: size.mediaType,
      width: size.width,
      height: size.height,
      bytes: buf.length,
      data: `data:${size.mediaType};base64,${buf.toString("base64")}`,
    });
  }

  // Build the source text within the byte budget.
  const encoder = new TextEncoder();
  const byteLen = (s: string) => encoder.encode(s).length;
  let text = "## Dashboard\n\n";
  text += `Files: ${dashList.length}\nBytes: ${dashBytes}\n\n`;
  for (const f of dashList) text += `- ${f.rel} (${f.size} bytes)\n`;
  text += "\n## Source\n";

  const textFiles = dashList.filter((f) => TEXT_EXTS.has(extname(f.rel).toLowerCase()));
  const omitted: { rel: string; size: number }[] = [];
  let truncated = false;
  for (const f of textFiles) {
    const content = readFileSync(f.full, "utf8");
    const lines = content.split("\n");
    const lang = extname(f.rel).toLowerCase().slice(1) || "text";
    const head = `\n### ${f.rel}\nSize: ${f.size} bytes, lines: ${lines.length}\n\`\`\`${lang}\n`;
    const tail = "```\n";
    const whole = head + content + (content.endsWith("\n") ? "" : "\n") + tail;
    if (byteLen(text + whole) <= textMax && !truncated) {
      text += whole;
      continue;
    }
    // First file that does not fit: fill up to its last complete line.
    let included = 0;
    let chunk = head;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] + "\n";
      const more = chunk + line;
      const notShownNote = `[... ${lines.length - i - 1} more lines not shown]\n`;
      if (byteLen(text + more + notShownNote + tail) > textMax) break;
      chunk = more;
      included = i + 1;
    }
    const notShown = lines.length - included;
    text += chunk + `[... ${notShown} more lines not shown]\n` + tail;
    truncated = true;
    const rest = textFiles.slice(textFiles.indexOf(f) + 1);
    for (const r of rest) omitted.push({ rel: r.rel, size: r.size });
    break;
  }
  const omittedBytes = omitted.reduce((n, f) => n + f.size, 0);
  if (truncated || omitted.length > 0) {
    text += `\nOmitted: ${omitted.length} whole files, ${omittedBytes} bytes.\n`;
  }
  if (byteLen(text) > textMax) {
    // Trim to the budget at a byte boundary (text is ASCII-safe here by
    // construction except dashboard content, so cut on characters).
    while (byteLen(text) > textMax) text = text.slice(0, -1);
  }

  const dossier: Dossier = {
    version: 1,
    generated_at: opts.generated_at ?? new Date().toISOString(),
    dashboard: { files: dashList.length, bytes: dashBytes },
    screenshots: shots,
    text,
  };
  const out = JSON.stringify(dossier, null, 1) + "\n";
  if (Buffer.byteLength(out, "utf8") > MAX_DOSSIER_BYTES) {
    throw new Error(`dossier is over the cap of ${MAX_DOSSIER_BYTES} bytes`);
  }
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, "dossier.json"), out);
  return dossier;
}

export function boardByteSize(rows: BoardRow[]): number {
  return Buffer.byteLength(JSON.stringify({ rows }), "utf8");
}

export { MAX_BOARD_BYTES };

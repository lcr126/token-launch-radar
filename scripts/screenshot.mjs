// screenshot.mjs — takes the three required dashboard screenshots with
// headless Chromium (Playwright). Serves this repo root on a local port,
// then captures at 1440x900 (long side 1440, short side 900, within the
// gate's limits) and writes PNGs to screenshots/:
//   board.png    — the full ranked board
//   detail.png   — a protocol's detail view (#detail=steakhouse-financial)
//   filtered.png — a filtered view (#cat=Lending)
// Usage: node scripts/screenshot.mjs [port]
// Requires: npx playwright install chromium (once).
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.argv[2] || 8471);
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" };

const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  const path = join(ROOT, url === "/" ? "dashboard/index.html" : url);
  if (!path.startsWith(ROOT) || !existsSync(path) || !statSync(path).isFile()) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": MIME[extname(path)] || "application/octet-stream" });
  res.end(readFileSync(path));
});

await new Promise((resolve) => server.listen(PORT, resolve));
console.log(`serving ${ROOT} on port ${PORT}`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", (e) => console.error("page error:", String(e)));
page.on("console", (m) => {
  if (m.type() === "error") console.error("console error:", m.text());
});

const shots = [
  { file: "board.png", url: `http://localhost:${PORT}/dashboard/index.html` },
  { file: "detail.png", url: `http://localhost:${PORT}/dashboard/index.html#detail=steakhouse-financial` },
  { file: "filtered.png", url: `http://localhost:${PORT}/dashboard/index.html#cat=Lending` },
];

for (const shot of shots) {
  await page.goto(shot.url, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const rows = await page.locator("#rows tr").count();
  console.log(`${shot.file}: ${rows} rows rendered`);
  await page.screenshot({ path: join(ROOT, "screenshots", shot.file) });
  const size = statSync(join(ROOT, "screenshots", shot.file)).size;
  console.log(`${shot.file}: ${size} bytes`);
}

await browser.close();
server.close();
console.log("done");

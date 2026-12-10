# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/lcr126/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/lcr126/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token launch radar for make.fun bounty token-radar-01: read a sealed snapshot of every protocol DefiLlama tracks, work out which ones still record no token and are not a wrapped or staked product of one that trades, rank them by what their launch would be worth, and hand in a web dashboard with the board, a detail view for each protocol, and the steps to farm it.

## Run it

```sh
node main.ts
```

Then open `dashboard/index.html` (served from the repo root, e.g. `python3 -m http.server`, or open the file directly — the page loads `../data.js` and needs no network). `main.ts` reads `data/defillama-protocols-snapshot.json` locally, or `/input/snapshot.json` in the grader sandbox, and writes `board.json`, `data.js` and `dossier.json`.

To refresh the snapshot from live DefiLlama data:

```sh
node scripts/fetch-snapshot.mjs
```

To retake the three screenshots (needs a browser):

```sh
npx playwright install chromium
node scripts/screenshot.mjs
```

## Methodology

Implied value = TVL × the median market-cap/TVL of tokenized protocols in the same category (falling back to a sector group, then to all tokenized protocols, when a category has fewer than 5 priced peers), adjusted for 7-day TVL growth, years tracked with no token recorded, and chain diversity. The board covers every slug on the snapshot watchlist (32 of 32 in the 2026-12-10 snapshot), plus clean pre-token protocols below the $50M floor and standalone liquid-staking / restaking protocols as extended coverage — 134 rows in total, $2.46B of combined implied value. Children of another protocol, wrapped / staked products, bridges, CEXs and exchange-named protocols are left out, following the house watchlist rule. Implied values are this entry's own claim, never a prediction that a token will be issued or when.

## Layout

- `main.ts` — the program: reads the snapshot, builds the board, writes `board.json`, `data.js` and `dossier.json`
- `vendor/makefun-board.ts` — board schema, validation, and the `buildDossier` dossier builder
- `dashboard/` — static page (no network): `index.html`, `styles.css`, `app.js`
- `data/defillama-protocols-snapshot.json` — sealed snapshot (683 protocols ≥ $5M TVL, as of 2026-12-10)
- `board.json` — the ranked board (134 rows)
- `dossier.json` — the judge dossier built by `buildDossier`
- `screenshots/` — board, protocol detail, and filtered views
- `.makefun/owner.json` — payout wallet claim

---

<sub>Entered on [make.fun](https://make.fun/?ref=4ynzjbh4&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

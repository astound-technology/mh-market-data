# mh-market-data

Daily snapshot of the Casablanca Stock Exchange (Bourse de Casablanca)
consumed by [finance.moroccohelp.com](https://finance.moroccohelp.com).

The exchange offers no official public API, so a scheduled GitHub Action
scrapes its own site (the JSON index feed + the server-rendered live-market
page) once a day after the session close and commits `market.json`. The
portal fetches this file hourly with a static fallback — market data
refreshes without any portal deploy.

## Files

- `market.json` — the snapshot: `asOf` (session date), MASI
  (value/change/sparkline), top 5 gainers, top 5 losers, BAM key rate
- `scripts/scrape.mjs` — the scraper (Node 24, zero dependencies)
- `certs/sectigo-r36.pem` — the exchange's TLS chain is incomplete
  (leaf only); Node needs this intermediate pinned
- `.github/workflows/update.yml` — cron `15:00 UTC` Mon–Fri (16:00
  Casablanca; market closes 15:30) + manual dispatch

## Sparkline

Each run appends the session's MASI close to the previous snapshot's
history (last 30 points) — the repo accumulates the chart data for free.

## Manual run

```bash
node scripts/scrape.mjs
```

Exit codes: `0` written/unchanged · `1` scrape/validation failure ·
`2` blocked by Cloudflare (runner IP banned — see fallback notes in the
portal's `market-data.ts`).

## BAM key rate

Policy rate — changes rarely; curated manually in `market.json` when BAM
revises it.

## Data source & attribution

Data belongs to the [Bourse de Casablanca](https://www.casablanca-bourse.com)
and is indicative/delayed. The portal links back to the exchange.

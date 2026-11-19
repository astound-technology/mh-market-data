#!/usr/bin/env node
/**
 * Scrape the Casablanca Stock Exchange market snapshot into market.json.
 *
 * Sources (no API key; the exchange has no official public feed):
 *   1. https://www.casablanca-bourse.com/api/boursenova/indices
 *        → [{ code, value, previous_close, change_pct, change_ytd }]
 *   2. https://www.casablanca-bourse.com/live-market/overview (HTML)
 *        → drupal-settings JSON: live_market.movers.cash_gainers/losers,
 *          live_market.session (status + timestamp)
 *
 * Sparkline: appends each new session's MASI close to the previous
 * market.json history (last 30 points) — the repo accumulates the chart.
 *
 * Exit codes: 0 = written/unchanged, 1 = scrape/validation failure,
 * 2 = blocked by Cloudflare (runner IP banned — check fallback plan).
 *
 * Runs headerless: plain fetch + regex, no browser.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import https from "node:https";
import tls from "node:tls";

const BASE = "https://www.casablanca-bourse.com";
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 MoroccoHelpMarketBot/1.0 (+https://finance.moroccohelp.com)";
const OUT = new URL("../market.json", import.meta.url).pathname;
const SPARKLINE_POINTS = 30;

// The exchange's TLS chain is incomplete (leaf only). Browsers fetch the
// Sectigo intermediate via AIA; Node does not — pin it explicitly.
const CA = readFileSync(
  new URL("../certs/sectigo-r36.pem", import.meta.url),
  "utf8",
);
const agent = new https.Agent({
  // system roots + the missing intermediate (ca replaces the store, so
  // the built-in roots must be re-included).
  ca: [...tls.rootCertificates, CA],
});

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": UA, Accept: "*/*" }, agent },
      (res) => {
        if (res.statusCode === 403 || res.statusCode === 503) {
          console.error(`BLOCKED: ${url} returned ${res.statusCode} (Cloudflare challenge?)`);
          process.exit(2);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`${url} → HTTP ${res.statusCode}`));
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      },
    );
    req.on("error", reject);
  });
}

function fail(msg) {
  console.error("SCRAPER FAILURE:", msg);
  process.exit(1);
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/* ── 1. MASI index ─────────────────────────────────────────────────── */
let indices;
try {
  indices = JSON.parse(await get(`${BASE}/api/boursenova/indices`));
} catch (e) {
  fail(`indices fetch/parse: ${e.message}`);
}
const masiIdx = indices.find((i) => i.code === "MASI");
const masiValue = num(masiIdx?.value);
const masiChange = num(masiIdx?.change_pct);
if (masiValue === null || masiChange === null) fail("MASI missing/invalid in indices feed");

/* ── 2. Movers + session from the live-market page settings ────────── */
let html;
try {
  html = await get(`${BASE}/live-market/overview`);
} catch (e) {
  fail(`live-market fetch: ${e.message}`);
}
const settingsMatch = html.match(
  /<script[^>]*data-drupal-selector="drupal-settings-json"[^>]*>(.*?)<\/script>/s,
);
if (!settingsMatch) fail("drupal-settings JSON not found in page");
let live;
try {
  live = JSON.parse(settingsMatch[1]).live_market;
} catch (e) {
  fail(`drupal-settings parse: ${e.message}`);
}

const mapMover = (m) => ({
  ticker: String(m.symbol || "").trim(),
  name: m.label?.fr || m.label?.en || String(m.symbol || "").trim(),
  price: num(m.price) ?? 0,
  changePct: num(m.change_pct) ?? 0,
});
const gainers = (live?.movers?.cash_gainers || []).slice(0, 5).map(mapMover);
const losers = (live?.movers?.cash_losers || []).slice(0, 5).map(mapMover);
if (gainers.length < 5 || losers.length < 5)
  fail(`movers incomplete: ${gainers.length} gainers / ${losers.length} losers`);

/* ── 3. Session date (Africa/Casablanca, UTC+1) ────────────────────── */
const tsSec = num(live?.session?.timestamp);
if (tsSec === null) fail("session timestamp missing");
const asOf = new Date(tsSec * 1000).toLocaleDateString("en-CA", {
  timeZone: "Africa/Casablanca",
}); // YYYY-MM-DD

/* ── 4. Sparkline continuity from the previous snapshot ────────────── */
let sparkline = [];
if (existsSync(OUT)) {
  try {
    const prev = JSON.parse(readFileSync(OUT, "utf8"));
    sparkline = Array.isArray(prev.masi?.sparkline) ? prev.masi.sparkline : [];
  } catch {
    /* start fresh */
  }
}
if (sparkline[sparkline.length - 1] !== masiValue) sparkline.push(masiValue);
sparkline = sparkline.slice(-SPARKLINE_POINTS);
if (sparkline.length === 1) {
  // First run ever: seed with [previous close, today] — two real points.
  const pc = num(masiIdx?.previous_close);
  if (pc === null) fail("cannot seed sparkline (no previous_close)");
  sparkline = [pc, masiValue];
}
if (sparkline.length < 2)
  fail(`sparkline too short (${sparkline.length}) — refusing to ship a broken chart`);

/* ── 5. Assemble (BAM rate: policy rate, curated manually) ─────────── */
const prevBam = existsSync(OUT)
  ? (() => {
      try {
        return JSON.parse(readFileSync(OUT, "utf8")).bamRate;
      } catch {
        return undefined;
      }
    })()
  : undefined;

const snapshot = {
  asOf,
  sessionStatus: live?.session?.status === "open" ? "open" : "closed",
  source: BASE,
  masi: { value: masiValue, changePct: masiChange, sparkline },
  topGainers: gainers,
  topLosers: losers,
  bamRate: prevBam ?? {
    value: 2.25,
    heldSince: "2026-03-25",
    label: "BAM key rate",
  },
};

writeFileSync(OUT, JSON.stringify(snapshot, null, 2) + "\n");
console.log(
  `OK ${asOf} MASI ${masiValue.toFixed(2)} (${masiChange >= 0 ? "+" : ""}${masiChange.toFixed(2)}%) ` +
    `| top: ${gainers[0].ticker} +${gainers[0].changePct.toFixed(2)}% / ${losers[0].ticker} ${losers[0].changePct.toFixed(2)}% ` +
    `| sparkline ${sparkline.length} pts`,
);

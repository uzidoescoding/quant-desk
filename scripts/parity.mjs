/**
 * Parity check: the TypeScript engine (lib/strategy.ts, used by the website)
 * and the Python engine (backtest/strategy.py) claim to implement the same
 * strategy. This feeds both the EXACT same bars and fails if they disagree.
 *
 * Two engines that silently drift apart is the worst failure mode here: the
 * site would show signals the backtest never validated.
 *
 *   node scripts/parity.mjs [symbol] [timeframe] [bars]
 *
 * Requires backtest/.venv (see backtest/requirements.txt).
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [symbol = "BTCUSDT", timeframe = "1h", limit = "1000"] = process.argv.slice(2);

const tmp = mkdtempSync(join(tmpdir(), "parity-"));

// Compile lib/ to CommonJS and require it. Node's native type-stripping needs
// explicit .ts extensions in imports, which Turbopack does not want in source,
// so a throwaway compile keeps the app source clean.
const build = join(tmp, "build");
// Invoke tsc's entry script with the current node binary - spawning the `npx`
// shim is unreliable on Windows.
execFileSync(
  process.execPath,
  [join(ROOT, "node_modules", "typescript", "bin", "tsc"),
   join(ROOT, "lib", "strategy.ts"), "--outDir", build,
   "--module", "commonjs", "--target", "es2022", "--moduleResolution", "node", "--skipLibCheck"],
  { stdio: "inherit", cwd: ROOT },
);
const { backtest, DEFAULTS } = createRequire(import.meta.url)(join(build, "strategy.js"));

// Tolerances: the two engines run the same recursions in different floating
// point orders, so exact equality is not expected. Anything looser than this
// means a genuine logic difference, not rounding.
const TOL = { netProfit: 0.5, winRate: 0.001, profitFactor: 0.001, maxDd: 0.001, trades: 0 };

const venv =
  process.platform === "win32"
    ? join(ROOT, "backtest", ".venv", "Scripts", "python.exe")
    : join(ROOT, "backtest", ".venv", "bin", "python");

console.log(`fetching ${symbol} ${timeframe} (${limit} bars) from Binance...`);
const raw = await (
  await fetch(
    `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${timeframe}&limit=${limit}`,
  )
).json();

const candles = raw.map((r) => ({
  time: Math.floor(r[0] / 1000),
  open: +r[1],
  high: +r[2],
  low: +r[3],
  close: +r[4],
  volume: +r[5],
}));
console.log(`  ${candles.length} bars`);

const candlePath = join(tmp, "candles.json");
const outPath = join(tmp, "metrics.json");
writeFileSync(candlePath, JSON.stringify(candles));

// --- TypeScript engine ------------------------------------------------------
const ts = backtest(candles, DEFAULTS).metrics;

// --- Python engine, same bars ----------------------------------------------
execFileSync(
  venv,
  [join(ROOT, "backtest", "strategy.py"), "--candles", candlePath, "--json-out", outPath, "--quiet"],
  { stdio: "inherit" },
);
const py = JSON.parse(readFileSync(outPath, "utf-8"));

// --- compare ----------------------------------------------------------------
const rows = [
  ["trades", ts.trades, py.trades, TOL.trades],
  ["net profit", ts.netProfit, py.net_profit, TOL.netProfit],
  ["win rate %", ts.winRatePct, py.win_rate_pct, TOL.winRate],
  ["profit factor", finite(ts.profitFactor), finite(py.profit_factor), TOL.profitFactor],
  ["max drawdown %", ts.maxDrawdownPct, py.max_drawdown_pct, TOL.maxDd],
];

function finite(v) {
  return Number.isFinite(v) ? v : 0;
}

console.log(`\n${"metric".padEnd(16)}${"TypeScript".padStart(14)}${"Python".padStart(14)}${"delta".padStart(12)}`);
console.log("-".repeat(56));

let failed = 0;
for (const [name, a, b, tol] of rows) {
  const delta = Math.abs(a - b);
  const ok = delta <= tol;
  if (!ok) failed++;
  console.log(
    `${name.padEnd(16)}${a.toFixed(4).padStart(14)}${b.toFixed(4).padStart(14)}` +
      `${delta.toFixed(6).padStart(12)}  ${ok ? "ok" : "MISMATCH"}`,
  );
}

if (failed) {
  console.error(`\nFAIL: ${failed} metric(s) diverge. The two engines are out of sync.`);
  process.exit(1);
}
console.log("\nPASS: the TypeScript and Python engines agree on identical bars.");

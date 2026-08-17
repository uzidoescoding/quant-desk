/**
 * Self-check for the TypeScript execution engine (lib/strategy.ts).
 *
 * Mirrors the gap test in backtest/strategy.py so both engines are pinned to
 * the same behaviour independently of the parity run.
 *
 * The bug this exists for: a bar that GAPS through the stop was being filled at
 * the stop price, a price that never traded. That caps every gap loss near -1R
 * and quietly flatters the backtest. It matters most on futures, where a
 * contract roll can gap ~50% overnight (measured: NG=F max 49.8%).
 *
 *   node scripts/check-engine.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(mkdtempSync(join(tmpdir(), "engine-")), "build");

execFileSync(
  process.execPath,
  [join(ROOT, "node_modules", "typescript", "bin", "tsc"), join(ROOT, "lib", "strategy.ts"),
   "--outDir", build, "--module", "commonjs", "--target", "es2022", "--skipLibCheck"],
  { stdio: "inherit" },
);
const { backtest, DEFAULTS, openTradeStats } = createRequire(import.meta.url)(
  join(build, "strategy.js"),
);

/** Deterministic downtrend into a rally, so a golden cross opens a long. */
function series() {
  const n = 400;
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.006;
  const out = [];
  for (let i = 0; i < n; i++) {
    const base = i < 220 ? 120 - (i / 220) * 40 : 80 + ((i - 220) / (n - 220)) * 80;
    const p = base * (1 + rand());
    out.push({ time: 1700000000 + i * 86400, open: p, high: p * 1.01, low: p * 0.99, close: p, volume: 1 });
  }
  return out;
}

let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`ok    ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}\n      ${e.message}`); }
};

const params = { ...DEFAULTS, allowShorts: false };

check("the base scenario opens a long", () => {
  const { trades } = backtest(series(), params);
  assert.ok(trades.length >= 1, "expected at least one long trade");
});

check("THE BUG: a gap through the stop fills at the open, not the stop", () => {
  const clean = series();
  const { trades } = backtest(clean, params);
  const t = trades[0];
  const entryI = clean.findIndex((c) => c.time === t.entryTime);
  const exitI = clean.findIndex((c) => c.time === t.exitTime);
  const crash = entryI + 5;
  assert.ok(entryI < crash && crash < exitI, "crash bar must fall inside an open position");

  // Crater that bar: it OPENS at half price, so the stop never trades.
  const gapped = series();
  const base = gapped[crash].open;
  gapped[crash] = { ...gapped[crash], open: base * 0.5, high: base * 0.5, low: base * 0.45, close: base * 0.47 };

  const res = backtest(gapped, params);
  const stops = res.trades.filter((x) => x.reason === "stop");
  assert.ok(stops.length >= 1, "the crash must stop the long out");
  const worst = Math.min(...stops.map((x) => x.rMultiple));
  assert.ok(
    worst < -1.5,
    `a 50% gap through the stop must lose far more than 1R, got ${worst.toFixed(2)}R. ` +
      "Filling at the stop price would cap it near -1R and hide the real risk.",
  );
});

check("a normal stop (no gap) still fills near -1R", () => {
  // costs push it slightly past -1R, but nowhere near the gap case
  const { trades } = backtest(series(), params);
  for (const t of trades.filter((x) => x.reason === "stop")) {
    assert.ok(t.rMultiple > -1.4, `an ungapped stop should be about -1R, got ${t.rMultiple.toFixed(2)}R`);
  }
});

check("a target fill is never better than the target price", () => {
  const { trades } = backtest(series(), params);
  for (const t of trades.filter((x) => x.reason === "target")) {
    assert.ok(
      t.rMultiple <= DEFAULTS.atrTpMult / DEFAULTS.atrStopMult + 1e-9,
      `target fills must stay pessimistic, got ${t.rMultiple.toFixed(2)}R`,
    );
  }
});

/* ---------------------------------------------------------------------------
   Live position read-out. Every field flips sign between long and short, so a
   short in profit must never read as a loss and vice versa. Numbers below are
   real desk states captured from BTCUSDT 4h (short) and ETHUSDT 1h (long).
   ------------------------------------------------------------------------ */

const near = (a, b, eps = 0.01) =>
  assert.ok(Math.abs(a - b) < eps, `expected ${b}, got ${a}`);

check("a LONG in profit reads as profit", () => {
  const s = openTradeStats(1900.17, 1883.69, 1933.12, 1908.06, 1);
  near(s.openPct, 0.415);
  near(s.r, 0.479);
  near(s.toStopPct, -1.277); // price must FALL to stop out
  near(s.toTargetPct, 1.313); // and RISE to bank
  near(s.progress, 0.493);
});

check("a SHORT in loss reads as loss, not profit", () => {
  const s = openTradeStats(63615.18, 64495.84, 61853.85, 64348.66, -1);
  assert.ok(s.openPct < 0, `a short marked above entry must lose, got ${s.openPct}`);
  near(s.openPct, -1.153);
  near(s.r, -0.833);
  near(s.toStopPct, 0.229); // price must RISE to stop out a short
  near(s.toTargetPct, -3.877); // and FALL to bank
  near(s.progress, 0.056);
});

check("THE SIGN TRAP: mirrored trades give mirrored P&L", () => {
  // Same distance travelled, opposite direction, must be equal and opposite.
  const long = openTradeStats(100, 90, 120, 110, 1);
  const short = openTradeStats(100, 110, 80, 90, -1);
  near(long.openPct, 10);
  near(short.openPct, 10);
  near(long.r, 1);
  near(short.r, 1);
  near(long.progress, short.progress);
});

check("progress is 0 at the stop and 1 at the target, both directions", () => {
  near(openTradeStats(100, 90, 120, 90, 1).progress, 0);
  near(openTradeStats(100, 90, 120, 120, 1).progress, 1);
  near(openTradeStats(100, 110, 80, 110, -1).progress, 0);
  near(openTradeStats(100, 110, 80, 80, -1).progress, 1);
});

check("progress clamps instead of running past the ends", () => {
  // Price can gap beyond either level before the bar closes.
  near(openTradeStats(100, 90, 120, 60, 1).progress, 0);
  near(openTradeStats(100, 90, 120, 200, 1).progress, 1);
  near(openTradeStats(100, 110, 80, 200, -1).progress, 0);
});

check("a zero-width stop yields 0R rather than Infinity", () => {
  assert.equal(openTradeStats(100, 100, 120, 110, 1).r, 0);
});

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log("\nengine self-check passed");

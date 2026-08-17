/**
 * Self-check for lib/setups.ts risk grading.
 *
 * Written after a live bug: MACD on ^GSPC printed "low risk" (21/100) while its
 * own profit factor was 0.51, meaning the rule had LOST money on that symbol.
 * A calm ATR and a strong ADX had averaged the broken edge away. Structural
 * disqualifiers must floor the grade, never be diluted.
 *
 *   node scripts/check-setups.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(mkdtempSync(join(tmpdir(), "setups-")), "build");

execFileSync(
  process.execPath,
  [join(ROOT, "node_modules", "typescript", "bin", "tsc"), join(ROOT, "lib", "setups.ts"),
   "--outDir", build, "--module", "commonjs", "--target", "es2022", "--skipLibCheck"],
  { stdio: "inherit" },
);
const { buildSetup } = createRequire(import.meta.url)(join(build, "setups.js"));

const sig = (over = {}) => ({
  action: "BUY", state: "flat", reason: "", price: 100,
  rsi: 55, adx: 30, atr: 1, emaFast: 101, emaSlow: 99, trendUp: true,
  barsSinceSignal: -1, stop: 98, target: 104,
  riskRewardPct: { stop: 2, target: 4 }, openPnlPct: null, entryPrice: null,
  ...over,
});
const met = (over = {}) => ({
  netProfit: 0, netProfitPct: 0, finalEquity: 10000, cagrPct: 0,
  trades: 40, winRatePct: 50, profitFactor: 1.6, maxDrawdownPct: -8,
  sharpe: 1, sortino: 1, expectancy: 0, avgR: 0, avgWin: 0, avgLoss: 0,
  grossProfit: 0, grossLoss: 0, years: 1,
  ...over,
});

let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`ok    ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}\n      ${e.message}`); }
};

check("a healthy setup grades low risk", () => {
  const s = buildSetup("m", "Model", "Trend", sig(), met());
  assert.equal(s.risk, "low");
});

check("THE BUG: a losing edge can never grade low risk", () => {
  // calm ATR + strong ADX + big sample, but profit factor 0.51
  const s = buildSetup("m", "Model", "Trend", sig({ adx: 39, atr: 0.17 }), met({ profitFactor: 0.51, trades: 45 }));
  assert.ok(s.riskScore >= 70, `expected >=70, got ${s.riskScore}`);
  assert.equal(s.risk, "very high");
  assert.ok(s.flags.some((f) => f.key === "disqualifier"), "must explain why it was floored");
});

check("a tiny sample cannot grade low risk", () => {
  const s = buildSetup("m", "Model", "Trend", sig(), met({ trades: 3, profitFactor: 4 }));
  assert.ok(s.riskScore >= 60, `expected >=60, got ${s.riskScore}`);
});

check("no trend floors the grade", () => {
  const s = buildSetup("m", "Model", "Trend", sig({ adx: 11 }), met());
  assert.ok(s.riskScore >= 50, `expected >=50, got ${s.riskScore}`);
});

check("FLAT produces no setup at all", () => {
  assert.equal(buildSetup("m", "M", "Trend", sig({ action: "FLAT", state: "flat", stop: null, target: null }), met()), null);
});

check("levels and cash are internally consistent", () => {
  // Capital passed explicitly: this pins the sizing FORMULA, so it keeps working
  // when the desk's default account size changes.
  const s = buildSetup("m", "M", "Trend", sig(), met(), { capital: 10_000 });
  // entry 100, stop 98 -> 2.00 risk per unit; target 104 -> 4.00 reward => 2:1
  assert.equal(+s.rr.toFixed(2), 2);
  assert.equal(+s.tp1.toFixed(2), 102, "1R partial sits one stop-distance away");
  assert.equal(+s.tp2.toFixed(2), 104, "2R is the rule's own exit");
  assert.ok(Math.abs(s.riskCash - 200) < 1e-6, `2% of 10,000 risked, got ${s.riskCash}`);
  assert.ok(Math.abs(s.rewardCash - 2 * s.riskCash) < 1e-6, "reward must be 2x the risk");
});

check("sizing follows the desk's default account size", () => {
  const s = buildSetup("m", "M", "Trend", sig(), met());
  assert.ok(Math.abs(s.riskCash - 20) < 1e-6, `2% of the $1,000 default, got ${s.riskCash}`);
});

check("a short mirrors the levels", () => {
  const s = buildSetup("m", "M", "Trend", sig({ action: "SELL", stop: 102, target: 96 }), met());
  assert.equal(s.direction, "short");
  assert.ok(s.tp1 < s.entry && s.tp2 < s.tp1, "targets sit below entry for a short");
  assert.ok(s.stop > s.entry, "stop sits above entry for a short");
});

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log("\nsetup risk-grading self-check passed");

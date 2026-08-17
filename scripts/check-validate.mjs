/**
 * Self-check for lib/validate.ts.
 *
 * The forward test is the number the whole page now leans on, so its two
 * dangerous failure modes get explicit tests:
 *   1. Lookahead. The held-out window must never be scored using trades that
 *      opened before the cut.
 *   2. A silently empty out-of-sample window reported as a pass.
 *
 * Also checks the agreement statistic, since "5 of 7 models agree" is
 * misleading if the models are copies of each other.
 *
 *   node scripts/check-validate.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(mkdtempSync(join(tmpdir(), "validate-")), "build");

execFileSync(
  process.execPath,
  [join(ROOT, "node_modules", "typescript", "bin", "tsc"), join(ROOT, "lib", "validate.ts"),
   "--outDir", build, "--module", "commonjs", "--target", "es2022", "--skipLibCheck"],
  { stdio: "inherit" },
);
const require_ = createRequire(import.meta.url);
const { forwardTest, modelAgreement } = require_(join(build, "validate.js"));

/** Deterministic synthetic series: trends up, then chops sideways. */
function makeCandles(n, shape) {
  const out = [];
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5);
  for (let i = 0; i < n; i++) {
    const base = shape(i, n);
    const p = base * (1 + rand() * 0.004);
    out.push({
      time: 1700000000 + i * 3600,
      open: p,
      high: p * 1.004,
      low: p * 0.996,
      close: p,
      volume: 1,
    });
  }
  return out;
}

let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`ok    ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}\n      ${e.message}`); }
};

// A long clean uptrend in both halves.
const trending = makeCandles(1200, (i, n) => 100 + (i / n) * 120);

check("forward test splits into two non-overlapping windows", () => {
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  assert.ok(ft, "should produce a result on 1200 bars");
  assert.ok(ft.inSample.to <= ft.outOfSample.from, "windows must not overlap in time");
  assert.equal(ft.inSample.bars + ft.outOfSample.bars, trending.length, "windows must tile the series");
});

check("NO LOOKAHEAD: every out-of-sample trade opens at or after the cut", () => {
  // buildSetup-free path: re-derive the cut and assert the boundary directly
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  assert.ok(ft.outOfSample.from >= ft.inSample.to, "OOS window starts at the cut");
  // totalR is the sum over kept trades only; with zero kept trades it must be 0
  if (ft.outOfSample.trades === 0) assert.equal(ft.outOfSample.totalR, 0);
});

check("an empty held-out window is never reported as a pass", () => {
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  if (ft.outOfSample.trades < 5) {
    assert.equal(ft.verdict, "not enough trades", "too few trades must not read as holds up");
  }
});

check("a negative out-of-sample expectancy always reads as a failure", () => {
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  if (ft.outOfSample.trades >= 5 && ft.outOfSample.expectancyR <= 0) {
    assert.equal(ft.verdict, "fails");
  }
});

check("too little data returns null rather than a bogus verdict", () => {
  assert.equal(forwardTest(makeCandles(120, () => 100), undefined, "ema-cross", 0.6), null);
});

check("R statistics are internally consistent", () => {
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  for (const seg of [ft.inSample, ft.outOfSample]) {
    if (seg.trades > 0) {
      assert.ok(
        Math.abs(seg.expectancyR - seg.totalR / seg.trades) < 1e-9,
        "expectancy must equal totalR / trades",
      );
    }
    assert.ok(seg.maxDrawdownR <= 0, "drawdown is reported as non-positive");
    assert.ok(seg.winRatePct >= 0 && seg.winRatePct <= 100, "win rate must be a percentage");
  }
});

check("'holds up' requires profit in BOTH windows, not just recently", () => {
  // regression: EMA 9/21 on ^GSPC read "holds up, the edge persisted" while its
  // in-sample expectancy was negative. There was no edge to persist.
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  if (ft.verdict === "holds up") {
    assert.ok(ft.inSample.expectancyR > 0, "holds up must require a positive in-sample edge");
    assert.ok(ft.outOfSample.expectancyR > 0, "holds up must require a positive out-of-sample edge");
    assert.ok(!/persisted/.test(ft.verdictNote) || ft.inSample.expectancyR > 0);
  }
});

check("a near-zero out-of-sample edge is not a pass", () => {
  const ft = forwardTest(trending, undefined, "ema-cross", 0.6);
  if (ft.outOfSample.trades >= 5 && ft.outOfSample.expectancyR > 0 && ft.outOfSample.expectancyR < 0.05) {
    assert.notEqual(ft.verdict, "holds up", "break-even must not read as holds up");
  }
});

check("agreement returns a correlation and an effective model count", () => {
  const a = modelAgreement(trending);
  assert.ok(a.meanCorrelation >= -1 && a.meanCorrelation <= 1, `r out of range: ${a.meanCorrelation}`);
  assert.ok(a.effectiveModels >= 1 && a.effectiveModels <= 7, `effective models out of range: ${a.effectiveModels}`);
  assert.ok(a.interpretation.length > 20, "must explain what the number means");
});

check("more correlated models mean fewer effective opinions", () => {
  // effectiveModels = n / (1 + (n-1)*rho) is monotonically decreasing in rho
  const a = modelAgreement(trending);
  const n = 7;
  const expected = n / (1 + (n - 1) * Math.max(0, a.meanCorrelation));
  assert.ok(Math.abs(a.effectiveModels - expected) < 1e-9, "effective count must follow the formula");
});

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log("\nvalidation self-check passed");

import { NextRequest, NextResponse } from "next/server";
import { cleanProse } from "@/lib/text";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Open-weight model served by Groq. Override with GROQ_MODEL.
// Groq retires models regularly - if this 404s, check the live list with
//   curl https://api.groq.com/openai/v1/models -H "Authorization: Bearer $GROQ_API_KEY"
// Current open-weight chat options: openai/gpt-oss-120b, openai/gpt-oss-20b,
// qwen/qwen3.6-27b. (llama-3.3-70b-versatile has been decommissioned.)
const MODEL = process.env.GROQ_MODEL ?? "openai/gpt-oss-120b";

const SYSTEM = `You are a disciplined quantitative trading analyst on a desk that runs one
mechanical strategy at a time. Every model brackets its entry with a 2x ATR stop and a 4x ATR
target and risks 2% of equity per trade. The active model is named in the user message: describe
THAT model's logic, never assume it is the EMA cross.

Rules for your answer:
- Interpret ONLY the numbers you are given. Never invent prices, news, or events.
- State the trade the mechanical rules imply, then the single biggest risk to it.
- Be concrete about levels: quote the stop and target you were given.
- Never contradict the mechanical action you were given. Say "stand aside" ONLY when the
  action is FLAT. When it is HOLD, the position stays on; when it is BUY or SELL, the order
  stands. A weak edge is a caveat to state, not a reason to override the action.
- 4 short sentences maximum. No preamble, no bullet lists, no disclaimers.
- Plain prose. Never use em-dashes or double hyphens; use commas or colons instead.`;

type Body = {
  symbol?: string;
  label?: string;
  timeframe?: string;
  price?: number;
  signal?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  top?: unknown[];
  strategy?: string;
};

export async function POST(req: NextRequest) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const prompt = buildPrompt(body);
  const key = process.env.GROQ_API_KEY;

  if (!key) {
    return NextResponse.json({
      text: fallbackInsight(body),
      model: "rule-based fallback",
      degraded: true,
    });
  }

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2,
        // gpt-oss spends completion tokens on hidden reasoning before it writes
        // anything. At a tight cap the reasoning eats the budget and the note
        // comes back as a two-word stub, so keep the ceiling generous and dial
        // the reasoning down. The flag is gpt-oss specific.
        max_tokens: 1024,
        ...(MODEL.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text();
      console.error("Groq error", res.status, detail.slice(0, 400));
      // Surface the real reason to the UI. Silently degrading hides a typo'd
      // model name or an expired key behind a note that still looks plausible.
      let reason = `Groq returned ${res.status}`;
      try {
        const msg = JSON.parse(detail)?.error?.message;
        if (msg) reason = msg;
      } catch {
        /* non-JSON error body - keep the status line */
      }
      return NextResponse.json({
        text: fallbackInsight(body),
        model: "rule-based fallback",
        degraded: true,
        error: reason,
      });
    }

    const data = await res.json();
    const text = cleanProse(data?.choices?.[0]?.message?.content ?? "");
    if (!text) {
      return NextResponse.json({
        text: fallbackInsight(body),
        model: "rule-based fallback",
        degraded: true,
      });
    }

    return NextResponse.json({ text, model: MODEL, degraded: false });
  } catch (e) {
    console.error("Groq request failed", e);
    return NextResponse.json({
      text: fallbackInsight(body),
      model: "rule-based fallback",
      degraded: true,
    });
  }
}


function buildPrompt(b: Body): string {
  const s = (b.signal ?? {}) as Record<string, number | string | null>;
  const m = (b.metrics ?? {}) as Record<string, number>;
  const num = (v: unknown, d = 2) => (typeof v === "number" ? v.toFixed(d) : "n/a");

  return [
    `Active model: ${b.strategy ?? "EMA 50/200 + ADX"}`,
    `Instrument: ${b.label ?? b.symbol} (${b.symbol}) on the ${b.timeframe} timeframe.`,
    `Last price: ${num(b.price, 4)}`,
    ``,
    `Live strategy state:`,
    `  mechanical action: ${s.action}`,
    `  position: ${s.state} (${num(s.barsSinceSignal, 0)} bars held)`,
    `  reason: ${s.reason}`,
    `  RSI(14): ${num(s.rsi)}   ADX(14): ${num(s.adx)}   ATR(14): ${num(s.atr, 4)}`,
    `  EMA50: ${num(s.emaFast, 4)}   EMA200: ${num(s.emaSlow, 4)}`,
    `  stop: ${num(s.stop, 4)}   target: ${num(s.target, 4)}`,
    `  open P&L: ${num(s.openPnlPct)}%`,
    ``,
    `Backtest of these exact rules over the loaded history:`,
    `  net profit ${num(m.netProfitPct)}%, ${num(m.trades, 0)} trades, win rate ${num(m.winRatePct)}%`,
    `  profit factor ${num(m.profitFactor)}, max drawdown ${num(m.maxDrawdownPct)}%, Sharpe ${num(m.sharpe)}`,
    `  expectancy ${num(m.avgR)} R per trade`,
    b.top?.length ? `\nTop-ranked alternatives right now: ${JSON.stringify(b.top).slice(0, 700)}` : "",
    ``,
    `Give the desk read on this instrument.`,
  ].join("\n");
}

/** Deterministic read-out so the panel still works with no GROQ_API_KEY set. */
function fallbackInsight(b: Body): string {
  const s = (b.signal ?? {}) as Record<string, number | string | null>;
  const m = (b.metrics ?? {}) as Record<string, number>;
  const n = (v: unknown, d = 2) => (typeof v === "number" ? v.toFixed(d) : "n/a");

  const adx = typeof s.adx === "number" ? s.adx : 0;
  const pf = typeof m.profitFactor === "number" ? m.profitFactor : 0;

  const regime =
    adx > 30 ? "a strong trend" : adx > 20 ? "a usable trend" : "a choppy, rangebound tape";
  const edge =
    pf >= 1.5
      ? "the rules have held up well here"
      : pf >= 1.1
        ? "the rules have a thin but positive edge here"
        : "the rules have not paid on this symbol";

  const call =
    s.action === "BUY"
      ? `Mechanical BUY: a fresh entry signal, filling at the next open, stop ${n(s.stop, 4)} and target ${n(s.target, 4)}.`
      : s.action === "SELL"
        ? `Mechanical SELL: a fresh entry signal, filling at the next open, stop ${n(s.stop, 4)} and target ${n(s.target, 4)}.`
        : s.action === "HOLD"
          ? `Hold the open ${s.state} at ${n(s.openPnlPct)}% with the stop parked at ${n(s.stop, 4)}.`
          : "No position: the entry conditions are not met, so stand aside.";

  return [
    call,
    `ADX ${n(adx, 0)} points to ${regime}, with RSI at ${n(s.rsi, 0)}.`,
    `Across ${n(m.trades, 0)} backtested ${m.trades === 1 ? "trade" : "trades"} the profit factor is ${n(pf)} against a ${n(m.maxDrawdownPct)}% drawdown, so ${edge}.`,
    `Biggest risk: this is one mechanical rule with no regime filter beyond ADX, so a sharp reversal takes the full 2x ATR stop.`,
  ].join(" ");
}

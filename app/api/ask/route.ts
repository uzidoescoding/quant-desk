import { NextRequest, NextResponse } from "next/server";
import { cleanProse } from "@/lib/text";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MODEL = process.env.GROQ_MODEL ?? "openai/gpt-oss-120b";

const SYSTEM = `You are a quantitative analyst sitting with a trader, answering questions about
one instrument on one timeframe. You are given the live indicator state, the mechanical signal,
and a grid of backtested models.

Rules:
- Answer ONLY from the numbers supplied. If the data does not cover the question, say so plainly
  and name what you would need. Never invent prices, news, fundamentals, or events.
- You have no knowledge of anything outside this data, including current news and macro events.
- Be specific and quantitative. Quote the actual figures you were given.
- Never tell the user what they must do with their money. Describe what the rules say and what
  the risk is, and let them decide.
- 6 sentences maximum. Plain prose, no bullet lists, no headings.
- Never use em-dashes or double hyphens; use commas or colons instead.`;

type Body = {
  question?: string;
  symbol?: string;
  label?: string;
  timeframe?: string;
  context?: Record<string, unknown>;
  signal?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  models?: unknown[];
  history?: { role: "user" | "assistant"; content: string }[];
};

export async function POST(req: NextRequest) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const question = (body.question ?? "").trim();
  if (!question) return NextResponse.json({ error: "Ask a question first." }, { status: 400 });
  if (question.length > 500) {
    return NextResponse.json({ error: "Question is too long (500 chars max)." }, { status: 400 });
  }

  const key = process.env.GROQ_API_KEY;
  if (!key) {
    return NextResponse.json({
      text: "Ask needs a Groq key. Put GROQ_API_KEY in .env.local and restart the dev server.",
      degraded: true,
    });
  }

  const facts = [
    `Instrument: ${body.label ?? body.symbol} (${body.symbol}), ${body.timeframe} bars.`,
    `Live state: ${JSON.stringify(body.context ?? {})}`,
    `Mechanical signal: ${JSON.stringify(body.signal ?? {})}`,
    `House strategy backtest: ${JSON.stringify(body.metrics ?? {})}`,
    body.models?.length ? `Model comparison grid: ${JSON.stringify(body.models).slice(0, 2500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  // Keep a short rolling history so follow-ups make sense, but cap it so a long
  // session cannot grow the prompt without bound.
  const history = (body.history ?? []).slice(-6);

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.3,
        max_tokens: 1024,
        ...(MODEL.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
        messages: [
          { role: "system", content: SYSTEM },
          { role: "system", content: `Current data:\n${facts}` },
          ...history,
          { role: "user", content: question },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text();
      let reason = `Groq returned ${res.status}`;
      try {
        reason = JSON.parse(detail)?.error?.message ?? reason;
      } catch {
        /* keep the status line */
      }
      console.error("Groq ask error", res.status, detail.slice(0, 300));
      return NextResponse.json({ text: "", error: reason, degraded: true }, { status: 200 });
    }

    const data = await res.json();
    const text = cleanProse(data?.choices?.[0]?.message?.content ?? "");
    return NextResponse.json({
      text: text || "The model returned an empty answer. Try rephrasing.",
      model: MODEL,
      degraded: false,
    });
  } catch (e) {
    console.error("Groq ask failed", e);
    return NextResponse.json({ text: "", error: "Could not reach Groq.", degraded: true });
  }
}


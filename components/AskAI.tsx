"use client";

import { useRef, useState } from "react";

export type Turn = { role: "user" | "assistant"; content: string };

const SUGGESTIONS = [
  "Is this a trend or a range right now?",
  "Why do the models disagree?",
  "Which model fits this instrument best?",
  "What would invalidate this setup?",
  "How risky is the current stop distance?",
];

export default function AskAI({
  turns,
  loading,
  error,
  onAsk,
  onClear,
}: {
  turns: Turn[];
  loading: boolean;
  error: string;
  onAsk: (q: string) => void;
  onClear: () => void;
}) {
  const [value, setValue] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  const submit = (q: string) => {
    const question = q.trim();
    if (!question || loading) return;
    onAsk(question);
    setValue("");
    requestAnimationFrame(() =>
      scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }),
    );
  };

  return (
    // h-full + flex-col lets the transcript grow to fill the column instead of
    // leaving a tall empty gap beside the model grid.
    <div className="material relative flex h-full min-h-[26rem] flex-col p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="t-title">Ask about this instrument</h3>
        {turns.length > 0 && (
          <button
            onClick={onClear}
            className="chip pressable"
            aria-label="Clear the conversation"
          >
            Clear
          </button>
        )}
      </div>

      <p className="t-caption mt-1">
        Grounded only in the live indicators, the signal and the backtest grid on this page. No
        news or fundamentals, and it will say so rather than guess.
      </p>

      {/* Transcript. flex-1 makes it absorb the spare height in the column. */}
      <div
        ref={scroller}
        className={`scroll-panel mt-3 flex-1 ${turns.length ? "" : "flex items-center justify-center"}`}
      >
        {turns.length === 0 ? (
          <div className="w-full">
            <p className="t-label mb-2">Try one of these</p>
            <div className="flex flex-col gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => submit(s)}
                  disabled={loading}
                  className="chip chip-suggest pressable"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3 pr-1">
            {turns.map((t, i) => (
              <div key={i} className={t.role === "user" ? "flex justify-end" : "flex"}>
                <div
                  className={`t-body max-w-[92%] px-3.5 py-2 ${
                    t.role === "user" ? "bubble-user" : "bubble-ai"
                  }`}
                >
                  {t.content}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex">
                <div className="bubble-ai t-body px-3.5 py-2">
                  <span className="dots">
                    <i />
                    <i />
                    <i />
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <p className="t-caption mt-2" style={{ color: "var(--warn)" }} role="alert">
          {error}
        </p>
      )}

      <form
        className="ask-bar mt-3 flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          submit(value);
        }}
      >
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Ask anything about this chart"
          maxLength={500}
          aria-label="Ask a question about this instrument"
          className="t-body min-w-0 flex-1 bg-transparent px-2 py-1.5 outline-none"
          style={{ color: "var(--text)" }}
        />
        <button
          type="submit"
          disabled={loading || !value.trim()}
          className="ask-send pressable"
          aria-label="Send question"
        >
          {loading ? "…" : "Ask"}
        </button>
      </form>
    </div>
  );
}

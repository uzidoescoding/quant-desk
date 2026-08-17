"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

export type Option = {
  value: string;
  label: string;
  note?: string;
  group?: string;
  /** Optional right-aligned text, e.g. a live price. */
  meta?: string;
};

/**
 * Custom listbox. Replaces the native <select>, whose popup is drawn by the OS
 * and cannot be themed at all.
 *
 * Keyboard contract matches the native control so nothing is lost by leaving it:
 *   Enter / Space / Down    open
 *   Up / Down               move the active option
 *   Home / End              jump to first / last
 *   Enter                   commit,  Escape  cancel,  Tab  close
 *   typing                  filters when searchable, otherwise type-ahead jumps
 */
export default function Select({
  value,
  options,
  groupOrder,
  onChange,
  label,
  searchable,
  align = "end",
  minWidth = 15,
}: {
  value: string;
  options: Option[];
  groupOrder?: string[];
  onChange: (value: string) => void;
  label: string;
  /** Defaults on when the list is long enough that scanning it is a chore. */
  searchable?: boolean;
  align?: "start" | "end";
  /** Popover min width in rem. */
  minWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typeAhead = useRef({ buffer: "", at: 0 });
  const id = useId();

  const withSearch = searchable ?? options.length > 12;
  const selected = options.find((o) => o.value === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        o.note?.toLowerCase().includes(q) ||
        o.group?.toLowerCase().includes(q),
    );
  }, [options, query]);

  /** Flat render order, grouped, so arrow keys and the DOM agree. */
  const sections = useMemo(() => {
    const byGroup = new Map<string, Option[]>();
    for (const o of filtered) {
      const g = o.group ?? "";
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g)!.push(o);
    }
    const names = [...byGroup.keys()].sort((a, b) => {
      if (!groupOrder) return 0;
      const ia = groupOrder.indexOf(a);
      const ib = groupOrder.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return names.map((name) => ({ name, items: byGroup.get(name)! }));
  }, [filtered, groupOrder]);

  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    typeAhead.current = { buffer: "", at: 0 };
  }, []);

  const commit = useCallback(
    (v: string) => {
      onChange(v);
      close();
      // Return focus to the trigger so the keyboard path is not orphaned.
      (rootRef.current?.querySelector("button") as HTMLButtonElement | null)?.focus();
    },
    [onChange, close],
  );

  // Open at the current selection, not at the top of the list.
  useEffect(() => {
    if (!open) return;
    const i = flat.findIndex((o) => o.value === value);
    setActiveIdx(i >= 0 ? i : 0);
    if (withSearch) requestAnimationFrame(() => searchRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Filtering can shrink the list under the cursor.
  useEffect(() => {
    if (activeIdx > flat.length - 1) setActiveIdx(Math.max(0, flat.length - 1));
  }, [flat.length, activeIdx]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };

    // Close when the PAGE scrolls, so the popover never floats away from its
    // trigger. It must not react to scrolls from anywhere else: a capturing
    // listener also caught this listbox's own scrollIntoView and the live
    // chart's internal scrolling, which slammed the menu shut on open.
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t === document || t === document.documentElement || t === document.body) close();
    };

    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }

    switch (e.key) {
      case "Escape":
        e.preventDefault();
        close();
        return;
      case "Tab":
        close();
        return;
      case "ArrowDown":
        e.preventDefault();
        setActiveIdx((i) => Math.min(i + 1, flat.length - 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        setActiveIdx((i) => Math.max(i - 1, 0));
        return;
      case "Home":
        e.preventDefault();
        setActiveIdx(0);
        return;
      case "End":
        e.preventDefault();
        setActiveIdx(flat.length - 1);
        return;
      case "Enter":
        e.preventDefault();
        if (flat[activeIdx]) commit(flat[activeIdx].value);
        return;
    }

    // Type-ahead only when there is no search field to type into.
    if (!withSearch && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      const now = Date.now();
      const t = typeAhead.current;
      t.buffer = now - t.at > 800 ? e.key : t.buffer + e.key;
      t.at = now;
      const i = flat.findIndex((o) => o.label.toLowerCase().startsWith(t.buffer.toLowerCase()));
      if (i >= 0) setActiveIdx(i);
    }
  };

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={`${id}-list`}
        aria-label={label}
        onClick={() => (open ? close() : setOpen(true))}
        className="sel-trigger pressable"
      >
        <span className="truncate">{selected?.label ?? "Select"}</span>
        <svg
          className={`sel-caret ${open ? "sel-caret-open" : ""}`}
          width="10"
          height="6"
          viewBox="0 0 10 6"
          aria-hidden
        >
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div
          className={`sel-pop ${align === "end" ? "right-0" : "left-0"}`}
          style={{ minWidth: `${minWidth}rem` }}
        >
          {withSearch && (
            <div className="sel-search">
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                placeholder="Search"
                aria-label={`Search ${label}`}
                className="t-body w-full bg-transparent outline-none"
                style={{ color: "var(--text)" }}
              />
            </div>
          )}

          <div
            ref={listRef}
            id={`${id}-list`}
            role="listbox"
            aria-label={label}
            aria-activedescendant={flat[activeIdx] ? `${id}-opt-${activeIdx}` : undefined}
            className="scroll-panel max-h-80 py-1"
          >
            {sections.map((section) => (
              <div key={section.name || "_"}>
                {section.name && <div className="sel-group">{section.name}</div>}
                {section.items.map((o) => {
                  const idx = flat.indexOf(o);
                  const isSelected = o.value === value;
                  return (
                    <div
                      key={o.value}
                      id={`${id}-opt-${idx}`}
                      data-idx={idx}
                      role="option"
                      aria-selected={isSelected}
                      onPointerEnter={() => setActiveIdx(idx)}
                      onClick={() => commit(o.value)}
                      className={`sel-opt ${idx === activeIdx ? "sel-opt-active" : ""}`}
                    >
                      <span className="sel-check" aria-hidden>
                        {isSelected ? "✓" : ""}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="sel-opt-label">{o.label}</span>
                        {o.note && <span className="sel-opt-note">{o.note}</span>}
                      </span>
                      {o.meta && <span className="sel-opt-meta tnum">{o.meta}</span>}
                    </div>
                  );
                })}
              </div>
            ))}

            {flat.length === 0 && <p className="t-caption px-3 py-3">No matches for “{query}”.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

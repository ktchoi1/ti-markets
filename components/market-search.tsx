"use client";

import { useEffect, useRef } from "react";

export function MarketSearch({ query, view }: { query: string; view?: string }) {
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  return (
    <form className="market-search-form" action="/markets" method="get">
      {view && view !== "trending" ? <input type="hidden" name="view" value={view} /> : null}
      <input
        key={query}
        className="market-search"
        name="q"
        type="search"
        defaultValue={query}
        placeholder="Search markets"
        aria-label="Search markets"
        autoComplete="off"
        onChange={(event) => {
          const form = event.currentTarget.form;
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => form?.requestSubmit(), 250);
        }}
      />
    </form>
  );
}
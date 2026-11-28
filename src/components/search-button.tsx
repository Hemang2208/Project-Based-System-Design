"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileText, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { SearchRecord } from "@/lib/types";
import { cn } from "@/lib/utils";

type SearchEngine = {
  search: (query: string) => { item: SearchRecord }[];
};

function snippetFor(text: string, query: string): string {
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  const start = index < 0 ? 0 : Math.max(0, index - 70);
  const end = Math.min(text.length, start + 190);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export function SearchButton() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [engine, setEngine] = React.useState<SearchEngine | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const openSearch = React.useCallback(() => {
    setQuery("");
    setActiveIndex(0);
    if (!engine) setLoading(true);
    setOpen(true);
  }, [engine]);

  const closeSearch = React.useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
      setActiveIndex(0);
    }
  }, []);

  React.useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onShortcut);
    window.addEventListener("handbook:open-search", openSearch);
    return () => {
      window.removeEventListener("keydown", onShortcut);
      window.removeEventListener("handbook:open-search", openSearch);
    };
  }, [openSearch]);

  React.useEffect(() => {
    if (!open || engine) return;
    let cancelled = false;

    Promise.all([
      fetch("/search-index.json").then((response) => {
        if (!response.ok) throw new Error("Search index unavailable");
        return response.json() as Promise<SearchRecord[]>;
      }),
      import("fuse.js").then((module) => module.default),
    ])
      .then(([data, Fuse]) => {
        if (cancelled) return;
        setEngine(
          new Fuse(data, {
            keys: [
              { name: "guideTitle", weight: 0.3 },
              { name: "sectionTitle", weight: 0.35 },
              { name: "text", weight: 0.3 },
              { name: "categoryTitle", weight: 0.05 },
            ],
            threshold: 0.38,
            ignoreLocation: true,
            includeScore: true,
          }) as SearchEngine,
        );
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, engine]);

  React.useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  const results = React.useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed || !engine) return [];
    return engine.search(trimmed).slice(0, 12);
  }, [query, engine]);

  const goTo = (record: SearchRecord) => {
    closeSearch(false);
    router.push(`${record.href}#${record.sectionId}`);
  };

  return (
    <>
      <Button
        variant="outline"
        className="h-9 w-full justify-start gap-2 text-muted-foreground md:w-56"
        onClick={openSearch}
        aria-label="Search all guides and sections"
      >
        <Search aria-hidden="true" />
        <span className="hidden sm:inline">Search guides…</span>
        <kbd className="ml-auto hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
          ⌘K
        </kbd>
      </Button>

      <Dialog open={open} onOpenChange={closeSearch}>
        <DialogContent className="top-[12%] max-w-2xl translate-y-0 p-0">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle className="flex items-center gap-2">
              <Search className="size-4 text-muted-foreground" aria-hidden="true" />
              Search the handbook
            </DialogTitle>
            <DialogDescription>
              Search all 25 guides and 400 sections. Use ↑ ↓ to move, Enter to open.
            </DialogDescription>
          </DialogHeader>

          <div className="px-5 py-4">
            <Input
              ref={inputRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex((index) =>
                    Math.min(index + 1, Math.max(results.length - 1, 0)),
                  );
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex((index) => Math.max(index - 1, 0));
                }
                if (event.key === "Enter" && results[activeIndex]) {
                  event.preventDefault();
                  goTo(results[activeIndex].item);
                }
              }}
              placeholder="Try “replication lag”, “idempotency” or “presence”"
              aria-label="Search query"
              aria-controls="search-results"
            />
          </div>

          <div
            id="search-results"
            className="max-h-[55vh] overflow-y-auto border-t border-border px-2 py-2"
            role="listbox"
            aria-label="Search results"
          >
            {loading && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                Loading search index…
              </p>
            )}
            {!loading && query.trim() && results.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                No matches. Try a shorter term or a section title.
              </p>
            )}
            {!loading && !query.trim() && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                Start typing to search across all guides and sections.
              </p>
            )}
            {results.map(({ item }, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => goTo(item)}
                className={cn(
                  "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors",
                  index === activeIndex ? "bg-accent" : "hover:bg-accent/60",
                )}
              >
                <FileText
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {item.guideTitle}
                    <span className="text-xs font-normal text-muted-foreground">
                      {item.sectionTitle}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {snippetFor(item.text, query.trim())}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">
                  {item.categoryTitle.replace("Backend & ", "")}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

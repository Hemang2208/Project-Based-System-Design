"use client";

import { List } from "lucide-react";

import { cn } from "@/lib/utils";

export type TocItem = {
  number: number;
  title: string;
  id: string;
};

export function GuideToc({
  items,
  activeId,
  hiddenIds,
  onSelect,
}: {
  items: TocItem[];
  activeId: string | null;
  hiddenIds: Set<string>;
  onSelect: (id: string) => void;
}) {
  return (
    <nav aria-label="On this page" className="sticky top-20 space-y-3">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <List className="size-3.5" aria-hidden="true" />
        On this page
      </div>
      <ol className="flex flex-col border-l border-border">
        {items.map((item) => {
          const active = item.id === activeId;
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={active ? "location" : undefined}
                className={cn(
                  "-ml-px block w-full border-l py-1.5 pl-3 text-left text-[12px] leading-snug transition-colors",
                  active
                    ? "border-foreground font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                  hiddenIds.has(item.id) && "italic opacity-70",
                )}
              >
                <span className="mr-1.5 font-mono text-[10px]">
                  {String(item.number).padStart(2, "0")}
                </span>
                {item.title}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

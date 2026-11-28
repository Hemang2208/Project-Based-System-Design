"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";

import { AboutCredit } from "@/components/site-credits";
import { cn } from "@/lib/utils";

export type SidebarCategory = {
  folder: string;
  title: string;
  number: string;
  guides: { title: string; href: string; order: number }[];
};

export function SidebarNav({
  categories,
  onNavigate,
}: {
  categories: SidebarCategory[];
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});

  return (
    <nav
      aria-label="Handbook guides"
      className="flex min-h-full flex-1 flex-col gap-5"
    >
      <div className="flex flex-col gap-1">
        <Link
          href="/"
          onClick={onNavigate}
          className={cn(
            "rounded-md px-2 py-1.5 text-sm font-medium transition-colors hover:bg-accent",
            pathname === "/" && "bg-accent text-foreground",
          )}
        >
          Overview
        </Link>
        <Link
          href="/learning-path"
          onClick={onNavigate}
          className={cn(
            "rounded-md px-2 py-1.5 text-sm font-medium transition-colors hover:bg-accent",
            pathname === "/learning-path" && "bg-accent text-foreground",
          )}
        >
          Learning path
        </Link>
        <Link
          href="/tools/capacity-calculator"
          onClick={onNavigate}
          className={cn(
            "rounded-md px-2 py-1.5 text-sm font-medium transition-colors hover:bg-accent",
            pathname === "/tools/capacity-calculator" && "bg-accent text-foreground",
          )}
        >
          Capacity calculator
        </Link>
      </div>

      {categories.map((category) => {
        const isActive = category.guides.some(
          (guide) => guide.href === pathname,
        );
        const isCollapsed = collapsed[category.folder] ?? !isActive;

        return (
          <section key={category.folder} aria-label={category.title}>
            <button
              type="button"
              onClick={() =>
                setCollapsed((current) => ({
                  ...current,
                  [category.folder]: !isCollapsed,
                }))
              }
              aria-expanded={!isCollapsed}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronRight
                className={cn(
                  "size-3.5 transition-transform",
                  !isCollapsed && "rotate-90",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{category.title}</span>
              <span className="ml-auto font-mono text-[10px] normal-case tracking-normal">
                {category.guides.length}
              </span>
            </button>

            {!isCollapsed && (
              <ul className="mt-1 flex flex-col border-l border-border pl-2">
                {category.guides.map((guide) => (
                  <li key={guide.href}>
                    <Link
                      href={guide.href}
                      onClick={onNavigate}
                      aria-current={guide.href === pathname ? "page" : undefined}
                      className={cn(
                        "flex items-start gap-2 rounded-md px-2 py-1.5 text-[13px] leading-snug text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                        guide.href === pathname &&
                          "bg-accent font-medium text-foreground",
                        isActive && guide.href !== pathname && "text-foreground/80",
                      )}
                    >
                      <span className="mt-px font-mono text-[10px] text-muted-foreground">
                        {String(guide.order).padStart(2, "0")}
                      </span>
                      <span>{guide.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <AboutCredit onNavigate={onNavigate} />
    </nav>
  );
}

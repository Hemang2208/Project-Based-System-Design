"use client";

import * as React from "react";
import Link from "next/link";
import { Menu, Moon, Sun } from "lucide-react";

import { SearchButton } from "@/components/search-button";
import { SidebarNav, type SidebarCategory } from "@/components/sidebar-nav";
import { SiteFooter } from "@/components/site-credits";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

export function AppShell({
  categories,
  children,
}: {
  categories: SidebarCategory[];
  children: React.ReactNode;
}) {
  const { theme, toggleTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = React.useState(false);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur-lg">
        <div className="mx-auto flex h-14 w-full max-w-[1600px] items-center gap-3 px-4">
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                aria-label="Open navigation menu"
              >
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="overflow-y-auto">
              <SheetTitle className="sr-only">Handbook navigation</SheetTitle>
              <SheetDescription className="sr-only">
                Browse all guide categories and tools.
              </SheetDescription>
              <div className="mb-2 flex items-center gap-2 px-2">
                <span className="grid size-7 place-items-center rounded-md bg-foreground text-xs font-bold text-background">
                  SD
                </span>
                <span className="text-sm font-semibold tracking-tight">
                  System Design Handbook
                </span>
              </div>
              <SidebarNav
                categories={categories}
                onNavigate={() => setMobileOpen(false)}
              />
            </SheetContent>
          </Sheet>

          <Link href="/" className="flex items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-md bg-foreground text-[11px] font-bold text-background">
              SD
            </span>
            <span className="hidden text-sm font-semibold tracking-tight sm:inline">
              System Design Handbook
            </span>
          </Link>

          <nav
            aria-label="Main navigation"
            className="ml-4 hidden items-center gap-1 text-sm text-muted-foreground xl:flex"
          >
            <Link className="rounded-md px-2 py-1.5 hover:text-foreground" href="/learning-path">
              Learning path
            </Link>
            <Link
              className="rounded-md px-2 py-1.5 hover:text-foreground"
              href="/tools/capacity-calculator"
            >
              Calculator
            </Link>
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <SearchButton />
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            >
              {theme === "dark" ? (
                <Sun aria-hidden="true" />
              ) : (
                <Moon aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1600px] flex-1">
        <aside
          aria-label="Guide sidebar"
          className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-64 shrink-0 flex-col overflow-y-auto border-r border-border px-4 py-6 lg:flex"
        >
          <SidebarNav categories={categories} />
        </aside>

        <main className="min-w-0 flex-1">{children}</main>
      </div>

      <SiteFooter />
    </div>
  );
}

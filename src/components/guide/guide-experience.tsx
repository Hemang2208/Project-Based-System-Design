"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  ChevronRight,
  CircleCheck,
  Eye,
  EyeOff,
} from "lucide-react";

import { DrillTimer } from "@/components/guide/drill-timer";
import { Flashcards } from "@/components/guide/flashcards";
import { MermaidEnhancer } from "@/components/guide/mermaid";
import { ScalingViewer } from "@/components/guide/scaling-viewer";
import { GuideToc, type TocItem } from "@/components/guide/toc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { usePersistentState, useProgress } from "@/lib/client-state";
import { DISCLAIMER } from "@/lib/site";
import type { Flashcard, ScalingStage } from "@/lib/types";
import { cn } from "@/lib/utils";

export type GuideViewSection = TocItem & {
  html: string;
};

export type GuideNavItem = {
  title: string;
  href: string;
};

export type GuideView = {
  title: string;
  category: string;
  categoryTitle: string;
  href: string;
  description: string;
  readingTime: number;
  tags: string[];
  introHtml: string;
  sections: GuideViewSection[];
  scalingStages: ScalingStage[];
  flashcards: Flashcard[];
};

export function GuideExperience({
  guide,
  previous,
  next,
}: {
  guide: GuideView;
  previous: GuideNavItem | undefined;
  next: GuideNavItem | undefined;
}) {
  const articleRef = React.useRef<HTMLDivElement>(null);
  const practiceState = usePersistentState<boolean>(
    `phb:practice:${guide.href}`,
    false,
  );
  const revealedState = usePersistentState<string[]>(
    `phb:revealed:${guide.href}`,
    [],
  );
  const progress = useProgress();
  const [activeId, setActiveId] = React.useState<string | null>(
    guide.sections[0]?.id ?? null,
  );
  const [showFlashcards, setShowFlashcards] = React.useState(false);

  const practiceMode = practiceState.value;
  const revealed = new Set(revealedState.value);
  const hiddenIds = new Set(
    guide.sections
      .filter((section) => practiceMode && section.number >= 3 && !revealed.has(section.id))
      .map((section) => section.id),
  );

  const revealSection = (id: string) => {
    revealedState.update((current) =>
      current.includes(id) ? current : [...current, id],
    );
  };

  React.useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort(
            (a, b) => a.boundingClientRect.top - b.boundingClientRect.top,
          );
        if (visible[0]) setActiveId(visible[0].target.id);
      },
      { rootMargin: "-96px 0px -68% 0px", threshold: 0 },
    );

    for (const section of guide.sections) {
      const element = document.getElementById(section.id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [guide.sections, revealedState.value, practiceMode]);

  const jumpTo = (id: string) => {
    if (hiddenIds.has(id)) revealSection(id);
    window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      window.history.replaceState(null, "", `#${id}`);
      setActiveId(id);
    }, hiddenIds.has(id) ? 60 : 0);
  };

  const markedComplete = progress.isComplete(guide.href);
  const bookmarked = progress.isBookmarked(guide.href);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <nav aria-label="Breadcrumb" className="mb-6 text-xs text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link href="/" className="hover:text-foreground">
              Handbook
            </Link>
          </li>
          <ChevronRight className="size-3" aria-hidden="true" />
          <li>
            <span>{guide.categoryTitle}</span>
          </li>
          <ChevronRight className="size-3" aria-hidden="true" />
          <li aria-current="page" className="text-foreground">
            {guide.title}
          </li>
        </ol>
      </nav>

      <header className="mb-8 border-b border-border pb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline">{guide.categoryTitle}</Badge>
              <span>{guide.readingTime} min read</span>
              <span aria-hidden="true">·</span>
              <span>{guide.sections.length} sections</span>
            </div>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
              {guide.title}
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              {guide.description}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={bookmarked ? "secondary" : "outline"}
              size="sm"
              onClick={() => progress.toggleBookmark(guide.href)}
              aria-pressed={bookmarked}
              aria-label={bookmarked ? "Remove bookmark" : "Bookmark this guide"}
            >
              <Bookmark
                className={cn(bookmarked && "fill-current")}
                aria-hidden="true"
              />
              {bookmarked ? "Bookmarked" : "Bookmark"}
            </Button>
            <Button
              type="button"
              variant={markedComplete ? "secondary" : "outline"}
              size="sm"
              onClick={() => progress.toggleCompleted(guide.href)}
              aria-pressed={markedComplete}
            >
              {markedComplete ? (
                <CircleCheck aria-hidden="true" />
              ) : (
                <Check aria-hidden="true" />
              )}
              {markedComplete ? "Completed" : "Mark complete"}
            </Button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {guide.tags.map((tag) => (
            <Badge key={tag} variant="secondary" className="font-normal">
              {tag}
            </Badge>
          ))}
        </div>

        <p className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
          {DISCLAIMER}
        </p>
      </header>

      <div className="mb-8 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
          <div className="flex items-center gap-3">
            {practiceMode ? (
              <EyeOff className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Eye className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            <div>
              <label htmlFor="practice-mode" className="text-sm font-medium">
                Practice Mode
              </label>
              <p className="text-xs text-muted-foreground">
                Show only sections 1–2; reveal the rest one at a time.
              </p>
            </div>
          </div>
          <Switch
            id="practice-mode"
            checked={practiceMode}
            onCheckedChange={practiceState.update}
            aria-label="Toggle practice mode"
          />
        </Card>
        <DrillTimer />
      </div>

      <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_14rem]">
        <div ref={articleRef} className="min-w-0 max-w-3xl">
          {guide.introHtml && (
            <div
              className="guide-prose mb-8"
              dangerouslySetInnerHTML={{ __html: guide.introHtml }}
            />
          )}

          {guide.sections.map((section) => {
            const hidden = hiddenIds.has(section.id);
            const showScaling = section.number === 10;

            return (
              <React.Fragment key={section.id}>
                {hidden ? (
                  <section
                    id={section.id}
                    className="mb-8 scroll-mt-24 rounded-xl border border-dashed border-border bg-muted/30 p-5"
                  >
                    <h2 className="text-lg font-semibold tracking-tight">
                      {section.number}. {section.title}
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Hidden for practice. Attempt this section before revealing it.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      className="mt-4"
                      onClick={() => revealSection(section.id)}
                      aria-label={`Reveal section ${section.number}: ${section.title}`}
                    >
                      <Eye aria-hidden="true" />
                      Reveal section
                    </Button>
                  </section>
                ) : (
                  <div
                    className="guide-prose"
                    dangerouslySetInnerHTML={{ __html: section.html }}
                  />
                )}
                {showScaling && <div className="my-8"><ScalingViewer stages={guide.scalingStages} /></div>}
              </React.Fragment>
            );
          })}

          <div className="my-8">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowFlashcards((current) => !current)}
              aria-expanded={showFlashcards}
              aria-controls="guide-flashcards"
            >
              {showFlashcards ? "Hide" : "Review"} flashcards ({guide.flashcards.length})
            </Button>
            {showFlashcards && (
              <div id="guide-flashcards" className="mt-4">
                <Flashcards cards={guide.flashcards} />
              </div>
            )}
          </div>

          <nav
            aria-label="Previous and next guide"
            className="mt-10 grid gap-3 border-t border-border pt-6 sm:grid-cols-2"
          >
            {previous ? (
              <Link
                href={previous.href}
                className="group rounded-xl border border-border p-4 transition-colors hover:bg-accent"
              >
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <ArrowLeft className="size-3" aria-hidden="true" />
                  Previous
                </span>
                <span className="mt-1 block text-sm font-medium group-hover:underline">
                  {previous.title}
                </span>
              </Link>
            ) : (
              <span />
            )}
            {next && (
              <Link
                href={next.href}
                className="group rounded-xl border border-border p-4 text-right transition-colors hover:bg-accent sm:col-start-2"
              >
                <span className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
                  Next
                  <ArrowRight className="size-3" aria-hidden="true" />
                </span>
                <span className="mt-1 block text-sm font-medium group-hover:underline">
                  {next.title}
                </span>
              </Link>
            )}
          </nav>
        </div>

        <aside aria-label="Guide table of contents" className="hidden xl:block">
          <GuideToc
            items={guide.sections}
            activeId={activeId}
            hiddenIds={hiddenIds}
            onSelect={jumpTo}
          />
        </aside>
      </div>

      <MermaidEnhancer
        rootRef={articleRef}
        dependency={`${guide.href}:${revealedState.value.join(",")}`}
      />
    </div>
  );
}

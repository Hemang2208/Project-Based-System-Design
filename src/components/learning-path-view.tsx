"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Clock, ExternalLink } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { useProgress } from "@/lib/client-state";
import type { LearningPathGroup } from "@/lib/types";

export type LearningPathGuide = {
  title: string;
  href: string;
  categoryTitle: string;
  readingTime: number;
};

export type LearningPathSection = LearningPathGroup & {
  guides: LearningPathGuide[];
};

export function LearningPathView({
  sections,
}: {
  sections: LearningPathSection[];
}) {
  const progress = useProgress();
  const guides = sections.flatMap((section) => section.guides);
  const completedCount = guides.filter((guide) =>
    progress.isComplete(guide.href),
  ).length;
  const percent = guides.length
    ? Math.round((completedCount / guides.length) * 100)
    : 0;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 lg:py-14">
      <header className="mb-8">
        <Badge variant="outline" className="mb-4">
          Recommended order
        </Badge>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
          Learning path
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          25 guides in six stages. Check guides as you finish them; progress is
          saved in this browser only — no login, no account, no server.
        </p>

        <div className="mt-6 rounded-xl border border-border bg-card p-4">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="font-medium">Overall progress</span>
            <span className="font-mono text-muted-foreground">
              {progress.hydrated ? completedCount : 0} / {guides.length} guides · {progress.hydrated ? percent : 0}%
            </span>
          </div>
          <Progress
            value={progress.hydrated ? percent : 0}
            aria-label="Learning path progress"
          />
          <div className="mt-3 flex items-center gap-2">
            <p className="text-xs text-muted-foreground">
              Completion is shared with the “Mark complete” button on each guide.
            </p>
            {completedCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => {
                  for (const guide of guides) {
                    if (progress.isComplete(guide.href)) {
                      progress.toggleCompleted(guide.href);
                    }
                  }
                }}
              >
                Clear progress
              </Button>
            )}
          </div>
        </div>
      </header>

      <div className="space-y-10">
        {sections.map((section, sectionIndex) => (
          <section key={section.name} aria-labelledby={`stage-${sectionIndex}`}>
            <div className="mb-4">
              <h2
                id={`stage-${sectionIndex}`}
                className="flex items-center gap-2 text-xl font-semibold tracking-tight"
              >
                <span className="font-mono text-xs text-muted-foreground">
                  {String(sectionIndex + 1).padStart(2, "0")}
                </span>
                {section.name}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {section.description}
              </p>
            </div>

            <ol className="grid gap-3 md:grid-cols-2">
              {section.guides.map((guide) => {
                const step = guides.indexOf(guide) + 1;
                const done = progress.isComplete(guide.href);
                return (
                  <li key={guide.href}>
                    <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:bg-accent/40">
                      <Checkbox
                        id={`check-${guide.href}`}
                        checked={done}
                        onCheckedChange={() => progress.toggleCompleted(guide.href)}
                        aria-label={`Mark ${guide.title} as completed`}
                        className="mt-1"
                      />
                      <div className="min-w-0 flex-1">
                        <label
                          htmlFor={`check-${guide.href}`}
                          className="flex cursor-pointer items-start justify-between gap-2"
                        >
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {String(step).padStart(2, "0")}
                            </span>
                            <span
                              className={`text-sm font-medium leading-snug ${done ? "text-muted-foreground line-through" : ""}`}
                            >
                              {guide.title}
                            </span>
                          </span>
                          {done && (
                            <Check
                              className="size-3.5 shrink-0 text-emerald-600"
                              aria-hidden="true"
                            />
                          )}
                        </label>
                        <div className="mt-1.5 flex items-center gap-2 pl-6 text-[11px] text-muted-foreground">
                          <span>{guide.categoryTitle}</span>
                          <span aria-hidden="true">·</span>
                          <span className="flex items-center gap-1">
                            <Clock className="size-3" aria-hidden="true" />
                            {guide.readingTime} min
                          </span>
                          <Link
                            href={guide.href}
                            className="ml-auto flex items-center gap-1 hover:text-foreground"
                          >
                            Open
                            <ExternalLink className="size-3" aria-hidden="true" />
                          </Link>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}

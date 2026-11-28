import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Calculator,
  Check,
  Clock,
  GitBranch,
  Layers,
  ListChecks,
  Search,
  ShieldCheck,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAllGuides, getCategories } from "@/lib/content";
import {
  CONVENTIONS,
  DISCLAIMER,
  PRACTICE_STEPS,
  PREREQUISITES,
  SITE_DESCRIPTION,
} from "@/lib/site";

export const metadata: Metadata = {
  title: { absolute: "Project-Based System Design Handbook" },
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
};

const conventionVariants = ["success", "info", "purple"] as const;

export default function HomePage() {
  const categories = getCategories();
  const guideCount = getAllGuides().length;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 lg:py-14">
      <section className="relative overflow-hidden rounded-2xl border border-border bg-gradient-to-b from-muted/60 to-background px-5 py-10 sm:px-10 sm:py-14">
        <div className="pointer-events-none absolute -right-20 -top-24 size-72 rounded-full bg-foreground/5 blur-3xl" />
        <div className="relative max-w-3xl">
          <Badge variant="outline" className="mb-5">
            Fresher → 3 years SDE · Backend · Full-stack
          </Badge>
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
            Project-Based System Design Handbook
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
            {SITE_DESCRIPTION} Every guide uses the same 16 sections, a 50 → 5M
            scaling story, and interview follow-ups you can rehearse aloud.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link href="/learning-path">
                Start the 25-step path
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link href={categories[0].guides[0].href}>Read a guide</Link>
            </Button>
          </div>
          <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <BookOpen className="size-3.5" aria-hidden="true" />
              {guideCount} guides
            </span>
            <span className="flex items-center gap-1.5">
              <Layers className="size-3.5" aria-hidden="true" />
              {categories.length} folders
            </span>
            <span className="flex items-center gap-1.5">
              <ListChecks className="size-3.5" aria-hidden="true" />
              16 sections per guide
            </span>
            <span className="flex items-center gap-1.5">
              <Search className="size-3.5" aria-hidden="true" />
              Press ⌘K / Ctrl+K to search
            </span>
          </div>
        </div>
      </section>

      <div className="mt-6 flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 p-4 text-sm text-amber-950 dark:text-amber-100">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong>Disclaimer:</strong> {DISCLAIMER}
        </p>
      </div>

      <section aria-labelledby="folders-heading" className="mt-14">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="folders-heading" className="text-2xl font-semibold tracking-tight">
              Folder structure
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Five tracks, each with a focused set of interview exercises.
            </p>
          </div>
          <Badge variant="secondary">source: five Markdown folders</Badge>
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {categories.map((category) => (
            <Card key={category.folder} className="flex h-full flex-col">
              <CardHeader>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <code className="rounded bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground">
                    {category.folder}/
                  </code>
                  <Badge variant="outline">{category.guides.length} guides</Badge>
                </div>
                <CardTitle className="text-lg">{category.title}</CardTitle>
                <CardDescription>{category.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col justify-between gap-4">
                <div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <strong className="text-foreground">Topics:</strong>{" "}
                    {category.topics}
                  </p>
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    <strong className="text-foreground">Teaches:</strong>{" "}
                    {category.teaches}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {category.guides.slice(0, 3).map((guide) => (
                    <Link
                      key={guide.href}
                      href={guide.href}
                      className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      {guide.title}
                    </Link>
                  ))}
                  {category.guides.length > 3 && (
                    <span className="px-2 py-1 text-[11px] text-muted-foreground">
                      +{category.guides.length - 3} more
                    </span>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-14 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Check className="size-4 text-muted-foreground" aria-hidden="true" />
              Prerequisites
            </CardTitle>
            <CardDescription>What to know before starting.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2.5 text-sm text-muted-foreground">
              {PREREQUISITES.map((item) => (
                <li key={item} className="flex gap-2.5">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-foreground/60" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <GitBranch className="size-4 text-muted-foreground" aria-hidden="true" />
              How to practise
            </CardTitle>
            <CardDescription>
              Read, close the file, attempt it yourself.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="space-y-2.5 text-sm text-muted-foreground">
              {PRACTICE_STEPS.map((step, index) => (
                <li key={step} className="flex gap-3">
                  <span className="grid size-5 shrink-0 place-items-center rounded-md bg-muted font-mono text-[10px] text-foreground">
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="conventions-heading" className="mt-14">
        <h2 id="conventions-heading" className="text-2xl font-semibold tracking-tight">
          Conventions
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Each stage is labelled by how far you would actually take it.
        </p>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {CONVENTIONS.map((convention, index) => (
            <Card key={convention.label} className="p-4">
              <Badge variant={conventionVariants[index]} className="font-mono">
                {convention.label}
              </Badge>
              <p className="mt-3 text-sm text-muted-foreground">
                {convention.description}
              </p>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-14 grid gap-4 sm:grid-cols-2">
        <Card className="bg-foreground text-background">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Clock className="size-4" aria-hidden="true" />
              Interview drills
            </CardTitle>
            <CardDescription className="text-background/70">
              Toggle Practice Mode on any guide to hide sections 3–16, then run a
              20–25 minute timer.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="secondary">
              <Link href="/learning-path">
                Open learning path
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Calculator className="size-4 text-muted-foreground" aria-hidden="true" />
              Capacity calculator
            </CardTitle>
            <CardDescription>
              Turn DAU, request rates, payload size and retention into QPS,
              bandwidth and storage, with every step shown.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link href="/tools/capacity-calculator">
                Open calculator
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

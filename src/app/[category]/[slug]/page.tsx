import type { Metadata } from "next";
import { notFound } from "next/navigation";

import {
  GuideExperience,
  type GuideView,
} from "@/components/guide/guide-experience";
import renderedContent from "@/generated/rendered-content.json";
import {
  getAdjacentGuides,
  getGuide,
  getGuideParams,
} from "@/lib/content";
import { SITE_NAME, SITE_URL } from "@/lib/site";

type RenderedGuide = {
  introHtml: string;
  sections: { id: string; html: string }[];
};

const rendered = renderedContent as Record<string, RenderedGuide>;

type GuidePageProps = {
  params: Promise<{ category: string; slug: string }>;
};

export function generateStaticParams() {
  return getGuideParams();
}

export async function generateMetadata({
  params,
}: GuidePageProps): Promise<Metadata> {
  const { category, slug } = await params;
  const guide = getGuide(category, slug);
  if (!guide) return { title: "Guide not found" };

  const title = guide.title;
  return {
    title,
    description: guide.description,
    keywords: guide.tags,
    alternates: { canonical: guide.href },
    openGraph: {
      type: "article",
      title,
      description: guide.description,
      url: `${SITE_URL}${guide.href}`,
      siteName: SITE_NAME,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: guide.description,
    },
  };
}

export default async function GuidePage({ params }: GuidePageProps) {
  const { category, slug } = await params;
  const guide = getGuide(category, slug);
  if (!guide) notFound();

  const renderedGuide = rendered[`${guide.category}/${guide.fileSlug}`];
  if (!renderedGuide) notFound();

  const view: GuideView = {
    title: guide.title,
    category: guide.category,
    categoryTitle: guide.categoryTitle,
    href: guide.href,
    description: guide.description,
    readingTime: guide.readingTime,
    tags: guide.tags,
    introHtml: renderedGuide.introHtml,
    sections: guide.sections.map((section, index) => ({
      number: section.number,
      title: section.title,
      id: section.id,
      html: renderedGuide.sections[index]?.html ?? "",
    })),
    scalingStages: guide.scalingStages,
    flashcards: guide.flashcards,
  };

  const { previous, next } = getAdjacentGuides(guide.href);

  return (
    <GuideExperience
      guide={view}
      previous={previous ? { title: previous.title, href: previous.href } : undefined}
      next={next ? { title: next.title, href: next.href } : undefined}
    />
  );
}

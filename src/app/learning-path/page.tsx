import type { Metadata } from "next";

import {
  LearningPathView,
  type LearningPathSection,
} from "@/components/learning-path-view";
import { getGuideBySourcePath } from "@/lib/content";
import { LEARNING_PATH_GROUPS } from "@/lib/learning-path";
import { SITE_DESCRIPTION } from "@/lib/site";

export const metadata: Metadata = {
  title: "Learning path",
  description: `A 25-step order for studying ${SITE_DESCRIPTION.toLowerCase()}`,
  alternates: { canonical: "/learning-path" },
};

export default function LearningPathPage() {
  const sections: LearningPathSection[] = LEARNING_PATH_GROUPS.map((group) => ({
    name: group.name,
    description: group.description,
    files: group.files,
    guides: group.files
      .map((file) => getGuideBySourcePath(file))
      .filter((guide) => guide !== undefined)
      .map((guide) => ({
        title: guide.title,
        href: guide.href,
        categoryTitle: guide.categoryTitle,
        readingTime: guide.readingTime,
      })),
  }));

  return <LearningPathView sections={sections} />;
}

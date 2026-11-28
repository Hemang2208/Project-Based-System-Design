export type GuideSection = {
  number: number;
  title: string;
  id: string;
  markdown: string;
  bodyMarkdown: string;
  wordCount: number;
};

export type ScalingStage = {
  users: string;
  traffic: string;
  bottleneck: string;
  change: string;
  tradeoff: string;
};

export type Flashcard = {
  id: string;
  kind: "question" | "note";
  front: string;
  back: string;
  source: string;
};

export type GuideSummary = {
  category: string;
  categoryFolder: string;
  categoryTitle: string;
  categoryNumber: string;
  slug: string;
  fileSlug: string;
  order: number;
  title: string;
  fullTitle: string;
  description: string;
  readingTime: number;
  tags: string[];
  related: string[];
  sourcePath: string;
  href: string;
};

export type Guide = GuideSummary & {
  introMarkdown: string;
  sections: GuideSection[];
  scalingStages: ScalingStage[];
  flashcards: Flashcard[];
};

export type CategoryMeta = {
  folder: string;
  title: string;
  number: string;
  description: string;
  topics: string;
  teaches: string;
};

export type Category = CategoryMeta & {
  guides: GuideSummary[];
};

export type LearningPathGroup = {
  name: string;
  description: string;
  files: string[];
};

export type SearchRecord = {
  id: string;
  guideTitle: string;
  category: string;
  categoryTitle: string;
  href: string;
  sectionTitle: string;
  sectionId: string;
  text: string;
};

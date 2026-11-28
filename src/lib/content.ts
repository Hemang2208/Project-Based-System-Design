import "server-only";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { learningOrder } from "@/lib/learning-path";
import { CATEGORY_FOLDERS, CATEGORY_META } from "@/lib/site";
import type {
  Category,
  Flashcard,
  Guide,
  GuideSection,
  GuideSummary,
  ScalingStage,
} from "@/lib/types";
import { headingId, slugifyFile } from "@/lib/utils";

const ROOT = process.cwd();

type Frontmatter = {
  title?: string;
  order?: number;
  readingTime?: number;
  tags?: string[];
};

type RawGuide = Omit<Guide, "related"> & { relatedKeys: string[] };

const KEYWORDS = [
  "websocket",
  "sse",
  "long polling",
  "redis",
  "kafka",
  "postgresql",
  "sql",
  "cdn",
  "jwt",
  "oauth",
  "grpc",
  "graphql",
  "llm",
  "embedding",
  "vector search",
  "rag",
  "rate limit",
  "cache",
  "shard",
  "idempoten",
  "tenant",
  "observability",
  "payment",
  "queue",
  "webhook",
  "presence",
  "fault tolerance",
  "capacity estimation",
  "consistency",
  "latency",
];

function parseFrontmatter(markdown: string): {
  data: Frontmatter;
  body: string;
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: {}, body: markdown };

  const data: Frontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key === "title") data.title = unquote(value);
    if (key === "order") {
      const order = Number(value);
      if (Number.isFinite(order)) data.order = order;
    }
    if (key === "readingTime") {
      const readingTime = Number(value);
      if (Number.isFinite(readingTime)) data.readingTime = readingTime;
    }
    if (key === "tags") {
      data.tags = value
        .replace(/^\[|\]$/g, "")
        .split(",")
        .map((tag) => unquote(tag.trim()))
        .filter(Boolean);
    }
  }

  return { data, body: markdown.slice(match[0].length) };
}

function unquote(value: string): string {
  return value.replace(/^["']|["']$/g, "").trim();
}

function countWords(markdown: string): number {
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, " ");
  const words = withoutCode.match(/[\p{L}\p{N}][\p{L}\p{N}'’/-]*/gu);
  return words?.length ?? 0;
}

function parseSections(markdown: string): {
  intro: string;
  sections: GuideSection[];
} {
  const matches = Array.from(
    markdown.matchAll(/^## (\d+)\. ([^\n]+)\r?\n/gm),
  );

  if (matches.length === 0) {
    return { intro: markdown.trim(), sections: [] };
  }

  const intro = markdown.slice(0, matches[0].index).trim();
  const sections = matches.map((match, index) => {
    const start = match.index;
    const bodyStart = start + match[0].length;
    const end =
      index + 1 < matches.length ? matches[index + 1].index : markdown.length;
    const number = Number(match[1]);
    const title = match[2].trim();
    const bodyMarkdown = markdown.slice(bodyStart, end).trim();

    return {
      number,
      title,
      id: headingId(number, title),
      markdown: markdown.slice(start, end).trim(),
      bodyMarkdown,
      wordCount: countWords(bodyMarkdown),
    };
  });

  return { intro, sections };
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveDescription(intro: string): string {
  const paragraph = intro
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .find(
      (part) =>
        part.length > 0 &&
        !part.startsWith("#") &&
        !part.startsWith("**Related:**") &&
        !part.startsWith(">"),
    );

  const text = stripInlineMarkdown(paragraph ?? "");
  return text.length > 190 ? `${text.slice(0, 187).trimEnd()}…` : text;
}

function parseTitle(rawTitle: string): { title: string; track?: string } {
  const track = rawTitle.match(/\(([^)]+)\)\s*$/)?.[1];
  const title = rawTitle
    .replace(/\s*—\s*System Design Guide.*$/, "")
    .replace(/\s*\([^)]+\)\s*$/, "")
    .replace(/\s*—\s*Deep Dive\s*$/, "")
    .trim();

  return { title, track };
}

function parseRelated(intro: string, folder: string): string[] {
  const line = intro
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith("**Related:**"));
  if (!line) return [];

  return Array.from(line.matchAll(/\[[^\]]+\]\(([^)]+\.md)\)/g))
    .map((match) => resolveFileKey(folder, match[1]))
    .filter((key): key is string => key !== null);
}

function resolveFileKey(fromFolder: string, href: string): string | null {
  const cleanHref = href.split("#")[0];
  if (!cleanHref.toLowerCase().endsWith(".md")) return null;

  const decoded = decodeURIComponent(cleanHref);
  const joined = decoded.startsWith("/")
    ? decoded.replace(/^\//, "")
    : path.posix.join(fromFolder, decoded);
  const normalized = path.posix
    .normalize(joined)
    .replace(/\.md$/, "")
    .replace(/^\.\//, "");

  const [folder, file] = normalized.includes("/")
    ? [path.posix.dirname(normalized), path.posix.basename(normalized)]
    : [fromFolder, normalized];

  return `${folder}/${file}`;
}

function deriveTags(
  title: string,
  folder: string,
  markdown: string,
  track: string | undefined,
  frontmatterTags: string[] | undefined,
): string[] {
  const lower = markdown.toLowerCase();
  const found = KEYWORDS.filter((keyword) => lower.includes(keyword)).map(
    (keyword) =>
      keyword
        .split(" ")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" "),
  );

  const candidates = [
    CATEGORY_META[folder]?.title,
    title,
    track,
    "Interview prep",
    ...(frontmatterTags ?? []),
    ...found,
  ].filter((tag): tag is string => Boolean(tag));

  return Array.from(new Set(candidates)).slice(0, 6);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function trafficForUsers(users: string, capacityMarkdown: string): string {
  if (!capacityMarkdown) return "Baseline traffic — derive it from §4";
  const escaped = users.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`\\b${escaped}\\b`);
  const lines = capacityMarkdown
    .split(/\r?\n/)
    .filter((line) => matcher.test(line));

  for (const line of lines) {
    const rate = line.match(/≈\s*([\d,.]+)\s*([a-zA-Z/][\w/ -]*?)(?=[,.;()]|$)/);
    if (rate) return `≈ ${rate[1]} ${rate[2].trim()} (§4)`;
    const daily = line.match(/=\s*([\d,]+)\s+([a-z/ -]+?)\/day/i);
    if (daily) return `${daily[1]} ${daily[2].trim()}/day (§4)`;
  }

  return "Baseline traffic — derive it from §4";
}

function extractScalingStages(
  sections: GuideSection[],
): ScalingStage[] {
  const scaling = sections.find((section) => section.number === 10);
  if (!scaling) return [];

  const capacity = sections.find((section) => section.number === 4);
  const rows = scaling.bodyMarkdown
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("|"))
    .map(splitTableRow)
    .filter(
      (cells) =>
        cells.length >= 4 &&
        !/^users$/i.test(cells[0]) &&
        cells[0].replace(/[-:\s]/g, "").length > 0,
    );

  return rows.slice(0, 5).map((cells) => ({
    users: cells[0],
    traffic: trafficForUsers(cells[0], capacity?.bodyMarkdown ?? ""),
    bottleneck: cells[1],
    change: cells[2],
    tradeoff: cells[3],
  }));
}

function listItems(body: string, pattern: RegExp): string[] {
  return Array.from(body.matchAll(pattern))
    .map((match) => match[1].trim())
    .filter(Boolean);
}

function extractFlashcards(sections: GuideSection[]): Flashcard[] {
  const questionSection = sections.find((section) => section.number === 15);
  const noteSection = sections.find((section) => section.number === 16);
  if (!questionSection || !noteSection) return [];

  const questions = listItems(
    questionSection.bodyMarkdown,
    /^\s*\d+\.\s+(.+)$/gm,
  );
  const notes = listItems(noteSection.bodyMarkdown, /^\s*-\s+(.+)$/gm);
  const stopwords = new Set([
    "about",
    "after",
    "become",
    "could",
    "does",
    "from",
    "have",
    "how",
    "into",
    "that",
    "their",
    "there",
    "what",
    "when",
    "where",
    "which",
    "with",
    "would",
    "your",
  ]);

  const questionCards = questions.map((question, index) => {
    const tokens = (question.toLowerCase().match(/[a-z0-9_-]{4,}/g) ?? []).filter(
      (token) => !stopwords.has(token),
    );
    const ranked = notes
      .map((note) => ({
        note,
        score: tokens.filter((token) => note.toLowerCase().includes(token))
          .length,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .filter((entry) => entry.score > 0)
      .map((entry) => entry.note);

    return {
      id: `question-${index + 1}`,
      kind: "question" as const,
      front: question,
      back: ranked.length
        ? `${ranked.join("\n\n")}\n\nNow say the answer in your own words before checking the guide.`
        : "Answer from memory, then compare with sections 1–14 of the guide.",
      source: questionSection.title,
    };
  });

  const noteCards = notes.map((note, index) => {
    const colon = note.indexOf(":");
    const lead = colon > 0 ? note.slice(0, colon).trim() : "";
    const words = note.split(/\s+/);
    const front =
      lead.length > 4 && lead.length < 60
        ? `Recall the note about ${lead.toLowerCase()}`
        : `Recall: ${words.slice(0, 7).join(" ")}${words.length > 7 ? "…" : ""}`;

    return {
      id: `note-${index + 1}`,
      kind: "note" as const,
      front,
      back: note,
      source: noteSection.title,
    };
  });

  return [...questionCards, ...noteCards];
}

function buildCatalog(): { guides: Guide[]; categories: Category[] } {
  const available = new Set<string>();
  for (const folder of CATEGORY_FOLDERS) {
    for (const file of readdirSync(path.join(ROOT, folder))) {
      if (file.endsWith(".md")) {
        available.add(`${folder}/${file.replace(/\.md$/, "")}`);
      }
    }
  }

  const rawGuides: RawGuide[] = [];

  CATEGORY_FOLDERS.forEach((folder, folderIndex) => {
    const directory = path.join(ROOT, folder);
    const files = readdirSync(directory)
      .filter((file) => file.endsWith(".md"))
      .sort();

    files.forEach((file, fileIndex) => {
      const fileSlug = file.replace(/\.md$/, "");
      const fileKey = `${folder}/${fileSlug}`;
      const markdown = readFileSync(path.join(directory, file), "utf8");
      const { data, body } = parseFrontmatter(markdown);
      const { intro, sections } = parseSections(body);
      const rawTitle = data.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? fileSlug;
      const { title, track } = parseTitle(rawTitle);
      const words = countWords(body);
      const order = data.order ?? learningOrder(fileKey);
      const resolvedOrder =
        Number.isFinite(order) && order > 0
          ? order
          : 1000 + folderIndex * 100 + fileIndex;
      const slug = `${folder.slice(0, 2)}-${slugifyFile(fileSlug)}`;

      rawGuides.push({
        category: folder,
        categoryFolder: folder,
        categoryTitle: CATEGORY_META[folder].title,
        categoryNumber: CATEGORY_META[folder].number,
        slug,
        fileSlug,
        order: resolvedOrder,
        title,
        fullTitle: rawTitle,
        description: deriveDescription(intro),
        readingTime: data.readingTime ?? Math.max(1, Math.round(words / 220)),
        tags: deriveTags(title, folder, body, track, data.tags),
        relatedKeys: parseRelated(intro, folder).filter((key) =>
          available.has(key),
        ),
        sourcePath: `${folder}/${file}`,
        href: `/${folder}/${slug}`,
        introMarkdown: intro,
        sections,
        scalingStages: extractScalingStages(sections),
        flashcards: extractFlashcards(sections),
      });
    });
  });

  rawGuides.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  const byKey = new Map(
    rawGuides.map((guide) => [`${guide.category}/${guide.fileSlug}`, guide]),
  );

  const guides: Guide[] = rawGuides.map(({ relatedKeys, ...guide }) => ({
    ...guide,
    related: relatedKeys
      .map((key) => byKey.get(key)?.href)
      .filter((href): href is string => Boolean(href)),
  }));

  const categories: Category[] = CATEGORY_FOLDERS.map((folder) => ({
    ...CATEGORY_META[folder],
    guides: guides.filter((guide) => guide.category === folder),
  }));

  return { guides, categories };
}

const catalog = buildCatalog();

export function getAllGuides(): Guide[] {
  return catalog.guides;
}

export function getGuideSummaries(): GuideSummary[] {
  return catalog.guides.map((guide) => ({
    category: guide.category,
    categoryFolder: guide.categoryFolder,
    categoryTitle: guide.categoryTitle,
    categoryNumber: guide.categoryNumber,
    slug: guide.slug,
    fileSlug: guide.fileSlug,
    order: guide.order,
    title: guide.title,
    fullTitle: guide.fullTitle,
    description: guide.description,
    readingTime: guide.readingTime,
    tags: guide.tags,
    related: guide.related,
    sourcePath: guide.sourcePath,
    href: guide.href,
  }));
}

export function getCategories(): Category[] {
  return catalog.categories;
}

export function getGuide(category: string, slug: string): Guide | undefined {
  return catalog.guides.find(
    (guide) => guide.category === category && guide.slug === slug,
  );
}

export function getGuideByHref(href: string): Guide | undefined {
  return catalog.guides.find((guide) => guide.href === href);
}

export function getGuideBySourcePath(sourcePath: string): Guide | undefined {
  return catalog.guides.find((guide) => guide.sourcePath === sourcePath);
}

export function getGuideParams(): { category: string; slug: string }[] {
  return catalog.guides.map((guide) => ({
    category: guide.category,
    slug: guide.slug,
  }));
}

export function getAdjacentGuides(href: string): {
  previous: Guide | undefined;
  next: Guide | undefined;
} {
  const index = catalog.guides.findIndex((guide) => guide.href === href);
  if (index < 0) return { previous: undefined, next: undefined };

  return {
    previous:
      catalog.guides[(index - 1 + catalog.guides.length) % catalog.guides.length],
    next: catalog.guides[(index + 1) % catalog.guides.length],
  };
}

export function resolveMarkdownLink(
  folder: string,
  href: string,
): string | undefined {
  const key = resolveFileKey(folder, href);
  if (!key) return undefined;

  const [guideFolder, guideFile] = key.split("/");
  const guide = catalog.guides.find(
    (candidate) =>
      candidate.category === guideFolder && candidate.fileSlug === guideFile,
  );
  return guide?.href;
}

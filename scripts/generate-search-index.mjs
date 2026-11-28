import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import GithubSlugger from "github-slugger";

const root = process.cwd();
const folders = [
  "01_Classic_System_Design",
  "02_Backend_And_Distributed_Systems",
  "03_Real_Time_Systems",
  "04_AI_System_Design",
  "05_Scaling_And_Tradeoffs",
];

function slugifyFile(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const CATEGORY_TITLES = {
  "01_Classic_System_Design": "Classic System Design",
  "02_Backend_And_Distributed_Systems": "Backend & Distributed Systems",
  "03_Real_Time_Systems": "Real-Time Systems",
  "04_AI_System_Design": "AI System Design",
  "05_Scaling_And_Tradeoffs": "Scaling & Trade-offs",
};

function categoryTitle(folder) {
  return CATEGORY_TITLES[folder] ?? folder;
}

function cleanText(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_>#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function guideTitle(markdown, fallback) {
  const raw = markdown.match(/^#\s+(.+)$/m)?.[1] ?? fallback;
  return raw
    .replace(/\s*—\s*System Design Guide.*$/, "")
    .replace(/\s*\([^)]+\)\s*$/, "")
    .replace(/\s*—\s*Deep Dive\s*$/, "")
    .trim();
}

const records = [];

for (const folder of folders) {
  const directory = path.join(root, folder);
  const files = readdirSync(directory).filter((file) => file.endsWith(".md"));

  for (const file of files) {
    const markdown = readFileSync(path.join(directory, file), "utf8");
    const fileSlug = file.replace(/\.md$/, "");
    const slug = `${folder.slice(0, 2)}-${slugifyFile(fileSlug)}`;
    const title = guideTitle(markdown, fileSlug);
    const href = `/${folder}/${slug}`;
    const matches = Array.from(
      markdown.matchAll(/^## (\d+)\. ([^\n]+)\r?\n/gm),
    );

    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      const start = match.index + match[0].length;
      const end =
        index + 1 < matches.length ? matches[index + 1].index : markdown.length;
      const number = Number(match[1]);
      const sectionTitle = match[2].trim();
      const body = markdown.slice(start, end);

      records.push({
        id: `${folder}/${fileSlug}/${number}`,
        guideTitle: title,
        category: folder,
        categoryTitle: categoryTitle(folder),
        href,
        sectionTitle,
        sectionId: new GithubSlugger().slug(`${number}. ${sectionTitle}`),
        text: cleanText(body),
      });
    }
  }
}

writeFileSync(
  path.join(root, "public", "search-index.json"),
  `${JSON.stringify(records)}\n`,
  "utf8",
);

process.stdout.write(`Generated search index with ${records.length} sections.\n`);

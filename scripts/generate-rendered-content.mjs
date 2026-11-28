import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import GithubSlugger from "github-slugger";
import { toString as hastToString } from "hast-util-to-string";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypePrettyCode from "rehype-pretty-code";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";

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

function sectionId(number, title) {
  return new GithubSlugger().slug(`${number}. ${title}`);
}

function remarkRewriteLinks(folder) {
  return (tree) => {
    visit(tree, "link", (node) => {
      if (!node.url || /^(https?:|mailto:|#|\/)/i.test(node.url)) return;

      const hashIndex = node.url.indexOf("#");
      const href = hashIndex >= 0 ? node.url.slice(0, hashIndex) : node.url;
      const hash = hashIndex >= 0 ? node.url.slice(hashIndex) : "";
      if (!href.toLowerCase().endsWith(".md")) return;

      const decoded = decodeURIComponent(href);
      const joined = decoded.startsWith("/")
        ? decoded.replace(/^\//, "")
        : path.posix.join(folder, decoded);
      const normalized = path.posix
        .normalize(joined)
        .replace(/\.md$/, "")
        .replace(/^\.\//, "");

      const [targetFolder, file] = normalized.includes("/")
        ? [path.posix.dirname(normalized), path.posix.basename(normalized)]
        : [folder, normalized];
      const slug = `${targetFolder.slice(0, 2)}-${slugifyFile(file)}`;

      node.url = `/${targetFolder}/${slug}${hash}`;
    });
  };
}

function rehypeMermaidBlocks() {
  return (tree) => {
    visit(tree, "element", (node, index, parent) => {
      if (!parent || index === undefined || node.tagName !== "pre") return;

      const code = node.children.find(
        (child) => child.type === "element" && child.tagName === "code",
      );
      if (!code) return;

      const classNames = code.properties?.className;
      const languages = Array.isArray(classNames)
        ? classNames.map(String)
        : [];
      if (!languages.some((name) => name.startsWith("language-mermaid"))) {
        return;
      }

      const diagram = hastToString(code).trim();
      parent.children[index] = {
        type: "element",
        tagName: "div",
        properties: {
          className: ["mermaid-block"],
          "data-mermaid": diagram,
          "data-diagram-label": "High-level architecture diagram",
        },
        children: [
          {
            type: "element",
            tagName: "div",
            properties: { className: ["mermaid-placeholder"] },
            children: [{ type: "text", value: "Rendering diagram…" }],
          },
        ],
      };
      return SKIP;
    });
  };
}

const conventionBadge = /\[(MVP|Production|Large scale|Production improvement)\]/g;

function rehypeConventionBadges() {
  return (tree) => {
    visit(tree, "element", (node) => {
      if (node.tagName !== "strong") return;

      const children = [];
      for (const child of node.children) {
        if (child.type !== "text") {
          children.push(child);
          continue;
        }

        let cursor = 0;
        for (const match of child.value.matchAll(conventionBadge)) {
          const start = match.index;
          if (start > cursor) {
            children.push({
              type: "text",
              value: child.value.slice(cursor, start),
            });
          }
          const tone =
            match[1] === "MVP"
              ? "mvp"
              : match[1] === "Large scale"
                ? "large"
                : "production";
          children.push({
            type: "element",
            tagName: "span",
            properties: {
              className: ["convention-badge", `convention-badge-${tone}`],
            },
            children: [{ type: "text", value: match[0] }],
          });
          cursor = start + match[0].length;
        }
        if (cursor < child.value.length) {
          children.push({ type: "text", value: child.value.slice(cursor) });
        }
      }

      node.children = children;
    });
  };
}

const processors = new Map();

function processorFor(folder) {
  if (processors.has(folder)) return processors.get(folder);

  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRewriteLinks, folder)
    .use(remarkRehype)
    .use(rehypeSlug)
    .use(rehypeAutolinkHeadings, {
      behavior: "append",
      properties: {
        className: ["heading-anchor"],
        ariaLabel: "Link to this section",
      },
      content: {
        type: "element",
        tagName: "span",
        properties: {
          className: ["heading-anchor-icon"],
          "aria-hidden": "true",
        },
        children: [{ type: "text", value: "#" }],
      },
    })
    .use(rehypeMermaidBlocks)
    .use(rehypeConventionBadges)
    .use(rehypePrettyCode, {
      theme: { light: "github-light", dark: "github-dark" },
      keepBackground: false,
      defaultLang: { block: "text", inline: "text" },
      onVisitLine(node) {
        if (node.children.length === 0) {
          node.children = [{ type: "text", value: " " }];
        }
      },
    })
    .use(rehypeStringify);

  processors.set(folder, processor);
  return processor;
}

function parseSections(markdown) {
  const matches = Array.from(
    markdown.matchAll(/^## (\d+)\. ([^\n]+)\r?\n/gm),
  );

  if (matches.length === 0) {
    return { intro: markdown.trim(), sections: [] };
  }

  const intro = markdown.slice(0, matches[0].index).trim();
  const sections = matches.map((match, index) => {
    const start = match.index;
    const end =
      index + 1 < matches.length ? matches[index + 1].index : markdown.length;
    return {
      id: sectionId(Number(match[1]), match[2].trim()),
      markdown: markdown.slice(start, end).trim(),
    };
  });

  return { intro, sections };
}

const rendered = {};

for (const folder of folders) {
  const directory = path.join(root, folder);
  const files = readdirSync(directory)
    .filter((file) => file.endsWith(".md"))
    .sort();
  const processor = processorFor(folder);

  for (const file of files) {
    const fileSlug = file.replace(/\.md$/, "");
    const markdown = readFileSync(path.join(directory, file), "utf8");
    const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
    const { intro, sections } = parseSections(body);
    const introSource = intro.replace(/^#\s+.+\r?\n\r?\n?/, "");
    const html = await Promise.all([
      String(await processor.process(introSource)),
      ...sections.map(
        async (section) => String(await processor.process(section.markdown)),
      ),
    ]);

    rendered[`${folder}/${fileSlug}`] = {
      introHtml: html[0],
      sections: sections.map((section, index) => ({
        id: section.id,
        html: html[index + 1],
      })),
    };
  }
}

const generatedDirectory = path.join(root, "src", "generated");
mkdirSync(generatedDirectory, { recursive: true });
writeFileSync(
  path.join(generatedDirectory, "rendered-content.json"),
  `${JSON.stringify(rendered)}\n`,
  "utf8",
);

process.stdout.write(
  `Generated rendered HTML for ${Object.keys(rendered).length} guides.\n`,
);

import "server-only";

import { toString as hastToString } from "hast-util-to-string";
import type { Element, ElementContent, Root } from "hast";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypePrettyCode from "rehype-pretty-code";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import type { Root as MdastRoot } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified, type Transformer } from "unified";
import { SKIP, visit } from "unist-util-visit";

import { resolveMarkdownLink } from "@/lib/content";

function remarkRewriteLinks(
  folder: string,
): Transformer<MdastRoot, MdastRoot> {
  return (tree) => {
    visit(tree, "link", (node) => {
      if (!node.url || /^(https?:|mailto:|#|\/)/i.test(node.url)) return;

      const hashIndex = node.url.indexOf("#");
      const href = hashIndex >= 0 ? node.url.slice(0, hashIndex) : node.url;
      const hash = hashIndex >= 0 ? node.url.slice(hashIndex) : "";
      const target = resolveMarkdownLink(folder, href);
      if (target) node.url = `${target}${hash}`;
    });
  };
}

function rehypeMermaidBlocks(): Transformer<Root, Root> {
  return (tree) => {
    visit(tree, "element", (node, index, parent) => {
      if (!parent || index === undefined || node.tagName !== "pre") return;

      const code = node.children.find(
        (child): child is Element =>
          child.type === "element" && child.tagName === "code",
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
      const replacement: Element = {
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

      parent.children[index] = replacement;
      return SKIP;
    });
  };
}

const CONVENTION_BADGE = /\[(MVP|Production|Large scale|Production improvement)\]/g;

function rehypeConventionBadges(): Transformer<Root, Root> {
  return (tree) => {
    visit(tree, "element", (node) => {
      if (node.tagName !== "strong") return;

      const children: ElementContent[] = [];
      for (const child of node.children) {
        if (child.type !== "text") {
          children.push(child);
          continue;
        }

        let cursor = 0;
        for (const match of child.value.matchAll(CONVENTION_BADGE)) {
          const start = match.index;
          if (start > cursor) {
            children.push({ type: "text", value: child.value.slice(cursor, start) });
          }
          const tone = match[1] === "MVP" ? "mvp" : match[1] === "Large scale" ? "large" : "production";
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

function buildProcessor(folder: string) {
  return unified()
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
      onVisitLine(node: Element) {
        if (node.children.length === 0) {
          node.children = [{ type: "text", value: " " }];
        }
      },
    })
    .use(rehypeStringify);
}

const processors = new Map<string, ReturnType<typeof buildProcessor>>();

function getProcessor(folder: string) {
  const cached = processors.get(folder);
  if (cached) return cached;
  const processor = buildProcessor(folder);
  processors.set(folder, processor);
  return processor;
}

export async function renderMarkdown(
  markdown: string,
  folder: string,
): Promise<string> {
  return String(await getProcessor(folder).process(markdown));
}

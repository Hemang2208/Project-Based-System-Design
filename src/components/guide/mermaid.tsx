"use client";

import * as React from "react";

import { THEME_EVENT } from "@/components/theme-provider";

let renderCounter = 0;

function hash(value: string): string {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(result).toString(36);
}

export function MermaidEnhancer({
  rootRef,
  dependency,
}: {
  rootRef: React.RefObject<HTMLElement | null>;
  dependency: string;
}) {
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    let cancelled = false;
    let pending = false;

    const renderAll = async () => {
      if (pending) return;
      const nodes = Array.from(
        root.querySelectorAll<HTMLElement>("[data-mermaid]"),
      );
      if (nodes.length === 0) return;

      pending = true;
      try {
        const { default: mermaid } = await import("mermaid");
        if (cancelled) return;

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: document.documentElement.classList.contains("dark")
            ? "dark"
            : "default",
          fontFamily:
            "var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif",
        });

        for (const node of nodes) {
          const source = node.dataset.mermaid ?? "";
          const target =
            node.querySelector<HTMLElement>(".mermaid-placeholder") ?? node;
          renderCounter += 1;
          const id = `mermaid-${hash(source)}-${renderCounter}`;
          try {
            const { svg } = await mermaid.render(id, source);
            if (cancelled) return;
            target.innerHTML = svg;
            node.classList.add("mermaid-rendered");
          } catch {
            if (!cancelled) target.textContent = "Diagram could not be rendered.";
          }
        }
      } finally {
        pending = false;
      }
    };

    void renderAll();
    window.addEventListener(THEME_EVENT, renderAll);
    return () => {
      cancelled = true;
      window.removeEventListener(THEME_EVENT, renderAll);
    };
  }, [rootRef, dependency]);

  return null;
}

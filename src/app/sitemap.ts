import type { MetadataRoute } from "next";

import { getAllGuides } from "@/lib/content";
import { SITE_URL } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const routes = ["/", "/learning-path", "/tools/capacity-calculator"].map(
    (path) => ({
      url: `${SITE_URL}${path}`,
      changeFrequency: "monthly" as const,
      priority: path === "/" ? 1 : 0.7,
    }),
  );

  const guides = getAllGuides().map((guide) => ({
    url: `${SITE_URL}${guide.href}`,
    changeFrequency: "monthly" as const,
    priority: 0.8,
  }));

  return [...routes, ...guides];
}

import type { MetadataRoute } from "next";

/** Only the Open Refusal Index is listed. Other site routes are noindex and are not in this sitemap. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: "https://citad3l.io/refusal-index",
      lastModified: new Date("2026-11-28"),
      changeFrequency: "weekly",
      priority: 0.8,
    },
  ];
}

import type { MetadataRoute } from "next";

const SITE = "https://citad3l.io";

/** Public marketing pages plus the Open Refusal Index. Auth and app routes are omitted. */
export default function sitemap(): MetadataRoute.Sitemap {
  const paths = [
    "/",
    "/pricing",
    "/faq",
    "/models",
    "/about",
    "/contact",
    "/connect",
    "/terms",
    "/privacy",
    "/refusal-index",
  ];
  return paths.map((path) => ({
    url: path === "/" ? SITE : `${SITE}${path}`,
    lastModified: new Date("2026-11-28"),
    changeFrequency: "weekly" as const,
    priority: path === "/" ? 1 : 0.8,
  }));
}

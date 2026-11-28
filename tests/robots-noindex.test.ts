import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shouldNoIndex } from "@/security/edge.mjs";
import sitemap from "@/app/sitemap";

describe("index only /refusal-index", () => {
  it("leaves the Index page and its assets indexable, and noindexes everything else", () => {
    for (const path of ["/refusal-index", "/refusal-index/", "/refusal-index/token-stats.png", "/robots.txt", "/sitemap.xml"]) {
      expect(shouldNoIndex(path), path).toBe(false);
    }
    for (const path of ["/", "/pricing", "/privacy", "/about", "/contact", "/faq", "/models", "/models/citad3l-v1", "/terms", "/chat", "/chat/", "/chat/abc", "/account", "/account/billing", "/projects", "/projects/", "/login", "/login/", "/admin", "/admin/x", "/api/chat", "/media/hero.mp4"]) {
      expect(shouldNoIndex(path), path).toBe(true);
    }
  });

  it("robots.txt allows only the Index paths and disallows the rest of the site", () => {
    const txt = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8").trim();
    expect(txt.startsWith("User-agent: *")).toBe(true);
    expect(txt).toContain("Allow: /refusal-index");
    expect(txt).toContain("Allow: /refusal-index/token-stats.png");
    expect(txt).toContain("Allow: /sitemap.xml");
    expect(txt).toMatch(/^Disallow: \/$/m);
    expect(txt).not.toMatch(/^Allow: \/$/m);
    expect(txt).toContain("Sitemap: https://citad3l.io/sitemap.xml");
  });

  it("the sitemap lists only /refusal-index", () => {
    const entries = sitemap();
    expect(entries.map((e) => e.url)).toEqual(["https://citad3l.io/refusal-index"]);
  });

  it("root metadata is noindex and the Index page opts back in; the worker still applies shouldNoIndex", () => {
    const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
    const indexPage = readFileSync(new URL("../app/refusal-index/page.tsx", import.meta.url), "utf8");
    const worker = readFileSync(new URL("../custom-worker.js", import.meta.url), "utf8");
    expect(layout).toMatch(/robots:\s*\{\s*index:\s*false/);
    expect(indexPage).toMatch(/robots:\s*\{\s*index:\s*true/);
    expect(worker).toContain("shouldNoIndex");
    expect(readFileSync(new URL("../app/chat/layout.tsx", import.meta.url), "utf8")).toMatch(/index: false/);
    expect(readFileSync(new URL("../app/login/page.tsx", import.meta.url), "utf8")).toMatch(/index: false/);
  });
});

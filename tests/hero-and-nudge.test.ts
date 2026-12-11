import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LEAK_RE } from "./leak-words";
import { HERO_ART, HERO_OPTIONS, HERO_VARIANTS, parseHeroVariant, resolveHero, resolveHeroVariant } from "@/lib/hero";
import { lastFreeNudgeCopy, nudgePreviewRequested, shouldShowLastFreeNudge } from "@/lib/guest-nudge";
import { FREE_DAILY_REPLIES, FREE_MESSAGES } from "@/lib/config";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("guest '1 free message left' nudge condition", () => {
  const base = { signedIn: false, remaining: 1, capped: false, busy: false, dismissed: false };

  it("shows to a guest with exactly 1 free message left, once the reply is done", () => {
    expect(shouldShowLastFreeNudge(base)).toBe(true);
  });

  it("never shows to signed-in users, even in preview", () => {
    expect(shouldShowLastFreeNudge({ ...base, signedIn: true })).toBe(false);
    expect(shouldShowLastFreeNudge({ ...base, signedIn: true, preview: true })).toBe(false);
  });

  it("hides while streaming, after dismissal, when capped, and at any other count", () => {
    expect(shouldShowLastFreeNudge({ ...base, busy: true })).toBe(false);
    expect(shouldShowLastFreeNudge({ ...base, dismissed: true })).toBe(false);
    expect(shouldShowLastFreeNudge({ ...base, capped: true })).toBe(false);
    for (const remaining of [0, 2, 3, 4, FREE_MESSAGES, -1]) expect(shouldShowLastFreeNudge({ ...base, remaining }), String(remaining)).toBe(false);
  });

  it("guest cap 5 -> the nudge lands after message 4", () => {
    expect(FREE_MESSAGES).toBe(5);
    expect(shouldShowLastFreeNudge({ ...base, remaining: FREE_MESSAGES - 4 })).toBe(true);
    expect(shouldShowLastFreeNudge({ ...base, remaining: FREE_MESSAGES - 3 })).toBe(false);
  });

  it("?nudge=preview works outside production only, and still respects dismissal and streaming", () => {
    expect(nudgePreviewRequested("?nudge=preview", false)).toBe(true);
    expect(nudgePreviewRequested("?nudge=preview", true)).toBe(false);
    expect(nudgePreviewRequested("?nudge=yes", false)).toBe(false);
    expect(nudgePreviewRequested("", false)).toBe(false);
    expect(shouldShowLastFreeNudge({ ...base, remaining: 5, preview: true })).toBe(true);
    expect(shouldShowLastFreeNudge({ ...base, remaining: 5, preview: true, dismissed: true })).toBe(false);
    expect(shouldShowLastFreeNudge({ ...base, remaining: 5, preview: true, busy: true })).toBe(false);
  });

  it("copy uses the real daily free number from lib/config.ts", () => {
    expect(lastFreeNudgeCopy().body).toContain(`${FREE_DAILY_REPLIES} messages every day`);
    expect(lastFreeNudgeCopy(1).body).toContain("1 message every day");
    expect(lastFreeNudgeCopy(0).body).not.toMatch(/\d/);
    expect(lastFreeNudgeCopy().title).toBe("You have 1 free message left.");
  });
});

describe("LastFreeNudge is guest-only and never a wall", () => {
  const nudge = read("components/chat/LastFreeNudge.tsx");
  const chat = read("components/chat/ChatWorkspace.tsx");
  const tryBox = read("components/marketing/GuestTryBox.tsx");
  const home = read("components/marketing/HomeView.tsx");

  it("/chat renders it only when !signedIn, through shouldShowLastFreeNudge", () => {
    expect(chat).toMatch(/shouldShowLastFreeNudge\(\{ signedIn,/);
    expect(chat).toMatch(/const lastNudgeEl = !signedIn && showLastNudge \?/);
    expect(chat.match(/<LastFreeNudge\b/g)?.length).toBe(1);
    // Soft save hides while the nudge shows; the transcript is stashed for /chat/saved.
    expect(chat).toMatch(/!softSaveDismissed && !showLastNudge/);
    expect(chat).toMatch(/beforeRedirect=\{\(\) => saveGuestChat\(/);
  });

  it("home try box renders it only inside the guest-only try box", () => {
    expect(home).toMatch(/const showTry = !signedIn && guestChat;/);
    expect(home).toMatch(/\{showTry && <GuestTryBox /);
    expect(tryBox).toMatch(/shouldShowLastFreeNudge\(\{ signedIn: false,/);
    expect(tryBox).toMatch(/!softSaveDismissed && !showLastNudge/);
    expect(tryBox.match(/<LastFreeNudge\b/g)?.length).toBe(1);
  });

  it("dismissible, no modal, no tracking, no cookies, no age gate", () => {
    expect(nudge).toContain("Not now");
    expect(nudge).toMatch(/e\.key === "Escape"/);
    expect(nudge).toContain('callbackUrl="/chat/saved"');
    expect(nudge).not.toMatch(/trackFunnelEvent|document\.cookie|localStorage|aria-modal|role="dialog"|autoFocus/);
    expect(nudge + read("lib/guest-nudge.ts")).not.toMatch(/your age|how old|18\+|date of birth|birthday/i);
  });
});

describe("hero variant resolver", () => {
  it("defaults to current (null = existing hero unchanged)", () => {
    expect(resolveHeroVariant({})).toBe("current");
    expect(resolveHero({})).toBeNull();
    expect(resolveHero({ env: "", production: true })).toBeNull();
    expect(resolveHero({ env: "current", production: true })).toBeNull();
  });

  it("unknown values fall back to current", () => {
    for (const v of ["nope", "DARE!", "../x", "<script>", " ", "constructor", "__proto__"]) {
      expect(parseHeroVariant(v), v).toBe("current");
      expect(resolveHero({ env: v, production: true }), v).toBeNull();
      expect(resolveHero({ preview: v, production: false }), v).toBeNull();
    }
  });

  it("valid ids resolve, case/space-insensitive", () => {
    expect(HERO_VARIANTS).toEqual(["current", "dare", "aesthetics", "value"]);
    expect(resolveHero({ env: "dare", production: true })?.id).toBe("dare");
    expect(resolveHero({ env: " Aesthetics ", production: true })?.layout).toBe("centered");
    expect(resolveHero({ env: "value", production: true })?.points).toHaveLength(3);
  });

  it("?hero= previews outside production; production ignores it unless HERO_PREVIEW_PARAM is on", () => {
    expect(resolveHeroVariant({ preview: "dare", production: false })).toBe("dare");
    expect(resolveHeroVariant({ preview: ["value", "dare"], production: false })).toBe("value");
    expect(resolveHeroVariant({ preview: "dare", production: true })).toBe("current");
    expect(resolveHeroVariant({ preview: "dare", env: "value", production: true })).toBe("value");
    expect(resolveHeroVariant({ preview: "dare", production: true, allowPreviewInProduction: true })).toBe("dare");
  });

  it("each variant has its own layout and an art slot (null = placeholder until CC BOT art lands)", () => {
    const layouts = new Set(Object.values(HERO_OPTIONS).map((o) => o.layout));
    expect(layouts.size).toBe(3);
    for (const id of ["dare", "aesthetics", "value"] as const) expect(HERO_ART).toHaveProperty(id);
    expect(read("components/marketing/HeroArt.tsx")).toContain("CC BOT ART SLOT");
  });

  it("the home page never varies metadata, canonical or robots by variant", () => {
    const page = read("app/page.tsx");
    expect(page).not.toMatch(/generateMetadata|export const metadata|robots:|canonical:|alternates/);
    expect(read("lib/hero.ts")).not.toMatch(/robots:|canonical:|noindex"/i);
  });

  it("the current hero JSX is still there word for word", () => {
    const home = read("components/marketing/HomeView.tsx");
    expect(home).toContain('<h1 className="display hero-title">Private AI. Fast answers.</h1>');
    expect(home).toContain("No ads. No training on your chats. Try Citad3L V1 Fast right below with no signup, or sign in for Private mode in a verified secure enclave.");
    expect(home).toContain("Try it free — no signup");
  });
});

describe("new copy: no vendor names, no E2EE claim, no fake stats", () => {
  const heroCopy = Object.values(HERO_OPTIONS).flatMap((o) => [o.kicker, o.title, o.sub, o.cta, ...(o.points ?? [])]).join("\n");
  const nudgeCopy = Object.values(lastFreeNudgeCopy()).join("\n");
  const sources = ["lib/hero.ts", "lib/guest-nudge.ts", "components/chat/LastFreeNudge.tsx", "components/marketing/HeroArt.tsx"].map(read).join("\n");

  it("no vendor or model-provider names (leak-words list)", () => {
    expect(heroCopy).not.toMatch(LEAK_RE);
    expect(nudgeCopy).not.toMatch(LEAK_RE);
    expect(sources).not.toMatch(LEAK_RE);
  });

  it("no end-to-end / E2EE / encrypted claims", () => {
    const re = /end[- ]to[- ]end|\be2ee?\b|encrypt/i;
    expect(heroCopy).not.toMatch(re);
    expect(nudgeCopy).not.toMatch(re);
  });

  it("the only privacy-tech wording is the approved Private-mode line", () => {
    const enclave = heroCopy.split("\n").filter((l) => /enclave/i.test(l));
    for (const l of enclave) expect(l).toMatch(/Private mode, which runs in a verified secure enclave/);
  });

  it("numbers in copy are real limits from lib/config.ts only", () => {
    const nums = [...(heroCopy + "\n" + nudgeCopy).matchAll(/\d+/g)].map((m) => Number(m[0]));
    for (const n of nums) expect([1, FREE_MESSAGES, FREE_DAILY_REPLIES], String(n)).toContain(n);
  });

  it("no promise that the AI answers everything", () => {
    expect(heroCopy).not.toMatch(/answers? (anything|everything)|never refuses|no refusals|uncensored|no filters?/i);
  });
});

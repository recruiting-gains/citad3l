import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LEAK_RE } from "./leak-words";
import { DEFAULT_HERO, HERO_ART, HERO_OPTIONS, HERO_VARIANTS, parseHeroVariant, resolveHero, resolveHeroVariant } from "@/lib/hero";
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
  it("defaults to ask (CC BOT Option B); current (null = previous hero) is opt-in", () => {
    expect(DEFAULT_HERO).toBe("ask");
    expect(resolveHeroVariant({})).toBe("ask");
    expect(resolveHero({})?.id).toBe("ask");
    expect(resolveHero({ production: true })?.layout).toBe("panel");
    expect(resolveHero({ env: "", production: true })?.id).toBe("ask");
    expect(resolveHero({ env: null, production: true })?.id).toBe("ask");
    expect(resolveHero({ env: "current", production: true })).toBeNull();
  });

  it("unknown values fall back to ask in production and to the default in preview", () => {
    for (const v of ["nope", "DARE!", "../x", "<script>", " ", "constructor", "__proto__"]) {
      expect(parseHeroVariant(v), v).toBe("ask");
      expect(resolveHero({ env: v, production: true })?.id, v).toBe("ask");
      expect(resolveHero({ preview: v, production: false })?.id, v).toBe(DEFAULT_HERO);
      expect(resolveHero({ preview: v, env: "current", production: false })?.id, v).toBe(DEFAULT_HERO);
    }
  });

  it("?hero=current and HERO_VARIANT=current still render the previous hero", () => {
    expect(resolveHero({ preview: "current", production: false })).toBeNull();
    expect(resolveHero({ preview: "Current", env: "dare", production: false })).toBeNull();
    expect(resolveHero({ env: "current", production: true })).toBeNull();
    expect(resolveHero({ preview: "current", production: true, allowPreviewInProduction: true })).toBeNull();
  });

  it("valid ids resolve, case/space-insensitive", () => {
    expect(HERO_VARIANTS).toEqual(["current", "ask", "dare", "aesthetics", "value"]);
    expect(resolveHero({ env: "ask", production: true })?.id).toBe("ask");
    expect(resolveHero({ env: "dare", production: true })?.id).toBe("dare");
    expect(resolveHero({ env: " Aesthetics ", production: true })?.layout).toBe("centered");
    expect(resolveHero({ env: "value", production: true })?.points).toHaveLength(3);
  });

  it("?hero= previews outside production; production ignores it unless HERO_PREVIEW_PARAM is on", () => {
    expect(resolveHeroVariant({ preview: "dare", production: false })).toBe("dare");
    expect(resolveHeroVariant({ preview: ["value", "dare"], production: false })).toBe("value");
    expect(resolveHeroVariant({ preview: "dare", production: true })).toBe("ask");
    expect(resolveHeroVariant({ preview: "current", production: false })).toBe("current");
    expect(resolveHeroVariant({ preview: "dare", env: "value", production: true })).toBe("value");
    expect(resolveHeroVariant({ preview: "dare", production: true, allowPreviewInProduction: true })).toBe("dare");
  });

  it("each variant has its own layout and an art slot (null = placeholder until CC BOT art lands)", () => {
    const layouts = new Set(Object.values(HERO_OPTIONS).map((o) => o.layout));
    expect(layouts.size).toBe(4);
    for (const id of ["ask", "dare", "aesthetics", "value"] as const) expect(HERO_ART).toHaveProperty(id);
    expect(read("components/marketing/HeroArt.tsx")).toContain("CC BOT ART SLOT");
  });

  it("the home page never varies metadata, canonical or robots by variant", () => {
    const page = read("app/page.tsx");
    expect(page).not.toMatch(/generateMetadata|export const metadata|robots:|canonical:|alternates/);
    expect(read("lib/hero.ts")).not.toMatch(/robots:|canonical:|noindex"/i);
  });

  it("ask = the KEEL line over the panel, the offline line with 128 GB and $299, See plans -> /pricing#plans", () => {
    const ask = HERO_OPTIONS.ask;
    expect(`${ask.title} ${ask.titleEm}`).toBe("AI that understands privacy.");
    const o = ask.offline!;
    expect(`${o.lead} ${o.product} ${o.text} ${o.price}`).toBe("Want it offline? Warden Pro is a private AI on a 128 GB flash drive. $299 once.");
    expect(o.cta).toBe("See plans");
    expect(o.href).toBe("/pricing#plans");
    expect(ask.cta).toBe("Start as guest");
    expect(read("components/marketing/HomeView.tsx")).toMatch(/askHero\.offline\.price/);
  });

  it("Start as guest goes to the guest chat /chat, never /login, with no age check", () => {
    const tryBox = read("components/marketing/GuestTryBox.tsx");
    const home = read("components/marketing/HomeView.tsx");
    expect(HERO_OPTIONS.ask.ctaHref).toBe("/chat");
    expect(tryBox).toContain('export const START_AS_GUEST_HREF = "/chat";');
    expect(tryBox).toMatch(/<Link href=\{START_AS_GUEST_HREF\} className="btn try-start">Start as guest /);
    // The glass (ask) branch of the try box has no /login link and no age gate.
    const glassBranch = tryBox.slice(tryBox.indexOf("if (glass) {"), tryBox.indexOf("export default GuestTryBox"));
    const glassOnly = glassBranch.slice(0, glassBranch.indexOf('<section id="try" className="try-box" aria-label="Try Citad3L free">'));
    expect(glassOnly).toContain("Start as guest");
    expect(glassOnly).not.toMatch(/\/login/);
    // The ask hero JSX in HomeView: no /login, no age check.
    const askJsx = home.slice(home.indexOf("{askHero ? ("), home.indexOf('<section className={`hero container'));
    expect(askJsx).toContain('variant="glass"');
    expect(askJsx).not.toMatch(/\/login/);
    expect(askJsx + glassOnly + read("lib/hero.ts")).not.toMatch(/your age|how old|18\+|date of birth|birthday|age gate/i);
    expect(read("lib/hero.ts")).not.toMatch(/["'`]\/login/);
  });

  it("only one GuestTryBox renders with the ask hero (the panel is the chat)", () => {
    const home = read("components/marketing/HomeView.tsx");
    const askJsx = home.slice(home.indexOf("{askHero ? ("), home.indexOf('<section className={`hero container'));
    expect(askJsx.match(/<GuestTryBox\b/g)?.length).toBe(1);
    // The classic try box lives only in the other branch of the same ternary.
    expect(home.match(/<GuestTryBox\b/g)?.length).toBe(2);
    expect(home).toMatch(/const askHero = hero\?\.layout === "panel" \? hero : null;/);
    expect(home).toMatch(/\{askHero \? \(/);
    expect(home).toContain("CC BOT ART SLOT");
  });

  it("the current hero JSX is still there word for word", () => {
    const home = read("components/marketing/HomeView.tsx");
    expect(home).toContain('<h1 className="display hero-title">Private AI. Fast answers.</h1>');
    expect(home).toContain("No ads. No training on your chats. Try Citad3L V1 Fast right below with no signup, or sign in for Private mode in a verified secure enclave.");
    expect(home).toContain("Try it free — no signup");
  });
});

describe("new copy: no vendor names, no E2EE claim, no fake stats", () => {
  const heroCopy = Object.values(HERO_OPTIONS)
    .flatMap((o) => [o.kicker, o.title, o.titleEm ?? "", o.sub, o.cta, ...(o.points ?? []), ...Object.values(o.offline ?? {})])
    .join("\n");
  // Visible strings of the glass panel, straight from the source.
  const glassCopy = ["Citad3L V1 Fast", "free, no signup", "free messages left", "Try one", "Guest chat · Enter to send", "Start as guest"].join("\n");
  const nudgeCopy = Object.values(lastFreeNudgeCopy()).join("\n");
  const sources = ["lib/hero.ts", "lib/guest-nudge.ts", "components/chat/LastFreeNudge.tsx", "components/marketing/HeroArt.tsx", "components/marketing/GuestTryBox.tsx", "components/marketing/HomeView.tsx"].map(read).join("\n");

  it("no vendor or model-provider names (leak-words list)", () => {
    expect(heroCopy).not.toMatch(LEAK_RE);
    expect(glassCopy).not.toMatch(LEAK_RE);
    expect(nudgeCopy).not.toMatch(LEAK_RE);
    expect(sources).not.toMatch(LEAK_RE);
  });

  it("no end-to-end / E2EE / encrypted claims", () => {
    const re = /end[- ]to[- ]end|\be2ee?\b|encrypt/i;
    expect(heroCopy).not.toMatch(re);
    expect(nudgeCopy).not.toMatch(re);
    for (const f of ["components/marketing/GuestTryBox.tsx", "components/marketing/HomeView.tsx", "lib/hero.ts"]) {
      expect(read(f), f).not.toMatch(/end[- ]to[- ]end|\be2ee?\b/i);
    }
  });

  it("the only privacy-tech wording is the approved Private-mode line", () => {
    const enclave = heroCopy.split("\n").filter((l) => /enclave/i.test(l));
    for (const l of enclave) expect(l).toMatch(/Private mode, which runs in a verified secure enclave/);
  });

  it("numbers in copy are real limits from lib/config.ts or approved Warden Pro facts (128 GB, $299) only", () => {
    const nums = [...(heroCopy + "\n" + nudgeCopy).matchAll(/\d+/g)].map((m) => Number(m[0]));
    // 3 also appears as the "3" in the Citad3L name.
    for (const n of nums) expect([1, 3, FREE_MESSAGES, FREE_DAILY_REPLIES, 128, 299], String(n)).toContain(n);
    expect(heroCopy).not.toMatch(/kickstarter|early bird|\$199|backer/i);
  });

  it("no promise that the AI answers everything", () => {
    expect(heroCopy + "\n" + glassCopy).not.toMatch(/answers? (anything|everything)|never refuses|no refusals|uncensored|no filters?/i);
  });
});

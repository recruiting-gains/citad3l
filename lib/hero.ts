/**
 * Homepage hero options (headline, subline, guest CTA label, layout and an art slot).
 *
 * Default is "ask" (CC BOT's pick, Option B): the headline over a frosted glass panel that IS the working guest chat
 * (GuestTryBox variant="glass"), with "Start as guest" -> /chat and one Warden Pro offline line underneath.
 * "current" renders the previous hero JSX exactly as before.
 *
 * Production pick: set the plain, non-secret Worker var HERO_VARIANT to "current", "dare", "aesthetics" or "value" (and
 * deploy, only with Cruz's OK). Unset or unknown keeps the default ("ask").
 *
 * Preview: /?hero=current (or ask, dare, aesthetics, value) works in `npm run dev` and any non-production build. Production
 * ignores ?hero= unless the Worker var HERO_PREVIEW_PARAM is "1" (for a private preview deployment). Unknown values always
 * fall back. The param only swaps harmless copy and layout: no metadata, canonical or robots tags change per variant.
 *
 * Copy rules: no vendor or model-provider names, no stats beyond real limits from lib/config.ts, and no privacy claims
 * beyond what the Private model actually does (only the approved "verified secure enclave" wording, only about Private).
 * No encryption claims anywhere else (tests/hero-and-nudge.test.ts checks). No promise that the AI answers everything.
 */
import { FREE_MESSAGES } from "@/lib/config";

export type HeroVariant = "current" | "ask" | "dare" | "aesthetics" | "value";
export type HeroOptionId = Exclude<HeroVariant, "current">;

/**
 * bold = left-aligned big type, art behind; centered = calm, art above the title; split = copy + 3 points left, art right;
 * panel = "ask": centered headline over the glass guest-chat panel, offline pill underneath.
 */
export type HeroLayout = "bold" | "centered" | "split" | "panel";

/** The slim "Want it offline?" pill under the "ask" panel. Facts approved by Keel: 128 GB, $299 one-time. */
export interface HeroOfflineLine {
  lead: string;
  product: string;
  text: string;
  price: string;
  cta: string;
  href: string;
}

/**
 * CC BOT ART SLOT. Final hero art (image or short muted loop) for one variant. Drop the file in public/hero/ and point
 * `src` at it (for example "/hero/aesthetics-rook.webp"). Leave a slot null to keep the CSS/SVG placeholder.
 */
export interface HeroArtAsset {
  kind: "image" | "video";
  /** Same-origin path under /public, e.g. "/hero/dare.mp4". No external hosts. */
  src: string;
  /** Required for images; for decorative video use "". */
  alt: string;
  /** Optional still frame for video (also same-origin). */
  poster?: string;
}

export interface HeroCopy {
  id: HeroOptionId;
  layout: HeroLayout;
  /** Small mono label above the title. */
  kicker: string;
  title: string;
  /** Optional tail of the title shown in the secondary colour ("ask": "privacy."). */
  titleEm?: string;
  /** Subline (not shown by the "panel" layout, which has the chat panel instead). */
  sub: string;
  /** Label on the signed-out primary button (signed-in visitors still see "Open chat"). */
  cta: string;
  /** Short list, only used by the split layout. */
  points?: string[];
  /** "ask" only: where "Start as guest" goes. Always the guest chat (/chat), never /login (no sign-in wall). */
  ctaHref?: string;
  /** "ask" only: the Warden Pro offline line. */
  offline?: HeroOfflineLine;
  /** CC BOT final art, or null for the built-in placeholder. Filled from HERO_ART. */
  art: HeroArtAsset | null;
}

/**
 * CC BOT ART SLOT, one per variant. Replace null with a HeroArtAsset when the final art lands. Nothing else needs to
 * change: components/marketing/HeroArt.tsx renders the asset in place of the placeholder.
 */
export const HERO_ART: Record<HeroOptionId, HeroArtAsset | null> = {
  ask: null,
  dare: null,
  aesthetics: null,
  value: null,
};

export const HERO_OPTIONS: Record<HeroOptionId, Omit<HeroCopy, "art">> = {
  ask: {
    id: "ask",
    layout: "panel",
    kicker: "",
    // Keel-approved line (CC BOT NOTES.md, Option B).
    title: "AI that understands",
    titleEm: "privacy.",
    sub: "",
    cta: "Start as guest",
    ctaHref: "/chat",
    offline: {
      lead: "Want it offline?",
      product: "Warden Pro",
      text: "is a private AI on a 128 GB flash drive.",
      price: "$299 once.",
      cta: "See plans",
      href: "/pricing#plans",
    },
  },
  dare: {
    id: "dare",
    layout: "bold",
    kicker: "Citad3L V1 Fast",
    title: "Go ahead. Try to get refused.",
    sub: "Ask the hard question. You get a straight answer when there is one, and a plain reason when there isn't. Try it right below, no signup.",
    cta: "Ask the hard one",
  },
  aesthetics: {
    id: "aesthetics",
    layout: "centered",
    kicker: "Private AI",
    title: "AI Privacy Meets Aesthetics.",
    sub: "A clean, calm place to think out loud. For the private stuff, sign in and use Private mode, which runs in a verified secure enclave.",
    cta: "Try it free — no signup",
  },
  value: {
    id: "value",
    layout: "split",
    kicker: "Free to try",
    title: "Real answers. No ads. No catch.",
    sub: "Ask anything and get a clear answer. Start right below, then keep your chats with a free account.",
    cta: "Ask your first question",
    points: [
      "No ads in your chats.",
      "No training on your chats.",
      `${FREE_MESSAGES} free messages with no signup and no card.`,
    ],
  },
};

export const HERO_VARIANTS: HeroVariant[] = ["current", "ask", "dare", "aesthetics", "value"];

/** Hero used when HERO_VARIANT is unset or unknown (and for unknown ?hero= preview values). */
export const DEFAULT_HERO: HeroVariant = "ask";

export function parseHeroVariant(raw: string | null | undefined): HeroVariant {
  const v = (raw ?? "").trim().toLowerCase();
  return (HERO_VARIANTS as string[]).includes(v) ? (v as HeroVariant) : DEFAULT_HERO;
}

export interface ResolveHeroOptions {
  /** HERO_VARIANT Worker var. */
  env?: string | null;
  /** ?hero= query value. */
  preview?: string | string[] | null;
  /** true in production builds (NODE_ENV === "production"). */
  production?: boolean;
  /** HERO_PREVIEW_PARAM === "1": allow ?hero= on a production build (private preview deployment only). */
  allowPreviewInProduction?: boolean;
}

/** Which variant id wins. A valid ?hero= wins outside production; otherwise HERO_VARIANT; otherwise DEFAULT_HERO ("ask"). */
export function resolveHeroVariant(opts: ResolveHeroOptions): HeroVariant {
  const raw = Array.isArray(opts.preview) ? opts.preview[0] : opts.preview;
  const previewAllowed = !opts.production || opts.allowPreviewInProduction === true;
  if (previewAllowed && raw) {
    const p = parseHeroVariant(raw);
    // An unknown preview value falls back to the default ("ask"), not to the env pick, so a typo is obvious in review.
    return p;
  }
  return parseHeroVariant(opts.env);
}

/** Hero to render, or null for "current" so HomeView renders the previous hero unchanged. */
export function resolveHero(opts: ResolveHeroOptions): HeroCopy | null {
  const v = resolveHeroVariant(opts);
  return v === "current" ? null : { ...HERO_OPTIONS[v], art: HERO_ART[v] };
}

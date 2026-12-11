import type { HeroArtAsset, HeroLayout } from "@/lib/hero";

/**
 * CC BOT ART SLOT for the homepage hero variants (lib/hero.ts -> HERO_ART).
 *
 * When `art` is set, this renders the final image or muted looping video from /public. Until then it renders a
 * placeholder: an abstract glass-rook mark drawn in inline SVG with CSS gradients. No external assets, no binary files,
 * no third-party requests. The placeholder is decorative (aria-hidden).
 */
export function HeroArt({ art, layout }: { art: HeroArtAsset | null; layout: HeroLayout }) {
  return (
    <div className={`hero-art hero-art-${layout}`} data-testid="hero-art-slot" data-art={art ? "final" : "placeholder"}>
      {art ? (
        art.kind === "video" ? (
          <video className="hero-art-media" src={art.src} poster={art.poster} autoPlay muted loop playsInline aria-label={art.alt || undefined} aria-hidden={art.alt ? undefined : true} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- same-origin static art from /public, sized by CSS
          <img className="hero-art-media" src={art.src} alt={art.alt} decoding="async" />
        )
      ) : (
        <HeroArtPlaceholder />
      )}
    </div>
  );
}

/** Placeholder only: a soft glass rook silhouette with a cyan-to-violet edge glow. Replace via HERO_ART, not here. */
function HeroArtPlaceholder() {
  return (
    <div className="hero-art-ph" aria-hidden="true">
      <span className="hero-art-glow" />
      <svg className="hero-art-rook" viewBox="0 0 120 160" fill="none">
        <defs>
          <linearGradient id="hero-rook-glass" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.16" />
            <stop offset="0.55" stopColor="#ffffff" stopOpacity="0.04" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0.10" />
          </linearGradient>
          <linearGradient id="hero-rook-edge" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#5ee6d0" stopOpacity="0.9" />
            <stop offset="1" stopColor="#8d7cff" stopOpacity="0.9" />
          </linearGradient>
        </defs>
        <path
          d="M24 18h14v12h12V18h20v12h12V18h14v30l-10 10v58l12 14v12H22v-12l12-14V58L24 48z"
          fill="url(#hero-rook-glass)"
          stroke="url(#hero-rook-edge)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path d="M34 58h52M34 116h52" stroke="#ffffff" strokeOpacity="0.12" />
        <path d="M44 66v42" stroke="#ffffff" strokeOpacity="0.18" strokeLinecap="round" />
      </svg>
    </div>
  );
}

export default HeroArt;

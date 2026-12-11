# Homepage hero options + guest "1 free message left" nudge

Branch `night/guest-nudge-hero-2026-12-11`. Local only, not deployed. Nothing changes on the live site until someone
sets `HERO_VARIANT` and deploys (with Cruz's OK). The nudge ships as soon as this branch is merged.

## 1. Hero options

Default is **current**: the existing hero, unchanged word for word ("Private AI. Fast answers."). Three switchable
options live in `lib/hero.ts`. Every option keeps the same buttons and behaviour as today: guests get the primary
button that jumps to the try box (or `/chat`), signed-in visitors get "Open chat", plus "See plans". The try box stays
right under the hero.

| id | Layout | Kicker (mono) | Headline | Subline | Primary button |
|---|---|---|---|---|---|
| `current` | Centered (today's hero) | — | Private AI. Fast answers. | No ads. No training on your chats. Try Citad3L V1 Fast right below with no signup, or sign in for Private mode in a verified secure enclave. | Try it free — no signup |
| `dare` | **Bold**: left-aligned, very big type, art sits faded behind on the right | Citad3L V1 Fast | Go ahead. Try to get refused. | Ask the hard question. You get a straight answer when there is one, and a plain reason when there isn't. Try it right below, no signup. | Ask the hard one |
| `aesthetics` | **Centered**, calm, round art (glass rook) above the title | Private AI | AI Privacy Meets Aesthetics. | A clean, calm place to think out loud. For the private stuff, sign in and use Private mode, which runs in a verified secure enclave. | Try it free — no signup |
| `value` | **Split**: copy + three points on the left, art on the right (stacks on phones) | Free to try | Real answers. No ads. No catch. | Ask anything and get a clear answer. Start right below, then keep your chats with a free account. | Ask your first question |

`value` points: "No ads in your chats." / "No training on your chats." / "5 free messages with no signup and no card."
(the 5 is `FREE_MESSAGES` from `lib/config.ts`, not hard-coded).

Styles: `app/globals.css`, block "Homepage hero options". Uses the site tokens (`--fg-2`, `--fg-3`, `--font-mono`),
Inter Tight display at -0.035em / 1.02, radii 20 and 999, cyan `#5ee6d0` / violet `#8d7cff` only inside the art
placeholder and the list dots. The current hero uses none of the new classes.

### Preview (local / non-production)

With `npm run dev` (port 3210), signed out:

- http://localhost:3210/ (current)
- http://localhost:3210/?hero=dare
- http://localhost:3210/?hero=aesthetics
- http://localhost:3210/?hero=value
- http://localhost:3210/?hero=current (explicit current)

Unknown values (`?hero=xyz`) fall back to current. In production builds `?hero=` is ignored unless the Worker var
`HERO_PREVIEW_PARAM` is `"1"` (meant only for a private preview deployment). The param only swaps copy and layout. The
page's metadata, canonical and robots tags never change per variant, so indexing stays exactly as it is today.

### Picking the production hero: `HERO_VARIANT`

Plain, non-secret Worker var. Values: `current` (default), `dare`, `aesthetics`, `value`. Anything else = current.

- Production: add `"HERO_VARIANT": "value"` (for example) under `vars` in `wrangler.jsonc`, then deploy with Cruz's OK.
- Local: `HERO_VARIANT=value npm run dev`, or put `HERO_VARIANT=value` in your local `.env`.
- Optional: `HERO_PREVIEW_PARAM=1` on a preview deployment lets `?hero=` work there.

Note: `.env.example` is not edited on this branch (the night job could not read it), so add these two lines there by
hand when merging:

```
# Homepage hero option: current (default) | dare | aesthetics | value. Plain var, not a secret.
HERO_VARIANT=current
# Set to 1 only on a private preview deployment to allow ?hero= in a production build.
HERO_PREVIEW_PARAM=
```

### Where CC BOT final art goes

1. Put the file in `public/hero/` (same origin, no external hosts), e.g. `public/hero/aesthetics-rook.webp` or a short
   muted loop `public/hero/dare.mp4`.
2. In `lib/hero.ts`, set the matching entry of **`HERO_ART`** (marked "CC BOT ART SLOT"):
   `aesthetics: { kind: "image", src: "/hero/aesthetics-rook.webp", alt: "Glass chess rook" }` or
   `dare: { kind: "video", src: "/hero/dare.mp4", alt: "", poster: "/hero/dare.webp" }`.
3. `components/marketing/HeroArt.tsx` renders it in place of the placeholder. Nothing else changes.

Suggested sizes: `dare` wide-ish, sits faded behind text (about 840x840, transparent or dark background);
`aesthetics` round crop (440x440, subject centered); `value` 4:5 portrait (about 800x1000; it crops to 16:9 on phones).
Until art lands, each slot shows a CSS/SVG glass-rook placeholder (no binary files).

## 2. Guest nudge: "You have 1 free message left."

Where: both guest chat surfaces.
- Home try box: `components/marketing/GuestTryBox.tsx` (inside the chat log).
- `/chat` guest view: `components/chat/ChatWorkspace.tsx` (in the composer dock, where "Save your chat" sits).

When: guests only, exactly 1 free message left (after message 4 of the 5 in `TRIAL_REPLIES`), once the reply has
finished. Uses the count the server already sends back (`#24` server-side cap), not a new client counter. Rule lives in
`shouldShowLastFreeNudge()` in `lib/guest-nudge.ts`. It never returns true for a signed-in user. While it shows, the
"Save your chat" bar hides (one ask at a time).

Copy: **"You have 1 free message left."** Create a free account to keep this chat and get 3 messages every day. No card
needed. / "You can still send your last message." The 3 comes from `FREE_DAILY_REPLIES` in `lib/config.ts`.

Buttons:
- **Create free account** opens the existing email + 6-digit-code form inline (no new auth work). Callback
  `/chat/saved`, which moves the guest chat into the new account (the transcript is stashed just before redirect).
- **Not now** (or Escape) hides it for the rest of the tab session (`sessionStorage`, no cookie).

Never: no modal, no sign-in wall, no age gate, composer stays usable, no focus stealing, no tracking or analytics
events, no third-party scripts, no logging of guest messages.

### Seeing the nudge without spending real messages (dev only)

`?nudge=preview` forces the nudge to show. Honoured only when `NODE_ENV !== "production"`.

- http://localhost:3210/?nudge=preview (home try box: the nudge sits in the chat log)
- http://localhost:3210/chat?nudge=preview (guest /chat: the nudge sits above the composer)
- Combine: http://localhost:3210/?hero=value&nudge=preview

If you dismissed it earlier in the same tab, open a new tab (dismissal is per tab session).

## 3. Tests

`tests/hero-and-nudge.test.ts`: nudge condition (guest-only, exactly 1 left, hides while streaming / dismissed /
capped, preview dev-only), copy numbers come from config, LastFreeNudge only rendered on guest paths, hero resolver
(defaults to current, unknown -> current, valid ids, production ignores `?hero=`), no per-variant metadata/robots,
current hero text intact, and a copy check: no vendor names (`tests/leak-words.ts`), no end-to-end / E2EE /
"encrypted", only the approved enclave line, only real numbers, no "answers everything" promise.

## 4. Open questions for Cruz

1. Which hero goes live, if any? (Default stays current until you pick.)
2. `dare` headline: "Go ahead. Try to get refused." reads as a promise of fewer refusals. The subline is careful
   ("a plain reason when there isn't"), but do you want that headline at all, or a softer one?
3. `value` point "No ads in your chats." and "No training on your chats." reuse today's hero claims. OK to keep?
4. Want a softer first mention earlier (for example after message 2)? Today the existing "Save your chat" bar already
   does that, so this branch adds only the 1-left nudge.
5. CC BOT art: confirm sizes above and whether `dare` should be a short loop or a still.

/**
 * "1 free message left" guest nudge: the pure rules, shared by the home try box (components/marketing/GuestTryBox.tsx)
 * and the /chat guest view (components/chat/ChatWorkspace.tsx). The UI is components/chat/LastFreeNudge.tsx.
 *
 * Gentle and dismissible: it never blocks the composer, never shows to signed-in users, and "Not now" hides it for the
 * rest of the browser tab session (sessionStorage, no cookies). No tracking or analytics events, no message logging.
 */
import { FREE_DAILY_REPLIES } from "@/lib/config";

/** sessionStorage key for "Not now". Tab-scoped, holds only "1". */
export const LAST_FREE_NUDGE_DISMISS_KEY = "citad3l_last_free_nudge_dismissed";

export interface LastFreeNudgeState {
  signedIn: boolean;
  /** Free guest messages left, as the server last reported it (the client already tracks this). */
  remaining: number;
  /** Guest is out of messages (the signup card shows instead). */
  capped?: boolean;
  /** A reply is still streaming: wait until it finishes. */
  busy?: boolean;
  dismissed?: boolean;
  /** Dev-only ?nudge=preview: show it regardless of the count (never in production builds). */
  preview?: boolean;
}

/** Show the nudge only to guests, only with exactly 1 free message left, once the reply is done, until dismissed. */
export function shouldShowLastFreeNudge(s: LastFreeNudgeState): boolean {
  if (s.signedIn || s.dismissed || s.busy) return false;
  if (s.preview) return true;
  return !s.capped && s.remaining === 1;
}

/** ?nudge=preview is honoured only outside production builds, so screenshots don't need 4 real guest messages. */
export function nudgePreviewRequested(search: string | null | undefined, production: boolean): boolean {
  if (production || !search) return false;
  return new URLSearchParams(search).get("nudge") === "preview";
}

/** Nudge copy. Numbers come from lib/config.ts only. No vendor names, no encryption claims. */
export function lastFreeNudgeCopy(dailyFree: number = FREE_DAILY_REPLIES): { title: string; body: string; note: string } {
  const perks = dailyFree > 0
    ? `Create a free account to keep this chat and get ${dailyFree} message${dailyFree === 1 ? "" : "s"} every day. No card needed.`
    : "Create a free account to keep this chat. No card needed.";
  return {
    title: "You have 1 free message left.",
    body: perks,
    note: "You can still send your last message.",
  };
}

export function readNudgeDismissed(): boolean {
  try { return window.sessionStorage.getItem(LAST_FREE_NUDGE_DISMISS_KEY) === "1"; } catch { return false; }
}

export function writeNudgeDismissed(): void {
  try { window.sessionStorage.setItem(LAST_FREE_NUDGE_DISMISS_KEY, "1"); } catch { /* storage blocked: component state still hides it */ }
}

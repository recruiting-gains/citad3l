"use client";

import { useCallback, useEffect, useState } from "react";
import { EmailCodeForm } from "@/components/auth/EmailCodeForm";
import { lastFreeNudgeCopy, nudgePreviewRequested, readNudgeDismissed, writeNudgeDismissed } from "@/lib/guest-nudge";

/**
 * Inline "1 free message left" nudge for signed-out guests, used by the home try box and the /chat guest view. The
 * parent decides when to render it with shouldShowLastFreeNudge() (lib/guest-nudge.ts), which never returns true for a
 * signed-in user. It offers the existing email-code signup inline (callback /chat/saved moves the guest chat into the new
 * account), can be dismissed with "Not now" or Escape, and never blocks the composer. No modal, no age gate, no sign-in
 * wall, no focus stealing. Privacy: no tracking or funnel events, no third-party scripts, nothing about the guest's
 * messages is logged. The only network call is the existing email-code signup, and only if the guest chooses it.
 */
export interface LastFreeNudgeProps {
  onDismiss: () => void;
  /** Stash the guest transcript so /chat/saved can move it into the new account. */
  beforeRedirect: () => void;
  idPrefix: string;
  className?: string;
}

export function LastFreeNudge({ onDismiss, beforeRedirect, idPrefix, className = "" }: LastFreeNudgeProps) {
  const [open, setOpen] = useState(false);
  const copy = lastFreeNudgeCopy();

  return (
    <div
      className={`try-soft-save last-free-nudge${className ? ` ${className}` : ""}`}
      role="region"
      aria-label="One free message left"
      data-testid="last-free-nudge"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onDismiss(); } }}
    >
      <div className="try-soft-save-row">
        <p className="try-soft-save-text" role="status">
          <strong>{copy.title}</strong> {copy.body}
        </p>
        <div className="try-soft-save-actions">
          {!open && (
            <button type="button" className="btn btn-primary btn-sm" data-testid="last-free-nudge-signup" onClick={() => setOpen(true)}>
              Create free account
            </button>
          )}
          <button type="button" className="try-soft-save-dismiss" aria-label="Not now, keep chatting" data-testid="last-free-nudge-dismiss" onClick={onDismiss}>
            Not now
          </button>
        </div>
      </div>
      {open && (
        <div className="try-soft-save-form">
          <EmailCodeForm callbackUrl="/chat/saved" sendLabel="Email me a code" idPrefix={idPrefix} compact beforeRedirect={beforeRedirect} />
        </div>
      )}
      <p className="last-free-nudge-note">{copy.note}</p>
    </div>
  );
}

/**
 * Dismissal + dev preview state for the nudge. Reads sessionStorage and the URL after mount (no hydration mismatch).
 * ?nudge=preview only works when NODE_ENV is not "production" (the check is compiled out of production bundles).
 */
export function useLastFreeNudge(): { dismissed: boolean; dismiss: () => void; preview: boolean } {
  const [dismissed, setDismissed] = useState(false);
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    setDismissed(readNudgeDismissed());
    setPreview(nudgePreviewRequested(window.location.search, process.env.NODE_ENV === "production"));
  }, []);
  const dismiss = useCallback(() => { setDismissed(true); writeNudgeDismissed(); }, []);
  return { dismissed, dismiss, preview };
}

export default LastFreeNudge;

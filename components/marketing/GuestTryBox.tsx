"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Markdown } from "@/components/chat/Markdown";
import { EmailCodeForm } from "@/components/auth/EmailCodeForm";
import { LastFreeNudge, useLastFreeNudge } from "@/components/chat/LastFreeNudge";
import { shouldShowLastFreeNudge } from "@/lib/guest-nudge";
import { loadGuestChat, saveGuestChat, type GuestTurn } from "@/lib/guest-chat-client";
import { isSlashImageCommand, looksLikeImageRequest } from "@/lib/image-intent";
import { useTurnstile } from "@/components/TurnstileWidget";
import { trackFunnelEvent } from "@/lib/events-client";

/**
 * Home page "try it free" chat. Signed-out visitors get a few free messages on Citad3L V1 Fast (the server enforces the
 * cap with a signed cookie + per-IP and site-wide daily limits). After message 2 a non-blocking "save your chat" bar
 * lets them keep the transcript with a 6-digit email code; when they run out, the box prompts them to continue.
 */

type Turn = GuestTurn & { id: string; status?: "streaming" | "done" | "error" };

const SUGGESTIONS = [
  "Plan a focused 4-hour work block today and cut half my meetings",
  "Write a calm, firm email turning down unpaid extra work",
  "Give me a 5-step checklist to tighten privacy on a new phone",
];

let seq = 0;
const nid = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`;

export interface GuestTryBoxProps {
  freeLimit: number;
  initialUsed: number;
  mediaEnabled?: boolean;
  /**
   * "glass" = the "ask" homepage hero (CC BOT Option B): the same working guest chat, restyled as the frosted glass panel
   * with message pips, a big "Ask anything…" input, "Try one" rows and a "Start as guest" link to the guest chat at /chat
   * (never /login: no sign-in wall). Default keeps the classic try box below the hero, unchanged.
   */
  variant?: "default" | "glass";
}

/** Guest chat route for "Start as guest". Signed-out /chat is the full guest chat; /login would force sign-in. */
export const START_AS_GUEST_HREF = "/chat";

export function GuestTryBox({ freeLimit, initialUsed, mediaEnabled = false, variant = "default" }: GuestTryBoxProps) {
  const glass = variant === "glass";
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState(initialUsed);
  const [notice, setNotice] = useState<string | null>(null);
  const [challengeRequired, setChallengeRequired] = useState(false);
  const turnstile = useTurnstile("guest-chat", { active: challengeRequired });
  const [capped, setCapped] = useState(initialUsed >= freeLimit);
  const [softSaveDismissed, setSoftSaveDismissed] = useState(false);
  const [softSaveOpen, setSoftSaveOpen] = useState(false);
  const [imageUpgradeOpen, setImageUpgradeOpen] = useState(false);
  const lastNudge = useLastFreeNudge();
  const softShownLogged = useRef(false);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const saved = loadGuestChat();
    if (saved.length) setTurns(saved.map((m) => ({ ...m, id: nid(), status: "done" })));
  }, []);

  useEffect(() => {
    if (!busy) saveGuestChat(turns.filter((t) => t.status !== "error"));
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy]);

  const hasCompletedReply = turns.some((t) => t.role === "assistant" && t.status === "done");
  // "1 free message left" nudge: once the reply to the guest's next-to-last free message has finished (4 of 5, using the
  // server-reported count). It replaces the soft save bar while it shows (one ask at a time) and never blocks the last send.
  const showLastNudge = shouldShowLastFreeNudge({ signedIn: false, remaining: freeLimit - used, capped, busy, dismissed: lastNudge.dismissed, preview: lastNudge.preview });
  const showSoftSave = !capped && !softSaveDismissed && !showLastNudge && used >= 2 && hasCompletedReply;

  useEffect(() => {
    if (showSoftSave && !softShownLogged.current) {
      softShownLogged.current = true;
      trackFunnelEvent("soft_save_shown", "/");
    }
  }, [showSoftSave]);

  const remaining = Math.max(0, freeLimit - used);

  const send = async (raw: string) => {
    const message = raw.trim();
    if (!message || busy || capped || !turnstile.ready) return;
    setNotice(null);

    if (mediaEnabled && looksLikeImageRequest(message)) {
      setImageUpgradeOpen(true);
      trackFunnelEvent("image_upgrade_shown", "/");
      if (isSlashImageCommand(message)) {
        setText("");
        return;
      }
    }

    const history = turns.filter((t) => t.status === "done").map(({ role, content }) => ({ role, content })).slice(-10);
    const uid = nid();
    const aid = nid();
    setTurns((ts) => [...ts, { id: uid, role: "user", content: message, status: "done" }, { id: aid, role: "assistant", content: "", status: "streaming" }]);
    setText("");
    setBusy(true);
    trackFunnelEvent("guest_message_sent", "/");
    const patch = (f: (t: Turn) => Turn) => setTurns((ts) => ts.map((t) => (t.id === aid ? f(t) : t)));
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, model: "citad3l-v1", history, turnstileToken: turnstile.token ?? undefined }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const d = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string }; usage?: { used?: number } } | null;
        const code = d?.error?.code ?? "";
        if (typeof d?.usage?.used === "number") setUsed(d.usage.used);
        setTurns((ts) => ts.filter((t) => t.id !== aid && t.id !== uid));
        setText(message);
        if (code === "challenge_required") { setChallengeRequired(true); setNotice(d?.error?.message ?? "Quick check to keep free messages free."); }
        else if (code === "signup_required") { setCapped(true); setNotice(d?.error?.message ?? null); }
        else if (code === "content_policy") { setTurns((ts) => [...ts, { id: uid, role: "user", content: message, status: "done" }, { id: aid, role: "assistant", content: d?.error?.message ?? "That request isn't allowed.", status: "done" }]); setText(""); }
        else setNotice(d?.error?.message ?? "Something went wrong. Try again in a moment.");
        return;
      }
      setChallengeRequired(false);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let ended = false;
      const handle = (block: string) => {
        let ev = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (!data.length) return;
        let d: Record<string, unknown>;
        try { d = JSON.parse(data.join("\n")); } catch { return; }
        const usage = d.usage as { used?: number } | undefined;
        if (typeof usage?.used === "number") { setUsed(usage.used); if (usage.used >= freeLimit) setCapped(true); }
        if (ev === "delta" && typeof d.text === "string") patch((t) => ({ ...t, content: t.content + (d.text as string) }));
        else if (ev === "done") { ended = true; patch((t) => ({ ...t, status: "done" })); }
        else if (ev === "refused") { ended = true; patch((t) => ({ ...t, content: String(d.message ?? "That request isn't allowed."), status: "done" })); }
        else if (ev === "error") { ended = true; patch((t) => ({ ...t, status: "error", content: t.content || String(d.message ?? "The reply failed.") })); }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
      }
      if (buf.trim()) handle(buf);
      if (!ended) patch((t) => ({ ...t, status: t.content ? "done" : "error", content: t.content || "The reply was cut off. Try again." }));
    } catch {
      if (!ac.signal.aborted) patch((t) => ({ ...t, status: "error", content: t.content || "Connection lost. Try again." }));
      else patch((t) => ({ ...t, status: t.content ? "done" : "error" }));
    } finally {
      turnstile.reset();
      abortRef.current = null;
      setBusy(false);
      if (!capped) inputRef.current?.focus();
    }
  };

  const empty = turns.length === 0;
  const saveTurns = () => saveGuestChat(turns.filter((t) => t.status !== "error"));

  const nudgeEl = showLastNudge && (
    <LastFreeNudge
      idPrefix="try-last"
      onDismiss={() => { lastNudge.dismiss(); inputRef.current?.focus({ preventScroll: true }); }}
      beforeRedirect={saveTurns}
    />
  );

  const turnsEl = turns.map((t) => (
    <div key={t.id} className={`try-msg is-${t.role}${t.status === "error" ? " is-error" : ""}`}>
      {t.role === "assistant" ? (
        t.content ? <Markdown content={t.content} /> : <span className="try-typing" aria-label="Thinking"><span /><span /><span /></span>
      ) : (
        <p>{t.content}</p>
      )}
    </div>
  ));

  const imageCardEl = mediaEnabled && imageUpgradeOpen && (
    <div className="upgrade-card" role="region" aria-label="Citad3L Image upgrade">
      <div className="upgrade-card-top">
        <div>
          <p className="upgrade-card-title">Image generation comes with Pro</p>
          <p className="upgrade-card-sub">Citad3L V1 Fast here is text-only. Upgrade to Pro ($20/month) for Citad3L Image with crisp text, plus Private mode and Swarm.</p>
        </div>
        <button type="button" className="upgrade-card-close" aria-label="Dismiss image upgrade card" onClick={() => setImageUpgradeOpen(false)}>×</button>
      </div>
      <div className="upgrade-card-actions">
        <Link href="/pricing#plans" className="btn btn-primary btn-sm" onClick={() => trackFunnelEvent("image_upgrade_clicked", "/")}>See Pro ($20/mo)</Link>
        <Link href="/login?next=/chat" className="btn btn-secondary btn-sm">Sign in</Link>
      </div>
    </div>
  );

  const softSaveEl = showSoftSave && (
    <div className="try-soft-save" role="region" aria-label="Save your chat">
      <div className="try-soft-save-row">
        <p className="try-soft-save-text">
          <strong>Save your chat</strong> and get 3 messages every day on Citad3L V1 Fast with a free account. No card needed.
        </p>
        <div className="try-soft-save-actions">
          {!softSaveOpen && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setSoftSaveOpen(true);
                trackFunnelEvent("soft_save_clicked", "/");
              }}
            >
              Save my chat
            </button>
          )}
          <button
            type="button"
            className="try-soft-save-dismiss"
            aria-label="Dismiss save prompt"
            onClick={() => { setSoftSaveOpen(false); setSoftSaveDismissed(true); }}
          >
            {softSaveOpen ? "Close" : "Not now"}
          </button>
        </div>
      </div>
      {softSaveOpen && (
        <div className="try-soft-save-form">
          <EmailCodeForm
            callbackUrl="/chat/saved"
            sendLabel="Email me a code"
            idPrefix="try-soft"
            compact
            beforeRedirect={saveTurns}
          />
        </div>
      )}
    </div>
  );

  const bottomEl = (
    <>
      {challengeRequired && !capped && turnstile.box}
      {capped ? (
        <div className="try-save">
          <p className="try-save-kicker">You&apos;ve used your {freeLimit} free messages</p>
          <span className="guest-meter" aria-hidden="true">
            <i className="is-used" /><i className="is-used" /><i className="is-used" /><i className="is-used" /><i className="is-used" />
            <span className="guest-meter-arrow" />
            <i className="is-daily" /><i className="is-daily" /><i className="is-daily" />
          </span>
          <p className="try-save-title">Create a free account for 3 messages every day on Citad3L V1 Fast</p>
          <p className="try-save-sub">{notice && !/used your/i.test(notice) ? notice : "Keep this chat and come back tomorrow on Fast or Private. We'll email a 6-digit code. No card needed."}</p>
          <div className="try-save-actions">
            <EmailCodeForm callbackUrl="/chat/saved" sendLabel="Save my chat" idPrefix="try" compact beforeRedirect={saveTurns} />
          </div>
        </div>
      ) : (
        <form className={`try-input${glass ? " try-input-glass" : ""}`} onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          {glass && <i className="try-caret" aria-hidden="true" />}
          <label htmlFor="try-text" className="sr-only">Message Citad3L</label>
          <textarea
            id="try-text"
            ref={inputRef}
            className="try-textarea"
            rows={1}
            maxLength={2000}
            placeholder="Ask anything…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text); }
            }}
            disabled={busy}
          />
          {busy ? (
            <button type="button" className="btn btn-secondary try-send" onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" className="btn btn-primary try-send" disabled={!text.trim() || !turnstile.ready}>Send</button>
          )}
        </form>
      )}
      {notice && !capped && <p className="field-error try-notice" role="alert">{notice}</p>}
    </>
  );

  if (glass) {
    // CC BOT ART SLOT (panel): the glass look is CSS only (.try-box.is-glass in app/globals.css). Final art for the panel
    // (texture, rim light, emblem) drops in there or via HERO_ART.ask in lib/hero.ts; no binary files here.
    return (
      <section id="try" className="try-box is-glass" aria-label="Guest chat">
        <div className="try-head">
          <span className="try-title"><span className="try-dot" aria-hidden="true" /> <b>Citad3L V1 Fast</b> · free, no signup</span>
          <span className="try-count tnum" aria-live="polite">
            <span className="try-pips" aria-hidden="true">
              {Array.from({ length: freeLimit }, (_, i) => <i key={i} className={i < remaining ? "is-left" : undefined} />)}
            </span>
            {capped ? "Free messages used" : `${remaining} of ${freeLimit} free messages left`}
          </span>
        </div>

        {(!empty || nudgeEl) && (
          <div className="try-log" ref={logRef} aria-live="polite">
            {turnsEl}
            {nudgeEl}
          </div>
        )}

        {imageCardEl}
        {softSaveEl}
        {bottomEl}

        {empty && !capped && (
          <div className="try-tries">
            <span className="try-tries-lbl">Try one</span>
            {SUGGESTIONS.map((s, i) => (
              <button key={s} type="button" className={`try-row${i === 1 ? " is-second" : ""}`} disabled={busy || capped} onClick={() => void send(s)}>
                <span>{s}</span><span className="try-row-go" aria-hidden="true">→</span>
              </button>
            ))}
          </div>
        )}

        {!capped && (
          <div className="try-foot">
            <span className="try-foot-note">Guest chat · Enter to send</span>
            <Link href={START_AS_GUEST_HREF} className="btn try-start">Start as guest <span aria-hidden="true">→</span></Link>
          </div>
        )}
      </section>
    );
  }

  return (
    <section id="try" className="try-box" aria-label="Try Citad3L free">
      <div className="try-head">
        <span className="try-title"><span className="try-dot" aria-hidden="true" /> Citad3L V1 Fast · free, no signup</span>
        <span className="try-count tnum" aria-live="polite">{capped ? "Free messages used" : `${remaining} of ${freeLimit} free messages left`}</span>
      </div>

      <div className="try-log" ref={logRef} aria-live="polite">
        {empty ? (
          <div className="try-empty">
            <p className="try-empty-text">Private and fast. Pick a prompt or ask anything below.</p>
            <div className="try-suggest">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="try-chip" disabled={busy || capped} onClick={() => void send(s)}>{s}</button>
              ))}
            </div>
          </div>
        ) : (
          turnsEl
        )}
        {nudgeEl}
      </div>

      {imageCardEl}
      {softSaveEl}
      {bottomEl}
    </section>
  );
}

export default GuestTryBox;

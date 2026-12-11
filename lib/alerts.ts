import type Stripe from "stripe";

/**
 * Owner alerts for money events (see docs/ALERTS-PLAN.md).
 *
 * alertFromEvent() is pure: it turns a Stripe event into a short alert with no personal data. Customer, charge and
 * dispute ids are masked; emails, names and card details are never read. dispatchAlert() hands the alert to an
 * injectable sender. The default sender only writes one scrubbed console line; nothing is emailed or sent anywhere
 * until a real sender is wired in on purpose.
 */

export type AlertKind = "payment_failed" | "dispute" | "refund" | "new_sale";
export type AlertSeverity = "critical" | "warning" | "info";
export type Alert = { kind: AlertKind; severity: AlertSeverity; title: string; body: string; eventId: string };
export type AlertSender = (alert: Alert) => void | Promise<void>;

/** Keeps the id prefix and the last 4 characters: "cus_ABCDEFGH1234" -> "cus_…1234". */
export function maskId(id: string | null | undefined): string {
  if (!id) return "unknown";
  const cut = id.indexOf("_");
  const prefix = cut > 0 && cut < 8 ? id.slice(0, cut + 1) : "";
  const rest = id.slice(prefix.length);
  if (rest.length <= 4) return `${prefix}…`;
  return `${prefix}…${rest.slice(-4)}`;
}

/** Cents to "$20.00 USD". Non-USD currencies keep the code without a $ sign. */
export function formatAmount(cents: number | null | undefined, currency: string | null | undefined): string {
  const code = (currency || "usd").toUpperCase();
  const value = ((cents ?? 0) / 100).toFixed(2);
  return code === "USD" ? `$${value} USD` : `${value} ${code}`;
}

function idOf(v: string | { id?: string } | null | undefined): string | null {
  if (!v) return null;
  return typeof v === "string" ? v : v.id ?? null;
}

function day(unixSeconds: number | null | undefined): string | null {
  return unixSeconds ? new Date(unixSeconds * 1000).toISOString().slice(0, 10) : null;
}

/** Returns an alert for the four money events we watch, or null for everything else. */
export function alertFromEvent(event: Stripe.Event): Alert | null {
  const eventId = event.id;
  switch (event.type) {
    case "invoice.payment_failed": {
      const inv = event.data.object as Stripe.Invoice;
      const amount = formatAmount(inv.amount_due, inv.currency);
      const next = day(inv.next_payment_attempt);
      return {
        kind: "payment_failed",
        severity: "warning",
        title: `Payment failed: ${amount}`,
        body: [
          `A subscription payment of ${amount} did not go through (attempt ${inv.attempt_count ?? 1}).`,
          `Customer ${maskId(idOf(inv.customer))}, invoice ${maskId(inv.id)}.`,
          next ? `Stripe will retry on ${next}.` : "No automatic retry is scheduled.",
          "The member's plan is now past due. Check the invoice in the Stripe dashboard; the member can update their card in Manage billing.",
        ].join(" "),
        eventId,
      };
    }
    case "charge.dispute.created": {
      const d = event.data.object as Stripe.Dispute;
      const amount = formatAmount(d.amount, d.currency);
      const due = day(d.evidence_details?.due_by);
      return {
        kind: "dispute",
        severity: "critical",
        title: `Dispute opened: ${amount}`,
        body: [
          `A card dispute for ${amount} was opened (reason: ${d.reason || "not given"}).`,
          `Dispute ${maskId(d.id)}, charge ${maskId(idOf(d.charge))}.`,
          due ? `Evidence is due by ${due}.` : "Check the evidence deadline in the Stripe dashboard.",
          "Gather the receipt, sign-up date and usage history and submit evidence before the deadline.",
        ].join(" "),
        eventId,
      };
    }
    case "charge.refunded": {
      const ch = event.data.object as Stripe.Charge;
      if (!(ch.amount_refunded > 0)) return null;
      const refunded = formatAmount(ch.amount_refunded, ch.currency);
      const full = ch.amount_refunded >= ch.amount;
      return {
        kind: "refund",
        severity: "warning",
        title: `Refund: ${refunded}${full ? "" : " (partial)"}`,
        body: [
          `${refunded} of ${formatAmount(ch.amount, ch.currency)} was refunded.`,
          `Customer ${maskId(idOf(ch.customer))}, charge ${maskId(ch.id)}.`,
          "Confirm the refund was intended and check whether the member's plan should also be canceled.",
        ].join(" "),
        eventId,
      };
    }
    case "checkout.session.completed": {
      const s = event.data.object as Stripe.Checkout.Session;
      if (s.mode !== "subscription") return null;
      const plan = s.metadata?.plan === "max" ? "Max" : "Pro";
      const amount = formatAmount(s.amount_total, s.currency);
      return {
        kind: "new_sale",
        severity: "info",
        title: `New ${plan} subscription: ${amount}`,
        body: [
          `A new ${plan} subscription was paid (${amount} at checkout).`,
          `Customer ${maskId(idOf(s.customer))}, subscription ${maskId(idOf(s.subscription))}.`,
          "No action needed. The welcome checklist is in docs/ONBOARDING-CHECKLIST.md.",
        ].join(" "),
        eventId,
      };
    }
    default:
      return null;
  }
}

/** Default sender: one scrubbed log line. Sends nothing. */
export const logOnlySender: AlertSender = (alert) => {
  console.warn(`[alert] ${alert.severity} ${alert.kind} event=${alert.eventId} ${alert.title}`);
};

/** Hands the alert to `sender`. Never throws: a broken sender must not fail the caller. */
export async function dispatchAlert(alert: Alert, sender: AlertSender = logOnlySender): Promise<"sent" | "failed"> {
  try {
    await sender(alert);
    return "sent";
  } catch {
    console.error(`[alert] sender failed for ${alert.kind} event=${alert.eventId}`);
    return "failed";
  }
}

/**
 * Webhook hook. Call after applyStripeEvent succeeds. "duplicate" means this event id was already stored (a Stripe
 * retry), so it was already alerted and is skipped. Never throws.
 */
export async function alertForStripeEvent(
  event: Stripe.Event,
  result: "processed" | "duplicate" | "ignored",
  sender: AlertSender = logOnlySender,
): Promise<"sent" | "failed" | "skipped"> {
  if (result === "duplicate") return "skipped";
  try {
    const alert = alertFromEvent(event);
    if (!alert) return "skipped";
    return await dispatchAlert(alert, sender);
  } catch {
    return "failed";
  }
}

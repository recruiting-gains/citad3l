import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getStripe, planForPrice } from "./stripe";
import { referralOnInvoicePaid, referralOnPaymentReversal } from "./referrals";
import { recordPaymentSource } from "./source-tracking";
import { OPEN_SUBSCRIPTION_STATUSES } from "./checkout-guard";

export { OPEN_SUBSCRIPTION_STATUSES, pickOpenSubscription, subscriptionItemAndPrice } from "./checkout-guard";
export type { StripeSubLite } from "./checkout-guard";

type Sub = Stripe.Subscription & { current_period_start?: number; current_period_end?: number };

function periodOf(sub: Sub) {
  const item = sub.items?.data?.[0] as (Stripe.SubscriptionItem & { current_period_start?: number; current_period_end?: number }) | undefined;
  const s = sub.current_period_start ?? item?.current_period_start;
  const e = sub.current_period_end ?? item?.current_period_end;
  return { start: s ? new Date(s * 1000) : null, end: e ? new Date(e * 1000) : null };
}
function mapStatus(s: Stripe.Subscription.Status): "active" | "past_due" | "canceled" | "trialing" {
  if (s === "active" || s === "trialing") return "active";
  if (s === "past_due" || s === "unpaid" || s === "incomplete") return "past_due";
  return "canceled";
}

async function findUserId(customerId: string | null, metaUserId?: string | null) {
  if (metaUserId) {
    const u = await prisma.user.findUnique({ where: { id: metaUserId }, select: { id: true } });
    if (u) return u.id;
  }
  if (customerId) {
    const e = await prisma.entitlement.findUnique({ where: { stripeCustomerId: customerId } });
    if (e) return e.userId;
  }
  return null;
}

/**
 * Stripe can deliver events late or out of order, so subscription events are applied from the subscription's CURRENT
 * state (re-read from Stripe), not the snapshot inside the event. Falls back to the event copy if Stripe is unreachable.
 */
async function freshSubscription(sub: Sub): Promise<Sub> {
  try {
    const stripe = getStripe();
    if (!stripe || !sub?.id) return sub;
    return ((await stripe.subscriptions.retrieve(sub.id)) as unknown as Sub) ?? sub;
  } catch {
    return sub;
  }
}

/** True when an event for `subId` must not touch an entitlement that is linked to a DIFFERENT, newer subscription. */
export function isStaleForEntitlement(ent: { stripeSubscriptionId: string | null } | null, subId: string, subStatus: string): boolean {
  if (!ent?.stripeSubscriptionId || ent.stripeSubscriptionId === subId) return false;
  // Another subscription is linked. Only an OPEN subscription may take over (a real new plan); an ended or
  // incomplete one is a leftover and is ignored so it can't drop or replace the plan that is paying now.
  return !OPEN_SUBSCRIPTION_STATUSES.has(subStatus);
}

/** Applies a Stripe event to entitlements. Returns "duplicate" when the event id was already processed. */
export async function applyStripeEvent(event: Stripe.Event): Promise<"processed" | "duplicate" | "ignored"> {
  try {
    await prisma.stripeEvent.create({ data: { id: event.id, type: event.type } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "duplicate";
    throw e;
  }
  try {
    return await handle(event);
  } catch (e) {
    // allow Stripe to retry on failure
    await prisma.stripeEvent.delete({ where: { id: event.id } }).catch(() => {});
    throw e;
  }
}

async function checkCompletedCheckout(stripe: Stripe, customer: string, completedSessionId: string) {
  try {
    for await (const session of stripe.checkout.sessions.list({ customer, status: "open", limit: 100 })) {
      if (session.id !== completedSessionId && session.mode === "subscription") await stripe.checkout.sessions.expire(session.id).catch(() => {});
    }
  } catch {
    // Best-effort cleanup after the entitlement is saved.
  }
  try {
    let open = 0;
    for await (const sub of stripe.subscriptions.list({ customer, status: "all", limit: 100 })) {
      if (OPEN_SUBSCRIPTION_STATUSES.has(sub.status)) open++;
    }
    if (open > 1) console.error(`[billing] duplicate_open_subscriptions count=${open}`);
  } catch {
    // Best-effort diagnostics.
  }
}

async function handle(event: Stripe.Event): Promise<"processed" | "ignored"> {
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object as Stripe.Checkout.Session;
      const customer = typeof s.customer === "string" ? s.customer : s.customer?.id ?? null;
      const subscription = typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null;
      const userId = await findUserId(customer, s.client_reference_id ?? s.metadata?.userId);
      if (!userId) return "ignored";
      const plan = s.metadata?.plan === "max" ? "max" : "pro";
      await prisma.entitlement.upsert({
        where: { userId },
        create: { userId, plan, status: "active", stripeCustomerId: customer, stripeSubscriptionId: subscription, periodUsed: 0, periodStart: new Date() },
        // A real subscription replaces any referral Pro days (referralProEndsAt is cleared so it can't lapse the paid plan).
        update: { plan, status: "active", stripeCustomerId: customer, stripeSubscriptionId: subscription, cancelAtPeriodEnd: false, ...(subscription ? { referralProEndsAt: null } : {}) },
      });
      try {
        const stripe = customer && getStripe();
        if (stripe && customer) await checkCompletedCheckout(stripe, customer, s.id);
      } catch {
        // The completed checkout has already been applied.
      }
      return "processed";
    }
    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const sub = await freshSubscription(event.data.object as Sub);
      const userId = await findUserId(typeof sub.customer === "string" ? sub.customer : sub.customer.id, sub.metadata?.userId);
      if (!userId) return "ignored";
      const ent = await prisma.entitlement.findUnique({ where: { userId } });
      if (isStaleForEntitlement(ent, sub.id, sub.status)) return "ignored";
      // On referral Pro days with no subscription linked: an old ended subscription must not end those days early.
      if (ent?.referralProEndsAt && ent.stripeSubscriptionId !== sub.id && !OPEN_SUBSCRIPTION_STATUSES.has(sub.status)) return "ignored";
      const plan = planForPrice(sub.items?.data?.[0]?.price?.id) ?? (sub.metadata?.plan === "max" ? "max" : ent?.plan === "trial" || !ent ? "pro" : ent.plan);
      const { start, end } = periodOf(sub);
      const newPeriod = !!start && (!ent?.periodStart || ent.periodStart.getTime() !== start.getTime());
      const status = mapStatus(sub.status);
      await prisma.entitlement.upsert({
        where: { userId },
        create: { userId, plan: status === "canceled" ? "trial" : plan, status, stripeCustomerId: sub.customer as string, stripeSubscriptionId: sub.id, periodStart: start, periodEnd: end, cancelAtPeriodEnd: !!sub.cancel_at_period_end },
        update: {
          plan: status === "canceled" ? "trial" : plan,
          status,
          stripeSubscriptionId: sub.id,
          periodStart: start,
          periodEnd: end,
          cancelAtPeriodEnd: !!sub.cancel_at_period_end,
          ...(newPeriod ? { periodUsed: 0 } : {}),
          ...(OPEN_SUBSCRIPTION_STATUSES.has(sub.status) ? { referralProEndsAt: null } : {}),
        },
      });
      return "processed";
    }
    case "customer.subscription.deleted": {
      const sub = event.data.object as Sub;
      const userId = await findUserId(typeof sub.customer === "string" ? sub.customer : sub.customer.id, sub.metadata?.userId);
      if (!userId) return "ignored";
      const ent = await prisma.entitlement.findUnique({ where: { userId } });
      // Only drop paid access when the deleted sub is the one currently granting it.
      // A leftover Pro cancel must not wipe a later Max subscription.
      if (!ent || ent.stripeSubscriptionId !== sub.id) return "ignored";
      await prisma.entitlement.update({ where: { userId }, data: { plan: "trial", status: "canceled", cancelAtPeriodEnd: false, stripeSubscriptionId: null, periodEnd: null, referralProEndsAt: null } });
      return "processed";
    }
    case "invoice.payment_failed": {
      const inv = event.data.object as Stripe.Invoice;
      const userId = await findUserId(typeof inv.customer === "string" ? inv.customer : inv.customer?.id ?? null);
      if (!userId) return "ignored";
      await prisma.entitlement.updateMany({ where: { userId, plan: { in: ["pro", "max"] } }, data: { status: "past_due" } });
      return "processed";
    }
    case "invoice.paid": {
      const inv = event.data.object as Stripe.Invoice;
      const userId = await findUserId(typeof inv.customer === "string" ? inv.customer : inv.customer?.id ?? null, inv.parent?.subscription_details?.metadata?.userId);
      if (!userId) return "ignored";
      const entResult = await applyInvoicePaidToEntitlement(inv, userId);
      // Referral rewards ride on paid invoices (see lib/referrals.ts). Runs after the plan update so a credit
      // failure (which makes Stripe retry) never holds back the friend's paid access.
      const refChanged = await referralOnInvoicePaid(inv, userId);
      // Source tracking (first payment only). Best-effort: never throws, never changes billing.
      const subMeta = (inv.parent?.subscription_details?.metadata ?? null) as Record<string, string> | null;
      try {
        await recordPaymentSource(userId, { amountCents: inv.amount_paid ?? 0, plan: subMeta?.plan ?? null, metadata: subMeta });
      } catch {
        /* best-effort */
      }
      return entResult === "processed" || refChanged ? "processed" : "ignored";
    }
    case "charge.refunded": {
      const ch = event.data.object as Stripe.Charge;
      if (!(ch.amount_refunded > 0)) return "ignored";
      return (await referralOnPaymentReversal(typeof ch.customer === "string" ? ch.customer : ch.customer?.id ?? null, "refund")) ? "processed" : "ignored";
    }
    case "charge.dispute.created": {
      const d = event.data.object as Stripe.Dispute;
      let customer: string | null = null;
      if (typeof d.charge === "string") {
        const stripe = getStripe();
        const ch = stripe ? await stripe.charges.retrieve(d.charge) : null;
        customer = ch ? (typeof ch.customer === "string" ? ch.customer : ch.customer?.id ?? null) : null;
      } else if (d.charge) {
        customer = typeof d.charge.customer === "string" ? d.charge.customer : d.charge.customer?.id ?? null;
      }
      return (await referralOnPaymentReversal(customer, "dispute")) ? "processed" : "ignored";
    }
    default:
      return "ignored";
  }
}

async function applyInvoicePaidToEntitlement(inv: Stripe.Invoice, userId: string): Promise<"processed" | "ignored"> {
  const line = inv.lines?.data?.[0];
  const start = line?.period?.start ? new Date(line.period.start * 1000) : null;
  const end = line?.period?.end ? new Date(line.period.end * 1000) : null;
  const ent = await prisma.entitlement.findUnique({ where: { userId } });
  if (!ent || ent.plan === "trial") return "ignored";
  // Referral Pro days with no subscription: a stray invoice must not move their end date.
  if (ent.referralProEndsAt && !ent.stripeSubscriptionId) return "ignored";
  const newPeriod = !!start && (!ent.periodStart || ent.periodStart.getTime() !== start.getTime());
  await prisma.entitlement.update({ where: { userId }, data: { status: "active", ...(start ? { periodStart: start, periodEnd: end } : {}), ...(newPeriod ? { periodUsed: 0 } : {}) } });
  return "processed";
}

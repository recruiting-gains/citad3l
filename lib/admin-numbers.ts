import "server-only";
import { prisma } from "./db";
import { PLAN_PRICE_USD } from "./config";

/**
 * Aggregate business numbers for the admin dashboard. Reads only the database (Entitlement and StripeEvent rows); no
 * live Stripe calls and no customer identifiers. aggregateAdminNumbers() is pure so it can be tested with plain data.
 */

export type NumbersEntitlement = { plan: string; status: string; stripeSubscriptionId: string | null };
export type NumbersEvent = { type: string; processedAt: Date };
export type WindowCounts = { days7: number; days30: number };

export type AdminNumbers = {
  activePaid: { pro: number; max: number; total: number };
  /** Active plans with no Stripe subscription (referral Pro days or manual grants). Not in MRR. */
  activeUnpaid: number;
  pastDue: number;
  /** Active paid subscriptions times the list price. First-month promos and tax are not reflected. */
  mrrUsd: number;
  newPaid: WindowCounts;
  paymentFailed: WindowCounts;
  refunds: WindowCounts;
  disputes: WindowCounts;
  generatedAt: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
export const NUMBERS_EVENT_TYPES = ["checkout.session.completed", "invoice.payment_failed", "charge.refunded", "charge.dispute.created"] as const;

function windowCount(events: NumbersEvent[], type: string, now: Date): WindowCounts {
  const t = now.getTime();
  let days7 = 0;
  let days30 = 0;
  for (const e of events) {
    if (e.type !== type) continue;
    const age = t - e.processedAt.getTime();
    if (age < 0 || age > 30 * DAY_MS) continue;
    days30++;
    if (age <= 7 * DAY_MS) days7++;
  }
  return { days7, days30 };
}

export function aggregateAdminNumbers(entitlements: NumbersEntitlement[], events: NumbersEvent[], now = new Date()): AdminNumbers {
  let pro = 0;
  let max = 0;
  let activeUnpaid = 0;
  let pastDue = 0;
  for (const e of entitlements) {
    if (e.plan !== "pro" && e.plan !== "max") continue;
    if (e.status === "past_due") {
      pastDue++;
      continue;
    }
    if (e.status !== "active") continue;
    if (!e.stripeSubscriptionId) {
      activeUnpaid++;
      continue;
    }
    if (e.plan === "pro") pro++;
    else max++;
  }
  return {
    activePaid: { pro, max, total: pro + max },
    activeUnpaid,
    pastDue,
    mrrUsd: pro * PLAN_PRICE_USD.pro + max * PLAN_PRICE_USD.max,
    newPaid: windowCount(events, "checkout.session.completed", now),
    paymentFailed: windowCount(events, "invoice.payment_failed", now),
    refunds: windowCount(events, "charge.refunded", now),
    disputes: windowCount(events, "charge.dispute.created", now),
    generatedAt: now.toISOString(),
  };
}

export async function loadAdminNumbers(now = new Date()): Promise<AdminNumbers> {
  const [entitlements, events] = await Promise.all([
    prisma.entitlement.findMany({
      where: { plan: { in: ["pro", "max"] } },
      select: { plan: true, status: true, stripeSubscriptionId: true },
    }),
    prisma.stripeEvent.findMany({
      where: { type: { in: [...NUMBERS_EVENT_TYPES] }, processedAt: { gte: new Date(now.getTime() - 30 * DAY_MS) } },
      select: { type: true, processedAt: true },
    }),
  ]);
  return aggregateAdminNumbers(entitlements, events, now);
}

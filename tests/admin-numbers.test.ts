/** Unit tests for the admin billing numbers aggregate (lib/admin-numbers.ts). Injected data only; no DB, no Stripe. */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { stripeEvent, entitlement } = vi.hoisted(() => ({
  stripeEvent: { findMany: vi.fn() },
  entitlement: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: { stripeEvent, entitlement } }));

import { aggregateAdminNumbers, loadAdminNumbers, NUMBERS_EVENT_TYPES } from "@/lib/admin-numbers";

const now = new Date("2026-12-11T12:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);

beforeEach(() => vi.clearAllMocks());

describe("aggregateAdminNumbers", () => {
  it("returns zeros for an empty database", () => {
    const n = aggregateAdminNumbers([], [], now);
    expect(n).toMatchObject({
      activePaid: { pro: 0, max: 0, total: 0 },
      activeUnpaid: 0,
      pastDue: 0,
      mrrUsd: 0,
      newPaid: { days7: 0, days30: 0 },
      paymentFailed: { days7: 0, days30: 0 },
      refunds: { days7: 0, days30: 0 },
      disputes: { days7: 0, days30: 0 },
      generatedAt: now.toISOString(),
    });
  });

  it("counts active paid by plan and MRR at list price; leaves out unpaid, past due and canceled", () => {
    const n = aggregateAdminNumbers(
      [
        { plan: "max", status: "active", stripeSubscriptionId: "sub_a" },
        { plan: "max", status: "active", stripeSubscriptionId: "sub_b" },
        { plan: "pro", status: "active", stripeSubscriptionId: "sub_c" },
        { plan: "pro", status: "active", stripeSubscriptionId: null }, // referral Pro days
        { plan: "pro", status: "past_due", stripeSubscriptionId: "sub_d" },
        { plan: "trial", status: "canceled", stripeSubscriptionId: null },
        { plan: "trial", status: "trialing", stripeSubscriptionId: null },
      ],
      [],
      now,
    );
    expect(n.activePaid).toEqual({ pro: 1, max: 2, total: 3 });
    expect(n.activeUnpaid).toBe(1);
    expect(n.pastDue).toBe(1);
    expect(n.mrrUsd).toBe(2 * 50 + 1 * 20);
  });

  it("buckets events into 7 and 30 day windows by type", () => {
    const n = aggregateAdminNumbers(
      [],
      [
        { type: "checkout.session.completed", processedAt: daysAgo(1) },
        { type: "checkout.session.completed", processedAt: daysAgo(7) },
        { type: "checkout.session.completed", processedAt: daysAgo(8) },
        { type: "checkout.session.completed", processedAt: daysAgo(31) }, // too old
        { type: "checkout.session.completed", processedAt: daysAgo(-1) }, // future clock skew, ignored
        { type: "invoice.payment_failed", processedAt: daysAgo(2) },
        { type: "invoice.payment_failed", processedAt: daysAgo(20) },
        { type: "charge.refunded", processedAt: daysAgo(15) },
        { type: "charge.dispute.created", processedAt: daysAgo(3) },
        { type: "invoice.paid", processedAt: daysAgo(1) }, // not counted
      ],
      now,
    );
    expect(n.newPaid).toEqual({ days7: 2, days30: 3 });
    expect(n.paymentFailed).toEqual({ days7: 1, days30: 2 });
    expect(n.refunds).toEqual({ days7: 0, days30: 1 });
    expect(n.disputes).toEqual({ days7: 1, days30: 1 });
  });

  it("output has no identifiers", () => {
    const n = aggregateAdminNumbers([{ plan: "pro", status: "active", stripeSubscriptionId: "sub_secret_1234" }], [], now);
    expect(JSON.stringify(n)).not.toContain("sub_secret_1234");
  });
});

describe("loadAdminNumbers", () => {
  it("reads only paid entitlements and the watched event types from the last 30 days", async () => {
    entitlement.findMany.mockResolvedValue([{ plan: "pro", status: "active", stripeSubscriptionId: "sub_1" }]);
    stripeEvent.findMany.mockResolvedValue([{ type: "charge.refunded", processedAt: daysAgo(1) }]);
    const n = await loadAdminNumbers(now);
    expect(n.activePaid.pro).toBe(1);
    expect(n.refunds).toEqual({ days7: 1, days30: 1 });
    const evArgs = stripeEvent.findMany.mock.calls[0][0];
    expect(evArgs.where.type.in).toEqual([...NUMBERS_EVENT_TYPES]);
    expect(evArgs.where.processedAt.gte.toISOString()).toBe(daysAgo(30).toISOString());
    expect(evArgs.select).toEqual({ type: true, processedAt: true });
    expect(entitlement.findMany.mock.calls[0][0].select).toEqual({ plan: true, status: true, stripeSubscriptionId: true });
  });
});

/** Unit tests for owner money alerts (lib/alerts.ts). No network, no Stripe, no email: senders are injected fakes. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type Stripe from "stripe";
import { alertFromEvent, alertForStripeEvent, dispatchAlert, formatAmount, logOnlySender, maskId, type Alert } from "@/lib/alerts";

function ev(id: string, type: string, object: unknown): Stripe.Event {
  return {
    id,
    object: "event",
    type,
    livemode: false,
    created: 1765400000,
    data: { object },
    api_version: "2025-01-01",
    pending_webhooks: 0,
    request: null,
  } as unknown as Stripe.Event;
}

const EMAIL = "member@example.com";
const NAME = "Pat Member";
const LAST4 = "4242";

const failedInvoice = ev("evt_fail_0001", "invoice.payment_failed", {
  id: "in_TESTINVOICE9876",
  object: "invoice",
  customer: "cus_TESTCUSTOMER1234",
  customer_email: EMAIL,
  customer_name: NAME,
  amount_due: 2000,
  currency: "usd",
  attempt_count: 2,
  next_payment_attempt: 1765843200, // 2025-12-16
});
const dispute = ev("evt_disp_0001", "charge.dispute.created", {
  id: "dp_TESTDISPUTE5555",
  object: "dispute",
  amount: 5000,
  currency: "usd",
  reason: "fraudulent",
  charge: "ch_TESTCHARGE7777",
  evidence_details: { due_by: 1766016000 }, // 2025-12-18
});
const refund = ev("evt_ref_0001", "charge.refunded", {
  id: "ch_TESTCHARGE3333",
  object: "charge",
  customer: { id: "cus_TESTCUSTOMER1234", email: EMAIL },
  billing_details: { email: EMAIL, name: NAME },
  payment_method_details: { card: { last4: LAST4 } },
  receipt_email: EMAIL,
  amount: 2000,
  amount_refunded: 2000,
  currency: "usd",
});
const sale = ev("evt_sale_0001", "checkout.session.completed", {
  id: "cs_TESTSESSION0001",
  object: "checkout.session",
  mode: "subscription",
  customer: "cus_TESTCUSTOMER1234",
  customer_details: { email: EMAIL, name: NAME },
  subscription: "sub_TESTSUB2222",
  amount_total: 5000,
  currency: "usd",
  metadata: { plan: "max", userId: "user_abc" },
});

function noPii(a: Alert | null) {
  const text = JSON.stringify(a);
  expect(text).not.toContain(EMAIL);
  expect(text).not.toContain(NAME);
  expect(text).not.toContain(LAST4);
  expect(text).not.toContain("user_abc");
  expect(text).not.toContain("cus_TESTCUSTOMER1234");
}

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is not allowed in tests"));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("maskId / formatAmount", () => {
  it("keeps the prefix and last 4 only", () => {
    expect(maskId("cus_TESTCUSTOMER1234")).toBe("cus_…1234");
    expect(maskId("ch_ab")).toBe("ch_…");
    expect(maskId(null)).toBe("unknown");
    expect(maskId("plainidentifier99")).toBe("…er99");
  });
  it("formats cents", () => {
    expect(formatAmount(2000, "usd")).toBe("$20.00 USD");
    expect(formatAmount(1999, "eur")).toBe("19.99 EUR");
    expect(formatAmount(null, null)).toBe("$0.00 USD");
  });
});

describe("alertFromEvent", () => {
  it("payment failed -> warning with retry date and next step, no PII", () => {
    const a = alertFromEvent(failedInvoice)!;
    expect(a).toMatchObject({ kind: "payment_failed", severity: "warning", eventId: "evt_fail_0001", title: "Payment failed: $20.00 USD" });
    expect(a.body).toContain("attempt 2");
    expect(a.body).toContain("2025-12-16");
    expect(a.body).toContain("cus_…1234");
    expect(a.body).toContain("Manage billing");
    noPii(a);
  });

  it("dispute -> critical with evidence deadline", () => {
    const a = alertFromEvent(dispute)!;
    expect(a).toMatchObject({ kind: "dispute", severity: "critical", eventId: "evt_disp_0001", title: "Dispute opened: $50.00 USD" });
    expect(a.body).toContain("fraudulent");
    expect(a.body).toContain("Evidence is due by 2025-12-18");
    expect(a.body).toContain("dp_…5555");
    expect(a.body).not.toContain("dp_TESTDISPUTE5555");
    noPii(a);
  });

  it("refund -> warning, marks partial refunds, skips zero refunds", () => {
    const a = alertFromEvent(refund)!;
    expect(a).toMatchObject({ kind: "refund", severity: "warning", eventId: "evt_ref_0001", title: "Refund: $20.00 USD" });
    noPii(a);
    const partial = ev("evt_ref_0002", "charge.refunded", { ...(refund.data.object as object), amount_refunded: 500 });
    expect(alertFromEvent(partial)!.title).toBe("Refund: $5.00 USD (partial)");
    const zero = ev("evt_ref_0003", "charge.refunded", { ...(refund.data.object as object), amount_refunded: 0 });
    expect(alertFromEvent(zero)).toBeNull();
  });

  it("new sale -> info with the plan, only for subscription checkouts", () => {
    const a = alertFromEvent(sale)!;
    expect(a).toMatchObject({ kind: "new_sale", severity: "info", eventId: "evt_sale_0001", title: "New Max subscription: $50.00 USD" });
    expect(a.body).toContain("sub_…2222");
    noPii(a);
    const pro = ev("evt_sale_0002", "checkout.session.completed", { ...(sale.data.object as object), metadata: {}, amount_total: 2000 });
    expect(alertFromEvent(pro)!.title).toBe("New Pro subscription: $20.00 USD");
    const oneOff = ev("evt_sale_0003", "checkout.session.completed", { ...(sale.data.object as object), mode: "payment" });
    expect(alertFromEvent(oneOff)).toBeNull();
  });

  it("ignores other events", () => {
    expect(alertFromEvent(ev("evt_x", "invoice.paid", { id: "in_1" }))).toBeNull();
    expect(alertFromEvent(ev("evt_y", "customer.subscription.updated", { id: "sub_1" }))).toBeNull();
  });
});

describe("dispatchAlert", () => {
  it("passes the alert to the injected sender", async () => {
    const sender = vi.fn();
    const a = alertFromEvent(dispute)!;
    expect(await dispatchAlert(a, sender)).toBe("sent");
    expect(sender).toHaveBeenCalledWith(a);
  });

  it("never throws when the sender fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const sender = vi.fn().mockRejectedValue(new Error("boom"));
    expect(await dispatchAlert(alertFromEvent(refund)!, sender)).toBe("failed");
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).not.toContain(EMAIL);
  });

  it("default sender only logs one scrubbed line", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await dispatchAlert(alertFromEvent(sale)!)).toBe("sent");
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toBe("[alert] info new_sale event=evt_sale_0001 New Max subscription: $50.00 USD");
    expect(line).not.toContain(EMAIL);
    expect(logOnlySender).toBeTypeOf("function");
  });
});

describe("alertForStripeEvent (webhook hook)", () => {
  it("alerts on processed and ignored results, skips Stripe retries (duplicate)", async () => {
    const sender = vi.fn();
    expect(await alertForStripeEvent(failedInvoice, "processed", sender)).toBe("sent");
    // charge.refunded is often "ignored" by billing (no referral to reverse) but money still moved.
    expect(await alertForStripeEvent(refund, "ignored", sender)).toBe("sent");
    expect(await alertForStripeEvent(failedInvoice, "duplicate", sender)).toBe("skipped");
    expect(sender).toHaveBeenCalledTimes(2);
  });

  it("skips events with no alert and survives a malformed event", async () => {
    const sender = vi.fn();
    expect(await alertForStripeEvent(ev("evt_z", "invoice.paid", {}), "processed", sender)).toBe("skipped");
    expect(await alertForStripeEvent(ev("evt_bad", "charge.refunded", null), "processed", sender)).toBe("failed");
    expect(sender).not.toHaveBeenCalled();
  });
});

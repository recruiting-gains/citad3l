import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { POST } from "@/app/api/billing/checkout/route";
import { checkoutIdempotencyKey, findExistingSubscription, isCompedSubscription } from "@/lib/checkout-guard";

const { stripe, ensureEntitlement, saveCustomer } = vi.hoisted(() => ({
  stripe: {
    customers: { list: vi.fn(), create: vi.fn() },
    subscriptions: { list: vi.fn(), update: vi.fn(), retrieve: vi.fn() },
    checkout: { sessions: { list: vi.fn(), create: vi.fn(), expire: vi.fn(), retrieve: vi.fn() } },
  },
  ensureEntitlement: vi.fn(),
  saveCustomer: vi.fn(),
}));

vi.mock("@/auth", () => ({ requireUserId: async () => "user_1" }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUniqueOrThrow: async () => ({ email: "member@example.test" }) },
    entitlement: { update: saveCustomer },
  },
}));
vi.mock("@/lib/usage", () => ({ ensureEntitlement }));
vi.mock("@/lib/config", () => ({ appUrl: () => "https://citad3l.test" }));
vi.mock("@/lib/holiday-checkout", () => ({ holidayAutoPromo: () => null, isFirstTimeCustomer: async () => false }));
vi.mock("@/lib/ratelimit", () => ({
  LIMITS: { billingUser10m: {} },
  rule: () => ({}),
  limitDurable: async () => ({ ok: true }),
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => stripe,
  billingOpenFor: () => true,
  planForPrice: (id: string | null) => id === "price_pro" ? "pro" : id === "price_max" ? "max" : null,
  priceFor: (plan: "pro" | "max") => `price_${plan}`,
}));

const { sessions } = stripe.checkout;
const checkoutUrl = "https://checkout.stripe.test/cs_1";

function subscription(plan: "pro" | "max" = "pro") {
  return { id: "sub_1", status: "active", items: { data: [{ id: "si_1", price: { id: `price_${plan}` } }] } };
}

function checkout(plan: "pro" | "max") {
  return POST(new Request("https://citad3l.test/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ plan }),
  }));
}

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error: { code, message: expect.any(String) } });
}

beforeEach(() => {
  vi.resetAllMocks();
  ensureEntitlement.mockResolvedValue({ stripeCustomerId: "cus_1", stripeSubscriptionId: null });
  stripe.customers.list.mockResolvedValue({ data: [] });
  stripe.subscriptions.list.mockResolvedValue({ data: [] });
  sessions.list.mockResolvedValue({ data: [] });
  sessions.create.mockResolvedValue({ url: checkoutUrl });
});

afterEach(() => { vi.restoreAllMocks(); });

describe("checkout guards", () => {
  it("prefers the entitlement-linked active subscription across all candidate customers", async () => {
    const linked = { ...subscription("max"), id: "sub_linked" };
    stripe.subscriptions.list.mockResolvedValueOnce({ data: [subscription()] }).mockResolvedValueOnce({ data: [linked] });
    const result = await findExistingSubscription(stripe as unknown as Stripe, ["cus_1", "cus_2"], linked.id);
    expect(result).toEqual({ subscription: linked, paymentPending: false });
    for (const customer of ["cus_1", "cus_2"]) {
      expect(stripe.subscriptions.list).toHaveBeenCalledWith(expect.objectContaining({ customer, status: "all", limit: 100 }));
    }
  });

  it("recognizes legacy and current expanded coupons and safely accepts unexpanded IDs as input", () => {
    expect(isCompedSubscription({ discount: { coupon: { percent_off: 100 } } })).toBe(true);
    expect(isCompedSubscription({ discounts: ["di_unexpanded", { source: { coupon: { percent_off: 100 } } }] })).toBe(true);
    expect(isCompedSubscription({ discounts: [{ source: { coupon: "coupon_unexpanded" } }] })).toBe(false);
    expect(isCompedSubscription({ discounts: [{ source: { coupon: { percent_off: 50 } } }] })).toBe(false);
  });
});

describe("single-subscription checkout", () => {
  it("blocks a new checkout when an active subscription on another eligible customer cannot be changed", async () => {
    stripe.customers.list.mockResolvedValue({ data: [
      { id: "cus_other_user", metadata: { userId: "user_2" } },
      { id: "cus_2", metadata: {} },
      { id: "cus_1", metadata: { userId: "user_1" } },
    ] });
    stripe.subscriptions.list.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [{ id: "sub_2", status: "active" }] });

    await expectError(await checkout("max"), 409, "already_subscribed");

    expect(stripe.customers.list).toHaveBeenCalledWith({ email: "member@example.test", limit: 10 });
    expect(stripe.subscriptions.list.mock.calls.map(([params]) => params.customer)).toEqual(["cus_1", "cus_2"]);
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("reuses a matching customer when the entitlement has no customer yet", async () => {
    ensureEntitlement.mockResolvedValue({ stripeCustomerId: null, stripeSubscriptionId: null });
    stripe.customers.list.mockResolvedValue({ data: [{ id: "cus_2", metadata: { userId: "user_1" } }] });
    expect((await checkout("pro")).status).toBe(200);
    expect(stripe.customers.create).not.toHaveBeenCalled();
    expect(saveCustomer).toHaveBeenCalledWith({ where: { userId: "user_1" }, data: { stripeCustomerId: "cus_2" } });
  });

  it("upgrades the same Pro subscription to Max and adds the proration to the next invoice", async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [subscription()] });
    const res = await checkout("max");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://citad3l.test/account/billing?checkout=changed", changed: true });
    expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith("sub_1", {
      items: [{ id: "si_1", price: "price_max" }],
      proration_behavior: "create_prorations",
      cancel_at_period_end: false,
      metadata: { userId: "user_1", plan: "max" },
    });
    expect(stripe.subscriptions.update.mock.calls[0][1]).not.toHaveProperty("payment_behavior");
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("keeps standard proration for a downgrade and does not charge immediately", async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [subscription("max")] });
    const res = await checkout("pro");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://citad3l.test/account/billing?checkout=changed", changed: true });
    expect(stripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith("sub_1", {
      items: [{ id: "si_1", price: "price_pro" }],
      proration_behavior: "create_prorations",
      cancel_at_period_end: false,
      metadata: { userId: "user_1", plan: "pro" },
    });
    expect(stripe.subscriptions.update.mock.calls[0][1]).not.toHaveProperty("payment_behavior");
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("tells members the plan-change difference is added to the next bill, not charged now", async () => {
    const route = readFileSync(new URL("../app/api/billing/checkout/route.ts", import.meta.url), "utf8");
    expect(route).toContain('proration_behavior: "create_prorations"');
    expect(route).not.toContain("always_invoice");
    expect(route).not.toContain("error_if_incomplete");
    expect(route).not.toContain('"payment_failed"');
    expect(route).not.toContain("We couldn't charge your payment method");
    expect(route).toContain("checkout=changed");
    const view = readFileSync(new URL("../components/account/AccountView.tsx", import.meta.url), "utf8");
    const pages = readFileSync(new URL("../components/account/AccountPages.tsx", import.meta.url), "utf8");
    const pricing = readFileSync(new URL("../components/marketing/PricingView.tsx", import.meta.url), "utf8");
    for (const src of [view, pages, pricing]) {
      expect(src).toContain("added to your next bill");
    }
    expect(view).toContain("Payment confirmed.");
  });

  it("uses the same minute-bucket key for parallel requests and reuses the first open session", async () => {
    vi.spyOn(Date, "now").mockReturnValue(120_100);
    const firstSession = { id: "cs_1", url: checkoutUrl, mode: "subscription", line_items: { data: [{ price: { id: "price_pro" } }] } };
    const created = new Promise<{ data: typeof firstSession[] }>((resolve) => {
      sessions.create.mockImplementationOnce(async () => {
        resolve({ data: [firstSession] });
        return firstSession;
      });
    });
    sessions.list.mockResolvedValueOnce({ data: [] }).mockImplementationOnce(() => created);

    const responses = await Promise.all([checkout("pro"), checkout("pro")]);

    expect(checkoutIdempotencyKey("user_1", "price_pro", 120_100)).toBe(checkoutIdempotencyKey("user_1", "price_pro", 179_999));
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ url: checkoutUrl });
    }
    expect(sessions.create).toHaveBeenCalledExactlyOnceWith(expect.any(Object), { idempotencyKey: "checkout:user_1:price_pro:nopromo:2" });
    expect(sessions.expire).not.toHaveBeenCalled();
  });

  it("expires the open checkout for a different price before creating a new session", async () => {
    sessions.list.mockResolvedValue({ data: [{
      id: "cs_old", mode: "subscription", url: checkoutUrl, line_items: { data: [{ price: { id: "price_pro" } }] },
    }] });
    sessions.create.mockImplementationOnce(async () => {
      expect(sessions.expire).toHaveBeenCalledExactlyOnceWith("cs_old");
      return { url: checkoutUrl };
    });
    expect((await checkout("max")).status).toBe(200);
    expect(sessions.create).toHaveBeenCalledTimes(1);
  });

  it("uses one Stripe idempotency key even when both parallel lookups see no session", async () => {
    vi.spyOn(Date, "now").mockReturnValue(120_100);
    sessions.create.mockResolvedValueOnce({ url: checkoutUrl }).mockRejectedValueOnce({ type: "StripeIdempotencyError" });
    const responses = await Promise.all([checkout("pro"), checkout("pro")]);

    expect(sessions.create.mock.calls.map(([, options]) => options.idempotencyKey)).toEqual([
      "checkout:user_1:price_pro:nopromo:2", "checkout:user_1:price_pro:nopromo:2",
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    await expectError(responses.find((res) => res.status === 409)!, 409, "checkout_in_progress");
  });

  it("returns checkout_in_progress when Stripe replays an expired session", async () => {
    sessions.create.mockResolvedValueOnce({ id: "cs_old", url: checkoutUrl, lastResponse: { headers: { "idempotent-replayed": "true" } } });
    sessions.retrieve.mockResolvedValueOnce({ status: "expired", url: null });
    await expectError(await checkout("pro"), 409, "checkout_in_progress");
  });

  it("refuses to update a subscription with a 100%-off coupon", async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [{ ...subscription(), discounts: [{ source: { coupon: { percent_off: 100 } } }] }] });
    await expectError(await checkout("max"), 409, "comped_subscription");
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("returns already_subscribed for the same plan and payment_pending for incomplete payment", async () => {
    stripe.subscriptions.list.mockResolvedValueOnce({ data: [subscription()] }).mockResolvedValueOnce({ data: [{ ...subscription(), status: "incomplete" }] });
    await expectError(await checkout("pro"), 409, "already_subscribed");
    await expectError(await checkout("max"), 409, "payment_pending");
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });
});

describe("round 2: comped items, past due, pagination", () => {
  it("treats item-level 100%-off and zero-priced items as comped and never updates them", async () => {
    expect(isCompedSubscription({ items: { data: [{ discounts: [{ coupon: { percent_off: 100 } }] }] } })).toBe(true);
    expect(isCompedSubscription({ items: { data: [{ price: { unit_amount: 0 } }] } })).toBe(true);
    expect(isCompedSubscription({ items: { data: [{ price: { unit_amount: 2000 } }] } })).toBe(false);
    const comped = { ...subscription("max"), items: { data: [{ id: "si_1", price: { id: "price_max" }, discounts: [{ coupon: { percent_off: 100 } }] }] } };
    stripe.subscriptions.list.mockResolvedValue({ data: [comped] });
    await expectError(await checkout("pro"), 409, "comped_subscription");
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("refuses an unverifiable item discount id instead of changing the plan", async () => {
    const unknown = { ...subscription("max"), items: { data: [{ id: "si_1", price: { id: "price_max" }, discounts: ["di_unexpanded"] }] } };
    stripe.subscriptions.list.mockResolvedValue({ data: [unknown] });
    await expectError(await checkout("pro"), 409, "comped_subscription");
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it("does not change the plan while the subscription is past due", async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [{ ...subscription("max"), status: "past_due" }] });
    await expectError(await checkout("pro"), 409, "payment_past_due");
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("finds the entitlement-linked subscription directly even when the list misses it", async () => {
    ensureEntitlement.mockResolvedValue({ stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_old" });
    stripe.subscriptions.list.mockResolvedValue({ data: [] });
    stripe.subscriptions.retrieve.mockResolvedValue({ ...subscription("pro"), id: "sub_old", customer: "cus_1" });
    await expectError(await checkout("pro"), 409, "already_subscribed");
    expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith("sub_old", expect.anything());
    expect(sessions.create).not.toHaveBeenCalled();
  });
});

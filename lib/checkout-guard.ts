import type Stripe from "stripe";

/** Subscription statuses that already grant (or should keep) a paid plan. */
export const OPEN_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

export type StripeSubLite = {
  id: string;
  status: string;
  items?: { data?: Array<{ id?: string; price?: { id?: string } | string | null }> };
};

/** Open paid subscriptions, preferring the one already linked on the entitlement. */
export function pickOpenSubscription<T extends StripeSubLite>(subs: T[], entitlementSubId?: string | null): T | null {
  const open = subs.filter((s) => OPEN_SUBSCRIPTION_STATUSES.has(s.status));
  return open.find((s) => s.id === entitlementSubId) ?? open[0] ?? null;
}

export function subscriptionItemAndPrice(sub: StripeSubLite): { itemId: string | null; priceId: string | null } {
  const item = sub.items?.data?.[0];
  const price = item?.price;
  const priceId = typeof price === "string" ? price : price?.id ?? null;
  return { itemId: item?.id ?? null, priceId };
}

export async function candidateCustomerIds(
  stripe: Pick<Stripe, "customers">,
  userId: string,
  email: string | null,
  entitlementCustomerId: string | null,
): Promise<string[]> {
  const ids = new Set<string>();
  if (entitlementCustomerId) ids.add(entitlementCustomerId);
  if (email) {
    const { data } = await stripe.customers.list({ email, limit: 10 });
    for (const customer of data) {
      if (customer.deleted) continue;
      const owner = customer.metadata?.userId;
      if (!owner || owner === userId) ids.add(customer.id);
    }
  }
  return [...ids];
}

export async function findExistingSubscription(
  stripe: Pick<Stripe, "subscriptions">,
  customerIds: string[],
  entitlementSubId?: string | null,
) {
  const lists = await Promise.all(customerIds.map((customer) => stripe.subscriptions.list({
    customer,
    status: "all",
    limit: 100,
    expand: ["data.discounts.source.coupon"],
  })));
  const subscriptions = lists.flatMap(({ data }) => data);
  // The list is capped; always look at the subscription already linked to the member directly.
  if (entitlementSubId && !subscriptions.some((sub) => sub.id === entitlementSubId)) {
    try {
      const linked = await stripe.subscriptions.retrieve(entitlementSubId, { expand: ["discounts.source.coupon"] });
      if (customerIds.includes(typeof linked.customer === "string" ? linked.customer : linked.customer.id)) subscriptions.push(linked);
    } catch {
      // Linked subscription not readable: fall back to the list.
    }
  }
  const pending = subscriptions.filter((sub) => sub.status === "incomplete");
  const subscription = pending.find((sub) => sub.id === entitlementSubId)
    ?? pickOpenSubscription(subscriptions, entitlementSubId)
    ?? pending[0];
  return subscription ? { subscription, paymentPending: subscription.status === "incomplete" } : null;
}

type Coupon = string | { id?: string; percent_off?: number | null } | null;
type Discount = string | { id?: string; coupon?: Coupon; source?: { coupon?: Coupon } | null } | null;
type SubscriptionDiscounts = {
  discounts?: Discount[] | null;
  discount?: Discount;
  items?: { data?: Array<{ discounts?: Discount[] | null; price?: { unit_amount?: number | null } | string | null }> };
};

function itemDiscounts(sub: SubscriptionDiscounts): Discount[] {
  return (sub.items?.data ?? []).flatMap((item) => item.discounts ?? []);
}

/** A zero-priced item is a complimentary plan too. */
function hasZeroPricedItem(sub: SubscriptionDiscounts): boolean {
  return (sub.items?.data ?? []).some((item) => typeof item.price === "object" && item.price?.unit_amount === 0);
}

function discountPercentages(sub: SubscriptionDiscounts) {
  return [...(sub.discounts ?? []), sub.discount, ...itemDiscounts(sub)].filter(Boolean).map((discount) => {
    const coupon = typeof discount === "object" ? discount?.coupon ?? discount?.source?.coupon : null;
    return typeof coupon === "object" ? coupon?.percent_off : undefined;
  });
}

export function isCompedSubscription(sub: SubscriptionDiscounts): boolean {
  return discountPercentages(sub).includes(100) || hasZeroPricedItem(sub);
}

/** An ID alone cannot tell us whether changing the plan would affect a comped subscription. */
export function hasUnresolvedSubscriptionDiscount(sub: SubscriptionDiscounts): boolean {
  return discountPercentages(sub).includes(undefined);
}

export function checkoutIdempotencyKey(userId: string, planOrPriceId: string, now = Date.now()): string {
  return `checkout:${userId}:${planOrPriceId}:${Math.floor(now / 60_000)}`;
}

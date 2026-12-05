import { NextResponse } from "next/server";
import { z } from "zod";
import type Stripe from "stripe";
import { requireUserId } from "@/auth";
import { prisma } from "@/lib/db";
import {
  candidateCustomerIds, checkoutIdempotencyKey, findExistingSubscription,
  hasUnresolvedSubscriptionDiscount, isCompedSubscription, subscriptionItemAndPrice,
} from "@/lib/checkout-guard";
import { BodyTooLarge, jerr, readJsonLimited, tooMany } from "@/lib/http";
import { LIMITS, limitDurable, rule } from "@/lib/ratelimit";
import { billingOpenFor, getStripe, planForPrice, priceFor } from "@/lib/stripe";
import { appUrl } from "@/lib/config";
import { ensureEntitlement } from "@/lib/usage";
import { readFirstTouchCookieHeader, readUtmCookieHeader, utmMetadata } from "@/lib/utm";
import { holidayAutoPromo, isFirstTimeCustomer } from "@/lib/holiday-checkout";
import { SUPPORT_EMAIL } from "@/lib/support";
export const dynamic = "force-dynamic";

function checkoutInProgress() {
  return jerr(409, "checkout_in_progress", "Checkout is already in progress. Please wait a moment and try again.");
}

export async function POST(req: Request) {
  const userId = await requireUserId();
  if (!userId) return jerr(401, "unauthorized", "Sign in.");
  const lim = await limitDurable([rule(LIMITS.billingUser10m, userId)]);
  if (!lim.ok) return tooMany("Too many checkout attempts. Try again in a few minutes.", lim.retryAfterSec);
  let raw: unknown = null;
  try { raw = await readJsonLimited(req, 1_024); }
  catch (e) { if (e instanceof BodyTooLarge) return jerr(413, "too_large", "Request too large."); }
  const parsed = z.object({ plan: z.enum(["pro", "max"]) }).safeParse(raw);
  if (!parsed.success) return jerr(400, "bad_request", "Unknown plan.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!billingOpenFor(user.email)) return jerr(403, "billing_coming_soon", "Paid plans are coming soon. Join early access to hear first.");
  const stripe = getStripe();
  const price = priceFor(parsed.data.plan);
  if (!stripe || !price) return jerr(503, "billing_not_configured", "Billing isn't configured yet.");
  try {
    return await startCheckout(req, stripe, userId, user.email, parsed.data.plan, price);
  } catch (e) {
    if (e && typeof e === "object" && (
      ("type" in e && e.type === "StripeIdempotencyError") || ("code" in e && e.code === "idempotency_key_in_use")
    )) return checkoutInProgress();
    throw e;
  }
}

async function startCheckout(req: Request, stripe: Stripe, userId: string, email: string | null, plan: "pro" | "max", price: string) {
  const ent = await ensureEntitlement(userId);
  const candidates = await candidateCustomerIds(stripe, userId, email, ent.stripeCustomerId);
  let customer = candidates[0];
  if (!customer) {
    const c = await stripe.customers.create(
      { email: email ?? undefined, metadata: { userId } },
      { idempotencyKey: `checkout-customer:${userId}` },
    );
    customer = c.id;
    candidates.push(customer);
  }
  if (!ent.stripeCustomerId) {
    await prisma.entitlement.update({ where: { userId }, data: { stripeCustomerId: customer } });
  }
  const existing = await findExistingSubscription(stripe, candidates, ent.stripeSubscriptionId);
  if (existing) {
    const { subscription, paymentPending } = existing;
    if (isCompedSubscription(subscription)) {
      return jerr(409, "comped_subscription", `Your subscription is complimentary. Contact ${SUPPORT_EMAIL} to change plans.`);
    }
    if (paymentPending) {
      return jerr(409, "payment_pending", "A subscription payment is pending. Check Manage billing before trying again.");
    }
    const { itemId, priceId } = subscriptionItemAndPrice(subscription);
    const currentPlan = planForPrice(priceId);
    if (priceId === price || currentPlan === plan) {
      return jerr(409, "already_subscribed", "You already have this plan — use Manage billing to make changes.");
    }
    if (!itemId) {
      return jerr(409, "already_subscribed", "You already have a subscription — use Manage billing to change plans.");
    }
    if (hasUnresolvedSubscriptionDiscount(subscription)) {
      return jerr(409, "comped_subscription", `We couldn't verify your subscription discount. Contact ${SUPPORT_EMAIL} to change plans.`);
    }
    if (subscription.status === "past_due" || subscription.status === "unpaid") {
      return jerr(409, "payment_past_due", "Your last payment didn't go through. Update your payment method in Manage billing before changing plans.");
    }
    const upgrade = currentPlan === "pro" && plan === "max";
    try {
      await stripe.subscriptions.update(subscription.id, {
        items: [{ id: itemId, price }],
        proration_behavior: upgrade ? "always_invoice" : "create_prorations",
        ...(upgrade ? { payment_behavior: "error_if_incomplete" } : {}),
        cancel_at_period_end: false,
        metadata: { userId, plan },
      });
    } catch (e) {
      if (upgrade && e && typeof e === "object" && "type" in e && e.type === "StripeCardError") {
        return jerr(402, "payment_failed", "We couldn't charge your payment method for the upgrade. Update it in Manage billing and try again.");
      }
      throw e;
    }
    return NextResponse.json({ url: `${appUrl()}/account/billing?checkout=success`, changed: true });
  }
  const { data: openSessions } = await stripe.checkout.sessions.list({
    customer, status: "open", limit: 10, expand: ["data.line_items"],
  });
  const subscriptionSessions = openSessions.filter((session) => session.mode === "subscription");
  const reusable = subscriptionSessions.find((session) => session.url && session.line_items?.data.some((item) => item.price?.id === price));
  for (const session of subscriptionSessions) {
    if (session !== reusable) await stripe.checkout.sessions.expire(session.id);
  }
  if (reusable) return NextResponse.json({ url: reusable.url });

  const utmMeta = utmMetadata(readUtmCookieHeader(req.headers.get("cookie")));
  const refHost = readFirstTouchCookieHeader(req.headers.get("cookie"))?.referrerHost;
  const meta = { userId, plan, ...utmMeta, ...(refHost ? { utm_ref: refHost } : {}) };
  console.info("[funnel]", JSON.stringify({ event: "checkout_started", plan, ...utmMeta }));
  // Auto-apply HOLIDAY50 for a first-time customer during the promo window.
  // Everyone else gets the Checkout code field. Never both: Stripe rejects that pair.
  // In-place plan swaps return above and do not reach this branch.
  const promoCode = holidayAutoPromo();
  let discounts: { promotion_code: string }[] | undefined;
  if (promoCode) {
    try {
      if (await isFirstTimeCustomer(stripe, customer)) discounts = [{ promotion_code: promoCode }];
    } catch {
      console.error("[billing] holiday promo lookup failed");
    }
  }
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: userId,
    line_items: [{ price, quantity: 1 }],
    metadata: meta,
    subscription_data: { metadata: meta },
    success_url: `${appUrl()}/account/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appUrl()}/pricing?checkout=canceled`,
    // Stripe Tax: calculate tax on new subscriptions. Stripe collects tax only where a registration exists on the
    // account, so this is a no-op until one is added. customer_update saves the address Checkout collects (needed
    // for tax on an existing Customer).
    automatic_tax: { enabled: true },
    customer_update: { address: "auto" },
    ...(discounts ? { discounts } : { allow_promotion_codes: true }),
  }, { idempotencyKey: checkoutIdempotencyKey(userId, `${price}:${discounts ? "promo" : "nopromo"}`) });
  // A replay can contain the old URL of a session since expired by a plan switch.
  if (session.lastResponse?.headers?.["idempotent-replayed"] === "true") {
    const current = await stripe.checkout.sessions.retrieve(session.id);
    if (current.status !== "open" || !current.url) return checkoutInProgress();
    return NextResponse.json({ url: current.url });
  }
  return NextResponse.json({ url: session.url });
}

# Money alerts plan

Internal doc for the Citad3L team. Code: `lib/alerts.ts`. Tests: `tests/alerts.test.ts`.

## What is watched

| Alert | Stripe event | Severity | Why it matters |
|---|---|---|---|
| Payment failed | `invoice.payment_failed` | warning | The member's plan goes to past due and paid chat pauses until they pay. |
| Dispute | `charge.dispute.created` | critical | Money is held, a fee applies, and evidence has a short deadline (about a week; the real date is in the alert). |
| Refund | `charge.refunded` (amount refunded > 0) | warning | Money left the account. Partial refunds are marked "(partial)". |
| New sale | `checkout.session.completed` (subscription mode) | info | A new Pro or Max member. Good news, no action. |

All other events make no alert.

## What an alert holds

`{ kind, severity, title, body, eventId }`

- Amount and currency, plan name, retry date or evidence deadline.
- Customer, invoice, charge, dispute and subscription ids are masked to prefix + last 4 (`cus_…1234`).
- Never emails, names, card digits, user ids or full customer ids.

## Who gets told

- Today: nobody is messaged. The default sender writes one scrubbed log line (`[alert] <severity> <kind> event=<id> <title>`) to the Worker logs.
- Later: the owner (`CITAD3L_OWNER_EMAIL`). Optional copy to admins (`CITAD3L_ADMIN_EMAILS`) for critical alerts only.
- No quiet hours. Alerts go out when the event arrives. Disputes have a deadline, and the volume is small.

## Dedupe

- Stripe retries webhooks. `applyStripeEvent` stores each event id in the `StripeEvent` table first and returns `"duplicate"` for a repeat.
- The alert hook runs only after `applyStripeEvent` succeeds, and skips `"duplicate"`. So each event id alerts at most once.
- If billing handling fails, the event row is removed and the webhook returns 500, so Stripe retries. No alert is sent on the failed try; the retry sends it once.
- `"ignored"` results still alert. Example: a refund with no referral to reverse is "ignored" by billing, but money still moved.

## Safety

- The hook is best-effort. It never throws and never changes the webhook response.
- A failing sender logs one line (`[alert] sender failed for <kind> event=<id>`) and is dropped. No retry queue.
- Tests use fake senders and fail if any network call is made.

## What a human should do next

- **Payment failed:** open the invoice in the Stripe dashboard. Usually nothing to do: Stripe retries on the date in the alert, and the member can update their card in Manage billing. If the last retry fails, the subscription ends on its own.
- **Dispute:** act the same day. In the Stripe dashboard, open the dispute, gather the receipt, sign-up date, plan, usage history and any support emails, and submit evidence before the deadline in the alert. If the charge really was not theirs, accept the dispute and ban the account in Admin if needed.
- **Refund:** confirm it was meant (Admin "Mark refund" or a dashboard refund). If the member should lose access, cancel the subscription too; a refund alone does not end the plan.
- **New sale:** nothing needed. Onboarding steps are in `docs/ONBOARDING-CHECKLIST.md`.

## How to turn on real delivery later (needs Cruz's OK)

1. Write an email sender in `lib/alerts.ts` (or `lib/mail/`) with the same shape: `(alert) => Promise<void>`. Use the existing `EMAIL` send binding or the existing mail key and `AUTH_EMAIL_FROM`; send to `CITAD3L_OWNER_EMAIL`. No new secrets.
2. Pass it in the webhook: `alertForStripeEvent(event, result, emailSender)` in `app/api/stripe/webhook/route.ts`.
3. Add a test with a fake transport, then test in Stripe test mode with the Stripe CLI before going live.

No new env vars were added. If an on/off switch is wanted later, use one optional, non-secret flag (for example `ALERTS_EMAIL=on`), off by default, and list it in `.env.example`.

## Admin numbers

The admin page has a "Billing numbers" card (`/api/admin/numbers`, `lib/admin-numbers.ts`). It reads only the database: active paid by plan, list-price MRR, past due, and 7- and 30-day counts of new paid checkouts, failed payments, refunds and disputes from the `StripeEvent` table. Counts are events received, not unique members. No customer identifiers are shown.

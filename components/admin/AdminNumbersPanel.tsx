"use client";

import { useEffect, useState } from "react";
import type { AdminNumbers } from "@/lib/admin-numbers";

/** Aggregate billing numbers from the database. Totals only; no emails, names or card details. */
export function AdminNumbersPanel() {
  const [n, setN] = useState<AdminNumbers | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void fetch("/api/admin/numbers")
      .then(async (r) => {
        if (!r.ok) throw new Error("load_failed");
        setN(await r.json());
      })
      .catch(() => setFailed(true));
  }, []);

  return (
    <section className="account-card" style={{ marginBottom: 16 }} data-testid="admin-numbers">
      <div className="account-card-title">Billing numbers</div>
      {failed ? (
        <p className="account-card-sub">Couldn&apos;t load billing numbers.</p>
      ) : !n ? (
        <p className="account-card-sub">Loading…</p>
      ) : (
        <>
          <p className="account-plan-name tnum">${n.mrrUsd.toLocaleString()} MRR</p>
          <p className="account-card-sub">
            List-price estimate from active paid subscriptions. First-month promos, tax and refunds are not taken off.
          </p>
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table className="admin-table">
              <tbody>
                <tr><td>Active paid: Pro</td><td className="tnum">{n.activePaid.pro}</td></tr>
                <tr><td>Active paid: Max</td><td className="tnum">{n.activePaid.max}</td></tr>
                <tr><td>Active without a subscription (referral days or grants)</td><td className="tnum">{n.activeUnpaid}</td></tr>
                <tr><td>Past due</td><td className="tnum">{n.pastDue}</td></tr>
              </tbody>
            </table>
            <table className="admin-table" style={{ marginTop: 12 }}>
              <thead>
                <tr><th>Payment events</th><th>Last 7 days</th><th>Last 30 days</th></tr>
              </thead>
              <tbody>
                <tr><td>New paid checkouts</td><td className="tnum">{n.newPaid.days7}</td><td className="tnum">{n.newPaid.days30}</td></tr>
                <tr><td>Failed payments</td><td className="tnum">{n.paymentFailed.days7}</td><td className="tnum">{n.paymentFailed.days30}</td></tr>
                <tr><td>Refunds</td><td className="tnum">{n.refunds.days7}</td><td className="tnum">{n.refunds.days30}</td></tr>
                <tr><td>Disputes</td><td className="tnum">{n.disputes.days7}</td><td className="tnum">{n.disputes.days30}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="account-card-sub">Counts are webhook events received, not unique members. Updated {new Date(n.generatedAt).toLocaleString()}.</p>
        </>
      )}
    </section>
  );
}

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";
import type { GuestStore } from "@/lib/guest";

type Guests = typeof import("@/lib/guest");

function failures<T>(results: PromiseSettledResult<T>[]): unknown[] {
  return results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason);
}

function successes<T>(results: PromiseSettledResult<T>[]): T[] {
  return results.filter((r): r is PromiseFulfilledResult<T> => r.status === "fulfilled").map((r) => r.value);
}

function today(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

describe("atomic guest server limits", () => {
  let g: Guests;
  let store: ReturnType<Guests["memoryGuestStore"]>;

  beforeEach(async () => {
    vi.stubEnv("GUEST_IP_DAILY_CAP", "8");
    vi.resetModules();
    g = await import("@/lib/guest");
    g.resetGuestMemory();
    store = g.memoryGuestStore();
  });
  afterEach(() => { g.resetGuestMemory(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

  it("treats malformed encoding and invalid signed cookies as new-session traffic", () => {
    expect(g.readGuestCookieHeader("citad3l_guest=%")).toBeNull();
    const signed = g.encodeGuestCookie({ id: g.newGuestId(), used: 0, reserved: 0 });
    const tampered = `${signed.slice(0, -1)}${signed.endsWith("a") ? "b" : "a"}`;
    expect(g.readGuestCookieHeader(`citad3l_guest=${tampered}`)).toBeNull();
    expect(g.readGuestCookieHeader("citad3l_guest=not-a-signed-cookie")).toBeNull();
  });

  it("allows one of 20 simultaneous claims for the same cookie and reports busy for the rest", async () => {
    const cookie = { id: g.newGuestId(), used: 0, reserved: 0 };
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => g.reserveGuest(cookie, "192.0.2.1", store)));
    expect(successes(results)).toHaveLength(1);
    expect(failures(results)).toHaveLength(19);
    for (const error of failures(results)) {
      expect(error).toBeInstanceOf(g.GuestError);
      expect(error).toMatchObject({ code: "busy" });
    }
    expect((await store.get(cookie.id))?.reserved).toBe(1);
  });

  it("never exceeds five successes across parallel reserve/settle attempts and stale cookie counters", async () => {
    const cookie = { id: g.newGuestId(), used: 0, reserved: 0 };
    let completed = 0;
    for (let round = 0; round < 7; round++) {
      const results = await Promise.allSettled(Array.from({ length: 20 }, async () => {
        const claim = await g.reserveGuest(cookie, "192.0.2.2", store);
        return g.settleGuest(claim.state, "192.0.2.2", true, store);
      }));
      completed += successes(results).length;
      expect((await store.get(cookie.id))?.used).toBeLessThanOrEqual(5);
      expect((await store.get(cookie.id))?.reserved).toBe(0);
      for (const error of failures(results)) expect(error).toBeInstanceOf(g.GuestError);
    }
    expect(completed).toBe(5);
    expect((await store.get(cookie.id))?.used).toBe(5);
    await expect(g.reserveGuest(cookie, "192.0.2.2", store)).rejects.toMatchObject({ code: "limit_reached" });
  });

  it("counts in-flight reservations across 20 fresh sessions on one IP", async () => {
    const { GUEST_IP_DAILY_CAP } = await import("@/lib/config");
    const ip = "192.0.2.3";
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => g.reserveGuest(null, ip, store)));
    const claimed = successes(results);
    expect(claimed).toHaveLength(GUEST_IP_DAILY_CAP);
    expect(failures(results)).toHaveLength(20 - GUEST_IP_DAILY_CAP);
    for (const error of failures(results)) {
      expect(error).toBeInstanceOf(g.GuestError);
      expect(error).toMatchObject({ code: "limit_reached" });
    }
    expect(await store.ipActivityToday(g.hashIp(ip), today())).toBe(GUEST_IP_DAILY_CAP);
    await Promise.all(claimed.map(({ state }) => g.settleGuest(state, ip, true, store)));
    await expect(g.reserveGuest(null, ip, store)).rejects.toMatchObject({ code: "limit_reached" });
  });

  it("gives a fresh cookie only the remaining three IP messages after five successes", async () => {
    const ip = "192.0.2.4";
    let cookie = { id: g.newGuestId(), used: 0, reserved: 0 };
    for (let n = 0; n < 5; n++) cookie = await g.settleGuest((await g.reserveGuest(cookie, ip, store)).state, ip, true, store);
    const remaining = await Promise.allSettled(Array.from({ length: 20 }, () => g.reserveGuest(null, ip, store)));
    expect(successes(remaining)).toHaveLength(3);
    for (const error of failures(remaining)) expect(error).toBeInstanceOf(g.GuestError);
    const elsewhere = await g.reserveGuest(null, "192.0.2.5", store);
    expect(elsewhere.state).toMatchObject({ used: 0, reserved: 1 });
  });

  it("keeps the signed cookie count as a floor even when the stored count is lower", async () => {
    const cookie = { id: g.newGuestId(), used: 4, reserved: 0 };
    const ip = "192.0.2.6";
    await store.save(cookie.id, g.hashIp(ip), 1, 0, 1, today());
    const claim = await g.reserveGuest(cookie, ip, store);
    expect(claim.state.used).toBe(4);
    const state = await g.settleGuest(claim.state, ip, true, store);
    expect(state.used).toBe(5);
    await expect(g.reserveGuest({ ...cookie, used: 0 }, ip, store)).rejects.toMatchObject({ code: "limit_reached" });
  });

  it("releases unsuccessful reservations without consuming either allowance", async () => {
    const ip = "192.0.2.7";
    const claim = await g.reserveGuest(null, ip, store);
    const state = await g.settleGuest(claim.state, ip, false, store);
    expect(state).toMatchObject({ used: 0, reserved: 0 });
    expect(await store.ipActivityToday(g.hashIp(ip), today())).toBe(0);
    expect((await store.get(state.id))?.dayUsed).toBe(0);
    expect((await g.reserveGuest(state, ip, store)).state.reserved).toBe(1);
  });

  it("ignores abandoned reservations for the guest, IP cap and challenge activity", async () => {
    const { STALE_RESERVATION_MS } = await import("@/lib/config");
    const ip = "192.0.2.8";
    const cookie = { id: g.newGuestId(), used: 1, reserved: 0 };
    await store.save(cookie.id, g.hashIp(ip), 1, 1, 0, today());
    store.rows.get(cookie.id)!.updatedAt = new Date(Date.now() - STALE_RESERVATION_MS - 1000);
    expect(await store.ipActivityToday(g.hashIp(ip), today())).toBe(0);
    const resumed = await g.reserveGuest(cookie, ip, store);
    expect(resumed.state).toMatchObject({ used: 1, reserved: 1 });
    await g.settleGuest(resumed.state, ip, false, store);

    const abandoned = g.newGuestId();
    await store.save(abandoned, g.hashIp(ip), 0, 8, 0, today());
    store.rows.get(abandoned)!.updatedAt = new Date(Date.now() - STALE_RESERVATION_MS - 1000);
    expect((await g.reserveGuest(null, ip, store)).state.reserved).toBe(1);
  });

  it("resets the IP day at rollover while retaining the lifetime guest allowance", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 5, 23, 59, 30));
    const ip = "192.0.2.11";
    const ipHash = g.hashIp(ip);
    const cookie = { id: g.newGuestId(), used: 4, reserved: 0 };
    await store.save(cookie.id, ipHash, 4, 0, 4, today());
    await store.save(g.newGuestId(), ipHash, 4, 0, 4, today());
    expect(await store.ipDayUsed(ipHash, today())).toBe(8);

    vi.setSystemTime(new Date(2026, 11, 6, 0, 0, 30));
    const claim = await g.reserveGuest(cookie, ip, store);
    expect(claim.state).toMatchObject({ used: 4, reserved: 1 });
    expect(await store.get(cookie.id)).toMatchObject({ used: 4, dayUsed: 0, dayStart: today() });
    expect(await store.ipDayUsed(ipHash, today())).toBe(0);
    const settled = await g.settleGuest(claim.state, ip, true, store);
    expect(settled.used).toBe(5);
    await expect(g.reserveGuest(settled, ip, store)).rejects.toMatchObject({ code: "limit_reached" });
  });

  it("settles a reply crossing midnight into the new day's counter", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 5, 23, 59, 30));
    const ip = "192.0.2.12";
    const ipHash = g.hashIp(ip);
    const cookie = { id: g.newGuestId(), used: 3, reserved: 0 };
    await store.save(cookie.id, ipHash, 3, 0, 3, today());
    const claim = await g.reserveGuest(cookie, ip, store);
    expect(await store.get(cookie.id)).toMatchObject({ used: 3, dayUsed: 3, reserved: 1 });

    vi.setSystemTime(new Date(2026, 11, 6, 0, 0, 30));
    const settled = await g.settleGuest(claim.state, ip, true, store);
    expect(settled).toMatchObject({ used: 4, reserved: 0 });
    expect(await store.get(cookie.id)).toMatchObject({ used: 4, dayUsed: 1, dayStart: today() });
    expect(await store.ipDayUsed(ipHash, today())).toBe(1);
  });

  it("counts active guest rows rather than total messages for challenge decisions", async () => {
    const ipHash = g.hashIp("192.0.2.9");
    await store.save(g.newGuestId(), ipHash, 4, 0, 4, today());
    await store.save(g.newGuestId(), ipHash, 0, 1, 0, today());
    await store.save(g.newGuestId(), ipHash, 0, 0, 0, today());
    const yesterday = new Date(today().getTime() - 86_400_000);
    await store.save(g.newGuestId(), ipHash, 2, 0, 2, yesterday);
    expect(await store.ipActivityToday(ipHash, today())).toBe(2);
    expect(await store.ipActivityToday(g.hashIp("192.0.2.10"), today())).toBe(0);
  });

  it.each([
    { hasValidCookie: false, ipActivity: 0, expected: false },
    { hasValidCookie: false, ipActivity: 1, expected: true },
    { hasValidCookie: false, ipActivity: 3, expected: true },
    { hasValidCookie: true, ipActivity: 0, expected: false },
    { hasValidCookie: true, ipActivity: 1, expected: false },
    { hasValidCookie: true, ipActivity: 3, expected: false },
  ])("challenge decision: cookie=$hasValidCookie, activity=$ipActivity", ({ hasValidCookie, ipActivity, expected }) => {
    expect(g.guestNeedsChallenge({ hasValidCookie, ipActivity })).toBe(expected);
  });
});

describe("guest IP daily cap configuration", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

  it.each([
    { value: undefined, expected: 8 },
    { value: "1", expected: 1 },
    { value: "12", expected: 12 },
    { value: "0", expected: 8 },
    { value: "0.5", expected: 8 },
    { value: "4.5", expected: 8 },
    { value: "-2", expected: 8 },
    { value: "junk", expected: 8 },
  ])("uses $expected for GUEST_IP_DAILY_CAP=$value", async ({ value, expected }) => {
    vi.stubEnv("GUEST_IP_DAILY_CAP", value);
    vi.resetModules();
    expect((await import("@/lib/config")).GUEST_IP_DAILY_CAP).toBe(expected);
  });

  it("enforces a configured three-message IP cap including in-flight work", async () => {
    vi.stubEnv("GUEST_IP_DAILY_CAP", "3");
    vi.resetModules();
    const g = await import("@/lib/guest");
    g.resetGuestMemory();
    try {
      const store = g.memoryGuestStore();
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => g.reserveGuest(null, "192.0.2.13", store)));
      expect(successes(results)).toHaveLength(3);
      expect(failures(results)).toHaveLength(7);
      for (const error of failures(results)) expect(error).toBeInstanceOf(g.GuestError);
    } finally {
      g.resetGuestMemory();
    }
  });
});

describe("guest challenge integration", () => {
  it("gates reservations and provider work on the enabled guest-chat challenge", () => {
    const source = readFileSync("app/api/chat/route.ts", "utf8");
    const guest = source.slice(source.indexOf("async function guestChat"));
    expect(source).toMatch(/turnstileToken:\s*z\.string\(\)\.max\(2048\)\.optional\(\)/);
    expect(guest).toContain("guestNeedsChallenge");
    expect(guest).toContain("ipActivityToday");
    expect(guest).toContain("turnstileEnabled()");
    expect(guest).toMatch(/verifyTurnstile\(body\.turnstileToken,\s*\{\s*ip,\s*action:\s*"guest-chat"\s*\}\)/);
    expect(guest).toMatch(/jerr\(403,\s*"challenge_required"/);
    const verifyAt = guest.indexOf("verifyTurnstile(");
    expect(verifyAt).toBeGreaterThan(-1);
    expect(verifyAt).toBeLessThan(guest.indexOf("reserveGuest("));
    expect(verifyAt).toBeLessThan(guest.indexOf("getProvider("));
    expect(verifyAt).toBeLessThan(guest.indexOf("reviewOrKeyword("));
    expect(guest).toContain("LIMITS.guestNewSessionIp10m");
  });
});

// Run only against an explicitly provided test database with the existing GuestQuota schema.
// These tests clean up only their own random guest IDs, never unrelated quota rows.
describe.skipIf(!process.env.GUEST_TEST_DATABASE_URL)("real Postgres guest concurrency", () => {
  let client: PrismaClient;
  let store: GuestStore;
  let g: Guests;
  const ids: string[] = [];
  const id = () => { const value = g.newGuestId(); ids.push(value); return value; };

  beforeAll(async () => {
    const [{ PrismaClient }, { PrismaPg }, { prismaGuestStore }, guests] = await Promise.all([
      import("@prisma/client"),
      import("@prisma/adapter-pg"),
      import("@/lib/guest-store"),
      import("@/lib/guest"),
    ]);
    g = guests;
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.GUEST_TEST_DATABASE_URL!, max: 10 }), log: ["error"] });
    store = prismaGuestStore(client);
  });
  afterAll(async () => {
    if (client) {
      try { await client.guestQuota.deleteMany({ where: { guestId: { in: ids } } }); }
      finally { await client.$disconnect(); }
    }
  });

  function claim(guestId: string, ipHash: string) {
    return store.claim({ id: guestId, ipHash, dayStart: today(), freeLimit: 5, ipCap: 8, staleBefore: new Date(Date.now() - 10 * 60 * 1000) });
  }

  it("serializes 30 claims for one cookie across independent transactions", async () => {
    const guestId = id();
    const ipHash = g.hashIp(`postgres-same-${guestId}`);
    const results = await Promise.all(Array.from({ length: 30 }, () => claim(guestId, ipHash)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    for (const result of results.filter((r) => !r.ok)) expect(result).toMatchObject({ reason: "busy" });
    expect(await store.get(guestId)).toMatchObject({ used: 0, reserved: 1 });
    await store.release({ id: guestId, ipHash, dayStart: today(), success: true });
    for (let round = 1; round < 5; round++) {
      const next = await claim(guestId, ipHash);
      expect(next.ok).toBe(true);
      await store.release({ id: guestId, ipHash, dayStart: today(), success: true });
    }
    const exhausted = await Promise.all(Array.from({ length: 30 }, () => claim(guestId, ipHash)));
    expect(exhausted.every((r) => !r.ok && r.reason === "limit")).toBe(true);
    expect(await store.get(guestId)).toMatchObject({ used: 5, reserved: 0 });
  });

  it("caps 30 fresh IDs sharing one IP at eight in-flight reservations", async () => {
    const guestIds = Array.from({ length: 30 }, () => id());
    const ipHash = g.hashIp(`postgres-fresh-${guestIds[0]}`);
    const results = await Promise.all(guestIds.map((guestId) => claim(guestId, ipHash)));
    expect(results.filter((r) => r.ok)).toHaveLength(8);
    expect(results.filter((r) => !r.ok)).toHaveLength(22);
    for (const result of results.filter((r) => !r.ok)) expect(result).toMatchObject({ reason: "ip_cap" });
    expect(await store.ipActivityToday(ipHash, today())).toBe(8);
    const rows = await client.guestQuota.findMany({ where: { guestId: { in: guestIds } } });
    expect(rows.reduce((sum, row) => sum + row.dayUsed + row.reserved, 0)).toBe(8);
  });
});

describe("busy vs limit, and production store", () => {
  it("4 used + 1 in flight reads as busy (retry), not as all 5 used", async () => {
    const g = await import("@/lib/guest");
    g.resetGuestMemory();
    const store = g.memoryGuestStore();
    let a = { id: g.newGuestId(), used: 0, reserved: 0 };
    for (let i = 0; i < 4; i++) a = await g.settleGuest((await g.reserveGuest(a, "7.7.7.7", store)).state, "7.7.7.7", true, store);
    const inflight = await g.reserveGuest(a, "7.7.7.7", store);
    await expect(g.reserveGuest(a, "7.7.7.7", store)).rejects.toMatchObject({ code: "busy" });
    const done = await g.settleGuest(inflight.state, "7.7.7.7", true, store);
    expect(done.used).toBe(5);
    await expect(g.reserveGuest(done, "7.7.7.7", store)).rejects.toMatchObject({ code: "limit_reached" });
  });

  it("the chat route enforces the cap on Postgres only in production (503, no silent per-isolate memory)", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("app/api/chat/route.ts", "utf8");
    const g = route.slice(route.indexOf("async function guestChat"));
    expect(g).toContain("guestQuotaStore()");
    expect(g).toMatch(/jerr\(503/);
    const store = readFileSync("lib/guest-store.ts", "utf8");
    expect(store.slice(store.indexOf("export async function guestQuotaStore"))).toMatch(/isProd\(\)[\s\S]*SELECT 1[\s\S]*prismaGuestStore\(\)/);
  });
});

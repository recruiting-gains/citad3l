import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import { STALE_RESERVATION_MS, isProd } from "./config";
import { memoryGuestStore, type GuestStore } from "./guest";

/** Sort the actual lock keys (including hash collisions), so every transaction uses one order. */
async function lockGuest(tx: Prisma.TransactionClient, id: string, ipHash: string) {
  const keys = await tx.$queryRaw<{ key: number }[]>`
    SELECT DISTINCT hashtext(value) AS key
    FROM unnest(ARRAY[${ipHash}, ${id}]::text[]) AS locks(value)
    ORDER BY key`;
  for (const { key } of keys) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key}::bigint)`;
  }
}

export function prismaGuestStore(client: PrismaClient = prisma): GuestStore {
  return {
    async get(id) {
      const r = await client.guestQuota.findUnique({ where: { guestId: id } });
      return r ? { used: r.used, reserved: r.reserved, ipHash: r.ipHash, dayUsed: r.dayUsed, dayStart: r.dayStart, updatedAt: r.updatedAt } : null;
    },
    async save(id, ipHash, used, reserved, dayUsed, dayStart) {
      await client.guestQuota.upsert({
        where: { guestId: id },
        create: { guestId: id, ipHash, used, reserved, dayUsed, dayStart },
        update: { ipHash, used, reserved, dayUsed, dayStart },
      });
    },
    async ipDayUsed(ipHash, since) {
      const rows = await client.guestQuota.findMany({
        where: { ipHash, dayStart: { gte: since } },
        select: { dayUsed: true },
      });
      return rows.reduce((a, r) => a + r.dayUsed, 0);
    },
    async claim({ id, ipHash, dayStart, freeLimit, ipCap, staleBefore, usedFloor = 0 }) {
      return client.$transaction(async (tx) => {
        // Locks cover both a shared IP (even for fresh ids) and one guest using multiple IPs.
        await lockGuest(tx, id, ipHash);
        const row = await tx.guestQuota.findUnique({ where: { guestId: id } });
        const used = Math.max(usedFloor, row?.used ?? 0);
        const reserved = row && row.updatedAt >= staleBefore ? row.reserved : 0;
        if (used >= freeLimit) return { ok: false, reason: "limit", used } as const;
        // Settled count first, so a reply still in flight reads as "busy" (retry), never as "used all 5".
        if (reserved >= 1) return { ok: false, reason: "busy", used } as const;
        const rows = await tx.guestQuota.findMany({
          where: { ipHash, dayStart: { gte: dayStart } },
          select: { dayUsed: true, reserved: true, updatedAt: true },
        });
        const ipUsed = rows.reduce((n, r) => n + r.dayUsed + (r.updatedAt >= staleBefore ? r.reserved : 0), 0);
        if (ipUsed >= ipCap) return { ok: false, reason: "ip_cap", used } as const;
        const dayUsed = row && row.dayStart >= dayStart ? row.dayUsed : 0;
        await tx.guestQuota.upsert({
          where: { guestId: id },
          create: { guestId: id, ipHash, used, reserved: reserved + 1, dayUsed, dayStart },
          update: { ipHash, used, reserved: reserved + 1, dayUsed, dayStart },
        });
        return { ok: true, used, reserved: reserved + 1 } as const;
      }, { isolationLevel: "ReadCommitted", maxWait: 30_000, timeout: 30_000 });
    },
    async release({ id, ipHash, dayStart, success, usedFloor = 0 }) {
      return client.$transaction(async (tx) => {
        await lockGuest(tx, id, ipHash);
        // Arithmetic stays in SQL. Claim/release use the same locks so IP accounting cannot race.
        const rows = await tx.$queryRaw<{ used: number; reserved: number }[]>`
          UPDATE "GuestQuota"
          SET "reserved" = GREATEST("reserved" - 1, 0),
              "used" = GREATEST("used", ${usedFloor}) + ${success ? 1 : 0},
              "dayUsed" = CASE WHEN "dayStart" < ${dayStart} THEN 0 ELSE "dayUsed" END + ${success ? 1 : 0},
              "dayStart" = ${dayStart}, "ipHash" = ${ipHash}, "updatedAt" = NOW()
          WHERE "guestId" = ${id}
          RETURNING "used", "reserved"`;
        const row = rows[0];
        if (!row) throw new Error("Guest reservation is missing.");
        return { id, used: row.used, reserved: row.reserved };
      }, { isolationLevel: "ReadCommitted", maxWait: 30_000, timeout: 30_000 });
    },
    async ipActivityToday(ipHash, since) {
      return client.guestQuota.count({
        where: {
          ipHash,
          dayStart: { gte: since },
          OR: [
            { dayUsed: { gt: 0 } },
            { reserved: { gt: 0 }, updatedAt: { gte: new Date(Date.now() - STALE_RESERVATION_MS) } },
          ],
        },
      });
    },
  };
}

export async function guestStore(): Promise<GuestStore> {
  try {
    // Probe the table; fall back to memory if the database isn't ready.
    await prisma.$queryRaw`SELECT 1`;
    return prismaGuestStore();
  } catch {
    return memoryGuestStore();
  }
}

/**
 * Store for ENFORCING the free-message cap (chat route). In production the cap must live in Postgres: a per-isolate
 * memory store can't see other Workers, so a failed probe is an error (the route answers 503), never a silent fallback.
 */
export async function guestQuotaStore(): Promise<GuestStore> {
  if (!isProd()) return guestStore();
  await prisma.$queryRaw`SELECT 1`;
  return prismaGuestStore();
}

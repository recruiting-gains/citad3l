import { clientIpFrom } from "./client-ip";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  FREE_MESSAGES,
  GUEST_COOKIE,
  GUEST_IP_DAILY_CAP,
  UNIT_LABEL,
  STALE_RESERVATION_MS,
  isProd,
} from "./config";
import type { UsageSummary } from "./types";

export const GUEST_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

export class GuestError extends Error {
  constructor(public code: "limit_reached" | "busy" | "invalid", message: string) {
    super(message);
  }
}

export interface GuestState {
  id: string;
  used: number;
  reserved: number;
}

export interface GuestRecord {
  used: number;
  reserved: number;
  ipHash?: string;
  dayUsed?: number;
  dayStart?: Date;
  updatedAt?: Date;
}

export interface GuestClaim {
  id: string;
  ipHash: string;
  dayStart: Date;
  freeLimit: number;
  ipCap: number;
  staleBefore: Date;
  /** The signed cookie may raise the stored count, but can never lower it. */
  usedFloor?: number;
}

export type GuestClaimResult =
  | { ok: true; used: number; reserved: number }
  | { ok: false; reason: "limit" | "ip_cap" | "busy"; used: number };

export interface GuestRelease {
  id: string;
  ipHash: string;
  dayStart: Date;
  success: boolean;
  usedFloor?: number;
}

export interface GuestStore {
  get(id: string): Promise<GuestRecord | null>;
  save(id: string, ipHash: string, used: number, reserved: number, dayUsed: number, dayStart: Date): Promise<void>;
  ipDayUsed(ipHash: string, since: Date): Promise<number>;
  claim(args: GuestClaim): Promise<GuestClaimResult>;
  release(args: GuestRelease): Promise<GuestState>;
  ipActivityToday(ipHash: string, since: Date): Promise<number>;
}

type MemRow = { used: number; reserved: number; ipHash: string; dayUsed: number; dayStart: Date; updatedAt: Date };
const mem = new Map<string, MemRow>();

/** In-memory fallback when the database is not used (tests, preview without Postgres). */
export function memoryGuestStore(): GuestStore & { rows: Map<string, MemRow> } {
  return {
    rows: mem,
    async get(id) {
      const r = mem.get(id);
      return r ? { ...r } : null;
    },
    async save(id, ipHash, used, reserved, dayUsed, dayStart) {
      mem.set(id, { used, reserved, ipHash, dayUsed, dayStart, updatedAt: new Date() });
    },
    async ipDayUsed(ipHash, since) {
      let n = 0;
      for (const r of mem.values()) {
        if (r.ipHash === ipHash && r.dayStart >= since) n += r.dayUsed;
      }
      return n;
    },
    async claim({ id, ipHash, dayStart, freeLimit, ipCap, staleBefore, usedFloor = 0 }) {
      // No awaits: the check and write are one synchronous operation in this store.
      const row = mem.get(id);
      const used = Math.max(usedFloor, row?.used ?? 0);
      const reserved = row && row.updatedAt >= staleBefore ? row.reserved : 0;
      if (used + reserved >= freeLimit) return { ok: false, reason: "limit", used };
      if (reserved >= 1) return { ok: false, reason: "busy", used };
      let ipUsed = 0;
      for (const r of mem.values()) {
        if (r.ipHash === ipHash && r.dayStart >= dayStart) {
          ipUsed += r.dayUsed + (r.updatedAt >= staleBefore ? r.reserved : 0);
        }
      }
      if (ipUsed >= ipCap) return { ok: false, reason: "ip_cap", used };
      const dayUsed = row && row.dayStart >= dayStart ? row.dayUsed : 0;
      mem.set(id, { used, reserved: reserved + 1, ipHash, dayUsed, dayStart, updatedAt: new Date() });
      return { ok: true, used, reserved: reserved + 1 };
    },
    async release({ id, ipHash, dayStart, success, usedFloor = 0 }) {
      const row = mem.get(id);
      const used = Math.max(usedFloor, row?.used ?? 0) + (success ? 1 : 0);
      const reserved = Math.max(0, (row?.reserved ?? 0) - 1);
      const dayUsed = (row && row.dayStart >= dayStart ? row.dayUsed : 0) + (success ? 1 : 0);
      mem.set(id, { used, reserved, ipHash, dayUsed, dayStart, updatedAt: new Date() });
      return { id, used, reserved };
    },
    async ipActivityToday(ipHash, since) {
      const staleBefore = new Date(Date.now() - STALE_RESERVATION_MS);
      let n = 0;
      for (const r of mem.values()) {
        if (r.ipHash === ipHash && r.dayStart >= since &&
          (r.dayUsed > 0 || (r.updatedAt >= staleBefore && r.reserved > 0))) n++;
      }
      return n;
    },
  };
}

function secret(): string {
  const s = process.env.AUTH_SECRET || process.env.GUEST_COOKIE_SECRET || "";
  if (s) return s;
  if (process.env.NODE_ENV === "production") throw new Error("AUTH_SECRET is required to sign guest cookies.");
  return "dev-guest-cookie-secret-not-for-production";
}

export function hashIp(ip: string): string {
  return createHmac("sha256", secret()).update(`ip:${ip}`).digest("hex").slice(0, 32);
}

function b64url(buf: Buffer | string): string {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return b.toString("base64url");
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function newGuestId(): string {
  return "g_" + randomBytes(12).toString("hex");
}

export function encodeGuestCookie(state: GuestState): string {
  const payload = b64url(JSON.stringify({ v: 1, id: state.id, used: state.used }));
  return `v1.${payload}.${sign(payload)}`;
}

export function decodeGuestCookie(raw: string | undefined | null): GuestState | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const [, payload, mac] = parts;
  const expected = sign(payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const j = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { v?: number; id?: string; used?: number };
    if (j.v !== 1 || typeof j.id !== "string" || !/^g_[a-f0-9]{24}$/.test(j.id)) return null;
    const used = Number(j.used);
    if (!Number.isInteger(used) || used < 0) return null;
    return { id: j.id, used, reserved: 0 };
  } catch {
    return null;
  }
}

export function readGuestCookieHeader(cookieHeader: string | null | undefined): GuestState | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k === GUEST_COOKIE) {
      try { return decodeGuestCookie(decodeURIComponent(part.slice(i + 1).trim())); }
      catch { return null; }
    }
  }
  return null;
}

export function serializeGuestCookie(state: GuestState): string {
  const value = encodeGuestCookie(state);
  const parts = [
    `${GUEST_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${GUEST_COOKIE_MAX_AGE}`,
  ];
  if (isProd()) parts.push("Secure");
  return parts.join("; ");
}

export function clientIp(req: Request): string {
  // Never trust the first X-Forwarded-For entry in production (client-controlled on Cloudflare).
  const ip = clientIpFrom(req.headers);
  return ip === "unknown" ? "0.0.0.0" : ip;
}

export function guestUsageSummary(used: number, reserved = 0): UsageSummary {
  const limit = FREE_MESSAGES;
  return {
    plan: "trial",
    status: "trialing",
    used,
    limit,
    remaining: Math.max(0, limit - used - reserved),
    resetAt: null,
    cancelAtPeriodEnd: false,
    unitLabel: UNIT_LABEL,
    guest: true,
  };
}

/** Whether a cookie-less visitor has already had activity on this IP today. */
export function guestNeedsChallenge({ hasValidCookie, ipActivity }: { hasValidCookie: boolean; ipActivity: number }): boolean {
  return !hasValidCookie && ipActivity >= 1;
}

/** Reserve against the shared store; the signed cookie is a floor for lifetime usage. */
export async function reserveGuest(
  cookie: GuestState | null,
  ip: string,
  store: GuestStore = memoryGuestStore(),
): Promise<{ state: GuestState; setCookie: boolean }> {
  const state = cookie ?? { id: newGuestId(), used: 0, reserved: 0 };
  const now = new Date();
  const result = await store.claim({
    id: state.id,
    ipHash: hashIp(ip),
    dayStart: new Date(now.getFullYear(), now.getMonth(), now.getDate()),
    freeLimit: FREE_MESSAGES,
    ipCap: GUEST_IP_DAILY_CAP,
    staleBefore: new Date(now.getTime() - STALE_RESERVATION_MS),
    usedFloor: state.used,
  });
  if (!result.ok) {
    if (result.reason === "busy") throw new GuestError("busy", "A reply is already in progress.");
    throw new GuestError("limit_reached", "You've used your 5 free messages. Create a free account for 3 messages every day on Citad3L V1 Fast.");
  }
  return {
    state: { id: state.id, used: result.used, reserved: result.reserved },
    setCookie: !cookie || cookie.used !== result.used,
  };
}

export async function settleGuest(
  state: GuestState,
  ip: string,
  success: boolean,
  store: GuestStore = memoryGuestStore(),
): Promise<GuestState> {
  const now = new Date();
  return store.release({
    id: state.id,
    ipHash: hashIp(ip),
    dayStart: new Date(now.getFullYear(), now.getMonth(), now.getDate()),
    success,
    usedFloor: state.used,
  });
}

/** Clear in-memory guest state (tests). */
export function resetGuestMemory() {
  mem.clear();
}

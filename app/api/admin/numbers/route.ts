import { NextResponse } from "next/server";
import { jerr } from "@/lib/http";
import { requireAdminApi } from "@/lib/admin";
import { loadAdminNumbers } from "@/lib/admin-numbers";
export const dynamic = "force-dynamic";

/** Aggregate billing numbers for admins only. Same 404 policy as /api/admin. No customer identifiers. */
export async function GET() {
  const admin = await requireAdminApi();
  if (!admin) return jerr(404, "not_found", "Not found.");
  return NextResponse.json(await loadAdminNumbers());
}

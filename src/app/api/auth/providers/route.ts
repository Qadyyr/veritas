// GET /api/auth/providers — which OAuth providers are configured on the server.

import { NextResponse } from "next/server";
import {
  OAUTH_PROVIDER_IDS,
  getProvider,
  isProviderConfigured,
} from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const providers = OAUTH_PROVIDER_IDS.map((id) => ({
    id,
    label: getProvider(id).label,
    configured: isProviderConfigured(id),
  }));
  return NextResponse.json({ providers });
}

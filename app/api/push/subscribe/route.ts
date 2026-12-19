import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { pushSubscriptions, settings } from "@/db/schema";
import { isUserAuthenticated } from "@/lib/auth";
import {
  getVapidPublicKey,
  isVapidConfigured,
  parseDeviceLabel,
  maskEndpointHost,
  explainPushStatus,
} from "@/lib/push";
import { checkRateLimit } from "@/lib/rate-limit";
import { eq, desc } from "drizzle-orm";

export const dynamic = "force-dynamic";

const SubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(10).max(512),
    auth: z.string().min(6).max(256),
  }),
});

const DeleteSchema = z.object({
  uuid: z.string().min(1).max(128).optional(),
  endpoint: z.string().url().max(2048).optional(),
});

export async function GET() {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [devices, settingsRows] = await Promise.all([
    db
      .select({
        uuid: pushSubscriptions.uuid,
        endpoint: pushSubscriptions.endpoint,
        deviceLabel: pushSubscriptions.deviceLabel,
        createdAt: pushSubscriptions.createdAt,
        lastSuccessAt: pushSubscriptions.lastSuccessAt,
        lastAttemptAt: pushSubscriptions.lastAttemptAt,
        lastStatusCode: pushSubscriptions.lastStatusCode,
        failureCount: pushSubscriptions.failureCount,
      })
      .from(pushSubscriptions)
      .orderBy(desc(pushSubscriptions.createdAt)),
    db.select({ key: settings.key, value: settings.value }).from(settings),
  ]);

  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]));
  const notify10MinBefore = Boolean((settingsMap.get("notify_10min_before") as any)?.enabled);
  const lastSchedulerRun = (settingsMap.get("last_scheduler_run") as any) || null;

  return NextResponse.json({
    vapidConfigured: isVapidConfigured(),
    publicKey: getVapidPublicKey(),
    notify10MinBefore,
    lastSchedulerRun,
    devices: devices.map((d) => ({
      uuid: d.uuid,
      endpointHost: maskEndpointHost(d.endpoint),
      endpointSuffix: d.endpoint.slice(-8), // Enough to verify match without exposing full URL
      deviceLabel: d.deviceLabel || "Unknown device",
      createdAt: d.createdAt?.toISOString(),
      lastSuccessAt: d.lastSuccessAt?.toISOString() || null,
      lastAttemptAt: d.lastAttemptAt?.toISOString() || null,
      lastStatusCode: d.lastStatusCode ?? null,
      lastStatusHint: d.lastStatusCode ? explainPushStatus(d.lastStatusCode) : null,
      failureCount: d.failureCount,
    })),
  });
}

export async function POST(req: Request) {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { success: rateOk } = checkRateLimit("push-subscribe", 20, 60000);
  if (!rateOk) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = SubscribeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid push subscription payload" },
      { status: 400 }
    );
  }

  const { endpoint, keys } = parsed.data;
  const userAgent = req.headers.get("user-agent") || null;
  const deviceLabel = parseDeviceLabel(userAgent);
  const now = new Date();

  const [row] = await db
    .insert(pushSubscriptions)
    .values({
      uuid: crypto.randomUUID(),
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      userAgent,
      deviceLabel,
      createdAt: now,
      failureCount: 0,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent,
        deviceLabel,
        failureCount: 0,
      },
    })
    .returning({
      uuid: pushSubscriptions.uuid,
      deviceLabel: pushSubscriptions.deviceLabel,
    });

  return NextResponse.json({ success: true, device: row });
}

export async function DELETE(req: Request) {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = DeleteSchema.safeParse(body);
  if (!parsed.success || (!parsed.data.uuid && !parsed.data.endpoint)) {
    return NextResponse.json({ error: "uuid or endpoint required" }, { status: 400 });
  }

  if (parsed.data.uuid) {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.uuid, parsed.data.uuid));
  } else if (parsed.data.endpoint) {
    await db
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, parsed.data.endpoint));
  }

  return NextResponse.json({ success: true });
}

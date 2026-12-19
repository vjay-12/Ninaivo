// TEMP-NOTIF-TEST: Temporary notification diagnostic & test endpoint.
// Remove this entire file when the user says "remove the test button".
import crypto from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import {
  pushSubscriptions,
  upcomingItems,
  reminderNotifications,
  settings,
} from "@/db/schema";
import { isUserAuthenticated } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  isVapidConfigured,
  getVapidPublicKey,
  sendPushToAllSubscriptions,
  maskEndpointHost,
  explainPushStatus,
} from "@/lib/push";
import { and, isNull, isNotNull, eq, gte, lte, desc } from "drizzle-orm";

export const dynamic = "force-dynamic";

const ActionSchema = z.object({
  action: z.enum(["test2_now", "test3_60s", "test4_2m"]),
});

function shortSha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function formatIst(date: Date): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export async function GET() {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { success: rateOk } = checkRateLimit("temp-notif-diag-get", 60, 60000);
  if (!rateOk) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const now = new Date();
  const twoMinAgo = new Date(now.getTime() - 2 * 60 * 1000);
  const tenMinAhead = new Date(now.getTime() + 10 * 60 * 1000);

  const [devices, settingsRows, pendingRows, testItems, testLogs] = await Promise.all([
    db
      .select({
        uuid: pushSubscriptions.uuid,
        endpoint: pushSubscriptions.endpoint,
        deviceLabel: pushSubscriptions.deviceLabel,
        lastSuccessAt: pushSubscriptions.lastSuccessAt,
        lastAttemptAt: pushSubscriptions.lastAttemptAt,
        lastStatusCode: pushSubscriptions.lastStatusCode,
        failureCount: pushSubscriptions.failureCount,
      })
      .from(pushSubscriptions)
      .orderBy(desc(pushSubscriptions.createdAt)),
    db.select({ key: settings.key, value: settings.value }).from(settings),
    db
      .select({
        title: upcomingItems.title,
        dueAt: upcomingItems.dueAt,
      })
      .from(upcomingItems)
      .where(
        and(
          isNull(upcomingItems.deletedAt),
          isNull(upcomingItems.doneAt),
          isNotNull(upcomingItems.dueAt),
          eq(upcomingItems.hasTime, true),
          gte(upcomingItems.dueAt, twoMinAgo),
          lte(upcomingItems.dueAt, tenMinAhead)
        )
      ),
    db
      .select({
        id: upcomingItems.id,
        uuid: upcomingItems.uuid,
        title: upcomingItems.title,
        dueAt: upcomingItems.dueAt,
        doneAt: upcomingItems.doneAt,
        deletedAt: upcomingItems.deletedAt,
      })
      .from(upcomingItems)
      .where(eq(upcomingItems.testRunId, "temp-notif-test"))
      .orderBy(desc(upcomingItems.createdAt))
      .limit(10),
    db
      .select({
        itemUuid: reminderNotifications.itemUuid,
        sentAt: reminderNotifications.sentAt,
        deliveredCount: reminderNotifications.deliveredCount,
        failedCount: reminderNotifications.failedCount,
        kind: reminderNotifications.kind,
      })
      .from(reminderNotifications)
      .where(eq(reminderNotifications.isTest, true))
      .orderBy(desc(reminderNotifications.sentAt))
      .limit(10),
  ]);

  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]));
  const lastSchedulerRun = (settingsMap.get("last_scheduler_run") as any) || null;
  const publicKey = getVapidPublicKey();

  const logByUuid = new Map<string, (typeof testLogs)[number]>();
  for (const l of testLogs) {
    if (!logByUuid.has(l.itemUuid)) {
      logByUuid.set(l.itemUuid, l);
    }
  }

  return NextResponse.json({
    serverTimeIso: now.toISOString(),
    serverTimeIst: formatIst(now),
    vapidConfigured: isVapidConfigured(),
    serverVapidKeyHash: publicKey ? shortSha256Hex(publicKey) : null,
    publicKey, // Public VAPID key only (never private key)
    devices: devices.map((d) => ({
      uuid: d.uuid,
      endpointHost: maskEndpointHost(d.endpoint),
      endpointSuffix: d.endpoint.slice(-4),
      deviceLabel: d.deviceLabel || "Unknown device",
      lastSuccessAt: d.lastSuccessAt?.toISOString() || null,
      lastAttemptAt: d.lastAttemptAt?.toISOString() || null,
      lastStatusCode: d.lastStatusCode ?? null,
      lastStatusHint: d.lastStatusCode ? explainPushStatus(d.lastStatusCode) : null,
      failureCount: d.failureCount,
    })),
    lastSchedulerRun: lastSchedulerRun
      ? {
          at: lastSchedulerRun.at,
          atIst: lastSchedulerRun.at ? formatIst(new Date(lastSchedulerRun.at)) : null,
          sent: lastSchedulerRun.sent ?? 0,
          delivered: lastSchedulerRun.delivered ?? 0,
          failed: lastSchedulerRun.failed ?? 0,
          skippedDuplicate: lastSchedulerRun.skippedDuplicate ?? 0,
          candidates: lastSchedulerRun.candidates ?? 0,
        }
      : null,
    pendingNext10Min: pendingRows.map((p) => ({
      title: p.title,
      dueAtIst: p.dueAt ? formatIst(new Date(p.dueAt)) : null,
    })),
    recentTestItems: testItems.map((t) => {
      const log = logByUuid.get(t.uuid);
      return {
        id: t.id,
        title: t.title,
        dueAtIst: t.dueAt ? formatIst(new Date(t.dueAt)) : null,
        pickedUp: Boolean(log),
        sentAtIst: log?.sentAt ? formatIst(new Date(log.sentAt)) : null,
        deliveredCount: log?.deliveredCount ?? 0,
        failedCount: log?.failedCount ?? 0,
      };
    }),
  });
}

export async function POST(req: Request) {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { success: rateOk } = checkRateLimit("temp-notif-diag-post", 15, 60000);
  if (!rateOk) {
    return NextResponse.json(
      { error: "Too many test requests. Please wait a minute." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = ActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid test action" }, { status: 400 });
  }

  const { action } = parsed.data;
  const now = new Date();

  if (action === "test2_now") {
    if (!isVapidConfigured()) {
      return NextResponse.json(
        {
          ok: false,
          statusCode: 503,
          error:
            "VAPID keys are missing in Vercel Production env vars (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT).",
        },
        { status: 503 }
      );
    }

    const summary = await sendPushToAllSubscriptions({
      title: "[TEST] Server push now",
      body: `Sent at ${formatIst(now)}`,
      tag: `ninaivo-temp-now-${Date.now()}`,
      url: "/upcoming",
      itemType: "reminder",
      kind: "test",
      requireInteraction: true,
    });

    if (summary.total === 0) {
      return NextResponse.json(
        {
          ok: false,
          statusCode: 400,
          error: "No push subscriptions saved on server. Run Enable notifications first.",
          summary,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: summary.delivered > 0,
      statusCode: summary.results[0]?.statusCode ?? null,
      summary,
    });
  }

  // test3_60s or test4_2m: insert clearly tagged [TEST] row into upcoming_items
  const delaySec = action === "test3_60s" ? 60 : 120;
  const dueAt = new Date(now.getTime() + delaySec * 1000);
  const title =
    action === "test3_60s"
      ? "[TEST] Push in 60 seconds"
      : "[TEST] Reminder in 2 minutes";
  const itemUuid = `temp-notif-${action}-${crypto.randomUUID()}`;

  const [created] = await db
    .insert(upcomingItems)
    .values({
      uuid: itemUuid,
      title,
      type: "reminder",
      dueAt,
      hasTime: true,
      notes: "TEMP-NOTIF-TEST item. Safe to remove after testing.",
      isTest: true,
      testRunId: "temp-notif-test",
      createdAt: now,
      updatedAt: now,
    })
    .returning({
      id: upcomingItems.id,
      uuid: upcomingItems.uuid,
      title: upcomingItems.title,
      dueAt: upcomingItems.dueAt,
    });

  return NextResponse.json({
    ok: true,
    action,
    item: {
      id: created.id,
      uuid: created.uuid,
      title: created.title,
      dueAtIso: created.dueAt?.toISOString(),
      dueAtIst: created.dueAt ? formatIst(new Date(created.dueAt)) : null,
    },
  });
}

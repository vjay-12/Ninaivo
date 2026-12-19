import { NextResponse } from "next/server";
import { db } from "@/db";
import { upcomingItems, reminderNotifications, settings } from "@/db/schema";
import {
  isVapidConfigured,
  safeCompare,
  sendPushToAllSubscriptions,
} from "@/lib/push";
import { formatDateTimeInTz } from "@/lib/date";
import { and, isNull, isNotNull, eq, gte, lte, gt } from "drizzle-orm";

export const dynamic = "force-dynamic";

const DUE_LOOKBACK_MS = 15 * 60 * 1000; // Catch reminders due in the last 15 min
const PRE_MIN_MS = 2 * 60 * 1000; // Avoid firing pre10 right alongside due
const PRE_MAX_MS = 10 * 60 * 1000; // 10-minute optional lead time

function authorizeCron(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return false;
  const authHeader = req.headers.get("authorization") || "";
  const expected = `Bearer ${cronSecret}`;
  return safeCompare(authHeader, expected);
}

async function runSendReminders() {
  const now = new Date();

  if (!isVapidConfigured()) {
    return NextResponse.json(
      { error: "VAPID keys are not configured" },
      { status: 503 }
    );
  }

  const lookbackStart = new Date(now.getTime() - DUE_LOOKBACK_MS);

  // Check optional "Also remind me 10 minutes before" setting
  const [pre10Row] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, "notify_10min_before"))
    .limit(1);
  const pre10Enabled = Boolean((pre10Row?.value as any)?.enabled);

  // 1. Find due timed reminders (absolute timestamptz; skip done, deleted, no-date, all-day)
  const dueItems = await db
    .select()
    .from(upcomingItems)
    .where(
      and(
        isNull(upcomingItems.deletedAt),
        isNull(upcomingItems.doneAt),
        isNotNull(upcomingItems.dueAt),
        eq(upcomingItems.hasTime, true),
        gte(upcomingItems.dueAt, lookbackStart),
        lte(upcomingItems.dueAt, now)
      )
    );

  // 2. Find upcoming timed reminders for optional 10-minute warning
  const pre10Items = pre10Enabled
    ? await db
        .select()
        .from(upcomingItems)
        .where(
          and(
            isNull(upcomingItems.deletedAt),
            isNull(upcomingItems.doneAt),
            isNotNull(upcomingItems.dueAt),
            eq(upcomingItems.hasTime, true),
            gt(upcomingItems.dueAt, new Date(now.getTime() + PRE_MIN_MS)),
            lte(upcomingItems.dueAt, new Date(now.getTime() + PRE_MAX_MS))
          )
        )
    : [];

  const candidates: Array<{ item: (typeof dueItems)[number]; kind: "due" | "pre10" }> = [
    ...dueItems.map((item) => ({ item, kind: "due" as const })),
    ...pre10Items.map((item) => ({ item, kind: "pre10" as const })),
  ];

  let processed = 0;
  let skippedDuplicate = 0;
  let totalDelivered = 0;
  let totalFailed = 0;
  let totalRemoved = 0;

  for (const { item, kind } of candidates) {
    if (!item.dueAt) continue;

    // Atomic dedup claim via UNIQUE(item_uuid, occurrence_at, kind)
    const inserted = await db
      .insert(reminderNotifications)
      .values({
        itemId: item.id,
        itemUuid: item.uuid,
        occurrenceAt: item.dueAt,
        kind,
        sentAt: now,
        deliveredCount: 0,
        failedCount: 0,
        isTest: item.isTest,
      })
      .onConflictDoNothing()
      .returning({ id: reminderNotifications.id });

    if (inserted.length === 0) {
      skippedDuplicate++;
      continue;
    }

    const notifId = inserted[0].id;
    const timeLabel = formatDateTimeInTz(item.dueAt);
    const typeLabel =
      item.type === "meeting"
        ? "Meeting"
        : item.type === "reminder"
        ? "Reminder"
        : "Todo";

    const body =
      kind === "pre10"
        ? `${typeLabel} in under 10 min · ${timeLabel}`
        : `${typeLabel} at ${timeLabel}`;

    const occTs = new Date(item.dueAt).getTime();
    const itemType =
      item.type === "meeting" || item.type === "reminder" || item.type === "todo"
        ? item.type
        : "todo";

    const summary = await sendPushToAllSubscriptions({
      title: kind === "pre10" ? `Soon: ${item.title}` : item.title,
      body,
      tag: `ninaivo-${item.id}-${occTs}-${kind}`,
      url: `/upcoming?expand=${encodeURIComponent(item.uuid)}`,
      itemId: item.id,
      itemUuid: item.uuid,
      itemType,
      kind,
      requireInteraction: itemType === "reminder" || itemType === "meeting",
    });

    await db
      .update(reminderNotifications)
      .set({
        deliveredCount: summary.delivered,
        failedCount: summary.failed,
      })
      .where(eq(reminderNotifications.id, notifId));

    processed++;
    totalDelivered += summary.delivered;
    totalFailed += summary.failed;
    totalRemoved += summary.removed;
  }

  // Record last scheduler run in settings so Diagnostics UI proves whether cron is running
  const runSummary = {
    at: now.toISOString(),
    candidates: candidates.length,
    sent: processed,
    skippedDuplicate,
    delivered: totalDelivered,
    failed: totalFailed,
    removedExpired: totalRemoved,
  };

  try {
    await db
      .insert(settings)
      .values({
        key: "last_scheduler_run",
        uuid: "setting-last-scheduler-run",
        value: runSummary,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: runSummary, updatedAt: now },
      });
  } catch (err) {
    console.warn("[cron] failed to persist last_scheduler_run:", (err as any)?.message);
  }

  console.log(
    `[cron] checkedAt=${now.toISOString()} candidates=${candidates.length} sent=${processed} dup=${skippedDuplicate} delivered=${totalDelivered} failed=${totalFailed} removed=${totalRemoved}`
  );

  return NextResponse.json({
    ok: true,
    checkedAt: now.toISOString(),
    pre10Enabled,
    ...runSummary,
  });
}

export async function POST(req: Request) {
  if (!authorizeCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return runSendReminders();
}

// Vercel Cron invokes GET with Authorization: Bearer <CRON_SECRET>
export async function GET(req: Request) {
  if (!authorizeCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return runSendReminders();
}

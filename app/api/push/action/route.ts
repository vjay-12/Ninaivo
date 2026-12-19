import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { upcomingItems, upcomingCompletions } from "@/db/schema";
import { isUserAuthenticated } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { scheduleExactReminderPush } from "@/lib/qstash";
import {
  computeNextRecurrence,
  computeSnoozedDates,
  getDateStringInTz,
} from "@/lib/date";
import { eq, and, isNull } from "drizzle-orm";

export const dynamic = "force-dynamic";

const ActionSchema = z.object({
  itemId: z.number().int().positive().optional(),
  itemUuid: z.string().min(1).max(128).optional(),
  action: z.enum(["done", "snooze_1h"]),
});

export async function POST(req: Request) {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { success: rateOk } = checkRateLimit("push-action", 30, 60000);
  if (!rateOk) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = ActionSchema.safeParse(body);
  if (!parsed.success || (!parsed.data.itemId && !parsed.data.itemUuid)) {
    return NextResponse.json({ error: "Invalid notification action" }, { status: 400 });
  }

  const { itemId, itemUuid, action } = parsed.data;
  const condition = itemUuid
    ? and(eq(upcomingItems.uuid, itemUuid), isNull(upcomingItems.deletedAt))
    : and(eq(upcomingItems.id, itemId!), isNull(upcomingItems.deletedAt));

  const [item] = await db.select().from(upcomingItems).where(condition).limit(1);
  if (!item) {
    return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
  }

  const now = new Date();

  if (action === "done") {
    if (item.repeat && item.dueAt) {
      const occDate = getDateStringInTz(item.dueAt);
      await db
        .insert(upcomingCompletions)
        .values({
          uuid: crypto.randomUUID(),
          itemId: item.id,
          itemUuid: item.uuid,
          occurrenceDate: occDate,
          completedAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();

      const nextDue = computeNextRecurrence(
        item.dueAt,
        item.repeat as "daily" | "weekly" | "monthly"
      );
      let nextEnd: Date | null = null;
      if (item.endAt) {
        const dur = new Date(item.endAt).getTime() - new Date(item.dueAt).getTime();
        nextEnd = new Date(nextDue.getTime() + dur);
      }

      await db
        .update(upcomingItems)
        .set({
          dueAt: nextDue,
          endAt: nextEnd,
          snoozedUntil: null,
          updatedAt: now,
        })
        .where(eq(upcomingItems.id, item.id));

      return NextResponse.json({
        success: true,
        action: "done",
        repeating: true,
        nextDueAt: nextDue.toISOString(),
      });
    }

    await db
      .update(upcomingItems)
      .set({ doneAt: now, snoozedUntil: null, updatedAt: now })
      .where(eq(upcomingItems.id, item.id));

    return NextResponse.json({ success: true, action: "done", repeating: false });
  }

  // action === "snooze_1h"
  const { newDueAt, newEndAt, hasTime } = computeSnoozedDates(
    item.dueAt,
    item.endAt,
    item.hasTime,
    "1h",
    now
  );

  await db
    .update(upcomingItems)
    .set({
      dueAt: newDueAt,
      endAt: newEndAt,
      hasTime,
      snoozedUntil: now,
      updatedAt: now,
    })
    .where(eq(upcomingItems.id, item.id));

  if (hasTime) {
    scheduleExactReminderPush({
      itemUuid: item.uuid,
      dueAt: newDueAt,
      hasTime,
    }).catch(() => {});
  }

  return NextResponse.json({
    success: true,
    action: "snooze_1h",
    dueAt: newDueAt.toISOString(),
  });
}

import { NextResponse } from "next/server";
import { db } from "@/db";
import { upcomingItems, reminderNotifications } from "@/db/schema";
import { isUserAuthenticated } from "@/lib/auth";
import { formatDateTimeInTz } from "@/lib/date";
import { and, isNull, isNotNull, eq, lte, desc } from "drizzle-orm";

export const dynamic = "force-dynamic";

const SIXTY_MIN_MS = 60 * 60 * 1000;

/**
 * Returns timed reminders that became due while the app was closed and were NOT
 * yet delivered via push (used by the in-app belt-and-braces Missed banner).
 */
export async function GET() {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const sixtyMinAgo = new Date(now.getTime() - SIXTY_MIN_MS);

  const [dueRows, notifRows] = await Promise.all([
    db
      .select({
        id: upcomingItems.id,
        uuid: upcomingItems.uuid,
        title: upcomingItems.title,
        type: upcomingItems.type,
        dueAt: upcomingItems.dueAt,
      })
      .from(upcomingItems)
      .where(
        and(
          isNull(upcomingItems.deletedAt),
          isNull(upcomingItems.doneAt),
          isNotNull(upcomingItems.dueAt),
          eq(upcomingItems.hasTime, true),
          lte(upcomingItems.dueAt, now)
        )
      )
      .orderBy(desc(upcomingItems.dueAt))
      .limit(50),
    db
      .select({
        itemUuid: reminderNotifications.itemUuid,
        occurrenceAt: reminderNotifications.occurrenceAt,
        deliveredCount: reminderNotifications.deliveredCount,
      })
      .from(reminderNotifications)
      .where(eq(reminderNotifications.kind, "due")),
  ]);

  const deliveredSet = new Set(
    notifRows
      .filter((n) => n.deliveredCount > 0)
      .map((n) => `${n.itemUuid}|${new Date(n.occurrenceAt).getTime()}`)
  );

  const missed = dueRows
    .filter((row) => {
      if (!row.dueAt) return false;
      const key = `${row.uuid}|${new Date(row.dueAt).getTime()}`;
      return !deliveredSet.has(key);
    })
    .map((row) => ({
      id: row.id,
      uuid: row.uuid,
      title: row.title,
      type: row.type,
      dueAt: row.dueAt ? new Date(row.dueAt).toISOString() : null,
      dueTimeLabel: row.dueAt ? formatDateTimeInTz(row.dueAt) : "",
      isOlderThan60m: row.dueAt
        ? new Date(row.dueAt).getTime() < sixtyMinAgo.getTime()
        : false,
    }));

  return NextResponse.json({
    checkedAt: now.toISOString(),
    missedCount: missed.length,
    missed,
  });
}

import { NextResponse } from "next/server";
import { db } from "@/db";
import { upcomingItems } from "@/db/schema";
import { isUserAuthenticated } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Schedules a tagged [TEST] reminder due in 60 seconds so the user can close the app
 * and lock the phone to verify end-to-end delivery through the real scheduler.
 */
export async function POST() {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { success: rateOk } = checkRateLimit("push-test-delayed", 5, 60000);
  if (!rateOk) {
    return NextResponse.json(
      { error: "Too many delayed test requests. Please wait a minute." },
      { status: 429 }
    );
  }

  const now = new Date();
  const dueAt = new Date(now.getTime() + 60 * 1000);
  const itemUuid = `test-diag-1m-${crypto.randomUUID()}`;

  const [created] = await db
    .insert(upcomingItems)
    .values({
      uuid: itemUuid,
      title: "[TEST] 1-minute push test",
      type: "reminder",
      dueAt,
      hasTime: true,
      notes: "Scheduled from Settings diagnostics. Safe to delete.",
      isTest: true,
      testRunId: "diag-1min",
      createdAt: now,
      updatedAt: now,
    })
    .returning({
      id: upcomingItems.id,
      uuid: upcomingItems.uuid,
      dueAt: upcomingItems.dueAt,
    });

  return NextResponse.json({
    success: true,
    item: {
      id: created.id,
      uuid: created.uuid,
      dueAt: created.dueAt?.toISOString(),
    },
  });
}

import { NextResponse } from "next/server";
import { db } from "@/db";
import { reminderNotifications } from "@/db/schema";
import { isUserAuthenticated } from "@/lib/auth";
import { gte } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000);
  const rows = await db
    .select({
      itemUuid: reminderNotifications.itemUuid,
      itemId: reminderNotifications.itemId,
      kind: reminderNotifications.kind,
      sentAt: reminderNotifications.sentAt,
    })
    .from(reminderNotifications)
    .where(gte(reminderNotifications.sentAt, fifteenMinAgo));

  return NextResponse.json({ notified: rows });
}

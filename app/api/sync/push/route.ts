import { NextResponse } from "next/server";
import { db } from "@/db";
import {
  items,
  dailyLogs,
  upcomingItems,
  upcomingCompletions,
  foodItems,
  foodLogs,
  settings,
} from "@/db/schema";
import { z } from "zod";
import { isUserAuthenticated } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { scheduleExactReminderPush } from "@/lib/qstash";
import { eq, and, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

const MAX_PUSH_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_OUTBOX_BATCH = 200;
const MAX_DELETES_PER_BATCH = 25;

const OutboxEntrySchema = z.object({
  id: z.number().int(),
  uuid: z.string().min(1).max(128),
  table: z.enum([
    "items",
    "daily_logs",
    "upcoming_items",
    "upcoming_completions",
    "food_items",
    "food_logs",
    "settings",
  ]),
  action: z.enum(["insert", "update", "delete"]),
  record: z.record(z.string(), z.any()),
  timestamp: z.number().finite(),
});

const PushBodySchema = z.object({
  outbox: z.array(OutboxEntrySchema).max(MAX_OUTBOX_BATCH),
});

interface OutboxPushItem {
  id: number;
  uuid: string;
  table: "items" | "daily_logs" | "upcoming_items" | "upcoming_completions" | "food_items" | "food_logs" | "settings";
  action: "insert" | "update" | "delete";
  record: any;
  timestamp: number;
}

export async function POST(req: Request) {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const { success: rateOk } = checkRateLimit(`sync-push-${ip}`, 60, 60000);
  if (!rateOk) {
    return NextResponse.json({ error: "Too many sync push requests" }, { status: 429 });
  }

  const contentLength = Number(req.headers.get("content-length") || 0);
  if (contentLength > MAX_PUSH_BYTES) {
    return NextResponse.json({ error: "Sync payload too large (max 2 MB)" }, { status: 413 });
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return NextResponse.json({ error: "Failed to read request body" }, { status: 400 });
  }
  if (rawText.length > MAX_PUSH_BYTES) {
    return NextResponse.json({ error: "Sync payload too large (max 2 MB)" }, { status: 413 });
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = PushBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid sync push payload" },
      { status: 400 }
    );
  }

  const { outbox } = parsed.data as { outbox: OutboxPushItem[] };

  // Bulk wipe guard: reject suspicious batch deletes (>25 tombstones in a single request)
  const deleteCount = outbox.filter(
    (e) => e.action === "delete" || Boolean(e.record?.deletedAt)
  ).length;
  if (deleteCount > MAX_DELETES_PER_BATCH) {
    return NextResponse.json(
      { error: `Refused bulk delete of ${deleteCount} records (limit ${MAX_DELETES_PER_BATCH} per sync batch).` },
      { status: 400 }
    );
  }

  const processedIds: number[] = [];
  const timedRemindersToSchedule: Array<{ itemUuid: string; dueAt: Date; hasTime: boolean }> = [];
  const now = new Date();

  try {
    await db.transaction(async (tx) => {
      for (const entry of outbox) {
        const { id, uuid, table, action, record } = entry;
        if (!uuid || !table) continue;

        const recordUpdatedAt = record.updatedAt ? new Date(record.updatedAt) : now;
        const isDelete = action === "delete" || !!record.deletedAt;
        const deletedAtVal = isDelete ? (record.deletedAt ? new Date(record.deletedAt) : now) : null;

        if (table === "items") {
          const [existing] = await tx
            .select()
            .from(items)
            .where(eq(items.uuid, uuid))
            .limit(1);

          if (existing) {
            // Last-write-wins
            if (recordUpdatedAt >= existing.updatedAt) {
              await tx
                .update(items)
                .set({
                  name: record.name ?? existing.name,
                  type: record.type ?? existing.type,
                  targetCount: record.targetCount ?? existing.targetCount,
                  reminderTime: record.reminderTime ?? existing.reminderTime,
                  sortOrder: record.sortOrder ?? existing.sortOrder,
                  active: record.active ?? existing.active,
                  updatedAt: recordUpdatedAt,
                  deletedAt: deletedAtVal,
                })
                .where(eq(items.uuid, uuid));
            }
          } else if (!isDelete) {
            await tx.insert(items).values({
              uuid,
              name: record.name,
              type: record.type,
              targetCount: record.targetCount ?? 1,
              reminderTime: record.reminderTime || null,
              sortOrder: record.sortOrder ?? 0,
              active: record.active ?? true,
              createdAt: record.createdAt ? new Date(record.createdAt) : now,
              updatedAt: recordUpdatedAt,
              deletedAt: null,
            });
          }
        } else if (table === "daily_logs") {
          // Resolve item_id if needed
          let resolvedItemId = record.itemId;
          if (!resolvedItemId && record.itemUuid) {
            const [parentItem] = await tx
              .select({ id: items.id })
              .from(items)
              .where(eq(items.uuid, record.itemUuid))
              .limit(1);
            if (parentItem) resolvedItemId = parentItem.id;
          }

          if (resolvedItemId) {
            const [existing] = await tx
              .select()
              .from(dailyLogs)
              .where(eq(dailyLogs.uuid, uuid))
              .limit(1);

            if (existing) {
              if (recordUpdatedAt >= existing.updatedAt) {
                await tx
                  .update(dailyLogs)
                  .set({
                    count: record.count ?? existing.count,
                    done: record.done ?? existing.done,
                    updatedAt: recordUpdatedAt,
                    deletedAt: deletedAtVal,
                  })
                  .where(eq(dailyLogs.uuid, uuid));
              }
            } else if (!isDelete) {
              await tx
                .insert(dailyLogs)
                .values({
                  uuid,
                  itemId: resolvedItemId,
                  itemUuid: record.itemUuid || null,
                  logDate: record.logDate,
                  count: record.count ?? 0,
                  done: record.done ?? false,
                  updatedAt: recordUpdatedAt,
                  deletedAt: null,
                })
                .onConflictDoUpdate({
                  target: [dailyLogs.itemId, dailyLogs.logDate],
                  set: {
                    count: record.count ?? 0,
                    done: record.done ?? false,
                    updatedAt: recordUpdatedAt,
                    deletedAt: null,
                  },
                });
            }
          }
        } else if (table === "upcoming_items") {
          const [existing] = await tx
            .select()
            .from(upcomingItems)
            .where(eq(upcomingItems.uuid, uuid))
            .limit(1);

          const dueAtVal = record.dueAt ? new Date(record.dueAt) : null;
          const endAtVal = record.endAt ? new Date(record.endAt) : null;
          const doneAtVal = record.doneAt ? new Date(record.doneAt) : null;
          const snoozedUntilVal = record.snoozedUntil ? new Date(record.snoozedUntil) : null;

          if (existing) {
            if (recordUpdatedAt >= existing.updatedAt) {
              await tx
                .update(upcomingItems)
                .set({
                  title: record.title ?? existing.title,
                  type: record.type ?? existing.type,
                  dueAt: dueAtVal,
                  endAt: endAtVal,
                  hasTime: record.hasTime ?? existing.hasTime,
                  repeat: record.repeat ?? existing.repeat,
                  notes: record.notes ?? existing.notes,
                  doneAt: doneAtVal,
                  snoozedUntil: snoozedUntilVal,
                  updatedAt: recordUpdatedAt,
                  deletedAt: deletedAtVal,
                })
                .where(eq(upcomingItems.uuid, uuid));
            }
          } else if (!isDelete) {
            await tx.insert(upcomingItems).values({
              uuid,
              title: record.title,
              type: record.type === "work" ? "todo" : (record.type ?? "todo"),
              dueAt: dueAtVal,
              endAt: endAtVal,
              hasTime: record.hasTime ?? true,
              repeat: record.repeat || null,
              notes: record.notes || null,
              doneAt: doneAtVal,
              snoozedUntil: snoozedUntilVal,
              createdAt: record.createdAt ? new Date(record.createdAt) : now,
              updatedAt: recordUpdatedAt,
              deletedAt: null,
            });
          }
          if (!isDelete && !doneAtVal && dueAtVal && (record.hasTime ?? true)) {
            timedRemindersToSchedule.push({
              itemUuid: uuid,
              dueAt: dueAtVal,
              hasTime: true,
            });
          }
        } else if (table === "upcoming_completions") {
          let resolvedItemId = record.itemId;
          if (!resolvedItemId && record.itemUuid) {
            const [parentItem] = await tx
              .select({ id: upcomingItems.id })
              .from(upcomingItems)
              .where(eq(upcomingItems.uuid, record.itemUuid))
              .limit(1);
            if (parentItem) resolvedItemId = parentItem.id;
          }

          if (resolvedItemId) {
            const [existing] = await tx
              .select()
              .from(upcomingCompletions)
              .where(eq(upcomingCompletions.uuid, uuid))
              .limit(1);

            if (existing) {
              if (recordUpdatedAt >= existing.updatedAt) {
                await tx
                  .update(upcomingCompletions)
                  .set({
                    occurrenceDate: record.occurrenceDate ?? existing.occurrenceDate,
                    completedAt: record.completedAt ? new Date(record.completedAt) : existing.completedAt,
                    updatedAt: recordUpdatedAt,
                    deletedAt: deletedAtVal,
                  })
                  .where(eq(upcomingCompletions.uuid, uuid));
              }
            } else if (!isDelete) {
              await tx
                .insert(upcomingCompletions)
                .values({
                  uuid,
                  itemId: resolvedItemId,
                  itemUuid: record.itemUuid || null,
                  occurrenceDate: record.occurrenceDate,
                  completedAt: record.completedAt ? new Date(record.completedAt) : now,
                  updatedAt: recordUpdatedAt,
                  deletedAt: null,
                })
                .onConflictDoUpdate({
                  target: [upcomingCompletions.itemId, upcomingCompletions.occurrenceDate],
                  set: {
                    completedAt: record.completedAt ? new Date(record.completedAt) : now,
                    updatedAt: recordUpdatedAt,
                    deletedAt: null,
                  },
                });
            }
          }
        } else if (table === "food_items") {
          const [existing] = await tx
            .select()
            .from(foodItems)
            .where(eq(foodItems.uuid, uuid))
            .limit(1);

          if (isDelete) {
            if (existing) {
              await tx
                .update(foodItems)
                .set({ deletedAt: deletedAtVal, updatedAt: recordUpdatedAt })
                .where(eq(foodItems.uuid, uuid));
            }
          } else {
            await tx
              .insert(foodItems)
              .values({
                uuid,
                name: record.name || "Untitled",
                category: record.category || "other",
                note: record.note || null,
                createdAt: record.createdAt ? new Date(record.createdAt) : now,
                updatedAt: recordUpdatedAt,
                deletedAt: null,
              })
              .onConflictDoUpdate({
                target: foodItems.uuid,
                set: {
                  name: record.name,
                  category: record.category,
                  note: record.note,
                  updatedAt: recordUpdatedAt,
                  deletedAt: null,
                },
              });
          }
        } else if (table === "food_logs") {
          let resolvedFoodId = record.foodId;
          if (!resolvedFoodId && record.foodUuid) {
            const [matched] = await tx
              .select({ id: foodItems.id })
              .from(foodItems)
              .where(eq(foodItems.uuid, record.foodUuid))
              .limit(1);
            if (matched) resolvedFoodId = matched.id;
          }

          if (isDelete) {
            await tx
              .update(foodLogs)
              .set({ deletedAt: deletedAtVal, updatedAt: recordUpdatedAt })
              .where(eq(foodLogs.uuid, uuid));
          } else {
            await tx
              .insert(foodLogs)
              .values({
                uuid,
                foodId: resolvedFoodId || null,
                foodUuid: record.foodUuid || null,
                logDate: record.logDate,
                count: Math.max(1, record.count || 1),
                createdAt: record.createdAt ? new Date(record.createdAt) : now,
                updatedAt: recordUpdatedAt,
                deletedAt: null,
              })
              .onConflictDoUpdate({
                target: foodLogs.uuid,
                set: {
                  foodId: resolvedFoodId || null,
                  count: Math.max(1, record.count || 1),
                  updatedAt: recordUpdatedAt,
                  deletedAt: null,
                },
              });
          }
        } else if (table === "settings") {
          const key = String(record.key || "");
          const keyLower = key.toLowerCase();
          // Never allow overwriting auth/PIN/secret settings via sync push
          if (
            key &&
            !keyLower.includes("pin") &&
            !keyLower.includes("secret") &&
            !keyLower.includes("hash") &&
            !keyLower.includes("token") &&
            !keyLower.includes("password") &&
            !keyLower.includes("auth")
          ) {
            await tx
              .insert(settings)
              .values({
                key,
                uuid,
                value: record.value,
                updatedAt: recordUpdatedAt,
                deletedAt: deletedAtVal,
              })
              .onConflictDoUpdate({
                target: settings.key,
                set: {
                  value: record.value,
                  updatedAt: recordUpdatedAt,
                  deletedAt: deletedAtVal,
                },
              });
          }
        }

        processedIds.push(id);
      }
    });

    // Schedule optional exact-time delayed pushes AFTER transaction commit
    for (const r of timedRemindersToSchedule) {
      scheduleExactReminderPush(r).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      processedIds,
      serverCursor: now.toISOString(),
    });
  } catch (err: any) {
    console.error("[Sync Push Error]:", err?.message || err);
    return NextResponse.json(
      { error: `Sync push failed: ${err?.message || "Internal database error"}` },
      { status: 500 }
    );
  }
}

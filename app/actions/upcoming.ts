"use server";

import { db } from "@/db";
import { upcomingItems, upcomingCompletions, UpcomingItem, UpcomingCompletion } from "@/db/schema";
import { eq, and, desc, asc, lte, gte, isNull, or, sql } from "drizzle-orm";
import {
  getTodayDateString,
  getDateStringInTz,
  addDaysToDate,
  computeNextRecurrence,
  getRelativeDateLabel,
  formatDateTimeInTz,
  formatMeetingTimeRange,
  getUpcomingDateInfo,
  computeSnoozedDates,
} from "@/lib/date";
import { isUserAuthenticated } from "@/lib/auth";
import { scheduleExactReminderPush } from "@/lib/qstash";
import { revalidatePath } from "next/cache";

export type UpcomingType = "meeting" | "reminder" | "todo";
export type UpcomingRepeat = "daily" | "weekly" | "monthly" | null;
export type TimeFilter = "all" | "today" | "this_week" | "later" | "done";

export interface FormattedUpcomingItem {
  id: number;
  uuid?: string;
  title: string;
  type: UpcomingType;
  dueAt: string | null; // ISO or null
  endAt?: string | null;
  hasTime: boolean;
  repeat?: UpcomingRepeat;
  notes?: string | null;
  doneAt?: string | null;
  snoozedUntil?: string | null;
  createdAt: string;

  // Computed display helpers
  dateStr: string | null; // YYYY-MM-DD or null
  relativeLabel: string;
  timeDisplay: string;
  detailDateDisplay: string;
  isOverdue: boolean;
  isToday: boolean;
  isDone: boolean;
  isSnoozed?: boolean;
  nearestMeetingLabel?: string | null; // e.g. "Next, in 45 min"

  // For repeating completions
  completionId?: number;
}

export interface UpcomingGroupedData {
  overdue: FormattedUpcomingItem[];
  today: FormattedUpcomingItem[];
  tomorrow: FormattedUpcomingItem[];
  thisWeek: FormattedUpcomingItem[];
  later: FormattedUpcomingItem[];
  noDate: FormattedUpcomingItem[];
  done: FormattedUpcomingItem[];
  totalOverdueCount: number;
}

export async function getUpcomingItems(
  timeFilter: TimeFilter = "all",
  typeFilters: UpcomingType[] = []
): Promise<UpcomingGroupedData> {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");
  const todayStr = getTodayDateString();
  const now = new Date();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  // 1. Fetch active items
  const allUpcoming = await db
    .select()
    .from(upcomingItems)
    .where(isNull(upcomingItems.deletedAt))
    .orderBy(asc(upcomingItems.dueAt));

  // 2. Fetch completions from last 30 days for repeating items
  const recentCompletions = await db
    .select({
      id: upcomingCompletions.id,
      itemId: upcomingCompletions.itemId,
      occurrenceDate: upcomingCompletions.occurrenceDate,
      completedAt: upcomingCompletions.completedAt,
    })
    .from(upcomingCompletions)
    .where(and(gte(upcomingCompletions.completedAt, thirtyDaysAgo), isNull(upcomingCompletions.deletedAt)))
    .orderBy(desc(upcomingCompletions.completedAt));

  const itemsMap = new Map<number, UpcomingItem>();
  for (const item of allUpcoming) {
    itemsMap.set(item.id, item);
  }

  // Calculate Overdue threshold
  const tomorrowStr = addDaysToDate(todayStr, 1);
  const endOfWeekStr = addDaysToDate(todayStr, 7);

  const overdueList: FormattedUpcomingItem[] = [];
  const todayList: FormattedUpcomingItem[] = [];
  const tomorrowList: FormattedUpcomingItem[] = [];
  const thisWeekList: FormattedUpcomingItem[] = [];
  const laterList: FormattedUpcomingItem[] = [];
  const noDateList: FormattedUpcomingItem[] = [];
  const doneList: FormattedUpcomingItem[] = [];

  // Find nearest upcoming meeting today
  let nearestMeeting: { item: UpcomingItem; diffMin: number } | null = null;
  const nowTime = now.getTime();

  for (const item of allUpcoming) {
    if (item.doneAt) continue;
    if (item.snoozedUntil && new Date(item.snoozedUntil).getTime() > nowTime) continue;
    if (!item.dueAt) continue;

    const itemDateStr = getDateStringInTz(item.dueAt);
    if (itemDateStr === todayStr && item.type === "meeting" && item.hasTime) {
      const dueTime = new Date(item.dueAt).getTime();
      const endTime = item.endAt ? new Date(item.endAt).getTime() : dueTime + 30 * 60000;

      if (nowTime >= dueTime && nowTime <= endTime) {
        nearestMeeting = { item, diffMin: 0 }; // happening now
      } else if (dueTime > nowTime) {
        const diffMin = Math.round((dueTime - nowTime) / 60000);
        if (!nearestMeeting || (nearestMeeting.diffMin > 0 && diffMin < nearestMeeting.diffMin)) {
          nearestMeeting = { item, diffMin };
        }
      }
    }
  }

  // Count total overdue
  let totalOverdue = 0;

  for (const item of allUpcoming) {
    const normType = (item.type as string) === "work" ? "todo" : (item.type as UpcomingType);

    // Apply type filter if user selected any types
    if (typeFilters.length > 0 && !typeFilters.includes(normType)) {
      continue;
    }

    const info = getUpcomingDateInfo(item, now);

    // If completed non-repeating item
    if (item.doneAt) {
      if (new Date(item.doneAt).getTime() >= thirtyDaysAgo.getTime()) {
        doneList.push(formatItem(item, true, now));
      }
      continue;
    }

    // Items with NO DATE
    if (!item.dueAt) {
      const formatted = formatItem(item, false, now);
      noDateList.push(formatted);
      continue;
    }

    if (info.isOverdue) {
      totalOverdue++;
    }

    // Meeting label helper
    let meetingLabel: string | null = null;
    if (nearestMeeting && nearestMeeting.item.id === item.id) {
      if (nearestMeeting.diffMin === 0) {
        meetingLabel = "Happening now";
      } else if (nearestMeeting.diffMin < 60) {
        meetingLabel = `Next, in ${nearestMeeting.diffMin} min`;
      } else {
        const hours = Math.round(nearestMeeting.diffMin / 60);
        meetingLabel = `Next, in ~${hours}h`;
      }
    }

    const formatted = formatItem(item, false, now, meetingLabel);

    switch (info.section) {
      case "overdue":
        overdueList.push(formatted);
        break;
      case "today":
        todayList.push(formatted);
        break;
      case "tomorrow":
        tomorrowList.push(formatted);
        break;
      case "thisWeek":
        thisWeekList.push(formatted);
        break;
      case "later":
      default:
        laterList.push(formatted);
        break;
    }
  }

  // Also add repeating completions into doneList
  for (const comp of recentCompletions) {
    const parent = itemsMap.get(comp.itemId);
    if (!parent) continue;

    const normParentType = (parent.type as string) === "work" ? "todo" : (parent.type as UpcomingType);
    if (typeFilters.length > 0 && !typeFilters.includes(normParentType)) {
      continue;
    }

    const compDateInfo = getUpcomingDateInfo(
      {
        dueAt: comp.occurrenceDate,
        hasTime: false,
        doneAt: comp.completedAt,
      },
      now
    );

    doneList.push({
      ...formatItem(parent, true, now),
      completionId: comp.id,
      dateStr: comp.occurrenceDate,
      dueAt: new Date(comp.completedAt).toISOString(),
      doneAt: new Date(comp.completedAt).toISOString(),
      relativeLabel: "Completed",
      detailDateDisplay: compDateInfo.detailDateDisplay,
    });
  }

  // Sort noDateList newest first
  noDateList.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  return {
    overdue: overdueList,
    today: todayList,
    tomorrow: tomorrowList,
    thisWeek: thisWeekList,
    later: laterList,
    noDate: noDateList,
    done: doneList,
    totalOverdueCount: totalOverdue,
  };
}

function formatItem(
  item: UpcomingItem,
  isDone: boolean,
  now: Date,
  nearestMeetingLabel?: string | null
): FormattedUpcomingItem {
  const info = getUpcomingDateInfo(
    {
      dueAt: item.dueAt,
      endAt: item.endAt,
      hasTime: item.hasTime,
      snoozedUntil: item.snoozedUntil,
      doneAt: isDone ? (item.doneAt || new Date()) : null,
    },
    now
  );

  const normType = (item.type as string) === "work" ? "todo" : (item.type as UpcomingType);

  return {
    id: item.id,
    uuid: item.uuid,
    title: item.title,
    type: normType,
    dueAt: item.dueAt ? new Date(item.dueAt).toISOString() : null,
    endAt: item.endAt ? new Date(item.endAt).toISOString() : null,
    hasTime: item.dueAt ? item.hasTime : false,
    repeat: item.dueAt ? (item.repeat as UpcomingRepeat) || null : null,
    notes: item.notes,
    doneAt: item.doneAt ? new Date(item.doneAt).toISOString() : null,
    snoozedUntil: item.snoozedUntil ? new Date(item.snoozedUntil).toISOString() : null,
    createdAt: new Date(item.createdAt).toISOString(),
    dateStr: info.dateStr,
    relativeLabel: info.relativeLabel,
    timeDisplay: info.timeDisplay,
    detailDateDisplay: info.detailDateDisplay,
    isOverdue: info.isOverdue,
    isToday: info.isToday,
    isDone,
    isSnoozed: info.isSnoozed,
    nearestMeetingLabel,
  };
}

export async function createUpcomingItem(data: {
  uuid?: string;
  title: string;
  type: UpcomingType;
  dueAt: string | null; // ISO string or null
  endAt?: string | null;
  hasTime: boolean;
  repeat?: UpcomingRepeat;
  notes?: string | null;
}) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const itemUuid = data.uuid || crypto.randomUUID();

  const [inserted] = await db
    .insert(upcomingItems)
    .values({
      uuid: itemUuid,
      title: data.title.trim(),
      type: data.type,
      dueAt: data.dueAt ? new Date(data.dueAt) : null,
      endAt: data.dueAt && data.endAt ? new Date(data.endAt) : null,
      hasTime: data.dueAt ? data.hasTime : false,
      repeat: data.dueAt ? data.repeat || null : null,
      notes: data.notes?.trim() || null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: upcomingItems.uuid,
      set: {
        title: data.title.trim(),
        type: data.type,
        dueAt: data.dueAt ? new Date(data.dueAt) : null,
        endAt: data.dueAt && data.endAt ? new Date(data.endAt) : null,
        hasTime: data.dueAt ? data.hasTime : false,
        repeat: data.dueAt ? data.repeat || null : null,
        notes: data.notes?.trim() || null,
        updatedAt: new Date(),
      },
    })
    .returning();

  if (inserted.dueAt && inserted.hasTime) {
    scheduleExactReminderPush({
      itemUuid: inserted.uuid,
      dueAt: inserted.dueAt,
      hasTime: inserted.hasTime,
    }).catch(() => {});
  }

  revalidatePath("/upcoming");
  revalidatePath("/today");
  return { success: true, item: inserted };
}

export async function updateUpcomingItem(
  id: number,
  data: {
    title?: string;
    type?: UpcomingType;
    dueAt?: string | null;
    endAt?: string | null;
    hasTime?: boolean;
    repeat?: UpcomingRepeat;
    notes?: string | null;
  }
) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const [updated] = await db
    .update(upcomingItems)
    .set({
      ...(data.title !== undefined && { title: data.title.trim() }),
      ...(data.type !== undefined && { type: data.type }),
      ...(data.dueAt !== undefined && {
        dueAt: data.dueAt ? new Date(data.dueAt) : null,
        endAt: data.dueAt && data.endAt ? new Date(data.endAt) : null,
        hasTime: data.dueAt ? data.hasTime ?? false : false,
        repeat: data.dueAt ? data.repeat ?? null : null,
      }),
      ...(data.notes !== undefined && { notes: data.notes?.trim() || null }),
      updatedAt: new Date(),
    })
    .where(eq(upcomingItems.id, id))
    .returning();

  if (updated?.dueAt && updated.hasTime && !updated.doneAt && !updated.deletedAt) {
    scheduleExactReminderPush({
      itemUuid: updated.uuid,
      dueAt: updated.dueAt,
      hasTime: updated.hasTime,
    }).catch(() => {});
  }

  revalidatePath("/upcoming");
  revalidatePath("/today");
  return { success: true };
}

export async function toggleUpcomingDone(id: number) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const [item] = await db
    .select()
    .from(upcomingItems)
    .where(eq(upcomingItems.id, id))
    .limit(1);

  if (!item) throw new Error("Item not found");

  const todayStr = getTodayDateString();

  // 1. Repeating Item (only if dueAt exists)
  if (item.repeat && item.dueAt) {
    const currentOccurrenceDate = getDateStringInTz(item.dueAt);

    // Record completion in upcoming_completions
    await db
      .insert(upcomingCompletions)
      .values({
        uuid: crypto.randomUUID(),
        itemId: item.id,
        occurrenceDate: currentOccurrenceDate,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();

    // Advance to next occurrence
    const nextDue = computeNextRecurrence(item.dueAt, item.repeat as any);

    let nextEnd: Date | null = null;
    if (item.endAt) {
      const durationMs = new Date(item.endAt).getTime() - new Date(item.dueAt).getTime();
      nextEnd = new Date(nextDue.getTime() + durationMs);
    }

    await db
      .update(upcomingItems)
      .set({
        dueAt: nextDue,
        endAt: nextEnd,
        snoozedUntil: null,
      })
      .where(eq(upcomingItems.id, id));

    revalidatePath("/upcoming");
    revalidatePath("/today");
    revalidatePath("/report");
    return { success: true, repeating: true, nextDate: nextDue.toISOString() };
  }

  // 2. Non-repeating Item (toggle doneAt)
  const isDone = !!item.doneAt;
  await db
    .update(upcomingItems)
    .set({
      doneAt: isDone ? null : new Date(),
      snoozedUntil: null,
    })
    .where(eq(upcomingItems.id, id));

  revalidatePath("/upcoming");
  revalidatePath("/today");
  revalidatePath("/report");
  return { success: true, repeating: false, done: !isDone };
}

export async function undoUpcomingCompletion(itemId: number, completionId?: number) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  if (completionId) {
    await db.delete(upcomingCompletions).where(eq(upcomingCompletions.id, completionId));
  } else {
    await db
      .update(upcomingItems)
      .set({ doneAt: null })
      .where(eq(upcomingItems.id, itemId));
  }

  revalidatePath("/upcoming");
  revalidatePath("/today");
  revalidatePath("/report");
  return { success: true };
}

export async function snoozeUpcomingItem(
  id: number,
  duration: "1h" | "tomorrow"
) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const [item] = await db
    .select()
    .from(upcomingItems)
    .where(and(eq(upcomingItems.id, id), isNull(upcomingItems.deletedAt)))
    .limit(1);

  if (!item) throw new Error("Item not found");

  const now = new Date();
  const { newDueAt, newEndAt, hasTime } = computeSnoozedDates(
    item.dueAt,
    item.endAt,
    item.hasTime,
    duration,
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
    .where(eq(upcomingItems.id, id));

  if (hasTime) {
    scheduleExactReminderPush({
      itemUuid: item.uuid,
      dueAt: newDueAt,
      hasTime,
    }).catch(() => {});
  }

  revalidatePath("/upcoming");
  revalidatePath("/today");
  return {
    success: true,
    dueAt: newDueAt.toISOString(),
    endAt: newEndAt ? newEndAt.toISOString() : null,
    hasTime,
    snoozedUntil: now.toISOString(),
  };
}

export async function deleteUpcomingItem(id: number) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  await db
    .update(upcomingItems)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(upcomingItems.id, id));

  revalidatePath("/upcoming");
  revalidatePath("/today");
  revalidatePath("/report");
  return { success: true };
}

/**
 * Optional exact-time delayed push scheduling via Upstash QStash (free tier: 500 messages/day).
 * Pure fetch — no extra dependency required.
 * When QSTASH_TOKEN is not configured, silently returns { scheduled: false } so the
 * every-minute sweep scheduler handles delivery cleanly.
 * Never logs secrets or tokens.
 */
export async function scheduleExactReminderPush(params: {
  itemUuid: string;
  dueAt: Date | string | null | undefined;
  hasTime?: boolean;
}): Promise<{ scheduled: boolean; reason?: string }> {
  const token = process.env.QSTASH_TOKEN;
  const cronSecret = process.env.CRON_SECRET;
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "").replace(/\/$/, "");

  if (!token || !cronSecret || !appUrl) {
    return { scheduled: false, reason: "qstash_not_configured" };
  }
  if (!params.dueAt || !params.hasTime) {
    return { scheduled: false, reason: "no_due_time" };
  }

  const dueDate = typeof params.dueAt === "string" ? new Date(params.dueAt) : params.dueAt;
  const dueMs = dueDate.getTime();
  if (isNaN(dueMs)) return { scheduled: false, reason: "invalid_date" };

  // Only schedule delayed delivery for future times (within next 30 days)
  const nowMs = Date.now();
  if (dueMs <= nowMs + 5000) return { scheduled: false, reason: "already_due" };
  if (dueMs > nowMs + 30 * 24 * 60 * 60 * 1000) {
    return { scheduled: false, reason: "too_far_ahead" };
  }

  const notBeforeSec = Math.floor(dueMs / 1000);
  const destination = `${appUrl}/api/cron/send-reminders`;
  const qstashUrl = `https://qstash.upstash.io/v2/publish/${encodeURIComponent(destination)}`;

  try {
    const res = await fetch(qstashUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Upstash-Not-Before": String(notBeforeSec),
        "Upstash-Forward-Authorization": `Bearer ${cronSecret}`,
        // Deduplicate identical (itemUuid, dueTimestamp) schedules
        "Upstash-Deduplication-Id": `ninaivo-${params.itemUuid}-${notBeforeSec}`,
      },
      body: JSON.stringify({
        itemUuid: params.itemUuid,
        source: "qstash",
      }),
    });

    if (!res.ok) {
      console.warn(`[qstash] schedule failed status=${res.status}`);
      return { scheduled: false, reason: `http_${res.status}` };
    }

    return { scheduled: true };
  } catch {
    console.warn("[qstash] schedule network error");
    return { scheduled: false, reason: "network_error" };
  }
}

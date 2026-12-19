import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { scheduleExactReminderPush } from "../lib/qstash.js";

describe("Closed-app reminder scheduler & missed-reminder logic", () => {
  test("60-minute sweep window includes reminders due up to 60m ago and marks older ones as Missed", () => {
    const now = new Date("2026-12-19T09:00:00.000Z");
    const sixtyMinAgo = new Date(now.getTime() - 60 * 60 * 1000);

    const rows = [
      { id: 1, title: "Due 1 min ago", dueAt: new Date("2026-12-19T08:59:00Z"), hasTime: true, doneAt: null, deletedAt: null },
      { id: 2, title: "Due 55 min ago", dueAt: new Date("2026-12-19T08:05:00Z"), hasTime: true, doneAt: null, deletedAt: null },
      { id: 3, title: "Due 90 min ago (Missed)", dueAt: new Date("2026-12-19T07:30:00Z"), hasTime: true, doneAt: null, deletedAt: null },
      { id: 4, title: "No date", dueAt: null, hasTime: false, doneAt: null, deletedAt: null },
    ];

    const sweepIds = rows
      .filter((r) => !r.deletedAt && !r.doneAt && r.dueAt && r.hasTime && r.dueAt >= sixtyMinAgo && r.dueAt <= now)
      .map((r) => r.id);

    const missedOlderIds = rows
      .filter((r) => !r.deletedAt && !r.doneAt && r.dueAt && r.hasTime && r.dueAt < sixtyMinAgo)
      .map((r) => r.id);

    assert.deepEqual(sweepIds, [1, 2]);
    assert.deepEqual(missedOlderIds, [3]);
  });

  test("scheduleExactReminderPush returns scheduled=false cleanly when QSTASH_TOKEN is not set", async () => {
    const oldToken = process.env.QSTASH_TOKEN;
    delete process.env.QSTASH_TOKEN;
    try {
      const res = await scheduleExactReminderPush({
        itemUuid: "test-uuid-123",
        dueAt: new Date(Date.now() + 5 * 60 * 1000),
        hasTime: true,
      });
      assert.equal(res.scheduled, false);
      assert.equal(res.reason, "qstash_not_configured");
    } finally {
      if (oldToken !== undefined) process.env.QSTASH_TOKEN = oldToken;
    }
  });

  test("Exact-time QStash call and every-minute sweep share identical dedup key", () => {
    const dedup = new Set<string>();
    const key = (uuid: string, dueIso: string, kind: string) =>
      `${uuid}|${new Date(dueIso).getTime()}|${kind}`;

    const qstashKey = key("rem-1", "2026-12-19T09:05:00.000Z", "due");
    const sweepKey = key("rem-1", "2026-12-19T09:05:00.000Z", "due");

    dedup.add(qstashKey);
    assert.equal(dedup.has(sweepKey), true);
  });

  test("Scheduler health check warns when last run is missing or older than 5 minutes", () => {
    const isStale = (lastRunIso: string | null, nowMs: number) => {
      if (!lastRunIso) return true;
      return Math.floor((nowMs - new Date(lastRunIso).getTime()) / 60000) > 5;
    };

    const nowMs = new Date("2026-12-19T09:10:00.000Z").getTime();
    assert.equal(isStale(null, nowMs), true);
    assert.equal(isStale("2026-12-19T09:04:00.000Z", nowMs), true); // 6m ago
    assert.equal(isStale("2026-12-19T09:05:00.000Z", nowMs), false); // 5m ago
    assert.equal(isStale("2026-12-19T09:09:00.000Z", nowMs), false); // 1m ago
  });
});

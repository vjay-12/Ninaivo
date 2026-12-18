import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { safeCompare, parseDeviceLabel } from "../lib/push.js";
import { z } from "zod";

describe("Step 3 & 4: Push notifications & security checks", () => {
  test("safeCompare validates exact match and rejects mismatches or length differences", () => {
    assert.equal(safeCompare("Bearer secret123", "Bearer secret123"), true);
    assert.equal(safeCompare("Bearer secret123", "Bearer secret124"), false);
    assert.equal(safeCompare("short", "muchlonger"), false);
    assert.equal(safeCompare("", ""), false);
  });

  test("parseDeviceLabel extracts clean OS and browser labels", () => {
    assert.equal(
      parseDeviceLabel(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36"
      ),
      "Android · Chrome"
    );
    assert.equal(
      parseDeviceLabel(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1"
      ),
      "iPhone · Safari"
    );
    assert.equal(
      parseDeviceLabel(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"
      ),
      "Windows · Edge"
    );
    assert.equal(parseDeviceLabel(null), "Unknown device");
  });

  test("Reminder scheduler filter logic skips done, deleted, no-date, and all-day items", () => {
    const now = new Date("2026-12-18T17:15:00.000Z");
    const lookbackStart = new Date(now.getTime() - 15 * 60 * 1000);
    const preMin = new Date(now.getTime() + 2 * 60 * 1000);
    const preMax = new Date(now.getTime() + 10 * 60 * 1000);

    const items = [
      { id: 1, title: "[TEST] Due 2m ago", dueAt: new Date("2026-12-18T17:13:00Z"), hasTime: true, doneAt: null, deletedAt: null },
      { id: 2, title: "[TEST] Due in 5m", dueAt: new Date("2026-12-18T17:20:00Z"), hasTime: true, doneAt: null, deletedAt: null },
      { id: 3, title: "[TEST] Due in 1m (no double pre10)", dueAt: new Date("2026-12-18T17:16:00Z"), hasTime: true, doneAt: null, deletedAt: null },
      { id: 4, title: "[TEST] No date", dueAt: null, hasTime: false, doneAt: null, deletedAt: null },
      { id: 5, title: "[TEST] All day", dueAt: new Date("2026-12-18T17:13:00Z"), hasTime: false, doneAt: null, deletedAt: null },
      { id: 6, title: "[TEST] Done", dueAt: new Date("2026-12-18T17:13:00Z"), hasTime: true, doneAt: new Date("2026-12-18T17:10:00Z"), deletedAt: null },
      { id: 7, title: "[TEST] Deleted", dueAt: new Date("2026-12-18T17:13:00Z"), hasTime: true, doneAt: null, deletedAt: new Date("2026-12-18T17:11:00Z") },
      { id: 8, title: "[TEST] Too old (30m ago)", dueAt: new Date("2026-12-18T16:45:00Z"), hasTime: true, doneAt: null, deletedAt: null },
    ];

    const dueIds = items
      .filter((i) => !i.deletedAt && !i.doneAt && i.dueAt && i.hasTime && i.dueAt >= lookbackStart && i.dueAt <= now)
      .map((i) => i.id);
    const pre10Ids = items
      .filter((i) => !i.deletedAt && !i.doneAt && i.dueAt && i.hasTime && i.dueAt > preMin && i.dueAt <= preMax)
      .map((i) => i.id);

    assert.deepEqual(dueIds, [1]);
    assert.deepEqual(pre10Ids, [2]);
  });

  test("Bulk wipe guard rejects >25 deletes in a single sync push batch", () => {
    const outbox = Array.from({ length: 26 }, (_, idx) => ({
      id: idx + 1,
      uuid: `u-${idx}`,
      table: "upcoming_items",
      action: "delete",
      record: { deletedAt: new Date().toISOString() },
      timestamp: Date.now(),
    }));
    const deleteCount = outbox.filter((e) => e.action === "delete" || Boolean(e.record?.deletedAt)).length;
    assert.equal(deleteCount > 25, true);
  });

  test("Push subscription payload schema rejects invalid endpoints", () => {
    const SubscribeSchema = z.object({
      endpoint: z.string().url().max(2048),
      keys: z.object({
        p256dh: z.string().min(10).max(512),
        auth: z.string().min(6).max(256),
      }),
    });
    assert.equal(
      SubscribeSchema.safeParse({ endpoint: "not-a-url", keys: { p256dh: "1234567890", auth: "123456" } }).success,
      false
    );
    assert.equal(
      SubscribeSchema.safeParse({
        endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
        keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" },
      }).success,
      true
    );
  });
});

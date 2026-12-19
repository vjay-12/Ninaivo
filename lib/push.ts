import crypto from "crypto";
import * as webpush from "web-push";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { eq, sql } from "drizzle-orm";

export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  itemId?: number;
  itemUuid?: string;
  itemType?: "meeting" | "reminder" | "todo";
  kind?: "due" | "pre10" | "test";
  icon?: string;
  badge?: string;
  requireInteraction?: boolean;
}

export interface SendPushDeviceResult {
  uuid: string;
  deviceLabel: string;
  statusCode: number | null;
  outcome: "delivered" | "removed_expired" | "failed";
  hint?: string;
}

export interface SendPushSummary {
  total: number;
  delivered: number;
  failed: number;
  removed: number;
  results: SendPushDeviceResult[];
  errors: string[];
}

export function isVapidConfigured(): boolean {
  return Boolean(
    process.env.VAPID_PUBLIC_KEY &&
      process.env.VAPID_PRIVATE_KEY &&
      process.env.VAPID_SUBJECT
  );
}

export function getVapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY || null;
}

export function explainPushStatus(statusCode: number | null): string {
  if (statusCode === 201 || statusCode === 200) return "Accepted by push service";
  if (statusCode === 400 || statusCode === 401 || statusCode === 403) {
    return "VAPID key or subject mismatch — check Vercel env vars";
  }
  if (statusCode === 404 || statusCode === 410) {
    return "Expired or revoked subscription — removed automatically";
  }
  if (statusCode === 413) return "Payload too large";
  if (statusCode === 429) return "Push service rate limit hit";
  return statusCode ? `HTTP ${statusCode}` : "Network or delivery error";
}

function configureVapid() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@ninaivo.app";
  if (!publicKey || !privateKey) {
    throw new Error("VAPID keys are not configured on the server");
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
}

/**
 * Constant-time string comparison for secrets (prevents timing attacks).
 */
export function safeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Produces a concise human-readable device label from a User-Agent string.
 */
export function parseDeviceLabel(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const lower = ua.toLowerCase();

  let os = "Device";
  if (lower.includes("android")) os = "Android";
  else if (lower.includes("iphone")) os = "iPhone";
  else if (lower.includes("ipad")) os = "iPad";
  else if (lower.includes("windows")) os = "Windows";
  else if (lower.includes("mac os") || lower.includes("macintosh")) os = "Mac";
  else if (lower.includes("linux")) os = "Linux";

  let browser = "Browser";
  if (lower.includes("edg/")) browser = "Edge";
  else if (lower.includes("chrome/") && !lower.includes("edg/")) browser = "Chrome";
  else if (lower.includes("firefox/")) browser = "Firefox";
  else if (lower.includes("safari/") && !lower.includes("chrome/")) browser = "Safari";

  return `${os} · ${browser}`;
}

/**
 * Extracts only the endpoint hostname for safe masked display (never logs/exposes full endpoint URL).
 */
export function maskEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "unknown";
  }
}

/**
 * Sends a Web Push notification to all active subscriptions.
 * Records HTTP status codes and automatically removes dead (404/410) subscriptions.
 * Never logs subscription keys, VAPID private key, or full endpoint URLs.
 */
export async function sendPushToAllSubscriptions(
  payload: PushPayload
): Promise<SendPushSummary> {
  if (!isVapidConfigured()) {
    return {
      total: 0,
      delivered: 0,
      failed: 0,
      removed: 0,
      results: [],
      errors: ["VAPID keys not configured"],
    };
  }

  configureVapid();

  const subs = await db.select().from(pushSubscriptions);
  const summary: SendPushSummary = {
    total: subs.length,
    delivered: 0,
    failed: 0,
    removed: 0,
    results: [],
    errors: [],
  };

  if (subs.length === 0) return summary;

  const requireInteraction =
    payload.requireInteraction ??
    (payload.itemType === "reminder" || payload.itemType === "meeting");

  const jsonPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    tag: payload.tag,
    url: payload.url,
    itemId: payload.itemId,
    itemUuid: payload.itemUuid,
    itemType: payload.itemType,
    kind: payload.kind || "due",
    requireInteraction,
    icon: payload.icon || "/icons/icon-192.png",
    badge: payload.badge || "/icons/badge-96.png",
  });

  await Promise.all(
    subs.map(async (sub) => {
      const attemptAt = new Date();
      try {
        const res = await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          jsonPayload,
          {
            TTL: 60 * 60, // 1 hour TTL so sleeping devices still receive it
            urgency: "high",
          }
        );

        const code = typeof res?.statusCode === "number" ? res.statusCode : 201;
        summary.delivered++;
        summary.results.push({
          uuid: sub.uuid,
          deviceLabel: sub.deviceLabel || "Unknown device",
          statusCode: code,
          outcome: "delivered",
          hint: explainPushStatus(code),
        });

        await db
          .update(pushSubscriptions)
          .set({
            lastSuccessAt: attemptAt,
            lastAttemptAt: attemptAt,
            lastStatusCode: code,
            failureCount: 0,
          })
          .where(eq(pushSubscriptions.id, sub.id));

        console.log(`[push] delivered device=${sub.uuid.slice(0, 8)} status=${code}`);
      } catch (err: any) {
        const statusCode: number | null =
          typeof err?.statusCode === "number" ? err.statusCode : null;
        const hint = explainPushStatus(statusCode);
        summary.failed++;

        console.warn(
          `[push] failed device=${sub.uuid.slice(0, 8)} status=${statusCode ?? "ERR"} hint=${hint}`
        );

        if (statusCode === 404 || statusCode === 410) {
          // Dead subscription — safe to remove from push_subscriptions
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
          summary.removed++;
          summary.results.push({
            uuid: sub.uuid,
            deviceLabel: sub.deviceLabel || "Unknown device",
            statusCode,
            outcome: "removed_expired",
            hint,
          });
        } else {
          await db
            .update(pushSubscriptions)
            .set({
              lastAttemptAt: attemptAt,
              lastStatusCode: statusCode,
              failureCount: sql`${pushSubscriptions.failureCount} + 1`,
            })
            .where(eq(pushSubscriptions.id, sub.id));
          summary.results.push({
            uuid: sub.uuid,
            deviceLabel: sub.deviceLabel || "Unknown device",
            statusCode,
            outcome: "failed",
            hint,
          });
          summary.errors.push(`${hint} (${statusCode ?? "ERR"})`);
        }
      }
    })
  );

  return summary;
}

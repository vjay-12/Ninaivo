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
  kind?: "due" | "pre10" | "test";
  icon?: string;
  badge?: string;
}

export interface SendPushSummary {
  total: number;
  delivered: number;
  failed: number;
  removed: number;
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
 * Sends a Web Push notification to all active subscriptions.
 * Automatically removes subscriptions that return 404 or 410 (expired/unsubscribed).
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
    errors: [],
  };

  if (subs.length === 0) return summary;

  const jsonPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    tag: payload.tag,
    url: payload.url,
    itemId: payload.itemId,
    itemUuid: payload.itemUuid,
    kind: payload.kind || "due",
    icon: payload.icon || "/icons/icon-192.png",
    badge: payload.badge || "/icons/badge-96.png",
  });

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          jsonPayload,
          {
            TTL: 60 * 60, // 1 hour TTL so sleeping devices still receive it when waking
            urgency: "high",
          }
        );

        summary.delivered++;
        await db
          .update(pushSubscriptions)
          .set({ lastSuccessAt: new Date(), failureCount: 0 })
          .where(eq(pushSubscriptions.id, sub.id));
      } catch (err: any) {
        const statusCode = err?.statusCode;
        summary.failed++;

        if (statusCode === 404 || statusCode === 410) {
          // Subscription is expired or revoked — safe to clean up (push_subscriptions is NOT user data)
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
          summary.removed++;
        } else {
          await db
            .update(pushSubscriptions)
            .set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
            .where(eq(pushSubscriptions.id, sub.id));
          summary.errors.push(`Status ${statusCode || "ERR"}`);
        }
      }
    })
  );

  return summary;
}

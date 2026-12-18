import { NextResponse } from "next/server";
import { isUserAuthenticated } from "@/lib/auth";
import { sendPushToAllSubscriptions, isVapidConfigured } from "@/lib/push";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST() {
  const auth = await isUserAuthenticated();
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { success: rateOk } = checkRateLimit("push-test", 5, 60000);
  if (!rateOk) {
    return NextResponse.json(
      { error: "Too many test notifications. Please wait a minute." },
      { status: 429 }
    );
  }

  if (!isVapidConfigured()) {
    return NextResponse.json(
      { error: "Server VAPID keys are not configured." },
      { status: 503 }
    );
  }

  const summary = await sendPushToAllSubscriptions({
    title: "Ninaivo test notification",
    body: "Push notifications are working on this device.",
    tag: `ninaivo-test-${Date.now()}`,
    url: "/upcoming",
    kind: "test",
  });

  if (summary.total === 0) {
    return NextResponse.json(
      { error: "No subscribed devices found. Enable notifications first." },
      { status: 400 }
    );
  }

  return NextResponse.json({ success: true, summary });
}

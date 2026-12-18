"use server";

import { headers } from "next/headers";
import { verifyPinAndCreateSession, clearSession } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { redirect } from "next/navigation";

const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export async function loginAction(prevState: { error?: string } | null, formData: FormData) {
  const pin = String(formData.get("pin") || "").trim();
  if (!pin || pin.length > 32) {
    return { error: "Please enter your PIN" };
  }

  const hdrs = headers();
  const ip = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const ipLimit = checkRateLimit(`login-ip-${ip}`, MAX_LOGIN_ATTEMPTS, LOCKOUT_WINDOW_MS);
  const globalLimit = checkRateLimit("login-global", 20, LOCKOUT_WINDOW_MS);

  if (!ipLimit.success || !globalLimit.success) {
    return {
      error: "Too many failed attempts. Please wait 15 minutes before trying again.",
    };
  }

  const result = await verifyPinAndCreateSession(pin);
  if (!result.success) {
    return { error: result.error || "Incorrect PIN" };
  }

  redirect("/today");
}

export async function logoutAction() {
  await clearSession();
  redirect("/login");
}

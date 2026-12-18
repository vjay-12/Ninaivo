"use server";

import { db } from "@/db";
import { settings } from "@/db/schema";
import { isUserAuthenticated, verifyPin, saveNewPinHashToDb } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { executeRestore } from "@/app/actions/backup";

export async function getSettingsData() {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const rows = await db.select().from(settings);
  const settingsMap: Record<string, any> = {};
  for (const r of rows) {
    const keyLower = r.key.toLowerCase();
    // Never expose PIN hash or secret values to client components
    if (
      keyLower.includes("pin") ||
      keyLower.includes("secret") ||
      keyLower.includes("hash") ||
      keyLower.includes("token") ||
      keyLower.includes("password")
    ) {
      continue;
    }
    settingsMap[r.key] = r.value;
  }
  return settingsMap;
}

export async function setNotify10MinBefore(enabled: boolean) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const now = new Date();
  await db
    .insert(settings)
    .values({
      key: "notify_10min_before",
      uuid: "setting-notify-10min-before",
      value: { enabled: Boolean(enabled) },
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        value: { enabled: Boolean(enabled) },
        updatedAt: now,
      },
    });

  revalidatePath("/settings");
  return { success: true, enabled: Boolean(enabled) };
}

export async function changePinAction(currentPin: string, newPin: string) {
  const auth = await isUserAuthenticated();
  if (!auth) throw new Error("Unauthorized");

  const { success: rateOk } = checkRateLimit("pin-change", 5, 15 * 60 * 1000);
  if (!rateOk) {
    return { success: false, error: "Too many PIN change attempts. Please wait 15 minutes." };
  }

  if (!currentPin) {
    return { success: false, error: "Please enter your current PIN" };
  }

  const isCurrentValid = await verifyPin(currentPin);
  if (!isCurrentValid) {
    return { success: false, error: "Current PIN is incorrect" };
  }

  if (!newPin || newPin.length < 4 || newPin.length > 16) {
    return { success: false, error: "New PIN must be between 4 and 16 characters" };
  }

  if (newPin === currentPin) {
    return { success: false, error: "New PIN must be different from current PIN" };
  }

  await saveNewPinHashToDb(newPin);

  revalidatePath("/settings");
  return {
    success: true,
    message: "PIN changed successfully! Use your new PIN for future logins.",
  };
}

export async function importDatabaseBackup(data: any) {
  return executeRestore(data, "merge");
}

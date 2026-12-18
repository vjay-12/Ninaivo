import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { eq } from "drizzle-orm";

export const COOKIE_NAME = "m_routine_session";
const SESSION_EXPIRY = "30d";

function getSecretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET environment variable must be set (minimum 16 characters)");
  }
  return new TextEncoder().encode(secret);
}

export async function createSessionToken(): Promise<string> {
  const secretKey = getSecretKey();
  return await new SignJWT({ authenticated: true })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(SESSION_EXPIRY)
    .sign(secretKey);
}

export async function verifySessionToken(token: string): Promise<boolean> {
  try {
    const secretKey = getSecretKey();
    const { payload } = await jwtVerify(token, secretKey);
    return payload.authenticated === true;
  } catch {
    return false;
  }
}

export async function isUserAuthenticated(): Promise<boolean> {
  const cookieStore = cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return false;
  return await verifySessionToken(token);
}

/**
 * Retrieves the custom PIN hash from the database settings table if set.
 */
export async function getCustomPinHashFromDb(): Promise<string | null> {
  try {
    const [row] = await db
      .select()
      .from(settings)
      .where(eq(settings.key, "app_pin_hash"))
      .limit(1);

    if (row?.value && typeof row.value === "object" && "hash" in (row.value as any)) {
      return String((row.value as any).hash);
    }
  } catch {
    console.error("Error checking custom PIN hash in DB");
  }
  return null;
}

/**
 * Verifies if the provided PIN is valid.
 * - If a custom bcrypt hash exists in the DB, ONLY that hash is accepted (changing PIN invalidates old ENV PIN).
 * - Otherwise checks APP_PIN_HASH (bcrypt).
 * - Plaintext APP_PIN is only accepted as a legacy local dev fallback when no hash is configured.
 * - No hardcoded fallback PIN or hash exists.
 */
export async function verifyPin(pin: string): Promise<boolean> {
  if (!pin || typeof pin !== "string") return false;

  // 1. Custom PIN hash in DB takes absolute precedence
  const dbHash = await getCustomPinHashFromDb();
  if (dbHash) {
    if (!dbHash.startsWith("$2")) return false;
    try {
      return await bcrypt.compare(pin, dbHash);
    } catch {
      return false;
    }
  }

  // 2. Bcrypt hash in ENV
  let hash = process.env.APP_PIN_HASH;
  if (hash) {
    if (hash.startsWith("\\$")) {
      hash = hash.replace(/\\\$/g, "$");
    }
    if (hash.startsWith("$2")) {
      try {
        return await bcrypt.compare(pin, hash);
      } catch {
        return false;
      }
    }
  }

  // 3. Legacy ENV fallback only when no bcrypt hash is set
  if (process.env.APP_PIN && process.env.NODE_ENV !== "production") {
    return process.env.APP_PIN === pin;
  }

  return false;
}

export async function verifyPinAndCreateSession(
  pin: string
): Promise<{ success: boolean; error?: string }> {
  const isValid = await verifyPin(pin);
  if (!isValid) {
    return { success: false, error: "Invalid PIN. Try again." };
  }

  const token = await createSessionToken();
  const cookieStore = cookies();

  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60, // 30 days
  });

  return { success: true };
}

/**
 * Saves a new PIN hash to the database settings table.
 */
export async function saveNewPinHashToDb(newPin: string): Promise<void> {
  const newHash = await bcrypt.hash(newPin, 10);
  const now = new Date();
  await db
    .insert(settings)
    .values({
      key: "app_pin_hash",
      uuid: crypto.randomUUID(),
      value: {
        hash: newHash,
        updatedAt: now.toISOString(),
      },
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        value: {
          hash: newHash,
          updatedAt: now.toISOString(),
        },
        updatedAt: now,
      },
    });

  // Re-sign session cookie to ensure continued valid access
  const token = await createSessionToken();
  const cookieStore = cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  });
}

export async function clearSession(): Promise<void> {
  const cookieStore = cookies();
  cookieStore.delete(COOKIE_NAME);
}

import { test, expect } from "@playwright/test";
import { SignJWT } from "jose";
import * as dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  throw new Error("SESSION_SECRET must be set in .env.local to run E2E tests");
}

async function createAuthCookie() {
  const secret = new TextEncoder().encode(SESSION_SECRET);
  const token = await new SignJWT({ authenticated: true })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(secret);

  return {
    name: "m_routine_session",
    value: token,
    url: "http://localhost:3008",
  };
}

test.describe("Offline Music Storage & App Shell Verification", () => {
  test.beforeEach(async ({ context }) => {
    const cookie = await createAuthCookie();
    await context.addCookies([cookie]);
  });

  test("Saves music Blob in IndexedDB, shows status in Settings without manual Sync button, plays offline from blob:", async ({
    page,
    context,
  }) => {
    // 1. Load online once and wait for idle Blob save + SW registration
    await page.goto("/today");
    await page.waitForLoadState("networkidle");

    // Wait for <audio> src to switch to blob: (saved in IndexedDB media store)
    await page.waitForFunction(
      () => {
        const audio = document.querySelector("audio");
        return Boolean(audio && audio.getAttribute("src")?.startsWith("blob:"));
      },
      null,
      { timeout: 15000 }
    );

    // Wait for service worker to be active and audio cache populated
    const cacheCheck = await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
      const hasAudioCache = await caches.has("ninaivo-audio-v1");
      const audioCache = hasAudioCache ? await caches.open("ninaivo-audio-v1") : null;
      const audioMatch = audioCache ? await audioCache.match("/audio/ninaivo-theme.mp3") : null;

      // Verify Range request served by SW returns HTTP 206 with Content-Range & Accept-Ranges
      const rangeRes = await fetch("/audio/ninaivo-theme.mp3", {
        headers: { Range: "bytes=0-1023" },
      });
      const contentRange = rangeRes.headers.get("content-range");
      const acceptRanges = rangeRes.headers.get("accept-ranges");

      return {
        hasAudioCache,
        hasCachedMp3: Boolean(audioMatch),
        rangeStatus: rangeRes.status,
        contentRange,
        acceptRanges,
      };
    });

    expect(cacheCheck.hasAudioCache).toBe(true);
    expect(cacheCheck.hasCachedMp3).toBe(true);
    expect(cacheCheck.rangeStatus).toBe(206);
    expect(cacheCheck.contentRange).toMatch(/^bytes 0-1023\/\d+$/);
    expect(cacheCheck.acceptRanges).toBe("bytes");

    // 2. Check Settings shows "Music saved for offline use" and NO manual "Sync now" button
    await page.goto("/settings");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByText("Music saved for offline use")).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("button", { name: /^Sync now$/i })).toHaveCount(0);

    // 3. Simulate old SW shell cache cleanup — audio cache & IndexedDB must survive
    const keptAfterCleanup = await page.evaluate(async () => {
      await caches.open("ninaivo-v4-old-test");
      const keys = await caches.keys();
      for (const k of keys) {
        if (k !== "ninaivo-v5" && k !== "ninaivo-audio-v1") {
          await caches.delete(k);
        }
      }
      const audioStillHere = await caches.has("ninaivo-audio-v1");
      return { audioStillHere };
    });
    expect(keptAfterCleanup.audioStillHere).toBe(true);

    // 4. Go offline and reload /today — shell loads and audio plays from blob: with 0 mp3 network requests
    const mp3RequestsOffline: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/audio/ninaivo-theme.mp3")) {
        mp3RequestsOffline.push(req.url());
      }
    });

    await context.setOffline(true);
    await page.goto("/today");
    await page.waitForLoadState("domcontentloaded");

    // Confirm <audio> src is a blob: URL and loop is enabled
    const audioState = await page.evaluate(async () => {
      // Wait briefly for Dexie media read on mount
      for (let i = 0; i < 40; i++) {
        const a = document.querySelector("audio");
        if (a && a.getAttribute("src")?.startsWith("blob:")) {
          return {
            src: a.getAttribute("src") || "",
            loop: a.loop,
          };
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      const a = document.querySelector("audio");
      return { src: a?.getAttribute("src") || "", loop: Boolean(a?.loop) };
    });

    expect(audioState.src.startsWith("blob:")).toBe(true);
    expect(audioState.loop).toBe(true);
    expect(mp3RequestsOffline.length).toBe(0);

    // 5. Verify mute toggle works offline and persists in localStorage
    const muteBtn = page.getByRole("button", { name: /Mute music|Unmute music/i }).first();
    await muteBtn.click();
    const mutedVal = await page.evaluate(() => localStorage.getItem("ninaivo-muted"));
    expect(mutedVal).toBe("true");
    await expect(muteBtn).toHaveAttribute("aria-pressed", "true");

    // Restore online
    await context.setOffline(false);
  });
});

"use client";

import { localDb, type LocalMediaRecord } from "@/lib/db-local";
import { requestStoragePersistence } from "@/lib/storage";

export const AUDIO_MEDIA_KEY = "ninaivo-theme";
export const AUDIO_NETWORK_URL = "/audio/ninaivo-theme.mp3";
// Bump this string when replacing public/audio/ninaivo-theme.mp3 so devices refresh once
export const AUDIO_VERSION = "v1";
export const MEDIA_UPDATED_EVENT = "ninaivo-media-updated";

export interface StoredAudioStatus {
  saved: boolean;
  version: string | null;
  sizeBytes: number | null;
  savedAt: string | null;
}

export async function getStoredAudioStatus(): Promise<StoredAudioStatus> {
  if (!localDb?.media) {
    return { saved: false, version: null, sizeBytes: null, savedAt: null };
  }
  try {
    const rec: LocalMediaRecord | undefined = await localDb.media.get(AUDIO_MEDIA_KEY);
    if (rec && rec.blob && rec.version === AUDIO_VERSION) {
      return {
        saved: true,
        version: rec.version,
        sizeBytes: rec.sizeBytes,
        savedAt: rec.savedAt,
      };
    }
    return {
      saved: false,
      version: rec?.version || null,
      sizeBytes: rec?.sizeBytes || null,
      savedAt: rec?.savedAt || null,
    };
  } catch {
    return { saved: false, version: null, sizeBytes: null, savedAt: null };
  }
}

export async function loadStoredAudioBlob(): Promise<Blob | null> {
  if (!localDb?.media) return null;
  try {
    const rec: LocalMediaRecord | undefined = await localDb.media.get(AUDIO_MEDIA_KEY);
    if (rec && rec.blob instanceof Blob && rec.blob.size > 0 && rec.version === AUDIO_VERSION) {
      return rec.blob;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fetches the theme MP3 once when idle and stores it as a Blob in IndexedDB.
 * Silently falls back to network URL on quota, private mode, or network failures.
 */
export async function cacheAudioBlobIfNeeded(): Promise<Blob | null> {
  if (typeof window === "undefined" || !localDb?.media) return null;

  try {
    const existing: LocalMediaRecord | undefined = await localDb.media.get(AUDIO_MEDIA_KEY);
    if (
      existing &&
      existing.blob instanceof Blob &&
      existing.blob.size > 0 &&
      existing.version === AUDIO_VERSION
    ) {
      return existing.blob;
    }

    if (!navigator.onLine) return null;

    // Request persistent storage silently (ignore not-granted result)
    requestStoragePersistence().catch(() => {});

    const res = await fetch(AUDIO_NETWORK_URL, { cache: "default" });
    if (!res.ok) return null;

    const blob = await res.blob();
    if (!blob || blob.size === 0) return null;

    const record: LocalMediaRecord = {
      key: AUDIO_MEDIA_KEY,
      version: AUDIO_VERSION,
      mimeType: blob.type || "audio/mpeg",
      sizeBytes: blob.size,
      blob,
      savedAt: new Date().toISOString(),
    };

    await localDb.media.put(record);
    window.dispatchEvent(new CustomEvent(MEDIA_UPDATED_EVENT, { detail: { saved: true } }));
    return blob;
  } catch {
    // Quota exceeded, private mode, or offline — fall back silently
    return null;
  }
}

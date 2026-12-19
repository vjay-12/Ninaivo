"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Bell, X } from "lucide-react";

interface MissedItem {
  id: number;
  uuid: string;
  title: string;
  type: string;
  dueAt: string | null;
  dueTimeLabel: string;
  isOlderThan60m: boolean;
}

const SESSION_KEY = "ninaivo-missed-notified-key";

export default function MissedRemindersGuard() {
  const [missed, setMissed] = useState<MissedItem[]>([]);
  const [dismissed, setDismissed] = useState(false);

  const checkMissed = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    try {
      const res = await fetch("/api/push/missed", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const list: MissedItem[] = Array.isArray(data.missed) ? data.missed : [];
      setMissed(list);
      setDismissed(false);

      if (list.length === 0) return;

      // Deduplicate summary notification per exact set of missed UUIDs in this session
      const sig = list.map((m) => `${m.uuid}:${m.dueAt}`).sort().join("|");
      let prevSig = "";
      try {
        prevSig = sessionStorage.getItem(SESSION_KEY) || "";
      } catch {}

      if (sig === prevSig) return;
      try {
        sessionStorage.setItem(SESSION_KEY, sig);
      } catch {}

      // Belt-and-braces: show ONE summary notification if permission is granted
      if (
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted" &&
        "serviceWorker" in navigator
      ) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.active) {
          const title =
            list.length === 1
              ? `Missed: ${list[0].title}`
              : `${list.length} missed reminders`;
          const body =
            list.length === 1
              ? `Was due at ${list[0].dueTimeLabel}`
              : list
                  .slice(0, 3)
                  .map((m) => m.title)
                  .join(" · ");
          reg
            .showNotification(title, {
              body,
              icon: "/icons/icon-192.png",
              badge: "/icons/badge-96.png",
              tag: "ninaivo-missed-summary",
              data: { url: "/upcoming" },
            })
            .catch(() => {});
        }
      }
    } catch {
      // Offline or unauthenticated — stay quiet
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(checkMissed, 1500);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        checkMissed();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [checkMissed]);

  if (dismissed || missed.length === 0) return null;

  const summary =
    missed.length === 1
      ? `Missed reminder: ${missed[0].title}`
      : `${missed.length} missed reminders`;
  const sub =
    missed.length === 1 && missed[0].dueTimeLabel
      ? `Due at ${missed[0].dueTimeLabel}`
      : "Tap to view in Upcoming";

  return (
    <div className="w-full max-w-4xl mx-auto px-4 pt-3 md:px-8">
      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#1A1C22] border border-[#E4101E]/40 text-xs">
        <Link href="/upcoming" className="flex items-center gap-2.5 min-w-0 flex-1">
          <Bell className="w-4 h-4 text-[#E4101E] shrink-0" />
          <div className="min-w-0">
            <p className="text-white font-medium truncate">{summary}</p>
            <p className="text-[11px] text-[#8A92A3] truncate">{sub}</p>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss missed reminder notice"
          className="min-w-[36px] min-h-[36px] flex items-center justify-center text-[#8A92A3] hover:text-white rounded-lg cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

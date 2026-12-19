"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";

function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const view = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    view[i] = rawData.charCodeAt(i);
  }
  return buffer;
}

/**
 * Quietly verifies on app open that the browser push subscription matches the server record,
 * repairing it automatically if missing or expired (when permission is already granted).
 */
async function verifyPushSubscriptionQuietly(reg: ServiceWorkerRegistration) {
  if (
    typeof window === "undefined" ||
    !navigator.onLine ||
    !("Notification" in window) ||
    !("PushManager" in window) ||
    Notification.permission !== "granted"
  ) {
    return;
  }

  try {
    const res = await fetch("/api/push/subscribe", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.vapidConfigured || !data.publicKey) return;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.publicKey),
      });
    }

    const endpoint = sub.endpoint;
    const suffix = endpoint.slice(-8);
    const serverHasSub =
      Array.isArray(data.devices) &&
      data.devices.some((d: any) => d.endpointSuffix === suffix);

    if (!serverHasSub) {
      const subJson = sub.toJSON();
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: subJson.keys,
        }),
      });
    }
  } catch {
    // Silent best-effort self-repair
  }
}

export default function PwaRegister() {
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallable, setIsInstallable] = useState(false);

  useEffect(() => {
    // 1. Register Service Worker and quietly repair push subscription
    if ("serviceWorker" in navigator && process.env.NODE_ENV !== "development") {
      const registerSw = () => {
        navigator.serviceWorker
          .register("/sw.js", { scope: "/" })
          .then((reg) => {
            reg.update().catch(() => {});
            verifyPushSubscriptionQuietly(reg);
          })
          .catch((err) => {
            console.warn("ServiceWorker registration failed:", err);
          });
      };

      if (document.readyState === "complete") {
        registerSw();
      } else {
        window.addEventListener("load", registerSw, { once: true });
      }
    }

    // 2. Capture install prompt
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setIsInstallable(true);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setIsInstallable(false);
      setDeferredPrompt(null);
    }
  };

  if (!isInstallable) return null;

  return (
    <div className="fixed top-3 right-3 z-50 animate-bounce">
      <button
        onClick={handleInstallClick}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#4FA3FF] to-[#0B3A82] text-white text-xs font-heading font-bold uppercase tracking-wider shadow-lg border border-white/20"
      >
        <Download className="w-3.5 h-3.5" />
        <span>Install App</span>
      </button>
    </div>
  );
}

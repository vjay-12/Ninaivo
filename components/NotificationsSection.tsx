"use client";

import { useState, useEffect, useCallback } from "react";
import { Bell, BellOff, CheckCircle2, AlertCircle, Send, Trash2, Smartphone } from "lucide-react";
import { setNotify10MinBefore } from "@/app/actions/settings";

interface SubscribedDevice {
  uuid: string;
  endpointHash: string;
  deviceLabel: string;
  createdAt: string;
  lastSuccessAt: string | null;
  failureCount: number;
}

type PermStatus = "loading" | "unsupported" | "default" | "granted" | "denied";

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

export default function NotificationsSection() {
  const [permStatus, setPermStatus] = useState<PermStatus>("loading");
  const [vapidConfigured, setVapidConfigured] = useState(true);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [devices, setDevices] = useState<SubscribedDevice[]>([]);
  const [thisDeviceSubscribed, setThisDeviceSubscribed] = useState(false);
  const [pre10Enabled, setPre10Enabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    const supported =
      typeof window !== "undefined" &&
      "Notification" in window &&
      "serviceWorker" in navigator &&
      "PushManager" in window;

    if (!supported) {
      setPermStatus("unsupported");
      return;
    }

    setPermStatus(Notification.permission as PermStatus);

    try {
      const res = await fetch("/api/push/subscribe", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setVapidConfigured(Boolean(data.vapidConfigured));
        setPublicKey(data.publicKey || null);
        setPre10Enabled(Boolean(data.notify10MinBefore));
        setDevices(Array.isArray(data.devices) ? data.devices : []);
      }

      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      setThisDeviceSubscribed(Boolean(sub));
    } catch {
      // Offline — keep current UI state
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleEnable = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);

    try {
      if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        setPermStatus("unsupported");
        setError("Push notifications are not supported in this browser.");
        return;
      }

      if (!publicKey) {
        setError("Push notifications are not configured on the server yet (missing VAPID keys).");
        return;
      }

      const permission = await Notification.requestPermission();
      setPermStatus(permission as PermStatus);

      if (permission !== "granted") {
        setError(
          permission === "denied"
            ? "Notifications are blocked. Enable them in Android site settings for this app."
            : "Notification permission was dismissed."
        );
        return;
      }

      // Ensure service worker is registered and active
      let reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        reg = await navigator.serviceWorker.register("/sw.js");
      }
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const subJson = sub.toJSON();
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: subJson.keys,
        }),
      });

      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Failed to save notification subscription");
      }

      setThisDeviceSubscribed(true);
      setMessage("Notifications enabled on this device.");
      await loadStatus();
    } catch (err: any) {
      setError(err?.message || "Could not enable notifications.");
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch("/api/push/test", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to send test notification");
      }
      const s = data.summary;
      setMessage(
        `Test sent: ${s.delivered} delivered${s.failed ? `, ${s.failed} failed` : ""}${
          s.removed ? `, ${s.removed} expired removed` : ""
        }.`
      );
      await loadStatus();
    } catch (err: any) {
      setError(err?.message || "Could not send test notification.");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveDevice = async (uuid: string) => {
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/push/subscribe", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uuid }),
      });
      if (!res.ok) throw new Error("Failed to remove device");
      setDevices((prev) => prev.filter((d) => d.uuid !== uuid));
      setMessage("Device removed.");
    } catch (err: any) {
      setError(err?.message || "Could not remove device.");
    }
  };

  const handleTogglePre10 = async () => {
    const next = !pre10Enabled;
    setPre10Enabled(next);
    setError(null);
    try {
      await setNotify10MinBefore(next);
      setMessage(next ? "10-minute advance reminder turned on." : "10-minute advance reminder turned off.");
    } catch {
      setPre10Enabled(!next);
      setError("Could not update reminder lead time.");
    }
  };

  const statusLabel =
    permStatus === "loading"
      ? "Checking"
      : permStatus === "unsupported"
      ? "Not supported"
      : permStatus === "denied"
      ? "Blocked"
      : permStatus === "granted" && thisDeviceSubscribed
      ? "On"
      : "Off";

  const statusClass =
    statusLabel === "On"
      ? "bg-[#4FA3FF]/15 text-[#4FA3FF] border border-[#4FA3FF]/30"
      : statusLabel === "Blocked"
      ? "bg-[#E4101E]/15 text-[#E4101E] border border-[#E4101E]/30"
      : "bg-white/5 text-[#8A92A3] border border-white/10";

  return (
    <div className="p-5 sm:p-6 rounded-2xl bg-[#111216] border border-white/10 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {statusLabel === "Blocked" ? (
            <BellOff className="w-5 h-5 text-[#E4101E]" />
          ) : (
            <Bell className="w-5 h-5 text-[#4FA3FF]" />
          )}
          <h2 className="font-heading font-bold text-lg uppercase tracking-wider text-white">
            Notifications
          </h2>
        </div>

        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium ${statusClass}`}>
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              statusLabel === "On"
                ? "bg-[#4FA3FF]"
                : statusLabel === "Blocked"
                ? "bg-[#E4101E]"
                : "bg-[#8A92A3]"
            }`}
          />
          {statusLabel}
        </span>
      </div>

      <p className="text-xs text-[#8A92A3]">
        Receive timed reminders in your notification bar even when the app is closed. On iOS, web push requires adding Ninaivo to the Home Screen (iOS 16.4 or newer).
      </p>

      {!vapidConfigured && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-[#E4101E]/10 border border-[#E4101E]/30 text-xs text-[#FF4D5A]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>Server push keys (VAPID) are not configured yet. Add them in Vercel environment variables.</span>
        </div>
      )}

      {permStatus === "denied" && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-[#E4101E]/10 border border-[#E4101E]/30 text-xs text-[#F3F5F8]">
          <AlertCircle className="w-4 h-4 text-[#E4101E] shrink-0 mt-0.5" />
          <span>
            Notifications are blocked. On Android Chrome, tap the lock or tune icon next to the address bar, open Permissions, set Notifications to Allow, then reload this app.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={handleEnable}
          disabled={busy || permStatus === "unsupported" || !vapidConfigured}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A1C22] hover:bg-white/10 border border-white/10 text-white text-xs font-semibold min-h-[44px] transition-colors cursor-pointer disabled:opacity-40"
        >
          <Bell className="w-4 h-4 text-[#4FA3FF]" />
          <span>{thisDeviceSubscribed ? "Refresh subscription" : "Enable notifications"}</span>
        </button>

        <button
          type="button"
          onClick={handleSendTest}
          disabled={busy || devices.length === 0 || !vapidConfigured}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A1C22] hover:bg-white/10 border border-white/10 text-white text-xs font-semibold min-h-[44px] transition-colors cursor-pointer disabled:opacity-40"
        >
          <Send className="w-4 h-4 text-[#3D7EFF]" />
          <span>Send test notification</span>
        </button>
      </div>

      {/* Optional 10-minute advance reminder */}
      <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#1A1C22] border border-white/5">
        <div>
          <p className="text-xs font-medium text-white">Also remind me 10 minutes before</p>
          <p className="text-[11px] text-[#8A92A3] mt-0.5">
            Off by default. Applies to timed reminders and meetings.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={pre10Enabled}
          aria-label="Also remind me 10 minutes before"
          onClick={handleTogglePre10}
          className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border transition-colors cursor-pointer ${
            pre10Enabled
              ? "bg-[#4FA3FF] border-[#4FA3FF]"
              : "bg-[#111216] border-white/20"
          }`}
        >
          <span
            className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${
              pre10Enabled ? "translate-x-5" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {/* Subscribed devices list */}
      {devices.length > 0 && (
        <div className="space-y-2 pt-1">
          <p className="text-[11px] font-medium text-[#8A92A3]">
            Subscribed devices ({devices.length})
          </p>
          <div className="space-y-2">
            {devices.map((device) => (
              <div
                key={device.uuid}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#1A1C22] border border-white/5 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Smartphone className="w-4 h-4 text-[#8A92A3] shrink-0" />
                  <div className="min-w-0">
                    <p className="text-white font-medium truncate">{device.deviceLabel}</p>
                    <p className="text-[11px] text-[#8A92A3]">
                      {device.lastSuccessAt
                        ? `Last delivered ${new Date(device.lastSuccessAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            timeZone: "Asia/Kolkata",
                          })}`
                        : "Waiting for first push"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveDevice(device.uuid)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[#FF4D5A] hover:bg-[#E4101E]/10 text-xs font-medium min-h-[36px] cursor-pointer"
                  aria-label={`Remove ${device.deviceLabel}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {message && (
        <div className="flex items-center gap-2 p-3 rounded-xl bg-[#4FA3FF]/10 border border-[#4FA3FF]/30 text-xs text-[#4FA3FF]">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{message}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 p-3 rounded-xl bg-[#E4101E]/10 border border-[#E4101E]/30 text-xs text-[#FF4D5A]">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

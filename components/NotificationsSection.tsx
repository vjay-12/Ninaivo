"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Bell,
  BellOff,
  CheckCircle2,
  AlertCircle,
  Send,
  Trash2,
  Smartphone,
  RefreshCw,
  Clock,
} from "lucide-react";
import { setNotify10MinBefore } from "@/app/actions/settings";

interface SubscribedDevice {
  uuid: string;
  endpointHost: string;
  endpointSuffix: string;
  deviceLabel: string;
  createdAt: string;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastStatusCode: number | null;
  lastStatusHint: string | null;
  failureCount: number;
}

interface SchedulerRunInfo {
  at: string;
  candidates: number;
  sent: number;
  skippedDuplicate: number;
  delivered: number;
  failed: number;
  removedExpired: number;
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

function formatIst(iso: string | null | undefined): string {
  if (!iso) return "Never";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function NotificationsSection() {
  const [support, setSupport] = useState({ sw: false, push: false, notif: false });
  const [permStatus, setPermStatus] = useState<PermStatus>("loading");
  const [swState, setSwState] = useState<string>("Checking");
  const [swScope, setSwScope] = useState<string | null>(null);
  const [vapidConfigured, setVapidConfigured] = useState<boolean | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [devices, setDevices] = useState<SubscribedDevice[]>([]);
  const [thisSubHost, setThisSubHost] = useState<string | null>(null);
  const [thisDeviceSubscribed, setThisDeviceSubscribed] = useState(false);
  const [lastSchedulerRun, setLastSchedulerRun] = useState<SchedulerRunInfo | null>(null);
  const [pre10Enabled, setPre10Enabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    const sw = typeof navigator !== "undefined" && "serviceWorker" in navigator;
    const push = typeof window !== "undefined" && "PushManager" in window;
    const notif = typeof window !== "undefined" && "Notification" in window;
    setSupport({ sw, push, notif });

    if (!sw || !push || !notif) {
      setPermStatus("unsupported");
      setSwState(sw ? "Checking" : "Unsupported");
      return;
    }

    setPermStatus(Notification.permission as PermStatus);

    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        setSwState("Not registered");
        setSwScope(null);
        setThisDeviceSubscribed(false);
        setThisSubHost(null);
      } else {
        setSwScope(reg.scope);
        if (reg.active) setSwState("Active");
        else if (reg.installing) setSwState("Installing");
        else if (reg.waiting) setSwState("Waiting");
        else setSwState("Registered");

        const sub = await reg.pushManager.getSubscription();
        setThisDeviceSubscribed(Boolean(sub));
        if (sub?.endpoint) {
          try {
            setThisSubHost(new URL(sub.endpoint).hostname);
          } catch {
            setThisSubHost("present");
          }
        } else {
          setThisSubHost(null);
        }
      }
    } catch {
      setSwState("Error");
    }

    try {
      const res = await fetch("/api/push/subscribe", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setVapidConfigured(Boolean(data.vapidConfigured));
        setPublicKey(data.publicKey || null);
        setPre10Enabled(Boolean(data.notify10MinBefore));
        setLastSchedulerRun(data.lastSchedulerRun || null);
        setDevices(Array.isArray(data.devices) ? data.devices : []);
      }
    } catch {
      // Offline — keep previous server readout
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleReregisterSw = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await reg.update();
      await navigator.serviceWorker.ready;
      setMessage("Service worker re-registered.");
      await loadStatus();
    } catch (err: any) {
      setError(err?.message || "Failed to re-register service worker.");
    } finally {
      setBusy(false);
    }
  };

  const subscribeFresh = async (forceResubscribe: boolean) => {
    setError(null);
    setMessage(null);
    setBusy(true);

    try {
      if (!support.sw || !support.push || !support.notif) {
        setPermStatus("unsupported");
        setError("Push notifications are not supported in this browser.");
        return;
      }

      if (!publicKey) {
        setError("Server VAPID keys are not configured yet in Vercel.");
        return;
      }

      const permission =
        Notification.permission === "granted"
          ? "granted"
          : await Notification.requestPermission();
      setPermStatus(permission as PermStatus);

      if (permission !== "granted") {
        setError(
          permission === "denied"
            ? "Notifications are blocked. Open Android site settings for this app and set Notifications to Allow."
            : "Notification permission was dismissed."
        );
        return;
      }

      let reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      }
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (sub && forceResubscribe) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }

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
      setMessage(forceResubscribe ? "Fresh subscription saved." : "Notifications enabled on this device.");
      await loadStatus();
    } catch (err: any) {
      setError(err?.message || "Could not enable notifications.");
    } finally {
      setBusy(false);
    }
  };

  const handleSendTestNow = async () => {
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
      const firstStatus = s.results?.[0]?.statusCode ?? "—";
      const firstHint = s.results?.[0]?.hint || "";
      setMessage(
        `Sent: ${s.delivered} delivered, ${s.failed} failed${
          s.removed ? `, ${s.removed} expired removed` : ""
        }. Status: ${firstStatus}${firstHint ? ` (${firstHint})` : ""}.`
      );
      await loadStatus();
    } catch (err: any) {
      setError(err?.message || "Could not send test notification.");
    } finally {
      setBusy(false);
    }
  };

  const handleSendTestIn1Min = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch("/api/push/test-delayed", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to schedule 1-minute test");
      }
      const dueStr = formatIst(data.item?.dueAt);
      setMessage(
        `Test reminder scheduled for ${dueStr}. Close the app and lock your phone — the scheduler will deliver it on its next run.`
      );
    } catch (err: any) {
      setError(err?.message || "Could not schedule 1-minute test.");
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
      setMessage(
        next ? "10-minute advance reminder turned on." : "10-minute advance reminder turned off."
      );
    } catch {
      setPre10Enabled(!next);
      setError("Could not update reminder lead time.");
    }
  };

  const overallStatus =
    permStatus === "loading"
      ? "Checking"
      : permStatus === "unsupported"
      ? "Not supported"
      : permStatus === "denied"
      ? "Blocked"
      : vapidConfigured === false
      ? "Missing server keys"
      : permStatus === "granted" && thisDeviceSubscribed && devices.length > 0
      ? "On"
      : "Off";

  const statusClass =
    overallStatus === "On"
      ? "bg-[#4FA3FF]/15 text-[#4FA3FF] border border-[#4FA3FF]/30"
      : overallStatus === "Blocked" || overallStatus === "Missing server keys"
      ? "bg-[#E4101E]/15 text-[#E4101E] border border-[#E4101E]/30"
      : "bg-white/5 text-[#8A92A3] border border-white/10";

  const latestDevice = devices[0] || null;

  return (
    <div className="p-5 sm:p-6 rounded-2xl bg-[#111216] border border-white/10 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {overallStatus === "Blocked" ? (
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
              overallStatus === "On"
                ? "bg-[#4FA3FF]"
                : overallStatus === "Blocked" || overallStatus === "Missing server keys"
                ? "bg-[#E4101E]"
                : "bg-[#8A92A3]"
            }`}
          />
          {overallStatus}
        </span>
      </div>

      <p className="text-xs text-[#8A92A3]">
        Timed reminders appear in your notification shade even when the app is closed. On iOS, install Ninaivo to the Home Screen first (iOS 16.4+).
      </p>

      {/* Diagnostics status panel */}
      <div className="rounded-xl bg-[#1A1C22] border border-white/5 divide-y divide-white/5 text-xs">
        <div className="flex items-center justify-between px-3.5 py-2.5">
          <span className="text-[#8A92A3]">Browser support</span>
          <span className="text-white font-medium">
            {support.sw && support.push && support.notif
              ? "SW · Push · Notification"
              : `SW:${support.sw ? "Yes" : "No"} Push:${support.push ? "Yes" : "No"} Notif:${support.notif ? "Yes" : "No"}`}
          </span>
        </div>

        <div className="flex items-center justify-between px-3.5 py-2.5">
          <span className="text-[#8A92A3]">Permission</span>
          <span
            className={
              permStatus === "granted"
                ? "text-[#4FA3FF] font-medium"
                : permStatus === "denied"
                ? "text-[#E4101E] font-medium"
                : "text-white font-medium"
            }
          >
            {permStatus}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <div className="min-w-0">
            <span className="text-[#8A92A3]">Service worker</span>
            {swScope && (
              <span className="block text-[10px] text-[#8A92A3] truncate">Scope: {swScope}</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className={swState === "Active" ? "text-[#4FA3FF] font-medium" : "text-white font-medium"}>
              {swState}
            </span>
            <button
              type="button"
              onClick={handleReregisterSw}
              disabled={busy || !support.sw}
              className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-white font-medium cursor-pointer disabled:opacity-40"
            >
              Re-register
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <div className="min-w-0">
            <span className="text-[#8A92A3]">Push subscription</span>
            {thisSubHost && (
              <span className="block text-[10px] text-[#8A92A3] truncate">{thisSubHost}</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={
                thisDeviceSubscribed ? "text-[#4FA3FF] font-medium" : "text-[#FF4D5A] font-medium"
              }
            >
              {thisDeviceSubscribed ? "Present" : "Missing"}
            </span>
            <button
              type="button"
              onClick={() => subscribeFresh(true)}
              disabled={busy || permStatus === "unsupported" || vapidConfigured === false}
              className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-white font-medium cursor-pointer disabled:opacity-40"
            >
              Resubscribe
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between px-3.5 py-2.5">
          <span className="text-[#8A92A3]">Server VAPID keys</span>
          <span
            className={
              vapidConfigured === true
                ? "text-[#4FA3FF] font-medium"
                : vapidConfigured === false
                ? "text-[#E4101E] font-medium"
                : "text-[#8A92A3]"
            }
          >
            {vapidConfigured === null ? "Checking" : vapidConfigured ? "Configured" : "Missing"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <span className="text-[#8A92A3]">Last send result</span>
          <span className="text-white font-medium text-right">
            {latestDevice?.lastAttemptAt
              ? `HTTP ${latestDevice.lastStatusCode ?? "ERR"} · ${formatIst(latestDevice.lastAttemptAt)}`
              : "None yet"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <span className="text-[#8A92A3]">Last scheduler run</span>
          <span className="text-white font-medium text-right">
            {lastSchedulerRun?.at ? formatIst(lastSchedulerRun.at) : "Never"}
          </span>
        </div>
      </div>

      {vapidConfigured === false && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-[#E4101E]/10 border border-[#E4101E]/30 text-xs text-[#FF4D5A]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Add VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, and CRON_SECRET in Vercel environment variables, then redeploy.
          </span>
        </div>
      )}

      {permStatus === "denied" && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-[#E4101E]/10 border border-[#E4101E]/30 text-xs text-[#F3F5F8]">
          <AlertCircle className="w-4 h-4 text-[#E4101E] shrink-0 mt-0.5" />
          <span>
            Notifications are blocked. On Android, open Chrome → Site settings → Notifications for ninaivo.vercel.app (and check the installed app info → Notifications → Allow), then reload.
          </span>
        </div>
      )}

      {/* Primary action buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => subscribeFresh(false)}
          disabled={busy || permStatus === "unsupported" || vapidConfigured === false}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#4FA3FF] hover:bg-[#3fa0ff] text-[#08080A] text-xs font-semibold min-h-[44px] transition-colors cursor-pointer disabled:opacity-40"
        >
          <Bell className="w-4 h-4" />
          <span>{thisDeviceSubscribed ? "Notifications enabled" : "Enable notifications"}</span>
        </button>

        <button
          type="button"
          onClick={loadStatus}
          disabled={busy}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A1C22] hover:bg-white/10 border border-white/10 text-white text-xs font-semibold min-h-[44px] transition-colors cursor-pointer disabled:opacity-40"
        >
          <RefreshCw className={`w-4 h-4 text-[#8A92A3] ${busy ? "animate-spin" : ""}`} />
          <span>Refresh status</span>
        </button>
      </div>

      {/* Test notification buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={handleSendTestNow}
          disabled={busy || devices.length === 0 || vapidConfigured === false}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A1C22] hover:bg-white/10 border border-white/10 text-white text-xs font-semibold min-h-[44px] transition-colors cursor-pointer disabled:opacity-40"
        >
          <Send className="w-4 h-4 text-[#4FA3FF]" />
          <span>Send test notification now</span>
        </button>

        <button
          type="button"
          onClick={handleSendTestIn1Min}
          disabled={busy || devices.length === 0 || vapidConfigured === false}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A1C22] hover:bg-white/10 border border-white/10 text-white text-xs font-semibold min-h-[44px] transition-colors cursor-pointer disabled:opacity-40"
        >
          <Clock className="w-4 h-4 text-[#3D7EFF]" />
          <span>Send test in 1 minute</span>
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
                    <p className="text-[11px] text-[#8A92A3] truncate">
                      {device.endpointHost} ·{" "}
                      {device.lastStatusCode
                        ? `HTTP ${device.lastStatusCode}`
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

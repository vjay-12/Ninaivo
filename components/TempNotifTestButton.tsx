"use client";

// TEMP-NOTIF-TEST: Temporary header bell button + diagnostic bottom sheet.
// Remove this entire file and its imports/usages in components/Navigation.tsx when the user says "remove the test button".

import { useState, useEffect, useCallback } from "react";
import { Bell, X, Copy, Check } from "lucide-react";

interface DiagDevice {
  uuid: string;
  endpointHost: string;
  endpointSuffix: string;
  deviceLabel: string;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastStatusCode: number | null;
  lastStatusHint: string | null;
  failureCount: number;
}

interface DiagServerData {
  serverTimeIso: string;
  serverTimeIst: string;
  vapidConfigured: boolean;
  serverVapidKeyHash: string | null;
  publicKey: string | null;
  devices: DiagDevice[];
  lastSchedulerRun: {
    at: string;
    atIst: string | null;
    sent: number;
    delivered: number;
    failed: number;
    skippedDuplicate: number;
    candidates: number;
  } | null;
  pendingNext10Min: Array<{ title: string; dueAtIst: string | null }>;
  recentTestItems: Array<{
    id: number;
    title: string;
    dueAtIst: string | null;
    pickedUp: boolean;
    sentAtIst: string | null;
    deliveredCount: number;
    failedCount: number;
  }>;
}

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

async function shortSha256Bytes(bytes: ArrayBuffer): Promise<string> {
  try {
    const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
    const arr = Array.from(new Uint8Array(hashBuf));
    return arr
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 12);
  } catch {
    return "error";
  }
}

async function shortSha256Text(text: string): Promise<string> {
  const enc = new TextEncoder().encode(text);
  return shortSha256Bytes(enc.buffer as ArrayBuffer);
}

function formatPhoneTimeIst(date: Date): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function maskSub(endpoint: string | null | undefined): string {
  if (!endpoint) return "none";
  try {
    const host = new URL(endpoint).hostname;
    const tail = endpoint.slice(-4);
    return `${host}/...${tail}`;
  } catch {
    return `...${endpoint.slice(-4)}`;
  }
}

function Badge({ state }: { state: "PASS" | "FAIL" | "INFO" }) {
  const cls =
    state === "PASS"
      ? "bg-[#4FA3FF]/15 text-[#4FA3FF] border-[#4FA3FF]/30"
      : state === "FAIL"
      ? "bg-[#E4101E]/15 text-[#FF4D5A] border-[#E4101E]/30"
      : "bg-white/5 text-[#8A92A3] border-white/10";
  return (
    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0 ${cls}`}>
      {state}
    </span>
  );
}

export default function TempNotifTestButton() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  // Live diagnostic values
  const [installedStandalone, setInstalledStandalone] = useState(false);
  const [permission, setPermission] = useState<string>("checking");
  const [swInfo, setSwInfo] = useState<{
    registered: boolean;
    active: boolean;
    scope: string;
    scriptUrl: string;
    version: string;
  }>({ registered: false, active: false, scope: "—", scriptUrl: "—", version: "—" });
  const [localSubEndpoint, setLocalSubEndpoint] = useState<string | null>(null);
  const [clientVapidHash, setClientVapidHash] = useState<string | null>(null);
  const [phoneTimeIst, setPhoneTimeIst] = useState<string>("—");
  const [clockSkewSec, setClockSkewSec] = useState<number | null>(null);
  const [serverData, setServerData] = useState<DiagServerData | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    const phoneNow = new Date();
    setPhoneTimeIst(formatPhoneTimeIst(phoneNow));

    // 1. Standalone check
    try {
      const standalone =
        window.matchMedia("(display-mode: standalone)").matches ||
        (window.navigator as any).standalone === true;
      setInstalledStandalone(standalone);
    } catch {
      setInstalledStandalone(false);
    }

    // 2. Permission
    if ("Notification" in window) {
      setPermission(Notification.permission);
    } else {
      setPermission("unsupported");
    }

    // 3. Service Worker & local PushSubscription
    let subEndpoint: string | null = null;
    let clientAppKeyHash: string | null = null;

    if ("serviceWorker" in navigator) {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        let cacheVer = "none";
        if ("caches" in window) {
          const keys = await caches.keys();
          const shellKey = keys.find((k) => k.startsWith("ninaivo-v")) || keys[0] || "none";
          cacheVer = shellKey;
        }

        if (reg) {
          const activeWorker = reg.active || reg.waiting || reg.installing;
          setSwInfo({
            registered: true,
            active: Boolean(reg.active),
            scope: reg.scope || "—",
            scriptUrl: activeWorker?.scriptURL || "—",
            version: cacheVer,
          });

          if ("pushManager" in reg) {
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
              subEndpoint = sub.endpoint;
              const appKey = sub.options?.applicationServerKey;
              if (appKey) {
                clientAppKeyHash = await shortSha256Bytes(appKey);
              }
            }
          }
        } else {
          setSwInfo({
            registered: false,
            active: false,
            scope: "—",
            scriptUrl: "—",
            version: cacheVer,
          });
        }
      } catch (err: any) {
        setSwInfo({
          registered: false,
          active: false,
          scope: err?.message || "error",
          scriptUrl: "—",
          version: "—",
        });
      }
    }

    setLocalSubEndpoint(subEndpoint);
    setClientVapidHash(clientAppKeyHash);

    // 4. Server diagnostics
    setServerError(null);
    try {
      const res = await fetch("/api/push/temp-diag", { cache: "no-store" });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        setServerError(`HTTP ${res.status}: ${txt.slice(0, 120)}`);
        setServerData(null);
        return;
      }
      const data: DiagServerData = await res.json();
      setServerData(data);

      // Compute clock skew
      const serverMs = new Date(data.serverTimeIso).getTime();
      setClockSkewSec(Math.round((phoneNow.getTime() - serverMs) / 1000));

      // Compute client VAPID hash from the key the server serves if no subscription exists yet
      if (!clientAppKeyHash && data.publicKey) {
        const rawBytes = urlBase64ToUint8Array(data.publicKey);
        const h = await shortSha256Bytes(rawBytes);
        setClientVapidHash(h);
      }
    } catch (err: any) {
      setServerError(err?.message || "Failed to reach server");
      setServerData(null);
    }
  }, []);

  useEffect(() => {
    if (open) {
      refresh();
    }
  }, [open, refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const setResult = (key: string, text: string) => {
    setResults((prev) => ({ ...prev, [key]: text }));
  };

  // Match this device on server by last 4 chars of endpoint
  const matchedServerDevice =
    localSubEndpoint && serverData
      ? serverData.devices.find(
          (d) => d.endpointSuffix === localSubEndpoint.slice(-4)
        ) || null
      : null;

  // Match VAPID public key hash (using SHA-256 of the raw key bytes vs raw base64url string — normalize by decoding server key to bytes when comparing)
  const [serverRawKeyHash, setServerRawKeyHash] = useState<string | null>(null);
  useEffect(() => {
    if (serverData?.publicKey) {
      shortSha256Bytes(urlBase64ToUint8Array(serverData.publicKey)).then(setServerRawKeyHash);
    } else {
      setServerRawKeyHash(null);
    }
  }, [serverData?.publicKey]);

  const vapidMatch =
    Boolean(clientVapidHash && serverRawKeyHash) && clientVapidHash === serverRawKeyHash;

  const subscribeFlow = async (forceResubscribe: boolean, resultKey: string) => {
    setBusy(true);
    setResult(resultKey, "Running...");
    try {
      if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        setResult(resultKey, "FAIL: Browser does not support Notification / SW / PushManager.");
        return;
      }

      const diagRes = await fetch("/api/push/temp-diag", { cache: "no-store" });
      const diagJson = await diagRes.json().catch(() => ({}));
      if (!diagRes.ok || !diagJson.publicKey) {
        setResult(
          resultKey,
          `FAIL: Server missing VAPID_PUBLIC_KEY (HTTP ${diagRes.status}). Check Vercel env vars and redeploy.`
        );
        return;
      }

      const perm =
        Notification.permission === "granted" && !forceResubscribe
          ? "granted"
          : await Notification.requestPermission();
      setPermission(perm);

      if (perm !== "granted") {
        setResult(resultKey, `FAIL: Permission is "${perm}". Allow notifications in Android app/site settings.`);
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
          applicationServerKey: urlBase64ToUint8Array(diagJson.publicKey),
        });
      }

      const subJson = sub.toJSON();
      const saveRes = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: subJson.keys,
        }),
      });
      const saveJson = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok) {
        setResult(
          resultKey,
          `FAIL: Save subscription HTTP ${saveRes.status}: ${saveJson.error || "error"}`
        );
        return;
      }

      setResult(resultKey, `PASS: Subscription saved (${maskSub(sub.endpoint)}).`);
      await refresh();
    } catch (err: any) {
      setResult(resultKey, `FAIL: ${err?.name || "Error"}: ${err?.message || String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTest1Local = async () => {
    setBusy(true);
    setResult("test1", "Running...");
    try {
      if (!("Notification" in window)) {
        setResult("test1", "FAIL: Notification API not supported.");
        return;
      }
      if (Notification.permission !== "granted") {
        setResult("test1", `FAIL: Permission is "${Notification.permission}". Tap Enable notifications first.`);
        return;
      }
      if (!("serviceWorker" in navigator)) {
        setResult("test1", "FAIL: ServiceWorker not supported.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification("Local test", {
        body: `Shown directly by SW at ${formatPhoneTimeIst(new Date())}`,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        tag: `ninaivo-local-test-${Date.now()}`,
        requireInteraction: true,
      });
      setResult("test1", "PASS: showNotification() resolved. Check notification shade.");
    } catch (err: any) {
      setResult("test1", `FAIL: ${err?.name || "Error"}: ${err?.message || String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTest2Now = async () => {
    setBusy(true);
    setResult("test2", "Sending...");
    try {
      const res = await fetch("/api/push/temp-diag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test2_now" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult(
          "test2",
          `FAIL: HTTP ${res.status}: ${data.error || "Unknown error"}`
        );
        return;
      }
      const s = data.summary;
      const lines = (s?.results || []).map(
        (r: any) => `${r.deviceLabel}: HTTP ${r.statusCode ?? "ERR"} (${r.outcome}) ${r.hint || ""}`
      );
      setResult(
        "test2",
        `${data.ok ? "PASS" : "FAIL"}: delivered=${s?.delivered ?? 0} failed=${s?.failed ?? 0} removed=${s?.removed ?? 0}${
          lines.length ? " | " + lines.join("; ") : ""
        }`
      );
      await refresh();
    } catch (err: any) {
      setResult("test2", `FAIL: ${err?.message || String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTest3Or4 = async (action: "test3_60s" | "test4_2m", key: string) => {
    setBusy(true);
    setResult(key, "Scheduling...");
    try {
      const res = await fetch("/api/push/temp-diag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult(key, `FAIL: HTTP ${res.status}: ${data.error || "Unknown error"}`);
        return;
      }
      const dueIst = data.item?.dueAtIst || "soon";
      const hint =
        action === "test3_60s"
          ? `PASS: Scheduled "${data.item?.title}" for ${dueIst}. Close the app and lock the phone now.`
          : `PASS: Created "${data.item?.title}" for ${dueIst}. Reopen this sheet after 2-3 minutes to check scheduler status.`;
      const schedWarn = !serverData?.lastSchedulerRun
        ? " Note: Last scheduler run is Never — cron-job.org must be calling /api/cron/send-reminders for this to fire."
        : "";
      setResult(key, hint + schedWarn);
      await refresh();
    } catch (err: any) {
      setResult(key, `FAIL: ${err?.message || String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const buildReportText = () => {
    const lines = [
      "=== Ninaivo Notification Test Report ===",
      `Installed as app (standalone): ${installedStandalone ? "yes" : "no"}`,
      `Notification permission: ${permission}`,
      `Service worker: registered=${swInfo.registered ? "yes" : "no"}, active=${swInfo.active ? "yes" : "no"}, scope=${swInfo.scope}, script=${swInfo.scriptUrl}, cache=${swInfo.version}`,
      `Push subscription (local): ${localSubEndpoint ? `present (${maskSub(localSubEndpoint)})` : "missing"}`,
      `Saved on server for this device: ${matchedServerDevice ? "yes" : "no"}`,
      `Total devices on server: ${serverData?.devices.length ?? "unknown"}`,
      `Server VAPID configured: ${serverData ? (serverData.vapidConfigured ? "yes" : "no") : "unknown"}`,
      `VAPID key match (client vs server hash): ${vapidMatch ? "yes" : "no"} (client=${clientVapidHash || "none"}, server=${serverRawKeyHash || "none"})`,
      `Last server push result (this device): ${
        matchedServerDevice?.lastAttemptAt
          ? `HTTP ${matchedServerDevice.lastStatusCode ?? "ERR"} at ${matchedServerDevice.lastAttemptAt} (${matchedServerDevice.lastStatusHint || ""})`
          : "none"
      }`,
      `Last scheduler run: ${
        serverData?.lastSchedulerRun
          ? `${serverData.lastSchedulerRun.atIst} (sent=${serverData.lastSchedulerRun.sent}, delivered=${serverData.lastSchedulerRun.delivered}, failed=${serverData.lastSchedulerRun.failed})`
          : "Never"
      }`,
      `Server time (IST): ${serverData?.serverTimeIst || serverError || "unknown"}`,
      `Phone time (IST): ${phoneTimeIst} (skew=${clockSkewSec !== null ? `${clockSkewSec}s` : "unknown"})`,
      `Pending due next 10 min: ${
        serverData?.pendingNext10Min.length
          ? serverData.pendingNext10Min.map((p) => p.title).join(", ")
          : "none"
      }`,
      "--- Test Results ---",
      `Enable: ${results.enable || "not run"}`,
      `Test 1 (local): ${results.test1 || "not run"}`,
      `Test 2 (push now): ${results.test2 || "not run"}`,
      `Test 3 (60s): ${results.test3 || "not run"}`,
      `Test 4 (2m reminder): ${results.test4 || "not run"}`,
      `Resubscribe: ${results.resub || "not run"}`,
    ];
    return lines.join("\n");
  };

  const handleCopyReport = async () => {
    const text = buildReportText();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setResult("copy", "PASS: Report copied to clipboard.");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setResult("copy", "FAIL: Could not access clipboard.");
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Notification test"
        title="Notification test (temporary)"
        className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 text-[#8A92A3] hover:text-white rounded-lg hover:bg-white/5 transition-colors focus:outline-none focus:ring-1 focus:ring-[#4FA3FF] cursor-pointer"
      >
        <Bell className="w-5 h-5" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="temp-notif-title"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80"
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-[#111216] border border-white/10 overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
              <div className="flex items-center gap-2">
                <h2 id="temp-notif-title" className="font-heading font-bold text-base uppercase text-white">
                  Notification test
                </h2>
                <span className="px-1.5 py-0.5 rounded text-[10px] bg-white/5 text-[#8A92A3] border border-white/10">
                  Temporary
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-[#8A92A3] hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* Live Status Lines */}
              <div className="rounded-xl bg-[#1A1C22] border border-white/10 divide-y divide-white/5">
                <div className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[#8A92A3]">Installed as app: {installedStandalone ? "yes" : "no"}</span>
                  <Badge state={installedStandalone ? "PASS" : "FAIL"} />
                </div>

                <div className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[#8A92A3]">Permission: <strong className="text-white">{permission}</strong></span>
                  <Badge state={permission === "granted" ? "PASS" : "FAIL"} />
                </div>

                <div className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8A92A3]">
                      SW: {swInfo.registered ? "registered" : "missing"} / {swInfo.active ? "active" : "inactive"}
                    </span>
                    <Badge state={swInfo.registered && swInfo.active ? "PASS" : "FAIL"} />
                  </div>
                  <p className="text-[10px] text-[#8A92A3] break-all">
                    Scope: {swInfo.scope} · Cache: {swInfo.version}
                  </p>
                  <p className="text-[10px] text-[#8A92A3] break-all">
                    Script: {swInfo.scriptUrl}
                  </p>
                </div>

                <div className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[#8A92A3] truncate">
                    Push sub: {localSubEndpoint ? `present (${maskSub(localSubEndpoint)})` : "missing"}
                  </span>
                  <Badge state={localSubEndpoint ? "PASS" : "FAIL"} />
                </div>

                <div className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[#8A92A3]">
                    Saved on server: {serverData ? (matchedServerDevice ? "yes" : "no") : "error"}
                    {serverData ? ` (total: ${serverData.devices.length})` : ""}
                  </span>
                  <Badge state={matchedServerDevice ? "PASS" : "FAIL"} />
                </div>

                <div className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8A92A3]">
                      VAPID key match: {vapidMatch ? "yes" : "no"}
                    </span>
                    <Badge state={vapidMatch ? "PASS" : "FAIL"} />
                  </div>
                  <p className="text-[10px] text-[#8A92A3]">
                    Client hash: {clientVapidHash || "none"} · Server hash: {serverRawKeyHash || "missing"}
                  </p>
                </div>

                <div className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8A92A3]">
                      Last push result:{" "}
                      {matchedServerDevice?.lastAttemptAt
                        ? `HTTP ${matchedServerDevice.lastStatusCode ?? "ERR"}`
                        : "none"}
                    </span>
                    <Badge
                      state={
                        matchedServerDevice?.lastStatusCode === 201 ||
                        matchedServerDevice?.lastStatusCode === 200
                          ? "PASS"
                          : "INFO"
                      }
                    />
                  </div>
                  {matchedServerDevice?.lastAttemptAt && (
                    <p className="text-[10px] text-[#8A92A3]">
                      {formatPhoneTimeIst(new Date(matchedServerDevice.lastAttemptAt))} · {matchedServerDevice.lastStatusHint}
                    </p>
                  )}
                </div>

                <div className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8A92A3]">
                      Last scheduler run: {serverData?.lastSchedulerRun ? "active" : "Never"}
                    </span>
                    <Badge state={serverData?.lastSchedulerRun ? "PASS" : "FAIL"} />
                  </div>
                  {serverData?.lastSchedulerRun && (
                    <p className="text-[10px] text-[#8A92A3]">
                      {serverData.lastSchedulerRun.atIst} · sent={serverData.lastSchedulerRun.sent} del={serverData.lastSchedulerRun.delivered} fail={serverData.lastSchedulerRun.failed}
                    </p>
                  )}
                </div>

                <div className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#8A92A3]">Time (IST) · Skew: {clockSkewSec !== null ? `${clockSkewSec}s` : "—"}</span>
                    <Badge state={clockSkewSec !== null && Math.abs(clockSkewSec) < 60 ? "PASS" : "INFO"} />
                  </div>
                  <p className="text-[10px] text-[#8A92A3]">Server: {serverData?.serverTimeIst || serverError || "—"}</p>
                  <p className="text-[10px] text-[#8A92A3]">Phone: {phoneTimeIst}</p>
                </div>

                <div className="px-3 py-2 space-y-0.5">
                  <span className="text-[#8A92A3]">
                    Due next 10 min ({serverData?.pendingNext10Min.length ?? 0}):
                  </span>
                  <p className="text-[10px] text-white break-words">
                    {serverData?.pendingNext10Min.length
                      ? serverData.pendingNext10Min.map((p) => p.title).join(" · ")
                      : "None"}
                  </p>
                </div>

                {serverData && serverData.recentTestItems.length > 0 && (
                  <div className="px-3 py-2 space-y-1">
                    <span className="text-[#8A92A3]">Recent [TEST] status:</span>
                    {serverData.recentTestItems.slice(0, 3).map((t) => (
                      <p key={t.id} className="text-[10px] text-white">
                        {t.title}: {t.pickedUp ? `Sent (del=${t.deliveredCount}, fail=${t.failedCount})` : `Waiting (${t.dueAtIst})`}
                      </p>
                    ))}
                  </div>
                )}
              </div>

              {serverError && (
                <div className="p-2.5 rounded-lg bg-[#E4101E]/10 border border-[#E4101E]/30 text-[11px] text-[#FF4D5A]">
                  Server diag error: {serverError}
                </div>
              )}

              {/* 7 Test Buttons (in exact requested order) */}
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => subscribeFlow(false, "enable")}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#4FA3FF] text-[#08080A] font-semibold text-xs cursor-pointer disabled:opacity-40"
                >
                  Enable notifications
                </button>
                {results.enable && <p className="text-[11px] text-white break-words px-1">{results.enable}</p>}

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleTest1Local}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#1A1C22] border border-white/10 text-white font-medium text-xs cursor-pointer disabled:opacity-40"
                >
                  Test 1: local notification
                </button>
                {results.test1 && <p className="text-[11px] text-white break-words px-1">{results.test1}</p>}

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleTest2Now}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#1A1C22] border border-white/10 text-white font-medium text-xs cursor-pointer disabled:opacity-40"
                >
                  Test 2: server push now
                </button>
                {results.test2 && <p className="text-[11px] text-white break-words px-1">{results.test2}</p>}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleTest3Or4("test3_60s", "test3")}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#1A1C22] border border-white/10 text-white font-medium text-xs cursor-pointer disabled:opacity-40"
                >
                  Test 3: server push in 60 seconds
                </button>
                {results.test3 && <p className="text-[11px] text-white break-words px-1">{results.test3}</p>}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleTest3Or4("test4_2m", "test4")}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#1A1C22] border border-white/10 text-white font-medium text-xs cursor-pointer disabled:opacity-40"
                >
                  Test 4: real reminder in 2 minutes
                </button>
                {results.test4 && <p className="text-[11px] text-white break-words px-1">{results.test4}</p>}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => subscribeFlow(true, "resub")}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#1A1C22] border border-white/10 text-white font-medium text-xs cursor-pointer disabled:opacity-40"
                >
                  Resubscribe
                </button>
                {results.resub && <p className="text-[11px] text-white break-words px-1">{results.resub}</p>}

                <button
                  type="button"
                  onClick={handleCopyReport}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white font-medium text-xs flex items-center justify-center gap-2 cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4 text-[#4FA3FF]" /> : <Copy className="w-4 h-4" />}
                  <span>{copied ? "Copied" : "Copy report"}</span>
                </button>
                {results.copy && <p className="text-[11px] text-white break-words px-1">{results.copy}</p>}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

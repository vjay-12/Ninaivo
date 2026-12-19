// Ninaivo Service Worker: Offline App Shell, Dedicated Audio Range Cache, and Web Push Notifications
const CACHE_NAME = "ninaivo-v5";
const AUDIO_CACHE_NAME = "ninaivo-audio-v1";
const AUDIO_PATH = "/audio/ninaivo-theme.mp3";

const SHELL_ASSETS = [
  "/",
  "/login",
  "/today",
  "/daily",
  "/upcoming",
  "/diet",
  "/report",
  "/settings",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/badge-96.png",
  "/icons/icon.svg",
  "/apple-touch-icon.png",
];

// 1. Install: Pre-cache app shell and audio file in separate versioned caches
self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CACHE_NAME).then(async (cache) => {
        for (const asset of SHELL_ASSETS) {
          try {
            const res = await fetch(asset, { cache: "reload" });
            if (res.ok) {
              await cache.put(asset, res);
            }
          } catch (err) {
            console.warn("[SW] Failed to pre-cache:", asset, err);
          }
        }
      }),
      caches.open(AUDIO_CACHE_NAME).then(async (audioCache) => {
        try {
          const existing = await audioCache.match(AUDIO_PATH);
          if (!existing) {
            const res = await fetch(AUDIO_PATH);
            if (res.ok) {
              await audioCache.put(AUDIO_PATH, res);
            }
          }
        } catch (err) {
          console.warn("[SW] Failed to pre-cache audio:", err);
        }
      }),
    ])
  );
  self.skipWaiting();
});

// 2. Activate: Clean up older shell caches while preserving the versioned audio cache
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== AUDIO_CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Helper: Convert base64url VAPID public key to Uint8Array
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// Helper: Serve MP3 with RFC-compliant HTTP 206 Range responses from the dedicated audio cache
async function handleAudioRangeRequest(request) {
  const audioCache = await caches.open(AUDIO_CACHE_NAME);
  const url = new URL(request.url);
  let cachedResponse = await audioCache.match(url.pathname);
  if (!cachedResponse) {
    cachedResponse = await audioCache.match(AUDIO_PATH);
  }

  if (!cachedResponse) {
    try {
      const netRes = await fetch(url.pathname);
      if (netRes.ok) {
        await audioCache.put(url.pathname, netRes.clone());
        cachedResponse = netRes;
      }
    } catch {
      return new Response("Audio not cached offline", { status: 404 });
    }
  }

  if (!cachedResponse) {
    return new Response("Audio not cached offline", { status: 404 });
  }

  const arrayBuffer = await cachedResponse.clone().arrayBuffer();
  const total = arrayBuffer.byteLength;
  const rangeHeader = request.headers.get("range");

  if (!rangeHeader) {
    return new Response(arrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
      },
    });
  }

  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!match) {
    return new Response("Range Not Satisfiable", {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  let start;
  let end;

  if (match[1] === "" && match[2] !== "") {
    // Suffix range: bytes=-500
    const suffixLength = parseInt(match[2], 10);
    start = Math.max(0, total - suffixLength);
    end = total - 1;
  } else {
    start = parseInt(match[1], 10);
    end = match[2] === "" ? total - 1 : Math.min(parseInt(match[2], 10), total - 1);
  }

  if (isNaN(start) || isNaN(end) || start < 0 || start >= total || start > end) {
    return new Response("Range Not Satisfiable", {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  const chunk = arrayBuffer.slice(start, end + 1);

  return new Response(chunk, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Accept-Ranges": "bytes",
      "Content-Length": String(chunk.byteLength),
      "Content-Type": "audio/mpeg",
    },
  });
}

// 3. Fetch Event Handler
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Skip dynamic API endpoints
  if (
    url.pathname.startsWith("/api/sync") ||
    url.pathname.startsWith("/api/backup") ||
    url.pathname.startsWith("/api/push") ||
    url.pathname.startsWith("/api/cron")
  ) {
    return;
  }

  // Handle Audio requests (including Range headers) from dedicated audio cache
  if (url.pathname.endsWith(".mp3") || url.pathname.includes("/audio/")) {
    event.respondWith(handleAudioRangeRequest(request));
    return;
  }

  // Handle HTML Page Navigations (Network first with cache fallback)
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const cached = await cache.match(request);
          if (cached) return cached;
          return (await cache.match("/today")) || (await cache.match("/login")) || Response.error();
        })
    );
    return;
  }

  // Static Assets: Next.js bundles, CSS, fonts, images (Cache-first with background refresh)
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname.endsWith(".png") ||
    url.pathname.endsWith(".svg") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".woff2") ||
    url.pathname.endsWith(".woff") ||
    url.pathname.endsWith(".webmanifest")
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const fetchPromise = fetch(request)
          .then(async (netRes) => {
            if (netRes.ok) {
              const cache = await caches.open(CACHE_NAME);
              cache.put(request, netRes.clone());
            }
            return netRes;
          })
          .catch(() => cached);

        return cached || fetchPromise;
      })
    );
    return;
  }

  // Other GET requests: network with cache fallback
  event.respondWith(
    fetch(request)
      .then(async (response) => {
        if (response.ok && response.type === "basic") {
          const cache = await caches.open(CACHE_NAME);
          cache.put(request, response.clone());
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});

// 4. Web Push Event Handler
self.addEventListener("push", (event) => {
  let payload = {
    title: "Ninaivo reminder",
    body: "Reminder due",
    tag: "ninaivo-reminder",
    url: "/upcoming",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    kind: "due",
    itemType: "reminder",
    requireInteraction: false,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  const isReminder = payload.kind !== "test" && (payload.itemId || payload.itemUuid);
  const requireInteraction =
    typeof payload.requireInteraction === "boolean"
      ? payload.requireInteraction
      : payload.itemType === "reminder" || payload.itemType === "meeting";

  const options = {
    body: payload.body,
    icon: payload.icon || "/icons/icon-192.png",
    badge: payload.badge || "/icons/badge-96.png",
    tag: payload.tag || "ninaivo-reminder",
    renotify: false,
    requireInteraction,
    vibrate: [150, 80, 150],
    data: {
      url: payload.url || "/upcoming",
      itemId: payload.itemId || null,
      itemUuid: payload.itemUuid || null,
      kind: payload.kind || "due",
    },
    actions: isReminder
      ? [
          { action: "done", title: "Done" },
          { action: "snooze_1h", title: "Snooze 1h" },
        ]
      : [],
  };

  event.waitUntil(
    self.registration.showNotification(payload.title, options).then(async () => {
      const clientsList = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of clientsList) {
        client.postMessage({
          type: "PUSH_RECEIVED",
          itemUuid: payload.itemUuid || null,
          itemId: payload.itemId || null,
        });
      }
    })
  );
});

// 5. Handle Subscription Rotation / Expiry
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        let applicationServerKey =
          event.oldSubscription &&
          event.oldSubscription.options &&
          event.oldSubscription.options.applicationServerKey;

        if (!applicationServerKey) {
          const keyRes = await fetch("/api/push/subscribe", { credentials: "same-origin" });
          if (keyRes.ok) {
            const data = await keyRes.json();
            if (data.publicKey) {
              applicationServerKey = urlBase64ToUint8Array(data.publicKey);
            }
          }
        }

        if (!applicationServerKey) return;

        const newSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });

        const subJson = newSub.toJSON();
        await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            endpoint: subJson.endpoint,
            keys: subJson.keys,
          }),
        });
      } catch (err) {
        console.warn("[SW] pushsubscriptionchange repair failed:", err);
      }
    })()
  );
});

// 6. Notification Click & Action Buttons Handler
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const action = event.action;

  if ((action === "done" || action === "snooze_1h") && (data.itemId || data.itemUuid)) {
    event.waitUntil(
      fetch("/api/push/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          itemId: data.itemId || undefined,
          itemUuid: data.itemUuid || undefined,
          action,
        }),
      })
        .then(async (res) => {
          if (!res.ok) {
            await self.clients.openWindow(data.url || "/upcoming");
            return;
          }
          const clientsList = await self.clients.matchAll({
            type: "window",
            includeUncontrolled: true,
          });
          for (const client of clientsList) {
            client.postMessage({
              type: "REMINDER_ACTION_DONE",
              itemUuid: data.itemUuid || null,
              action,
            });
          }
        })
        .catch(async () => {
          await self.clients.openWindow(data.url || "/upcoming");
        })
    );
    return;
  }

  const targetUrl = new URL(data.url || "/upcoming", self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientsList) => {
        for (const client of clientsList) {
          if (client.url.startsWith(self.location.origin) && "focus" in client) {
            if ("navigate" in client) {
              return client.navigate(targetUrl).then((c) => (c ? c.focus() : client.focus()));
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});

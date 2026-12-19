# M Routine: Daily Tracker (BMW M Theme)

A personal web app for daily checklist, diet tracking, weekly reminders, future reminders and a report tab. Data is stored in **Neon (Postgres)** and the app is deployed on **Vercel**. The look is inspired by the BMW M colour stripes on carbon black. No car images are used, only the colour theme.

---

## 1. Goals

- Tick off daily habits (brush at night, etc.) and diet items (eggs, 3 fruits).
- Weekly reminders tied to weekdays, and one-off future reminders with date and time.
- Every tick is saved per day, so a **Report** tab can analyse history.
- Works well on a phone (installable as a PWA) and on desktop.
- Free to run on Vercel Hobby + Neon Free.

## 2. Tech Stack

| Layer | Choice | Why |
|---|---|---|
| Framework | **Next.js (App Router) + TypeScript** | One project for UI and API, first-class Vercel support |
| Styling | **Tailwind CSS** + CSS variables | Fast, easy theming |
| Database | **Neon Postgres** via `@neondatabase/serverless` | Serverless-friendly, free tier |
| ORM | **Drizzle ORM** + drizzle-kit migrations | Light, type-safe, works well with Neon |
| Data fetching | Server Actions + SWR (optimistic UI) | Instant tick feedback |
| Charts | **Recharts** (or hand-built SVG) | Bars, lines, heatmap |
| Auth | Single-user **PIN login** (env var + signed cookie via `jose`) | The app is public on the internet, so the DB must be protected |
| PWA | `manifest.json` + service worker | "Add to Home Screen" on phone |
| Hosting | **Vercel** | Git push to deploy |

> Optional later: multi-user login with Auth.js or Clerk.

## 3. Features by Tab

### Today (home)
- Greeting and date, with a **progress ring** (e.g. 5/8 done).
- **Checklist** card: tap to tick, with a check animation.
- **Diet** card: tick items (eggs) and counter items (fruits 0/3, with +/- or three tappable pips).
- **Reminders due today** (weekly + future).
- Streak flame next to each item.

### Daily (manage)
- Add, edit, delete, reorder daily items.
- Fields: name, type (checklist or diet), target count (1 = simple tick, 3 = fruits), reminder time, active toggle.
- Starter items: *Brush at night*, *Eggs*, *Fruits (3)*.

### Upcoming (Merged Weekly + Future)
- List of upcoming work, meetings, reminders and todos.
- Filter row: **All, Today, This week, Later, Done**, with an Overdue badge.
- Type filters: **Work, Meeting, Reminder, Todo** (multi-select).
- Grouped sections: **Overdue, Today, Tomorrow, This week, Later**.
- Repeating items (daily, weekly, monthly) compute next occurrence in `Asia/Kolkata` timezone with completions tracked in `upcoming_completions`.
- Inline details with notes, full timestamp, Edit, Snooze (1h / tomorrow / 1w), and quiet Delete.
- Meeting time ranges (e.g. 3:00–3:30 PM) and nearest meeting indicator ("Next, in 45 min").
- Quick-add natural language parsing in bottom sheet (e.g. "tomorrow 4pm", "fri 10am").

### Report
- Range switch: **Week / Month / All time**.
- Cards: overall completion %, current streak, best streak, perfect days.
- Charts:
  - Daily completion % (bar or line trend).
  - Heatmap calendar (darker = more done).
  - Per-item completion bars.
  - Diet: average fruits per day vs target; egg days vs missed.
  - Best and worst weekday.
- Auto-insights, e.g. "You skip *Brush at night* most on Fridays."
- Export CSV and JSON backup.

### Settings
- Timezone (default `Asia/Kolkata`), theme intensity, PIN change, export and import.

## 4. Database Schema (Neon / Postgres)

```sql
-- Daily checklist + diet items
create table items (
  id            serial primary key,
  name          text not null,
  type          text not null check (type in ('checklist','diet')),
  target_count  int  not null default 1,      -- 1 = tick, 3 = fruits
  reminder_time time,
  sort_order    int  not null default 0,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- One row per item per day (upsert on tick)
create table daily_logs (
  id        serial primary key,
  item_id   int  not null references items(id) on delete cascade,
  log_date  date not null,                    -- the user's local date
  count     int  not null default 0,
  done      boolean not null default false,   -- count >= target_count
  updated_at timestamptz not null default now(),
  unique (item_id, log_date)
);

-- Unified Upcoming items (work, meeting, reminder, todo)
create table upcoming_items (
  id            serial primary key,
  title         text not null,
  type          text not null default 'todo' check (type in ('work', 'meeting', 'reminder', 'todo')),
  due_at        timestamptz not null,
  end_at        timestamptz,
  has_time      boolean not null default true,
  repeat        text check (repeat in ('daily', 'weekly', 'monthly')),
  notes         text,
  done_at       timestamptz,
  snoozed_until timestamptz,
  created_at    timestamptz not null default now()
);

-- Repeating item occurrence completions
create table upcoming_completions (
  id              serial primary key,
  item_id         int not null references upcoming_items(id) on delete cascade,
  occurrence_date date not null,
  completed_at    timestamptz not null default now(),
  unique (item_id, occurrence_date)
);

create table settings (
  key   text primary key,
  value jsonb not null
);

create index on daily_logs (log_date);
create index on upcoming_items (due_at);
create index on upcoming_items (done_at);
create index on upcoming_completions (item_id, occurrence_date);
create index on future_reminders (due_at);
```

**Key design decisions**
- **No daily reset job needed.** A day is just a date. A missing `daily_logs` row means "not done", and the first tick creates the row.
- **Dates are stored as local dates** (computed in the user's timezone), so "today" never shifts because of UTC.
- **Streaks and report numbers are computed with SQL** from the logs, with nothing duplicated.
- Editing an item's target later does not rewrite history, since `done` is stored per log row.

## 5. API / Server Actions

| Action | Purpose |
|---|---|
| `login(pin)` / `logout()` | Set or clear the signed session cookie |
| `getToday(date)` | Items + today's logs + due reminders in one query |
| `setCount(itemId, date, count)` | Upsert tick or counter |
| `CRUD items` / `weekly_tasks` / `future_reminders` | Manage tabs |
| `toggleWeekly(taskId, date)` | Tick weekly occurrence |
| `completeFuture(id)` | Mark reminder done |
| `getReport(range)` | Aggregates for the report |
| `exportData()` / `importData(json)` | Backup and restore |

All actions check the session cookie first.

## 6. Design System: "M Stripe on Carbon"

### Palette (taken from the reference stripes)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#08080A` | App background (carbon black) |
| `--surface` | `#111216` | Cards |
| `--surface-2` | `#1A1C22` | Raised or hover |
| `--m-light` | `#4FA3FF` | Primary accent, checklist |
| `--m-dark` | `#0B3A82` | Secondary accent, borders, gradients |
| `--m-red` | `#E4101E` | Highlights, streaks, overdue, CTA |
| `--text` | `#F3F5F8` | Main text |
| `--muted` | `#8A92A3` | Secondary text |

The signature gradient is a **three-stripe accent**: light blue, dark blue and red, set at a diagonal angle (about 60°).

### Section colours
- Checklist: light blue
- Diet: red
- Weekly: dark blue (brightened for contrast)
- Future: gradient of all three

### Visual language
- **Carbon fibre texture:** a subtle repeating CSS pattern on the body background (low opacity).
- **Diagonal M-stripe:** a thin three-colour slanted bar as the header accent, section dividers and progress-ring track.
- **Cards:** dark surface, 1px border, soft inner glow in the section colour, rounded corners (16px).
- **Checkboxes:** large (28px) skewed or rounded squares. On tick they fill with the section colour and a stripe sweeps across.
- **Progress ring:** conic gradient in the three M colours with a glowing end cap.
- **Typography:** *Barlow Condensed* (bold, uppercase, tracked) for headings and numbers, and *Inter* for body text, both through `next/font`.
- **Motion:** quick (150–250ms) ease-out transitions. Tick pulse, ring fill animation, and stripe sweep when a day hits 100%. Respect `prefers-reduced-motion`.
- **Layout:** bottom tab bar on mobile with five icons and the active tab marked by a stripe underline. On desktop, a left sidebar and a centred content column.
- **Dark only** (the M theme looks best dark), with a high-contrast text ratio.

### Accessibility
- Minimum 44px tap targets.
- Colour is never the only signal (icons and labels are used too).
- Visible focus rings in `--m-light`.

## 7. Project Structure

```
m-routine/
├─ app/
│  ├─ (app)/
│  │  ├─ today/page.tsx
│  │  ├─ daily/page.tsx
│  │  ├─ weekly/page.tsx
│  │  ├─ future/page.tsx
│  │  ├─ report/page.tsx
│  │  └─ layout.tsx            # tab bar / sidebar
│  ├─ login/page.tsx
│  ├─ actions/                 # server actions
│  ├─ globals.css              # tokens, carbon texture, stripe utilities
│  └─ manifest.ts
├─ components/                 # ProgressRing, CheckRow, CounterPips, StripeBar, charts...
├─ db/
│  ├─ schema.ts                # Drizzle schema
│  ├─ index.ts                 # Neon client
│  └─ seed.ts                  # starter items
├─ lib/                        # auth, dates/timezone, report queries
├─ drizzle.config.ts
├─ middleware.ts               # protect routes
└─ PLAN.md
```

## 8. Reminders and Notifications

- **Phase 1 (in-app):** while the app is open, due reminders show a banner and optionally a browser notification.
- **Phase 2 (true push):** PWA + Web Push. Note that **Vercel Hobby cron runs at most once per day**, so exact-time push needs either an external free scheduler (e.g. cron-job.org hitting an API route) or a Vercel Pro plan. This is an honest limitation to decide on later.

## 8.1 Background Music

- **Audio Asset:** `public/audio/ninaivo-theme.mp3` (~1.34 MB, lightweight for mobile data, loaded with `preload="metadata"`).
- **Single Mount:** Mounted once in root layout (`app/layout.tsx`) so audio continues seamlessly across tab switches and never restarts.
- **Autoplay Handling:** Browser autoplay block is caught silently with zero popups or errors. Playback automatically starts on first user interaction anywhere in the app (e.g. first PIN keypad tap on login).
- **Volume & Fading:** Default volume `0.4`, fading in over 1.5s and fading out over 0.5s. Respects `prefers-reduced-motion` with instant transitions.
- **Background Protection:** Sound stops immediately when the user leaves the app (`visibilitychange` / `document.hidden`, `pagehide`, and `window.blur`). Automatically resumes when the app becomes visible again, only if not muted.
- **No Media Session Controls:** Clears `navigator.mediaSession` metadata and sets playback state to `'none'` to prevent unwanted lock-screen or notification tray controls.
- **Mute Control:** Icon button immediately left of the Settings gear in the header (`Volume2` / `VolumeX`). State persisted in `localStorage` (`"ninaivo-muted"`). When muted, audio never plays, including on first interaction. Minimum 44px tap target.

## 8.2 Backup and Restore Specification

### JSON Format (`v1`)
Backups are exported in authenticated streaming mode via `/api/backup/export` as `ninaivo-backup-YYYY-MM-DD-HHmm.json`.

```json
{
  "app": "ninaivo",
  "version": 1,
  "exportedAt": "2026-10-31T23:30:00.000Z",
  "timezone": "Asia/Kolkata",
  "counts": {
    "items": 3,
    "dailyLogs": 12,
    "upcoming": 5,
    "completions": 2,
    "settings": 2
  },
  "data": {
    "items": [
      {
        "id": 1,
        "name": "Brush at night",
        "type": "checklist",
        "targetCount": 1,
        "reminderTime": "22:30:00",
        "sortOrder": 0,
        "active": true
      }
    ],
    "dailyLogs": [
      {
        "id": 10,
        "itemId": 1,
        "logDate": "2026-10-31",
        "count": 1,
        "done": true
      }
    ],
    "upcoming": [
      {
        "id": 4,
        "title": "Weekly Strategy",
        "type": "meeting",
        "dueAt": "2026-11-02T09:30:00.000Z",
        "endAt": "2026-11-02T10:00:00.000Z",
        "hasTime": true,
        "repeat": "weekly",
        "notes": "Bring metrics",
        "doneAt": null,
        "snoozedUntil": null
      }
    ],
    "completions": [
      {
        "id": 2,
        "itemId": 4,
        "occurrenceDate": "2026-10-26",
        "completedAt": "2026-10-26T10:00:00.000Z"
      }
    ],
    "settings": {
      "timezone": { "tz": "Asia/Kolkata" },
      "last_backup_at": { "date": "2026-10-31T23:30:00.000Z" }
    }
  }
}
```

### Security & Privacy Rules
- Secrets are **never** included: PIN hashes, session keys, and sensitive environment variables are strictly filtered out during export and ignored during restore.

### Migration & Versioning (Handling Version 2)
- Current parser accepts `version <= 1`.
- When `version: 2` is released in the future:
  1. The schema validator will support `version: 2`.
  2. For legacy `version: 1` files, an in-memory upgrade adapter function (`migrateV1ToV2(payload)`) will transform v1 structures to v2 before running the restore transaction.
  3. If a user tries to restore a file with `version > APP_SUPPORTED_VERSION`, the app refuses gracefully: *"This backup was created by a newer version of Ninaivo (v<version>). Please update the app to import it."*


## 9. Environment Variables

```
DATABASE_URL=postgres://...neon.tech/...?sslmode=require
APP_PIN_HASH=<bcrypt hash of your PIN>
SESSION_SECRET=<random 32+ chars>
TZ_DEFAULT=Asia/Kolkata
```

Set these in `.env.local` for development and in the Vercel project settings for production. Never commit them.

## 10. Build Phases & Status

| Phase | Deliverable | Status |
|---|---|---|
| **Part A** | **Critical Bug Fix:** Resolve disappearing items on Snooze; move `due_at` forward (+1h or Tomorrow) and keep visible with "Snoozed" badge; restore erroneously hidden items | **Completed** |
| **Part B** | **Recycle Bin & Safety:** Soft delete (`deleted_at`), Settings Recycle bin modal with count badge, Restore / Delete forever / Empty bin / Auto-clean, 5-second Undo snackbar | **Completed** |
| **Part C** | **New Diet Tab:** 5-tab bottom bar (Today, Daily, Upcoming, Diet, Report); "Daily diet" & "Food list" views; `food_items` & `food_logs` tables; backup schema v2 | **Completed** |
| **Part D** | **Offline-First & Data Safety:** Merge-only sync, persistent storage request (`navigator.storage.persist()`), storage status in Settings, local IndexedDB snapshots | **Completed** |
| **Part E** | **Tests & Verification:** 27 unit tests + 12 Playwright E2E mobile tests across 360, 390, 430px viewports passing; manual checklist | **Completed** |

## 11. Database & Schema State (Singapore Region)

Active Neon Database: `neondb` inside Neon project `orange-shadow-20580025` in `aws-ap-southeast-1` (Singapore, Postgres 18).
(Note: a stale copy named `ninaivo` from 2026-11-01 also exists in the same project and is unused.)
- `items`: Daily checklist and daily diet targets with `type`, `target_count`, `active`, `deleted_at`.
- `daily_logs`: Upserted log per item per date with `count`, `done`, `deleted_at`.
- `upcoming_items`: Meetings, reminders, todos with `due_at`, `end_at`, `has_time`, `repeat`, `snoozed_until`, `is_test`, `test_run_id`, `deleted_at`.
- `upcoming_completions`: Completion records for repeating upcoming items.
- `food_items`: Freeform meals/foods with `category`, `note`, `deleted_at`.
- `food_logs`: Daily food logs with `food_id`, `log_date`, `count`, `deleted_at`.
- `push_subscriptions`: Web Push subscriptions per device (`endpoint`, `p256dh`, `auth`, `device_label`, `last_success_at`, `failure_count`).
- `reminder_notifications`: Idempotent dedup log keyed by `(item_uuid, occurrence_at, kind)` so no reminder is sent twice and repeats/snoozes get new keys.
- `settings`: Key-value settings (`auto_clean_bin`, `last_backup_at`, `notify_10min_before`, `app_pin_hash`).

## 12. Push Notifications Architecture

- **Protocol:** Standard Web Push with VAPID keys (`web-push`). Server keys: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (public key served at runtime via authenticated `GET /api/push/subscribe` — no build-time `NEXT_PUBLIC_` mismatch possible; private key never leaves the server).
- **Service Worker (`public/sw.js`, cache `ninaivo-v4`):**
  - Served with `Cache-Control: public, max-age=0, must-revalidate` and `Service-Worker-Allowed: /`; uses `skipWaiting()` and `clients.claim()`.
  - Handles `push` events with `/icons/icon-192.png`, monochrome `/icons/badge-96.png`, unique `tag` (`ninaivo-<id>-<occurrenceTs>-<kind>`), `renotify: false`, `requireInteraction: true` for `reminder` and `meeting` types, concise body (`"Meeting at 4:00 PM"`), and `Done` / `Snooze 1h` actions.
  - Handles `pushsubscriptionchange` by automatically resubscribing and POSTing the new subscription to `/api/push/subscribe`.
  - Handles `notificationclick`: actions call authenticated `POST /api/push/action` (opening the app if session expired); body tap opens/focuses `/upcoming?expand=<uuid>`.
  - Broadcasts `PUSH_RECEIVED` to open windows so `InAppReminderBanner` never duplicates an already-delivered push.
- **Self-repair (`components/PwaRegister.tsx`):** On every app open (when online & permission `granted`), quietly verifies the browser push subscription matches the server record and resubscribes/saves if missing.
- **Settings Notifications Section (`components/NotificationsSection.tsx`):** Permanent card in Settings (header stays **logo + name | mute + settings**). Shows live permission, service worker state, subscription (masked host), and last server push HTTP status + time. Buttons: **Enable notifications**, **Send test notification**, and **Resubscribe**, plus the optional **Also remind me 10 minutes before** switch (off by default) and device list with **Remove**.
- **Quiet Scheduler Health Check:** `settings.last_scheduler_run` records the exact server run timestamp (`lastRunAt`, `source`, counts). Settings displays **`Scheduler last ran: N min ago`**, with a quiet warning line if missing or older than **5 minutes** (no popups).
- **Two-Path Scheduler (`POST` / `GET /api/cron/send-reminders`):**
  - Protected by `Authorization: Bearer <CRON_SECRET>` using constant-time `crypto.timingSafeEqual`.
  - **Path 1 — Exact-time delayed push (optional Upstash QStash, `lib/qstash.ts`):** When `QSTASH_TOKEN` and `APP_URL` are configured, creating, editing, syncing, or snoozing a timed reminder schedules a one-off delayed `POST /api/cron/send-reminders` (`{ itemUuid, source: "qstash" }`) at the exact due timestamp (free tier: **500 messages/day**). Silently skipped if not configured.
  - **Path 2 — Every-minute fallback sweep (`cron-job.org`):** Free external trigger calling `POST https://ninaivo.vercel.app/api/cron/send-reminders` every minute with `Authorization: Bearer <CRON_SECRET>`. Free schedulers may still delay up to ~1 minute. Fallback triggers: `.github/workflows/send-reminders.yml` (~5 min) and `vercel.json` daily cron (`0 3 * * *`).
  - **60-minute sweep window:** Sends every timed reminder due in the last **60 minutes** not yet logged in `reminder_notifications` (skips done, deleted, no-date, and all-day items). Unique key `(item_uuid, occurrence_at, kind)` ensures zero duplicates even if both QStash and the sweep fire together.
  - **Missed-reminder behavior (`MissedRemindersGuard.tsx` + `/api/push/missed`):** Reminders older than 60 minutes are NOT pushed late. When the app opens or returns to the foreground, any un-notified overdue timed reminder shows as an in-app banner plus **one** summary notification (`"2 missed reminders"`), deduplicated per session.
  - Logs HTTP push status codes (`201`, `401/403`, `404/410`, `413`, `429`) in `push_subscriptions` and auto-removes dead `404`/`410` subscriptions. Never logs keys or full endpoints.
- **Android Checklist:** Install PWA from Chrome → Settings → Notifications → Enable → Battery set to **Unrestricted** for Chrome & Ninaivo → Allow notification channels → Disable Do Not Disturb during test → Swipe app away from recents (**never Force-stop**, because Android blocks all pushes to a force-stopped app until reopened).
- **Offline Interaction:** Reminders created/edited/snoozed with a time call `syncEngine.queueLocalWrite(..., { immediate: true })` so they sync immediately instead of waiting for the 2-second debounce. True offline reminders only notify once synced to the server.
- **iOS Note:** Web Push on iOS requires installing Ninaivo to the Home Screen on iOS 16.4+.

## 13. Security Layer & No-Delete Protections

- **Auth & Sessions:** `SESSION_SECRET` required (no hardcoded fallback); no default PIN or hardcoded bcrypt hash. Custom DB PIN hash overrides ENV PIN completely. Login (`app/actions/auth.ts`) locked out after 5 failed attempts per IP (15-min window). All API routes and Server Action reads/writes check `isUserAuthenticated()` (except cron which checks `CRON_SECRET`). Cookies are `httpOnly`, `sameSite=lax`, `secure` in production, 30-day expiry.
- **Validation & Limits:** Zod schemas on all push/sync/backup inputs, parameterized Drizzle queries only, 2 MB / 200-entry limit on `/api/sync/push`, max 25 tombstones per push batch (bulk-wipe protection). Secrets and PIN hashes are stripped from Settings reads, exports, and sync pull/push.
- **Security Headers (`vercel.json`):** CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, HSTS, `Permissions-Policy`.
- **Database No-Delete Trigger:** `trg_prevent_hard_delete` (`BEFORE DELETE`) on `items`, `daily_logs`, `upcoming_items`, `upcoming_completions`, `food_items`, and `food_logs` blocks any plain `DELETE` unless `SET LOCAL app.allow_purge = 'on'` is executed inside an explicit transaction (`permanentDeleteBinItem`, `emptyBin`, and confirmed backup `replace` mode only). Soft deletes (`UPDATE ... SET deleted_at = now()`) remain allowed everywhere.
- **Neon PITR:** `history_retention_seconds = 21600` (6 hours).

## 14. Background Music Storage, Cache Versions & Offline Rules

- **Audio file:** `public/audio/ninaivo-theme.mp3` (**1.34 MB** — under 3 MB, no re-encoding required).
- **Two-layer offline storage:**
  1. **Service worker dedicated audio cache (`ninaivo-audio-v1`):** Kept separate from the app shell cache (`ninaivo-v5`) so shell/app updates never evict the cached MP3. Serves RFC-compliant HTTP `206 Partial Content` Range requests (`Content-Range`, `Accept-Ranges: bytes`, clamped end and suffix ranges) so seeking and looping work offline.
  2. **IndexedDB `media` store (Dexie schema v3, `lib/media-cache.ts`):** Keyed by `"ninaivo-theme"` with `version: "v1"`. Downloaded once when idle online (`requestIdleCallback` / delayed fallback, never blocking first render). On subsequent launches, `<audio>` plays directly from `URL.createObjectURL(blob)` with zero network requests. Old object URLs are revoked cleanly on replace/unmount. Bump `AUDIO_VERSION` when replacing the MP3 so devices download the new version once.
- **Persistence & fallback:** Requests `navigator.storage.persist()` silently. Quota/private-mode errors fall back silently to `/audio/ninaivo-theme.mp3`.
- **Playback rules (unchanged):** Single `<audio>` in root layout, loop enabled, default volume `0.4`, fade in 1.5s / fade out 0.5s, starts on first interaction if autoplay blocked, mute state persisted in `localStorage` (`ninaivo-muted`), pauses immediately on `visibilitychange` / `pagehide` / `blur`, clears Media Session metadata (no lock-screen controls).
- **Whole-app offline & auto-sync:** Shell precaches `/`, `/login`, `/today`, `/daily`, `/upcoming`, `/diet`, `/report`, `/settings`, manifest, icons, badge, fonts (`.woff2`), JS, and CSS. No manual "Sync now" button — auto-sync runs on app start, `online`, `visibilitychange`, after local writes (immediate for timed reminders, 2s debounce otherwise), and every 60s while visible. Export backup falls back to local IndexedDB when offline. Settings displays `"Music saved for offline use"` (or `"Not saved yet"`). Logout, login, and SW cache updates never clear IndexedDB or stored music.

## 15. Deployment Steps (Neon + Vercel)

1. Create a Neon project and copy the **pooled** connection string.
2. Push the code to GitHub.
3. Import the repo in Vercel, add the env vars from section 9.
4. Run `drizzle-kit push` (or migrate) against the Neon database, then run the seed.
5. Deploy, open the URL on your phone and choose **Add to Home Screen**.

## 12. Risks and Notes

- **Cold starts:** Neon free tier sleeps when idle, so the first load after a break can take about a second. This is fine for personal use.
- **Timezone bugs:** always compute "today" in the user's timezone, not the server's (Vercel runs in UTC).
- **Security:** the PIN gate and signed cookie are enough for one person. Add rate limiting on login.
- **Backups:** keep the export button, and Neon also offers point-in-time restore on the free tier within a short window.

## 13. Decisions to Confirm

- [ ] Single-user PIN login (default) or full accounts?
- [ ] Fruits as one counter (0/3) or three separate ticks?
- [ ] Is in-app reminder only OK for v1, with true push later?
- [ ] Timezone: Asia/Kolkata?

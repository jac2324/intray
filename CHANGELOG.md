# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This is a single-user personal app rather than a published library, so
versioning here is a convenience for tracking history, not a strict semver
compatibility contract.

## [Unreleased]

## [1.1.0] - 2026-12-16

### Added
- **Automatic backups.** The server saves an encrypted snapshot of the
  database to `data/backups/` on every start-up (before any upgrade touches
  it; last 5 kept) and once a day (last 14 kept), using `VACUUM INTO` so it
  is safe while the app is in use. Each snapshot is checked — encrypted,
  opens with the key, passes an integrity check — before it is kept. The
  Review tab shows when the last one was taken. README has restore steps.
- **Automated tests** (`npm test`, using Node's built-in test runner — no new
  dependencies). They run the real server against a throwaway encrypted
  database, never `.env` or `data/`. Covers upgrading a database made by
  1.0.0 with every row intact, encryption on disk, the clarify flow, voice
  notes, actions and sign-in. GitHub now runs them on every push, before
  the Docker image is built. The server's start-up file was split
  (`index.js` → `app.js`) so the tests can use the exact same app.
- **History for "done in under 2 minutes".** Answering "Yes — do it now" in
  the clarify flow used to delete the inbox item with no trace. It's now
  kept as an already-completed action: it shows in "Recently completed" on
  Next Actions with a `2-min` tag (Undo reopens it as an ordinary next
  action), and the Review tab lists everything done this way since your last
  completed review. Items processed this way before this change were not
  recorded and can't be recovered. Adds a `quick_done` column to `actions`
  through the existing start-up migration; existing rows get 0.
- Editing project name/outcome, and action text/context/project, in place —
  previously these could only be set at creation time.
- "Recently completed" on the Next Actions view is now uncapped (previously
  the last 10 only), sorted newest-first, and shows each item's completion
  date and project — still collapsible, still with per-item Undo.
- Actions inside an expanded project card can now be completed, edited, and
  deleted directly, not just added.
- **Nested sub-actions**, arbitrarily deep: expand any Next Action to add,
  complete, edit, or delete smaller steps underneath it. A sub-action has
  its own context (independent of its parent's) but always inherits its
  parent's project; deleting a parent warns before cascading to its whole
  subtree. Reachable from the Next Actions list, from within a project
  card, and — via a new "attach to an existing action" picker in the
  clarify flow's final step — directly from Inbox processing, without
  adding a new question to that flow.
  Completed sub-actions move to "Recently completed" like anything else,
  grouped under their parent's full breadcrumb path (e.g.
  "Renovate Bathroom › Get quotes") even if that parent isn't done yet.
- A free-text **notes** field on any action (top-level or nested), edited
  in the same form as text/context/project; a small indicator shows when
  an action has notes without needing to open edit mode.
- `NEW_USER_SETUP.md`: a condensed walkthrough for someone else standing up
  their own separate instance, linked from the top of the README.
- **Due dates** on projects and actions (any depth), set via the edit form.
  Stored as a plain `YYYY-MM-DD` date rather than a timestamp, to avoid
  timezone-related off-by-one display bugs. A due-date chip turns
  rust-colored once it's past due and the item/project is still open.
  Also fixes stalled-project detection along the way: a project whose root
  action is done but still has an open sub-action underneath it is no
  longer considered stalled (previously only checked root-level actions).

- **Voice notes**: a mic button on the capture bar records a short audio
  note (tap to start, tap to stop, auto-stops at 2 minutes) into the Inbox,
  with a play button and its length. Processing one works like any inbox
  item, except you type what it means (it isn't transcribed — nothing leaves
  your server). A **"Keep this recording"** checkbox, off by default, decides
  whether the audio is deleted or archived; archived recordings live in a
  collapsible **Saved recordings** section at the bottom of the Inbox view,
  labeled with what each became. Recordings are stored in the encrypted
  database. Recording is queued on the device first and uploaded from there,
  so a note made with no connection shows as "waiting to sync" and uploads
  on its own later (surviving app restarts), with an idempotency key so a
  retried upload can't create a duplicate. Requires HTTPS for microphone
  access — see "Voice notes" in the README for the Tailscale Serve setup.
- **Off-site copies.** A PC can fetch the newest automatic backup every day
  into a folder that syncs off-site (`scripts/pull-offsite-backup.cjs`, run
  by Task Scheduler). It uses an SSH key locked on the server to a single
  command that sends the newest snapshot (`scripts/offsite-send.sh`,
  installed with `scripts/offsite-allow-key.sh`), refuses anything that
  isn't an encrypted snapshot, never overwrites, and pops up a warning if
  the fetch fails or the server's backups have stopped. See "Off-site
  copies" in the README.
- **One-command update** for the server: `bash scripts/deploy.sh` counts
  your data, stops the app, copies `data/` to a dated backup folder, pulls,
  rebuilds, then counts again and only says "All good" if nothing changed
  (it restarts the old version if the update fails part-way). The running
  version (commit and date) is shown at the bottom of the Review tab. See
  "Updating" in the README.
- **Completed projects** list at the bottom of the Projects tab (newest
  first, collapsible), each with a **Reopen** button. "Mark project
  complete" now asks first, and says how many open actions the project
  still has (they stay in Next Actions).
- **`INSTANCE_LABEL` setting.** A label such as `TEST COPY` in `.env` is
  shown as a red banner on every screen (including the sign-in page) and
  in the tab title, so a test or old copy can't be mistaken for the real
  one.

### Changed
- **Easier to use on a phone.** Edit, delete and sub-action buttons are now
  full-size (44 px) tap targets. Action rows put the checkbox and the text
  on one line and the details and buttons on the next, so long text no
  longer drops below the checkbox; long project names are shortened with
  "…".
- **Deletes take two taps.** Deleting an action, a Someday item or a saved
  recording, and removing a Waiting For item, now turns the button into a
  red "Delete?" (or "Remove?") first; a second tap does it, and it goes
  back by itself after 4 seconds. An action with sub-actions says how many
  will go with it.
- **The lists refresh when you come back to the app** (or the phone comes
  back online), so changes made on another device show up without
  reloading.
- **Opening the app with no connection** now shows a "Can't reach Intray"
  screen with the capture box, instead of "Loading your system…" forever.
  Captures wait on the device as usual, and the lists load by themselves
  once the server can be reached.

### Removed
- `intray-gtd.jsx`, the original 1,250-line browser-storage prototype. It
  stays in the git history (it was never part of the running app).

### Security
- **`BIND_ADDRESS` option (Docker).** Set `BIND_ADDRESS=127.0.0.1` in
  `.env` to open port 3000 only to the server itself, behind Tailscale
  Serve; unset keeps today's behaviour (every address). `/api/auth/status`
  now also says whether the connection counts as HTTPS.
- **Pinned dependency versions.** The Docker image now installs with
  `npm ci` from `package-lock.json`, so the Pi builds exactly the versions
  that were tested instead of whatever is newest that day. Security
  updates: Express 4.22.3 (with qs 6.16.3), body-parser 1.20.9,
  proxy-addr 2.0.8, plus development-only tools (concurrently,
  shell-quote, semver, source-map-js). Still reported: Vite 5's
  development server (moderate/high). It isn't used by the Pi or included
  in the image (only `vite build` runs), and the fix is the Vite 8 major
  upgrade, left for a separate change.
- **Limit on password guesses.** 10 wrong passwords from one device within
  15 minutes locks that device out for the rest of the 15 minutes (50 in
  total pauses all logins); both login screens say how long to wait.
- **Login cookie marked `Secure` behind HTTPS** (Tailscale Serve), so it is
  never sent over plain HTTP there.
- **Browser security headers** on every response: a Content-Security-Policy
  allowing only the app's own files (the login page's one inline script
  carries a per-response nonce), plus nosniff, frame denial, no-referrer and
  a Permissions-Policy allowing only the microphone.
- The Review tab warns in red when no `AUTH_PASSWORD` is set.
- **The data folder is now private to its owner.** On start-up the server
  makes `data/` owner-only (`700`) and the database, its working files,
  `.session-secret` and the automatic backups owner-only (`600`), and
  anything it creates later is private too. Before, depending on how the
  folder was set up, other accounts on the server could read the
  login-cookie secret or replace files. Other files in `data/` are left
  alone. `scripts/deploy.sh` likewise makes `.env` (which holds the
  database key) and every `~/intray-backup-*` folder owner-only.

### Fixed
- **Service worker made safe for HTTPS.** It used to serve its stored
  copy of the page first, so after an update the phone kept showing the
  old version (or a blank page once the old files were gone), and it could
  store the login page in place of the app. Now it asks the server for the
  page first and uses its copy only when the server can't be reached; it
  never stores the login page or anything marked `no-store`; it fetches a
  new version's files and deletes old ones; and an older cache is dropped.
  The server now marks the login page and all `/api` responses `no-store`,
  the app page `no-cache`, and Vite's hashed files as cacheable for a year.
- **The server now refuses bad values instead of storing them.** An action
  could be given a status like "banana" (making it vanish from every list),
  blank text, a project that doesn't exist, or an impossible due date such
  as 2026-02-30; text sent as a number or list caused a 500. Every route now
  checks its input (`server/src/validate.js`) and answers 400 with a
  readable message, changing nothing. Processing an inbox item checks the
  whole request before touching anything. The app's own buttons never sent
  such values; this guards against bugs and stray requests. Typed captures
  may be up to 20,000 characters, so a long one is never dropped.
- Editing an action that had no context silently gave it the first context
  ("Calls"). It now keeps "no context", and every context picker has a
  **No context** choice, so a context can also be cleared.
- **Typed captures could be lost.** If the phone couldn't reach the server
  (VPN dropped, Pi rebooting), a typed capture was cleared from the box and
  then thrown away with only a brief error. Typed captures now go through
  the same on-device queue as voice notes: they show in the Inbox at once,
  are labelled "waiting to sync" if they're still waiting after a moment,
  survive closing the app, and upload automatically when the server is
  back. Each carries an id the server remembers (new `capture_receipts`
  table, pruned after 90 days) so a retried upload is never added twice,
  even if the original was already processed.
- Actions belonging to a completed project showed a blank project label in
  Next Actions; they now show the name, marked "(completed)". Editing such
  an action no longer quietly removes its project.
- Completing an action hid any of its sub-actions that were still open:
  they were only reachable by expanding the parent, which no longer
  appeared in any list (the tab badge still counted them). Such sub-actions
  are now listed directly in Next Actions and in their project, labelled
  "under: Parent (done)". Editing a sub-action no longer offers a project
  picker, since its project always follows its top-level action.
- Moving an action to another project left its sub-actions on the old
  project, which threw off the project filter and stalled-project warnings.
  The whole subtree now moves with it, and a projectId sent for a sub-action
  is ignored (it always follows its top-level action). On first start-up
  after this update, any sub-actions already stranded this way are moved
  back onto their top-level action's project (only `project_id` changes;
  nothing is added or removed, and the start-up backup is taken first).
- The server's error handler reported every middleware error as a 500,
  including client errors like an oversized request body (413). It now keeps
  the original 4xx status.
- Sessions were invalidated by any server restart (container recreate,
  redeploy, host reboot) because the signing secret was regenerated in
  memory each boot. It's now persisted to `data/.session-secret` and
  session length extended to 180 days — logging in once is enough.
- Mobile bottom tab-bar labels ("Next Actions", "Waiting For", etc.) could
  visually overlap the neighboring tab. Root cause was a CSS source-order
  bug: the `@media (max-width: 767px)` overrides for `.tab-btn` were
  declared *before* the always-on base rule, so the base rule's
  `font-size`/`padding` were silently winning at every width, leaving far
  less room than intended. Reordered the stylesheet so the responsive
  overrides actually apply; all six labels now render in full on one line
  with no truncation, wrapping, or overlap.

## [1.0.0] - 2026-08-17

Initial release — full-stack rebuild of the `intray-gtd.jsx` browser-storage
prototype into a real, deployable app.

### Added
- Express + SQLite backend, database encrypted at rest via
  `better-sqlite3-multiple-ciphers` (`PRAGMA key` set before any other
  query). REST API covering inbox, actions, projects, waiting-for,
  someday/maybe, contexts, and weekly review state.
- React + Vite frontend adapted from the prototype's UI, copy, and "field
  notebook" design tokens, now backed by the API with optimistic capture.
- Mobile-first responsive layout: fixed bottom tab bar under 768px width,
  top row above it, 44px tap targets.
- PWA manifest, generated icon set, and a minimal caching service worker
  for home-screen install.
- Optional session-cookie authentication gated by `AUTH_PASSWORD`, with a
  standalone login page served before any API/UI access when set.
- Multi-stage `Dockerfile` and `docker-compose.yml` mounting `/data` as a
  volume, for a `docker compose up` deployment.
- `README.md` covering both quick-start paths, `DB_ENCRYPTION_KEY`
  generation and loss warnings, backup/restore, `AUTH_PASSWORD` guidance,
  and Tailscale-first / reverse-proxy-fallback options for remote phone
  access.
- MIT `LICENSE`.
- GitHub Actions workflow (`docker-build.yml`) that builds the Docker image
  on every push/PR and publishes it to GHCR from `main`.

### Fixed
- Dockerfile base image bumped from `node:20-slim` to `node:22-slim` after
  discovering `better-sqlite3-multiple-ciphers` requires Node ≥22 — on
  Node 20 the native module loaded a mismatched prebuilt binary and the
  container segfaulted immediately on every start.

### Changed
- Pinned GitHub Actions bumped to their latest major versions
  (`actions/checkout` v7, `docker/setup-buildx-action` v4,
  `docker/login-action` v4, `docker/metadata-action` v6,
  `docker/build-push-action` v7), resolving a Node 20 runner deprecation
  warning from the first CI run.

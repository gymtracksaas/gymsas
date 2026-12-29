# Announcement API notes

Request and response shapes:
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml).

## Reading

`GET /announcements` returns the active total, `unread` and the latest 20 announcements,
newest first. `GET /announcements/count` returns the totals for the bell. Both also carry
the [notification items](notifications.md) of the caller.

- Any active staff member of an active organization can read. No role permission is
  needed, but a custom role still needs `RBAC_CUSTOM_ROLE_ACTIONS` to activate at least
  one action.
- Future, expired and withdrawn rows are excluded.
- Owners see every active announcement of their organization. Other staff see each one
  once while its audience includes them now: everyone, one of their current sites, their
  current custom role, or their own staff membership.
- `receivesAnnouncement` in `apps/api/src/announcements/announcement-audience.ts` owns
  this rule for the feed, the count, the workspace summary and the recipient count. The
  policies on `app.announcements` enforce it again.
- Both reads return `importantAnnouncement` (the newest authorized active important one,
  or null) and `refreshAfterMs` when an active announcement expires, including beyond the
  first page.

## Readings

`POST /announcements/{id}/read` with `{"read":true}` records that the caller opened the
text of an announcement they can receive now.

- It is safe to repeat: `app.announcement_reads` holds one row per announcement and staff
  membership with the first time, and has no update or delete grant. The caller never
  names the person.
- An announcement that is unknown, withdrawn, expired, outside the audience or not
  tracked is `404`, unless the caller already read it.
- `unread` counts every tracked active announcement the caller has not read, also beyond
  the 20 listed. `read` is null when readings are not tracked. Announcements published
  before migration `20261224072227` have `reads_tracked = false` and are never unread.
- `GET /announcements/history` returns `readings: { recipients, read }`, or null when not
  tracked. `GET /announcements/{id}/readers` is Owner-only and lists current recipients
  in pages: not read first, then readers by time.
- Both use the audience as it is now. An Owner, a deactivated person or a person who left
  the audience is neither counted nor listed, even with a stored reading.
- Database policies let a person see only their own readings, and an Owner those of the
  gym. Readings are personal data about staff and never appear in logs.

## Publishing

Publishing, withdrawing, history, readers and recipient counts are Owner-only; every
other role gets 403.

- `POST /announcements` takes a UUID `Idempotency-Key`, a trimmed title (1–150) and body
  (1–4000), `priority` (`normal` by default, or `important`), an audience and an optional
  expiry. Replaying the same key, author and content returns the original ID, even after
  withdrawal. A conflicting reuse is 409.
- `audience` is `{"kind":"everyone"}`, or `sites`, `roles` or `people` with 1–100 distinct
  `ids` of the selected organization. People are staff membership IDs, never an Owner,
  and need at least one active person. A foreign or unknown ID is a 400 and nothing is
  saved.
- The audience is stored as chosen and followed live: a person who gains the role or site
  receives the active announcement, and a person who loses it stops.
- The older Manager role is not a custom role, so `roles` never reaches Manager accounts;
  choose `people` for them.
- The earlier `siteIds` field still works without `audience`; omitted or null means
  everyone. History keeps `siteIds` for a `sites` announcement, otherwise null. A stored
  row without `audience_kind` is an everyone or a site announcement.
- `GET /announcements/recipients?kind=&ids=` returns `{ recipients }`, the active staff who
  would receive it now, without Owners and deactivated people, with the same validation.
- History accepts `limit` and `offset`, includes withdrawn and expired messages, and
  returns `audience: { kind, targets }` with current names. People also carry their email.

### Expiry and withdrawal

- `expiresAt` is a future UTC ISO instant with milliseconds, entered in Casablanca time.
  The web server resolves the local minute for the preview, rejects ambiguous or missing
  times, and formats history with the same rules. Confirmation submits the previewed
  instant. Expiration is exclusive.
- `POST /announcements/{id}/withdraw` requires `{"confirm":true}`. Repeating it keeps the
  first timestamp.
- Each transition writes one audit event, without message text, in the same transaction.

## Refresh in the browser

`apps/web/src/lib/announcements/schedule.ts` owns the timing.

| State | Next refresh |
| --- | --- |
| Normal delivery | 5 minutes after the last answer, or the earliest expiry if sooner |
| After a failed read | 60 seconds, or the earliest expiry if sooner |
| Live delivery, synchronized | Only the earliest expiry |

One timer runs per visible tab. It reads the feed when the bell is open and the summary
when it is closed. Normal (degraded) delivery is the default, because
`NEXT_PUBLIC_ANNOUNCEMENT_REALTIME` is unset.

### First data and return to a tab

- Every selected-workspace projection carries `announcementSummary`, the count body with
  the same rules, or `null` where the count route would refuse. It seeds the badge and
  the home banner without a count request.
- A `null` summary clears the bell like a denial. A missing or malformed one requests the
  count once at mount. Pages without a projection request the count after workspace
  verification.
- The seed's expiry is kept as an absolute browser deadline. Two projections are the same
  only when total, unread numbers, important message content and that deadline (within one
  second) match, so fresher data replaces the kept one.
- A hidden tab pauses its timer and keeps its data and deadline. A return within 60
  seconds with an unchanged session resumes it without an extra request. A later return
  waits for the shell's [access check](organizations.md#access-check) and resumes only
  when it confirms the same workspace. Pages without a fingerprint, or with a changed
  one, reload.

### When content is hidden

- After the earliest expiry has passed, a local change or a feed retry, the bell hides the
  important message until a fresh summary arrives.
- A transient feed failure can fall back to the count. An authorization denial clears
  protected content without falling back.
- Each opening of the bell requests the feed and shows a loading state until the API
  verifies current access. Closing discards the list and keeps the refresh deadline.
- A changed browser session invalidates visible messages and pending responses. Only the
  latest important message is kept for the home banner.

### Local changes

- Opening the bell records nothing. Opening a text sends one write and updates the number
  at once. A failed write restores the unread state, so the next opening tries again. The
  bell reads again after a write only when another answer arrived or was pending. A page
  restored from browser history never brings back an older number.
- After a confirmed publication or withdrawal, the tab posts a hint on the
  `gymtrack-announcement-hints` `BroadcastChannel`: type, organization ID and sender ID,
  never announcement text. Other tabs ignore their own, foreign or malformed hints,
  coalesce the rest for 250 ms and act at most once every 3 seconds. Each refresh still
  checks the session revision and server authorization. Hints grant nothing and do not
  replace polling.

## Private Realtime channel

With `NEXT_PUBLIC_ANNOUNCEMENT_REALTIME=private-broadcast`, each tab subscribes once per
verified session revision and organization to the private topic
`announcements:<organization id>:<auth user id>`. Set it only after the reviewed migration
is applied and Supabase private channels are enabled.

**Authorization**

- The `realtime_auth.announcement_channels` projection has `FORCE ROW LEVEL SECURITY`
  scoped by `auth_user_id = JWT sub`. It enforces the completed credential generation and
  `iat > invalid_before` against signed claims, and keeps access for users without a
  credential gate. Session limits are checked by the
  [session policies](../agents/architecture.md#session-expiry).
- No `SELECT` policy uses a `SECURITY DEFINER` helper, `authenticated` has no grant on
  `app.*` or `private.*`, and `realtime.messages` has no `INSERT` policy.
- Triggers on `app.staff_memberships`, `app.organizations` and `private.credential_gates`
  maintain it.

**Events**

- Every event is an empty `{}` `announcements.changed` hint. It never carries text, its
  payload is ignored, and it only triggers one authorized read, coalesced for 250 ms.
- Publication and withdrawal notify only Owners and eligible staff in the audience. Access
  changes (site assignment, role, revocation, suspension, credential gate) notify the
  affected channels, so protected banners clear at once.

**Connection**

- When a connection becomes live after the last verified sync, the bell invalidates earlier
  requests, detaches any count in flight and does exactly one authorized read.
- Any failure, closure, timeout, or missing token or user ID returns the tab to normal
  delivery. Failed channels are removed. Visible tabs retry after 2 seconds, doubling to at
  most 30, or when the browser comes back online. Hidden tabs wait until visible.
- A missing or rejected token, or a client that did not load, releases the subscription
  until the bell subscribes again.
- A subscription ends at once when the session revision changes, protected state is lost or
  a logout form is submitted. An ordinary remount keeps it for 1 second.
- The Supabase browser client loads on demand, only when Realtime is enabled.

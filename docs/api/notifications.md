# Notification API notes

A notification item is one stored event for one person, such as a request that waits for
an answer. Items and [announcements](announcements.md) share the bell but stay separate:
an announcement is a text written by the Owner, an item is added by a feature.

Request and response shapes:
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml) for the gym,
[admin-organizations-api.yaml](../admin-organizations-api.yaml) for the platform.

## Add an item from a feature

Call one function from `apps/api/src/notifications/notification-items.ts` with the same
`tx` as the change that causes the event. If the change rolls back, so does the item.

```ts
await addStaffNotification(tx, {
  organizationId,
  recipients: 'owners',
  siteId,
  eventKey: `archive-request:${requestId}`,
  message: 'Une demande d’archivage attend votre réponse.',
  link: `/dashboard/members/${memberId}`,
});
```

- `recipients` is `'owners'` or a list of staff membership IDs of that gym. People of
  another gym, deactivated people and people without the site are skipped.
- `siteId` is optional. With it, only people who have that site now see the item. Owners
  see every site.
- `eventKey` names the event, not the attempt. The same key adds at most one item per
  person, so a retry is safe. Use lowercase letters, digits and `_.:-`, and never personal
  data.
- `message` is one French sentence of at most 200 characters. It is stored, so it does not
  change later. Leave out names, telephone numbers and amounts that the person may lose
  the right to see.
- `link` is a path under `/dashboard`. The web adds the gym. The target page checks its
  own permission; the item grants nothing.
- The returned number says how many items were added. It costs one statement.

`addPlatformNotification(tx, { eventKey, message, link })` adds one item for each active
platform administrator, in English, with a link under `/admin`. These items never appear
in a gym.

There is no email, SMS or push, and no retention limit yet.

## Reading

- `GET /announcements/count` and the workspace `announcementSummary` include
  `unreadNotifications`, read in the same statement as the announcement numbers. The bell
  shows the sum. `unread` still counts announcements only.
- `GET /announcements` adds `unreadNotifications` and `notifications`: the 20 newest
  `items`, `hasMore` and `asOf`, the time of the list. This is one more statement, only
  when the bell opens.
- A person sees only their own items, in an active gym, while they still have the site. A
  person who loses the site stops seeing the item, and sees it again if the site returns.
- `GET /v1/admin/notifications` returns the same page for the calling platform
  administrator. `GET /v1/me/context` carries `unreadPlatformNotifications` for them only.

## Marking as read

- `POST /notifications/{id}/read` with `{"read":true}` keeps the first time and is safe to
  repeat. An item of another person or gym is `404`.
- `POST /notifications/read-all` with `{"until": asOf}` marks the items and the tracked
  announcements of that list, for this person and gym. Later ones stay unread. The Owner
  sees these announcement [readings](announcements.md#readings).
- `POST /v1/admin/notifications/{id}/read` and `/read-all` do the same for a platform
  administrator.
- The reading is stored per person, so it applies to every device at its next refresh.

## Storage

- `app.staff_notifications` and `private.platform_notifications` hold one row per person.
  The runtime role may read them and set `read_at`, nothing else.
- Rows are added only by `private.add_staff_notification` and
  `private.add_platform_notification`. The first one needs an active staff member of the
  gym or a platform administrator. PostgreSQL applies `SELECT` policies to
  `ON CONFLICT DO NOTHING`, so the runtime role could not add items for other people.
- New items send the existing empty `announcements.changed`
  [hint](announcements.md#private-realtime-channel) to their recipients. The admin bell has
  no hint and refreshes when it opens or when the admin area loads.

## Subscription expiry reminders

- `private.owner_gym_subscription` and `private.sync_owner_subscription_reminder`
  manage owner-only subscription reminders under the `gym_subscription.reminder:` key
  prefix.
- Five days before a paid subscription ends (in the gym's time zone), or once it has
  ended, at most one notification per owner is stored for that end date. Trials and
  open-ended subscriptions produce no reminder here.
- When a renewal, extension, or new plan changes the active end date, stale
  `gym_subscription.reminder:` rows for the previous date are deleted on the next
  owner read (`GET /dashboard-overview`, `GET /subscription`, or `GET /announcements`).

## Member limit notifications

- `private.sync_member_limit_threshold` emits at most one notification per owner per
  local ISO week per threshold level (`member_limit.threshold:80:<iso-week>`, `90`, `100`)
  when non-archived member usage crosses 80%, 90%, or 100% of the active plan limit.
  When several levels are crossed at once, only the highest level is created.
- `private.notify_owner_member_limit_reached` lets authorized staff at the limit send at
  most one daily alert to the owner (`member_limit.staff_alert:<local-date>`), returning
  only `notified` or `already_notified` without leaking counts, member names, or other sites.

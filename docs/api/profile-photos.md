# Profile photo API notes

Request and response shapes: [profile-photos-api.yaml](../profile-photos-api.yaml).
Storage setup: [migration runbook](../database-migrations.md#profile-photo-storage).

## Access

| Route | Who |
| --- | --- |
| `GET`, `PUT`, `DELETE /profile-photos/members/:memberId` | Live Member read or update rights at the member's current site |
| `GET /profile-photos/staff/:staffMembershipId` | Owner only; reads the photo of the associated Auth account |
| `GET`, `PUT`, `DELETE /profile-photos/me` | The verified caller's own account, even without a current gym membership |

All routes pass the credential gate and never accept a submitted account ID as
authority. A staff account photo is edited only by its account owner, through
**Mon profil**.

## Write

- `PUT` accepts JPEG, PNG or WebP bytes up to 1 MiB, after authorization. A larger
  body is read to its end without being kept, so the client always receives the
  413 answer. The browser first turns a picture of up to 25 MB into a 512 px
  square.
- `sharp` decodes with only its JPEG, PNG and WebP buffer loaders, a
  16.8-megapixel limit and a 5-second limit. It applies the EXIF orientation and
  re-encodes a 256 × 256 WebP, lowering quality only until the file is at most
  30 KB. 50 000 bytes is the hard limit.
- Metadata and the original are not stored.

## Versions

- Each save uploads a new object, `members/<organization>/<member>/<version>.webp`
  or `users/<account>/<version>.webp`, then authorizes again and stores the version
  in `app.customers.photo_version` or `private.account_photos`. No Storage call
  runs inside a database transaction.
- Only the replaced version is removed. Cleanup failures are logged and leave
  private objects that need reference checks before removal.
- If the database refuses the save, the new object is removed. If the outcome is
  unknown, the object is kept because the save may have committed.
- `DELETE` removes the object first. It answers 503 and keeps the photo if Storage
  fails, and clears the version only if it has not changed. If that last step
  fails, a read that needs the object answers 404, a browser that already holds
  that version still gets 304, and a repeated `DELETE` finishes the removal.

## Read

- Every `GET` checks current access, including one that sends `If-None-Match`. A
  missing version answers 404 and an unchanged version answers 304, both without a
  Storage request.
- Responses use `Cache-Control: private, no-cache` and the version as `ETag`, so a
  browser may keep a photo but must ask before each use.
- Member and Staff detail return `photoVersion`, and the workspace projection
  returns `user.photoVersion` when the account has a photo, so pages do not request
  photos that do not exist. **Mon profil** has no workspace read and makes one
  photo request.

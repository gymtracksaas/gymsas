# Prepare a member import for a gym

This procedure is for the GymTrack team when an owner asks us to turn a list or photos
into an import. The behavior of the routes is in the
[API notes](../api/member-imports.md#imports-prepared-by-the-gymtrack-team).

## Current state

Prepared imports are **off**. They stay off until the owner of GymTrack has decided:

- [ ] the official contact number, set as `GYMTRACK_WHATSAPP_PHONE` on the API;
- [ ] the person who answers gyms on that number;
- [ ] this procedure.

It also needs one technical condition:

- [ ] a daily purge of expired drafts runs in this environment (#955). Without it, the names and
  phones of an import that nobody answered stay stored after the 7 days.

To switch them on, set `GYMTRACK_PREPARED_IMPORTS_ENABLED=true` on the API of that
environment and redeploy it. To switch them off, remove the value and redeploy. Imports
already sent can still be answered, withdrawn and closed.

## Steps

1. **Receive.** Accept a file only through the official GymTrack contact. Never ask for a
   password.
2. **Check the gym.** Open the gym in the admin, then **Prepared import**. The request must
   come from the owner's registered email or phone shown there. If it does not, contact the
   owner through the registered one and wait for the answer.
3. **Prepare.** Fill in the import template. Keep the file on one computer only.
4. **Check the file.** Read the gym's name again, choose the site and check the file. Fix
   errors in the file and check it again.
5. **Send.** The owner has 7 days to correct, confirm or refuse. We never confirm for them.
   If the gym was wrong, withdraw the import at once.
6. **Delete.** Within 24 hours of the answer, delete the message, the photos and every copy
   of the file. No answer after 7 days counts as a refusal. Then confirm the deletion in the
   admin. The gym stays marked as having a source file to delete until someone does.

If a gym has not answered after its last day, open its page. This deletes the expired drafts
and records the missing answer even if the daily purge failed.

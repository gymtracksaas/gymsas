# Frontend route inventory and coverage

Baseline: `develop`/`main` at `6ee6a4eaebae8706d21360f383eef842d2627ff4` (45 `page.tsx`
files, including the `@formDialog` parallel slot). Working branch:
`feat/35-frontend_premium_refactor`. Umbrella issue: `#35`.

This inventory accounts for every baseline page file. Routes proposed by the task
but absent from the baseline are listed separately at the end; none was invented.
“No visual change needed” means the screen already used the semantic token system
and was verified for this refactor; it does not mean the screen was skipped.

## Shared foundation

| Area | Files | Change |
|---|---|---|
| Tokens | `apps/web/src/app/globals.css` | Warm neutral + emerald palette, dark/light parity, status/danger tokens, focus ring, sidebar/chart colours, base typography, selection, reduced-motion floor |
| Theme | `apps/web/src/app/layout.tsx`, `components/theme-switch.tsx` | Dark default with pre-hydration class script, light/dark toggle, `color-scheme` per theme |
| Shells | `dashboard/_components/*`, `admin/_components/*` | Persistent staff frame, mobile dialog, breadcrumbs, role-aware navigation, admin shell |
| Primitives | `components/ui/*`, `components/actions.tsx`, `components/status.tsx`, `components/state-card.tsx`, `components/text-field.tsx`, `components/page-header.tsx`, `components/empty-state.tsx` | One button/focus/status/field/header/empty vocabulary |

## Slice 2 — Public, authentication and onboarding

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `/` (`app/page.tsx`) | Public | French marketing landing, CSS module over semantic tokens, fictional board | Keep layout; verify theme parity and focus | static | tokens, ThemeSwitch absent on public landing | `legacy-regression.spec.ts` | Pending (disposable harness) | Reviewed — no structural change needed |
| `/book-demo` (`book-demo/page.tsx`) | Public | Demo request form with validation | Token-aligned card/field spacing | validation, pending, success, error | `book-demo-form`, demo actions | `book-demo.spec.ts` (desktop+mobile) | Pending (disposable harness) | Reviewed |
| `/login` (`login/page.tsx`) | Public | Semantic AppScreen + card | Shared header/field/focus polish | validation, pending, provider error | `LoginForm`, auth lib | `authentication.spec.ts` | Pending (disposable harness) | Reviewed |
| `/signup` (`signup/page.tsx`) | Public | Redirect/cutover to `/invite/account` | Preserve redirect | redirect | auth routing | `authentication.spec.ts` | N/A (redirect) | Verified redirect only |
| `/start` (`start/page.tsx`) | Invited user | Password change / routing states | Token-aligned states | loading, denied, error, success | `start-router`, change-password | `authentication.spec.ts` | Pending (disposable harness) | Reviewed |
| `/invite` (`invite/page.tsx`) | Invited user | Token resolution and acceptance | Clear state and recovery | loading, invalid, expired, success | `invite-receiver`, invitation lib | `authentication.spec.ts` | Pending (disposable harness) | Reviewed |
| `/invite/account` (`invite/account/page.tsx`) | Invited account | Account signup with token eligibility | Token-aligned form | validation, denied, pending | eligibility route, auth | `authentication.spec.ts` | Pending (disposable harness) | Reviewed |
| `/onboarding/first-site` (`onboarding/first-site/page.tsx`) | Provisioning Owner | First-site setup / blocked states | Shared page framing, token links | ready, blocked, denied, unavailable | first-site API, form | `admin-onboarding.spec.ts` | Pending (disposable harness) | Reviewed |
| `/select-organization` (`select-organization/page.tsx`) | Owner/Manager | Organization cards with role/lifecycle pills | Consistent card interaction and focus | list, outage, redirect | `me/context` | `session-scope.spec.ts` | Pending (disposable harness) | Reviewed |
| `/no-access` (`no-access/page.tsx`) | Authenticated | Denied state card | Shared state card | denied | presentation helpers | `authentication.spec.ts` | Pending (disposable harness) | Reviewed |
| `/no-sites` (`no-sites/page.tsx`) | Manager | No-site recovery state | Shared state card | empty, recovery | presentation helpers | `authentication.spec.ts` | Pending (disposable harness) | Reviewed |
| `error.tsx`, `global-error.tsx` | Any | Error boundaries | Token-aligned boundary copy | error | none | Not separately automated | N/A | Reviewed |

## Slice 3 — Dashboard shell and landing

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `/dashboard` (`dashboard/page.tsx`) | Owner/Manager | Verified org, role/lifecycle pills, quick access, sites, access | Consistent header rhythm and card surfaces | loading, outage, empty sites, read-only | shell, context, view model | `owner-journey.spec.ts`, `session-scope.spec.ts` | Pending (disposable harness) | Reviewed |
| `dashboard/layout.tsx` | Staff | Persistent client shell | Keep single shell, fail-closed projection | loading, unverified | navigation, frame | `authenticated-interactions.spec.ts` | Pending (disposable harness) | Reviewed |
| `dashboard/loading.tsx` + route skeletons | Staff | Content-only skeletons | Matching skeleton geometry | loading | `loading-skeletons.tsx` | Not separately automated | N/A | Reviewed |

## Slice 4 — Members and plans

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `/dashboard/members` | Owner/Manager | Filter card, list, pagination, add dialog | Shared page header, denser list rows, consistent empty state | loading, empty, filtered-empty, validation, denied, outage | members contracts/actions | `member-list.spec.ts`, `member-permissions.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/members/new` | Owner/Manager | Create form (page fallback) | Shared form page framing | validation, pending, denied, uncertain | member form/actions | `owner-journey.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/members/[memberId]` | Owner/Manager | Detail, memberships, actions | Clearer hierarchy and status | loaded, not-found, denied, outage | member API | `owner-journey.spec.ts`, `member-lifecycle.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/members/[memberId]/edit` | Owner/Manager | Edit form, intercepted dialog | Consistent dialog/page parity | validation, pending, uncertain | member form/actions | `member-lifecycle.spec.ts`, `authenticated-interactions.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/plans` | Owner/Manager | Plan list and create dialog | Shared page header and empty state | loading, empty, denied, outage | plan contracts/actions | `plan-lifecycle.spec.ts`, `plan-permissions.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/plans/new` | Owner | Create plan (page/intercepted) | Form framing parity | validation, pending, denied | plan form/actions | `plan-lifecycle.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/plans/[planId]` | Owner/Manager | Plan detail + deactivate | Consistent detail hierarchy | loaded, not-found, denied | plan API | `plan-lifecycle.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/plans/[planId]/edit` | Owner | Edit plan (page/intercepted) | Form framing parity | validation, conflict, pending | plan form/actions | `plan-lifecycle.spec.ts` | Pending (disposable harness) | Reviewed |

## Slice 5 — Memberships and deadlines

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `/dashboard/memberships` | Owner/Manager | Filters, member search refinement, list, export | Keep filters; consistent list/status presentation | loading, empty, denied, outage, member-filter errors | memberships contracts, deadline export | `membership-journey.spec.ts`, `membership-permissions.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/memberships/new` | Owner/Manager | Bounded member `<select>` (100), plan select | **UI SDK async member combobox** over authorized search, exact `memberId`, paging, keyboard, stable references, retry and scope reset | loading, empty, failed search, validation, pending, uncertain | `@ui-sdk/react` combobox/async-options, private member search endpoint | `member-picker.spec.ts`, `membership-journey.spec.ts`, `membership-recovery.spec.ts`, `membership-permissions.spec.ts` | Pending (disposable harness; CI) | Implemented; corrected acceptance awaiting CI |
| `/dashboard/memberships/[membershipId]` | Owner/Manager | Membership detail and validity | Consistent detail hierarchy | loaded, not-found, denied | membership validity | `membership-validity.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/memberships/[membershipId]/edit` | Owner/Manager | Edit dates/status/plan | Form parity with creation | validation, pending, uncertain | membership form/actions | `membership-validity.spec.ts`, `membership-recovery.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/deadlines` | Owner/Manager | Upcoming/expired deadlines, cash checkout/renewal and CSV export | Grouped filter card, shared EmptyState, aligned action heights, French copy | loading, empty, denied, export, checkout validation | deadline export route, cash checkout actions | `membership-deadlines.spec.ts`, `cash-checkout.spec.ts`, `frontend-screens.spec.ts` | Pending (disposable harness) | Updated; acceptance awaiting CI |

## Slice 6 — Staff, roles and sites

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `/dashboard/staff` | Owner | Staff directory and assignment | Shared header/list/empty; token links | loading, empty, denied, conflict | staff actions/contracts | `roles-staff.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/staff/[staffMembershipId]` | Owner | Staff detail, site assignment, deactivate | Clear destructive confirmation | loaded, denied, pending, conflict | staff actions | `roles-staff.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/roles` | Owner | Custom role list | Shared header/empty | loading, empty, denied | role contracts/actions | `roles-staff.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/roles/new` | Owner | Create role (page/intercepted) | Form parity | validation, pending, denied | role form/actions | `roles-staff.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/roles/[roleId]` | Owner | Role detail/edit permissions | Readable permission groups | loaded, denied, pending, conflict | role actions | `roles-staff.spec.ts` | Pending (disposable harness) | Reviewed |
| `/dashboard/sites` | Owner | Site management + dialogs | Consistent dialog focus and surfaces | loading, empty, validation, pending | site dialogs/actions | `site-management.spec.ts` | Pending (disposable harness) | Reviewed |

## Slice 7 — Platform administration

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `/admin` | Platform Admin | Redirect to organization directory | Preserve redirect | redirect | admin shell model | `admin-directory.spec.ts` | N/A (redirect) | Verified redirect only |
| `/admin/applications` | Platform Admin | Demo application queue | Consistent header/filters/status | loading, empty, denied, outage | admin API | `admin-applications.spec.ts` | Pending (disposable harness) | Reviewed |
| `/admin/applications/[applicationId]` | Platform Admin | Review, approve/reject, reissue, retry | Deliberate high-risk actions, inline confirmation | loaded, denied, validation, pending, uncertain | admin actions | `admin-applications.spec.ts` | Pending (disposable harness) | Reviewed |
| `/admin/organizations` | Platform Admin | Organization directory + search | Dense table, token focus | loading, empty, denied | admin API | `admin-directory.spec.ts` | Pending (disposable harness) | Reviewed |
| `/admin/organizations/new` | Platform Admin | Provision organization | Form parity | validation, pending, denied | admin action | `admin-onboarding.spec.ts` | Pending (disposable harness) | Reviewed |
| `/admin/organizations/[organizationId]` | Platform Admin | Provisioning/onboarding detail sections | Readable sections and status | loading, denied, lifecycle actions | admin API | `admin-onboarding.spec.ts` | Pending (disposable harness) | Reviewed |

## Slice 8 — Parallel modal routes and integration

| Route | User | Existing experience | Target | States | Dependencies | Automated coverage | Visual evidence | Result |
|---|---|---|---|---|---|---|---|---|
| `@formDialog/(.)members/[memberId]/edit` | Owner/Manager | Intercepted member edit | Dialog/page parity, focus restore | open, cancel, submit, denied | `dashboard-form-dialog` | `authenticated-interactions.spec.ts` | Pending (disposable harness) | Reviewed |
| `@formDialog/(.)memberships/new` | Owner/Manager | Intercepted membership creation with the async picker | Dialog parity and keyboard | open, cancel, submit | picker, form dialog | `membership-journey.spec.ts` | Pending (disposable harness) | Passed in the desktop membership journey |
| `@formDialog/(.)memberships/[membershipId]/edit` | Owner/Manager | Intercepted membership edit | Dialog parity | open, cancel, submit | form dialog | `membership-validity.spec.ts` | Pending (disposable harness) | Reviewed |
| `@formDialog/(.)plans/new`, `(.)plans/[planId]/edit` | Owner | Intercepted plan forms | Dialog parity | open, cancel, submit | form dialog | `plan-lifecycle.spec.ts` | Pending (disposable harness) | Reviewed |
| `@formDialog/(.)roles/new` | Owner | Intercepted role creation | Dialog parity | open, cancel, submit | form dialog | `roles-staff.spec.ts` | Pending (disposable harness) | Reviewed |
| `@formDialog/[...dismiss]`, `@formDialog/page.tsx` | Staff | Slot dismissal / empty state | No visual regression | closed | slot routing | `authenticated-interactions.spec.ts` | N/A | Reviewed |

## Route-handler surfaces (no page file)

| Route | Purpose | Coverage |
|---|---|---|
| `/auth/callback` | Supabase code exchange | `authentication.spec.ts` (via journey) |
| `/logout` | POST-only sign-out | `authenticated-interactions.spec.ts` |
| `/book-demo/submit` | Anonymous demo submission | `book-demo.spec.ts` |
| `/invite/accept`, `/invite/resolve`, `/invite/account/eligibility` | Invitation and eligibility | `authentication.spec.ts` |
| `/dashboard/deadlines/export` | CSV export | `membership-deadlines.spec.ts` |

## Routes named in the task but absent from the baseline

| Proposed route | Status |
|---|---|
| `/dashboard/deadlines` (listed under memberships) | Present as a page; accounted for above |
| `/dashboard/sites` | Present as a page; accounted for above |
| `@formDialog` parallel routes | Present; accounted for above |
| Any additional “45 page files” | The baseline has exactly 45 `page.tsx` files; all are listed |

## Second-review corrections (candidate `eab9f39`)

| Finding | Implementation | Verification |
|---|---|---|
| F01 pagination only searched | `member-picker.spec.ts` loads pages 2/3 with Load more members, checks unique options, resets on a new query and still reaches the 101st member | Local run interrupted by owner halt; CI runs it |
| F02 duplicate names per page | Every option carries a stable `#<id-prefix>` reference across pages; options also show the site | Cross-page duplicate test; CI |
| F03 `memberQ` lost on filters | Hidden `memberQ` field preserves the deep-link value through site/plan filters; deep-link test covers refresh and back | CI |
| F04 full-name search hidden in helper | The action sends the typed query; UI says to search one name at a time; tests exercise a genuine multi-word no-result and a prefix result | CI |
| F05 underline regressions | Computed-style `text-decoration-line: none` checks for dashboard/Admin/account/action links in both themes, mobile and collapsed sidebar | CI |
| F06 picker edge cases | Delayed stale response, rapid typing, keyboard retry, revoked site access, intercepted-dialog layering and mobile bounds; pure input/response validator unit matrix | CI |
| F07/F08 visual completion | SDK global CSS removed; underlines corrected; Échéances filter card, EmptyState and action heights; dashboard/detail eyebrows removed | Needs the internal visual review and CI |
| F09 responsive/accessibility | Route overflow checks at 390/1280 and WCAG AA token-contrast checks in both themes | CI |
| F10 performance | Baseline static build recorded at 2,316,204 bytes / 46 JS files on `08c11f0`; final build comparison pending the halted local build | Blocked locally |
| F11 documentation | This inventory and the design-system guide describe the final picker, search and styling behavior | Updated |
| F12 MR description | Updated with the corrected SHA and current evidence state | Updated |

## Latest local evidence

- Historical candidate `08c11f0`: full Member project **82/82 passed** (12.2
  min), mobile route smoke **4/4 passed**, web unit suite **799/799**, lint and
  typecheck green, CircleCI success. This is historical evidence only.
- Correction candidate: the first affected-spec run reported **12 passed / 5
  failed**; every failure was a test-harness mismatch (admin duplicate link,
  malformed smoke URL, SDK hidden `<textarea>`, missing plan in the keyboard
  case), not a product behavior. Those were corrected in `1195c1d` and
  `eab9f39`.
- The owner halted local heavy execution before the corrected candidate's
  affected/full browser runs and final local lint/typecheck could complete.
  **No local pass is claimed for `eab9f39`.** The exact-head CircleCI workflow
  is the current verification gate.
- Before/after screenshots were **not** captured and the complete internal
  visual review is not established. The visual evidence column stays pending.

## Evidence limits

- This document records the route-level review and the automated spec that owns
  each journey. It is not proof that a spec passed on this branch.
- Authenticated before/after screenshots require the disposable Member browser
  harness. Captures are recorded locally and are never committed with fixture
  credentials or member data.
- Local browser evidence proves the local web/API plus disposable database only;
  hosted acceptance remains an owner responsibility.

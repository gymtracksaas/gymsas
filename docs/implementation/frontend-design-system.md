# Frontend design system

The web app uses Tailwind CSS 4 tokens, the existing `radix-nova` shadcn
configuration and Radix primitives. This document is the specification for the
premium pass; the executable source is `apps/web/src/app/globals.css` and the
components named below.

## Tokens

| Group | Source | Notes |
|---|---|---|
| Surface | `--background`, `--card`, `--popover`, `--muted`, `--accent` | Warm neutral light theme (`#f7f6f2`), deep green-black dark theme (`#0c110f`) |
| Text | `--foreground`, `--muted-foreground` | Body text and supporting copy; both themes keep ≥ 4.5:1 on their surface |
| Brand | `--primary`, `--primary-foreground`, `--ring` | Emerald 700 in light, emerald 400 in dark; the focus ring uses the same hue |
| Status | `--success*`, `--warning*`, `--danger*` | Pairs of surface, text and border for pills, inline messages and state cards |
| Structure | `--border`, `--input`, `--radius` | Dividers, field outlines and the shared 10px radius family |
| Sidebar | `--sidebar*` | Same neutral family as the workspace surfaces |
| Charts | `--chart-1…5` | Emerald/teal/lime/amber/rose, replaced from the default grey ramp |

Dark is the default (`html.dark`), with a pre-hydration script that reads the
`gymtrack-theme` preference. `ThemeSwitch` toggles the class and persists the
choice; `color-scheme` follows the active theme.

## Type and spacing

- One system sans stack (`--font-sans`), no second font dependency.
- Page titles: `text-3xl`→`text-4xl`, semibold, tight tracking, balanced wrapping.
- Section titles: `text-base` semibold; eyebrows: `text-xs` uppercase with
  `tracking-[0.2em]` in `--primary`.
- Body copy: `text-[15px]` with `leading-relaxed`; supporting copy uses
  `--muted-foreground`.
- Spacing follows the existing 4px Tailwind scale; page columns are capped at
  `90rem` with `px-4`/`sm:px-6`/`lg:px-8`.

## Components

| Component | Location | Use |
|---|---|---|
| `Button` | `components/ui/button.tsx` | shadcn variants; primary/outline/ghost/destructive/link |
| `Card` | `components/ui/card.tsx` | Surface container; compose `CardHeader`/`CardContent` where structure helps |
| `Input`, `Label` | `components/ui/*` | Field controls |
| `PageHeader` | `components/page-header.tsx` | Eyebrow, `h1`, description and right-aligned actions |
| `EmptyState` | `components/empty-state.tsx` | Empty/filtered-empty result with one action |
| `StatusPill`, `StatusMessage`, `SectionNote` | `components/status.tsx` | Tone-coded but text-labelled status; `role="alert"`/`status` |
| `StateCardView` | `components/state-card.tsx` | Whole-screen denied/outage/empty states |
| `ActionLink`, `ActionRow`, `LogoutForm` | `components/actions.tsx` | Navigation-as-link, mutation-as-button, POST sign-out |
| `DESTRUCTIVE_ACTION_CLASS`, `WARNING_ACTION_CLASS` | `components/actions.tsx` | Confirmed destructive/recovery commands; danger/warning tokens |
| `TextField` | `components/text-field.tsx` | Labelled auth fields with described-by hints/errors |
| `ThemeSwitch` | `components/theme-switch.tsx` | Light/dark control |
| `MemberCombobox` | `dashboard/memberships/_components/member-combobox.tsx` | Async, site-scoped member selection through the UI SDK |
| `searchMembers` | `dashboard/memberships/member-search.ts` | Validated Server Action over the authorized `/members` search |
| Skeletons | `dashboard/_components/loading-skeletons.tsx` | Route-level loading geometry |

Feature components stay outside `components/ui/`. Only shared, repeated meaning
is promoted; screen-specific layout stays with the screen.

## UI SDK pilot

`@ui-sdk/react` + `@ui-sdk/core` are pinned at `0.1.0-beta.14` and used for
exactly one interaction: the asynchronous member picker on membership creation.
The version is the newest beta that clears the repository's minimum-release-age
supply-chain policy. The package is headless, ships `"use client"` entry points,
requires React 19 and does not add a runtime dependency of its own.

- Why: the existing control rendered a bounded `<select>` of up to 100 members
  and required a separate search-refinement round trip. The SDK supplies a
  WAI-ARIA combobox with keyboard selection, list autocomplete, form submission
  of the exact value, loading/error states and paging.
- Styling: the headless parts use the app's tokens. `@ui-sdk/core/web.css` is
  imported in `globals.css` under `layer(components)` for the SDK's layout,
  hidden-state and positioning rules; utilities still win over it.
- Server boundary: `searchMembers` is a Server Action that validates its input,
  calls the existing bearer-authenticated `GET /members` through
  `createCustomerApiRequester`, applies the live site authorization predicate
  and returns at most 10 items per page. The browser never receives an API token.
- Scope: every search carries the verified `organizationId` and the selected
  `siteId`; results are filtered again to that site before rendering.
- Staleness: the hook debounces and discards replaced requests; the loader also
  throws once its `AbortSignal` is aborted.
- Failure: failed searches render an inline status and keep the previous choice;
  the form still submits through the existing Server Action and preserves
  uncertain-mutation recovery.
- Rejected alternative: a hand-built Radix Popover combobox would duplicate the
  SDK's tested keyboard/ARIA behaviour; a shadcn `Command` dialog would add a
  different interaction model for no task benefit.

## Motion and accessibility

- CSS transitions only; no animation library.
- A global `prefers-reduced-motion` floor reduces animation/transition duration
  and disables smooth scrolling; component-level `motion-reduce:` classes remain.
- Every interactive element keeps a visible `focus-visible` ring; icon-only
  controls have accessible names; status is never conveyed by colour alone.
- Dialogs use the existing focus-return behaviour and native `<dialog>` mobile
  drawer; the UI SDK supplies the combobox keyboard contract.

# Gymtrack Design System (`DESIGN.md`)

> Single-file visual and interaction specification for Gymtrack's web application (`apps/web`).
> Executable token source: [apps/web/src/app/globals.css](apps/web/src/app/globals.css).
> Component and workflow rules: [docs/UI-UX.md](docs/UI-UX.md).

---

## 1. Visual Theme & Atmosphere

Gymtrack is a **calm, high-clarity operational workspace** built for busy gym reception desks and multi-site operators. It uses **white paper with ink actions** (`#ffffff` with `#0b0b0c`) in light mode and **near-black paper with light actions** (`#0b0b0c` with `#f5f5f7`) in dark mode. Both themes are maintained equally.

The menu and top bar form one soft grey frame around a white content sheet with rounded top corners. Visual hierarchy relies on **surface contrast, few hairline borders, and disciplined typography** rather than heavy drop shadows, gradients, or decorative motion. Every screen prioritizes three questions for staff: *Who is this? What state are they in? What authorized action can I take next?*

**Key Characteristics:**
- **Dark-first with full light parity:** `html.dark` is the initial default; a pre-paint script restores `gymtrack-theme` from `localStorage` and synchronizes across tabs via `ThemeSwitch`.
- **Ink actions, little colour:** Primary buttons are ink. Blue marks keyboard focus and the active navigation icon. Strong colour stays on the few [focal elements](#focal-tokens); green, amber and red mean status.
- **Trays before outlines:** Filters, search and dashboard columns sit on borderless grey trays (`bg-muted rounded-3xl`) with white content inside. Record lists and detail cards keep one `1px` border. No shadows outside popups.
- **Light by default:** One self-hosted typeface (Geist, one 29 KB file), no animation library, CSS-only transitions.
- **Accessible by construction:** Semantic status pairs always include text labels (`StatusPill`, `StatusMessage`), visible `3px` focus rings, and a global `prefers-reduced-motion` floor.

---

## 2. Color Palette & Roles

All UI components must use semantic Tailwind tokens (`bg-background`, `text-foreground`, `bg-card`, `text-muted-foreground`, `border-border`, `ring-ring`, etc.). Both themes maintain at least **4.5:1** text contrast on their paired surfaces.

### Surface & Text Tokens

| Token | Light Mode | Dark Mode (Default) | Functional Role |
|---|---|---|---|
| `--background` | `#ffffff` (White paper) | `#0b0b0c` (Near black) | Primary page canvas |
| `--foreground` | `#0b0b0c` (Ink) | `#f5f5f7` | Primary body and heading text |
| `--card` | `#ffffff` | `#111113` | Primary container cards and tables |
| `--card-foreground` | `#0b0b0c` | `#f5f5f7` | Text inside cards |
| `--popover` | `#ffffff` | `#141417` | Dropdowns, combobox popups, menus |
| `--popover-foreground` | `#0b0b0c` | `#f5f5f7` | Text inside overlays |
| `--secondary` | `#f3f3f1` | `#1d1d21` | Secondary buttons and subtle fills |
| `--secondary-foreground` | `#0b0b0c` | `#f5f5f7` | Text on secondary surfaces |
| `--muted` | `#f3f3f1` | `#1d1d21` | Neutral pill backgrounds, card footers, disabled fills |
| `--muted-foreground` | `#63676f` | `#a0a3ab` | Supporting copy, metadata, placeholders |
| `--accent` | `#f3f3f1` | `#1d1d21` | Hover and active highlights |
| `--accent-foreground` | `#0b0b0c` | `#f5f5f7` | Text on accent surfaces |

### Brand, Structure & Destructive Tokens

| Token | Light Mode | Dark Mode | Functional Role |
|---|---|---|---|
| `--primary` | `#0b0b0c` (Ink) | `#f5f5f7` | Primary CTAs, eyebrows, active links |
| `--primary-foreground` | `#ffffff` | `#0b0b0c` | High-contrast text on `--primary` |
| `--ring` | `#2f4bff` (Blue) | `#8b9aff` | Keyboard `focus-visible` outlines (`ring-3 ring-ring/50`) |
| `--destructive` | `#b42318` (Crimson) | `#f87171` (Coral Red) | Destructive button text/borders and invalid field rings |
| `--border` | `#e8e8eb` | `#2a2a30` | Dividers, table lines, outline borders |
| `--input` | `#d0d1d6` | `#3a3a43` | Form input borders and dark input fill base |

### Semantic Status Pairs

Every status surface pairs a background, foreground, and border token. Never mix across tones.

| Semantic Tone | Token Group | Light Mode (BG / Text / Border) | Dark Mode (BG / Text / Border) | Use |
|---|---|---|---|---|
| **Success / Info** | `--success*` | `#cff3dd` / `#0f4a2b` / `#cff3dd` | `#12352a` / `#cff3dd` / `#1f5a45` | Active records, confirmations, positive states |
| **Warning / Caution** | `--warning*` | `#fff4de` / `#7a4b05` / `#e8cf9c` | `#3f2604` / `#fde68a` / `#8a5a11` | Expiring soon, suspended notices, recovery actions |
| **Danger / Critical** | `--danger*` | `#fff0f1` / `#a3213e` / `#edb8c4` | `#4c0519` / `#fecdd3` / `#9f1239` | Overdue periods, errors, denied states, reversals |
| **Neutral** | `--muted` / `--foreground` / `--border` | `#f3f3f1` / `#0b0b0c` / `#e8e8eb` | `#1d1d21` / `#f5f5f7` / `#2a2a30` | Inactive or neutral metadata |

### Sidebar & Chart Tokens

- **Sidebar:** `--sidebar` (`#f3f3f1` light / `#17171a` dark), `--sidebar-border` (`#e8e8eb` / `#2a2a30`), `--sidebar-accent` (`#ffffff` / `#1d1d21`), `--sidebar-primary` (`#0b0b0c` / `#f5f5f7`).
- **Charts:** `--chart-1` through `--chart-5` progress across blue, teal, lime, amber, and rose (`#2f4bff`, `#0d9488`, `#65a30d`, `#b45309`, `#9f1239` in light; `#8b9aff`, `#2dd4bf`, `#a3e635`, `#fbbf24`, `#fb7185` in dark).
- **Text Selection:** `color-mix(in oklch, var(--primary) 24%, transparent)` with `--foreground` text.

---

### Focal Tokens

These colours apply in the whole app and are reserved for the elements below. Do not use them for ordinary buttons, rows or badges.

| Token | Value | Use |
|---|---|---|
| `--focal` / `--focal-foreground` | `#2f4bff` / `#ffffff` | Today's cash card; **Membres** tile on a staff Dashboard without cash totals |
| `--focal-accent` | `#2f4bff` light, `#8b9aff` dark | Active navigation icon |
| `--focal-soft` | `#cff3dd` | This month's cash card; **Abonnements** tile on the same staff Dashboard |
| `--focal-soon` / `--focal-late` | `#ffe27a` / `#ff8a57` | Date label of an ending membership / of an ended membership or late payment |
| `--ticket` / `--ticket-foreground` | `#ffffff` / `#0b0b0c` | Cash ticket by site, white in both themes; also the text on the soft, soon and late colours |

Cash amounts use the same typeface with `tabular-nums`.

---

## 3. Typography Rules

### Font Stack
- **Primary & Heading (`--font-sans`, `--font-heading`):** Geist (Latin variable file in `apps/web/src/app/fonts/`, SIL Open Font License, loaded with `next/font/local`), then the system sans stack for other scripts such as Arabic
- **Antialiasing:** `-webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;`
- **Rule:** Do not add a second web font or load a font from another host.

### Type Hierarchy

| Role | Size | Weight | Tracking / Leading | Styling & Use |
|---|---|---|---|---|
| **Page Title (`h1`)** | `28px` → `36px` (`sm:text-4xl`) | `600` (Semibold) | `tracking-[-0.035em]`, `text-balance`, `break-words` | Top-level route title inside `PageHeader` |
| **Context line** | `14px` (`text-sm`) | `500` | Sentence case, never uppercase | `text-muted-foreground`; product or section name above an `h1` outside the workspace |
| **Section / Card Title** | `16px` (`text-base`) | `500–600` | `leading-snug` | `CardTitle` (`font-medium`) and section headings (`font-semibold`) |
| **Page Description / Body** | `15px` in headers, `14px` elsewhere | `400` | `leading-relaxed` | `text-muted-foreground` (`max-w-2xl` in headers) |
| **UI Body / Controls / Cards** | `14px` (`text-sm`) | `400` / `500` | Default / `leading-relaxed` | Buttons, card content, table cells, form labels, status messages |
| **Status Pill / Metadata** | `12px` (`text-xs`) | `500` (pill) / `400` (hint) | Default | `StatusPill` in sentence case, filter status announcements, small badges |

---

## 4. Component Stylings

Gymtrack uses **shadcn/ui (`radix-nova`)** with Radix primitives in `apps/web/src/components/ui/` and shared operational primitives in `apps/web/src/components/`. Feature-specific UI stays inside its route's `_components/` directory.

### Radius System
Base token `--radius: 0.75rem` (`12px`):
- `--radius-sm`: `7.2px` (`0.6x`)
- `--radius-md`: `9.6px` (`0.8x`) — small controls
- `--radius-lg`: `12px` (`1.0x`) — inputs, status messages
- `--radius-xl`: `16.8px` (`1.4x`) — standard cards
- `--radius-2xl`: `21.6px` (`1.8x`) — `StateCardView` and cards inside a tray
- `--radius-3xl`: `26.4px` (`2.2x`) — trays, cash cards, dialogs, record lists, `EmptyState`
- `rounded-full` — buttons and `StatusPill` chips

### Core Primitives

- **`Button` (`components/ui/button.tsx`):**
  - Variants: `default` (`bg-primary text-primary-foreground hover:bg-primary/80`), `outline` (`border-border bg-background hover:bg-muted`; dark `bg-input/30`), `secondary` (`bg-secondary`), `ghost` (`hover:bg-muted`), `destructive` (`bg-destructive/10 text-destructive hover:bg-destructive/20`), `link` (`text-primary hover:underline`).
  - Sizes: `compact` (`h-8`), `standard` (`h-10`), `operational` (`h-11`), plus round `icon` (`size-8`), `icon-standard` (`size-10`) and `icon-operational` (`size-11`).
  - States: `focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50`, tactile `active:not-aria-[haspopup]:scale-[0.98]`, `disabled:opacity-50`, `aria-invalid` crimson ring.
  - Semantics & operational controls: Navigation stays a link (`ActionLink`); mutations stay a `<button>` or `<form>`. Shared action helpers in `components/actions.tsx` (`ActionLink`, `PRIMARY_ACTION_CLASS`, `SECONDARY_ACTION_CLASS`, `DESTRUCTIVE_ACTION_CLASS`, `WARNING_ACTION_CLASS`) use `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background`. Operational list links, pagination links, and native `<select>` filters use `min-h-11` / `h-11` (`44px`) touch targets.

- **`Card` (`components/ui/card.tsx`):**
  - Surface: `rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10`.
  - Density: `--card-spacing: 16px` (`default`) or `12px` (`size="sm"`).
  - Composition: `CardHeader` (with optional `CardAction` aligned top-right), `CardTitle`, `CardDescription`, `CardContent`, and `CardFooter` (`border-t bg-muted/50`).

- **`Input` & `TextField` (`components/ui/input.tsx`, `components/text-field.tsx`):**
  - Geometry: `h-8 w-full min-w-0 rounded-lg border border-input px-2.5 py-1`.
  - Font size: `text-base md:text-sm` (prevents mobile browser auto-zoom on focus).
  - States: Transparent in light mode, `dark:bg-input/30` in dark mode; `focus-visible:ring-3 ring-ring/50`; `aria-invalid:border-destructive`. Always pair with `<Label>` and `aria-describedby` for hints/errors.

- **`PageHeader` (`components/page-header.tsx`):**
  - Optional `back` link, `h1` with an optional `status` pill beside it, `max-w-2xl` muted description, and a wrapping action row that takes the full width on phones.

- **`StatusPill` & `StatusMessage` (`components/status.tsx`):**
  - `StatusPill`: `rounded-full border px-2.5 py-1 text-xs font-medium`, sentence case. Text label is mandatory; color never carries meaning alone.
  - `StatusMessage`: `rounded-lg border px-3 py-2.5 text-sm leading-relaxed` with bold `Label:` prefix. Automatically sets `role="alert"` for `critical`/`caution` and `role="status"` for `positive`/`info`/`neutral`.

- **`DialogHeader` & `DialogActions` (`components/ui/dialog.tsx`):**
  - `DialogHeader` keeps the title, optional icon and close button visible while the content scrolls. `DialogActions` holds the final buttons. Behaviour rules are in [docs/UI-UX.md](docs/UI-UX.md).

- **Record lists and details (`dashboard/_components/record-ui.tsx`):**
  - `RecordLink` makes the whole row clickable and shows only a chevron (its label stays for screen readers), `InitialsMark` shows a person without a photo, and `DetailCard`, `DetailList` and `Detail` lay out a record page.

- **`EmptyState` & `StateCardView` (`components/empty-state.tsx`, `components/state-card.tsx`):**
  - `EmptyState`: In-page empty or filtered-empty result with a clear heading, concise explanation, and one recovery action (e.g., clear filters or create record).
  - `StateCardView`: Whole-screen denied, outage, or no-access states.

- **Operational Patterns:**
  - `LiveFilterForm` (`dashboard/_components/live-filter-form.tsx`): URL-synced GET filter bar with hydration-safe fieldset gating, selects applied immediately while text and date edits coalesce into one scheduled navigation (IME composition preserved, superseded drafts cancelled on navigation), transition pending announcement (`role="status"` `"Updating results..."`), and clear-filters reset that returns the focus to the first field.
  - `MemberCombobox` (`dashboard/memberships/_components/member-combobox.tsx`): Headless `@ui-sdk/react` async combobox styled exclusively with Gymtrack tokens. Do not import `@ui-sdk`'s global stylesheet.
  - Skeletons (`dashboard/_components/loading-skeletons.tsx`): Route-level loading geometry matching final layout to prevent layout shift.

---

## 5. Layout Principles

- **Spacing Scale:** Standard 4px Tailwind scale (`gap-2`, `gap-3`, `gap-4`, `p-4`, `py-6`).
- **App Shell (`WorkspaceShell` & `WorkspaceHeader`):**
  - Persistent navigation sidebar lives in the dashboard layout (`--sidebar` surface) and contains navigation only, in three groups: **Au quotidien**, **Gestion** and **Administration**. Below `1024px`, a bottom bar gives up to four daily pages the role can open.
  - Collapsed desktop sidebar: pointing at or keyboard-focusing a page icon shows its name to the right in a portaled Radix tooltip (`bg-popover`, no delay, no animation, `Escape` dismisses). The tooltip is `aria-hidden` and the trigger gets no `aria-describedby`, so the name already on the link is announced once. No `title`. Nothing is added when expanded or in the mobile sheet; names come from the navigation passed to `SidebarPanel`.
  - Unified sticky `WorkspaceHeader` (`64px` desktop, `56px` phone) sits above all `/dashboard` pages. It holds the menu button, a compact member search (desktop only, absent on the Dashboard and Members list, which have their own), notification bell (for all active staff), `ThemeSwitch`, and `AccountMenu` (Radix DropdownMenu with email, role, organization, conditional `Switch organization`, and `POST /logout`).
  - No screen shows a breadcrumb. The active menu item and the page title say where the user is; pages below a list start with a `BackLink`. The gym name, role and sites are under the logo in the menu.
  - Before access is verified, `WorkspaceHeader` renders a neutral account placeholder with no identity or bell; on lost-access or unavailable pages (`WorkspaceScopeClear`), `ThemeSwitch` and **Se déconnecter** remain usable.
  - The menu and Dashboard shortcuts show only pages the role can open (`_lib/page-access.ts`). A page refused by the role keeps the menu and header, names the missing access and returns to the same gym (`WorkspaceRefusal`).
  - Phones show one top bar with brand, bell, theme, account and the menu button, all `44px` targets. Below `360px` the brand keeps only its mark.
  - Content column caps at `max-w-[100rem]` (`1600px`), centred on wider screens, with `min-w-0` to prevent horizontal overflow; main content stack uses `flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8`.
- **Scan Order for Operational Lists (Members, Memberships, Deadlines):**
  1. Identity first (full name, stable `#` reference when disambiguation matters).
  2. Scope & status second (site name, clear `StatusPill` distinguishing member vs. membership vs. payment state).
  3. Next authorized action last (right-aligned on desktop, full-width or cleanly wrapped below on mobile).
- **Information Density:** Keep operational rows scannable without crowding. Group related filters inside a single grey tray above the list, and keep primary actions visually distinct from secondary utilities (export, filter reset).

---

## 6. Depth & Elevation

Gymtrack avoids heavy box shadows. Hierarchy comes from **three quiet elevation steps** and hairline dividers:

| Layer | Light Mode Surface | Dark Mode Surface | Separation Mechanism |
|---|---|---|---|
| **Level 0 — Canvas** | `#ffffff` (`--background`) | `#0b0b0c` (`--background`) | Base page ground |
| **Level 1 — Frame (menu and top bar)** | `#f3f3f1` (`--sidebar`) | `#17171a` (`--sidebar`) | Surface contrast; no line |
| **Level 2 — Cards & Panels** | `#ffffff` (`--card`) | `#111113` (`--card`) | `ring-1 ring-foreground/10` or `border-border` |
| **Level 3 — Popovers & Dialogs** | `#ffffff` (`--popover`) | `#141417` (`--popover`) | Border, `shadow-2xl` and a `bg-black/50` backdrop (Radix `Dialog`, `AlertDialog`, `Sheet`) |

---

## 7. Do's and Don'ts

### Do
- **Do** use semantic Tailwind classes (`bg-card`, `text-muted-foreground`, `border-border`, `bg-primary`) and merge class names with `cn()`.
- **Do** compose existing primitives (`PageHeader`, `Card`, `EmptyState`, `StatusPill`, `StatusMessage`, `Button`, `Input`) before creating new abstractions.
- **Do** design every state up front: loading skeleton, populated, empty, filtered-empty, pending mutation, validation error, denied, and suspended read-only.
- **Do** keep `lucide-react` icons consistently sized (`size-4`) and mark decorative icons `aria-hidden="true"`.
- **Do** use confirmation dialogs for consequential destructive actions (e.g., payment reversal, role reassignment).
- **Do** verify both dark and light themes and both desktop and mobile viewports.

### Don't
- **Don't** use raw Tailwind palette classes (`slate-*`, `emerald-*`, `gray-*`), inline hex colors, inline styles, or `!important` overrides in components (`pnpm lint:standards` guards this).
- **Don't** convey status by color alone—every pill or message needs a clear text label.
- **Don't** blur member status (`active`/`inactive`) with membership validity or payment status.
- **Don't** add a second font, an uppercase label above a heading, animation library, global toast library, or `@ui-sdk` presentation CSS.
- **Don't** use a `<button>` for plain navigation or an `<a>` for state-changing mutations.
- **Don't** trust client-side selectors or hidden controls as authorization; server and RLS remain authoritative.

---

## 8. Responsive Behavior & Accessibility

- **Mobile-first layout:** Stack filter bars, header actions, and card rows cleanly on narrow screens (`< 640px`), expanding into multi-column grids/rows at `sm` (`640px`), `md` (`768px`), and `lg` (`1024px`).
- **Overflow protection:** Apply `min-w-0`, `flex-wrap`, and `break-words` on headers, action rows, and long organization/member names so buttons never clip outside the viewport.
- **Mobile navigation:** Bottom bar for daily pages and a `Sheet` drawer for the full menu, with focus return.
- **Touch & input ergonomics:** Inputs use `text-base` on mobile (`md:text-sm` on desktop) to prevent iOS Safari zoom. Operational links, pagination controls, and native `<select>` filters use `min-h-11` / `h-11` (`44px`) touch targets; keep interactive controls comfortably tappable and well spaced.
- **Keyboard & screen readers:**
  - Every interactive element keeps a visible `focus-visible` ring (`ring-3 ring-ring/50` on shadcn primitives; `ring-2 ring-ring ring-offset-2` on `components/actions.tsx` helpers and operational links).
  - Icon-only controls require an explicit accessible name (`aria-label` or `sr-only`).
  - Inline async updates announce via `role="status"`; actionable errors announce via `role="alert"`.
- **Reduced motion:** `globals.css` enforces a global `@media (prefers-reduced-motion: reduce)` floor (`0.01ms` animations/transitions, `scroll-behavior: auto`). Keep transitions CSS-only.

---

## 9. Agent Prompt Guide

### Quick Token Cheat Sheet
- Canvas: `bg-background text-foreground` (`#ffffff` light / `#0b0b0c` dark)
- Card: `bg-card text-card-foreground ring-1 ring-foreground/10 rounded-xl`
- Primary CTA: `<Button>` (`bg-primary text-primary-foreground`, `#0b0b0c` light / `#f5f5f7` dark)
- Secondary / Utility CTA: `<Button variant="outline">` or `<Button variant="secondary">`
- Destructive CTA: `<Button variant="destructive">` (or `DESTRUCTIVE_ACTION_CLASS` for confirmed commands)
- Muted metadata: `text-muted-foreground`
- Status chips: `<StatusPill tone="positive | caution | critical | neutral | info" label="..." />`

### Ready-to-Use Prompts

**Read-only screen critique:**
> Review `/dashboard/members` against `PRODUCT.md` and `DESIGN.md` without editing code. Check desktop and mobile layouts in both dark and light themes. Evaluate how fast staff can identify a member, confirm site and status scope (without conflating member status with membership/payment state), and spot the next authorized action. Return the 3 highest-impact findings.

**Design & build a screen slice:**
> Build/update `<screen>` following `PRODUCT.md`, `DESIGN.md`, and `docs/UI-UX.md`. Compose `WorkspaceShell`, `PageHeader`, `Card`, `StatusPill`, and `EmptyState` using semantic tokens only (no raw palette classes or hex values). Cover loading, empty, filtered-empty, pending, error, denied, and suspended read-only states across mobile and desktop in both dark and light themes.

**Pre-ship visual & accessibility polish:**
> Audit `<screen>` against `DESIGN.md` Sections 4, 7, and 8: verify semantic token compliance, focus-visible rings, icon accessible names, mobile wrapping (`min-w-0`), `role="alert"`/`role="status"` announcements, and dark/light contrast parity.

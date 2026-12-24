# Gymtrack Design System (`DESIGN.md`)

> Single-file visual and interaction specification for Gymtrack's web application (`apps/web`).
> Executable token source: [apps/web/src/app/globals.css](apps/web/src/app/globals.css).
> Component and workflow rules: [docs/UI-UX.md](docs/UI-UX.md).

---

## 1. Visual Theme & Atmosphere

Gymtrack is a **calm, high-clarity operational workspace** built for busy gym reception desks and multi-site operators. It pairs a **dark-mode-native palette** (deep green-black `#0c110f` with luminous emerald `#34d399`) with an equally maintained **warm-neutral light mode** (`#f7f6f2` with deep emerald `#047857`) for brightly lit front desks.

Visual hierarchy relies on **surface contrast, crisp hairline borders, and disciplined typography** rather than heavy drop shadows, gradients, or decorative motion. Every screen prioritizes three questions for staff: *Who is this? What state are they in? What authorized action can I take next?*

**Key Characteristics:**
- **Dark-first with full light parity:** `html.dark` is the initial default; a pre-paint script restores `gymtrack-theme` from `localStorage` and synchronizes across tabs via `ThemeSwitch`.
- **Emerald operational identity:** Green is reserved for brand accents, primary CTAs, focus rings, and positive states—never washed across entire backgrounds.
- **Border-driven depth:** Elevated panels and cards separate via subtle surface steps and `1px` borders/rings rather than heavy shadows.
- **System-native speed:** One zero-dependency system sans stack (`--font-sans`) and CSS-only transitions.
- **Accessible by construction:** Semantic status pairs always include text labels (`StatusPill`, `StatusMessage`), visible `3px` focus rings, and a global `prefers-reduced-motion` floor.

---

## 2. Color Palette & Roles

All UI components must use semantic Tailwind tokens (`bg-background`, `text-foreground`, `bg-card`, `text-muted-foreground`, `border-border`, `ring-ring`, etc.). Both themes maintain at least **4.5:1** text contrast on their paired surfaces.

### Surface & Text Tokens

| Token | Light Mode | Dark Mode (Default) | Functional Role |
|---|---|---|---|
| `--background` | `#f7f6f2` (Warm Paper) | `#0c110f` (Deep Forest Black) | Primary page canvas |
| `--foreground` | `#18211d` (Deep Charcoal Green) | `#e9eeeb` (Soft Mint White) | Primary body and heading text |
| `--card` | `#ffffff` (Pure White) | `#121916` (Elevated Slate Green) | Primary container cards and tables |
| `--card-foreground` | `#18211d` | `#e9eeeb` | Text inside cards |
| `--popover` | `#ffffff` | `#141c18` (Overlay Surface) | Dropdowns, combobox popups, menus |
| `--popover-foreground` | `#18211d` | `#e9eeeb` | Text inside overlays |
| `--secondary` | `#f0efe9` (Warm Stone) | `#1b2420` (Muted Forest) | Secondary buttons and subtle fills |
| `--secondary-foreground` | `#24302b` | `#e9eeeb` | Text on secondary surfaces |
| `--muted` | `#efeee9` | `#1b2420` | Neutral pill backgrounds, card footers, disabled fills |
| `--muted-foreground` | `#5b665f` (Sage Gray) | `#9aa8a1` (Muted Sage) | Supporting copy, breadcrumbs, metadata, placeholders |
| `--accent` | `#eaf6f0` (Pale Emerald Wash) | `#16241d` (Deep Emerald Wash) | Active highlights and subtle brand tints |
| `--accent-foreground` | `#0b5d45` | `#d7f5e7` | Text on accent surfaces |

### Brand, Structure & Destructive Tokens

| Token | Light Mode | Dark Mode | Functional Role |
|---|---|---|---|
| `--primary` | `#047857` (Emerald 700) | `#34d399` (Emerald 400) | Primary CTAs, eyebrows, active links |
| `--primary-foreground` | `#ffffff` | `#052e22` | High-contrast text on `--primary` |
| `--ring` | `#047857` | `#34d399` | Keyboard `focus-visible` outlines (`ring-3 ring-ring/50`) |
| `--destructive` | `#b42318` (Crimson) | `#f87171` (Coral Red) | Destructive button text/borders and invalid field rings |
| `--border` | `#e2e1d9` | `#253029` | Dividers, table lines, outline borders |
| `--input` | `#d8d7cf` | `#2c3a32` | Form input borders and dark input fill base |

### Semantic Status Pairs

Every status surface pairs a background, foreground, and border token. Never mix across tones.

| Semantic Tone | Token Group | Light Mode (BG / Text / Border) | Dark Mode (BG / Text / Border) | Use |
|---|---|---|---|---|
| **Success / Info** | `--success*` | `#e6f4ed` / `#166044` / `#a9d9c2` | `#052e23` / `#a7f3d0` / `#0f6a4f` | Active records, confirmations, positive states |
| **Warning / Caution** | `--warning*` | `#fff4de` / `#7a4b05` / `#e8cf9c` | `#3f2604` / `#fde68a` / `#8a5a11` | Expiring soon, suspended notices, recovery actions |
| **Danger / Critical** | `--danger*` | `#fff0f1` / `#a3213e` / `#edb8c4` | `#4c0519` / `#fecdd3` / `#9f1239` | Overdue periods, errors, denied states, reversals |
| **Neutral** | `--muted` / `--foreground` / `--border` | `#efeee9` / `#18211d` / `#e2e1d9` | `#1b2420` / `#e9eeeb` / `#253029` | Inactive or neutral metadata |

### Sidebar & Chart Tokens

- **Sidebar:** `--sidebar` (`#fbfaf6` light / `#0f1613` dark), `--sidebar-border` (`#e5e4db` / `#222d26`), `--sidebar-accent` (`#efeee9` / `#1b2420`), `--sidebar-primary` (`#047857` / `#34d399`).
- **Charts:** `--chart-1` through `--chart-5` progress across emerald, teal, lime, amber, and rose (`#047857`, `#0d9488`, `#65a30d`, `#b45309`, `#9f1239` in light; `#34d399`, `#2dd4bf`, `#a3e635`, `#fbbf24`, `#fb7185` in dark).
- **Text Selection:** `color-mix(in oklch, var(--primary) 24%, transparent)` with `--foreground` text.

---

## 3. Typography Rules

### Font Stack
- **Primary & Heading (`--font-sans`, `--font-heading`):** `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, system-ui, sans-serif`
- **Antialiasing:** `-webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;`
- **Rule:** Do not add a second web font or external font dependency.

### Type Hierarchy

| Role | Size | Weight | Tracking / Leading | Styling & Use |
|---|---|---|---|---|
| **Page Title (`h1`)** | `30px` (`text-3xl`) → `36px` (`sm:text-4xl`) | `600` (Semibold) | `tracking-tight`, `text-balance`, `break-words` | Top-level route title inside `PageHeader` |
| **Eyebrow** | `12px` (`text-xs`) | `600` (Semibold) | `tracking-[0.2em]`, `uppercase` | `text-primary`; section/domain context above `h1` |
| **Section / Card Title** | `16px` (`text-base`) | `500–600` | `leading-snug` | `CardTitle` (`font-medium`) and section headings (`font-semibold`) |
| **Page Description / Body** | `15px` (`text-[15px]`) | `400` | `leading-relaxed` | `text-muted-foreground` (`max-w-3xl` in headers) |
| **UI Body / Controls / Cards** | `14px` (`text-sm`) | `400` / `500` | Default / `leading-relaxed` | Buttons, card content, table cells, form labels, status messages |
| **Breadcrumb** | `13px` (`text-[13px]`) | `400` / `500` (current) | Truncated at `max-w-[14rem]` | `text-muted-foreground`; current page in `text-foreground font-medium` |
| **Status Pill / Metadata** | `12px` (`text-xs`) | `600` (pill) / `400` (hint) | `tracking-wide uppercase` (pill) | `StatusPill`, filter status announcements, small badges |

---

## 4. Component Stylings

Gymtrack uses **shadcn/ui (`radix-nova`)** with Radix primitives in `apps/web/src/components/ui/` and shared operational primitives in `apps/web/src/components/`. Feature-specific UI stays inside its route's `_components/` directory.

### Radius System
Base token `--radius: 0.625rem` (`10px`):
- `--radius-sm`: `6px` (`0.6x`)
- `--radius-md`: `8px` (`0.8x`) — small buttons
- `--radius-lg`: `10px` (`1.0x`) — default buttons, inputs, status messages
- `--radius-xl`: `14px` (`1.4x`) — standard cards, dialogs
- `--radius-2xl`: `18px` (`1.8x`) — `EmptyState`, `StateCardView`, and grouped filter cards
- `rounded-full` — `StatusPill` chips

### Core Primitives

- **`Button` (`components/ui/button.tsx`):**
  - Variants: `default` (`bg-primary text-primary-foreground hover:bg-primary/80`), `outline` (`border-border bg-background hover:bg-muted`; dark `bg-input/30`), `secondary` (`bg-secondary`), `ghost` (`hover:bg-muted`), `destructive` (`bg-destructive/10 text-destructive hover:bg-destructive/20`), `link` (`text-primary hover:underline`).
  - Sizes: `xs` (`h-6 px-2 text-xs`), `sm` (`h-7 px-2.5 text-[0.8rem]`), `default` (`h-8 px-2.5 text-sm`), `lg` (`h-9 px-2.5 text-sm`), plus square `icon`, `icon-xs`, `icon-sm`, `icon-lg`.
  - States: `focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50`, tactile `active:not-aria-[haspopup]:translate-y-px`, `disabled:opacity-50`, `aria-invalid` crimson ring.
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
  - Stacks optional uppercase emerald eyebrow, `h1`, `max-w-3xl` muted description, and wrapping right-aligned action row (`flex-wrap items-center gap-2 min-w-0`).

- **`StatusPill` & `StatusMessage` (`components/status.tsx`):**
  - `StatusPill`: `rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide`. Text label is mandatory; color never carries meaning alone.
  - `StatusMessage`: `rounded-lg border px-3 py-2.5 text-sm leading-relaxed` with bold `Label:` prefix. Automatically sets `role="alert"` for `critical`/`caution` and `role="status"` for `positive`/`info`/`neutral`.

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
  - Persistent navigation sidebar lives in the dashboard layout (`--sidebar` surface) and contains navigation only.
  - Collapsed desktop sidebar: pointing at or keyboard-focusing an icon (page links and **Expand sidebar**) shows its name to the right in a portaled Radix tooltip (`bg-popover`, no delay, no animation, `Escape` dismisses). The tooltip is `aria-hidden` and the trigger gets no `aria-describedby`, so the name already on the link is announced once. No `title`. Nothing is added when expanded or in the mobile sheet; names come from the navigation passed to `SidebarPanel`.
  - Unified sticky `WorkspaceHeader` sits above all `/dashboard` pages with the shared page path (breadcrumb), factual site label (not a selector), notification bell (for all active staff), `ThemeSwitch`, and `AccountMenu` (Radix DropdownMenu with email, role, organization, conditional `Switch organization`, and `POST /logout`).
  - Before access is verified, `WorkspaceHeader` renders a neutral account placeholder with no identity or bell; on lost-access or unavailable pages (`WorkspaceScopeClear`), `ThemeSwitch` and **Se déconnecter** remain usable.
  - The menu and Dashboard shortcuts show only pages the role can open (`_lib/page-access.ts`). A page refused by the role keeps the menu and header, names the missing access and returns to the same gym (`WorkspaceRefusal`).
  - At `360px`, the mobile top bar keeps brand, bell, theme, account, and navigation drawer trigger on one line with `>= 44px` targets and the breadcrumb/site label below.
  - Content column caps at `max-w-[90rem]` (`1440px`) with `min-w-0` to prevent horizontal overflow; main content stack uses `flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8`.
- **Scan Order for Operational Lists (Members, Memberships, Deadlines):**
  1. Identity first (full name, stable `#` reference when disambiguation matters).
  2. Scope & status second (site name, clear `StatusPill` distinguishing member vs. membership vs. payment state).
  3. Next authorized action last (right-aligned on desktop, full-width or cleanly wrapped below on mobile).
- **Information Density:** Keep operational rows scannable without crowding. Group related filters inside a single calm card above the list, and keep primary actions visually distinct from secondary utilities (export, filter reset).

---

## 6. Depth & Elevation

Gymtrack avoids heavy box shadows. Hierarchy comes from **three quiet elevation steps** and hairline dividers:

| Layer | Light Mode Surface | Dark Mode Surface | Separation Mechanism |
|---|---|---|---|
| **Level 0 — Canvas** | `#f7f6f2` (`--background`) | `#0c110f` (`--background`) | Base page ground |
| **Level 1 — Navigation Rail** | `#fbfaf6` (`--sidebar`) | `#0f1613` (`--sidebar`) | `1px` `--sidebar-border` |
| **Level 2 — Cards & Panels** | `#ffffff` (`--card`) | `#121916` (`--card`) | `ring-1 ring-foreground/10` or `border-border` |
| **Level 3 — Popovers & Dialogs** | `#ffffff` (`--popover`) | `#141c18` (`--popover`) | Border + backdrop isolation (native `<dialog>` for drawers/confirmations) |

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
- **Don't** add a second font, animation library, global toast library, or `@ui-sdk` presentation CSS.
- **Don't** use a `<button>` for plain navigation or an `<a>` for state-changing mutations.
- **Don't** trust client-side selectors or hidden controls as authorization; server and RLS remain authoritative.

---

## 8. Responsive Behavior & Accessibility

- **Mobile-first layout:** Stack filter bars, header actions, and card rows cleanly on narrow screens (`< 640px`), expanding into multi-column grids/rows at `sm` (`640px`), `md` (`768px`), and `lg` (`1024px`).
- **Overflow protection:** Apply `min-w-0`, `flex-wrap`, and `break-words` on headers, action rows, and long organization/member names so buttons and breadcrumbs never clip outside the viewport.
- **Mobile navigation:** Uses a native `<dialog>` drawer with focus management and focus return.
- **Touch & input ergonomics:** Inputs use `text-base` on mobile (`md:text-sm` on desktop) to prevent iOS Safari zoom. Operational links, pagination controls, and native `<select>` filters use `min-h-11` / `h-11` (`44px`) touch targets; keep interactive controls comfortably tappable and well spaced.
- **Keyboard & screen readers:**
  - Every interactive element keeps a visible `focus-visible` ring (`ring-3 ring-ring/50` on shadcn primitives; `ring-2 ring-ring ring-offset-2` on `components/actions.tsx` helpers and operational links).
  - Icon-only controls require an explicit accessible name (`aria-label` or `sr-only`).
  - Inline async updates announce via `role="status"`; actionable errors announce via `role="alert"`.
- **Reduced motion:** `globals.css` enforces a global `@media (prefers-reduced-motion: reduce)` floor (`0.01ms` animations/transitions, `scroll-behavior: auto`). Keep transitions CSS-only.

---

## 9. Agent Prompt Guide

### Quick Token Cheat Sheet
- Canvas: `bg-background text-foreground` (`#f7f6f2` light / `#0c110f` dark)
- Card: `bg-card text-card-foreground ring-1 ring-foreground/10 rounded-xl`
- Primary CTA: `<Button>` (`bg-primary text-primary-foreground`, `#047857` light / `#34d399` dark)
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

# UI/UX guide

Screen behaviour, dialogs, copy and component rules for web UI changes. Read it with the
[web rules](../apps/web/AGENTS.md). [DESIGN.md](../DESIGN.md) owns colours, type, component look
and the page shell.

Write gym screens in French with the words of [the glossary](../CONTEXT.md#french-words-on-gym-screens),
including labels that only a screen reader reads, loading texts and errors. The page
declares French; Platform administration declares and uses English. Show a label for a
status, never the stored value. `screen-language.test.mjs` refuses English text in the
translated folders, and `frontend-screens.spec.ts` checks the opened pages.

Use the [official shadcn/ui docs](https://ui.shadcn.com/docs) and
[component catalog](https://ui.shadcn.com/docs/components) for current APIs.
shadcn/ui copies component source into this repository; we own that source.

## Where things belong

- `apps/web/components.json` owns CLI paths and style configuration.
- `apps/web/src/components/ui/` contains the shared shadcn components and local
  primitives. Use Button, FieldLabel, Input and NativeSelect for controls.
  Use Alert for messages, Badge for labelled status, Skeleton for loading and
  Table for tabular data. Use the shared Pagination for workspace lists.
- Feature components belong outside `components/ui/`. Existing shared components
  such as `actions.tsx` and `text-field.tsx` still have callers. Inspect those
  callers before replacing them; migrate a complete affected journey together.
- Use AsyncCombobox for searchable options. Keep permissions, endpoint queries,
  result validation and option labels in the feature that owns the data.
- Use `TimeZoneCombobox` (`apps/web/src/components/time-zone-combobox.tsx`) for
  all organization and site time zone fields. It wraps `AsyncCombobox` over
  `Intl.supportedValuesOf("timeZone")`, omits UTC offsets from labels, supports
  case-insensitive and `Morocco`/`Maroc` search, pins the current value even
  when absent from the browser list (e.g. `UTC`), and submits the exact IANA
  identifier.
- `@ui-sdk/react` and `@ui-sdk/core` are approved only for behaviours the installed shadcn/Radix
  controls do not provide cleanly. The membership member picker, the Caisse collector picker and the
  Historique person picker use them. Style them with the semantic tokens and keep their CSS and other component libraries
  out of the app. Compare any further use with the installed components first, and keep server
  authorization and Server Action contracts in the existing request path.

## Before building a screen

1. Identify the user, task, permitted actions and relevant loading, empty, error,
   denied and success states. Keep existing authorization and retry behavior.
2. Inspect local components, then the official catalog. Compose installed
   components before creating another shared abstraction.
3. Add missing components with the CLI from `apps/web`, reviewing its changes
   to source, dependencies and global CSS before committing:

   ```sh
   cd apps/web
   pnpm dlx shadcn@latest add dialog
   ```

   Setup already exists. Do not rerun `init` or overwrite customized components
   during an ordinary feature task. Use the configured Radix style. Install only
   what the task needs; do not copy component implementations from memory or blogs.
4. Compose the screen with Tailwind layout utilities. Keep screen-specific behavior
   in feature components. Change `components/ui/` only for a shared requirement
   or a verified component defect, and check its callers.

## General rules

- Use `PageHeader` (`components/page-header.tsx`) for a screen's `h1`,
  description and primary actions, and `EmptyState` (`components/empty-state.tsx`)
  for a heading-plus-description empty result. Keep screen-specific layout in the
  screen; these components only encode the repeated, stable meaning.
- Label inputs, associate inline errors with their fields, and expose pending
  state without false success or duplicate submission. Reuse current validation;
  installing shadcn does not require React Hook Form or Zod.
- Use 32px controls in dense rows, 40px controls for standard forms and 44px
  controls for primary operational or touch actions. Use tabular numbers for
  amounts, counts, dates and member codes in tables and overview widgets.
- Use `apps/web/src/lib/format.ts` for site-local dates and timestamps and for
  MAD amounts in exact minor units. Format a calendar date as a date and
  use the record’s site time zone for timestamps.
- Write every amount as `12 000,00 MAD`, with no-break spaces so it never splits
  over two lines. `formatPrice` takes a plan price such as `12000.00` and
  `formatMad` takes minor units.
  `pnpm lint:standards` refuses a raw price in a workspace screen.
- Date labels use one shared vocabulary across Dashboard, Échéances, CSV export,
  Membership details, registration preview, cash receipts, and shared receipt
  text: **Fin d'abonnement** (last included day),
  **Renouvellement à partir du** (first day a renewal can
  start, shown on registration/renewal receipts only when on or after the site
  collection day and never on late-payment receipts), and
  **Paiement dû le** (day a period should have been paid). Dashboard deadline
  cards use the payment statuses of Échéances (`paymentLabels`).
- Use confirmation dialogs for consequential destructive actions. Use inline
  feedback or toasts where appropriate; do not add a toast dependency for every
  successful interaction. Add overlays, tables or form libraries only when needed.
- Preserve component accessibility props, ARIA relationships, keyboard handling,
  focus visibility and dialog focus restoration. Give icon-only buttons an
  accessible name. Use `lucide-react` icons with consistent sizing, normally
  `size-4`; decorative icons should be hidden from assistive technology.
- Payment and deadline rows use native table semantics at every width. Keep the
  column headers available to assistive technology when rows become mobile cards;
  do not replace native table roles with redundant ARIA roles. Announcement
  readings expand in the page flow so the full list scrolls with the keyboard;
  the load-more control keeps focus while loading and when the last page arrives.
- Members, Memberships, Plans, Caisse and Historique show **Réinitialiser**
  only while the address holds a filter or a search (`_lib/applied-filters.ts`).
  An unavailable list, an invalid filter or a site outside the reader's access keeps
  the action. A role that cannot open the page at all does not get it. Clearing shows the
  complete list and moves the focus to the first filter field. The fields never
  move when the action appears.
- Under 640 px, Échéances, Caisse and Historique show each table row as a card with its
  actions (`_components/phone-rows.ts`). The same elements are restyled, so a row
  and its actions exist once. Rows keep native table elements and an
  accessible name: the member and number, or the amount and date.
- Wide payment and deadline tables keep their **Actions** column in view with
  `phoneRows.pinned`, so collecting never needs a sideways scroll.
- Build list and detail pages from `dashboard/_components/record-ui.tsx`. A list
  has one filter tray above the rows, and the whole row opens the record. A
  detail page starts with a `PageHeader` that carries the back link and status.

## Dialogs and forms

- Use Dialog for forms and confirmations. Dialogs center on desktop. On mobile, short tasks open from the bottom
  and wide routed forms fill the available viewport. Use Sheet for the mobile
  navigation drawer. Provide an accessible title and verify initial focus,
  Escape and focus restoration to the initiating control.
  Form dialogs pass `focusFirstField` so typing can start immediately. When a
  workspace page or dialog cannot load, use `WorkspaceFailure`.
  Intercepted forms show a dialog skeleton only after 300 ms of pending
  content. The same dialog stays mounted as pending content is replaced by the
  form, preserving its backdrop and focus. Escape cancels the form even before
  the dialog appears. Ordinary navigation uses page loading.
- Start each popup with `DialogHeader` and end it with `DialogActions`. The
  header keeps the title and close button visible while the content scrolls.
  Pass `closeLabel={null}` only when a stray close is unsafe: the cash and
  correction popups leave through their own **Annuler**, **Fermer** or **Pas encore rendu**, which stay
  blocked while a payment is being recorded.
- Successful member, membership, plan and role creation in a dialog offers
  the record, another creation or a return to the original workspace.
  Site creation offers another site while quota permits. Dialog edits
  return to the previous screen with a brief live announcement. Direct
  form URLs keep their existing destinations after a save.

### Unsaved changes

Forms ask before discarding typed values, through
`apps/web/src/components/unsaved-changes.tsx`.

- `useUnsavedChanges()` returns a guard: put its `track` ref on the element that holds the
  fields, send every way of leaving through `run(leave)`, render `DiscardChangesDialog`, and
  call `saved()` when a save succeeds without leaving the form.
- Forms inside a shared surface read the guard with `useSurroundingUnsavedChanges()`.
  `UnsavedChangesScope` adds one when none surrounds them, and `UnsavedEntry` tracks a field
  outside the form element.
- A form has changed when a named, non-hidden control differs from its first value, compared
  when the user leaves. Keep every user-entered value in such a control, with distinct `value`
  attributes on radio and checkbox inputs.
- A submitted change still asks after a refused or uncertain save. The question never claims
  that nothing was saved.
- Dialog forms ask on Cancel, the close button and Escape. Clicking outside does nothing.
- Full-page workspace forms (**Nouveau membre et encaissement**, **Annonces**, **Messages WhatsApp**, **Modifier le
  rôle et les sites**, and the six dialog forms opened directly as a page) share the shell guard
  (`useUnsavedChanges({ beforeUnload: true })`). Internal links ask before leaving, closing the
  mobile menu first: sidebar, member search, organization switch, back links, registration
  **Annuler**, and **Vérifier la liste des membres** during an uncertain registration. Modified
  or new-tab clicks and clicks on the open page never ask.
- `beforeunload` is armed on the first edit and removed on save, discard, leave or unmount, so a
  refresh or tab close shows the browser's own warning. Dashboard form popups arm it too.
- A save, logout, session change or automatic reload is never blocked: `bypass()` disarms
  `beforeunload` and closes any open discard dialog, also in an open popup.
- The question reads *Abandonner vos modifications ?*, *Ce que vous avez saisi sera perdu.*,
  *Continuer la saisie*, *Abandonner*.
- **Accepted limit:** browser Back and the Android Back gesture leave without asking. Browser
  history is never modified or intercepted.

## Sign-in and session

- The login form announces “Connexion…” while it submits and “Ouverture de votre espace…”
  during navigation.
- After the first password change on `/start`, the browser clears the form and the deadline text,
  announces “Mot de passe modifié. Ouverture de votre espace…” and signs in with the new password
  against the API's `sessionValidAfter` cutoff, retrying at most once when the first token falls
  in the cutoff second. It then opens first-site setup or the Dashboard. If automatic sign-in
  fails or the cutoff is absent, it shows “Mot de passe modifié. Connectez-vous avec votre
  nouveau mot de passe.” with a link to `/login`.
- After a password sign-in, the Dashboard shows a loading shell while the browser checks for a
  pending staff invitation. Protected content appears only after that check and a workspace
  frame for the signed-in user. The outage screen still detects invitations when onboarding
  confirms that access is not gated. See
  [login entry](api/organizations.md#login-entry).
- After a tab return of 60 seconds or more, `SessionCheckScreen` covers the
  workspace while access is checked. The content is hidden from the first
  instant and the cover stays blank for 400 ms, so a quick check shows no text.
  Then it shows **Vérification de votre accès…**; after 8 seconds or a failed
  check it adds **Réessayer**. **Vous êtes hors connexion.** appears at once.
  The screen shows no name, gym or page data, and announces each state once.
  When access is confirmed, the open dialog, typed values, scroll position and
  focus are the same as before (`lib/ui/view-position.ts`).

### Session end warning

- Sessions end one hour after the last recorded activity and after 8 hours in
  any case ([limits and timing](agents/architecture.md#session-expiry)). Two
  minutes before the end, `SessionExpiryGuard` opens an alert dialog over the
  current page, which stays mounted with its typed values.
- After inactivity it asks **Êtes-vous toujours là ?** and offers **Rester
  connecté** or **Se déconnecter**. Moving the mouse or typing elsewhere does
  not close it. A failed extension keeps the dialog open with a reason.
- Before the 8-hour end it says **Votre session se termine bientôt**, asks the
  person to save their work, and offers **J’ai compris**. That end cannot be
  postponed.
- At the end the page content is removed before anything else is painted,
  **Votre session est terminée** covers the screen, and the normal logout runs.
  Offline, the cover stays until the connection returns. The same check runs
  when a tab is shown again, a computer wakes up or a page returns from the
  browser history. Extending or ending the session applies to every open tab.
- When the limits are unknown and the server does not answer, **Votre session
  n’a pas pu être vérifiée** covers the page with **Réessayer** and **Se
  déconnecter**. The page returns after a successful check. An outage alone
  never signs the person out.
- Admin pages show the same dialog in English.

## Workspace and Dashboard

- No screen shows a breadcrumb. Pages below a list pass `back` to
  `PageHeader` or `WorkspaceShell`, and that link asks before typed values are lost.
- Every `/dashboard` workspace page shares one `WorkspaceHeader` holding the
  menu button, the [member search](#member-search), notification bell (with badge text
  hidden from screen readers so the button's accessible name matches WCAG 2.2
  Label in Name), `ThemeSwitch`, and keyboard-accessible `AccountMenu` (with
  **Changer d’organisation** only when the user belongs to multiple organizations,
  and `POST /logout` closing announcement realtime). The sidebar and mobile
  drawer hold navigation only.
- `dashboard-navigation-model.ts` owns the menu groups: **Au quotidien**,
  **Gestion** and **Administration**. Below 1024 px, `PhoneNavigation` shows up
  to four daily pages the role can open in a bottom bar. It uses the same
  unsaved-changes guard as the menu.
- When the desktop sidebar is collapsed, each icon shows its page name beside
  it on pointer hover and keyboard focus (dismissed by `Escape`, leaving or
  selecting). Screen readers hear the name once; the expanded sidebar and the
  phone menu are unchanged.
- The Dashboard uses the [focal tokens](../DESIGN.md#focal-tokens). **Résumé de la caisse** shows only today,
  this week and this month; its loading state keeps the loaded height so the lists below do not move. **Détail de la
  caisse** holds **Par encaisseur**, and **Par site** as a cash ticket. Each row leads with
  today's amount and keeps the week and month below it. From 1408 px (`wide:`), late payments, ending memberships and
  ended memberships stand side by side; between 1024 and 1408 px, late payments take the full row above the other two.
- The Dashboard starts with the daily actions: gym name and **Nouveau
  membre et encaissement**, cash-code or gym-status messages, the cash totals, **À encaisser en retard**,
  the two membership-end lists, the cash details, then shortcuts and the closed **Votre accès** section. An
  Owner's shortcuts show only below 1024 px, where the sidebar is hidden. Other
  roles see less on this page, so they keep them as large tiles on wide screens.
  With no lists and no cash, **Votre accès** starts open, and a role without any
  page is told to ask the Owner. A new daily list goes beside the deadline lists, never above the
  cash totals. **À encaisser en retard** has one card per unpaid period with its payment
  due date, a reminder and a link to the membership, and no collection action.
  It is absent for a role that cannot read billing periods.
- Navigation and shortcuts render while the overview streams. Each section has its
  own loading and failure state. Deadlines render before the cash breakdown, and skeletons match
  the final cards so late data does not move the actions.
- The dashboard invites an eligible staff member to set up a cash code when the
  gym requires one and they have none for it; the invitation disappears after
  setup and returns after an Owner reset or a policy change. A refused
  collection names the real cause and next action: a wrong code keeps the draft
  and refocuses the code field, a missing code offers setup in place without
  losing the operation, and a role without the collect grant points to the
  Owner instead of asking for a code. The same applies to an Owner reversal
  whose code was reset after the ledger page loaded: the refusal, not the
  loaded page, decides whether setup is offered.
- One popup corrects a payment, from Caisse and from the receipt or the payment list of a member. It loads
  once when it opens. **Annuler le paiement** names the plan, the dates and what happens to the membership, and
  asks for a reason. Then the same popup asks if the money was given back: **Argent rendu** records the person
  and where the money came from, **Pas encore rendu** closes it and the payment stays marked **À rendre** with
  the amount. **Corriger et encaisser** shows the right amount, the money still kept and the exact movement
  before saving. When a correction is not possible, a sentence says why and what to do. A cancelled payment
  keeps **Voir la correction**. Both payments name each other by the first 8 characters of their receipt; the
  popup shows the full reference. A payment cancelled before returns were recorded is not marked in the list;
  its popup asks the question. After a lost answer the popup stays open with **Vérifier le résultat**. When that
  retry is refused for its cash code, the popup asks only for the code and repeats the same operation. After a
  conflict, or when the payment was already cancelled elsewhere, closing the popup refreshes the page once.
- In a suspended gym the Owner's Dashboard status panel says **Votre salle est
  suspendue** with "Les inscriptions, les paiements et les modifications sont
  arrêtés. Vos membres, vos paiements et votre historique restent visibles.
  Rien n’a été supprimé.", links **Télécharger mes données** to the export card
  anchor (`/dashboard/gym?organization=…#gym-export`) and **Voir mon
  abonnement**, and shows the suspension WhatsApp contact with the gym name in
  its message. Without a configured number it says "Contactez l’équipe
  GymTrack." without a link. No suspension reason appears. Staff see only "Cette
  salle est en lecture seule pour le moment. Rien ne peut être enregistré.
  Parlez-en au propriétaire de la salle." with no contact, export,
  subscription link or reason.

### Member search

- `member-search/header-member-search.tsx` puts one search on every workspace page for a role that
  can open **Membres**. From 1024 px it is a field with a results panel. Below, a button opens it
  as a dialog. The Dashboard has no second search.
- Results load after a pause of 250 ms, at most 10. Each names the member, code, site and
  **Trouvé par : Code**, **Téléphone** or **Nom**. Payment and membership dates show only when the
  API sends them, in the words of `membership-payment.ts`.
- Row actions open over the current page, so its list, filters and scroll stay. **Encaisser**,
  **Renouveler** and the settlement use the `CheckoutWorkspace` popups, and the results refresh
  after a recorded payment. Actions a role may not use are absent.
- **WhatsApp** opens the message window for a started, not suspended membership. Without a phone
  the button is disabled and **Ajouter un numéro** saves one in place.
- **Chercher dans les archives** repeats the search among archived members only. New text goes back to the members.
- Enter opens nothing by itself. The arrows move between results, and Escape closes them and
  returns to the field. A click outside closes the panel, except while a popup is open.
- With no result, **Nouveau membre** opens the registration, or the simple form for a role that
  cannot register, with the typed phone or name filled in. A short number, which looks like a code, fills nothing.

## Members, plans and memberships

- A member detail shows a private circular photo or the member's initial. Users with Member update permission at that site choose a JPEG, PNG or WebP picture of up to 25 MB, adjust a square crop by dragging or with labelled sliders, and save. They can also change or remove it. The dialog stays open with a French reason when a save fails. A staff detail shows the account photo to an Owner. The staff account owner edits it in the **Mon profil** dialog opened from the account menu. The same dialog is available on the no-access, no-sites, organization picker and Platform Admin screens. The Dashboard account menu offers **Changer le mot de passe** immediately before **Se déconnecter**; it sends an email link through the existing password recovery flow.
- Choosing a member anywhere in the dashboard opens the profile in a popup: centered on a computer,
  full screen on a phone. Closing it goes back in the browser history, to the same page, filters,
  search and scroll position. A refresh or a shared link opens the same profile as a full page, where
  **Retour aux membres** restores the search, site, status and page carried from the Members list.
- The profile starts with **Abonnement et paiement**, for a role that reads memberships and periods. It uses the words of
  `_lib/membership-payment.ts` and one action: **Encaisser** when an amount is owed, **Encaisser ou Non payé** when none was
  recorded, else **Renouveler**. The Owner can also cancel an unpaid membership, with a reason. A Members row shows the same
  words and action.
- Then it has three sections, each with its own right: **Abonnements**, **Règlements** (state, due
  date and amount) and **Paiements**. Past payments load only after **Voir les paiements**, at most 25,
  newest first. Without the right, the section makes no request and a short text says that the role
  does not allow it.
- Below them, **Derniers rappels** lists at most five confirmed reminders, newest first: type, date concerned, language,
  person and time. It comes with the profile read. It says **Aucun rappel confirmé.** when empty, and is not shown to a role
  that may not read memberships.
- Staff edit, collect, renew, open a receipt or prepare a WhatsApp message from the profile. After a payment,
  **Préparer le reçu WhatsApp** makes one read and shows a receipt that names the paid period. Show one
  popup at a time: the profile is hidden while another popup is open and comes back when it closes.
  Escape, the close button and the browser back button ask before an unfinished edit is lost.
- **Changer de site**, in the profile actions, is shown to the Owner and to a custom role with that permission and access to the
  member's site, when at least two sites are available. The assistant role never sees it. The popup names the current and the new
  site, what follows the member, what stays, and that the former team loses the profile. It opens without a request. A lost answer
  locks the fields and **Réessayer** sends the same request. After the move the focus returns to the button and the result is
  announced in the profile. A receipt keeps the name and time of the site that collected it.
- **Archiver** and **Réactiver**, in the profile actions, are shown to the Owner and to a custom role with that permission at the
  member's site. The popup lists what changes and what stays, warns when a membership still runs, and then offers **Archiver quand
  même**. After **Réactiver**, the profile offers **Renouveler** as a separate choice. An archived profile shows **Archivé le** and the
  date, keeps **Encaisser** for an old amount, and hides renewal, new memberships and reminders. In Members, the status **Archivés**
  lists the archives.
- When a member has left the reader's sites, an old page says « Ce membre n’est plus accessible depuis vos sites. » and never asks to
  retry. It adds « Rien n’a été enregistré. » only when no earlier attempt is uncertain.
- Every screen, receipt and export shows the short member code, such as `124`, without
  `GT-` or leading zeros. Dashboard and Members search accept this code and the old
  `GT-000123` number as well as names and phone numbers.
  The web app never calculates a code. When the API sends none, it shows the old number,
  and Caisse shows « — ».
  A Members row shows the name and code, then the phone (or **Sans téléphone**) and
  the site, then the status. The profile shows the code beside the name and
  keeps the email. A site outside the reader's authorized sites is
  **Ancien site autorisé** on both pages.
  For a profile opened from a shared link without filters, **Retour aux membres** opens the default Members view.
- The Members filter **Abonnement** offers **Tous** and **Sans abonnement** for roles that may read
  membership summaries. **Sans abonnement** sends `coverage=none`. The filter stays in pagination,
  profile and return links.
- An Owner of an active gym sees **Donner une formule** in the Members header. It turns on selection
  mode; the page stays a server component. A row checkbox has a 44 px target and the label
  **Sélectionner <name>**; archived rows have none, and selection mode is not offered with **Archivés**.
  The selection survives pages and filter changes and is kept in memory only. The sticky bar shows the
  count or filter selection, **Tout sélectionner dans ce filtre**, **Effacer** and **Continuer**. Selecting
  more than 500 members is refused with a clear message. **Tout sélectionner dans ce filtre** sends the
  current filter without loading the list.
- **Continuer** opens the dialog. It loads active plans when it opens, asks for one plan and an end date
  no earlier than today, and shows « Ces membres seront marqués comme déjà payés en dehors de GymTrack.
  Aucun paiement ni impayé n’est créé. » **Vérifier** shows the summary, such as « 37 membres recevront
  Mensuel jusqu’au 30/04/2027. 3 sont protégés. », and each protected member with code and reason
  (**Déjà couvert jusqu’au …**, **Archivé**, **Inactif**). Only members that can receive the plan get
  **Donner la formule à N membres**; with none to change there is no confirm button. A changed list shows
  the new numbers and « La liste a changé. Vérifiez avant de confirmer. » and asks for a new confirmation.
  A lost answer locks the form with **Vérifier le résultat** and repeats the same key, members, plan and
  date. A new key is created after each preview and each success. The result summary clears the selection,
  marks dashboard data changed and refreshes the page once on close. Focus returns to the trigger and the
  count and result are announced with `aria-live`.
- In the Members action row, **Mon code de caisse** opens personal code setup and
  **Nouveau membre et encaissement** opens registration. The registration form uses
  the same setup label when it asks for a cash code.
- Registration from Dashboard or Members replaces the form with its receipt
  in the same dialog. **Inscrire un autre membre** starts a clean attempt.
  The direct URL supports refresh and recovery. There the receipt opens
  over a short confirmation with **Voir le reçu** for reopening it.
- Before **Ajouter un membre** or **Nouveau membre et encaissement** saves, a member with the same phone or a very
  close name opens **Ce membre existe peut-être déjà** inside the form. Each match shows its name, code and site, the
  reason, and the membership end date only for a role that may read memberships. The title takes the focus.
  **Ouvrir le profil** asks before typed values are lost, **Créer quand même** saves, and **Modifier les
  informations** returns to the first name. Changing the name, phone or site removes the warning and its confirmation.
  With a payment, the warning comes before the cash code is used, and staff type the code again.
  Both forms share `members/_components/duplicate-warning.tsx`.
- When the answer to **Ajouter le membre** is lost, the form stays locked with **Réessayer**, which sends the same
  request again and shows the member already created.
- Membership details lists up to twelve recent payment periods under
  Règlements for roles that can collect cash or read receipts, so a period due
  today is collectable before Échéances shows it as overdue. Each period opens
  the same checkout dialog as Échéances. `/dashboard/caisse` redirects to the
  cash ledger.
- Registration, Add membership, **Renouveler** and **Enregistrer le règlement** ask the same question, **Paiement**:
  **Encaisser** or **Non payé** (`_components/payment-choice.tsx`). Nothing is chosen in advance and the button stays off until a
  choice is made. It then names the action and the amount, such as « Encaisser · 200,00 MAD ». A role that cannot collect sees only
  **Non payé**, and a free plan asks nothing. The cash code is asked only for **Encaisser**. The end date is calculated and shown,
  never typed. When the plan changed meanwhile, the form keeps the typed values, shows the current price and end date, and asks for
  a new confirmation. **Non payé** creates no receipt.
- After **Encaisser**, the Owner and roles with the permission also see **Modifier le prix** in these four forms, and when
  collecting an unpaid amount (`_components/price-change-field.tsx`). It asks for **Prix final (MAD)** and **Motif**, both
  required. The detail shows **Réduction** or **Supplément**, and the button names the final amount. **Garder le prix normal**
  closes it, and choosing another plan clears it. Receipts show **Prix normal**, the difference and **Montant**, never the reason.
  The periods of a member show the normal price, and **Paiements** shows what was paid.
- In Add membership, a blank plan search with no active results prompts the Owner to manage plans and asks other staff to contact an Owner. A search with no matches offers **Effacer la recherche**, which keeps the dialog, selected site and member search. A plan load failure uses the membership error state.
- In Add and Edit plan, **Devise** is rendered as a fixed disabled MAD field with a muted dashed surface, full-contrast text in both themes, Tab skipping from Price to Status, and the explanation "Tous les prix sont en dirhams marocains (MAD)." The server ignores any submitted currency and always saves MAD. Creating a plan redirects with `RedirectType.replace` to the unfiltered plans list of the same organization (`?organization=…&created=…`) so Browser Back never reopens the finished form. When `created` matches a plan in the loaded organization list, a focused `role="status"` confirmation banner (`Alert` with semantic success tokens) is shown above the filters and `created` is removed from the address with `window.history.replaceState` so a refresh does not repeat it. Editing a plan still returns to its details page.

## Deadlines, cash and receipts

- Échéances has two lists. **À encaisser** shows money: the unpaid periods that staff recorded,
  with the phone, the amount, « À payer aujourd’hui » or « 3 jours de retard », and the total of
  the whole filter (**Retard**: 1 à 7, 8 à 30, plus de 30 jours). **À renouveler** shows
  memberships that end soon or have ended, and never a total: an ended membership is not a debt.
- À encaisser is absent for a role that cannot read billing periods, so À renouveler opens first.
  Links of earlier versions (`view=today`, `upcoming`, `expired`, `overdue`) open the same people.
- Échéances and the Dashboard deadline lists always offer **Rappel WhatsApp**, also for a member
  without a phone number. A receipt offers **Envoyer le reçu WhatsApp** and **Copier le reçu**.
- A receipt after a registration also offers **Envoyer la bienvenue**. It opens the same popup, without receipt lines and without the question.
- All WhatsApp buttons open the same **Message WhatsApp** popup. It shows the member, phone, reason
  and current details, a language choice (Français, Darija, English), an editable message,
  **Copier le message** and **Ouvrir WhatsApp**. The text names the gym, never Gymtrack. It speaks
  about money only when the member owes an amount. Changing the language after an edit asks first.
- The popup reads the texts of the gym once when it opens, and once for the whole queue. A text that the gym did not change is the
  default one. Texts use the first name. While it reads, the popup shows « Chargement du message… » and nothing can be sent. A failed read gives the default text
  with a notice and **Réessayer**, and never replaces typed words. An edit for one member never changes the text of the gym.
- When a detail of the text has no value, the message is empty and the popup names what is missing. Never show a sentence with a hole.
- For a receipt, only the introduction and, when the gym saved one, **Fin du message** are editable. The receipt lines stay read-only
  between them and are always part of the copied and opened text.
- **Ouvrir WhatsApp** opens an empty window on the click, checks the phone and details once, then
  opens WhatsApp with the checked phone. If something changed, the window closes and the popup shows
  the current values and keeps the typed words. If the browser blocks the window, the popup shows a link.
- Without a usable phone, people who can edit the member see **Ajouter un numéro**; others are told
  whom to ask. Copying still works.
- The staff member sends the message in WhatsApp. GymTrack cannot see it, so never say that WhatsApp sent or delivered a
  message, or that the member received it. One exception exists: a reminder that a person confirmed may be shown as sent by
  that person, as in « Rappel envoyé par Hamza ».
- After a reminder opened WhatsApp, also with the link of a blocked window, the popup asks **Avez-vous envoyé le message ?**
  The question takes the focus and stays until it is answered or the popup is closed. **Pas envoyé** and closing save nothing
  and make no request. **Message envoyé** saves one line with the type, language and period of that opening, never the text or
  the phone. A lost answer keeps the question with **Réessayer l’enregistrement**, which sends the same request. The focus then returns to
  **Ouvrir WhatsApp** and the result is announced. A receipt has no question.
- When a reminder popup opens, it reads the last confirmed reminder of the same type for this member once, and again if the
  type changes. Within 24 hours it shows who, when (in the time of the site) and for which date. Staff can always continue.
  Nothing is shown while it reads or when there is none; a failed read shows one quiet line.
- Échéances has a selection box for each row and one for the page. **Préparer les rappels** starts with the whole filtered list;
  with a selection it names the count, as in **Préparer les rappels (3)**. The selection survives a page change, keeps the order of the
  list and is dropped when a filter or the gym changes. A selection starts without a request; the whole list takes one read of at
  most 500 rows, and the popup then says so.
- The queue popup shows one member at a time with the same message body, « 3 sur 17 », **Précédent**, **Suivant** and **Passer**. One
  person, one message, one click: nothing is sent in bulk and no window opens by itself. The people and their order are fixed at the
  start, one line per member. The member shown is read again each time, never ahead. A member who paid, renewed, moved, cancelled,
  left the list or is no longer accessible gets the reason instead of a text.
- Going back and forth keeps the language, the typed text and an open question with its key, in memory only. If the facts changed, the
  typed text stays with « Les informations ont changé. Relisez votre message. » Moving waits while a check or a save runs. Closing
  with an edited text of a member who is not confirmed or skipped asks once. A confirmed member stays confirmed.
- At each member the focus goes to the heading with the name and position; after **Message envoyé** it goes to **Suivant**.
- The last screen, **Résumé**, lists confirmed members, passed members with the reason (**Sans confirmation** when nobody answered) and
  members without a number. **Ajouter un numéro** follows the site right; then **Préparer le message** opens that member.
- Échéances CSV export reports an empty export instead of downloading a
  header-only file.
- The cash ledger identifies the original collector by an authorized display name or role, including Owners, with an unknown-author fallback. The collector filter uses the same labels and includes deactivated accounts.
- Returning to the first ledger page keeps the active filters and shows the latest matching payments, including those recorded while browsing older pages.
- The Caisse date shortcuts apply the complete filter row immediately and mark the applied period. Dates entered by hand and other filter edits wait for **Appliquer les filtres**; a message makes that pending state clear. The period above the ledger and its empty state describe the applied dates, including on a shared URL.
- The cash-ledger collector picker cancels a superseded search through the web route to the API fetch. The picker displays results for the current search and keeps the existing error and retry state for a failed current request.

## Staff and roles

- **Équipe** shows the team first, then **Code de caisse**. The Owner is left out of the list. Each row is one link to the staff page with the name, role, first two site names (then "+N") and state. The email appears only when the name is missing or shared by two people on the page. A read-only gym shows the list without **Ajouter une personne** and without the cash code change.
- **Ajouter une personne**, in the header and in the empty list, opens the creation form in the shared dialog. Role options are read when the dialog opens. The dialog cannot be closed while an account is being created. A refused field keeps every value and takes the focus.
- The Staff creation form lists the Caissier preset even when there are no custom roles. Review its cashier permissions and choose at least one site before creating the account. The form identifies unavailable permissions and same-name role conflicts.
- Staff details shows organization-wide site access for the protected Owner.
  For other staff accounts, it shows their assigned site names or **Aucun accès à un site**.
  It shows the deactivation date only for a deactivated person.
- Staff and role pages never show an identifier, a permission key, a catalogue version or an unformatted date. The web application gives each permission key its French name and one-sentence explanation in `roles/permission-words.ts`; `permission-words.test.mjs` fails when the API catalogue has a key without them, and the screen then shows the API label. A key that left the catalogue reads "Cette autorisation n’est plus disponible". The role page says nothing about who has the role, because it does not read assignments. The role edit preview links to each affected staff member in a new tab and names their sites.
- After a confirmed staff creation, a success dialog titled **Compte créé** shows the person's name, email, role and sites, with the next step "Cette personne doit se connecter avec le mot de passe temporaire et le changer dans les 72 heures." It never shows a password. The form dialog closes first. Closing the success dialog returns focus to **Ajouter une personne**; **Créer un autre compte** opens an empty form with focus on **Nom**. A refused or uncertain creation keeps the form dialog open, keeps the entered name, email, role and sites, and shows its message with an error or warning style and icon. The role and site choices are restored after React resets the form, because they are controlled fields.
- **Voir la modification exacte** opens a dialog "Modifier l’accès de <name> ?" with the role before and after, sites removed, sites added, then **Ne pourra plus** (danger tokens, icon) before **Pourra maintenant** (success tokens, icon). Permission keys are shown with the role editor's catalog labels. The proposal ID and expiry time are not shown. Removing the last site adds "<name> ne verra aucun site tant que vous n’en attribuez pas." An unchanged selection shows "Rien à modifier." without a confirm button. **Annuler**, **Fermer** or Escape keeps the selection and returns focus to **Voir la modification exacte**. Confirming sends only the reviewed proposal once; success changes the dialog to "Accès mis à jour" and leaves a success message on the page. A conflict or expired review closes the dialog and asks for a new preview; an unknown result stays in the dialog without a confirm button and blocks another preview until reload. Deactivation keeps its warning and confirmation steps; its result uses the same success or error style.
- **Créer un rôle** displays catalog task names, availability and prerequisites together.
  Requirements are explained beside the checkbox and never selected automatically.

## Messages WhatsApp

- **Messages WhatsApp**, in **Administration**, is for the Owner only. It makes one read. It lists five messages: **Bienvenue**, **Fin d’abonnement proche**,
  **Invitation à revenir**, **Paiement à régler** and **Reçu**. The insurance reminder in the Members list has a fixed text in the three languages.
- Each message has one text per language. Buttons insert the allowed details at the cursor. The preview uses an invented member and the
  same filling as the popup. `member-message/message-templates.ts` owns the default texts’ rules, which must equal those of the API.
- A receipt has **Début du message** and **Fin du message (facultatif)**. Say that the amount, dates and number are always added.
- A refused text stays in the field with the reason next to it. An uncertain save says so and can be repeated.
- **Rétablir le texte par défaut** appears only for a changed text, asks first, and changes only this message in this language.

## Promotions

- **Promotions**, in **Gestion** after **Formules**, is for the Owner only. It lists the offers in progress, then planned, then ended.
- One form creates, changes and copies. It shows the old and the new price of each chosen plan while the owner types, with the same
  rounding as the API. A price that is not above 0 MAD and below the normal price blocks the save and names the plans.
- Say what an empty date means next to the field. A copy drops the dates that are already past and the inactive plans.
- **Démarrer**, **Arrêter** and **Supprimer** ask first. Say that a stopped offer cannot start again. An offer in progress is stopped,
  not deleted.
- An ended offer shows the names of its plans without prices, because the prices may have changed since.

## Subscription

- **Mon abonnement** (`/dashboard/subscription`) sits in **Administration** right before **Historique** and is visible to the Owner only. It shows the current GymTrack plan, price in MAD, members used against the plan limit, end date in the gym's time zone, and how to renew.
- When `NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE` is configured, the public free-trial form, confirmation, error state, **Mon abonnement**, the Dashboard expiry reminder banner and the suspended Owner panel all show the same **Contacter GymTrack sur WhatsApp** action with the readable number next to it. Selecting it opens a shared popup with an editable message pre-filled with the gym name (no API request, no visitor phone or email in the link) and lets the visitor copy the number or message or open WhatsApp.
- Five days before a paid subscription ends, and after it ends, the Owner sees a short dismissible reminder banner at the top of the Dashboard (in addition to one notification in the bell). Dismissing the banner hides it for the current local day in the gym's time zone; it returns the next day until renewed. Non-owners never see the page, price, or reminder, and gym operations are never blocked.

- When adding or returning a member hits the plan limit (`MEMBER_LIMIT_REACHED`), the form keeps all typed fields intact and opens **Limite atteinte**. Owners see unpaid members with their last payment date, can archive a selection in one batch to free places, or follow the link to **Mon abonnement** to contact GymTrack. Non-owners never see other members or counts; they see a short French notice and **Prévenir le propriétaire**, which sends one notification per day.

## Insurance

- **Assurance** is a card of **Ma salle**, off by default. Type, price and conditions appear only when it is on, with an example date
  for each type. A refused price is announced, linked to its field and focused.
- While insurance is off, a member without any insurance record shows nothing about insurance, in the search, the list and the profile.
- Insurance alone can be collected when the member is not insured, and during the last 30 days of the current one: the new one starts the day after.
- The insurance quote keeps the chosen promotion. When the payment or the price changes after it, its total is hidden and the button reads
  **Vérifier le nouveau total** until the API answers again.
- **Paiements** on the profile lists insurance paid alone as **Assurance seule**, and shows the insurance part of a combined payment.
- The status describes today. An insurance paid in advance reads **Assurée à partir du …** until its first day.

## Gym data export

- **Exporter mes données** is the last card of **Ma salle**. It also shows when the gym is suspended and the page is read-only.
- The card says what the ZIP holds and that photos are not included. The owner types the password again for each file. The field is
  cleared on every attempt.
- One click sends one request. The button shows **Préparation du fichier…**, and the owner keeps the page open. Leaving the page
  cancels the request.
- A refusal says what to do: wrong password, export already running, file too large or session ended. The focus returns to the
  password. Nothing is downloaded after an error.

## History

- **Historique**, the last entry of **Administration**, is for the Owner only. It lists the sensitive actions of the gym, newest first, 25 per page. Each line is one sentence, such as « Karim Alaoui a modifié la fiche du membre 124 », with the date in the time zone of the site, the old and new values, and links to the records that still exist. `history/sentences.ts` owns the words.
- A reversal shows its amount and reason. A person without a name is **Auteur inconnu**, an action without a site is **Toute la salle**, and values removed with a member read **Valeurs effacées avec le membre**. An action or field that the web does not know yet gets a neutral text, never its stored name.
- The page makes one request. The **Personne** list is read only when the Owner opens it. **Membre** accepts the short code or the old `GT-000123` number; any other text, like a wrong date, shows a message and reads no history. Filters wait for **Appliquer les filtres** and stay in the page links.

## Monthly report

- **Rapport mensuel**, in **Administration**, is for the Owner only. It opens on the last complete month of Morocco time. **Mois** and **Site** wait for **Afficher**; the 24 latest months are offered. The screen and each list make one request.
- The main numbers come first, then plans and offers from most to least used, then the details. Under each number, **avant** is the month before, with the change in words and sign, never in color alone. There is no percentage when the month before is zero, negative or not available.
- A running month shows **Mois en cours** and says how many first days of the month before it is compared with. A number that the app did not record yet reads **Non disponible**. The insurance line is hidden for a gym without insurance and without an insurance amount in the two months.
- Each number opens its lines, 50 per page, with the same total. The list returns to the same month and site. A cancelled payment is a negative line named **annulation**.
- **Télécharger** gives the month and site on the screen as **PDF** or **CSV**. The page shows the progress, stays usable, and keeps the choice after an error.

## Announcements

- **Destinataires** offers **Toute l’équipe**, **Sites**, **Rôles** and **Personnes** as stacked choices. Changing the choice keeps the title, the message and each selection. **Personnes** searches active staff by name, shows the email beside the name and keeps the chosen people in a removable list. The form and the review say how many people receive the announcement besides the Owner; the first change in the form starts this count, never the opening of the page. Zero is a warning, except for **Personnes**, which needs one active person, and **Publier** waits until the number is known. The history names the audience and folds a list longer than 10.
- The bell shows announcements and [notification items](api/notifications.md) in one list, newest first. Its number and accessible name count both. An item is a link that opens its page in the current gym and is then read. **Tout marquer comme lu** appears while something is unread and marks only what the list showed. The empty text is "Aucune notification.". Platform administrators have a separate bell in the admin area.
- Each entry says **Non lue** or **Lue** in words, with a dot and a light background for unread; an announcement without tracking shows neither. A short sentence in the bell and the banner tells staff that the Owner sees the readings; Owners do not see it. In the history, each tracked announcement shows "2 / 4 lues" and **Voir les lectures** opens the list below it, inside its own scroll: **Non lue** first, then **Lue** with date and time in Morocco. The names load only on that click. Other texts are "Lectures non suivies" and "Aucun destinataire".
- **Vérifier avant de publier** opens the announcement review; only **Publier** in that dialog publishes. A confirmed result shows "Annonce publiée : <title>" or "Annonce retirée : <title>" above the form and moves the focus to it. The next entry in the form or the next confirmation removes it. An unconfirmed result stays in the dialog, never shows this message, and a retry of the same text publishes once. A refused request says that nothing changed. Cancelling returns the focus to the button that opened the dialog.
- The bell refreshes every 5 minutes in a visible tab, and one minute after a failed read. The
  exact rules are in the [announcement notes](api/announcements.md#refresh-in-the-browser).

## Platform administration

The Platform Admin organization detail offers **Create Owner account** while the organization is in setup and has no active Owner. The panel shows provisioning and credential delivery status and offers recovery for a pending operation. An existing email returns a conflict. The new Owner completes the temporary-password flow before setting up the first site.

**GymTrack plans** (`/admin/plans`) lists what gyms pay Gymtrack for. The **Subscription** section of a gym shows its plan, dates, member limit and state, gives it a plan, changes an end date and removes a subscription that has not started. Dates use the gym's time zone. See the [rules](api/organizations.md#gymtrack-plans-and-gym-subscriptions).

**Prepared import** opens from the header of a gym's page (`/admin/organizations/<id>/import`). It shows the gym's name first, then the Owner's registered email and phone to compare with the request. The team chooses the site and a file, reads the counts, columns and rows to correct, then confirms who asked before **Send to the Owner of <gym>** becomes available. Changing the file or site clears the check. When the feature is off, the gym is not active or an import is waiting, a sentence replaces the form. **Withdraw this import** and **Confirm the file is deleted** ask for a second confirmation, with the same keyboard rules as the other admin commands. A send without a clear answer reloads the list and never repeats itself. On the Owner's side, **Notre équipe peut préparer votre fichier** appears only when the API allows it and the WhatsApp number is set; the draft then reads **Préparé par GymTrack** and its cancel button reads **Refuser l’import**.

Suspending a gym opens a confirmation titled **Suspend <name>?** that states the consequence once (operational access is restricted; Managers keep reading what their role allows; organization data and the Owner membership are kept), lists what stops (registrations, payments, edits, imports, automatic archive) and what continues (reading, the owner's data export, subscription dates), and requires **Reason (private, our team only)** up to 500 characters. The reason stays controlled after an error; pending disables the buttons; **Escape** or **Cancel** returns focus to the trigger, and opening the dialog focuses the reason field. A suspended gym shows the reason (or **No reason was recorded** for old suspensions), date and person above the activate button, an optional private note, and the button reads **Reactivate gym**.

## Optional Impeccable workflow

To use the optional
[Impeccable](https://github.com/pbakaus/impeccable) design review skills locally
without committing its generated vendor bundles or modifying `package.json`:

```sh
npx impeccable install --providers=codex,claude,gemini,antigravity --scope=project --no-hooks --yes
```

Installed Impeccable skill bundles are gitignored (shared repo skills live in `.agents/skills/`). Keep root `PRODUCT.md` and
`DESIGN.md` as the source of truth rather than overwriting them with generated
templates, and keep `pnpm lint:standards` green on all UI edits.

## Verify and hand off

Follow [focused checks](agents/testing.md#changed-test-runner-and-focused-checks) and the
[shipping gate](ci-cd.md), rather than duplicating their rules
here. For a changed journey, verify narrow and wide layouts, keyboard operation,
labels/focus, pending and failure behavior, and each theme the journey supports.
Record checks not run, including browser or shared-DEV acceptance. A successful
build does not prove accessibility or a working authenticated journey.

## Ma caisse

Ma caisse is available to collectors at their own sites, separately from the owner's Caisse totals. The phone-first page asks for the actual cash amount before disclosing any expected value; a mismatch requires a note before closure. Opening cash and later additions are never income. A return is authorized by the owner for a collecting person and site, then confirmed by that person. A refused return gives no drawer amount.

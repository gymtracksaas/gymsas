import { readFileSync } from "node:fs";
import module from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "../../../../../../scripts/dev/ts-api.mjs";

const WEB_SRC = new URL("../../../", import.meta.url);
const HEADER_MODEL_URL = new URL("./workspace-header-model.ts", import.meta.url).href;
const ACCOUNT_MENU_URL = new URL("./account-menu.tsx", import.meta.url).href;
const WORKSPACE_HEADER_URL = new URL("./workspace-header.tsx", import.meta.url).href;
const SIDEBAR_PANEL_URL = new URL("./sidebar-panel.tsx", import.meta.url).href;
const NOTIFICATION_BELL_URL = new URL("./notification-bell.tsx", import.meta.url).href;
const HEADER_SEARCH_URL = new URL("./member-search/header-member-search.tsx", import.meta.url).href;
const MOVE_IN_RESULTS_URL = new URL("./member-search/move-in-results.ts", import.meta.url).href;
const DASHBOARD_BRAND_URL = new URL("./dashboard-brand.tsx", import.meta.url).href;
const GYM_LOGO_URL = new URL("./gym-logo.tsx", import.meta.url).href;
const DASHBOARD_NAV_URL = new URL("./dashboard-navigation.tsx", import.meta.url).href;
const DASHBOARD_NAV_MODEL_URL = new URL("./dashboard-navigation-model.ts", import.meta.url).href;

const TRANSPILED = new Set([
  HEADER_MODEL_URL,
  ACCOUNT_MENU_URL,
  WORKSPACE_HEADER_URL,
  HEADER_SEARCH_URL,
  MOVE_IN_RESULTS_URL,
  SIDEBAR_PANEL_URL,
  NOTIFICATION_BELL_URL,
  DASHBOARD_BRAND_URL,
  GYM_LOGO_URL,
  DASHBOARD_NAV_URL,
  DASHBOARD_NAV_MODEL_URL,
]);

const REACT_URL = import.meta.resolve("react");

const stubs = new Map([
  [
    "next/link",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const useLinkStatus = () => ({ pending: false });
     export default ({ href, children, ...props }) => createElement("a", { href, ...props }, children);`,
  ],
  ["next/dynamic", "export default () => () => null;"],
  [
    "@/components/ui/dialog",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const Dialog = ({ children }) => children;
     export const DialogTrigger = ({ children }) => children;
     export const DialogContent = () => null;
     export const DialogHeader = ({ title }) => createElement("h2", null, title);
     export const focusFirstField = () => {};`,
  ],
  [
    "next/navigation",
    `export const useRouter = () => ({ push: () => {} });`,
  ],
  [
    "next/image",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export default ({ fill, unoptimized, ...props }) => createElement("img", props);`,
  ],
  [
    "@/components/unsaved-changes",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const useSurroundingUnsavedChanges = () => null;
     export const WorkspaceLink = ({ href, children, prefetch, ...props }) => createElement("a", { href, "data-unsaved-guard": "true", ...props }, children);`,
  ],
  [
    "lucide-react",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     const Icon = (name) => (props) => createElement("svg", { "data-icon": name, ...props });
     export const Bell = Icon("Bell");
     export const Building2 = Icon("Building2");
     export const ChartColumn = Icon("ChartColumn");
     export const Banknote = Icon("Banknote");
     export const CalendarClock = Icon("CalendarClock");
     export const CalendarX = Icon("CalendarX");
     export const CalendarDays = Icon("CalendarDays");
     export const CreditCard = Icon("CreditCard");
     export const Tag = Icon("Tag");
     export const IdCard = Icon("IdCard");
     export const KeyRound = Icon("KeyRound");
     export const LayoutDashboard = Icon("LayoutDashboard");
     export const LogOut = Icon("LogOut");
     export const History = Icon("History");
     export const Megaphone = Icon("Megaphone");
     export const Menu = Icon("Menu");
     export const BadgeCheck = Icon("BadgeCheck");
export const MessageCircle = Icon("MessageCircle");
export const ReceiptText = Icon("ReceiptText");
     export const PanelLeft = Icon("PanelLeft");
     export const PanelLeftClose = Icon("PanelLeftClose");
     export const Search = Icon("Search");
     export const ShieldCheck = Icon("ShieldCheck");
     export const Store = Icon("Store");
     export const UserRound = Icon("UserRound");
     export const Users = Icon("Users");
     export const X = Icon("X");`,
  ],
  [
    "radix-ui",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     const Pass = ({ children }) => children;
     const Box = (tag) => ({ children, asChild, ...props }) => asChild ? children : createElement(tag, props, children);
     export const DropdownMenu = {
       Root: Pass,
       Trigger: Box("button"),
       Portal: Pass,
       Content: Box("div"),
       Separator: () => createElement("hr"),
       Item: ({ children, asChild, onSelect, ...props }) => asChild ? children : createElement("div", { role: "menuitem", ...props }, children),
     };
     export const Slot = { Root: Pass };
     export const Popover = {
       Root: Pass,
       Trigger: Box("button"),
       Portal: Pass,
       Content: Box("div"),
       Close: Box("button"),
     };`,
  ],
  [
    "@/components/ui/button",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const Button = ({ children, asChild, size, variant, ...props }) =>
       asChild ? children : createElement("button", { "data-size": size, "data-variant": variant, ...props }, children);`,
  ],
  [
    "@/components/ui/input",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const Input = (props) => createElement("input", props);`,
  ],
  [
    "@/components/ui/tooltip",
    `const Pass = ({ children }) => children;
     export const TooltipProvider = Pass;
     export const Tooltip = Pass;
     export const TooltipTrigger = Pass;
     export const TooltipContent = () => null;`,
  ],
  [
    "@/components/ui/sheet",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const SheetTrigger = ({ children, asChild }) => asChild ? children : createElement("button", null, children);`,
  ],
  [
    "@/components/theme-switch",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
     export const ThemeSwitch = () => createElement("button", { type: "button", "aria-label": "Mode clair", className: "size-11" }, "Theme");`,
  ],
  [
    "@/lib/utils",
    `export const cn = (...parts) => parts.filter(Boolean).join(" ");`,
  ],
  [
    "@/lib/announcements/realtime",
    `export const subscribeAnnouncementRealtime = () => () => {};`,
  ],
  [
    "@/lib/announcements/refresh",
    `export const subscribeAnnouncementChanges = () => () => {};`,
  ],
  [
    "@/lib/announcements/schedule",
    `export const nextAnnouncementRefreshAt = () => null;`,
  ],
  [
    "@/lib/auth/workspace-resume",
    `export const WORKSPACE_RESUMED_EVENT = "gymtrack-workspace-resumed";`,
  ],
  [
    "./load-notifications",
    `export const loadNotifications = async () => null; export const loadNotificationCount = async () => null; export const markAnnouncementRead = async () => false; export const markNotificationRead = async () => false; export const markAllNotificationsRead = async () => false;`,
  ],
  [
    "@/components/personal-profile-dialog",
    `export const PersonalProfileDialog = () => null;`,
  ],
]);

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (TRANSPILED.has(context.parentURL) && stubs.has(specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`, shortCircuit: true };
    }
    if (context.parentURL && TRANSPILED.has(context.parentURL)) {
      if (specifier === "./workspace-header-model") return { url: HEADER_MODEL_URL, shortCircuit: true };
      if (specifier === "./member-search/header-member-search") return { url: HEADER_SEARCH_URL, shortCircuit: true };
      if (specifier === "./move-in-results") return { url: MOVE_IN_RESULTS_URL, shortCircuit: true };
      if (specifier === "../../_lib/member-search-result") return nextResolve(new URL("../_lib/member-search-result.ts", import.meta.url).href, context);
      if (specifier === "./account-menu") return { url: ACCOUNT_MENU_URL, shortCircuit: true };
      if (specifier === "./dashboard-brand") return { url: DASHBOARD_BRAND_URL, shortCircuit: true };
  if (specifier === "./gym-logo") return { url: GYM_LOGO_URL, shortCircuit: true };
      if (specifier === "./dashboard-navigation") return { url: DASHBOARD_NAV_URL, shortCircuit: true };
      if (specifier === "./dashboard-navigation-model") return { url: DASHBOARD_NAV_MODEL_URL, shortCircuit: true };
      if (specifier === "./notification-items") return nextResolve(new URL("./notification-items.ts", import.meta.url).href, context);
      if (specifier === "./notification-readings") return nextResolve(new URL("./notification-readings.ts", import.meta.url).href, context);
      if (specifier === "@/lib/ui/presentation") return nextResolve(new URL("lib/ui/presentation.ts", WEB_SRC).href, context);
      if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, WEB_SRC).href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (TRANSPILED.has(url)) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const {
  accountInitials,
  workspaceSiteSummary,
} = await import("./workspace-header-model.ts");
const { WorkspaceHeader } = await import("./workspace-header.tsx");
const { SidebarPanel } = await import("./sidebar-panel.tsx");
const { NotificationBell } = await import("./notification-bell.tsx");
const { AccountMenu } = await import("./account-menu.tsx");
const { dashboardNavigation } = await import("./dashboard-navigation-model.ts");
const { WORKSPACE_PAGE_KEYS } = await import("../_lib/page-access.ts");

const ORG_ID = "00000000-0000-4000-8000-000000000001";
const MEMBER_SEARCH = { checkout: {}, messages: { organizationId: ORG_ID } };

test("the site summary reports single site name, multi-site count, and hides empty or provisioning", () => {
  assert.deepEqual(
    workspaceSiteSummary({
      status: "active",
      role: "owner",
      sites: [{ id: "s1", name: "Casablanca Centre", timezone: "Africa/Casablanca" }],
    }),
    "Casablanca Centre",
  );

  assert.deepEqual(
    workspaceSiteSummary({
      status: "active",
      role: "custom",
      sites: [
        { id: "s1", name: "Site A", timezone: "Africa/Casablanca" },
        { id: "s2", name: "Site B", timezone: "Africa/Casablanca" },
      ],
    }),
    "2 sites",
  );

  assert.equal(workspaceSiteSummary({ status: "active", role: "owner", sites: [] }), null);
  assert.equal(
    workspaceSiteSummary({
      status: "provisioning",
      role: "owner",
      sites: [{ id: "s1", name: "A", timezone: "Africa/Casablanca" }],
    }),
    null,
  );
  assert.equal(
    workspaceSiteSummary({
      status: "suspended",
      role: "manager",
      sites: [{ id: "s1", name: "A", timezone: "Africa/Casablanca" }],
    }),
    null,
  );
  assert.deepEqual(
    workspaceSiteSummary({
      status: "suspended",
      role: "owner",
      sites: [{ id: "s1", name: "A", timezone: "Africa/Casablanca" }],
    }),
    "A",
  );
});

test("account initials handle a missing address", () => {
  assert.equal(accountInitials("owner@gym.ma"), "OW");
  assert.equal(accountInitials("  ab@gym.ma"), "AB");
  assert.equal(accountInitials(null), "GT");
  assert.equal(accountInitials(""), "GT");
});

test("header links to another page keep the unsaved changes warning", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "verified",
      memberSearch: null,
      organizationName: "Atlas Gym",
      roleLabel: "Propriétaire",
      signedInEmail: "owner@atlas.ma",
      showSwitchOrganization: true,
      organizationCount: 2,
      showMobileMenu: true,
    }),
  );
  assert.match(html, /<a href="\/select-organization" data-unsaved-guard="true"/);
  for (const [tag] of html.matchAll(/<a [^>]*>/g)) assert.match(tag, /data-unsaved-guard="true"/);
});

test("a form dialog that changes the address does not register the announcements again", () => {
  const shell = readFileSync(new URL("./dashboard-shell.tsx", import.meta.url), "utf8");
  const scope = shell.slice(shell.indexOf("export function WorkspaceScope("));
  const register = scope.slice(scope.indexOf("registration.register("), scope.indexOf("registration.unregister("));
  assert.match(register, /announcementSummary/);
  assert.doesNotMatch(register.slice(0, register.lastIndexOf("useLayoutEffect")), /pathname|searchParams/);
});

test("a page that fails before access is verified still offers Log out", () => {
  const shell = readFileSync(new URL("./dashboard-shell.tsx", import.meta.url), "utf8");
  const boundary = readFileSync(new URL("../error.tsx", import.meta.url), "utf8");
  assert.match(boundary, /<WorkspaceScopeFailed \/>/);
  assert.match(shell, /const fail = useCallback\(\(\) => setCleared\(true\), \[\]\)/);
  assert.match(shell, /verified \? "verified" : cleared \? "cleared" : "checking"/);
});

test("AC-07: checking state hides email, role, gym, and bell while showing a neutral account placeholder", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "checking",
      memberSearch: null,
      bell: createElement("button", { type: "button", "aria-label": "Notifications (1)" }),
      organizationName: "Secret Gym",
      roleLabel: "Propriétaire",
      signedInEmail: "secret@gym.ma",
      showSwitchOrganization: true,
      organizationCount: 2,
      showMobileMenu: true,
    }),
  );

  assert.match(html, /data-account-placeholder="true"/);
  assert.doesNotMatch(html, /Secret Gym/);
  assert.doesNotMatch(html, /secret@gym.ma/);
  assert.doesNotMatch(html, /Propriétaire/);
  assert.doesNotMatch(html, /Notifications/);
  assert.doesNotMatch(html, /Changer d’organisation/);
  assert.match(html, /aria-label="Mode clair"/);
});

test("a header without verified access shows no member search", () => {
  for (const state of ["checking", "cleared"]) {
    const html = renderToStaticMarkup(createElement(WorkspaceHeader, {
      state,
      memberSearch: MEMBER_SEARCH,
      organizationName: "Secret Gym",
      roleLabel: "Propriétaire",
      organizationCount: 1,
    }));
    assert.doesNotMatch(html, /Rechercher un membre/, state);
  }
});

test("AC-07: refused/cleared state keeps Theme and Log out usable with zero identity or bell", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "cleared",
      memberSearch: null,
      bell: createElement("button", { type: "button", "aria-label": "Notifications (1)" }),
      organizationName: "Secret Gym",
      roleLabel: "Propriétaire",
      signedInEmail: "secret@gym.ma",
      showSwitchOrganization: true,
      organizationCount: 2,
      showMobileMenu: false,
    }),
  );

  assert.match(html, /aria-label="Mode clair"/);
  assert.match(html, /action="\/logout" method="POST"/);
  assert.match(html, /Se déconnecter/);
  assert.doesNotMatch(html, /Secret Gym/);
  assert.doesNotMatch(html, /secret@gym.ma/);
  assert.doesNotMatch(html, /Notifications/);
  assert.doesNotMatch(html, /Changer d’organisation/);
});

test("AC-01, AC-03, AC-04: verified header renders the menu button, member search, bell, theme, and account menu", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "verified",
      memberSearch: MEMBER_SEARCH,
      sidebarCollapsed: false,
      onToggleSidebar: () => {},
      bell: createElement("button", { type: "button", "aria-label": "Notifications (2)" }),
      organizationName: "Atlas Gym",
      roleLabel: "Propriétaire",
      signedInEmail: "owner@atlas.ma",
      showSwitchOrganization: true,
      organizationCount: 2,
      showMobileMenu: true,
    }),
  );

  assert.match(html, /aria-expanded="true"[^>]*aria-label="Replier le menu"/);
  assert.match(html, /<input[^>]*aria-label="Rechercher un membre"[^>]*maxLength="100"[^>]*placeholder="Nom, téléphone ou code"/);
  assert.match(html, /<button[^>]*aria-label="Rechercher un membre"[^>]*class="[^"]*lg:hidden/);
  assert.match(html, /Atlas Gym/);
  assert.match(html, /Notifications \(2\)/);
  assert.match(html, /aria-label="Mode clair"/);
  assert.match(html, /aria-label="Menu du compte"/);
  assert.match(html, /owner@atlas.ma/);
  assert.match(html, /Changer d’organisation \(2\)/);
  assert.match(html, /action="\/logout" method="POST"/);

  const singleGymHtml = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "verified",
      memberSearch: null,
      bell: createElement("button", { type: "button", "aria-label": "Notifications" }),
      organizationName: "Solo Gym",
      roleLabel: "Caissier",
      signedInEmail: "cashier@solo.ma",
      showSwitchOrganization: false,
      organizationCount: 1,
      showMobileMenu: true,
    }),
  );
  assert.doesNotMatch(singleGymHtml, /Rechercher un membre/);
  assert.doesNotMatch(singleGymHtml, /Changer d’organisation/);
  assert.match(singleGymHtml, /cashier@solo.ma/);
  assert.match(singleGymHtml, /Caissier/);
  assert.match(singleGymHtml, /Solo Gym/);
});

test("AC-05: sidebar contains navigation only — no bell, theme, account card, organization switch or sign-out", () => {
  const navigation = dashboardNavigation({
    organizationId: ORG_ID,
    role: "owner",
    allowedPages: WORKSPACE_PAGE_KEYS,
  });

  for (const collapsed of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(SidebarPanel, {
        activeKey: "members",
        collapsed,
        navigation,
        neutral: false,
        organizationName: "Atlas Gym",
        roleLabel: "Propriétaire",
        siteSummary: "2 sites",
      }),
    );

    assert.match(html, /Propriétaire · 2 sites/);
    assert.doesNotMatch(html, /Mode clair/);
    assert.doesNotMatch(html, /Notifications/);
    assert.doesNotMatch(html, /Changer d’organisation/);
    assert.doesNotMatch(html, /Se déconnecter/);
    assert.doesNotMatch(html, /action="\/logout"/);
    assert.doesNotMatch(html, /aria-label="Compte"/);
    assert.match(html, /Membres/);
  }
});

const NO_ITEMS = { items: [], hasMore: false, asOf: null };
const BELL_ACTIONS = { organizationId: ORG_ID, cashShiftReminders: [], markRead: () => {}, markItemRead: () => {}, markAllRead: async () => true };

test("AC-08 & AC-10: NotificationBell hides badge text from screen readers and preserves 44px operational target", () => {
  const html = renderToStaticMarkup(
    createElement(NotificationBell, {
      active: true,
      context: "ctx",
      feed: { total: 5, unread: 3, items: [], notifications: NO_ITEMS },
      important: null,
      unread: 3,
      ownerSeesReadings: true,
      ...BELL_ACTIONS,
      onOpenChange: () => {},
      retry: () => {},
    }),
  );

  assert.match(html, /aria-label="Notifications \(3\)"/);
  assert.match(html, /data-size="icon-operational"/);
  assert.doesNotMatch(html, /size-9/);
  assert.match(html, /<span[^>]*aria-hidden="true"[^>]*>3<\/span>/);
});

test("the bell names each unread announcement and tells staff that the owner sees readings", () => {
  const item = (id, read, title) => ({ id, read, title, priority: "normal", body: "Message", publishedAt: "2026-12-20T10:00:00.000Z" });
  const bell = (props) => renderToStaticMarkup(createElement(NotificationBell, {
    active: true, context: "ctx", important: null, ownerSeesReadings: true, ...BELL_ACTIONS, onOpenChange: () => {}, retry: () => {}, ...props,
  })).split("<").map((piece) => piece.slice(piece.indexOf(">") + 1).trim()).filter(Boolean).join(" | ");
  const items = [item("a", false, "Horaires"), item("b", true, "Ramadan"), item("c", null, "Ancienne")];
  const notice = "Le propriétaire de la salle voit quelles annonces vous avez lues.";

  const staff = bell({ unread: 1, feed: { total: 3, unread: 1, items, notifications: NO_ITEMS } });
  assert.ok(staff.includes(notice));
  assert.match(staff, /\| 1 non lue \|/);
  assert.match(staff.slice(staff.indexOf("Horaires"), staff.indexOf("Ramadan")), /\| Non lue \|/);
  assert.match(staff.slice(staff.indexOf("Ramadan"), staff.indexOf("Ancienne")), /\| Lue \|/);
  assert.doesNotMatch(staff.slice(staff.indexOf("Ancienne")), /lue/i);

  assert.ok(!bell({ unread: 1, ownerSeesReadings: false, feed: { total: 3, unread: 1, items, notifications: NO_ITEMS } }).includes(notice));
  assert.ok(!bell({ unread: 0, feed: { total: 1, unread: 0, items: [items[2]], notifications: NO_ITEMS } }).includes(notice));
  const read = renderToStaticMarkup(createElement(NotificationBell, {
    active: true, context: "ctx", important: null, unread: 0, ownerSeesReadings: true, ...BELL_ACTIONS,
    feed: { total: 1, unread: 0, items: [items[1]], notifications: NO_ITEMS }, onOpenChange: () => {}, retry: () => {},
  }));
  assert.match(read, /aria-label="Notifications"/);
  assert.doesNotMatch(read, /non lue|Aucune notification/);
});

test("the bell mixes announcements and items by date and links each item to its page in this gym", () => {
  const item = { id: "n1", message: "Nouvelle demande", link: "/dashboard/members?tab=archives", createdAt: "2026-12-21T10:00:00.000Z", read: false };
  const announcement = { id: "a1", read: null, title: "Horaires", priority: "normal", body: "Message", publishedAt: "2026-12-20T10:00:00.000Z" };
  const bell = (props) => renderToStaticMarkup(createElement(NotificationBell, {
    active: true, context: "ctx", important: null, ownerSeesReadings: false, ...BELL_ACTIONS, onOpenChange: () => {}, retry: () => {}, ...props,
  }));
  const notifications = { items: [item], hasMore: true, asOf: "2026-12-21T11:00:00.000Z" };
  const html = bell({ unread: 1, feed: { total: 1, unread: 0, items: [announcement], notifications } });
  assert.ok(html.indexOf("Nouvelle demande") < html.indexOf("Horaires"));
  assert.match(html, new RegExp(`href="/dashboard/members\\?tab=archives&amp;organization=${ORG_ID}"`));
  assert.match(html, /Tout marquer comme lu/);
  assert.match(html, /Les 20 dernières notifications/);

  assert.doesNotMatch(bell({ unread: 0, feed: { total: 1, unread: 0, items: [announcement], notifications } }), /Tout marquer comme lu/);
  assert.doesNotMatch(bell({ unread: 1, feed: { total: 1, unread: 1, items: [announcement], notifications: NO_ITEMS } }), /Tout marquer comme lu/);
  assert.match(bell({ unread: 0, feed: { total: 0, unread: 0, items: [], notifications: NO_ITEMS } }), /Aucune notification\./);
});

test("a cash reminder counts in the badge, opens the drawer of its site and replaces the empty message", () => {
  const reminder = { id: "session:end", siteId: "site-1", site: "Atlas Centre", end: "2027-01-01T21:30:00.000Z", zone: "Africa/Casablanca" };
  const html = renderToStaticMarkup(createElement(NotificationBell, {
    active: true, context: "ctx", important: null, unread: 1, ownerSeesReadings: false, ...BELL_ACTIONS,
    cashShiftReminders: [reminder],
    feed: { total: 0, unread: 0, items: [], notifications: NO_ITEMS, cashShiftReminders: [reminder] },
    onOpenChange: () => {}, retry: () => {},
  }));
  assert.match(html, /aria-label="Notifications \(2\)"/);
  assert.match(html, /Comptez votre caisse avant de partir/);
  assert.match(html, /Atlas Centre/);
  assert.match(html, new RegExp(`href="/dashboard/cash-sessions\\?organization=${ORG_ID}&amp;site=site-1"`));
  assert.doesNotMatch(html, /Aucune notification/);
});

test("the account menu requests a photo only when the workspace reports a version", () => {
  const menu = (props) => renderToStaticMarkup(createElement(AccountMenu, {
    state: "verified", signedInEmail: "owner@atlas.ma", roleLabel: "", organizationName: "Atlas", showSwitchOrganization: false, ...props,
  }));
  assert.match(menu({ ownPhotoVersion: ORG_ID }), new RegExp(`src="/api/profile-photos/me\\?v=${ORG_ID}"`));
  assert.doesNotMatch(menu({}), /profile-photos/);
  assert.match(menu({}), />OW</);
});

test("the account menu opens the profile in place and offers password change before sign-out", () => {
  const html = renderToStaticMarkup(createElement(AccountMenu, {
    state: "verified", signedInEmail: "owner@atlas.ma", roleLabel: "Owner", organizationName: "Atlas", showSwitchOrganization: false,
  }));
  assert.doesNotMatch(html, /href="\/profile"/);
  assert.match(html, /href="\/forgot-password\?intent=change"/);
  assert.ok(html.indexOf("Mon profil") < html.indexOf("Changer le mot de passe"));
  assert.ok(html.indexOf("Changer le mot de passe") < html.indexOf("Se déconnecter"));
});

import { readFileSync } from "node:fs";
import module from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const WEB_SRC = new URL("../../../", import.meta.url);
const HEADER_MODEL_URL = new URL("./workspace-header-model.ts", import.meta.url).href;
const ACCOUNT_MENU_URL = new URL("./account-menu.tsx", import.meta.url).href;
const OWN_PROFILE_PHOTO_HINT_URL = new URL("./own-profile-photo-hint.ts", import.meta.url).href;
const WORKSPACE_HEADER_URL = new URL("./workspace-header.tsx", import.meta.url).href;
const SIDEBAR_PANEL_URL = new URL("./sidebar-panel.tsx", import.meta.url).href;
const NOTIFICATION_BELL_URL = new URL("./notification-bell.tsx", import.meta.url).href;
const DASHBOARD_BRAND_URL = new URL("./dashboard-brand.tsx", import.meta.url).href;
const DASHBOARD_NAV_URL = new URL("./dashboard-navigation.tsx", import.meta.url).href;
const DASHBOARD_NAV_MODEL_URL = new URL("./dashboard-navigation-model.ts", import.meta.url).href;

const TRANSPILED = new Set([
  HEADER_MODEL_URL,
  ACCOUNT_MENU_URL,
  OWN_PROFILE_PHOTO_HINT_URL,
  WORKSPACE_HEADER_URL,
  SIDEBAR_PANEL_URL,
  NOTIFICATION_BELL_URL,
  DASHBOARD_BRAND_URL,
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
     export const Banknote = Icon("Banknote");
     export const CalendarClock = Icon("CalendarClock");
     export const CreditCard = Icon("CreditCard");
     export const IdCard = Icon("IdCard");
     export const LayoutDashboard = Icon("LayoutDashboard");
     export const LogOut = Icon("LogOut");
     export const Megaphone = Icon("Megaphone");
     export const Menu = Icon("Menu");
     export const PanelLeft = Icon("PanelLeft");
     export const PanelLeftClose = Icon("PanelLeftClose");
     export const ShieldCheck = Icon("ShieldCheck");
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
    `export const loadNotifications = async () => null; export const loadNotificationCount = async () => null; export const markAnnouncementRead = async () => false;`,
  ],
]);

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (TRANSPILED.has(context.parentURL) && stubs.has(specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`, shortCircuit: true };
    }
    if (context.parentURL && TRANSPILED.has(context.parentURL)) {
      if (specifier === "./workspace-header-model") return { url: HEADER_MODEL_URL, shortCircuit: true };
      if (specifier === "./account-menu") return { url: ACCOUNT_MENU_URL, shortCircuit: true };
      if (specifier === "./own-profile-photo-hint") return { url: OWN_PROFILE_PHOTO_HINT_URL, shortCircuit: true };
      if (specifier === "./dashboard-brand") return { url: DASHBOARD_BRAND_URL, shortCircuit: true };
      if (specifier === "./dashboard-navigation") return { url: DASHBOARD_NAV_URL, shortCircuit: true };
      if (specifier === "./dashboard-navigation-model") return { url: DASHBOARD_NAV_MODEL_URL, shortCircuit: true };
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
  headerMetaForPath,
  sameWorkspaceHeaderMeta,
  workspaceSiteLabel,
} = await import("./workspace-header-model.ts");
const { WorkspaceHeader } = await import("./workspace-header.tsx");
const { SidebarPanel } = await import("./sidebar-panel.tsx");
const { NotificationBell } = await import("./notification-bell.tsx");
const {
  clearOwnProfilePhotoHint,
  readOwnProfilePhotoHint,
  setOwnProfilePhotoHint,
} = await import("./own-profile-photo-hint.ts");
const { dashboardNavigation } = await import("./dashboard-navigation-model.ts");
const { WORKSPACE_PAGE_KEYS } = await import("../_lib/page-access.ts");

const ORG_ID = "00000000-0000-4000-8000-000000000001";

test("workspaceSiteLabel reports single site name, multi-site count, and hides empty or provisioning", () => {
  assert.deepEqual(
    workspaceSiteLabel({
      status: "active",
      role: "owner",
      sites: [{ id: "s1", name: "Casablanca Centre", timezone: "Africa/Casablanca" }],
    }),
    { kind: "single", name: "Casablanca Centre", timezone: "Africa/Casablanca" },
  );

  assert.deepEqual(
    workspaceSiteLabel({
      status: "active",
      role: "custom",
      sites: [
        { id: "s1", name: "Site A", timezone: "Africa/Casablanca" },
        { id: "s2", name: "Site B", timezone: "Africa/Casablanca" },
      ],
    }),
    { kind: "count", summary: "2 sites" },
  );

  assert.equal(workspaceSiteLabel({ status: "active", role: "owner", sites: [] }), null);
  assert.equal(
    workspaceSiteLabel({
      status: "provisioning",
      role: "owner",
      sites: [{ id: "s1", name: "A", timezone: "Africa/Casablanca" }],
    }),
    null,
  );
  assert.equal(
    workspaceSiteLabel({
      status: "suspended",
      role: "manager",
      sites: [{ id: "s1", name: "A", timezone: "Africa/Casablanca" }],
    }),
    null,
  );
  assert.deepEqual(
    workspaceSiteLabel({
      status: "suspended",
      role: "owner",
      sites: [{ id: "s1", name: "A", timezone: "Africa/Casablanca" }],
    }),
    { kind: "single", name: "A", timezone: "Africa/Casablanca" },
  );
});

test("accountInitials and sameWorkspaceHeaderMeta handle edge cases", () => {
  assert.equal(accountInitials("owner@gym.ma"), "OW");
  assert.equal(accountInitials("  ab@gym.ma"), "AB");
  assert.equal(accountInitials(null), "GT");
  assert.equal(accountInitials(""), "GT");

  const meta = {
    pathname: "/dashboard/members/m1",
    trail: [{ label: "Membres", href: "/dashboard/members" }, { label: "Ali" }],
    siteLabel: { kind: "count", summary: "2 sites" },
  };
  assert.equal(sameWorkspaceHeaderMeta(null, meta), false);
  assert.equal(sameWorkspaceHeaderMeta(meta, { ...meta, trail: [...meta.trail] }), true);
  assert.equal(
    sameWorkspaceHeaderMeta(meta, { ...meta, siteLabel: { kind: "count", summary: "3 sites" } }),
    false,
  );
  assert.equal(sameWorkspaceHeaderMeta(meta, { ...meta, pathname: "/dashboard/members/m2" }), false);
});

test("the page path never names the previous page while another one loads or fails", () => {
  const meta = {
    pathname: "/dashboard/members",
    trail: [{ label: "Membres" }],
    siteLabel: { kind: "count", summary: "2 sites" },
  };
  assert.equal(headerMetaForPath(meta, "/dashboard/members"), meta);
  assert.deepEqual(headerMetaForPath(meta, "/dashboard/plans"), {
    pathname: "/dashboard/plans",
    trail: [],
    siteLabel: { kind: "count", summary: "2 sites" },
  });
  assert.equal(headerMetaForPath(null, "/dashboard/plans"), null);
});

test("header links to another page keep the unsaved changes warning", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "verified",
      headerMeta: {
        pathname: "/dashboard/members/register",
        trail: [{ label: "Membres", href: "/dashboard/members" }, { label: "Nouveau membre et encaissement" }],
        siteLabel: null,
      },
      organizationName: "Atlas Gym",
      roleLabel: "Propriétaire",
      signedInEmail: "owner@atlas.ma",
      showSwitchOrganization: true,
      organizationCount: 2,
      showMobileMenu: true,
    }),
  );
  assert.match(html, /<a href="\/dashboard\/members" data-unsaved-guard="true"/);
  assert.match(html, /<a href="\/select-organization" data-unsaved-guard="true"/);
  for (const [tag] of html.matchAll(/<a [^>]*>/g)) assert.match(tag, /data-unsaved-guard="true"/);
});

test("a form dialog that changes the address does not register the announcements again", () => {
  const shell = readFileSync(new URL("./dashboard-shell.tsx", import.meta.url), "utf8");
  const scope = shell.slice(shell.indexOf("export function WorkspaceScope("));
  const register = scope.slice(scope.indexOf("registration.register("), scope.indexOf("registration.describe("));
  assert.match(register, /announcementSummary/);
  assert.doesNotMatch(register.slice(0, register.lastIndexOf("useLayoutEffect")), /pathname|trail|siteLabel/);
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
      headerMeta: { trail: [{ label: "Membres" }], siteLabel: { kind: "count", summary: "2 sites" } },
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

test("AC-07: refused/cleared state keeps Theme and Log out usable with zero identity or bell", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "cleared",
      headerMeta: null,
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

test("AC-01, AC-03, AC-04: verified header renders breadcrumb, site label, bell, theme, and account menu", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "verified",
      headerMeta: {
        trail: [{ label: "Membres" }],
        siteLabel: { kind: "single", name: "Anfa Club", timezone: "Africa/Casablanca" },
      },
      bell: createElement("button", { type: "button", "aria-label": "Notifications (2)" }),
      organizationName: "Atlas Gym",
      roleLabel: "Propriétaire",
      signedInEmail: "owner@atlas.ma",
      showSwitchOrganization: true,
      organizationCount: 2,
      showMobileMenu: true,
    }),
  );

  assert.equal(html.match(/aria-label="Fil d’Ariane"/g)?.length, 1);
  assert.equal(html.match(/Anfa Club<\/span>/g)?.length, 1);
  assert.match(html, /Atlas Gym/);
  assert.match(html, /Membres/);
  assert.match(html, /Anfa Club/);
  assert.match(html, /Notifications \(2\)/);
  assert.match(html, /aria-label="Mode clair"/);
  assert.match(html, /aria-label="Menu du compte"/);
  assert.match(html, /owner@atlas.ma/);
  assert.match(html, /Changer d’organisation \(2\)/);
  assert.match(html, /action="\/logout" method="POST"/);

  const singleGymHtml = renderToStaticMarkup(
    createElement(WorkspaceHeader, {
      state: "verified",
      headerMeta: { trail: [{ label: "Échéances" }], siteLabel: null },
      bell: createElement("button", { type: "button", "aria-label": "Notifications" }),
      organizationName: "Solo Gym",
      roleLabel: "Caissier",
      signedInEmail: "cashier@solo.ma",
      showSwitchOrganization: false,
      organizationCount: 1,
      showMobileMenu: true,
    }),
  );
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
        onToggleCollapse: () => {},
        organizationName: "Atlas Gym",
        roleLabel: "Propriétaire",
      }),
    );

    assert.doesNotMatch(html, /Mode clair/);
    assert.doesNotMatch(html, /Notifications/);
    assert.doesNotMatch(html, /Changer d’organisation/);
    assert.doesNotMatch(html, /Se déconnecter/);
    assert.doesNotMatch(html, /action="\/logout"/);
    assert.doesNotMatch(html, /aria-label="Compte"/);
    assert.match(html, /Membres/);
  }
});

test("AC-08 & AC-10: NotificationBell hides badge text from screen readers and preserves 44px operational target", () => {
  const html = renderToStaticMarkup(
    createElement(NotificationBell, {
      active: true,
      context: "ctx",
      feed: { total: 5, unread: 3, items: [] },
      important: null,
      unread: 3,
      ownerSeesReadings: true,
      markRead: () => {},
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
    active: true, context: "ctx", important: null, ownerSeesReadings: true, markRead: () => {}, onOpenChange: () => {}, retry: () => {}, ...props,
  })).split("<").map((piece) => piece.slice(piece.indexOf(">") + 1).trim()).filter(Boolean).join(" | ");
  const items = [item("a", false, "Horaires"), item("b", true, "Ramadan"), item("c", null, "Ancienne")];
  const notice = "Le propriétaire de la salle voit quelles annonces vous avez lues.";

  const staff = bell({ unread: 1, feed: { total: 3, unread: 1, items } });
  assert.ok(staff.includes(notice));
  assert.match(staff, /\| 1 non lue \|/);
  assert.match(staff.slice(staff.indexOf("Horaires"), staff.indexOf("Ramadan")), /\| Non lue \|/);
  assert.match(staff.slice(staff.indexOf("Ramadan"), staff.indexOf("Ancienne")), /\| Lue \|/);
  assert.doesNotMatch(staff.slice(staff.indexOf("Ancienne")), /lue/i);

  assert.ok(!bell({ unread: 1, ownerSeesReadings: false, feed: { total: 3, unread: 1, items } }).includes(notice));
  assert.ok(!bell({ unread: 0, feed: { total: 1, unread: 0, items: [items[2]] } }).includes(notice));
  const read = renderToStaticMarkup(createElement(NotificationBell, {
    active: true, context: "ctx", important: null, unread: 0, ownerSeesReadings: true, markRead: () => {},
    feed: { total: 1, unread: 0, items: [items[1]] }, onOpenChange: () => {}, retry: () => {},
  }));
  assert.match(read, /aria-label="Notifications"/);
  assert.doesNotMatch(read, /non lue|Aucune annonce active/);
});

test("AC-06: Dashboard page uses shared WorkspaceShell and has no duplicated breadcrumb markup", () => {
  const pageSrc = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
  assert.match(pageSrc, /<WorkspaceShell\b/);
  assert.doesNotMatch(pageSrc, /aria-label="Fil d’Ariane"/);
});

test("own-profile photo hint stores, reads, and clears per-account versions safely", () => {
  const store = new Map();
  const events = [];
  const originalWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    dispatchEvent: (event) => events.push(event.type),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  try {
    assert.equal(readOwnProfilePhotoHint("Owner@Atlas.ma"), null);
    setOwnProfilePhotoHint("Owner@Atlas.ma", 42);
    assert.equal(readOwnProfilePhotoHint("owner@atlas.ma"), "42");
    assert.equal(readOwnProfilePhotoHint("other@atlas.ma"), null);
    clearOwnProfilePhotoHint("OWNER@ATLAS.MA");
    assert.equal(readOwnProfilePhotoHint("owner@atlas.ma"), null);
    assert.deepEqual(events, ["gymtrack-own-profile-photo-change", "gymtrack-own-profile-photo-change"]);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

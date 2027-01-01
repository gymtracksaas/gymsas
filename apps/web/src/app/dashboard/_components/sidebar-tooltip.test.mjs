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
const DASHBOARD_BRAND_URL = new URL("./dashboard-brand.tsx", import.meta.url).href;
const GYM_LOGO_URL = new URL("./gym-logo.tsx", import.meta.url).href;
const DASHBOARD_NAV_URL = new URL("./dashboard-navigation.tsx", import.meta.url).href;
const DASHBOARD_NAV_MODEL_URL = new URL("./dashboard-navigation-model.ts", import.meta.url).href;

const TOOLTIP_URL = new URL("../../../components/ui/tooltip.tsx", import.meta.url).href;
const TRANSPILED = new Set([
  TOOLTIP_URL,
  HEADER_MODEL_URL,
  ACCOUNT_MENU_URL,
  WORKSPACE_HEADER_URL,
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
    `export const useSurroundingUnsavedChanges = () => null;`,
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
     export const Tooltip = {
       Provider: Pass,
       Root: Pass,
       Trigger: ({ children, asChild }) => children,
       Portal: Pass,
       Content: Box("div"),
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
      if (specifier === "@/components/ui/tooltip") return { url: TOOLTIP_URL, shortCircuit: true };
      if (specifier === "./workspace-header-model") return { url: HEADER_MODEL_URL, shortCircuit: true };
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


const { SidebarPanel } = await import("./sidebar-panel.tsx");
const { dashboardNavigation } = await import("./dashboard-navigation-model.ts");
const { WORKSPACE_PAGE_KEYS } = await import("../_lib/page-access.ts");

const ORG_ID = "00000000-0000-4000-8000-000000000001";
const source = readFileSync(new URL("./sidebar-panel.tsx", import.meta.url), "utf8");

function render(navigation, collapsed, extra = {}) {
  return renderToStaticMarkup(
    createElement(SidebarPanel, {
      activeKey: "dashboard",
      collapsed,
      navigation,
      neutral: false,
      organizationName: "Atlas Gym",
      roleLabel: "Propriétaire",
      siteSummary: "2 sites",
      ...extra,
    }),
  );
}

const ownerNav = dashboardNavigation({ organizationId: ORG_ID, role: "owner", allowedPages: WORKSPACE_PAGE_KEYS });

test("#636 AC-05: expanded sidebar and mobile sheet render no tooltip markup", () => {
  const expanded = render(ownerNav, false);
  assert.doesNotMatch(expanded, /role="tooltip"|data-state=/);
  const sheet = render(ownerNav, false, { onClose: () => {} });
  assert.doesNotMatch(sheet, /role="tooltip"|data-state=/);
  assert.match(sheet, /Membres/);
});

test("#636 AC-04: collapsed links keep one name and no aria-label duplicate", () => {
  const html = render(ownerNav, true);
  for (const group of ownerNav.groups) {
    for (const item of group.items) {
      const count = html.split(`>${item.label}</span>`).length - 1;
      assert.equal(count, 1, item.label);
    }
  }
  assert.doesNotMatch(html, /<a[^>]*aria-label=/);
});

test("#636: names are dynamic over the navigation passed in, so filtered pages never reappear", () => {
  const filtered = {
    ...ownerNav,
    groups: ownerNav.groups
      .map((g) => ({ ...g, items: g.items.filter((i) => i.key !== "plans" && i.key !== "deadlines") }))
      .filter((g) => g.items.length > 0),
  };
  const html = render(filtered, true);
  const removed = ownerNav.groups.flatMap((g) => g.items).filter((i) => i.key === "plans" || i.key === "deadlines");
  assert.equal(removed.length, 2);
  for (const item of removed) assert.ok(!html.includes(`>${item.label}</span>`), item.label);
  assert.match(html, /Membres/);
  assert.match(source, /label=\{item\.label\}/);
  assert.doesNotMatch(source, /href="\/dashboard/);
});

test("#636 AC-02/AC-06: tooltip content is portaled, hidden from AT, right of the icon, motion-free", () => {
  const tooltip = readFileSync(new URL("../../../components/ui/tooltip.tsx", import.meta.url), "utf8");
  assert.match(tooltip, /Primitive\.Portal/);
  assert.match(tooltip, /bg-popover/);
  assert.doesNotMatch(tooltip, /animate-/);
  assert.match(source, /<TooltipContent aria-hidden="true" side="right">/);
  assert.match(source, /delayDuration=\{0\}/);
  assert.match(source, /aria-describedby=\{undefined\}/);
});

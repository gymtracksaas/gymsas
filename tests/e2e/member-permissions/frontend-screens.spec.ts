import { createHash, randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";

import { test, expect } from "./journey-fixtures.ts";
import { expectContainedViewport, membershipMemberPicker, signIn } from "./browser-steps.ts";
import {
  JOURNEY_FIXTURES,
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
  LOCAL_WEB_URL,
} from "./local-harness.ts";

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(240_000);

const owner = JOURNEY_FIXTURES.owner;
const staff = JOURNEY_FIXTURES.scopedStaff;
const site = JOURNEY_SITES.primary;
const organizationQuery = `organization=${encodeURIComponent(owner.organizationId)}`;

function dashboard(path: string): string {
  return `${LOCAL_WEB_URL}${path}${path.includes("?") ? "&" : "?"}${organizationQuery}`;
}

function amountLines(page: Page, amount: string): Promise<number> {
  return page.getByRole("main").evaluate((main, text) => {
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = (node.nodeValue ?? "").indexOf(text);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
    }
    return 0;
  }, amount);
}

const ENGLISH_LABELS = /(?<![\p{L}\d@.-])(?:the|your|this|with|from|and|not|unavailable|members?|memberships?|staff|owner|roles|search|save|saved|add|create|edit|view|open|close|cancel|clear|back|loading|showing|phone|(?:first|last) name|expired|expiring|overdue|upcoming|suspended|cancelled|today|months?|cash|receipt|register|dashboard|log out|sign in|switch|account|retry|try again|workspace|choose|price|amount|payment|renewal|next|previous|breadcrumb|sidebar)(?![\p{L}\d@.-])/iu;

function englishTexts(page: Page): Promise<string[]> {
  return page.evaluate(({ source, flags }) => {
    const forbidden = new RegExp(source, flags);
    const texts = [document.title];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("script, style, noscript, template")) continue;
      texts.push(node.nodeValue ?? "");
    }
    for (const element of document.body.querySelectorAll("*")) {
      for (const name of ["aria-label", "aria-description", "aria-roledescription", "placeholder", "title", "alt"]) {
        texts.push(element.getAttribute(name) ?? "");
      }
    }
    return [...new Set(texts.map((text) => text.replace(/« (?:Owner|platform_admin) »/g, "").trim()).filter((text) => forbidden.test(text)))];
  }, { source: ENGLISH_LABELS.source, flags: ENGLISH_LABELS.flags });
}

async function expectFrenchScreen(page: Page, screen: string): Promise<void> {
  await expect(page.locator("html"), `${screen} declares French`).toHaveAttribute("lang", "fr");
  await expect.poll(() => englishTexts(page), { message: `${screen} must not show English` }).toEqual([]);
}

function discardQuestion(page: Page) {
  const question = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?", exact: true });
  return {
    question,
    keep: question.getByRole("button", { name: "Continuer la saisie", exact: true }),
    discard: question.getByRole("button", { name: "Abandonner", exact: true }),
  };
}

interface DiscardCase {
  readonly title: string;
  readonly from: string;
  readonly opener: "button" | "link";
  readonly openerName: string;
  readonly field: string;
  readonly typed: string;
  readonly closeName?: string;
  readonly cancelRole?: "button";
  readonly cancelName?: string;
  readonly fullPage?: string;
  readonly chooseSite?: true;
}

interface ScreenExpectation {
  readonly path: string;
  readonly heading: string | RegExp;
  readonly probe: (page: Page) => Locator;
  readonly finalPath?: string;
  readonly organizationScoped?: boolean;
}

async function expectScreen(page: Page, screen: ScreenExpectation): Promise<void> {
  const response = await page.goto(
    screen.organizationScoped === false
      ? `${LOCAL_WEB_URL}${screen.path}`
      : dashboard(screen.path),
  );
  expect(response?.status(), `${screen.path} responds successfully`).toBeLessThan(400);
  const expectedPath = screen.finalPath ?? screen.path;
  await expect(page).toHaveURL((url) =>
    url.pathname === expectedPath &&
    (screen.organizationScoped === false || url.searchParams.get("organization") === owner.organizationId),
  );
  await expect(page.getByRole("main"), `${screen.path} renders a main landmark`).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: screen.heading, exact: true }),
    `${screen.path} renders its expected page heading`,
  ).toBeVisible();
  await expect(screen.probe(page), `${screen.path} renders a screen-specific control`).toBeVisible();
}

test("every staff page renders for an Owner with its own heading and control", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();

  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', 'Screen${stamp}', 'Member', 'active');
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${planId}', '${owner.organizationId}', 'Screen ${stamp}', 1, 100, 'MAD', true);
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES ('${membershipId}', '${owner.organizationId}', '${site.id}', '${memberId}', '${planId}', CURRENT_DATE - 1, CURRENT_DATE + 30, 'active');
  `);

  try {
    await signIn(page, owner);

    const screens: ScreenExpectation[] = [
      {
        path: "/dashboard",
        heading: JOURNEY_ORGANIZATIONS.primary.name,
        probe: (p) => p.getByRole("searchbox", { name: "Rechercher un membre", exact: true }),
      },
      {
        path: "/dashboard/members",
        heading: "Membres",
        probe: (p) => p.getByRole("button", { name: "Ajouter un membre", exact: true }),
      },
      {
        path: `/dashboard/members/${memberId}`,
        heading: `Screen${stamp} Member`,
        probe: (p) => p.getByRole("link", { name: "Modifier le membre", exact: true }),
      },
      {
        path: `/dashboard/members/${memberId}/edit`,
        heading: "Modifier le membre",
        probe: (p) => p.getByRole("button", { name: "Enregistrer le membre", exact: true }),
      },
      {
        path: "/dashboard/members/new",
        heading: "Ajouter un membre",
        probe: (p) => p.getByRole("button", { name: "Ajouter le membre", exact: true }),
      },
      {
        path: "/dashboard/plans",
        heading: "Formules",
        probe: (p) => p.getByRole("link", { name: "Ajouter une formule", exact: true }),
      },
      {
        path: `/dashboard/plans/${planId}`,
        heading: `Screen ${stamp}`,
        probe: (p) => p.getByRole("link", { name: "Modifier la formule", exact: true }),
      },
      {
        path: `/dashboard/plans/${planId}/edit`,
        heading: "Modifier la formule",
        probe: (p) => p.getByLabel("Nom de la formule", { exact: true }),
      },
      {
        path: "/dashboard/plans/new",
        heading: "Ajouter une formule",
        probe: (p) => p.getByLabel("Nom de la formule", { exact: true }),
      },
      {
        path: "/dashboard/memberships",
        heading: "Abonnements",
        probe: (p) => p.getByRole("link", { name: "Créer un abonnement", exact: true }),
      },
      {
        path: `/dashboard/memberships/${membershipId}`,
        heading: "Détails de l’abonnement",
        probe: (p) => p.getByRole("link", { name: "Modifier l’abonnement", exact: true }),
      },
      {
        path: `/dashboard/memberships/${membershipId}/edit`,
        heading: "Modifier l’abonnement",
        probe: (p) => p.getByLabel("Statut enregistré", { exact: true }),
      },
      {
        path: "/dashboard/memberships/new",
        heading: "Créer un abonnement",
        probe: (p) => p.getByRole("combobox", { name: "Site", exact: true }),
      },
      {
        path: "/dashboard/staff",
        heading: "Équipe",
        probe: (p) => p.getByRole("button", { name: "Ajouter une personne", exact: true }),
      },
      {
        path: `/dashboard/staff/${staff.staffMembershipId}`,
        heading: /journey-frontdesk@example\.test|Compte avec un rôle personnalisé|Journey Front Desk/,
        probe: (p) => p.getByRole("heading", { name: "Informations de la personne", exact: true }),
      },
      {
        path: "/dashboard/roles",
        heading: "Rôles",
        probe: (p) => p.getByRole("link", { name: "Créer un rôle", exact: true }),
      },
      {
        path: `/dashboard/roles/${staff.customRoleId}`,
        heading: "Journey Front Desk",
        probe: (p) => p.getByRole("heading", { name: "Autorisations", exact: true }),
      },
      {
        path: "/dashboard/roles/new",
        heading: "Créer un rôle",
        probe: (p) => p.getByLabel("Nom du rôle", { exact: true }),
      },
      {
        path: "/dashboard/sites",
        heading: "Sites",
        probe: (p) => p.getByRole("button", { name: "Ajouter un site", exact: true }),
      },
      {
        path: "/dashboard/deadlines",
        heading: "Échéances",
        probe: (p) => p.getByRole("button", { name: "Exporter en CSV", exact: true }),
      },
    ];

    for (const screen of screens) {
      await test.step(`render ${screen.path}`, async () => {
        await expectScreen(page, screen);
      });
    }

    await test.step("persist light and dark themes", async () => {
      await page.goto(dashboard("/dashboard"));
      await expect(page.locator("html")).toHaveClass(/dark/);
      await page.getByRole("button", { name: "Mode clair", exact: true }).click();
      await expect(page.locator("html")).not.toHaveClass(/dark/);
      await page.reload();
      await expect(page.locator("html")).not.toHaveClass(/dark/);
      await page.getByRole("button", { name: "Mode sombre", exact: true }).click();
      await expect(page.locator("html")).toHaveClass(/dark/);
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.memberships WHERE id = '${membershipId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("platform administration pages render for a Platform Admin", async ({ page, acceptance }) => {
  const applicationId = randomUUID();
  const applicantName = `Screen Applicant ${applicationId.slice(0, 8)}`;
  const fixtureHash = createHash("sha256").update(applicationId).digest("hex");

  acceptance.harness.adminSql(`
    INSERT INTO private.demo_requests (
      id, full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint
    )
    VALUES (
      '${applicationId}', '${applicantName}', 'screen-${applicationId}@example.test',
      '+212600000000', 'Screen Gym', '${fixtureHash}', '${fixtureHash}'
    );
  `);

  try {
    await signIn(page, JOURNEY_FIXTURES.platformAdmin);

    const screens: ScreenExpectation[] = [
      {
        path: "/admin",
        finalPath: "/admin/organizations",
        heading: "Organizations",
        organizationScoped: false,
        probe: (p) => p.locator("#admin-content").getByRole("link", { name: "Create organization", exact: true }),
      },
      {
        path: "/admin/organizations",
        heading: "Organizations",
        organizationScoped: false,
        probe: (p) => p.locator("#admin-content").getByRole("link", { name: "Create organization", exact: true }),
      },
      {
        path: "/admin/organizations/new",
        heading: "Create organization",
        organizationScoped: false,
        probe: (p) => p.getByRole("textbox", { name: "Organization name", exact: true }),
      },
      {
        path: "/admin/applications",
        heading: "Applications",
        organizationScoped: false,
        probe: (p) => p.getByRole("navigation", { name: "Application filters" }),
      },
    ];

    for (const screen of screens) {
      await test.step(`render ${screen.path}`, async () => {
        await expectScreen(page, screen);
      });
    }

    await test.step("admin navigation stays clean and routes remain contained", async () => {
      await page.goto(`${LOCAL_WEB_URL}/admin/organizations`);
      await expect(
        page.getByRole("navigation", { name: "Platform Admin" }).getByRole("link", { name: "Applications", exact: true }),
      ).toHaveCSS("text-decoration-line", "none");
      for (const width of [360, 375, 390, 1280]) {
        const height = width === 390 ? 844 : 800;
        for (const path of ["/admin/organizations", "/admin/organizations/new", "/admin/applications"]) {
          await expectContainedViewport(page, {
            path: `${LOCAL_WEB_URL}${path}`,
            width,
            height,
            requireSelector: path === "/admin/applications" ? `tr:has-text("${applicantName}")` : undefined,
            scrollRegionName: path === "/admin/applications" && width === 390 ? "Applications" : undefined,
          });
          if (path === "/admin/applications") {
            const region = page.getByRole("region", { name: "Applications", exact: true });
            const table = region.getByRole("table");
            await expect(table.getByRole("row").filter({ hasText: applicantName })).toBeVisible();
            if (width === 390) {
              await expect.poll(() => region.evaluate((element) =>
                element.scrollWidth - element.clientWidth,
              )).toBeGreaterThan(0);
            }
          }
        }
      }
    });
  } finally {
    acceptance.harness.adminSql(`DELETE FROM private.demo_requests WHERE id = '${applicationId}'`);
  }
});

test("public screens render without an authenticated workspace", async ({ page }) => {
  const screens: ScreenExpectation[] = [
    {
      path: "/",
      heading: /Votre salle, sous contrôle\./,
      organizationScoped: false,
      probe: (p) => p.getByRole("link", { name: "Demander une démo" }).first(),
    },
    {
      path: "/book-demo",
      heading: "Demander une démo",
      organizationScoped: false,
      probe: (p) => p.getByRole("button", { name: "Envoyer ma demande", exact: true }),
    },
    {
      path: "/login",
      heading: "Se connecter",
      organizationScoped: false,
      probe: (p) => p.getByLabel("E-mail", { exact: true }),
    },
  ];

  for (const screen of screens) {
    await test.step(`render ${screen.path}`, async () => {
      await expectScreen(page, screen);
    });
  }

  for (const width of [360, 375, 390, 1280]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 800 });
    for (const path of ["/", "/book-demo", "/login"]) {
      await page.goto(`${LOCAL_WEB_URL}${path}`);
      await expect
        .poll(() =>
          page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
        )
        .toBe(true);
    }
  }
});

test("narrow viewport navigation, dialog focus and theme switching", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(dashboard("/dashboard"));

  await test.step("open and dismiss the navigation dialog with the keyboard", async () => {
    const open = page.getByRole("button", { name: "Ouvrir le menu", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Navigation", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Membres", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await open.click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(382, 400);
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  for (const width of [360, 375, 390]) {
    await test.step(`contain keyboard focus and avoid page overflow at ${width}px`, async () => {
      await page.setViewportSize({ width, height: 844 });
      const trigger = page.getByRole("button", { name: "Ouvrir le menu", exact: true });
      await trigger.focus();
      await page.keyboard.press("Enter");
      const navigation = page.getByRole("dialog", { name: "Navigation", exact: true });
      await expect(navigation).toBeVisible();
      await page.keyboard.press("Shift+Tab");
      await expect.poll(() => navigation.evaluate(element => element.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Tab");
      await expect.poll(() => navigation.evaluate(element => element.contains(document.activeElement))).toBe(true);
      await expect.poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect(navigation).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }

  await test.step("navigate to a section and keep the dialog closed", async () => {
    await page.getByRole("button", { name: "Ouvrir le menu", exact: true }).click();
    await page.getByRole("dialog", { name: "Navigation", exact: true }).getByRole("link", { name: "Membres", exact: true }).click();
    await expect(page).toHaveURL((url) =>
      url.pathname === "/dashboard/members" && url.searchParams.get("organization") === owner.organizationId,
    );
    await expect(page.getByRole("dialog", { name: "Navigation", exact: true })).toBeHidden();
    await expect(page.getByRole("heading", { level: 1, name: "Membres", exact: true })).toBeVisible();
  });

  await test.step("switch themes from the narrow header", async () => {
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByRole("button", { name: "Mode clair", exact: true }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Mode sombre", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
  });
});

test("navigation and button-style links stay un-underlined in both themes", async ({ page }) => {
  await signIn(page, owner);
  await page.goto(dashboard("/dashboard"));

  const manage = page.getByRole("navigation", { name: "Gestion", exact: true });
  const membersLink = manage.getByRole("link", { name: "Membres", exact: true });
  await expect(membersLink).toHaveCSS("text-decoration-line", "none");
  await membersLink.hover();
  await expect(membersLink).toHaveCSS("text-decoration-line", "none");

  const active = page.getByRole("navigation", { name: "Espace de travail", exact: true }).getByRole("link", { name: "Tableau de bord", exact: true });
  await expect(active).toHaveCSS("text-decoration-line", "none");
  await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
  const switchOrganization = page.getByRole("menuitem", { name: /Changer d’organisation/ });
  if (await switchOrganization.count()) {
    await expect(switchOrganization).toHaveCSS("text-decoration-line", "none");
  }
  await page.keyboard.press("Escape");

  await page.goto(dashboard("/dashboard/memberships"));
  const addMembership = page.getByRole("link", { name: "Créer un abonnement", exact: true });
  await expect(addMembership).toHaveCSS("text-decoration-line", "none");

  await page.getByRole("button", { name: "Mode clair", exact: true }).click();
  await expect(addMembership).toHaveCSS("text-decoration-line", "none");
  await expect(manage.getByRole("link", { name: "Membres", exact: true })).toHaveCSS("text-decoration-line", "none");
  await page.getByRole("button", { name: "Mode sombre", exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Ouvrir le menu", exact: true }).click();
  const mobileMembers = page.getByRole("dialog", { name: "Navigation", exact: true }).getByRole("link", { name: "Membres", exact: true });
  await expect(mobileMembers).toHaveCSS("text-decoration-line", "none");
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Replier le menu", exact: true }).click();
  await expect(manage.getByRole("link", { name: "Membres", exact: true })).toHaveCSS("text-decoration-line", "none");
});

test("desktop sidebar restores its width after reloading", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, owner);
  await page.goto(dashboard("/dashboard"));
  const sidebar = page.getByRole("complementary", { name: "Menu latéral" });
  await sidebar.getByRole("button", { name: "Replier le menu" }).click();
  await expect(sidebar).toHaveCSS("width", "76px");
  await page.reload();
  await expect(sidebar).toHaveCSS("width", "76px");
  await sidebar.getByRole("button", { name: "Déplier le menu" }).click();
  await page.reload();
  await expect(sidebar).toHaveCSS("width", "248px");
});

test("staff routes do not overflow the document at mobile and desktop widths", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const siteId = randomUUID();
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();
  const periodId = randomUUID();
  const paymentId = randomUUID();

  acceptance.harness.adminSql(`
    INSERT INTO app.organizations (id, name, slug, status)
    VALUES ('${organizationId}', 'Ledger overflow', 'ledger-overflow-${stamp}', 'active');
    INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES ('${organizationId}', '${owner.userId}', 'owner');
    INSERT INTO app.sites (id, organization_id, name, timezone)
    VALUES ('${siteId}', '${organizationId}', 'Ledger site', 'Africa/Casablanca');
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${organizationId}', '${siteId}', 'Overflow${stamp}', 'Member', 'active');
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${planId}', '${organizationId}', 'Overflow ${stamp}', 1, 12000, 'MAD', true);
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES ('${membershipId}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', '2020-01-01', '2020-01-31', 'active');
    INSERT INTO app.membership_periods (id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor)
    VALUES ('${periodId}', '${organizationId}', '${siteId}', '${memberId}', '${membershipId}', '2020-01-01', '2020-02-01', '2020-01-01', 1200000);
    INSERT INTO app.payments (id, organization_id, membership_period_id, amount_minor, currency, method, received_at, recorded_by_auth_user_id, collected_site_id)
    VALUES ('${paymentId}', '${organizationId}', '${periodId}', 1200000, 'MAD', 'cash', now(), '${owner.userId}', '${siteId}');
  `);

  await signIn(page, owner);
  const ledgerUrl = `${LOCAL_WEB_URL}/dashboard/payments?organization=${organizationId}`;
  const routes = [
    "/dashboard",
    "/dashboard/members",
    "/dashboard/plans",
    "/dashboard/memberships",
    "/dashboard/staff",
    "/dashboard/roles",
    "/dashboard/sites",
    "/dashboard/deadlines",
    "/dashboard/payments",
  ];
  for (const width of [360, 375, 390, 1280]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 800 });
    for (const route of routes) {
      await test.step(`${route} at ${width}px`, async () => {
        await page.goto(route === "/dashboard/payments" ? ledgerUrl : dashboard(route));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect
          .poll(
            () =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
              ),
            { message: `${route} must not overflow at ${width}px` },
          )
          .toBe(true);
      });
    }
    await test.step(`/dashboard/payments reversal dialog at ${width}px`, async () => {
      await page.goto(ledgerUrl);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "Corriger", exact: true }).first().click();
      await expect(dialog).toBeVisible();
      await expect
        .poll(
          () =>
            page.evaluate(
              () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
            ),
          { message: `the open reversal dialog must not overflow at ${width}px` },
        )
        .toBe(true);
      await dialog.getByRole("button", { name: "Annuler", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    });
  }
  await page.setViewportSize({ width: 320, height: 844 });
  for (const path of ["/dashboard/plans", "/dashboard/payments"]) {
    await test.step(`${path} keeps an amount on one line at 320px`, async () => {
      await page.goto(`${LOCAL_WEB_URL}${path}?organization=${organizationId}`);
      await expect
        .poll(() => amountLines(page, "12\u00a0000,00\u00a0MAD"), { message: `${path} must not split the amount` })
        .toBe(1);
    });
  }
});

test("daily gym screens show no English text and stay inside narrow screens", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const siteId = randomUUID();
  const memberId = randomUUID();
  const formerMemberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.organizations (id, name, slug, status)
    VALUES ('${organizationId}', 'Salle Atlas', 'salle-atlas-${stamp}', 'active');
    INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES ('${organizationId}', '${owner.userId}', 'owner');
    INSERT INTO app.sites (id, organization_id, name, timezone)
    VALUES ('${siteId}', '${organizationId}', 'Site Agdal', 'Africa/Casablanca');
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${organizationId}', '${siteId}', 'Salma', 'Bennani', 'active'),
      ('${formerMemberId}', '${organizationId}', '${siteId}', 'Karim', 'Alaoui', 'inactive');
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${planId}', '${organizationId}', 'Mensuel', 1, 300, 'MAD', true),
      ('${randomUUID()}', '${organizationId}', 'Annuel', 12, 3000, 'MAD', false);
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES ('${membershipId}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', '2020-01-01', '2020-01-31', 'active'),
      ('${randomUUID()}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', CURRENT_DATE - 1, CURRENT_DATE + 5, 'active'),
      ('${randomUUID()}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', CURRENT_DATE + 40, CURRENT_DATE + 70, 'active'),
      ('${randomUUID()}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', '2020-03-01', '2020-03-31', 'expired'),
      ('${randomUUID()}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', '2020-04-01', '2020-04-30', 'suspended'),
      ('${randomUUID()}', '${organizationId}', '${siteId}', '${memberId}', '${planId}', '2020-05-01', '2020-05-31', 'cancelled');
    INSERT INTO app.membership_periods (organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor)
    VALUES ('${organizationId}', '${siteId}', '${memberId}', '${membershipId}', '2020-01-01', '2020-02-01', '2020-01-01', 30000);
  `);
  const url = (path: string) =>
    `${LOCAL_WEB_URL}${path}${path.includes("?") ? "&" : "?"}organization=${organizationId}`;
  const screens = [
    "/dashboard",
    "/dashboard/members",
    "/dashboard/members?q=zzzzzz",
    `/dashboard/members/${memberId}`,
    `/dashboard/members/${memberId}/edit`,
    "/dashboard/members/new",
    "/dashboard/members/register",
    "/dashboard/memberships",
    `/dashboard/memberships/${membershipId}`,
    `/dashboard/memberships/${membershipId}/edit`,
    "/dashboard/memberships/new",
    "/dashboard/plans",
    `/dashboard/plans/${planId}`,
    `/dashboard/plans/${planId}/edit`,
    "/dashboard/plans/new",
    "/dashboard/deadlines",
    "/dashboard/payments",
    "/dashboard/announcements",
  ];

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(page, owner);

    for (const screen of screens) {
      await test.step(`${screen} is French`, async () => {
        await page.goto(url(screen));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expectFrenchScreen(page, screen);
      });
    }

    await test.step("dialogs and menus are French", async () => {
      await page.goto(url("/dashboard/members"));
      await page.getByRole("button", { name: "Ajouter un membre", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Ajouter un membre", exact: true })).toBeVisible();
      await expectFrenchScreen(page, "the new member dialog");
      await page.goto(url("/dashboard/plans"));
      await page.getByRole("link", { name: "Ajouter une formule", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Ajouter une formule", exact: true })).toBeVisible();
      await expectFrenchScreen(page, "the new plan dialog");
      await page.goto(url("/dashboard"));
      await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "Se déconnecter", exact: true })).toBeVisible();
      await expectFrenchScreen(page, "the account menu");
      await page.keyboard.press("Escape");
    });

    await test.step("the collapsed menu keeps its French names", async () => {
      const sidebar = page.getByRole("complementary", { name: "Menu latéral" });
      await sidebar.getByRole("button", { name: "Replier le menu" }).click();
      await expect(sidebar).toHaveCSS("width", "76px");
      await expect(sidebar.getByRole("link", { name: "Abonnements", exact: true })).toBeVisible();
      await expectFrenchScreen(page, "the collapsed menu");
      await sidebar.getByRole("button", { name: "Déplier le menu" }).click();
    });

    for (const width of [320, 390]) {
      for (const screen of screens) {
        await test.step(`${screen} fits ${width}px`, async () => {
          await expectContainedViewport(page, { path: url(screen), width, height: 844, requireSelector: "main h1" });
        });
      }
      await test.step(`the menu fits ${width}px`, async () => {
        await page.getByRole("button", { name: "Ouvrir le menu", exact: true }).click();
        const navigation = page.getByRole("dialog", { name: "Navigation", exact: true });
        await expect(navigation.getByRole("link", { name: "Tableau de bord", exact: true })).toBeVisible();
        await expectFrenchScreen(page, `the menu at ${width}px`);
        expect(await navigation.locator("nav a span").evaluateAll((labels) =>
          labels.filter((label) => label.scrollWidth > label.clientWidth + 1)
            .map((label) => label.textContent),
        )).toEqual([]);
      });
    }
  } finally {
    acceptance.harness.adminSql(`UPDATE app.staff_memberships SET revoked_at = now() WHERE organization_id = '${organizationId}'`);
  }
});

test("access and management screens show no English text and stay inside narrow screens", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const organizationId = randomUUID();
  const siteId = randomUUID();
  const roleId = randomUUID();
  const [staffId, formerStaffId] = [randomUUID(), randomUUID()];
  const [staffUserId, formerStaffUserId] = [randomUUID(), randomUUID()];
  acceptance.harness.adminSql(`
    INSERT INTO app.organizations (id, name, slug, status)
    VALUES ('${organizationId}', 'Salle Atlas', 'salle-equipe-${stamp}', 'active');
    INSERT INTO app.sites (id, organization_id, name, timezone)
    VALUES ('${siteId}', '${organizationId}', 'Site Agdal', 'Africa/Casablanca');
    INSERT INTO app.staff_roles (id, organization_id, name, catalog_version)
    VALUES ('${roleId}', '${organizationId}', 'Accueil', 1);
    INSERT INTO app.staff_role_permissions (staff_role_id, permission_key)
    VALUES ('${roleId}', 'members.read'), ('${roleId}', 'memberships.read'), ('${roleId}', 'memberships.update'), ('${roleId}', 'plans.read');
    INSERT INTO auth.users (id) VALUES ('${staffUserId}'), ('${formerStaffUserId}');
    INSERT INTO app.staff_memberships (id, organization_id, auth_user_id, role, custom_role_id, display_name, revoked_at)
    VALUES ('${randomUUID()}', '${organizationId}', '${owner.userId}', 'owner', NULL, 'Nadia Alami', NULL),
      ('${staffId}', '${organizationId}', '${staffUserId}', NULL, '${roleId}', 'Karim Idrissi', NULL),
      ('${formerStaffId}', '${organizationId}', '${formerStaffUserId}', NULL, '${roleId}', 'Salma Bennani', now());
    INSERT INTO app.site_assignments (organization_id, staff_membership_id, site_id)
    VALUES ('${organizationId}', '${staffId}', '${siteId}');
  `);
  const scoped = (path: string) => `${LOCAL_WEB_URL}${path}?organization=${organizationId}`;

  async function expectFrenchPages(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      for (const width of [1280, 390, 320]) {
        await test.step(`${path} at ${width}px`, async () => {
          await expectContainedViewport(page, { path, width, height: 844, requireSelector: "main h1" });
          await expectFrenchScreen(page, path);
        });
      }
    }
  }

  try {
    await expectFrenchPages([
      "/login", "/forgot-password", "/reset-password", "/invite", "/invite/account", "/adresse-inconnue",
    ].map((path) => `${LOCAL_WEB_URL}${path}`));

    await page.setViewportSize({ width: 1280, height: 844 });
    await signIn(page, owner);
    await expectFrenchPages([
      "/dashboard/staff",
      `/dashboard/staff/${staffId}`,
      `/dashboard/staff/${formerStaffId}`,
      "/dashboard/roles",
      `/dashboard/roles/${roleId}`,
      "/dashboard/roles/new",
      "/dashboard/sites",
    ].map(scoped));

    await test.step("the staff, role and site dialogs are French", async () => {
      await page.goto(scoped("/dashboard/staff"));
      await page.getByRole("button", { name: "Ajouter une personne", exact: true }).click();
      const staffForm = page.getByRole("dialog", { name: "Ajouter une personne", exact: true });
      await staffForm.getByLabel("Rôle personnalisé").selectOption({ label: "Accueil" });
      await expectFrenchScreen(page, "the add-person form");
      await page.goto(scoped("/dashboard/roles"));
      await page.getByRole("link", { name: "Créer un rôle", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Créer un rôle", exact: true })
        .getByRole("checkbox", { name: "Voir les membres", exact: true })).toBeVisible();
      await expectFrenchScreen(page, "the new role dialog");
      await page.goto(scoped("/dashboard/sites"));
      await page.getByRole("button", { name: "Modifier le site Site Agdal", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Modifier le site", exact: true })).toBeVisible();
      await expectFrenchScreen(page, "the site form");
    });

    for (const [identity, path] of [
      [JOURNEY_FIXTURES.multiOrganization, "/select-organization"],
      [JOURNEY_FIXTURES.zeroSiteManager, "/no-sites"],
      [JOURNEY_FIXTURES.platformAdmin, "/no-access"],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.goto(`${LOCAL_WEB_URL}/logout`);
      await signIn(page, identity);
      await expectFrenchPages([`${LOCAL_WEB_URL}${path}`]);
      await expect(page).toHaveURL(`${LOCAL_WEB_URL}${path}`);
    }
  } finally {
    acceptance.harness.adminSql(`UPDATE app.staff_memberships SET revoked_at = now() WHERE organization_id = '${organizationId}' AND revoked_at IS NULL`);
  }
});

test("semantic text keeps WCAG AA contrast in both themes", async ({ page }) => {
  await signIn(page, owner);
  await page.goto(dashboard("/dashboard"));

  async function ratio(foreground: string, background: string): Promise<number> {
    return page.evaluate(
      ({ foreground, background }) => {
        const probe = document.createElement("div");
        probe.style.color = `var(${foreground})`;
        probe.style.backgroundColor = `var(${background})`;
        document.body.append(probe);
        const style = getComputedStyle(probe);
        const parse = (value: string) => (value.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number);
        const luminance = ([r, g, b]: number[]) => {
          const channel = (value: number) => {
            const normalized = value / 255;
            return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
        };
        const one = luminance(parse(style.color));
        const two = luminance(parse(style.backgroundColor));
        probe.remove();
        return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
      },
      { foreground, background },
    );
  }

  for (const theme of ["dark", "light"] as const) {
    if (theme === "light") await page.getByRole("button", { name: "Mode clair", exact: true }).click();
    await test.step(`${theme} theme contrast`, async () => {
      expect(await ratio("--foreground", "--background"), `${theme} body text`).toBeGreaterThanOrEqual(4.5);
      expect(await ratio("--muted-foreground", "--card"), `${theme} muted text`).toBeGreaterThanOrEqual(4.5);
      expect(await ratio("--primary", "--background"), `${theme} primary link`).toBeGreaterThanOrEqual(4.5);
      expect(await ratio("--primary-foreground", "--primary"), `${theme} primary button`).toBeGreaterThanOrEqual(4.5);
    });
  }
});

test("intercepted member edit keeps the record, restores focus and falls back to a page", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const firstName = `Intercept${stamp}`;

  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', '${firstName}', 'Dialog', 'active');
  `);

  try {
    await signIn(page, owner);
    await page.goto(dashboard(`/dashboard/members?q=${encodeURIComponent(firstName)}`));
    await page.getByRole("link", { name: "Voir le membre", exact: true }).first().click();
    const edit = page.getByRole("link", { name: "Modifier le membre", exact: true });
    await edit.click();

    const dialog = page.getByRole("dialog", { name: "Modifier le membre", exact: true });
    await expect(dialog).toBeVisible();
    const firstNameField = dialog.getByLabel("Prénom", { exact: true });
    await expect(firstNameField).toHaveValue(firstName);
    await expect(page.locator("main"), "the background detail stays mounted").toBeVisible();

    await firstNameField.fill(`Changed${stamp}`);
    await page.keyboard.press("Escape");
    await discardQuestion(page).discard.click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL((url) => url.pathname === `/dashboard/members/${memberId}`);
    await expect(edit).toBeFocused();
    expect(
      acceptance.harness.queryRows(`SELECT first_name FROM app.customers WHERE id = '${memberId}'`),
      "cancelling leaves the record unchanged",
    ).toEqual([{ first_name: firstName }]);

    await edit.click();
    const reopened = page.getByRole("dialog", { name: "Modifier le membre", exact: true });
    await expect(reopened).toBeVisible();
    await reopened.getByLabel("Prénom", { exact: true }).fill(`Saved${stamp}`);
    await reopened.getByRole("button", { name: "Enregistrer le membre", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: `Saved${stamp} Dialog`, exact: true })).toBeVisible();
    expect(
      acceptance.harness.queryRows(`SELECT first_name FROM app.customers WHERE id = '${memberId}'`),
      "saving the intercepted edit persists",
    ).toEqual([{ first_name: `Saved${stamp}` }]);

    await page.goto(dashboard(`/dashboard/members/${memberId}/edit`));
    await expect(page.getByRole("heading", { level: 1, name: "Modifier le membre", exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE id = '${memberId}';`);
  }
});

test("dialog forms and their full pages ask before discarding typed values", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();
  const records = `SELECT c.first_name, p.name, m.end_date::text AS end_date FROM app.memberships m
    JOIN app.customers c ON c.id = m.customer_id JOIN app.membership_plans p ON p.id = m.membership_plan_id
    WHERE m.id = '${membershipId}'`;

  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', 'Discard${stamp}', 'Member', 'active');
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${planId}', '${owner.organizationId}', 'Discard ${stamp}', 1, 100, 'MAD', true);
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES ('${membershipId}', '${owner.organizationId}', '${site.id}', '${memberId}', '${planId}', CURRENT_DATE - 1, CURRENT_DATE + 30, 'active');
  `);

  const forms: DiscardCase[] = [
    { title: "Ajouter un membre", from: "/dashboard/members", opener: "button", openerName: "Ajouter un membre", field: "Prénom", typed: "Typed", closeName: "Fermer la fenêtre d’ajout de membre", cancelRole: "button" },
    { title: "Modifier le membre", from: `/dashboard/members/${memberId}`, opener: "link", openerName: "Modifier le membre", field: "Prénom", typed: "Typed", fullPage: `/dashboard/members/${memberId}/edit` },
    { title: "Ajouter une formule", from: "/dashboard/plans", opener: "link", openerName: "Ajouter une formule", field: "Nom de la formule", typed: "Typed", fullPage: "/dashboard/plans/new" },
    { title: "Modifier la formule", from: `/dashboard/plans/${planId}`, opener: "link", openerName: "Modifier la formule", field: "Nom de la formule", typed: "Typed", fullPage: `/dashboard/plans/${planId}/edit` },
    { title: "Créer un abonnement", from: "/dashboard/memberships", opener: "link", openerName: "Créer un abonnement", field: "Date de début", typed: "2031-01-05", cancelName: "Retour aux abonnements", fullPage: "/dashboard/memberships/new", chooseSite: true },
    { title: "Modifier l’abonnement", from: `/dashboard/memberships/${membershipId}`, opener: "link", openerName: "Modifier l’abonnement", field: "Date de fin", typed: "2031-01-05", fullPage: `/dashboard/memberships/${membershipId}/edit` },
    { title: "Créer un rôle", from: "/dashboard/roles", opener: "link", openerName: "Créer un rôle", field: "Nom du rôle", typed: "Typed", cancelName: "Annuler", fullPage: "/dashboard/roles/new" },
  ];

  try {
    const stored = acceptance.harness.queryRows(records);
    await signIn(page, owner);
    const { question, keep, discard } = discardQuestion(page);

    for (const form of forms) {
      const cancelRole = form.cancelRole ?? "link";
      const cancelName = form.cancelName ?? "Annuler";
      const chooseSite = async (scope: Page | Locator, value: string) => {
        if (form.chooseSite) await scope.getByRole("combobox", { name: "Site", exact: true }).selectOption(value);
      };

      await test.step(`${form.title} in its dialog`, async () => {
        await page.goto(dashboard(form.from));
        const opener = page.getByRole(form.opener, { name: form.openerName, exact: true });
        const dialog = page.getByRole("dialog", { name: form.title, exact: true });
        const field = dialog.getByLabel(form.field, { exact: true });
        const close = dialog.getByRole("button", { name: form.closeName ?? "Fermer la fenêtre", exact: true });
        const cancel = dialog.getByRole(cancelRole, { name: cancelName, exact: true });

        await opener.click();
        await expect(cancel).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog, "an untouched form closes at once").toBeHidden();

        await opener.click();
        await chooseSite(dialog, site.id);
        const start = await field.inputValue();
        await field.fill(form.typed);
        await page.keyboard.press("Escape");
        await expect(keep, "the safe choice is focused").toBeFocused();
        await expect(question).toHaveAccessibleDescription("Ce que vous avez saisi sera perdu.");
        await page.keyboard.press("Tab");
        await expect(discard).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(keep, "focus stays inside the question").toBeFocused();
        await page.keyboard.press("Escape");
        await expect(question, "a second Escape keeps editing").toHaveCount(0);
        await expect(field, "focus returns to the field in use").toBeFocused();
        await expect(field).toHaveValue(form.typed);
        await page.mouse.click(2, 2);
        await expect(question, "clicking outside the form does nothing").toHaveCount(0);
        await close.click();
        await expect(keep).toHaveCSS("height", "44px");
        await expect(discard).toHaveCSS("height", "44px");
        await page.mouse.click(2, 2);
        await expect(keep, "clicking outside the question does nothing").toBeVisible();
        await keep.click();
        await cancel.click();
        await discard.click();
        await expect(dialog, "discarding closes the form").toBeHidden();

        await opener.click();
        await chooseSite(dialog, site.id);
        await expect(field, "a discarded value is not kept").toHaveValue(start);
        await field.fill(form.typed);
        await field.fill(start);
        await chooseSite(dialog, "");
        if (form.chooseSite) await expect(field).toHaveCount(0);
        await cancel.click();
        await expect(dialog, "a form put back to its starting values closes at once").toBeHidden();
        await expect(question).toHaveCount(0);
      });

      const fullPage = form.fullPage;
      if (fullPage) await test.step(`${form.title} as a full page`, async () => {
        const field = page.getByLabel(form.field, { exact: true });
        const cancel = page.getByRole(cancelRole, { name: cancelName, exact: true });
        const left = (url: URL) => url.pathname === form.from;

        await page.goto(dashboard(fullPage));
        await cancel.click();
        await expect(page, "an untouched page is left at once").toHaveURL(left);

        await page.goto(dashboard(fullPage));
        await chooseSite(page, site.id);
        await field.fill(form.typed);
        await cancel.click();
        await expect(keep).toBeFocused();
        await keep.click();
        await expect(field).toHaveValue(form.typed);
        await cancel.click();
        await discard.click();
        await expect(page).toHaveURL(left);
      });
    }

    await test.step("a refused save still asks", async () => {
      await page.goto(dashboard(`/dashboard/memberships/${membershipId}`));
      await page.getByRole("link", { name: "Modifier l’abonnement", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Modifier l’abonnement", exact: true });
      await dialog.getByLabel("Date de fin", { exact: true }).fill("2000-01-01");
      await dialog.getByRole("button", { name: "Enregistrer l’abonnement", exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("Vérifiez les informations de l’abonnement");
      await dialog.getByRole("link", { name: "Annuler", exact: true }).click();
      await discard.click();
      await expect(dialog).toBeHidden();
    });

    await test.step("Escape with a list open closes only the list", async () => {
      await page.goto(dashboard("/dashboard/memberships"));
      await page.getByRole("link", { name: "Créer un abonnement", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Créer un abonnement", exact: true });
      await dialog.getByRole("combobox", { name: "Site", exact: true }).selectOption(site.id);
      const picker = membershipMemberPicker(page);
      await picker.fill(`Discard${stamp}`);
      const list = page.getByRole("listbox", { name: "Membre actif", exact: true });
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
      await expect(picker).toBeVisible();
      await expect(question).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(keep).toBeFocused();
    });

    await test.step("Cancel in the add-person form", async () => {
      await page.goto(dashboard("/dashboard/staff"));
      const addStaff = page.getByRole("button", { name: "Ajouter une personne", exact: true });
      const form = page.getByRole("dialog", { name: "Ajouter une personne", exact: true });
      const name = form.getByLabel("Nom", { exact: true });
      const email = form.getByLabel("E-mail", { exact: true });
      const access = form.getByRole("checkbox", { name: site.name, exact: true });
      const cancel = form.getByRole("button", { name: "Annuler", exact: true });

      await addStaff.click();
      await cancel.click();
      await expect(question, "an untouched form is not questioned").toHaveCount(0);
      await expect(form).toHaveCount(0);
      await addStaff.click();
      await name.fill("Typed staff");
      await email.fill(`typed-${stamp}@example.test`);
      await access.check();
      await cancel.click();
      await expect(keep).toBeFocused();
      await keep.click();
      await expect(name).toHaveValue("Typed staff");
      await expect(access).toBeChecked();
      await cancel.click();
      await discard.click();
      await expect(form).toHaveCount(0);
      await expect(addStaff, "focus returns to its opener").toBeFocused();
      await addStaff.click();
      await expect(name).toHaveValue("");
      await expect(email).toHaveValue("");
      await expect(access).not.toBeChecked();
    });

    expect(acceptance.harness.queryRows(records), "discarding saved nothing").toEqual(stored);
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.memberships WHERE id = '${membershipId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

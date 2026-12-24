import { expect, test } from "@playwright/test";
import { accountRead, login } from "./account-support";
import {
  assertAccountSafety,
  missingAccountConfiguration,
  roles,
} from "./environment";

test.beforeEach(() => {
  // quarantine: #109 requires external QA account fixtures
  test.skip(
    missingAccountConfiguration().length > 0,
    "BLOCKED: dedicated QA accounts/organization fixtures unavailable; run test:e2e:accounts preflight",
  );
  assertAccountSafety();
});

for (const role of roles) {
  test(`AUTH-01/03/08/09 REG-01/02/03 existing ${role} login and live context`, async ({
    page,
  }) => {
    const response = await accountRead(role, "/v1/me/context");
    expect(response.status).toBe(200);
    const context = (await response.json()) as {
      platformAdmin: boolean;
      organizations: {
        id: string;
        role: string;
        status: string;
        sites: unknown[];
      }[];
    };
    if (role === "ADMIN") {
      expect(context.platformAdmin).toBe(true);
    } else {
      const organization = context.organizations.find(
        (entry) => entry.id === process.env[`E2E_${role}_ORGANIZATION_ID`],
      );
      expect(
        Boolean(organization),
        "fixture organization must be in live context",
      ).toBe(true);
      expect(organization?.role).toBe(role === "MANAGER" ? "manager" : "owner");
      expect(organization?.status).toBe(
        role === "PROVISIONING_OWNER"
          ? "provisioning"
          : role === "SUSPENDED_OWNER"
            ? "suspended"
            : "active",
      );
      if (role === "PROVISIONING_OWNER")
        expect(organization?.sites.length).toBe(0);
      if (role === "OWNER" || role === "MANAGER")
        expect(
          (organization?.sites.length ?? 0) > 0,
          "active QA fixture needs site scope",
        ).toBe(true);
    }
    await login(page, role);
    if ((role === "OWNER" || role === "MANAGER") && context.organizations.length === 1 && !context.platformAdmin) {
      await expect(page).toHaveURL(url => url.pathname === "/dashboard");
    }
    if (role !== "ADMIN") {
      await page.goto(
        `/dashboard?organization=${process.env[`E2E_${role}_ORGANIZATION_ID`]}`,
      );
      await expect(
        page.getByRole("heading", { name: "Se connecter", exact: true }),
      ).toHaveCount(0);
    }
    if (role === "PROVISIONING_OWNER") {
      await expect(
        page.getByRole("heading", { name: "En attente de l’activation de la salle" }),
      ).toBeVisible();
    }
    if (role === "SUSPENDED_OWNER") {
      await expect(
        page.getByRole("heading", { name: "Espace en lecture seule" }),
      ).toBeVisible();
    }
    if (role === "OWNER" || role === "MANAGER") {
      await expect(
        page.getByRole("heading", {
          name: "Espace actif",
          exact: true,
        }),
      ).toBeVisible();
    }
    if (role === "ADMIN") {
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/admin(?:\/|$)/);
      await expect(
        page.getByRole("heading", { name: "Organizations", exact: true }),
      ).toBeVisible();
    }
  });
}

test("AUTH-05 application logout prevents dashboard re-entry", async ({
  page,
}) => {
  await login(page, "OWNER");
  await page.goto(
    `/dashboard?organization=${process.env.E2E_OWNER_ORGANIZATION_ID}`,
  );
  await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
  await page.getByRole("menuitem", { name: "Se déconnecter", exact: true }).click();
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
});

test("SEC-02 existing Owner cannot list Platform Admin organizations", async () => {
  expect((await accountRead("OWNER", "/v1/admin/organizations")).status).toBe(
    403,
  );
});

test("SEC-03/ORG-07 foreign tenant members remain inaccessible with valid Owner JWT", async () => {
  expect(process.env.E2E_FOREIGN_ORGANIZATION_ID).not.toBe(
    process.env.E2E_OWNER_ORGANIZATION_ID,
  );
  expect(
    (
      await accountRead(
        "OWNER",
        "/members",
        process.env.E2E_FOREIGN_ORGANIZATION_ID,
      )
    ).status,
  ).toBe(403);
});

for (const path of ["/members", "/membership-plans", "/memberships"]) {
  test(`REG-06/07/08 existing Owner retains ${path} read`, async () => {
    const response = await accountRead(
      "OWNER",
      path,
      process.env.E2E_OWNER_ORGANIZATION_ID,
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      items: { organizationId: string }[];
      limit: number;
      offset: number;
      hasMore: boolean;
    };
    expect(Array.isArray(payload.items), "items envelope").toBe(true);
    expect(
      Number.isInteger(payload.limit) && payload.limit > 0,
      "bounded page limit",
    ).toBe(true);
    expect(
      Number.isInteger(payload.offset) && payload.offset >= 0,
      "page offset",
    ).toBe(true);
    expect(typeof payload.hasMore).toBe("boolean");
    expect(
      payload.items.every(
        (item) => item.organizationId === process.env.E2E_OWNER_ORGANIZATION_ID,
      ),
      "all returned records belong to the selected QA tenant",
    ).toBe(true);
  });
}

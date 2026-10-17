import { expect, test } from "@playwright/test";
import { environment } from "./environment";

const syntheticOrganization = "00000000-0000-4000-8000-000000000001";
const endpoints = [
  ["GET", "/v1/me/context"],
  ["GET", "/v1/admin/organizations"],
  ["GET", "/members"],
  ["GET", "/membership-plans"],
  ["GET", "/memberships"],
  ["GET", "/membership-periods"],
  ["GET", "/payments"],
  ["GET", `/v1/admin/organizations/${syntheticOrganization}/readiness`],
  ["POST", `/v1/admin/organizations/${syntheticOrganization}/activate`],
  ["POST", `/v1/admin/organizations/${syntheticOrganization}/suspend`],
  ["POST", `/v1/admin/organizations/${syntheticOrganization}/sites`],
  ["POST", "/v1/staff-invitations/accept"],
] as const;

for (const [method, path] of endpoints) {
  test(`SEC-01/ORG-08/REG-11 ${method} ${path} requires a real authenticated identity`, async ({
    request,
  }) => {
    // No authenticated write is sent; the guard must reject before any DB work.
    const response = await request.fetch(`${environment.api}${path}`, {
      method,
      headers: { "x-organization-id": syntheticOrganization },
      ...(method === "POST" ? { data: {} } : {}),
    });
    expect(response.status()).toBe(401);
    expect(response.headers()["content-type"]).toContain("application/json");
    const body = await response.text();
    expect(body).not.toMatch(
      /postgresql:\/\/|DATABASE_URL|PRIVATE KEY|stack\s*:/i,
    );
  });
}

test("SEC-01 malformed bearer cannot bypass context authorization", async ({
  request,
}) => {
  const response = await request.get(`${environment.api}/v1/me/context`, {
    headers: { authorization: "Bearer invalid.synthetic.token" },
  });
  expect(response.status()).toBe(401);
});

test("REG-11 API process is live independently of database readiness", async ({
  request,
}) => {
  const response = await request.get(`${environment.api}/health`);
  expect(response.status()).toBe(200);
});

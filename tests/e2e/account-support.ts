import { expect, type Page } from "@playwright/test";
import { environment, type QaRole } from "./environment";

export async function login(page: Page, role: QaRole): Promise<void> {
  try {
    await page.goto("/login");
    await page
      .getByLabel("E-mail", { exact: true })
      .fill(process.env[`E2E_${role}_EMAIL`]!);
    await page
      .getByLabel("Mot de passe", { exact: true })
      .fill(process.env[`E2E_${role}_PASSWORD`]!);
    await page.getByRole("button", { name: "Se connecter", exact: true }).click();
    await expect(page).toHaveURL(
      /\/(start|dashboard|admin|select-organization)(?:\?|$)/,
    );
  } catch {
    // Playwright fill failures can include the supplied value in their call log.
    throw new Error(
      "Dedicated QA browser login failed; input/provider details withheld",
    );
  }
}

// Native fetch avoids Playwright API call logs containing bearer headers or bodies.
// Never include provider payloads, emails, passwords or returned tokens in errors.
export async function accountToken(role: QaRole): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      `${environment.supabase}/auth/v1/token?grant_type=password`,
      {
        method: "POST",
        headers: {
          apikey: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: process.env[`E2E_${role}_EMAIL`],
          password: process.env[`E2E_${role}_PASSWORD`],
        }),
        signal: AbortSignal.timeout(environment.timeout),
      },
    );
  } catch {
    throw new Error("QA Auth provider unavailable");
  }
  if (!response.ok)
    throw new Error(`QA Auth denied fixture login (HTTP ${response.status})`);
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      "QA Auth returned an unreadable response (content withheld)",
    );
  }
  const token = (data as { access_token?: unknown }).access_token;
  if (typeof token !== "string")
    throw new Error("QA Auth response missing access token");
  return token;
}

export async function accountRead(
  role: QaRole,
  path: string,
  organization?: string,
): Promise<Response> {
  const token = await accountToken(role);
  try {
    return await fetch(`${environment.api}${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        ...(organization ? { "x-organization-id": organization } : {}),
      },
      signal: AbortSignal.timeout(environment.timeout),
      redirect: "error",
    });
  } catch {
    throw new Error("QA backend unavailable");
  }
}

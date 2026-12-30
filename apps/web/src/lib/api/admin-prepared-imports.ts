import {
  adminOrganizationPath, contractArray, contractCount, contractFail, contractNullableText, contractObject, contractText,
  contractTimestamp, requestAdminApi, type AdminRequestDependencies,
} from "./admin-client.ts";

const STATES = ["waiting", "confirmed", "refused", "expired", "withdrawn"] as const;
export type PreparedImportState = (typeof STATES)[number];

export interface PreparedImportItem {
  readonly id: string;
  readonly siteName: string;
  readonly preparedBy: string;
  readonly totalRows: number;
  readonly state: PreparedImportState;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly answeredAt: string | null;
  readonly sourceDeletedAt: string | null;
  readonly sourceDeletedBy: string | null;
}

export interface PreparedImportPage {
  readonly enabled: boolean;
  readonly organization: { readonly id: string; readonly name: string; readonly status: string };
  readonly owner: { readonly name: string | null; readonly email: string | null; readonly phone: string | null } | null;
  readonly sites: readonly { readonly id: string; readonly name: string }[];
  readonly items: readonly PreparedImportItem[];
}

function importState(value: unknown): PreparedImportState {
  const state = STATES.find((known) => known === value);
  if (!state) contractFail("Prepared import has an unknown state.");
  return state;
}

function optionalTimestamp(item: Record<string, unknown>, key: string): string | null {
  return item[key] === null ? null : contractTimestamp(item, key, "Prepared import");
}

export function normalizePreparedImportPage(value: unknown): PreparedImportPage {
  const page = contractObject(value, "Prepared imports");
  if (typeof page.enabled !== "boolean") contractFail("Prepared imports have no switch state.");
  const organization = contractObject(page.organization, "Organization");
  const owner = page.owner === null ? null : contractObject(page.owner, "Owner");
  return {
    enabled: page.enabled,
    organization: {
      id: contractText(organization, "id", "Organization"),
      name: contractText(organization, "name", "Organization"),
      status: contractText(organization, "status", "Organization"),
    },
    owner: owner && {
      name: contractNullableText(owner, "name", "Owner"),
      email: contractNullableText(owner, "email", "Owner"),
      phone: contractNullableText(owner, "phone", "Owner"),
    },
    sites: contractArray(page.sites, "Site list").map((entry) => {
      const site = contractObject(entry, "Site");
      return { id: contractText(site, "id", "Site"), name: contractText(site, "name", "Site") };
    }),
    items: contractArray(page.items, "Prepared import list").map((entry) => {
      const item = contractObject(entry, "Prepared import");
      return {
        id: contractText(item, "id", "Prepared import"),
        siteName: contractText(item, "siteName", "Prepared import"),
        preparedBy: contractText(item, "preparedBy", "Prepared import"),
        totalRows: contractCount(item.totalRows, "totalRows", "Prepared import"),
        state: importState(item.state),
        createdAt: contractTimestamp(item, "createdAt", "Prepared import"),
        expiresAt: contractTimestamp(item, "expiresAt", "Prepared import"),
        answeredAt: optionalTimestamp(item, "answeredAt"),
        sourceDeletedAt: optionalTimestamp(item, "sourceDeletedAt"),
        sourceDeletedBy: contractNullableText(item, "sourceDeletedBy", "Prepared import"),
      };
    }),
  };
}

export async function getPreparedImports(
  organizationId: string, dependencies: AdminRequestDependencies = {},
): Promise<PreparedImportPage> {
  return normalizePreparedImportPage(
    await requestAdminApi<unknown>(`${adminOrganizationPath(organizationId)}/member-imports`, dependencies));
}

export async function closePreparedImport(
  organizationId: string, draftId: string, action: "withdraw" | "source-deleted", dependencies: AdminRequestDependencies = {},
): Promise<void> {
  await requestAdminApi<unknown>(
    `${adminOrganizationPath(organizationId)}/member-imports/${encodeURIComponent(draftId)}/${action}`,
    { ...dependencies, method: "POST" });
}

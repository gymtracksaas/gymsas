import {
  contractObject,
  contractFail,
  contractText,
  contractTimestamp,
  contractNullableText,
  contractArray,
  type AdminRequestDependencies,
  requestAdminApi,
  adminFormError,
} from "./admin-client.ts";

export type DemoApplicationStatus = "pending" | "rejected" | "approved";

export interface AdminApplication {
  readonly similar?: readonly { id: string; label: string; kind: string; field: string }[];
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly gymName: string;
  readonly status: DemoApplicationStatus;
  readonly decisionVersion: number;
  readonly submittedAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
  readonly decidedByAuthUserId: string | null;
}

const ADMIN_PROVISIONING_STATUSES = [
  "claimed",
  "auth_pending",
  "finalized",
  "failed",
  "reconciliation_required",
  "held",
] as const;

export type AdminProvisioningStatus = (typeof ADMIN_PROVISIONING_STATUSES)[number];

const ADMIN_PROVISIONING_STAGES = [
  "claimed",
  "principal_created",
  "finalized",
  "organization_created",
  "owner_created",
] as const;

export type AdminProvisioningStage = (typeof ADMIN_PROVISIONING_STAGES)[number];

export interface AdminProvisioningState {
  readonly operationId: string;
  readonly status: AdminProvisioningStatus;
  readonly stage: AdminProvisioningStage;
  readonly attempt: number;
  readonly fence: number;
  readonly leaseExpiresAt: string | null;
  readonly organizationId: string;
  readonly ownerCreated: boolean;
  readonly siteCount: number;
  readonly failureCode: string | null;
  readonly retryable: boolean;
  readonly onboardingDelivery: AdminCredentialDeliveryState | null;
  readonly updatedAt: string;
}

export interface AdminCredentialDeliveryState {
  readonly status: "not_started" | "pending" | "sent" | "failed" | "unknown" | "superseded";
  readonly generation: number;
  readonly failureCode: string | null;
  readonly expiresAt: string;
  readonly canReissue: boolean;
}

export interface AdminApprovalView {
  readonly application: AdminApplication;
  readonly provisioning: AdminProvisioningState | null;
}

export function normalizeAdminApplication(value: unknown): AdminApplication {
  const context = "application";
  const record = contractObject(value, context);
  for (const forbidden of ["idempotencyKeyHash", "requestFingerprint"]) {
    if (forbidden in record) {
      contractFail(`${context} carries a technical receipt field.`);
    }
  }
  const status = record["status"];
  if (status !== "pending" && status !== "rejected" && status !== "approved") {
    contractFail(`${context} has an unknown status.`);
  }
  const decisionVersion = record["decisionVersion"];
  if (typeof decisionVersion !== "number" || !Number.isInteger(decisionVersion) || decisionVersion < 0) {
    contractFail(`${context} has an invalid decisionVersion.`);
  }
  const matches = record.similar === undefined ? [] : contractArray(record.similar, "similar");
  if (matches.length > 18) contractFail("Too many matches");
  const similar = matches.map((value) => {
    const match = contractObject(value, "match");
    const id = contractText(match, "id", context);
    const field = contractText(match, "field", context);
    const kind = contractText(match, "kind", context);
    if (!/^[a-f0-9-]{36}$/i.test(id) || !["email", "phone", "name"].includes(field) ||
      !["gym", "application"].includes(kind)) contractFail("Invalid match");
    return { id, kind, field, label: contractText(match, "label", context) };
  });
  return {
    ...(similar.length ? { similar } : {}),
    id: contractText(record, "id", context),
    fullName: contractText(record, "fullName", context),
    email: contractText(record, "email", context),
    phone: contractText(record, "phone", context),
    gymName: contractText(record, "gymName", context),
    status,
    decisionVersion,
    submittedAt: contractTimestamp(record, "submittedAt", context),
    updatedAt: contractTimestamp(record, "updatedAt", context),
    decidedAt:
      record["decidedAt"] === null || record["decidedAt"] === undefined
        ? null
        : contractTimestamp(record, "decidedAt", context),
    decidedByAuthUserId: contractNullableText(record, "decidedByAuthUserId", context),
  };
}

const FORBIDDEN_PROVISIONING_FIELDS = [
  "password",
  "temporaryPassword",
  "credential",
  "token",
  "idempotencyKeyHash",
  "requestFingerprint",
  "operationFingerprint",
  "authUserId",
  "principalId",
  "reservedPrincipalId",
  "membershipId",
  "fullName",
  "email",
  "phone",
  "gymName",
  "credentialMaterial",
  "providerResponse",
];

function normalizeCredentialDelivery(value: unknown): AdminCredentialDeliveryState | null {
  if (value === null) return null;
  const record = contractObject(value, "credential delivery state");
  const statuses = ["not_started", "pending", "sent", "failed", "unknown", "superseded"];
  if (!statuses.includes(String(record.status))) contractFail("credential delivery state has an unknown status.");
  if (typeof record.generation !== "number" || !Number.isInteger(record.generation) || record.generation < 1) {
    contractFail("credential delivery state has an invalid generation.");
  }
  if (typeof record.canReissue !== "boolean") contractFail("credential delivery state has an invalid reissue flag.");
  const safeFailures = ["AUTH_UPDATE_REJECTED", "AUTH_UPDATE_UNKNOWN", "MAIL_REJECTED", "MAIL_OUTCOME_UNKNOWN", "MAIL_UNAVAILABLE", "CREDENTIAL_SUPERSEDED"];
  const failureCode = record.failureCode;
  if (failureCode !== null && (typeof failureCode !== "string" || !safeFailures.includes(failureCode))) {
    contractFail("credential delivery state has an unsafe failure code.");
  }
  return {
    status: record.status as AdminCredentialDeliveryState["status"],
    generation: record.generation,
    failureCode: failureCode as string | null,
    expiresAt: contractTimestamp(record, "expiresAt", "credential delivery state"),
    canReissue: record.canReissue,
  };
}

export function normalizeAdminProvisioningState(value: unknown): AdminProvisioningState {
  const context = "provisioning state";
  const record = contractObject(value, context);
  for (const forbidden of FORBIDDEN_PROVISIONING_FIELDS) {
    if (forbidden in record) {
      contractFail(`${context} carries a forbidden field.`);
    }
  }
  const status = record["status"];
  if (!(ADMIN_PROVISIONING_STATUSES as readonly unknown[]).includes(status)) {
    contractFail(`${context} has an unknown status.`);
  }
  const stage = record["stage"];
  if (!(ADMIN_PROVISIONING_STAGES as readonly unknown[]).includes(stage)) {
    contractFail(`${context} has an unknown stage.`);
  }
  const attempt = record["attempt"];
  if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 0) {
    contractFail(`${context} has an invalid attempt.`);
  }
  const fence = record["fence"];
  if (typeof fence !== "number" || !Number.isInteger(fence) || fence < 0) {
    contractFail(`${context} has an invalid fence.`);
  }
  const siteCount = record["siteCount"];
  if (typeof siteCount !== "number" || !Number.isInteger(siteCount) || siteCount < 0) {
    contractFail(`${context} has an invalid siteCount.`);
  }
  if (typeof record["ownerCreated"] !== "boolean") {
    contractFail(`${context} has an invalid ownerCreated.`);
  }
  if (typeof record["retryable"] !== "boolean") {
    contractFail(`${context} has an invalid retryable.`);
  }
  if (!("onboardingDelivery" in record)) contractFail(`${context} has no credential delivery state.`);
  const onboardingDelivery = normalizeCredentialDelivery(record["onboardingDelivery"]);
  const leaseExpiresAt = record["leaseExpiresAt"];
  if (leaseExpiresAt !== null && leaseExpiresAt !== undefined) {
    contractTimestamp(record, "leaseExpiresAt", context);
  }
  return {
    operationId: contractText(record, "operationId", context),
    status: status as AdminProvisioningStatus,
    stage: stage as AdminProvisioningStage,
    attempt,
    fence,
    leaseExpiresAt:
      leaseExpiresAt === null || leaseExpiresAt === undefined
        ? null
        : contractText(record, "leaseExpiresAt", context),
    organizationId: contractText(record, "organizationId", context),
    ownerCreated: record["ownerCreated"] as boolean,
    siteCount,
    failureCode: contractNullableText(record, "failureCode", context),
    retryable: record["retryable"] as boolean,
    onboardingDelivery,
    updatedAt: contractTimestamp(record, "updatedAt", context),
  };
}

export function normalizeAdminApprovalView(value: unknown): AdminApprovalView {
  const context = "approval";
  const record = contractObject(value, context);
  const application = normalizeAdminApplication(record["application"]);
  if (!("provisioning" in record)) {
    contractFail(`${context} has no provisioning state.`);
  }
  const provisioning = record["provisioning"];
  if (provisioning === null) {
    return { application, provisioning: null };
  }
  return { application, provisioning: normalizeAdminProvisioningState(provisioning) };
}

export const ADMIN_APPLICATIONS_PATH = "/admin/applications";

export interface AdminApplicationPage {
  readonly applications: readonly AdminApplication[];
  readonly total: number;
}

function normalizeAdminApplicationPage(value: unknown): AdminApplicationPage {
  const context = "application page";
  const record = contractObject(value, context);
  const applications = contractArray(record["applications"], context).map((item) =>
    normalizeAdminApplication(item),
  );
  const total = record["total"];
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    contractFail(`${context} has an invalid total.`);
  }
  return { applications, total };
}

export async function listAdminApplications(
  status: string = "pending",
  limit: number = 20,
  offset: number = 0,
  deps: AdminRequestDependencies = {},
): Promise<AdminApplicationPage> {
  const query = `?status=${encodeURIComponent(status)}&limit=${limit}&offset=${offset}`;
  return normalizeAdminApplicationPage(
    await requestAdminApi<unknown>(`${ADMIN_APPLICATIONS_PATH}${query}`, deps),
  );
}

export async function getAdminApplication(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApplication> {
  return normalizeAdminApplication(
    await requestAdminApi<unknown>(
      `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}`,
      deps,
    ),
  );
}

export async function rejectAdminApplication(
  id: string,
  decisionVersion: number,
  deps: AdminRequestDependencies = {},
): Promise<AdminApplication> {
  return normalizeAdminApplication(
    await requestAdminApi<unknown>(
      `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/reject`,
      {
        ...deps,
        method: "POST",
        body: { decisionVersion },
      },
    ),
  );
}

const ADMIN_APPLICATION_APPROVE_SEGMENT = "approve";

const ADMIN_APPLICATION_PROVISIONING_SEGMENT = "provisioning";

const ADMIN_APPLICATION_RETRY_SEGMENT = "retry";

const ADMIN_APPLICATION_CREDENTIAL_REISSUE_SEGMENT = "credential/reissue";

export function adminApplicationApprovePath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_APPROVE_SEGMENT}`;
}

export function adminApplicationProvisioningPath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_PROVISIONING_SEGMENT}`;
}

export function adminApplicationRetryPath(id: string): string {
  return `${adminApplicationProvisioningPath(id)}/${ADMIN_APPLICATION_RETRY_SEGMENT}`;
}

function adminApplicationCredentialReissuePath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_CREDENTIAL_REISSUE_SEGMENT}`;
}

export function buildApproveApplicationBody(decisionVersion: number): {
  decisionVersion: number;
} {
  if (!Number.isSafeInteger(decisionVersion) || decisionVersion < 0) {
    throw adminFormError("The decision version is missing.");
  }
  return { decisionVersion };
}

export async function approveAdminApplication(
  id: string,
  decisionVersion: number,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationApprovePath(id), {
      ...deps,
      method: "POST",
      body: buildApproveApplicationBody(decisionVersion),
    }),
  );
}

export async function getAdminApplicationProvisioning(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationProvisioningPath(id), deps),
  );
}

export async function retryAdminApplicationProvisioning(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationRetryPath(id), {
      ...deps,
      method: "POST",
    }),
  );
}

export async function reissueAdminApplicationCredential(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationCredentialReissuePath(id), {
      ...deps,
      method: "POST",
    }),
  );
}

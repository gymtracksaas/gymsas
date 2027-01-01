/** Server-side customer API adapter. Feature modules provide response validators. */

import {
  tryRequestGymtrackApi,
  tryRequestGymtrackDeadlineCsv,
  REQUEST_CANCELLED_CODE,
  GymtrackApiError,
  type GymtrackApiAuth,
  type GymtrackApiFetcher,
} from "./server-api.ts";
import {
  type MeContext,
  getMeContext,
  getMeContextForAuth,
  type MeContextOrganization,
  type MeContextRequestAuth,
  type MeContextResult,
  normalizeSelectedWorkspace,
  type SelectedWorkspace,
} from "./me-context.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type CustomerFailure =
  | "unauthenticated"
  | "forbidden"
  | "validation"
  | "not-found"
  | "organization-inactive"
  | "conflict"
  | "unavailable"
  | "contract-error"
  | "uncertain-mutation";

export type ResponseValidator<T> = (value: unknown) => T;
export type CustomerMutationOutcome = "not-dispatched" | "rejected" | "uncertain";

export type CustomerApiResult<T> =
  | {
      ok: true;
      data: T;
      status: number;
      identityId: string;
      organizationId: string;
      /** Fresh, verified context for the selected organization; presentation only. */
      organization: MeContextOrganization;
      workspace?: SelectedWorkspace;
      correlationKey: string;
      requestGeneration?: string | number;
    }
  | {
      ok: false;
      failure: CustomerFailure;
      status?: number;
      code?: string;
      correlationKey?: string;
      requestGeneration?: string | number;
      mutationOutcome?: CustomerMutationOutcome;
      organization?: MeContextOrganization;
      workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
    };

export interface CustomerApiRequest<T = unknown> {
  path: string;
  organizationId: string | string[] | undefined;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  validateResponse: ResponseValidator<T>;
  deadlineCsvSignal?: AbortSignal;
  signal?: AbortSignal;
  /** Feature rule on fresh context: a mutation awaits it before dispatch; a read races it and discards a refused payload. */
  authorizeOrganization?: (organization: MeContextOrganization) => boolean;
  requestGeneration?: string | number;
  workspace?: boolean;
}
export interface CustomerApiDependencies {
  /** Test seam; production resolves the request-scoped verified session. */
  resolveAuth?: () => Promise<GymtrackApiAuth>;
  fetcher?: GymtrackApiFetcher;
}

export type CustomerApiMutationResult<T> =
  | Omit<Extract<CustomerApiResult<T>, { ok: true }>, "organization" | "workspace">
  | Extract<CustomerApiResult<T>, { ok: false }>;

export type CustomerApiMutationRequest<T> =
  Omit<CustomerApiRequest<T>, "authorizeOrganization" | "deadlineCsvSignal" | "workspace" | "method"> &
  { method: "POST" | "PUT" | "PATCH" | "DELETE" };

export type CustomerApiLookupRequest<T> =
  Omit<CustomerApiRequest<T>, "authorizeOrganization" | "deadlineCsvSignal" | "workspace" | "method" | "body" | "idempotencyKey" | "path"> &
  ({ path: string; idempotencyKey?: never } | { path: "/members/register-and-collect/receipt"; idempotencyKey: string });

export type CustomerApiRequester = {
  <T>(request: CustomerApiRequest<T>): Promise<CustomerApiResult<T>>;
  getContext(): Promise<MeContextResult>;
  mutate<T>(request: CustomerApiMutationRequest<T>): Promise<CustomerApiMutationResult<T>>;
  lookup<T>(request: CustomerApiLookupRequest<T>): Promise<CustomerApiMutationResult<T>>;
};

export interface CurrentCustomerRequest {
  identityId: string | null;
  organizationId: string | null;
  requestGeneration: string | number;
}

/** Gate an async result against the caller's current identity, selection, and generation. */
export function isCurrentCustomerApiResult<T>(
  result: CustomerApiResult<T>,
  current: CurrentCustomerRequest,
): boolean {
  if (result.requestGeneration !== current.requestGeneration) return false;
  if (result.ok) {
    return current.identityId !== null &&
      current.organizationId !== null &&
      result.identityId.toLowerCase() === current.identityId.toLowerCase() &&
      result.organizationId === current.organizationId.toLowerCase();
  }
  if (result.correlationKey && current.identityId && current.organizationId) {
    return result.correlationKey === `${current.identityId.toLowerCase()}:${current.organizationId.toLowerCase()}`;
  }
  return true;
}

function failure(
  reason: CustomerFailure,
  options: {
    status?: number;
    code?: string;
    correlationKey?: string;
    requestGeneration?: string | number;
    mutationOutcome?: CustomerMutationOutcome;
    organization?: MeContextOrganization;
    workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
  } = {},
): CustomerApiResult<never> {
  return { ok: false, failure: reason, ...options };
}

function isCustomerPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("#")) {
    return false;
  }
  const queryStart = path.indexOf("?");
  const rawPath = queryStart < 0 ? path : path.slice(0, queryStart);
  if (!/^\/(?:access-check|staff-schedule|member-answers|announcements|notifications|members|membership-plans|memberships|staff-roles|staff|sites|membership-deadlines|payments|cash-sessions|membership-periods|history|monthly-report|message-texts|gym-details|setup-checklist|closures|offers|fees|receipts)(?:\/[A-Za-z0-9_-]+)*$|^\/subscription$/.test(rawPath)) {
    return false;
  }
  try {
    const normalized = new URL(path, "https://customer.invalid");
    return normalized.origin === "https://customer.invalid" &&
      normalized.pathname === rawPath;
  } catch {
    return false;
  }
}

function mapHttpFailure(status: number, code: string | undefined): CustomerFailure {
  if (status === 409 && code === "ORGANIZATION_NOT_ACTIVE") return "organization-inactive";
  if (status === 409 && code === "BUSINESS_CONFLICT") return "conflict";
  if (status === 400) return "validation";
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404) return "not-found";
  if (status === 409) return "conflict";
  return "unavailable";
}

async function defaultResolveAuth(): Promise<GymtrackApiAuth> {
  const { getRequestAuth } = await import("./auth.ts");
  return getRequestAuth();
}

type VerifiedRequestContext =
  | { ok: true; auth: GymtrackApiAuth; context: MeContext }
  | { ok: false; reason: "unauthenticated" | "unavailable" | "forbidden" };

/**
 * Create a request-local customer API requester. Resource operations in one
 * page or action invocation share its verified auth/context snapshot. Create a
 * new requester for each invocation; the backend still authorizes each resource
 * operation independently.
 */
export function createCustomerApiRequester(
  deps: CustomerApiDependencies = {},
): CustomerApiRequester {
  let authPromise: Promise<GymtrackApiAuth | null> | undefined;
  let verifiedContextPromise: Promise<VerifiedRequestContext> | undefined;

  const getVerifiedAuthSnapshot = (): Promise<GymtrackApiAuth | null> => {
    if (!authPromise) {
      authPromise = (async () => {
        try {
          return await (deps.resolveAuth ?? defaultResolveAuth)();
        } catch {
          return null;
        }
      })();
    }
    return authPromise;
  };

  const getVerifiedContext = (): Promise<VerifiedRequestContext> => {
    if (!verifiedContextPromise) {
      verifiedContextPromise = (async (): Promise<VerifiedRequestContext> => {
        const auth = await getVerifiedAuthSnapshot();
        if (!auth) return { ok: false, reason: "unavailable" };
        if (!deps.resolveAuth && !deps.fetcher) {
          const context = await getMeContext();
          if (!context.ok) return context;
          return { ok: true, auth, context: context.context };
        }
        const authForContext: MeContextRequestAuth = {
          user: auth.user,
          accessToken: auth.accessToken,
          ...(auth.failure ? { failure: auth.failure } : {}),
        };
        const context = await getMeContextForAuth(authForContext, deps.fetcher);
        if (!context.ok) return context;
        return { ok: true, auth, context: context.context };
      })();
    }
    return verifiedContextPromise;
  };

  async function requestCustomerApiWithVerifiedContext<T>(
    request: CustomerApiRequest<T>,
    authoritative = false,
  ): Promise<CustomerApiResult<T>> {
    const method = request.method ?? "GET";
    const mutation = method !== "GET";
    const callerSignal = request.signal;
    const preDispatchFailure = (
      reason: CustomerFailure,
      code?: string,
    ): CustomerApiResult<never> => failure(reason, {
      requestGeneration: request.requestGeneration,
      ...(code ? { code } : {}),
      ...(mutation ? { mutationOutcome: "not-dispatched" as const } : {}),
    });
    if (callerSignal?.aborted) {
      return preDispatchFailure("unavailable", REQUEST_CANCELLED_CODE);
    }
    const selection = request.organizationId;
    if (!isCustomerPath(request.path) || (request.deadlineCsvSignal &&
      (method !== "GET" || request.path.split("?", 1)[0] !== "/membership-deadlines/export"))) {
      return preDispatchFailure("validation");
    }
    if (typeof selection !== "string" || !UUID_PATTERN.test(selection)) {
      return preDispatchFailure("validation");
    }

    const auth = await getVerifiedAuthSnapshot();
    if (callerSignal?.aborted) return preDispatchFailure("unavailable", REQUEST_CANCELLED_CODE);
    if (!auth) return preDispatchFailure("unavailable");
    if (auth.failure === "unavailable") return preDispatchFailure("unavailable");
    if (!auth.user || !auth.accessToken) return preDispatchFailure("unauthenticated");

    const organizationId = selection.toLowerCase();
    const identityId = auth.user.id;
    const correlationKey = `${identityId.toLowerCase()}:${organizationId}`;

    const resolveOrganization = (
      verified: VerifiedRequestContext,
      projectedWorkspace?: SelectedWorkspace,
    ): { ok: true; organization: MeContextOrganization } | { ok: false; result: CustomerApiResult<never> } => {
      if (!verified.ok) return { ok: false, result: preDispatchFailure(verified.reason) };
      const organization = verified.context.organizations.find(
        (candidate) => candidate.id.toLowerCase() === organizationId,
      );
      if (!organization) return { ok: false, result: preDispatchFailure("forbidden") };
      if (request.authorizeOrganization) {
        try {
          if (!request.authorizeOrganization(organization)) {
            const refusedWorkspace = projectedWorkspace ?? {
              user: verified.context.user,
              organizationCount: verified.context.organizations.length,
            };
            return {
              ok: false,
              result: failure("forbidden", {
                correlationKey,
                requestGeneration: request.requestGeneration,
                organization,
                workspace: refusedWorkspace,
                ...(mutation ? { mutationOutcome: "not-dispatched" as const } : {}),
              }),
            };
          }
        } catch {
          return { ok: false, result: preDispatchFailure("unavailable") };
        }
      }
      return { ok: true, organization };
    };

    const complete = (
      organization: MeContextOrganization | undefined,
      result: Awaited<ReturnType<typeof tryRequestGymtrackApi<unknown>>>,
      workspace?: SelectedWorkspace,
    ): CustomerApiResult<T> => {
      if (!result.ok) {
        const { error } = result;
        const isUncertainMutation = mutation && (
          error.status >= 500 ||
          error.code === "NETWORK_FAILURE" ||
          error.code === "MALFORMED_RESPONSE"
        );
        const mapped = error.kind === "validation"
          ? "validation"
          : error.kind === "unconfigured"
            ? "unavailable"
            : mapHttpFailure(error.status, error.code);
        return failure(isUncertainMutation ? "uncertain-mutation" : mapped, {
          status: error.status,
          ...(error.code ? { code: error.code } : {}),
          correlationKey,
          requestGeneration: request.requestGeneration,
          ...(mutation ? {
            mutationOutcome: isUncertainMutation
              ? "uncertain"
              : error.kind === "unconfigured" || error.code === "REQUEST_SERIALIZATION_FAILED"
                ? "not-dispatched"
                : "rejected",
          } : {}),
        });
      }

      try {
        return {
          ok: true,
          data: request.validateResponse(result.data),
          status: result.status,
          identityId,
          organizationId,
          ...(organization ? { organization } : {}),
          ...(workspace ? { workspace } : {}),
          correlationKey,
          requestGeneration: request.requestGeneration,
        } as CustomerApiResult<T>;
      } catch {
        return failure(mutation ? "uncertain-mutation" : "contract-error", {
          status: result.status,
          correlationKey,
          requestGeneration: request.requestGeneration,
          ...(mutation ? { mutationOutcome: "uncertain" } : {}),
        });
      }
    };

    const transport = {
      method,
      ...(request.body !== undefined ? { body: request.body } : {}),
      ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
      organizationId,
      resolveAuth: async () => auth,
      ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    };
    const projectWorkspace = !mutation && !request.deadlineCsvSignal && request.workspace !== false;
    const dispatch = () => {
      if (callerSignal?.aborted) {
        return Promise.resolve({ ok: false as const, error: new GymtrackApiError("unavailable", "cancelled", { status: 0, code: REQUEST_CANCELLED_CODE }) });
      }
      return request.deadlineCsvSignal
        ? tryRequestGymtrackDeadlineCsv(request.path, transport, request.deadlineCsvSignal)
        : tryRequestGymtrackApi<unknown>(request.path, {
          ...transport,
          signal: callerSignal,
          ...(projectWorkspace ? { workspaceProjection: true } : {}),
        });
    };

    if (authoritative && !projectWorkspace && !request.deadlineCsvSignal && !request.authorizeOrganization) {
      return complete(undefined, await dispatch());
    }
    if (mutation || request.deadlineCsvSignal) {
      const verified = await getVerifiedContext();
      if (callerSignal?.aborted) return preDispatchFailure("unavailable", REQUEST_CANCELLED_CODE);
      const access = resolveOrganization(verified);
      if (!access.ok) return access.result;
      return complete(access.organization, await dispatch());
    }

    if (!projectWorkspace) {
      const [verified, result] = await Promise.all([getVerifiedContext(), dispatch()]);
      const access = resolveOrganization(verified);
      if (!access.ok) return access.result;
      return complete(access.organization, result);
    }

    const result = await dispatch();
    if (!result.ok && (result.error.code === REQUEST_CANCELLED_CODE || callerSignal?.aborted)) {
      return failure("unavailable", {
        status: result.error.status,
        code: REQUEST_CANCELLED_CODE,
        correlationKey,
        requestGeneration: request.requestGeneration,
      });
    }
    if (result.ok && result.workspaceProjection) {
      const envelope = result.data !== null && typeof result.data === "object" && !Array.isArray(result.data)
        ? result.data as { data?: unknown; workspace?: unknown }
        : null;
      const workspace = envelope && "data" in envelope
        ? normalizeSelectedWorkspace(envelope.workspace, { id: identityId, email: auth.user.email }, organizationId)
        : null;
      if (!envelope || !workspace) {
        return failure("contract-error", { status: result.status, correlationKey, requestGeneration: request.requestGeneration });
      }
      const access = resolveOrganization({ ok: true, auth, context: {
        user: workspace.user, organizations: [workspace.organization], platformAdmin: workspace.platformAdmin,
      } }, workspace);
      if (!access.ok) return access.result;
      return complete(access.organization, { ...result, data: envelope.data }, workspace);
    }
    if (!result.ok) return complete(undefined, result);
    const access = resolveOrganization(await getVerifiedContext());
    if (!access.ok) return access.result;
    return complete(access.organization, result);
  }
  return Object.assign(<T>(request: CustomerApiRequest<T>) => requestCustomerApiWithVerifiedContext(request), {
    mutate<T>(request: CustomerApiMutationRequest<T>): Promise<CustomerApiMutationResult<T>> {
      return requestCustomerApiWithVerifiedContext(request, true);
    },
    lookup<T>(request: CustomerApiLookupRequest<T>): Promise<CustomerApiMutationResult<T>> {
      if (request.idempotencyKey !== undefined && request.path !== "/members/register-and-collect/receipt")
        return Promise.resolve(failure("validation"));
      return requestCustomerApiWithVerifiedContext({ ...request, method: "GET", workspace: false }, true);
    },
    async getContext(): Promise<MeContextResult> {
      const verified = await getVerifiedContext();
      return verified.ok ? { ok: true, context: verified.context } : verified;
    },
  });
}

/** Validate fresh staff context before dispatch, then use that exact auth snapshot. */
export async function requestCustomerApi<T>(
  request: CustomerApiRequest<T>,
  deps: CustomerApiDependencies = {},
): Promise<CustomerApiResult<T>> {
  return createCustomerApiRequester(deps)(request);
}

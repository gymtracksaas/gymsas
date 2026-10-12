/** Server-side customer API adapter. Feature modules provide response validators. */

import {
  tryRequestGymtrackApi,
  type GymtrackApiAuth,
  type GymtrackApiFetcher,
} from "./server-api.ts";
import {
  getMeContextForAuth,
  type MeContextOrganization,
  type MeContextRequestAuth,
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

export type CustomerApiResult<T> =
  | {
      ok: true;
      data: T;
      status: number;
      identityId: string;
      organizationId: string;
      /** Fresh, verified context for the selected organization; presentation only. */
      organization: MeContextOrganization;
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
    };

export interface CustomerApiRequest<T = unknown> {
  path: string;
  organizationId: string | string[] | undefined;
  method?: "GET" | "POST" | "PATCH";
  body?: unknown;
  validateResponse: ResponseValidator<T>;
  /** Optional feature rule checked against fresh context before any dispatch. */
  authorizeOrganization?: (organization: MeContextOrganization) => boolean;
  requestGeneration?: string | number;
}
export interface CustomerApiDependencies {
  /** Test seam; production resolves the request-scoped verified session. */
  resolveAuth?: () => Promise<GymtrackApiAuth>;
  fetcher?: GymtrackApiFetcher;
}

function failure(
  reason: CustomerFailure,
  options: { status?: number; code?: string; correlationKey?: string; requestGeneration?: string | number } = {},
): CustomerApiResult<never> {
  return { ok: false, failure: reason, ...options };
}

function isCustomerPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("#")) {
    return false;
  }
  const queryStart = path.indexOf("?");
  const rawPath = queryStart < 0 ? path : path.slice(0, queryStart);
  if (!/^\/(?:members|membership-plans|memberships)(?:\/[A-Za-z0-9_-]+)*$/.test(rawPath)) {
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

/** Validate fresh staff context before dispatch, then use that exact auth snapshot. */
export async function requestCustomerApi<T>(
  request: CustomerApiRequest<T>,
  deps: CustomerApiDependencies = {},
): Promise<CustomerApiResult<T>> {
  const method = request.method ?? "GET";
  const mutation = method === "POST" || method === "PATCH";
  const selection = request.organizationId;
  if (!isCustomerPath(request.path)) {
    return failure("validation", { requestGeneration: request.requestGeneration });
  }
  if (typeof selection !== "string" || !UUID_PATTERN.test(selection)) {
    return failure("validation", { requestGeneration: request.requestGeneration });
  }

  let auth: GymtrackApiAuth;
  try {
    auth = await (deps.resolveAuth ?? defaultResolveAuth)();
  } catch {
    return failure("unavailable", { requestGeneration: request.requestGeneration });
  }
  const authForContext: MeContextRequestAuth = {
    user: auth.user,
    accessToken: auth.accessToken,
    ...(auth.failure ? { failure: auth.failure } : {}),
  };
  const context = await getMeContextForAuth(authForContext, deps.fetcher);
  if (!context.ok) return failure(context.reason, { requestGeneration: request.requestGeneration });
  if (!auth.user) return failure("unauthenticated", { requestGeneration: request.requestGeneration });

  const organizationId = selection.toLowerCase();
  const organization = context.context.organizations.find(
    (candidate) => candidate.id.toLowerCase() === organizationId,
  );
  if (!organization) {
    return failure("forbidden", { requestGeneration: request.requestGeneration });
  }
  if (request.authorizeOrganization) {
    try {
      if (!request.authorizeOrganization(organization)) {
        return failure("forbidden", { requestGeneration: request.requestGeneration });
      }
    } catch {
      return failure("unavailable", { requestGeneration: request.requestGeneration });
    }
  }
  const correlationKey = `${auth.user.id.toLowerCase()}:${organizationId}`;
  const result = await tryRequestGymtrackApi<unknown>(request.path, {
    method,
    ...(request.body !== undefined ? { body: request.body } : {}),
    organizationId,
    resolveAuth: async () => auth,
    ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
  });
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
    });
  }

  try {
    return {
      ok: true,
      data: request.validateResponse(result.data),
      status: result.status,
      identityId: auth.user.id,
      organizationId,
      organization,
      correlationKey,
      requestGeneration: request.requestGeneration,
    };
  } catch {
    return failure(mutation ? "uncertain-mutation" : "contract-error", {
      status: result.status,
      correlationKey,
      requestGeneration: request.requestGeneration,
    });
  }
}

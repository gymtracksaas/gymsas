import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * The trusted Auth administration adapter (GYM-78).
 *
 * It is a provider capability, never business authorization: it may create a
 * principal and it may read one back, but it never justifies a database write
 * and it never appears in SQL.
 *
 * The transport is the repository's established one: a raw `fetch` against
 * `{SUPABASE_URL}/auth/v1/admin/...` with the server-only secret key, exactly
 * like `CurrentAuthAccountService` reads the caller's own account. The API
 * gains no Supabase dependency.
 *
 * The secret is read once through `ConfigService`, is never exposed on a
 * controller, is never logged and never reaches the browser or the audit
 * trail. When it is missing the adapter is simply not configured, and the
 * caller answers 503 without touching the operation.
 */
export type AuthAdminPrincipal = {
  readonly id: string;
  readonly email: string;
};

/**
 * The outcome of one create attempt.
 *
 * The three outcomes are the whole point of the type: only `created` proves
 * that a principal exists, `email_exists` proves that the provider REFUSED the
 * request (a known outcome), and `unknown` means the provider may or may not
 * have acted. The caller must never treat `unknown` as a failure that can be
 * retried by creating again.
 */
export type AuthAdminCreateOutcome =
  | { readonly kind: 'created'; readonly principal: AuthAdminPrincipal }
  | { readonly kind: 'email_exists' }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'unknown' };

/**
 * The outcome of one recovery read.
 *
 * `found` proves that the reserved principal id exists. `absent` proves that it
 * does not exist RIGHT NOW, which is not the same as "was never created" while
 * the provider outcome is unknown. `unknown` means the provider could not be
 * read at all.
 */
export type AuthAdminLookupOutcome =
  | {
      readonly kind: 'found';
      readonly principal: AuthAdminPrincipal;
      /**
       * The operation id the provider stored in the principal's server
       * metadata. It is the second, independent half of the correlation:
       * only the operation that reserved the id can have written it.
       */
      readonly operationId: string | null;
    }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unknown' };

/** The correlation the adapter writes into the principal's server metadata. */
export const AUTH_ADMIN_OPERATION_METADATA_KEY = 'gymtrack_provisioning_operation_id';

const REQUEST_TIMEOUT_MS = 10_000;

@Injectable()
export class AuthAdminService {
  constructor(private readonly config: ConfigService) {}

  /**
   * Whether the adapter can talk to the provider at all.
   *
   * The check is configuration-only: a missing secret or a missing URL means
   * no call will be made, so the operation must not be advanced.
   */
  isConfigured(): boolean {
    return Boolean(this.secret() && this.baseUrl());
  }

  /**
   * Create one principal for an approved application.
   *
   * The principal id is the one this operation reserved before the call, and
   * the operation id is written into the principal's server metadata in the
   * same provider transaction. Both are the server-owned correlation that lets
   * a later recovery prove that THIS operation created the principal, instead
   * of guessing from an address.
   *
   * The email is NOT confirmed: the address came from a public form, so the
   * mailbox is not proven. The credential flow (GYM-79) owns the confirmation
   * and the first password.
   */
  async createPrincipal(input: {
    readonly principalId: string;
    readonly email: string;
    readonly operationId: string;
  }): Promise<AuthAdminCreateOutcome> {
    const endpoint = this.adminEndpoint(`/users`);
    if (!endpoint) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: this.adminHeaders(),
        body: JSON.stringify({
          id: input.principalId,
          email: input.email,
          app_metadata: { [AUTH_ADMIN_OPERATION_METADATA_KEY]: input.operationId },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // The request may or may not have reached the provider.
      return { kind: 'unknown' };
    }

    if (response.status === 422) {
      const body = await this.readJson(response);
      // GoTrue answers a duplicate address with 422 and the `email_exists`
      // error code. The answer is known: the request was refused.
      if (this.isEmailExists(body)) return { kind: 'email_exists' };
      return { kind: 'unknown' };
    }

    if (response.status >= 400) {
      const body = await this.readJson(response);
      if (this.isEmailExists(body)) return { kind: 'email_exists' };
      if (response.status >= 500) return { kind: 'unknown' };
      // A 4xx answer means the provider refused the request and created
      // nothing. The outcome is known, so the attempt failed at a known stage.
      return { kind: 'rejected' };
    }

    const body = await this.readJson(response);
    if (!body) return { kind: 'unknown' };
    const record = body as Record<string, unknown>;
    const id = record['id'];
    if (typeof id !== 'string' || id.length === 0) return { kind: 'unknown' };
    if (id !== input.principalId) {
      // The provider ignored the reserved id, so the correlation this design
      // relies on is not in place. Fail closed: the outcome is unknown and the
      // principal must not be adopted.
      return { kind: 'unknown' };
    }
    const email = typeof record['email'] === 'string' ? record['email'] : input.email;
    return { kind: 'created', principal: { id, email } };
  }

  /**
   * Read one principal back by its reserved id.
   *
   * This is the only recovery that may authorise adopting a principal: the id
   * was reserved by this operation before the external call, and only this
   * operation can create a principal with it. An address match is never a
   * recovery.
   */
  async findPrincipalById(principalId: string): Promise<AuthAdminLookupOutcome> {
    const endpoint = this.adminEndpoint(`/users/${encodeURIComponent(principalId)}`);
    if (!endpoint) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'GET',
        headers: this.adminHeaders(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }

    if (response.status === 404) return { kind: 'absent' };
    if (!response.ok) return { kind: 'unknown' };

    const body = await this.readJson(response);
    if (!body) return { kind: 'unknown' };
    const record = body as Record<string, unknown>;
    const id = record['id'];
    if (typeof id !== 'string' || id !== principalId) return { kind: 'unknown' };
    const email = typeof record['email'] === 'string' ? record['email'] : '';
    const metadata = record['app_metadata'];
    const operationId =
      metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)[AUTH_ADMIN_OPERATION_METADATA_KEY]
        : undefined;
    return {
      kind: 'found',
      principal: { id, email },
      operationId: typeof operationId === 'string' ? operationId : null,
    };
  }

  private baseUrl(): string | undefined {
    const url = this.config.get<string>('SUPABASE_URL');
    return url && url.length > 0 ? url : undefined;
  }

  private secret(): string | undefined {
    const secret = this.config.get<string>('SUPABASE_SECRET_KEY');
    return secret && secret.length > 0 ? secret : undefined;
  }

  private adminEndpoint(path: string): URL | undefined {
    const base = this.baseUrl();
    const secret = this.secret();
    if (!base || !secret) return undefined;
    return new URL(`/auth/v1/admin${path}`, base);
  }

  private adminHeaders(): Record<string, string> {
    const secret = this.secret() ?? '';
    return {
      apikey: secret,
      authorization: `Bearer ${secret}`,
      accept: 'application/json',
      'content-type': 'application/json',
    };
  }

  private async readJson(response: Response): Promise<Record<string, unknown> | null> {
    try {
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
      return body as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  /**
   * Whether the provider refused the request because the address is taken.
   *
   * The error code is the contract; the message is only a fallback for a
   * provider build that does not send one.
   */
  private isEmailExists(body: Record<string, unknown> | null): boolean {
    if (!body) return false;
    const code = body['error_code'];
    if (code === 'email_exists' || code === 'user_already_exists') return true;
    const message = body['msg'] ?? body['message'];
    if (typeof message !== 'string') return false;
    return /already (been )?registered/i.test(message);
  }
}

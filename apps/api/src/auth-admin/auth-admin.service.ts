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

/**
 * The outcome of one password update.
 *
 * Only `updated` proves that the provider accepted the new password. `rejected`
 * proves it refused (the old password still stands), and `unknown` means the
 * provider may or may not have acted. A caller must never clear the
 * application gate on `unknown`.
 */
export type AuthAdminPasswordOutcome =
  | { readonly kind: 'updated' }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'unknown' };

export type AuthAdminCredentialGenerationOutcome =
  | {
      readonly kind: 'found';
      readonly generation: number;
      readonly operationId: string | null;
      readonly mutationId: string | null;
    }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unknown' };

/** The outcome of the required global refresh-session revocation step. */
export type AuthAdminSignOutOutcome =
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'unknown' };

export type AuthAdminRecoveryLinkOutcome =
  | {
      readonly kind: 'issued';
      readonly userId: string;
      readonly tokenHash: string;
      readonly disabled: boolean;
    }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unknown' };

export type AuthAdminRecoveryVerification =
  | { readonly kind: 'verified'; readonly userId: string; readonly accessToken: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unknown' };

export type AuthAdminRecoveryPasswordOutcome =
  | { readonly kind: 'updated' }
  | { readonly kind: 'same_password' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unknown' };

const REFUSED_LINK_STATUSES = new Set([400, 403, 404, 422]);

/** The correlation the adapter writes into the principal's server metadata. */
const AUTH_ADMIN_OPERATION_METADATA_KEY = 'gymtrack_provisioning_operation_id';
const AUTH_ADMIN_CREDENTIAL_GENERATION_METADATA_KEY = 'gymtrack_credential_generation';
const AUTH_ADMIN_CREDENTIAL_MUTATION_METADATA_KEY = 'gymtrack_credential_mutation_id';

const REQUEST_TIMEOUT_MS = 10_000;

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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

    const record = await this.readJson(response);
    if (!record) return { kind: 'unknown' };
    const id = record['id'];
    if (typeof id !== 'string' || id.length === 0) return { kind: 'unknown' };
    const email = typeof record['email'] === 'string' ? record['email'] : '';
    const metadata = record['app_metadata'];
    const recordedOperationId =
      isJsonRecord(metadata)
        ? metadata[AUTH_ADMIN_OPERATION_METADATA_KEY]
        : undefined;
    if (
      id !== input.principalId ||
      email.toLowerCase() !== input.email.toLowerCase() ||
      recordedOperationId !== input.operationId
    ) {
      // The provider did not return the full reserved id, address and operation
      // correlation. Fail closed: the outcome is unknown and the principal
      // must not be adopted.
      return { kind: 'unknown' };
    }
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

    const record = await this.readJson(response);
    if (!record) return { kind: 'unknown' };
    const id = record['id'];
    if (typeof id !== 'string' || id !== principalId) return { kind: 'unknown' };
    const email = typeof record['email'] === 'string' ? record['email'] : '';
    const metadata = record['app_metadata'];
    const operationId =
      isJsonRecord(metadata)
        ? metadata[AUTH_ADMIN_OPERATION_METADATA_KEY]
        : undefined;
    return {
      kind: 'found',
      principal: { id, email },
      operationId: typeof operationId === 'string' ? operationId : null,
    };
  }

  /**
   * Set a password on an existing principal (GYM-79).
   *
   * The address is marked confirmed in the same provider call: approval of the
   * submitted application is the verification, and Supabase refuses sign-in for
   * an unconfirmed address. The password exists only in the request body; it is
   * never logged, returned or persisted here.
   *
   * `PUT /auth/v1/admin/users/{id}` with `{ password, email_confirm: true }` is
   * the installed SDK's `admin.updateUserById` call. Supabase Auth's Admin
   * handler calls UpdatePassword(tx, nil): global session deletion commits in
   * the same transaction. Unlike the public updateUser path, no session survives.
   * See docs/credential-password-recovery.md for the pinned provider contract.
   */
  async setPassword(
    principalId: string,
    password: string,
  ): Promise<AuthAdminPasswordOutcome> {
    const endpoint = this.adminEndpoint(`/users/${encodeURIComponent(principalId)}`);
    if (!endpoint) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'PUT',
        headers: this.adminHeaders(),
        body: JSON.stringify({ password, email_confirm: true }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // The request may or may not have reached the provider.
      return { kind: 'unknown' };
    }

    if (response.status >= 500) {
      return { kind: 'unknown' };
    }
    if (!response.ok) {
      // A known refusal: the provider accepted no change.
      return { kind: 'rejected' };
    }

    const body = await this.readJson(response);
    if (!body) {
      // A success status with an unreadable body still means the provider
      // accepted the write; there is no stronger observation available.
      return { kind: 'updated' };
    }
    const id = body['id'];
    if (typeof id === 'string' && id !== principalId) {
      return { kind: 'unknown' };
    }
    return { kind: 'updated' };
  }

  /** Set an onboarding password and atomically mark its provider generation. */
  async setInitialCredential(
    principalId: string,
    password: string,
    generation: number,
    operationId: string,
    mutationId: string,
  ): Promise<AuthAdminPasswordOutcome> {
    const endpoint = this.adminEndpoint(`/users/${encodeURIComponent(principalId)}`);
    if (!endpoint || !Number.isSafeInteger(generation) || generation < 1) {
      return { kind: 'unknown' };
    }

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'PUT',
        headers: this.adminHeaders(),
        body: JSON.stringify({
          password,
          email_confirm: true,
          app_metadata: {
            [AUTH_ADMIN_OPERATION_METADATA_KEY]: operationId,
            [AUTH_ADMIN_CREDENTIAL_GENERATION_METADATA_KEY]: generation,
            [AUTH_ADMIN_CREDENTIAL_MUTATION_METADATA_KEY]: mutationId,
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }
    if (response.status >= 500) return { kind: 'unknown' };
    if (!response.ok) return { kind: 'rejected' };

    const body = await this.readJson(response);
    const metadata = body?.app_metadata;
    const receipt = isJsonRecord(metadata) ? metadata : undefined;
    const recorded = receipt?.[AUTH_ADMIN_CREDENTIAL_GENERATION_METADATA_KEY];
    const operation = receipt?.[AUTH_ADMIN_OPERATION_METADATA_KEY];
    const mutation = receipt?.[AUTH_ADMIN_CREDENTIAL_MUTATION_METADATA_KEY];
    return body?.['id'] === principalId && recorded === generation && operation === operationId && mutation === mutationId
      ? { kind: 'updated' }
      : { kind: 'unknown' };
  }

  /** Read the committed initial-credential generation for safe crash recovery. */
  async findCredentialGeneration(
    principalId: string,
  ): Promise<AuthAdminCredentialGenerationOutcome> {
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
    if (body?.['id'] !== principalId) return { kind: 'unknown' };
    const metadata = body.app_metadata;
    if (!isJsonRecord(metadata)) return { kind: 'absent' };
    const generation = metadata[AUTH_ADMIN_CREDENTIAL_GENERATION_METADATA_KEY];
    if (generation === undefined) return { kind: 'absent' };
    const operationId = metadata[AUTH_ADMIN_OPERATION_METADATA_KEY];
    const mutationId = metadata[AUTH_ADMIN_CREDENTIAL_MUTATION_METADATA_KEY];
    return typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0
      ? {
          kind: 'found',
          generation,
          operationId: typeof operationId === 'string' ? operationId : null,
          mutationId: typeof mutationId === 'string' ? mutationId : null,
        }
      : { kind: 'unknown' };
  }

  /**
   * Revoke every session of one principal (GYM-79).
   *
   * The installed SDK's admin sign-out takes the caller's own access token and
   * a scope, not a user id: `POST /auth/v1/logout?scope=global` with the user's
   * bearer token. This standalone operation remains strict about failure.
   * Initial password updates already revoke sessions in the Admin transaction;
   * onboarding must not log out the session that transaction just removed.
   */
  async signOutGlobal(accessToken: string): Promise<AuthAdminSignOutOutcome> {
    return this.signOut(accessToken, 'global');
  }

  async signOutLocal(accessToken: string): Promise<AuthAdminSignOutOutcome> {
    return this.signOut(accessToken, 'local');
  }

  async generateRecoveryLink(email: string): Promise<AuthAdminRecoveryLinkOutcome> {
    const endpoint = this.adminEndpoint('/generate_link');
    if (!endpoint) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: this.adminHeaders(),
        body: JSON.stringify({ type: 'recovery', email }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }

    const body = await this.readJson(response);
    if (response.status === 404 && body?.['error_code'] === 'user_not_found') {
      return { kind: 'absent' };
    }
    if (!response.ok || !body) return { kind: 'unknown' };
    const userId = body['id'];
    const tokenHash = body['hashed_token'];
    if (typeof userId !== 'string' || typeof tokenHash !== 'string' || !userId || !tokenHash) {
      return { kind: 'unknown' };
    }
    const bannedUntil = body['banned_until'];
    const disabled =
      (typeof bannedUntil === 'string' && !(Date.parse(bannedUntil) <= Date.now())) ||
      typeof body['deleted_at'] === 'string';
    return { kind: 'issued', userId, tokenHash, disabled };
  }

  async verifyRecoveryToken(tokenHash: string): Promise<AuthAdminRecoveryVerification> {
    const base = this.baseUrl();
    if (!base || !this.secret()) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(new URL('/auth/v1/verify', base), {
        method: 'POST',
        headers: this.adminHeaders(),
        body: JSON.stringify({ type: 'recovery', token_hash: tokenHash }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }

    if (REFUSED_LINK_STATUSES.has(response.status)) return { kind: 'invalid' };
    if (!response.ok) return { kind: 'unknown' };
    const body = await this.readJson(response);
    const accessToken = body?.['access_token'];
    const user = body?.['user'];
    const userId = isJsonRecord(user) ? user['id'] : undefined;
    return typeof accessToken === 'string' && accessToken && typeof userId === 'string' && userId
      ? { kind: 'verified', userId, accessToken }
      : { kind: 'unknown' };
  }

  async updateRecoveryPassword(
    accessToken: string,
    password: string,
  ): Promise<AuthAdminRecoveryPasswordOutcome> {
    const base = this.baseUrl();
    const secret = this.secret();
    if (!base || !secret) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(new URL('/auth/v1/user', base), {
        method: 'PUT',
        headers: this.userHeaders(secret, accessToken),
        body: JSON.stringify({ password }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }

    if (response.ok) return { kind: 'updated' };
    if (response.status >= 500) return { kind: 'unknown' };
    const body = await this.readJson(response);
    return body?.['error_code'] === 'same_password'
      ? { kind: 'same_password' }
      : { kind: 'refused' };
  }

  private async signOut(
    accessToken: string,
    scope: 'global' | 'local',
  ): Promise<AuthAdminSignOutOutcome> {
    const base = this.baseUrl();
    const secret = this.secret();
    if (!base || !secret) return { kind: 'unknown' };

    let response: Response;
    try {
      response = await fetch(new URL(`/auth/v1/logout?scope=${scope}`, base), {
        method: 'POST',
        headers: this.userHeaders(secret, accessToken),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }

    if (response.status >= 500) return { kind: 'unknown' };
    return response.ok ? { kind: 'signed_out' } : { kind: 'rejected' };
  }

  private baseUrl(): string | undefined {    const url = this.config.get<string>('SUPABASE_URL');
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

  /**
   * The admin request headers for the configured key format.
   *
   * Modern `sb_secret_` keys are API keys, not JWTs: the secret belongs in
   * `apikey` only, because a Bearer copy is rejected as an invalid JWT before
   * the request reaches the admin route. Legacy `service_role` keys are JWTs
   * and keep the Bearer copy the installed provider expects.
   */
  private adminHeaders(): Record<string, string> {
    const secret = this.secret() ?? '';
    const headers: Record<string, string> = {
      apikey: secret,
      accept: 'application/json',
      'content-type': 'application/json',
    };
    if (!this.isModernSecretKey(secret)) {
      headers.authorization = `Bearer ${secret}`;
    }
    return headers;
  }

  private userHeaders(secret: string, accessToken: string): Record<string, string> {
    return {
      apikey: secret,
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
      'content-type': 'application/json',
    };
  }

  private isModernSecretKey(secret: string): boolean {
    return secret.startsWith('sb_secret_');
  }

  private async readJson(response: Response): Promise<Record<string, unknown> | null> {
    try {
      const body: unknown = await response.json();
      return isJsonRecord(body) ? body : null;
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

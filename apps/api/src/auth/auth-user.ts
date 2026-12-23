export type AuthenticatedUser = {
  id: string;
  email?: string;
  sessionId?: string;
  /**
   * The JWT `iat` in whole seconds. Used by the credential gate to refuse a
   * token issued at or before a completed password change. It is an issue
   * time, never an authorization claim.
   */
  issuedAt?: number;
  /** Provider-signed credential generation used to reject superseded credentials. */
  credentialGeneration?: number;
  withoutPasswordSignIn?: true;
};

export type AuthUser = AuthenticatedUser;

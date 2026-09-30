export type AuthenticatedUser = {
  id: string;
  email?: string;
  sessionId?: string;
};

export type AuthUser = AuthenticatedUser;

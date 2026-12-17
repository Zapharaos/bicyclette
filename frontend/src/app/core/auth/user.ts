export interface Identity {
  provider: string;
  linkedAt: string;
}

export interface User {
  id: string;
  displayName: string;
  avatarUrl: string;
  email: string | null;
  createdAt: string;
  identities: Identity[];
}

/** Which sign-in providers this Bicyclette offers (GET /api/v1/auth/config). */
export interface AuthConfig {
  signIn: { id: string; name: string }[];
  linkable: string[];
}

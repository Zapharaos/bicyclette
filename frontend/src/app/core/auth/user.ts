export interface Identity {
  provider: string;
  linkedAt: string;
}

export interface User {
  id: string;
  displayName: string;
  avatarUrl: string;
  email: string | null;
  username: string | null;
  hasPassword: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  identities: Identity[];
  /** What the rider's roles allow; "*" allows everything. */
  permissions: string[];
}

/** Whether the permissions allow permission ("*" allows everything). */
export function can(permissions: readonly string[] | undefined, permission: string): boolean {
  return !!permissions && (permissions.includes('*') || permissions.includes(permission));
}

/** Which sign-in providers this Bicyclette offers (GET /api/v1/auth/config). */
export interface AuthConfig {
  signIn: { id: string; name: string }[];
  linkable: string[];
  /** The username and password form is offered. */
  password: boolean;
}

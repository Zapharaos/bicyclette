export interface Rider {
  id: string;
  displayName: string;
  email: string | null;
  createdAt: string;
  providers: string[];
  roles: string[];
}

export interface Role {
  id: string;
  name: string;
  permissions: string[];
}

export interface Permission {
  id: string;
  value: string;
  description: string;
}

export interface Switches {
  registration: boolean;
  stravaSignIn: boolean;
  stravaSignUp: boolean;
}

export interface AdminSwitches extends Switches {
  /** Switches the server configuration keeps off. */
  locked: Switches;
  stravaAvailable: boolean;
}

export const SUPERADMIN = 'superadmin';

/** Server error text → sentence for the rider. */
export function explain(error: unknown): string {
  const code = (error as { error?: unknown })?.error;
  const messages: Record<string, string> = {
    'last-superadmin': 'Someone must stay superadmin. Make another rider superadmin first.',
    'role-name-taken': 'A role with this name already exists.',
    'role-name-invalid': 'Give the role a name (not "superadmin").',
    'locked-by-config': 'The server configuration keeps this off. Change it there first.',
  };
  return (typeof code === 'string' && messages[code.trim()]) || 'That did not work. Try again in a moment.';
}

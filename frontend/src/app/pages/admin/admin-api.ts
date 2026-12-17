export type {
  AdminRider as Rider,
  AdminRole as Role,
  AdminPermission as Permission,
  AuthSwitches as Switches,
  AuthAdminSwitches as AdminSwitches,
} from '@core/api';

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

/** Whether the permissions allow permission ("*" allows everything). */
export function can(permissions: readonly string[] | undefined, permission: string): boolean {
  return !!permissions && (permissions.includes('*') || permissions.includes(permission));
}

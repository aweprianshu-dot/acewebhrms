export interface ActiveRoleRecord {
  role?: unknown;
  status?: unknown;
}

/** Fail closed when a role document is missing, inactive, or outside the allowed role set. */
export function hasAllowedActiveRole(
  role: ActiveRoleRecord | null | undefined,
  allowedRoles: readonly string[],
  isBootstrapOwner = false,
): boolean {
  return isBootstrapOwner || Boolean(
    role && role.status === 'active' && allowedRoles.includes(String(role.role)),
  );
}

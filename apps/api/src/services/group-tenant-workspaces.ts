export function groupTenantWorkspaces<T>(workspaces: readonly T[], capacity: number): T[][] {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new Error("Workspace group capacity must be a positive safe integer.");
  }
  const groups: T[][] = [];
  for (let index = 0; index < workspaces.length; index += capacity) {
    groups.push(workspaces.slice(index, index + capacity));
  }
  return groups;
}

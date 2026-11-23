export type ReadinessRequirement = 'site_required' | 'active_owner_required';

export function organizationReadiness(
  siteCount: number,
  activeOwnerCount: number,
) {
  const missing: ReadinessRequirement[] = [];
  if (siteCount < 1) missing.push('site_required');
  if (activeOwnerCount !== 1) missing.push('active_owner_required');
  return {
    siteCount,
    activeOwnerCount,
    ready: missing.length === 0,
    missing,
  };
}

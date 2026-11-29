import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { implementedActions } from './implemented-actions.js';
import { isPermissionKey, type PermissionKey } from './permission-catalog.js';

/** Environment variable naming the custom-role actions activated in a deployment. */
export const RBAC_CUSTOM_ROLE_ACTIONS_ENV = 'RBAC_CUSTOM_ROLE_ACTIONS';

/**
 * Rollout state for custom-role enforcement.
 *
 * Custom roles are denied unless the exact action is explicitly activated here.
 * The default is the empty set, so a deployment that never sets
 * `RBAC_CUSTOM_ROLE_ACTIONS` keeps every custom principal fail-closed even if a
 * custom membership somehow exists. This is the switch the GYM-81 canary is
 * isolated behind: only `members.read` is exercised, and only in tests until a
 * later ticket activates it in an environment.
 *
 * An unknown or unparsable key is ignored rather than enabled — a typo must
 * never widen access. Unknown keys never throw, so a misconfigured optional
 * flag cannot stop the API from booting.
 */
export class RbacRolloutState {
  readonly enabledActions: ReadonlySet<PermissionKey>;

  constructor(enabledActions: Iterable<PermissionKey> = []) {
    this.enabledActions = new Set(enabledActions);
  }

  static disabled(): RbacRolloutState {
    return new RbacRolloutState();
  }

  /** True when at least one custom-role action is activated in this deployment. */
  get customRolesEnabled(): boolean {
    return this.enabledActions.size > 0;
  }

  isActionEnabled(key: PermissionKey): boolean {
    return this.enabledActions.has(key);
  }

  /** Stable, sorted view for diagnostics and tests. */
  enabled(): PermissionKey[] {
    return [...this.enabledActions].sort((a, b) => a.localeCompare(b));
  }
}

/** Parse a comma-separated permission list; unknown keys are dropped, not enabled. */
export function rbacRolloutFromList(value: string | undefined): RbacRolloutState {
  const configured = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (configured.includes('*')) {
    return new RbacRolloutState(implementedActions);
  }
  return new RbacRolloutState(configured.filter(isPermissionKey));
}

export const rbacRolloutProvider: Provider = {
  provide: RbacRolloutState,
  inject: [ConfigService],
  useFactory: (config: ConfigService): RbacRolloutState =>
    rbacRolloutFromList(config.get<string>(RBAC_CUSTOM_ROLE_ACTIONS_ENV)),
};

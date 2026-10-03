import type { CreateOrganizationOutcomeKind } from "../_actions/create-organization-outcome.ts";
import {
  EMPTY_CREATE_ORGANIZATION_VALUES,
  type CreateOrganizationFieldError,
  type CreateOrganizationValues,
} from "./create-organization-fields.ts";

/**
 * State returned by the create-organization Server Action.
 *
 * It lives outside the `"use server"` module because Next requires that module to
 * export async functions only, and because the Client Component needs the type.
 *
 * `values` is echoed back so a recoverable failure re-renders the form with
 * everything the Admin typed still in place.
 */
export interface CreateOrganizationActionState {
  /** Safe, Admin-facing message, or `null` on the first render. */
  readonly message: string | null;
  readonly outcome: CreateOrganizationOutcomeKind | null;
  readonly values: CreateOrganizationValues;
  readonly fieldErrors: readonly CreateOrganizationFieldError[];
}

export const initialCreateOrganizationState: CreateOrganizationActionState = {
  message: null,
  outcome: null,
  values: EMPTY_CREATE_ORGANIZATION_VALUES,
  fieldErrors: [],
};

export interface CreateOrganizationSubmitPresentation {
  /** `true` while the action is in flight, which is what blocks a double submit. */
  readonly disabled: boolean;
  readonly label: string;
}

/**
 * Submit button state. Derived here rather than inline in the component so the
 * "disabled while submitting" rule is asserted by a test instead of by reading
 * JSX.
 */
export function describeCreateOrganizationSubmit(
  pending: boolean,
): CreateOrganizationSubmitPresentation {
  return {
    disabled: pending,
    label: pending ? "Creating…" : "Create organization",
  };
}

/** Copy for each outcome. `invalid` with field errors needs no second message. */
export function describeCreateOrganizationPanelTone(
  outcome: CreateOrganizationOutcomeKind | null,
): "alert" | "notice" {
  // A taken slug and an outage are both worth a notice panel; a rejected value
  // is an error.
  return outcome === "invalid" || outcome === "failed" ? "alert" : "notice";
}
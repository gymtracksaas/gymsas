import { asRecord } from "../../../lib/record.ts";

export const setupChecklistSteps = ["gym", "plan", "member", "staff", "offers", "insurance", "fees", "schedule", "payment"] as const;
export type SetupChecklistStep = (typeof setupChecklistSteps)[number];

const optionalSetupChecklistSteps = ["staff", "offers", "insurance", "fees", "schedule"] as const;
type SetupChecklistSkippedStep = (typeof optionalSetupChecklistSteps)[number];

export interface SetupChecklistState {
  steps: Record<SetupChecklistStep, boolean>;
  skippedSteps: SetupChecklistSkippedStep[];
}

export interface SetupChecklistUpdateState {
  visible: boolean;
  skippedSteps: SetupChecklistSkippedStep[];
}

export type SetupChecklistUpdateInput =
  | { action: "hide" | "reopen" }
  | { action: "skip" | "unskip"; step: SetupChecklistSkippedStep };

export type SetupChecklistUpdateResult =
  | { ok: true; state: SetupChecklistUpdateState }
  | { ok: false; message: string };

function parseSkippedSteps(value: unknown): SetupChecklistSkippedStep[] {
  if (!Array.isArray(value)) throw new Error("Invalid setup checklist skipped steps");
  return optionalSetupChecklistSteps.filter((step) => value.includes(step));
}

export function isOptionalSetupStep(step: unknown): step is SetupChecklistSkippedStep {
  return optionalSetupChecklistSteps.some((optional) => optional === step);
}

export function parseSetupChecklist(value: unknown): SetupChecklistState {
  const row = asRecord(value);
  const steps = row ? asRecord(row.steps) : null;
  if (!row || !steps) throw new Error("Invalid setup checklist");
  const parsedSteps = {} as Record<SetupChecklistStep, boolean>;
  for (const step of setupChecklistSteps) {
    const done = (step === "insurance" || step === "fees" || step === "schedule") && steps[step] === undefined ? false : steps[step];
    if (typeof done !== "boolean") throw new Error("Invalid setup checklist step");
    parsedSteps[step] = done;
  }
  return { steps: parsedSteps, skippedSteps: parseSkippedSteps(row.skippedSteps) };
}

export function parseSetupChecklistUpdateState(value: unknown): SetupChecklistUpdateState {
  const row = asRecord(value);
  if (!row || typeof row.visible !== "boolean") throw new Error("Invalid setup checklist state");
  return { visible: row.visible, skippedSteps: parseSkippedSteps(row.skippedSteps) };
}

export function parseSetupChecklistUpdateInput(value: unknown): SetupChecklistUpdateInput | null {
  const record = asRecord(value);
  if (!record) return null;
  if (!Object.keys(record).every((key) => key === "action" || key === "step")) return null;
  const action = record.action;
  if (action === "hide" || action === "reopen") {
    return Object.hasOwn(record, "step") ? null : { action };
  }
  if (action === "skip" || action === "unskip") {
    return isOptionalSetupStep(record.step) ? { action, step: record.step } : null;
  }
  return null;
}

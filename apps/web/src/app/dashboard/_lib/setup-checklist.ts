import { asRecord } from "../../../lib/record.ts";

export const setupChecklistSteps = ["gym", "plan", "member", "staff", "payment"] as const;
export type SetupChecklistStep = (typeof setupChecklistSteps)[number];

const optionalSetupChecklistSteps = ["staff"] as const;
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
  | { action: "skip" | "unskip"; step: "staff" };

export type SetupChecklistUpdateResult =
  | { ok: true; state: SetupChecklistUpdateState }
  | { ok: false; message: string };

function parseSkippedSteps(value: unknown): SetupChecklistSkippedStep[] {
  if (!Array.isArray(value)) throw new Error("Invalid setup checklist skipped steps");
  const seen = new Set<string>();
  const skipped: SetupChecklistSkippedStep[] = [];
  for (const entry of value as unknown[]) {
    if (entry !== "staff" || seen.has(entry)) throw new Error("Invalid setup checklist skipped steps");
    seen.add(entry);
    skipped.push(entry);
  }
  return skipped;
}

export function parseSetupChecklist(value: unknown): SetupChecklistState {
  const row = asRecord(value);
  const steps = row ? asRecord(row.steps) : null;
  if (!row || !steps) throw new Error("Invalid setup checklist");
  const parsedSteps = {} as Record<SetupChecklistStep, boolean>;
  for (const step of setupChecklistSteps) {
    const done = steps[step];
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
    return record.step === "staff" ? { action, step: "staff" } : null;
  }
  return null;
}

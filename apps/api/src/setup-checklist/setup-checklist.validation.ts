import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';

type SetupChecklistUpdate =
  | { action: 'hide' | 'reopen' }
  | { action: 'skip' | 'unskip'; step: 'staff' };

const ALLOWED_KEYS = new Set(['action', 'step']);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

export function parseSetupChecklistUpdate(body: unknown): SetupChecklistUpdate {
  const record = asRecord(body);
  if (!record) invalidRequest();
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) invalidRequest();
  }
  const action = record.action;
  if (action === 'hide' || action === 'reopen') {
    if (Object.hasOwn(record, 'step')) invalidRequest();
    return { action };
  }
  if (action === 'skip' || action === 'unskip') {
    if (record.step !== 'staff') invalidRequest();
    return { action, step: 'staff' };
  }
  invalidRequest();
}

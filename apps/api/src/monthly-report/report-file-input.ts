import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';

export type ReportFormat = 'pdf' | 'csv';

export function reportFileInput(body: unknown): { month: unknown; siteId: string | null; format: ReportFormat } {
  const input = bodyRecord(body, ['month', 'siteId', 'format']);
  if (input.format !== 'pdf' && input.format !== 'csv') invalidRequest();
  return {
    month: input.month,
    siteId: input.siteId === undefined || input.siteId === null ? null : uuid(input.siteId),
    format: input.format,
  };
}

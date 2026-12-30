import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { boolean, trimmedText } from '../customer-domain/validation/scalars.js';

export type FeeInput = {
  name: string;
  priceMinor: string;
  required: boolean;
  repeatable: boolean;
  active: boolean;
};

export function parseFee(value: unknown): FeeInput {
  const body = bodyRecord(value, ['name', 'priceMinor', 'required', 'repeatable', 'active']);
  if (typeof body.priceMinor !== 'string' || !/^[1-9][0-9]{0,11}$/.test(body.priceMinor)) invalidRequest();
  return {
    name: trimmedText(body.name, 100), priceMinor: body.priceMinor,
    required: boolean(body.required), repeatable: boolean(body.repeatable), active: boolean(body.active),
  };
}

import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { boolean, enumValue } from '../customer-domain/validation/scalars.js';
import { normalizePhone } from '../customer-domain/validation/phone.js';

const GYM_NAME_MIN_LENGTH = 2;
const GYM_NAME_MAX_LENGTH = 150;
const GYM_ADDRESS_MAX_LENGTH = 300;

export type GymDetails = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  logoVersion: string | null;
  insurance?: InsuranceSettings;
};

export type GymDetailsUpdate = {
  name: string;
  phone?: string | null;
  address?: string | null;
};

const ALLOWED_KEYS = new Set(['name', 'phone', 'address']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ADDRESS_CONTROL_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f]/;

function normalizeGymName(value: unknown): string {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) invalidRequest();
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (normalized.length < GYM_NAME_MIN_LENGTH || normalized.length > GYM_NAME_MAX_LENGTH) {
    invalidRequest();
  }
  return normalized;
}

function normalizeGymPhone(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) invalidRequest();
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const normalized = normalizePhone(trimmed);
  if (!normalized || normalized.length > 30) {
    throw new CustomerDomainError('VALIDATION_ERROR');
  }
  return normalized;
}

function normalizeGymAddress(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') invalidRequest();
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  if (normalized === '') return null;
  if (ADDRESS_CONTROL_CHARS.test(normalized) || normalized.length > GYM_ADDRESS_MAX_LENGTH) {
    invalidRequest();
  }
  return normalized;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

export function parseGymDetailsUpdate(body: unknown): GymDetailsUpdate {
  const record = asRecord(body);
  if (!record) invalidRequest();
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) invalidRequest();
  }
  return {
    name: normalizeGymName(record.name),
    ...(Object.hasOwn(record, 'phone') ? { phone: normalizeGymPhone(record.phone) } : {}),
    ...(Object.hasOwn(record, 'address') ? { address: normalizeGymAddress(record.address) } : {}),
  };
}

export type InsuranceSettings = {
  enabled: boolean;
  kind: 'once' | 'yearly' | 'calendar';
  priceMinor: string | null;
  required: boolean;
};

export const defaultInsuranceSettings: InsuranceSettings = { enabled: false, kind: 'once', priceMinor: null, required: false };

export function parseInsuranceSettings(value: unknown): InsuranceSettings {
  const body = bodyRecord(value, ['enabled', 'kind', 'priceMinor', 'required']);
  const enabled = boolean(body.enabled);
  const priceMinor = body.priceMinor;
  if (priceMinor === null) {
    if (enabled) invalidRequest();
  } else if (typeof priceMinor !== 'string' || !/^[1-9][0-9]{0,11}$/.test(priceMinor)) invalidRequest();
  return { enabled, kind: enumValue(['once', 'yearly', 'calendar'])(body.kind), priceMinor, required: boolean(body.required) };
}

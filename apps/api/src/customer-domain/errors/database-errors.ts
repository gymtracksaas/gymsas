import { CustomerDomainError } from './customer-domain.error.js';

function databaseCode(error: unknown): string | undefined {
  let current = error;
  const seen = new Set<unknown>();
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if ('code' in current && typeof current.code === 'string')
      return current.code;
    current = 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}
export function translateCustomerDatabaseError(
  error: unknown,
): CustomerDomainError {
  if (error instanceof CustomerDomainError) return error;
  const code = databaseCode(error);
  if (
    code === '23503' ||
    code === '23505' ||
    code === '40001' ||
    code === '40P01'
  )
    return new CustomerDomainError('BUSINESS_CONFLICT');
  if (code === '42501') return new CustomerDomainError('FORBIDDEN');
  if (
    code?.startsWith('08') ||
    [
      '53300',
      '57P01',
      '57P02',
      '57P03',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EMAXCONNSESSION',
    ].includes(code ?? '')
  )
    return new CustomerDomainError('SERVICE_UNAVAILABLE');
  return new CustomerDomainError('INTERNAL_ERROR');
}

import { createHash } from 'node:crypto';

/**
 * The server-owned identifiers of one provisioning operation.
 *
 * Every identifier is derived from the approved application id, so a retry
 * always addresses the same operation, the same organization and the same
 * reserved Auth principal. Nothing here is client-supplied and nothing here
 * is random at request time.
 *
 * The Auth principal id is reserved BEFORE the external call, so it is the
 * durable, immutable correlation that proves a principal was created by this
 * exact operation. An address match is never a correlation.
 */

const OPERATION_NAMESPACE = 'gymtrack:provisioning-operation:v1:';
const ORGANIZATION_NAMESPACE = 'gymtrack:provisioning-organization:v1:';
const PRINCIPAL_NAMESPACE = 'gymtrack:provisioning-principal:v1:';

/** The longest organization slug the database accepts. */
const MAX_SLUG_LENGTH = 100;

/** The name part of the slug, before the discriminator. */
const MAX_SLUG_NAME_LENGTH = 60;

/**
 * A deterministic UUID in the RFC 4122 variant-1 layout.
 *
 * The bits are derived, not random, and the version nibble is set to 4 so the
 * value has the shape the provider's UUID parser accepts. The determinism is
 * the point: the same application always reserves the same ids.
 */
function deterministicUuid(namespace: string, applicationId: string): string {
  const digest = createHash('sha256').update(`${namespace}${applicationId}`).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** The stable operation id of one approved application. */
export function provisioningOperationId(applicationId: string): string {
  return deterministicUuid(OPERATION_NAMESPACE, applicationId);
}

/** The organization id this operation reserves before the organization exists. */
export function provisioningOrganizationId(applicationId: string): string {
  return deterministicUuid(ORGANIZATION_NAMESPACE, applicationId);
}

/** The Auth principal id this operation reserves before the external call. */
export function reservedPrincipalId(applicationId: string): string {
  return deterministicUuid(PRINCIPAL_NAMESPACE, applicationId);
}

/**
 * The globally unique organization slug.
 *
 * It is derived from the submitted name plus a stable discriminator, so two
 * similarly named applications never share an organization and the derivation
 * is reproducible for a retry. The discriminator is a prefix of the operation
 * id, which is unique per application.
 */
export function provisioningOrganizationSlug(
  gymName: string,
  operationId: string,
): string {
  const name = gymName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    // The collapse above leaves single separators, so at most one leading or
    // trailing separator can remain; trimming a single character is enough.
    .replace(/^-/, '')
    .replace(/-$/, '')
    .slice(0, MAX_SLUG_NAME_LENGTH)
    .replace(/-$/, '');
  const discriminator = operationId.replace(/-/g, '').slice(0, 12);
  return `${name.length > 0 ? name : 'gym'}-${discriminator}`.slice(0, MAX_SLUG_LENGTH);
}

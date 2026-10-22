import {
  provisioningOperationId,
  provisioningOrganizationId,
  provisioningOrganizationSlug,
  reservedPrincipalId,
} from './provisioning-identifiers.js';

const applicationId = '2b1f0f0a-1c2d-4e3f-8a9b-0c1d2e3f4a5b';

describe('the provisioning identifiers', () => {
  it('derives stable identifiers from the approved application', () => {
    expect(provisioningOperationId(applicationId)).toBe(provisioningOperationId(applicationId));
    expect(provisioningOrganizationId(applicationId)).toBe(provisioningOrganizationId(applicationId));
    expect(reservedPrincipalId(applicationId)).toBe(reservedPrincipalId(applicationId));
  });

  it('never reuses one identifier for two roles', () => {
    const values = [
      provisioningOperationId(applicationId),
      provisioningOrganizationId(applicationId),
      reservedPrincipalId(applicationId),
    ];
    expect(new Set(values).size).toBe(3);
  });

  it('derives different identifiers for different applications', () => {
    const other = '3c2e1b1b-2d3f-4a4b-9c0d-1d2e3f4a5b6c';
    expect(provisioningOperationId(applicationId)).not.toBe(provisioningOperationId(other));
    expect(provisioningOrganizationId(applicationId)).not.toBe(provisioningOrganizationId(other));
    expect(reservedPrincipalId(applicationId)).not.toBe(reservedPrincipalId(other));
  });

  it('produces identifiers the provider and the database accept', () => {
    for (const value of [
      provisioningOperationId(applicationId),
      provisioningOrganizationId(applicationId),
      reservedPrincipalId(applicationId),
    ]) {
      expect(value).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(value[14]).toBe('4');
      expect(['8', '9', 'a', 'b']).toContain(value[19]);
    }
  });

  it('derives a name-based slug with a stable discriminator', () => {
    const slug = provisioningOrganizationSlug('Atlas Gym Casa', provisioningOperationId(applicationId));
    expect(slug.startsWith('atlas-gym-casa-')).toBe(true);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slug.length).toBeLessThanOrEqual(100);
    expect(
      provisioningOrganizationSlug('Atlas Gym Casa', provisioningOperationId(applicationId)),
    ).toBe(slug);
  });

  it('keeps two similarly named applications apart', () => {
    const first = provisioningOrganizationSlug('Atlas Gym', provisioningOperationId(applicationId));
    const second = provisioningOrganizationSlug(
      'Atlas Gym',
      provisioningOperationId('3c2e1b1b-2d3f-4a4b-9c0d-1d2e3f4a5b6c'),
    );
    expect(first).not.toBe(second);
  });

  it('collapses separator runs and trims the separators at both ends', () => {
    const operationId = provisioningOperationId(applicationId);
    const discriminator = operationId.replace(/-/g, '').slice(0, 12);
    expect(provisioningOrganizationSlug('---Café  --  Gym---', operationId)).toBe(
      `cafe-gym-${discriminator}`,
    );
  });

  it('strips the trailing separator left by truncating the name part', () => {
    const operationId = provisioningOperationId(applicationId);
    const discriminator = operationId.replace(/-/g, '').slice(0, 12);
    expect(provisioningOrganizationSlug(`${'a'.repeat(59)}-b`, operationId)).toBe(
      `${'a'.repeat(59)}-${discriminator}`,
    );
  });

  it('falls back to a readable name when the submitted name has no usable characters', () => {
    const slug = provisioningOrganizationSlug('***', provisioningOperationId(applicationId));
    expect(slug.startsWith('gym-')).toBe(true);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });
});

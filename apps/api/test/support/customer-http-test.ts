import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { id } from './customer-postgres-harness.js';

const syntheticJwtUsers: Readonly<Record<string, string>> = {
  collector: id(80),
  limitedCollector: id(81),
  noPlansCollector: id(82),
  owner: id(11),
  manager: id(12),
  dualManager: id(10),
  zeroSiteManager: id(13),
  platformOnly: id(14),
  revokedManager: id(15),
  suspendedOwner: id(16),
  provisioningOwner: id(17),
  noStaff: id(19),
};

export async function verifySyntheticCustomerJwt(
  token: string,
): Promise<{ id: string }> {
  const userId = syntheticJwtUsers[token];

  if (!userId) {
    throw new Error('Invalid synthetic JWT');
  }

  return { id: userId };
}

export const customerHttpErrors = {
  validation: {
    statusCode: 400,
    error: 'Bad Request',
    code: 'VALIDATION_ERROR',
    message: 'Invalid request',
  },
  forbidden: {
    statusCode: 403,
    error: 'Forbidden',
    code: 'FORBIDDEN',
    message: 'Access denied',
  },
  notFound: {
    statusCode: 404,
    error: 'Not Found',
    code: 'NOT_FOUND',
    message: 'Resource not found',
  },
  businessConflict: {
    statusCode: 409,
    error: 'Conflict',
    code: 'BUSINESS_CONFLICT',
    message: 'Operation conflicts with current data',
  },
} as const;

export function customerApiClient(
  app: INestApplication,
  defaultOrganizationId: string,
) {
  const authenticated = (
    method: 'get' | 'post' | 'patch',
    path: string,
    token: string,
    organizationId: string,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', organizationId);

  return (token = 'owner', organizationId = defaultOrganizationId) => ({
    get: (path: string) =>
      authenticated('get', path, token, organizationId),
    post: (path: string) =>
      authenticated('post', path, token, organizationId),
    patch: (path: string) =>
      authenticated('patch', path, token, organizationId),
  });
}

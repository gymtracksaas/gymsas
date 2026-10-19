/**
 * Shared HTTP client and error bodies for the custom-role acceptance suites.
 *
 * The Member read canary (GYM-81) and the Member action suite (GYM-90) prove
 * the same rollout behaviour on different routes, so the request shape and the
 * error contract they assert live here once.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { customerFixture } from './customer-postgres-harness.js';

const { atlas } = customerFixture;

/** A 403 denial body, identical for every denied action. */
export const forbiddenBody = {
  statusCode: 403,
  error: 'Forbidden',
  code: 'FORBIDDEN',
  message: 'Access denied',
};

/** A 404 body, used where an authorized caller must not learn of the row. */
export const notFoundBody = {
  statusCode: 404,
  error: 'Not Found',
  code: 'NOT_FOUND',
  message: 'Resource not found',
};

/** A 409 body, used where the organization is not active for writes. */
export const inactiveBody = {
  statusCode: 409,
  error: 'Conflict',
  code: 'ORGANIZATION_NOT_ACTIVE',
  message: 'Organization is not active',
};

/**
 * A request client bound to one synthetic token and organization.
 *
 * The token is the synthetic subject the test server resolves; the
 * organization header is only ever the caller's own organization, because the
 * server binds it to the live membership.
 */
export const memberApi = (
  target: INestApplication,
  token: string,
  organizationId: string = atlas,
) => ({
  get: (path: string) =>
    request(target.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  post: (path: string) =>
    request(target.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
  patch: (path: string) =>
    request(target.getHttpServer())
      .patch(path)
      .set('Authorization', 'Bearer ' + token)
      .set('X-Organization-Id', organizationId),
});

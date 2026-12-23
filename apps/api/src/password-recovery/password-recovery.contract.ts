import { HttpException } from '@nestjs/common';

export const PASSWORD_RECOVERY_PATH = 'password-recovery';

const PASSWORD_RECOVERY_ERRORS = {
  VALIDATION_ERROR: { status: 400, message: 'The request is not valid' },
  PASSWORD_POLICY_REJECTED: {
    status: 400,
    message: 'The new password does not meet the required policy',
  },
  LINK_INVALID: { status: 410, message: 'This link is no longer valid' },
  SAME_PASSWORD: {
    status: 422,
    message: 'The new password must differ from the current one. Request a new link',
  },
  PASSWORD_NOT_CHANGED: {
    status: 422,
    message: 'The password was not changed. Request a new link',
  },
  RATE_LIMITED: { status: 429, message: 'Too many attempts' },
  SERVICE_UNAVAILABLE: { status: 503, message: 'Password recovery is unavailable' },
  OUTCOME_UNKNOWN: { status: 503, message: 'The password change could not be confirmed' },
} as const;

export type PasswordRecoveryErrorCode = keyof typeof PASSWORD_RECOVERY_ERRORS;

export class PasswordRecoveryError extends HttpException {
  constructor(readonly code: PasswordRecoveryErrorCode) {
    const { status, message } = PASSWORD_RECOVERY_ERRORS[code];
    super({ statusCode: status, code, message }, status);
  }
}

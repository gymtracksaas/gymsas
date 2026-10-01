import {
  BadRequestException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

const databaseLogger = new Logger(
  'DatabaseOperation',
);

export function objectInput(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new BadRequestException(
      'Invalid request body',
    );
  }

  const input =
    value as Record<string, unknown>;

  const unknownField =
    Object.keys(input).find(
      (key) => !allowed.includes(key),
    );

  if (unknownField) {
    throw new BadRequestException(
      `Unknown or immutable field: ${unknownField}`,
    );
  }

  return input;
}

export function stringInput(
  value: unknown,
  name: string,
  max: number,
  required = false,
): string | undefined {
  if (value === undefined) {
    if (required) {
      throw new BadRequestException(
        `${name} is required`,
      );
    }

    return undefined;
  }

  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max
  ) {
    throw new BadRequestException(
      `Invalid ${name}`,
    );
  }

  return value.trim();
}

export function nullableStringInput(
  value: unknown,
  name: string,
  max: number,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (value === null) {
    return null;
  }

  return stringInput(
    value,
    name,
    max,
  );
}

export function uuidInput(
  value: string,
): string {
  const valid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );

  if (!valid) {
    throw new BadRequestException(
      'Invalid identifier',
    );
  }

  return value;
}

export function safeDatabaseError(
  error: unknown,
): never {
  if (error instanceof HttpException) {
    throw error;
  }

  if (error instanceof Error) {
    databaseLogger.error(
      error.message,
      error.stack,
    );
  } else {
    databaseLogger.error(
      String(error),
    );
  }

  throw new ServiceUnavailableException(
    'Database operation unavailable',
  );
}
export function isValidEmail(
  value: string,
): boolean {
  if (value.includes(' ')) {
    return false;
  }

  const atIndex =
    value.indexOf('@');

  if (
    atIndex <= 0 ||
    atIndex !== value.lastIndexOf('@')
  ) {
    return false;
  }

  const domain =
    value.slice(atIndex + 1);

  const dotIndex =
    domain.lastIndexOf('.');

  return (
    dotIndex > 0 &&
    dotIndex < domain.length - 1
  );
}
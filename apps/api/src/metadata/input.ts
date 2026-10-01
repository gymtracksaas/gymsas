import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';

export function objectInput(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Invalid request body');
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new BadRequestException('Unknown or immutable field');
  }
  return input;
}

export function stringInput(value: unknown, name: string, max: number, required = false): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new BadRequestException(`Invalid ${name}`);
  }
  return value.trim();
}

export function nullableStringInput(value: unknown, name: string, max: number): string | null | undefined {
  if (value === undefined || value === null) return value;
  return stringInput(value, name, max);
}

export function uuidInput(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new BadRequestException('Invalid identifier');
  }
  return value;
}

export function safeDatabaseError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  throw new HttpException('Database operation unavailable', HttpStatus.SERVICE_UNAVAILABLE);
}

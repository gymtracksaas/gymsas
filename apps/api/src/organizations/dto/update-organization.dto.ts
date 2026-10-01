import {
  BadRequestException,
} from '@nestjs/common';

import {
  ApiPropertyOptional,
} from '@nestjs/swagger';

import {
  nullableStringInput,
  objectInput,
  stringInput,
} from '../../metadata/input.js';

export type UpdateOrganizationDto = {
  name?: string;
  phone?: string | null;
  email?: string | null;
  currency?: string;
  timezone?: string;
};

export class UpdateOrganizationRequest {
  @ApiPropertyOptional({
    example: 'Gymtrack DEV Test Gym',
    maxLength: 150,
  })
  name?: string;

  @ApiPropertyOptional({
    example: '+212600000000',
    maxLength: 30,
    nullable: true,
  })
  phone?: string | null;

  @ApiPropertyOptional({
    example: 'owner@example.com',
    maxLength: 255,
    nullable: true,
  })
  email?: string | null;

  @ApiPropertyOptional({
    example: 'MAD',
    maxLength: 3,
  })
  currency?: string;

  @ApiPropertyOptional({
    example: 'Africa/Casablanca',
    maxLength: 50,
  })
  timezone?: string;
}

export function parseUpdateOrganization(
  value: unknown,
): UpdateOrganizationDto {
  const input = objectInput(
    value,
    [
      'name',
      'phone',
      'email',
      'currency',
      'timezone',
    ],
  );

  if (
    Object.keys(input).length === 0
  ) {
    throw new BadRequestException(
      'Empty update',
    );
  }

  const name = stringInput(
    input.name,
    'name',
    150,
  );

  const phone = nullableStringInput(
    input.phone,
    'phone',
    30,
  );

  const email = nullableStringInput(
    input.email,
    'email',
    255,
  );

  const currency = stringInput(
    input.currency,
    'currency',
    3,
  );

  const timezone = stringInput(
    input.timezone,
    'timezone',
    50,
  );

  if (
    email &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
      email,
    )
  ) {
    throw new BadRequestException(
      'Invalid email',
    );
  }

  if (
    currency &&
    !/^[A-Z]{3}$/.test(currency)
  ) {
    throw new BadRequestException(
      'Invalid currency',
    );
  }

  return {
    ...(name && {
      name,
    }),

    ...(phone !== undefined && {
      phone,
    }),

    ...(email !== undefined && {
      email,
    }),

    ...(currency && {
      currency,
    }),

    ...(timezone && {
      timezone,
    }),
  };
}

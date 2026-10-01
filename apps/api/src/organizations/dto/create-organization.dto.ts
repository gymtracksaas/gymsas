import {
  BadRequestException,
} from '@nestjs/common';

import {
  nullableStringInput,
  objectInput,
  stringInput,
} from '../../metadata/input.js';

export type CreateOrganizationDto = {
  name: string;
  slug: string;
  phone?: string | null;
  email?: string | null;
  currency?: string;
  timezone?: string;
};

export function parseCreateOrganization(
  value: unknown,
): CreateOrganizationDto {
  const input = objectInput(
    value,
    [
      'name',
      'slug',
      'phone',
      'email',
      'currency',
      'timezone',
    ],
  );

  const name = stringInput(
    input.name,
    'name',
    150,
    true,
  )!;

  const slug = stringInput(
    input.slug,
    'slug',
    100,
    true,
  )!;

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

  if (
    timezone &&
    !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(
      timezone,
    )
  ) {
    throw new BadRequestException(
      'Invalid timezone',
    );
  }

  return {
    name,
    slug,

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
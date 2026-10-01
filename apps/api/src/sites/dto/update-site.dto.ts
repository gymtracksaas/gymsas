import {
  BadRequestException,
} from '@nestjs/common';

import {
  ApiPropertyOptional,
} from '@nestjs/swagger';

import {
  objectInput,
  stringInput,
} from '../../metadata/input.js';

export type UpdateSiteDto = {
  name?: string;
  timezone?: string;
};

export class UpdateSiteRequest {
  @ApiPropertyOptional({
    example: 'Main DEV Site',
    maxLength: 150,
  })
  name?: string;

  @ApiPropertyOptional({
    example: 'Africa/Casablanca',
    maxLength: 50,
  })
  timezone?: string;
}

export function parseUpdateSite(
  value: unknown,
): UpdateSiteDto {
  const input = objectInput(
    value,
    [
      'name',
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

  const timezone = stringInput(
    input.timezone,
    'timezone',
    50,
  );

  return {
    ...(name && {
      name,
    }),

    ...(timezone && {
      timezone,
    }),
  };
}

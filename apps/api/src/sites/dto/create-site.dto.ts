import {
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';

import {
  objectInput,
  stringInput,
} from '../../metadata/input.js';

export type CreateSiteDto = {
  name: string;
  timezone?: string;
};

export class CreateSiteRequest {
  @ApiProperty({
    example: 'Main DEV Site',
    maxLength: 150,
  })
  name!: string;

  @ApiPropertyOptional({
    example: 'Africa/Casablanca',
    maxLength: 50,
  })
  timezone?: string;
}

export function parseCreateSite(
  value: unknown,
): CreateSiteDto {
  const input = objectInput(
    value,
    [
      'name',
      'timezone',
    ],
  );

  const name = stringInput(
    input.name,
    'name',
    150,
    true,
  )!;

  const timezone = stringInput(
    input.timezone,
    'timezone',
    50,
  );

  return {
    name,

    ...(timezone && {
      timezone,
    }),
  };
}

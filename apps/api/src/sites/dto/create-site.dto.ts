import {
  objectInput,
  stringInput,
} from '../../metadata/input.js';

export type CreateSiteDto = {
  name: string;
  timezone?: string;
};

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
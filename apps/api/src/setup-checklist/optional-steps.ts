export const optionalSetupSteps = ['staff', 'offers'] as const;
export type OptionalSetupStep = (typeof optionalSetupSteps)[number];

export function skippedSetupSteps(row: {
  skippedStaff?: boolean | undefined;
  skippedOffers?: boolean | undefined;
}): OptionalSetupStep[] {
  return [
    ...(row.skippedStaff === true ? ['staff' as const] : []),
    ...(row.skippedOffers === true ? ['offers' as const] : []),
  ];
}

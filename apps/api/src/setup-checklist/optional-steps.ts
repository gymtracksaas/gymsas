export const optionalSetupSteps = [
  'staff',
  'offers',
  'insurance',
  'fees',
  'schedule',
] as const;
export type OptionalSetupStep = (typeof optionalSetupSteps)[number];

export function skippedSetupSteps(row: {
  skippedStaff?: boolean | undefined;
  skippedOffers?: boolean | undefined;
  skippedInsurance?: boolean | undefined;
  skippedFees?: boolean | undefined;
  skippedSchedule?: boolean | undefined;
}): OptionalSetupStep[] {
  return [
    ...(row.skippedStaff === true ? ['staff' as const] : []),
    ...(row.skippedOffers === true ? ['offers' as const] : []),
    ...(row.skippedInsurance === true ? ['insurance' as const] : []),
    ...(row.skippedFees === true ? ['fees' as const] : []),
    ...(row.skippedSchedule === true ? ['schedule' as const] : []),
  ];
}

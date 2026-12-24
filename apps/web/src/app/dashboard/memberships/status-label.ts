import type { EffectiveMembershipStatus } from "./validity";

const LABELS: Record<EffectiveMembershipStatus, string> = {
  scheduled: "À venir",
  active: "Actif",
  expired: "Expiré",
  cancelled: "Annulé",
  suspended: "Suspendu",
};

export function membershipStatusLabel(status: EffectiveMembershipStatus): string {
  return LABELS[status];
}

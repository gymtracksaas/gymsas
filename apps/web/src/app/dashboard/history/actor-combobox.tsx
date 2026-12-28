"use client";

import { StaffPersonCombobox } from "../payments/collector-combobox";

const ACTOR_TEXTS = {
  label: "Personne",
  placeholder: "Rechercher une personne",
  triggerLabel: "Afficher les personnes",
  unavailable: "La recherche de personnes est indisponible.",
  moreLabel: "Afficher plus de personnes",
  loadingLabel: "Chargement des personnes…",
  countLabel: (count: number) => count === 1 ? "1 personne" : `${count} personnes`,
  emptyLabel: (query: string) => query ? `Aucune personne ne correspond à « ${query} ».` : "Aucune personne disponible.",
  all: { label: "Toutes les personnes", detail: "Sans filtre par personne" },
  selectedDetail: "Personne sélectionnée",
};

export function HistoryActorCombobox(props: {
  organizationId: string;
  selectedAuthUserId?: string;
  selectedLabel: string;
}) {
  return <StaffPersonCombobox {...props} name="actorAuthUserId" texts={ACTOR_TEXTS} />;
}

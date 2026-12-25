export async function previewAssignmentAction(input: { customRoleId: string; siteIds: string[] }) {
  (window as unknown as { staffCalls: string[] }).staffCalls.push("POST /staff/{id}/assignment-edits");
  const ROLE_A = "00000000-0000-4000-8000-000000000201";
  const NORTH = "00000000-0000-4000-8000-000000000301";
  const mode = new URLSearchParams(window.location.search).get("mode") ?? "success";
  if (mode === "preview-refused") return { ok: false, message: "La gestion de l’équipe est temporairement indisponible. Réessayez dans un instant." };
  const currentSites = [NORTH];
  const proposed = input.siteIds;
  const sameRole = input.customRoleId === ROLE_A;
  const added = proposed.filter((id) => !currentSites.includes(id));
  const removed = currentSites.filter((id) => !proposed.includes(id));
  const unchanged = sameRole && added.length === 0 && removed.length === 0;
  return {
    ok: true,
    message: "Vérifiez la modification exacte, puis confirmez-la.",
    preview: {
      staffMembershipId: "00000000-0000-4000-8000-000000000101",
      organizationId: "00000000-0000-4000-8000-000000000001",
      sourceRevision: 1,
      currentRole: { id: ROLE_A, name: "Caissier", effectivePermissions: ["payments.collect", "members.create"] },
      proposedRole: { id: input.customRoleId, name: sameRole ? "Caissier" : "Reception", effectivePermissions: [] },
      currentSiteIds: currentSites,
      proposedSiteIds: proposed,
      addedSiteIds: added,
      removedSiteIds: removed,
      effectiveAdded: sameRole || unchanged ? [] : ["members.update"],
      effectiveRemoved: sameRole || unchanged ? [] : ["payments.collect", "members.create"],
      intent: "00000000-0000-4000-8000-000000000401",
      expiresAt: "2026-12-23T06:00:00.000Z",
    },
  };
}

export async function confirmAssignmentAction() {
  const w = window as unknown as { staffCalls: string[] };
  (window as unknown as { staffCalls: string[] }).staffCalls.push("POST /staff/{id}/assignment-edits/confirm");
  const mode = new URLSearchParams(window.location.search).get("mode") ?? "success";
  await new Promise((resolve) => setTimeout(resolve, mode === "slow" ? 1500 : 50));
  if (mode === "conflict") return { ok: false, unknown: false, message: "La personne ou le rôle choisi a changé. Vérifiez de nouveau la modification avec les valeurs actuelles." };
  if (mode === "unknown") return { ok: false, unknown: true, message: "Le résultat est inconnu. Rechargez la fiche de cette personne avant toute autre modification. Aucune nouvelle tentative n’a été envoyée." };
  return { ok: true, unknown: false, message: "Rôle et sites mis à jour. Le nouvel accès s’applique immédiatement." };
}

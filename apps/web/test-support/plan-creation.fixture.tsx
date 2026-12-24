import "./browser-process-shim";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { PlanCreatedBanner } from "@/app/dashboard/plans/_components/plan-created-banner";
import { PlanForm } from "@/app/dashboard/plans/_components/plan-form";
import type { PlanFormAction } from "@/app/dashboard/plans/actions";
import type { MembershipPlan } from "@/app/dashboard/plans/contracts";

const ORG_ID = "00000000-0000-4000-8000-000000000001";
const EDIT_PLAN: MembershipPlan = {
  id: "00000000-0000-4000-8000-000000000010",
  organizationId: ORG_ID,
  name: "Existing monthly",
  description: null,
  durationMonths: 1,
  price: "300.00",
  currency: "MAD",
  isActive: true,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

function PlanCreationHarness() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode") ?? "create";
  const bannerPlanId = params.get("created") ?? "00000000-0000-4000-8000-000000000020";
  const bannerPlanName = params.get("name") ?? "Student";
  const [submitCount, setSubmitCount] = useState(0);
  const [doneCount, setDoneCount] = useState(0);

  const action: PlanFormAction = async (_state, data) => {
    setSubmitCount((count) => count + 1);
    if (mode === "slow") {
      await new Promise<void>((resolve) => {
        document.addEventListener("resolve-submit", () => resolve(), { once: true });
      });
      setDoneCount((count) => count + 1);
      return { message: null };
    }
    if (mode === "uncertain") {
      return { message: "Nous n’avons pas pu confirmer l’enregistrement de la formule. Rechargez les formules avant de réessayer." };
    }
    const name = String(data.get("name") ?? "").trim();
    return { message: name === "Refuse" ? "Vérifiez les informations de la formule, puis réessayez." : null };
  };

  if (mode === "banner") {
    return (
      <main className="space-y-4 p-4">
        <h1>Formules</h1>
        <PlanCreatedBanner planId={bannerPlanId} planName={bannerPlanName} />
        <section aria-label="Filters">
          <label htmlFor="q">Rechercher des formules</label>
          <input id="q" name="q" />
        </section>
      </main>
    );
  }

  return (
    <main className="space-y-4 p-4">
      <p data-testid="submit-count">{submitCount}</p>
      <p data-testid="done-count">{doneCount}</p>
      <PlanForm action={action} organizationId={ORG_ID} plan={mode === "edit" ? EDIT_PLAN : undefined} />
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<PlanCreationHarness />);
}

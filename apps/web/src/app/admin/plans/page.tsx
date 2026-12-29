import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { adminApiErrorMessage, isAdminSessionFailure } from "@/lib/api/admin";
import { listGymtrackPlans } from "@/lib/api/admin-subscriptions";
import { CreatePlanForm, PlanCard } from "./_components/plan-forms";

export const metadata: Metadata = { title: "GymTrack plans" };
export const dynamic = "force-dynamic";

async function loadPlans() {
  try {
    return { plans: await listGymtrackPlans(), message: null };
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    return { plans: null, message: adminApiErrorMessage(error) };
  }
}

export default async function GymtrackPlansPage() {
  const { plans, message } = await loadPlans();

  return (
    <section>
      <h1 className="text-3xl font-semibold tracking-tight">GymTrack plans</h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        What a gym pays Gymtrack for. These are not the plans that a gym sells to its members.
        A change here never affects a subscription that a gym already has.
      </p>
      {plans === null ? (
        <p role="alert" className="mt-6 rounded-2xl border border-warning-border bg-warning/30 px-4 py-3 text-sm text-warning-foreground">
          {message}
        </p>
      ) : (
        <>
          <div className="mt-8 rounded-2xl border border-border bg-card p-5 sm:p-6">
            <h2 className="text-xl font-semibold tracking-tight">New plan</h2>
            <CreatePlanForm />
          </div>
          <h2 className="mt-8 text-xl font-semibold tracking-tight">All plans</h2>
          {plans.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
              No plan yet. Create the first one above.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {plans.map((plan) => <li key={plan.id}><PlanCard plan={plan} /></li>)}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

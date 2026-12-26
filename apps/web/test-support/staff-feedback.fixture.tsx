import "./staff-feedback-stubs/process-shim.ts";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";

import { AddStaffButton, AddStaffProvider } from "@/app/dashboard/staff/_components/add-staff-dialog";
import { AssignStaffForm } from "@/app/dashboard/staff/_components/assign-staff";
import { DeactivateStaffSection } from "@/app/dashboard/staff/_components/deactivate-staff";
import type { CreateStaffAction, DeactivateStaffAction } from "@/app/dashboard/staff/actions";
import type { StaffRoleDefinition, StaffRolePermission } from "@/app/dashboard/roles/contracts";
import { BackLink } from "@/components/page-header";
import { DiscardChangesDialog, UnsavedChangesProvider, useUnsavedChanges } from "@/components/unsaved-changes";
import { ViewDataProvider } from "@/lib/view-data/view-data-context";
import { createViewDataStore } from "@/lib/view-data/view-data-store";

const ORG = "00000000-0000-4000-8000-000000000001";
const STAFF = "00000000-0000-4000-8000-000000000101";
const ROLE_A = "00000000-0000-4000-8000-000000000201";
const ROLE_B = "00000000-0000-4000-8000-000000000202";
const NORTH = "00000000-0000-4000-8000-000000000301";
const SOUTH = "00000000-0000-4000-8000-000000000302";
const sites = [{ id: NORTH, name: "North site" }, { id: SOUTH, name: "South site" }];
const roles: StaffRoleDefinition[] = [
  { id: ROLE_A, organizationId: ORG, name: "Caissier", catalogVersion: 1, permissions: ["payments.collect"], createdAt: "2026-10-01T00:00:00.000Z" },
  { id: ROLE_B, organizationId: ORG, name: "Reception", catalogVersion: 1, permissions: ["members.update"], createdAt: "2026-10-01T00:00:00.000Z" },
];
const permission = (key: string, label: string): StaffRolePermission => ({
  key, label, grantable: true, activated: true, implemented: true, requires: [], limitation: null, group: "members", boundary: "site",
} as unknown as StaffRolePermission);
const permissions = [permission("payments.collect", "Collect cash payments"), permission("members.update", "Edit members"), permission("members.create", "Create members")];

const calls: string[] = [];
(window as unknown as { staffCalls: string[] }).staffCalls = calls;
const keys: string[] = [];
(window as unknown as { staffKeys: string[] }).staffKeys = keys;

const params = new URLSearchParams(window.location.search);
const view = params.get("view") ?? "create";
const mode = params.get("mode") ?? "success";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const createAction: CreateStaffAction = async (_state, data) => {
  calls.push("POST /staff");
  keys.push(String(data.get("idempotencyKey") ?? ""));
  if (mode === "lost" && calls.length === 1) throw new TypeError("connection lost");
  if (mode === "slow") await wait(1500);
  const displayName = String(data.get("displayName") ?? "");
  const email = String(data.get("email") ?? "");
  const customRoleId = String(data.get("customRoleId") ?? "");
  const siteIds = data.getAll("siteIds").map(String);
  if (mode === "field") return { message: "Saisissez une adresse e-mail complète, par exemple nom@exemple.com.", field: "email", displayName, email, customRoleId, siteIds };
  if (mode === "refused") return { message: "Création impossible en l’état. Vérifiez si le compte existe déjà, si un rôle Caissier a d’autres droits ou si une autorisation est désactivée.", displayName, email, customRoleId, siteIds };
  if (mode === "uncertain") return { message: "Le résultat est inconnu. Réessayez avec les mêmes informations : la demande sera vérifiée sans créer de doublon.", outcomeUnknown: true, displayName, email, customRoleId, siteIds };
  return { message: null, created: { displayName, email, customRoleId, siteIds } };
};

const deactivateAction: DeactivateStaffAction = async (_state, data) => {
  calls.push("POST /staff/deactivate");
  if (data.get("confirm") !== "confirmed") return { message: "Confirmez la désactivation avant de continuer.", outcome: "error" };
  if (mode === "refused") return { message: "La gestion de l’équipe est temporairement indisponible. Réessayez dans un instant.", outcome: "error" };
  setTimeout(() => window.dispatchEvent(new Event("staff-deactivated")), 0);
  return { message: "L’accès à cette salle est révoqué. Le compte garde sa connexion et ses accès à d’autres salles.", outcome: "success" };
};

const store = createViewDataStore();

function Harness() {
  if (view === "assign") return <AssignPage />;
  if (view === "deactivate") return <DeactivatePage />;

  return (
    <ViewDataProvider scope={{ sessionRevision: null, organizationId: ORG, accessFingerprint: "fixture" }} store={store}>
      <main className="p-4">
        <AddStaffProvider action={createAction} organizationId={ORG} sessionRevision={null} sites={sites}>
          <AddStaffButton />
        </AddStaffProvider>
      </main>
    </ViewDataProvider>
  );
}

const router = {
  push: (href: string) => calls.push(`push ${href}`),
  replace: () => {},
  refresh: () => {},
  prefetch: () => {},
  back: () => {},
  forward: () => {},
} as unknown as AppRouterInstance;

function AssignPage() {
  const guard = useUnsavedChanges({ beforeUnload: true });
  return (
    <AppRouterContext.Provider value={router}>
      <UnsavedChangesProvider guard={guard}>
        <main className="p-4">
          <BackLink href="/dashboard/staff?organization=gym" label="Retour à l’équipe" />
          <h1 className="text-2xl font-semibold">Sara Demo</h1>
          <AssignStaffForm
            currentRoleId={ROLE_A}
            currentSiteIds={[NORTH]}
            organizationId={ORG}
            permissions={permissions}
            roles={roles}
            sites={sites}
            staffMembershipId={STAFF}
            staffName="Sara Demo"
          />
        </main>
        <DiscardChangesDialog guard={guard} />
      </UnsavedChangesProvider>
    </AppRouterContext.Provider>
  );
}

function DeactivatePage() {
  const [deactivated, setDeactivated] = useState(false);
  useEffect(() => {
    const mark = () => setDeactivated(true);
    window.addEventListener("staff-deactivated", mark);
    return () => window.removeEventListener("staff-deactivated", mark);
  }, []);
  return (
    <main className="p-4">
      {deactivated ? <p role="status">This person is deactivated.</p> : null}
      <DeactivateStaffSection action={deactivateAction} canDeactivate={!deactivated} organizationId={ORG} staffMembershipId={STAFF} />
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) createRoot(rootElement).render(<Harness />);

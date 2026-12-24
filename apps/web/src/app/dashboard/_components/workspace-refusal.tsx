import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import type { CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import {
  WORKSPACE_PAGE_LABELS,
  canOpenWorkspacePage,
  dashboardReturnHref,
  pageRefusalMessage,
  type WorkspacePageKey,
} from "../_lib/page-access";
import { FormDialogBody } from "./dashboard-form-dialog";
import { WorkspaceShell } from "./workspace-shell";

export type RefusedWorkspace = {
  organization: MeContextOrganization;
  workspace?: Pick<
    SelectedWorkspace,
    "organizationCount" | "user" | "announcementSummary" | "accessFingerprint"
  >;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function resolveRefusedWorkspace(
  organizationId: string | string[] | undefined,
  request: Pick<CustomerApiRequester, "getContext">,
  known?: Partial<RefusedWorkspace>,
): Promise<RefusedWorkspace | null> {
  if (known?.organization) {
    return {
      organization: known.organization,
      ...(known.workspace ? { workspace: known.workspace } : {}),
    };
  }
  if (typeof organizationId !== "string" || !UUID_PATTERN.test(organizationId)) {
    return null;
  }
  const context = await request.getContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") {
      redirect(
        context.code === "SESSION_INVALIDATED"
          ? SESSION_INVALIDATED_REAUTH_PATH
          : "/login",
      );
    }
    return null;
  }
  const normalizedId = organizationId.toLowerCase();
  const organization = context.context.organizations.find(
    (item) => item.id.toLowerCase() === normalizedId,
  );
  if (!organization) return null;
  return {
    organization,
    workspace: {
      user: context.context.user,
      organizationCount: context.context.organizations.length,
    },
  };
}

export async function WorkspaceRefusal({
  organization,
  workspace,
  page,
  title,
  message,
  lang,
  clearHref,
  inDialog = false,
}: {
  organization: MeContextOrganization;
  workspace?: Pick<
    SelectedWorkspace,
    "organizationCount" | "user" | "announcementSummary" | "accessFingerprint"
  >;
  page: WorkspacePageKey;
  title: string;
  message?: string;
  lang?: string;
  clearHref?: string;
  inDialog?: boolean;
}) {
  const isFrench = lang === "fr-MA";
  const label = WORKSPACE_PAGE_LABELS[page];
  const RefusalFrame = inDialog ? FormDialogBody : WorkspaceShell;
  const backHref = dashboardReturnHref(organization.id);
  const showSwitch = workspace ? workspace.organizationCount > 1 : false;

  return (
    <RefusalFrame
      organization={organization}
      workspace={workspace}
      trail={[{ label }]}
    >
      <section
        lang={lang}
        role="alert"
        aria-labelledby="workspace-refusal-heading"
        className="mx-auto w-full max-w-2xl rounded-2xl border border-border bg-card p-6"
      >
        <h1
          id="workspace-refusal-heading"
          className="text-xl font-semibold tracking-tight text-foreground"
        >
          {title}
        </h1>
        <p lang={lang ? "en" : undefined} className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {message ?? pageRefusalMessage(page, organization)}
        </p>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row">
          <ActionLink emphasis="primary" href={backHref}>
            {isFrench ? "Retour au tableau de bord" : "Back to dashboard"}
          </ActionLink>
          {clearHref && canOpenWorkspacePage(organization, page) ? (
            <ActionLink emphasis="secondary" href={clearHref}>
              {isFrench ? "Réinitialiser" : "Clear filters"}
            </ActionLink>
          ) : null}
          {showSwitch ? (
            <ActionLink emphasis="secondary" href="/select-organization">
              {isFrench ? "Changer d’organisation" : "Switch organization"}
            </ActionLink>
          ) : null}
        </div>
      </section>
    </RefusalFrame>
  );
}

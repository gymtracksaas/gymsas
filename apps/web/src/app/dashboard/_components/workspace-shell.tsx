import type { ReactNode } from "react";
import { Fragment } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { allowedWorkspacePages } from "../_lib/page-access";
import { WorkspaceScope } from "./dashboard-shell";

/**
 * Content wrapper for converted staff screens.
 *
 * The persistent sidebar and its verified-context registration live in the
 * dashboard layout. This component only registers the page's already-verified
 * projection and renders the breadcrumb/content column; it never owns a second
 * sidebar, `<main>` shell or authorization decision.
 */
export async function WorkspaceShell({
  organization,
  workspace,
  trail,
  children,
}: {
  organization: MeContextOrganization;
  workspace?: Pick<SelectedWorkspace, "organizationCount" | "user" | "announcementSummary" | "accessFingerprint">;
  trail: readonly { label: string; href?: string }[];
  children: ReactNode;
}) {
  return (
    <WorkspaceScope
      sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
      siteScope={organization.sites.map(site => site.id).sort().join(",")}
      organizationId={organization.id}
      organizationName={organization.name}
      role={organization.role}
      customRoleName={organization.customRole?.name}
      signedInEmail={workspace?.user.email ?? null}
      organizationCount={workspace?.organizationCount ?? 1}
      showSwitchOrganization={workspace ? workspace.organizationCount > 1 : true}
      announcementSummary={workspace?.announcementSummary}
      accessFingerprint={workspace?.accessFingerprint}
      allowedPages={allowedWorkspacePages(organization)}
    >
      <main className="min-w-0">
        <div className="max-w-[90rem]">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-5 sm:px-6 lg:min-h-[72px] lg:border-b lg:border-border lg:px-8 lg:py-4">
            <nav aria-label="Breadcrumb" className="min-w-0 text-[13px] text-muted-foreground">
              <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
                <li>Gymtrack</li>
                <li aria-hidden="true">/</li>
                <li className="max-w-[14rem] truncate" title={organization.name}>
                  {organization.name}
                </li>
                {trail.map((item, index) => {
                  const current = index === trail.length - 1;
                  return (
                    <Fragment key={`${item.label}-${index}`}>
                      <li aria-hidden="true">/</li>
                      <li
                        aria-current={current ? "page" : undefined}
                        className={
                          current
                            ? "max-w-[14rem] truncate font-medium text-foreground"
                            : "max-w-[14rem] truncate"
                        }
                      >
                        {item.href && !current ? (
                          <Link className="hover:text-foreground" href={item.href} prefetch={false}>
                            {item.label}
                          </Link>
                        ) : (
                          item.label
                        )}
                      </li>
                    </Fragment>
                  );
                })}
              </ol>
            </nav>
          </div>

          <div className="flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8">
            {children}
          </div>
        </div>
      </main>
    </WorkspaceScope>
  );
}

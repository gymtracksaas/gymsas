import type { ReactNode } from "react";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { staffRoleLabel } from "@/lib/ui/presentation";
import { DashboardFrame } from "../../_components/dashboard-frame";
import {
  dashboardNavigation,
  type DashboardNavigation,
} from "../../_components/dashboard-navigation";

/**
 * Members-only workspace chrome.
 *
 * Reuses the approved dashboard sidebar/frame and filtered navigation without
 * adding a `dashboard/layout.tsx`; unconverted member routes keep `MemberShell`.
 * The selected organization comes from the page's already-verified customer
 * request context. The page has no email, organization count or platform-admin
 * flag, so the frame receives the same honest no-email fallback as the
 * dashboard and offers the existing organization chooser link without a
 * fabricated count.
 */
export function MembersWorkspace({
  organization,
  children,
}: {
  organization: MeContextOrganization;
  children: ReactNode;
}) {
  const navigation: DashboardNavigation = {
    ...dashboardNavigation({
      organizationId: organization.id,
      role: organization.role,
      organizationCount: 1,
    }),
    utilities: [
      {
        key: "switch-organization",
        label: "Switch organization",
        href: "/select-organization",
      },
    ],
  };

  return (
    <div className="dark min-h-screen bg-background text-foreground">
      <div className="lg:flex">
        <DashboardFrame
          activeKey="members"
          navigation={navigation}
          organizationName={organization.name}
          roleLabel={staffRoleLabel(organization.role, organization.customRole?.name)}
          signedInEmail={null}
        />

        <main className="min-w-0 flex-1">
          <div className="max-w-[90rem]">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-5 sm:px-6 lg:min-h-[72px] lg:border-b lg:border-border lg:px-8 lg:py-4">
              <nav aria-label="Breadcrumb" className="min-w-0 text-[13px] text-muted-foreground">
                <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <li>Gymtrack</li>
                  <li aria-hidden="true">/</li>
                  <li className="max-w-[14rem] truncate" title={organization.name}>
                    {organization.name}
                  </li>
                  <li aria-hidden="true">/</li>
                  <li aria-current="page" className="font-medium text-foreground">
                    Members
                  </li>
                </ol>
              </nav>
            </div>

            <div className="flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8">
              {children}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

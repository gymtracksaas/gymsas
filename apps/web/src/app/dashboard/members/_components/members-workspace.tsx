import type { ReactNode } from "react";
import { Fragment } from "react";
import Link from "next/link";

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
 * adding a `dashboard/layout.tsx`; the unconverted member detail/edit routes
 * keep `MemberShell`. The selected organization comes from the page's
 * already-verified context. The page has no email, organization count or
 * platform-admin flag, so the frame receives the same honest no-email fallback
 * as the dashboard and offers the existing organization chooser link without a
 * fabricated count.
 */
export function MembersWorkspace({
  organization,
  trail,
  children,
}: {
  organization: MeContextOrganization;
  /** Breadcrumb tail after the organization. Defaults to the Members list. */
  trail?: readonly { label: string; href?: string }[];
  children: ReactNode;
}) {
  const trailItems = trail ?? [{ label: "Members" }];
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
                  {trailItems.map((item, index) => {
                    const current = index === trailItems.length - 1;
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
                            <Link className="hover:text-foreground" href={item.href}>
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
      </div>
    </div>
  );
}

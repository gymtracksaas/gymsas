import { Button } from "@/components/ui/button";
import { Table } from "@/components/ui/table";
import { NativeSelect } from "@/components/ui/select";
import Form from "next/form";
import Link from "next/link";

import {
  DIRECTORY_CELL_UNAVAILABLE,
  DIRECTORY_CLEAR_FILTERS_LABEL,
  DIRECTORY_RETRY_LABEL,
  DIRECTORY_TABLE_REGION_LABEL,
  DIRECTORY_SEARCH_MAX_LENGTH,
  ORGANIZATION_DETAIL_PATH_PREFIX,
  describeDirectoryResultCount,
  describeDirectoryStateCopy,
  hasActiveDirectoryFilters,
  organizationDirectoryHref,
  organizationDetailHref,
  resolveOrganizationDirectory,
  type LifecycleStatusFilter,
  type OrganizationDirectoryFilters,
  type OrganizationDirectoryLoad,
  type OrganizationDirectoryRow,
  type OrganizationDirectoryView,
} from "./organization-directory.ts";
import { AdminBadge, LifecycleStatusBadge } from "../../_components/admin-badge";
import { subscriptionState } from "../../_components/subscription-text";
import { AdminWhatsappButton } from "./admin-whatsapp-popup";
import type { SubscriptionDirectoryFilter } from "./organization-directory.ts";

const STATUS_OPTIONS: readonly {
  readonly value: LifecycleStatusFilter;
  readonly label: string;
}[] = [
  { value: "all", label: "All lifecycle statuses" },
  { value: "provisioning", label: "Provisioning" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
];

const SUBSCRIPTION_FILTER_OPTIONS: readonly {
  readonly value: SubscriptionDirectoryFilter;
  readonly label: string;
}[] = [
  { value: "all", label: "All subscription states" },
  { value: "trial", label: "Trial" },
  { value: "active", label: "Active" },
  { value: "ending_soon", label: "Ending soon" },
  { value: "expired", label: "Expired" },
  { value: "suspended", label: "Suspended" },
];

/** One focus treatment for every control on this screen. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

const controlClass = `mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground transition focus-visible:border-primary ${FOCUS}`;

const secondaryButtonClass = `rounded-full border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;

/** The page's primary action, matching the header's Create organization button. */
const primaryLinkClass = `inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 ${FOCUS}`;

/** Link treatment that is readable on the dark surface and keyboard-visible. */
const linkClass = `rounded-sm text-primary transition hover:text-success-foreground ${FOCUS}`;

type NonResultView = Exclude<OrganizationDirectoryView, { kind: "results" }>;

export function OrganizationDirectory({
  load,
  filters,
  retryHref,
}: {
  load: OrganizationDirectoryLoad;
  filters: OrganizationDirectoryFilters;
  retryHref: string;
}) {
  const view = resolveOrganizationDirectory(load, filters);

  return (
    <div className="mt-6 space-y-4">
      {view.kind !== "unavailable" && view.kind !== "empty" ? (
        <DirectoryFilters key={organizationDirectoryHref({ ...filters, page: 1 })} filters={filters} />
      ) : null}

      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
        <p aria-live="polite" className="text-sm text-muted-foreground" role="status">
          {describeDirectoryResultCount(view)}
        </p>
      </div>

      {view.kind === "results" ? (
        <OrganizationTable rows={view.rows} />
      ) : (
        <DirectoryStatePanel view={view} retryHref={retryHref} />
      )}
    </div>
  );
}

function DirectoryFilters({ filters }: { filters: OrganizationDirectoryFilters }) {
  return (
    <Form
      action={ORGANIZATION_DETAIL_PATH_PREFIX}
      aria-label="Filter organizations"
      className="rounded-2xl border border-border bg-card p-5"
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
        <div>
          <label
            className="block text-sm font-medium text-foreground"
            htmlFor="organization-search"
          >
            Search organizations
          </label>
          <input
            className={controlClass}
            id="organization-search"
            defaultValue={filters.query}
            maxLength={DIRECTORY_SEARCH_MAX_LENGTH}
            name="query"
            placeholder="Name or slug"
            type="search"
          />
        </div>
        <div>
          <label
            className="block text-sm font-medium text-foreground"
            htmlFor="organization-status"
          >
            Lifecycle status
          </label>
          <NativeSelect
            className={`${controlClass} cursor-pointer`}
            id="organization-status"
            defaultValue={filters.status}
            name="status"
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div>
          <label
            className="block text-sm font-medium text-foreground"
            htmlFor="organization-subscription"
          >
            Subscription state
          </label>
          <NativeSelect
            className={`${controlClass} cursor-pointer`}
            id="organization-subscription"
            defaultValue={filters.subscription ?? "all"}
            name="subscription"
          >
            {SUBSCRIPTION_FILTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:pt-[1.625rem]">
          <Button variant="unstyled" className={secondaryButtonClass} type="submit">
            Apply filters
          </Button>
          {hasActiveDirectoryFilters(filters) && (
            <Link className={linkClass} href={ORGANIZATION_DETAIL_PATH_PREFIX} prefetch={false}>
              {DIRECTORY_CLEAR_FILTERS_LABEL}
            </Link>
          )}
        </div>
      </div>
    </Form>
  );
}

/**
 * Non-result states. The heading and body come from the state `kind`, so the
 * empty-state copy is unreachable while the load is unavailable.
 */
function DirectoryStatePanel({ view, retryHref }: { view: NonResultView; retryHref: string }) {
  const copy = describeDirectoryStateCopy(view);
  const unavailable = view.kind === "unavailable";

  return (
    <section
      aria-label={copy?.heading}
      className={
        unavailable
          ? "rounded-2xl border border-warning-border bg-card p-6 sm:p-8"
          : "rounded-2xl border border-border bg-card p-6 sm:p-8"
      }
      role={unavailable ? "alert" : undefined}
    >
      <h2 className="text-balance text-xl font-semibold tracking-tight">{copy?.heading}</h2>
      <p className="mt-2 max-w-2xl text-pretty leading-relaxed text-foreground/80">{copy?.body}</p>
      {unavailable ? (
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">{view.message}</p>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center gap-4">
        {view.kind === "empty" ? (
          <Link className={primaryLinkClass} href="/admin/organizations/new" prefetch={false}>
            Create organization
          </Link>
        ) : null}
        {unavailable ? (
          <Link className={`text-sm font-semibold ${linkClass}`} href={retryHref} prefetch={false}>
            {DIRECTORY_RETRY_LABEL}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function OrganizationTable({ rows }: { rows: readonly OrganizationDirectoryRow[] }) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-border bg-card">
      {/*
        The one horizontally scrollable region in the Admin segment.

        Measured at 375px: the table is 980px wide inside a 341px viewport, so the
        page itself does not overflow (document scrollWidth stayed 375) and the
        Lifecycle column is still the second one on screen — the status a person
        scans for is never the thing that got pushed off. Timezone, Sites, Owner,
        Setup and the per-row "Manage" link are to the right of it and need a
        sideways scroll.

        `role="region"` plus a label gives assistive technology a named place to
        jump to, and says out loud that the table is wider than the screen.

        The container is deliberately NOT a tab stop. `tabIndex={0}` on a
        non-interactive `div` adds a focus stop that does nothing on activation
        and is reported as a non-compliant interactive element (Sonar
        typescript:S6845). Horizontal reachability does not need it: every row
        already exposes real `next/link` anchors, and browsers scroll a focused
        descendant into view, so tabbing onto a row link reveals the columns to
        its left. The links are the keyboard affordance; a fake one here would
        only add a dead stop.
      */}
      <div
        aria-label={DIRECTORY_TABLE_REGION_LABEL}
        className="overflow-x-auto"
        role="region"
      >
        <Table className="w-full min-w-[980px] text-left text-sm">
          <caption className="sr-only">
            Organizations with their lifecycle status, setup progress and a link to
            open each one.
          </caption>
          <thead className="border-b border-border bg-muted/50 text-xs uppercase tracking-wide text-foreground/80">
            <tr>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Organization
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Lifecycle
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Plan
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Members
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                End date
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Last activity
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Timezone
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Sites
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Owner
              </th>
              <th className="px-5 py-3.5 font-semibold" scope="col">
                Setup
              </th>
              <th className="px-5 py-3.5 text-right font-semibold" scope="col">
                Detail
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <OrganizationRow key={row.id} row={row} />
            ))}
          </tbody>
        </Table>
      </div>
    </div>
  );
}

function OrganizationRow({ row }: { row: OrganizationDirectoryRow }) {
  return (
    <tr className="transition-colors hover:bg-muted/30">
      <td className="px-5 py-4 align-top">
        {/* The name is the row's primary link. It is a real anchor, so it is
            reachable and operable from the keyboard. */}
        <Link
          className={`font-semibold text-foreground underline-offset-4 transition hover:text-success-foreground hover:underline ${FOCUS}`}
          href={organizationDetailHref(row.id)}
          prefetch={false}
        >
          {row.name}
        </Link>
        <span className="mt-1 block font-mono text-xs text-muted-foreground">{row.slug}</span>
        {row.detailIssue ? (
          <span className="mt-2 flex max-w-md items-start gap-1.5 text-xs leading-relaxed text-warning-foreground">
            <span aria-hidden="true">⚠</span>
            <span>{row.detailIssue}</span>
          </span>
        ) : null}
      </td>
      <td className="px-5 py-4 align-top">
        <LifecycleStatusBadge status={row.status} />
      </td>
      <td className="px-5 py-4 align-top">
        {row.plan ? (
          <div className="space-y-1">
            <span className="block font-medium text-foreground">{row.plan.name}</span>
            <AdminBadge tone={subscriptionState(row.plan).tone}>
              {subscriptionState(row.plan).label}
            </AdminBadge>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">No plan</span>
        )}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-foreground">
        {row.membersUsed ?? "0"}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-foreground">
        {row.endDate ?? <span className="text-xs text-muted-foreground">No end date</span>}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-xs text-muted-foreground">
        {row.lastActivity ?? "No activity yet"}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top font-mono text-xs text-foreground/80">
        {row.timezone}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-foreground">
        {row.sites ?? <UnavailableCell />}
      </td>
      <td className="max-w-[260px] px-5 py-4 align-top text-foreground">
        {row.owner ? (
          <>
            {row.owner.label}
            {row.owner.detail ? (
              <span className="mt-1 block break-all text-xs text-muted-foreground">
                {row.owner.detail}
              </span>
            ) : null}
          </>
        ) : (
          <UnavailableCell />
        )}
      </td>
      <td className="max-w-[280px] px-5 py-4 align-top">
        {row.setup ? (
          <>
            <span className={row.setup.ready ? "text-primary" : "text-warning-foreground"}>
              {row.setup.ready ? "✓ " : ""}
              {row.setup.label}
            </span>
            {row.setup.requirements.length > 0 ? (
              <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs leading-relaxed text-muted-foreground">
                {row.setup.requirements.map((requirement) => (
                  <li key={requirement}>{requirement}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <UnavailableCell />
        )}
      </td>
      <td className="whitespace-nowrap px-5 py-4 align-top text-right">
        <div className="inline-flex items-center justify-end gap-3">
          <AdminWhatsappButton compact organizationId={row.id} organizationName={row.name} />
          <Link className={`font-semibold ${linkClass}`} href={organizationDetailHref(row.id)} prefetch={false}>
            Manage →
          </Link>
        </div>
      </td>
    </tr>
  );
}

/** A sub-request that failed. Never rendered as "0" and never left blank. */
function UnavailableCell() {
  return <span className="text-muted-foreground">{DIRECTORY_CELL_UNAVAILABLE}</span>;
}

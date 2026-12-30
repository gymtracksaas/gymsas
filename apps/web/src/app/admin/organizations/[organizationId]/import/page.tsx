import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  adminApiErrorMessage, adminApiErrorStatus, formatAdminTimestamp, isAdminSessionFailure,
} from "@/lib/api/admin";
import { getPreparedImports, type PreparedImportItem, type PreparedImportPage } from "@/lib/api/admin-prepared-imports";
import { AdminBadge } from "../../../_components/admin-badge";
import type { AdminBadgeTone } from "../../../_components/admin-badge-tone";
import { organizationDetailHref } from "../../_components/organization-directory.ts";
import { CloseImportForm } from "./_components/close-import-form";
import { PreparedImportUpload } from "./_components/prepared-import-upload";

export const metadata: Metadata = { title: "Prepared import" };
export const dynamic = "force-dynamic";

const cardClass = "rounded-2xl border border-border bg-card p-5 sm:p-6";
const headingClass = "text-xl font-semibold tracking-tight";

const STATES: Record<PreparedImportItem["state"], { label: string; tone: AdminBadgeTone }> = {
  waiting: { label: "Waiting for the Owner", tone: "neutral" },
  confirmed: { label: "Confirmed by the Owner", tone: "positive" },
  refused: { label: "Refused by the Owner", tone: "caution" },
  expired: { label: "No answer after 7 days", tone: "caution" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
};

async function loadImports(organizationId: string) {
  try {
    return { page: await getPreparedImports(organizationId), message: null };
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    if ([400, 404].includes(adminApiErrorStatus(error))) notFound();
    return { page: null, message: adminApiErrorMessage(error) };
  }
}

function blockedReason({ enabled, organization, owner, items }: PreparedImportPage): string | null {
  if (!enabled) {
    return "Prepared imports are switched off. They need the official contact, a person who answers and the daily deletion of expired files.";
  }
  if (organization.status !== "active" || !owner) return "This gym must be active and have an Owner before you can send a file.";
  if (items.some(({ state }) => state === "waiting")) {
    return "An import is already waiting for the Owner. Withdraw it below to send another file.";
  }
  return null;
}

function ImportCard({ organizationId, item }: { organizationId: string; item: PreparedImportItem }) {
  const { label, tone } = STATES[item.state];
  const waiting = item.state === "waiting";
  const facts = [
    ["Prepared by", item.preparedBy],
    ["Sent", formatAdminTimestamp(item.createdAt)],
    waiting ? ["Open until", formatAdminTimestamp(item.expiresAt)] : ["Closed", item.answeredAt ? formatAdminTimestamp(item.answeredAt) : "Unknown"],
  ];
  return (
    <li className="rounded-xl border border-border bg-background/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{item.siteName} · {item.totalRows} {item.totalRows === 1 ? "row" : "rows"}</p>
        <div aria-live="polite"><AdminBadge tone={tone}>{label}</AdminBadge></div>
      </div>
      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
        {facts.map(([name, value]) => (
          <div key={name} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{name}</dt>
            <dd className="mt-0.5 [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {waiting ? <CloseImportForm key="withdraw" organizationId={organizationId} draftId={item.id} kind="withdraw" /> : null}
      {!waiting && item.sourceDeletedAt === null ? (
        <>
          <p className="mt-4 text-sm font-semibold text-warning-foreground">Source file to delete within 24 hours</p>
          <CloseImportForm key="source" organizationId={organizationId} draftId={item.id} kind="sourceDeleted" />
        </>
      ) : null}
      {item.sourceDeletedAt ? (
        <p className="mt-4 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          Source file deleted, confirmed by {item.sourceDeletedBy ?? "an administrator"} on {formatAdminTimestamp(item.sourceDeletedAt)}.
        </p>
      ) : null}
    </li>
  );
}

export default async function PreparedImportPageView({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const { page, message } = await loadImports(organizationId);
  const back = (
    <Link
      className="inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      href={organizationDetailHref(organizationId)}
      prefetch={false}
    >
      ← Organization workspace
    </Link>
  );
  if (!page) {
    return (
      <section>
        {back}
        <h1 className="mt-3 text-3xl font-semibold tracking-tight">Prepared import</h1>
        <p role="alert" className="mt-6 rounded-2xl border border-warning-border bg-warning/30 px-4 py-3 text-sm text-warning-foreground">{message}</p>
      </section>
    );
  }

  const { organization, owner, sites, items } = page;
  const blocked = blockedReason(page);
  return (
    <section>
      {back}
      <p className="mt-3 text-sm font-medium text-muted-foreground">Prepared import</p>
      <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{organization.name}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        Prepare a member file for this gym. Its Owner corrects, confirms or refuses it within 7 days. We never confirm for them.
      </p>
      <div className="mt-8 grid min-w-0 gap-6">
        <section aria-labelledby="owner-contact-heading" className={cardClass}>
          <h2 className={headingClass} id="owner-contact-heading">Check who is asking</h2>
          {owner ? (
            <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-3">
              {([["Owner", owner.name], ["Registered email", owner.email], ["Registered phone", owner.phone]] as const).map(([name, value]) => (
                <div key={name} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{name}</dt>
                  <dd className="mt-0.5 font-medium [overflow-wrap:anywhere]">{value ?? "Not recorded"}</dd>
                </div>
              ))}
            </dl>
          ) : <p className="mt-4 text-sm text-muted-foreground">This gym has no Owner.</p>}
        </section>
        <section aria-labelledby="prepare-heading" className={cardClass}>
          <h2 className={headingClass} id="prepare-heading">New import for {organization.name}</h2>
          {blocked ? <p role="status" className="mt-4 text-sm text-foreground/80">{blocked}</p>
            : <PreparedImportUpload organizationId={organization.id} organizationName={organization.name} sites={sites} />}
        </section>
        <section aria-labelledby="imports-heading" className={cardClass}>
          <h2 className={headingClass} id="imports-heading">Imports sent</h2>
          {items.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No import was prepared for this gym yet.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {items.map((item) => <ImportCard key={item.id} organizationId={organization.id} item={item} />)}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}

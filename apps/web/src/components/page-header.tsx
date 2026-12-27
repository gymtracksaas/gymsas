import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

import { WorkspaceLink } from "@/components/unsaved-changes";
import { workspaceLinkClass } from "@/components/ui/link-styles";

export function BackLink({ href, label, fullPage }: { href: string; label: string; fullPage?: boolean }) {
  return (
    <WorkspaceLink className={`${workspaceLinkClass} -my-1.5 gap-1.5 self-start text-muted-foreground hover:text-foreground`} fullPage={fullPage} href={href} prefetch={false}>
      <ArrowLeft aria-hidden="true" className="size-4" />
      {label}
    </WorkspaceLink>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  headingId,
  back,
  status,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  headingId?: string;
  back?: { href: string; label: string };
  status?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3">
      {back ? <BackLink {...back} /> : null}
      {eyebrow ? (
        <p className="text-sm font-medium text-muted-foreground">{eyebrow}</p>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1
              className="min-w-0 text-[1.75rem] leading-tight font-semibold tracking-[-0.035em] break-words text-balance sm:text-4xl"
              id={headingId}
            >
              {title}
            </h1>
            {status}
          </div>
          {description ? (
            <p className="max-w-2xl text-[15px] leading-relaxed text-pretty text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {actions ? <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:*:grow max-sm:*:justify-center">{actions}</div> : null}
      </div>
    </header>
  );
}

import type { ReactNode } from "react";

export function RecoveryFrame({
  eyebrow,
  lead,
  children,
}: {
  eyebrow: string;
  lead?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="h-px w-8 shrink-0 bg-primary"
          />
          <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
            {eyebrow}
          </p>
        </div>
        {lead ? (
          <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground sm:text-base">
            {lead}
          </p>
        ) : null}
        <div className={lead ? "mt-6" : "mt-5"}>{children}</div>
      </div>
    </main>
  );
}

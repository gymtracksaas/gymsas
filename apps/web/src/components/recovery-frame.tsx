import type { ReactNode } from "react";

export function RecoveryFrame({
  eyebrow,
  title,
  lead,
  children,
}: {
  eyebrow: string;
  title?: string;
  lead?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col justify-center bg-sidebar px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-3">
          <p className="text-sm font-medium text-muted-foreground">
            {eyebrow}
          </p>
        </div>
        {title ? (
          <h1 className="mt-5 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            {title}
          </h1>
        ) : null}
        {lead ? (
          <p className={`${title ? "mt-3" : "mt-4"} text-[15px] leading-relaxed text-muted-foreground sm:text-base`}>
            {lead}
          </p>
        ) : null}
        <div className={title ? "mt-8" : lead ? "mt-6" : "mt-5"}>{children}</div>
      </div>
    </main>
  );
}

export function DashboardBrand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-[30px] shrink-0 items-center justify-center rounded-[9px] bg-primary text-[15px] font-extrabold text-primary-foreground"
      >
        G
      </span>
      <span className={compact ? "sr-only" : "text-[17px] font-bold tracking-tight max-[359px]:sr-only"}>Gymtrack</span>
    </div>
  );
}

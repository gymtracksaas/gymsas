import Link from "next/link";

import { cn } from "@/lib/utils";
import { DashboardNavIcon } from "../dashboard-navigation";

const TILES = {
  members: { label: "Membres", hint: "Trouver et suivre les membres", focal: "lg:bg-focal lg:text-focal-foreground" },
  memberships: { label: "Abonnements", hint: "Consulter les dates et les statuts", focal: "lg:bg-focal-soft lg:text-ticket-foreground" },
  plans: { label: "Formules", hint: "Voir les durées et les prix", focal: "lg:bg-primary lg:text-primary-foreground" },
  staff: { label: "Équipe", hint: "Gérer les accès de l’équipe", focal: "" },
  roles: { label: "Rôles", hint: "Gérer les autorisations", focal: "" },
} as const;

export function QuickAccessTile({
  href,
  navKey,
  variant,
}: {
  href: string;
  navKey: keyof typeof TILES;
  variant: "compact" | "quiet" | "focal";
}) {
  const { label, hint, focal } = TILES[navKey];
  const large = variant !== "compact";
  return (
    <Link
      className={cn(
        "group flex min-h-11 items-center gap-2 rounded-2xl bg-muted px-3 py-2 transition-[background-color,transform] duration-200 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none",
        large ? "lg:min-h-40 lg:flex-col lg:items-start lg:justify-between lg:rounded-3xl lg:p-5 motion-safe:lg:hover:-translate-y-0.5" : "hover:bg-muted/70",
        variant === "focal" && focal,
      )}
      href={href}
      prefetch={false}
    >
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-xl bg-background text-primary",
          large && "lg:size-10 lg:rounded-full",
          variant === "focal" && "lg:bg-current/15 lg:text-inherit",
        )}
      >
        <DashboardNavIcon navKey={navKey} />
      </span>
      <span className="min-w-0 flex-1 text-sm font-semibold break-words lg:flex-none">
        <span className={cn(large && "lg:text-xl lg:tracking-tight")}>{label}</span>
        {large ? <span aria-hidden="true" className="mt-0.5 hidden font-normal opacity-85 lg:block">{hint}</span> : null}
      </span>
    </Link>
  );
}

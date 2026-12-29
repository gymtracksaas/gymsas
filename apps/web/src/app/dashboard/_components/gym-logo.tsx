"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

export function gymInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s-]+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return "G";
  if (words.length === 1) {
    return Array.from(words[0]!).slice(0, 2).join("").toUpperCase();
  }
  const first = Array.from(words[0]!)[0] ?? "";
  const second = Array.from(words[1]!)[0] ?? "";
  return (first + second).toUpperCase() || "G";
}

export function organizationLogoUrl(organizationId: string, logoVersion: string): string {
  return `/api/profile-photos/organization?organization=${encodeURIComponent(organizationId)}&v=${encodeURIComponent(logoVersion)}`;
}

export function GymLogo({
  organizationId,
  organizationName,
  logoVersion,
  size = "sm",
  className,
}: {
  organizationId?: string;
  organizationName: string;
  logoVersion?: string | null;
  size?: "sm" | "lg";
  className?: string;
}) {
  const [failedVersion, setFailedVersion] = useState<string | null>(null);
  const src =
    organizationId && logoVersion && failedVersion !== logoVersion
      ? organizationLogoUrl(organizationId, logoVersion)
      : null;

  const sizeClass =
    size === "lg"
      ? "size-16 rounded-2xl text-xl"
      : "size-9 rounded-full text-xs";

  if (src) {
    return (
      <span
        className={cn(
          "relative flex shrink-0 items-center justify-center overflow-hidden border border-border/60 bg-card",
          sizeClass,
          className,
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt={`Logo de ${organizationName}`}
          className="size-full object-cover"
          onError={() => setFailedVersion(logoVersion ?? null)}
          src={src}
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center bg-primary/10 font-bold tracking-tight text-primary",
        sizeClass,
        className,
      )}
    >
      {gymInitials(organizationName)}
    </span>
  );
}

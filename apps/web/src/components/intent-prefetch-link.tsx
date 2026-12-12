"use client";

import { useState, type ComponentProps } from "react";
import Link from "next/link";

type IntentPrefetchLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  href: string;
  current?: boolean;
};

export function IntentPrefetchLink({
  href,
  current = false,
  onMouseEnter,
  onFocus,
  ...props
}: IntentPrefetchLinkProps) {
  const [intent, setIntent] = useState<string>();
  return (
    <Link
      {...props}
      href={href}
      prefetch={!current && intent === href ? null : false}
      onMouseEnter={(event) => {
        setIntent(href);
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setIntent(href);
        onFocus?.(event);
      }}
    />
  );
}

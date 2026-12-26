"use client";

import type { FormEvent } from "react";
import { Search } from "lucide-react";
import { useRouter } from "next/navigation";

import { Input } from "@/components/ui/input";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";

export function HeaderMemberSearch({ membersHref }: { membersHref: string }) {
  const guard = useSurroundingUnsavedChanges();
  const router = useRouter();

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const query = String(new FormData(form).get("q") ?? "").trim();
    if (!query) return;
    const leave = () => {
      form.reset();
      router.push(`${membersHref}&q=${encodeURIComponent(query)}`);
    };
    if (guard) guard.run(leave);
    else leave();
  }

  return (
    <form className="relative hidden w-full max-w-md lg:block" onSubmit={search} role="search">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        aria-label="Rechercher un membre"
        autoComplete="off"
        className="h-10 rounded-full border-transparent bg-background pl-10 hover:border-input dark:bg-background"
        enterKeyHint="search"
        maxLength={100}
        name="q"
        placeholder="Rechercher un membre"
        type="search"
      />
    </form>
  );
}

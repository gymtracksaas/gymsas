"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/text-field";

export function QuickMemberSearch({ organizationId }: { organizationId: string }) {
  const [query, setQuery] = useState("");
  return (
    <form action="/dashboard/members" method="get" className="flex min-w-0 flex-wrap items-end gap-3">
      <input type="hidden" name="organization" value={organizationId} />
      <div className="flex min-w-44 flex-1 flex-col sm:max-w-md">
        <TextField
          autoComplete="off"
          id="dashboard-member-search"
          label="Find a member"
          maxLength={100}
          name="q"
          onChange={setQuery}
          placeholder="Name or phone"
          type="search"
          value={query}
        />
      </div>
      <Button className="min-h-11" type="submit">Search</Button>
    </form>
  );
}

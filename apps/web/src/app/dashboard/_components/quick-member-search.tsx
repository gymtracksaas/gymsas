import Form from "next/form";
import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function QuickMemberSearch({ organizationId }: { organizationId: string }) {
  return (
    <Form action="/dashboard/members" prefetch={false} className="flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <input type="hidden" name="organization" value={organizationId} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:min-w-44">
        <Label htmlFor="dashboard-member-search">Rechercher un membre</Label>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoComplete="off"
            className="h-12 rounded-full border-transparent bg-background pl-11 hover:border-input dark:bg-background"
            id="dashboard-member-search"
            maxLength={100}
            name="q"
            placeholder="Nom, téléphone ou matricule"
            type="search"
          />
        </div>
      </div>
      <Button className="h-12 px-6" type="submit">Rechercher</Button>
    </Form>
  );
}

import Form from "next/form";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function QuickMemberSearch({ organizationId }: { organizationId: string }) {
  return (
    <Form action="/dashboard/members" prefetch={false} className="flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <input type="hidden" name="organization" value={organizationId} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:min-w-44 sm:max-w-md">
        <Label htmlFor="dashboard-member-search">Rechercher un membre</Label>
        <Input
          autoComplete="off"
          className="h-11"
          id="dashboard-member-search"
          maxLength={100}
          name="q"
          placeholder="Nom, téléphone ou matricule"
          type="search"
        />
      </div>
      <Button className="min-h-11" type="submit">Rechercher</Button>
    </Form>
  );
}

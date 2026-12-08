import Form from "next/form";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function QuickMemberSearch({ organizationId }: { organizationId: string }) {
  return (
    <Form action="/dashboard/members" prefetch={false} className="flex min-w-0 flex-wrap items-end gap-3">
      <input type="hidden" name="organization" value={organizationId} />
      <div className="flex min-w-44 flex-1 flex-col gap-1.5 sm:max-w-md">
        <Label htmlFor="dashboard-member-search">Find a member</Label>
        <Input
          autoComplete="off"
          className="h-11"
          id="dashboard-member-search"
          maxLength={100}
          name="q"
          placeholder="Name, phone or member number"
          type="search"
        />
      </div>
      <Button className="min-h-11" type="submit">Search</Button>
    </Form>
  );
}

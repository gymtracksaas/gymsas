"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cashCodeCopy } from "./cash-code-copy";
import { useCheckoutWorkspace } from "./checkout-workspace";

export function CashSetupPrompt() {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canCollect || workspace.hasCashPin) return null;
  const copy = cashCodeCopy[workspace.cashCodeLocale];
  return (
    <Card className="gap-3 rounded-2xl border-warning-border bg-warning/30 p-5">
      <section aria-labelledby="cash-setup-heading" className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold" id="cash-setup-heading">{copy.setupTitle}</h2>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{copy.setupDescription}</p>
        <Button className="min-h-11 self-start" type="button" variant="outline" onClick={event => workspace.open({ kind: "code" }, event.currentTarget)}>
          {copy.setupTitle}
        </Button>
      </section>
    </Card>
  );
}

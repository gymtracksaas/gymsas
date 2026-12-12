import { use, useState } from "react";
import { createRoot } from "react-dom/client";
import { DeferredFormDialog } from "@/app/dashboard/_components/deferred-form-dialog";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";

const pending = Promise.withResolvers<string>();
const fast = Promise.resolve("Ready");
document.addEventListener("resolve-form", () => pending.resolve("Ready"));

function Form({ result }: { result: Promise<string> }) {
  const text = use(result);
  return <label>{text}<input name="member" /></label>;
}

function Fixture() {
  const [result, setResult] = useState<Promise<string> | null>(null);
  return <main data-form-requested={result ? "true" : undefined}>
    <button onClick={() => setResult(fast)}>Open fast form</button>
    <button onClick={() => setResult(pending.promise)}>Open slow form</button>
    {result && <DeferredFormDialog onDismiss={() => setResult(null)} renderDialog={(open, content) => (
      <Dialog open={open} onOpenChange={(next) => { if (!next) setResult(null); }}>
        <DialogContent aria-describedby={undefined} onPointerDownOutside={(event) => event.preventDefault()}>
          <DialogTitle>Membership</DialogTitle>
          <DialogClose>Close form</DialogClose>
          {content}
        </DialogContent>
      </Dialog>
    )}><Form result={result} /></DeferredFormDialog>}
  </main>;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);

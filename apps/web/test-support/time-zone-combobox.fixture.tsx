import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TimeZoneCombobox } from "@/components/time-zone-combobox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

function TimeZoneHarness() {
  const [standaloneZone, setStandaloneZone] = useState("Africa/Casablanca");
  const [utcZone, setUtcZone] = useState("UTC");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogZone, setDialogZone] = useState("Africa/Casablanca");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState(0);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSubmitted(String(data.get("timezone") ?? ""));
  }

  return (
    <main className="mx-auto max-w-md space-y-6 p-4">
      <form data-testid="standalone-form" onSubmit={handleSubmit} className="space-y-4">
        <TimeZoneCombobox
          value={standaloneZone}
          onValueChange={setStandaloneZone}
          error={error}
          errorKey={errorKey}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit">Save standalone</Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setError("Choisissez un fuseau horaire valide.");
              setErrorKey((count) => count + 1);
            }}
          >
            Trigger error
          </Button>
        </div>
      </form>

      <form data-testid="utc-form" onSubmit={handleSubmit} className="space-y-4">
        <TimeZoneCombobox
          locale="en"
          label="Legacy time zone"
          value={utcZone}
          onValueChange={setUtcZone}
        />
        <Button type="submit">Save legacy</Button>
      </form>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogTrigger asChild>
          <Button type="button">Open site dialog</Button>
        </DialogTrigger>
        <DialogContent
          onEscapeKeyDown={(event) => {
            if (document.querySelector('[role="combobox"][aria-expanded="true"]')) {
              event.preventDefault();
            }
          }}
        >
          <DialogTitle>Modifier le site</DialogTitle>
          <DialogDescription>Indiquez le fuseau horaire du site.</DialogDescription>
          <form
            data-testid="dialog-form"
            onSubmit={(event) => {
              handleSubmit(event);
              setDialogOpen(false);
            }}
            className="mt-4 space-y-4"
          >
            <TimeZoneCombobox
              label="Dialog time zone"
              value={dialogZone}
              onValueChange={setDialogZone}
            />
            <Button type="submit">Save dialog</Button>
          </form>
        </DialogContent>
      </Dialog>

      {submitted !== null ? <p data-testid="submitted-zone">{submitted}</p> : null}
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<TimeZoneHarness />);
}

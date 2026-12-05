import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TextField } from "@/components/text-field";
import { ThemeSwitch } from "@/components/theme-switch";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

function PilotHarness() {
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.includes("@")) {
      setError("Enter a valid email address.");
      setSubmitted(null);
      return;
    }
    setError(null);
    setSubmitted(email);
  }

  return (
    <main>
      <ThemeSwitch />
      <form aria-busy={loading} noValidate onSubmit={handleSubmit}>
        <TextField
          autoComplete="email"
          describedBy={error ? "email-error" : undefined}
          hint="Used for gym login."
          id="pilot-email"
          label="Email address"
          name="email"
          placeholder="owner@gym.ma"
          required
          type="email"
          value={email}
          onChange={setEmail}
        />
        {error ? <Alert id="email-error">{error}</Alert> : null}
        {submitted ? <p data-testid="submitted-email">{submitted}</p> : null}
        <NativeSelect aria-label="Notification channel" disabled={loading}>
          <option>Email</option>
        </NativeSelect>
        <Button type="submit" disabled={loading}>Save</Button>
        <Button type="button" onClick={() => setLoading(!loading)}>
          {loading ? "Stop loading" : "Start loading"}
        </Button>
        {loading ? <Skeleton className="h-10 w-full" /> : null}
      </form>
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<PilotHarness />);
}

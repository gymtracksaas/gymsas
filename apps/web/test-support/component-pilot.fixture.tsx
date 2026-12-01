import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TextField } from "@/components/text-field";
import { ThemeSwitch } from "@/components/theme-switch";

function PilotHarness() {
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
      <form noValidate onSubmit={handleSubmit}>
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
        {error ? <p id="email-error" role="alert">{error}</p> : null}
        {submitted ? <p data-testid="submitted-email">{submitted}</p> : null}
        <button type="submit">Save</button>
      </form>
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<PilotHarness />);
}

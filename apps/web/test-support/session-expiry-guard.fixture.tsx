import { createRoot } from "react-dom/client";
import { SessionExpiryGuard } from "@/components/session-expiry-guard";

const root = document.getElementById("root");
if (root) createRoot(root).render(
  <main>
    <h1>Fixture</h1>
    <SessionExpiryGuard><p>Contenu protégé</p></SessionExpiryGuard>
  </main>,
);

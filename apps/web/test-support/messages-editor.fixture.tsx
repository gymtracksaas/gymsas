import "./browser-process-shim";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import type { RestoreTextAction, SaveTextAction } from "@/app/dashboard/messages/contracts";
import { MessagesEditor } from "@/app/dashboard/messages/messages-editor";

const RECEIVED = [{ message: "ending" as const, language: "fr" as const, body: "Salut {prenom}", closing: null }];

function MessagesHarness() {
  const [calls, setCalls] = useState<string[]>([]);
  const save: SaveTextAction = async (_organizationId, message, language, text) => {
    setCalls((current) => [...current, `save ${message} ${language} ${text.body}`]);
    if (text.body === "Perdu") throw new Error("Lost answer");
    return { ok: true, saved: { message, language, ...text } };
  };
  const restore: RestoreTextAction = async (_organizationId, message, language) => {
    setCalls((current) => [...current, `restore ${message} ${language}`]);
    return { ok: true };
  };
  return (
    <main>
      <output data-testid="calls">{calls.join("|")}</output>
      <MessagesEditor
        organizationId="00000000-0000-4000-8000-000000000001"
        organizationName="Atlas Gym"
        readOnly={false}
        received={RECEIVED}
        restoreAction={restore}
        saveAction={save}
      />
    </main>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<MessagesHarness />);
}

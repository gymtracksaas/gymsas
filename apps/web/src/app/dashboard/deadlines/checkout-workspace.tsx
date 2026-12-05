"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { CheckoutCapabilities, CheckoutTask } from "./checkout-capabilities";

const CheckoutDialog = dynamic(() => import("./checkout-dialog"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

const Workspace = createContext<(CheckoutCapabilities & { open: (task: CheckoutTask) => void }) | null>(null);

export function useCheckoutWorkspace() {
  return useContext(Workspace);
}

export function CheckoutWorkspace({ capabilities, children }: { capabilities: CheckoutCapabilities; children: ReactNode }) {
  const [task, setTask] = useState<CheckoutTask | null>(null);
  const value = useMemo(() => ({ ...capabilities, open: setTask }), [capabilities]);
  const taskKey = !task || task.kind === "code"
    ? "code"
    : task.kind + task.row.membershipId + (task.kind === "cash" ? task.row.periodId ?? "" : "");

  return (
    <Workspace.Provider value={value}>
      {children}
      {task && <CheckoutDialog key={taskKey} capabilities={capabilities} task={task} open={setTask} dismiss={() => setTask(null)} />}
    </Workspace.Provider>
  );
}

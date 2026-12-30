"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { CheckoutCapabilities, CheckoutTask, CorrectionTarget } from "./checkout-capabilities";

const loading = () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>;
const CheckoutDialog = dynamic(() => import("./checkout-dialog"), { ssr: false, loading });
const CorrectionDialog = dynamic(() => import("../payments/correction-dialog"), { ssr: false, loading });

const Workspace = createContext<(CheckoutCapabilities & { open: (task: CheckoutTask, trigger: HTMLElement) => void; correct: (target: CorrectionTarget, trigger: HTMLElement) => void; codeSavedVersion: number; paymentsVersion: number }) | null>(null);

export function useCheckoutWorkspace() {
  return useContext(Workspace);
}

export function CheckoutWorkspace({ capabilities, children }: { capabilities: CheckoutCapabilities; children: ReactNode }) {
  const router = useRouter();
  const [task, setTask] = useState<CheckoutTask | null>(null);
  const [correction, setCorrection] = useState<CorrectionTarget | null>(null);
  const correctionOpener = useRef<HTMLElement | null>(null);
  const [codeSavedVersion, setCodeSavedVersion] = useState(0);
  const pendingCodeSaved = useRef(false);
  const [paymentsVersion, setPaymentsVersion] = useState(0);
  const pendingRecorded = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const effectiveCapabilities = useMemo(
    () => codeSavedVersion > 0 ? { ...capabilities, hasCashPin: true } : capabilities,
    [capabilities, codeSavedVersion],
  );
  const value = useMemo(() => ({
    ...effectiveCapabilities,
    codeSavedVersion,
    paymentsVersion,
    open: (next: CheckoutTask, trigger: HTMLElement) => {
      opener.current = trigger;
      setTask(next);
    },
    correct: (next: CorrectionTarget, trigger: HTMLElement) => {
      correctionOpener.current = trigger;
      setCorrection(next);
    },
  }), [effectiveCapabilities, codeSavedVersion, paymentsVersion]);
  const taskKey = !task || task.kind === "code"
    ? "code"
    : task.kind + (task.row.membershipId ?? "") + (task.kind === "cash" ? task.row.periodId ?? "" : "");

  return (
    <Workspace.Provider value={value}>
      {children}
      {correction && (
        <CorrectionDialog capabilities={effectiveCapabilities} codeSavedVersion={codeSavedVersion} key={correction.paymentId} target={correction}
          onClose={(changed) => {
            setCorrection(null);
            if (!changed) return;
            setPaymentsVersion(version => version + 1);
            router.refresh();
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            const opener = correctionOpener.current;
            (opener?.isConnected ? opener : document.getElementById("payments-region"))?.focus({ preventScroll: true });
          }}
        />
      )}
      {task && (
        <CheckoutDialog key={taskKey} capabilities={effectiveCapabilities} task={task}
          onCorrect={(target) => {
            correctionOpener.current = opener.current;
            setCorrection(target);
          }}
          onCodeSaved={() => { pendingCodeSaved.current = true; }}
          onRecorded={() => { pendingRecorded.current = true; }}
          dismiss={() => {
            restoreFocus.current = true;
            if (pendingCodeSaved.current) {
              pendingCodeSaved.current = false;
              setCodeSavedVersion(version => version + 1);
            }
            if (pendingRecorded.current) {
              pendingRecorded.current = false;
              setPaymentsVersion(version => version + 1);
            }
            setTask(null);
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            if (!restoreFocus.current) return;
            restoreFocus.current = false;
            if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
            opener.current = null;
          }}
        />
      )}
    </Workspace.Provider>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { useViewData } from "@/lib/view-data/view-data-context";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { loadRegistrationPlans } from "../register-plans";
import {
  isRegistrationPlanOptions,
  PLAN_OPTIONS_FILTERS,
  PLAN_OPTIONS_FRESH_MS,
  receiptContradictsPlanOptions,
  samePlanOptions,
  type RegistrationPlanOption,
} from "../register-options";
import { RegisterCollectForm, type RegisterAnotherStatus, type RegisterSite } from "./register-collect-form";
import { EMPTY_MEMBER_PREFILL, type MemberPrefill } from "../../_lib/member-prefill";

export function RegisterCollectWorkspace({
  attemptScope,
  organizationId,
  sites,
  plans: initialPlans,
  plansFetchedAt,
  cashPinRequired,
  hasCashPin,
  canCollect,
  isOwner = false,
  sessionRevision,
  listHref,
  prefill = EMPTY_MEMBER_PREFILL,
}: {
  attemptScope: string;
  organizationId: string;
  sites: RegisterSite[];
  plans: RegistrationPlanOption[];
  plansFetchedAt: number;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  canCollect: boolean;
  isOwner?: boolean;
  sessionRevision: string | null;
  listHref: string;
  prefill?: MemberPrefill;
}) {
  const { read, invalidate, scopeOrganizationId } = useViewData();
  const [plans, setPlans] = useState(initialPlans);
  const [syncedInitialPlans, setSyncedInitialPlans] = useState(initialPlans);
  if (syncedInitialPlans !== initialPlans) {
    setSyncedInitialPlans(initialPlans);
    if (!samePlanOptions(syncedInitialPlans, initialPlans)) setPlans(initialPlans);
  }
  const [round, setRound] = useState(0);
  const [status, setStatus] = useState<RegisterAnotherStatus>("idle");
  const lastSeeded = useRef<RegistrationPlanOption[] | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const seedOptions = useEffectEvent((nextPlans: RegistrationPlanOption[], fetchedAt: number) => {
    void read({
      organizationId,
      resource: "plan-options",
      filters: PLAN_OPTIONS_FILTERS,
      freshForMs: PLAN_OPTIONS_FRESH_MS,
      fetchedAt,
      guard: isRegistrationPlanOptions,
      load: async () => nextPlans,
    }).catch(() => undefined);
  });
  useEffect(() => {
    if (scopeOrganizationId !== organizationId.toLowerCase()) return;
    const previous = lastSeeded.current;
    if (previous === initialPlans) return;
    lastSeeded.current = initialPlans;
    if (previous === null || !samePlanOptions(previous, initialPlans)) invalidate("plan-changed");
    seedOptions(initialPlans, plansFetchedAt);
  }, [scopeOrganizationId, organizationId, invalidate, initialPlans, plansFetchedAt]);

  const checkReceipt = useCallback((receipt: ReceiptSummary) => {
    if (receiptContradictsPlanOptions(plans, receipt)) invalidate("plan-changed");
  }, [plans, invalidate]);

  const [keptSiteId, setKeptSiteId] = useState("");
  const [pinRequiredByServer, setPinRequiredByServer] = useState(false);

  function registerAnother(pinDemanded: boolean, siteId: string) {
    if (status === "loading") return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    void read({
      organizationId,
      resource: "plan-options",
      filters: PLAN_OPTIONS_FILTERS,
      freshForMs: PLAN_OPTIONS_FRESH_MS,
      guard: isRegistrationPlanOptions,
      signal: controller.signal,
      load: async () => {
        const result = await loadRegistrationPlans(organizationId, sessionRevision, true);
        if (result.kind !== "ready") throw new Error(result.kind);
        return result.plans;
      },
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setPlans(data);
      if (pinDemanded) setPinRequiredByServer(true);
      setKeptSiteId(siteId);
      setRound((current) => current + 1);
      setStatus("idle");
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      setStatus(error instanceof Error && error.message === "denied" ? "denied" : "failed");
    });
  }

  if (plans.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground" role="status">
          Aucune formule active n’est plus disponible. Demandez au propriétaire d’ajouter ou de réactiver une formule avant d’inscrire un autre membre.
        </p>
        <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={listHref} prefetch={false}>
          Retour aux membres
        </Link>
      </div>
    );
  }

  return (
    <RegisterCollectForm
      key={round}
      anotherStatus={status}
      attemptScope={attemptScope}
      cashPinRequired={cashPinRequired || pinRequiredByServer}
      hasCashPin={hasCashPin}
      canCollect={canCollect}
      isOwner={isOwner}
      keptSiteId={keptSiteId}
      listHref={listHref}
      onReceipt={checkReceipt}
      onRegisterAnother={registerAnother}
      organizationId={organizationId}
      plans={plans}
      prefill={round === 0 ? prefill : EMPTY_MEMBER_PREFILL}
      restarted={round > 0}
      sites={sites}
    />
  );
}

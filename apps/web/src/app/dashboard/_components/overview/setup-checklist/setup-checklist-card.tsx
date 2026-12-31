"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { useState } from "react";

import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { cn } from "@/lib/utils";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import {
  isOptionalSetupStep,
  setupChecklistSteps,
  type SetupChecklistState,
  type SetupChecklistStep,
  type SetupChecklistUpdateInput,
} from "../../../_lib/setup-checklist";
import { DASHBOARD_LINK_CLASS, SECTION_TITLE_CLASS } from "../overview-styles";
import { updateSetupChecklistAction } from "./actions";
import {
  setupChecklistCopy,
  setupChecklistLanguages,
  setupChecklistProgressText,
  setupChecklistStepPaths,
  type SetupChecklistLanguage,
} from "./guides";

export function SetupChecklistCard({
  organizationId,
  checklist,
}: {
  organizationId: string;
  checklist: SetupChecklistState;
}) {
  const router = useRouter();
  const [skippedSteps, setSkippedSteps] = useState(checklist.skippedSteps);
  const [hidden, setHidden] = useState(false);
  const [language, setLanguage] = useState<SetupChecklistLanguage>("fr");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (hidden) return null;

  const activeLanguage = setupChecklistLanguages.find(({ key }) => key === language) ?? setupChecklistLanguages[0];
  const isSkipped = (step: SetupChecklistStep) => isOptionalSetupStep(step) && skippedSteps.includes(step);
  const visibleSteps = setupChecklistSteps.filter((step) => !isSkipped(step));
  const doneCount = visibleSteps.filter((step) => checklist.steps[step]).length;
  const totalCount = visibleSteps.length;

  async function update(input: SetupChecklistUpdateInput, key: string) {
    if (pending) return;
    setPending(key);
    setError(null);
    setNotice(null);
    try {
      const result = await updateSetupChecklistAction(organizationId, input);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      if (input.action === "hide") setHidden(true);
      setSkippedSteps(result.state.skippedSteps);
      if (input.action === "skip") setNotice(setupChecklistCopy.skipped[language]);
      if (input.action === "unskip") setNotice(null);
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      router.refresh();
    } catch {
      setError(setupChecklistCopy.error[language]);
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="setup-checklist-heading" className="flex min-w-0 flex-col gap-2 rounded-3xl bg-muted p-2">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 px-3.5 pt-1 max-sm:px-2">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <h2 className={cn(SECTION_TITLE_CLASS, "max-sm:text-[17px] lg:max-wide:text-base")} id="setup-checklist-heading" lang={activeLanguage.lang}>
            {setupChecklistCopy.title[language]}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground" lang={activeLanguage.lang}>
            {setupChecklistCopy.description[language]}
          </p>
          <p className="mt-1 text-sm font-medium tabular-nums" role="status" aria-live="polite" lang={activeLanguage.lang}>
            {setupChecklistProgressText(language, doneCount, totalCount)}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-[376px]:gap-1">
          <div aria-label={setupChecklistCopy.languageLabel[language]} className="flex rounded-full bg-background p-0.5" role="group">
            {setupChecklistLanguages.map(({ key, label, lang }) => (
              <button
                aria-pressed={language === key}
                className={cn(
                  "min-h-9 rounded-full px-3 max-[376px]:px-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  language === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
                key={key}
                lang={lang}
                onClick={() => {
                  setLanguage(key);
                  setNotice(null);
                }}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
          <Button
            className="min-h-11 max-[376px]:px-2"
            disabled={pending !== null}
            onClick={() => update({ action: "hide" }, "hide")}
            size="operational"
            type="button"
            variant="ghost"
          >
            {pending === "hide" ? setupChecklistCopy.hiding[language] : setupChecklistCopy.hide[language]}
          </Button>
        </div>
      </div>
      {error ? <p className="px-3.5 text-sm text-destructive max-sm:px-2" role="alert">{error}</p> : null}
      {notice ? <p className="px-3.5 text-sm text-emerald-700 max-sm:px-2 dark:text-emerald-400" role="status">{notice}</p> : null}
      <ol className="flex flex-col gap-2">
        {setupChecklistSteps.map((step) => {
          const stepCopy = setupChecklistCopy.steps[step];
          const done = checklist.steps[step];
          const optionalStep = isOptionalSetupStep(step) ? step : null;
          const optionalSkipped = isSkipped(step);
          const href = `${setupChecklistStepPaths[step]}?organization=${encodeURIComponent(organizationId)}`;
          return (
            <li className="flex min-w-0 flex-col gap-2 rounded-2xl bg-background px-3.5 py-3.5" key={step}>
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
                      done ? "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-400 dark:bg-emerald-400 dark:text-emerald-950" : "border-border bg-background text-transparent",
                    )}
                  >
                    <Check className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[15px] font-semibold break-words" lang={activeLanguage.lang}>{stepCopy.title[language]}</h3>
                    <p className="mt-1 text-sm leading-relaxed break-words text-muted-foreground" lang={activeLanguage.lang}>
                      {optionalSkipped ? setupChecklistCopy.skipped[language] : stepCopy.guide[language]}
                    </p>
                  </div>
                </div>
                {optionalSkipped ? null : (
                  <StatusPill label={done ? setupChecklistCopy.done[language] : setupChecklistCopy.todo[language]} tone={done ? "positive" : "neutral"} />
                )}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {optionalStep && optionalSkipped ? (
                  <Button
                    className="min-h-11"
                    disabled={pending !== null}
                    onClick={() => update({ action: "unskip", step: optionalStep }, `unskip-${step}`)}
                    size="operational"
                    type="button"
                    variant="outline"
                  >
                    {pending === `unskip-${step}` ? setupChecklistCopy.hiding[language] : setupChecklistCopy.unskip[language]}
                  </Button>
                ) : (
                  <>
                    {!done ? (
                      <Link
                        className={DASHBOARD_LINK_CLASS}
                        href={href}
                        lang={activeLanguage.lang}
                        prefetch={false}
                      >
                        {stepCopy.action[language]}<span aria-hidden="true">&nbsp;→</span>
                      </Link>
                    ) : null}
                    {optionalStep && !done ? (
                      <Button
                        className="min-h-11"
                        disabled={pending !== null}
                        onClick={() => update({ action: "skip", step: optionalStep }, `skip-${step}`)}
                        size="operational"
                        type="button"
                        variant="outline"
                      >
                        {pending === `skip-${step}` ? setupChecklistCopy.hiding[language] : setupChecklistCopy.skip[language]}
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

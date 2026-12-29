"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { formatSiteDate } from "@/lib/format";
import { keepAutoArchiveMemberAction } from "../actions.ts";
import {
  AUTO_ARCHIVE_UNCERTAIN_MESSAGE,
  type KeepAutoArchiveMemberResult,
} from "../contracts.ts";
import { useAutoArchiveFeedback } from "./auto-archive-feedback";

export function AutoArchiveKeepButton({
  organizationId,
  memberId,
  memberName,
}: {
  organizationId: string;
  memberId: string;
  memberName: string;
}) {
  const router = useRouter();
  const announce = useAutoArchiveFeedback();
  const [pending, startTransition] = useTransition();
  const [uncertain, setUncertain] = useState(false);
  const inFlight = useRef(false);

  function keep() {
    if (inFlight.current || pending) return;
    inFlight.current = true;
    startTransition(async () => {
      let result: KeepAutoArchiveMemberResult;
      try {
        result = await keepAutoArchiveMemberAction(organizationId, memberId);
      } catch {
        result = { ok: false, message: AUTO_ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
      }
      inFlight.current = false;
      if (!result.ok) {
        if (result.conflict) {
          announce(result.message, "alert");
          router.refresh();
          return;
        }
        if (result.outcomeUnknown) setUncertain(true);
        announce(result.message, result.outcomeUnknown ? "status" : "alert");
        return;
      }
      setUncertain(false);
      announce(`Gardé jusqu’au ${formatSiteDate(result.keptUntil)}`);
    });
  }

  const label = pending ? "Enregistrement…" : uncertain ? "Réessayer" : "Garder";

  return (
    <Button
      aria-busy={pending}
      aria-label={`${label} : ${memberName}`}
      className="relative z-10"
      disabled={pending}
      onClick={keep}
      size="operational"
      type="button"
      variant="outline"
    >
      {label}
    </Button>
  );
}

"use client";

import { useId, useState } from "react";
import { StatusPill } from "@/components/status";
import { formatMad, formatPrice, formatSiteDate } from "@/lib/format";
import type { MembershipChanged } from "../_lib/membership-creation";
import { selectOffer, type PlanOffer } from "../_lib/offers";
import type { Quote } from "../_lib/quote";

export function useOfferChoice({ change, holder = "", plan }: {
  change: MembershipChanged | null;
  holder?: string;
  plan: { id: string; quote?: Quote; offers?: PlanOffer[] } | null | undefined;
}) {
  const [picked, setPicked] = useState<{ key: string; offerId: string | null } | null>(null);
  const key = [holder, plan?.id ?? "", change?.quote?.version ?? change?.price ?? ""].join(":");
  return {
    ...selectOffer(plan, change, picked?.key === key ? picked.offerId : undefined),
    pickOffer: (offerId: string | null) => setPicked({ key, offerId }),
  };
}

const optionClass = "flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-sm text-foreground has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring";

export function OfferChoiceField({ canChangePrice, disabled = false, normalPrice, offer, offers, onPick }: {
  canChangePrice: boolean;
  disabled?: boolean;
  normalPrice: string;
  offer: PlanOffer | null;
  offers: readonly PlanOffer[];
  onPick: (offerId: string | null) => void;
}) {
  const id = useId();
  if (offers.length === 0) return null;
  const radio = (offerId: string | null) => <input
    checked={(offer?.id ?? null) === offerId}
    className="mt-0.5 size-5 shrink-0 accent-primary"
    name={`${id}-offer`}
    onChange={() => onPick(offerId)}
    ref={(input) => {
      if (input) input.defaultChecked = (offer?.id ?? null) === offerId;
    }}
    type="radio"
    value={offerId ?? ""}
  />;
  return <fieldset className="space-y-2" data-testid="offer-choice" disabled={disabled}>
    <legend className="text-sm font-medium text-foreground">Promotion</legend>
    <div className="grid gap-2">
      {offers.map((item, index) => <label className={optionClass} key={item.id}>
        {radio(item.id)}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-medium wrap-anywhere">{item.name}</span>
            {index === 0 ? <StatusPill label="Meilleur prix" tone="positive" /> : null}
          </span>
          <span className="block tabular-nums"><strong className="font-semibold">{formatMad(item.priceMinor)}</strong> <span className="text-muted-foreground">au lieu de {formatPrice(normalPrice)}</span></span>
          {item.endsOn ? <span className="block text-muted-foreground">Jusqu’au {formatSiteDate(item.endsOn)} inclus</span> : null}
        </span>
      </label>)}
      <label className={optionClass}>
        {radio(null)}
        <span className="min-w-0 flex-1 font-medium">Sans promotion <span className="font-normal tabular-nums text-muted-foreground">· {formatPrice(normalPrice)}</span></span>
      </label>
    </div>
    {canChangePrice && offer ? <p className="text-sm text-muted-foreground">Pour écrire un autre prix, choisissez « Sans promotion ».</p> : null}
  </fieldset>;
}

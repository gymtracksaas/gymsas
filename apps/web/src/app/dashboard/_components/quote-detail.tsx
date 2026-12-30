import { formatMad, formatPrice, formatSiteDate } from "@/lib/format";
import type { MembershipChanged } from "../_lib/membership-creation";
import { priceDifference, type PaidPrices } from "../_lib/price-change";
import { quoteLineLabel, type Quote, type QuoteChange, type QuoteLine } from "../_lib/quote";

const NOTICE = "rounded-lg border border-warning-border bg-warning/40 px-4 py-3 text-sm text-warning-foreground";

function signedMad(amountMinor: string): string {
  return amountMinor.startsWith("-") ? `−${formatMad(amountMinor.slice(1))}` : formatMad(amountMinor);
}

function paidLines(quote: Quote | undefined, paid: PaidPrices | undefined): QuoteLine[] {
  if (!paid) return quote?.lines ?? [];
  const { lowered, amountMinor } = priceDifference(paid);
  const label = paid.offerName ?? (lowered ? "Réduction" : "Supplément");
  return [
    ...(quote?.lines ?? [{ kind: "normal", label: "Prix normal", quantity: 1, amountMinor: paid.originalMinor }]),
    { kind: "price-change", label, quantity: 1, amountMinor: lowered ? `-${amountMinor}` : amountMinor },
  ];
}

export function QuoteLines({ quote, paid }: { quote?: Quote; paid?: PaidPrices }) {
  const lines = paidLines(quote, paid);
  if (lines.length === 0) return null;
  return <ul aria-label={quote ? "Détail à payer" : "Prix payé"} className="space-y-1 text-sm tabular-nums" data-testid="quote-lines">
    {lines.map((line, index) => <li className="flex justify-between gap-4" key={`${line.kind}:${index}`}>
      <span className="min-w-0 break-words">{quoteLineLabel(line)}</span>
      <span className="shrink-0">{signedMad(line.amountMinor)}</span>
    </li>)}
  </ul>;
}

export function MembershipChangedNotice({ change, movedTo, offerOnly = false, total }: { change: MembershipChanged; movedTo?: string; offerOnly?: boolean; total?: string }) {
  const answered = change.quote ? formatMad(change.quote.totalMinor) : formatPrice(change.price);
  if (change.insuranceConfirmation && !movedTo) return <div aria-live="polite" className={NOTICE} role="status">
    Une assurance est proposée avec cet abonnement. Rien n’a été enregistré. Vérifiez l’assurance et le total, puis confirmez.
  </div>;
  return <div aria-live="polite" className={NOTICE} role="status">
    {movedTo ? <>Le membre est maintenant au site <strong>{movedTo}</strong>.</> : offerOnly ? "La promotion a changé pendant la saisie." : "La formule a changé pendant la saisie."} Rien n’a été enregistré. Prix actuel : <strong>{total ? formatPrice(total) : answered}</strong> · Fin : <strong>{formatSiteDate(change.endDate)}</strong>.{change.planActive ? " Confirmez de nouveau." : " Cette formule est inactive : choisissez une autre formule."}
  </div>;
}

export function QuoteChangedNotice({ change, movedTo }: { change: QuoteChange; movedTo?: string }) {
  return <div aria-live="polite" className={NOTICE} role="status">
    {movedTo ? <>Le membre est maintenant au site <strong>{movedTo}</strong>.</> : "Le détail a changé pendant la saisie."} Rien n’a été enregistré. Total actuel : <strong>{formatMad(change.quote.totalMinor)}</strong>. Confirmez de nouveau.
  </div>;
}

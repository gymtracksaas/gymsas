import { formatMad, formatPrice, formatSiteDate } from "@/lib/format";
import type { MembershipChanged } from "../_lib/membership-creation";
import { quoteLineLabel, type Quote, type QuoteChange } from "../_lib/quote";

const NOTICE = "rounded-lg border border-warning-border bg-warning/40 px-4 py-3 text-sm text-warning-foreground";

function signedMad(amountMinor: string): string {
  return amountMinor.startsWith("-") ? `−${formatMad(amountMinor.slice(1))}` : formatMad(amountMinor);
}

export function QuoteLines({ quote }: { quote: Quote | undefined }) {
  if (!quote) return null;
  return <ul aria-label="Détail à payer" className="space-y-1 text-sm tabular-nums" data-testid="quote-lines">
    {quote.lines.map((line, index) => <li className="flex justify-between gap-4" key={`${line.kind}:${index}`}>
      <span className="min-w-0 break-words">{quoteLineLabel(line)}</span>
      <span className="shrink-0">{signedMad(line.amountMinor)}</span>
    </li>)}
  </ul>;
}

export function MembershipChangedNotice({ change, movedTo }: { change: MembershipChanged; movedTo?: string }) {
  const price = change.quote ? formatMad(change.quote.totalMinor) : formatPrice(change.price);
  return <div aria-live="polite" className={NOTICE} role="status">
    {movedTo ? <>Le membre est maintenant au site <strong>{movedTo}</strong>.</> : "La formule a changé pendant la saisie."} Rien n’a été enregistré. Prix actuel : <strong>{price}</strong> · Fin : <strong>{formatSiteDate(change.endDate)}</strong>.{change.planActive ? " Confirmez de nouveau." : " Cette formule est inactive : choisissez une autre formule."}
  </div>;
}

export function QuoteChangedNotice({ change, movedTo }: { change: QuoteChange; movedTo?: string }) {
  return <div aria-live="polite" className={NOTICE} role="status">
    {movedTo ? <>Le membre est maintenant au site <strong>{movedTo}</strong>.</> : "Le détail a changé pendant la saisie."} Rien n’a été enregistré. Total actuel : <strong>{formatMad(change.quote.totalMinor)}</strong>. Confirmez de nouveau.
  </div>;
}

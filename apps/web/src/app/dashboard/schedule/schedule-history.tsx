import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { formatSiteDateTime } from "@/lib/format";
import type { ScheduleHistoryItem } from "./contracts";
const field="min-h-11 rounded-md border border-border bg-background px-3 py-2";
const hours=(start:string|null,end:string|null)=>start&&end?`${start}–${end}`:"—";
export function ScheduleHistory({organizationId,sites,owner,params,items,people}:{organizationId:string;sites:readonly {id:string;name:string}[];owner:boolean;params:{site?:string;person?:string;series?:string;from?:string;until?:string};items:ScheduleHistoryItem[];people:{id:string;name:string}[]}){
 return <section lang="fr-MA" className="grid gap-4">
   <PageHeader title="Historique des horaires" description="Les modifications enregistrées ne peuvent pas être éditées."/>
   <Link className="underline" href={`/dashboard/schedule?organization=${organizationId}`}>Retour au planning</Link>
   <form className="grid gap-3 rounded-md border p-4 sm:grid-cols-2" method="get">
     <input type="hidden" name="organization" value={organizationId}/><input type="hidden" name="view" value="history"/>
     {params.series?<input type="hidden" name="series" value={params.series}/>:null}
     <label className="grid gap-1">Site<select name="site" className={field} defaultValue={params.site??""}><option value="">Tous les sites autorisés</option>{sites.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
     {owner?<label className="grid gap-1">Personne<select name="person" className={field} defaultValue={params.person??""}><option value="">Tout le personnel</option>{people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>:null}
     <label className="grid gap-1">Modifié depuis<input name="from" type="date" defaultValue={params.from??""} className={field}/></label>
     <label className="grid gap-1">Modifié jusqu’au<input name="until" type="date" defaultValue={params.until??""} className={field}/></label>
     <button className={field} type="submit">Filtrer</button>
     <Link className="underline" href={`/dashboard/schedule?organization=${organizationId}&view=history`}>Effacer les filtres</Link>
   </form>
   {!items.length?<p role="status">Aucune modification enregistrée.</p>:items.map(i=><article key={i.id} className="grid gap-1 rounded-md border p-4 break-words">
     <h2 className="font-semibold">{i.kind==="staff.schedule_swap_accepted"?"Échange accepté":i.kind==="staff.schedule_replacement_accepted"?"Remplacement accepté":"Horaire modifié"} · {i.person}</h2>
     <p>{i.site} · Horaire du {i.day??"—"}</p>
     <p>Avant : {hours(i.oldStart,i.oldEnd)} · Après : {hours(i.newStart,i.newEnd)}</p>
     {i.appliedFrom&&i.appliedUntil?<p>Remplacement effectif : {formatSiteDateTime(i.appliedFrom,i.zone)} – {formatSiteDateTime(i.appliedUntil,i.zone)}</p>:null}
     <p>Par {i.actor} · {formatSiteDateTime(i.at,i.zone)}</p><p>Motif : {i.reason??"Non renseigné"}</p>
   </article>)}
   {items.length===100?<p role="status">100 résultats affichés. Réduisez la période pour consulter les autres changements.</p>:null}
 </section>;
}

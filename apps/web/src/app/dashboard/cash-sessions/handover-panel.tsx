"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMad, formatSignedMad } from "@/lib/format";
import { mutateCashSession } from "./actions";
import { minorFromMad, type CashHandovers } from "./contracts";

const labels={awaiting:"À confirmer",confirmed:"Argent reçu",reopened:"À recompter",note:"Motif requis"} as const;
const actions={counted:"Comptage",noted:"Motif",confirmed:"Argent reçu",reopened:"Réouverture"} as const;
const date=(value:string)=>new Intl.DateTimeFormat("fr-MA",{dateStyle:"short",timeStyle:"short",timeZone:"Africa/Casablanca"}).format(new Date(value));
type Action=keyof typeof actions;
type Row=CashHandovers["items"][number];

export function HandoverPanel({organizationId,siteId,rows,owner,canCollect}:{organizationId:string;siteId:string;rows:Row[];owner:boolean;canCollect:boolean}){
  const router=useRouter();
  const [pending,startTransition]=useTransition();
  const [notice,setNotice]=useState<string|null>(null);
  const [error,setError]=useState(false);
  const [blocked,setBlocked]=useState(false);
  const busy=useRef(false);
  const request=useRef<{key:string;id:string}|null>(null);
  function submit(event:FormEvent<HTMLFormElement>,row:Row,action:Action){
    event.preventDefault();
    if(busy.current||blocked)return;
    const data=new FormData(event.currentTarget);
    const amountMinor=action==="counted"?minorFromMad(String(data.get("amount")??"")):undefined;
    const note=action==="noted"||action==="reopened"?String(data.get("note")??"").trim():undefined;
    if(amountMinor===null||note===""){setNotice("Vérifiez les informations.");setError(true);return;}
    const key=JSON.stringify([row.id,row.round,action,amountMinor,note]);
    if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};
    const requestId=request.current.id;
    busy.current=true;setNotice(null);setError(false);
    startTransition(async()=>{
      try{
        const result=await mutateCashSession(organizationId,{kind:"handover",sessionId:row.id,requestId,round:row.round,action,amountMinor,note});
        if(!result.ok){setNotice(result.message);setError(true);if(result.uncertain)setBlocked(true);return;}
        request.current=null;setNotice("Action enregistrée.");router.refresh();
      }catch{setError(true);setNotice("Résultat non confirmé. Rechargez avant de continuer.");setBlocked(true);}
      finally{busy.current=false;}
    });
  }
  if(!rows.length)return <p role="status">Aucune remise pour ce filtre.</p>;
  return <div className="space-y-4">
    {notice?<p role={error?"alert":"status"} className="rounded-lg border p-3">{notice}</p>:null}
    {blocked?<Link className="underline" prefetch={false} href={`/dashboard/cash-sessions?organization=${organizationId}&site=${siteId}&view=handover`}>Recharger les remises</Link>:null}
    {rows.map(row=><article key={row.id} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <header><h2 className="break-words font-semibold">{row.person} · {date(row.openedAt)}</h2><p className="text-sm">{labels[row.handoverState]}</p></header>
      <p className="text-sm">Fond initial : {formatMad(row.openingMinor)} · Ajouts nets : {formatSignedMad(row.addedMinor)}</p>
      {row.contested?<div role="status" className="rounded-lg border border-danger-border p-2 text-sm text-danger-foreground"><p>Un ajout a été contesté. Vérifiez les ajustements avant de confirmer.</p><ul>{row.contests.map((contest,index)=><li key={index}>{formatSignedMad(contest.amountMinor)} · {contest.reason}</li>)}</ul></div>:null}
      <ol className="space-y-2">
        {row.history.map((entry,index)=><li key={`${entry.round}-${entry.action}-${index}`} className="break-words rounded-lg border p-3 text-sm">
          <p className="font-medium">{actions[entry.action]} · Comptage {entry.round}</p>
          <p className="text-muted-foreground">{entry.person} · {date(entry.occurredAt)}</p>
          {entry.countedMinor!==null&&entry.expectedMinor!==null?<p>Compté : {formatMad(entry.countedMinor)} · Attendu : {formatSignedMad(entry.expectedMinor)} · Écart : {formatSignedMad((BigInt(entry.countedMinor)-BigInt(entry.expectedMinor)).toString())}</p>:null}
          {entry.note?<p className="break-words">{entry.note}</p>:null}
        </li>)}
      </ol>
      {owner&&row.corrections?.length?<section className="space-y-2"><h3 className="font-semibold">Corrections après clôture</h3>{row.corrections.map(correction=><div key={correction.paymentId} className="rounded-lg border p-3 text-sm"><p>Annulation : {formatMad(correction.amountMinor)} · {date(correction.occurredAt)}</p><p>Argent rendu : {formatMad(correction.returnedMinor)}{correction.returnedAt?` · ${date(correction.returnedAt)}`:" · En attente"}</p><Link prefetch={false} className="underline" href={`/dashboard/cash-sessions?organization=${organizationId}&site=${siteId}&payment=${correction.paymentId}`}>Voir le paiement</Link></div>)}</section>:null}
      {owner&&row.handoverState==="awaiting"?<form onSubmit={e=>submit(e,row,"confirmed")}><Button type="submit" disabled={pending||blocked}>Argent reçu</Button></form>:null}
      {owner&&row.handoverState==="confirmed"?<form className="space-y-2" onSubmit={e=>submit(e,row,"reopened")}><label className="block text-sm">Motif de réouverture<Input name="note" required maxLength={500}/></label><Button type="submit" variant="outline" disabled={pending||blocked}>Rouvrir</Button></form>:null}
      {row.own&&canCollect&&row.handoverState==="reopened"?<form className="space-y-2" onSubmit={e=>submit(e,row,"counted")}><label className="block text-sm">Nouveau montant compté (MAD)<Input name="amount" inputMode="decimal" required/></label><Button type="submit" disabled={pending||blocked}>Valider le nouveau comptage</Button></form>:null}
      {row.own&&canCollect&&row.handoverState==="note"?<form className="space-y-2" onSubmit={e=>submit(e,row,"noted")}><label className="block text-sm">Motif de l’écart<Input name="note" required maxLength={500}/></label><Button type="submit" disabled={pending||blocked}>Enregistrer le motif</Button></form>:null}
    </article>)}
  </div>;
}

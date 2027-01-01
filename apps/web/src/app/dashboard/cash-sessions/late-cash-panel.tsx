"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMad, formatSignedMad, formatSiteDateTime } from "@/lib/format";
import { mutateCashSession } from "./actions";
import { minorFromMad, type CashLateOverview } from "./contracts";

type Command=Parameters<typeof mutateCashSession>[1];

function useCashUpdate(organizationId:string){
  const router=useRouter(),busy=useRef(false);
  const [pending,startTransition]=useTransition(),[message,setMessage]=useState<string|null>(null),[error,setError]=useState(false),[blocked,setBlocked]=useState(false);
  function submit(command:Command|null){
    if(busy.current||blocked)return;
    if(!command){setMessage("Vérifiez les informations.");setError(true);return;}
    busy.current=true;setMessage(null);setError(false);
    startTransition(async()=>{
      try{
        const result=await mutateCashSession(organizationId,command);
        if(!result.ok){setMessage(result.message);setError(true);if(result.uncertain)setBlocked(true);return;}
        setMessage("Action enregistrée.");router.refresh();
      }catch{setMessage("Résultat non confirmé. Rechargez la page.");setError(true);setBlocked(true);}
      finally{busy.current=false;}
    });
  }
  return {submit,disabled:pending||blocked,message,error};
}

export function ClosingTimeSetting({organizationId,siteId,time}:{organizationId:string;siteId:string;time:string}){
  const [value,setValue]=useState(time);
  const state=useCashUpdate(organizationId);
  return <form className="min-w-0 space-y-2" onSubmit={event=>{event.preventDefault();state.submit({kind:"closing-time",siteId,closingTime:value});}}>
    <label className="block text-sm">Heure de fermeture<Input type="time" value={value} onChange={event=>setValue(event.target.value)} required/></label>
    <Button disabled={state.disabled} type="submit" variant="outline">Enregistrer l’heure</Button>
    {state.message?<p role={state.error?"alert":"status"} className="text-sm">{state.message}</p>:null}
  </form>;
}

export function LateCashPanel({overview,organizationId,siteId,owner,timezone}:{overview:CashLateOverview;organizationId:string;siteId:string;owner:boolean;timezone:string}){
  const state=useCashUpdate(organizationId);
  const late=overview.sessions.filter(row=>row.late||row.exceptional);
  const send=(event:FormEvent<HTMLFormElement>,id:string,count:boolean)=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    if(count){const amountMinor=minorFromMad(String(data.get("amount")??""));state.submit(amountMinor===null?null:{kind:"exceptional",sessionId:id,action:"count",amountMinor});}
    else{const reason=String(data.get("reason")??"").trim();state.submit(reason?{kind:"exceptional",sessionId:id,action:"close",reason}:null);}
  };
  if(!late.length&&!overview.corrections.length)return null;
  return <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
    {state.message?<p role={state.error?"alert":"status"}>{state.message}</p>:null}
    {late.map(row=><article key={row.id} className="space-y-2 rounded-lg border p-3">
      <h2 className="break-words font-semibold">{row.person} · {row.late?"Caisse restée ouverte":"Clôture exceptionnelle"}</h2>
      {row.late?<p className="text-sm">Fermeture prévue : {formatSiteDateTime(row.deadline,timezone)}. La caisse reste ouverte. Le prochain encaissement sera enregistré dans cette même caisse, sans confirmation automatique.</p>:null}
      {owner&&row.exceptional?<>
        <p className="text-sm">L’accès a été retiré. Les paiements restent au nom de la personne qui les a encaissés.</p>
        {row.countedMinor===null?<form className="space-y-2" onSubmit={e=>send(e,row.id,true)}>
          <label className="block text-sm">Montant compté (MAD)<Input name="amount" inputMode="decimal" required/></label>
          <Button type="submit" disabled={state.disabled}>Clôture exceptionnelle · Compter</Button>
        </form>:row.expectedMinor===null?<p role="alert">Comptage indisponible. Rechargez la page.</p>:<form className="space-y-2" onSubmit={e=>send(e,row.id,false)}>
          <p>Compté : {formatMad(row.countedMinor)} · Attendu : {formatSignedMad(row.expectedMinor)} · Écart : {formatSignedMad((BigInt(row.countedMinor)-BigInt(row.expectedMinor)).toString())}</p>
          <label className="block text-sm">Motif de la clôture exceptionnelle<Input name="reason" required maxLength={500}/></label>
          <Button type="submit" disabled={state.disabled}>Clôturer avec le motif</Button>
        </form>}
      </>:null}
    </article>)}
    {overview.corrections.length?<div className="space-y-2">
      <h2 className="font-semibold">Corrections après clôture</h2>
      <p className="text-sm">Les comptages d’origine restent inchangés. Le revenu annulé et l’argent rendu sont deux opérations distinctes.</p>
      {overview.corrections.map(row=><article key={row.paymentId} className="space-y-1 rounded-lg border p-3 text-sm">
        <p>{formatSiteDateTime(row.occurredAt,timezone)} · Paiement annulé : {formatMad(row.amountMinor)}</p>
        <p>Argent rendu : {formatMad(row.returnedMinor)}{row.source==="drawer"?" · Caisse":row.source==="other"?" · Hors caisse":""}{row.returnedAt?` · ${formatSiteDateTime(row.returnedAt,timezone)}`:" · En attente"}</p>
        <Link prefetch={false} className="underline" href={`/dashboard/cash-sessions?organization=${organizationId}&site=${siteId}&payment=${row.paymentId}`}>Voir le paiement</Link>
      </article>)}
    </div>:null}
  </section>;
}

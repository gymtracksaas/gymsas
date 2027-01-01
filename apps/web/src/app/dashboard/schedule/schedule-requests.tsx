"use client";

import { useState,useRef,useEffect,useTransition,type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { formatSiteDateTime } from "@/lib/format";
import { loadSwapWeek, mutateSchedule } from "./actions";
import { monday,type ScheduleRequests,type Shift } from "./contracts";

const statuses={pending:"En attente",accepted:"Acceptée",refused:"Refusée",cancelled:"Retirée",stale:"Périmée"} as const;
const shiftLabel=(shift:Shift)=>`${shift.day} · ${shift.start}–${shift.end}`;
export function RequestComposer({organizationId,siteId,week,source,staff,shifts,sites,close}:{organizationId:string;siteId:string;week:string;source:Shift;staff:{id:string;name:string}[];shifts:Shift[];sites:readonly {id:string;name:string}[];close:()=>void}){
  const router=useRouter(),formRef=useRef<HTMLFormElement>(null),requestId=useRef<string|null>(null);
  const [pending,startTransition]=useTransition(),[blocked,setBlocked]=useState(false),[message,setMessage]=useState<string|null>(null);
  const [kind,setKind]=useState<"replacement"|"swap">("replacement"),[recipient,setRecipient]=useState(staff.find(x=>x.id!==source.staffId)?.id??"");
  const [start,setStart]=useState(source.start),[end,setEnd]=useState(source.end),[reason,setReason]=useState("");
  const [otherSite,setOtherSite]=useState(siteId),[otherWeek,setOtherWeek]=useState(week),[loaded,setLoaded]=useState<{siteId:string;week:string;shifts:Shift[];staff:{id:string;name:string}[]}|null>({siteId,week,shifts,staff});
  const [other,setOther]=useState("");
  useEffect(()=>{formRef.current?.focus();formRef.current?.scrollIntoView({block:"start"});},[]);
  const selected=loaded?.shifts.find(x=>`${x.id}:${x.day}`===other&&x.staffId!==source.staffId);
  function load(){
    setLoaded(null);setOther("");setMessage(null);
    startTransition(async()=>{
      const result=await loadSwapWeek(organizationId,otherSite,otherWeek);
      if(!result.ok){setMessage("Les horaires sont indisponibles.");return;}
      setLoaded({siteId:otherSite,week:otherWeek,shifts:result.week.schedule.shifts,staff:result.week.schedule.staff});
    });
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(blocked||pending||kind==="swap"&&!selected)return;
    requestId.current??=crypto.randomUUID();
    const body={id:requestId.current,kind,siteId,seriesId:source.seriesId,day:source.day,
      recipientId:kind==="swap"?selected?.staffId:recipient,
      ...(kind==="replacement"?{start,end}:{targetSiteId:loaded?.siteId,targetSeriesId:selected?.seriesId,targetDay:selected?.day}),
      ...(reason.trim()?{reason:reason.trim()}:{})};
    startTransition(async()=>{
      const result=await mutateSchedule(organizationId,"requests",body);
      if(!result.ok){setBlocked(result.uncertain);setMessage(result.message);if(!result.uncertain)requestId.current=null;return;}
      setMessage("Demande envoyée. L’horaire ne change qu’après acceptation.");setBlocked(true);router.refresh();
    });
  }
  return <form ref={formRef} tabIndex={-1} className="grid gap-3 rounded-lg border p-4" onSubmit={submit}>
    <h2 className="font-semibold">Proposer une modification · {shiftLabel(source)}</h2>
    <label>Type de demande<NativeSelect value={kind} onChange={e=>{setKind(e.target.value==="swap"?"swap":"replacement");setMessage(null);requestId.current=null;}}><option value="replacement">Se faire remplacer</option><option value="swap">Échanger</option></NativeSelect></label>
    {kind==="replacement"?<>
      <label>Collègue<NativeSelect value={recipient} onChange={e=>setRecipient(e.target.value)} required>{staff.filter(p=>p.id!==source.staffId).map(p=><option key={p.id} value={p.id}>{p.name==="Personnel"?`Personnel · ${p.id.slice(-6)}`:p.name}</option>)}</NativeSelect></label>
      <div className="grid gap-2 sm:grid-cols-2"><label>Début du remplacement<Input type="time" required value={start} onChange={e=>setStart(e.target.value)}/></label><label>Fin du remplacement<Input type="time" required value={end} onChange={e=>setEnd(e.target.value)}/></label></div>
    </>:<>
      <div className="grid gap-2 sm:grid-cols-2"><label>Site de l’échange<NativeSelect value={otherSite} onChange={e=>{setOtherSite(e.target.value);setLoaded(null);setOther("");}}>{sites.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</NativeSelect></label>
      <label>Semaine de l’échange<Input type="date" value={otherWeek} onChange={e=>{if(e.target.value)setOtherWeek(monday(e.target.value));setLoaded(null);setOther("");}}/></label></div>
      <Button type="button" variant="outline" disabled={pending||blocked} onClick={load}>Afficher les horaires</Button>
      <label>Horaire du collègue<NativeSelect value={other} disabled={!loaded} onChange={e=>setOther(e.target.value)} required><option value="">Choisir</option>{loaded?.shifts.filter(s=>s.staffId!==source.staffId).map(s=><option key={`${s.id}:${s.day}`} value={`${s.id}:${s.day}`}>{s.staffName} · {shiftLabel(s)}</option>)}</NativeSelect></label>
    </>}
    <label>Motif facultatif<Input value={reason} onChange={e=>setReason(e.target.value)} maxLength={500}/></label>
    {message?<p role="status">{message}</p>:null}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={blocked||pending||kind==="replacement"&&!recipient||kind==="swap"&&!selected}>Envoyer la demande</Button><Button type="button" variant="outline" onClick={close}>Fermer</Button></div>
    <Link className="underline" prefetch={false} href={`/dashboard/schedule?organization=${organizationId}&view=requests`}>Voir les demandes</Link>
  </form>;
}

export function ScheduleRequestsPanel({organizationId,items}:{organizationId:string;items:ScheduleRequests["items"]}){
  const router=useRouter(),[pending,startTransition]=useTransition(),[blocked,setBlocked]=useState(false),[message,setMessage]=useState<string|null>(null);
  function respond(id:string,action:"accept"|"refuse"|"cancel"){
    if(pending||blocked)return;
    startTransition(async()=>{
      const result=await mutateSchedule(organizationId,"requests/respond",{id,action});
      if(!result.ok){setMessage(result.message);setBlocked(result.uncertain);return;}
      setMessage(result.state==="stale"?"La demande est périmée. Le planning ou les accès ont changé.":"Réponse enregistrée.");router.refresh();
    });
  }
  if(!items.length)return <p role="status">Aucune demande de planning.</p>;
  return <div className="grid gap-3">
    {message?<p role="status">{message}</p>:null}
    {blocked?<Link href={`/dashboard/schedule?organization=${organizationId}&view=requests`}>Actualiser les demandes</Link>:null}
    {items.map(item=><article key={item.id} className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{item.kind==="replacement"?"Remplacement":"Échange"} · {statuses[item.state]}</h2>
      <p>{item.requesterName} → {item.recipientName}</p>
      <p>{item.source.siteName} · {item.source.day} · {item.source.start}–{item.source.end}</p>
      {item.target?<p>{item.target.siteName} · {item.target.day} · {item.target.start}–{item.target.end}</p>:null}
      {item.requestedFrom&&item.requestedUntil?<p>Remplacement demandé : {formatSiteDateTime(item.requestedFrom,item.source.zone)} – {formatSiteDateTime(item.requestedUntil,item.source.zone)}</p>:null}
      {item.appliedFrom&&item.appliedUntil?<p>Remplacement effectif : {formatSiteDateTime(item.appliedFrom,item.source.zone)} – {formatSiteDateTime(item.appliedUntil,item.source.zone)}</p>:null}
      {item.reason?<p className="break-words">{item.reason}</p>:null}
      {item.state==="pending"?<div className="flex flex-wrap gap-2">
        {item.sent?<Button disabled={pending||blocked} variant="outline" onClick={()=>respond(item.id,"cancel")}>Retirer</Button>:<>
          <Button disabled={pending||blocked} onClick={()=>respond(item.id,"accept")}>Accepter</Button>
          <Button disabled={pending||blocked} variant="outline" onClick={()=>respond(item.id,"refuse")}>Refuser</Button>
        </>}
      </div>:null}
    </article>)}
  </div>;
}

"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { formatMad, formatSignedMad } from "@/lib/format";
import { mutateCashSession } from "./actions";
import { minorFromMad, type CashSession, type SessionDetails } from "./contracts";

type Mutation=Parameters<typeof mutateCashSession>[1];
const card="min-w-0 space-y-3 rounded-xl border bg-card p-4";
const label="block space-y-1 text-sm font-medium";
const text=(data:FormData,name:string)=>String(data.get(name)??"");
function madInput(minor:string){const v=BigInt(minor);return `${v/BigInt(100)}.${(v%BigInt(100)).toString().padStart(2,"0")}`;}
function Pin({required}:{required:boolean}){return required?<label className={label}>Votre code de caisse<Input name="pin" type="password" inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" required/></label>:null;}
function amount(data:FormData,name:string){return minorFromMad(text(data,name));}
function LabelledAmount({name,caption,defaultValue}:{name:string;caption:string;defaultValue?:string}){return <label className={label}>{caption}<Input name={name} inputMode="decimal" autoComplete="off" required placeholder="0,00" defaultValue={defaultValue}/></label>;}

export function CashSessionPanel({organizationId,siteId,initial,owner,pinRequired,authorizationPayment}:{
  organizationId:string;siteId:string;initial:SessionDetails;owner:boolean;pinRequired:boolean;authorizationPayment:{id:string;amountMinor:string}|null;
}){
  const [result,setResult]=useState<CashSession|null>(null);
  const [message,setMessage]=useState<string|null>(null);
  const [error,setError]=useState(false);
  const [blocked,setBlocked]=useState(false);
  const [needOpening,setNeedOpening]=useState<string|null>(null);
  const [pending,startTransition]=useTransition();
  const busy=useRef(false);
  const request=useRef<{key:string;id:string}|null>(null);
  const state=result??initial;
  const ownerSessions=initial.ownerSessions.map(session=>result&&"id" in result&&"id" in session&&result.id===session.id?{...session,...result,canCancelOpening:result.state==="open"&&session.canCancelOpening}:session);
  const openSessions=ownerSessions.filter(s=>s.state==="open");
  const sessions=state.state==="open"&&!openSessions.some(x=>"id" in x&&x.id===state.id)?[{...state,person:"Moi",canCancelOpening:state.openingMinor!=="0"},...openSessions]:openSessions;

  function reject(value:string){setMessage(value);setError(true);}
  function key(data:unknown){const k=JSON.stringify(data);if(request.current?.key!==k)request.current={key:k,id:crypto.randomUUID()};return request.current.id;}
  function submit(event:FormEvent<HTMLFormElement>, make:(data:FormData)=>Mutation|null, reset=false){
    event.preventDefault();
    if(busy.current||blocked)return;
    const form=event.currentTarget,command=make(new FormData(form));
    const code=form.elements.namedItem("pin");
    if(code instanceof HTMLInputElement)code.value="";
    if(!command){reject("Vérifiez le montant et les informations.");return;}
    busy.current=true;setMessage(null);setError(false);
    startTransition(async()=>{
      try{
        const response=await mutateCashSession(organizationId,command);
        if(!response.ok){reject(response.message);if(response.uncertain)setBlocked(true);return;}
        const value=response.value;
        if(value.state==="empty"||value.state==="open"||value.state==="counted"||value.state==="closed"){
          setResult(value);setMessage(value.state==="counted"?"Comptage enregistré. Ajoutez le motif de l’écart.":value.state==="closed"?"Caisse clôturée.":"Fond initial enregistré.");
        }else if(value.state==="insufficient"){
          reject("Votre caisse ne contient pas assez d'argent");setResult(null);setNeedOpening(null);
        }else if(value.state==="needs_opening"){
          if(command.kind==="confirm")setNeedOpening(command.authorizationId);
          reject("Indiquez le fond initial de votre caisse.");
        }else{
          setResult(null);request.current=null;setNeedOpening(null);
          setMessage(value.state==="pending"?"Autorisation enregistrée. Le montant ne change qu’après la confirmation.":value.state==="confirmed"?"Argent rendu enregistré.":value.state==="revoked"?"Autorisation retirée.":"Action enregistrée.");
        }
        if(reset)form.reset();
      }catch{reject("Résultat non confirmé. Rechargez la page avant de continuer.");setBlocked(true);}
      finally{busy.current=false;}
    });
  }
  const disabled=pending||blocked;
  return <>
    {message?<p role={error?"alert":"status"} className={`rounded-lg border p-3 text-sm ${error?"border-danger-border bg-danger/20 text-danger-foreground":"border-success-border bg-success/20 text-success-foreground"}`}>{message}</p>:null}
    {blocked?<Link className="underline" href={`/dashboard/cash-sessions?organization=${organizationId}&site=${siteId}`} prefetch={false}>Recharger la caisse</Link>:null}
    <article className={card}>
      <h2 className="text-base font-semibold">{state.state==="empty"?"Préparer ma caisse":state.state==="open"?"Clôturer ma caisse":state.state==="closed"?"Caisse clôturée":"Résultat du comptage"}</h2>
      {state.state==="empty"?<>
        <p className="text-sm text-muted-foreground">Le premier mouvement ouvre votre caisse. Le fond initial est de 0 MAD par défaut.</p>
        <form className="space-y-3" onSubmit={e=>submit(e,d=>{const v=amount(d,"opening");return v===null?null:{kind:"opening",siteId,amountMinor:v};})}>
          <LabelledAmount name="opening" caption="Fond initial (MAD)" defaultValue={madInput(state.openingMinor)}/>
          <Button type="submit" disabled={disabled}>Enregistrer le fond initial</Button>
        </form>
      </>:state.state==="open"?<>
        <p className="text-sm">Fond initial : <strong>{formatMad(state.openingMinor)}</strong></p>
        <p className="text-sm text-muted-foreground">Comptez le contenu du tiroir. Le montant attendu ne sera visible qu’après validation, et le comptage ne pourra plus être modifié.</p>
        <form className="space-y-3" onSubmit={e=>submit(e,d=>{const v=amount(d,"count");return v===null?null:{kind:"count",sessionId:state.id,amountMinor:v};})}>
          <LabelledAmount name="count" caption="Montant compté (MAD)"/>
          <Button type="submit" disabled={disabled}>Valider mon comptage</Button>
        </form>
      </>:<>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div><dt className="text-sm text-muted-foreground">Compté</dt><dd className="font-semibold tabular-nums">{formatMad(state.countedMinor)}</dd></div>
          <div><dt className="text-sm text-muted-foreground">Attendu</dt><dd className="font-semibold tabular-nums">{formatMad(state.expectedMinor)}</dd></div>
          <div><dt className="text-sm text-muted-foreground">Écart</dt><dd className="font-semibold tabular-nums">{formatSignedMad(state.differenceMinor)}</dd></div>
        </dl>
        {state.state==="counted"?<form className="space-y-3" onSubmit={e=>submit(e,d=>{const note=text(d,"note").trim();return note?{kind:"note",sessionId:state.id,note}:null;})}>
          <label className={label}>Motif de l’écart<Input name="note" required maxLength={500}/></label>
          <Button type="submit" disabled={disabled}>Clôturer avec le motif</Button>
        </form>:<><p role="status">{state.note??"Aucun écart."}</p><Link className="underline" prefetch={false} href={`/dashboard/cash-sessions?organization=${organizationId}&site=${siteId}`}>Retour à ma caisse</Link></>}
      </>}
    </article>
    {sessions.length>0?<article className={card}>
      <h2 className="text-base font-semibold">Ajouter de l’argent</h2>
      <p className="text-sm text-muted-foreground">Uniquement de l’argent de la salle, hors des caisses déjà ouvertes. Cet ajout n’est pas un revenu.</p>
      <form className="space-y-3" onSubmit={e=>submit(e,d=>{
        const v=amount(d,"addition"),sessionId=text(d,"session"),giverId=text(d,"giver"),reason=text(d,"reason").trim();
        if(!sessionId||!giverId||!reason||v===null||v==="0")return null;
        const b={sessionId,giverId,amountMinor:v,reason,action:"added" as const};return {kind:"adjust",...b,requestId:key(b)};
      },true)}>
        <label className={label}>Caisse<NativeSelect name="session" className="w-full" required>{sessions.map(s=>"id" in s?<option key={s.id} value={s.id}>{s.person}</option>:null)}</NativeSelect></label>
        <label className={label}>Personne qui donne l’argent<NativeSelect name="giver" required className="w-full"><option value="">Choisir</option>{initial.people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></label>
        <LabelledAmount name="addition" caption="Montant (MAD)"/>
        <label className={label}>Motif<Input name="reason" required maxLength={500}/></label>
        <Button type="submit" disabled={disabled}>Enregistrer l’ajout</Button>
      </form>
      {(!owner&&state.state==="open"&&state.openingMinor!=="0")?<form className="space-y-2 border-t pt-3" onSubmit={e=>submit(e,d=>{
        const reason=text(d,"reason").trim();if(!reason)return null;
        const b={sessionId:state.id,action:"cancelled_opening" as const,reason};return {kind:"adjust",...b,requestId:key(b)};
      },true)}>
        <label className={label}>Motif d’annulation du fond initial<Input name="reason" required maxLength={500}/></label>
        <Button variant="outline" type="submit" disabled={disabled}>Annuler le fond initial</Button>
      </form>:null}
    </article>:null}
    {initial.adjustments.length>0?<article className={card}>
      <h2 className="font-semibold">Historique des ajouts</h2>
      {initial.adjustments.map(a=><div key={a.id} className="space-y-2 rounded-lg border p-3">
        <p className="break-words text-sm"><strong>{a.kind==="added"?"Ajout":a.kind==="contested"?"Contesté":"Annulé"} · {formatSignedMad(a.amountMinor)}</strong> · {a.giver}{a.contested?" · Contesté":""}</p>
        <p className="break-words text-sm">{a.reason} · Enregistré par {a.recorder} · {new Date(a.occurredAt).toLocaleString("fr-MA",{timeZone:"Africa/Casablanca"})}</p>
        {a.kind==="added"&&(owner||a.isGiver||a.canCancel)?<form className="space-y-2" onSubmit={e=>submit(e,d=>{
          const reason=text(d,"reason").trim(),action=text(d,"action")==="contested"?"contested":"cancelled_addition";
          if(!reason)return null;const b={sessionId:a.sessionId,relatedId:a.id,action,reason} as const;return {kind:"adjust",...b,requestId:key(b)};
        },true)}>
          <label className={label}>Action<NativeSelect name="action" className="w-full">
            {(a.canCancel)?<option value="cancelled_addition">Annuler l’ajout</option>:null}
            {(owner||a.isGiver)?<option value="contested">Contester</option>:null}
          </NativeSelect></label>
          <label className={label}>Motif<Input name="reason" required maxLength={500}/></label>
          <Button type="submit" variant="outline" disabled={disabled}>Enregistrer</Button>
        </form>:null}
      </div>)}
    </article>:null}
    {owner&&authorizationPayment?<article className={card}>
      <h2 className="font-semibold">Autoriser un remboursement</h2>
      <p>À rendre : <strong>{formatMad(authorizationPayment.amountMinor)}</strong>. Choisissez le site et la personne qui rendra l’argent.</p>
      <form className="space-y-3" onSubmit={e=>submit(e,d=>{
        const staffMembershipId=text(d,"person");if(!staffMembershipId)return null;
        const b={paymentId:authorizationPayment.id,staffMembershipId,siteId,amountMinor:authorizationPayment.amountMinor};
        return {kind:"authorize",...b,requestId:key(b),pin:pinRequired?text(d,"pin"):undefined};
      },true)}>
        <label className={label}>Personne<NativeSelect name="person" required className="w-full"><option value="">Choisir</option>{initial.people.filter(p=>p.collects).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></label>
        <Pin required={pinRequired}/><Button type="submit" disabled={disabled}>Autoriser</Button>
      </form>
    </article>:null}
    <article className={card}>
      <h2 className="font-semibold">Argent à rendre</h2>
      {initial.returns.length===0?<p className="text-sm text-muted-foreground">Aucune autorisation pour ce site.</p>:initial.returns.map(a=><div key={a.id} className="space-y-2 rounded-lg border p-3">
        <p className="break-words font-medium">{a.memberName} · {a.memberCode} · {formatMad(a.amountMinor)}</p>
        <p className="text-sm text-muted-foreground">{a.state==="pending"?"En attente":a.state==="confirmed"?"Argent rendu":a.state==="revoked"?"Retirée":"À revoir"}{a.person?` · ${a.person}`:""}</p>
        <p className="text-sm text-muted-foreground">Autorisé le {new Date(a.authorizedAt).toLocaleString("fr-MA",{timeZone:"Africa/Casablanca"})}{a.authorizedBy?` par ${a.authorizedBy}`:""}{a.endedAt?` · Terminé le ${new Date(a.endedAt).toLocaleString("fr-MA",{timeZone:"Africa/Casablanca"})}`:""}</p>
        {a.state==="pending"&&a.own?<form className="space-y-3" onSubmit={e=>submit(e,d=>{
          const opening=needOpening===a.id?amount(d,"opening"):undefined;if(opening===null)return null;
          return {kind:"confirm",authorizationId:a.id,openingMinor:opening,pin:pinRequired?text(d,"pin"):undefined};
        },true)}>
          {needOpening===a.id?<LabelledAmount name="opening" caption="Fond initial (MAD)" defaultValue="0"/>:null}
          <Pin required={pinRequired}/><Button type="submit" disabled={disabled}>Argent rendu</Button>
        </form>:null}
        {a.state==="pending"&&owner?<form onSubmit={e=>submit(e,()=>({kind:"revoke",authorizationId:a.id}))}><Button type="submit" variant="outline" disabled={disabled}>Retirer l’autorisation</Button></form>:null}
      </div>)}
    </article>
    {owner?<article className={card}><h2 className="font-semibold">Caisses du site</h2>
      {ownerSessions.length===0?<p className="text-sm text-muted-foreground">Aucune session enregistrée.</p>:ownerSessions.map(s=>"id" in s?<div key={s.id} className="rounded-lg border p-3 text-sm">
        <p className="font-medium">{s.person} · {s.state==="open"?"Ouverte":s.state==="counted"?"Motif attendu":"Clôturée"}</p>
        <p>Fond initial : {formatMad(s.openingMinor)}</p>
        {s.state!=="open"?<p>Compté : {formatMad(s.countedMinor)} · Attendu : {formatMad(s.expectedMinor)} · Écart : {formatSignedMad(s.differenceMinor)}{s.note?` · ${s.note}`:""}</p>:null}
        <ul className="mt-2 space-y-1">
          {initial.movements.filter(m=>m.sessionId===s.id).map(m=><li key={m.id}>{m.kind==="received"?"Encaissement":"Argent rendu"} · {formatSignedMad(m.amountMinor)} · {m.person} · {new Date(m.occurredAt).toLocaleString("fr-MA",{timeZone:"Africa/Casablanca"})}</li>)}
          {initial.adjustments.filter(a=>a.sessionId===s.id).map(a=><li key={a.id}>{a.kind==="added"?"Ajout":a.kind==="contested"?"Contesté":"Annulation"} · {formatSignedMad(a.amountMinor)} · {a.giver} · {a.recorder} · {a.reason}</li>)}
        </ul>
        {s.canCancelOpening&&s.state==="open"?<form className="mt-3 space-y-2" onSubmit={e=>submit(e,d=>{
          const reason=text(d,"reason").trim();if(!reason)return null;
          const b={sessionId:s.id,action:"cancelled_opening" as const,reason};return {kind:"adjust",...b,requestId:key(b)};
        },true)}><label className={label}>Motif d’annulation du fond initial<Input name="reason" required maxLength={500}/></label><Button variant="outline" type="submit" disabled={disabled}>Annuler le fond initial</Button></form>:null}

      </div>:null)}
    </article>:null}
  </>;
}

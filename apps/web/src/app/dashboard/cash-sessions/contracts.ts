import { createResponseReaders, UUID } from "../deadlines/response-fields.ts";

const invalid = () => new Error("Réponse de caisse invalide");
const { record, string } = createResponseReaders({ record: invalid, field: invalid, date: invalid });
const minor = (value: unknown, signed = false) => {
  const n = string(value);
  if (!(signed ? /^-?(0|[1-9]\d{0,18})$/ : /^(0|[1-9]\d{0,18})$/).test(n)) throw invalid();
  return n;
};
const uuid = (value: unknown) => { const s=string(value); if (!UUID.test(s)) throw invalid(); return s; };
const optional = (value: unknown) => value === null ? null : string(value);
const boolean = (value: unknown) => { if (typeof value !== "boolean") throw invalid(); return value; };
function list(value: unknown): readonly unknown[] { if (!Array.isArray(value)) throw invalid(); return value; }

export type CashSession =
  | { state:"empty"; openingMinor:string }
  | { state:"open"; id:string; siteId:string; openedAt:string; openingMinor:string }
  | { state:"counted"|"closed"; id:string;siteId:string;openedAt:string;openingMinor:string; countedMinor:string;expectedMinor:string;differenceMinor:string;countedAt:string;closedAt:string|null;note:string|null };

export function parseCashSession(value: unknown): CashSession {
  const r=record(value), openingMinor=minor(r.openingMinor);
  if (r.state==="empty" || r.state==="open") {
    if ("expectedMinor" in r || "countedMinor" in r || "differenceMinor" in r) throw invalid();
    if(r.state==="empty") return {state:"empty",openingMinor};
    return {state:"open",id:uuid(r.id),siteId:uuid(r.siteId),openedAt:string(r.openedAt),openingMinor};
  }
  if(r.state!=="counted" && r.state!=="closed") throw invalid();
  return {state:r.state,id:uuid(r.id),siteId:uuid(r.siteId),openedAt:string(r.openedAt),openingMinor,
    countedMinor:minor(r.countedMinor),expectedMinor:minor(r.expectedMinor,true),differenceMinor:minor(r.differenceMinor,true),countedAt:string(r.countedAt),closedAt:optional(r.closedAt),note:optional(r.note)};
}

export type SessionDetails = CashSession & {
  lateOverview?:CashLateOverview;
  people:{id:string;name:string;collects:boolean}[];
  adjustments:{id:string;kind:string;amountMinor:string;reason:string;relatedId:string|null;occurredAt:string;giver:string;recorder:string;isGiver:boolean;sessionId:string;canCancel:boolean;contested:boolean}[];
  movements:{id:string;sessionId:string;kind:string;amountMinor:string;occurredAt:string;person:string}[];
  ownerSessions:(CashSession & {person:string;canCancelOpening:boolean})[];
  returns:{id:string;memberName:string;memberCode:string;amountMinor:string;authorizedAt:string;state:string;own:boolean;paymentId?:string;person?:string|null;siteId?:string;authorizedBy?:string;endedAt?:string|null}[];
};
export function parseSessionDetails(value: unknown): SessionDetails {
  const r=record(value);
  return {
    ...parseCashSession(value),
    ...(r.lateOverview==null?{}:{lateOverview:parseLateOverview(r.lateOverview)}),
    people:list(r.people).map(value=>{const a=record(value);return {id:uuid(a.id),name:string(a.name),collects:boolean(a.collects)};}),
    adjustments:list(r.adjustments).map(value=>{const a=record(value);return {id:uuid(a.id),kind:string(a.kind),amountMinor:minor(a.amountMinor,true),reason:string(a.reason),relatedId:optional(a.relatedId),
      occurredAt:string(a.occurredAt),giver:string(a.giver),recorder:string(a.recorder),isGiver:boolean(a.isGiver),sessionId:uuid(a.sessionId),canCancel:boolean(a.canCancel),contested:boolean(a.contested)};}),
    movements:list(r.movements).map(value=>{const a=record(value);return {id:uuid(a.id),sessionId:uuid(a.sessionId),kind:string(a.kind),amountMinor:minor(a.amountMinor,true),occurredAt:string(a.occurredAt),person:string(a.person)};}),
    ownerSessions:list(r.ownerSessions).map(value=>({...parseCashSession(value),person:string(record(value).person),canCancelOpening:boolean(record(value).canCancelOpening)})),
    returns:list(r.returns).map(value=>{const a=record(value);return {id:uuid(a.id),memberName:string(a.memberName),memberCode:string(a.memberCode),
      amountMinor:minor(a.amountMinor),authorizedAt:string(a.authorizedAt),state:string(a.state),own:boolean(a.own),
      ...(a.paymentId===undefined?{}:{paymentId:uuid(a.paymentId),person:optional(a.person),siteId:uuid(a.siteId),authorizedBy:string(a.authorizedBy),endedAt:optional(a.endedAt)})};}),
  };
}
export type CashCommandResult = {state:"insufficient"|"needs_opening"} | {state:"saved"|"pending"|"confirmed"|"revoked"|"invalidated";id:string};
export function parseCashCommand(value:unknown):CashCommandResult {
  const r=record(value);
  if(r.state==="insufficient"||r.state==="needs_opening")return {state:r.state};
  if(r.state==="saved"||r.state==="pending"||r.state==="confirmed"||r.state==="revoked"||r.state==="invalidated")return {state:r.state,id:uuid(r.id)};
  throw invalid();
}
export function minorFromMad(value:string):string|null {
  const normalized=value.trim().replace(",",".");
  if(!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(normalized))return null;
  const [whole, fraction=""]=normalized.split(".");
  const amount=BigInt(whole)*BigInt(100)+BigInt(fraction.padEnd(2,"0"));
  return amount<=BigInt("9223372036854775807")?amount.toString():null;
}

export function parseCashHandovers(value: unknown) {
  const r=record(value);
  const round=(value:unknown)=>{if(typeof value!=="number"||!Number.isSafeInteger(value)||value<1)throw invalid();return value;};
  const states=["awaiting","confirmed","reopened","note"] as const;
  const actions=["counted","noted","confirmed","reopened"] as const;
  const state=(value:unknown)=>{const found=states.find(s=>s===value);if(!found)throw invalid();return found;};
  const action=(value:unknown)=>{const found=actions.find(s=>s===value);if(!found)throw invalid();return found;};
  const items=list(r.items).map(value=>{
    const s=record(value);
    return {id:uuid(s.id),openedAt:string(s.openedAt),person:string(s.person),own:boolean(s.own),canCount:boolean(s.canCount),round:round(s.round),handoverState:state(s.handoverState),
      openingMinor:minor(s.openingMinor),addedMinor:minor(s.addedMinor,true),contested:boolean(s.contested),
      contests:list(s.contests).map(value=>{const c=record(value);return {amountMinor:minor(c.amountMinor,true),reason:string(c.reason)};}),
      ...(s.corrections===undefined?{}:{corrections:list(s.corrections).map(value=>{const c=record(value);return {paymentId:uuid(c.paymentId),occurredAt:string(c.occurredAt),amountMinor:minor(c.amountMinor),returnedMinor:minor(c.returnedMinor),returnedAt:optional(c.returnedAt),source:optional(c.source)};})}),
      history:list(s.history).map(value=>{
        const e=record(value);
        return {round:round(e.round),action:action(e.action),person:string(e.person),occurredAt:string(e.occurredAt),
          countedMinor:e.countedMinor===null?null:minor(e.countedMinor),expectedMinor:e.expectedMinor===null?null:minor(e.expectedMinor,true),note:optional(e.note)};
      })};
  });
  return {items,nextBefore:r.nextBefore===null?null:uuid(r.nextBefore)};
}
export type CashHandovers=ReturnType<typeof parseCashHandovers>;

function parseLateOverview(value:unknown){
  const r=record(value);
  return {closingTime:string(r.closingTime),sessions:list(r.sessions).map(value=>{
    const s=record(value);
    return {id:uuid(s.id),person:string(s.person),own:boolean(s.own),openedAt:string(s.openedAt),deadline:string(s.deadline),
      late:boolean(s.late),exceptional:boolean(s.exceptional),countedMinor:s.countedMinor===null?null:minor(s.countedMinor),
      expectedMinor:s.expectedMinor===null?null:minor(s.expectedMinor,true)};
  }),corrections:list(r.corrections).map(value=>{
    const c=record(value);
    return {sessionId:uuid(c.sessionId),paymentId:uuid(c.paymentId),occurredAt:string(c.occurredAt),amountMinor:minor(c.amountMinor),
      returnedMinor:minor(c.returnedMinor),returnedAt:optional(c.returnedAt),source:optional(c.source)};
  })};
}
export type CashLateOverview=ReturnType<typeof parseLateOverview>;

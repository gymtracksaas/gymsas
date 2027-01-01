"use server";

import { revalidatePath } from "next/cache";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { validUuid } from "../members/contracts";
import { parseCashCommand, parseCashSession, type CashCommandResult, type CashSession } from "./contracts";

type Mutation =
  | {kind:"opening";siteId:string;amountMinor:string}
  | {kind:"count";sessionId:string;amountMinor:string}
  | {kind:"note";sessionId:string;note:string}
  | {kind:"adjust";sessionId:string;requestId:string;action:"added"|"cancelled_opening"|"cancelled_addition"|"contested";giverId?:string;amountMinor?:string;relatedId?:string;reason:string}
  | {kind:"authorize";paymentId:string;staffMembershipId:string;siteId:string;requestId:string;amountMinor:string;pin?:string}
  | {kind:"confirm";authorizationId:string;openingMinor?:string;pin?:string}
  | {kind:"revoke";authorizationId:string}
  | {kind:"exceptional";sessionId:string;action:"count"|"close";amountMinor?:string;reason?:string}
  | {kind:"closing-time";siteId:string;closingTime:string}
  | {kind:"handover";sessionId:string;requestId:string;round:number;action:"confirmed"|"reopened"|"counted"|"noted";amountMinor?:string;note?:string};

type Result={ok:true;value:CashCommandResult|CashSession}|{ok:false;message:string;uncertain?:boolean};

export async function mutateCashSession(organizationId:string, command:Mutation):Promise<Result>{
  if(!validUuid(organizationId))return {ok:false,message:"Salle invalide."};
  const request=createCustomerApiRequester();
  const {kind,...body}=command;
  let path:string;
  let payload:unknown;
  let sessionWrite=false;
  switch(kind){
    case "opening": if(!validUuid(command.siteId))return {ok:false,message:"Site invalide."}; path=`/cash-sessions/sites/${command.siteId}/opening`;payload={amountMinor:command.amountMinor};sessionWrite=true;break;
    case "count": if(!validUuid(command.sessionId))return {ok:false,message:"Caisse invalide."}; path=`/cash-sessions/${command.sessionId}/count`;payload={amountMinor:command.amountMinor};sessionWrite=true;break;
    case "note": if(!validUuid(command.sessionId))return {ok:false,message:"Caisse invalide."}; path=`/cash-sessions/${command.sessionId}/note`;payload={note:command.note};sessionWrite=true;break;
    case "adjust": if(!validUuid(command.sessionId))return {ok:false,message:"Caisse invalide."}; path=`/cash-sessions/${command.sessionId}/adjustments`;payload={requestId:command.requestId,action:command.action,giverId:command.giverId,amountMinor:command.amountMinor,relatedId:command.relatedId,reason:command.reason};break;
    case "authorize": path="/cash-sessions/returns/authorize";payload=body;break;
    case "confirm": if(!validUuid(command.authorizationId))return {ok:false,message:"Autorisation invalide."};path=`/cash-sessions/returns/${command.authorizationId}/confirm`;payload={openingMinor:command.openingMinor,pin:command.pin};break;
    case "revoke": if(!validUuid(command.authorizationId))return {ok:false,message:"Autorisation invalide."};path=`/cash-sessions/returns/${command.authorizationId}/revoke`;payload={};break;
    case "exceptional": if(!validUuid(command.sessionId))return {ok:false,message:"Caisse invalide."};path=`/cash-sessions/${command.sessionId}/exceptional`;payload={action:command.action,amountMinor:command.amountMinor,reason:command.reason};sessionWrite=true;break;
    case "closing-time": if(!validUuid(command.siteId))return {ok:false,message:"Site invalide."};path=`/cash-sessions/sites/${command.siteId}/closing-time`;payload={closingTime:command.closingTime};break;
    case "handover": if(!validUuid(command.sessionId))return {ok:false,message:"Caisse invalide."};path=`/cash-sessions/${command.sessionId}/handover`;payload={requestId:command.requestId,round:command.round,action:command.action,amountMinor:command.amountMinor,note:command.note};break;
    default: return {ok:false,message:"Action invalide."};
  }
  const answer=await request.mutate<CashSession|CashCommandResult>({path,organizationId,method:"POST",body:payload,
    validateResponse:sessionWrite?parseCashSession:parseCashCommand});
  if(!answer.ok){
    if(answer.failure==="uncertain-mutation")return {ok:false,uncertain:true,message:"Résultat non confirmé. Rechargez la caisse avant de recommencer."};
    if(answer.code==="CASH_CODE_INVALID"||answer.code==="CASH_CODE_REQUIRED"||answer.code==="CASH_CODE_LOCKED")return {ok:false,message:"Code de caisse refusé ou indisponible."};
    return {ok:false,message:answer.failure==="forbidden"?"Accès refusé.":"Action refusée. Vérifiez les informations et réessayez."};
  }
  revalidatePath("/dashboard/cash-sessions");
  if(kind==="closing-time")revalidatePath("/dashboard/sites");
  return {ok:true,value:answer.data};
}

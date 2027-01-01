import { validTimestamp } from "./timestamp.ts";
export type CashShiftReminder = { id:string; siteId:string; site:string; end:string; zone:string };
export function readCashShiftReminders(value:unknown):CashShiftReminder[] | undefined {
  if(!Array.isArray(value))return undefined;
  const items:CashShiftReminder[]=[];
  for(const item of value){
    if(!item||typeof item!=="object"||typeof item.id!=="string"||typeof item.siteId!=="string"||typeof item.site!=="string"||typeof item.end!=="string"||!validTimestamp(item.end)||typeof item.zone!=="string")return undefined;
    items.push({id:item.id,siteId:item.siteId,site:item.site,end:item.end,zone:item.zone});
  }
  return items;
}

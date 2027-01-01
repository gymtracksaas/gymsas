export type Shift = {
  id: string;
  seriesId: string;
  staffId: string;
  staffName: string;
  day: string;
  start: string;
  end: string;
  weekly: boolean;
  needsReplacement: boolean;
  overlaps: { day: string; siteName: string; start: string; end: string }[];
};
export type Week = {
  schedule: {
    enabled: boolean;
    siteName: string;
    staff: { id: string; name: string }[];
    shifts: Shift[];
  };
  canEdit: boolean;
  canEditOwn?:boolean;
  actorStaffId?:string|null;
  canConfigure: boolean;
  exceptions?: { seriesId: string; day: string }[];
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid schedule");
  return value as Record<string, unknown>;
}
function str(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid schedule");
  return value;
}
function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid schedule");
  return value;
}
function list<T>(value: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error("Invalid schedule");
  return value.map(parse);
}
export function weekResponse(value: unknown): Week {
  const root = object(value),
    schedule = object(root.schedule);
  return {
    ...(root.exceptions === undefined
      ? {}
      : {
          exceptions: list(root.exceptions, (v) => {
            const x = object(v);
            return { seriesId: str(x.seriesId), day: str(x.day) };
          }),
        }),
    ...(root.canEditOwn===undefined?{}:{canEditOwn:bool(root.canEditOwn)}),
    ...(root.actorStaffId===undefined?{}:{actorStaffId:root.actorStaffId===null?null:str(root.actorStaffId)}),
    canEdit: bool(root.canEdit),
    canConfigure: bool(root.canConfigure),
    schedule: {
      enabled: bool(schedule.enabled),
      siteName: str(schedule.siteName),
      staff: list(schedule.staff, (v) => {
        const x = object(v);
        return { id: str(x.id), name: str(x.name) };
      }),
      shifts: list(schedule.shifts, (v) => {
        const x = object(v);
        return {
          id: str(x.id),
          seriesId: str(x.seriesId),
          staffId: str(x.staffId),
          staffName: str(x.staffName),
          day: str(x.day),
          start: str(x.start),
          end: str(x.end),
          weekly: bool(x.weekly),
          needsReplacement: bool(x.needsReplacement),
          overlaps: list(x.overlaps, (o) => {
            const y = object(o);
            return {
              day: str(y.day),
              siteName: str(y.siteName),
              start: str(y.start),
              end: str(y.end),
            };
          }),
        };
      }),
    },
  };
}
export function addDay(date: string, days: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function monday(date: string) {
  return addDay(date, -((new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7));
}
export function validMonday(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value &&
    monday(value) === value
  );
}
export function mutationResponse(value: unknown) {
  return object(value);
}

export function scheduleRequestsResponse(value:unknown){
  const root=object(value);
  const nullable=(v:unknown)=>v===null?null:str(v);
  const source=(value:unknown)=>{
    const s=object(value);
    return {siteId:str(s.siteId),siteName:str(s.siteName),zone:str(s.zone),staffName:str(s.staffName),day:str(s.day),start:str(s.start),end:str(s.end)};
  };
  return {items:list(root.items,value=>{
    const r=object(value);
    const kind=r.kind;
    if(kind!=="replacement"&&kind!=="swap")throw Error("Invalid request");
    const state=["pending","accepted","refused","cancelled","stale"] as const;
    const status=state.find(x=>x===r.state);
    if(!status)throw Error("Invalid request");
    return {id:str(r.id),kind,state:status,sent:bool(r.sent),requesterName:str(r.requesterName),recipientName:str(r.recipientName),
      reason:nullable(r.reason),createdAt:str(r.createdAt),requestedFrom:nullable(r.requestedFrom),requestedUntil:nullable(r.requestedUntil),
      appliedFrom:nullable(r.appliedFrom),appliedUntil:nullable(r.appliedUntil),source:source(r.source),target:r.target===null?null:source(r.target)};
  })};
}
export type ScheduleRequests=ReturnType<typeof scheduleRequestsResponse>;


export type ScheduleHistoryItem={id:string;at:string;personId:string;person:string;actor:string;siteId:string;site:string;day:string|null;seriesId:string|null;kind:string;oldStart:string|null;oldEnd:string|null;newStart:string|null;newEnd:string|null;reason:string|null;appliedFrom:string|null;appliedUntil:string|null;zone:string};
export function scheduleHistoryResponse(value:unknown):{items:ScheduleHistoryItem[];people:{id:string;name:string}[]}{
  const root=object(value);
  const nullable=(v:unknown)=>v==null?null:str(v);
  return {people:list(root.people,v=>{const p=object(v);return {id:str(p.id),name:str(p.name)};}),items:list(root.items,v=>{const i=object(v);return {
    id:str(i.id),at:str(i.at),personId:str(i.personId),person:str(i.person),actor:str(i.actor),siteId:str(i.siteId),site:str(i.site),
    day:nullable(i.day),seriesId:nullable(i.seriesId),kind:str(i.kind),oldStart:nullable(i.oldStart),oldEnd:nullable(i.oldEnd),
    newStart:nullable(i.newStart),newEnd:nullable(i.newEnd),reason:nullable(i.reason),appliedFrom:nullable(i.appliedFrom),appliedUntil:nullable(i.appliedUntil),zone:str(i.zone),
  };})};
}

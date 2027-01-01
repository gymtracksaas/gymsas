import assert from "node:assert/strict";
import test from "node:test";
import { minorFromMad, parseCashSession, parseCashCommand, parseSessionDetails, parseCashHandovers } from "./contracts.ts";
const id = "8e47a971-d396-4fa7-9263-2c5de60ebbf0";
const open = {state:"open",id,siteId:id,openedAt:"2026-12-31T09:00:00Z",openingMinor:"10000"};
test("blind cash count rejects any pre-count expected or counted values", () => {
  assert.deepEqual(parseCashSession(open),open);
  for (const key of ["expectedMinor","countedMinor","differenceMinor"]) {
    assert.throws(()=>parseCashSession({...open,[key]:"250000"}));
  }
  assert.deepEqual(parseCashCommand({state:"insufficient",balance:"10000"}),{state:"insufficient"});
  assert.deepEqual(parseSessionDetails({...open,people:[],returns:[],adjustments:[],movements:[],ownerSessions:[]}),{...open,people:[],returns:[],adjustments:[],movements:[],ownerSessions:[]});
});
test("French amount entry is exact and rejects ambiguous or invalid numbers",()=>{
  for(const [input,expected] of [["100,01","10001"],["0","0"],["2500.50","250050"],["1,001",null],["-1",null],["1e3",null],["1 000",null]]) assert.equal(minorFromMad(input),expected);
});

test("handover history retains signed historical values and rejects invalid states",()=>{
  const event={round:1,action:"counted",person:"Fatima",occurredAt:open.openedAt,countedMinor:"900",expectedMinor:"1000",note:"Écart"};
  const row={id,openedAt:open.openedAt,person:"Fatima",own:true,canCount:true,round:1,handoverState:"awaiting",openingMinor:"1000",addedMinor:"-100",contested:false,contests:[],history:[event]};
  assert.deepEqual(parseCashHandovers({items:[row],nextBefore:null}),{items:[row],nextBefore:null});
  assert.throws(()=>parseCashHandovers({items:[{...row,round:0}],nextBefore:null}));
  assert.throws(()=>parseCashHandovers({items:[{...row,handoverState:"unknown"}],nextBefore:null}));
});

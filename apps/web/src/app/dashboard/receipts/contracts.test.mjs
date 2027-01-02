import test from "node:test";
import assert from "node:assert/strict";
import { immediateReceipt, parseDetailedReceipt, detailedReceiptText, receiptPageValidator, isReceiptNumber } from "./contracts.ts";
import { isLongMessage, whatsappHref } from "../_components/member-message/link.ts";

const id="00000000-0000-4000-8000-000000000001";
const line=(kind,label,amountMinor,quantity=1,unitMinor=amountMinor)=>({kind,label,amountMinor,quantity,unitMinor,startsOn:null,endsOn:null});
const receipt={receiptNumber:"100",memberId:id,paymentId:id,memberName:"Salma",memberCode:"100",gymName:"Atlas",siteName:"Casa",collectorName:"Karim",
  planName:"Mensuel",periodStart:"2026-12-01",periodEnd:"2026-12-31",membershipFree:false,membershipPaid:true,namesCopiedOn:null,
  amountMinor:"30000",recordedAt:"2026-12-30T12:00:00Z",receivedAt:"2026-12-30T12:00:00Z",timezone:"Africa/Casablanca",cancelledAt:null,replacementNumber:null,phone:"+212612345678",
  lines:[line("membership","Mensuel","20000"),line("discount","Réduction","-5000"),line("insurance","Assurance","10000"),line("fee","Inscription","5000")]};
test("sums four saved lines, keeps the signed discount and puts cancellation first",()=>{
  const parsed=parseDetailedReceipt(receipt);
  const text=detailedReceiptText(parsed);
  assert.match(text,/200,00/);
  assert.match(text,/−50,00/);
  assert.match(text,/300,00/);
  const cancelled=detailedReceiptText(parseDetailedReceipt({...receipt,cancelledAt:receipt.recordedAt,replacementNumber:"101"}));
  assert.match(cancelled,/^Annulé/);
  assert.match(cancelled,/remplacement 101/);
  assert.throws(()=>parseDetailedReceipt({...receipt,amountMinor:"29999"}));
});
test("shows free membership dates as information and never adds it to fees",()=>{
  const value=parseDetailedReceipt({...receipt,membershipFree:true,membershipPaid:false,amountMinor:"15000",lines:receipt.lines.slice(2)});
  const text=detailedReceiptText(value);
  assert.match(text,/Abonnement gratuit/);
  assert.match(text,/01\/12\/2026/);
  assert.match(text,/150,00/);
});
test("bounds results to the requested number or selected member with monotonic cursor",()=>{
  assert.deepEqual(receiptPageValidator({number:"100"})({items:[receipt],nextBefore:null}).items.map(item=>item.receiptNumber),["100"]);
  assert.throws(()=>receiptPageValidator({number:"101"})({items:[receipt],nextBefore:null}));
  assert.throws(()=>receiptPageValidator({memberId:id})({items:[receipt,receipt],nextBefore:null}));
  for(const number of ["10","0100","2026-12-30","9223372036854775808"]) assert.equal(isReceiptNumber(number),false);
});
test("long text retains every saved line and is recognised for manual paste",()=>{
  const lines=Array.from({length:23},(_,i)=>line("fee",String(i)+" ü".repeat(110),"100"));
  const value=parseDetailedReceipt({...receipt,lines,amountMinor:"2300",membershipPaid:false});
  const text=detailedReceiptText(value);
  assert.ok(text.includes(lines.at(-1).label));
  assert.equal(isLongMessage(value.phone,text),true);
  assert.ok(whatsappHref(value.phone,"").length<100);
});
test("says in every language that the membership was not collected, only when it applies",()=>{
  const extras={membershipPaid:false,amountMinor:"15000",lines:receipt.lines.slice(2)};
  const text=(changes,language)=>detailedReceiptText(parseDetailedReceipt({...receipt,...extras,...changes}),language);
  assert.match(text({}),/^Abonnement : Non encaissé dans ce reçu$/m);
  assert.match(text({},"en"),/^Membership: Not collected in this receipt$/m);
  assert.match(text({},"darija"),/^Abonnement: Ma tkhellesch f had reçu$/m);
  for(const other of [text({membershipFree:true}),text({planName:null,periodStart:null,periodEnd:null}),detailedReceiptText(parseDetailedReceipt(receipt))])
    assert.doesNotMatch(other,/Non encaissé/);
});
test("a lifetime insurance says so, and a dated one shows both dates",()=>{
  const insured=(endsOn)=>detailedReceiptText(parseDetailedReceipt({...receipt,amountMinor:"10000",lines:[{...receipt.lines[2],startsOn:"2026-12-30",endsOn}]}));
  assert.match(insured(null),/30\/12\/2026 \(à vie\)/);
  assert.match(insured("2027-12-29"),/30\/12\/2026 – 29\/12\/2027/);
});
test("an immediate receipt read again after a cancellation starts with it",()=>{
  const snapshot={receiptNumber:"100",memberName:"Salma",memberCode:"100",memberFirstName:"Salma",memberLastName:null,gymName:"Atlas",siteName:"Casa",collectorName:"Karim",planName:null,periodStart:null,periodEnd:null,membershipFree:false,namesCopiedOn:null};
  const payment={memberId:id,paymentId:id,amountMinor:"5000",recordedAt:receipt.recordedAt,receivedAt:receipt.receivedAt,lines:[{kind:"fee",label:"Inscription",quantity:1,unitMinor:"5000",amountMinor:"5000"}]};
  assert.match(detailedReceiptText(immediateReceipt(snapshot,{...payment,cancelledAt:receipt.recordedAt}).detail),/^Annulé/);
  assert.doesNotMatch(detailedReceiptText(immediateReceipt(snapshot,payment).detail),/Annulé/);
});
test("translates the fixed line labels and keeps the names typed by the gym",()=>{
  const lines=[line("membership","Mensuel","20000"),line("discount","Réduction","-5000"),line("discount","Rentrée","-1000"),line("supplement","Supplément","1000"),line("insurance","Assurance","10000"),line("fee","Casier","5000")];
  const value=parseDetailedReceipt({...receipt,lines,timezone:"UTC",namesCopiedOn:"2026-12-31"});
  const text=(language,changes)=>detailedReceiptText({...value,...changes},language).replaceAll("\u00a0"," ");
  const printed=(language)=>text(language).split("\n").slice(5,11);
  assert.deepEqual(printed("en"),["Mensuel: 200,00 MAD","Discount: −50,00 MAD","Rentrée: −10,00 MAD","Extra charge: 10,00 MAD","Insurance: 100,00 MAD","Casier: 50,00 MAD"]);
  assert.deepEqual(printed("darija"),["Mensuel: 200,00 MAD","Tkhfid: −50,00 MAD","Rentrée: −10,00 MAD","Zyada: 10,00 MAD","Assurance: 100,00 MAD","Casier: 50,00 MAD"]);
  assert.equal(text("fr"),[
    "Reçu d’encaissement n° 100","Atlas · Casa","Membre : Salma (100)","Formule : Mensuel","Période : 01/12/2026 – 31/12/2026",
    "Mensuel : 200,00 MAD","Réduction : −50,00 MAD","Rentrée : −10,00 MAD","Supplément : 10,00 MAD","Assurance : 100,00 MAD","Casier : 50,00 MAD",
    "Montant : 300,00 MAD","Encaissé le : 30/12/2026 12:00:00","Encaissé par : Karim","Noms repris le : 31/12/2026",
  ].join("\n"));
  for(const [language,word] of [["fr","Annulé"],["darija","Lkhlass tlgha"],["en","Cancelled"]])
    assert.ok(text(language,{cancelledAt:receipt.recordedAt}).startsWith(word+" — "));
});

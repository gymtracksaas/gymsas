import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import "../../../../../test-support/page-render.mjs";

const { MessageBody } = await import("./message-body.tsx");
const { newMessageDraft } = await import("./sent-question.ts");
const { collectionReceipt } = await import("../../deadlines/collection-receipt.ts");
const { ReceiptSummaryCard } = await import("../../deadlines/receipt-summary.tsx");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const person = { membershipId: id(1), memberId: id(2), siteId: id(3), name: "Amina Idrissi", firstName: "Amina", memberCode: "124", phone: "+212612345678" };
const reminder = { ...person, facts: { purpose: "reminder", periodId: null, dateKind: "membership-end", status: "current", ended: false, endDate: "2026-12-30", dueDate: null, amountMinor: null } };
const receipt = {
  membershipId: id(1), paymentId: id(4), exempt: false,
  member: { id: id(2), firstName: "Amina", lastName: "Idrissi", phone: person.phone, memberCode: "124", memberNumber: "GT-000124" },
  site: { id: id(3), name: "Centre" }, plan: { id: id(5), name: "Mensuel", durationMonths: 1 },
  startDate: "2026-12-01", endDate: "2026-12-31", nextPaymentDate: "2027-01-01", amountMinor: "20000", currency: "MAD", recordedAt: "2026-12-01T09:00:00.000Z",
};
const facts = { purpose: "receipt", paymentId: id(4), status: "valid", startDate: "2026-12-01", endDate: "2026-12-31" };
const paid = { ...person, facts, receipt, operation: "registration", timeZone: "Africa/Casablanca" };
const read = (items = [], status = "ready") => ({ status, items, retry() {} });
const nothing = () => {};

function show(subject, savedTexts, draft = {}) {
  const html = renderToStaticMarkup(createElement(MessageBody, {
    draft: { ...newMessageDraft("fr", () => id(9)), ...draft },
    onAccessRefused: nothing, onDenied: nothing, onDraft: nothing, onLeave: null, onPhoneChange: nothing,
    revision: null, savedTexts, subject,
    scope: { organizationId: id(10), organizationName: "Atlas Gym", editableSiteIds: [] },
  }));
  const texts = Object.fromEntries([...html.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([^<]*)<\/textarea>/g)].map(([, name, value]) => [name, value]));
  const canOpen = !/<button[^>]*disabled=""[^>]*>Ouvrir WhatsApp</.test(html);
  return { html, texts, canOpen };
}

test("no text can be sent while the texts of the gym are loading", () => {
  const { html, texts, canOpen } = show(reminder, read([], "loading"));
  assert.match(html, /Chargement du message…/);
  assert.deepEqual([texts, canOpen], [{}, false]);
});

test("the text of the gym is filled with the details of the member", () => {
  const { texts, canOpen } = show(reminder, read([{ message: "ending", language: "fr", body: "Salut {prenom} ({code}), fin le {date} chez {salle} 💪", closing: null }]));
  assert.deepEqual([texts, canOpen], [{ message: "Salut Amina (124), fin le 30/12/2026 chez Atlas Gym 💪" }, true]);
  assert.match(show(reminder, read()).texts.message, /^Bonjour Amina, votre abonnement chez Atlas Gym se termine le 30\/12\/2026/);
});

test("a failed read uses the default text, offers a retry and keeps typed words", () => {
  const failed = show(reminder, read([], "failed"));
  assert.match(failed.html, /role="alert">Les textes de votre salle n’ont pas pu être chargés\. Voici le texte par défaut\./);
  assert.match(failed.html, /aria-label="Réessayer de charger les textes"/);
  assert.match(failed.texts.message, /^Bonjour Amina,/);
  for (const status of ["failed", "retrying", "ready"]) assert.equal(show(reminder, read([], status), { text: "Mes mots" }).texts.message, "Mes mots");
});

test("a missing detail gives an empty message and says which one is missing", () => {
  const { html, texts, canOpen } = show({ ...reminder, firstName: null }, read());
  assert.match(html, /Il manque le prénom\. Écrivez le message vous-même\./);
  assert.deepEqual([texts.message, canOpen], ["", false]);
  const written = show({ ...reminder, firstName: null }, read(), { text: "Bonjour" });
  assert.doesNotMatch(written.html, /Il manque/);
  assert.equal(written.canOpen, true);
});

test("a receipt keeps its amount, dates and number between both texts of the gym", () => {
  const { html, texts } = show(paid, read([{ message: "receipt", language: "fr", body: "Merci {prenom}", closing: "À bientôt chez {salle}" }]));
  assert.deepEqual(texts, { message: "Merci Amina", closing: "À bientôt chez Atlas Gym" });
  const lines = html.slice(html.indexOf('aria-label="Reçu ajouté au message"'), html.indexOf('name="closing"'));
  for (const fixed of [/200,00\sMAD/, /01\/12\/2026/, /31\/12\/2026/, new RegExp(id(4))]) assert.match(lines, fixed);
  assert.deepEqual(Object.keys(show(paid, read()).texts), ["message"]);
  assert.match(show(paid, read(), { text: "" }).html, new RegExp(id(4)), "an emptied introduction leaves the receipt");
});

test("a closure message names the new end date and opens WhatsApp", () => {
  const subject = { ...person, facts: { purpose: "closure", endDate: "2027-04-05" } };
  const { html, texts, canOpen } = show(subject, read([{ message: "closure", language: "fr", body: "Prolongé jusqu’au {date} pour {prenom}", closing: null }]));
  assert.deepEqual([texts.message, canOpen], ["Prolongé jusqu’au 05/04/2027 pour Amina", true]);
  assert.match(html, /Fermeture de la salle/);
  assert.match(html, /05\/04\/2027/);
  assert.match(show(subject, read()).texts.message, /^Bonjour Amina, votre abonnement chez Atlas Gym est prolongé jusqu’au 05\/04\/2027/);
});

test("a member saved with one name field is named in the receipt and welcome messages", () => {
  const saved = collectionReceipt({
    membership: { membershipId: id(1), siteId: id(3), member: { id: id(2), fullName: "Nouveau nom", firstName: "Nouveau nom", lastName: "" }, plan: receipt.plan, startDate: "2026-12-01", endDate: "2026-12-31" },
    target: { phone: person.phone, memberCode: "124", memberNumber: "GT-000124", site: "Centre" },
    payment: { id: id(4), amount: "20000", receivedAt: receipt.recordedAt, receiptSnapshot: {
      receiptNumber: "118", gymName: "Atlas Gym", siteName: "Centre", memberName: "Salma Idrissi", memberCode: "124", memberFirstName: null,
      memberLastName: null, collectorName: "Karim", planName: "Mensuel", periodStart: "2026-12-01", periodEnd: "2026-12-31", membershipFree: false, namesCopiedOn: null,
    } },
    period: { from: "2026-12-01", until: "2027-01-01" },
  });
  assert.deepEqual([saved.member.fullName, saved.member.firstName, saved.member.lastName], ["Salma Idrissi", "Salma Idrissi", ""]);
  const named = { ...paid, receipt: saved, name: saved.member.fullName, firstName: saved.member.firstName };
  assert.match(show(named, read()).texts.message, /Salma Idrissi/);
  assert.match(show({ ...person, facts, welcome: true, firstName: saved.member.firstName }, read()).texts.message, /^Bienvenue chez Atlas Gym, Salma Idrissi !/);
});

test("the welcome message has no receipt lines", () => {
  const { html, texts } = show({ ...person, facts, welcome: true }, read());
  assert.equal(texts.message, "Bienvenue chez Atlas Gym, Amina ! Votre code membre est 124. Bon entraînement !");
  assert.doesNotMatch(html, /Reçu ajouté au message|200,00/);
});

test("only the receipt of a registration offers the welcome message", () => {
  const card = (operation) => renderToStaticMarkup(createElement(ReceiptSummaryCard, { receipt, operation, timeZone: "Africa/Casablanca" }));
  assert.match(card("registration"), /Envoyer la bienvenue/);
  for (const operation of ["renewal", "late-payment"]) assert.doesNotMatch(card(operation), /Envoyer la bienvenue/, operation);
});

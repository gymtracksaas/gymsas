import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildMappedPreviewRows,
  hasRequiredNameMapping,
  importDraftErrorMessage,
  importDraftSelectionMessage,
  importErrorMessage,
  MEMBER_IMPORT_UNDO_REASON_LABELS,
  normalizeClientDate,
  normalizeClientPhone,
  validateImportDraftCancelResult,
  validateImportDraftCreated,
  validateImportDraftDetail,
  validateImportDraftList,
  validateImportDraftRowPatchResult,
  validateImportDraftSaved,
  validateImportDraftSelectionResult,
  validateImportInspectResponse,
  validateMemberImportResult,
  validateMemberImportUndoPreview,
} from "./contracts.ts";

describe("Member import web contracts (Issue #810)", () => {
  it("normalizes Moroccan phones without leading zero and dates consistently", () => {
    assert.equal(normalizeClientPhone("612345678"), "+212612345678");
    assert.equal(normalizeClientPhone("06 12 34 56 78"), "+212612345678");
    assert.equal(normalizeClientPhone("not-a-phone"), null);

    assert.equal(normalizeClientDate("15/03/2027"), "2027-03-15");
    assert.equal(normalizeClientDate("2027-03-15"), "2027-03-15");
    assert.equal(normalizeClientDate("15/03/27"), null);
    assert.equal(normalizeClientDate("03/15/2027"), null);
  });

  it("remaps preview rows live without splitting full names and combines first+last when mapped", () => {
    const rows = [
      {
        rowNumber: 2,
        cells: ["Fatima Zahra El Alami", "600000001", "15/03/2027"],
        normalized: { fullName: null, phone: null, email: null, planName: null, endDate: null },
        errors: [],
        hasFormula: false,
      },
    ];
    const remapped = buildMappedPreviewRows(rows, ["fullName", "phone", "endDate"]);
    assert.equal(remapped[0].normalized.fullName, "Fatima Zahra El Alami");
    assert.equal(remapped[0].normalized.phone, "+212600000001");
    assert.equal(remapped[0].normalized.endDate, "2027-03-15");
    assert.deepEqual(remapped[0].errors, []);
    assert.equal(hasRequiredNameMapping(["fullName", "phone", "endDate"]), true);
    assert.equal(hasRequiredNameMapping(["phone", "endDate"]), false);
  });

  it("maps every import error code to a clear French message and validates inspect payloads", () => {
    for (const code of [
      "IMPORT_FILE_TOO_LARGE",
      "IMPORT_FILE_EMPTY",
      "IMPORT_FILE_UNSUPPORTED_TYPE",
      "IMPORT_FILE_DAMAGED",
      "IMPORT_FILE_PASSWORD_PROTECTED",
      "IMPORT_FILE_UNPACKED_TOO_LARGE",
      "IMPORT_FILE_TOO_MANY_ROWS",
      "IMPORT_FILE_TIMEOUT",
    ]) {
      const msg = importErrorMessage(code);
      assert.ok(msg.length > 15, `Expected French message for ${code}`);
    }

    const valid = validateImportInspectResponse({
      siteId: "11111111-1111-4111-8111-111111111111",
      fileType: "xlsx",
      sheets: ["Membres"],
      selectedSheet: "Membres",
      headers: ["Nom complet"],
      suggestedMapping: ["fullName"],
      totalRows: 1,
      skippedEmptyRows: 0,
      formulaCellCount: 0,
      previewRows: [
        {
          rowNumber: 2,
          cells: ["Hamza"],
          normalized: { fullName: "Hamza", phone: null, email: null, planName: null, endDate: null },
          errors: [],
          hasFormula: false,
        },
      ],
    });
    assert.ok(valid !== null);
    assert.equal(validateImportInspectResponse({ bad: true }), null);
  });
});

describe("Member import draft web contracts (Issue #811)", () => {
  const draftId = "11111111-1111-4111-8111-111111111111";
  const siteId = "22222222-2222-4222-8222-222222222222";
  const counts = { total: 2, ready: 1, duplicate: 1, error: 0, skipped: 0, corrected: 0, selected: 1 };
  const summary = {
    id: draftId,
    siteId,
    siteName: "Marina",
    status: "draft",
    totalRows: 2,
    counts,
    savedOnPurpose: false,
    expiresAt: "2026-12-29T02:00:00.000Z",
    createdAt: "2026-12-28T02:00:00.000Z",
    updatedAt: "2026-12-28T02:00:00.000Z",
  };
  const duplicateRow = {
    rowNumber: 3,
    fullName: "Salma Groupe",
    phone: "+212600000500",
    unreadablePhone: null,
    email: null,
    unreadableEmail: null,
    planName: null,
    endDate: null,
    unreadableEndDate: null,
    state: "duplicate",
    errorCodes: [],
    duplicateMatches: [
      {
        kind: "row",
        rowNumber: 2,
        fullName: "Amina Groupe",
        phone: "+212600000500",
        samePhone: true,
        sameName: false,
      },
      {
        kind: "member",
        id: "33333333-3333-4333-8333-333333333333",
        memberCode: "M-0001",
        fullName: "Amina Groupe",
        firstName: "Amina",
        lastName: "Groupe",
        siteId,
        siteName: "Marina",
        samePhone: true,
        sameName: true,
        archived: false,
        membershipEndDate: "2027-03-15",
      },
    ],
    selected: false,
    wasCorrected: true,
  };

  it("validates draft detail with selected row numbers and duplicate matches", () => {
    const detail = validateImportDraftDetail({
      ...summary,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
      selectedRowNumbers: [2],
      rows: { items: [duplicateRow], page: 1, pageSize: 25, totalFiltered: 2, totalPages: 1, hasMore: false },
    });
    assert.ok(detail !== null);
    assert.deepEqual(detail.selectedRowNumbers, [2]);
    assert.equal(detail.rows.items[0].duplicateMatches.length, 2);
    assert.equal(validateImportDraftDetail({ ...summary, freePlaces: detail.freePlaces, rows: detail.rows }), null);
    assert.equal(validateImportDraftDetail({
      ...summary,
      freePlaces: detail.freePlaces,
      selectedRowNumbers: [1],
      rows: detail.rows,
    }), null);
    assert.equal(validateImportDraftDetail({
      ...summary,
      freePlaces: detail.freePlaces,
      selectedRowNumbers: [2],
      rows: { ...detail.rows, items: [{ ...duplicateRow, state: "unknown" }] },
    }), null);
  });

  it("validates draft list, creation, patch, selection, save and cancel payloads", () => {
    assert.ok(validateImportDraftList({ items: [summary], page: 1, pageSize: 25, total: 1, hasMore: false }) !== null);
    assert.ok(validateImportDraftCreated({
      ...summary,
      freePlaces: { memberLimit: null, membersUsed: 10, freePlaces: null },
      allReadySelected: true,
    }) !== null);
    assert.ok(validateImportDraftRowPatchResult({
      row: duplicateRow,
      affected: [duplicateRow],
      counts,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
      newlyReadyUnselected: [4],
    }) !== null);
    assert.equal(validateImportDraftRowPatchResult({
      row: duplicateRow,
      affected: [duplicateRow],
      counts,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
    }), null);
    assert.ok(validateImportDraftSelectionResult({
      counts,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
      selectedRowNumbers: [2],
    }) !== null);
    assert.equal(validateImportDraftSelectionResult({
      counts,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
    }), null);
    assert.ok(validateImportDraftDetail({
      ...summary,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
      selectedRowNumbers: [2],
      rows: {
        items: [{ ...duplicateRow, phone: null, unreadablePhone: "pas-un-numero" }],
        page: 1,
        pageSize: 25,
        totalFiltered: 1,
        totalPages: 1,
        hasMore: false,
      },
    }) !== null);
    assert.ok(validateImportDraftSaved({
      ...summary,
      savedOnPurpose: true,
      freePlaces: { memberLimit: 20, membersUsed: 3, freePlaces: 17 },
    }) !== null);
    assert.ok(validateImportDraftCancelResult({ draftId, counts }) !== null);
    assert.equal(validateImportDraftCancelResult({ draftId, counts: { ...counts, selected: -1 } }), null);
    assert.equal(validateImportDraftList({ bad: true }), null);
    const list = { items: [summary], page: 1, pageSize: 25, total: 1, hasMore: false };
    const older = validateImportDraftList(list);
    assert.equal(older?.teamCanPrepare, false);
    assert.equal(older?.items[0]?.prepared, false);
    const current = validateImportDraftList({ ...list, items: [{ ...summary, prepared: true }], teamCanPrepare: true });
    assert.equal(current?.teamCanPrepare, true);
    assert.equal(current?.items[0]?.prepared, true);
  });

  it("explains draft errors and the place limit in French without silently cutting rows", () => {
    assert.match(importDraftErrorMessage("IMPORT_DRAFT_EXPIRED"), /expiré/);
    assert.match(importDraftErrorMessage("IMPORT_DRAFT_CANCELLED"), /annulé/);
    assert.match(importDraftErrorMessage("IMPORT_DRAFT_NOT_EDITABLE"), /modifiable/);
    assert.match(importDraftErrorMessage("IMPORT_SELECTION_LIMIT_REACHED"), /places disponibles/);
    assert.match(importDraftErrorMessage("SERVICE_UNAVAILABLE"), /indisponible/);
    assert.match(importDraftErrorMessage(undefined), /réessayez/);
    assert.match(importDraftSelectionMessage({
      freePlaces: { memberLimit: null, membersUsed: 0, freePlaces: null },
      counts,
    }), /pas de limite/);
    assert.match(importDraftSelectionMessage({
      freePlaces: { memberLimit: 20, membersUsed: 0, freePlaces: 1 },
      counts: { ...counts, ready: 3 },
    }), /ne seront pas coupées automatiquement/);
  });
});

describe("Member import confirmation web contracts (Issue #812)", () => {
  const draftId = "11111111-1111-4111-8111-111111111111";
  const siteId = "22222222-2222-4222-8222-222222222222";
  const previewCounts = { total: 20, ready: 20, duplicate: 0, error: 0, skipped: 0, corrected: 0, selected: 20 };
  const result = {
    draftId,
    siteId,
    siteName: "Marina",
    status: "importing",
    running: false,
    canContinue: true,
    blockedReason: null,
    confirmedAt: "2026-12-29T02:00:00.000Z",
    expiresAt: "2027-01-05T02:00:00.000Z",
    expired: false,
    previewCounts,
    counts: { imported: 15, refused: 0, skipped: 0, waiting: 5 },
    freePlaces: { memberLimit: 20, membersUsed: 20, freePlaces: 0 },
    refusedCsvAvailable: false,
  };

  it("validates importing, completed, blocked and expired results", () => {
    assert.deepEqual(validateMemberImportResult(result), result);
    const unlimited = {
      ...result,
      status: "imported",
      running: false,
      canContinue: false,
      counts: { imported: 18, refused: 2, skipped: 0, waiting: 0 },
      freePlaces: { memberLimit: null, membersUsed: 5, freePlaces: null },
      refusedCsvAvailable: true,
    };
    assert.deepEqual(validateMemberImportResult(unlimited), unlimited);
    for (const blockedReason of ["ORGANIZATION_NOT_ACTIVE", "MEMBER_LIMIT_REACHED", "IMPORT_EXPIRED"]) {
      assert.equal(validateMemberImportResult({ ...result, canContinue: false, blockedReason })?.blockedReason, blockedReason);
    }
    assert.equal(validateMemberImportResult({
      ...result,
      expired: true,
      blockedReason: "IMPORT_EXPIRED",
      canContinue: false,
      counts: { imported: 15, refused: 0, skipped: 0, waiting: 5 },
      previewCounts: { ...previewCounts },
    })?.expired, true);
  });

  it("rejects malformed results and unknown statuses or block reasons", () => {
    for (const invalid of [
      null, {}, { ...result, draftId: "x" }, { ...result, siteId: "x" }, { ...result, siteName: 3 },
      { ...result, status: "draft" }, { ...result, running: "no" }, { ...result, canContinue: 1 },
      { ...result, expired: null }, { ...result, refusedCsvAvailable: "yes" },
      { ...result, blockedReason: "LIMIT" }, { ...result, confirmedAt: "2026-12-29" },
      { ...result, expiresAt: "2027-01-05T02:00:00+01:00" },
      { ...result, previewCounts: { ...previewCounts, selected: -1 } },
      { ...result, previewCounts: { ...previewCounts, ready: "20" } },
      { ...result, counts: null }, { ...result, counts: { imported: 1, refused: 0, skipped: 0 } },
      { ...result, counts: { imported: 2001, refused: 0, skipped: 0, waiting: 0 } },
      { ...result, counts: { imported: 0, refused: -1, skipped: 0, waiting: 0 } },
      { ...result, counts: { imported: 0, refused: 0, skipped: 0.5, waiting: 0 } },
      { ...result, freePlaces: { memberLimit: 20, membersUsed: 0 } },
    ]) assert.equal(validateMemberImportResult(invalid), null, JSON.stringify(invalid));
  });

  it("explains an empty selection in French", () => {
    assert.match(importDraftErrorMessage("IMPORT_SELECTION_EMPTY"), /Sélectionnez au moins une ligne/);
  });
});

describe("Member import undo web contracts (Issue #814)", () => {
  const draftId = "11111111-1111-4111-8111-111111111111";
  const siteId = "22222222-2222-4222-8222-222222222222";
  const previewCounts = { total: 20, ready: 20, duplicate: 0, error: 0, skipped: 0, corrected: 0, selected: 20 };
  const result = {
    draftId,
    siteId,
    siteName: "Marina",
    status: "imported",
    running: false,
    canContinue: false,
    blockedReason: null,
    undo: { state: "available", availableUntil: "2026-12-30T10:00:00.000Z", removed: 0, kept: 0 },
    confirmedAt: "2026-12-29T02:00:00.000Z",
    expiresAt: "2027-01-05T02:00:00.000Z",
    expired: false,
    previewCounts,
    counts: { imported: 20, refused: 0, skipped: 0, waiting: 0 },
    freePlaces: { memberLimit: 20, membersUsed: 20, freePlaces: 0 },
    refusedCsvAvailable: false,
  };
  const undoMember = {
    memberCode: 100,
    fullName: "Amina B",
    savedAt: "2026-12-29T02:00:00.000Z",
    reason: "payment",
  };
  const preview = {
    state: "available",
    removable: 19,
    kept: 1,
    keptByReason: { payment: 1, archive: 0, move: 0, message: 0, group: 0, edit: 0 },
    members: [undoMember],
    hasMore: false,
  };

  it("keeps results without undo valid and validates every undo state", () => {
    const { undo, ...legacy } = result;
    assert.deepEqual(validateMemberImportResult(legacy), legacy);
    for (const [state, availableUntil] of [
      ["none", null], ["available", "2026-12-30T10:00:00.000Z"], ["started", "2026-12-30T10:00:00.000Z"], ["started", null], ["done", null],
    ]) {
      const value = { ...result, undo: { state, availableUntil, removed: 190, kept: 10 } };
      assert.deepEqual(validateMemberImportResult(value), value, state);
    }
    for (const invalid of [
      { ...result, undo: null },
      { ...result, undo: { state: "pending", availableUntil: null, removed: 0, kept: 0 } },
      { ...result, undo: { state: "available", availableUntil: null, removed: 0, kept: 0 } },
      { ...result, undo: { state: "none", availableUntil: "2026-12-30T10:00:00.000Z", removed: 0, kept: 0 } },
      { ...result, undo: { state: "done", availableUntil: null, removed: -1, kept: 0 } },
      { ...result, undo: { state: "done", availableUntil: null, removed: 0, kept: 2001 } },
      { ...result, undo: { state: "done", availableUntil: "2026-12-30T10:00:00.000+01:00", removed: 0, kept: 0 } },
    ]) assert.equal(validateMemberImportResult(invalid), null, JSON.stringify(invalid));
  });

  it("validates undo previews and pages of kept or removed members", () => {
    assert.deepEqual(validateMemberImportUndoPreview(preview), preview);
    assert.deepEqual(validateMemberImportUndoPreview({
      ...preview,
      state: "started",
      members: [{ ...undoMember, reason: null }],
      hasMore: true,
    }), {
      ...preview,
      state: "started",
      members: [{ ...undoMember, reason: null }],
      hasMore: true,
    });
    for (const reason of Object.keys(MEMBER_IMPORT_UNDO_REASON_LABELS)) {
      assert.equal(validateMemberImportUndoPreview({
        ...preview,
        members: [{ ...undoMember, reason }],
      })?.members[0].reason, reason);
    }
    for (const invalid of [
      null, {}, { ...preview, state: "expired" },
      { ...preview, removable: -1 }, { ...preview, kept: 2001 },
      { ...preview, keptByReason: { ...preview.keptByReason, payment: 1.5 } },
      { ...preview, keptByReason: { ...preview.keptByReason, unknown: 0 } },
      { ...preview, members: [{ ...undoMember, memberCode: 0 }] },
      { ...preview, members: [{ ...undoMember, fullName: "  " }] },
      { ...preview, members: [{ ...undoMember, savedAt: "2026-12-29" }] },
      { ...preview, members: [{ ...undoMember, reason: "unknown" }] },
      { ...preview, members: Array.from({ length: 51 }, () => undoMember) },
      { ...preview, hasMore: "no" },
    ]) assert.equal(validateMemberImportUndoPreview(invalid), null, JSON.stringify(invalid));
  });

  it("names each reason and explains the undo expiry in French", () => {
    assert.deepEqual(MEMBER_IMPORT_UNDO_REASON_LABELS, {
      payment: "Paiement ou abonnement ajouté",
      archive: "Archivé",
      move: "Changé de site",
      message: "Message envoyé",
      group: "Modifié par une action de groupe",
      edit: "Modifié",
    });
    assert.match(importDraftErrorMessage("IMPORT_UNDO_EXPIRED"), /24 heures/);
    assert.match(importDraftErrorMessage("BUSINESS_CONFLICT"), /Actualisez le résultat/);
    assert.match(importDraftErrorMessage("ORGANIZATION_NOT_ACTIVE"), /pas active/);
  });
});

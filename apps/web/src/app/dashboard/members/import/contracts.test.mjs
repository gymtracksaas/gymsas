import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildMappedPreviewRows,
  hasRequiredNameMapping,
  importErrorMessage,
  normalizeClientDate,
  normalizeClientPhone,
  validateImportInspectResponse,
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

import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { resolveScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import { sites } from '../database/schema/sites.schema.js';
import { suggestColumnMapping, type ImportTargetField } from './column-matcher.js';
import { readImportUpload } from './import-file.js';
import { buildImportTemplateCsv, buildImportTemplateXlsx } from './import-template.js';
import { MAX_PREVIEW_ROWS, type ImportFileType } from './reader/import-limits.js';
import { readSpreadsheet } from './reader/spreadsheet-reader.js';
import { normalizePreviewRow, type NormalizedPreviewRow } from './row-normalizer.js';

export type ImportTemplateFormat = 'xlsx' | 'csv';

export type ImportTemplateDownload = {
  bytes: Buffer;
  contentType: string;
  filename: string;
};

export type MemberImportInspectResponse = {
  siteId: string;
  fileType: ImportFileType;
  sheets: string[];
  selectedSheet: string;
  headers: string[];
  suggestedMapping: Array<ImportTargetField | null>;
  totalRows: number;
  skippedEmptyRows: number;
  formulaCellCount: number;
  previewRows: NormalizedPreviewRow[];
};

function parseTemplateFormat(raw: unknown): ImportTemplateFormat {
  if (raw === undefined || raw === null || raw === '') return 'xlsx';
  if (raw === 'xlsx' || raw === 'csv') return raw;
  invalidRequest();
}

function parseOptionalSheet(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || raw.length > 120) invalidRequest();
  return raw;
}

@Injectable()
export class MemberImportsService {
  constructor(private readonly gate: CredentialGateService) {}

  async downloadTemplate(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawFormat: unknown,
  ): Promise<ImportTemplateDownload> {
    const organizationId = organizationHeader(rawOrganizationId);
    const format = parseTemplateFormat(rawFormat);
    await this.gate.withAllowedIdentityRead(user, async (tx) => {
      const scope = await resolveScope(tx, user.id, organizationId);
      if (scope.role !== 'owner') {
        throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      }
      if (scope.organizationStatus !== 'active') {
        throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
      }
    });

    if (format === 'csv') {
      return {
        bytes: buildImportTemplateCsv(),
        contentType: 'text/csv; charset=utf-8',
        filename: 'modele-import-membres-gymtrack.csv',
      };
    }
    return {
      bytes: buildImportTemplateXlsx(),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: 'modele-import-membres-gymtrack.xlsx',
    };
  }

  async inspectFile(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawSiteId: unknown,
    rawSheet: unknown,
    request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
  ): Promise<MemberImportInspectResponse> {
    const organizationId = organizationHeader(rawOrganizationId);
    const siteId = uuid(rawSiteId);
    const requestedSheet = parseOptionalSheet(rawSheet);

    await this.gate.withAllowedIdentityRead(user, async (tx) => {
      const scope = await resolveScope(tx, user.id, organizationId);
      if (scope.role !== 'owner') {
        throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      }
      if (scope.organizationStatus !== 'active') {
        throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
      }
      const [site] = await tx
        .select({ id: sites.id })
        .from(sites)
        .where(and(eq(sites.organizationId, scope.organizationId), eq(sites.id, siteId)))
        .limit(1);
      if (!site) {
        throw new CustomerDomainError('NOT_FOUND');
      }
    });

    const upload = await readImportUpload(request);
    const parsed = readSpreadsheet(upload.bytes, {
      filename: upload.filename,
      sheet: requestedSheet,
    });
    const suggestedMapping = suggestColumnMapping(parsed.headers);
    const previewRows = parsed.rows
      .slice(0, MAX_PREVIEW_ROWS)
      .map((row) => normalizePreviewRow(row, suggestedMapping));

    return {
      siteId,
      fileType: parsed.fileType,
      sheets: parsed.sheets,
      selectedSheet: parsed.selectedSheet,
      headers: parsed.headers,
      suggestedMapping,
      totalRows: parsed.totalRows,
      skippedEmptyRows: parsed.skippedEmptyRows,
      formulaCellCount: parsed.formulaCellCount,
      previewRows,
    };
  }
}

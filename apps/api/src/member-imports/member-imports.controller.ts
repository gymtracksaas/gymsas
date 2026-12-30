import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { MemberImportDraftsService } from './member-import-drafts.service.js';
import { MemberImportsService } from './member-imports.service.js';
import { PreparedImportsService } from './prepared-imports.service.js';

@CustomerDomainHttp()
@Controller('member-imports')
export class MemberImportsController {
  constructor(
    private readonly imports: MemberImportsService,
    private readonly drafts: MemberImportDraftsService,
    private readonly prepared: PreparedImportsService,
  ) {}

  private privateNoStore(response: Response): void {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
  }

  @Get('template')
  @CredentialGateInService()
  async template(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Query('format') format: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.imports.downloadTemplate(user, organizationId, format);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return new StreamableFile(file.bytes, {
      type: file.contentType,
      length: file.bytes.length,
    });
  }

  @Post('inspect')
  @HttpCode(200)
  @CredentialGateInService()
  async inspect(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Query('siteId') siteId: unknown,
    @Query('sheet') sheet: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.imports.inspectFile(user, organizationId, siteId, sheet, request);
  }

  @Post('drafts')
  @HttpCode(201)
  @CredentialGateInTransaction()
  createDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Query('siteId') siteId: unknown,
    @Query('sheet') sheet: unknown,
    @Query('mapping') mapping: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.createDraft(user, organizationId, siteId, sheet, mapping, request);
  }

  @Get('drafts')
  @CredentialGateInService()
  async listDrafts(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Query('page') page: unknown,
    @Query('pageSize') pageSize: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    const list = await this.drafts.listDrafts(user, organizationId, page, pageSize);
    return { ...list, teamCanPrepare: this.prepared.enabled() };
  }

  @Get('drafts/:draftId')
  @CredentialGateInService()
  getDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Query('status') status: unknown,
    @Query('page') page: unknown,
    @Query('pageSize') pageSize: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.getDraft(user, organizationId, draftId, status, page, pageSize);
  }

  @Patch('drafts/:draftId/rows/:rowNumber')
  @HttpCode(200)
  @CredentialGateInTransaction()
  patchRow(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Param('rowNumber') rowNumber: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.patchRow(user, organizationId, draftId, rowNumber, body);
  }

  @Patch('drafts/:draftId/selection')
  @HttpCode(200)
  @CredentialGateInTransaction()
  updateSelection(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.updateSelection(user, organizationId, draftId, body);
  }

  @Post('drafts/:draftId/save')
  @HttpCode(200)
  @CredentialGateInTransaction()
  saveDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.saveDraft(user, organizationId, draftId);
  }

  @Post('drafts/:draftId/cancel')
  @HttpCode(200)
  @CredentialGateInTransaction()
  cancelDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.cancelDraft(user, organizationId, draftId);
  }

  @Post('drafts/:draftId/import')
  @HttpCode(200)
  @CredentialGateInTransaction()
  confirmImport(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.confirmImport(user, organizationId, draftId);
  }

  @Post('drafts/:draftId/continue')
  @HttpCode(200)
  @CredentialGateInTransaction()
  continueImport(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.continueImport(user, organizationId, draftId);
  }

  @Get('drafts/:draftId/result')
  @CredentialGateInTransaction()
  getImportResult(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.getImportResult(user, organizationId, draftId);
  }

  @Get('drafts/:draftId/undo-preview')
  @CredentialGateInTransaction()
  getImportUndoPreview(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Query('group') group: unknown,
    @Query('after') after: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.getImportUndoPreview(user, organizationId, draftId, group, after);
  }

  @Post('drafts/:draftId/undo')
  @HttpCode(200)
  @CredentialGateInTransaction()
  undoImport(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.privateNoStore(response);
    return this.drafts.undoImport(user, organizationId, draftId);
  }

  @Get('drafts/:draftId/refused.csv')
  @CredentialGateInService()
  async refusedRowsCsv(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Param('draftId') draftId: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.drafts.downloadRefusedRowsCsv(user, organizationId, draftId);
    this.privateNoStore(response);
    response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return new StreamableFile(Readable.from(file.chunks, { objectMode: false, highWaterMark: 64 * 1024 }), {
      type: file.contentType,
    });
  }
}

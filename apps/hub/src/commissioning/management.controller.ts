/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  DiscoveredCandidate,
  DiscoveryAdvertisementInput,
  DiscoveryProtocol,
} from '@haus/core';
import type { FastifyRequest } from 'fastify';
import { AuthGuard } from '../auth/auth.guard.js';
import { HubIntegrationEntryService } from './entries.js';
import { readInstalledCustomManifests } from './ha-flow/runtime-operations.js';
import { LanDiscoveryService } from './lan/scanner.js';
import { HubRepairsService } from './repairs.js';
import { CommissioningService } from './service.js';
import { HubUpdatesService } from './updates.js';

function resolveHomeId(req: FastifyRequest & { session?: { homeId?: string } }): string {
  const headerHome = req.headers['x-haus-home-id'] as string | undefined;
  if (headerHome && req.session?.homeId && headerHome !== req.session.homeId) {
    throw new ForbiddenException({ error: 'wrong_home' });
  }
  return headerHome ?? req.session?.homeId ?? process.env.HAUS_HOME_ID ?? 'home-default';
}

const SAFE_RUNTIME_UPDATE_ERRORS = new Set([
  'ha_flow_setup_in_progress',
  'hacs_runtime_update_in_progress',
  'hacs_update_in_progress',
  'ha_runtime_update_in_progress',
  'ha_runtime_update_not_offered',
  'ha_runtime_active_version_mismatch',
  'ha_runtime_update_requires_explicit_install',
  'nano_update_requires_explicit_install',
]);

@ApiTags('Integration Management')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api')
export class ManagementController {
  private readonly logger = new Logger(ManagementController.name);

  constructor(
    private readonly commissioning: CommissioningService,
    private readonly entries: HubIntegrationEntryService,
    private readonly repairs: HubRepairsService,
    private readonly updates: HubUpdatesService,
    @Optional() @Inject(LanDiscoveryService) private readonly lanDiscovery?: LanDiscoveryService,
  ) {}

  @Get('commissioning/integrations')
  @ApiOperation({ summary: 'List integration config entries, domain metadata, and discoveries' })
  async listIntegrations() {
    await this.commissioning.restorePersistedDiscoveryState();
    await this.commissioning.reconcileConfigured();
    const manifests = [
      ...this.commissioning.catalog.getCatalog().getAllManifests(),
      ...readInstalledCustomManifests(),
    ];
    const [entries, metadata] = await Promise.all([
      this.entries.listEntries(),
      this.entries.listIntegrationMetadata(manifests),
    ]);
    return {
      entries,
      metadata,
      domains: this.commissioning.flows.getAvailableDomains(),
      discoveries: this.commissioning.listDiscoveries(),
    };
  }

  @Post('commissioning/discoveries/scan')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Actively scan LAN for discoverable devices (mDNS, SSDP, HomeKit, ARP)',
  })
  async scanDiscoveries(@Body() body?: { timeoutMs?: number }) {
    const timeoutMs =
      typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
        ? body.timeoutMs
        : undefined;
    const discoveries = this.lanDiscovery
      ? await this.lanDiscovery.scan({ timeoutMs, assisted: true })
      : this.commissioning.listDiscoveries({ status: 'discovered' });
    return {
      scannedAt: new Date().toISOString(),
      discoveries,
    };
  }

  @Get('commissioning/discoveries/service-types')
  @ApiOperation({ summary: 'List mDNS and SSDP targets monitored by the integration catalog' })
  listDiscoveryServiceTypes() {
    return {
      serviceTypes: this.lanDiscovery
        ? this.lanDiscovery.collectCatalogZeroconfTypes()
        : ['_services._dns-sd._udp.local.'],
      ssdpTargets: this.lanDiscovery
        ? this.lanDiscovery.collectCatalogSsdpTargets()
        : ['ssdp:all', 'upnp:rootdevice'],
    };
  }

  @Post('commissioning/discoveries/announcements/batch')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ingest a batch of LAN discovery advertisements from a host relay' })
  async ingestAnnouncementBatch(
    @Body() body?: { advertisements?: unknown; matchedOnly?: boolean },
  ) {
    if (!body || !Array.isArray(body.advertisements)) {
      throw new BadRequestException({ error: 'advertisements must be an array' });
    }
    const validProtocols = new Set<DiscoveryProtocol>([
      'zeroconf',
      'ssdp',
      'dhcp',
      'mqtt',
      'homekit',
      'bluetooth',
      'usb',
    ]);
    await this.commissioning.restorePersistedDiscoveryState();
    const matchedOnly = body.matchedOnly !== false;
    const batch = body.advertisements.slice(0, 250);
    const byId = new Map<string, DiscoveredCandidate>();
    let matched = 0;

    for (const item of batch) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const candidateInput = item as Partial<DiscoveryAdvertisementInput>;
      if (
        typeof candidateInput.protocol !== 'string' ||
        !validProtocols.has(candidateInput.protocol)
      ) {
        continue;
      }
      const adv = candidateInput as DiscoveryAdvertisementInput;
      if (matchedOnly && !this.commissioning.matchesAdvertisement(adv)) continue;
      matched += 1;
      const stored = this.commissioning.ingestDiscovery(adv);
      byId.set(stored.id, stored);
    }

    if (matched > 0) {
      await this.commissioning.reconcileConfigured();
    }
    return {
      received: batch.length,
      matched,
      candidates: Array.from(byId.values()).map((c) => this.commissioning.getDiscovery(c.id) ?? c),
    };
  }

  @Post('commissioning/entries/:entryId/reload')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reload an integration config entry' })
  async reloadEntry(@Param('entryId') entryId: string) {
    return this.entries.reloadEntry(entryId);
  }

  @Post('commissioning/entries/:entryId/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable or disable an integration config entry' })
  async disableEntry(@Param('entryId') entryId: string, @Body() body: { disabled?: boolean }) {
    const updated = await this.entries.setDisabled(entryId, body?.disabled !== false);
    if (!updated) throw new NotFoundException({ error: 'entry_not_found' });
    return updated;
  }

  @Delete('commissioning/entries/:entryId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete an integration config entry' })
  async deleteEntry(@Param('entryId') entryId: string) {
    const deleted = await this.entries.deleteEntry(entryId);
    if (!deleted) throw new NotFoundException({ error: 'entry_not_found' });
    return { deleted: true, entryId };
  }

  @Get('repairs')
  @ApiOperation({ summary: 'List active Hub repair issues' })
  async listRepairs() {
    const issues = await this.repairs.listIssues();
    return { issues };
  }

  @Post('repairs/:domain/:issueId/ignore')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ignore or unignore a repair issue' })
  async ignoreRepair(
    @Param('domain') domain: string,
    @Param('issueId') issueId: string,
    @Body() body: { ignore?: boolean },
  ) {
    const updated = await this.repairs.ignoreIssue(domain, issueId, body?.ignore !== false);
    if (!updated) throw new NotFoundException({ error: 'issue_not_found' });
    return updated;
  }

  @Post('repairs/issues/fix')
  @HttpCode(201)
  @ApiOperation({ summary: 'Start interactive repair flow for an issue' })
  async startRepairFix(
    @Req() req: FastifyRequest & { session?: { homeId?: string; clientId?: string } },
    @Body() body: { handler?: string; issue_id?: string; issueId?: string },
  ) {
    const handler = body?.handler;
    const issueId = body?.issue_id ?? body?.issueId;
    if (!handler || !issueId) {
      throw new BadRequestException({ error: 'handler_and_issue_id_required' });
    }
    try {
      return await this.repairs.startFixFlow({
        handler,
        issueId,
        homeId: resolveHomeId(req),
        userId: req.session?.clientId ?? 'local-user',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error && err.message ? err.message : 'repair_start_failed';
      this.logger.warn(`startRepairFix failed (${handler}/${issueId}): ${msg}`);
      throw new BadRequestException({ error: msg });
    }
  }

  @Get('repairs/issues/fix/:flowId')
  @ApiOperation({ summary: 'Get active repair fix flow step state' })
  async getRepairFix(
    @Req() req: FastifyRequest & { session?: { homeId?: string; clientId?: string } },
    @Param('flowId') flowId: string,
  ) {
    const step = await this.repairs.getFixFlow(flowId, {
      homeId: resolveHomeId(req),
      userId: req.session?.clientId ?? 'local-user',
    });
    if (!step) throw new NotFoundException({ error: 'flow_not_found' });
    return step;
  }

  @Post('repairs/issues/fix/:flowId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit repair fix step' })
  async submitRepairFix(
    @Req() req: FastifyRequest & { session?: { homeId?: string; clientId?: string } },
    @Param('flowId') flowId: string,
    @Body()
    body: { values?: Record<string, unknown>; nextStepId?: string } & Record<string, unknown>,
  ) {
    const { values, nextStepId, ...rest } = body ?? {};
    const stepValues = values && typeof values === 'object' ? values : rest;
    try {
      return await this.repairs.submitFixStep({
        flowId,
        homeId: resolveHomeId(req),
        userId: req.session?.clientId ?? 'local-user',
        values: stepValues,
        nextStepId,
      });
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : undefined;
      const msg =
        err instanceof Error && err.message ? err.message : (code ?? 'repair_step_failed');
      this.logger.warn(`submitRepairFix failed (${flowId}): ${msg}`);
      if (msg === 'flow_not_found' || code === 'UnknownFlow') {
        throw new NotFoundException({ error: 'flow_not_found' });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Delete('repairs/issues/fix/:flowId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an active repair fix flow' })
  cancelRepairFix(
    @Req() req: FastifyRequest & { session?: { homeId?: string } },
    @Param('flowId') flowId: string,
  ) {
    const ok = this.repairs.cancelFixFlow(flowId, { homeId: resolveHomeId(req) });
    if (!ok) throw new NotFoundException({ error: 'flow_not_found' });
    return { status: 'cancelled', flowId };
  }

  @Get('updates')
  @ApiOperation({
    summary: 'List updates across integrations, apps, Homebridge, Scrypted, and HACS',
  })
  async listUpdates(
    @Req() req: FastifyRequest & { session?: { clientRole?: string } },
    @Query('refresh') refresh?: string,
  ) {
    const response = await this.updates.listUpdates(refresh === '1' || refresh === 'true');
    return this.forUpdateRole(response, req.session?.clientRole);
  }

  @Post('updates/check')
  @HttpCode(200)
  @ApiOperation({ summary: 'Force refresh update check across all runtimes' })
  async checkUpdates(@Req() req: FastifyRequest & { session?: { clientRole?: string } }) {
    return this.forUpdateRole(await this.updates.listUpdates(true), req.session?.clientRole);
  }

  @Post('updates/install')
  @HttpCode(200)
  @ApiOperation({ summary: 'Install an available update by item id' })
  async installUpdate(
    @Req() req: FastifyRequest & { session?: { clientId?: string; clientRole?: string } },
    @Body()
    body: {
      id?: string;
      version?: string;
      expectedDigest?: string;
      activate?: boolean;
    },
  ) {
    if (typeof body?.id !== 'string' || !body.id)
      throw new BadRequestException({ error: 'update_id_required' });
    if (
      (body.id === 'runtime:ha-core' || body.id.startsWith('nano:')) &&
      req.session?.clientRole !== 'admin'
    ) {
      throw new ForbiddenException({ error: 'admin_required' });
    }
    let res: Awaited<ReturnType<HubUpdatesService['installUpdate']>>;
    try {
      res = await this.updates.installUpdate(body.id, req.session?.clientId ?? 'hub', {
        version: body.version,
        expectedDigest: body.expectedDigest,
        ...(body.id.startsWith('nano:') ? { admin: req.session?.clientRole === 'admin' } : {}),
        activate: body.activate,
      });
    } catch (error: unknown) {
      const code = error instanceof Error ? error.message : '';
      if (body.id === 'runtime:ha-core' && SAFE_RUNTIME_UPDATE_ERRORS.has(code)) {
        throw new BadRequestException({ error: code });
      }
      throw error;
    }
    if (res.status === 'error' || res.status === 'unsupported') {
      throw new BadRequestException(res);
    }
    return res;
  }

  @Post('updates/batch')
  @HttpCode(200)
  @ApiOperation({ summary: 'Install multiple updates sequentially with isolated rollback' })
  async installBatchUpdates(@Body() body: { ids?: readonly string[] }) {
    if (!Array.isArray(body?.ids) || body.ids.length === 0) {
      throw new BadRequestException({ error: 'update_ids_required' });
    }
    try {
      return await this.updates.installBatch(body.ids);
    } catch (error: unknown) {
      const code = error instanceof Error ? error.message : '';
      if (SAFE_RUNTIME_UPDATE_ERRORS.has(code)) throw new BadRequestException({ error: code });
      throw error;
    }
  }

  @Get('updates/operations')
  @ApiOperation({ summary: 'List durable HACS update operations' })
  async listUpdateOperations() {
    return { operations: await this.updates.listOperations() };
  }

  @Get('updates/operations/:operationId')
  @ApiOperation({ summary: 'Get a durable HACS update operation by id' })
  async getUpdateOperation(@Param('operationId') operationId: string) {
    const op = await this.updates.getOperation(operationId);
    if (!op) throw new BadRequestException({ error: 'operation_not_found' });
    return op;
  }

  private forUpdateRole<T extends { items: readonly { id: string; canInstall: boolean }[] }>(
    response: T,
    clientRole?: string,
  ): T {
    if (clientRole === 'admin') return response;
    return {
      ...response,
      items: response.items.map((item) =>
        item.id === 'runtime:ha-core' || item.id.startsWith('nano:')
          ? { ...item, canInstall: false }
          : item,
      ),
    };
  }

  @Post('hacs')
  @HttpCode(200)
  @ApiOperation({ summary: 'Execute a HACS repository management RPC command' })
  async handleHacsCommand(@Body() body: Record<string, unknown>) {
    if (!body || typeof body.type !== 'string' || !body.type.startsWith('hacs/')) {
      throw new BadRequestException({ error: 'invalid_hacs_command' });
    }
    try {
      return await this.updates.handleHacsCommand(body);
    } catch (err: unknown) {
      throw new BadRequestException({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

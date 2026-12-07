/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ServerDetail } from './ServerDetail';
import { ServerBackups } from './ServerBackups';
import { ClusterCoordinationPanel } from './cluster/ClusterCoordinationPanel';
import type { ClusterStatus } from './server-api';
import type { HomeServer } from '@haus/core/servers';

const server: HomeServer = {
  id: 'home-assistant',
  kind: 'home-assistant',
  name: 'Home Assistant',
  online: true,
  host: {
    sampledAt: new Date(100000).toISOString(),
    scope: 'host',
    hostname: null,
    platform: null,
    release: null,
    arch: null,
    uptimeSeconds: null,
    cpu: { model: 'Host CPU', logicalCores: null, usage: null, loadAverage: [null, 0.25] },
    memory: { totalBytes: null, usedBytes: null, availableBytes: null },
    swap: { supported: false, totalBytes: null, usedBytes: null },
    disks: [
      {
        id: 'disk',
        name: 'Data',
        kind: 'disk',
        physical: null,
        parentIds: [],
        parentId: null,
        mountpoint: null,
        filesystem: null,
        totalBytes: null,
        usedBytes: null,
        availableBytes: null,
        scope: 'host',
      },
    ],
    docker: { available: false, source: 'unavailable', containers: [] },
    pm2: { available: false, source: 'unavailable', processes: [] },
  },
  settings: { storageLimitBytes: null },
};
const render = (fresh: boolean) =>
  renderToStaticMarkup(
    createElement(ServerDetail, {
      server,
      history: [],
      admin: true,
      busy: false,
      fresh,
      now: 100000,
      onSaveLimit: async () => {},
      onToggle: () => {},
      onRemove: () => {},
    }),
  );
describe('nullable and last-known server detail', () => {
  it('renders a real partially unavailable host response without crashing or displaying null facts', () => {
    const markup = render(true);
    expect(markup).toContain('Core count unavailable');
    expect(markup).toContain('Load average 0.25');
    expect(markup).not.toContain('null logical cores');
    expect(markup).not.toContain('null · null');
    expect(markup).toContain('Disk');
    expect(markup).not.toContain('NaN');
    expect(markup).not.toContain('Physical disk');
    expect(markup).toContain('aria-label="Disks and volumes"');
  });
  it('labels cached details and disables storage mutation after the status connection is lost', () => {
    const markup = render(false);
    expect(markup).toContain('Last known status');
    expect(markup).toContain('Resource information is last known');
    expect(markup).toContain('Last sampled');
    expect(markup).not.toContain('>Connected<');
    expect(markup).not.toContain('Load average 0.25');
    expect(markup).toMatch(/<button[^>]*(?:disabled|aria-disabled="true")[^>]*>[^]*?Unlimited/);
  });

  it('renders NVR server detail with cluster panels even when cluster.backups is omitted by an older Hub', () => {
    const partialCluster: Omit<ClusterStatus, 'backups'> & { backups?: ClusterStatus['backups'] } =
      {
        optional: true,
        busy: false,
        sync: { enabled: true, authority: 'helper' },
        id: 'hub-pi',
        coordinatorId: 'hub-pi',
        role: 'coordinator',
        epoch: 1,
        fenced: false,
        nodes: [],
      };
    const nvrServer: HomeServer = {
      ...server,
      id: 'hub-pi',
      kind: 'hub',
      local: true,
      roles: ['coordinator', 'storage', 'stream'],
    };
    const act = async () => {};
    const markup = renderToStaticMarkup(
      createElement(ServerDetail, {
        server: nvrServer,
        history: [],
        admin: true,
        busy: false,
        fresh: true,
        now: 100000,
        onSaveLimit: async () => {},
        onToggle: () => {},
        onRemove: () => {},
        backups: createElement(
          Fragment,
          null,
          createElement(ClusterCoordinationPanel, {
            cluster: { ...partialCluster, backups: { items: [], busy: false } },
            admin: true,
            busy: false,
            act,
          }),
          createElement(ServerBackups, {
            cluster: partialCluster,
            admin: true,
            busy: false,
            act,
          }),
        ),
      }),
    );
    expect(markup).toContain('Home recovery');
    expect(markup).toContain('Your first configuration snapshot will appear shortly.');
    expect(markup).toContain('Cluster orchestration');
  });
});

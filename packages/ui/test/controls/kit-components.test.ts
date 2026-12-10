/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ActionMenu,
  AlertDialog,
  Button,
  Checkbox,
  Combobox,
  ContextMenu,
  createKgxUiTheme,
  Glass,
  KgxTabsView,
  KgxUiProvider,
  Input,
  LensController,
  LensOverlay,
  Modal,
  Progress,
  RadioGroup,
  SearchField,
  SegmentedControl,
  Select,
  Sheet,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSection,
  SidebarSeparator,
  SidebarTrigger,
  Slider,
  Stepper,
  Switch,
  TabBar,
  Toolbar,
  ToolbarTitle,
} from '@kgx/ui';
import { HausComponentStoryboard, HomeCategoryDock } from '../../src/index.js';
import { NativeIrHostAdapter } from '@kgx/renderer-mobile/compilers';
import { corners } from '@kgx/ir';
import { createLensMaterial } from '@kgx/theme-mizu';

const h = React.createElement;

describe('@haus/ui unified controls, physics, theme tokens, and cross-host rendering', () => {
  it('keeps @haus/ui source free of upstream brand naming', () => {
    const srcRoot = resolve(import.meta.dirname, '../../src');
    const collect = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...collect(full));
        else if (full.endsWith('.ts') || full.endsWith('.tsx')) out.push(full);
      }
      return out;
    };
    const files = collect(srcRoot);
    expect(files.length).toBeGreaterThan(80);
    for (const file of files) {
      expect(file.toLowerCase()).not.toContain('glisse');
      const content = readFileSync(file, 'utf8');
      expect(
        content.toLowerCase(),
        `${file} must not reference glisse inside @haus/ui`,
      ).not.toContain('glisse');
    }
  });

  it('preserves HomeCategoryDock Haus chrome while adding TabBar sliding selection & lens rail', () => {
    const html = renderToStaticMarkup(
      h(
        KgxUiProvider,
        { mode: 'dark' },
        h(HomeCategoryDock, {
          selected: 'lights',
          categories: [
            { id: 'climate', name: 'Climate', summary: '18.2°C' },
            { id: 'lights', name: 'Lights', summary: '5 on · 23 lights' },
            { id: 'security', name: 'Security', summary: '17 devices · 3 active' },
          ],
          onSelect: () => undefined,
        }),
      ),
    );
    expect(html).toContain('data-haus-category-layer="shared"');
    expect(html).toContain('data-haus-category-dock="shared"');
    expect(html).toContain('Your home');
    expect(html).toContain('id="category-lights"');
    expect(html).toContain('5 on · 23 lights');
    expect(html).toContain('data-haus-glass-rim="dock"');
  });

  it('renders the full unified component kit and Storyboard through DOM and NativeIrHostAdapter with Haus Liquid Glass shaders', () => {
    const buildSuite = () =>
      h(
        React.Fragment,
        null,
        h(
          Glass,
          { interactive: true },
          h(Button, { id: 'kit-btn', variant: 'glass', loading: true }, 'Save'),
        ),
        h(Switch, { id: 'kit-switch', checked: true, onCheckedChange: () => undefined }),
        h(Checkbox, {
          id: 'kit-checkbox',
          checked: true,
          label: 'Notify me',
          onCheckedChange: () => undefined,
        }),
        h(Slider, {
          id: 'kit-slider',
          value: 45,
          min: 0,
          max: 100,
          onValueChange: () => undefined,
        }),
        h(Stepper, {
          id: 'kit-stepper',
          value: 21,
          min: 16,
          max: 30,
          onValueChange: () => undefined,
        }),
        h(SegmentedControl, {
          id: 'kit-seg',
          value: 'day',
          items: [
            { value: 'day', label: 'Day' },
            { value: 'night', label: 'Night' },
          ],
          onValueChange: () => undefined,
        }),
        h(TabBar, {
          id: 'kit-tabs',
          value: 'home',
          items: [
            { value: 'home', label: 'Home' },
            { value: 'rooms', label: 'Rooms' },
          ],
          onValueChange: () => undefined,
        }),
        h(KgxTabsView, {
          selectedKey: 'a',
          onSelectionChange: () => undefined,
          items: [
            { id: 'a', label: 'Alpha', content: 'Alpha panel' },
            { id: 'b', label: 'Beta', content: 'Beta panel' },
          ],
        }),
        h(RadioGroup, {
          id: 'kit-radio',
          value: 'matter',
          items: [
            { value: 'matter', label: 'Matter' },
            { value: 'thread', label: 'Thread' },
          ],
          onValueChange: () => undefined,
        }),
        h(Select, {
          id: 'kit-select',
          value: 'living',
          items: [
            { value: 'living', label: 'Living Room' },
            { value: 'kitchen', label: 'Kitchen' },
          ],
          onValueChange: () => undefined,
        }),
        h(Progress, { id: 'kit-progress', value: 64, 'aria-label': 'Upload progress' }),
        h(Input, {
          id: 'kit-input',
          value: 'Evening',
          placeholder: 'Scene',
          onValueChange: () => undefined,
        }),
        h(SearchField, { id: 'kit-search', value: 'lamp', onValueChange: () => undefined }),
        h(Combobox, {
          id: 'kit-combo',
          open: true,
          value: 'hue',
          items: [
            { value: 'hue', label: 'Philips Hue' },
            { value: 'lutron', label: 'Lutron Caséta' },
          ],
          onValueChange: () => undefined,
        }),
        h(ActionMenu, {
          open: true,
          trigger: h(Button, { size: 'sm' }, 'Actions'),
          items: [
            { type: 'label', label: 'Device' },
            { label: 'Rename', onSelect: () => undefined },
            { type: 'separator' },
            { label: 'Remove', destructive: true, onSelect: () => undefined },
          ],
        }),
        h(
          ContextMenu,
          { items: [{ label: 'Duplicate', onSelect: () => undefined }] },
          h(Button, { size: 'sm' }, 'Right-click target'),
        ),
        h(
          Toolbar,
          { 'aria-label': 'Room actions' },
          h(ToolbarTitle, null, 'Bedroom'),
          h(Button, { size: 'sm' }, 'Edit'),
        ),
        h(AlertDialog, {
          open: true,
          title: 'Remove accessory?',
          description: 'This disconnects the accessory from your Hub.',
          actions: h(
            React.Fragment,
            null,
            h(Button, { size: 'sm' }, 'Cancel'),
            h(Button, { size: 'sm', destructive: true }, 'Remove'),
          ),
        }),
        h(
          Modal,
          { open: true, onOpenChange: () => undefined },
          h(
            Modal.Header,
            null,
            h(Modal.Close, null, 'Cancel'),
            h(Modal.Title, null, 'Scene Settings'),
            h(Modal.Action, { primary: true }, 'Done'),
          ),
          h(Modal.Body, null, 'Body content'),
          h(Modal.Footer, null, 'Footer content'),
        ),
        h(
          Sheet,
          { open: true, snapPoints: [0.5, 0.9], onOpenChange: () => undefined },
          'Sheet details',
        ),
        h(
          SidebarProvider,
          { defaultOpen: true },
          h(
            Sidebar,
            null,
            h(SidebarHeader, null, 'Haus'),
            h(
              SidebarContent,
              null,
              h(
                SidebarSection,
                null,
                h(SidebarGroupLabel, null, 'Spaces'),
                h(
                  SidebarGroupContent,
                  null,
                  h(
                    SidebarMenu,
                    null,
                    h(
                      SidebarMenuItem,
                      null,
                      h(SidebarMenuButton, { isActive: true }, 'Living Room'),
                      h(SidebarMenuBadge, null, '4'),
                    ),
                  ),
                ),
              ),
              h(SidebarSeparator, null),
            ),
            h(SidebarFooter, null, 'Connected'),
          ),
          h(SidebarInset, null, h(SidebarTrigger, null)),
        ),
      );

    const domHtml = renderToStaticMarkup(h(KgxUiProvider, { mode: 'dark' }, buildSuite()));
    expect(domHtml).toContain('kit-seg-day');
    expect(domHtml).toContain('kit-tabs-home');
    expect(domHtml).toContain('data-haus-glass-rim="pill"');
    expect(domHtml).not.toContain('inset 0 ');
    expect(domHtml).toContain('Remove accessory?');
    expect(domHtml).toContain('Scene Settings');
    expect(domHtml).toContain('Living Room');

    const storyboardHtml = renderToStaticMarkup(
      h(
        KgxUiProvider,
        { mode: 'dark' },
        h(HausComponentStoryboard, { rendererName: 'Test Host', onClose: () => undefined }),
      ),
    );
    expect(storyboardHtml).toContain('sb-tab-bar');
    expect(storyboardHtml).toContain('sb-spinner-md');

    const nativeHost = new NativeIrHostAdapter();
    const nativeHtml = renderToStaticMarkup(
      h(KgxUiProvider, { mode: 'dark', host: nativeHost }, buildSuite()),
    );
    expect(nativeHtml).not.toMatch(
      /<(div|span|button|input|textarea|select|option|section|form|svg)\b/i,
    );
    const records = nativeHost.takeRecords();
    const shaderRecords = records.filter((r) => r.shaders.length > 0);
    expect(shaderRecords.length).toBeGreaterThanOrEqual(5);
    for (const rec of shaderRecords) {
      expect(rec.shaders[0]?.shaderId).toBe('haus.liquid-glass.v1');
    }
  });

  it('positions moving glass lenses via GPU-composited DOM translate3d and untransformed native layout bounds', () => {
    const controller = new LensController();
    controller.show({ left: 184, top: -6, width: 120, height: 60, opacity: 0.94 });
    const mat = createLensMaterial(createKgxUiTheme('dark'));
    const renderLens = () =>
      renderToStaticMarkup(
        h(
          KgxUiProvider,
          { mode: 'dark' },
          h(LensOverlay, { controller, material: mat, corners: corners(999), rimRadiusPx: 999 }),
        ),
      );
    const lensHtml = renderLens();
    expect(lensHtml).toContain('translate3d(184px, -6px, 0)');
    expect(lensHtml).toContain('width:120px');
    expect(lensHtml).toContain('height:60px');

    controller.hide();
    expect(renderLens()).toContain('visibility:hidden');

    const dockHtml = renderToStaticMarkup(
      h(
        KgxUiProvider,
        { mode: 'dark' },
        h(HomeCategoryDock, {
          selected: null,
          categories: [{ id: 'lights', name: 'Lights', summary: '5 on' }],
          onSelect: () => undefined,
        }),
      ),
    );
    expect(dockHtml).toContain('contain:layout style');
    expect(dockHtml).toContain('data-haus-scroll-shadow="true"');
    expect(dockHtml).not.toContain('data-haus-ss-masked="true"');
  });
});

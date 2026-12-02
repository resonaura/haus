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
  createHausUiTheme,
  createSpring,
  Glass,
  HausComponentStoryboard,
  HausSpinner,
  HausTabsView,
  HausUiProvider,
  HomeCategoryDock,
  Input,
  LensController,
  LensOverlay,
  Modal,
  NativeIrHostAdapter,
  Progress,
  RadioGroup,
  resolveThemeCssVariables,
  rubberBand,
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
  SLIDER_SIZES,
  Slider,
  Spinner,
  Stepper,
  SWITCH_SIZES,
  Switch,
  TabBar,
  Theme,
  Toolbar,
  ToolbarTitle,
} from '../../src/index.js';
import { pillCorners } from '../../src/ir/geometry.js';
import { createLensMaterial, THUMB_SHADOWS } from '../../src/tokens/controls.js';

const h = React.createElement;

describe('@haus/ui unified controls, physics, theme tokens, and cross-host rendering', () => {
  it('integrates glass and control tokens into the unified Theme across dark, light, and presets', () => {
    const dark = createHausUiTheme('dark');
    const light = createHausUiTheme('light');
    const ocean = createHausUiTheme('dark', Theme.preset('ocean'));

    for (const token of [
      'glassRegular',
      'glassRegularActive',
      'glassClear',
      'glassField',
      'glassSidebar',
      'glassLens',
      'switchTrack',
      'switchOn',
      'sliderRail',
      'controlAccent',
      'segmentTrack',
      'segmentThumb',
      'segmentLabel',
      'tabSelection',
      'tabWell',
      'selectionHighlight',
      'placeholder',
      'separator',
      'focusRing',
    ] as const) {
      expect(dark.color(token)).toBeDefined();
      expect(light.color(token)).toBeDefined();
      expect(ocean.color(token)).toBeDefined();
    }

    const cssVars = resolveThemeCssVariables(Theme.preset('haus'), 'dark');
    expect(cssVars['--haus-switch-on']).toBeDefined();
    expect(cssVars['--haus-control-accent']).toBeDefined();
    expect(cssVars['--haus-tab-selection']).toBeDefined();

    expect(SWITCH_SIZES.md).toMatchObject({
      width: 62,
      height: 26,
      thumbWidth: 37,
      thumbHeight: 23,
      pad: 2,
      travel: 22.47,
    });
    expect(SLIDER_SIZES.md).toMatchObject({
      height: 40,
      trackHeight: 6,
      magnifiedTrackHeight: 8,
      thumbWidth: 36,
      thumbHeight: 24,
      thumbBoxWidth: 60,
      thumbBoxHeight: 40,
    });
  });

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

  it('converges analytical springs and applies rubber-band overshoot damping', () => {
    const values: number[] = [];
    const spring = createSpring(
      0,
      1000,
      80,
      (v) => {
        values.push(v);
      },
      () => false,
    );
    spring.set(24);
    expect(spring.target).toBe(24);
    spring.set(24, true);
    expect(spring.value).toBe(24);
    expect(values.length).toBeGreaterThanOrEqual(1);
    spring.stop();

    expect(rubberBand(0, 100)).toBe(0);
    expect(rubberBand(50, 100)).toBeGreaterThan(0);
    expect(rubberBand(50, 100)).toBeLessThan(50);
    expect(rubberBand(-50, 100)).toBe(-rubberBand(50, 100));
  });

  it('renders 8-spoke HausSpinner / Spinner across DOM and NativeIrHostAdapter', () => {
    expect(Spinner).toBe(HausSpinner);
    const domHtml = renderToStaticMarkup(
      h(
        HausUiProvider,
        { mode: 'dark' },
        h(Spinner, { id: 'sp-default' }),
        h(Spinner, { id: 'sp-custom', size: 14, color: '#34c759', label: 'Syncing hub' }),
      ),
    );
    expect(domHtml).toContain('id="sp-default"');
    expect(domHtml).toContain('role="progressbar"');
    expect(domHtml).toContain('aria-label="Syncing hub"');
    expect(domHtml).toContain('width:20px;height:20px');
    expect(domHtml).toContain('width:2.5px;height:6px;position:absolute;top:0px;left:8.75px');
    expect(domHtml).not.toContain('43.75%');
    expect(domHtml).toContain('width:14px;height:14px');
    expect(domHtml).toContain('rotate(45deg)');
    expect(domHtml).toContain('rotate(315deg)');
    expect(THUMB_SHADOWS.every((s) => !s.inset)).toBe(true);

    const nativeHost = new NativeIrHostAdapter();
    const nativeHtml = renderToStaticMarkup(
      h(
        HausUiProvider,
        { mode: 'dark', host: nativeHost },
        h(Spinner, { id: 'sp-native', size: 'lg' }),
      ),
    );
    expect(nativeHtml).not.toMatch(/<(div|span|svg)\b/i);
    const records = nativeHost.takeRecords();
    const root = records.find((r) => r.node.id === 'sp-native');
    expect(root).toBeDefined();
    for (const rec of records) {
      if (rec.node.style?.material?.kind === 'solid') {
        expect(rec.node.style.material.color.kind).not.toBe('current');
      }
    }
  });

  it('preserves HomeCategoryDock Haus chrome while adding TabBar sliding selection & lens rail', () => {
    const html = renderToStaticMarkup(
      h(
        HausUiProvider,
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
        h(HausTabsView, {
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

    const domHtml = renderToStaticMarkup(h(HausUiProvider, { mode: 'dark' }, buildSuite()));
    expect(domHtml).toContain('kit-seg-day');
    expect(domHtml).toContain('kit-tabs-home');
    expect(domHtml).toContain('data-haus-glass-rim="pill"');
    expect(domHtml).not.toContain('inset 0 ');
    expect(domHtml).toContain('Remove accessory?');
    expect(domHtml).toContain('Scene Settings');
    expect(domHtml).toContain('Living Room');

    const storyboardHtml = renderToStaticMarkup(
      h(
        HausUiProvider,
        { mode: 'dark' },
        h(HausComponentStoryboard, { rendererName: 'Test Host', onClose: () => undefined }),
      ),
    );
    expect(storyboardHtml).toContain('sb-tab-bar');
    expect(storyboardHtml).toContain('sb-spinner-md');

    const nativeHost = new NativeIrHostAdapter();
    const nativeHtml = renderToStaticMarkup(
      h(HausUiProvider, { mode: 'dark', host: nativeHost }, buildSuite()),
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
    const mat = createLensMaterial(createHausUiTheme('dark'));
    const renderLens = () =>
      renderToStaticMarkup(
        h(
          HausUiProvider,
          { mode: 'dark' },
          h(LensOverlay, { controller, material: mat, corners: pillCorners, rimRadiusPx: 999 }),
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
        HausUiProvider,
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

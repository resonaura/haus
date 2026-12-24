/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  areCategoryDockPropsEqual,
  CATEGORY_PILL_CORNERS,
  categoryLensCorners,
  categoryLensRimRadius,
} from '../src/components/category/filter.js';
import {
  DesktopTopbar,
  HomeCategoryBadges,
  HomeCategoryDock,
  resolvePersistentBarGlass,
  SidebarLayout,
} from '../src/components/index.js';
import { DEFAULT_LIQUID_GLASS_SETTINGS } from '@kgx/ir';
import { KgxUiProvider } from '@kgx/ui';
import { keepElementVisibleInScroll, scrollContainerTo, type KgxScrollHandle } from '@kgx/host';

describe('Unified DesktopTopbar, HomeCategoryDock, scrollTo, and sidebar without fold', () => {
  it('renders unified DesktopTopbar matching Electron styling without portable fork', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(DesktopTopbar, {
          homeName: 'Willow House',
          heading: 'Overview',
          demo: true,
          userName: 'Alex',
          notificationCount: 2,
          hasAttention: true,
          onSearch: () => undefined,
          onNotifications: () => undefined,
          onSettings: () => undefined,
        }),
      ),
    );

    expect(html).toContain('data-kgx-topbar="shared"');
    expect(html).toContain('data-kgx-topbar-profile="shared"');
    expect(html).toContain('min-height:61px');
    expect(html).toContain('DEMO HOME');
    expect(html).toContain('Willow House');
    expect(html).toContain('Overview');
    expect(html).toContain('border-top-left-radius:999px');
    // No mobile menu button when onOpenNavigation is omitted on desktop.
    expect(html).not.toContain('topbar-navigation');
  });

  it('renders sticky HomeCategoryDock with top-down progressive blur, All pill, divider, and categories', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(HomeCategoryDock, {
          categories: [
            { id: 'lights', name: 'Lights', summary: '3 on' },
            { id: 'climate', name: 'Climate', summary: '21.5°' },
            { id: 'servers', name: 'Servers', summary: 'Storage & services' },
          ],
          selected: 'lights',
          onSelect: () => undefined,
        }),
      ),
    );

    expect(html).toContain('data-haus-category-layer="shared"');
    expect(html).toContain('data-haus-category-dock="shared"');
    expect(html).toContain('data-haus-category-filter="shared"');
    expect(html).toContain('position:sticky');
    expect(html).toContain('top:0px');
    // Top-down progressive blur 3-layer masks matching Electron's home-overview.scss
    expect(html).toContain('blur(18px)');
    expect(html).toContain('blur(9px)');
    expect(html).toContain('blur(3px)');
    expect(html).toContain('linear-gradient(#000 20%, transparent 75%)');
    expect(html).toContain('home-category-divider');
    expect(html).toContain('Your home');
    expect(html).toContain('Servers');
    expect(html).toContain('aria-pressed="true"');
  });

  it('has a badge for every category on a phone, and nothing that sticks to the top', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'light', viewportWidth: 390, viewportHeight: 840 },
        React.createElement(HomeCategoryBadges, {
          categories: [
            { id: 'lights', name: 'Lights', summary: '3 on' },
            { id: 'servers', name: 'Servers', summary: 'Storage & services' },
          ],
          selected: 'lights',
          bleedX: 19,
          onSelect: () => undefined,
        }),
      ),
    );

    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(1);
    expect(html).toContain('id="category-servers"');
    expect(html).not.toContain('category-all');
    expect(html).not.toContain('position:sticky');
  });

  it('renders SidebarLayout without the removed collapse/fold button', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(
          SidebarLayout<'home' | 'servers'>,
          {
            items: [
              { id: 'home', label: 'Home', icon: 'house' },
              { id: 'servers', label: 'Servers', icon: 'server' },
            ],
            selected: 'home',
            onSelect: () => undefined,
          },
          React.createElement('div', null, 'Body'),
        ),
      ),
    );

    expect(html).toContain('sidebar-home');
    expect(html).toContain('sidebar-servers');
    expect(html).not.toContain('sidebar-toggle');
    expect(html).not.toContain('Collapse sidebar');
    expect(html).not.toContain('Expand sidebar');
  });

  it('scrollContainerTo and keepElementVisibleInScroll work on both GPUIX handles and DOM boxes', () => {
    const scrollTo = vi.fn();
    const scrollElementIntoView = vi.fn(() => true);
    const gpuiHandle: KgxScrollHandle = {
      scrollTo,
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 400,
      clientHeight: 60,
      scrollWidth: 900,
      scrollHeight: 60,
      scrollElementIntoView,
    };

    expect(scrollContainerTo(gpuiHandle, { top: 0, left: 0, behavior: 'instant' })).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });

    const target = { id: 42 };
    expect(
      keepElementVisibleInScroll(gpuiHandle, target, {
        axis: 'x',
        align: 'center',
        reducedMotion: false,
      }),
    ).toBe(true);
    expect(scrollElementIntoView).toHaveBeenCalledWith(target, {
      axis: 'x',
      align: 'center',
      behavior: 'smooth',
    });

    const domScrollTo = vi.fn();
    const domContainer = {
      scrollTo: domScrollTo,
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 300,
      clientHeight: 60,
      scrollWidth: 800,
      scrollHeight: 60,
      getBoundingClientRect: () => ({ left: 100, top: 70, width: 300, height: 60 }),
    };
    const domButton = {
      offsetWidth: 100,
      offsetHeight: 50,
      getBoundingClientRect: () => ({ left: 550, top: 75, width: 100, height: 50 }),
    };
    expect(
      keepElementVisibleInScroll(domContainer, domButton, {
        axis: 'x',
        align: 'center',
        reducedMotion: true,
      }),
    ).toBe(true);
    // left = 550 - 100 + 0 = 450; centered = 450 - (300 - 100) / 2 = 350
    expect(domScrollTo).toHaveBeenCalledWith({ left: 350, behavior: 'instant' });
  });

  it('scales persistent dock and topbar blur from sliderMode/blurPx without blurring the switching droplet', () => {
    const clearGlass = { ...DEFAULT_LIQUID_GLASS_SETTINGS, sliderMode: 0 };
    const defaultGlass = { ...DEFAULT_LIQUID_GLASS_SETTINGS, sliderMode: 0.5 };
    const frostedGlass = { ...DEFAULT_LIQUID_GLASS_SETTINGS, sliderMode: 1 };

    const clearResolved = resolvePersistentBarGlass(clearGlass, true);
    const defaultResolved = resolvePersistentBarGlass(defaultGlass, true);
    const frostedResolved = resolvePersistentBarGlass(frostedGlass, true);

    expect(clearResolved.blurRadius).toBe(0);
    expect(clearResolved.progressiveBlurRadius).toBe(18);
    expect(defaultResolved.blurRadius).toBeGreaterThan(20);
    expect(defaultResolved.progressiveBlurRadius).toBe(18);
    expect(frostedResolved.blurRadius).toBeCloseTo(64);
    expect(frostedResolved.progressiveBlurRadius).toBe(18);

    const clearDockHtml = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(HomeCategoryDock, {
          categories: [{ id: 'lights', name: 'Lights', summary: '3 on' }],
          selected: null,
          stickyTopPx: 49,
          liquidGlass: clearGlass,
          onSelect: () => undefined,
        }),
      ),
    );
    expect(clearDockHtml).not.toContain('blur(64px)');
    expect(clearDockHtml).not.toContain('blur(30px)');
    expect(clearDockHtml).not.toContain('backdrop-filter:blur(18px)');

    const frostedDockHtml = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(HomeCategoryDock, {
          categories: [{ id: 'lights', name: 'Lights', summary: '3 on' }],
          selected: null,
          liquidGlass: frostedGlass,
          onSelect: () => undefined,
        }),
      ),
    );
    expect(frostedDockHtml).toContain('blur(64px)');
    expect(frostedDockHtml).toContain('blur(18px)');

    const clearTopbarHtml = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(DesktopTopbar, {
          homeName: 'Willow House',
          heading: 'Overview',
          liquidGlass: clearGlass,
          underBlurHeightPx: 38,
          onSearch: () => undefined,
          onNotifications: () => undefined,
          onSettings: () => undefined,
        }),
      ),
    );
    expect(clearTopbarHtml).not.toContain('blur(24px)');
    // Progressive blur underneath DesktopTopbar anchors at top:0 (61 + 38 = 99px) without a seam
    expect(clearTopbarHtml).toContain('data-haus-topbar-blur="shared"');
    expect(clearTopbarHtml).toContain('height:99px');
    expect(clearTopbarHtml).toContain('blur(18px)');
    expect(clearTopbarHtml).toContain('blur(9px)');
    expect(clearTopbarHtml).toContain('blur(3px)');

    const frostedTopbarHtml = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', viewportWidth: 1280, viewportHeight: 840 },
        React.createElement(DesktopTopbar, {
          homeName: 'Willow House',
          heading: 'Overview',
          liquidGlass: frostedGlass,
          onSearch: () => undefined,
          onNotifications: () => undefined,
          onSettings: () => undefined,
        }),
      ),
    );
    expect(frostedTopbarHtml).toContain('blur(64px)');

    // Lifted switching droplet scales corner radius proportionally above resting pill
    const desktopLensCorners = categoryLensCorners(false);
    const compactLensCorners = categoryLensCorners(true);
    expect(desktopLensCorners.topLeft).toBeGreaterThan(CATEGORY_PILL_CORNERS.topLeft);
    expect(desktopLensCorners.topLeft).toBe(36);
    expect(categoryLensRimRadius(false)).toBe(35);
    expect(compactLensCorners.topLeft).toBe(34);
    expect(categoryLensRimRadius(true)).toBe(33);

    // Memo comparator must invalidate on sliderMode, saturation, and edgeWidth changes
    const baseProps = {
      categories: [{ id: 'lights', name: 'Lights', summary: '3 on' }],
      selected: null,
      liquidGlass: defaultGlass,
      onSelect: () => undefined,
    };
    expect(areCategoryDockPropsEqual(baseProps, { ...baseProps })).toBe(true);
    expect(
      areCategoryDockPropsEqual(baseProps, {
        ...baseProps,
        liquidGlass: { ...defaultGlass, sliderMode: 0.1 },
      }),
    ).toBe(false);
    expect(
      areCategoryDockPropsEqual(baseProps, {
        ...baseProps,
        liquidGlass: { ...defaultGlass, saturation: 1.8 },
      }),
    ).toBe(false);
    expect(
      areCategoryDockPropsEqual(baseProps, {
        ...baseProps,
        liquidGlass: { ...defaultGlass, edgeWidth: 20 },
      }),
    ).toBe(false);
  });
});

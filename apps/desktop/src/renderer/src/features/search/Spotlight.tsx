/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useEffect, useMemo, useState, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box, Pressable, Text, TextInput } from '@haus/ui';
import { Camera, ChevronRight, House, Lightbulb, Search, Shield, Tv, X, Zap } from 'lucide-react';
import type { HausAccessory, HausModel, HassEntity } from '../../model/types';
import { deviceDisplayName } from '@haus/ha/view/device-name';
import { scenePresentation } from '@haus/ha/view/scene-presentation';
import type { ServerDevicePreference } from '@haus/core/preferences';
import { ServerIcon } from '../../components/icons/ServerIcon';
import { useServers } from '../servers/useServers';
import { serverSearchItems } from '../servers/server-catalog';

export interface SpotlightAction {
  id: string;
  title: string;
  subtitle: string;
  keywords?: string;
  icon: ReactNode;
  onAction: () => void;
}

interface CategoryItem {
  id: string;
  name: string;
}
type Result = {
  id: string;
  title: string;
  subtitle: string;
  kind: 'device' | 'camera' | 'room' | 'category' | 'scene' | 'action' | 'server';
  icon: ReactNode;
  accessory?: HausAccessory;
  entity?: HassEntity;
  routeId?: string;
  action?: SpotlightAction;
  section?: string;
  serverId?: string;
  favorite?: boolean;
};

interface SpotlightProps {
  isOpen?: boolean;
  scope?: string;
  favorites?: string[];
  actions?: SpotlightAction[];
  demo?: boolean;
  serverDevices?: Record<string, ServerDevicePreference>;
  query: string;
  model: HausModel;
  categories: CategoryItem[];
  accessories: HausAccessory[];
  cameras: HassEntity[];
  scenes: HassEntity[];
  onQueryChange: (value: string) => void;
  onClose: () => void;
  onOpenAccessory: (accessory: HausAccessory) => void;
  onOpenCamera: (camera: HassEntity) => void;
  onOpenRoom: (roomId: string) => void;
  onOpenCategory: (categoryId: string) => void;
  onOpenScenes: () => void;
  onOpenServer?: (id: string) => void;
}

/** Retain the surface through exit; release its focus trap before a next dialog. */
export function Spotlight({ isOpen = true, ...props }: SpotlightProps) {
  const [present, setPresent] = useState(isOpen);
  useEffect(() => {
    if (isOpen) {
      setPresent(true);
      return;
    }
    const timer = setTimeout(() => setPresent(false), 180);
    return () => clearTimeout(timer);
  }, [isOpen]);
  return present ? (
    <SpotlightContent key={props.scope ?? 'session'} {...props} exiting={!isOpen} />
  ) : null;
}

function readRecent(scope: string): string[] {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(`haus:spotlight:${scope}`) ?? '[]');
    return Array.isArray(data)
      ? data.filter((item): item is string => typeof item === 'string').slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

function SpotlightContent({
  query,
  model,
  categories,
  accessories,
  cameras,
  scenes,
  onQueryChange,
  onClose,
  onOpenAccessory,
  onOpenCamera,
  onOpenRoom,
  onOpenCategory,
  onOpenScenes,
  onOpenServer,
  scope = 'session',
  favorites = [],
  actions = [],
  demo = false,
  serverDevices = {},
  exiting,
}: SpotlightProps & { exiting: boolean }) {
  const panel = useRef<HTMLElement>(null);
  useFocusTrap(panel, !exiting);
  const [recent] = useState(() => readRecent(scope));
  const [activeIndex, setActiveIndex] = useState(0);
  const { status: serversStatus, fresh: serversFresh } = useServers(
    demo,
    !exiting && Boolean(onOpenServer),
  );
  const results = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    const matched: Result[] = [];
    if (onOpenServer)
      for (const { server, room, system, favorite } of serverSearchItems(
        serversStatus?.servers ?? [],
        model.rooms,
        serverDevices,
        query,
      )) {
        matched.push({
          id: server.id,
          title: server.name,
          subtitle: `${room} · ${system}${serversFresh ? '' : ' · Last known status'}`,
          kind: 'server',
          icon: <ServerIcon server={server} icon={serverDevices[server.id]?.icon} size={17} />,
          serverId: server.id,
          favorite,
        });
      }
    for (const accessory of accessories) {
      const room = model.rooms.find((item) => item.id === accessory.areaId)?.name ?? 'Unassigned';
      const label = deviceDisplayName(accessory.name, room, accessory.name);
      if (
        `${label} ${room} ${accessory.manufacturer ?? ''} ${accessory.model ?? ''} ${accessory.primaryEntityId}`
          .toLocaleLowerCase()
          .includes(term)
      ) {
        matched.push({
          id: accessory.id,
          title: label,
          subtitle: `${room} · ${accessory.availability === 'available' ? accessory.state.state : accessory.availability}`,
          kind: accessory.primaryEntityId.startsWith('camera.') ? 'camera' : 'device',
          icon: accessory.primaryEntityId.startsWith('camera.') ? (
            <Camera size={17} />
          ) : (
            iconForCategory(accessory.category)
          ),
          accessory,
        });
      }
    }
    for (const camera of cameras) {
      const owner = model.accessories.find((item) => item.entityIds.includes(camera.entity_id));
      const room = model.rooms.find((item) => item.id === owner?.areaId)?.name ?? 'Unassigned';
      const label = String(camera.attributes.friendly_name ?? camera.entity_id);
      if (
        `${label} ${room} ${camera.entity_id}`.toLocaleLowerCase().includes(term) &&
        !matched.some(
          (item) =>
            item.entity?.entity_id === camera.entity_id ||
            item.accessory?.entityIds.includes(camera.entity_id),
        )
      ) {
        matched.push({
          id: camera.entity_id,
          title: label,
          subtitle: `${room} · Camera`,
          kind: 'camera',
          icon: <Camera size={17} />,
          entity: camera,
        });
      }
    }
    for (const room of model.rooms) {
      if (`${room.name} ${room.id}`.toLocaleLowerCase().includes(term)) {
        matched.push({
          id: room.id,
          title: room.name,
          subtitle: `${room.accessories.length} devices`,
          kind: 'room',
          icon: <House size={17} />,
          routeId: room.id,
        });
      }
    }
    for (const category of categories) {
      if (category.name.toLocaleLowerCase().includes(term)) {
        matched.push({
          id: category.id,
          title: category.name,
          subtitle: 'Device category',
          kind: 'category',
          icon: iconForCategory(category.id),
          routeId: category.id,
        });
      }
    }
    for (const scene of scenes) {
      const label = scenePresentation(scene).name;
      const room =
        model.rooms.find(
          (item) =>
            item.id ===
            model.scenePlacements.find((placement) => placement.sceneId === scene.entity_id)
              ?.areaId,
        )?.name ?? 'Home';
      if (`${label} ${room} ${scene.entity_id}`.toLocaleLowerCase().includes(term)) {
        matched.push({
          id: scene.entity_id,
          title: label,
          subtitle: `${room} · Scene`,
          kind: 'scene',
          icon: <Zap size={17} />,
          entity: scene,
        });
      }
    }
    for (const action of actions) {
      if (
        `${action.title} ${action.subtitle} ${action.keywords ?? ''}`
          .toLocaleLowerCase()
          .includes(term)
      )
        matched.push({
          id: action.id,
          title: action.title,
          subtitle: action.subtitle,
          kind: 'action',
          icon: action.icon,
          action,
        });
    }
    if (term) return matched.slice(0, 16);
    const key = (item: Result) => `${item.kind}:${item.id}`;
    const recentItems = recent
      .flatMap((id) => {
        const item = matched.find((result) => key(result) === id);
        return item ? [{ ...item, section: 'Recent' }] : [];
      })
      .slice(0, 3);
    const used = new Set(recentItems.map(key));
    const suggestions = matched.filter((item) => !used.has(key(item)) && item.kind !== 'action');
    suggestions.sort((a, b) => {
      const favorite = (item: Result) =>
        item.favorite ||
        favorites.includes(item.entity?.entity_id ?? '') ||
        item.accessory?.entityIds.some((id) => favorites.includes(id));
      return Number(Boolean(favorite(b))) - Number(Boolean(favorite(a)));
    });
    return [
      ...recentItems,
      ...suggestions.slice(0, 3).map((item) => ({ ...item, section: 'Suggestions' })),
      ...matched
        .filter((item) => item.kind === 'action' && !used.has(key(item)))
        .slice(0, 5)
        .map((item) => ({ ...item, section: 'Quick Actions' })),
    ];
  }, [
    query,
    accessories,
    cameras,
    categories,
    model,
    scenes,
    actions,
    favorites,
    recent,
    serversStatus,
    serversFresh,
    serverDevices,
    onOpenServer,
  ]);
  useEffect(() => setActiveIndex(0), [query]);
  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, results.length - 1)));
  }, [results.length]);
  useEffect(() => {
    panel.current
      ?.querySelector(`#spotlight-result-${activeIndex}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);
  const activate = (result: Result) => {
    if (exiting) return;
    try {
      sessionStorage.setItem(
        `haus:spotlight:${scope}`,
        JSON.stringify(
          [
            `${result.kind}:${result.id}`,
            ...recent.filter((id) => id !== `${result.kind}:${result.id}`),
          ].slice(0, 8),
        ),
      );
    } catch {
      /* Private browsing may disable session storage. */
    }
    onClose();
    if (result.kind === 'device' && result.accessory) onOpenAccessory(result.accessory);
    else if (result.kind === 'camera') {
      if (result.entity) onOpenCamera(result.entity);
      else if (result.accessory) onOpenAccessory(result.accessory);
    } else if (result.kind === 'room' && result.routeId) onOpenRoom(result.routeId);
    else if (result.kind === 'category' && result.routeId) onOpenCategory(result.routeId);
    else if (result.kind === 'scene') onOpenScenes();
    else if (result.kind === 'server' && result.serverId) onOpenServer?.(result.serverId);
    else if (result.kind === 'action') result.action?.onAction();
  };
  // Keep the backdrop and panel as siblings. Nested backdrop-filter layers form
  // a backdrop root and prevent the panel from sampling the unfiltered page.
  return createPortal(
    <>
      <Box
        className="spotlight-backdrop"
        dataAttrs={{ 'data-state': exiting ? 'closing' : 'open' }}
        ariaHidden
        onPointerDown={() => {
          if (!exiting) onClose();
        }}
      />
      <Box
        semantic="section"
        boxRef={panel}
        tabIndex={-1}
        className="spotlight-panel"
        dataAttrs={{ 'data-state': exiting ? 'closing' : 'open', 'data-spotlight': true }}
        role="dialog"
        ariaModal
        ariaLabel="Search your home"
      >
        <Box className="spotlight-input-row">
          <Search size={20} aria-hidden="true" />
          <TextInput
            className="spotlight-input"
            inputType="text"
            role="combobox"
            ariaLabel="Search your home"
            ariaAutoComplete="list"
            ariaExpanded={results.length > 0}
            ariaControls="spotlight-results"
            ariaActiveDescendant={
              results[activeIndex] ? `spotlight-result-${activeIndex}` : undefined
            }
            placeholder="Search your home or choose an action…"
            value={query}
            onChange={onQueryChange}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex((index) => Math.max(0, Math.min(results.length - 1, index + 1)));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex((index) => Math.max(0, index - 1));
              } else if (event.key === 'Enter' && results[activeIndex]) {
                event.preventDefault();
                activate(results[activeIndex]);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
          />
          <Text semantic="kbd">ESC</Text>
          <Pressable className="spotlight-close" ariaLabel="Close search" onPress={onClose}>
            <X size={17} />
          </Pressable>
        </Box>
        <Box
          className="spotlight-results"
          id="spotlight-results"
          role="listbox"
          ariaLabel="Search results"
        >
          {results.length ? (
            results.map((result, index) => (
              <Box
                key={`${result.kind}:${result.id}`}
                className="spotlight-result-group"
                role="presentation"
              >
                {result.section && result.section !== results[index - 1]?.section && (
                  <Box className="spotlight-section" role="presentation">
                    {result.section}
                  </Box>
                )}
                <Pressable
                  id={`spotlight-result-${index}`}
                  dataAttrs={{ 'data-server-surface': result.kind === 'server' || undefined }}
                  className={`spotlight-result ${index === activeIndex ? 'is-active' : ''}`}
                  role="option"
                  ariaSelected={index === activeIndex}
                  onPress={() => activate(result)}
                >
                  <Text className="spotlight-result-icon">{result.icon}</Text>
                  <Text className="spotlight-result-copy">
                    <Text semantic="strong">{result.title}</Text>
                    <Text semantic="small">{result.subtitle}</Text>
                  </Text>
                  <ChevronRight size={15} className="spotlight-result-arrow" />
                </Pressable>
              </Box>
            ))
          ) : (
            <Box className="spotlight-hint" key={query} ariaLive="polite">
              No matches in your home.
            </Box>
          )}
        </Box>
        <Box semantic="footer" className="spotlight-footer">
          <Text>
            <Text semantic="kbd">↑</Text>
            <Text semantic="kbd">↓</Text> Navigate
          </Text>
          <Text>
            <Text semantic="kbd">↵</Text> Open
          </Text>
          <Text>
            <Text semantic="kbd">esc</Text> Close
          </Text>
        </Box>
      </Box>
    </>,
    document.body,
  );
}

function iconForCategory(category: string) {
  if (category === 'lights') return <Lightbulb size={17} />;
  if (category === 'security') return <Shield size={17} />;
  if (category === 'media') return <Tv size={17} />;
  if (category === 'outlets') return <Zap size={17} />;
  return <House size={17} />;
}

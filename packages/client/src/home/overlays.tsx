/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import type { Preferences } from '@haus/core/preferences';
import type {
  EditableKind,
  ManagementPort,
  PendingPairingRequest,
  RpcRequest,
} from '@haus/core/transport';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import type { HausAccessory } from '@haus/ha/view/types';
import {
  ActionMenuDialog,
  HausComponentStoryboard,
  PortablePairingRequestDialog,
  EmbeddedDeviceDialog,
  SpotlightDialog,
  type SpotlightResultItem,
  type StatisticsRequest,
} from '@haus/ui/components';
import { ConnectedAddDeviceModal, type AddDeviceRequest } from '../management/add-device.js';
import { ConnectedConfigEditor } from '../management/config-editor.js';
import { ScenePreviewModal } from '../management/scenes.js';
import { DeviceDetailsModal } from './device-modal.js';
import type { ActiveFallbackMenu } from './menus.js';
import type { DeviceControl } from '@haus/ha/view/home/actions';
import type { HomeDevice } from './model.js';

export interface DeviceModalOverlayProps {
  readonly device: HomeDevice;
  readonly snapshot: Snapshot;
  readonly preferences?: Preferences;
  readonly allAccessories?: readonly HausAccessory[];
  readonly demo?: boolean;
  readonly disabled: boolean;
  readonly canFavorite: boolean;
  readonly statistics?: StatisticsRequest;
  readonly registry?: Pick<RegistryController, 'saveRoom' | 'updateEntity'>;
  readonly onClose: () => void;
  readonly onSelectDevice: (id: string) => void;
  readonly onControl: DeviceControl;
  readonly onFavorite: (id: string, favorite: boolean) => void;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onManage?: (url: string) => void;
}

export interface ScenePreviewOverlayProps {
  readonly scene: HassEntity;
  readonly snapshot: Snapshot;
  readonly canEdit: boolean;
  readonly onClose: () => void;
  readonly onEdit: () => void;
  readonly onApply: () => void;
}

export interface ConfigEditorOverlayProps {
  readonly kind: EditableKind;
  readonly entity?: HassEntity;
  readonly snapshot: Snapshot;
  readonly demo?: boolean;
  readonly management?: ManagementPort;
  readonly onApplySceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

export interface AddDeviceOverlayProps {
  readonly embedded?: boolean;
  readonly snapshot: Snapshot;
  readonly demo?: boolean;
  readonly sessionKind?: 'haus-hub' | 'home-assistant';
  readonly management?: ManagementPort;
  readonly requestRpc?: RpcRequest;
  readonly openExternal?: (url: string) => Promise<void>;
  readonly onCopyText?: (text: string) => void;
  readonly initialRequest: AddDeviceRequest;
  readonly onOpenApps: () => void;
  readonly onClose: () => void;
  readonly onSaved?: () => void;
}

export function WorkspaceOverlays({
  rendererName = 'Haus',
  search,
  query,
  onQueryChange,
  spotlightItems,
  onCloseSearch,
  fallbackMenu,
  onCloseMenu,
  activePairing,
  onCopyPairingCode,
  onApprovePairing,
  onDismissPairing,
  deviceModal,
  cameraModal,
  scenePreview,
  configEditor,
  addDevice,
  storyboardOpen,
  onCloseStoryboard,
}: {
  readonly rendererName?: string;
  readonly search: boolean;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly spotlightItems: readonly SpotlightResultItem[];
  readonly onCloseSearch: () => void;
  readonly fallbackMenu: ActiveFallbackMenu | null;
  readonly onCloseMenu: () => void;
  readonly activePairing: PendingPairingRequest | null;
  readonly onCopyPairingCode?: (code: string) => Promise<boolean>;
  readonly onApprovePairing?: (sessionId: string) => void;
  readonly onDismissPairing: (sessionId: string) => void;
  readonly deviceModal?: DeviceModalOverlayProps;
  readonly cameraModal?: ReactNode;
  readonly scenePreview?: ScenePreviewOverlayProps;
  readonly configEditor?: ConfigEditorOverlayProps;
  readonly addDevice?: AddDeviceOverlayProps;
  readonly storyboardOpen?: boolean;
  readonly onCloseStoryboard?: () => void;
}) {
  return (
    <>
      {storyboardOpen && onCloseStoryboard && (
        <HausComponentStoryboard rendererName={rendererName} onClose={onCloseStoryboard} />
      )}
      {deviceModal && <DeviceDetailsModal key={deviceModal.device.id} {...deviceModal} />}
      {cameraModal}
      {scenePreview && <ScenePreviewModal {...scenePreview} />}
      {configEditor && <ConnectedConfigEditor {...configEditor} />}
      {addDevice &&
        (addDevice.embedded ? (
          <EmbeddedDeviceDialog
            request={async (method, path, data) => {
              if (!addDevice.management) throw new Error('offline');
              return addDevice.management.management({ method, path, data });
            }}
            onClose={addDevice.onClose}
            onSaved={addDevice.onSaved}
          />
        ) : (
          <ConnectedAddDeviceModal {...addDevice} />
        ))}
      {search && (
        <SpotlightDialog
          query={query}
          onQueryChange={onQueryChange}
          items={spotlightItems}
          onClose={onCloseSearch}
        />
      )}
      {fallbackMenu && (
        <ActionMenuDialog
          title={fallbackMenu.title}
          items={fallbackMenu.items}
          onSelect={fallbackMenu.onSelect}
          onClose={onCloseMenu}
        />
      )}
      {activePairing && (
        <PortablePairingRequestDialog
          request={activePairing}
          onCopy={onCopyPairingCode}
          onApprove={onApprovePairing}
          onDismiss={onDismissPairing}
        />
      )}
    </>
  );
}

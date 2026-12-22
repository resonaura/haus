/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ClientCameraModal } from '../camera/modal.js';
import type { HomeDashboard } from './model.js';
import type { ClientHomeWorkspaceProps } from './workspace-types.js';

/** The open camera: the host's own viewer when it has one, else the shared one. */
export function WorkspaceCamera({
  cameraId,
  home,
  workspace,
  onClose,
}: {
  readonly cameraId: string;
  readonly home: HomeDashboard;
  readonly workspace: ClientHomeWorkspaceProps;
  readonly onClose: () => void;
}) {
  const { allAccessories } = home;
  if (workspace.renderCameraModal)
    return workspace.renderCameraModal({ cameraId, allAccessories, onClose });
  return (
    <ClientCameraModal
      key={cameraId}
      cameraId={cameraId}
      snapshot={workspace.snapshot}
      preferences={workspace.preferences}
      allAccessories={allAccessories}
      demo={workspace.demo}
      disabled={workspace.disabled ?? false}
      streaming={workspace.streaming}
      cameraApi={workspace.cameraApi}
      fetchSnapshot={workspace.fetchCameraSnapshot}
      demoPreviewSrc={workspace.demoPreviewSrc}
      encodeQr={workspace.encodeQr}
      renderVideo={workspace.renderCameraVideo}
      onControl={workspace.onControl}
      onToggleFullscreen={workspace.platform?.toggleFullscreen}
      onPreferencesPatch={workspace.onPreferencesPatch}
      onClose={onClose}
    />
  );
}

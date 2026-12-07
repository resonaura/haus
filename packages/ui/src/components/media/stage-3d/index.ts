/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export { AudioWorkspaceStage3d, type AudioWorkspaceStage3dProps } from './audio-hero-3d.js';
export {
  buildOverviewSpeakerSlots,
  getStageCameraPreset,
  hasOverheadRoles,
  inferDeviceSpeakerForm,
  isStereoPairRoles,
  resolveRolePlacement3d,
  resolveSpeakerFormForRole,
  STEREO_PAIR_ROLE_3D,
  SURROUND_ROLE_3D,
  type OverviewSpeakerSlot,
  type SpeakerFormFactor,
  type SpeakerPlacement3d,
  type StageCameraPresetId,
} from './layout.js';
export {
  SpeakerAssetPool,
  type SpeakerRigHandle,
  type SpeakerVisualState,
} from './speaker-mesh.js';
export { SurroundStage3d, type SurroundStage3dProps } from './surround-stage-3d.js';
export { deriveStagePalette, type StagePalette } from './theme-palette.js';

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ClientCameraModal, type ClientCameraModalProps } from '@haus/client/camera';
import { encodeHomeKitQr } from '../../shared/qr.js';
import { demoCameraPreviewSrc } from './preview-image.js';

export type GpuiCameraModalProps = Omit<ClientCameraModalProps, 'demoPreviewSrc' | 'encodeQr'>;

export function GpuiCameraModal(props: GpuiCameraModalProps) {
  return (
    <ClientCameraModal
      {...props}
      demoPreviewSrc={demoCameraPreviewSrc}
      encodeQr={encodeHomeKitQr}
    />
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactElement } from 'react';
import type { UiHostAdapter } from '@kgx/host';
import { DomHostAdapter } from '@kgx/renderer-dom';
import type { HostCameraFilmstripProps } from '../controls/camera/host.js';
import { DomCameraFilmstrip } from './filmstrip/view.js';

/** KGX's DOM host plus Haus's recording timeline. */
class HausDomHost extends DomHostAdapter {
  renderCameraFilmstrip(props: HostCameraFilmstripProps): ReactElement {
    return <DomCameraFilmstrip {...props} />;
  }
}

export const HAUS_DOM_HOST: UiHostAdapter = new HausDomHost();

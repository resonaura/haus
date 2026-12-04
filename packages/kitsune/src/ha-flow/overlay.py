# SPDX-License-Identifier: GPL-3.0-only. Copyright © 2026 Andrii Vynohradov.
"""Keep executable integration sources on the installed Home Assistant release."""

from __future__ import annotations

import logging
import re
import sys
from pathlib import Path

_LOGGER = logging.getLogger(__name__)
_VERSION = re.compile(r"\d{4}\.\d+\.\d+(?:(?:b|rc)\d+|\.dev\d+)?")


def apply_components_overlay(
    components_overlay_dir: str | None,
    component_paths: list[str],
    runtime_version: str,
) -> bool:
    """A newer components tree cannot replace the older core/helpers it imports."""
    if not components_overlay_dir:
        return False
    overlay = Path(components_overlay_dir).resolve()
    if not overlay.is_dir():
        return False
    overlay_version = overlay.name
    if not _VERSION.fullmatch(overlay_version) or overlay_version != runtime_version:
        _LOGGER.warning(
            "Ignoring incompatible HA component overlay %s; installed runtime is %s. "
            "Using installed integration sources.",
            overlay_version,
            runtime_version,
        )
        return False
    overlay_path = str(overlay)
    if overlay_path not in component_paths:
        component_paths.insert(0, overlay_path)
    parent = str(overlay.parent)
    if parent not in sys.path:
        sys.path.insert(0, parent)
    return True

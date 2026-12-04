# SPDX-License-Identifier: GPL-3.0-only. Copyright © 2026 Andrii Vynohradov.
"""An updated discovery catalog must not mix newer integration code with older HA helpers."""

import importlib
import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest

MODULE_PATH = Path(__file__).parents[2] / "packages/kitsune/src/ha-flow/overlay.py"
SPEC = importlib.util.spec_from_file_location("haus_overlay", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
OVERLAY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(OVERLAY)


@pytest.fixture
def sources(tmp_path, monkeypatch):
    installed = tmp_path / "installed"
    installed.mkdir()
    (installed / "sensor.py").write_text('SOURCE = "installed"\n')
    package = ModuleType("isolated_components")
    package.__path__ = [str(installed)]
    monkeypatch.setitem(sys.modules, "isolated_components", package)
    monkeypatch.setattr(sys, "path", list(sys.path))
    yield package, tmp_path
    sys.modules.pop("isolated_components.sensor", None)


@pytest.mark.parametrize("version", ["2026.12.0", "2026.11.3", "unversioned"])
def test_incompatible_overlay_keeps_working_installed_imports(sources, version, caplog):
    package, root = sources
    directory = root / version
    directory.mkdir()
    (directory / "sensor.py").write_text("from missing_new_helpers import Undefined\n")
    assert not OVERLAY.apply_components_overlay(str(directory), package.__path__, "2026.11.2")
    sensor = importlib.import_module("isolated_components.sensor")
    assert sensor.SOURCE == "installed"
    assert str(directory) not in package.__path__
    assert str(directory.parent) not in sys.path
    assert "installed runtime is 2026.11.2" in caplog.text


def test_matching_overlay_takes_precedence_without_duplicates(sources):
    package, root = sources
    directory = root / "2026.11.2"
    directory.mkdir()
    (directory / "sensor.py").write_text('SOURCE = "matching overlay"\n')
    for _ in range(2):
        assert OVERLAY.apply_components_overlay(str(directory), package.__path__, "2026.11.2")
    assert importlib.import_module("isolated_components.sensor").SOURCE == "matching overlay"
    assert package.__path__.count(str(directory)) == 1
    assert sys.path.count(str(directory.parent)) == 1


def test_missing_overlay_preserves_installed_paths(sources):
    package, root = sources
    before = list(package.__path__)
    assert not OVERLAY.apply_components_overlay(None, package.__path__, "2026.11.2")
    assert not OVERLAY.apply_components_overlay(str(root / "missing"), package.__path__, "2026.11.2")
    assert package.__path__ == before

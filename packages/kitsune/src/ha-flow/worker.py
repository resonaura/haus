# SPDX-License-Identifier: GPL-3.0-only. Copyright © 2026 Andrii Vynohradov.
"""Headless Home Assistant config/options/discovery flow NDJSON worker."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import stat
import sys
import traceback
from importlib.metadata import version as pkg_version
from pathlib import Path
from typing import Any

from homeassistant import config_entries, data_entry_flow, loader
from homeassistant.components import application_credentials, file_upload
from homeassistant.generated import config_flows as generated_flows
from homeassistant.helpers import config_entry_oauth2_flow
from homeassistant.helpers import translation as ha_translation
from homeassistant.helpers.json import ExtendedJSONEncoder, json_dumps
from homeassistant.util import raise_if_invalid_filename
from homeassistant.util.ulid import ulid_hex

MAX_REQUEST_FRAME_BYTES = 24 * 1024 * 1024

_PKG_DIR = str(Path(__file__).resolve().parent)
if not __package__ and _PKG_DIR not in sys.path:
    sys.path.insert(0, _PKG_DIR)

if __package__:
    from . import deps as _deps, discovery as _disc, entities as _ent, entity_media as _media, hue_diagnostics as _hue, serializer as _ser, shims as _shims
else:
    import deps as _deps, discovery as _disc, entities as _ent, entity_media as _media, hue_diagnostics as _hue, serializer as _ser, shims as _shims

MissingRequirementsError, trigger_discovery, IntegrationEntities, hue_scene_diagnostics = (
    _deps.MissingRequirementsError, _disc.trigger_discovery, _ent.IntegrationEntities, _hue.hue_scene_diagnostics,
)
HaFlowRuntimeState, create_headless_hass, request_context, sync_haus_state = (
    _shims.HaFlowRuntimeState, _shims.create_headless_hass, _shims.request_context, _shims.sync_haus_state,
)
advance_flow_step, advance_if_done, backfill_manifest_titles = (
    _ser.advance_flow_step, _ser.advance_if_done, _ser.backfill_manifest_titles,
)
format_schema_errors, serialize_flow_result, serialize_progress_flows = (
    _ser.format_schema_errors, _ser.serialize_flow_result, _ser.serialize_progress_flows,
)


class HaFlowWorker:
    """Handle JSON-RPC requests against a single headless HomeAssistant instance."""

    def __init__(self, state: HaFlowRuntimeState, on_push: Any = None) -> None:
        self.state = state
        self.entities = IntegrationEntities(state.hass, on_push=on_push)
        self._flow_kinds: dict[str, str] = {}
        self._flow_meta: dict[str, dict[str, Any]] = {}
        self._completed_flows: dict[str, dict[str, Any]] = {}

    def _finalize_serialized(self, flow_id: str, serialized: dict[str, Any]) -> dict[str, Any]:
        if serialized["flowResult"].get("type") in {"create_entry", "abort"}:
            self._flow_kinds.pop(flow_id, None)
            self._flow_meta.pop(flow_id, None)
            if flow_id:
                if len(self._completed_flows) >= 64:
                    self._completed_flows.pop(next(iter(self._completed_flows)), None)
                self._completed_flows[flow_id] = serialized
        return serialized

    def _manager_for(self, flow_id: str | None = None, flow_kind: str | None = None) -> Any:
        kind = flow_kind or (self._flow_kinds.get(flow_id or "") if flow_id else None) or "config"
        return (
            self.state.hass.config_entries.options
            if kind == "options"
            else self.state.hass.config_entries.flow
        )

    async def _resolve_virtual_handler(self, domain: str) -> tuple[str, str | None, str | None]:
        try:
            integ = await loader.async_get_integration(self.state.hass, domain)
            supported_by = integ.manifest.get("supported_by")
            if isinstance(supported_by, str) and supported_by:
                return supported_by, domain, integ.name
            return domain, None, integ.name
        except loader.IntegrationNotFound:
            return domain, None, None

    async def handle_command(self, cmd: str, params: dict[str, Any]) -> Any:
        hass = self.state.hass
        if cmd == "health":
            entries = hass.config_entries.async_entries()
            return {
                "ok": True,
                "pythonVersion": sys.version.split()[0],
                "haVersion": pkg_version("homeassistant"),
                "depsDir": str(self.state.installer.deps_dir),
                "autoInstallReqs": self.state.installer.auto_install,
                "entriesCount": len(entries),
                "entries": [{"entryId": e.entry_id, "state": getattr(e.state, "value", str(e.state))} for e in entries],
            }

        if cmd == "sync_state":
            return await sync_haus_state(self.state, params)

        if cmd == "flow_init":
            return await self._cmd_flow_init(params)

        if cmd == "flow_configure":
            return await self._cmd_flow_configure(params)

        if cmd == "flow_get":
            flow_id = str(params["flowId"])
            flow_kind = str(params.get("flowKind") or self._flow_kinds.get(flow_id, "config"))
            mgr = self._manager_for(flow_id, flow_kind)
            if flow_id not in getattr(mgr, "_progress", {}) and flow_id in self._completed_flows:
                return self._completed_flows[flow_id]
            with request_context(self.state):
                raw = await advance_flow_step(mgr, flow_id, is_poll=True)
            meta = self._flow_meta.get(flow_id, {})
            serialized = await serialize_flow_result(
                hass, raw, mgr=mgr, flow_kind=flow_kind,
                virtual_domain=meta.get("virtual_domain"),
                fallback_title=meta.get("fallback_title"),
                entry_id=meta.get("entry_id"),
            )
            return self._finalize_serialized(flow_id, serialized)

        if cmd == "flow_abort":
            flow_id = str(params["flowId"])
            flow_kind = params.get("flowKind") or self._flow_kinds.get(flow_id, "config")
            self._manager_for(flow_id, flow_kind).async_abort(flow_id)
            self._flow_kinds.pop(flow_id, None)
            self._flow_meta.pop(flow_id, None)
            self._completed_flows.pop(flow_id, None)
            return {"aborted": True}

        if cmd == "flow_progress":
            return {"flows": await serialize_progress_flows(hass)}

        if cmd == "external_complete":
            return await self._cmd_external_complete(params)

        if cmd == "discovery_trigger":
            return await self._cmd_discovery_trigger(params)

        if cmd == "upload_file":
            filename = str(params["filename"])
            raise_if_invalid_filename(filename)
            raw_bytes = base64.b64decode(str(params["contentBase64"]))
            fud: file_upload.FileUploadData = hass.data[file_upload.DOMAIN]
            file_id = ulid_hex()
            target_dir = fud.file_dir(file_id)
            target_dir.mkdir(parents=True, exist_ok=True)
            (target_dir / filename).write_bytes(raw_bytes)
            fud.files[file_id] = filename
            return {"fileId": file_id, "filename": filename}

        if cmd == "application_credentials_list":
            coll = hass.data.get(application_credentials.DOMAIN)
            return {"items": list(coll.data.values()) if coll is not None else []}

        if cmd == "application_credentials_add":
            cred_domain = str(params["domain"])
            await self.state.installer.ensure_domain(hass, cred_domain)
            cred = application_credentials.ClientCredential(
                client_id=str(params["clientId"]),
                client_secret=str(params["clientSecret"]),
                name=params.get("name"),
            )
            await application_credentials.async_import_client_credential(
                hass, cred_domain, cred, auth_domain=params.get("authDomain")
            )
            return {"ok": True}

        if cmd == "get_translations":
            language = str(params.get("language") or "en")
            categories = params.get("categories") or ["config", "options", "selector", "title"]
            integrations = params.get("integrations")
            merged: dict[str, str] = {}
            for cat in categories:
                merged.update(await ha_translation.async_get_translations(hass, language, str(cat), integrations))
            if "title" in categories:
                await backfill_manifest_titles(hass, merged, integrations)
            return {"translations": merged}

        if cmd in {"list_flow_handlers", "reload_custom_components"}:
            if cmd == "reload_custom_components":
                hass.data.pop(loader.DATA_CUSTOM_COMPONENTS, None)
                cached = hass.data.get(loader.DATA_INTEGRATIONS)
                if isinstance(cached, dict):
                    for key in [k for k, v in cached.items() if v is None or (isinstance(v, loader.Integration) and not v.is_built_in)]:
                        cached.pop(key, None)
            custom = await loader.async_get_custom_components(hass)
            handlers = sorted({
                *generated_flows.FLOWS.get("integration", []),
                *generated_flows.FLOWS.get("helper", []),
                *(d for d, integ in custom.items() if integ.manifest.get("config_flow") is True),
            })
            return {"handlers": handlers, **({"customDomains": sorted(custom.keys())} if cmd == "reload_custom_components" else {})}
        if cmd == "setup_entry":
            return await self.entities.setup(str(params["entryId"]))
        if cmd == "entity_snapshot":
            return self.entities.snapshot(int(params.get("since", 0)))
        if cmd == "hue_scene_diagnostics":
            return await hue_scene_diagnostics(hass, str(params.get("entryId") or ""))
        if cmd == "entity_image":
            return await _media.get_entity_image(hass, str(params["entityId"]))
        if cmd == "update_release_notes":
            return await _media.get_update_release_notes(hass, str(params["entityId"]))
        if cmd == "import_entry":
            return await self.entities.import_entry(
                dict(params["entry"]), list(params.get("entities") or []),
                list(params.get("devices") or []), list(params.get("areas") or []),
                restore_only=bool(params.get("restoreOnly", False)),
            )
        if cmd == "entity_command":
            raw_timeout = params.get("timeoutMs")
            timeout_sec = float(raw_timeout) / 1000.0 if isinstance(raw_timeout, (int, float)) else None
            return await self.entities.command(
                str(params["entryId"]), str(params["entityId"]), str(params["service"]),
                dict(params.get("data") or {}), timeout_sec=timeout_sec,
            )
        if cmd == "remove_entry":
            entry_id = str(params["entryId"])
            if hass.config_entries.async_get_entry(entry_id) is None:
                return {"removed": False}
            return {"removed": True, **dict(await hass.config_entries.async_remove(entry_id))}
        if cmd == "unload_entry":
            return await self.entities.unload(str(params["entryId"]))
        if cmd == "shutdown":
            return {"shutdown": True}

        raise ValueError(f"Unknown worker command: {cmd}")

    async def _cmd_flow_init(self, params: dict[str, Any]) -> dict[str, Any]:
        hass = self.state.hass
        domain = str(params["domain"])
        source = str(params.get("source") or "user")
        flow_kind = str(params.get("flowKind") or ("options" if source == "options" else "config"))
        entry_id = params.get("entryId")
        show_adv = bool(params.get("showAdvancedOptions", False))

        if flow_kind == "options":
            if not entry_id:
                raise ValueError("entryId is required for options flow")
            entry = hass.config_entries.async_get_entry(str(entry_id))
            if entry is None:
                raise ValueError(f"Unknown HA config entry: {entry_id}")
            if entry.state == config_entries.ConfigEntryState.FAILED_UNLOAD:
                entry._async_set_state(hass, config_entries.ConfigEntryState.NOT_LOADED, None)  # noqa: SLF001
            await self.state.installer.ensure_domain(hass, entry.domain)
            with request_context(self.state):
                raw = await advance_if_done(
                    hass.config_entries.options,
                    await hass.config_entries.options.async_init(str(entry_id)),
                )
            fid = str(raw.get("flow_id") or "")
            if fid:
                self._flow_kinds[fid] = "options"
                self._flow_meta[fid] = {"entry_id": str(entry_id), "fallback_title": entry.title}
            serialized = await serialize_flow_result(
                hass, raw, mgr=hass.config_entries.options, flow_kind="options",
                fallback_title=entry.title, entry_id=str(entry_id),
            )
            return self._finalize_serialized(fid, serialized)

        target_domain, virtual_domain, integration_title = await self._resolve_virtual_handler(domain)
        await self.state.installer.ensure_domain(hass, target_domain)
        context: dict[str, Any] = {"source": source, "show_advanced_options": show_adv}
        if virtual_domain:
            context["supported_by"] = virtual_domain
        entry = hass.config_entries.async_get_entry(str(entry_id)) if entry_id else None
        if entry_id:
            context["entry_id"] = str(entry_id)
        if entry is not None:
            context.setdefault("title_placeholders", {"name": entry.title})
            if entry.unique_id is not None:
                context.setdefault("unique_id", entry.unique_id)
            if source in {"reauth", "reconfigure"}:
                entry.async_cancel_retry_setup()
                self.entities.cancel_setup(entry.entry_id)
        raw_data = params.get("data")
        if source in {"user", "reconfigure"}:
            init_data: Any = None
        elif source == "reauth" and entry is not None:
            init_data = {**dict(entry.data), **(raw_data if isinstance(raw_data, dict) else {})}
        else:
            init_data = raw_data
        with request_context(self.state):
            raw = await advance_if_done(
                hass.config_entries.flow,
                await hass.config_entries.flow.async_init(
                    target_domain, context=context, data=init_data,  # type: ignore[arg-type]
                ),
            )
        fid = str(raw.get("flow_id") or "")
        entry_id_str = str(entry_id) if entry_id else None
        if fid:
            self._flow_kinds[fid] = "config"
            self._flow_meta[fid] = {
                "virtual_domain": virtual_domain, "fallback_title": integration_title, "entry_id": entry_id_str,
            }
        serialized = await serialize_flow_result(
            hass, raw, mgr=hass.config_entries.flow, flow_kind="config",
            virtual_domain=virtual_domain, fallback_title=integration_title, entry_id=entry_id_str,
        )
        return self._finalize_serialized(fid, serialized)

    async def _cmd_flow_configure(self, params: dict[str, Any]) -> dict[str, Any]:
        hass = self.state.hass
        flow_id = str(params["flowId"])
        flow_kind = str(params.get("flowKind") or self._flow_kinds.get(flow_id, "config"))
        mgr = self._manager_for(flow_id, flow_kind)
        with request_context(self.state):
            try:
                raw = await advance_flow_step(mgr, flow_id, params.get("userInput"))
            except data_entry_flow.InvalidData as exc:
                return {"invalidData": True, "errors": format_schema_errors(exc.schema_errors)}
        meta = self._flow_meta.get(flow_id, {})
        serialized = await serialize_flow_result(
            hass, raw, mgr=mgr, flow_kind=flow_kind,
            virtual_domain=meta.get("virtual_domain"),
            fallback_title=meta.get("fallback_title"),
            entry_id=meta.get("entry_id"),
        )
        return self._finalize_serialized(flow_id, serialized)

    async def _cmd_external_complete(self, params: dict[str, Any]) -> dict[str, Any]:
        hass = self.state.hass
        raw_state = params.get("state")
        flow_id = str(params.get("flowId") or "")
        user_input: dict[str, Any] = {}
        if isinstance(raw_state, str):
            decoded_state = config_entry_oauth2_flow._decode_jwt(hass, raw_state)  # noqa: SLF001
            if decoded_state is None:
                raise ValueError("Invalid OAuth2 state token")
            flow_id = flow_id or str(decoded_state.get("flow_id") or "")
            user_input["state"] = decoded_state
        elif isinstance(raw_state, dict):
            user_input["state"] = raw_state
            flow_id = flow_id or str(raw_state.get("flow_id") or "")
        if not flow_id:
            raise ValueError("Missing flow_id in OAuth callback")
        if flow_id not in getattr(hass.config_entries.flow, "_progress", {}) and flow_id in self._completed_flows:
            return self._completed_flows[flow_id]
        if "code" in params and params["code"] is not None:
            user_input["code"] = params["code"]
        elif "error" in params and params["error"] is not None:
            user_input["error"] = params["error"]
        with request_context(self.state):
            raw = await advance_flow_step(hass.config_entries.flow, flow_id, user_input)
        meta = self._flow_meta.get(flow_id, {})
        serialized = await serialize_flow_result(
            hass, raw, mgr=hass.config_entries.flow, flow_kind="config",
            virtual_domain=meta.get("virtual_domain"),
            fallback_title=meta.get("fallback_title"),
            entry_id=meta.get("entry_id"),
        )
        return self._finalize_serialized(flow_id, serialized)

    async def _cmd_discovery_trigger(self, params: dict[str, Any]) -> dict[str, Any]:
        status, raw = await trigger_discovery(
            self.state,
            domain=str(params["domain"]),
            protocol=str(params["protocol"]),
            info=dict(params.get("info") or {}),
            discovery_key=(str(params["discoveryKey"]) if params.get("discoveryKey") else None),
        )
        if status == "already_in_progress":
            return {"outcome": "already_in_progress"}
        assert raw is not None
        fid = str(raw.get("flow_id") or "")
        res_type = str(getattr(raw.get("type"), "value", raw.get("type") or ""))
        if fid and res_type not in {"create_entry", "abort"}:
            self._flow_kinds[fid] = "config"
        serialized = await serialize_flow_result(
            self.state.hass, raw, mgr=self.state.hass.config_entries.flow, flow_kind="config"
        )
        return {"outcome": res_type, **self._finalize_serialized(fid, serialized)}


def _write_response(obj: dict[str, Any]) -> None:
    try:
        line = json_dumps(obj)
    except Exception:
        line = json.dumps(obj, cls=ExtendedJSONEncoder)
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


_CONCURRENT_COMMANDS = frozenset(
    {"entity_command", "entity_snapshot", "entity_image", "update_release_notes", "setup_entry", "health", "get_translations", "hue_scene_diagnostics", "list_flow_handlers", "flow_progress"}
)


def _write_error(req_id: Any, code: str, message: str, **extra: Any) -> None:
    _write_response({"id": req_id, "ok": False, "error": {"code": code, "message": message, **extra}})


async def _serve(args: dict[str, Any]) -> int:
    state = await create_headless_hass(
        config_dir=args["configDir"],
        deps_dir=args["depsDir"],
        frontend_base=args.get("frontendBase", "http://127.0.0.1:8123"),
        components_overlay_dir=args.get("componentsOverlayDir"),
        auto_install_reqs=args.get("autoInstallReqs"),
        setup_on_create=bool(args.get("setupOnCreate", False)),
    )
    worker = HaFlowWorker(state, on_push=_write_response)
    _write_response({"event": "ready", "haVersion": pkg_version("homeassistant")})

    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=MAX_REQUEST_FRAME_BYTES)
    use_pipe = False
    try:
        st_mode = os.fstat(sys.stdin.fileno()).st_mode
        if stat.S_ISFIFO(st_mode) or stat.S_ISSOCK(st_mode):
            await loop.connect_read_pipe(
                lambda: asyncio.StreamReaderProtocol(reader), sys.stdin
            )
            use_pipe = True
    except (AttributeError, NotImplementedError, OSError, PermissionError, ValueError):
        use_pipe = False

    lifecycle_lock = asyncio.Lock()
    active_tasks: set[asyncio.Task[None]] = set()

    async def _run_request(req_id: Any, cmd: str, params: dict[str, Any]) -> None:
        try:
            if cmd in _CONCURRENT_COMMANDS:
                result = await worker.handle_command(cmd, params)
            else:
                async with lifecycle_lock:
                    result = await worker.handle_command(cmd, params)
            _write_response({"id": req_id, "ok": True, "result": result})
        except MissingRequirementsError as err:
            _write_error(req_id, "missing_requirements", str(err), domain=err.domain, missingRequirements=err.missing)
        except (data_entry_flow.UnknownFlow, data_entry_flow.UnknownHandler, data_entry_flow.UnknownStep) as err:
            _write_error(req_id, type(err).__name__, str(err) or type(err).__name__)
        except Exception as err:
            _write_error(req_id, type(err).__name__, str(err) or type(err).__name__, traceback=traceback.format_exc(limit=8))

    try:
        while True:
            raw_line = (
                await reader.readline()
                if use_pipe
                else (await loop.run_in_executor(None, sys.stdin.readline)).encode("utf-8")
            )
            if not raw_line:
                break
            line = raw_line.decode("utf-8").strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception as err:
                _write_error(None, type(err).__name__, str(err))
                continue
            req_id = msg.get("id")
            cmd = str(msg.get("cmd") or "")
            params = msg.get("params") or {}
            if cmd == "shutdown":
                if active_tasks:
                    await asyncio.wait(active_tasks, timeout=2.0)
                _write_response({"id": req_id, "ok": True, "result": {"shutdown": True}})
                break
            task = asyncio.create_task(_run_request(req_id, cmd, params))
            active_tasks.add(task)
            task.add_done_callback(active_tasks.discard)
    finally:
        worker.entities.close()
        if active_tasks:
            for task in list(active_tasks):
                task.cancel()
            await asyncio.gather(*active_tasks, return_exceptions=True)
        await state.hass.async_stop()
    return 0


def main() -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    return asyncio.run(
        _serve(
            {
                "configDir": sys.argv[1] if len(sys.argv) > 1 else os.environ.get("HA_FLOW_CONFIG_DIR", "./ha-flow-config"),
                "depsDir": sys.argv[2] if len(sys.argv) > 2 else os.environ.get("HA_FLOW_DEPS_DIR", "./ha-deps"),
                "frontendBase": os.environ.get("HA_FLOW_FRONTEND_BASE", "http://127.0.0.1:8123"),
                "componentsOverlayDir": os.environ.get("HA_FLOW_COMPONENTS_DIR"),
                "setupOnCreate": os.environ.get("HA_FLOW_SETUP_ON_CREATE", "false").lower() == "true",
            }
        )
    )


if __name__ == "__main__":
    raise SystemExit(main())

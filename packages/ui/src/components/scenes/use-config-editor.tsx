/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import {
  instantiateAutomationTemplate,
  type AutomationTemplateContext,
  type EditableConfig,
  type EditableKind,
  type ManagementPort,
  type ParseAutomationFlowOptions,
} from '@haus/core/transport';
import {
  AutomationEditorModal,
  AutomationEditorScreen,
  type AutomationButtonControllerChoice,
  type AutomationEntityChoice,
  type AutomationSceneChoice,
} from '../automations/index.js';
import { ConflictQuestion } from './conflict-question.js';
import { SceneEditorModal, type SceneRoomChoice } from './editor-modal.js';
import type { SceneControllableDevice } from './target-grid.js';
import { useConfigDraft } from './use-config-draft.js';

const isRec = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export interface EditableEntitySeed {
  readonly entityId: string;
  readonly configId?: string;
  readonly friendlyName: string;
  readonly icon?: string;
  readonly fallbackSceneEntities?: Record<string, unknown>;
}

export interface UnifiedConfigEditorProps {
  readonly kind: EditableKind;
  readonly configRevision?: string;
  readonly asScreen?: boolean;
  readonly columns?: number;
  readonly entity?: EditableEntitySeed;
  readonly initialTemplateId?: string;
  readonly templateContext?: AutomationTemplateContext;
  readonly demo: boolean;
  readonly management?: ManagementPort;
  readonly devices: readonly SceneControllableDevice[];
  readonly scenes?: readonly AutomationSceneChoice[];
  readonly roomOptions?: readonly SceneRoomChoice[];
  readonly entityOptions: readonly AutomationEntityChoice[];
  readonly buttonControllers?: readonly AutomationButtonControllerChoice[];
  readonly targetPlatform?: 'hub' | 'ha';
  readonly resolveDeviceEventEntity?: ParseAutomationFlowOptions['resolveDeviceEventEntity'];
  readonly serviceOptions: readonly { readonly value: string; readonly label: string }[];
  readonly onTestSceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  readonly onTestAutomationActions?: (actions: readonly Record<string, unknown>[]) => Promise<void>;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

const emptyConfig = (kind: EditableKind): EditableConfig =>
  kind === 'scene'
    ? { name: '', entities: {} }
    : {
        alias: '',
        description: '',
        triggers: [{ trigger: 'sun', event: 'sunset' }],
        conditions: [],
        actions: [],
        mode: 'single',
        initial_state: false,
      };

/** What a preview without a hub shows of an item. */
function fallbackConfig(kind: EditableKind, entity: EditableEntitySeed | undefined) {
  const empty = emptyConfig(kind);
  if (!entity) return empty;
  return kind === 'scene'
    ? {
        ...empty,
        name: entity.friendlyName,
        ...(entity.icon ? { icon: entity.icon } : {}),
        entities: entity.fallbackSceneEntities ?? {},
      }
    : { ...empty, alias: entity.friendlyName };
}

export function UnifiedConfigEditorModal({
  kind,
  configRevision,
  asScreen = false,
  columns = 3,
  entity,
  initialTemplateId,
  templateContext,
  demo,
  management,
  devices,
  scenes = [],
  roomOptions,
  entityOptions,
  buttonControllers = [],
  targetPlatform = 'hub',
  resolveDeviceEventEntity,
  serviceOptions,
  onTestSceneEntities,
  onTestAutomationActions,
  onClose,
  onSaved,
}: UnifiedConfigEditorProps) {
  const [config, setConfig] = useState<EditableConfig>(() =>
    kind === 'automation' && initialTemplateId
      ? instantiateAutomationTemplate(initialTemplateId, templateContext)
      : emptyConfig(kind),
  );
  const [advanced, setAdvanced] = useState(false);
  const [jsonText, setJsonText] = useState(() => JSON.stringify(config, null, 2));
  const [jsonError, setJsonError] = useState('');
  const [dirty, setDirty] = useState(Boolean(initialTemplateId));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [testMessage, setTestMessage] = useState('');

  const show = (next: EditableConfig) => {
    setConfig(next);
    setJsonText(JSON.stringify(next, null, 2));
    setJsonError('');
    setDirty(false);
    if (next.use_blueprint) setAdvanced(true);
  };
  const draft = useConfigDraft({
    kind,
    configId: entity?.configId,
    existing: Boolean(entity),
    fallback: fallbackConfig(kind, entity),
    configRevision,
    management: demo ? undefined : management,
    onLoaded: show,
    onDone: () => {
      onSaved();
      onClose();
    },
  });
  const { loading, busy, error, question, setBusy, setError } = draft;

  const updateConfig = (next: EditableConfig) => {
    setConfig(next);
    setJsonText(JSON.stringify(next, null, 2));
    setJsonError('');
    setDirty(true);
  };

  const handleJsonChange = (raw: string) => {
    setJsonText(raw);
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRec(parsed)) throw new Error('Configuration must be a JSON object.');
      setJsonError('');
      setConfig(parsed);
      setDirty(true);
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const handleSave = () => {
    setError('');
    if (advanced && jsonError) {
      setError(jsonError);
      return;
    }
    draft.save(config);
  };
  const handleDelete = () => {
    setConfirmDelete(false);
    draft.remove(config);
  };

  const over =
    question?.kind === 'changed'
      ? { opened: question.now, baseRevision: question.baseRevision }
      : undefined;
  const notice = question ? (
    <ConflictQuestion
      kind={kind}
      question={question}
      draft={config}
      onSave={(next) => {
        updateConfig(next);
        draft.save(next, over);
      }}
      onUseTheirs={() => over && draft.accept(over.opened, over.baseRevision)}
      onDeleteAnyway={() => draft.remove(over?.opened ?? config, over)}
      onSaveAsNew={() => draft.saveAsNew(config)}
      onDiscard={onClose}
      onDismiss={draft.dismiss}
    />
  ) : undefined;

  const canDelete = Boolean(entity && draft.opened && !demo && management);

  if (kind === 'scene') {
    const sceneEntities = isRec(config.entities) ? config.entities : {};
    return (
      <SceneEditorModal
        editing={Boolean(entity)}
        demo={demo}
        loading={loading}
        busy={busy}
        canDelete={canDelete}
        advanced={advanced}
        error={error || undefined}
        notice={notice}
        jsonText={jsonText}
        jsonError={jsonError || undefined}
        testMessage={testMessage || undefined}
        confirmDiscard={confirmDiscard}
        confirmDelete={confirmDelete}
        nameValue={String(config.name ?? '')}
        sceneIcon={typeof config.icon === 'string' ? config.icon : undefined}
        roomId={typeof config.room_id === 'string' ? config.room_id : ''}
        roomOptions={roomOptions}
        entities={sceneEntities}
        devices={devices}
        onSetAdvanced={(nextAdv) => {
          if (nextAdv) setJsonText(JSON.stringify(config, null, 2));
          setAdvanced(nextAdv);
        }}
        onNameChange={(name) => updateConfig({ ...config, name })}
        onSceneIconChange={(icon) => updateConfig({ ...config, icon })}
        onRoomChange={
          roomOptions
            ? (roomId) => {
                const next = { ...config };
                if (roomId) next.room_id = roomId;
                else delete next.room_id;
                updateConfig(next);
              }
            : undefined
        }
        onEntitiesChange={(entities) => updateConfig({ ...config, entities })}
        onJsonChange={handleJsonChange}
        onTestScene={() => {
          if (!onTestSceneEntities) return;
          setBusy(true);
          setError('');
          setTestMessage('');
          void onTestSceneEntities(sceneEntities)
            .then(() => setTestMessage('Applied to your accessories. Save to keep this scene.'))
            .catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : String(reason)),
            )
            .finally(() => setBusy(false));
        }}
        onRequestClose={() => (dirty ? setConfirmDiscard(true) : onClose())}
        onConfirmDiscard={onClose}
        onCancelDiscard={() => setConfirmDiscard(false)}
        onRequestDelete={() => setConfirmDelete(true)}
        onConfirmDelete={handleDelete}
        onCancelDelete={() => setConfirmDelete(false)}
        onSave={handleSave}
      />
    );
  }

  const rawActions = Array.isArray(config.actions)
    ? config.actions.filter(isRec)
    : Array.isArray(config.action)
      ? config.action.filter(isRec)
      : [];

  const automationProps = {
    editing: Boolean(entity),
    demo,
    loading,
    busy,
    canDelete,
    advanced,
    columns,
    error: error || undefined,
    notice,
    jsonText,
    jsonError: jsonError || undefined,
    testMessage: testMessage || undefined,
    confirmDiscard,
    confirmDelete,
    config,
    devices,
    scenes,
    entityOptions,
    buttonControllers,
    targetPlatform,
    resolveDeviceEventEntity,
    serviceOptions,
    onSetAdvanced: (nextAdv: boolean) => {
      if (nextAdv) setJsonText(JSON.stringify(config, null, 2));
      setAdvanced(nextAdv);
    },
    onConfigChange: updateConfig,
    onApplyTemplate: (tplId: string) =>
      updateConfig(instantiateAutomationTemplate(tplId, templateContext)),
    onJsonChange: handleJsonChange,
    onTestActions: onTestAutomationActions
      ? () => {
          setBusy(true);
          setError('');
          setTestMessage('');
          void onTestAutomationActions(rawActions)
            .then(() => setTestMessage('Ran actions on your home.'))
            .catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : String(reason)),
            )
            .finally(() => setBusy(false));
        }
      : undefined,
    onRequestClose: () => (dirty ? setConfirmDiscard(true) : onClose()),
    onConfirmDiscard: onClose,
    onCancelDiscard: () => setConfirmDiscard(false),
    onRequestDelete: () => setConfirmDelete(true),
    onConfirmDelete: handleDelete,
    onCancelDelete: () => setConfirmDelete(false),
    onSave: handleSave,
  };

  return asScreen ? (
    <AutomationEditorScreen {...automationProps} />
  ) : (
    <AutomationEditorModal {...automationProps} />
  );
}

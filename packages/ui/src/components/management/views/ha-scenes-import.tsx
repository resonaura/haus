/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useRef, useState } from 'react';
import {
  buildDemoSceneTransferBundleJson,
  buildInitialSceneImportEntries,
  importSceneTransferBundle,
  MAX_SCENE_TRANSFER_BYTES,
  parseSceneTransferBundleText,
  simulateDemoSceneTransferImport,
  type HaSceneImport,
  type ManagementPort,
  type SceneImportSummary,
  type SceneRoomRef,
} from '@haus/core/transport';
import { HaScenesImportModal } from '../ha-scenes-import-modal.js';
import type { PickTextFileFn } from './file-picker.js';

export function ConnectedHaScenesImportModal({
  demo,
  existingIds,
  rooms,
  management,
  pickTextFile,
  onClose,
  onComplete,
}: {
  readonly demo?: boolean;
  readonly existingIds: ReadonlySet<string>;
  readonly rooms: readonly SceneRoomRef[];
  readonly management?: ManagementPort;
  readonly pickTextFile?: PickTextFileFn;
  readonly onClose: () => void;
  readonly onComplete: () => void;
}) {
  const payloadsRef = useRef<HaSceneImport[]>([]);
  const stagedIdsRef = useRef(new Set<string>());
  const [entries, setEntries] = useState<SceneImportSummary[]>([]);
  const [fileName, setFileName] = useState('');
  const [rawJson, setRawJson] = useState('');
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [completed, setCompleted] = useState(0);
  const [complete, setComplete] = useState(false);

  const resetState = () => {
    setError('');
    payloadsRef.current = [];
    stagedIdsRef.current.clear();
    setEntries([]);
    setCompleted(0);
    setComplete(false);
  };

  const loadBundleText = (text: string, label: string, byteLength?: number) => {
    resetState();
    try {
      const scenes = parseSceneTransferBundleText(text, byteLength);
      payloadsRef.current = scenes;
      setEntries(buildInitialSceneImportEntries(scenes, existingIds));
      setFileName(label);
    } catch (cause) {
      setFileName('');
      setError(cause instanceof Error ? cause.message : 'Could not read this file.');
    }
  };

  const handlePickFile = async () => {
    if (!pickTextFile || importing) return;
    try {
      const picked = await pickTextFile({
        prompt: 'Choose Home Assistant scenes transfer file',
        maxBytes: MAX_SCENE_TRANSFER_BYTES,
        maxBytesError: 'The scene transfer file exceeds 256 KB.',
      });
      if (!picked) return;
      setRawJson(picked.text);
      loadBundleText(picked.text, picked.name, picked.byteLength);
    } catch (cause) {
      resetState();
      setFileName('');
      setError(cause instanceof Error ? cause.message : 'Could not read this file.');
    }
  };

  const handleLoadSample = () => {
    if (importing) return;
    const sample = buildDemoSceneTransferBundleJson();
    setRawJson(sample);
    loadBundleText(sample, 'willow-house-ha-scenes.json');
  };

  const handleImport = async () => {
    if (importing || payloadsRef.current.length === 0) return;
    setImporting(true);
    setError('');
    try {
      if (management) {
        const result = await importSceneTransferBundle(
          management,
          payloadsRef.current,
          rooms,
          (progress) => {
            setEntries([...progress.entries]);
            setCompleted(progress.completed);
          },
          stagedIdsRef.current,
        );
        setEntries([...result.entries]);
        setCompleted(result.completed);
        onComplete();
        setComplete(true);
        return;
      }
      if (demo) {
        const result = simulateDemoSceneTransferImport(
          payloadsRef.current,
          rooms,
          existingIds,
          (progress) => {
            setEntries([...progress.entries]);
            setCompleted(progress.completed);
          },
        );
        setEntries([...result.entries]);
        setCompleted(result.completed);
        onComplete();
        setComplete(true);
        return;
      }
      setError('Connect to a Haus Hub to import Home Assistant scenes.');
    } catch (cause) {
      if (stagedIdsRef.current.size > 0) onComplete();
      setError(cause instanceof Error ? cause.message : 'Scene import stopped before completion.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <HaScenesImportModal
      fileName={fileName || undefined}
      entries={entries}
      importing={importing}
      complete={complete}
      completed={completed}
      error={error || undefined}
      onPickFile={pickTextFile ? () => void handlePickFile() : undefined}
      onLoadSample={demo ? handleLoadSample : undefined}
      allowJsonPaste
      rawJson={rawJson}
      onRawJsonChange={setRawJson}
      onParseJson={() => loadBundleText(rawJson, 'Pasted scenes JSON')}
      onImport={() => void handleImport()}
      onClose={onClose}
    />
  );
}

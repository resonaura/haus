/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  advanceDemoConfigFlow,
  buildFlowStartPayload,
  extractFlowErrorMessage,
  fetchLiveStepTranslations,
  flowBasePath,
  installLiveCatalogPlugin,
  isCompletedFlowStep,
  loadLiveCatalogPluginDetail,
  parseFlowStep,
  pluginInfoFromDriver,
  saveLiveApplicationCredentials,
  schemaDefaultsForFlow,
  startDemoConfigFlow,
  submitLiveOAuthCallback,
  validateFlowFormValues,
  type BrandCatalogItem,
  type EcosystemPluginInstallInfo,
  type FlowStartTarget,
  type FlowStepRecord,
  type ManagementPort,
  type ParsedOAuthCallbackInput,
  type RpcRequest,
} from '@haus/core/transport';
import type { FlowUnsupportedInfo } from '../components/connections/flow/result-step.js';

export function useConfigFlow({
  initialTarget,
  autoStartLive,
  demo,
  isHubSession,
  management,
  requestRpc,
  assessStep,
  onEnterFlowView,
  onSaved,
}: {
  readonly initialTarget?: FlowStartTarget;
  readonly autoStartLive: boolean;
  readonly demo?: boolean;
  readonly isHubSession: boolean;
  readonly management?: ManagementPort;
  readonly requestRpc?: RpcRequest;
  readonly assessStep?: (
    step: FlowStepRecord | null,
    isHubSession: boolean,
    demo: boolean,
  ) => FlowUnsupportedInfo | null;
  readonly onEnterFlowView: () => void;
  readonly onSaved?: () => void;
}) {
  const [flowTarget, setFlowTarget] = useState<FlowStartTarget>(() => initialTarget ?? {});
  const [flowStep, setFlowStep] = useState<FlowStepRecord | null>(() => {
    if (!demo || !initialTarget) return null;
    const d = initialTarget.repair?.domain ?? initialTarget.domain;
    return d ? startDemoConfigFlow(d, initialTarget.title, initialTarget) : null;
  });
  const [stepTranslations, setStepTranslations] = useState<Readonly<Record<string, string>>>({});
  const [flowValues, setFlowValues] = useState<Record<string, unknown>>(() =>
    flowStep?.data_schema ? schemaDefaultsForFlow(flowStep.data_schema) : {},
  );
  const [flowFieldErrors, setFlowFieldErrors] = useState<Record<string, string>>({});
  const [flowPickerQuery, setFlowPickerQuery] = useState('');
  const [selectedBrand, setSelectedBrand] = useState<BrandCatalogItem | null>(null);
  const [selectedPlugin, setSelectedPlugin] = useState<EcosystemPluginInstallInfo | null>(null);
  const [pluginLoading, setPluginLoading] = useState(false);
  const [pluginInstalled, setPluginInstalled] = useState(false);
  const [pluginStage, setPluginStage] = useState<string | undefined>(undefined);
  const [flowBusy, setFlowBusy] = useState(false);
  const [flowError, setFlowError] = useState('');

  const ownsFlowRef = useRef(false);
  const flowPollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef(0);
  const autoStartedKeyRef = useRef<string | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onEnterFlowViewRef = useRef(onEnterFlowView);
  onEnterFlowViewRef.current = onEnterFlowView;
  const managementRef = useRef(management);
  managementRef.current = management;
  const flowTargetRef = useRef<FlowStartTarget>(flowTarget);
  flowTargetRef.current = flowTarget;
  const flowStepRef = useRef<FlowStepRecord | null>(flowStep);
  flowStepRef.current = flowStep;

  useEffect(
    () => () => {
      if (flowPollRef.current) clearTimeout(flowPollRef.current);
      const activeFlow = flowStepRef.current;
      const mgmt = managementRef.current;
      if (
        !demo &&
        mgmt &&
        activeFlow &&
        ownsFlowRef.current &&
        activeFlow.type !== 'create_entry' &&
        activeFlow.type !== 'abort'
      ) {
        const base = flowBasePath(flowTargetRef.current);
        void mgmt
          .management({ method: 'DELETE', path: `${base}/${activeFlow.flow_id}` })
          .catch(() => {});
      }
    },
    [demo],
  );

  const activeStepDomain =
    flowStep?.handler ?? flowTarget.repair?.domain ?? flowTarget.domain ?? '';
  const activeTranslationDomain = flowStep?.translation_domain;
  const activeSupportedBy = flowStep?.supported_by;
  const activeCategory: 'issues' | 'options' | 'config' = flowTarget.repair
    ? 'issues'
    : flowTarget.kind === 'options'
      ? 'options'
      : 'config';

  useEffect(() => {
    if (demo || !requestRpc || !activeStepDomain) return;
    let active = true;
    const domains = [activeStepDomain, activeTranslationDomain, activeSupportedBy].filter(
      (d): d is string => Boolean(d),
    );
    void fetchLiveStepTranslations(requestRpc, domains, activeCategory).then((tr) => {
      if (active) setStepTranslations((prev) => ({ ...prev, ...tr }));
    });
    return () => {
      active = false;
    };
  }, [
    activeCategory,
    activeStepDomain,
    activeSupportedBy,
    activeTranslationDomain,
    demo,
    requestRpc,
  ]);

  const acceptFlowStep = useCallback(
    (next: FlowStepRecord) => {
      if (flowPollRef.current) {
        clearTimeout(flowPollRef.current);
        flowPollRef.current = null;
      }
      const prev = flowStepRef.current;
      const sameStep =
        Boolean(prev) &&
        prev!.flow_id === next.flow_id &&
        prev!.step_id === next.step_id &&
        prev!.type === next.type;
      flowStepRef.current = next;
      setFlowStep(next);
      setFlowFieldErrors({});
      const defaults = schemaDefaultsForFlow(next.data_schema ?? []);
      // Keep user-entered values if the server re-prompts the same step (e.g. validation error).
      setFlowValues((current) => (sameStep ? { ...defaults, ...current } : defaults));
      if (isCompletedFlowStep(next)) onSavedRef.current?.();
      const mgmt = managementRef.current;
      if (
        ['progress', 'progress_done', 'external', 'external_done'].includes(next.type) &&
        !demo &&
        mgmt
      ) {
        const base = flowBasePath(flowTargetRef.current);
        const seq = requestSeqRef.current;
        flowPollRef.current = setTimeout(() => {
          void mgmt
            .management({ method: 'GET', path: `${base}/${next.flow_id}` })
            .then((res) => {
              if (requestSeqRef.current === seq) acceptFlowStep(parseFlowStep(res));
            })
            .catch((err: unknown) => {
              if (requestSeqRef.current === seq) setFlowError(extractFlowErrorMessage(err));
            });
        }, 1200);
      }
    },
    [demo],
  );

  const openFlowTarget = useCallback(
    (target: FlowStartTarget, options?: { readonly brand?: BrandCatalogItem | null }) => {
      if (flowPollRef.current) {
        clearTimeout(flowPollRef.current);
        flowPollRef.current = null;
      }
      const seq = ++requestSeqRef.current;
      setFlowTarget(target);
      setFlowError('');
      setSelectedPlugin(null);
      setPluginInstalled(false);
      setPluginStage(undefined);
      setSelectedBrand(options?.brand ?? null);
      onEnterFlowViewRef.current();
      if (demo) {
        const domain = target.repair?.domain ?? target.domain;
        if (domain) {
          ownsFlowRef.current = true;
          acceptFlowStep(startDemoConfigFlow(domain, target.title, target));
        } else {
          setFlowStep(null);
        }
        return;
      }
      const mgmt = managementRef.current;
      if (!mgmt) {
        setFlowError('Connect your Haus Hub to configure integrations.');
        return;
      }
      if (!target.flowId && !target.domain && !target.entryId && !target.repair) {
        setFlowStep(null);
        return;
      }
      setFlowBusy(true);
      const base = flowBasePath(target);
      const req = target.flowId
        ? mgmt.management({ method: 'GET', path: `${base}/${target.flowId}` })
        : mgmt.management({
            method: 'POST',
            path: base,
            data: buildFlowStartPayload(target, target.repair?.domain ?? target.domain ?? ''),
          });
      void req
        .then((res) => {
          if (requestSeqRef.current !== seq) return;
          ownsFlowRef.current = !target.flowId;
          acceptFlowStep(parseFlowStep(res));
        })
        .catch((err: unknown) => {
          if (requestSeqRef.current === seq) setFlowError(extractFlowErrorMessage(err));
        })
        .finally(() => {
          if (requestSeqRef.current === seq) setFlowBusy(false);
        });
    },
    [acceptFlowStep, demo],
  );

  const initialTargetKey = initialTarget
    ? JSON.stringify([
        initialTarget.flowId ?? '',
        initialTarget.domain ?? '',
        initialTarget.entryId ?? '',
        initialTarget.kind ?? '',
        initialTarget.reauth ?? false,
        initialTarget.reconfigure ?? false,
        initialTarget.repair?.domain ?? '',
        initialTarget.repair?.issue_id ?? '',
      ])
    : null;

  useEffect(() => {
    if (demo || !autoStartLive || !initialTarget || !initialTargetKey) return;
    // Live snapshot refreshes must never restart an already-opened flow or wipe typed input.
    if (autoStartedKeyRef.current === initialTargetKey) return;
    autoStartedKeyRef.current = initialTargetKey;
    openFlowTarget(initialTarget);
  }, [autoStartLive, demo, initialTarget, initialTargetKey, openFlowTarget]);

  const submitFlow = (payload: Record<string, unknown>) => {
    if (!flowStep) return;
    if (demo) {
      acceptFlowStep(advanceDemoConfigFlow(flowStep, payload));
      return;
    }
    const mgmt = managementRef.current;
    if (!mgmt) return;
    const seq = ++requestSeqRef.current;
    setFlowBusy(true);
    setFlowError('');
    void mgmt
      .management({
        method: 'POST',
        path: `${flowBasePath(flowTarget)}/${flowStep.flow_id}`,
        data: payload,
      })
      .then((res) => {
        if (requestSeqRef.current === seq) acceptFlowStep(parseFlowStep(res));
      })
      .catch((err: unknown) => {
        if (requestSeqRef.current === seq) setFlowError(extractFlowErrorMessage(err));
      })
      .finally(() => {
        if (requestSeqRef.current === seq) setFlowBusy(false);
      });
  };

  const launchDriver = (driver: BrandCatalogItem) => {
    const pluginInfo = pluginInfoFromDriver(driver);
    if (pluginInfo) {
      setSelectedPlugin(pluginInfo);
      setPluginInstalled(Boolean(driver.installed));
      setPluginStage(undefined);
      setFlowError('');
      onEnterFlowView();
      if (!demo && management) {
        setPluginLoading(true);
        void loadLiveCatalogPluginDetail(management, pluginInfo)
          .then((enriched) => setSelectedPlugin(enriched))
          .catch(() => {})
          .finally(() => setPluginLoading(false));
      }
      return;
    }
    openFlowTarget({ ...flowTarget, domain: driver.domain ?? driver.id, title: driver.title });
  };

  const installPlugin = () => {
    if (!selectedPlugin) return;
    if (demo) {
      setFlowBusy(true);
      setPluginStage('pulling');
      setTimeout(() => {
        setPluginStage('complete');
        setPluginInstalled(true);
        setFlowBusy(false);
        onSaved?.();
      }, 300);
      return;
    }
    setFlowBusy(true);
    setFlowError('');
    void installLiveCatalogPlugin({
      management,
      requestRpc,
      plugin: selectedPlugin,
      onStage: setPluginStage,
    })
      .then(() => {
        setPluginInstalled(true);
        onSaved?.();
      })
      .catch((err: unknown) => setFlowError(extractFlowErrorMessage(err)))
      .finally(() => setFlowBusy(false));
  };

  const unsupported = useMemo(
    () => (assessStep ? assessStep(flowStep, isHubSession, Boolean(demo)) : null),
    [assessStep, demo, flowStep, isHubSession],
  );

  return {
    flowTarget,
    flowStep,
    stepTranslations,
    flowValues,
    flowFieldErrors,
    flowPickerQuery,
    selectedBrand,
    selectedPlugin,
    pluginLoading,
    pluginInstalled,
    pluginStage,
    flowBusy,
    flowError,
    unsupported,
    setFlowTarget,
    setFlowValues,
    setFlowPickerQuery,
    setSelectedBrand,
    setFlowError,
    openFlowTarget,
    acceptFlowStep,
    markOwnedFlow: () => {
      ownsFlowRef.current = true;
    },
    launchDriver,
    installPlugin,
    clearPlugin: () => {
      setSelectedPlugin(null);
      setPluginInstalled(false);
      setPluginStage(undefined);
      setFlowError('');
    },
    submitForm: () => {
      const errs = validateFlowFormValues(flowStep?.data_schema ?? [], flowValues);
      if (Object.keys(errs).length > 0) {
        setFlowFieldErrors(errs);
        return;
      }
      submitFlow(flowValues);
    },
    selectMenu: (optionKey: string) => submitFlow({ next_step_id: optionKey }),
    submitOAuthCallback:
      management && flowStep
        ? (parsed: ParsedOAuthCallbackInput) => {
            setFlowBusy(true);
            setFlowError('');
            void submitLiveOAuthCallback(management, flowStep.flow_id, parsed)
              .then((next) => acceptFlowStep(next))
              .catch((err: unknown) => setFlowError(extractFlowErrorMessage(err)))
              .finally(() => setFlowBusy(false));
          }
        : undefined,
    saveAppCredentials:
      management && activeStepDomain
        ? (clientId: string, clientSecret: string) => {
            setFlowBusy(true);
            setFlowError('');
            void saveLiveApplicationCredentials(
              management,
              activeStepDomain,
              clientId,
              clientSecret,
            )
              .then(() => openFlowTarget({ ...flowTarget, domain: activeStepDomain }))
              .catch((err: unknown) => setFlowError(extractFlowErrorMessage(err)))
              .finally(() => setFlowBusy(false));
          }
        : undefined,
  };
}

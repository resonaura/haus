/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
export { createHubService, type HubServiceOptions } from './application.js';
export { runtimeConfig, type RuntimeConfig, type NvrConfig } from './config.js';
export { NvrRuntime, type NvrDependencies } from './nvr.js';
export {
  nvrMdnsConfiguration,
  startNvrMdnsAdvertisement,
  type DiscoveryOptions,
} from '../platform/mdns.js';
export {
  SUPPORTED_HA_APPLIANCES,
  defaults,
  validateOptions,
  loadHubOptions,
  loadConfig,
  type HubOptions,
  type LoadedHubConfig,
} from '../platform/options.js';
export {
  assessWslEnvironment,
  detectWslEnvironment,
  isPrivateIpv4,
  isVirtualBridgeInterface,
  isWindowsMountPath,
  parseProcNetRouteDefaultGateway,
  parseWslConfSystemd,
  parseWslConfigNetworkingMode,
  type WslAssessmentOptions,
  type WslDiagnosticCode,
  type WslEnvironmentAssessment,
  type WslEnvironmentInfo,
  type WslEnvironmentProbe,
  type WslNetworkingMode,
} from '../platform/wsl.js';
export {
  formatWslPreflightReport,
  inspectWslPreflight,
  mergeIniKeys,
  mergeWslConfBootSystemd,
  mergeWslConfigMirrored,
  renderHubEnvFile,
  renderSystemdHubService,
  type CommandAvailability,
  type HubEnvTemplateOptions,
  type SystemdHubUnitOptions,
  type WslInspectOptions,
  type WslPreflightReport,
} from './wsl-setup.js';
export { createNestApp, type NestAppOptions } from '../nest.js';
export { AppModule } from '../app.module.js';

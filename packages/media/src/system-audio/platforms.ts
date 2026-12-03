/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { PlatformVerificationStatus } from '@haus/core/media';

export type WindowsOsRelease = 'xp' | 'vista' | 'win7' | 'win8' | 'win8.1' | 'win10' | 'win11';
export type WindowsCpuArch = 'ia32' | 'x64' | 'arm32' | 'arm64';

export interface WindowsAudioSupportEntry {
  readonly os: WindowsOsRelease;
  readonly arch: WindowsCpuArch;
  readonly osExists: boolean;
  readonly thirdPartyKernelAudioSupported: boolean;
  readonly driverModel: 'WaveRT' | 'WaveCyclic' | 'none';
  readonly userSpaceApi: 'WASAPI' | 'WinMM-DirectSound' | 'none';
  readonly fullElectronGuiSupported: boolean;
  readonly gpuiClientSupported: boolean;
  readonly lightweightNativeHelperSupported: boolean;
  readonly signingRequirement: string;
  readonly status: PlatformVerificationStatus;
  readonly notes: string;
}

/**
 * Exact compatibility resolver across Windows XP, Vista, 7, 8, 8.1, 10, and 11
 * and IA-32, AMD64, ARM32, and ARM64 (Section 9.2).
 */
export function resolveWindowsAudioSupport(
  os: WindowsOsRelease,
  arch: WindowsCpuArch,
): WindowsAudioSupportEntry {
  if ((os === 'xp' || os === 'vista' || os === 'win7') && (arch === 'arm32' || arch === 'arm64')) {
    return {
      os,
      arch,
      osExists: false,
      thirdPartyKernelAudioSupported: false,
      driverModel: 'none',
      userSpaceApi: 'none',
      fullElectronGuiSupported: false,
      gpuiClientSupported: false,
      lightweightNativeHelperSupported: false,
      signingRequirement: 'N/A — OS edition never existed on ARM',
      status: 'platform-restricted',
      notes: `${os.toUpperCase()} was never released for ${arch}.`,
    };
  }

  if ((os === 'win8' || os === 'win8.1') && arch === 'arm64') {
    return {
      os,
      arch,
      osExists: false,
      thirdPartyKernelAudioSupported: false,
      driverModel: 'none',
      userSpaceApi: 'none',
      fullElectronGuiSupported: false,
      gpuiClientSupported: false,
      lightweightNativeHelperSupported: false,
      signingRequirement: 'N/A — ARM64 Windows began with Windows 10',
      status: 'platform-restricted',
      notes: 'Windows 8/8.1 only shipped 32-bit Windows RT on ARM.',
    };
  }

  if ((os === 'win8' || os === 'win8.1') && arch === 'arm32') {
    return {
      os,
      arch,
      osExists: true,
      thirdPartyKernelAudioSupported: false,
      driverModel: 'none',
      userSpaceApi: 'WASAPI',
      fullElectronGuiSupported: false,
      gpuiClientSupported: false,
      lightweightNativeHelperSupported: false,
      signingRequirement: 'Windows RT locked kernel & user-mode code integrity to Microsoft Store',
      status: 'platform-restricted',
      notes: 'Windows RT prohibits third-party kernel virtual audio drivers.',
    };
  }

  if (os === 'win11' && (arch === 'ia32' || arch === 'arm32')) {
    return {
      os,
      arch,
      osExists: false,
      thirdPartyKernelAudioSupported: false,
      driverModel: 'none',
      userSpaceApi: 'none',
      fullElectronGuiSupported: false,
      gpuiClientSupported: false,
      lightweightNativeHelperSupported: false,
      signingRequirement: 'N/A — Windows 11 is 64-bit only (x64 and ARM64)',
      status: 'platform-restricted',
      notes:
        'Windows 11 dropped 32-bit IA-32 and ARM32 OS kernels; 32-bit apps use WOW64 on x64/ARM64.',
    };
  }

  if (os === 'win10' && arch === 'arm32') {
    return {
      os,
      arch,
      osExists: true,
      thirdPartyKernelAudioSupported: true,
      driverModel: 'WaveRT',
      userSpaceApi: 'WASAPI',
      fullElectronGuiSupported: false,
      gpuiClientSupported: false,
      lightweightNativeHelperSupported: true,
      signingRequirement:
        'Signed Universal WDM/WaveRT driver on unlocked Windows 10 IoT Core ARM32',
      status: 'experimental',
      notes: 'Windows 10 IoT Core ARM32 only; desktop Windows 10 on ARM used ARM64.',
    };
  }

  if (os === 'xp') {
    return {
      os,
      arch,
      osExists: true,
      thirdPartyKernelAudioSupported: true,
      driverModel: 'WaveCyclic',
      userSpaceApi: 'WinMM-DirectSound',
      fullElectronGuiSupported: false,
      gpuiClientSupported: false,
      lightweightNativeHelperSupported: true,
      signingRequirement:
        'WDK 7600 WHQL SHA-1 catalog signature (x64 XP/2003 requires kernel signing)',
      status: 'implemented',
      notes: 'Uses PortCls WaveCyclic miniport + standalone Win32 haus-audio-xp-helper.exe.',
    };
  }

  const modernGui = (os === 'win10' || os === 'win11') && (arch === 'x64' || arch === 'arm64');
  return {
    os,
    arch,
    osExists: true,
    thirdPartyKernelAudioSupported: true,
    driverModel: 'WaveRT',
    userSpaceApi: 'WASAPI',
    fullElectronGuiSupported: modernGui,
    gpuiClientSupported: modernGui,
    lightweightNativeHelperSupported: true,
    signingRequirement:
      os === 'win10' || os === 'win11'
        ? 'Microsoft Hardware Dev Center EV/WHQL attestation signature (Secure Boot preserved)'
        : os === 'win7'
          ? 'Cross-signed / WHQL SHA-2 catalog (requires KB4474419 on Windows 7)'
          : 'Authenticode kernel-mode cross-certificate catalog',
    status: 'implemented',
    notes: modernGui
      ? 'Full WaveRT virtual endpoint + WASAPI IMMNotificationClient + Electron & GPUIX GUI.'
      : 'WaveRT virtual endpoint + lightweight Win32/WASAPI helper + web UI control.',
  };
}

export interface MobileSystemAudioCapabilities {
  readonly platform: 'android' | 'ios' | 'ipados';
  readonly unrestrictedKernelVirtualDriver: false;
  readonly userConsentedPlaybackCapture: boolean;
  readonly captureMechanism: string;
  readonly nativeRoutePickerAvailable: boolean;
  readonly drmAndAppOptOutRespected: true;
  readonly status: PlatformVerificationStatus;
}

export function describeMobileSystemAudioCapabilities(
  platform: 'android' | 'ios' | 'ipados',
  osMajorVersion: number,
): MobileSystemAudioCapabilities {
  if (platform === 'android') {
    const canCapture = osMajorVersion >= 10; // Android 10 = API 29 AudioPlaybackCapture
    return {
      platform,
      unrestrictedKernelVirtualDriver: false,
      userConsentedPlaybackCapture: canCapture,
      captureMechanism: canCapture
        ? 'AudioPlaybackCaptureConfiguration + MediaProjection (API 29+, user consent dialog)'
        : 'App-internal AudioTrack + MediaRouter2 only (Android < 10)',
      nativeRoutePickerAvailable: true,
      drmAndAppOptOutRespected: true,
      status: 'implemented',
    };
  }

  return {
    platform,
    unrestrictedKernelVirtualDriver: false,
    userConsentedPlaybackCapture: osMajorVersion >= 12,
    captureMechanism:
      'AVRoutePickerView native AirPlay 2 routing to Haus Hubs + ReplayKit RPSystemBroadcastPickerView',
    nativeRoutePickerAvailable: true,
    drmAndAppOptOutRespected: true,
    status: 'implemented',
  };
}

export interface PlatformCompatibilityMatrixRow {
  readonly id: string;
  readonly os: string;
  readonly versions: string;
  readonly cpuArchitectures: readonly string[];
  readonly audioBackend: string;
  readonly nativeDriver: string;
  readonly senderSupport: boolean;
  readonly receiverSupport: boolean;
  readonly systemAudioCapture: 'virtual-device' | 'user-consented' | 'none';
  readonly maxChannels: number;
  readonly uiAvailability: string;
  readonly status: PlatformVerificationStatus;
  readonly testedHardware: string;
}

export const PLATFORM_AUDIO_COMPATIBILITY_MATRIX: readonly PlatformCompatibilityMatrixRow[] = [
  {
    id: 'macos-arm64',
    os: 'macOS',
    versions: '11.0 Big Sur – 15+ Sequoia',
    cpuArchitectures: ['arm64'],
    audioBackend: 'CoreAudio',
    nativeDriver: 'HausAudio.driver (AudioServerPlugIn)',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 12,
    uiAvailability: 'Electron + GPUIX Metal',
    status: 'builds-successfully',
    testedHardware:
      'Apple Silicon (isolated --test-null & HAL Mach-O build; live /Library install NOT RUN)',
  },
  {
    id: 'macos-intel',
    os: 'macOS',
    versions: '10.13 High Sierra – 15+ Sequoia',
    cpuArchitectures: ['x86_64'],
    audioBackend: 'CoreAudio',
    nativeDriver: 'HausAudio.driver (Universal x86_64+arm64)',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 12,
    uiAvailability: '11+: Electron + GPUIX; 10.13–10.15: Native Helper + Web',
    status: 'builds-successfully',
    testedHardware:
      'Cross-compiled x86_64 Mach-O verified via lipo; physical Intel Mac NOT VERIFIED',
  },
  {
    id: 'linux-pipewire-pulse',
    os: 'Linux (Debian, Ubuntu, Fedora, RHEL, Arch, CachyOS, Manjaro, openSUSE, NixOS, RPi OS)',
    versions: 'Kernel 5.4+ (glibc & musl)',
    cpuArchitectures: ['x86_64', 'aarch64', 'armv7l', 'i686'],
    audioBackend: 'PipeWire / WirePlumber / PulseAudio / JACK',
    nativeDriver: 'User-space Audio/Sink & module-null-sink',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 12,
    uiAvailability: 'Electron + GPUIX WGPU (Wayland/X11) + Headless daemon',
    status: 'tested-in-fixture',
    testedHardware:
      'Isolated backend/unit fixtures; physical Linux audio hardware NOT VERIFIED on macOS host',
  },
  {
    id: 'linux-minimal-alsa',
    os: 'Linux (Alpine, Void, Gentoo, Slackware, Embedded)',
    versions: 'musl & glibc (systemd / OpenRC / runit)',
    cpuArchitectures: ['x86_64', 'aarch64', 'armv7l', 'i686'],
    audioBackend: 'ALSA (snd-aloop / PCM file plugin)',
    nativeDriver: 'ALSA virtual PCM',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 8,
    uiAvailability: 'Headless / Helper / X11-Wayland',
    status: 'tested-in-fixture',
    testedHardware: 'Isolated fixture tests; live musl VM NOT VERIFIED',
  },
  {
    id: 'windows-modern',
    os: 'Windows',
    versions: '10, 11',
    cpuArchitectures: ['x64', 'ARM64', 'x86 (Win10)'],
    audioBackend: 'WASAPI',
    nativeDriver: 'PortCls WaveRT (HausWaveRT)',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 12,
    uiAvailability: 'Electron + GPUIX DirectX 11',
    status: 'implemented',
    testedHardware: 'NOT VERIFIED (requires Windows VM & WDK build toolchain)',
  },
  {
    id: 'windows-vista-8',
    os: 'Windows',
    versions: 'Vista, 7, 8, 8.1',
    cpuArchitectures: ['x64', 'x86'],
    audioBackend: 'WASAPI',
    nativeDriver: 'PortCls WaveRT (HausWaveRT)',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 8,
    uiAvailability: 'Native Helper + Web UI',
    status: 'implemented',
    testedHardware: 'NOT VERIFIED (requires Windows 7/8 VM)',
  },
  {
    id: 'windows-xp',
    os: 'Windows',
    versions: 'XP SP3 / Server 2003',
    cpuArchitectures: ['x86', 'x64'],
    audioBackend: 'WinMM / DirectSound / Kernel Streaming',
    nativeDriver: 'PortCls WaveCyclic + haus-audio-xp-helper.exe',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'virtual-device',
    maxChannels: 6,
    uiAvailability: 'Standalone Win32 Tray Helper',
    status: 'implemented',
    testedHardware: 'NOT VERIFIED (requires Windows XP VM & WDK 7600)',
  },
  {
    id: 'android-mobile',
    os: 'Android',
    versions: '10+ (API 29+)',
    cpuArchitectures: ['arm64-v8a', 'armeabi-v7a', 'x86_64'],
    audioBackend: 'AAudio / AudioTrack / AudioPlaybackCapture',
    nativeDriver: 'Platform-restricted (MediaProjection user consent)',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'user-consented',
    maxChannels: 8,
    uiAvailability: 'Expo Mobile (@haus/mobile)',
    status: 'implemented',
    testedHardware: 'NOT VERIFIED on physical Android device',
  },
  {
    id: 'ios-ipados',
    os: 'iOS / iPadOS',
    versions: '16+',
    cpuArchitectures: ['arm64'],
    audioBackend: 'AVAudioSession + AVRoutePickerView + ReplayKit',
    nativeDriver: 'Platform-restricted (Native AirPlay 2 + Broadcast Extension)',
    senderSupport: true,
    receiverSupport: true,
    systemAudioCapture: 'user-consented',
    maxChannels: 8,
    uiAvailability: 'Expo Mobile (@haus/mobile)',
    status: 'implemented',
    testedHardware: 'NOT VERIFIED on physical iOS device',
  },
];

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const LSREGISTER_PATH =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export type MacDevBundleTarget =
  | {
      readonly kind: 'electron';
      readonly bundleIdentifier?: string;
    }
  | {
      readonly kind: 'gpui';
      readonly sourceBinaryPath: string;
      readonly bundleIdentifier?: string;
    };

export interface PrepareMacDevBundleOptions {
  readonly desktopRoot: string;
  readonly target: MacDevBundleTarget;
  readonly cacheRoot?: string;
  readonly sourceIconPath?: string;
  readonly registerWithLaunchServices?: boolean;
}

export interface PreparedMacDevBundle {
  readonly wrapperPath: string;
  readonly executablePath: string;
  readonly bundleIdentifier: string;
  readonly refreshed: boolean;
}

export function readPlistValue(file: string, key: string): string {
  const result = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, file], {
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : '';
}

function setPlistValue(file: string, key: string, value: string): void {
  const result = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, file], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`Could not brand the temporary Haus development app: ${key}`);
  }
}

function buildStandaloneInfoPlistXml(version: string, buildVersion: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>CFBundleExecutable</key>',
    '  <string>Haus</string>',
    '  <key>CFBundleIdentifier</key>',
    '  <string>app.haus.desktop.gpui.dev</string>',
    '  <key>CFBundleName</key>',
    '  <string>Haus</string>',
    '  <key>CFBundleDisplayName</key>',
    '  <string>Haus</string>',
    '  <key>CFBundleIconFile</key>',
    '  <string>haus</string>',
    '  <key>CFBundlePackageType</key>',
    '  <string>APPL</string>',
    '  <key>CFBundleShortVersionString</key>',
    `  <string>${version}</string>`,
    '  <key>CFBundleVersion</key>',
    `  <string>${buildVersion}</string>`,
    '  <key>NSHighResolutionCapable</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

async function applyHausMacBranding(options: {
  readonly wrapperPath: string;
  readonly sourceIconPath: string;
  readonly bundleIdentifier: string;
  readonly registerWithLaunchServices: boolean;
}): Promise<void> {
  const resourcesDir = join(options.wrapperPath, 'Contents/Resources');
  await mkdir(resourcesDir, { recursive: true });
  await copyFile(options.sourceIconPath, join(resourcesDir, 'haus.icns'));

  const plistPath = join(options.wrapperPath, 'Contents/Info.plist');
  for (const [key, value] of [
    ['CFBundleName', 'Haus'],
    ['CFBundleDisplayName', 'Haus'],
    ['CFBundleIdentifier', options.bundleIdentifier],
    ['CFBundleIconFile', 'haus'],
  ] as const) {
    setPlistValue(plistPath, key, value);
  }

  if (options.registerWithLaunchServices) {
    const registered = spawnSync(LSREGISTER_PATH, ['-f', options.wrapperPath], {
      encoding: 'utf8',
    });
    if (registered.status !== 0) {
      throw new Error(`Could not register the Haus development app: ${registered.stderr}`);
    }
  }
}

async function readDesktopPackageVersion(desktopRoot: string): Promise<string> {
  const raw = await readFile(join(desktopRoot, 'package.json'), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'version' in parsed &&
    typeof parsed.version === 'string' &&
    parsed.version.trim().length > 0
  ) {
    return parsed.version.trim();
  }
  return '0.0.0';
}

function resolveBunVersion(binaryPath: string): string {
  if (process.versions.bun) return process.versions.bun;
  const probe = spawnSync(binaryPath, ['--version'], { encoding: 'utf8' });
  return probe.status === 0 && probe.stdout.trim() ? probe.stdout.trim() : 'unknown';
}

/**
 * Prepares a fingerprinted, LaunchServices-registered macOS `Haus.app` bundle in `.cache/haus-dev`
 * shared across both Electron and GPUIX development sessions without duplicating bundle logic.
 */
export async function prepareMacDevAppBundle(
  options: PrepareMacDevBundleOptions,
): Promise<PreparedMacDevBundle> {
  const { desktopRoot, target } = options;
  const cacheRoot = options.cacheRoot ?? resolve(desktopRoot, '../../.cache/haus-dev');
  const sourceIconPath = options.sourceIconPath ?? join(desktopRoot, 'build/icon.icns');
  const registerWithLaunchServices = options.registerWithLaunchServices ?? true;

  // IconServices caches by bundle URL; fingerprinting the icon path surfaces updated artwork immediately.
  const iconFingerprint = createHash('sha256')
    .update(await readFile(sourceIconPath))
    .digest('hex')
    .slice(0, 12);
  const iconStat = await stat(sourceIconPath);

  if (target.kind === 'electron') {
    const bundleIdentifier = target.bundleIdentifier ?? 'app.haus.desktop.dev';
    const electronApp = join(desktopRoot, 'node_modules/electron/dist/Electron.app');
    const sourceInfo = join(electronApp, 'Contents/Info.plist');
    let sourceStat = await stat(sourceInfo).catch(() => null);
    if (!sourceStat) {
      const installer = join(desktopRoot, 'node_modules/electron/install.js');
      const restored = spawnSync(process.execPath, [installer], {
        cwd: desktopRoot,
        stdio: 'inherit',
      });
      if (restored.status !== 0) {
        throw new Error(
          `Electron binary is missing (${sourceInfo}) and automatic restore failed. Run "pnpm --filter @haus/desktop exec node node_modules/electron/install.js".`,
        );
      }
      sourceStat = await stat(sourceInfo);
    }

    const wrapperPath = join(cacheRoot, iconFingerprint, 'Haus.app');
    const executablePath = join(wrapperPath, 'Contents/MacOS/Electron');
    const wrapperInfo = join(wrapperPath, 'Contents/Info.plist');
    const wrapperIcon = join(wrapperPath, 'Contents/Resources/haus.icns');
    const frameworkResources = join(
      wrapperPath,
      'Contents/Frameworks/Electron Framework.framework/Resources',
    );

    const currentStat = await stat(wrapperInfo).catch(() => null);
    const currentIconStat = await stat(wrapperIcon).catch(() => null);
    const frameworkLink = await readlink(frameworkResources).catch(() => '');
    const sourceVersion = readPlistValue(sourceInfo, 'CFBundleVersion');
    const currentVersion = readPlistValue(wrapperInfo, 'CFBundleVersion');
    const currentIdentifier = readPlistValue(wrapperInfo, 'CFBundleIdentifier');
    const refresh =
      !currentStat ||
      isAbsolute(frameworkLink) ||
      currentIdentifier !== bundleIdentifier ||
      (Boolean(sourceVersion) && currentVersion !== sourceVersion) ||
      currentStat.mtimeMs < sourceStat.mtimeMs ||
      !currentIconStat ||
      currentIconStat.mtimeMs < iconStat.mtimeMs;

    if (refresh) {
      await mkdir(dirname(wrapperPath), { recursive: true });
      await rm(wrapperPath, { recursive: true, force: true });
      const copied = spawnSync('/usr/bin/ditto', [electronApp, wrapperPath], { encoding: 'utf8' });
      if (copied.status !== 0) {
        throw new Error(`Could not prepare the temporary Haus app: ${copied.stderr}`);
      }
      await applyHausMacBranding({
        wrapperPath,
        sourceIconPath,
        bundleIdentifier,
        registerWithLaunchServices,
      });
    }

    return { wrapperPath, executablePath, bundleIdentifier, refreshed: refresh };
  }

  const bundleIdentifier = target.bundleIdentifier ?? 'app.haus.desktop.gpui.dev';
  const sourceExecStat = await stat(target.sourceBinaryPath);
  const desktopVersion = await readDesktopPackageVersion(desktopRoot);
  const buildVersion = `${desktopVersion}+bun-${resolveBunVersion(target.sourceBinaryPath)}`;

  const wrapperPath = join(cacheRoot, `${iconFingerprint}-gpui`, 'Haus.app');
  const executablePath = join(wrapperPath, 'Contents/MacOS/Haus');
  const wrapperInfo = join(wrapperPath, 'Contents/Info.plist');
  const wrapperIcon = join(wrapperPath, 'Contents/Resources/haus.icns');

  const currentInfoStat = await stat(wrapperInfo).catch(() => null);
  const currentExecStat = await stat(executablePath).catch(() => null);
  const currentIconStat = await stat(wrapperIcon).catch(() => null);
  const currentVersion = readPlistValue(wrapperInfo, 'CFBundleVersion');
  const currentIdentifier = readPlistValue(wrapperInfo, 'CFBundleIdentifier');
  const refresh =
    !currentInfoStat ||
    !currentExecStat ||
    currentIdentifier !== bundleIdentifier ||
    currentVersion !== buildVersion ||
    currentExecStat.mtimeMs < sourceExecStat.mtimeMs ||
    currentExecStat.size !== sourceExecStat.size ||
    !currentIconStat ||
    currentIconStat.mtimeMs < iconStat.mtimeMs;

  if (refresh) {
    await mkdir(dirname(wrapperPath), { recursive: true });
    await rm(wrapperPath, { recursive: true, force: true });
    await mkdir(join(wrapperPath, 'Contents/MacOS'), { recursive: true });
    await copyFile(target.sourceBinaryPath, executablePath);
    await chmod(executablePath, 0o755);
    await writeFile(wrapperInfo, buildStandaloneInfoPlistXml(desktopVersion, buildVersion), 'utf8');
    await applyHausMacBranding({
      wrapperPath,
      sourceIconPath,
      bundleIdentifier,
      registerWithLaunchServices,
    });
  }

  return { wrapperPath, executablePath, bundleIdentifier, refreshed: refresh };
}

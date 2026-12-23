/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Reads the finished app for Meta Quest as the store does. Libraries bring permissions and services
 * of their own, so what the project asks for says little about what comes out.
 *
 *   node apps/mobile/e2e/manifest.ts <app.apk>
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const [apk] = process.argv.slice(2);
const sdk = process.env['ANDROID_HOME'];
if (!apk || !sdk) throw new Error('Say which APK to read, and in ANDROID_HOME where the SDK is.');

const tools = join(sdk, 'build-tools');
const newest = readdirSync(tools)
  .toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  .at(-1);
if (!newest) throw new Error(`There are no build tools in ${tools}`);
const dump = (...args: string[]) =>
  execFileSync(join(tools, newest, 'aapt2'), ['dump', ...args, apk], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });

const badging = dump('badging');
const manifest = dump('xmltree', '--file', 'AndroidManifest.xml');
const number = (name: string) => Number(new RegExp(`^${name}:'(\\d+)'`, 'm').exec(badging)?.[1]);
const permissions = [...badging.matchAll(/^uses-permission[^:]*: name='([^']+)'/gm)].map(
  ([, name = '']) => name.replace('android.permission.', ''),
);

/** Refused by the store of Meta, asked about in its review, or of no use on a head. */
const UNWANTED =
  /^(SYSTEM_ALERT_WINDOW|RECORD_AUDIO|MODIFY_AUDIO_SETTINGS|CAMERA|FOREGROUND_SERVICE.*|POST_NOTIFICATIONS|RECEIVE_BOOT_COMPLETED|WAKE_LOCK|(READ|WRITE)_EXTERNAL_STORAGE|READ_MEDIA_.*|BLUETOOTH_.*|CHANGE_WIFI_STATE|.*LOCATION.*|READ_PHONE_STATE)$|EYE_TRACKING|gms|c2dm|finsky/;

const [least, target] = [
  number('minSdkVersion') || number('sdkVersion'),
  number('targetSdkVersion'),
];
const checks: readonly (readonly [string, boolean])[] = [
  ['starts at Android 12L', least === 32],
  ['is made for Android 14 to 17, as a panel may be', target >= 34 && target <= 37],
  ['is a release', !badging.includes('application-debuggable')],
  ['names the headsets', manifest.includes('quest2|questpro|quest3|quest3s|vrglasses')],
  ['is a panel and not a place', !manifest.includes('com.oculus.intent.category.VR')],
  ['says how large the panel is', /E: layout[\s\S]*?defaultWidth[^\n]*1024/.test(manifest)],
  [
    'is not looked through for faults',
    /gwpAsanMode\([^)]*\)=(\(type 0x10\))?(0x)?0\b/.test(manifest),
  ],
  ['needs nothing of Google Play', !/com\.google\.(android\.gms|firebase)/.test(manifest)],
];
const faults = [
  ...checks.filter(([, good]) => !good).map(([name]) => `It should be so that it ${name}.`),
  ...permissions.filter((name) => UNWANTED.test(name)).map((name) => `It asks for ${name}.`),
];
console.log({ least, target, permissions });
if (faults.length) {
  console.error(manifest);
  throw new Error(faults.join('\n'));
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Pin numbers are SDK defaults for bench wiring. No board has passed electrical review.
export const chips = {
  esp32: { id: 0, flash: 4, psram: 0, slotKiB: 1536, sdio: [] },
  esp32p4: {
    id: 18,
    flash: 32,
    psram: 32,
    slotKiB: 6144,
    sdio: [19, 18, 14, 15, 16, 17],
    reset: 54,
  },
  esp32s3: { id: 9, flash: 16, psram: 8, slotKiB: 4096, sdio: [] },
  esp32c5: { id: 23, flash: 4, psram: 0, slotKiB: 1792, sdio: [10, 9, 8, 7, 14, 13] },
  esp32c6: { id: 13, flash: 4, psram: 0, slotKiB: 1792, sdio: [18, 19, 20, 21, 22, 23] },
  esp32h2: { id: 16, flash: 4, psram: 0, slotKiB: 1792, sdio: [], uart: 0 },
} as const;
export type Chip = keyof typeof chips;
export const boards = {
  wroom: ['main-esp32'],
  s3: ['main-esp32s3'],
  'p4-c5': ['main-esp32p4', 'net-esp32c5'],
  'p4-c6': ['main-c6-esp32p4', 'net-esp32c6'],
} as const;

export function profile(board: string) {
  const normalized = board.replace(/^(?:nano|mini)-/, '');
  const base = normalized.replace(/-h2$/, '');
  if (!Object.hasOwn(boards, base)) throw new Error('Unknown embedded board');
  if (normalized !== base && base === 'wroom')
    throw new Error('ESP32-WROOM-32 has no built-in IEEE 802.15.4 coprocessor profile');
  const images: string[] = [...boards[base as keyof typeof boards]];
  if (normalized !== base) images.push('rcp-esp32h2');
  const isMini = base.startsWith('p4-');
  const mainChip = target(images[0]);
  return {
    board,
    product: (isMini ? 'mini' : 'nano') as 'nano' | 'mini',
    images,
    verified: false,
    wifiGHz: base === 'p4-c5' ? [2.4, 5] : [2.4],
    ble: isMini,
    provisioning: isMini ? (['ble', 'softap', 'lan'] as const) : (['softap', 'lan'] as const),
    matterCommissioning: isMini
      ? ('ble-and-onnet' as const)
      : base === 's3'
        ? ('onnet' as const)
        : ('delegated-onnet' as const),
    thread: normalized !== base,
    externalThreadBr: true,
    controllers:
      mainChip.psram >= 4 && mainChip.flash >= 8
        ? [
            'local-http',
            'hap-ip',
            'matter-wifi',
            'matter-wifi-onnet',
            'mqtt',
            'kitsune-driver-v1',
            ...(isMini ? ['kitsune-sandbox'] : []),
          ]
        : ['local-http', 'hap-ip', 'matter-wifi-onnet', 'mqtt', 'kitsune-driver-v1'],
  };
}
/** Images built outside the board bundles: recovery slots and the 802.15.4 coprocessor. */
export const auxiliaryTargets = [
  'recovery-esp32',
  'recovery-esp32p4',
  'recovery-esp32s3',
  'rcp-esp32h2',
] as const;
/** Every ESP-IDF image this repository can build; CI must build each one (tools/coverage.ts). */
export const firmwareTargets: readonly string[] = [
  ...new Set<string>([...Object.values(boards).flat(), ...auxiliaryTargets]),
];

export function target(name: string) {
  if (!firmwareTargets.includes(name)) throw new Error('Unsupported firmware target');
  const chip = name.slice(name.lastIndexOf('-') + 1) as Chip;
  return { name, chip, role: name.split('-')[0], ...chips[chip] };
}
export function inspectOutput(output: string) {
  for (const pattern of [
    /Chip is (ESP32(?:-[A-Z0-9]+)?)/gi,
    /revision v(\d+\.\d+)/g,
    /Detected flash size: (\d+)MB/g,
    /Secure Boot: (Enabled|Disabled)/g,
    /Flash Encryption: (Enabled|Disabled)/g,
  ]) {
    if (new Set(Array.from(output.matchAll(pattern), (m) => m[1])).size > 1)
      throw new Error('Conflicting hardware observations');
  }
  const chip = /Chip is (ESP32(?:-[A-Z0-9]+)?)/i.exec(output)?.[1].toLowerCase().replace('-', '');
  const revision = /revision v(\d+)\.(\d+)/.exec(output);
  const flash = /Detected flash size: (\d+)MB/.exec(output);
  return {
    chip: chip ?? 'unknown',
    revision: revision ? Number(revision[1]) * 100 + Number(revision[2]) : null,
    flash: flash ? Number(flash[1]) : null,
    secureBoot: /Secure Boot: (Enabled|Disabled)/.exec(output)?.[1] ?? 'unknown',
    encryption: /Flash Encryption: (Enabled|Disabled)/.exec(output)?.[1] ?? 'unknown',
  };
}
export function checkImage(name: string, bin: Buffer, device?: ReturnType<typeof inspectOutput>) {
  const model = target(name);
  if (
    bin.length < 256 ||
    bin.length > model.slotKiB * 1024 ||
    bin[0] !== 0xe9 ||
    bin.readUInt16LE(12) !== model.id ||
    bin.readUInt32LE(32) !== 0xabcd5432 ||
    bin.toString('ascii', 80, 112).split('\0')[0] !== 'nano-' + model.role
  )
    throw new Error('Invalid image, role, chip or slot size');
  const min = bin.readUInt16LE(15),
    max = bin.readUInt16LE(17);
  if (device) {
    if (
      device.chip !== model.chip ||
      device.flash !== model.flash ||
      device.revision === null ||
      device.revision < min ||
      device.revision > max
    )
      throw new Error('Hardware mismatch or unidentified revision');
    if (device.encryption !== 'Disabled' || device.secureBoot !== 'Disabled')
      throw new Error('Security state blocks Dev image');
  }
  return { min, max, size: bin.length, chip: model.chip };
}

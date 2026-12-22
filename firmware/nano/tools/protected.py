# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
"""Fail closed before compiling a protected target and again before reporting size."""
from pathlib import Path
import sys

def check(chip, phase):
    if chip not in ('esp32', 'esp32s3'):
        raise ValueError('Unknown protected chip')
    settings = dict(line.strip().split('=', 1) for line in Path('sdkconfig').read_text().splitlines()
                    if line.startswith('CONFIG_'))
    required = ['SECURE_BOOT', 'SECURE_BOOT_V2_ENABLED', 'SECURE_DISABLE_ROM_DL_MODE',
                'SECURE_FLASH_ENC_ENABLED', 'SECURE_FLASH_ENCRYPTION_MODE_RELEASE',
                'NVS_ENCRYPTION', 'NVS_SEC_KEY_PROTECT_USING_FLASH_ENC',
                'BOOTLOADER_APP_ROLLBACK_ENABLE', 'BOOTLOADER_APP_ANTI_ROLLBACK',
                'CUSTOM_ATTESTATION_TRUST_STORE', 'CUSTOM_OPERATIONAL_CREDS_ISSUER',
                'ESP_MATTER_COMMISSIONER_ENABLE', 'ESP_MATTER_CONTROLLER_ENABLE']
    prohibited = ['TEST_ATTESTATION_TRUST_STORE', 'TEST_OPERATIONAL_CREDS_ISSUER',
                  'SPIFFS_ATTESTATION_TRUST_STORE', 'DCL_ATTESTATION_TRUST_STORE',
                  'ESP_MATTER_COMMISSIONER_SUPPORT_TEST_CD', 'SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT',
                  'SECURE_INSECURE_ALLOW_DL_MODE', 'SECURE_BOOT_INSECURE', 'SECURE_BOOT_V2_ALLOW_EFUSE_RD_DIS',
                  'SECURE_BOOT_BUILD_SIGNED_BINARIES', 'EFUSE_VIRTUAL', 'BOOTLOADER_EFUSE_SECURE_VERSION_EMULATE',
                  'ENABLE_TEST_SETUP_PARAMS', 'TEST_EVENT_TRIGGER_ENABLED',
                  'BT_ENABLED']
    if settings.get('CONFIG_ESP_MATTER_ENABLE_DATA_MODEL') == 'y':
        prohibited.append('SUPPORT_UNIT_TESTING_CLUSTER')
    if chip == 'esp32':
        required.append('ESP32_REV_MIN_3')
        prohibited.append('SPIRAM')
    bad = [name for name in required if settings.get('CONFIG_' + name) != 'y']
    bad += [name for name in prohibited if settings.get('CONFIG_' + name) == 'y']
    if settings.get('CONFIG_BOOTLOADER_APP_SECURE_VERSION') != '1':
        bad.append('BOOTLOADER_APP_SECURE_VERSION')
    if bad:
        raise ValueError('Unsafe protected configuration: ' + ', '.join(bad))
    if phase == 'verify':
        parts = Path('partitions.checked.csv').read_text()
        if not any(line.startswith('nvs_keys,data,nvs_keys,') and line.rstrip().endswith(',encrypted')
                   for line in parts.splitlines()):
            raise ValueError('Protected partition table missing encrypted nvs_keys')
        syms = Path('build/nano-main.syms').read_text()
        for banned in ('GetTestAttestationTrustStore', 'ExampleOperationalCredentialsIssuer'):
            if banned in syms:
                raise ValueError('Protected ELF linked test trust symbol: ' + banned)
        for needed in ('HausAttestationTrustStore', 'HausOperationalCredentialsIssuer'):
            if needed not in syms:
                raise ValueError('Protected ELF missing production trust symbol: ' + needed)

if __name__ == '__main__':
    check(sys.argv[2], sys.argv[1])

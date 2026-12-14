# Haus Nano — Implementation Readiness Specification

> **Дата:** 2026-12-13 | **Статус:** Финальная инженерная спецификация готовности к реализации (production-код, прошивки и eFuse не изменялись).
> **Базируется на:** [HAUS_KITSUNE_NANO_MOBILE_ARCHITECTURE_AUDIT.md](HAUS_KITSUNE_NANO_MOBILE_ARCHITECTURE_AUDIT.md), исходном коде Haus (`HEAD`) и KazumiGX (`../kgx`), документации Espressif (2025–2026), eFuse-таблицах ESP-IDF 5.3.2 и изолированной сборке `esp32s3`.
>
> **Детальные сопутствующие спецификации (`docs/architecture/nano-spec/`):**
>
> - [HAUS_NANO_HARDWARE_SPEC.md](architecture/nano-spec/HAUS_NANO_HARDWARE_SPEC.md) — железо, точные ordering codes, BOM 100–100k, HA Green/ZBT-2, pin assignment, RF, девкиты
> - [HAUS_NANO_INTERNAL_TRANSPORT.md](architecture/nano-spec/HAUS_NANO_INTERNAL_TRANSPORT.md) — ESP-Hosted Wi-Fi/BLE, Hosted HCI, Spinel, протокол `HBus v1`, trust boundaries
> - [HAUS_NANO_SECURE_PROVISIONING.md](architecture/nano-spec/HAUS_NANO_SECURE_PROVISIONING.md) — 10-шаговый BLE Security 2 (SRP6a + AES-GCM) + ECDSA attestation + ownership
> - [HAUS_NANO_SECURE_OTA_SPEC.md](architecture/nano-spec/HAUS_NANO_SECURE_OTA_SPEC.md) — 3-MCU Secure OTA, TUF-манифест, eFuse-матрица, power-cut safety, Open Hardware / GPLv3
> - [HAUS_NANO_FIRMWARE_ARCHITECTURE.md](architecture/nano-spec/HAUS_NANO_FIRMWARE_ARCHITECTURE.md) — SDK version lock, Matter/HAP/Thread/Zigbee, Flash partitions, memory budgets, Automations
> - [HAUS_NANO_KITSUNE_LITE_SPEC.md](architecture/nano-spec/HAUS_NANO_KITSUNE_LITE_SPEC.md) — Kitsune Lite, 5 стартовых интеграций vs альтернативы, общий Protocol Core
> - [HAUS_NANO_HUB_MOBILE_INTEGRATION.md](architecture/nano-spec/HAUS_NANO_HUB_MOBILE_INTEGRATION.md) — точечный аудит 15 пакетов Haus/KGX, discovery, кластерная роль, миграция без сброса
> - [HAUS_NANO_BUILD_AND_RELEASE_PIPELINE.md](architecture/nano-spec/HAUS_NANO_BUILD_AND_RELEASE_PIPELINE.md) — дерево `firmware/nano/`, CI/CD, SBOM, HSM-подпись, заводской конвейер
> - [HAUS_NANO_TEST_AND_RECOVERY_PLAN.md](architecture/nano-spec/HAUS_NANO_TEST_AND_RECOVERY_PLAN.md) — результаты локального билда, 25 тестов, QEMU vs HIL, acceptance criteria, recovery

---

## 1. Рекомендуемая аппаратная конфигурация

- **Целевая 3-MCU архитектура (`haus-nano-p4c5h2`, с 2.4 ГГц cost-down вариантом `haus-nano-p4c6h2`):**
  - **Main MCU:** **`ESP32-P4NRW32X`** (2× RISC-V @ 400 МГц, 768 КБ SRAM, **32 МБ SiP PSRAM**, QFN-104, **обязательно silicon rev v3.2+** — старые `ESP32-P4NRW32` без `X` в статусе EOL, rev 3.1 имела errata ROM/cache/Secure Boot) + внешняя **32 МБ SPI NOR Flash `W25Q256JV`** (32-bit addressing).
  - **Wi-Fi / BLE MCU:** **`ESP32-C5-WROOM-1-N4`** (2.4 & **5 ГГц Wi-Fi 6** [1 диапазон одновременно], BLE 5, 4 МБ Flash, аппаратный `ECDSA_KEY`) — **либо** **`ESP32-C6-MINI-1-N4`** (2.4 ГГц Wi-Fi 6, BLE 5.3, дешевле на \$1.40–1.80, но **другой footprint PCB!**).
  - **802.15.4 RCP MCU:** **`ESP32-H2-MINI-1-N4`** (выделенный IEEE 802.15.4 + BLE 5.3, 4 МБ Flash, аппаратный `ECDSA_KEY`) — работает как **Thread Border Router RCP** по умолчанию (либо переключаемый пользователем **Zigbee Coordinator**, 1 протокол за раз — без нестабильного Multi-PAN!). Посадочное место H2 может быть DNI для более дешёвого 2-MCU SKU.
- **Почему именно `P4 + C5 + H2`:** (1) 32 МБ PSRAM + 32 МБ Flash закрывают без дефицита `esp-matter` Controller, HAP-IP/BLE, 16–24 TLS-сокета, Kitsune Lite (WAMR/QuickJS) и A/B OTA + staging всех 3 MCU; (2) 5 ГГц Wi-Fi на C5 физически разводит Wi-Fi и 2.4 ГГц 802.15.4 на H2; (3) аппаратный `ECDSA_KEY` в eFuse на P4 даёт заводскую крипто-аттестацию без внешнего Secure Element.
- **Доказательства:** [HAUS_NANO_HARDWARE_SPEC.md §1–2](architecture/nano-spec/HAUS_NANO_HARDWARE_SPEC.md), ESP-IDF `esp_efuse_table.csv` + `esp_efuse_chip.h` (`Confirmed by source`). _Физическая схема требует Electrical/RF review._

## 2. Запасная аппаратная конфигурация

- **Fallback 2-MCU (`haus-nano-s3h2`):** **`ESP32-S3-WROOM-1-N16R8`** (2× Xtensa @ 240 МГц, 16 МБ Flash, 8 МБ Octal PSRAM, встроенные Wi-Fi 4 + BLE 5.0) + **`ESP32-H2-MINI-1-N4`** по UART1.
- **Когда активировать fallback:** если HIL-прототип выявит непреодолимые баги `esp-hosted-mcu` + `esp-matter` на P4/C5 или жёсткий бизнес-лимит потребует розницу ровно \$29 USD уже на 10k тираже (COGS ~\$10.30–12.60 → розница \$25–32 USD D2C). **Ограничения:** 8 МБ PSRAM, 16 МБ Flash (без отдельного 2 МБ recovery-слота и с урезанным staging), нет 5 ГГц Wi-Fi 6 и нет аппаратного `ECDSA_KEY`.

## 3. Актуальный BOM в USD (оценка по публичным ценам, не котировка EMS)

Детализация и цены DigiKey/Mouser/LCSC — в [HAUS_NANO_HARDWARE_SPEC.md §3](architecture/nano-spec/HAUS_NANO_HARDWARE_SPEC.md#3-актуальные-цены-компонентов-и-расчётный-bom-в-usd-декабрь-2026) (полная коробка без сетевого адаптера USB-C):

| Конфигурация                                           | 100 шт. | 1 000 шт. | **10 000 шт.** | 100 000 шт. | Оценка D2C MSRP (2.3–2.6× @ 10k / 100k) |
| ------------------------------------------------------ | ------- | --------- | -------------- | ----------- | --------------------------------------- |
| **A. `P4NRW32X + 32M Flash + C5-WROOM-1 + H2-MINI-1`** | \$40.00 | \$21.25   | **\$15.80**    | \$12.00     | \$38–46 / **\$29–35 USD**               |
| **B. `P4NRW32X + 32M Flash + C6-MINI-1 + H2-MINI-1`**  | \$37.50 | \$19.50   | **\$14.30**    | \$10.90     | **\$34–42** / \$27–33 USD               |
| **C. `P4NRW32X + 32M Flash + C5-WROOM-1` (H2 DNI)**    | \$36.80 | \$19.00   | **\$14.00**    | \$10.60     | **\$32–40** / \$26–32 USD               |
| **D. Запасная `S3-WROOM-1-N16R8 + H2-MINI-1`**         | \$27.00 | \$14.80   | **\$10.80**    | \$8.40      | **\$25–32** / \$20–25 USD               |

- **Амортизация NRE/сертификаций (поверх COGS):** FCC 15B/ISED/CE модульная (\$6k–12k) + пресс-форма (\$12k) + CSA Matter/Thread (\$20k–35k) ≈ **\$38k–59k** (\$3.80–5.90/шт. @ 10k; \$0.38–0.59 @ 100k).
- **Рыночный ориентир (проверено по `home-assistant.io`, 2026):** **Home Assistant Green** = **\$199 USD** (без радио!), **Connect ZBT-2** = **\$49 USD** (1 радио, Zigbee ИЛИ Thread). Связка HA Green + ZBT-2 = **\$248 USD** — Haus Nano в **6–8× дешевле**!

## 4. Список физических Development Boards для прототипирования

1. `ESP32-P4-Function-EV-Board` (Espressif, P4 + C6 по SDIO + Ethernet, ~\$50–65) **или** `Waveshare ESP32-P4-WIFI6` (~\$25–35).
2. `ESP32-C5-DevKitC-1-N8R4` (~\$12–15, для 5 ГГц Wi-Fi 6 + `esp-hosted` тестов с P4).
3. `ESP32-H2-DevKitM-1` (~\$10, UART1 + RESET/BOOT + 3-wire PTA для `esp-thread-br` / Zigbee).
4. `ESP32-S3-DevKitC-1-N16R8` (~\$12, запасной 2-MCU стенд с H2).
5. Оснастка: `ESP-Prog` (~\$12), управляемое USB-реле питания (для 50-цикловых OTA power-cut тестов), измеритель тока USB-C.

## 5. Совместимые SDK и Toolchain Versions

Единый замороженный lock (подробнее — [HAUS_NANO_FIRMWARE_ARCHITECTURE.md §1](architecture/nano-spec/HAUS_NANO_FIRMWARE_ARCHITECTURE.md#1-совместимая-матрица-версий-sdk-и-toolchains-раздел-3)):

- **ESP-IDF:** **`v5.5.x`** (единый коммит для P4, C5/C6, H2, S3 — смешивание IDF между хостом и `ot_rcp` вызывает бесконечный RCP OTA-цикл!). _Локальный проверочный билд `esp32s3` выполнен на установленном `IDF v5.3.2` + `xtensa-esp-elf 13.2.0` + `mbedTLS 3.6.2`._
- **ESP-Hosted-MCU:** **`esp_hosted >= v3.1.x` + `esp_wifi_remote`** (обязательно единый тег host/slave; фиксит RPC-стеки `esp-matter` на P4 и смещение `0xc000` на C5).
- **ESP-Matter:** ветка/тег, валидированный под **ESP-IDF v5.5.x** (Matter 1.3/1.4, `CONFIG_SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY=y`).
- **ESP Thread BR:** **`v1.2+`** на том же **ESP-IDF v5.5.x**; **ESP Zigbee SDK:** **`v2.x`** _(внимание: содержит бинарный ZBOSS `.a` — требует юридической проверки с GPL!)_; **ESP Serial Flasher:** **`v2.1.0+`**.
- **Встроенные в IDF:** `wifi_provisioning` + `protocomm Security 2`, `esp_local_ctrl`, `mbedTLS 3.6.x`, `NimBLE`.
- **Расширения Kitsune Lite:** **WAMR `2.x`** (Apache-2.0 LLVM) + опционально **QuickJS-NG** (MIT, `qjsc` на CI).

## 6. Предлагаемая архитектура Firmware

4 целевых образа в едином дереве `firmware/nano/` ([HAUS_NANO_FIRMWARE_ARCHITECTURE.md](architecture/nano-spec/HAUS_NANO_FIRMWARE_ARCHITECTURE.md) и [HAUS_NANO_KITSUNE_LITE_SPEC.md](architecture/nano-spec/HAUS_NANO_KITSUNE_LITE_SPEC.md)):

1. **`nano-main` (ESP32-P4):** Control Plane (`DeviceRegistry`, `LocalAutomationEngine`, E2EE LAN API + `RadioAgent` сервер), `lwIP` IPv4/IPv6 + `mbedTLS 3.6`, `NimBLE Host` (через Hosted HCI), `esp-matter` Controller + `esp-thread-br`, нативный `HAP-IP/BLE` Controller, `MQTT + HA Discovery`, **Kitsune Lite** (5 стартовых семейств: **Shelly, Philips Hue, WLED, Govee LAN/BLE, TP-Link Kasa/Tapo** + **ESPHome** в v1.0.1; **Declarative `HausDriverSpec v1`**; **WAMR / QuickJS-NG** с жёсткими квотами), `Unified Provisioning Security 2 + ECDSA Attestation`, 3-MCU OTA Orchestrator.
2. **`nano-net` (ESP32-C5/C6):** `esp-hosted-mcu` Slave (SDIO Wi-Fi 6 + BLE Controller HCI) + `HBus v1` агент здоровья/OTA.
3. **`nano-rcp` (ESP32-H2):** `ot_rcp` (OpenThread Spinel) или переключаемый Zigbee RCP + `HBus v1` агент.
4. **`nano-recovery` (2 МБ слот на P4):** минимальный образ аварийного восстановления (BLE + USB + загрузка `.hnb`).

## 7. Протоколы взаимодействия MCU

Детали — в [HAUS_NANO_INTERNAL_TRANSPORT.md](architecture/nano-spec/HAUS_NANO_INTERNAL_TRANSPORT.md):

- **P4 ↔ C5/C6:** **4-bit SDIO 40 МГц** (`GPIO14–19`, `GPIO54=RESET` — совпадает с референс-платами P4!) — `esp-hosted-mcu` (L2 Ethernet + `esp_wifi_remote` RPC + Hosted BLE HCI + `host_performs_slave_ota`) + резервный **`UART2` + `BOOT`** для аппаратного восстановления C5 через `esp-serial-flasher`!
- **P4 ↔ H2:** **`UART1`** (460.8k–2M с обязательными `RTS/CTS`) + `RESET` + `BOOT` — **OpenThread Spinel** / Zigbee RCP + `esp-serial-flasher`.
- **C5/C6 ↔ H2:** **3-wire External PTA Coexistence** (`REQ / PRI / GRANT`) для защиты 2.4 ГГц радио при работе C5/C6 на 2.4 ГГц.
- **Минимальный внутренний протокол `HBus v1`** (COBS + CBOR поверх custom RPC): `HELLO` (ABI `N/N-1` negotiation), `CAPABILITIES`, коррелированный идемпотентный RPC, `EVENTS`, `HEARTBEAT` (2 с; 3 пропуска = изолированный аппаратный ресет сопроцессора без ребута P4!), bounded queues (16 кадров, credit backpressure), chunked OTA. Критичные команды (OTA, сбросы, ключи) защищаются **AES-256-GCM + 64-bit `boot_epoch || seq`** (уникальный per-board ключ — CRC не используется как аутентификация!).

## 8. Provisioning State Machine

Полная схема и форматы — в [HAUS_NANO_SECURE_PROVISIONING.md](architecture/nano-spec/HAUS_NANO_SECURE_PROVISIONING.md):

- `UNCLAIMED_IDLE` → `BLE_PROV_OPEN` (окно 15 мин / кнопка) → `SEC2_HANDSHAKE` (**ESP Unified Provisioning Security 2: SRP6a Group 18 SHA-512 + AES-256-GCM**) → `ATTEST_AND_CLAIM` (подпись `nonce` аппаратным eFuse `ECDSA_KEY` P4 + offline-проверка Haus Factory Root CA в Mobile → защита от поддельного Nano!) → `WIFI_SCAN` (2.4/5 ГГц + скрытые SSID) → `WIFI_CONNECTING` → `OWNER_COMMITTED` (`claimed=true`, выдача `PairingGrant` формата `@haus/core/pairing`) → `OPERATIONAL` (BLE Provisioning немедленно отключается).
- **SoftAP Fallback:** только по физическому действию, поверх того же `Protocomm Security 2` (100% offline).
- **Разделение сбросов:** удержание кнопки **5 с** = `Wi-Fi Reset` (сохраняет все устройства, Matter/HAP и правила!); **12 с** = `Factory Reset` (криптографическое стирание пользовательского NVS/LittleFS + сброс C5/H2; `fctry` NVS сохраняется).

## 9. OTA State Machine

Полная спецификация — в [HAUS_NANO_SECURE_OTA_SPEC.md](architecture/nano-spec/HAUS_NANO_SECURE_OTA_SPEC.md):

- **13-шаговый персистентный журнал (`ota_journal` в NVS):** `IDLE → DISCOVER → VALIDATE_MANIFEST (TUF Ed25519 + release_seq) → CHECK_COMPAT (ABI N/N-1) → DOWNLOAD_STAGE (ВСЁ на 8 МБ staging P4 + локальный backup текущих C5/H2!) → VERIFY_STAGED (SHA-256 + SBv2) → PREPARE_ROLLBACK → STAGE_MAIN_SLOT (ota_inactive P4) → UPDATE_RCP_H2 → UPDATE_NET_C5 → ACTIVATE_AND_REBOOT (PENDING_VERIFY) → HEALTH_CHECK (14 проверок за 180 с БЕЗ требования интернета!) → COMMIT / ROLLBACK → RECOVERY`.
- **Anti-Rollback (подтверждено по `esp_efuse_table.csv`):** `SECURE_VERSION` ограничен **16 битами** на P4/C5/C6/H2/S3! Разделяем `firmware_version`, бесконечный `release_seq` (NVS) и `security_version` (eFuse — прожигается только для критических CVE после `COMMIT` и обновления `recovery`-слота!). **НЕ прожигать `WR_DIS` bit 18**, иначе `SECURE_VERSION` навсегда заблокируется!

## 10. Threat Model & Open Hardware

- **Ключевые угрозы и защиты:** (1) Поддельный Nano → аппаратный `ECDSA_KEY` + Factory Cert Chain; (2) Захват посторонним → уникальный QR `PoP` + окно 15 мин + одноразовый `claimed=true`; (3) Mix-and-match / Downgrade / Replay OTA → TUF-манифест (2-of-3 offline root + HSM release signing + `release_seq` + eFuse `SECURE_VERSION`); (4) Компрометация плагина Kitsune Lite → WAMR linear memory / QuickJS limits + deny-by-default host ACL; (5) Слив секретов при физическом снятии Flash → Flash Enc (`XTS-AES-128`) + NVS Enc (`HMAC_UP`) + `DIS_USB/PAD_JTAG=1` + `ENABLE_SECURITY_DOWNLOAD=1`; (6) Потеря контроля владельца / GPLv3 anti-Tivoization → профиль **`prod-open`** оставляет **`KEY5` (`SECURE_BOOT_DIGEST2`) открытым** для регистрации ключа владельца с обязательной очисткой старых credentials перед сменой прошивки!

## 11. Recovery Design

4 эшелона ([HAUS_NANO_TEST_AND_RECOVERY_PLAN.md §5](architecture/nano-spec/HAUS_NANO_TEST_AND_RECOVERY_PLAN.md#5-план-аварийного-восстановления-recovery-design)):

1. Автоматический A/B rollback `otadata` + локальный откат C5/H2 из `ota_staging`;
2. Автономный 2 МБ слот `recovery` на P4 (кнопка при включении → BLE/SoftAP/USB restore);
3. Внутренняя перепрошивка C5/C6 (`UART2`) и H2 (`UART1`) через `esp-serial-flasher` из ROM bootloader силами P4;
4. Проводное восстановление по USB-C в `Secure Download Mode` (`DIS_DOWNLOAD_MODE=0`, `ENABLE_SECURITY_DOWNLOAD=1`).

## 12. Flash Partition Layouts

Полные таблицы смещений — в [HAUS_NANO_FIRMWARE_ARCHITECTURE.md §3.2](architecture/nano-spec/HAUS_NANO_FIRMWARE_ARCHITECTURE.md#32-таблица-разделов-flash):

- **`ESP32-P4` (32 МБ внешняя Flash, таблица разделов на `0x10000` из-за SBv2!):** `bootloader 56K` + `otadata 8K` + `fctry 64K` + `nvs 384K (HMAC_UP)` + `coredump 256K` + **`ota_0 6 МБ`** + **`ota_1 6 МБ`** + **`recovery 2 МБ`** + **`ota_staging 8 МБ`** + `storage_state 4 МБ (LittleFS)` + `kitsune_store 5 МБ (LittleFS)`.
- **`ESP32-C5/C6` (4 МБ Flash):** `otadata 8K` + `nvs 128K` + `ota_0 1 792K` + `ota_1 1 792K`.
- **`ESP32-H2` (4 МБ Flash):** `otadata 8K` + `nvs 128K` + `ota_0 1 536K` + `ota_1 1 536K`.
- **Защита ресурса Flash:** состояния устройств живут **только в PSRAM**, конфиги пишутся атомарно с debounce 2–5 с (≤ 200 КБ/сут → ресурс > 50 лет).

## 13. Memory Budgets

Подробная таблица — в [HAUS_NANO_FIRMWARE_ARCHITECTURE.md §4](architecture/nano-spec/HAUS_NANO_FIRMWARE_ARCHITECTURE.md#4-бюджеты-памяти-ram--psram--flash):

- **`ESP32-P4` (768 КБ SRAM + 32 МБ PSRAM):** система/DMA/lwIP ~220–280 КБ internal SRAM (≥ 480 КБ свободно); PSRAM: Matter ~1.5–2 МБ + HAP/MQTT/Discovery ~1 МБ + 24 TLS ~1.2 МБ + Kitsune Lite ~4–8 МБ + Registry/Rules/Logs ~2 МБ → **резерв > 16 МБ (≥ 50% PSRAM свободно)**.
- **Измеренный базис (`Confirmed by build` на `esp32s3`, IDF 5.3.2):** полный стек `wifi_prov_mgr` (Wi-Fi + NimBLE + Security 2 SRP6a/AES-GCM + mbedTLS 3.6.2) занял **`1 052 240 Б` Flash**, **`103.9 КБ` IRAM** и **`43.0 КБ` static DRAM** (`bootloader.bin = 21 648 Б`).

## 14. Интеграция с существующим Haus

Подробно — в [HAUS_NANO_HUB_MOBILE_INTEGRATION.md](architecture/nano-spec/HAUS_NANO_HUB_MOBILE_INTEGRATION.md):

- Nano анонсирует существующий `_haus-hub._tcp` с `TXT kind=nano, hw=p4c5h2, abi=1` → мгновенная совместимость с `NSBonjourServices` в `apps/mobile/app.json` и `apps/mobile/src/discovery/local-home-discovery.ts`.
- Поддерживает прямое управление из Mobile/Desktop (1 или несколько Nano) и подключение к **Haus Hub** в тройной роли: (1) автономный Edge Executor локальных правил/устройств, (2) удалённый **BLE `RadioAgent`** (`apps/hub/src/commissioning/radio.ts`) + **Thread BR** для Hub, (3) управляемый узел OTA.
- Миграция устройств Nano ↔ Hub идёт строго через **Matter Multi-Admin (`packages/matter/src/handoff.ts`)**, **HAP `Add Pairing`** и E2EE-передачу IP-секретов с `SignedFencingProof` (без экспорта приватных ключей NOC/Ltsk!).

## 15. Список переиспользуемых компонентов

- **Из Haus:** `@haus/core/{device,automation,commissioning,pairing,cluster,protocol}` (весь домен, `code-parser`, `DiscoveryRegistry`, `RadioAgent` RPC, `time-sync`, `ScopedLeaseManager`, `PartitionFencingGuard`), `@haus/ipc/{crypto,transport}` (E2EE фрейминг), `@haus/homekit/src/hap-client/*` (эталон HAP-IP/BLE), `@haus/matter/src/{pairing-code,handoff}`, `@haus/mqtt/src/discovery/*`, `apps/mobile/{storage/mobile-persistence,auth/hub-session,discovery/local-home-discovery}` и паттерн Expo Module `modules/haus-audio`.
- **Из KazumiGX (`../kgx`):** `crates/engine/packages/host-legacy/src/net/types.rs` (`NetBackend`) + `src/js/{net_modules,dgram_dns_modules,http_modules,fetch_shim,url_shim}.js` + `apps/desktop/scripts/gpui/legacy/build.ts` (для QuickJS-NG слоя).
- **Официальные SDK:** ESP-IDF `v5.5.x`, `esp-hosted-mcu v3.1+`, `esp-matter`, `esp-thread-br v1.2+`, `esp-serial-flasher v2.1+`, `protocomm Security 2`, `WAMR 2.x`, `QuickJS-NG`.

## 16. Конкретные пути файлов Haus, требующих изменений при реализации

- `packages/core/src/cluster/types.ts` & `placement.ts` (добавить `nano`, `riscv32`/`xtensa`, `RuntimeCapability`).
- `packages/core/src/commissioning/code-parser.ts` (парсер `HAUSNANO:v1;...` + редакция `pop`).
- `packages/core/src/pairing/types.ts` & `discovery.ts` (`nodeKind: 'nano'`, метаданные прошивок 3 MCU).
- `packages/matter/src/` & `apps/hub/src/matter/service.ts` (внедрить встроенный `@matter/main` `MatterJsTransport` для приёма Multi-Admin handoff с Nano без внешнего Matter Server!).
- `packages/homekit/src/hap-client/session.ts` (метод `addControllerPairing` для миграции HAP Nano ↔ Hub).
- `packages/host/src/hub/{connection,transport,pairing,management}` (отображение версий 3 MCU и OTA-прогресса `.hnb`).
- `apps/hub/src/cluster/coordination/{enroll,leases,placement}.ts` & `apps/hub/src/commissioning/radio.ts` (`NanoPeerAdapter` + приём `RemoteRadioAgentProxy` с Nano + Hub OTA relay).
- `apps/mobile/app.json`, `src/discovery/local-home-discovery.ts`, `src/auth/hub-session.ts` + новый Expo Module `apps/mobile/modules/haus-nano-prov/` (BLE + Security 2 SRP6a/AES-GCM + ECDSA attestation + LAN OTA push).
- `scripts/check-license-provenance.ts` (проверка SPDX/SBOM для `firmware/nano/`).

## 17. Предлагаемая структура новых компонентов

- `firmware/nano/{sdk-lock.json,components/,targets/{nano-main,nano-net,nano-rcp,nano-recovery},boards/,profiles/,partitions/,schemas/,generated/,fixtures/,tools/}` (детальное дерево — [HAUS_NANO_BUILD_AND_RELEASE_PIPELINE.md §1](architecture/nano-spec/HAUS_NANO_BUILD_AND_RELEASE_PIPELINE.md#1-структура-каталогов-внутри-монорепозитория-haus-раздел-15)).
- `crates/haus-proto/` (или `packages/protocol-core/`) — общий Rust/TS Protocol Core (HAP-IP/BLE, Shelly, Hue, WLED, Govee, Kasa/Tapo, ESPHome) под Apache-2.0/MIT.
- `apps/mobile/modules/haus-nano-prov/` — нативный Swift/Kotlin Expo Module для BLE Security 2 onboarding.
- `.github/workflows/nano-firmware.yml` — матрица сборки, SBOM, fuzzing, QEMU smoke и HIL/manual release gate.

## 18. Последовательность реализации (для следующего AI-агента)

1. **Фаза 1 — Tooling & Skeleton:** зафиксировать Docker-образ `espressif/idf:v5.5.x` + `sdk-lock.json`; создать `firmware/nano/` с `schemas/`, `hbus`, `haus_ota_manifest`, `haus_automation`, host unit/fuzz-тестами и QEMU `esp32s3` smoke.
2. **Фаза 2 — Bring-up железа (девкиты P4 + C5/C6 + H2):** собрать и проверить `nano-net` (`esp-hosted` v3.1+ SDIO) + `nano-rcp` (`ot_rcp` UART1) + `nano-main` (Wi-Fi 2.4/5 ГГц, IPv6/mDNS/multicast, Hosted BLE HCI, `HBus v1`, изолированный сброс C5/H2).
3. **Фаза 3 — Secure Provisioning & Mobile:** реализовать `wifi_provisioning Security 2 + ECDSA attestation` на P4 + Expo Module `haus-nano-prov` в `apps/mobile` + `HAUSNANO:v1` в `@haus/core/commissioning/code-parser.ts`.
4. **Фаза 4 — Secure 3-MCU OTA & Recovery:** реализовать 13-шаговый OTA journal, `.hnb` bundle, staging на 32 МБ Flash, обновление H2/C5 через SDIO/`esp-serial-flasher`, 14 health checks, `nano-recovery` и 50-цикловый power-cut HIL-тест (на dev-ключах без необратимого прожига prod eFuse!).
5. **Фаза 5 — Базовые протоколы & Kitsune Lite:** подключить `esp-matter` Controller + `esp-thread-br`, портировать HAP-IP/BLE + MQTT Discovery + 5 стартовых интеграций (Shelly, Hue, WLED, Govee, Kasa/Tapo) + Declarative Engine + WAMR sandbox + `LocalAutomationEngine`.
6. **Фаза 6 — Hub/Cluster & Production Hardening:** подключить Nano к Hub (`NanoPeerAdapter`, `RadioAgent`, миграция Matter/HAP, встроенный `@matter/main` на Hub), пройти 7-суточный soak-тест, внешний security audit и RF/EMC/CSA сертификацию.

## 19. Acceptance Criteria и матрица подтверждённости доказательств

Количественные пороги (SRAM ≥ 180 КБ, PSRAM ≥ 12 МБ, p95 ≤ 150 мс, ≥ 80 устройств, ≥ 16 TLS, 168 ч soak, 50/50 OTA power-cut) — в [HAUS_NANO_TEST_AND_RECOVERY_PLAN.md §4](architecture/nano-spec/HAUS_NANO_TEST_AND_RECOVERY_PLAN.md#4-количественные-acceptance-criteria-для-допуска-к-производству).

### Обязательная таблица статуса доказательств

| Утверждение / решение                                                                                                                                                                                                      | Категория доказательства                             | Конкретный источник / факт                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Архитектура `@haus/core`, `@haus/ipc`, `@haus/homekit`, `@haus/matter` (`MatterWsTransport`), `@haus/mqtt`, `RadioAgent`, KGX `NetBackend`                                                                                 | **Confirmed by source**                              | Прямое чтение исходного кода Haus (`HEAD`) и `../kgx/crates/engine/packages/host-legacy`                                                           |
| Структура eFuse P4/C5/C6/H2/S3 (6 key blocks, 16-bit `SECURE_VERSION`, `ECDSA_KEY` на P4/C5/H2, общий `WR_DIS` bit 18!)                                                                                                    | **Confirmed by source**                              | `framework-espidf` 5.3.2 `components/efuse/<target>/esp_efuse_table.csv` и `esp_efuse_chip.h`                                                      |
| Активные ordering codes (`ESP32-P4NRW32X`, `ESP32-C5-WROOM-1-N4`, `ESP32-H2-MINI-1-N4`), несовместимость footprint C5 vs C6, цены HA Green (\$199) и Connect ZBT-2 (\$49)                                                  | **Confirmed by source**                              | Официальная документация Espressif, DigiKey/Mouser/LCSC и `home-assistant.io` (декабрь 2026)                                                       |
| Реалистичный размер стека Wi-Fi + NimBLE + Unified Provisioning Security 2 + mbedTLS 3.6.2 (`1.00 МБ` Flash, `43 КБ` static DRAM, `103.9 КБ` IRAM, `21.1 КБ` bootloader)                                                   | **Confirmed by build**                               | Изолированный локальный билд `wifi_prov_mgr` для `esp32s3` на `ESP-IDF 5.3.2` + `xtensa-esp-elf 13.2.0` + `esptool 4.9.0`                          |
| Поведение 13-шаговой OTA state machine, `HBus v1` backpressure/replay, `LocalAutomationEngine` DST/loop guards и `esp32s3` A/B rollback                                                                                    | **Confirmed by simulation** _(целевой gate этапа 1)_ | Проверяется на host POSIX/Unity + `libFuzzer` + `espressif/qemu` (`esp32s3`) до выхода на железо _(на текущем этапе симуляция ещё не запускалась)_ |
| Работа `esp-matter` + `esp-hosted v3.1+` + `NimBLE Hosted HCI` на `P4 + C5 (5 ГГц) + H2`, SDIO 40 МГц SI, 3-wire PTA coexistence, 50× power-cut OTA, 168 ч soak, пиковый ток и RF/EMC                                      | **Requires physical hardware**                       | Требует девкитов `ESP32-P4` rev 3.2+ + `ESP32-C5` + `ESP32-H2` и HIL-стенда с USB-реле                                                             |
| Криптопротокол `HBus v1`, схема `prod-open` (`KEY5` owner enrollment + wipe credentials), TUF-манифест, HSM-конвейер, Secure Boot v2 errata rev 3.2+                                                                       | **Requires security review**                         | Необходим независимый аудит криптографии и eFuse-процедуры перед прожигом первой партии!                                                           |
| Совместимость `GPL-3.0-or-later` / `GPL-3.0-only` с Apple App Store, закрытыми `.a` блобами Espressif (`libphy`, `libzboss`), clean-room Kasa/Tapo (vs GPL `python-kasa`) и товарными знаками Matter/Thread/Zigbee/HomeKit | **Requires legal/licensing review**                  | Требует решения правообладателя (Apache-2.0/MIT для `firmware/nano` & `haus-proto`, App Store Exception) и юридической проверки CSA/Thread/MFi     |
| Выбор между `C5` (5 ГГц, ~\$38–46 D2C @ 10k) и `C6` (2.4 ГГц, ~\$34–42 D2C @ 10k); заводские EMS-котировки BOM; тайминг CSA Matter сертификации (\$18k–35k NRE)                                                            | **Unresolved**                                       | Закрывается после Фазы 2 HIL-теста (5 ГГц vs 2.4 ГГц + PTA) и получения реальных RFQ от EMS                                                        |

## 20. Риски и нерешённые вопросы

1. **Экономика коридора \$29–40 USD на тираже 10k:** 3-MCU `P4 + C5 + H2` (COGS ~\$15.80 + NRE ~\$4–5) целится в **\$39–45 USD D2C**; чтобы твёрдо попасть в **\$29–35 USD**, нужно либо убирать H2 в базовом SKU (`P4+C5`, H2 DNI), либо брать `P4+C6+H2`, либо переходить на запасной `S3+H2` (или выходить на 50k–100k тираж).
2. **Silicon revision `ESP32-P4NRW32X`:** на складах дистрибьюторов важно явно контрактовать **rev v3.2+**, чтобы не попасть на rev 3.1 с errata Secure Boot / flash power-on.
3. **Зрелость `esp-matter` + `esp-hosted v3.1+` BLE Commissioning на P4 + C5:** известная зона повышенного риска интеграции — должна проверяться **первым HIL-тестом** в Фазе 2 (до разводки собственной PCB!).
4. **Бинарные блобы `esp-zigbee-sdk` (`libzboss.a`) vs лицензия Haus:** включение закрытых ZBOSS-библиотек в GPLv3-прошивку юридически недопустимо без смены лицензии `firmware/nano` на Apache-2.0/MIT (или исключения для системных SDK-библиотек).
5. **Отсутствие RISC-V toolchain (`riscv32-esp-elf`) и `ESP-IDF v5.5.x` в текущем локальном окружении:** следующий агент должен стартовать Фазу 1 с официального контейнера `espressif/idf:v5.5.x`.
6. **Незавершённый встроенный `@matter/main` в Hub:** до реализации `MatterJsTransport` в `apps/hub/src/matter/service.ts` автоматический Matter Multi-Admin handoff Nano → Hub зависит от внешнего Matter Server (`HAUS_MATTER_URL`).

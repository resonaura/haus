# Haus — Kitsune, Haus Nano & Embedded Integrations Architecture Audit

> **Дата аудита:** 2026-12-13 | **Статус:** Read-only архитектурное исследование (исходный код, прошивки и зависимости не изменялись).
> **Подробные исследовательские приложения (с таблицами, BOM 100–100k, AST-анализом 1 303 HA-интеграций и ссылками):**
>
> 1. [Аудит кодовой базы Haus, Kitsune, discovery и onboarding](architecture/kitsune-nano-audit/01-haus-and-kitsune-codebase-audit.md)
> 2. [Haus Nano: 14 сред исполнения, гетерогенное железо и BOM (USD/CAD)](architecture/kitsune-nano-audit/02-nano-runtimes-and-heterogeneous-hardware.md)
> 3. [Kitsune Integration Compiler, 18 протокольных семейств и анализ 15 реальных интеграций](architecture/kitsune-nano-audit/03-compiler-protocols-and-real-integrations.md)
> 4. [Haus Mobile (Standalone), распределённое исполнение, Haus Cloud и единый каталог](architecture/kitsune-nano-audit/04-mobile-distributed-cloud-and-catalog.md)
> 5. [Безопасность, лицензирование, внешний ресёрч (23 проекта), PoC и roadmap](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md)

---

## 1. Executive Summary

Аудит монорепозитория Haus (`apps/*`, `packages/*`, `firmware/`, `scripts/`, `.venv` с 1 303 компонентами HA 2024.12.5) и смежного репозитория KazumiGX (`../kgx`) показал:

1. **У Haus уже создан исключительно сильный фундамент.** `@haus/core` (275 файлов, 55 437 строк, 0 зависимостей от ОС/Node/HA) уже содержит канонический 3-уровневый граф устройств, `LocalAutomationEngine`, парсеры Matter QR/Manual, HomeKit QR/PIN, HAP-BLE и Improv Wi-Fi, `DiscoveryRegistry`, `RadioAgent` RPC-протокол и кластерный `ResourcePlacementScheduler` + `ScopedLeaseManager` + `PartitionFencingGuard`. Кроме того, в `apps/desktop/scripts/gpui/legacy/build.ts` + `../kgx/crates/engine/packages/host-legacy` уже работает **QuickJS-NG (`rquickjs 0.15.0`) + Rust `NetEngine` (TCP/TLS/UDP) с перехватом Node-builtins**!
2. **Текущий `@haus/kitsune` не переносим на ESP32 и Mobile «как есть».** Его основной движок HA (`src/ha-flow/`) запускает настоящий headless CPython 3.14 + 123 МБ Home Assistant Core + `uv pip`, а Homebridge/Scrypted зависят от `node:child_process`, `Module._load` и C-аддонов. При этом в репозитории обнаружены расхождения с документацией: `@haus/matter` в Hub сейчас подключается по WebSocket к внешнему Matter Server (`HAUS_MATTER_URL`), а не к встроенному `@matter/main`; `@haus/zigbee` и `@haus/thread` — только интерфейсы/валидация без реальных транспортных драйверов; `hacs/harness.py` — тонкий мок из 9 модулей (реальные HACS-интеграции исполняются в `ha-flow`).
3. **Главная архитектурная стратегия (вместо утопического «CPython/Node на ESP32»):** **трёхслойная универсальная модель Kitsune** — (а) **Общий нативный Protocol Core (Rust / C++ / TS)** для 16–18 протокольных семейств (Matter, HAP-IP/BLE, MQTT, ESPHome, Shelly, Hue, WLED, Govee LAN/BLE, TP-Link Kasa/Tapo, LIFX, Yeelight, BTHome/Xiaomi BLE, Tuya Local), покрывающих ~75–85% массовых бытовых устройств; (б) **Декларативный runtime (`HausDriverSpec` JSON)** — безопасен, обновляется OTA даже в Apple App Store и на ESP32; (в) **Песочничные расширяемые драйверы (WAMR `.wasm` / QuickJS-NG `.qjsb`)** на Nano/Hub и **полный Kitsune (CPython/Node/Docker)** на Hub/Cloud.
4. **Реалистичность Haus Nano за $20–30:** **$29–30 USD D2C** (при тираже ≥10k шт., без БП) реалистично для **одночипового `ESP32-S3-WROOM-1-N16R8`** (COGS ~$9.50–12.00). Однако стратегически стоит проверить в PoC-1 гетерогенную связку **Linux SoC `Rockchip RV1106G3` (встроенная 256 МБ DDR3L RAM!) + `ESP32-C6`** (COGS ~$13.50–17.50 @ 10k, розница $29–39 USD): за +$4–5 к BOM она даёт **в 32× больше ОЗУ**, Linux-изоляцию, SQLite и единый код с Hub. Цель **$20–30 CAD (~$14–21 USD)** нереалистична для сертифицированного серийного устройства.
5. **Критическая юридическая находка:** Haus лицензирован под `GPL-3.0-or-later`, а `@haus/kitsune` под `GPL-3.0-only`, что **конфликтует с Apple App Store ToS** и anti-Tivoization для прошивок с залоченным Secure Boot. Требуется осознанное решение правообладателя (App Store Exception + Apache-2.0/MIT для нового переносимого `protocol-core` и запрет стороннего GPL/LGPL в Mobile/Nano).

---

## 2. Фактическая архитектура Haus

Детальная инвентаризация всех 19 пакетов и 4 приложений приведена в [Приложении 1 §1](architecture/kitsune-nano-audit/01-haus-and-kitsune-codebase-audit.md#1-фактическое-состояние-компонентов-монорепозитория-haus). Ключевые факты:

- **Полностью реализовано:** `@haus/core` (55.4k строк, 0 OS-импортов), `@haus/homekit` (8.4k строк: реальные HAP-IP/BLE контроллер и HAP/HKSV сервер), `@haus/mqtt` (Aedes + HA Discovery + Jinja-шаблоны), `@haus/apps` (Docker), `@haus/media`/`@haus/ai`/`@haus/icons` (C++20), `@haus/ipc` (E2EE), `@haus/state` (Zustand), `apps/hub` (NestJS + TypeORM SQLite + отдельный `EncryptedVault` + кластерные leases/fencing + нативный Tuya Cloud QR в `apps/hub/src/commissioning/tuya/` + чистые LAN mDNS/SSDP сканеры), `apps/desktop` (Electron + KazumiGX Native).
- **Частично реализовано:** `@haus/kitsune` (работает только на сервере с Node+CPython), `@haus/matter` (чистые `pairing-code.ts`/`handoff.ts`, но Hub работает через `MatterWsTransport` к внешнему серверу, а `@matter/main` используется лишь для `clusters.ts:3`), `@haus/thread` (валидатор и AES-256-GCM vault есть, `ThreadTransport` — интерфейс), `apps/mobile` (тонкий клиент Hub/HA на Expo `~58.0.22` + RN `0.88.1` New Arch + Hermes + `react-native-nitro-modules` + `MMKV` + кастомный Expo Module `haus-audio`, без BLE и автономного режима).
- **Только интерфейсы / заглушки / отсутствует:** `@haus/zigbee` (4 файла, только `ZigbeeTransport` без `zigbee-herdsman` транспорта), `@haus/improv` (нет отдельного пакета, но полная реализация уже в `packages/core/src/commissioning/improv.ts`), **Haus Cloud** (0 файлов; есть только заглушка HA Cloud в `shims.py:106`).

---

## 3. Текущая архитектура Kitsune

`@haus/kitsune` (`packages/kitsune/src/`, 96 файлов, 24.4k строк, `GPL-3.0-only`) состоит из 4 адаптеров:

1. **`ha-flow/`:** `HaFlowRuntime` (`runtime.ts:41`) спавнит `/opt/ha-venv/bin/python` с `worker.py` (NDJSON stdio), поднимает настоящий `homeassistant.core.HomeAssistant` (`shims.py:218`), шимирует HTTP/Cloud/SSDP/USB/Zeroconf/BLE и ставит PyPI-зависимости через `uv pip` (`deps.py:47`). Все HA-интеграции делят **один** Python-процесс.
2. **`hacs/`:** `HacsUpdateManager` (`updater.ts`) реально устанавливает/откатывает репозитории, но `hacs/harness.py` мокирует лишь 9 модулей HA и в `setup_entry` (`harness.py:291`) не запускает код интеграции — реальные HACS-интеграции исполняются в `ha-flow`.
3. **`homebridge/`:** `HomebridgeChildBridge` (`child.ts:33`) + `runner.ts:15` перехватывает `Module._load` и `registerHooks` для подмены `homebridge`/`hap-nodejs` на `HomebridgeVirtualApi` (`api.ts:52`) и `hap-compat.ts`, проецирует в `HausDevice` (`projection.ts`) и маршрутизирует BLE (`ble-env.ts`).
4. **`runtime/` + `sdk/` + `vendors/`:** `PluginInstaller` (`runtime/installer.ts:145`) безопасно ставит npm/zip Scrypted-плагины (SHA-512, без `postinstall`), `PluginProcess` (`runtime/host.ts:26`) запускает `child.ts` с `--max-old-space-size=192`, `createSdk` (`sdk/managers.ts:22`) + `compatibilityGuard` (`sdk/proxy-guard.ts:5`) эмулируют `@scrypted/sdk`; нативные камерные драйверы Eufy/Tuya C++ живут в `vendors/native/`.

**Ответы на все 14 вопросов** и оценка концептуальной схемы — в [Приложении 1 §2](architecture/kitsune-nano-audit/01-haus-and-kitsune-codebase-audit.md#2-детальный-аудит-kitsune-ответы-на-14-вопросов-раздела-4). Главный вывод: изоляция сейчас является **crash-изоляцией, а не security sandbox** (`packages/kitsune/README.md:53`), но `KitsuneCompatibilityEngine` (`engine.ts:41`) уже реализует single-writer leases и `PluginSecretVault`.

---

## 4. Существующая переносимая инфраструктура

- **100% переносимые TS-модули (0 `node:*`):** весь `@haus/core` (модель `HausDevice`/`DeviceRegistry`, `LocalAutomationEngine`, парсеры QR/PIN/Improv/HAP-BLE/Thread TLV, `DiscoveryRegistry`, `IntegrationFlowEngine`, `RadioAgent` RPC-протокол, `ResourcePlacementScheduler`, `ScopedLeaseManager`, `PartitionFencingGuard`), `@haus/state`, `packages/mqtt/src/discovery/*` (HA MQTT Discovery + безопасный Jinja-интерпретатор), `packages/matter/src/{pairing-code,handoff}.ts`.
- **Почти переносимые (требуют отвязки от `node:events`/`node:net`/`node:crypto`):** `packages/kitsune/src/{contracts,secrets,engine,scrypted/adapter,homebridge/projection,homebridge/hap-base,homebridge/hap-compat,sdk/managers,sdk/proxy-guard}.ts` и `packages/homekit/src/hap-client/{session,ble,http,converter}.ts`.
- **Существующий встроенный QuickJS-NG стек:** `apps/desktop/scripts/gpui/legacy/build.ts` + `../kgx/crates/engine/packages/host-legacy/src/js/{net_bridge,crypto_shim,node_shims}.rs` (готовый образец перехвата Node networking/crypto в Rust+QuickJS-NG!).

---

## 5. Обнаруженные платформенные зависимости

| Слой                   | Жёсткая зависимость                                                                                                                        | Где в коде                                                                                            | Блокирует таргеты                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| HA Runtime             | CPython 3.14 + 123 МБ `homeassistant` + `uv`/`pip` + C/Rust wheels (`cryptography` 18.9 МБ, `dbus-fast` 10.9 МБ, `zeroconf` 5.0 МБ)        | `packages/kitsune/src/ha-flow/{runtime.ts,environment.ts,deps.py}`, `apps/hub/Dockerfile:127`         | Nano (ESP32), Mobile                          |
| Homebridge / Scrypted  | `node:child_process.fork`, `node:module` (`_load`, `registerHooks`), `dbus-next`, `noble`/`bluetooth-hci-socket` (Linux BlueZ/CAP_NET_RAW) | `packages/kitsune/src/{runtime/host.ts,runtime/loader.ts,homebridge/runner.ts,homebridge/ble-env.ts}` | Nano (ESP32), Mobile                          |
| HomeKit / MQTT / Media | `@homebridge/hap-nodejs`, `aedes`, `better-sqlite3`, `ffmpeg`, C++20 `haus-camera-media` / ONNX                                            | `packages/homekit`, `packages/mqtt/src/broker.ts`, `packages/media`, `packages/ai`                    | Nano (ESP32), Mobile                          |
| Hub Matter             | Внешний WebSocket Matter Server (`HAUS_MATTER_URL`) вместо встроенного `@matter/main`                                                      | `apps/hub/src/matter/service.ts:57`, `packages/matter/src/ws-transport.ts`                            | Standalone Hub (без контейнера), Nano, Mobile |

---

## 6. Реалистичность Kitsune на ESP32

Подробная оценка всех **14 подходов по 26 критериям** приведена в [Приложении 2 §1](architecture/kitsune-nano-audit/02-nano-runtimes-and-heterogeneous-hardware.md#1-оценка-14-подходов-к-исполнению-интеграций-на-esp32--haus-nano).

- **Теоретически / НЕ для серии на ESP32:** CPython, Node.js, Cython/Nuitka (требуют `libpython`), CircuitPython, MicroPython (ложная совместимость — не запускает PyPI-экосистему HA `aiohttp`/`cryptography`), Porffor, wasm3, собственная VM, C++ кодогенерация на каждую комбинацию плагинов.
- **Практически пригодно для серийного ESP32-S3-N16R8 (16 МБ Flash, 8 МБ Octal PSRAM):**
  1. **Ядро в ESP-IDF (C/C++/Rust):** `esp-matter` Controller (~1.5 МБ Flash, `.bss` в PSRAM), нативный HAP-IP контроллер, MQTT-клиент, ESPHome Native API, общий пул lwIP/mbedTLS (до ~6–12 одновременных TLS-сокетов), NimBLE, NVS/LittleFS.
  2. **Declarative Runtime (JSON-профили `HausDriverSpec`, ~60 КБ Flash):** покрывает WLED, Govee LAN, Tasmota/MQTT, BTHome/Xiaomi BLE, простые REST/UDP-устройства (15–40+ устройств).
  3. **Песочница расширений — WAMR (Apache-2.0 LLVM, `.wasm`/AOT) и/или QuickJS-NG (MIT, прекомпил. `.qjsb`):** 5–12 дополнительных лёгких интеграций с жёсткими квотами RAM/CPU и без перепрошивки базовой ОС.

---

## 7. Рекомендованная архитектура Haus Nano

**Рекомендация (комбинированная 3-слойная прошивка + единый Control Plane):**

- **Что уже существует:** `packages/core/src/{device,automation,commissioning,cluster,protocol}`, опыт ESP-IDF (`firmware/foxyir`), паттерн QuickJS-NG шимов (`../kgx/host-legacy`), `esp-matter` и `esp-hosted-mcu` (Apache-2.0).
- **Что изменить:** обобщить кластерный протокол (`apps/hub/src/cluster`) для лёгких узлов (`CBOR/JSON` поверх WebSocket/TLS) и отделить декларативный/протокольный слой от Hub.
- **Что добавить:** компактную прошивку `firmware/nano/` (Control Plane + `LocalAutomationEngine` порт + Matter/HAP/MQTT/ESPHome ядро + Declarative Engine + WAMR/QuickJS-NG + Secure Boot v2 + A/B OTA).
- **Почему именно этот подход:** сохраняет **единую модель устройств, каталога и автоматизаций** с Hub/Mobile без ведения «второго ручного каталога», даёт 24/7 локальную работу без интернета и подписок.
- **Альтернативы:** чистый MicroPython (отвергнут — нет совместимости с PyPI и слабая изоляция); чистый C++ без расширений (отвергнут — нет динамических обновлений интеграций); multi-ESP «Python-чип + JS-чип» (отвергнут — антипаттерн, см. §8).
- **Ограничения:** без камер/NVR/AI, без CPython HA-интеграций с тяжёлыми зависимостями; на ESP32-S3 лимит ~8–12 одновременных TLS-сокетов.
- **Проверка (PoC-1):** 2-недельный стенд ESP32-S3-N16R8 vs Rockchip RV1106G3 (см. [Приложение 5 §4](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#4-рекомендуемые-proof-of-concept-раздел-25)).

---

## 8. Сравнение аппаратных конфигураций (включая гетерогенную архитектуру)

Полная матрица 8 конфигураций, IPC-шины (SDIO, SPI, USB, UART, I2C) и объяснение, почему несколько MCU ≠ единая RAM, даны в [Приложении 2 §2](architecture/kitsune-nano-audit/02-nano-runtimes-and-heterogeneous-hardware.md#2-multi-esp-и-гетерогенная-аппаратная-архитектура).

- **Вывод по Multi-ESP:** разнесение Python/JS/сети по 3 отдельным ESP32 **невыгодно** (нет общей RAM, тройной BOM, сложный multi-chip OTA и split-brain). Гетерогенная пара оправдана **только** как **Compute Host + Radio Co-Processor**: `ESP32-P4 + ESP32-C6` (`esp-hosted-mcu` по 4-bit SDIO) либо **Linux SoC `Rockchip RV1106G3` (SiP 256 МБ DDR3L) + `ESP32-C6`**!
- **4 целевых аппаратных выбора:**
  1. **Первый прототип:** одновременно `ESP32-S3-DevKitC-1-N16R8` (~$12) и `Luckfox Pico Ultra (RV1106G3, 256 МБ)` (~$18).
  2. **Самая дешёвая работоспособная конфигурация:** один пресертифицированный модуль **`ESP32-S3-WROOM-1-N16R8`** (COGS ~$9.50–12.00 @ 10k).
  3. **Максимальная функциональность в рамках целевого бюджета:** **`Rockchip RV1106G3` (256 МБ SiP RAM + Ethernet) + 256 МБ SPI NAND + `ESP32-C6-MINI-1`** (COGS ~$13.50–17.50 @ 10k, ~$10–13 @ 100k — дешевле, чем `ESP32-P4+C6`, но в 32× больше ОЗУ чем S3, настоящий Linux/seccomp/SQLite/OpenSSL и готовый 802.15.4!).
  4. **Серийное производство:** заморозить выбор между `ESP32-S3-N16R8` ($29 USD D2C) и `RV1106G3 + ESP32-C6` ($29–39 USD D2C) по результатам PoC-1; обе SKU работают в **едином каталоге Kitsune** за счёт автоопределения `NodeCapabilityDescriptor`.

---

## 9. BOM и оценка стоимости производства (USD vs CAD)

Полная таблица тиражей **100 / 1 000 / 10 000 / 100 000 шт.** и сертификаций приведена в [Приложении 2 §3](architecture/kitsune-nano-audit/02-nano-runtimes-and-heterogeneous-hardware.md#3-bom-nre-сертификация-и-экономика-usd-vs-cad):

- **COGS (10k шт., полная коробка без БП):** `ESP32-S3-N16R8` = **$9.50–12.00**; `S3+C6` = **$12.50–15.50**; `RV1106G3+C6` = **$13.50–17.50**; `P4+C6` = **$14.50–18.50**; `Pi Zero 2 W` = **$23–28** (не проходит бюджет).
- **Скрытые NRE/сертификации:** FCC Part 15B / ISED / CE с пресертифицированным модулем = **$4k–$12k** (против $20k–$45k для голого чипа); пресс-форма корпуса = **$8k–$20k**; **CSA Matter Certification** = ~$7.5k/год членство + $3k сбор + $5k–$20k ATL (**~$18k–$30k+**, что добавляет $1.80–$3.00/шт. на тираже 10k и $18–30/шт. на тираже 1k!).
- **Реалистичность цены (курс дек. 2026 ≈ 1.43–1.44 CAD/USD):** **$29–30 USD D2C** (≈ $42–43 CAD) при тираже ≥10k шт. **реалистично** для `ESP32-S3-N16R8` (и $29–39 USD для `RV1106G3+C6`). **$20 USD** нереалистично до тиражей ≥50k–100k. **$20–30 CAD (≈ $14–21 USD)** **нереалистично** для сертифицированного коммерческого продукта.

---

## 10. Варианты Integration Compiler

Подробный разбор pipeline и матрица замены зависимостей (`aiohttp`, `asyncio`, `socket`, `ssl`, `fs`, `zeroconf`, `bleak`, `lxml`) — в [Приложении 3 §1](architecture/kitsune-nano-audit/03-compiler-protocols-and-real-integrations.md#1-kitsune-integration-compiler-нужен-ли-собственный-ir-и-компилятор).

- **Рекомендация:** отказаться от идеи «универсального транспилятора CPython→ESP32» и построить **Kitsune Analyzer & Multi-Target Builder**: (1) статический анализатор на `Ruff`/`ast` + `oxc` (извлекает манифесты, discovery, зависимости, C-расширения, права, лицензии); (2) узкий **Declarative IR (`HausDriverSpec v1`)** для простых HTTP/UDP/MQTT/BLE-устройств; (3) **JS Bundler + Shim** (на базе `apps/desktop/scripts/gpui/legacy/build.ts`) в `.qjsb`/`.hbc` для чистых Homebridge/TS-драйверов; (4) Rust/Wasm сборка в `.wasm` для общих протокольных семейств.
- **Что уже существует:** `scripts/ha-catalog.ts`, `packages/ha/src/catalog/*`, `apps/desktop/scripts/gpui/legacy/build.ts`, `packages/kitsune/src/runtime/installer.ts`.
- **PoC-5:** прогон анализатора по 1 303 HA + 100 Homebridge пакетам.

---

## 11. Возможность автоматической конвертации интеграций

Измерено по `.venv` (1 303 компонента HA `2024.12.5`): **74.5% (971/1 303)** тянут внешние PyPI-пакеты (среди базовых библиотек — C/Rust-расширения на десятки МБ: `cryptography` 18.9 МБ, `dbus-fast` 10.9 МБ, `zeroconf` 5.0 МБ, `aiohttp` 1.6 МБ).

- **Автоматически конвертируемо (без ручной работы):** только метаданные/discovery/схемы конфигов и часть чистых JS Homebridge-плагинов без нативных C-аддонов (~15–30% простых Homebridge-плагинов).
- **Полуавтоматически (CI + AI-черновик с обязательным аудитом, clean-room лицензией и replay-тестами):** простые REST/UDP/MQTT/BLE интеграции (WLED, Sensibo, Govee LAN, BTHome, Tasmota) в `HausDriverSpec` или Rust/TS-драйверы.
- **Невозможно автоматически (остаются на Hub или Cloud):** интеграции с `lxml`, `Pillow`, `numpy`, `av`/`ffmpeg`, `noble`/`bluetooth-hci-socket`, сложными C-SDK (`python-miio`, `onvif-zeep-async`).

---

## 12. Встраивание интеграций в iOS

Подробности — в [Приложении 4 §1](architecture/kitsune-nano-audit/04-mobile-distributed-cloud-and-catalog.md#1-вшивание-интеграций-в-haus-mobile-раздел-9).

- **Фактический стек:** Expo `~58.0.22`, RN `0.88.1` (New Architecture), Hermes AOT, `react-native-nitro-modules 0.37.1`, `MMKV 4.3.2`, `expo-secure-store`, `@dawidzawada/bonjour-zeroconf`, кастомный Swift Expo Module `haus-audio`.
- **Рекомендация для iOS:** статически вшивать популярный набор протоколов (**Rust Protocol Core `.xcframework` через Nitro/JSI + Hermes AOT JS**) + **Expo Module на Swift** (`Network.framework` TCP/TLS/UDP, `CoreBluetooth`, системный **`MatterSupport.framework`**). Динамически по сети обновлять **только декларативные JSON-профили** (полное соблюдение **App Store Guideline 2.5.2**!).
- **Жёсткие ограничения iOS:** запрет JIT и скачивания исполняемого кода (`.wasm`/Python/нативного); требуется одобрение Apple **`com.apple.developer.networking.multicast`** для SSDP/Govee LAN/LIFX; нет API чтения пароля Wi-Fi (для Matter решает `MatterSupport`, для Improv — однократный ввод и Keychain); фоновая работа приостанавливается через ~30 с (честно не обещать 24/7 фоновые автоматизации на iOS!); MAC BLE скрыт; конфликт GPLv3 с App Store (нужен App Store Exception и 0 сторонних GPL/LGPL в сборке).
- **Альтернативы (отвергнуты):** `python-apple-support` (+30–40 МБ, мучительные wheels), `nodejs-mobile` (устаревает, `--jitless`), динамический QuickJS/WAMR (риск отказа по 2.5.2).
- **PoC-2:** управление реальной лампой (HAP-IP/Shelly/WLED) из `apps/mobile` на iOS в офлайне без Hub.

---

## 13. Встраивание интеграций в Android

- **Рекомендация для Android:** тот же **общий Rust Protocol Core (`.so` ABI arm64-v8a/armeabi-v7a через Nitro/JSI) + Hermes AOT JS** + **Expo Module на Kotlin** (`OkHttp`/`DatagramSocket`/`MulticastLock`, `BluetoothGatt`, **Google Play Services `CommissioningClient` / Google Home Mobile SDK** для Matter).
- **Ограничения Android:** Google Play **DCL Policy** запрещает скачивание `.dex`/`.jar`/`.so`/исполняемых скриптов после установки (решается статическим вшиванием + OTA декларативных JSON-данных); `ACCESS_WIFI_STATE` + `CHANGE_WIFI_MULTICAST_STATE` + `NEARBY_WIFI_DEVICES` (API 33+) + `BLUETOOTH_SCAN`/`CONNECT`; Android 10+ не отдаёт системный Wi-Fi пароль; Doze Mode ограничивает фон (постоянный Foreground Service для 24/7 автоматизаций вредит батарее и требует обоснования в Play — лучше делегировать автоматизации на устройство/Nano/Hub/Cloud).
- **Хранение секретов:** Android Keystore (`expo-secure-store`) + шифрованный `MMKV` (`allowBackup=false`).

---

## 14. Общий переносимый Integration Core

**Рекомендация — единое 2-уровневое переносимое ядро `@haus/protocol-core` (под Apache-2.0/MIT):**

1. **Rust Protocol Core (`crates/haus-proto`, `no_std`-дружественный с `alloc`):** реализует криптографически сложные и бинарные протоколы (HAP-IP/BLE, ESPHome Noise+Protobuf, Shelly Gen1/2, Hue CLIP v2, Tapo KLAP, Tuya Local v3.3–3.5, LIFX, BTHome/Xiaomi BLE AES-CCM) поверх одного тонкого трейта `HausTransportPort` (TCP/TLS/UDP/HTTP/BLE/Clock/KV). Компилируется в: **iOS `.xcframework`**, **Android `.so`**, **Hub/Desktop N-API**, **Linux-Nano ELF** и **ESP32-S3 WAMR `.wasm` / ESP-IDF C-FFI**!
2. **TypeScript Declarative & Control Core (`packages/kitsune-core`):** платформонезависимый слой без `node:*` (`HausDriverSpec` движок, `DiscoveryRegistry`, `DeviceRegistry`, проекции `HausDevice`, `IntegrationFlowEngine`, `PlacementScorer`) — работает одинаково в Hermes (Mobile), QuickJS-NG (Nano/Legacy), Node/Bun (Hub/Desktop/Cloud).

- **Почему именно так:** исключает написание 4 несовместимых копий одних и тех же протоколов под Swift, Kotlin, C++ и TypeScript; обеспечивает memory safety сетевых парсеров (в отличие от сырого C/C++).

---

## 15. Распределённое исполнение

Подробности — в [Приложении 4 §2](architecture/kitsune-nano-audit/04-mobile-distributed-cloud-and-catalog.md#2-распределённое-исполнение-интеграций-раздел-12).

- **Что уже существует:** `ResourcePlacementScheduler` (`packages/core/src/cluster/placement.ts`), `ScopedLeaseManager` (`lease.ts`), `PartitionFencingGuard` (`fencing.ts`), `ClusterLeaseService` + `SignedFencingProof` (`apps/hub/src/cluster/coordination/leases.ts`), `HaClusterIntegrationSync` (`apps/hub/src/commissioning/ha-flow/cluster-sync.ts`).
- **Что изменить/добавить:** расширить `HubCapacityMetrics` до `ExecutionNodeDescriptor` (добавить `nano`, `mobile`, `desktop`, `cloud`, `device-native`, `runtimes[]`, `lanSegmentId`, `continuous24x7`, `privacyTier`); добавить компактный протокол миграции Mobile/Nano → Hub (Matter Multi-Admin handoff, HAP `Add Pairing`, E2EE перенос ключей IP-интеграций).
- **Гарантии:** строго один писатель (single-writer lease + `epoch`), запрет дублирующего polling/автоматизаций при partition, бесшовная миграция при покупке Hub без повторного добавления умного дома (Nano переходит в роль BLE Proxy / резервного контроллера).
- **PoC-4:** перенос Matter + HAP + Hue/Shelly с Mobile Standalone на тестовый Hub без сброса устройств.

---

## 16. Cloud Execution

Подробности — в [Приложении 4 §3](architecture/kitsune-nano-audit/04-mobile-distributed-cloud-and-catalog.md#3-haus-cloud-как-опциональный-execution-target-раздел-13).

- **Архитектура:** **НЕ** по контейнеру на пользователя ($3–8/мес — убыточно), а **Shared Multi-Tenant Protocol Pools** (общий immutable код, runtime и HTTP/2 пулы; строгая изоляция per-tenant KMS-шифрованных credentials, RLS-состояния, rate limits и circuit breakers) + Wasm/V8-Isolate/Firecracker песочницы для сторонних проверенных интеграций + обратный **E2EE WebSocket/QUIC туннель** от Nano/Hub (без проброса портов; deny-by-default ACL на LAN-релей).
- **Экономика:** ориентировочно **~$0.25–0.75 USD / активный дом / мес** (relay + shared cloud integrations без видеоретрансляции).
- **Модерация:** произвольный непроверенный код пользователей в Cloud запрещён; публикация только через CI security scan + аудит + community telemetry + kill-switch.

---

## 17. Каталог интеграций

Подробности — в [Приложении 4 §4](architecture/kitsune-nano-audit/04-mobile-distributed-cloud-and-catalog.md#4-единый-каталог-интеграций-раздел-14).

- **Что есть:** 4 разрозненных каталога (`packages/ha/src/catalog/`, `packages/kitsune/src/catalog/`, `packages/kitsune/src/hacs/`, `packages/apps/src/`).
- **Что сделать:** объединить в единый подписанный (Ed25519) **`HausIntegrationArtifactManifest v1`** с матрицей `targets[]`, профилями ресурсов (`flashKb`, `ramKb`, `tlsSockets`), двухосевой классификацией (`ExecutionTier × NetworkDependency`), каналами доставки (`bundled-in-app`, `declarative-ota`, `nano-module-ota`, `hub-runtime`), политикой разрешений и авто-откатом (`update-rollback.ts`).

---

## 18. Безопасность

Подробная матрица угроз и мер — в [Приложении 5 §1](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#1-анализ-безопасности-раздел-15):

- **Закрыть текущие дыры:** (1) `ha-flow/deps.py` устанавливает PyPI без `--require-hashes`; (2) Kitsune child-процессы не имеют LAN egress ACL и seccomp/namespaces; (3) в `ha-flow` все интеграции в одном процессе.
- **Обязательные барьеры для Nano и Mobile:** ESP32 Secure Boot v2 + Flash/NVS Encryption + A/B OTA rollback + anti-rollback eFuse; WAMR/QuickJS квоты памяти/CPU и deny-by-default host capabilities; Ed25519 подпись артефактов; memory-safe Rust для сетевых парсеров; строгое соблюдение инвариантов HAP/Matter (не экспортировать NOC/Ltsk).

---

## 19. Лицензирование

Полная правовая матрица — в [Приложении 5 §2](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#2-лицензирование-и-правовые-ограничения-раздел-15):

- **Критично:** собственные лицензии Haus (`GPL-3.0-or-later`) и Kitsune (`GPL-3.0-only`) требуют **App Store Exception** (или двойного лицензирования от правообладателя) для `apps/mobile` и не позволяют смешивать сторонний GPL/LGPL-код (напр. `zeroconf` LGPL-2.1, Moddable XS LGPL-3.0, GPL-плагины HACS/Homebridge) внутри бинарников iOS и статической прошивки Nano с закрытым Secure Boot.
- **Правило для встроенных драйверов (Mobile / Nano / Cloud):** только clean-room код Haus (желательно Apache-2.0/MIT для `@haus/protocol-core`) или permissive-библиотеки (**MIT / BSD / ISC / Apache-2.0**), проверяемые автоматически в CI (`scripts/check-license-provenance.ts`). Интеграции без лицензии (All Rights Reserved, в т.ч. часть npm-плагинов) **запрещено** редистрибутировать.

---

## 20. Результаты анализа реальных интеграций

Подробные замеры и статический анализ **1 303 компонентов HA (`2024.12.5`) и 15 конкретных интеграций** (WLED, Govee LAN, LIFX, Tasmota, Xiaomi BLE/BTHome, Shelly, Hue, ESPHome, Sensibo, Spotify/Netatmo, Xiaomi MiIO, ONVIF, `homebridge-tplink-smarthome`, `homebridge-govee`, `@scrypted/onvif` & `reolink`) приведены в [Приложении 3 §3](architecture/kitsune-nano-audit/03-compiler-protocols-and-real-integrations.md#3-практическая-статическая-оценка-15-реальных-интеграций-раздел-17).

- **Главный факт:** 10 из 15 протестированных интеграций (все локальные осветительные/розеточные/сенсорные протоколы + ESPHome) легко умещаются в 15–150 КБ RAM при реализации через Declarative / Rust-Wasm / адаптированный JS, но в исходном Python-виде с `aiohttp`/`cryptography`/`habluetooth` требуют 15–50 МБ RAM и 10–140 МБ диска.

---

## 21. Матрица совместимости и сравнительная таблица возможностей

### 21.1. Обязательная сравнительная таблица возможностей

| Capability                                                                                                                               | Mobile Standalone                                               | Nano Offline                                              | Nano + Cloud                                     | Hub                                                    | Hub + Cloud                   |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------ | ----------------------------- |
| **Локальное управление без интернета**                                                                                                   | Да (в LAN/BLE, пока открыто приложение)                         | **Да (24/7 автономно)**                                   | **Да (24/7 автономно)**                          | **Да (24/7 автономно)**                                | **Да (24/7 автономно)**       |
| **Работа 24/7 при закрытом приложении**                                                                                                  | **Нет** (ограничения iOS/Android OS)                            | **Да**                                                    | **Да**                                           | **Да**                                                 | **Да**                        |
| **Matter over Wi-Fi**                                                                                                                    | Да (`MatterSupport`/Play Services; временный/лок. fabric)       | **Да (`esp-matter` / Linux)**                             | **Да**                                           | **Да** (после подключения `@matter/main`!)             | **Да**                        |
| **HomeKit (HAP-IP / HAP-BLE)**                                                                                                           | Да (встроенный HAP-клиент, foreground)                          | **Да (HAP-IP; BLE в радиусе Nano)**                       | **Да**                                           | **Да (полный контроллер + HAP-сервер/HKSV)**           | **Да**                        |
| **Топ локальных протоколов (Shelly, Hue, WLED, LIFX, Yeelight, Govee LAN/BLE, Kasa/Tapo, ESPHome, MQTT, BTHome/Xiaomi BLE, Tuya Local)** | Да (вшитые протоколы + OTA JSON-профили, foreground)            | **Да (4 базовых + 5–12 доп. на S3; 15–30+ на Linux-SoC)** | **Да**                                           | **Да (без практического лимита)**                      | **Да**                        |
| **Полный каталог HA / HACS / Homebridge / Scrypted (CPython/Node/Docker)**                                                               | **Нет** (запрет DCL / нет CPython/Node)                         | **Нет** (только адаптированные/декларативные)             | Частично (cloud-интеграции в shared-пулах Cloud) | **Да (`ha-flow`, Homebridge, Scrypted, Docker Apps)**  | **Да**                        |
| **Облачные API производителей (Tuya Cloud, Sensibo, LG ThinQ, SmartThings, Netatmo, OAuth)**                                             | Частично (foreground REST/OAuth, без webhook)                   | **Нет** (офлайн)                                          | **Да (через Haus Cloud shared-пулы + webhooks)** | **Да** (локально на Hub; webhooks через туннель/Cloud) | **Да**                        |
| **Базовые локальные автоматизации и расписания**                                                                                         | Только **делегированные самому устройству** (Shelly/Hue/Matter) | **Да (24/7 локально, ~20–50 правил)**                     | **Да (локальные на Nano + облачные в Cloud)**    | **Да (неограниченные сложные правила/скрипты)**        | **Да**                        |
| **Zigbee / Thread радио**                                                                                                                | Нет (только Thread-импорт ключей ОС)                            | Нет в v1 (опционально в SKU с `ESP32-C6`)                 | Нет в v1 (опц. в SKU `C6`)                       | Да (через USB-донглы после доработки драйверов)        | Да                            |
| **Камеры, NVR, HKSV, локальный AI**                                                                                                      | Только просмотр через Hub (нет локального NVR)                  | **Нет** (аппаратный предел)                               | **Нет** (видеопотоки вне Nano)                   | **Да (`@haus/media`, `@haus/ai`, HKSV)**               | **Да (+ удалённый просмотр)** |
| **Удалённое управление вне дома**                                                                                                        | Нет (без внешнего шлюза)                                        | Нет                                                       | **Да (E2EE reverse tunnel)**                     | Только через собственный VPN                           | **Да (E2EE reverse tunnel)**  |
| **Обязательная подписка**                                                                                                                | **Нет**                                                         | **Нет**                                                   | Опционально (только облачные ресурсы/relay)      | **Нет**                                                | Опционально (только облако)   |
| **Бесшовный апгрейд на старший узел**                                                                                                    | Да (миграция на Nano/Hub без перепривязки)                      | Да (миграция на Hub; Nano → BLE Proxy/backup)             | Да                                               | Кластер из нескольких Hub                              | Кластер + Cloud               |

### 21.2. Матрица совместимости по классам интеграций

| Класс интеграции (Ось A × Ось B)                                               | Mobile Standalone         | Nano (ESP32-S3)          | Nano (RV1106+C6)          | Hub    | Haus Cloud                   |
| ------------------------------------------------------------------------------ | ------------------------- | ------------------------ | ------------------------- | ------ | ---------------------------- |
| `native` × `fully-local` (Matter, HAP, MQTT, ESPHome, Shelly, Hue, WLED)       | **Да** (foreground)       | **Да**                   | **Да**                    | **Да** | Нет (LAN)                    |
| `declarative` × `fully-local` (Govee LAN, Tasmota, BTHome, REST LAN)           | **Да** (OTA JSON!)        | **Да** (OTA JSON!)       | **Да** (OTA JSON!)        | **Да** | Нет (LAN)                    |
| `compiled-portable` (`.wasm`/`.qjsb`) × `fully-local` (LIFX, Tapo, Tuya Local) | **Да** (вшито в бинарник) | **Да** (5–12 шт.)        | **Да** (20+ шт.)          | **Да** | Нет (LAN)                    |
| `adapted-js` (Homebridge pure-JS) × `fully-local`                              | Статически вшито          | Ограниченно (1–3 лёгких) | **Да**                    | **Да** | Нет (LAN)                    |
| `declarative` / `native` × `cloud-dependent` (Sensibo, Tuya Cloud, OWM)        | Да (при интернете)        | Нет (офлайн) / огранич.  | Да (при интернете)        | **Да** | **Да (оптимально для Nano)** |
| `interpreted-hub` (CPython HA, C-аддоны, камеры, Docker Apps)                  | **Нет**                   | **Нет**                  | **Нет** (кроме избранных) | **Да** | Только cloud-only            |

---

## 22. Архитектурные диаграммы

### 22.1. Целевая 4-уровневая архитектура Kitsune и распределённого исполнения

```mermaid
flowchart TD
  subgraph Sources["1. Источники совместимости и Offline CI Pipeline"]
    SRC["HA / HACS / Homebridge / Scrypted / Haus Native"]
    ANALYZE["Kitsune Static, Dependency & License Analyzer (Ruff / oxc)"]
    BUILD["Multi-Target Builder: HausDriverSpec JSON / Rust->Wasm / QuickJS .qjsb / Hub Bundle"]
    CAT["Unified Signed Integration Catalog (Ed25519 + Resource & Permission Profiles)"]
    SRC --> ANALYZE --> BUILD --> CAT
  end

  subgraph Control["2. Haus Unified Control Plane (@haus/core + Cluster)"]
    MODEL["Canonical DeviceRegistry + LocalAutomationEngine + DiscoveryRegistry"]
    PLACE["PlacementScorer + Single-Writer Leases (epoch/fencing) + E2EE Vault Sync"]
    CAT --> PLACE
    MODEL <--> PLACE
  end

  subgraph Targets["3. Целевые среды исполнения (IntegrationRuntimePort)"]
    MOB["Haus Mobile Standalone\n(Hermes + Rust Core + Swift/Kotlin + MatterSupport)"]
    NANO["Haus Nano\n(ESP32-S3 или RV1106+C6: Matter + HAP + Declarative + WAMR/QuickJS)"]
    HUB["Haus Hub\n(Node + CPython ha-flow + Homebridge + Scrypted + Docker + NVR/AI)"]
    CLD["Haus Cloud (Optional)\n(Shared Multi-Tenant Pools + E2EE Reverse Tunnel)"]
    DEV["Device-Native\n(Shelly/Hue/Matter Schedules)"]
  end

  PLACE --> MOB
  PLACE --> NANO
  PLACE --> HUB
  PLACE --> CLD
  PLACE --> DEV
```

_(Диаграмма межпроцессорного взаимодействия внутри гетерогенного Haus Nano приведена в [Приложении 2 §2.4](architecture/kitsune-nano-audit/02-nano-runtimes-and-heterogeneous-hardware.md#24-единая-аппаратно-независимая-распределённая-среда-внутри-nano-и-между-nanohub).)_

---

## 23. Альтернативные подходы (рассмотрены и сравнены)

1. **«Полный CPython на мини-Linux вместо ESP32 Nano» (напр. Pi Zero 2 W / Orange Pi Zero):** решает 100% совместимость HA, но проваливает целевой бюджет ($59–79 USD в рознице) и уязвим по SD-карте. _Компромиссная версия этой идеи — `RV1106G3 (256 МБ) + ESP32-C6` — включена в PoC-1!_
2. **«Тонкий шлюз Nano → всё в Haus Cloud»:** удешевляет железо до $5 ESP32-C3, но **нарушает базовую продуктовую философию Haus** (потеря управления без интернета + скрытая необходимость подписки для покрытия cloud-трафика). Отвергнуто.
3. **«Полный компилятор Python → C/Wasm (Nuitka/Shed Skin/LLM-транспиляция)»:** недостижимо надёжно из-за 971 внешнего PyPI-пакета с C/Rust-расширениями и динамической семантики Python; высокий юридический риск автоматического копирования чужих лицензий. Отвергнуто в пользу протокольных семейств + декларативных профилей + песочничных модулей.
4. **«Multi-ESP ферма (Python ESP + JS ESP + Network ESP)»:** хуже одного мощного чипа или пары `Host + Radio Co-Processor` по цене, памяти, OTA и EMC. Отвергнуто.

---

## 24. Риски и неизвестные

1. **Память `esp-matter` Controller + одновременные TLS-сокеты на ESP32-S3:** реальная стабильность при 20+ Matter/HAP/Hue/Shelly устройствах не подтверждена измерениями на железе (**не верифицировано** — закрывается PoC-1).
2. **Одобрение Apple `com.apple.developer.networking.multicast`:** без этого entitlement на iOS не будут работать SSDP, Govee LAN и LIFX broadcast (останутся только Bonjour/mDNS, Matter и BLE).
3. **Лицензионный риск GPLv3 в App Store и залоченном Nano:** требует формального решения правообладателя до публикации Mobile Standalone и первой партии Nano.
4. **CSA Matter Certification NRE ($18k–$30k+):** критично влияет на юнит-экономику первых малых партий (100–1 000 шт.).
5. **Недоделанный встроенный Matter на самом Hub:** сейчас `apps/hub/src/matter/service.ts` зависит от внешнего `HAUS_MATTER_URL`, что мешает автономному тестированию Matter-миграции Mobile/Nano ↔ Hub.
6. **Хрупкость reverse-engineered протоколов (Tuya, Tapo KLAP, Xiaomi MiOT, Govee AWS):** производители периодически меняют шифрование/облачный auth (смягчается OTA-обновлением декларативных профилей и модулей, а также приоритетом Matter/HAP).

---

## 25. Рекомендуемые Proof of Concept

Детальные критерии приёмки 5 двухнедельных PoC см. в [Приложении 5 §4](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#4-рекомендуемые-proof-of-concept-раздел-25):

- **PoC-1:** Сравнительный стенд `ESP32-S3-N16R8` vs `Rockchip RV1106G3 (256 МБ)` (RAM/Flash/TLS/стабильность 72 ч).
- **PoC-2:** Единый Rust Protocol Core (`HAP-IP + Shelly + WLED`) на iOS/Android (Nitro) + Hub + WAMR (ESP32-S3).
- **PoC-3:** Бандлинг чисто-JS плагина (`homebridge-tplink-smarthome`) в QuickJS-NG `.qjsb` с лимитом 2 МБ RAM.
- **PoC-4:** Бесшовная миграция Mobile Standalone → Hub (Matter Multi-Admin + HAP `Add Pairing` + E2EE ключи).
- **PoC-5:** Kitsune Static & License Analyzer по всем 1 303 HA и топ-100 Homebridge интеграциям.

---

## 26. Поэтапный roadmap

Полная дорожная карта — в [Приложении 5 §5](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#5-поэтапный-roadmap-раздел-26):

- **Этап 0 (Фундамент):** внедрить реальный `@matter/main` в Hub, выделить `@haus/kitsune-core`, утвердить лицензии (`Apache-2.0` для `protocol-core` + App Store Exception), запустить Static Analyzer и схему Единого каталога.
- **Этап 1 (Mobile Standalone v1 — быстрый продуктовый эффект без затрат на производство железа):** Expo/Nitro модули `haus-transport` + `haus-matter`, `StandaloneMobileRuntime`, первые 6–8 вшитых локальных протоколов + OTA декларативные профили.
- **Этап 2 (Haus Nano прототип и прошивка):** итоги PoC-1 → заморозка MCU vs Linux-SoC → базовая прошивка + WAMR/QuickJS + обобщённый `Execution Placement` и миграция Mobile ↔ Nano ↔ Hub.
- **Этап 3 (Haus Cloud + Серия Nano):** E2EE reverse tunnel, Shared Multi-Tenant Cloud Pools, FCC/CE/ISED/CSA Matter сертификация и серийный выпуск.

---

## 27. Список существующих компонентов, которые необходимо переиспользовать

- **`@haus/core/device`**, **`@haus/core/identity`**, **`@haus/core/automation`** (`LocalAutomationEngine`), **`@haus/state`** — единая модель дома и автоматизаций.
- **`@haus/core/commissioning/*`** (`code-parser.ts`, `improv.ts`, `homekit.ts`, `thread-codec.ts`, `discovery-deduplicator.ts`, `flow-engine.ts`, `radio-transport.ts`, `credentials.ts`, `platform-matrix.ts`) — готовая transport-neutral машина onboarding.
- **`@haus/core/cluster/*`** + **`apps/hub/src/cluster/coordination/*`** — готовый фундамент single-writer leases, fencing и placement.
- **`@haus/homekit/src/hap-client/*`** (протокольная логика Pair-Setup/Verify/BLE) и **`@haus/mqtt/src/discovery/*`** (конвертер HA MQTT Discovery + безопасный Jinja-интерпретатор).
- **`@haus/matter/src/{pairing-code,handoff}.ts`** и **`apps/hub/src/commissioning/tuya/*`** (нативный TS Tuya Cloud QR) + **`apps/hub/src/commissioning/lan/{dns,ssdp}.ts`**.
- **`packages/kitsune/src/{contracts,secrets,engine,scrypted/adapter,homebridge/projection,hacs/update-rollback}.ts`** — контракты, проекции, редактирование секретов и rollback.
- **`packages/ipc/src/crypto.ts`** (E2EE транспорт) + **`apps/desktop/scripts/gpui/legacy/build.ts` & `../kgx/crates/engine/packages/host-legacy`** (готовый паттерн QuickJS-NG + Rust `NetEngine`).
- **`apps/mobile`** инфраструктура: `react-native-nitro-modules`, `react-native-mmkv`, `expo-secure-store`, `@dawidzawada/bonjour-zeroconf`, паттерн Expo Module `modules/haus-audio`.

---

## 28. Список действительно отсутствующих компонентов (разработка с нуля)

1. **Настоящий встроенный `@matter/main` контроллер и агрегатор** в `@haus/matter` / `apps/hub/src/matter` (вместо внешнего `MatterWsTransport`).
2. **Общий переносимый Protocol Core (`@haus/protocol-core` на Rust/TS)** для топ-12 локальных протоколов поверх абстрактного `HausTransportPort`.
3. **Декларативный runtime (`HausDriverSpec v1`)** и **Kitsune Static/Dependency/License Analyzer** в CI.
4. **Единый подписанный каталог интеграций** (объединение 4 текущих каталогов) с поддержкой multi-target артефактов.
5. **Мобильные нативные модули (`apps/mobile/modules/haus-transport`, `haus-matter`)** — Swift/Kotlin сокеты TCP/TLS/UDP/Multicast, `CoreBluetooth`/`BluetoothGatt`, `MatterSupport`/Google Play Services Matter, плюс **`StandaloneMobileRuntime`**.
6. **Прошивка Haus Nano (`firmware/nano/`)** — Control Plane, `esp-matter` / HAP / MQTT / ESPHome, Declarative + WAMR/QuickJS-NG, Secure Boot v2, A/B OTA, multi-chip IPC (если выбран гетерогенный SKU).
7. **Протокол миграции Mobile/Nano ↔ Hub** (оркестрация Matter Multi-Admin + HAP `Add Pairing` + E2EE vault handover).
8. **Haus Cloud (`services/cloud/`)** — E2EE Reverse Tunnel Gateway, Shared Multi-Tenant Integration Pools, KMS Vault, квоты, модерация.
9. **Реальные транспортные драйверы** для `@haus/zigbee` (`zigbee-herdsman`) и `@haus/thread` (OTBR Spinel) на Hub (вне рамок Nano v1).

---

## 29. Список файлов, которых потенциально коснётся реализация

Полный список с разбивкой по пакетам и приложениям приведён в [Приложении 5 §6](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#6-файлы-haus-которых-потенциально-коснётся-будущая-реализация-раздел-29) (включая `packages/core/src/{cluster,commissioning,protocol,transport}`, `packages/kitsune/src/`, `packages/matter/src/`, `packages/homekit/src/hap-client/`, `packages/mqtt/src/discovery/`, `apps/hub/src/{cluster,commissioning,kitsune,matter,home}`, `apps/mobile/{app.json,metro.config.cjs,modules/,src/}`, а также будущие `firmware/nano/` и `services/cloud/`).

---

## 30. Открытые архитектурные вопросы

8 ключевых вопросов для совместного принятия решений (с развёрнутым контекстом в [Приложении 5 §7](architecture/kitsune-nano-audit/05-security-licensing-external-and-roadmap.md#7-открытые-архитектурные-вопросы-для-обсуждения-раздел-30)):

1. **ESP32-S3-N16R8 vs Rockchip RV1106G3 (256 МБ) + ESP32-C6** для Haus Nano v1 (решать по итогам PoC-1).
2. **Лицензирование:** Apache-2.0/MIT для нового переносимого `protocol-core` + App Store Exception для `apps/mobile` vs строгий GPLv3 с открытым загрузчиком Nano.
3. **Тайминг CSA Matter Certification ($18k–$30k+ NRE):** сразу на пилот 1k или при выходе на 10k+?
4. **Язык общего Protocol Core:** Rust (`haus-proto` для всех 4 таргетов) vs TypeScript + нативные сокеты (не работает без VM на ESP32).
5. **Охват device-native автоматизаций** в Mobile Standalone (чтобы честно обозначить границы без фоновых обещаний).
6. **Модель покрытия себестоимости опционального Haus Cloud** (~$0.25–0.75/дом/мес) при сохранении бесплатного локального ядра.
7. **Депрекация или перепрофилирование `packages/kitsune/src/hacs/harness.py`.**
8. **Приоритет замены внешнего `MatterWsTransport` на встроенный `@matter/main`** в `apps/hub/src/matter/service.ts`.

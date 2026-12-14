# Haus Nano — План тестирования, эмуляции, HIL и восстановления (`HAUS_NANO_TEST_AND_RECOVERY_PLAN`)

> Сопутствующая спецификация к [HAUS_NANO_IMPLEMENTATION_READINESS.md](../../HAUS_NANO_IMPLEMENTATION_READINESS.md). Покрывает раздел 17 и фактические результаты локального экспериментального билда.

## 1. Результаты локального экспериментального билда (подтверждённые факты, 2026-12-13)

### 1.1. Проверка локального окружения разработчика (macOS arm64)

- **Обнаружено на машине:** `framework-espidf` **`v5.3.2`** (`~/.platformio/packages/framework-espidf`), `xtensa-esp-elf-gcc 13.2.0` (`esp32s3` и `esp32`), `esptool v4.9.0`, `cmake 3.28.3`, `ninja 1.13.2`, `qemu-system-xtensa 11.0.2`, `qemu-system-riscv32 11.0.2`, `rustc 1.100.1`, `docker 28.4.0` (без предзагруженного `espressif/idf` образа).
- **Отсутствует локально:** `toolchain-riscv32-esp-elf` (необходим для кросс-компиляции `esp32p4`, `esp32c5`, `esp32c6`, `esp32h2`), `ESP-IDF v5.5.x`, `esp-matter`, `esp-hosted-mcu`, `esp-thread-br` (не устанавливались, чтобы не менять рабочее окружение).

### 1.2. Изолированная экспериментальная сборка `wifi_prov_mgr` (ESP Unified Provisioning Security 2 + NimBLE BLE + Wi-Fi + mbedTLS 3.6.2) для `esp32s3`

- **Команда (выполнена в изолированной scratch-директории вне репозитория Haus):**
  - `cmake -S . -B build -G Ninja -DIDF_TARGET=esp32s3 -DPYTHON="$HOME/.platformio/penv/.espidf-5.3.2/bin/python" -DPYTHON_DEPS_CHECKED=1`
  - `cmake --build build --parallel 4` (все `1 136` целей C/C++ скомпилированы и слинкованы в `wifi_prov_mgr.elf` и `bootloader.elf`)
  - `esptool --chip esp32s3 elf2image --flash_mode dio --flash_freq 80m --flash_size 4MB ...`
- **Конфигурация (`sdkconfig`, проверена):** `CONFIG_IDF_TARGET="esp32s3"`, `CONFIG_BT_NIMBLE_ENABLED=y`, `CONFIG_EXAMPLE_PROV_TRANSPORT_BLE=y`, `CONFIG_EXAMPLE_PROV_SECURITY_VERSION_2=y`, `CONFIG_ESP_PROTOCOMM_SUPPORT_SECURITY_VERSION_2=y`, `CONFIG_MBEDTLS_GCM_C=y` (`mbedTLS 3.6.2`).
- **Наблюдаемый нюанс среды:** PlatformIO-venv `.espidf-5.3.2` не содержит `pyserial`/`esp_idf_size`, поэтому финальный `elf2image` был выполнен через `esptool v4.9.0` из локального `esphome` venv, а секции измерены через `xtensa-esp32s3-elf-size -A`.
- **Измеренные размеры (`Confirmed by build`):**
  - `bootloader.bin`: **`21 648` Б (~21.1 КБ)** (без SBv2; с SBv2 + Flash Enc вырастает до ~36–44 КБ → подтверждает необходимость смещения таблицы разделов на `0x10000`!).
  - `wifi_prov_mgr.bin`: **`1 052 240` Б (~1.00 МБ)**.
  - Секции `wifi_prov_mgr.elf`: `.flash.text = 762 414 Б`, `.flash.rodata = 162 080 Б`, `.iram0.vectors + .iram0.text = 106 350 Б (103.9 КБ)`, `.dram0.data + .dram0.bss = 44 004 Б (43.0 КБ)` (статический DRAM до динамической аллокации кучи Wi-Fi/NimBLE).
- **Практический вывод из билда:** даже полный стек Wi-Fi + NimBLE + Unified Provisioning Security 2 (SRP6a 3072-bit + AES-256-GCM) + mbedTLS 3.6.2 занимает всего **1.00 МБ Flash** и **43 КБ static DRAM**, что полностью подтверждает реалистичность бюджетов памяти для P4 (6 МБ слот, 768 КБ SRAM + 32 МБ PSRAM) и запасного S3 (4 МБ слот, 8 МБ PSRAM).

---

## 2. Эмуляторы, QEMU и Host-Side Simulation vs Физические платы

| Уровень тестирования                           | Инструмент                                                                                                                                                    | Что МОЖНО проверить без физического железа                                                                                                                                                                                                                                            | Что НЕЛЬЗЯ проверить без физических плат                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **1. Host-Side Simulation (Linux / macOS CI)** | ESP-IDF Linux target / POSIX HAL + `Unity` / `cargo test` + `libFuzzer`                                                                                       | Вся логика `HBus v1` (очереди, backpressure, replay, AES-GCM), `release-manifest` TUF-проверки, OTA 13-state journal + симуляция power-cut на каждом шаге, `LocalAutomationEngine` (DST, циклы, ребут), `HausDriverSpec`, парсеры HAP/Shelly/Hue/WLED/Govee/Kasa/MQTT, симуляция OOM. | Реальные RF-помехи, DMA/SDIO тайминги, аппаратный eFuse/SBv2/Flash Enc, реальные устройства Wi-Fi/BLE/Thread.                 |
| **2. QEMU (`espressif/qemu`)**                 | `qemu-system-xtensa` (`esp32s3` — зрелый!) и `qemu-system-riscv32` (`esp32c3` — зрелый; `esp32c6`/`esp32p4` — **ограниченная/экспериментальная поддержка!**)  | Загрузка реального 2nd-stage bootloader ESP-IDF, A/B OTA rollback, NVS Encryption, Secure Boot v2 / Flash Encryption в виртуальных eFuse-файлах (`qemu_efuse.bin`), lwIP OpenEth, `Protocomm Security 2` поверх виртуальной сети.                                                     | **Нет** реального Wi-Fi 5/2.4 ГГц PHY, BLE радио, 802.15.4 радио, SDIO 4-bit `esp-hosted` на 40 МГц и 3-wire PTA coexistence! |
| **3. Hardware-in-the-Loop (HIL Test Rig)**     | Физический стенд `P4 + C5/C6 + H2` + `S3 + H2` + управляемое USB-реле питания + тестовый Wi-Fi 5/2.4 AP + реальные Matter/HAP/Shelly/Hue/WLED/Tapo устройства | **Все радио-, аппаратные, RF-coexistence, power-cut и 24/7 soak-сценарии!**                                                                                                                                                                                                           | —                                                                                                                             |

---

## 3. Матрица 25 обязательных тестовых сценариев

| №   | Сценарий                                                                                                                                | Уровень проверки        | Ключевой критерий прохождения                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | `P4 + C5/C6` Wi-Fi (2.4 ГГц и 5 ГГц на C5, WPA2/WPA3, скрытый SSID)                                                                     | **HIL**                 | Подключение ≤ 5 с, SDIO throughput ≥ 20 Мбит/с, 0 потерь при роуминге mesh AP                            |
| 2   | BLE Provisioning Security 2 (QR → SRP6a → ECDSA attestation → Wi-Fi scan → owner bind)                                                  | Host + **HIL** (Mobile) | Полный flow ≤ 30 с, поддельный cert отвергается, BLE prov отключается после `claimed=true`               |
| 3   | Wi-Fi Recovery (смена пароля роутера / Wi-Fi Reset 5 с / SoftAP fallback)                                                               | **HIL**                 | Все устройства, Matter fabric, HAP pairings и правила **100% сохранены**                                 |
| 4   | Matter Commissioning (Wi-Fi + Thread, BLE Hosted HCI + Multi-Admin handoff на Hub)                                                      | **HIL**                 | Успешное добавление и управление < 200 мс, handoff на Hub без сброса устройства                          |
| 5   | HAP-IP Pairing (Pair-Setup M1–M6, Pair-Verify, подписки EVENT, Add Pairing на Hub)                                                      | Host + **HIL**          | Стабильная ChaCha20-сессия 24 ч, переподключение после рестарта аксессуара                               |
| 6   | HAP-BLE Pairing поверх Hosted HCI (C5/C6)                                                                                               | **HIL**                 | Успешный Pair-Setup, отклонение `0xFED3`, чтение/запись характеристик без таймаутов HCI                  |
| 7   | MQTT Client + HA MQTT Discovery (Tasmota/OpenBeken/Zigbee2MQTT фикстуры)                                                                | Host + QEMU + **HIL**   | Корректный маппинг в `HausDevice`, соблюдение availability/LWT, 0 утечек памяти                          |
| 8   | 5 стартовых интеграций (Shelly, Hue SSE, WLED, Govee LAN/BLE, TP-Link Kasa/Tapo KLAP)                                                   | Host (mock) + **HIL**   | Discovery, состояние и команды работают **при отключённом интернете (WAN down)**                         |
| 9   | IPv6 & Multicast (mDNS, SSDP, SLAAC, MLDv6, Govee/LIFX broadcast)                                                                       | **HIL**                 | 100% доставка multicast-пакетов без потерь в простое (нет деградации от DTIM power-save)                 |
| 10  | Thread Border Router (`esp-thread-br` на P4 + `ot_rcp` на H2)                                                                           | **HIL**                 | Формирование сети, IPv6-маршрутизация к Matter-over-Thread узлу, работа с внешним TBR                    |
| 11  | Zigbee (выбор режима H2 = Zigbee Coordinator)                                                                                           | **HIL**                 | Permit-join, спаривание датчика/лампы, сохранение сети после перезагрузки Nano                           |
| 12  | Simultaneous Radio Operation (Wi-Fi трафик + BLE scan + 802.15.4 трафик + 3-wire PTA)                                                   | **HIL**                 | Потери 802.15.4 < 2%, p95 latency команды < 150 мс, 0 зависаний SDIO/HCI                                 |
| 13  | OTA основного MCU (HTTPS, Mobile LAN, Hub relay, Offline `.hnb`)                                                                        | QEMU + **HIL**          | Успешный переход в `ota_inactive`, 14 health checks, `COMMIT` без потери данных                          |
| 14  | OTA сопроцессоров (`C5/C6` по SDIO + fallback UART2; `H2` по UART1)                                                                     | **HIL**                 | Автоматическая сверка версий, обновление без потери управления после перезапуска                         |
| 15  | Несовместимая версия одного MCU (симуляция несовпадения ABI / `compatible_matrix`)                                                      | Host + **HIL**          | Переход в `MAINTENANCE_OTA_ONLY`, автоматическое приведение сопроцессора к совместимой версии            |
| 16  | Отключение питания (USB-реле) на **всех 10 этапах OTA** (download, flash P4, flash H2, flash C5, 1st boot, migration, commit, rollback) | Host + **HIL**          | **0 «кирпичей» за 50 случайных циклов power-cut!** Автоматическое возобновление или чистый откат         |
| 17  | Повреждённый firmware image (битый байт в `.hnb` / битый Flash)                                                                         | Host + QEMU + **HIL**   | Отказ на этапе `VERIFY_STAGED` (SHA-256) до модификации рабочих слотов                                   |
| 18  | Неверная подпись (dev-ключ на prod / поддельный manifest / mix-and-match C5 от другого релиза)                                          | Host + QEMU             | Немедленный отказ с кодом `OTA_ERR_SIG_INVALID` / `OTA_ERR_MANIFEST_MISMATCH`                            |
| 19  | Downgrade & Replay Attempt (`release_seq` ниже текущего; старый `security_version`)                                                     | Host + QEMU             | Отклоняется как `OTA_ERR_DOWNGRADE` (в NVS и в аппаратном eFuse)                                         |
| 20  | Автоматический Rollback (инъекция паники / провал health check №8 в новом слоте)                                                        | QEMU + **HIL**          | Авто-возврат на прежний слот P4 + откат C5/H2 из staging за ≤ 60 с                                       |
| 21  | Recovery Mode (повреждение обоих A/B слотов в dev-стенде → загрузка `recovery` + USB/BLE restore)                                       | QEMU + **HIL**          | Полное восстановление устройства без заводского программатора                                            |
| 22  | Reconnection (обрыв Wi-Fi роутера на 30 мин, смена IP по DHCP, рестарт Hue/Shelly)                                                      | **HIL**                 | Автоматическое восстановление ≤ 15 с после возврата сети; локальные правила не падали                    |
| 23  | Memory Exhaustion (стресс-тест Wasm/QuickJS модуля, 100+ событий/с, 20 TLS-сокетов)                                                     | Host + **HIL**          | Убивается/перезапускается только нарушивший квоту модуль; P4 Control Plane не падает                     |
| 24  | Изолированный перезапуск отдельного MCU (инъекция hang на C5/C6 или H2)                                                                 | **HIL**                 | Heartbeat фиксирует сбой за 6 с → P4 сбрасывает ТОЛЬКО зависший чип → авто-реконнект без ребута P4       |
| 25  | Длительная работа 24/7 (7-суточный Soak Test)                                                                                           | **HIL**                 | 0 непредвиденных перезагрузок, дрейф свободной RAM/PSRAM < 2% за 168 часов, запись во Flash ≤ 200 КБ/сут |

---

## 4. Количественные Acceptance Criteria (для допуска к производству)

| Метрика                                                             | Целевой порог для **`ESP32-P4 + C5/C6 + H2`**                                                    | Порог для запасного **`ESP32-S3 + H2`**                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| **Запас свободной Internal SRAM (в нагрузке)**                      | ≥ 180 КБ (мин. свободный блок ≥ 48 КБ)                                                           | ≥ 80 КБ (мин. свободный блок ≥ 24 КБ)                                 |
| **Запас свободной PSRAM (в нагрузке)**                              | ≥ 12 МБ (из 32 МБ)                                                                               | ≥ 2 МБ (из 8 МБ)                                                      |
| **Заполнение активного app-слота Flash**                            | ≤ 75% (≤ 4.5 МБ из 6 МБ)                                                                         | ≤ 80% (≤ 3.2 МБ из 4 МБ)                                              |
| **Локальная задержка команды (LAN / Thread / Rule trigger→action)** | p50 ≤ 40 мс, **p95 ≤ 150 мс**                                                                    | p50 ≤ 60 мс, **p95 ≤ 220 мс**                                         |
| **Масштабируемость (одновременно в одном Nano)**                    | **≥ 80 устройств**, **≥ 50 активных правил**, базовые протоколы + 5 интеграций + ≥ 5 Wasm/JS     | **≥ 40 устройств**, **≥ 25 правил**, базовые протоколы + 5 интеграций |
| **Одновременные сетевые соединения**                                | ≥ 32 TCP/UDP сокетов, из них **≥ 16 одновременных TLS 1.2/1.3**                                  | ≥ 16 TCP/UDP сокетов, **≥ 8 TLS**                                     |
| **Энергопотребление (5 В USB-C)**                                   | Среднее **≤ 1.8 Вт** (пик TX ≤ 4.5 Вт / 900 мА)                                                  | Среднее **≤ 1.2 Вт** (пик TX ≤ 3.5 Вт)                                |
| **Стабильность (Soak Test)**                                        | **168 ч (7 суток)** непрерывной работы: 0 WDT-ребутов, 0 утечек памяти, 50/50 OTA power-cut PASS | **168 ч**: 0 WDT-ребутов, 0 утечек памяти                             |

---

## 5. План аварийного восстановления (Recovery Design)

Четыре эшелона восстановления (от мягкого к аппаратному):

1. **Эшелон 1 — A/B Rollback (`otadata`):** при сбое новой прошивки на первом старте 2nd-stage bootloader автоматически возвращается на предыдущий проверенный слот (`ota_0`/`ota_1`), а P4 восстанавливает совместимые образы C5/H2 из локального `ota_staging`.
2. **Эшелон 2 — Автономный `recovery`-слот (2 МБ на P4):** если оба A/B слота неработоспособны или пользователь зажимает кнопку `BOOT/RECOVERY` при подаче питания на 5 с, запускается минимальный `nano-recovery` (подписан тем же ключом и имеет актуальный `security_version`!), поднимает BLE/SoftAP/USB-режим и принимает локальный `.hnb` Recovery Package.
3. **Эшелон 3 — Внутреннее восстановление сопроцессоров:** если C5/C6 или H2 «окирпичен» на уровне Flash, P4 переводит его в ROM bootloader по выделенным линиям `RESET+BOOT` и перепрошивает через `esp-serial-flasher v2.1+` по `UART2` (для C5/C6) или `UART1` (для H2) из локального `ota_staging`!
4. **Эшелон 4 — Проводное USB-восстановление (`Secure Download Mode`):** поскольку `DIS_DOWNLOAD_MODE = 0` и `ENABLE_SECURITY_DOWNLOAD = 1`, владелец всегда может подключить Nano по USB-C к Haus Desktop / `esptool` и залить подписанный официальный Recovery Package (или собственный образ, подписанный его ключом `KEY5` в режиме Owner-Controlled!).

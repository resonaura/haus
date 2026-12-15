# Haus Nano — Репозиторий прошивок, CI/CD и производство (`HAUS_NANO_BUILD_AND_RELEASE_PIPELINE`)

> Сопутствующая спецификация к [HAUS_NANO_IMPLEMENTATION_READINESS.md](../../HAUS_NANO_IMPLEMENTATION_READINESS.md). Покрывает разделы 15 и 16.

## 1. Структура каталогов внутри монорепозитория Haus (раздел 15)

Существующий каталог `firmware/foxyir/` (ESPHome IR узел) **сохраняется полностью нетронутым**. Все прошивки Haus Nano размещаются в `firmware/nano/` со строгим соблюдением правил репозитория (`<= 500` строк/файл, `<= 25` файлов/директорию, отсутствие дублирования кода между 3 MCU):

```text
firmware/
  foxyir/                          # Существующая ESPHome-прошивка (не трогать)
  nano/
    README.md                      # Карта сборок, pinned SDK versions, команды
    sdk-lock.json                  # Зафиксированные версии/хэши IDF, Hosted, Matter, Thread-BR, Serial-Flasher
    components/                    # ОБЩИЕ переиспользуемые C/C++/Rust компоненты (0 копипасты между MCU!)
      hbus/                        # Протокол HBus v1 (COBS, CBOR, AES-GCM, seq/replay, bounded queues)
      haus_crypto/                 # Обёртки mbedTLS 3.6 + eFuse ECDSA/HMAC_UP + Ed25519 verify
      haus_ota_manifest/           # Парсер/валидатор TUF-подобного Signed Release Manifest v1
      haus_device_model/           # Сгенерированные из @haus/core схемы устройств, capabilities, команд
      haus_protocol_core/          # Общий протокольный слой (Rust staticlib или C++: HAP, Shelly, Hue, WLED, Govee, Kasa/Tapo)
      haus_declarative/            # Интерпретатор HausDriverSpec v1 (JSON/CBOR)
      haus_automation/             # Порт LocalAutomationEngine (monotonic/wall-clock, loop guard)
      haus_storage/                # NVS Enc + LittleFS atomic write + wear batching + migrations
    targets/
      nano-main/                   # Прошивка Главного MCU (ESP32-P4, а также профиль fallback ESP32-S3)
        CMakeLists.txt
        idf_component.yml          # Зафиксированные зависимости (esp_hosted, esp_wifi_remote, esp_serial_flasher, wamr)
        main/                      # Entrypoint, Control Plane, Provisioning Sec2, Matter, OTA Orchestrator
      nano-net/                    # Прошивка Wi-Fi/BLE сопроцессора (ESP32-C5 / ESP32-C6 ESP-Hosted Slave + HBus agent)
      nano-rcp/                    # Прошивка 802.15.4 сопроцессора (ESP32-H2 OpenThread / Zigbee RCP + HBus agent)
      nano-recovery/               # Минимальный Recovery App (2 МБ слот P4: BLE + USB + локальный restore)
    boards/                        # Описания плат и аппаратных ревизий (Kconfig + pin maps)
      haus-nano-p4c5h2-rev1/       # Рекомендованная 3-MCU PCB (pin_map.h, sdkconfig.board)
      haus-nano-p4c6h2-rev1/       # 3-MCU 2.4 ГГц вариант
      haus-nano-s3h2-rev1/         # Запасной 2-MCU вариант
      devkit-p4-ev-board/          # Профиль для прототипирования на ESP32-P4-Function-EV-Board + H2
    profiles/                      # Профили безопасности (НЕ путать dev и prod!)
      sdkconfig.dev                # Secure Boot OFF, Flash Enc OFF, verbose logs, JTAG ON
      sdkconfig.prod-open          # Secure Boot v2 (DIGEST0/1 Haus, DIGEST2 пуст для владельца!), Flash/NVS Enc ON
      sdkconfig.prod-locked        # Опциональный закрытый профиль
    partitions/
      partitions-p4-32mb.csv       # 32 МБ A/B + recovery + staging + LittleFS
      partitions-c5c6-4mb.csv      # 4 МБ A/B для C5/C6
      partitions-h2-4mb.csv        # 4 МБ A/B для H2
      partitions-s3-16mb.csv       # 16 МБ запасная таблица для S3
    schemas/                       # Источник истины JSON/CBOR схем (HBus, Release Manifest, HausDriverSpec)
    generated/                     # Автогенерируемые C/Rust/TS биндинги (проверяются на drift в CI!)
    fixtures/                      # Тестовые фикстуры (симуляции HAP/Shelly/Hue/WLED/TUF-манифестов)
    tools/                         # Скрипты сборки bundle `.hnb`, генерации SBOM, flash/recovery, factory CLI
```

- **Переиспользование C/C++/Rust между MCU:** `hbus`, `haus_crypto` и `haus_ota_manifest` компилируются **одним и тем же исходным кодом** для `esp32p4`, `esp32c5`, `esp32c6`, `esp32h2` и `esp32s3` (и для host-тестов на Linux/macOS через ESP-IDF Linux target / POSIX mock HAL!).

---

## 2. CI/CD, Reproducible Builds, SBOM и подписание релизов (раздел 16)

### 2.1. Воспроизводимость сборок (Reproducible Builds)

- **Контейнеризация toolchain:** единый зафиксированный по SHA-256 Docker-образ CI (`espressif/idf:v5.5.x` + точная версия Rust/WAMR/QuickJS) — локально и в CI используется один и тот же компилятор.
- **Детерминизм бинарников:** `SOURCE_DATE_EPOCH` из времени git-коммита, `-ffile-prefix-map` (вырезание абсолютных путей хоста), `CONFIG_APP_REPRODUCIBLE_BUILD=y` (ESP-IDF отключает `__DATE__`/`__TIME__` и встраивает детерминированные заголовки), строгий lock-файл `dependencies.lock` для всех компонентов Espressif Component Registry и `Cargo.lock` для Rust.
- **Ограничение честности:** 100% побайтовая воспроизводимость возможна для всех открытых C/C++/Rust модулей; для прекомпилированных бинарных блобов Espressif (`libphy.a`, `libnet80211.a`, `libzboss.a`) воспроизводимость гарантируется жёстким пиннингом хэша базового SDK/контейнера.

### 2.2. Конвейер сборок и контроля качества (Build & Security Gate Matrix)

| Стадия CI                              | Что выполняется                                                                                                                                                                                 | Блокирующий критерий (Gate)                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **1. Schema & Binding Drift**          | Генерация C/Rust/TS биндингов из `packages/native/schemas/` и сверка с `git diff`                                                                                                               | 0 расхождений                                                                                       |
| **2. License & SBOM**                  | Генерация **SPDX + CycloneDX SBOM** по всем C/C++/Rust/IDF зависимостям + расширение `scripts/check-license-provenance.ts`                                                                      | **Блок** на любые несовместимые GPL/LGPL/unlicensed зависимости в `nano-main`/`nano-net`/`nano-rcp` |
| **3. Static Analysis & Warnings**      | Компиляция с `-Wall -Wextra -Werror`, `clang-tidy`, `cppcheck`, `cargo clippy --deny warnings`                                                                                                  | 0 warnings / 0 high-severity findings                                                               |
| **4. Host Unit & Integration Tests**   | Сборка логики (`hbus`, `haus_ota_manifest`, `haus_declarative`, `haus_automation`, `haus_protocol_core`) на Linux host (CMake/Unity + `cargo test`) + mock-тесты с симуляцией сбоев питания OTA | 100% pass, покрытие критических state machines ≥ 85%                                                |
| **5. Fuzzing (Nightly & Release)**     | `libFuzzer` / `cargo-fuzz` на парсеры недоверенного ввода (`HBus`, `release-manifest`, HAP TLV8, mDNS/SSDP, HTTP/JSON, `HausDriverSpec`, BLE Adv)                                               | 0 crash/ASan/UBSan за ≥ 1 млн итераций на парсер                                                    |
| **6. Cross-Compile Build Matrix**      | Сборка `nano-main` (`p4` + `s3`), `nano-net` (`c5` + `c6`), `nano-rcp` (`h2`), `nano-recovery` в профилях `dev` и `prod-open` + проверка бюджетов Flash/DRAM/IRAM                               | Все артефакты укладываются в лимиты разделов и RAM                                                  |
| **7. QEMU / Emulation Smoke**          | Автопрогон `esp32s3` образа в `espressif/qemu` (boot, NVS, OTA rollback, Security 2 handshake)                                                                                                  | 100% pass                                                                                           |
| **8. HIL Gate (на физических платах)** | Автоматический прогон стенда `P4 + C5/C6 + H2` (Wi-Fi 5/2.4 ГГц, BLE, Matter, HAP, OTA + реле power-cut)                                                                                        | Обязательно перед `Beta` и `Stable`!                                                                |

### 2.3. Подписание артефактов, каналы и Staged Rollout

- **Жёсткое разделение ключей:**
  - Автоматический CI (`Nightly`) подписывает сборки **ТОЛЬКО эфемерными Dev-ключами** (они физически не запустятся на серийных устройствах!).
  - **`Production Release` (`Beta` / `Stable`) НИКОГДА не публикуется автоматически!** Требуется **ручное утверждение (Manual Approval Gate, 2-person review)**, после чего защищённый Release Signer обращается к **HSM / Cloud KMS** (приватные ключи Secure Boot v2 и Release Metadata никогда не покидают HSM, не хранятся в Git, обычных CI variables или логах!), подписывает `main`/`net`/`rcp`/`recovery` бинарники и `release-manifest.v1.json`, упаковывает `.hnb` bundle + отдельно **Recovery Package** (USB-образ для `Secure Download Mode`) и **Factory Firmware Bundle**.
- **Каналы и Staged Rollout:**
  - `Nightly` (dev-boards only) → `Beta` (opt-in тестеры, ≥ 7 дней soak без роста crash/rollback rate) → `Stable` (ступенчатая раскатка: **1% → 10% → 50% → 100%** по хэшу `deviceId` с автоматической остановкой rollout при превышении порога rollback > 0.5%!).
  - Все подписанные `.hnb` релизы доступны для прямого скачивания и **локальной offline-раздачи** через Haus Hub и Haus Mobile.

---

## 3. Заводское производство, Manufacturing Provisioning и Production Testing

Конвейер на линии сборки EMS (выполняется на Pogo-pin испытательном стенде для каждой платы):

1. **Электрический тест (ICT / Power-On):** измерение сопротивления шин 3.3 В / 1.1 В (нет КЗ), подача 5 В USB-C, проверка токов покоя и напряжений Buck/LDO, проверка супервизора `TPS3823`.
2. **Уникальная генерация идентичности (Per-Unit Identity Station — изолированный локальный HSM на заводе!):**
   - Считывание заводских MAC-адресов P4, C5/C6 и H2; присвоение `device_id`.
   - Генерация **уникальной пары ECDSA P-256 прямо на устройстве (или в заводском HSM)** → прожиг приватного ключа в нечитаемый eFuse `KEY2` (`ECDSA_KEY`) на P4 + подпись публичного ключа заводским Intermediate CA → запись `device_cert` в раздел `fctry`.
   - Генерация случайного 128-битного `PoP` и 16-байтной `salt` → вычисление SRP6a `verifier` → запись `(username, salt, verifier)` в `fctry` NVS (открытый `PoP` на флэше **не сохраняется**!).
   - Печать уникальной этикетки с QR-кодом `HAUSNANO:v1;...` (привязана к серийному номеру и сканируется камерой верификации на линии!).
3. **Заводская прошивка (Factory Firmware Bundle):** прошивка `bootloader`, `partition_table`, `ota_0`, `recovery`, `fctry`, `storage_state` на P4 и базовых прошивок на C5/C6 и H2.
4. **Активация профиля безопасности `prod-open` (СТРОГИЙ ЧЕКЛИСТ!):**
   - Прожиг `DIGEST0` (`KEY3`) и `DIGEST1` (`KEY4`) (ключи Haus), **проверка что `KEY5` (`DIGEST2`) ПУСТ**, включение `SECURE_BOOT_EN=1`, `FLASH_ENCRYPTION` (Release mode `XTS-AES-128` в `KEY0`), `HMAC_UP` (`KEY1`), `ENABLE_SECURITY_DOWNLOAD=1`, `DIS_USB_JTAG=1`, `DIS_PAD_JTAG=1`, **ПРОВЕРКА что `WR_DIS` bit 18 = `0`** (чтобы `SECURE_VERSION` остался программируемым!).
   - _На инженерных образцах (`dev`) шаг 4 пропускается!_
5. **Финальный RF & Functional Test (в экранированной камере/боксе):**
   - Холодный старт в защищённом режиме → проверка `HBus` handshake со всеми 3 MCU, проверка SDIO throughput (> 20 Мбит/с), проверка UART1 Spinel H2, проверка RSSI Wi-Fi (2.4 ГГц + 5 ГГц на C5), BLE advertising, 802.15.4 TX/RX против эталонного тест-узла, проверка кнопки и RGB LED → очистка тестовых логов → перевод в `UNCLAIMED_IDLE` и упаковка.

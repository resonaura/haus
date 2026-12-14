# Haus Nano — Secure OTA, Root of Trust & Open Hardware (`HAUS_NANO_SECURE_OTA_SPEC`)

> Сопутствующая спецификация к [HAUS_NANO_IMPLEMENTATION_READINESS.md](../../HAUS_NANO_IMPLEMENTATION_READINESS.md). Покрывает разделы 8 и 9.
> **Предупреждение:** В ходе данного исследования никакие eFuse не прожигались; все таблицы eFuse проверены напрямую по `components/efuse/<target>/esp_efuse_table.csv` и `include/esp_efuse_chip.h` в ESP-IDF 5.3.2.

## 1. Поддерживаемые способы доставки обновлений и артефакты

Все 6 способов используют **один и тот же подписанный Bundle (`.hnb` — Haus Nano Bundle, ZIP/TAR без сжатия или gzip)**, без зависимости от Haus Cloud:

1. **Direct HTTPS OTA:** Nano сам скачивает `release-manifest.json` + нужные дельты/образы с официального HTTPS CDN (с TLS root pinning).
2. **Mobile LAN Relay:** Haus Mobile скачивает `.hnb` и передаёт на Nano по LAN (E2EE HTTP/IPC chunked stream).
3. **Hub Relay:** Haus Hub кэширует `.hnb` локально и раскатывает по парку Nano в доме (1 загрузка из интернета на все Nano!).
4. **Offline Local Bundle:** пользователь загружает `.hnb` через локальный веб/десктоп/мобильный интерфейс без интернета.
5. **Factory USB Flashing:** первичная заводская прошивка всех 3 чипов через Pogo-pins / USB.
6. **Hardware Recovery:** аварийное восстановление через USB-Serial-JTAG P4 (в режиме `Secure Download Mode` с подписанным официальным образом) или встроенный `factory/recovery` OTA-слот на 32 МБ Flash!

**Целевые артефакты внутри одного Bundle:**

- `main_app.bin` (`ESP32-P4`, обновляется в неактивный слот `ota_0`/`ota_1`);
- `net_app.bin` (`ESP32-C5` или `C6`, доставляется через `esp-hosted-mcu` `host_performs_slave_ota` по SDIO; fallback — `esp-serial-flasher v2.1+` по UART2);
- `rcp_app.bin` (`ESP32-H2`, доставляется через `esp-thread-br` / `esp-serial-flasher` по UART1 с аппаратным RESET+BOOT);
- `bootloader.bin`: **НЕ обновляется в обычных OTA!** В ESP-IDF обновление 2nd-stage bootloader небезопасно при отключении питания (нет аппаратного A/B для сектора `0x0`/`0x2000`!); обновление bootloader допускается **только** при USB/factory recovery.
- `declarative_catalog.bin` (подписанный компактный пакет JSON/CBOR профилей `HausDriverSpec`);
- `portable_modules/*.wasm` или `*.qjsb` (подписанные модули Kitsune Lite, хранятся в LittleFS с отдельным журналом версий).

---

## 2. TUF-подобная модель доверия и Signed Release Manifest v1

### 2.1. Разделение ролей ключей (по мотивам TUF — The Update Framework)

| Роль ключа                                                                 | Где хранится                                                                  | Назначение                                                                                                  | Ротация / отзыв                                                                                      |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Offline Root Key (2-of-3 Ed25519)**                                      | Холодное хранилище (аппаратные токены / оффлайн HSM, **никогда в Git и CI!**) | Подписывает `root.json` (список доверенных `Targets`/`Snapshot`/`Timestamp` ключей).                        | При компрометации CI-ключей выпускается `root.json v(N+1)` без перепрошивки устройств!               |
| **Firmware Signing Keys (`SB_KEY0`, `SB_KEY1` — RSA-3072 или ECDSA-P256)** | **HSM / Cloud KMS** (требует ручного апрува релиза!)                          | Подписывает бинарники ESP-IDF (проверяется аппаратным ROM Secure Boot v2 на P4, C5/C6, H2).                 | На каждом MCU зарезервированы 2 слота Haus (`DIGEST0`, `DIGEST1`) + 1 слот резерв/owner (`DIGEST2`). |
| **Release Metadata / Snapshot Key (Ed25519)**                              | KMS в release-pipeline (с manual approval gate)                               | Подписывает `release-manifest.json` (защита от mix-and-match атак между P4, C5/C6 и H2!).                   | Ротируется через `root.json`.                                                                        |
| **Timestamp Key (Ed25519, короткий TTL 7–30 дней)**                        | Автоматический KMS-подписант                                                  | Защита от freeze/replay атак в online-режиме (в offline-режиме допускается ручное подтверждение владельца). | Ротируется ежеквартально.                                                                            |
| **Dev Trust Root**                                                         | Отдельные ключи разработки                                                    | **Строго изолирован от Production!** Dev-прошивка не запускается на prod-устройстве и наоборот.             | Не используется на серийных платах.                                                                  |

### 2.2. Схема Signed Release Manifest (`release-manifest.v1.json`)

```json
{
  "schema": "haus.nano.release.v1",
  "release_id": "2027.03.1-stable",
  "release_seq": 42,
  "channel": "stable",
  "published_at": "2027-03-15T12:00:00Z",
  "hw_model": "haus-nano-p4c5h2",
  "hw_revisions": ["rev1.0", "rev1.1"],
  "protocol_abi": { "hbus": 1, "esp_hosted": 3, "spinel": 4 },
  "min_compatible": { "main_fw": "2027.01.0", "hbus_min": 1 },
  "compatible_matrix": [{ "main": "2027.03.1", "net": "2027.03.1", "rcp": "2027.02.0" }],
  "artifacts": {
    "main": {
      "target": "esp32p4",
      "version": "2027.03.1",
      "security_version": 2,
      "size": 3145728,
      "sha256": "...",
      "min_partition_kb": 6144
    },
    "net": {
      "target": "esp32c5",
      "version": "2027.03.1",
      "security_version": 1,
      "size": 1179648,
      "sha256": "...",
      "partition_offset": "0xc000"
    },
    "rcp": {
      "target": "esp32h2",
      "version": "2027.02.0",
      "security_version": 1,
      "size": 524288,
      "sha256": "..."
    },
    "catalog": { "version": "2027.03.1", "size": 65536, "sha256": "..." }
  },
  "update_policy": {
    "burn_security_version": false,
    "require_idle_automation": false,
    "recovery_min_version": "2027.01.0"
  },
  "signatures": [{ "key_id": "rel-2027-a", "alg": "ed25519", "sig": "..." }]
}
```

- **Защита от mix-and-match:** манифест подписывается целиком, связывая exact `sha256` всех 3 MCU + каталога в единый `release_id`; P4 отвергает любой образ, чей `sha256` или `hw_model`/`hw_revision` не совпадает с подписанным манифестом.
- **Защита от downgrade/replay:** P4 хранит монотонный `committed_release_seq` в NVS (защита для обычных версий без траты eFuse!) + аппаратный `security_version` в eFuse для критических CVE.

---

## 3. Аппаратные eFuse ограничения (подтверждено по `esp_efuse_table.csv` ESP-IDF 5.3.2!)

| Параметр eFuse                              | `ESP32-P4`                                                                            | `ESP32-C5`                    | `ESP32-C6`                    | `ESP32-H2`                    | `ESP32-S3`                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------- | ----------------------------- | -------------------------------- |
| **Key Blocks (`EFUSE_BLK4..9`)**            | **6 × 256 бит**                                                                       | **6 × 256 бит**               | **6 × 256 бит**               | **6 × 256 бит**               | **6 × 256 бит**                  |
| **Flash Encryption (`SPI_BOOT_CRYPT_CNT`)** | 3 бита (`XTS-AES-128` или `256`)                                                      | 3 бита (`XTS-AES-128`)        | 3 бита (`XTS-AES-128`)        | 3 бита (`XTS-AES-128`)        | 3 бита (`XTS-AES-128` или `256`) |
| **Аппаратный ECDSA-ключ (`ECDSA_KEY = 1`)** | **ДА!**                                                                               | **ДА!**                       | Нет (RSA DS)                  | **ДА!**                       | Нет (RSA DS)                     |
| **NVS Encryption через `HMAC_UP`**          | **ДА**                                                                                | **ДА**                        | **ДА**                        | **ДА**                        | **ДА**                           |
| **Слоты Secure Boot v2 (`DIGEST0..2`)**     | 3 слота + 3 бита revoke                                                               | 3 слота + 3 бита revoke       | 3 слота + 3 бита revoke       | 3 слота + 3 бита revoke       | 3 слота + 3 бита revoke          |
| **`SECURE_VERSION` (Anti-Rollback)**        | **16 бит** (`BLK0[137..152]`)                                                         | **16 бит** (`BLK0[137..152]`) | **16 бит** (`BLK0[137..152]`) | **16 бит** (`BLK0[137..152]`) | **16 бит** (`BLK0[142..157]`)    |
| **Критическая ловушка `WR_DIS` bit 18!**    | **Общий бит для `DIS_DOWNLOAD_MODE`, `ENABLE_SECURITY_DOWNLOAD` и `SECURE_VERSION`!** | То же самое!                  | То же самое!                  | То же самое!                  | То же самое!                     |

> **Критическое инженерное правило по eFuse:**
>
> 1. **НИКОГДА не прожигать `WR_DIS` bit 18 (`EFUSE_BLK0`) на производстве**, иначе `SECURE_VERSION` будет навсегда заблокирован для будущих анти-rollback инкрементов! (`ENABLE_SECURITY_DOWNLOAD=1` сам по себе одноразовый бит `0→1` и не может быть сброшен обратно в `0`.)
> 2. **Жёсткий лимит 16 инкрементов `SECURE_VERSION`:** категорически запрещено инкрементировать `security_version` на каждом релизе! Разделяем три счётчика: `firmware_version` (SemVer), `release_seq` (монотонный счётчик в NVS, бесконечный) и `security_version` (eFuse, 0..16 — повышается **ТОЛЬКО** при критических RCE/crypto CVE и **ТОЛЬКО** после прохождения всех health checks, т.е. в фазе `COMMIT`!).
> 3. **Ловушка Recovery при повышении `security_version`:** если образ в `recovery`-разделе имеет старый `security_version < eFuse`, бутлоадер **откажется его запускать**! Поэтому перед прожигом нового `security_version` в eFuse P4 **ОБЯЗАН** сначала обновить и верифицировать `recovery`-раздел (или использовать второй A/B слот с новым `security_version` как новый валидный rollback-образ!).

---

## 4. Согласованная 3-MCU OTA State Machine и устойчивость к сбоям питания

Так как 3 чипа физически нельзя перешить одной атомарной транзакцией, согласованность обеспечивается **персистентным журналом OTA в NVS (`ota_journal`)**, **совместимостью внутренних протоколов `N / N-1`** и **локальным staging ВСЕХ образов на 32 МБ Flash P4 до начала любых записей на сопроцессоры!**

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> DISCOVER: Check / Push .hnb
  DISCOVER --> VALIDATE_MANIFEST: Ed25519 + TUF Root + release_seq >= current
  VALIDATE_MANIFEST --> CHECK_COMPAT: Проверка hw_model, ABI N/N-1, Flash места
  CHECK_COMPAT --> DOWNLOAD_STAGE: Запись main+net+rcp+catalog в Staging на 32MB Flash P4!
  DOWNLOAD_STAGE --> VERIFY_STAGED: SHA-256 всех 4 артефактов + проверка подписей SBv2
  VERIFY_STAGED --> PREPARE_ROLLBACK: Бэкап NVS схемы + сохранение текущих версий в журнал
  PREPARE_ROLLBACK --> STAGE_MAIN_SLOT: Запись main_app в неактивный слот P4 (ota_inactive)
  STAGE_MAIN_SLOT --> UPDATE_RCP_H2: Если нужна обнова H2: flash H2 (UART1) + verify
  UPDATE_RCP_H2 --> UPDATE_NET_C5: Если нужна обнова C5/C6: flash C5 (SDIO/UART2) + verify
  UPDATE_NET_C5 --> ACTIVATE_AND_REBOOT: Пометить ota_inactive = PENDING_VERIFY, reboot P4
  ACTIVATE_AND_REBOOT --> HEALTH_CHECK: Первая загрузка новой прошивки (таймер 180 с!)
  HEALTH_CHECK --> COMMIT: 14 health checks PASS -> mark_app_valid + (опц. sec_ver) + очистка staging
  HEALTH_CHECK --> ROLLBACK: Fail / Watchdog / 2 краша -> откат P4 на прошлый слот + откат C5/H2 из staging!
  ROLLBACK --> RECOVERY: Если прошлый слот не встаёт -> запуск Recovery App (BLE + USB)
```

### Порядок обновления MCU и обоснование

1. **Сначала ВСЁ скачивается и проверяется локально в Staging на 32 МБ Flash P4** (включая копию _предыдущего_ рабочего образа C5/C6 и H2 для гарантированного локального отката без интернета!).
2. **Обновляется неактивный слот `main` на P4** (активный слот не трогается!).
3. **Обновляется H2** (если изменился; в окне `N/N-1` старый и новый P4 совместимы с новым H2).
4. **Обновляется C5/C6** (Wi-Fi рвётся на ~10–15 с, но все образы УЖЕ на Flash P4; при сбое SDIO OTA P4 имеет резервный канал `esp-serial-flasher` по UART2!).
5. **Перезагрузка P4 в `PENDING_VERIFY` → 14 Health Checks → `COMMIT` или автоматический `ROLLBACK`**.

### Матрица устойчивости к отключению питания (Power Failure Safety)

| Точка отключения питания                         | Состояние устройства при включении                                                                                                    | Автоматическое восстановление                                                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Во время загрузки / проверки подписи             | Журнал = `DOWNLOAD_STAGE` / `VERIFY_STAGED`; рабочие слоты не тронуты.                                                                | Очистка незавершённого staging, штатный запуск старой системы.                                                                                                              |
| Во время записи `ota_inactive` на P4             | Активный слот P4 и `otadata` не изменены.                                                                                             | Бутлоадер грузит старый слот, staging сбрасывается.                                                                                                                         |
| Между обновлением H2 и C5/C6                     | Журнал = `UPDATE_RCP_H2` / `UPDATE_NET_C5`; на Flash P4 лежат все образы.                                                             | При включении P4 читает журнал и **возобновляет** обновление (или откатывает H2/C5 по `previous_bundle`), используя `esp-serial-flasher` если C5/H2 был прерван на полпути! |
| Во время прошивки Flash C5/C6 или H2             | Слот сопроцессора недописан; у C5/C6 (A/B OTA) остаётся старый слот, а при UART-прошивке ROM bootloader всегда жив!                   | P4 обнаруживает сбой handshake по SDIO/UART1 → переводит C5/H2 в ROM bootloader через `RESET+BOOT` → перешивает валидный образ из локального staging!                       |
| Во время 1-й загрузки новой версии / миграции БД | `otadata` = `PENDING_VERIFY`; миграция данных делается через copy-on-write (старый snapshot NVS/LittleFS не затирается до `COMMIT`!). | При краше/потере питания 2 раза подряд бутлоадер автоматически откатывается на старый слот P4 и старую схему данных!                                                        |
| Во время `COMMIT` или `ROLLBACK`                 | `esp_ota_mark_app_valid` атомарен (1 запись в `otadata` с CRC); журнал идемпотентен.                                                  | Повторное завершение операции при следующем старте без повреждения состояния.                                                                                               |

### 14 обязательных Health Checks (интернет НЕ является критерием успеха!)

Проводятся за окно **180 секунд** на новой прошивке до вызова `esp_ota_mark_app_valid_cancel_rollback()`:

1. Main MCU boot & panic/brownout counter clean; 2. Совместимость версий и ABI всех 3 MCU (`HBus HELLO`); 3. Внутренний RPC (SDIO + UART1 ping < 10 мс); 4. Монтирование NVS + LittleFS + целостность CRC/схемы; 5. Инициализация Wi-Fi драйвера C5/C6 (при _наличии_ Wi-Fi конфига проверяется старт STA — **временная недоступность роутера пользователя НЕ вызывает rollback**, различается `WIFI_DRIVER_INIT_FAIL` [откат!] и `AP_NOT_FOUND` [допустимо!]); 6. Инициализация NimBLE Hosted HCI; 7. Инициализация 802.15.4 радио (если H2 установлен); 8. Старт `esp-matter` контроллера без паники; 9. Старт HAP-IP/BLE движка; 10. Старт `LocalAutomationEngine`; 11. Загрузка `DeviceRegistry` (число устройств ≥ пред-OTA); 12. Старт Kitsune Lite runtime; 13. Проверка свободной RAM/PSRAM (internal DRAM > 60 КБ, PSRAM > 8 МБ); 14. Отсутствие срабатываний TWDT/IWDT в течение 30 с стабилизации.

---

## 5. Открытость оборудования, eFuse и совместимость с GPL (раздел 9)

### 5.1. Честный анализ аппаратных ограничений ESP32 eFuse

**Нельзя обещать «бесплатную разблокировку загрузчика», если Secure Boot v2 прожжён с чужими ключами и залочен!** Вот аппаратная реальность ESP32-P4/C5/C6/H2/S3:

- Если `SECURE_BOOT_EN = 1` — ROM bootloader **навсегда** требует подпись одним из активных `DIGEST0..2`. Отключить `SECURE_BOOT_EN` обратно в `0` **аппаратно невозможно**!
- Если `DIS_DOWNLOAD_MODE = 1` — UART/USB ROM загрузка отключена **навсегда** (невозможно перепрошить чип проводом при повреждении Flash!). Поэтому в Haus Nano **`DIS_DOWNLOAD_MODE` остаётся `0`**, а вместо него включается **`ENABLE_SECURITY_DOWNLOAD = 1`** (разрешает только запись подписанных/шифрованных образов через `esptool`, запрещая чтение RAM/регистров и загрузку произвольных stub-лоадеров!).
- **Аппаратно реализуемое решение для владельца (Owner-Controlled Firmware Mode):**
  - В `KEY3` (`DIGEST0`) и `KEY4` (`DIGEST1`) на заводе прошиваются ключи Haus.
  - **`KEY5` (`SECURE_BOOT_DIGEST2`) и `KEY_PURPOSE_5` намеренно оставляются ПУСТЫМИ (непрожжёнными и без `WR_DIS`!)** на заводских устройствах!
  - Если владелец хочет устанавливать **собственные прошивки** (в том числе модифицированные GPL-сборки!):
    1. Владелец физически переводит Nano в `Owner Enrollment Mode` (специальная комбинация кнопки + подтверждение локального `admin`).
    2. Прошивка Haus **сначала необратимо стирает все пользовательские credentials** (NVS, Matter fabric, HAP ключи, токены интеграций), чтобы чужая прошивка не смогла украсть секреты прежнего владельца!
    3. Затем прошивка записывает SHA-256 дайджест **пользовательского ключа подписи владельца** в свободный слот `KEY5` (`SECURE_BOOT_DIGEST2`)!
    4. С этого момента Nano **аппаратно доверяет прошивкам, подписанным собственным ключом владельца**, сохраняя при этом Secure Boot v2, Flash Encryption и возможность **вернуться на официальную прошивку Haus** (пока владелец сам явно не прожжёт `SECURE_BOOT_KEY_REVOKE0/1`!).

### 5.2. Три официальных профиля безопасности

| Профиль                                                        | Secure Boot v2             | Flash / NVS Encryption                                | `ENABLE_SECURITY_DOWNLOAD` / JTAG                                    | `KEY5` (`DIGEST2`)                         | Назначение                                                                                                      |
| -------------------------------------------------------------- | -------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **`dev` (Development)**                                        | Выкл (`0`)                 | Выкл (`0`)                                            | Выкл / JTAG открыт                                                   | Пуст                                       | Инженерные платы, отладка, QEMU, HIL-стенды.                                                                    |
| **`prod-open` (Production + Owner Key Ready — РЕКОМЕНДУЕМЫЙ)** | **Вкл** (`DIGEST0/1` Haus) | **Вкл** (Release mode, `XTS-AES-128` + `HMAC_UP` NVS) | **`ENABLE_SECURITY_DOWNLOAD=1`**, `DIS_DOWNLOAD_MODE=0`, JTAG закрыт | **Оставлен открытым для ключа владельца!** | Серийный Haus Nano: максимальная защита от атак + полная свобода владельца и соблюдение anti-Tivoization GPLv3! |
| **`prod-locked` (Корпоративный / опц.)**                       | **Вкл** (`DIGEST0/1` Haus) | **Вкл** (Release mode)                                | `ENABLE_SECURITY_DOWNLOAD=1`, JTAG закрыт                            | Заблокирован (`WR_DIS`)                    | Только если заказчику требуется полный запрет сторонних прошивок (несовместимо с GPLv3 кодом в прошивке!).      |

# Приложение 4. Haus Mobile (Standalone), распределённое исполнение, Haus Cloud и единый каталог

> Сопутствующий документ к [HAUS_KITSUNE_NANO_MOBILE_ARCHITECTURE_AUDIT.md](../../HAUS_KITSUNE_NANO_MOBILE_ARCHITECTURE_AUDIT.md). Покрывает разделы 9, 12, 13 и 14.

## 1. Вшивание интеграций в Haus Mobile (раздел 9)

### 1.1. Фактический стек `apps/mobile` (проверено по `apps/mobile/package.json` и `app.json`)

- **Фреймворк:** `expo ~58.0.22`, `expo-router ~58.0.29`, `react 19.3.0`, **`react-native 0.88.1`** (в RN 0.88 **New Architecture — JSI / Fabric / TurboModules — активна по умолчанию**, legacy bridge отсутствует).
- **JS-движок:** **Hermes** (AOT-байткод `.hbc`, без JIT — полностью совместим с iOS W^X).
- **Нативные ускорители, УЖЕ установленные в проекте:**
  - `react-native-nitro-modules ^0.37.1` (прямой JSI C++/Swift/Kotlin мост с минимальным overhead);
  - `react-native-mmkv ^4.3.2` (шифрованное синхронное C++ JSI KV-хранилище — уже используется в `apps/mobile/src/storage/native-persistence.ts`);
  - `expo-secure-store ~58.0.2` (iOS Keychain / Android Keystore — уже хранит ключ шифрования MMKV и сессию Hub в `mobile-persistence.ts`);
  - `@dawidzawada/bonjour-zeroconf ^2.2.0` (mDNS/Bonjour сканер);
  - `react-native-worklets 0.13.0` (отдельные JS-потоки Hermes для неблокирующей работы);
  - Кастомный локальный **Expo Module** `apps/mobile/modules/haus-audio` (Swift + Kotlin + config plugin `withHausAudio.js`), подтверждающий готовность CI (`mobile-audio-native.yml`) и CNG (`app.json`) к собственным нативным модулям!
- **Что отсутствует в `apps/mobile`:** нет BLE-модуля (`CoreBluetooth` / Android `BluetoothGatt`), нет сокетных примитивов (TCP/TLS/UDP/Multicast/SSDP), нет `MatterSupport` / Google Play Services Matter, нет HAP-IP/BLE клиента, нет локального реестра устройств без подключения к Hub/HA (`apps/mobile/src/home/hub-home.ts`).

### 1.2. Сравнение 14 вариантов исполнения интеграций на Mobile

| Вариант                                                                      | iOS App Store (2.5.2)                                                                                                                    | Google Play (DCL)                                                       | Переносимость с Nano / Desktop                                                                                | Производительность / размер бинарника                                                                                  | Вердикт для Haus Mobile                                                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **1. Статически вшитый JS/TS в Hermes (+ Worklets)**                         | **100% легально** (подписано в `.ipa`, AOT `.hbc`)                                                                                       | **100% легально**                                                       | Высокая (с Desktop/Hub; частично с QuickJS-Nano)                                                              | Отличная (+0.5–3 МБ к бандлу, 0 доп. VM)                                                                               | **Основной слой** для декларативных и JS-драйверов на Mobile.                                                 |
| **2. Общий Rust Protocol Core (C FFI / Nitro / UniFFI)**                     | **100% легально** (статическая `.a` / `.xcframework`)                                                                                    | **100% легально** (`.so` в AAB)                                         | **МАКСИМАЛЬНАЯ:** единый Rust-код для **Mobile + Desktop + Hub + Linux-Nano** (и `no_std`/ESP-IDF для ESP32!) | Нативная скорость, 0 GC, аппаратное крипто, +2–5 МБ на ABI                                                             | **Лучший выбор** для тяжёлых криптопротоколов (HAP-IP/BLE, ESPHome Noise, Tapo KLAP, Tuya AES, LIFX, Shelly). |
| **3. Общий C/C++ Core (JSI / Nitro C++)**                                    | **100% легально**                                                                                                                        | **100% легально**                                                       | Максимальная с ESP-IDF (C/C++) и `@haus/media`                                                                | Нативная скорость, риск memory-safety багов на сетевых парсерах                                                        | Хорош как тонкая обёртка JSI/Nitro; сетевые протоколы безопаснее в Rust.                                      |
| **4. Нативные Swift/Kotlin Transport Adapters (Expo Modules / Nitro)**       | **100% легально**                                                                                                                        | **100% легально**                                                       | Реализуют единый `HausTransportPort`                                                                          | Прямой доступ к `Network.framework`, `CoreBluetooth`, `MatterSupport`, `OkHttp`, `BluetoothGatt`, Play Services Matter | **Обязательный нижний слой** (I/O, радио, системный commissioning).                                           |
| **5. Декларативные профили (JSON `HausDriverSpec`) с OTA-обновлением**       | **100% легально** (данные/конфиг, не исполняемый код!)                                                                                   | **100% легально**                                                       | **100% идентичны** на Mobile, Nano, Desktop, Hub, Cloud                                                       | ~5–20 КБ на профиль                                                                                                    | **Обязательный слой** для динамического расширения каталога устройств на Mobile без пересборки приложения!    |
| **6. Встраивание QuickJS-NG на Mobile**                                      | **Риск по 2.5.2** при динамической загрузке кода (исключение 2.5.2 прямо упоминает только **WebKit / JavaScriptCore**, не сторонние VM!) | Риск DCL при загрузке скриптов с сети                                   | Синергия с `../kgx/host-legacy` и ESP32 QuickJS-NG                                                            | +600 КБ бинарника, но дублирует уже встроенный Hermes                                                                  | **Избыточен на Mobile**, пока есть Hermes; допустим только для статических локальных бандлов, но смысла мало. |
| **7. WebAssembly (WAMR/Wasmi) на Mobile**                                    | **Статически вшитые `.wasm` — ок; динамическая загрузка `.wasm` из сети нарушает 2.5.2!**                                                | Загрузка `.wasm` из сети — риск DCL                                     | Единый `.wasm` с ESP32 WAMR и Hub                                                                             | +0.5–1.5 МБ; interpreter без JIT (iOS запрещает `MAP_JIT`!)                                                            | Полезен для **статически вшитых** песочничных драйверов, но не решает динамические OTA-плагины в App Store.   |
| **8. Встраивание CPython (`python-apple-support` / Chaquopy)**               | Допустимо только статически (+25–40 МБ), C-расширения (`cryptography`/`zeroconf`/`aiohttp`) нужно кросс-компилировать под iOS arm64      | +20–35 МБ на ABI; Chaquopy требует GPL-аудита и отдельной сборки wheels | Не работает на ESP32; несовместим с Hermes                                                                    | Огромный размер APK/IPA (+40–80 МБ), высокий расход RAM/батареи, сложная поддержка wheels                              | **Отвергнуто** для Mobile Standalone (несоразмерная цена ради ограниченного фона).                            |
| **9. Встраивание Node.js (`nodejs-mobile`)**                                 | Требует V8 без JIT (`--jitless`), +30–50 МБ, плохая поддержка последних версий iOS/Node, риск по 2.5.2                                   | +30–40 МБ на ABI, высокий RAM (~50+ МБ на старт)                        | Не работает на ESP32                                                                                          | Тяжёлый, устаревающий upstream, конфликтует с батареей                                                                 | **Отвергнуто.**                                                                                               |
| **10. Переиспользование `../kgx/host-legacy` (`net_bridge.rs`, `build.ts`)** | Полностью легально как часть Rust/JS сборки                                                                                              | Полностью легально                                                      | Переиспользуется **архитектура** шимов TCP/TLS/UDP/crypto                                                     | Небольшой объём кода                                                                                                   | **Рекомендуется перенести концепцию `NetEngine` + `__hausRequire`** в общий `@haus/portable-runtime`!         |

### 1.3. Платформенные и магазинные ограничения iOS и Android

| Ограничение                                 | iOS (App Store / iOS 18–20)                                                                                                                                                                                                                                                                           | Android (Google Play / Android 14–16)                                                                                                                                        | Архитектурное решение в Haus Mobile                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Загрузка кода после установки**           | **Guideline 2.5.2:** запрещено скачивать исполняемый нативный/Wasm/Python-код и менять функциональность; исключение только для JS внутри WebKit/JavaScriptCore (и то без «магазина сторонних плагинов»).                                                                                              | **Malware / DCL Policy:** строго запрещено скачивать `.dex`/`.jar`/`.so` и непроверенные исполняемые скрипты с внешних серверов.                                             | **1)** Популярные протокольные драйверы **вшиты статически** в подписанный бинарник (Rust core + Hermes AOT). **2)** По сети обновляются **только декларативные JSON-профили устройств** (таблицы DP, маппинг характеристик, discovery-матчеры). **3)** Полноценные динамические плагины Kitsune работают на **Nano / Hub / Cloud**, а не скачиваются в мобильное приложение. |
| **JIT / AOT**                               | JIT (`MAP_JIT`) **жёстко запрещён** (кроме WebKit/браузеров EU).                                                                                                                                                                                                                                      | JIT разрешён (ART), но AOT предпочтителен для старта.                                                                                                                        | Только **AOT** (Hermes `.hbc`, нативный Rust/Swift/Kotlin, WAMR interpreter без JIT).                                                                                                                                                                                                                                                                                         |
| **Background execution и сеть**             | **Жёсткое ограничение:** iOS приостанавливает сокеты и приложение через ~30 с после ухода в фон (`BGAppRefreshTask` запускается ОС нерегулярно, 15+ мин; BLE `bluetooth-central` просыпает приложение только по совпадению Service UUID с коротким окном ~10 с).                                      | Doze Mode усыпляет фон; постоянная работа возможна только с **видимым Foreground Service** (постоянное уведомление + расход батареи + обоснование категории в Play Console). | **Честная продуктовая гарантия:** Mobile Standalone = **управление по требованию (foreground) + хранение состояния**, **БЕЗ обещаний 24/7 фоновых автоматизаций**! Автоматизации 24/7 выполняются на устройстве (schedules/bindings), Nano, Hub или Cloud.                                                                                                                    |
| **Local Network / Multicast / mDNS / SSDP** | `NSLocalNetworkUsageDescription` + перечисление Bonjour-сервисов в `Info.plist` (уже есть в `app.json:35-48`). Но для **raw UDP multicast/broadcast** (SSDP `239.255.255.250`, Govee LAN, LIFX broadcast, CoAP) требуется специальное одобрение Apple **`com.apple.developer.networking.multicast`**! | Требуются `ACCESS_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE` (`WifiManager.MulticastLock` для приёма SSDP/mDNS/multicast), `NEARBY_WIFI_DEVICES` (API 33+).                  | Запросить `com.apple.developer.networking.multicast` на ранней стадии (для умного дома Apple обычно одобряет, но нужно обоснование); на Android управлять `MulticastLock` строго на время discovery/сессии.                                                                                                                                                                   |
| **BLE**                                     | `NSBluetoothAlwaysUsageDescription`; MAC-адреса периферийных устройств **скрыты** (выдаётся per-phone `CBPeripheral.identifier` UUID!).                                                                                                                                                               | `BLUETOOTH_SCAN` (`neverForLocation`), `BLUETOOTH_CONNECT`; доступны реальные MAC-адреса.                                                                                    | В `DiscoveryRegistry` (`packages/core/src/commissioning/discovery-deduplicator.ts`) матчить BLE-устройства по **Service Data / Manufacturer Data / Setup Hash / serial**, не опираясь исключительно на MAC.                                                                                                                                                                   |
| **TLS, сокеты, Wi-Fi пароль**               | Нет чтения пароля Wi-Fi; self-signed TLS (Hue Bridge!) требует кастомного `URLSessionDelegate` / pinning в `Network.framework`.                                                                                                                                                                       | Нет чтения системного пароля Wi-Fi (Android 10+); self-signed TLS через кастомный `TrustManager` / `rustls`.                                                                 | Pinning сертификатов устройств по ID/bridge-id (Hue, Shelly, HAP); Matter commissioning через системные `MatterSupport` (iOS) / `CommissioningClient` (Android).                                                                                                                                                                                                              |
| **Credentials / FS**                        | `expo-secure-store` (Keychain, квота ~2 КБ на запись — учтено в `mobile-persistence.ts:43` `SESSION_MAX_BYTES = 1800`) + шифрованный MMKV.                                                                                                                                                            | Android Keystore + шифрованный MMKV (флаг `allowBackup=false` для секретов!).                                                                                                | Уже готово в `apps/mobile/src/storage/mobile-persistence.ts`; расширить под хранилище `LocalIntegrationVault`.                                                                                                                                                                                                                                                                |

### 1.4. Реалистичный сценарий Standalone Mobile Mode и перенос автоматизаций

1. Пользователь устанавливает Haus Mobile без Hub/Nano/Cloud.
2. Включается локальный `StandaloneMobileRuntime` (реализующий общий интерфейс `HomeTransport` из `@haus/core/transport` + локальный `DeviceRegistry` + шифрованный MMKV/SQLite).
3. Discovery (`Bonjour` + `UDP/SSDP` + `BLE` + `QR/PIN` через `packages/core/src/commissioning/code-parser.ts`) находит устройства в LAN/BLE.
4. Добавление устройств:
   - **Matter:** через iOS `MatterSupport` / Android Play Services Matter (с временной или локальной мобильной fabric; при появлении Nano/Hub — штатный Multi-Admin handoff из `packages/matter/src/handoff.ts`).
   - **HomeKit (HAP-IP/BLE):** напрямую через встроенный Rust/TS HAP-контроллер (`@haus/homekit` логика + `Network.framework`/BLE).
   - **Improv Wi-Fi / ESPHome / Hue / Shelly / WLED / LIFX / Yeelight / Govee LAN / Kasa-Tapo / BTHome / Xiaomi BLE:** напрямую через встроенные протокольные модули в приложении!
5. Управление идёт напрямую по LAN/BLE без интернета. При закрытии приложения сами устройства продолжают работать штатно (физические выключатели, встроенные расписания).
6. **Умное размещение автоматизаций (Automation Placement):**
   - _Уровень 0 (Standalone Mobile без Nano/Hub):_ простые расписания/таймеры делегируются **самому устройству**, если протокол это поддерживает (Shelly Schedules, Hue Bridge Schedules/Rules, Matter Binding/Scenes, WLED Presets, Tuya Timer). Сложные кросс-брендовые правила 24/7 честно помечаются UI как «Требуется Haus Nano, Haus Hub или Haus Cloud».
   - _Уровень 1 (+ Haus Nano):_ локальные 24/7 автоматизации автоматически переносятся на Nano.
   - _Уровень 2 (+ Haus Hub):_ сложные автоматизации, скрипты, NVR и AI переносятся на Hub.

---

## 2. Распределённое исполнение интеграций (раздел 12)

### 2.1. Переиспользование существующего кластерного ядра Haus

Haus **УЖЕ имеет ~80% логики распределённого владения** — нужно не писать её с нуля, а **обобщить существующие модули**:

- `packages/core/src/cluster/placement.ts` (`ResourcePlacementScheduler`), `lease.ts` (`ScopedLeaseManager`), `fencing.ts` (`PartitionFencingGuard`), `sync.ts` (`ClusterAutomationSynchronizer`), `continuity.ts`.
- `apps/hub/src/cluster/coordination/` (`leases.ts`, `placement.ts`, `orchestrator.ts`, `reconcile.ts`, `proof.ts`) и `apps/hub/src/commissioning/ha-flow/cluster-sync.ts` (`HaClusterIntegrationSync`).

### 2.2. Расширение модели узлов и политик размещения (Execution Placement)

Необходимо расширить `HubCapacityMetrics` (`packages/core/src/cluster/types.ts:35`) до **`ExecutionNodeDescriptor`**:

```ts
type ExecutionTargetKind = 'hub' | 'nano' | 'desktop' | 'mobile' | 'cloud' | 'device-native';
type RuntimeCapability =
  | 'native-matter'
  | 'native-hap'
  | 'native-mqtt'
  | 'native-esphome'
  | 'declarative-v1'
  | 'wamr-wasm'
  | 'quickjs-ng'
  | 'hermes-static'
  | 'node-kitsune'
  | 'python-ha'
  | 'docker';
// + поля: lanSegmentId, internetReachable, continuous24x7, batteryPowered, maxTlsSockets, freeRamBytes, privacyTier
```

**Детерминированный алгоритм выбора исполнителя (`PlacementScorer`):**

1. **Жёсткие фильтры (Hard Constraints):**
   - `lanRequired && !node.lanSegmentId` → исключить Cloud.
   - `bleRequired` → только узел в радиусе BLE или с активным ESPHome/RadioAgent BLE-прокси.
   - `continuous24x7` (push-подписки, polling для автоматизаций) → исключить `mobile` (если есть Nano/Hub/Cloud).
   - `requiredRuntime` (напр. `python-ha`, `docker`, `ffmpeg`) → только `hub` (или `cloud` для cloud-only).
   - `privacyPolicy === 'local-only'` → исключить `cloud` (принцип локального приоритета Haus!).
   - Ресурсный бюджет (`minRamKb`, `tlsSockets`, `cpuClass`).
2. **Приоритетная матрица скоринга (при прочих равных):**
   - Локальные протоколы: **Hub (если есть) ≈ Nano (если нет Hub или как выделенный LAN-воркер) > Desktop > Mobile (foreground fallback)**.
   - Облачные API без локального управления: **Hub (если есть, для приватности и 0 облачных расходов) > Haus Cloud (если только Nano/Mobile) > Mobile (foreground)**.
   - Автоматизации: **Device-native (если правило целиком внутри 1 устройства/моста и это безопасно) → Nano/Hub (24/7) → Cloud (только для cloud-триггеров)**.

### 2.3. Исключение дублей, конфликтов и бесшовная миграция Nano → Hub

- **Инвариант одного писателя (Single-Writer Lease + Fencing Epoch):** каждая установленная интеграция (`integration:<entryId>`) имеет **ровно одного** активного владельца с `(ownerNodeId, generation, epoch, leaseExpiresAt)`. При потере связи (partition) второй узел **НЕ** запускает дублирующий поллер/подписку без криптографически подписанного `SignedFencingProof` или истечения согласованного lease с явной пометкой `stale/partitioned`.
- **Бесшовная миграция «Купил Hub после Nano» (или «Купил Nano после Mobile Standalone»):**
  1. Новый узел (Hub) вступает в существующий `homeId` через аутентифицированный pairing (`@haus/core/pairing`).
  2. **Идентичности (`HausId`, `address`, комнаты, сцены, правила)** и **реестр устройств** синхронизируются с Nano/Mobile через существующий механизм snapshot-репликации (`apps/hub/src/cluster/sync/snapshot.ts` — адаптированный в компактный JSON/CBOR-экспорт для Nano/Mobile).
  3. **Миграция интеграций по протоколам:**
     - _Matter:_ автоматический Multi-Admin handoff (`OpenCommissioningWindow` → Hub входит в fabric → верификация → удаление временного fabric или перевод Nano в standby). **Передобавлять устройства вручную не нужно!**
     - _HomeKit (HAP):_ если Nano/Mobile — admin-контроллер, он вызывает `Add Pairing` для публичного ключа Hub → Hub верифицирует Pair-Verify → Nano переходит в standby или удаляет свой слот. **Передобавлять вручную не нужно** (кроме редких аксессуаров с 1 слотом).
     - _IP/LAN/Cloud интеграции (Hue, Shelly, ESPHome, Tuya, Govee, Kasa/Tapo):_ секреты передаются из зашифрованного хранилища по E2EE-каналу (X25519 + AES-256-GCM), Hub поднимает интеграцию, Nano/Mobile получает `revoke/fence` и гасит свою сессию — нулевой простой и ноль повторного ввода паролей!
     - _Nano после покупки Hub не превращается в «кирпич»:_ Nano автоматически переводится в роль **BLE Proxy / Thread Border Router / резервного локального контроллера автоматизаций** для той комнаты, где он установлен!

---

## 3. Haus Cloud как опциональный Execution Target (раздел 13)

### 3.1. Главная проблема: тысячи пользователей × сотни интеграций

Запускать по отдельному контейнеру/процессу Node.js или Python на каждого пользователя (как у индивидуального Hub) **экономически разорительно**: 10 000 пользователей × 150 МБ RAM = **1.5 ТБ RAM** (~$6 000–$12 000/мес только на вычисления), что сделает сервис убыточным без дорогой подписки.

**Решение — разделение на Shared Stateless/Multi-Tenant Protocol Pools и Isolated Tenant State:**

| Что разделяется между тысячами пользователей (Shared & Immutable)                                                                                                                        | Что строго изолировано на уровне тенанта (Per-Tenant Isolated)                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Исполняемый код и скомпилированные артефакты интеграций (Declarative specs, `.wasm`, проверенные JS/Python worker-образы).                                                            | 1. **Credentials / OAuth tokens:** хранятся в KMS/Envelope-шифрованном Vault (отдельный DEK на пользователя), расшифровываются в памяти только на время запроса/сессии, **никогда не логируются**.    |
| 2. Runtime-процессы и immutable-зависимости (пул Rust/Go/Node/Python воркеров по протокольному семейству, напр. `pool-sensibo`, `pool-tuya-cloud`, `pool-smartthings`, `pool-lg-thinq`). | 2. **Состояние устройств и кэш:** ключи в Redis/Postgres строго с префиксом `home_id + tenant_id` (RLS в PostgreSQL).                                                                                 |
| 3. Общие HTTP/2 connection pools и обработчики входящих webhook (маршрутизация по подписанному opaque webhook-токену → `tenant_id`).                                                     | 3. **Квоты, Rate Limits и изоляция сбоев:** per-tenant token bucket (запросов/мин, макс. число подписок), circuit breaker при падении аккаунта одного пользователя.                                   |
| 4. Для стороннего кода, которому нельзя доверять общий процесс: **WAMR / V8 Isolate / Firecracker microVM / gVisor** пул с per-invocation песочницей.                                    | 4. **E2EE-туннель к Nano/Hub:** обратное WebSocket / WireGuard / QUIC соединение инициируется _изнутри_ Nano/Hub наружу (без проброса портов на роутере!), с взаимной аутентификацией mTLS / Ed25519. |

### 3.2. Маршрутизация Cloud ↔ LAN и экономика обслуживания

- **Для чисто облачных интеграций** (Tuya Cloud, Sensibo, LG ThinQ, SmartThings, Netatmo, OpenWeatherMap): облачный shared-пул общается с API вендора и пушит диффы состояния на Nano/Mobile по постоянному сжатому WebSocket/MQTT-over-TLS соединению (1 сокет на дом ≈ ~20–40 КБ RAM на Cloud Gateway).
- **Для гибридных/сложных интеграций, которым нужен LAN-доступ с Nano:** Nano выступает **ограниченным L4/L7 реле** только для явно разрешённых манифестом интеграции локальных IP/портов (deny-by-default ACL — Cloud не получает «открытый VPN во всю домашнюю сеть»!). Но в приоритете всегда локальное исполнение таких протоколов на самом Nano.
- **Ориентировочная юнит-экономика (оценка для shared-пулов + E2EE gateway):**
  - _Удалённый доступ (Relay/Tunnel + Push-уведомления) для Nano/Hub:_ ~0.05–0.15 USD / дом / мес (1 лёгкое WS-соединение + низкий трафик метаданных, без ретрансляции видеопотоков камер!).
  - _Shared Cloud Integrations (3–10 cloud-интеграций на дом в shared-пулах + Postgres/Redis + очереди NATS/Kafka):_ **~$0.20–0.60 USD / активный дом / мес** при масштабе ≥10k домов.
  - _Выделенный per-user Python/Docker sandbox (если бы мы запускали «Hub в облаке»):_ $3–8 USD / дом / мес — **непригодно** для бесплатного/дешёвого тарифа; допустимо лишь как отдельный платный Pro-тариф.
- **Модерация и безопасность Cloud-каталога:** произвольный сторонний код пользователей в Haus Cloud **запрещён**. Допускаются только подписанные, прошедшие ревью и автоматический скан интеграции (`Verified` / `Community-Audited`), с рейтингом стабильности, телеметрией ошибок и kill-switch для мгновенного отключения скомпрометированной версии.

---

## 4. Единый каталог интеграций (раздел 14)

### 4.1. Фактическая фрагментация в текущем коде Haus

Сейчас в репозитории существует **4 несвязанных каталога** с пересекающимися, но несовместимыми моделями:

1. `packages/ha/src/catalog/types.ts` (`HaCatalogManifest`, `HaCatalogIndex`, `HaRuntimeCoverage`) — 1 303 HA-интеграции;
2. `packages/kitsune/src/catalog/metadata.ts` (`EcosystemPluginRecord`, `BUILTIN_ECOSYSTEM_SEEDS`) — Homebridge и Scrypted npm-пакеты;
3. `packages/kitsune/src/hacs/default-catalog.ts` & `update-types.ts` (`HacsDefaultCatalogItem`, `KNOWN_HACS_REPOS`) — HACS-репозитории;
4. `packages/apps/src/manifest.ts` & `catalog.ts` (`AppManifest`, `AppCatalogEntry`) — Docker-приложения и мосты.

### 4.2. Предлагаемая единая схема `HausIntegrationArtifactManifest v1`

Объединяет все 4 источника в единый каталог (хранится в `@haus/core/catalog` или новом `@haus/catalog`), где **конечный пользователь видит одно устройство/бренд**, а Haus автоматически подбирает оптимальный артефакт под доступное железо дома:

- **Идентификация и происхождение:** `integrationId`, `brand`, `ecosystem` (`haus-native | ha | hacs | homebridge | scrypted | app`), `sourceRepo`, `upstreamVersion`, `spdxLicense`, `thirdPartyNoticesHash`, `attestation` (Ed25519 подпись каталога + SHA-256 всех артефактов + SLSA/CI provenance).
- **Устройства и возможности:** `supportedModels[]`, `deviceCategories[]`, `capabilities[]`, `discoveryMatchers` (mDNS/SSDP/BLE/DHCP/MQTT/USB/QR), `onboardingFlows`.
- **Матрица таргетов (`targets[]`):** для каждого таргета (`hub`, `nano-esp32s3`, `nano-linux`, `mobile-ios`, `mobile-android`, `desktop`, `cloud`) указывается:
  - `executionTier` (`native | declarative | wasm | quickjs | hermes-static | node | python-ha | docker`),
  - `deliveryChannel` (`bundled-in-app` для Mobile App Store, `declarative-ota` для JSON-профилей, `firmware-bundled` / `signed-module-ota` для Nano, `runtime-install` для Hub),
  - `minRuntimeVersion`, `resourceProfile` (`flashKb`, `ramKb`, `psramKb`, `tlsSockets`),
  - `networkDependency` (`fully-local | hybrid | cloud-dependent`),
  - `permissions` (разрешённые порты, multicast-группы, BLE Service UUID, внешние HTTPS-домены, секреты).
- **Качество и безопасность:** `securityReviewStatus` (`verified | audited | community-unreviewed | blocked`), `compatibilityStatus` (`verified-hw | verified-fixture | experimental | hub-only`), `testStatus`, `updateChannel` (`stable | beta | canary`), `rollbackPolicy` (авто-откат при 3 падениях за 5 мин или потере health-check — переиспользует паттерн `packages/kitsune/src/hacs/update-rollback.ts`!).

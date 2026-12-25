#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
nano=$root/firmware/nano
cache=$root/.cache/nano
export ESP_IDF_VERSION=5.5
export IDF_PATH="$cache/idf" IDF_TOOLS_PATH="$cache/tools"
export IDF_PYTHON_ENV_PATH="$IDF_TOOLS_PATH/python_env/idf5.5_py3.12_env"
export PATH="$IDF_PYTHON_ENV_PATH/bin:$IDF_PATH/tools:$PATH"
for dir in "$IDF_TOOLS_PATH"/tools/*/*/*/bin; do export PATH="$dir:$PATH"; done
export ESP_ROM_ELF_DIR="$IDF_TOOLS_PATH/tools/esp-rom-elfs/20241011"
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  source_date_epoch="$(git -c safe.directory="$root" -C "$root" log -1 --format=%ct)"
else
  source_date_epoch="$SOURCE_DATE_EPOCH"
fi
if [[ ! "$source_date_epoch" =~ ^[0-9]+$ ]] || [ "$source_date_epoch" -gt 253402300799 ]; then
  echo "REPRODUCIBILITY FAILURE: invalid SOURCE_DATE_EPOCH='${source_date_epoch}' (expected integer 0..253402300799)" >&2
  exit 1
fi
export SOURCE_DATE_EPOCH="$source_date_epoch"
role=$1
chip=$2
case "$role-$chip" in
  main-esp32|recovery-esp32|main-esp32p4|main-c6-esp32p4|main-esp32s3|recovery-esp32p4|recovery-esp32s3|net-esp32c5|net-esp32c6|rcp-esp32h2) ;;
  *) echo "unsupported Nano/Mini role/chip" >&2; exit 1 ;;
esac
variant=$role
role=${role%-c6}
image=nano-$role
region=${HAUS_REGION:-}
matter=${HAUS_ENABLE_MATTER:-0}
diag_profile=${HAUS_DIAG_PROFILE:-dev}
trust=${HAUS_TRUST_PROFILE-dev}
trust_suffix=""
case "$trust" in
  dev) ;;
  protected)
    [[ "$role" = main && ( "$chip" = esp32 || "$chip" = esp32s3 ) && "$matter" = 1 && -z "$region" ]] ||
      { echo 'Protected profile requires full Nano Matter main' >&2; exit 1; }
    trust_suffix="-protected"
    diag_profile=prod
    ;;
  *) echo "Unknown trust profile" >&2; exit 1 ;;
esac
matter_suffix=""
if [ "$matter" = 1 ]; then matter_suffix="-matter"; fi
diag_suffix=""
if [ "$diag_profile" = prod ]; then
  diag_suffix="-prod-diag"
elif [ "$diag_profile" != dev ]; then
  echo "unknown HAUS_DIAG_PROFILE: $diag_profile (expected dev or prod)" >&2
  exit 1
fi
out=$cache/nano-$variant-$chip${region:+-$region}${matter_suffix}${diag_suffix}${trust_suffix}
src=$nano/targets/$image
mkdir -p "$out/main"
cd "$out"
cp "$nano/targets/CMakeLists.txt" "$nano/targets/sodium.cmake" "$nano/targets/align.cmake" .
node "$root/packages/native/tools/health.ts" --check
cp "$src/main.c" main/
for extra_src in "$src"/*.h "$src"/*.hpp "$src"/*.cpp; do [ -f "$extra_src" ] && cp "$extra_src" main/; done
if [ "$role" = main ] || [ "$role" = net ]; then
  # Native core headers. main builds every C ABI unit (main/CMakeLists.txt globs native/); the
  # network coprocessor builds only the health frames it answers.
  mkdir -p main/haus main/native
  cp "$root"/packages/native/generated/haus/*.h "$root"/packages/native/include/haus/*.h \
     "$root"/packages/native/include/haus/*.hpp main/haus/
  # Header subdirectories (crypto, bus, ...); host profiles stay on hosts.
  for dir in "$root"/packages/native/include/haus/*/; do
    case "$(basename "$dir")" in host) ;; *) cp -R "${dir%/}" main/haus/ ;; esac
  done
  cp "$nano/components/diagnostics.h" main/
fi
if [ "$role" = net ]; then
  cp "$root/packages/native/src/health/health.cpp" main/native/
fi
if [ "$role" = main ]; then
  mkdir -p main/net main/kitsune
  cp "$nano/generated/drivers.h" main/
  # Platform adapters for ESP-IDF: POSIX sockets and entropy, mbedTLS, libsodium's curves, PQCA ML-KEM/ML-DSA.
  cp "$root"/packages/native/src/*/*.cpp "$root"/packages/native/src/pq/*.c "$root"/packages/native/platform/posix/*.cpp \
     "$root"/packages/native/platform/mbedtls/*.cpp "$root"/packages/native/platform/sodium/*.cpp main/native/
  rm -rf main/pqca && cp -R "$root/packages/native/vendor/pqca" main/pqca
  cp "$nano/components/sha256.h" "$nano/components/clock.h" "$nano/components/storage.h" \
     "$nano/components/partition.h" "$nano/components/metrics.h" "$nano/components/capabilities.h" \
     "$nano/components/pool.h" "$nano/components/hbus.h" "$nano/components/protocols.h" \
     "$nano/components/admission.h" \
     "$nano/components/scheduler.h" "$nano/components/state_sync.h" \
     "$nano/components/automation.h" main/
  cp "$nano/components/net/policy.h" "$nano/components/net/mdns.h" "$nano/components/net/http.h" \
     "$nano/components/net/mqtt.h" \
     "$nano/components/net/hap_crypto.h" "$nano/components/net/hap.h" \
     "$nano/components/net/matter.h" \
     "$nano/components/net/matter.c" "$nano/components/net/govee.h" \
     "$nano/components/net/tuya_lan.h" \
     "$nano/components/net/lan_drivers.h" "$nano/components/net/wifi_recovery.h" main/net/
  cp "$nano/components/kitsune/driver.h" main/kitsune/
fi
if [ "$trust" = protected ]; then
  cp "$nano/profiles/sdkconfig.protected" sdkconfig.defaults
  if [ "$chip" = esp32 ]; then echo 'CONFIG_ESP32_REV_MIN_3=y' >>sdkconfig.defaults; fi
else
  cp "$nano/profiles/sdkconfig.dev" sdkconfig.defaults
fi
if [ "$diag_profile" = prod ]; then
  cat "$nano/profiles/sdkconfig.prod-diag" >> sdkconfig.defaults
fi
for extra in "$src/sdkconfig.defaults" "$src/sdkconfig.defaults.$chip"; do
  if [ -f "$extra" ]; then cat "$extra" >> sdkconfig.defaults; fi
done
if [ "$variant" = main-c6 ]; then
  sed 's/TARGET_ESP32C5/TARGET_ESP32C6/g' sdkconfig.defaults > c6.defaults
  mv c6.defaults sdkconfig.defaults
fi
case "$chip" in
  esp32) mb=4; layout=$chip ;;
  esp32s3) mb=16; layout=$chip ;;
  esp32p4) mb=32; layout=$chip ;;
  *) mb=4; layout=radio ;;
esac
cp "$nano/partitions/$layout.csv" partitions.csv
if [ "$trust" = protected ]; then
  sed '/^nvs_keys,/s/$/,encrypted/' "$nano/partitions/$layout.csv" > partitions.csv
fi
printf 'CONFIG_ESPTOOLPY_FLASHSIZE_%sMB=y\n' "$mb" >> sdkconfig.defaults
drv_defs=""
case "${region:-none}" in
  baseline) drv_defs="" ;;
  none|all) drv_defs="HAUS_DRV_ALL" ;;
  na)     drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_GOVEE HAUS_DRV_WIZ HAUS_DRV_LIFX" ;;
  dach)   drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_SONOFF HAUS_DRV_WIZ HAUS_DRV_GOVEE" ;;
  weu)    drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_SONOFF HAUS_DRV_HOMEWIZARD HAUS_DRV_BROADLINK" ;;
  eeu)    drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_SONOFF HAUS_DRV_TPLINK HAUS_DRV_XIAOMI HAUS_DRV_BLEBOX" ;;
  uk)     drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_WIZ HAUS_DRV_SONOFF HAUS_DRV_GOVEE" ;;
  nordic) drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_SONOFF HAUS_DRV_WIZ HAUS_DRV_HOMEWIZARD" ;;
  jp)     drv_defs="HAUS_DRV_ECHONET HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_BROADLINK HAUS_DRV_YEELIGHT" ;;
  cn)     drv_defs="HAUS_DRV_XIAOMI HAUS_DRV_TUYA_LAN HAUS_DRV_SONOFF HAUS_DRV_YEELIGHT HAUS_DRV_BROADLINK" ;;
  kr)     drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_XIAOMI HAUS_DRV_SONOFF HAUS_DRV_YEELIGHT" ;;
  sea)    drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_XIAOMI HAUS_DRV_SONOFF HAUS_DRV_BROADLINK" ;;
  anz)    drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_LIFX HAUS_DRV_SONOFF HAUS_DRV_GOVEE" ;;
  gcc)    drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_TPLINK HAUS_DRV_BROADLINK HAUS_DRV_XIAOMI HAUS_DRV_SONOFF" ;;
  latam)  drv_defs="HAUS_DRV_TUYA_LAN HAUS_DRV_SONOFF HAUS_DRV_TPLINK HAUS_DRV_BROADLINK HAUS_DRV_XIAOMI" ;;
  diy)    drv_defs="HAUS_DRV_WIZ HAUS_DRV_YEELIGHT HAUS_DRV_LIFX HAUS_DRV_SONOFF HAUS_DRV_HOMEWIZARD HAUS_DRV_BLEBOX HAUS_DRV_ECHONET" ;;
  *) echo "unknown HAUS_REGION: $region" >&2; exit 1 ;;
esac
if [ "$role" = main ]; then
  cat >> sdkconfig.defaults <<'EOF'
CONFIG_MBEDTLS_CHACHA20_C=y
CONFIG_MBEDTLS_POLY1305_C=y
CONFIG_MBEDTLS_CHACHAPOLY_C=y
CONFIG_MBEDTLS_HKDF_C=y
CONFIG_MBEDTLS_DYNAMIC_BUFFER=y
CONFIG_MBEDTLS_ECP_DP_SECP256R1_ENABLED=y
CONFIG_MBEDTLS_ECP_DP_CURVE25519_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP192R1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP224R1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP384R1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP521R1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP192K1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP224K1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_SECP256K1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_BP256R1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_BP384R1_ENABLED=n
CONFIG_MBEDTLS_ECP_DP_BP512R1_ENABLED=n
CONFIG_MBEDTLS_ECDSA_C=y
CONFIG_MBEDTLS_GCM_SUPPORT_NON_AES_CIPHER=n
CONFIG_MBEDTLS_KEY_EXCHANGE_RSA=n
CONFIG_MBEDTLS_KEY_EXCHANGE_ECDH_RSA=n
CONFIG_MBEDTLS_KEY_EXCHANGE_ECDH_ECDSA=n
CONFIG_MBEDTLS_PKCS7_C=n
CONFIG_MBEDTLS_SSL_RENEGOTIATION=n
CONFIG_MBEDTLS_CLIENT_SSL_SESSION_TICKETS=n
CONFIG_MBEDTLS_SERVER_SSL_SESSION_TICKETS=n
CONFIG_MBEDTLS_FS_IO=n
CONFIG_VFS_SUPPORT_TERMIOS=n
CONFIG_MBEDTLS_TLS_SERVER_AND_CLIENT=y
CONFIG_MBEDTLS_CERTIFICATE_BUNDLE_DEFAULT_FULL=n
CONFIG_MBEDTLS_CERTIFICATE_BUNDLE_DEFAULT_CMN=y
CONFIG_MBEDTLS_ECP_NIST_OPTIM=y
CONFIG_MBEDTLS_PK_PARSE_EC_EXTENDED=n
CONFIG_MBEDTLS_PK_PARSE_EC_COMPRESSED=n
CONFIG_MBEDTLS_PEM_WRITE_C=n
CONFIG_MBEDTLS_X509_CSR_PARSE_C=n
CONFIG_MBEDTLS_CAMELLIA_C=n
CONFIG_ESP_WIFI_NVS_ENABLED=n
CONFIG_ESP_WIFI_STA_DISCONNECTED_PM_ENABLE=n
CONFIG_ESP_WIFI_ENTERPRISE_SUPPORT=n
CONFIG_ESP_WIFI_ENABLE_WPA3_OWE_STA=n
CONFIG_ESP_WIFI_ENABLE_SAE_PK=n
CONFIG_ESP_WIFI_GMAC_SUPPORT=n
CONFIG_LWIP_DHCPS_STATIC_ENTRIES=n
CONFIG_ESP_HTTPS_SERVER_ENABLE=y
CONFIG_ESP_PROTOCOMM_SUPPORT_SECURITY_VERSION_2=y
CONFIG_ESP_PROTOCOMM_SUPPORT_SECURITY_VERSION_1=n
CONFIG_ESP_PROTOCOMM_SUPPORT_SECURITY_VERSION_0=n
CONFIG_HTTPD_WS_SUPPORT=y
CONFIG_HTTPD_WS_PRE_HANDSHAKE_CB_SUPPORT=y
CONFIG_HTTPD_MAX_REQ_HDR_LEN=1024
EOF
  cat > main/CMakeLists.txt <<'EOF'
if(EXISTS "${CMAKE_CURRENT_LIST_DIR}/near.lf")
  set(haus_fragments LDFRAGMENTS near.lf)
endif()
file(GLOB haus_native "${CMAKE_CURRENT_LIST_DIR}/native/*.cpp" "${CMAKE_CURRENT_LIST_DIR}/native/*.c")
idf_component_register(SRCS "main.c" "matter.cpp" ${haus_native} INCLUDE_DIRS "." "net" "kitsune" "pqca" ${haus_fragments})
target_compile_options(${COMPONENT_LIB} PRIVATE -fno-unwind-tables -fno-asynchronous-unwind-tables -fno-inline-small-functions $<$<COMPILE_LANGUAGE:CXX>:-fno-rtti>)
EOF
  if [ "$matter" != 1 ]; then
    # One log handler writes level, time and tag, which the strings and calls then leave out.
    echo 'CONFIG_LOG_VERSION_2=y' >> sdkconfig.defaults
    # As on ESP32: no revocation lists or ALPN are configured anywhere, and the peer's certificate
    # is not needed once its chain is checked, so the heap does not keep a copy per connection.
    cat >> sdkconfig.defaults <<'EOF'
CONFIG_MBEDTLS_X509_CRL_PARSE_C=n
CONFIG_MBEDTLS_SSL_ALPN=n
CONFIG_MBEDTLS_SSL_KEEP_PEER_CERTIFICATE=n
EOF
    # The Matter SDK may format floats and use any part of mbedTLS, so its images keep both whole.
    cp "$nano/profiles/mbedtls.h" main/
    cp "$nano/targets/near/near.h" "$nano/targets/near/near.S" "$nano/targets/near/near.lf" main/
    cp "$nano/targets/near/near.cmake" .
    cat >> main/CMakeLists.txt <<'EOF'
target_sources(${COMPONENT_LIB} PRIVATE "libc.cpp" "near.S")
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u _printf_float" "-u _scanf_float")
EOF
    if [ "$chip" = esp32p4 ]; then
      # Target wake times are only negotiated on request, and nothing here asks for them.
      echo 'CONFIG_ESP_HOSTED_HOST_FEAT_WIFI_EXT_ITWT=n' >> sdkconfig.defaults
      cp "$nano/targets/hosted.cmake" .
    fi
  fi
  if [ "$trust" = protected ]; then
    echo 'target_compile_definitions(${COMPONENT_LIB} PRIVATE HAUS_PROD_BUILD=1)' >> main/CMakeLists.txt
  fi
  if [ "$matter" = 1 ]; then
    cat >> sdkconfig.defaults <<'EOF'
CONFIG_ESP_MATTER_ENABLE_MATTER_SERVER=n
CONFIG_ESP_MATTER_CONTROLLER_ENABLE=y
CONFIG_ESP_MATTER_COMMISSIONER_ENABLE=y
CONFIG_ENABLE_CHIP_CONTROLLER_BUILD=y
CONFIG_ENABLE_CHIP_SHELL=n
CONFIG_WIFI_NETWORK_COMMISSIONING_DRIVER=n
CONFIG_ENABLE_CHIPOBLE=n
CONFIG_ENABLE_PERSIST_SUBSCRIPTIONS=n
CONFIG_CHIP_ENABLE_PAIRING_AUTOSTART=n
CONFIG_ENABLE_WIFI_TELEMETRY=n
CONFIG_CHIP_ENABLE_GROUPCAST=n
CONFIG_ENABLE_TEST_SETUP_PARAMS=n
CONFIG_TEST_EVENT_TRIGGER_ENABLED=n
CONFIG_CHIP_CONFIG_IM_PRETTY_PRINT=n
CONFIG_EVENT_LOGGING_DEBUG_BUFFER_SIZE=0
CONFIG_EVENT_LOGGING_INFO_BUFFER_SIZE=0
CONFIG_CHIP_SYSTEM_CONFIG_POOL_USE_HEAP=y
CONFIG_MDNS_ENABLE_CONSOLE_CLI=n
CONFIG_LWIP_IPV6=y
CONFIG_LWIP_IPV6_AUTOCONFIG=y
CONFIG_LWIP_IPV6_NUM_ADDRESSES=6
CONFIG_LWIP_HOOK_IP6_ROUTE_DEFAULT=y
CONFIG_LWIP_HOOK_ND6_GET_GW_DEFAULT=y
CONFIG_NUM_UDP_ENDPOINTS=16
CONFIG_ESP_MAIN_TASK_STACK_SIZE=8192
CONFIG_CHIP_TASK_STACK_SIZE=10240
EOF
    if [ "$chip" = esp32 ] || [ "$chip" = esp32s3 ]; then
      # Wi-Fi-only Nano targets carry no local Thread radio or Ethernet MAC; keep IPv6 + ND6
      # route hooks enabled so Matter-over-Thread devices remain reachable via external TBRs.
      cat >> sdkconfig.defaults <<'EOF'
CONFIG_ESP_MATTER_ENABLE_OPENTHREAD=n
CONFIG_OPENTHREAD_ENABLED=n
CONFIG_ENABLE_MATTER_OVER_THREAD=n
CONFIG_MDNS_PREDEF_NETIF_ETH=n
EOF
    fi
    if [ "$chip" = esp32 ]; then
      cat >> sdkconfig.defaults <<'EOF'
CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM=4
CONFIG_ESP_WIFI_DYNAMIC_RX_BUFFER_NUM=12
CONFIG_ESP_WIFI_DYNAMIC_TX_BUFFER_NUM=12
CONFIG_ESP_WIFI_AMPDU_TX_ENABLED=n
CONFIG_ESP_WIFI_AMPDU_RX_ENABLED=n
CONFIG_ESP_WIFI_IRAM_OPT=n
CONFIG_ESP_WIFI_RX_IRAM_OPT=n
CONFIG_ESP_WIFI_SOFTAP_SAE_SUPPORT=n
CONFIG_LWIP_MAX_SOCKETS=12
CONFIG_LWIP_TCP_RECVMBOX_SIZE=6
CONFIG_LWIP_UDP_RECVMBOX_SIZE=6
CONFIG_ESP_SYSTEM_EVENT_TASK_STACK_SIZE=2560
CONFIG_LWIP_TCPIP_TASK_STACK_SIZE=2560
EOF
    else
      cat >> sdkconfig.defaults <<'EOF'
CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC=y
CONFIG_ESP_MATTER_MEM_ALLOC_MODE_EXTERNAL=y
EOF
    fi
    printf 'target_compile_definitions(${COMPONENT_LIB} PRIVATE HAUS_ENABLE_MATTER=1 CHIP_HAVE_CONFIG_H)\n' >> main/CMakeLists.txt
  fi
  if [ -n "$drv_defs" ]; then
    printf 'target_compile_definitions(${COMPONENT_LIB} PRIVATE %s)\n' "$drv_defs" >> main/CMakeLists.txt
  fi
elif [ "$role" = net ]; then
  cat > main/CMakeLists.txt <<'EOF'
idf_component_register(SRCS "main.c" "native/health.cpp" INCLUDE_DIRS ".")
target_link_options(${COMPONENT_LIB} INTERFACE
  "-Wl,--wrap=req_ota_begin_handler"
  "-Wl,--wrap=req_ota_write_handler"
  "-Wl,--wrap=req_ota_end_handler"
  "-Wl,--wrap=req_ota_activate_handler")
EOF
else
  printf 'idf_component_register(SRCS "main.c" INCLUDE_DIRS ".")\n' > main/CMakeLists.txt
fi
if [[ "$role" == net || "$role" == main ]]; then
  printf 'dependencies:\n' > main/idf_component.yml
  if [[ "$role" == net || "$role-$chip" == main-esp32p4 ]]; then
    printf '  espressif/esp_hosted:\n    override_path: "../../espressif__esp_hosted"\n' >> main/idf_component.yml
  fi
  if [ "$role-$chip" = main-esp32p4 ]; then
    printf '  espressif/esp_wifi_remote: ">=1.3.1"\n' >> main/idf_component.yml
  fi
  # X25519 and Ed25519 for HomeKit pairing (platform/sodium); the lock pins its hash.
  if [ "$role" = main ]; then
    printf '  espressif/libsodium: "==1.0.22~1"\n' >> main/idf_component.yml
    if [ "${HAUS_ENABLE_MATTER:-0}" = 1 ]; then
      printf '  espressif/esp_matter: "==1.6.1"\n' >> main/idf_component.yml
    fi
  fi
fi
lock="$nano/targets/$role-$chip${matter_suffix}.lock"
if [ -f "$lock" ] && [ "${HAUS_UPDATE_LOCK:-0}" != 1 ]; then
  python -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).read_text().replace("@CACHE@",sys.argv[2]),end="")' "$lock" "$cache" > dependencies.lock
  cp dependencies.lock expected.lock
fi
# Regenerate only the scratch project's derived configuration.
rm -f "$out/sdkconfig"
prefix=riscv32-esp-elf
if [ "$chip" = esp32 ]; then prefix=xtensa-esp32-elf; fi
if [ "$chip" = esp32s3 ]; then prefix=xtensa-esp32s3-elf; fi
cmake -DCMAKE_OBJDUMP="$(command -v "$prefix-objdump")" -DCMAKE_AR="$(command -v "$prefix-ar")" -DCMAKE_RANLIB="$(command -v "$prefix-ranlib")" -S . -B build -G Ninja -DHAUS_IMAGE="$image" -DIDF_TARGET="$chip" -DPYTHON="$IDF_PYTHON_ENV_PATH/bin/python"
if [ "${HAUS_UPDATE_LOCK:-0}" = 1 ]; then
  python -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).read_text().replace(sys.argv[2],"@CACHE@"),end="")' dependencies.lock "$cache" > "$lock"
elif [ -f "$lock" ]; then
  diff -u expected.lock dependencies.lock
fi
if [ "$matter" = 1 ]; then
  # Work around upstream espressif/esp_matter@1.6.1 namespace ambiguity on PeerAddress when BLE is disabled.
  pair_cpp="managed_components/espressif__esp_matter/components/esp_matter_controller/commands/esp_matter_controller_pairing_command.cpp"
  if [ -f "$pair_cpp" ]; then
    python -c 'from pathlib import Path; p=Path("'"$pair_cpp"'"); s=p.read_text(); n=s.replace("    PeerAddress peerAddress = PeerAddress::UDP", "    chip::Transport::PeerAddress peerAddress = chip::Transport::PeerAddress::UDP"); p.write_text(n) if n!=s else None'
  fi
  chip_cfg="managed_components/espressif__esp_matter/connectedhomeip/connectedhomeip/src/lib/core/CHIPConfig.h"
  if [ -f "$chip_cfg" ]; then
    python -c '
from pathlib import Path
import re
p = Path("'"$chip_cfg"'")
s = p.read_text()
n = re.sub(r"(#define CHIP_CONFIG_CONTROLLER_MAX_ACTIVE_DEVICES )\d+", r"\g<1>8", s, count=1)
n = re.sub(r"(#define CHIP_CONFIG_CONTROLLER_MAX_ACTIVE_CASE_CLIENTS )\d+", r"\g<1>4", n, count=1)
if n != s:
    p.write_text(n)
'
  fi
fi
if [ "$trust" = protected ]; then
  python "$nano/tools/protected.py" configure "$chip"
fi
cmake --build build --parallel 3
if [ "$role" = main ] && [ "$matter" = 1 ]; then
  "$prefix-nm" build/"$image.elf" > build/"$image.syms"
  if ! grep -q 'matter_controller_client' build/"$image.syms"; then
    echo "BUILD FAILURE: HAUS_ENABLE_MATTER=1 produced ELF with zero real esp_matter controller symbols" >&2
    exit 1
  fi
fi
if [ "$role" = main ]; then
  node "$root/firmware/nano/tools/timing.ts" "build/$image.elf" "$(command -v "$prefix-objdump")"
  if [ "$matter" != 1 ]; then
    node "$root/firmware/nano/tools/floats.ts" "build/$image.elf"
    node "$root/firmware/nano/tools/near.ts" "build/$image.elf" "$(command -v "$prefix-objdump")"
  fi
fi
if [ "$role" = net ]; then
  "$prefix-nm" build/"$image.elf" > build/"$image.syms"
  if grep -Eq ' [Tt] (esp_ota_begin|esp_ota_write|esp_ota_end|esp_ota_set_boot_partition)$' build/"$image.syms"; then
    echo "SECURITY FAILURE: unauthenticated ESP-Hosted OTA flash symbols leaked into $image.elf" >&2
    exit 1
  fi
  for w in __wrap_req_ota_begin_handler __wrap_req_ota_write_handler __wrap_req_ota_end_handler __wrap_req_ota_activate_handler; do
    grep -q " T ${w}$" build/"$image.syms"
  done
fi
if [ "$chip" = esp32 ] || [ "$chip" = esp32s3 ]; then
  # Phase 76 §25: Haus Nano strictly excludes Bluetooth Classic and BLE runtimes.
  if grep -Eq '^CONFIG_BT_ENABLED=y' sdkconfig; then
    echo "POLICY FAILURE: Bluetooth enabled in Nano target $role-$chip" >&2
    exit 1
  fi
  "$prefix-nm" build/"$image.elf" > build/"$image.syms"
  if grep -Eq ' [Tt] (esp_bt_controller_init|esp_bluedroid_init|nimble_port_init|ble_hs_init|btdm_controller_enable)$' build/"$image.syms"; then
    echo "POLICY FAILURE: Bluetooth stack symbols linked into Nano target $role-$chip" >&2
    exit 1
  fi
fi
python -m esp_idf_size build/"$image.map" > size.txt
python "$IDF_PATH/components/partition_table/gen_esp32part.py" --offset 0x10000 --flash-size "${mb}MB" build/partition_table/partition-table.bin > partitions.checked.csv
grep -Fx "CONFIG_IDF_TARGET=\"$chip\"" sdkconfig
if [ "$trust" = protected ]; then
  python "$nano/tools/protected.py" verify "$chip"
  node "$root/firmware/nano/tools/signed-size.ts" --bin "build/$image.bin" --partitions partitions.checked.csv --evidence unsigned
elif grep -Eq 'CONFIG_(SECURE_BOOT|SECURE_FLASH_ENC_ENABLED|BOOTLOADER_APP_ANTI_ROLLBACK)=y' sdkconfig; then exit 1; fi
wc -c build/"$image.bin"

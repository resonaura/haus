#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Experimental ESP-Matter client-only Controller build & linker-map measurement harness (P75).
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../.." && pwd)
exp=$root/firmware/nano/experiments/matter
cache=$root/.cache/nano
export ESP_IDF_VERSION=5.5
export IDF_PATH="$cache/idf" IDF_TOOLS_PATH="$cache/tools"
export IDF_PYTHON_ENV_PATH="$IDF_TOOLS_PATH/python_env/idf5.5_py3.12_env"
export PATH="$IDF_PYTHON_ENV_PATH/bin:$IDF_PATH/tools:$PATH"
for dir in "$IDF_TOOLS_PATH"/tools/*/*/*/bin; do export PATH="$dir:$PATH"; done
export ESP_ROM_ELF_DIR="$IDF_TOOLS_PATH/tools/esp-rom-elfs/20241011"

profile=${1:?usage: build-matter-exp.sh esp32-0m-ctrlonly|esp32-0m-onnet|esp32-0m-onnet-heap|esp32-0m-onnet-tuned|esp32-0m-ble|esp32-0m-combined|esp32s3-0m-onnet|esp32s3-0m-combined|esp32s3-8m-combined|esp32s3-8m-ble}
comm=1
combined=0
heap_singleton=${HAUS_MATTER_HEAP_SINGLETON:-0}
active_devs=64
active_case=16
case "$profile" in
  esp32-0m-ctrlonly)    chip=esp32;   flash_mb=4;  psram=0; ble=0; comm=0; out_name="$profile" ;;
  esp32-0m-onnet)       chip=esp32;   flash_mb=4;  psram=0; ble=0; out_name="$profile" ;;
  esp32-0m-onnet-heap)  chip=esp32;   flash_mb=4;  psram=0; ble=0; heap_singleton=1; out_name="esp32-0m-onnet" ;;
  esp32-0m-onnet-tuned) chip=esp32;   flash_mb=4;  psram=0; ble=0; active_devs=8; active_case=4; out_name="esp32-0m-onnet" ;;
  esp32-0m-combined)    chip=esp32;   flash_mb=4;  psram=0; ble=0; active_devs=8; active_case=4; combined=1; out_name="esp32-0m-onnet" ;;
  esp32-0m-ble)         chip=esp32;   flash_mb=4;  psram=0; ble=1; out_name="$profile" ;;
  esp32s3-0m-onnet)     chip=esp32s3; flash_mb=16; psram=0; ble=0; out_name="$profile" ;;
  esp32s3-0m-combined)  chip=esp32s3; flash_mb=16; psram=0; ble=0; active_devs=8; active_case=4; combined=1; out_name="esp32s3-0m-onnet" ;;
  esp32s3-8m-combined)  chip=esp32s3; flash_mb=16; psram=8; ble=0; active_devs=8; active_case=4; combined=1; out_name="esp32s3-8m-ble" ;;
  esp32s3-8m-ble)       chip=esp32s3; flash_mb=16; psram=8; ble=1; out_name="$profile" ;;
  *) echo "unknown profile: $profile" >&2; exit 1 ;;
esac

out="$cache/experiments/matter-$out_name"
mkdir -p "$out/main"
cd "$out"
cat > CMakeLists.txt <<'EOF'
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(haus-matter-exp)
include(${CMAKE_CURRENT_LIST_DIR}/sodium.cmake)
EOF
cp "$root/firmware/nano/targets/sodium.cmake" .
if [ "$combined" = 1 ]; then
  nano=$root/firmware/nano
  mkdir -p main/net main/kitsune main/haus
  cp "$exp/combined_main.cpp" main/main.cpp
  cp "$nano/generated/drivers.h" main/
  mkdir -p main/native
  cp "$root"/packages/native/generated/haus/*.h "$root"/packages/native/include/haus/*.h \
     "$root"/packages/native/include/haus/*.hpp main/haus/
  # Header subdirectories (crypto, bus, ...); host profiles stay on hosts.
  for dir in "$root"/packages/native/include/haus/*/; do
    case "$(basename "$dir")" in host) ;; *) cp -R "${dir%/}" main/haus/ ;; esac
  done
  cp "$root"/packages/native/src/*/*.cpp "$root"/packages/native/src/pq/*.c \
     "$root"/packages/native/platform/posix/*.cpp "$root"/packages/native/platform/mbedtls/*.cpp \
     "$root"/packages/native/platform/sodium/*.cpp main/native/
  rm -rf main/pqca && cp -R "$root/packages/native/vendor/pqca" main/pqca
  cp "$nano/components/sha256.h" "$nano/components/clock.h" "$nano/components/storage.h" \
     "$nano/components/partition.h" "$nano/components/metrics.h" "$nano/components/capabilities.h" \
     "$nano/components/pool.h" "$nano/components/hbus.h" "$nano/components/protocols.h" \
     "$nano/components/admission.h" "$nano/components/scheduler.h" "$nano/components/state_sync.h" \
     "$nano/components/automation.h" main/
  cp "$nano/components/net/policy.h" "$nano/components/net/mdns.h" "$nano/components/net/http.h" \
     "$nano/components/net/mqtt.h" \
     "$nano/components/net/hap_crypto.h" "$nano/components/net/hap.h" \
     "$nano/components/net/govee.h" \
     "$nano/components/net/tuya_lan.h" \
     "$nano/components/net/lan_drivers.h" "$nano/components/net/wifi_recovery.h" main/net/
  cp "$nano/components/kitsune/driver.h" main/kitsune/
  cat > main/CMakeLists.txt <<'EOF'
file(GLOB haus_native "${CMAKE_CURRENT_LIST_DIR}/native/*.cpp" "${CMAKE_CURRENT_LIST_DIR}/native/*.c")
idf_component_register(
  SRCS "main.cpp" ${haus_native}
  INCLUDE_DIRS "." "net" "kitsune" "pqca"
)
target_compile_definitions(${COMPONENT_LIB} PRIVATE HAUS_DRV_ALL=1)
target_compile_options(${COMPONENT_LIB} PRIVATE "-DCHIP_HAVE_CONFIG_H")
EOF
else
  cp "$exp/main.cpp" main/main.cpp
  cat > main/CMakeLists.txt <<'EOF'
idf_component_register(SRCS "main.cpp" INCLUDE_DIRS ".")
target_compile_options(${COMPONENT_LIB} PRIVATE "-DCHIP_HAVE_CONFIG_H")
EOF
fi
cat > main/idf_component.yml <<'EOF'
dependencies:
  espressif/esp_matter: "==1.6.1"
EOF
if [ "$combined" = 1 ]; then
  # HomeKit pairing's curves (packages/native platform/sodium), as in the Nano main images.
  printf '  espressif/libsodium: "==1.0.22~1"\n' >> main/idf_component.yml
fi

if [ "$chip" = esp32 ]; then
  if [ "$combined" = 1 ]; then
    cp "$root/firmware/nano/partitions/esp32.csv" partitions.csv
  else
    cp "$exp/partitions-single-4m.csv" partitions.csv
  fi
else
  cp "$root/firmware/nano/partitions/esp32s3.csv" partitions.csv
fi

cat > sdkconfig.defaults <<EOF
CONFIG_COMPILER_OPTIMIZATION_SIZE=y
CONFIG_LIBC_NEWLIB_NANO_FORMAT=y
CONFIG_PARTITION_TABLE_CUSTOM=y
CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="partitions.csv"
CONFIG_PARTITION_TABLE_OFFSET=0x10000
CONFIG_ESPTOOLPY_FLASHSIZE_${flash_mb}MB=y
CONFIG_ESP_MATTER_ENABLE_MATTER_SERVER=n
CONFIG_ESP_MATTER_CONTROLLER_ENABLE=y
CONFIG_ESP_MATTER_COMMISSIONER_ENABLE=$([ "$comm" = 1 ] && echo y || echo n)
CONFIG_ENABLE_CHIP_CONTROLLER_BUILD=y
CONFIG_ENABLE_CHIP_SHELL=n
CONFIG_WIFI_NETWORK_COMMISSIONING_DRIVER=n
CONFIG_MBEDTLS_HKDF_C=y
CONFIG_MBEDTLS_CHACHA20_C=y
CONFIG_MBEDTLS_POLY1305_C=y
CONFIG_MBEDTLS_CHACHAPOLY_C=y
CONFIG_MBEDTLS_DYNAMIC_BUFFER=y
CONFIG_LWIP_IPV6=y
CONFIG_LWIP_IPV6_AUTOCONFIG=y
CONFIG_LWIP_IPV6_NUM_ADDRESSES=6
CONFIG_LWIP_HOOK_IP6_ROUTE_DEFAULT=y
CONFIG_LWIP_HOOK_ND6_GET_GW_DEFAULT=y
CONFIG_NUM_UDP_ENDPOINTS=16
CONFIG_ESP_MAIN_TASK_STACK_SIZE=$([ "$combined" = 1 ] && echo 8192 || echo 6144)
CONFIG_CHIP_TASK_STACK_SIZE=10240
EOF

if [ "$ble" = 1 ]; then
  cat >> sdkconfig.defaults <<'EOF'
CONFIG_BT_ENABLED=y
CONFIG_BT_NIMBLE_ENABLED=y
CONFIG_ENABLE_CHIPOBLE=y
CONFIG_ENABLE_ESP32_BLE_CONTROLLER=y
CONFIG_USE_BLE_ONLY_FOR_COMMISSIONING=y
EOF
else
  cat >> sdkconfig.defaults <<'EOF'
CONFIG_BT_ENABLED=n
CONFIG_ENABLE_CHIPOBLE=n
CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM=4
CONFIG_ESP_WIFI_DYNAMIC_RX_BUFFER_NUM=12
CONFIG_ESP_WIFI_DYNAMIC_TX_BUFFER_NUM=12
CONFIG_ESP_WIFI_AMPDU_TX_ENABLED=n
CONFIG_ESP_WIFI_AMPDU_RX_ENABLED=n
CONFIG_LWIP_MAX_SOCKETS=10
CONFIG_LWIP_TCP_RECVMBOX_SIZE=6
CONFIG_LWIP_UDP_RECVMBOX_SIZE=6
CONFIG_ESP_SYSTEM_EVENT_TASK_STACK_SIZE=2560
CONFIG_LWIP_TCPIP_TASK_STACK_SIZE=2560
EOF
fi

if [ "$psram" -gt 0 ]; then
  cat >> sdkconfig.defaults <<'EOF'
CONFIG_SPIRAM=y
CONFIG_SPIRAM_MODE_OCT=y
CONFIG_SPIRAM_SPEED_80M=y
CONFIG_SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY=y
CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y
CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC=y
CONFIG_ESP_MATTER_MEM_ALLOC_MODE_EXTERNAL=y
EOF
  if [ "$ble" = 1 ]; then
    echo "CONFIG_BT_NIMBLE_MEM_ALLOC_MODE_EXTERNAL=y" >> sdkconfig.defaults
  fi
else
  echo "CONFIG_SPIRAM=n" >> sdkconfig.defaults
fi

prefix="xtensa-${chip}-elf"
rm -f sdkconfig
cmake -DCMAKE_OBJDUMP="$(command -v "$prefix-objdump")" -DCMAKE_AR="$(command -v "$prefix-ar")" -DCMAKE_RANLIB="$(command -v "$prefix-ranlib")" -S . -B build -G Ninja -DIDF_TARGET="$chip" -DPYTHON="$IDF_PYTHON_ENV_PATH/bin/python"
# Work around upstream espressif/esp_matter@1.6.1 namespace ambiguity on PeerAddress when BLE is disabled.
pair_cpp="managed_components/espressif__esp_matter/components/esp_matter_controller/commands/esp_matter_controller_pairing_command.cpp"
if [ -f "$pair_cpp" ]; then
  python -c 'from pathlib import Path; p=Path("'"$pair_cpp"'"); s=p.read_text(); p.write_text(s.replace("    PeerAddress peerAddress = PeerAddress::UDP", "    chip::Transport::PeerAddress peerAddress = chip::Transport::PeerAddress::UDP"))'
fi
client_h="managed_components/espressif__esp_matter/components/esp_matter_controller/core/esp_matter_controller_client.h"
if [ -f "$client_h" ]; then
  python -c '
from pathlib import Path
import sys
p = Path(sys.argv[1])
heap = sys.argv[2] == "1"
s = p.read_text()
orig = "        static matter_controller_client s_instance;\n        return s_instance;"
patched = "        static matter_controller_client *s_instance = nullptr;\n        if (!s_instance) { s_instance = new matter_controller_client(); }\n        return *s_instance;"
if heap and orig in s:
    p.write_text(s.replace(orig, patched))
elif (not heap) and patched in s:
    p.write_text(s.replace(patched, orig))
' "$client_h" "$heap_singleton"
fi
chip_cfg="managed_components/espressif__esp_matter/connectedhomeip/connectedhomeip/src/lib/core/CHIPConfig.h"
if [ -f "$chip_cfg" ]; then
  python -c '
from pathlib import Path
import re, sys
p = Path(sys.argv[1])
devs, cases = sys.argv[2], sys.argv[3]
s = p.read_text()
s = re.sub(r"(#define CHIP_CONFIG_CONTROLLER_MAX_ACTIVE_DEVICES )\d+", r"\g<1>" + devs, s, count=1)
s = re.sub(r"(#define CHIP_CONFIG_CONTROLLER_MAX_ACTIVE_CASE_CLIENTS )\d+", r"\g<1>" + cases, s, count=1)
p.write_text(s)
' "$chip_cfg" "$active_devs" "$active_case"
fi
cmake --build build --parallel 3
python -m esp_idf_size build/haus-matter-exp.map > size.txt
python -m esp_idf_size --archives build/haus-matter-exp.map > archives.txt
if [ "$ble" = 0 ]; then
  if grep -Eq '^CONFIG_BT_ENABLED=y' sdkconfig; then
    echo "POLICY FAILURE: Bluetooth enabled in NO-BT combined target $profile" >&2
    exit 1
  fi
  "$prefix-nm" build/haus-matter-exp.elf > build/haus-matter-exp.syms
  if grep -Eq ' [Tt] (esp_bt_controller_init|esp_bluedroid_init|nimble_port_init|ble_hs_init|btdm_controller_enable)$' build/haus-matter-exp.syms; then
    echo "POLICY FAILURE: Bluetooth symbols linked into NO-BT target $profile" >&2
    exit 1
  fi
fi
wc -c build/haus-matter-exp.bin
head -n 16 size.txt
python -m esp_idf_size --archives build/haus-matter-exp.map > archives.txt
wc -c build/haus-matter-exp.bin
head -n 14 size.txt

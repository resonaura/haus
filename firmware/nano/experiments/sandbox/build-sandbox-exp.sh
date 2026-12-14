#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Real ESP-IDF WAMR vs QuickJS-NG experimental footprint & sandbox measurement script (P75).
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../.." && pwd)
exp=$root/firmware/nano/experiments/sandbox
cache=$root/.cache/nano
export ESP_IDF_VERSION=5.5
export IDF_PATH="$cache/idf" IDF_TOOLS_PATH="$cache/tools"
export IDF_PYTHON_ENV_PATH="$IDF_TOOLS_PATH/python_env/idf5.5_py3.12_env"
export PATH="$IDF_PYTHON_ENV_PATH/bin:$IDF_PATH/tools:$PATH"
for dir in "$IDF_TOOLS_PATH"/tools/*/*/*/bin; do export PATH="$dir:$PATH"; done
export ESP_ROM_ELF_DIR="$IDF_TOOLS_PATH/tools/esp-rom-elfs/20241011"

mode=${1:?usage: build-sandbox-exp.sh wamr|qjs esp32|esp32s3|esp32p4}
chip=${2:?usage: build-sandbox-exp.sh wamr|qjs esp32|esp32s3|esp32p4}
out="$cache/experiments/sandbox-$mode-$chip"
mkdir -p "$out/main"
cd "$out"

cat > CMakeLists.txt <<'EOF'
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(haus-sandbox-exp)
EOF

case "$chip" in
  esp32)   mb=4;  prefix=xtensa-esp32-elf;   cp "$root/firmware/nano/partitions/esp32.csv" partitions.csv ;;
  esp32s3) mb=16; prefix=xtensa-esp32s3-elf; cp "$root/firmware/nano/partitions/esp32s3.csv" partitions.csv ;;
  esp32p4) mb=32; prefix=riscv32-esp-elf;    cp "$root/firmware/nano/partitions/esp32p4.csv" partitions.csv ;;
  *) echo "unsupported chip $chip" >&2; exit 1 ;;
esac

cat > sdkconfig.defaults <<EOF
CONFIG_COMPILER_OPTIMIZATION_SIZE=y
CONFIG_LIBC_NEWLIB_NANO_FORMAT=y
CONFIG_PARTITION_TABLE_CUSTOM=y
CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="partitions.csv"
CONFIG_PARTITION_TABLE_OFFSET=0x10000
CONFIG_ESPTOOLPY_FLASHSIZE_${mb}MB=y
CONFIG_ESP_MAIN_TASK_STACK_SIZE=8192
EOF

if [ "$chip" = esp32s3 ] || [ "$chip" = esp32p4 ]; then
  echo "CONFIG_SPIRAM=y" >> sdkconfig.defaults
fi

if [ "$mode" = wamr ]; then
  cp "$exp/wamr_main.c" main/main.c
  cat > main/CMakeLists.txt <<'EOF'
idf_component_register(SRCS "main.c" INCLUDE_DIRS ".")
EOF
  cat > main/idf_component.yml <<'EOF'
dependencies:
  espressif/wasm-micro-runtime: "==2.4.0~1"
EOF
  cat >> sdkconfig.defaults <<'EOF'
CONFIG_WAMR_ENABLE_INTERP=y
CONFIG_WAMR_INTERP_CLASSIC=y
CONFIG_WAMR_ENABLE_AOT=n
CONFIG_WAMR_ENABLE_LIBC_WASI=n
CONFIG_WAMR_ENABLE_LIBC_BUILTIN=n
CONFIG_WAMR_ENABLE_APP_FRAMEWORK=n
CONFIG_WAMR_ENABLE_LIB_PTHREAD=y
EOF
  extra_cmake=(-DWAMR_BUILD_INSTRUCTION_METERING=1)
elif [ "$mode" = qjs ]; then
  qjs_src="$cache/experiments/quickjs-ng"
  if [ ! -d "$qjs_src/.git" ]; then
    git clone --depth 1 --branch v0.9.0 https://github.com/quickjs-ng/quickjs.git "$qjs_src"
  fi
  cp "$exp/qjs_main.c" main/main.c
  mkdir -p components/quickjs_ng
  cp "$qjs_src"/quickjs.c "$qjs_src"/quickjs.h "$qjs_src"/quickjs-atom.h "$qjs_src"/quickjs-opcode.h \
     "$qjs_src"/quickjs-c-atomics.h "$qjs_src"/cutils.c "$qjs_src"/cutils.h "$qjs_src"/libbf.c "$qjs_src"/libbf.h \
     "$qjs_src"/libregexp.c "$qjs_src"/libregexp.h "$qjs_src"/libregexp-opcode.h \
     "$qjs_src"/libunicode.c "$qjs_src"/libunicode.h "$qjs_src"/libunicode-table.h \
     "$qjs_src"/list.h "$qjs_src"/unicode_gen_def.h components/quickjs_ng/ 2>/dev/null || true
  cat > components/quickjs_ng/CMakeLists.txt <<'EOF'
idf_component_register(
  SRCS "quickjs.c" "cutils.c" "libbf.c" "libregexp.c" "libunicode.c"
  INCLUDE_DIRS "."
)
target_compile_definitions(${COMPONENT_LIB} PRIVATE CONFIG_VERSION="0.9.0" _GNU_SOURCE)
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-unused-variable -Wno-unused-function -Wno-sign-compare -Wno-format -Wno-implicit-fallthrough -Wno-uninitialized -Wno-maybe-uninitialized -Wno-array-bounds -Wno-incompatible-pointer-types)
EOF
  cat > main/CMakeLists.txt <<'EOF'
idf_component_register(SRCS "main.c" INCLUDE_DIRS "." REQUIRES quickjs_ng esp_timer)
EOF
  rm -f main/idf_component.yml
  extra_cmake=()
else
  echo "unknown mode $mode" >&2; exit 1
fi

rm -f sdkconfig
cmake ${extra_cmake[@]+"${extra_cmake[@]}"} -DCMAKE_OBJDUMP="$(command -v "$prefix-objdump")" -DCMAKE_AR="$(command -v "$prefix-ar")" -DCMAKE_RANLIB="$(command -v "$prefix-ranlib")" -S . -B build -G Ninja -DIDF_TARGET="$chip" -DPYTHON="$IDF_PYTHON_ENV_PATH/bin/python"
cmake --build build --parallel 3
python -m esp_idf_size build/haus-sandbox-exp.map > size.txt
python -m esp_idf_size --archives build/haus-sandbox-exp.map > archives.txt
wc -c build/haus-sandbox-exp.bin
head -n 14 size.txt
grep -E "Archive File|wasm-micro|quickjs|libmain" archives.txt | head -n 10

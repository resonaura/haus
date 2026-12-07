# Haus — A thoughtful home.
# Copyright © 2026 Andrii Vynohradov. All rights reserved.
# Licensed under the GNU General Public License v3.0 or later; see LICENSE.
# SPDX-License-Identifier: GPL-3.0-or-later.

cmake_minimum_required(VERSION 3.16)
project(haus_vision VERSION 2.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

find_path(
  HAUS_ORT_INCLUDE_DIR
  NAMES onnxruntime_c_api.h onnxruntime/core/session/onnxruntime_c_api.h
  HINTS $ENV{HAUS_ORT_DIR}/include /usr/local/include /opt/homebrew/include /usr/include
)

add_library(
  haus_vision_core STATIC
  src/foreground.cpp
  src/tracks.cpp
  src/appearance.cpp
  src/postprocess.cpp
  src/config.cpp
  src/ort_engine.cpp
  src/analyzer.cpp
)
target_include_directories(haus_vision_core PUBLIC include)
if(HAUS_ORT_INCLUDE_DIR)
  target_include_directories(haus_vision_core PRIVATE ${HAUS_ORT_INCLUDE_DIR})
  target_compile_definitions(haus_vision_core PRIVATE HAUS_HAS_ONNXRUNTIME=1)
endif()
target_compile_options(haus_vision_core PRIVATE -Wall -Wextra -Wpedantic -O3)
if(UNIX AND NOT APPLE)
  target_link_libraries(haus_vision_core PUBLIC ${CMAKE_DL_LIBS})
endif()

add_executable(haus-vision-worker src/main.cpp)
target_link_libraries(haus-vision-worker PRIVATE haus_vision_core)
target_compile_options(haus-vision-worker PRIVATE -Wall -Wextra -Wpedantic -O3)

add_executable(haus-vision-test tests/test_vision.cpp)
target_link_libraries(haus-vision-test PRIVATE haus_vision_core)
target_compile_options(haus-vision-test PRIVATE -Wall -Wextra -Wpedantic -O3)

# Haus — A thoughtful home.
# Copyright © 2026 Andrii Vynohradov. All rights reserved.
# Licensed under the GNU General Public License v3.0 or later; see LICENSE.
# SPDX-License-Identifier: GPL-3.0-or-later.

cmake_minimum_required(VERSION 3.16)
project(haus_camera_media VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
include(CTest)
if(WIN32)
  option(HAUS_BUILD_CAMERA_ENGINE "Build camera engine with pinned WebRTC/vendor dependencies" OFF)
else()
  option(HAUS_BUILD_CAMERA_ENGINE "Build camera engine with pinned WebRTC/vendor dependencies" ON)
endif()

include(FetchContent)
FetchContent_Declare(miniaudio
  URL https://codeload.github.com/mackron/miniaudio/tar.gz/refs/tags/0.11.25
  URL_HASH SHA256=b900edcffe979816e2560a0580b9b1216d674b4f17fbadeca8f777a7f8ab0274
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
  # A connection that goes quiet is given up and tried again; without this it is waited for forever.
  INACTIVITY_TIMEOUT 30
  TIMEOUT 300
  SOURCE_SUBDIR haus-device-only
)
FetchContent_MakeAvailable(miniaudio)
find_package(Threads REQUIRED)
add_library(haus-audio-device STATIC ${miniaudio_SOURCE_DIR}/miniaudio.c)
target_include_directories(haus-audio-device PUBLIC ${miniaudio_SOURCE_DIR})
target_compile_definitions(haus-audio-device PUBLIC
  MA_NO_DECODING MA_NO_ENCODING MA_NO_RESOURCE_MANAGER MA_NO_NODE_GRAPH MA_NO_ENGINE MA_NO_GENERATION)
target_link_libraries(haus-audio-device PUBLIC Threads::Threads ${CMAKE_DL_LIBS})
if(UNIX AND NOT APPLE)
  target_link_libraries(haus-audio-device PUBLIC m)
endif()
if(APPLE)
  option(HAUS_MACOS_UNIVERSAL "Build universal x86_64;arm64 macOS audio binaries" ON)
  add_executable(haus-media-output src/audio/main.cpp src/audio/macos_process_tap.mm)
  set_source_files_properties(src/audio/macos_process_tap.mm PROPERTIES COMPILE_FLAGS "-fobjc-arc -mmacosx-version-min=14.2")
  target_link_libraries(haus-media-output PRIVATE haus-audio-device "-framework CoreFoundation" "-framework CoreAudio" "-framework Foundation")
  add_library(HausAudio MODULE macos-hal/haus_hal_plugin.cpp)
  target_include_directories(HausAudio PRIVATE macos-hal)
  target_compile_options(HausAudio PRIVATE -mmacosx-version-min=11.0)
  target_link_options(HausAudio PRIVATE -mmacosx-version-min=11.0)
  target_link_libraries(HausAudio PRIVATE Threads::Threads "-framework CoreFoundation" "-framework CoreAudio" "-framework SystemConfiguration")
  set_target_properties(HausAudio PROPERTIES
    BUNDLE TRUE
    BUNDLE_EXTENSION "driver"
    MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_SOURCE_DIR}/macos-hal/Info.plist"
  )
  if(HAUS_MACOS_UNIVERSAL)
    set_target_properties(haus-audio-device haus-media-output HausAudio PROPERTIES
      OSX_ARCHITECTURES "x86_64;arm64"
    )
  endif()
else()
  add_executable(haus-media-output src/audio/main.cpp)
  target_link_libraries(haus-media-output PRIVATE haus-audio-device)
endif()

if(BUILD_TESTING AND UNIX)
  foreach(regression continuity writer sender pacer ticker)
    add_executable(haus-media-${regression}-test tests/${regression}.cpp)
    target_include_directories(haus-media-${regression}-test PRIVATE src)
    target_link_libraries(haus-media-${regression}-test PRIVATE pthread)
    add_test(NAME media-${regression} COMMAND haus-media-${regression}-test)
    set_tests_properties(media-${regression} PROPERTIES TIMEOUT 10 LABELS haus)
  endforeach()
  add_executable(haus-media-hal-ring-test tests/hal_ring.cpp)
  target_link_libraries(haus-media-hal-ring-test PRIVATE pthread)
  if(APPLE)
    target_link_libraries(haus-media-hal-ring-test PRIVATE "-framework CoreFoundation" "-framework CoreAudio")
    add_test(NAME media-hal-ring COMMAND haus-media-hal-ring-test $<TARGET_FILE:HausAudio>)
  else()
    add_test(NAME media-hal-ring COMMAND haus-media-hal-ring-test)
  endif()
  set_tests_properties(media-hal-ring PROPERTIES TIMEOUT 10 LABELS haus)

  add_executable(haus-media-dsp-graph-test tests/dsp_graph_test.cpp)
  target_include_directories(haus-media-dsp-graph-test PRIVATE src)
  target_link_libraries(haus-media-dsp-graph-test PRIVATE pthread)
  add_test(NAME media-dsp-graph COMMAND haus-media-dsp-graph-test)
  set_tests_properties(media-dsp-graph PROPERTIES TIMEOUT 15 LABELS haus)

  add_executable(haus-media-dsp-quality-test tests/dsp_quality_test.cpp)
  target_include_directories(haus-media-dsp-quality-test PRIVATE src)
  target_link_libraries(haus-media-dsp-quality-test PRIVATE pthread)
  add_test(NAME media-dsp-quality COMMAND haus-media-dsp-quality-test)
  set_tests_properties(media-dsp-quality PROPERTIES TIMEOUT 20 LABELS haus)

  add_executable(haus-media-dsp-stress-test tests/dsp_stress_test.cpp)
  target_include_directories(haus-media-dsp-stress-test PRIVATE src)
  target_link_libraries(haus-media-dsp-stress-test PRIVATE pthread)
  add_test(NAME media-dsp-stress COMMAND haus-media-dsp-stress-test)
  set_tests_properties(media-dsp-stress PROPERTIES TIMEOUT 20 LABELS haus)

  add_executable(haus-media-hal-ipc-producer tests/hal_ipc_producer.cpp)
  target_link_libraries(haus-media-hal-ipc-producer PRIVATE pthread)
  if(APPLE)
    add_executable(haus-media-hal-source tests/hal_source.cpp)
    target_link_libraries(haus-media-hal-source PRIVATE "-framework CoreFoundation" "-framework CoreAudio")
    add_executable(haus-media-broker-test tests/broker.cpp)
    target_link_libraries(haus-media-broker-test PRIVATE Threads::Threads "-framework SystemConfiguration" "-framework CoreFoundation")
    target_compile_options(haus-media-broker-test PRIVATE -UNDEBUG)
    add_test(NAME media-broker COMMAND haus-media-broker-test $<TARGET_FILE:haus-media-output>)
    set_tests_properties(media-broker PROPERTIES TIMEOUT 15 LABELS haus)
  endif()
  add_executable(haus-media-hal-ipc-test tests/hal_ipc_test.cpp)
  target_link_libraries(haus-media-hal-ipc-test PRIVATE pthread)
  add_test(
    NAME media-hal-ipc
    COMMAND haus-media-hal-ipc-test
      $<TARGET_FILE:haus-media-hal-ipc-producer>
      $<TARGET_FILE:haus-media-output>
  )
  set_tests_properties(media-hal-ipc PROPERTIES TIMEOUT 15 LABELS haus)
  # Release builds must execute assertions, including syscall expressions inside assert().
  foreach(regression continuity writer pacer hal-ring dsp-graph dsp-quality dsp-stress hal-ipc)
    target_compile_options(haus-media-${regression}-test PRIVATE -UNDEBUG)
  endforeach()
endif()

if(NOT HAUS_BUILD_CAMERA_ENGINE)
  return()
endif()

set(NO_EXAMPLES ON CACHE BOOL "" FORCE)
set(NO_TESTS ON CACHE BOOL "" FORCE)
set(NO_MEDIA OFF CACHE BOOL "" FORCE)
set(USE_NICE OFF CACHE BOOL "" FORCE)
set(USE_GNUTLS OFF CACHE BOOL "" FORCE)
set(USE_OPENSSL ON CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  glaze
  URL https://github.com/stephenberry/glaze/archive/refs/tags/v4.4.2.tar.gz
  INACTIVITY_TIMEOUT 30
  TIMEOUT 300
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_Declare(
  LibDataChannel
  GIT_REPOSITORY https://github.com/paullouisageneau/libdatachannel.git
  GIT_TAG v0.22.3
  GIT_SHALLOW TRUE
)
set(_haus_saved_build_testing "${BUILD_TESTING}")
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(TEST_APPS OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(glaze LibDataChannel)
set(BUILD_TESTING "${_haus_saved_build_testing}" CACHE BOOL "" FORCE)

set(KITSUNE_NATIVE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../kitsune/src/vendors/native/tuya/cpp" CACHE PATH "Kitsune native vendor adapters")

add_executable(
  haus-camera-media
  ${KITSUNE_NATIVE_DIR}/crypto/aes.cpp
  ${KITSUNE_NATIVE_DIR}/media/reassembler.cpp
  ${KITSUNE_NATIVE_DIR}/rtsp/server.cpp
  ${KITSUNE_NATIVE_DIR}/p2p/cipher.cpp
  ${KITSUNE_NATIVE_DIR}/p2p/client.cpp
  ${KITSUNE_NATIVE_DIR}/webrtc/peer.cpp
  src/webrtc/browser_peer.cpp
  src/ipc/server.cpp
  ${KITSUNE_NATIVE_DIR}/session.cpp
  src/main.cpp
)
target_include_directories(haus-camera-media PRIVATE src ${KITSUNE_NATIVE_DIR} ${glaze_SOURCE_DIR}/include)
target_link_libraries(haus-camera-media PRIVATE glaze::glaze LibDataChannel::LibDataChannel libSRTP::srtp2 pthread)

# This regression uses the pinned production RTCP implementation. Keep it in the
# builder stage, with assertions enabled even for the Release media image.
add_executable(haus-camera-feedback-test tests/feedback.cpp)
target_include_directories(haus-camera-feedback-test PRIVATE src)
target_link_libraries(haus-camera-feedback-test PRIVATE LibDataChannel::LibDataChannel)

if(UNIX)
  add_executable(haus-media-homekit-test tests/homekit.cpp)
  target_include_directories(haus-media-homekit-test PRIVATE src)
  target_link_libraries(haus-media-homekit-test PRIVATE libSRTP::srtp2 pthread)
  target_compile_options(haus-media-homekit-test PRIVATE -UNDEBUG)

  add_executable(haus-media-webrtc-test tests/webrtc.cpp)
  target_include_directories(haus-media-webrtc-test PRIVATE src)
  target_link_libraries(haus-media-webrtc-test PRIVATE LibDataChannel::LibDataChannel pthread)
  target_compile_options(haus-media-webrtc-test PRIVATE -UNDEBUG)

  add_executable(haus-media-mpegts-test tests/mpegts.cpp)
  target_include_directories(haus-media-mpegts-test PRIVATE src)
  target_link_libraries(haus-media-mpegts-test PRIVATE pthread)
  target_compile_options(haus-media-mpegts-test PRIVATE -UNDEBUG)
endif()

if(BUILD_TESTING)
  add_test(NAME media-feedback COMMAND haus-camera-feedback-test)
  set_tests_properties(media-feedback PROPERTIES TIMEOUT 10 LABELS haus)
  if(UNIX)
    add_test(NAME media-homekit COMMAND haus-media-homekit-test)
    set_tests_properties(media-homekit PROPERTIES TIMEOUT 15 LABELS haus)
    add_test(NAME media-webrtc COMMAND haus-media-webrtc-test)
    set_tests_properties(media-webrtc PROPERTIES TIMEOUT 15 LABELS haus)
    add_test(NAME media-mpegts COMMAND haus-media-mpegts-test)
    set_tests_properties(media-mpegts PROPERTIES TIMEOUT 15 LABELS haus)
  endif()
endif()

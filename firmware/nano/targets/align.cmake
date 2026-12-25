# SPDX-License-Identifier: GPL-3.0-or-later
# GCC pads Xtensa code so that a taken branch lands on an aligned word, which saves at most a
# cycle. Network, storage and API code waits for sockets and flash; it takes the smaller code.
# Ciphers, hashes, the scheduler and everything in IRAM keep the padding.
if(CONFIG_IDF_TARGET_ARCH_XTENSA AND EXISTS "${CMAKE_CURRENT_LIST_DIR}/main/native")
  foreach(component main lwip wpa_supplicant wifi_provisioning protocomm protobuf-c esp_http_server
      http_parser nvs_flash json esp_netif esp-tls)
    if(TARGET __idf_${component})
      target_compile_options(__idf_${component} PRIVATE
        $<$<COMPILE_LANGUAGE:C,CXX>:-mno-target-align>)
    endif()
  endforeach()
  set_source_files_properties(
    ${CMAKE_CURRENT_LIST_DIR}/main/native/pq_mldsa.c
    ${CMAKE_CURRENT_LIST_DIR}/main/native/pq_mlkem.c
    ${CMAKE_CURRENT_LIST_DIR}/main/native/sha256.cpp
    TARGET_DIRECTORY __idf_main PROPERTIES COMPILE_OPTIONS -mtarget-align)
endif()

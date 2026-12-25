# SPDX-License-Identifier: GPL-3.0-or-later
# Short calls from flash code to ROM and IRAM; near.h says how. Each target here holds flash code
# only. On Xtensa a jump is within reach of the application alone, on RISC-V of the whole image.
set(near __idf_main)
if(CONFIG_IDF_TARGET_ARCH_RISCV)
  list(APPEND near __idf_lwip mbedtls mbedx509 __idf_espressif__libsodium __idf_wifi_provisioning
    __idf_protocomm __idf_protobuf-c __idf_esp_http_server __idf_esp_https_server __idf_http_parser
    __idf_nvs_flash __idf_json __idf_esp_netif __idf_esp-tls __idf_esp_event __idf_vfs
    __idf_app_update __idf_sdmmc __idf_esp_driver_sdmmc __idf_espressif__esp_wifi_remote
    esp_wifi_remote_glue msg_codec eh_common eh_frame eh_mempool eh_proto_v2 eh_host_autoinit
    eh_host_core eh_host_port_idf eh_host_mcu_transport eh_host_mcu_vserial eh_host_feat_rpc
    eh_host_feat_rpc_ext_v2 eh_host_feat_system eh_host_feat_peer_data eh_host_feat_wifi)
endif()
set(header ${CMAKE_CURRENT_LIST_DIR}/main/near.h)
foreach(target ${near})
  if(NOT TARGET ${target})
    continue()
  endif()
  get_target_property(type ${target} TYPE)
  if(NOT type STREQUAL "INTERFACE_LIBRARY")
    target_compile_options(${target} PRIVATE
      "$<$<COMPILE_LANGUAGE:C,CXX>:SHELL:-include ${header}>")
  endif()
endforeach()
# mbedTLS itself, without ESP-IDF's drivers of the accelerators, whose interrupts run from IRAM.
if(CONFIG_IDF_TARGET_ARCH_RISCV)
  get_target_property(sources mbedcrypto SOURCES)
  get_target_property(directory mbedcrypto SOURCE_DIR)
  list(FILTER sources EXCLUDE REGEX "^/|\\$<")
  list(TRANSFORM sources PREPEND ${directory}/)
  set_property(SOURCE ${sources} TARGET_DIRECTORY mbedcrypto APPEND PROPERTY
    COMPILE_OPTIONS -include ${header}) # SHELL: is only for options of a target
endif()

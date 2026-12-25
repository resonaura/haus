# SPDX-License-Identifier: GPL-3.0-or-later
# ESP-Hosted on the ESP32-P4: nano-main/hosted.cpp holds the messages the image exchanges with its
# network coprocessor, in place of the generated table of all messages.
if(TARGET eh_proto_v2)
  target_sources(eh_proto_v2 PRIVATE ${CMAKE_CURRENT_LIST_DIR}/main/hosted.cpp)
  target_link_libraries(eh_proto_v2 INTERFACE
    "-Wl,--wrap=rpc__init" "-Wl,--wrap=rpc__get_packed_size" "-Wl,--wrap=rpc__pack"
    "-Wl,--wrap=rpc__unpack" "-Wl,--wrap=rpc__free_unpacked")
endif()

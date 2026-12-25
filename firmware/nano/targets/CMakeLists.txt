# SPDX-License-Identifier: GPL-3.0-or-later
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# profiles/mbedtls.h, which tools/build.sh copies for the images it applies to.
if(EXISTS "${CMAKE_CURRENT_LIST_DIR}/main/mbedtls.h")
  idf_build_set_property(COMPILE_DEFINITIONS
    "MBEDTLS_USER_CONFIG_FILE=\"${CMAKE_CURRENT_LIST_DIR}/main/mbedtls.h\"" APPEND)
endif()
project(${HAUS_IMAGE})
include(${CMAKE_CURRENT_LIST_DIR}/sodium.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/align.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/hosted.cmake OPTIONAL)
include(${CMAKE_CURRENT_LIST_DIR}/near.cmake OPTIONAL)

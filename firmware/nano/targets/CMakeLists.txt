# SPDX-License-Identifier: GPL-3.0-or-later
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(${HAUS_IMAGE})
include(${CMAKE_CURRENT_LIST_DIR}/sodium.cmake)

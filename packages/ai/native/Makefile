# Haus — A thoughtful home.
# Copyright © 2026 Andrii Vynohradov. All rights reserved.
# Licensed under the GNU General Public License v3.0 or later; see LICENSE.
# SPDX-License-Identifier: GPL-3.0-or-later.

CXX ?= clang++
CXXFLAGS ?= -std=c++23 -O3 -Wall -Wextra -Wpedantic -Iinclude
ifdef HAUS_ORT_DIR
CXXFLAGS += -I$(HAUS_ORT_DIR)/include -DHAUS_HAS_ONNXRUNTIME=1
endif
UNAME_S := $(shell uname -s)
ifeq ($(UNAME_S),Linux)
LDFLAGS += -ldl
endif

BUILD_DIR ?= ../dist/bin
OBJ_DIR ?= obj

CORE_SRCS = src/foreground.cpp src/tracks.cpp src/appearance.cpp src/postprocess.cpp src/config.cpp src/ort_engine.cpp src/analyzer.cpp
CORE_OBJS = $(OBJ_DIR)/foreground.o $(OBJ_DIR)/tracks.o $(OBJ_DIR)/appearance.o $(OBJ_DIR)/postprocess.o $(OBJ_DIR)/config.o $(OBJ_DIR)/ort_engine.o $(OBJ_DIR)/analyzer.o

.PHONY: all clean test

all: $(BUILD_DIR)/haus-vision-worker $(BUILD_DIR)/haus-vision-test

$(OBJ_DIR):
	mkdir -p $(OBJ_DIR)

$(BUILD_DIR):
	mkdir -p $(BUILD_DIR)

$(OBJ_DIR)/%.o: src/%.cpp include/vision.hpp | $(OBJ_DIR)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(BUILD_DIR)/haus-vision-worker: src/main.cpp $(CORE_OBJS) | $(BUILD_DIR)
	$(CXX) $(CXXFLAGS) src/main.cpp $(CORE_OBJS) -o $@ $(LDFLAGS)

$(BUILD_DIR)/haus-vision-test: tests/test_vision.cpp $(CORE_OBJS) | $(BUILD_DIR)
	$(CXX) $(CXXFLAGS) tests/test_vision.cpp $(CORE_OBJS) -o $@ $(LDFLAGS)

test: $(BUILD_DIR)/haus-vision-test
	$(BUILD_DIR)/haus-vision-test

clean:
	rm -rf $(OBJ_DIR) $(BUILD_DIR)/haus-vision-worker $(BUILD_DIR)/haus-vision-test

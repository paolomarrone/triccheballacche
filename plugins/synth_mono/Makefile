PLUGIN_DIR = $(BRICKWORKS)/examples/synth_mono/src
include ../plugin.mk
override CPPFLAGS += -I$(BRICKWORKS)/include -I$(BRICKWORKS)/examples/common/src

build/plugin.perone: private PLUGIN_DIR := $(call bw-plugin-dir,synth_mono)
build/plugin.perone: $(call bw-plugin-dir,synth_mono)/plugin.h

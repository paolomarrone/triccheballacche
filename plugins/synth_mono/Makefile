PLUGIN_DIR = $(BRICKWORKS)/examples/synth_mono/src
include ../plugin.mk
override CPPFLAGS += -I$(BRICKWORKS)/include -I$(BRICKWORKS)/examples/common/src

ifeq ($(BRICKWORKS),$(ROOT)/deps/brickworks)
# Keep the local synth's pitch bend and filter envelope fixes from Paolo's fork.
build/plugin.perone: private PLUGIN_DIR := build/synth_mono
build/plugin.perone: build/synth_mono/plugin.h
build/synth_mono/plugin.h: $(PLUGIN_DIR)/plugin.h ../../patches/brickworks-synth-mono.patch
	mkdir -p "$(@D)"
	patch -s -o "$@.tmp" "$<" ../../patches/brickworks-synth-mono.patch
	mv "$@.tmp" "$@"
endif

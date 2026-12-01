ROOT := ..
.DEFAULT_GOAL := all
include deps.mk

PLUGINS = synth_mono fx_svf tibia_test shape echo drums

.PHONY: all clean $(PLUGINS) piano
all: $(PLUGINS)

# Initialize shared inputs once before the parallel plugin builds.
ifeq ($(TIBIA),$(ROOT)/deps/tibia)
$(PLUGINS) piano: $(TIBIA_DEPS)
endif
ifeq ($(BRICKWORKS),$(ROOT)/deps/brickworks)
synth_mono fx_svf: $(BRICKWORKS)/include/bw_buf.h
endif
$(PLUGINS) piano:
	$(MAKE) -C $@

clean:
	@for plugin in $(PLUGINS) piano; do $(MAKE) -C "$$plugin" clean || exit; done

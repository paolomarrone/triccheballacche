ROOT := ..
.DEFAULT_GOAL := all
include deps.mk

PLUGINS = tibia_test shape echo drums
STANDALONE = $(PLUGINS) piano asid tibia
BW = synth_mono fx_svf

.PHONY: all clean $(STANDALONE) $(BW) brickworks
all: $(PLUGINS) brickworks

# Initialize shared inputs once before the parallel plugin builds.
ifeq ($(TIBIA),$(ROOT)/deps/tibia)
$(STANDALONE) brickworks: $(TIBIA_DEPS)
endif
ifeq ($(BRICKWORKS),$(ROOT)/deps/brickworks)
brickworks: $(BRICKWORKS)/include/bw_buf.h
ifneq ($(filter all brickworks $(BW),$(MAKECMDGOALS)),)
asid: | $(BRICKWORKS)/include/bw_buf.h
endif
endif
$(STANDALONE):
	$(MAKE) -C $@

$(BW): brickworks ;
# Build all requested Brickworks bundles in one make, sharing generated inputs.
ifeq ($(filter all brickworks,$(or $(MAKECMDGOALS),all)),)
BW := $(filter $(BW),$(MAKECMDGOALS))
endif
# Like the local plugins, resolve custom checkouts from the plugin directory.
from-plugin = $(if $(or $(filter /%,$1),$(findstring :/,$1)),$1,plugins/brickworks/$1)
checkouts = $(foreach v,TIBIA BRICKWORKS,$(if $(filter-out file,$(origin $v)),$v="$(call from-plugin,$($v))"))
brickworks:
	$(MAKE) -C .. -f plugins/library.mk $(addprefix library-build-,$(BW)) $(checkouts)

clean:
	@for plugin in $(STANDALONE); do $(MAKE) -C "$$plugin" clean || exit; done

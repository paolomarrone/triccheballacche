# Canonical Perone libraries. Run from the repository root.
ifeq ($(.DEFAULT_GOAL),)
.DEFAULT_GOAL := library-deps
endif
ROOT := .
include plugins/deps.mk
LIBRARY_DEPS ?= .deps/library
BRICKWORKS_PERONE ?= build/library/brickworks
LIBRARY_GEN := build/generated/library
CFLAGS ?= -O2 -Wall -Wextra
include plugins/wasm.mk

.PHONY: library library-deps library-build
library-deps: $(BRICKWORKS)/include/bw_buf.h $(TIBIA_DEPS) deps/asid/plugin/perone-src/plugin.h

# A second make discovers the examples only after a fresh download has finished.
# Recursive make also shares the parent's jobserver for make -j builds.
library: library-deps
	$(MAKE) -f plugins/library.mk library-build CC="$(CC)" CFLAGS="$(CFLAGS)" \
	    CPPFLAGS="$(CPPFLAGS)" LDFLAGS="$(LDFLAGS)" PERONE_PLATFORM="$(PERONE_PLATFORM)"

# These patterns deliberately exclude the duplicate fxpp_* and synthpp_* examples.
BW_PRODUCTS := $(sort $(wildcard $(BRICKWORKS)/examples/fx_*/src/product.json $(BRICKWORKS)/examples/synth_*/src/product.json))
BW_EXAMPLES := $(notdir $(patsubst %/src/product.json,%,$(BW_PRODUCTS)))
BW_VERSION := $(shell sed -n 's/^VERSION=//p' "$(BRICKWORKS)/examples/tibia_gen.sh" 2>/dev/null)
LIBRARY_TEMPLATES := $(wildcard $(TIBIA)/templates/api/* $(TIBIA)/templates/api/src/* \
	$(TIBIA)/templates/perone/* $(TIBIA)/templates/perone/src/* \
	$(TIBIA)/templates/perone-make/* $(TIBIA)/templates/web/src/*)
LIBRARY_JOBS := $(addprefix library-build-,$(BW_EXAMPLES))
# Template headers such as "new" are inputs, not implicit C++ executable targets.
$(LIBRARY_TEMPLATES): ;
# Mono and Poly share parameters; small effects share a metadata-driven layout.
BW_UI = $(if $(filter synth_mono synth_poly,$*),synth,$(if $(wildcard plugins/brickworks/ui/$*.js),$*,effect))
# Bundle the same pure metadata helpers used by the editor; no host URL at runtime.
BW_UI_COMMON := plugins/ui/panel.js plugins/brickworks/ui/panel.css \
	plugins/brickworks/ui/plot.js editor/parameters.js

# The local bundles use the same standalone build as make -C plugins.
LOCAL_JOBS := $(addprefix library-local-,drums shape echo asid tibia piano)
.PHONY: $(LOCAL_JOBS)
local-checkout = $(if $(or $(filter /%,$1),$(findstring :/,$1)),$1,../../$1)
$(LOCAL_JOBS): library-local-%: $(TIBIA_DEPS)
	$(MAKE) -C plugins/$* $(foreach v,TIBIA BRICKWORKS,$(if $(filter-out file,$(origin $v)),$v="$(call local-checkout,$($v))"))

library-build: $(LOCAL_JOBS) $(LIBRARY_JOBS)
	@test -n "$(BW_EXAMPLES)" || { echo "No Brickworks C examples found; run make library first." >&2; exit 1; }
	@echo "Built $(words $(BW_EXAMPLES)) Brickworks C Perone bundles ($(PERONE_PLATFORM)) in $(BRICKWORKS_PERONE)"

# Keep generated files after the pattern rules finish; builds stay incremental.
.PRECIOUS: $(LIBRARY_GEN)/%/Makefile
$(LIBRARY_GEN)/%/Makefile: $(BRICKWORKS)/examples/%/src/product.json $(BRICKWORKS)/examples/%/src/plugin.h \
	$(BRICKWORKS)/examples/common/src/company.json $(BRICKWORKS)/examples/tibia_gen.sh \
	$(TIBIA_DEPS) $(LIBRARY_TEMPLATES) build/config/plugin-sources plugins/library.mk plugins/wasm.mk
	mkdir -p "$(@D)"
	$(NODE) "$(TIBIA)/tibia" "$(BRICKWORKS)/examples/common/src/company.json,$<" \
	    "$(TIBIA)/templates/api" "$(@D)/src" 'product.version="$(BW_VERSION)"' 'product.buildVersion="1"'
	$(NODE) "$(TIBIA)/tibia" "$(BRICKWORKS)/examples/common/src/company.json,$<" \
	    "$(TIBIA)/templates/perone" "$(@D)" 'product.version="$(BW_VERSION)"' 'product.buildVersion="1"' \
	    'product.ui={"web":"ui/$(BW_UI).js"}'
	$(NODE) "$(TIBIA)/tibia" "$(BRICKWORKS)/examples/common/src/company.json,$<" \
	    "$(TIBIA)/templates/perone-make" "$(@D)" 'product.version="$(BW_VERSION)"' 'product.buildVersion="1"'
	touch "$@"

.PHONY: $(LIBRARY_JOBS)
$(LIBRARY_JOBS): library-build-%: $(LIBRARY_GEN)/%/Makefile
	$(MAKE) -f "$<" -I "$(<D)" OUTPUT="$(BRICKWORKS_PERONE)/$*/build/bw_example_$*.perone" \
	    COMMON_DIR="$(<D)" DATA_DIR="$(<D)" API_DIR="$(<D)/src" PLUGIN_DIR="$(BRICKWORKS)/examples/$*/src" \
	    CPPFLAGS="$(CPPFLAGS) -I$(BRICKWORKS)/include -I$(BRICKWORKS)/examples/common/src" \
	    CFLAGS="$(CFLAGS)" LDFLAGS="$(LDFLAGS)" PERONE_PLATFORM="$(PERONE_PLATFORM)" $(PERONE_BUILD)
	rm -rf "$(<D)/ui" "$(BRICKWORKS_PERONE)/$*/build/bw_example_$*.perone/ui"
	mkdir -p "$(<D)/ui"
	cp $(BW_UI_COMMON) plugins/brickworks/ui/$(BW_UI).js "$(<D)/ui/"
	$(MAKE) -f "$<" -I "$(<D)" ui-web OUTPUT="$(BRICKWORKS_PERONE)/$*/build/bw_example_$*.perone" \
	    COMMON_DIR="$(<D)" DATA_DIR="$(<D)" UI_WEB_DIR="$(<D)/ui"

include plugins/mda/library.mk

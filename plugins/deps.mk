# Paths are relative to the Makefile that builds the plugin or host.
BRICKWORKS ?= $(ROOT)/deps/brickworks
TIBIA ?= $(ROOT)/deps/tibia
GIT ?= git
NODE ?= node
NPM ?= npm

$(ROOT)/deps/brickworks/include/bw_buf.h:
	$(GIT) -C "$(ROOT)" submodule update --init --depth 1 -- deps/brickworks

$(ROOT)/deps/tibia/tibia:
	$(GIT) -C "$(ROOT)" submodule update --init --depth 1 -- deps/tibia

# Serialize first checkouts: both Git commands register their URL in .git/config.
# The host can use Brickworks alone; a standalone plugin can use Tibia alone.
ifeq ($(ROOT),.)
$(ROOT)/deps/tibia/tibia: | $(BRICKWORKS)/include/bw_buf.h
else ifeq ($(TIBIA),$(ROOT)/deps/tibia)
$(ROOT)/deps/brickworks/include/bw_buf.h: | $(TIBIA)/tibia
endif

# Apply the fork's envelope and pitch bend fixes to the pinned synth sources.
ifeq ($(abspath $(BRICKWORKS)),$(abspath $(ROOT)/deps/brickworks))
BW_SYNTH_DIR := $(ROOT)/build/generated/brickworks
bw-plugin-dir = $(if $(filter synth_mono synth_poly,$(1)),$(BW_SYNTH_DIR)/$(1),$(BRICKWORKS)/examples/$(1)/src)
$(BW_SYNTH_DIR)/synth_%/plugin.h: $(BRICKWORKS)/examples/synth_%/src/plugin.h $(ROOT)/patches/brickworks-synth-%.patch
	mkdir -p "$(@D)"
	@set -e; tmp="$@.$$$$"; trap 'rm -f "$$tmp"' EXIT; \
	    patch -s -o "$$tmp" "$<" "$(word 2,$^)"; mv "$$tmp" "$@"
else
bw-plugin-dir = $(BRICKWORKS)/examples/$(1)/src
endif

TIBIA_DEPS := $(TIBIA)/tibia
ifeq ($(TIBIA),$(ROOT)/deps/tibia)
DOT_VERSION := 1.1.3
TIBIA_DOT := $(TIBIA)/node_modules/dot/.triccheballacche-$(DOT_VERSION)
$(TIBIA_DOT): | $(TIBIA)/tibia
	$(NPM) install --prefix "$(TIBIA)" --no-save --package-lock=false \
	    --ignore-scripts --no-audit --no-fund dot@$(DOT_VERSION)
	$(NODE) -e 'require(require("path").resolve(process.argv[1]))' "$(TIBIA)/node_modules/dot"
	touch "$@"
TIBIA_DEPS += $(TIBIA_DOT)
endif

# A different checkout may contain older files than the generated wrappers.
.PHONY: FORCE
build/config/plugin-sources: FORCE
	@mkdir -p "$(@D)"
	@printf '%s\n' "$(TIBIA)" "$(BRICKWORKS)" > "$@.tmp"
	@cmp -s "$@.tmp" "$@" || mv "$@.tmp" "$@"
	@rm -f "$@.tmp"

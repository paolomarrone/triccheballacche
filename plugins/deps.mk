# Paths are relative to the Makefile that builds the plugin or host.
BRICKWORKS ?= $(ROOT)/deps/brickworks
TIBIA ?= $(ROOT)/deps/tibia
GIT ?= git
NODE ?= node

$(ROOT)/deps/brickworks/include/bw_buf.h:
	$(GIT) -C "$(ROOT)" submodule update --init --depth 1 -- deps/brickworks

$(ROOT)/deps/tibia/tibia:
	$(GIT) -C "$(ROOT)" submodule update --init --depth 1 -- deps/tibia

$(ROOT)/deps/asid/plugin/perone-src/plugin.h:
	$(GIT) -C "$(ROOT)" submodule update --init --depth 1 -- deps/asid

# Serialize first checkouts: Git registers each URL in .git/config.
# The host can use Brickworks alone; a standalone plugin can use Tibia alone.
ifeq ($(ROOT),.)
$(ROOT)/deps/tibia/tibia: | $(BRICKWORKS)/include/bw_buf.h
$(ROOT)/deps/asid/plugin/perone-src/plugin.h: | $(BRICKWORKS)/include/bw_buf.h $(TIBIA)/tibia
else ifeq ($(TIBIA),$(ROOT)/deps/tibia)
$(ROOT)/deps/brickworks/include/bw_buf.h: | $(TIBIA)/tibia
$(ROOT)/deps/asid/plugin/perone-src/plugin.h: | $(TIBIA)/tibia
endif

TIBIA_DEPS := $(TIBIA)/tibia $(wildcard $(TIBIA)/vendor/dot/doT.js)

# A different checkout may contain older files than the generated wrappers.
.PHONY: FORCE
build/config/plugin-sources: FORCE
	@mkdir -p "$(@D)"
	@printf '%s\n' "$(TIBIA)" "$(BRICKWORKS)" > "$@.tmp"
	@cmp -s "$@.tmp" "$@" || mv "$@.tmp" "$@"
	@rm -f "$@.tmp"

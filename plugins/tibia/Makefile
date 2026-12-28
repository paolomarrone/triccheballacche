PLUGIN_DIR = $(TIBIA)/test
PRODUCT = $(PLUGIN_DIR)/product.json,$(PLUGIN_DIR)/company.json
include ../plugin.mk

# The test directory contains both the C and C++ variants.
build/plugin.perone: override PERONE_BUILD += PLUGIN="$(PLUGIN)"
ifeq ($(PERONE_PLATFORM),wasm32)
override CPPFLAGS += -DWEB
endif
$(PRODUCT_FILES) $(PLUGIN): | $(TIBIA)/tibia ;

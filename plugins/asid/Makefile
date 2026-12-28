PLUGIN_DIR = $(ROOT)/deps/asid/plugin/perone-src
PRODUCT = $(ROOT)/deps/asid/plugin/tibia/product.json,$(ROOT)/deps/asid/plugin/tibia/company.json
include ../plugin.mk
override CPPFLAGS += -I$(ROOT)/deps/asid/src

$(PRODUCT_FILES): | $(PLUGIN) ;

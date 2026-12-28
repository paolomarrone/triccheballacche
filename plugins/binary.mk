# Included after Tibia's generated Makefile, where the effective compiler and flags are known.
binary_config := $(BUILD_OBJ_DIR)/$(PERONE_PLATFORM).flags
ifneq ($(filter %/plugin_cxx.h,$(PLUGIN)),)
binary_compiler := $(CXX) $(CXXFLAGS) $(CXXFLAGS_EXTRA) $(TARGET_CXXFLAGS)
else
binary_compiler := $(CC) $(CFLAGS) $(CFLAGS_EXTRA)
endif
binary_flags := $(binary_compiler) | $(CPPFLAGS) $(INCLUDES) $(TARGET_FLAGS) | \
    $(WASM_OBJS) $(TARGET_LDFLAGS) $(LDFLAGS) $(LDLIBS) $(TARGET_LIBS)
$(BINARY): $(binary_config)
.PHONY: check-binary-config
$(binary_config): check-binary-config
	@mkdir -p "$(@D)"
	@printf '%s\n' '$(subst ','"'"',$(binary_flags))' > "$@.tmp"
	@cmp -s "$@.tmp" "$@" || mv "$@.tmp" "$@"
	@rm -f "$@.tmp"

# Install each asset directly into the bundle so missing files can be repaired individually.
define bundle-file
all: $(BUILD_DATA_DIR)/$(1)$(notdir $(2))
$(BUILD_DATA_DIR)/$(1)$(notdir $(2)): $(2)
	mkdir -p "$$(@D)"
	cp "$$<" "$$@"
endef
$(foreach file,$(BUNDLE_UI),$(eval $(call bundle-file,ui/,$(file))))
$(foreach file,$(BUNDLE_FILES),$(eval $(call bundle-file,,$(file))))

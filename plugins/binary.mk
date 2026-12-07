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

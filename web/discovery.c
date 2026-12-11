#include "discovery.h"
#include <stdio.h>
#include <stddef.h>
#include <emscripten.h>
// clang-format off
EM_JS_DEPS(plugin_paths, "$stringToNewUTF8,$PATH_FS");
EM_JS(char *, plugin_default_paths, (void), {
	return Module.pluginPaths ? stringToNewUTF8(JSON.stringify(Module.pluginPaths)) : 0;
});
EM_JS(int, plugin_binary_available, (const char *name), {
	const path = PATH_FS.resolve(UTF8ToString(name));
	if (Module.pluginBinaries) return Module.pluginBinaries.has(path);
	const file = FS.analyzePath(path);
	return file.exists && FS.isFile(file.object.mode);
});
// clang-format on
char *settings_path(const char *name) {
	(void)name;
	return NULL;
}
void scan_plugins_clear(void) {
}
char *scan_plugins(const char *path) {
	(void)path;
	fputs("Native plugins require the native host; use Perone/Wasm in the browser\n", stderr);
	return NULL;
}

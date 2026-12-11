#ifndef DISCOVERY_H
#define DISCOVERY_H
// Owned JSON descriptions. Native discovery runs foreign code in a separate process.
char *scan_plugins(const char *path);
void scan_plugins_clear(void);
// Owned path to a named settings file, or NULL without a local configuration directory.
char *settings_path(const char *name);
// Owned JSON search paths supplied by the host, or NULL for the platform defaults.
char *plugin_default_paths(void);
int plugin_binary_available(const char *path);
#endif

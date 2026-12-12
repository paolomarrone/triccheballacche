#ifndef SCRIPT_H
#define SCRIPT_H
#include "plugin.h"
#include "janet.h"
extern const char script_daw[];
// Synchronous setup only. script_env starts Janet; its caller must close it.
JanetTable *script_env(unsigned sample_rate);
void script_trace(JanetTable *env);
void script_info(Janet bundle, Janet encoded, PluginInfo *info);
void script_config(Janet bundle, Janet defaults, PluginConfig *config);
// These helpers start and close Janet themselves; call without an active VM.
// Owned catalog JSON. The web catalog is read-only and passes NULL for both arguments.
char *script_library(const char *settings, JanetCFunction save);
// read_bundle returns owned binary/config/info; free them even on failure.
int read_bundle(const char *path, char **binary, PluginConfig *config, PluginInfo *info);
int open_bundle(Plugin *plugin, const char *path, unsigned sample_rate);
#endif

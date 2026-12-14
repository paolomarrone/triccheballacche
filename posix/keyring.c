#include "native/keyring.h"
#include "util.h"
#include <dlfcn.h>
#include <pthread.h>

// libsecret is optional. Its schema and GLib types live for the process lifetime.
static const char *const names[] = {"triccheballacche", "triccheballacche/ChatGPT", "triccheballacche/audio"};
static pthread_once_t once = PTHREAD_ONCE_INIT;
static void *schema;
static char *(*lookup)(const void *, void *, void **, ...);
static int (*store)(const void *, const char *, const char *, const char *, void *, void **, ...);
static int (*clear)(const void *, void *, void **, ...);
static void (*release)(char *);
static void (*free_error)(void *);

static void init(void) {
	void *lib = dlopen("libsecret-1.so.0", RTLD_NOW | RTLD_LOCAL);
	if (!lib)
		return;
	void *(*create)(const char *, int, ...) = dlsym(lib, "secret_schema_new");
	lookup = dlsym(lib, "secret_password_lookup_sync");
	store = dlsym(lib, "secret_password_store_sync");
	clear = dlsym(lib, "secret_password_clear_sync");
	release = dlsym(lib, "secret_password_free");
	free_error = dlsym(lib, "g_error_free");
	if (create && lookup && store && clear && release && free_error)
		schema = create("org.triccheballacche.Chat", 0, "application", 0 /* string */, NULL);
}

char *keyring_read(Credential id) {
	pthread_once(&once, init);
	if (!schema)
		return NULL;
	char *password = lookup(schema, NULL, NULL, "application", names[id], NULL);
	if (!password)
		return NULL;
	char *value = copy_string(password);
	release(password);
	return value;
}

int keyring_write(Credential id, const char *value) {
	pthread_once(&once, init);
	if (!schema)
		return -1;
	if (value)
		return store(schema, NULL, id == CHAT_API_KEY ? "triccheballacche Chat" : names[id], value, NULL, NULL,
		           "application", names[id], NULL)
		    ? 0
		    : -1;
	// Clearing alone silently skips locked items. Lookup unlocks the collection first.
	void *error = NULL;
	char *password = lookup(schema, NULL, &error, "application", names[id], NULL);
	if (error) {
		free_error(error);
		return -1;
	}
	if (!password)
		return 0;
	release(password);
	return clear(schema, NULL, NULL, "application", names[id], NULL) ? 0 : -1;
}

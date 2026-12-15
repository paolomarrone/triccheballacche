#include "versions.h"
#include "discovery.h"
#include "files.h"
#include "host/platform.h"
#include "json_write.h"
#include <errno.h>
#include <stdlib.h>
#include <string.h>

// History is immutable. Only the local document index can replace or remove rows.
static int digest(const char *id) {
	return strlen(id) == 64 && strspn(id, "0123456789abcdef") == 64;
}

typedef struct {
	Json *json;
	const char *document, *error;
	int count;
} Listing;

static void visit(void *context, const char *name, int directory) {
	Listing *list = context;
	if (list->error || directory || strlen(name) != 69 || strcmp(name + 64, ".json") ||
	    strspn(name, "0123456789abcdef") != 64)
		return;
	char relative[160], *text = NULL;
	snprintf(relative, sizeof(relative), "versions/%s/%s", list->document, name);
	char *path = settings_path(relative);
	list->error = path ? file_read(path, &text) : "No user configuration directory";
	free(path);
	if (!list->error) {
		if (list->count++)
			json_print(list->json, ",");
		json_string(list->json, text);
	}
	free(text);
}

void versions_request(webui_event_t *event) {
	const char *op = webui_get_string_at(event, 0), *doc = webui_get_string_at(event, 1);
	const char *id = webui_get_string_at(event, 2), *error = NULL;
	Json json = {0};
	char relative[160], *text = NULL;
	json_print(&json, "{");
	if (!strcmp(op, "path")) {
		text = host_path(doc);
		if (!text)
			error = "Cannot resolve score path";
	} else if (!digest(doc) && strcmp(doc, "documents"))
		error = "Invalid document ID";
	else if (!strcmp(op, "list")) {
		snprintf(relative, sizeof(relative), "versions/%s", doc);
		char *path = settings_path(relative);
		Listing list = {.json = &json, .document = doc};
		json_print(&json, "\"versions\":[");
		if (!path)
			error = "No user configuration directory";
		else if (host_directory(path, visit, &list) && errno != ENOENT)
			error = "Cannot read version history";
		else
			error = list.error;
		free(path);
		json_print(&json, "],");
	} else if (!digest(id))
		error = "Invalid version ID";
	else {
		snprintf(relative, sizeof(relative), "versions/%s/%s.%s", doc, id, !strcmp(op, "record") ? "json" : "janet");
		if (!strcmp(op, "read")) {
			char *path = settings_path(relative);
			error = path ? file_read(path, &text) : "No user configuration directory";
			free(path);
		} else if (!strcmp(op, "remove") && !strcmp(doc, "documents")) {
			const char *suffixes[] = {"janet", "json"};
			for (int i = 0; i < 2 && !error; ++i) {
				snprintf(relative, sizeof(relative), "versions/documents/%s.%s", id, suffixes[i]);
				char *path = settings_path(relative);
				if (!path || (host_remove(path) && errno != ENOENT))
					error = "Cannot remove local document";
				free(path);
			}
		} else if (!strcmp(op, "record") || !strcmp(op, "store")) {
			if (webui_get_size_at(event, 3) > MAX_SOURCE)
				error = "Version too large";
			else
				error = settings_save(relative, webui_get_string_at(event, 3));
		} else
			error = "Unknown version command";
	}
	json_print(&json, "\"text\":");
	json_string(&json, text);
	json_print(&json, ",\"error\":");
	json_string(&json, error);
	json_print(&json, "}");
	webui_return_string(event, json.failed ? "{\"error\":\"Out of memory\"}" : json.data);
	free(text);
	free(json.data);
}

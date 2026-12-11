#include "chatgpt.h"
#include "child.h"
#include "keyring.h"
#include "thread.h"
#include "discovery.h"
#include "json_write.h"
#include "util.h"

// One request on a WebUI worker. EOF cancels sign-in or a streaming response.
static Mutex mutex = MUTEX_INITIALIZER;
static Child *active;

void chatgpt_cancel(void) {
	mutex_lock(&mutex);
	if (active && active->input) {
		fclose(active->input);
		active->input = NULL;
	}
	mutex_unlock(&mutex);
}

static int send_line(Child *child, const char *line) {
	mutex_lock(&mutex);
	int failed = !child->input || fprintf(child->input, "%s\n", line) < 0 || fflush(child->input);
	mutex_unlock(&mutex);
	return failed;
}

// Only the helper can provision or read this key. It never crosses the WebUI bridge.
static int unlock(Child *child, const char *fresh) {
	char *key = keyring_read(CHATGPT_VAULT);
	if (!key && strlen(fresh) == 43 && !keyring_write(CHATGPT_VAULT, fresh))
		key = copy_string(fresh);
	int failed = send_line(child, key ? key : "");
	free(key);
	return failed;
}

// Read a type byte and a newline-delimited payload. Reuse the buffer across text deltas.
static int read_message(FILE *stream, Json *payload) {
	int type = fgetc(stream);
	char chunk[4096];
	payload->length = 0;
	while (fgets(chunk, sizeof(chunk), stream)) {
		char *end = strchr(chunk, '\n');
		if (end)
			*end = 0;
		json_print(payload, "%s", chunk);
		if (payload->failed)
			break;
		if (end)
			return type;
	}
	return EOF;
}

static char *exchange(Child *child, webui_event_t *event, const char *arg) {
	if (strpbrk(arg, "\r\n"))
		return NULL;
	char *path = settings_path("chatgpt.db");
	Json data = {0};
	json_print(&data, "[");
	json_string(&data, path);
	json_print(&data, ",%s]", arg);
	free(path);
	int failed = data.failed || send_line(child, data.data);
	while (!failed) {
		int type = read_message(child->output, &data);
		if (type == 'R')
			return json_take(&data);
		if (type == 'D')
			webui_send_raw_client(event, "chatgptDelta", data.data, data.length);
		else if (type == 'K')
			failed = unlock(child, data.data);
		else
			break;
	}
	free(data.data);
	return NULL;
}

void chatgpt_request(webui_event_t *event) {
	const char *arg = webui_get_string_at(event, 0);
	if (!arg)
		return;
	if (!strcmp(arg, "cancel")) {
		chatgpt_cancel();
		webui_return_string(event, "{}");
		return;
	}
	if (!strcmp(arg, "usage")) {
		webui_open_url("https://chatgpt.com/settings/usage");
		webui_return_string(event, "{}");
		return;
	}
	Child child = {0};
	mutex_lock(&mutex);
	if (active) {
		mutex_unlock(&mutex);
		webui_return_string(event, "{\"error\":\"ChatGPT is busy.\"}");
		return;
	}
	int started = !child_start(&child, "node", "native/chatgpt.mjs");
	if (started)
		active = &child;
	mutex_unlock(&mutex);
	if (!started) {
		webui_return_string(event, "{\"error\":\"Cannot start ChatGPT. Check Node.js (22.13 or newer).\"}");
		return;
	}
	char *reply = exchange(&child, event, arg);
	mutex_lock(&mutex);
	active = NULL;
	mutex_unlock(&mutex);
	child_wait(&child);
	webui_return_string(
	    event, reply ? reply : "{\"error\":\"ChatGPT helper failed. Check Node.js (22.13 or newer).\"}");
	free(reply);
}

#include "json_write.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>

void json_print(Json *text, const char *format, ...) {
	while (!text->failed) {
		size_t available = text->capacity - text->length;
		va_list args;
		va_start(args, format);
		int n = vsnprintf(available ? text->data + text->length : NULL, available, format, args);
		va_end(args);
		if (n < 0 || (size_t)n > SIZE_MAX - text->length - 1)
			break;
		if ((size_t)n < available) {
			text->length += n;
			return;
		}
		size_t capacity = text->length + n + 1;
		if (capacity < text->capacity * 2)
			capacity = text->capacity * 2;
		if (capacity < 1024)
			capacity = 1024;
		char *data = realloc(text->data, capacity);
		if (!data)
			break;
		text->data = data;
		text->capacity = capacity;
	}
	text->failed = 1;
}

char *json_take(Json *text) {
	char *data = text->data;
	if (text->failed) {
		free(data);
		data = NULL;
	}
	*text = (Json){0};
	return data;
}

void json_string(Json *text, const char *value) {
	json_print(text, "\"");
	const char *p = value ? value : "";
	while (*p) {
		const char *start = p;
		while ((unsigned char)*p >= 32 && *p != '"' && *p != '\\')
			++p;
		if (p != start)
			json_print(text, "%.*s", (int)(p - start), start);
		if (*p) {
			if ((unsigned char)*p < 32)
				json_print(text, "\\u%04x", (unsigned char)*p);
			else
				json_print(text, "\\%c", *p);
			++p;
		}
	}
	json_print(text, "\"");
}

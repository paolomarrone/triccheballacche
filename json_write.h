#ifndef JSON_WRITE_H
#define JSON_WRITE_H
#include <stddef.h>

typedef struct {
	char *data;
	size_t length, capacity;
	int failed;
} Json;

// Zero-initialize, then append escaped strings or formatted syntax and numbers.
void json_print(Json *json, const char *format, ...);
void json_string(Json *json, const char *value);
// Reset the writer and transfer ownership of the string. Discard partial output on failure.
char *json_take(Json *json);
#endif

#include "discovery.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

char *settings_path(const char *name) {
	const char *root = getenv("APPDATA"), *suffix = "/triccheballacche/";
	if (!root || !*root)
		return NULL;
	char *path = malloc(strlen(root) + strlen(suffix) + strlen(name) + 1);
	if (path) {
		sprintf(path, "%s%s%s", root, suffix, name);
		for (char *p = path; *p; ++p)
			if (*p == '\\')
				*p = '/';
	}
	return path;
}

#ifndef NATIVE_CHILD_H
#define NATIVE_CHILD_H
#include <stdint.h>
#include <stdio.h>

// A foreground helper. Close its input to cancel, then drain output and wait.
typedef struct {
	FILE *input, *output;
	intptr_t handle;
} Child;
int child_start(Child *child, const char *program, const char *script);
void child_wait(Child *child);
#endif

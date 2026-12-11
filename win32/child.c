#include "native/child.h"
#include "path.h"
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdlib.h>

// Wrapping a pipe transfers ownership, including on failure.
static FILE *stream(HANDLE handle, int write) {
	int fd = _open_osfhandle((intptr_t)handle, _O_BINARY | (write ? _O_WRONLY : _O_RDONLY));
	if (fd < 0) {
		CloseHandle(handle);
		return NULL;
	}
	FILE *file = _fdopen(fd, write ? "wb" : "rb");
	if (!file)
		_close(fd);
	return file;
}

int child_start(Child *child, const char *program, const char *script) {
	SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
	HANDLE in, writer, out, reader;
	if (!CreatePipe(&in, &writer, &sa, 0))
		return -1;
	if (!CreatePipe(&reader, &out, &sa, 0)) {
		CloseHandle(in);
		CloseHandle(writer);
		return -1;
	}
	STARTUPINFOW startup = {.cb = sizeof(startup),
	    .dwFlags = STARTF_USESTDHANDLES,
	    .hStdInput = in,
	    .hStdOutput = out,
	    .hStdError = GetStdHandle(STD_ERROR_HANDLE)};
	PROCESS_INFORMATION process = {0};
	char command[512];
	int size = snprintf(command, sizeof(command), "\"%s\" \"%s\"", program, script);
	wchar_t *wide = size > 0 && (size_t)size < sizeof(command) ? win32_wide(command) : NULL;
	int started = wide && SetHandleInformation(writer, HANDLE_FLAG_INHERIT, 0) &&
	    SetHandleInformation(reader, HANDLE_FLAG_INHERIT, 0) &&
	    CreateProcessW(NULL, wide, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &startup, &process);
	free(wide);
	CloseHandle(in);
	CloseHandle(out);
	if (!started) {
		CloseHandle(writer);
		CloseHandle(reader);
		return -1;
	}
	CloseHandle(process.hThread);
	child->handle = (intptr_t)process.hProcess;
	child->input = stream(writer, 1);
	child->output = stream(reader, 0);
	if (child->input && child->output)
		return 0;
	child_wait(child);
	return -1;
}

void child_wait(Child *child) {
	if (child->input)
		fclose(child->input);
	if (child->output)
		fclose(child->output);
	WaitForSingleObject((HANDLE)child->handle, INFINITE);
	CloseHandle((HANDLE)child->handle);
}

#include "analysis.h"
#include <stdio.h>
#include <stdlib.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

// One editor batch, in the same float layout as the native bridge.
int main(void) {
#ifdef _WIN32
	_setmode(_fileno(stdin), _O_BINARY);
	_setmode(_fileno(stdout), _O_BINARY);
#endif
	static float samples[64 * ANALYSIS_WINDOW];
	size_t n = fread(samples, sizeof(float) * ANALYSIS_WINDOW, 64, stdin);
	AnalysisFrame *frames = analyze_frames(samples, n);
	if (!frames)
		return 1;
	size_t written = fwrite(frames, sizeof(*frames), n, stdout);
	free(frames);
	return written != n;
}

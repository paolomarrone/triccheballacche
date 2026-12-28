#include "score_janet.h"
#include <math.h>
#include <stdio.h>

int main(int argc, char **argv) {
	for (int i = 1; i < argc; ++i) {
		Session session = {.sample_rate = 48000};
		Output output;
		float audio[4096];
		size_t frames = 2048;
		int failed = load_score(&session, &output, argv[i]) || session_play(&session, audio, &frames) || !frames;
		for (size_t j = 0; !failed && j < frames * 2; ++j)
			failed = !isfinite(audio[j]);
		if (failed)
			fprintf(stderr, "%s: %s\n", argv[i], session.error ? session.error : "Example render failed");
		session_free(&session);
		if (failed)
			return 1;
	}
	return 0;
}

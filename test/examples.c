#include "score_janet.h"
#include "script.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
	if (argc == 1) {
		char *catalog = script_library(NULL, NULL);
		if (!catalog)
			return 1;
		puts(catalog);
		free(catalog);
		return 0;
	}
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
		else {
			const Score *score = session_score(&session);
			for (int j = 0; j < score->nnodes; ++j) {
				const Node *node = score->nodes + j;
				if (node->path && node->config.id)
					printf("%s\t%s\n", argv[i], node->config.id);
			}
		}
		session_free(&session);
		if (failed)
			return 1;
	}
	return 0;
}

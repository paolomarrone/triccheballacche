#include "score_janet.h"
#include "score_view_json.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

// Run the same queries as view-json.mjs against the native score projection.
int main(int argc, char **argv) {
	assert(argc == 2 || argc == 3);
	Score session = {.sample_rate = atoi(argv[1])};
	ScoreView view;
	Output output;
	assert(!prepare_score(&session, &output, argc == 3 ? argv[2] : "test/view-score.janet", NULL, NULL, &view));
	score_free(&session);
	char op[32];
	double args[6];
	while (scanf("%31s", op) == 1) {
		for (int i = 0; i < 6; ++i)
			assert(scanf("%lf", args + i) == 1);
		Json json = {0};
		score_view_write(&json, &view, 7, op, args);
		assert(!json.failed);
		puts(json.data);
		free(json.data);
	}
	score_view_free(&view);
}

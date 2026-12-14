#ifndef ANALYSIS_H
#define ANALYSIS_H
#include <stddef.h>

enum { ANALYSIS_WINDOW = 1024 };

typedef struct {
	// Periodic Hann window, zero padded to twice its length. Bin k is at k * sample_rate / 2048 Hz.
	float power[ANALYSIS_WINDOW + 1];
	// Normalized linear autocorrelation of the unwindowed frame at integer sample lags.
	float correlation[ANALYSIS_WINDOW / 2];
} AnalysisFrame;

// Each input frame has ANALYSIS_WINDOW mono samples. The caller chooses the hop and owns the result.
AnalysisFrame *analyze_frames(const float *samples, size_t frames);
#endif

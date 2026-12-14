#include "analysis.h"
#include <math.h>
#include <stdint.h>
#include <stdlib.h>

enum { N = ANALYSIS_WINDOW, FFT = 2 * N };

typedef struct {
	double re, im;
} Complex;

// Radix-2 FFT. The power spectrum is real and even, so a second forward
// transform gives the linear autocorrelation multiplied by FFT.
static void fft(Complex *x, const Complex *roots) {
	for (unsigned i = 1, j = 0; i < FFT; ++i) {
		unsigned bit = FFT / 2;
		while (j & bit) {
			j ^= bit;
			bit >>= 1;
		}
		j |= bit;
		if (i < j) {
			Complex a = x[i];
			x[i] = x[j];
			x[j] = a;
		}
	}
	for (int half = 1; half < FFT; half *= 2) {
		for (int i = 0; i < FFT; i += 2 * half) {
			for (int j = 0; j < half; ++j) {
				Complex a = x[i + j], b = x[i + j + half], w = roots[j * (N / half)];
				double re = b.re * w.re - b.im * w.im, im = b.im * w.re + b.re * w.im;
				x[i + j] = (Complex){a.re + re, a.im + im};
				x[i + j + half] = (Complex){a.re - re, a.im - im};
			}
		}
	}
}

static double power(Complex x) {
	return x.re * x.re + x.im * x.im;
}

static void analyze(const float *samples, const Complex *roots, AnalysisFrame *out) {
	Complex x[FFT] = {0};
	double sum = 0;
	for (int i = 0; i < N; ++i)
		sum += samples[i];
	double mean = sum / N;
	for (int i = 0; i < N; ++i)
		x[i].re = samples[i] - mean;
	fft(x, roots);

	// Multiplication by a Hann window in time is a three-bin convolution
	// in frequency. With 2x padding, the side bins are two places away.
	for (int k = 0; k <= N; ++k) {
		Complex a = x[(k + FFT - 2) % FFT], b = x[k + 2];
		double re = 2 * x[k].re - a.re - b.re, im = 2 * x[k].im - a.im - b.im;
		double scale = (k == 0 || k == N) ? 0.5 / N : 1.0 / N;
		out->power[k] = (re * re + im * im) * scale * scale;
	}

	for (int i = 0; i < FFT; ++i)
		x[i] = (Complex){power(x[i]), 0};
	fft(x, roots);
	// Normalize by the energy of the two overlapping segments at each lag.
	double energy = 2 * x[0].re / FFT;
	for (int lag = 0; lag < N / 2; ++lag) {
		double r = energy > 0 ? 2 * x[lag].re / (FFT * energy) : 0;
		out->correlation[lag] = fmax(-1, fmin(1, r));
		double a = samples[lag] - mean, b = samples[N - lag - 1] - mean;
		energy -= a * a + b * b;
	}
}

AnalysisFrame *analyze_frames(const float *samples, size_t frames) {
	if (!frames || frames > SIZE_MAX / sizeof(AnalysisFrame))
		return NULL;
	AnalysisFrame *out = malloc(frames * sizeof(*out));
	if (!out)
		return NULL;
	Complex roots[N];
	for (int i = 0; i < N; ++i) {
		double phase = -3.141592653589793 * i / N;
		roots[i] = (Complex){cos(phase), sin(phase)};
	}
	for (size_t i = 0; i < frames; ++i)
		analyze(samples + i * N, roots, out + i);
	return out;
}

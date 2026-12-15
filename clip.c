#include "clip.h"
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static void little16(unsigned char *p, uint16_t n) {
	p[0] = n;
	p[1] = n >> 8;
}

static void little32(unsigned char *p, uint32_t n) {
	little16(p, n);
	little16(p + 2, n >> 16);
}

char *clip_base64(const unsigned char *bytes, size_t size) {
	static const char digits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	if (size > SIZE_MAX / 4 * 3)
		return NULL;
	char *data = malloc((size + 2) / 3 * 4 + 1);
	if (!data)
		return NULL;
	char *p = data;
	for (size_t i = 0; i < size; i += 3) {
		unsigned a = bytes[i], b = i + 1 < size ? bytes[i + 1] : 0, c = i + 2 < size ? bytes[i + 2] : 0;
		*p++ = digits[a >> 2];
		*p++ = digits[(a & 3) << 4 | b >> 4];
		*p++ = i + 1 < size ? digits[(b & 15) << 2 | c >> 6] : '=';
		*p++ = i + 2 < size ? digits[c & 63] : '=';
	}
	*p = 0;
	return data;
}

// PCM16 for the editor bridge. Encode on the control thread.
char *clip_wav(const float *samples, size_t frames, unsigned rate, unsigned channels) {
	if (channels != 1 && channels != 2)
		return NULL;
	unsigned stride = channels * 2;
	if (!rate || rate > UINT32_MAX / stride || frames > (UINT32_MAX - 44) / stride)
		return NULL;
	size_t size = 44 + frames * stride;
	unsigned char *wav = malloc(size);
	if (!wav)
		return NULL;
	memcpy(wav, "RIFF", 4);
	little32(wav + 4, size - 8);
	memcpy(wav + 8, "WAVEfmt ", 8);
	little32(wav + 16, 16);
	little16(wav + 20, 1);
	little16(wav + 22, channels);
	little32(wav + 24, rate);
	little32(wav + 28, rate * stride);
	little16(wav + 32, stride);
	little16(wav + 34, 16);
	memcpy(wav + 36, "data", 4);
	little32(wav + 40, size - 44);
	for (size_t i = 0; i < frames * channels; ++i) {
		float x = samples[i];
		int value = isfinite(x) ? (int)lrintf(fmaxf(-32768, fminf(32767, x * 32768))) : 0;
		little16(wav + 44 + 2 * i, value);
	}
	char *data = clip_base64(wav, size);
	free(wav);
	return data;
}

char *clip_render(Session *s) {
	if (!s->frames || s->frames > 4ULL * s->sample_rate)
		return NULL;
	size_t frames = s->frames;
	float *audio = malloc(frames * 2 * sizeof(float));
	if (!audio || session_render(s, audio, frames)) {
		free(audio);
		return NULL;
	}
	// Leave room for the running mix and fade out long releases.
	float peak = .1f;
	for (size_t i = 0; i < frames * 2; ++i)
		peak = fmaxf(peak, fabsf(audio[i]));
	for (size_t i = 0; i < frames; ++i) {
		float gain = .35f / peak * fminf(1.f, (frames - i - 1) * 20.f / s->sample_rate);
		audio[2 * i] *= gain;
		audio[2 * i + 1] *= gain;
	}
	char *wav = clip_wav(audio, frames, s->sample_rate, 2);
	free(audio);
	return wav;
}

#ifndef CLIP_H
#define CLIP_H
#include "session.h"

char *clip_base64(const unsigned char *bytes, size_t size);
// Caller owns the base64-encoded WAV.
char *clip_wav(const float *samples, size_t frames, unsigned rate, unsigned channels);
// Render a short preview from a separate session. The caller owns the WAV.
char *clip_render(Session *s);
#endif

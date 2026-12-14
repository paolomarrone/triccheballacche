#ifndef NATIVE_MICROPHONE_H
#define NATIVE_MICROPHONE_H
#include "audio.h"
#include <stdatomic.h>

typedef struct {
	ma_device input;
	int open;
	float *samples;
	atomic_uint count;
} Microphone;

// Desktop only. Poll on the GUI thread to close the device at the time limit.
int microphone_start(Microphone *mic);
void microphone_poll(Microphone *mic);
// Return an owned base64 WAV when saving, otherwise discard the recording.
char *microphone_stop(Microphone *mic, int save);
#endif

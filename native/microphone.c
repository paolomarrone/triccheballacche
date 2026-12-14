#include "microphone.h"
#include "clip.h"
#include <stdlib.h>
#include <string.h>

enum { MIC_RATE = 24000, MIC_LIMIT = MIC_RATE * 60 };

static void record(ma_device *device, void *out, const void *in, ma_uint32 frames) {
	(void)out;
	Microphone *mic = device->pUserData;
	unsigned n = atomic_load(&mic->count);
	if (frames > MIC_LIMIT - n)
		frames = MIC_LIMIT - n;
	if (frames && in) {
		memcpy(mic->samples + n, in, frames * sizeof(float));
		atomic_store(&mic->count, n + frames);
	}
}

static void close_input(Microphone *mic) {
	if (mic->open) {
		ma_device_uninit(&mic->input);
		mic->open = 0;
	}
}

void microphone_poll(Microphone *mic) {
	if (mic->open && atomic_load(&mic->count) == MIC_LIMIT)
		close_input(mic);
}

char *microphone_stop(Microphone *mic, int save) {
	close_input(mic);
	unsigned n = atomic_exchange(&mic->count, 0);
	char *wav = save && n ? clip_wav(mic->samples, n, MIC_RATE, 1) : NULL;
	free(mic->samples);
	mic->samples = NULL;
	return wav;
}

int microphone_start(Microphone *mic) {
	microphone_stop(mic, 0);
	mic->samples = malloc(MIC_LIMIT * sizeof(float));
	ma_device_config config = ma_device_config_init(ma_device_type_capture);
	config.capture.format = ma_format_f32;
	config.capture.channels = 1;
	config.sampleRate = MIC_RATE;
	config.dataCallback = record;
	config.pUserData = mic;
	if (mic->samples && ma_device_init(NULL, &config, &mic->input) == MA_SUCCESS) {
		mic->open = 1;
		if (ma_device_start(&mic->input) == MA_SUCCESS)
			return 0;
	}
	microphone_stop(mic, 0);
	return -1;
}

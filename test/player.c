#include "player.h"
#include "host/dsp_internal.h"
#include "score_view_json.h"
#include "platform.h"
#include "host/platform.h"
#include <assert.h>
#include <math.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// Replace only device I/O: use the real player, CLI, Janet, DSP, mixer and WAV exporter.
static ma_result device_init(ma_context *, const ma_device_config *, ma_device *);
static ma_result device_start(ma_device *);
static ma_result device_stop(ma_device *);
static void device_free(ma_device *);
static ma_bool32 device_started(const ma_device *);
static void tick(unsigned milliseconds);
#define ma_device_init device_init
#define ma_device_start device_start
#define ma_device_stop device_stop
#define ma_device_uninit device_free
#define ma_device_is_started device_started
#define host_sleep tick
#include "../player.c"
#include "../native/microphone.c"
#define main cli_main
#include "../native/cli.c"
#undef main
#undef host_sleep
#undef ma_device_is_started
#undef ma_device_uninit
#undef ma_device_start
#undef ma_device_stop
#undef ma_device_init

enum { NORMAL, INIT_FAIL, START_FAIL, INTERRUPT, DISCONNECT, STOP_FAIL };
static int mode, opened, closed, started;
static ma_device *device;
static size_t emitted, expected_frames, queue_frames;
static float *expected;

static ma_result device_init(ma_context *context, const ma_device_config *config, ma_device *out) {
	assert(!context && !device);
	if (config->deviceType == ma_device_type_capture) {
		assert(config->capture.channels == 1 && config->capture.format == ma_format_f32);
		*out = (ma_device){.type = config->deviceType, .pUserData = config->pUserData, .onData = config->dataCallback};
		device = out;
		++opened;
		return MA_SUCCESS;
	}
	assert(config->deviceType == ma_device_type_playback && config->playback.format == ma_format_f32);
	assert(config->playback.channels == 2 && config->noClip && config->noFixedSizedCallback);
	if (mode == INIT_FAIL)
		return MA_NO_DEVICE;
	*out = (ma_device){.pUserData = config->pUserData, .onData = config->dataCallback};
	out->playback.internalSampleRate = 48000;
	out->playback.internalPeriodSizeInFrames = 128;
	out->playback.internalPeriods = 3;
	queue_frames = (384ULL * config->sampleRate + 47999) / 48000;
	device = out;
	emitted = 0;
	++opened;
	return MA_SUCCESS;
}

static ma_result device_start(ma_device *p) {
	assert(p == device);
	if (mode == START_FAIL)
		return MA_ERROR;
	started = 1;
	return MA_SUCCESS;
}

static ma_result device_stop(ma_device *p) {
	assert(p == device);
	if (mode == STOP_FAIL)
		return MA_ERROR;
	started = 0;
	return MA_SUCCESS;
}

static void pump(size_t frames) {
	float audio[8192];
	assert(frames <= 4096);
	for (size_t i = 0; i < frames * 2; ++i)
		audio[i] = 123;
	device->onData(device, audio, NULL, (ma_uint32)frames);
	Player *player = device->pUserData;
	assert(player_time(player) == (double)player->session->time / player->session->sample_rate);
	if (expected)
		for (size_t i = 0; i < frames * 2; ++i) {
			size_t index = emitted * 2 + i;
			assert(audio[i] == (index < expected_frames * 2 ? expected[index] : 0));
		}
	emitted += frames;
}

static void device_free(ma_device *p) {
	assert(p == device);
	if (device->type == ma_device_type_capture) {
		device = NULL;
		started = 0;
		++closed;
		return;
	}
	Player *player = p->pUserData;
	Session *s = player->session;
	assert(s->audio && s->nnodes && s->nodes[0].dsp[0].dsp);
	// A callback that arrives during teardown must neither render nor access freed DSPs.
	size_t time = s->time;
	float audio[2] = {123, 123};
	p->onData(p, audio, NULL, 1);
	assert(s->time == time && audio[0] == 0 && audio[1] == 0);
	device = NULL;
	started = 0;
	++closed;
}

static ma_bool32 device_started(const ma_device *p) {
	assert(p == device);
	return started;
}

static void tick(unsigned milliseconds) {
	(void)milliseconds;
	if (mode == INTERRUPT)
		raise(SIGINT);
	else if (mode == DISCONNECT)
		started = 0;
	else
		pump(128);
}

static void reference(const char *path, unsigned rate) {
	Session s = {.sample_rate = rate};
	Output output;
	assert(!load_score(&s, &output, path));
	expected_frames = s.frames;
	// Playback uses the mix before export normalization or PCM16 conversion.
	assert(!write_score(&s, &(Output){0}, "build/test/player-reference.wav"));
	session_free(&s);
	FILE *file = fopen("build/test/player-reference.wav", "rb");
	unsigned char header[44];
	assert(file && fread(header, 1, sizeof(header), file) == sizeof(header));
	assert(header[20] == 3 && header[22] == 2 && header[34] == 32);
	free(expected);
	expected = malloc(expected_frames * 2 * sizeof(float));
	assert(expected && fread(expected, sizeof(float) * 2, expected_frames, file) == expected_frames);
	assert(fgetc(file) == EOF && !fclose(file));
	assert(!unlink("build/test/player-reference.wav"));
}

static void test_pcm(void) {
	const char *paths[] = {"test/playback.janet", "test/schedule.janet"};
	const unsigned rates[] = {44100, 48000};
	const size_t blocks[] = {1, 17, 128, 511, 4096};
	for (size_t i = 0; i < 2; ++i)
		for (size_t j = 0; j < 2; ++j) {
			reference(paths[i], rates[j]);
			Session s = {.sample_rate = rates[j]};
			Output output;
			assert(!load_score(&s, &output, paths[i]));
			Player *p = player_new(&s);
			assert(p && !player_start(p));
			for (size_t block = 0; !player_status(p); ++block) {
				assert(block < 1000);
				// A short final block must not hide a truncated tail behind a large silent buffer.
				pump(i == 0 ? 128 : blocks[block % 5]);
			}
			assert(player_status(p) == 1 && s.time == s.frames);
			assert(emitted >= s.frames + queue_frames); // Last audio must leave the simulated device queue.
			assert(player_start(p));
			pump(128); // Every subsequent callback stays silent.
			DSP *original = s.nodes[0].dsp[0].dsp;
			int devices = opened;
			assert(!setenv("PERONE_TEST_FAIL", "alloc", 1));
			for (int pass = 0; pass < 3; ++pass) {
				assert(!player_pause(p) && !started);
				watch_dsp(original, 1);
				edit_dsp(original, 1, .9f);
				session_sync(&s); // UI edits also work with the audio callback stopped.
				double value;
				assert(read_dsp(original, 1, &value) && value == .9f);
				edit_dsp(original, 1, .8f); // A queued gesture must not override the prepared defaults.
				assert(!player_seek(p, 0) && !s.time && !player_time(p));
				assert(read_dsp(original, 1, &value) && value == s.nodes[0].dsp[0].config.parameters[1].value);
				assert(s.nodes[0].dsp[0].dsp == original && opened == devices);
				emitted = 0;
				assert(!player_start(p));
				pump(128);
				if (!pass)
					continue; // Restart with notes and effect history still active.
				for (size_t block = 0; !player_status(p); ++block) {
					assert(block < 1000);
					pump(blocks[block % 5]);
				}
				assert(player_status(p) == 1 && emitted >= s.frames + queue_frames);
			}
			assert(!unsetenv("PERONE_TEST_FAIL"));
			player_free(p);
			session_free(&s);
		}
	free(expected);
	expected = NULL;
	puts("OK: native PCM matches WAV at 44.1/48 kHz, including partial/full replay without DSP/device allocation");
}

static void test_monitoring(void) {
	Session s = {0};
	Output output;
	assert(!load_score(&s, &output, "test/playback.janet"));
	Player *p = player_new(&s);
	assert(p && !player_active(p) && !player_monitor(p));
	DSP *dsp = s.nodes[0].dsp[0].dsp;
	pump(128);
	assert(player_active(p) && player_status(p) == 2 && !player_position(p) && player_clock(p) == 128);
	assert(!player_start(p));
	pump(128);
	assert(player_position(p) == 128 && player_clock(p) == 256);
	assert(!player_monitor(p) && !player_start(p) && !player_status(p));
	assert(!player_pause(p) && !player_monitor(p));
	pump(128);
	assert(player_position(p) == 128 && player_clock(p) == 384);
	assert(s.nodes[0].dsp[0].dsp == dsp);
	assert(!player_start(p));
	while (!player_status(p))
		pump(128);
	assert(player_status(p) == 1 && player_active(p));
	uint64_t clock = player_clock(p);
	pump(128);
	assert(player_clock(p) == clock + 128 && player_position(p) == s.frames);
	assert(!player_pause(p));
	clock = player_clock(p);
	pump(128);
	assert(!player_active(p) && player_clock(p) == clock);
	assert(!player_seek(p, 0) && !player_position(p) && player_clock(p) == clock);
	player_free(p);
	session_free(&s);
	puts("OK: independent engine/transport, continuous clock, monitoring after completion and retained DSPs");
}

static void test_lifecycle(void) {
	Session s = {0};
	Output output;
	assert(!player_new(&s) && s.error);
	assert(!load_score(&s, &output, "test/playback.janet"));
	mode = INIT_FAIL;
	assert(!player_new(&s) && s.error && !device);
	mode = START_FAIL;
	Player *p = player_new(&s);
	assert(p && player_start(p) && s.error && !s.time);
	assert(player_monitor(p) && !player_active(p) && player_status(p) == 2);
	player_free(p);
	mode = NORMAL;
	p = player_new(&s);
	assert(p);
	player_stop(p);
	player_stop(p);
	pump(128);
	assert(player_status(p) == 2 && !s.time && !player_start(p));
	player_free(p);
	p = player_new(&s);
	assert(p && !player_start(p));
	pump(128);
	size_t time = s.time;
	assert(time == 128);
	player_stop(p);
	pump(128);
	assert(s.time == time && player_status(p) == 2 && !player_start(p));
	mode = STOP_FAIL;
	assert(player_pause(p) && s.error);
	player_free(p);
	mode = NORMAL;
	session_free(&s);
	assert(!load_score(&s, &output, "test/playback.janet"));
	p = player_new(&s);
	assert(p && !player_start(p));
	s.nodes[session_score(&s)->tracks[0].mixer].values[0] = INFINITY;
	float audio[256];
	device->onData(device, audio, NULL, 128);
	assert(player_status(p) == -1 && s.error);
	assert(player_monitor(p) && player_status(p) == -1 && !player_active(p));
	for (size_t i = 0; i < 256; ++i)
		assert(audio[i] == 0);
	player_free(p);
	s.time = 1;
	p = player_new(&s);
	assert(p && player_time(p) == 1.0 / s.sample_rate);
	player_free(p);
	session_free(&s);
	player_free(NULL);
	assert(opened == closed);
	puts("OK: player validation, init/start/render failures, stop and device-before-session cleanup");
}

static void test_live_clock(void) {
	const unsigned rates[] = {44100, 96000};
	for (size_t i = 0; i < sizeof(rates) / sizeof(*rates); ++i) {
		Session s = {.sample_rate = rates[i]};
		Score next = {.sample_rate = rates[i]};
		Score initial = {.sample_rate = rates[i]};
		ScoreView view, next_view;
		Transport transport = {0};
		Output output;
		assert(!prepare_score(&initial, &output, "test/sequence.janet", NULL, NULL, &view));
		assert(!session_activate(&s, &initial));
		assert(!prepare_score(&next, &output, "test/sequence.janet", NULL, NULL, &next_view));
		Player *p = player_new(&s);
		assert(p);
		transport_attach(&transport, &s, &view);
		transport_started(&transport);
		assert(!view.nnodes && transport.revision == 1 && transport.control_revision == 1);
		DSP *dsp = s.nodes[0].dsp[0].dsp;
		uint64_t position = rates[i] * 165 / 100;
		atomic_store(&p->position, position);
		double bpm = next.sequence.bpm;
		next.sequence.bpm += 1;
		assert(transport_update(&transport, &next, &next_view, player_position(p)));
		assert(next.nnodes && next_view.nnodes && !transport.queued.nnodes && transport.playing);
		next.sequence.bpm = bpm;
		assert(!transport_update(&transport, &next, &next_view, player_position(p)));
		assert(!next.nnodes && !next_view.nnodes && transport.queued.nnodes);
		assert(s.pending->at == sequence_boundary(&session_score(&s)->sequence, rates[i], position + rates[i] / 10));
		assert(!transport_collect(&transport) && transport.revision == 1);
		assert(!player_pause(p));
		transport_stopped(&transport);
		assert(!s.pending && !transport.queued.nnodes && transport.revision == 1);
		assert(!transport.playing && s.nodes[0].dsp[0].dsp == dsp);

		// Stop on either side of an audio boundary must keep the matching projection.
		for (int collect = 0; collect < 2; ++collect) {
			assert(!player_start(p));
			transport_started(&transport);
			next.sample_rate = rates[i];
			assert(!prepare_score(&next, &output, "test/sequence.janet", NULL, NULL, &next_view));
			assert(!transport_update(&transport, &next, &next_view, player_position(p)));
			uint64_t boundary = s.pending->at;
			while (s.time <= boundary)
				pump(s.time + 4096 <= boundary ? 4096 : boundary - s.time + 1);
			assert(transport.revision == (unsigned)collect + 1 && transport.queued.nnodes);
			if (collect)
				assert(transport_collect(&transport));
			assert(!player_pause(p));
			transport_stopped(&transport);
			assert(transport.revision == (unsigned)collect + 2 && transport.control_revision == 1);
			assert(!transport.queued.nnodes && !s.retired && !s.pending && s.nodes[0].dsp[0].dsp == dsp);
			assert(transport.view.active_from < (double)boundary / rates[i] &&
			    transport.view.active_from > (double)(boundary - 1) / rates[i]);
			assert(transport.time == player_time(p));
		}
		assert(!player_seek(p, .25));
		transport_seeked(&transport);
		assert(transport.time == .25 && transport.view.active_from == 0);
		assert(transport_loop(&transport, .25, .25, 1));
		assert(transport_loop(&transport, 0, 0, 1));
		assert(transport_loop(&transport, .25, .25, 0));
		assert(transport_loop(&transport, .25, INFINITY, 1));
		assert(!transport_loop(&transport, .25, .5, 1));
		assert(!player_start(p));
		transport_started(&transport);
		uint64_t end = rates[i] / 2;
		while (s.time + 4096 < end)
			pump(4096);
		pump(end - s.time);
		assert(player_time(p) == .25 && player_status(p) == 0);
		assert(!player_pause(p));
		transport_stopped(&transport);
		assert(transport.looping && transport.time == .25);
		assert(!player_seek(p, .5));
		transport_seeked(&transport);
		assert(!transport.looping && transport.loop_from == .25 && transport.loop_to == .5);
		assert(!transport_loop(&transport, 0, 0, 0));
		assert(!transport.looping && !transport.loop_from && !transport.loop_to);
		Json json = {0};
		transport_write(&json, &transport, "status", 123, NULL);
		char *state = json_take(&json);
		assert(state && strstr(state, "\"time\":0.5") && strstr(state, "\"playing\":false"));
		free(state);
		player_free(p);
		transport_detach(&transport);
		session_free(&s);
		assert(!transport.session && !transport.playing && transport.view.nnodes);
		transport_write(&json, &transport, "score", 0, NULL);
		state = json_take(&json);
		assert(state && strstr(state, "\"prepared\":false") && strstr(state, "\"revision\":3"));
		free(state);
		transport_clear(&transport);
		assert(!transport.loop_from && !transport.loop_to);
		assert(!transport.session && !transport.view.nnodes && !transport.queued.nnodes && transport.time == 0);
		assert(transport.revision == 4 && transport.control_revision == 4);
		transport_write(&json, &transport, "score", 0, NULL);
		state = json_take(&json);
		assert(state && strstr(state, "\"nodes\":[]") && strstr(state, "\"tracks\":[]"));
		free(state);
		// A fresh session advances both revisions, even though its audio counter starts at zero.
		initial.sample_rate = rates[i];
		assert(!prepare_score(&initial, &output, "test/sequence.janet", NULL, NULL, &view));
		assert(!session_activate(&s, &initial));
		transport_attach(&transport, &s, &view);
		transport_started(&transport);
		assert(transport.revision == 5 && transport.control_revision == 5 && transport.time == 0);
		transport_stopped(&transport);
		transport_detach(&transport);
		session_free(&s);
		transport_free(&transport);
		score_free(&next);
		score_free(&initial);
		score_view_free(&next_view);
	}
	puts(
	    "OK: shared transport, sample clock, failed revisions, boundary adoption, cancellation, seek and session replacement");
}

static void test_transport(void) {
	reference("test/playback.janet", 48000);
	Session s = {.sample_rate = 48000};
	Output output;
	assert(!load_score(&s, &output, "test/playback.janet"));
	Player *p = player_new(&s);
	assert(p && !player_start(p));
	pump(256);
	assert(player_seek(p, .01) && s.time == 256); // Seeking requires a quiesced callback.
	assert(!player_pause(p));
	float silence[32];
	device->onData(device, silence, NULL, 16);
	for (int i = 0; i < 32; ++i)
		assert(silence[i] == 0);
	assert(s.time == 256);
	mode = START_FAIL;
	assert(player_start(p) && player_status(p) == 2 && s.time == 256);
	mode = NORMAL;
	assert(!player_start(p));
	pump(256); // Resume must preserve the effect's accumulated state, matching uninterrupted PCM.
	free(expected);
	expected = NULL;
	assert(!player_pause(p));
	const double invalid[] = {-1, NAN, INFINITY, 1, 0x1p53};
	for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i)
		assert(player_seek(p, invalid[i]) && s.time == 512 && player_status(p) == 2);
	assert(!player_seek(p, .015) && s.time == 720 && player_time(p) == .015 && player_status(p) == 2);
	assert(p->tail == p->latency && !player_start(p));
	pump(16);
	assert(!player_pause(p) && !player_seek(p, 0) && !s.time);
	player_free(p);
	session_free(&s);
	puts("OK: Stop/Play preserves DSP history; seek publishes the sample clock and rejects invalid positions");
}

static void test_cli(void) {
	char *args[] = {"cli", "--play", "test/playback.janet", "48000"};
	reference(args[2], 48000);
	assert(!cli_main(4, args) && emitted >= expected_frames + queue_frames);
	free(expected);
	expected = NULL;
	for (mode = INIT_FAIL; mode <= DISCONNECT; ++mode)
		assert(!!cli_main(3, args) == (mode != INTERRUPT));
	mode = NORMAL;
	int before = opened;
	args[3] = "bad-rate";
	assert(cli_main(4, args));
	assert(cli_main(2, args));
	char path[] = "build/test/player-score-XXXXXX";
	int fd = mkstemp(path);
	FILE *file = fdopen(fd, "w");
	assert(fd >= 0 && file);
	assert(fputs("(def s (daw/plugin \"build/test/fixture.perone\" {:gain 0.25})) (daw/output (daw/track s)) "
	             "(daw/end 0.05003 {:format :pcm16 :normalize 0.9})",
	           file) >= 0);
	assert(!fclose(file));
	args[2] = path;
	reference(path, 44100);
	assert(!cli_main(3, args) && emitted >= expected_frames + queue_frames);
	free(expected);
	expected = NULL;
	assert(!unlink(path));
	assert(cli_main(3, args)); // Missing score also fails before opening a device.
	assert(opened == before + 1 && opened == closed);
	signal(SIGINT, SIG_DFL);
	signal(SIGTERM, SIG_DFL);
	puts("OK: --play CLI, rate/argument validation, export-only options, cancellation and device errors");
}

static void test_microphone(void) {
	Microphone mic = {0};
	mode = START_FAIL;
	assert(microphone_start(&mic) && !device && !mic.samples);
	mode = NORMAL;
	assert(!microphone_start(&mic));
	float samples[] = {0, 0.25f, -0.5f};
	assert(!clip_base64(NULL, SIZE_MAX));
	assert(!clip_wav(samples, SIZE_MAX, MIC_RATE, 1));
	assert(!clip_wav(samples, 3, UINT32_MAX, 1));
	device->onData(device, NULL, samples, 3);
	assert(mic.count == 3 && !memcmp(mic.samples, samples, sizeof(samples)));
	char *wav = microphone_stop(&mic, 1);
	assert(wav && !strncmp(wav, "UklGR", 5) && !device && !mic.samples);
	free(wav);
	assert(!microphone_start(&mic));
	mic.count = MIC_LIMIT - 1;
	device->onData(device, NULL, samples, 3);
	microphone_poll(&mic);
	assert(!device && mic.count == MIC_LIMIT);
	assert(!microphone_stop(&mic, 0) && !mic.samples && opened == closed);
	puts("OK: microphone input, WAV, start failure, time limit and release");
}

int main(void) {
	test_microphone();
	test_pcm();
	test_monitoring();
	test_lifecycle();
	test_live_clock();
	test_transport();
	test_cli();
	return 0;
}

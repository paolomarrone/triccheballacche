#include "host/dsp_internal.h"
#include "script.h"
#include "platform.h"
#include <assert.h>
#include <math.h>
#include <limits.h>
#include "native/thread.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void *produce(void *arg) {
	Messages *q = arg;
	for (unsigned i = 0; i < 100000; ++i)
		while (message_push(q, sizeof(i), &i))
			thread_yield();
	return NULL;
}

static void test_messages(void) {
	Messages q = {.limit = sizeof(unsigned)};
	q.data = malloc(MESSAGE_SLOTS * q.limit);
	assert(q.data);
	unsigned value;
	size_t size;
	assert(!message_pop(&q, &size, &value));
	assert(message_push(&q, q.limit + 1, &value));
	for (unsigned i = 0; i < MESSAGE_SLOTS; ++i)
		assert(!message_push(&q, sizeof(i), &i));
	assert(message_push(&q, 0, NULL));
	for (unsigned i = 0; i < MESSAGE_SLOTS; ++i) {
		assert(message_pop(&q, &size, &value));
		assert(size == sizeof(value) && value == i);
	}
	assert(!message_push(&q, 0, NULL));
	assert(message_pop(&q, &size, &value) && size == 0);
	// Cross both the ring boundary and unsigned counter wrap with a concurrent producer.
	atomic_store(&q.read, UINT_MAX - 20);
	atomic_store(&q.write, UINT_MAX - 20);
	Thread thread;
	assert(!thread_start(&thread, produce, &q));
	for (unsigned i = 0; i < 100000; ++i) {
		while (!message_pop(&q, &size, &value))
			thread_yield();
		assert(size == sizeof(value) && value == i);
	}
	thread_join(thread);
	free(q.data);
	puts("OK: message bounds, full/empty queues, zero-length messages, FIFO and concurrent counter wrap");
}

typedef struct {
	float values[2], at_message[2];
	unsigned indices[8], messages[2], parameters, count;
	atomic_int *gate;
} Controls;

static void control_parameter(DSP *dsp, size_t index, double value) {
	Controls *c = dsp->instance;
	c->indices[c->parameters++] = index;
	c->values[index] = value;
	if (c->gate) {
		atomic_store(c->gate, 1);
		while (atomic_load(c->gate) == 1)
			thread_yield();
	}
}

static void control_message(DSP *dsp, size_t size, const void *data) {
	Controls *c = dsp->instance;
	assert(size == sizeof(unsigned) && c->count < 2);
	memcpy(c->messages + c->count, data, size);
	c->at_message[c->count++] = c->values[0];
}

static void *apply_control(void *arg) {
	sync_dsp(arg, NULL, NULL);
	return NULL;
}

static void test_controls(void) {
	const DspOps api = {.set = control_parameter, .message = control_message};
	Controls left = {0}, right = {0};
	unsigned data[MESSAGE_SLOTS], first = 7, second = 8;
	DSP a = {.ops = &api,
	    .requested = (atomic_uint[2]){0},
	    .applied = (atomic_uint[2]){0},
	    .wanted = (_Atomic double[2]){0},
	    .values = (_Atomic double[2]){0},
	    .instance = &left,
	    .config = {.nparams = 2},
	    .to_dsp = {.limit = sizeof(unsigned), .data = (unsigned char *)data}};
	DSP b = {.ops = &api, .instance = &right, .values = (_Atomic double[2]){0}};
	watch_dsp(&a, 1);
	// Messages are FIFO, but all pending parameter values precede them, regardless of submission order.
	assert(!send_dsp(&a, sizeof(first), &first));
	edit_dsp(&a, 1, 30);
	edit_dsp(&a, 0, 1);
	edit_dsp(&a, 0, 2);
	assert(!send_dsp(&a, sizeof(second), &second));
	edit_dsp(&a, 0, 3);
	double value;
	assert(!left.parameters && !left.count && !read_dsp(&a, 0, &value) && value == 3);
	sync_dsp(&a, &b, NULL);
	assert(read_dsp(&a, 0, &value) && value == 3);
	for (int i = 0; i < 2; ++i) {
		Controls *c = i ? &right : &left;
		assert(c->parameters == 2 && c->indices[0] == 0 && c->indices[1] == 1);
		assert(c->values[0] == 3 && c->values[1] == 30 && c->count == 2);
		assert(c->messages[0] == first && c->messages[1] == second);
		assert(c->at_message[0] == 3 && c->at_message[1] == 3);
	}
	// Pause the audio thread inside the setter: no stale acknowledgement, and a newer edit survives.
	atomic_int gate = 0;
	left.gate = &gate;
	atomic_store(&a.requested[0], UINT_MAX);
	atomic_store(&a.applied[0], UINT_MAX);
	edit_dsp(&a, 0, 4);
	Thread thread;
	assert(!thread_start(&thread, apply_control, &a));
	while (!atomic_load(&gate))
		thread_yield();
	assert(!read_dsp(&a, 0, &value));
	edit_dsp(&a, 0, 5);
	atomic_store(&gate, 2);
	thread_join(thread);
	assert(left.values[0] == 4 && !read_dsp(&a, 0, &value));
	left.gate = NULL;
	sync_dsp(&a, &b, NULL);
	assert(read_dsp(&a, 0, &value) && value == 5 && right.values[0] == 5);
	unsigned applied = left.parameters;
	sync_dsp(&a, &b, NULL);
	assert(left.parameters == applied);
	watch_dsp(&a, 0);
	puts("OK: latest parameter values, message order, stereo edits, concurrent acknowledgement and counter wrap");
}

static int mock_process(DSP *dsp, const float **in, float **out, size_t n, const ProcessTime *time) {
	(void)time;
	for (size_t i = 0; i < n; ++i)
		out[0][i] = in[0][i] + *(float *)dsp->instance;
	return 0;
}

static void mock_param(DSP *dsp, size_t index, double v) {
	(void)index;
	*(float *)dsp->instance = v;
}

static void test_mono_adapter(void) {
	float value = 3, out[8195] = {123};
	out[8194] = 123;
	const DspOps api = {.process = mock_process};
	DSP dsp = {.ops = &api, .instance = &value};
	Plugin e = {.dsp = &dsp, .sample_rate = 48000, .config = {.input = 1, .inputs = 1, .output = 1}};
	render_plugin(&e, out + 1, NULL, 8193, NULL, NULL);
	for (int i = 0; i < 8193; ++i)
		assert(out[i + 1] == 3);
	assert(out[0] == 123 && out[8194] == 123);
	puts("OK: mono adapter, silent input, large buffers and output bounds");
}

static int stereo_process(DSP *dsp, const float **in, float **out, size_t n, const ProcessTime *time) {
	(void)time;
	for (size_t i = 0; i < n; ++i) {
		out[0][i] = in[0][i] + *(float *)dsp->instance;
		out[1][i] = in[1][i] - *(float *)dsp->instance;
	}
	return 0;
}

static void test_stereo_adapter(void) {
	enum { FRAMES = 8193 };

	float value = 4, input[FRAMES * 2], out[FRAMES * 2 + 2], split[FRAMES * 2];
	for (int i = 0; i < FRAMES; ++i) {
		input[2 * i] = i;
		input[2 * i + 1] = -2 * i;
	}
	const DspOps api = {.process = stereo_process, .set = mock_param};
	DSP dsp = {.ops = &api, .instance = &value};
	PluginConfig config = {.input = 2, .inputs = 2, .output = 2, .midi = -1};
	Plugin e = {.dsp = &dsp, .sample_rate = 48000, .config = config};
	out[0] = out[FRAMES * 2 + 1] = 123;
	render_plugin(&e, out + 1, input, FRAMES, NULL, NULL);
	assert(out[0] == 123 && out[FRAMES * 2 + 1] == 123);
	for (size_t i = 0; i < FRAMES;) {
		size_t n = FRAMES - i < 43 ? FRAMES - i : 43;
		render_plugin(&e, split + 2 * i, input + 2 * i, n, NULL, NULL);
		i += n;
	}
	for (int i = 0; i < FRAMES; ++i) {
		float v = 4;
		assert(out[2 * i + 1] == i + v && out[2 * i + 2] == -2 * i - v);
		assert(split[2 * i] == out[2 * i + 1] && split[2 * i + 1] == out[2 * i + 2]);
	}
	render_plugin(&e, split, NULL, 3, NULL, NULL);
	for (int i = 0; i < 3; ++i)
		assert(split[2 * i] == 4 && split[2 * i + 1] == -4);
	puts("OK: stereo channel separation, large buffers, block invariance and silent input");
}

static int disconnected_process(DSP *dsp, const float **in, float **out, size_t n, const ProcessTime *time) {
	assert(!in[0] && !in[3]);
	return stereo_process(dsp, in + 1, out, n, time);
}

static void test_disconnected_inputs(void) {
	float value = 1, in[] = {2, 3, 4, 5}, out[4];
	const DspOps api = {.process = disconnected_process};
	DSP dsp = {.ops = &api, .instance = &value};
	PluginConfig config = {.input = 2, .output = 2, .inputs = 4, .input_offset = 1, .midi = -1};
	Plugin e = {.dsp = &dsp, .sample_rate = 48000, .config = config};
	render_plugin(&e, out, in, 2, NULL, NULL);
	assert(out[0] == 3 && out[1] == 2 && out[2] == 5 && out[3] == 4);
	render_plugin(&e, out, NULL, 2, NULL, NULL);
	assert(out[0] == 1 && out[1] == -1);
	puts("OK: disconnected optional inputs preserve flattened bus positions");
}

typedef struct {
	uint64_t frame;
	int messages, fail;
} Clock;
static void clock_midi(DSP *dsp, size_t bus, const uint8_t *data, size_t size) {
	Clock *clock = dsp->instance;
	assert(!bus && size == 3 && data[0] == 0xb0);
	++clock->messages;
}
static int clock_process(DSP *dsp, const float **in, float **out, size_t frames, const ProcessTime *time) {
	(void)in;
	(void)out;
	Clock *clock = dsp->instance;
	uint64_t offset = time->playing ? clock->frame : 0;
	assert(time->frame == 24000 + offset);
	assert(fabs(time->beat - (1 + (double)offset / 24000)) < 1e-12);
	clock->frame += frames;
	return clock->fail;
}
static void test_render_clock(void) {
	Clock clock = {0};
	const DspOps api = {.process = clock_process, .midi = clock_midi};
	DSP dsp = {.ops = &api};
	dsp.instance = &clock;
	Plugin plugin = {.dsp = &dsp, .sample_rate = 48000, .time = {.frame = 24000, .beat = 1, .bpm = 120, .playing = 1}};
	MidiBuffer messages = {0};
	assert(!midi_add(&messages, 7, (uint8_t[]){0xb0, 1, 20}, 3));
	assert(!midi_add(&messages, 520, (uint8_t[]){0xb0, 1, 60}, 3));
	assert(!render_plugin(&plugin, NULL, NULL, 1025, &messages, NULL));
	assert(clock.frame == 1025 && clock.messages == 2 && plugin.time.frame == 24000 && plugin.time.beat == 1);
	clock = (Clock){0};
	plugin.time.playing = 0;
	assert(!render_plugin(&plugin, NULL, NULL, 1025, &messages, NULL));
	assert(clock.frame == 1025 && clock.messages == 2);
	clock = (Clock){.fail = 1};
	assert(render_plugin(&plugin, NULL, NULL, 1025, &messages, NULL) == -1);
	assert(plugin.time.frame == 24000 && plugin.time.beat == 1);
	puts("OK: audio/MIDI sub-block clocks and failed renders preserve the caller's transport");
}

static void test_lifecycle(void) {
	const char *path = "build/test/fixture.perone";
	const char *stages[] = {"alloc", "init", "memory", "abi", "function"};
	for (size_t i = 0; i < sizeof(stages) / sizeof(*stages); ++i) {
		assert(!setenv("PERONE_TEST_FAIL", stages[i], 1));
		Plugin e = {0};
		assert(open_bundle(&e, path, DEFAULT_SAMPLE_RATE) < 0);
		assert(!e.dsp);
		close_plugin(&e);
	}
	assert(!unsetenv("PERONE_TEST_FAIL"));
	Plugin e = {0};
	assert(!open_bundle(&e, path, DEFAULT_SAMPLE_RATE));
	DSP *original = e.dsp;
	assert(open_bundle(&e, path, DEFAULT_SAMPLE_RATE) < 0 && e.dsp == original);
	assert(e.config.nparams == 3 && (e.config.parameters[0].flags & PARAM_OUTPUT));
	float out[6];
	render_plugin(&e, out, NULL, 3, NULL, NULL);
	assert(out[0] == .5f && out[1] == -.5f);
	watch_dsp(e.dsp, 1);
	sync_dsp(e.dsp, NULL, NULL);
	double current;
	assert(read_dsp(e.dsp, 0, &current) && current == .5f);
	close_plugin(&e);
	puts("OK: Perone allocation/init/memory/ABI failures, cleanup, callbacks and output-first defaults");
}

static void test_notifications(void) {
	Plugin e = {0};
	PluginConfig config;
	char *binary;
	assert(!read_bundle("build/test/fixture.perone", &binary, &config, NULL));
	config.to_ui = config.to_dsp = 16;
	assert(!open_plugin(&e, binary, &config, DEFAULT_SAMPLE_RATE));
	plugin_config_free(&config);
	free(binary);
	DSP *dsp = e.dsp;
	unsigned char sent = 7, received[16];
	size_t size;
	float audio[2];
	double value;
	watch_dsp(dsp, 1);
	for (int i = 0; i <= MESSAGE_SLOTS; ++i) {
		assert(!send_dsp(dsp, 1, &sent));
		sync_dsp(dsp, NULL, NULL);
		render_plugin(&e, audio, NULL, 1, NULL, NULL);
	}
	assert(receive_dsp(dsp, &size, received) == -1);
	watch_dsp(dsp, 0);
	watch_dsp(dsp, 1);
	assert(!receive_dsp(dsp, &size, received));
	assert(!send_dsp(dsp, 1, &sent));
	sync_dsp(dsp, NULL, NULL);
	render_plugin(&e, audio, NULL, 1, NULL, NULL);
	assert(receive_dsp(dsp, &size, received) == 1 && size == 1 && received[0] == sent);
	// Detaching discards notifications, without cancelling edits already accepted by the DSP.
	edit_dsp(dsp, 1, .25f);
	assert(!send_dsp(dsp, 1, &sent));
	watch_dsp(dsp, 0);
	sync_dsp(dsp, NULL, NULL);
	render_plugin(&e, audio, NULL, 1, NULL, NULL);
	watch_dsp(dsp, 1);
	assert(!receive_dsp(dsp, &size, received));
	assert(read_dsp(dsp, 1, &value) && value == .25f && audio[0] == .25f);
	assert(!send_dsp(dsp, 1, &sent));
	sync_dsp(dsp, NULL, NULL);
	render_plugin(&e, audio, NULL, 1, NULL, NULL); // Leave a notification and another input queued across rewind.
	assert(!send_dsp(dsp, 1, &sent));
	edit_dsp(dsp, 1, .75f);
	set_dsp(dsp, 1, .5f);
	reset_dsp(dsp);
	sync_dsp(dsp, NULL, NULL);
	render_plugin(&e, audio, NULL, 1, NULL, NULL);
	assert(!receive_dsp(dsp, &size, received));
	assert(read_dsp(dsp, 1, &value) && value == .5f && audio[0] == .5f);
	close_plugin(&e);
	puts("OK: DSP notifications, overflow recovery, fresh attachment and pending edits after detach");
}

static void test_modules(void) {
	Modules modules = {0};
	Plugin first = {.modules = &modules}, second = {.modules = &modules};
	assert(!open_bundle(&first, "build/test/fixture.perone", DEFAULT_SAMPLE_RATE));
	Module *module = first.dsp->module;
	assert(!open_bundle(&second, "./build/test/../test/fixture.perone", DEFAULT_SAMPLE_RATE));
	assert(second.dsp->module == module && second.dsp->instance != first.dsp->instance);
	close_plugin(&first);
	close_plugin(&second);
	first.modules = &modules;
	assert(!open_bundle(&first, "build/test/fixture.perone", DEFAULT_SAMPLE_RATE));
	assert(first.dsp->module == module); // Cache outlives every instance.
	modules_free(&modules);
	modules_free(&modules);
	float out[2];
	render_plugin(
	    &first, out, NULL, 1, NULL, NULL); // An instance also keeps its binary alive after releasing the cache.
	assert(out[0] == .5f && out[1] == -.5f);
	close_plugin(&first);
	puts("OK: canonical module reuse, independent instances and cache/instance lifetime ordering");
}

static void test_bundle(const char *path) {
	Plugin e = {0};
	assert(!open_bundle(&e, path, DEFAULT_SAMPLE_RATE));
	const PluginConfig *c = &e.config;
	float in[BLOCK * 2], out[BLOCK * 2];
	if (c->midi >= 0)
		midi_dsp(e.dsp, c->midi, (const uint8_t[]){0x90, 60, 100}, 3);
	double energy = 0;
	for (int pos = 0; pos < 8193;) {
		if (pos == 4097 && c->midi >= 0)
			midi_dsp(e.dsp, c->midi, (const uint8_t[]){0x80, 60, 0}, 3);
		int n = 8193 - pos < BLOCK ? 8193 - pos : BLOCK;
		if (pos < 4097 && pos + n > 4097)
			n = 4097 - pos;
		for (int i = 0; i < n; ++i)
			for (int ch = 0; ch < c->input; ++ch)
				in[i * c->input + ch] = .2f * sinf((pos + i) * (ch ? .09f : .06f));
		render_plugin(&e, out, c->input ? in : NULL, n, NULL, NULL);
		for (int i = 0; i < n * c->output; ++i) {
			assert(isfinite(out[i]));
			energy += out[i] * out[i];
		}
		pos += n;
	}
	assert(energy > 0);
	printf("OK: %s (%d -> %d channels)\n", path, c->input, c->output);
	close_plugin(&e);
}

static void test_state(void) {
	for (int effect = 0; effect < 2; ++effect) {
		Plugin p = {0};
		assert(!open_bundle(&p, effect ? "build/test/effect.perone" : "build/test/fixture.perone", 48000));
		DSP *dsp = p.dsp;
		State state = {0};
		edit_dsp(dsp, 1, .625); // Capture must include pending edits, even without a visible UI.
		assert(!state_dsp(dsp, &state, 1));
		assert(state.length == (effect ? 20 : 16));
		if (!effect) {
			assert(!setenv("PERONE_TEST_FAIL", "state", 1));
			assert(state_dsp(dsp, &state, 1) == -1);
			assert(!unsetenv("PERONE_TEST_FAIL"));
		}
		set_dsp(dsp, 1, .125);
		assert(!state_dsp(dsp, &state, 0));
		double value;
		assert(read_dsp(dsp, 1, &value) && value == .625);
		--state.length;
		assert(state_dsp(dsp, &state, 0) == -1);
		++state.length;
		float invalid = NAN;
		memcpy(state.data + (effect ? 12 : 8), &invalid, sizeof(invalid));
		assert(state_dsp(dsp, &state, 0) == -1);
		assert(read_dsp(dsp, 1, &value) && value == .625);
		state_free(&state);
		if (!effect) {
			set_dsp(dsp, 1, .5);
			set_dsp(dsp, 2, 2);
			float left[1], right[1];
			float *outputs[] = {left, right};
			ProcessTime time = {.bpm = 180, .beat = 2.5, .playing = 1};
			assert(!process_dsp(dsp, NULL, outputs, 1, &time) && left[0] == 2.5);
			time.playing = 0;
			idle_dsp(dsp, &time);
			assert(!process_dsp(dsp, NULL, outputs, 1, NULL) && left[0] == 2);
		}
		close_plugin(&p);
	}
	State bounded = {0};
	assert(state_write(&bounded, "", (size_t)STATE_LIMIT + 1) == -1 && !bounded.data);
	state_free(&bounded);
	puts(
	    "OK: Perone custom/parameter state, pending edits, failed saves, malformed loads and playing/stopped transport");
}

int main(int argc, char **argv) {
	if (argc > 1) {
		for (int i = 1; i < argc; ++i)
			test_bundle(argv[i]);
		return 0;
	}
	test_state();
	test_messages();
	test_controls();
	test_mono_adapter();
	test_stereo_adapter();
	test_disconnected_inputs();
	test_render_clock();
	test_lifecycle();
	test_modules();
	test_notifications();
	Plugin missing = {0};
	assert(open_bundle(&missing, "build/test/nonexistent.so", DEFAULT_SAMPLE_RATE) != 0);
	close_plugin(&missing);
	puts("All tests passed.");
	return 0;
}

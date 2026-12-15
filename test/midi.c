#include "support.h"
#include "snapshot.h"
#include "host/dsp_internal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void buffers(void) {
	MidiBuffer a = {0}, b = {0};
	const uint8_t on[] = {0x92, 60, 100}, cc[] = {0xb2, 7, 91}, sysex[] = {0xf0, 0x7d, 1, 2, 0xf7};
	assert(midi_size(0xc0) == 2 && midi_size(0xf8) == 1 && !midi_size(0xf4));
	assert(!midi_valid((uint8_t[]){0x90, 128, 100}, 3) && !midi_valid(sysex, 4));
	assert(!midi_add(&a, 12, on, 3) && !midi_add(&a, 4, cc, 3) && !midi_add(&b, 0, sysex, 5));
	assert(!midi_merge(&a, &b, 4) && a.events[0].frame == 4 && a.events[1].frame == 4 && a.events[2].frame == 12);
	assert(a.data[a.events[0].offset] == 0xb2 && a.data[a.events[1].offset] == 0xf0);
	MidiQueue *q = calloc(1, sizeof(*q));
	assert(q);
	MidiPacket p = {.node = 7, .frame = 1234, .size = 3, .data = {0x90, 60, 100}}, out;
	for (unsigned i = 0; i < MIDI_EVENTS; ++i)
		assert(!midi_push(q, &p));
	assert(midi_push(q, &p) && atomic_load(&q->failed));
	for (unsigned i = 0; i < MIDI_EVENTS; ++i)
		assert(midi_pop(q, &out) && out.node == 7 && out.frame == 1234);
	assert(!midi_pop(q, &out));
	free(q);
}

static void recording(unsigned rate) {
	Session s = {.sample_rate = rate};
	Output out;
	const char *source = "(def k (daw/midi :keys)) (def p (daw/plugin :voice \"build/test/fixture.perone\"))"
	                     "(daw/midi-through k p) (daw/output (daw/track p))"
	                     "(daw/note (daw/node :keys) 0.001 0.01 60) (daw/param (daw/node :voice) 0.001 :gain 0.1)"
	                     "(daw/end 0.1)";
	assert(!prepare_session(&s, &out, "test/midi.janet", source, NULL, NULL));
	Recorder *r = &s.recorder;
	float audio[512];
	size_t n = 23;
	assert(!session_loop(&s, 32, 160, 0) && !session_play(&s, audio, &n));
	assert(s.time == 55 && !record_arm(r, 1));
	// Arm mid-loop. Ignore the rest of the pass and finish exactly at B,
	// even when the last callback continues well into the next pass.
	assert(!session_midi(&s, 0, (uint8_t[]){0x90, 62, 90}, 3));
	n = 105;
	assert(!session_play(&s, audio, &n) && record_waiting(r));
	assert(!session_midi(&s, 0, (uint8_t[]){0x93, 60, 111}, 3));
	assert(!session_midi(&s, 0, (uint8_t[]){0xf8}, 1));
	assert(!session_midi(&s, 0, (uint8_t[]){0xf0, 0x7d, 1, 0xf7}, 4));
	edit_dsp(s.nodes[1].dsp[0].dsp, 2, 1);
	edit_dsp(s.nodes[1].dsp[0].dsp, 2, 3);
	n = 49;
	assert(!session_play(&s, audio, &n) && !record_waiting(r) && !record_ready(r));
	float heard[256];
	memcpy(heard, audio, 2 * n * sizeof(float));
	assert(!session_midi(&s, 0, (uint8_t[]){0xc3, 5}, 2));
	assert(!session_midi(&s, 0, (uint8_t[]){0x83, 60, 0}, 3));
	n = 182;
	assert(!session_play(&s, audio, &n) && record_ready(r));
	memcpy(heard + 2 * 49, audio, (128 - 49) * 2 * sizeof(float));
	const InputLog *log = record_finish(r, 0);
	assert(log && log->count == 4 && log->from == 32 && log->to == 160);
	const InputEvent *e = log->events;
	assert(e[0].frame == 32 && e[0].node == 0 && !memcmp(e[0].midi, (uint8_t[]){0x93, 60, 111}, 3));
	assert(e[1].frame == 32 && e[1].node == 1 && e[1].parameter == 2 && e[1].value == 3);
	assert(e[2].frame == 81 && e[2].midi[0] == 0xc3 && e[2].midi[1] == 5);
	assert(e[3].frame == 81 && e[3].midi[0] == 0x83);
	// Replay only the recorded A-B pass, without advancing the stopped score.
	uint64_t position = s.time;
	assert(r->frames == 128 && !record_replay(r, 1));
	assert(!session_monitor(&s, audio, 89) && r->replay);
	assert(!session_monitor(&s, audio + 2 * 89, 80) && !r->replay);
	assert(s.time == position && !memcmp(heard, audio, sizeof(heard)));
	assert(!record_replay(r, 1) && !record_replay(r, 0) && !r->replay);
	// A discard stops playback immediately but must let the reader finish.
	assert(!record_replay(r, 1));
	r->reading = 1;
	record_discard(r);
	assert(!r->replay && r->capacity && record_replay(r, 1));
	r->reading = 0;
	record_poll(r);
	assert(!r->capacity && record_replay(r, 1));
	assert(!record_arm(r, 1) && record_finish(r, 0)->count == 0);
	// The last slider movement can still be queued when the user presses Stop.
	assert(!session_loop(&s, 0, 0, 0));
	assert(!record_arm(r, 1) && !session_render(&s, audio, 16));
	edit_dsp(s.nodes[1].dsp[0].dsp, 2, 2);
	assert(!record_finish(r, 1));
	assert(!session_render(&s, audio, 16) && record_ready(r));
	log = record_finish(r, 1);
	assert(log && log->count == 1 && log->events[0].value == 2);
	// A stop racing the callback must not expose partially written events.
	assert(!record_arm(r, 1));
	InputLog *writer = record_begin(r, 10, 1);
	assert(writer && !record_finish(r, 0));
	record_edit(writer, 1, .5);
	record_end(r, 26, 0, NULL);
	assert(record_ready(r) && record_finish(r, 0)->count == 1);
	assert(!record_arm(r, 1));
	writer = record_begin(r, 40, 1);
	for (int i = 0; i <= RECORD_LIMIT; ++i)
		record_edit(writer, 1, .4);
	record_end(r, 80, 0, NULL);
	assert(record_ready(r));
	log = record_finish(r, 0);
	assert(log->full && log->count == RECORD_LIMIT);
	session_free(&s);
}

static void recorded_mix(void) {
	Recorder r = {0};
	unsigned frames = MIX_PAGE + 20;
	float *src = malloc(2 * frames * sizeof(float)), *out = calloc(2 * frames, sizeof(float));
	assert(src && out);
	for (unsigned i = 0; i < frames * 2; ++i)
		src[i] = (float)i / frames;
	// A stalled editor can miss a page. Keep recording events either way.
	assert(!record_arm(&r, 1) && record_begin(&r, 0, 1));
	record_end(&r, MIX_PAGE - 6, 0, src);
	InputLog *log = record_begin(&r, MIX_PAGE - 6, 0);
	assert(log);
	record_edit(log, 1, .6);
	record_end(&r, frames, 1, src + 2 * (MIX_PAGE - 6));
	assert(record_finish(&r, 0)->count == 1 && r.frames == MIX_PAGE);
	assert(!record_arm(&r, 0) && record_begin(&r, 0, 1));
	record_end(&r, 20, 1, src);
	assert(record_finish(&r, 0) && !r.frames);
	assert(!record_arm(&r, 1) && record_begin(&r, 0, 1));
	record_end(&r, MIX_PAGE - 6, 0, src);
	record_poll(&r);
	assert(record_begin(&r, MIX_PAGE - 6, 0));
	record_end(&r, frames, 1, src + 2 * (MIX_PAGE - 6));
	assert(record_finish(&r, 0) && !record_replay(&r, 1));
	record_monitor(&r, out, frames);
	assert(!memcmp(src, out, 2 * frames * sizeof(float)) && !r.replay);

	// Disconnect while a callback owns the log. No editor request is needed to reclaim it.
	assert(!record_arm(&r, 1) && record_begin(&r, 0, 1));
	record_discard(&r);
	assert(r.capacity && !record_begin(&r, 0, 1));
	record_end(&r, 20, 0, src);
	record_poll(&r);
	assert(!r.capacity && !r.frames && !record_ready(&r) && record_replay(&r, 1));
	record_free(&r);
	free(out);
	free(src);
}

static void streams(void) {
	Session s = {.sample_rate = 48000};
	Output output;
	ScoreView view = {0};
	const char *source = "(def a (daw/midi :keyboard)) (def b (daw/midi :merge))"
	                     "(daw/midi-through a b) (daw/midi-output b)"
	                     "(daw/note a 0.01 0.04 60 100 3)"
	                     "(daw/note a 0.02 0.06 60 70 4)"
	                     "(daw/midi-event a 0.03 [179 7 93]) (daw/midi-event a 0.035 [195 12])"
	                     "(daw/end 0.1)";
	assert(!prepare_session(&s, &output, "test/midi.janet", source, NULL, &view));
	assert(view.nodes[0].count == 4 && view.nodes[1].nmidi_inputs == 1);
	atomic_store(&s.midi_capture[1], 1);
	float audio[BLOCK * 2];
	MidiPacket p;
	int notes = 0, controls = 0;
	while (s.time < s.frames) {
		size_t n = s.frames - s.time < 37 ? s.frames - s.time : 37;
		assert(!session_render(&s, audio, n));
		for (size_t i = 0; i < 2 * n; ++i)
			assert(audio[i] == 0);
		while (midi_pop(s.midi_out, &p)) {
			if (p.data[0] == 0x93) {
				assert(p.frame == 480);
				++notes;
			} else if (p.data[0] == 0x94) {
				assert(p.frame == 960);
				++notes;
			} else if (p.data[0] == 0x83) {
				assert(p.frame == 2400);
				++notes;
			} else if (p.data[0] == 0x84) {
				assert(p.frame == 3840);
				++notes;
			} else
				++controls;
		}
	}
	assert(notes == 4 && controls == 2);
	assert(!session_seek(&s, 1920) && !session_render(&s, audio, 1));
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0xb3 && p.data[2] == 93);
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0xc3 && p.size == 2);
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x93);
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x94);
	assert(!midi_pop(s.midi_out, &p));
	assert(!session_midi(&s, 0, (uint8_t[]){0x92, 65, 95}, 3));
	assert(!session_render(&s, audio, 1));
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x92);
	session_midi_panic(&s);
	assert(!session_render(&s, audio, 1));
	int off = 0;
	while (midi_pop(s.midi_out, &p)) {
		assert((p.data[0] & 15) == 2); // Panic must not release the score's other channels.
		off += p.data[0] == 0x82 && p.data[1] == 65;
	}
	assert(off == 1);
	session_midi_panic(&s);
	assert(!session_render(&s, audio, 1) && !midi_pop(s.midi_out, &p));
	session_free(&s);
	score_view_free(&view);
}
// The same graph handles devices at rest, score events in Play, and tails after Stop.
static void monitoring(void) {
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source = "(def keys (daw/midi :keys)) (daw/midi-output keys)"
	                     "(daw/note keys 0 1 60 80) (daw/midi-event keys 0 [0xb0 64 127]) (daw/end 2)";
	assert(!prepare_session(&s, &output, "test/monitor.janet", source, NULL, NULL));
	atomic_store(&s.midi_capture[0], 1);
	float audio[BLOCK * 2];
	MidiPacket p;
	assert(!session_monitor(&s, audio, 128) && !s.time && s.clock == 128);
	assert(!midi_pop(s.midi_out, &p)); // No scheduled events or automation while stopped.
	assert(!session_midi(&s, 0, (uint8_t[]){0x92, 67, 95}, 3));
	assert(!session_monitor(&s, audio, 128) && !s.time && s.clock == 256);
	assert(midi_pop(s.midi_out, &p) && p.frame == 128 && p.data[0] == 0x92);
	assert(!session_render(&s, audio, 128) && s.time == 128 && s.clock == 384);
	assert(midi_pop(s.midi_out, &p) && p.frame == 256 && p.data[0] == 0xb0 && p.data[2] == 127);
	assert(midi_pop(s.midi_out, &p) && p.frame == 256 && p.data[0] == 0x90);
	assert(!session_monitor(&s, audio, 128) && s.time == 128 && s.clock == 512);
	assert(midi_pop(s.midi_out, &p) && p.frame == 384 && p.data[0] == 0xb0 && p.data[2] == 0);
	assert(midi_pop(s.midi_out, &p) && p.frame == 384 && p.data[0] == 0x80);
	assert(!midi_pop(s.midi_out, &p)); // Stop leaves the keyboard's note held.
	assert(!session_render(&s, audio, 128) && s.time == 256);
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0xb0 && p.data[2] == 127);
	assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x90 && p.data[2] == 80);
	assert(!session_seek(&s, 24000) && !session_monitor(&s, audio, 128) && s.time == 24000);
	assert(s.clock == 768);            // Seeking never rewinds the device clock.
	assert(!midi_pop(s.midi_out, &p)); // Seeking at rest must not send score note-ons or sustain.
	assert(!session_render(&s, audio, 1));
	assert(midi_pop(s.midi_out, &p) && p.frame == 768 && p.data[0] == 0xb0 && p.data[2] == 127);
	assert(midi_pop(s.midi_out, &p) && p.frame == 768 && p.data[0] == 0x90);
	// At B, release and restore the score's pedal and note without touching the keyboard.
	assert(!session_midi(&s, 0, (uint8_t[]){0x92, 67, 95}, 3));
	assert(!session_loop(&s, 12000, 24004, 1));
	size_t n = 8;
	assert(!session_play(&s, audio, &n) && s.time == 12005);
	assert(midi_pop(s.midi_out, &p) && p.frame == 769 && p.data[0] == 0x92);
	assert(midi_pop(s.midi_out, &p) && p.frame == 772 && p.data[0] == 0xb0 && p.data[2] == 0);
	assert(midi_pop(s.midi_out, &p) && p.frame == 772 && p.data[0] == 0x80);
	assert(midi_pop(s.midi_out, &p) && p.frame == 772 && p.data[0] == 0xb0 && p.data[2] == 127);
	assert(midi_pop(s.midi_out, &p) && p.frame == 772 && p.data[0] == 0x90);
	assert(!midi_pop(s.midi_out, &p));
	session_free(&s);

	// A graph with no musical sequence needs neither a duration nor a dummy loop.
	const char *graph = "(def p (daw/plugin \"build/test/fixture.perone\" {:gain 0.25 :mode 2}))"
	                    "(daw/output (daw/through p (daw/plugin \"build/test/effect.perone\" {:gain 0.5})))";
	assert(!prepare_session(&s, &output, "test/monitor.janet", graph, NULL, NULL));
	assert(!s.frames && !session_monitor(&s, audio, 128) && !s.time);
	assert(audio[0] == .125f && audio[1] == -.125f); // Transport is stopped, even through stereo effects.
	assert(!session_midi(&s, 0, (uint8_t[]){0x80, 60, 0}, 3));
	assert(!session_monitor(&s, audio, 128) && audio[0] == 0 && audio[1] == 0);
	assert(!session_midi(&s, 0, (uint8_t[]){0x90, 60, 100}, 3));
	edit_dsp(s.nodes[0].dsp[0].dsp, 1, .5);
	assert(!session_monitor(&s, audio, 128) && audio[0] == .25f && audio[1] == -.25f);
	assert(!s.time && s.clock == 384);
	edit_dsp(s.nodes[1].dsp[0].dsp, 2, .1);
	assert(!session_monitor(&s, audio, 128));
	assert(!session_midi(&s, 0, (uint8_t[]){0x80, 60, 0}, 3));
	assert(!session_monitor(&s, audio, 32));
	assert(audio[0] < -.2f && fabsf(audio[62]) < fabsf(audio[0])); // Effect state decays while stopped.
	session_free(&s);
	puts("OK: stopped graph, live MIDI and parameters, score-note release/resume, sustain and independent audio clock");
}
static void shared_key(void) {
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source = "(def keys (daw/midi)) (daw/midi-output keys)"
	                     "(daw/note keys 0 0.002 60 80) (daw/end 1)";
	assert(!prepare_session(&s, &output, "test/monitor.janet", source, NULL, NULL));
	atomic_store(&s.midi_capture[0], 1);
	float audio[256];
	MidiPacket p;
	for (int keyboard_first = 0; keyboard_first <= 1; ++keyboard_first) {
		assert(!session_seek(&s, 0));
		if (!keyboard_first)
			assert(!session_render(&s, audio, 1));
		assert(!session_midi(&s, 0, (uint8_t[]){0x90, 60, 100}, 3));
		assert(!session_render(&s, audio, 1));
		// A second attack retriggers the same key without stacking voices.
		assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x90 && p.data[2] == (keyboard_first ? 100 : 80));
		assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x80);
		assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x90 && p.data[2] == (keyboard_first ? 80 : 100));
		if (keyboard_first)
			assert(!session_render(&s, audio, 96));
		else {
			assert(!session_midi(&s, 0, (uint8_t[]){0x90, 60, 0}, 3));
			assert(!session_render(&s, audio, 1));
		}
		assert(!midi_pop(s.midi_out, &p)); // Only the last release ends the note.
		if (keyboard_first)
			assert(!session_midi(&s, 0, (uint8_t[]){0x80, 60, 0}, 3));
		assert(!session_render(&s, audio, 96));
		assert(midi_pop(s.midi_out, &p) && p.data[0] == 0x80);
		assert(!midi_pop(s.midi_out, &p));
	}
	session_free(&s);
}
static void resume_order(void) {
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source = "(def keys (daw/midi)) (daw/midi-output keys)"
	                     "(daw/note keys 0 1 72 90) (daw/note keys 0.01 1 60 80)"
	                     "(daw/note keys 0.02 1 72 100) (daw/end 2)";
	assert(!prepare_session(&s, &output, "test/monitor.janet", source, NULL, NULL));
	atomic_store(&s.midi_capture[0], 1);
	float audio[256];
	MidiPacket p;
	for (int seek = 0; seek < 2; ++seek) {
		if (seek)
			assert(!session_seek(&s, 1440));
		else
			while (s.time < 1440) {
				assert(!session_render(&s, audio, 128));
				while (midi_pop(s.midi_out, &p)) {
				}
			}
		assert(!session_monitor(&s, audio, 128));
		while (midi_pop(s.midi_out, &p))
			assert((p.data[0] & 0xf0) == 0x80);
		assert(!session_render(&s, audio, 1));
		assert(midi_pop(s.midi_out, &p) && p.data[1] == 60 && p.data[2] == 80);
		assert(midi_pop(s.midi_out, &p) && p.data[1] == 72 && p.data[2] == 100);
		assert(!midi_pop(s.midi_out, &p));
	}
	session_free(&s);
}
static void seek_after_releases(void) {
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source = "(def k (daw/midi)) (def held (daw/midi)) (def out (daw/midi))"
	                     "(daw/midi-through held out) (daw/midi-through k out) (daw/midi-output out)"
	                     "(daw/note held 1.5 1 64 100) (daw/midi-event k 0 [0xb0 123 0])"
	                     "(for i 0 257 (daw/note k (* i 0.004) 0.001 (% i 128) 90 (math/floor (/ i 128))))"
	                     "(daw/note k 2.01 0.1 69 70)"
	                     "(for i 0 257 (daw/midi-event k (+ 2.2 (* i 0.001))"
	                     " [(+ 160 (math/floor (/ i 128))) (% i 128) 80])) (daw/end 3)";
	assert(!prepare_session(&s, &output, "test/seek.janet", source, NULL, NULL));
	atomic_store(&s.midi_capture[2], 1);
	assert(!session_seek(&s, 96000));
	float audio[BLOCK * 2];
	MidiPacket packet;
	assert(!session_render(&s, audio, 1));
	for (int ch = 0; ch < 3; ++ch)
		assert(midi_pop(s.midi_out, &packet) && packet.data[0] == (0xb0 | ch) && packet.data[1] == 123);
	// The other route resumes its note after all restored channel releases.
	assert(midi_pop(s.midi_out, &packet) && packet.data[0] == 0x90 && packet.data[1] == 64);
	assert(!midi_pop(s.midi_out, &packet));
	// A genuinely oversized controller state leaves the current cursor and transport usable.
	assert(session_seek(&s, 144000) && s.time == 96001 && s.playing);
	assert(strstr(s.error, "MIDI history exceeds"));
	while (s.time <= 96480)
		assert(!session_render(&s, audio, BLOCK));
	assert(midi_pop(s.midi_out, &packet) && packet.frame == 480 && packet.data[0] == 0x90 && packet.data[1] == 69);
	session_free(&s);
}

static void formats(unsigned chunk) {
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source =
	    "(def events (daw/plugin {:format :lv2 :path \"build/test/fixture.lv2\" :id \"urn:triccheballacche:test:lv2:midi-output\"}))"
	    "(def a (daw/plugin {:format :clap :path \"build/test/fixture.clap\" :id \"org.triccheballacche.test.synth\"}))"
	    "(def b (daw/plugin {:format :vst3 :path \"build/test/fixture.vst3\" :id \"ABCDEF01222233334444555566667777\"}))"
	    "(def c (daw/plugin \"build/test/fixture.perone\"))"
	    "(daw/midi-through events a) (daw/midi-through a b) (daw/midi-through b c)"
	    "(daw/output (daw/track c)) (daw/end 0.005)";
	assert(!prepare_session(&s, &output, "test/midi.janet", source, NULL, NULL));
	atomic_store(&s.midi_capture[2], 1);
	float audio[BLOCK * 2];
	MidiPacket p;
	int count = 0;
	while (s.time < s.frames) {
		size_t n = s.frames - s.time < chunk ? s.frames - s.time : chunk;
		assert(!session_render(&s, audio, n));
		while (midi_pop(s.midi_out, &p)) {
			assert(p.frame == (count ? 101 : 37) && p.data[0] == (count ? 0x80 : 0x90) && p.data[1] == 67);
			++count;
		}
	}
	assert(count == 2);
	uint64_t clock = s.clock;
	assert(!session_seek(&s, 0) && !session_monitor(&s, audio, 128) && !s.time);
	assert(midi_pop(s.midi_out, &p) && p.frame == clock + 37 && p.data[0] == 0x90);
	assert(midi_pop(s.midi_out, &p) && p.frame == clock + 101 && p.data[0] == 0x80);
	assert(!midi_pop(s.midi_out, &p));
	session_free(&s);
}
static void rejection(void) {
	Score s = {0};
	int a = score_midi(&s), b = score_midi(&s);
	assert(score_midi_through(&s, a, b) == b);
	assert(score_midi_through(&s, a, b) < 0);
	assert(score_midi_through(&s, b, a) == a && score_midi_output(&s, b) == b);
	assert(score_end(&s, 100) && strstr(s.error, "cycle"));
	score_free(&s);
}
static void messages(void) {
	assert(!setenv("CLAP_TEST_MIDI", "1", 1));
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source =
	    "(def a (daw/plugin {:format :clap :path \"build/test/fixture.clap\" :id \"org.triccheballacche.test.synth\"}))"
	    "(def b (daw/plugin {:format :vst3 :path \"build/test/fixture.vst3\" :id \"ABCDEF01222233334444555566667777\"}))"
	    "(daw/midi-through a b) (daw/midi-output b) (daw/end 0.1)";
	assert(!prepare_session(&s, &output, "test/midi.janet", source, NULL, NULL));
	assert(!unsetenv("CLAP_TEST_MIDI"));
	atomic_store(&s.midi_capture[0], 1);
	atomic_store(&s.midi_capture[1], 1);
	const uint8_t sysex[] = {0xf0, 0x7d, 1, 2, 3, 4, 5, 0xf7};
	assert(!session_midi(&s, 0, (uint8_t[]){0x93, 65, 90}, 3));
	assert(!session_midi(&s, 0, sysex, sizeof(sysex)));
	assert(!session_midi(&s, 0, (uint8_t[]){0xb3, 1, 100}, 3));
	float audio[2];
	assert(!session_render(&s, audio, 1));
	MidiPacket p;
	int notes = 0, controls = 0, system = 0;
	while (midi_pop(s.midi_out, &p)) {
		assert(!p.frame);
		if (p.data[0] == 0xf0) {
			assert(p.size == sizeof(sysex) && !memcmp(p.data, sysex, sizeof(sysex)));
			++system;
		} else if (p.data[0] == 0x93) {
			assert(p.data[1] == 65 && p.data[2] == 90);
			++notes;
		} else {
			assert(!p.node && p.data[0] == 0xb3 && p.data[1] == 1 && p.data[2] == 100);
			++controls;
		}
	}
	assert(notes == 2 && system == 2 && controls == 1);
	session_free(&s);
}
static void branches(void) {
	Session s = {.sample_rate = 48000};
	Output output;
	const char *source =
	    "(def ref {:format :lv2 :path \"build/test/fixture.lv2\" :id \"urn:triccheballacche:test:lv2:midi-output\"})"
	    "(def a (daw/plugin ref)) (def b (daw/plugin ref))"
	    "(def merge (daw/midi)) (def left (daw/midi)) (def right (daw/midi))"
	    "(daw/midi-through a merge) (daw/midi-through b merge)"
	    "(daw/midi-through merge left) (daw/midi-through merge right)"
	    "(daw/midi-output left) (daw/midi-output right) (daw/end 0.1)";
	assert(!prepare_session(&s, &output, "test/midi.janet", source, NULL, NULL));
	for (int i = 0; i < s.nnodes; ++i)
		atomic_store(&s.midi_capture[i], 1);
	float audio[256];
	assert(!session_render(&s, audio, 128));
	MidiPacket p;
	unsigned count = 0, nodes[5] = {0};
	while (midi_pop(s.midi_out, &p)) {
		assert(p.frame == (count < 8 ? 37 : 101)); // Device output is globally ordered, not grouped by node.
		assert(p.data[0] == (count < 8 ? 0x90 : 0x80));
		++nodes[p.node];
		++count;
	}
	assert(count == 16 && nodes[0] == 2 && nodes[1] == 2 && nodes[2] == 4 && nodes[3] == 4 && nodes[4] == 4);
	session_free(&s);
}
int main(void) {
	recorded_mix();
	recording(44100);
	recording(48000);
	buffers();
	monitoring();
	shared_key();
	resume_order();
	seek_after_releases();
	streams();
	rejection();
	messages();
	branches();
	for (unsigned chunk = 1; chunk < 512; chunk = chunk * 3 + 1)
		formats(chunk);
	assert(!setenv("CLAP_TEST_MIXED", "1", 1));
	formats(128);
	assert(!unsetenv("CLAP_TEST_MIXED"));
	puts(
	    "OK: MIDI channels, controllers, seek, external queues, panic, graph cycles and LV2 → CLAP → VST3 → Perone timestamps");
	return 0;
}

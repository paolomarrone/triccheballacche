#include "session.h"
#include <bw_balance.h>
#include <bw_buf.h>
#include <bw_pan.h>
#include <bw_slew_lim.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static int fail(Session *s, const char *message) {
	s->error = message;
	return -1;
}

unsigned session_rate(Session *s) {
	return s->sample_rate ? s->sample_rate : DEFAULT_SAMPLE_RATE;
}

// A seek and a loop both need the musical state immediately before a sample.
// Only a seek resets the graph.
typedef struct {
	int node, parameter;
	double value;
} CueValue;

typedef struct {
	CueValue *values;
	size_t count;
	MidiInput *midi[MAX_NODES];
	uint64_t next_off;
} CueState;

enum { CAPTURE_OFF, CAPTURE_ARMED, CAPTURE_WRITING, CAPTURE_ENDING, CAPTURE_READY };

struct Loop {
	uint64_t from, to;
	Sequencer cursor;
	CueState state;
};

static void free_cues(CueState *state) {
	free(state->values);
	for (int i = 0; i < MAX_NODES; ++i)
		free(state->midi[i]);
}

static void loop_free(Loop *loop) {
	if (loop) {
		free_cues(&loop->state);
		sequencer_free(&loop->cursor);
		free(loop);
	}
}

// Single producer and audio consumer. Clearing the edit publishes the old
// snapshot for reclamation on the control thread.
static void accept_loop(Revision *r) {
	Loop *edit = atomic_load(&r->loop_edit);
	if (edit) {
		r->retired_loop = r->loop;
		r->loop = edit;
		r->rewound = 0;
		atomic_store(&r->loop_edit, NULL);
	}
}

static void revision_free(Revision *r) {
	if (!r)
		return;
	loop_free(r->loop);
	loop_free(r->retired_loop);
	loop_free(r->loop_edit);
	sequencer_free(&r->cursor);
	score_free(&r->score);
	free(r);
}

void session_collect(Session *s) {
	revision_free(atomic_exchange(&s->retired, NULL));
}

void session_cancel(Session *s) {
	if (s->active)
		accept_loop(s->active);
	if (s->capture != CAPTURE_READY)
		s->capture = CAPTURE_OFF;
	revision_free(atomic_exchange(&s->pending, NULL));
	session_collect(s);
}

int session_listen(Session *s, int track, int flags) {
	if (!s->audio || track < 0 || track >= s->ntracks || flags < 0 || flags > (TRACK_MUTE | TRACK_SOLO))
		return -1;
	atomic_store_explicit(&s->tracks[track].listen, flags, memory_order_relaxed);
	return 0;
}

static void set_control(Session *s, int id, int parameter, double value) {
	NodeState *n = s->nodes + id;
	if (!n->dsp[0].dsp)
		n->values[parameter] = value;
	else
		for (int c = 0; c < 2 && n->dsp[c].dsp; ++c)
			set_dsp(n->dsp[c].dsp, parameter, value);
}

static void note_message(MidiInput *input, int key, int velocity) {
	uint8_t message[] = {(velocity ? 0x90 : 0x80) | (key / 128), key % 128, velocity};
	midi_add(&input->messages, 0, message, sizeof(message));
}

static int device_message(MidiInput *input, const MidiPacket *packet, int playing) {
	const uint8_t *data = packet->data;
	int type = data[0] & 0xf0, ch = data[0] & 15;
	if (type < 0xf0)
		input->external_channels |= 1u << ch;
	if (type == 0x90 || type == 0x80) {
		int key = ch * 128 + data[1];
		input->external_notes[key] = type == 0x90 ? data[2] : 0;
		// The keyboard and score share one voice per key. Retrigger on attack,
		// but release only when neither source holds it.
		if (playing && input->notes[key].end) {
			if (!input->external_notes[key])
				return 0;
			note_message(input, key, 0);
		}
	}
	if (type == 0xb0 && data[1] == 64)
		input->external_sustain[ch] = data[2];
	return midi_add(&input->messages, 0, data, packet->size);
}

static void held_note(MidiInput *input, int key, uint64_t end, uint8_t velocity) {
	if (input->notes[key].end)
		for (unsigned i = 0; i < input->nnotes; ++i)
			if (input->order[i] == key) {
				--input->nnotes;
				memmove(input->order + i, input->order + i + 1, (input->nnotes - i) * sizeof(*input->order));
				break;
			}
	if (end)
		input->order[input->nnotes++] = key;
	input->notes[key] = (ScheduledNote){end, velocity};
}

uint64_t session_frame(const Session *s, double seconds) {
	double value = seconds * s->sample_rate;
	if (!s->audio || !isfinite(value) || value < 0 || value >= 0x1p53)
		return UINT64_MAX;
	uint64_t frame = llround(value);
	return frame <= s->frames ? frame : UINT64_MAX;
}

static void remember(MidiBuffer *b, const uint8_t *message, size_t size) {
	int type = message[0] & 0xf0;
	for (unsigned i = 0; i < b->count; ++i) {
		uint8_t *data = b->data + b->events[i].offset;
		if (data[0] == message[0] && ((type != 0xa0 && type != 0xb0) || data[1] == message[1])) {
			memcpy(data, message, size);
			MidiEvent event = b->events[i];
			memmove(b->events + i, b->events + i + 1, (b->count - i - 1) * sizeof(MidiEvent));
			b->events[b->count - 1] = event;
			return;
		}
	}
	midi_add(b, 0, message, size);
}

// Equalize arrival times at graph merges. Single-input chains need no host delay.
static int prepare_latency(Session *s, const Score *score) {
	uint64_t arrival[MAX_NODES] = {0}, samples = 0;
	for (int k = 0; k < score->norder; ++k) {
		int id = score->order[k];
		const Node *n = score->nodes + id;
		NodeState *state = s->nodes + id;
		uint64_t latest = 0, own = latency_dsp(state->dsp[0].dsp);
		if (own > 10u * s->sample_rate)
			return fail(s, "plugin latency exceeds ten seconds");
		for (int j = 0; j < n->ninputs; ++j)
			if (arrival[n->inputs[j]] > latest)
				latest = arrival[n->inputs[j]];
		arrival[id] = latest + own;
		for (int j = 0; j < n->ninputs; ++j) {
			int source = n->inputs[j];
			InputState *input = state->inputs + j;
			size_t length = (latest - arrival[source]) * score->nodes[source].channels;
			samples += length;
			if (samples > 60u * s->sample_rate)
				return fail(s, "graph latency buffers exceed memory limit");
			if (input->length == length)
				continue;
			float *delay = length ? calloc(length, sizeof(float)) : NULL;
			if (length && !delay)
				return fail(s, "out of memory");
			free(input->delay);
			input->delay = delay;
			input->length = length;
			input->position = 0;
		}
	}
	return 0;
}

static void clear_device_queues(Session *s) {
	atomic_store(&s->midi_in->read, atomic_load(&s->midi_in->write));
	atomic_store(&s->midi_out->read, atomic_load(&s->midi_out->write));
	atomic_store(&s->midi_in->failed, 0);
	atomic_store(&s->midi_out->failed, 0);
}

static const char *prepare_cues(CueState *state, const Score *score, Sequencer *cursor, uint64_t from, int reset) {
	size_t total = 0;
	for (int i = 0; i < score->nnodes; ++i)
		total += score->nodes[i].config.nparams;
	CueValue *values[MAX_NODES];
	if (total && !(state->values = malloc(total * sizeof(CueValue))))
		return "out of memory";
	state->next_off = UINT64_MAX;
	unsigned silenced[MAX_NODES] = {0};
	size_t offset = 0;
	for (int i = 0; i < score->nnodes; ++i) {
		const Node *n = score->nodes + i;
		values[i] = total ? state->values + offset : NULL;
		offset += n->config.nparams;
		for (int j = 0; j < n->config.nparams; ++j)
			values[i][j].value = reset ? n->config.parameters[j].value : NAN;
		if (n->config.midi >= 0 && !(state->midi[i] = calloc(1, sizeof(MidiInput))))
			return "out of memory";
	}
	// A loop can jump back before the first automation event. Start automated
	// parameters at their score defaults and leave manual controls alone.
	if (!reset)
		for (size_t i = 0; i < score->sequence.count; ++i) {
			const Cue *cue = score->sequence.cues + i;
			int node = cue->node, param = cue->parameter;
			if (param >= 0)
				values[node][param].value = score->nodes[node].config.parameters[param].value;
		}
	sequencer_history(cursor, from);
	while (cursor->used) {
		uint64_t end;
		const Cue *cue = sequencer_peek(cursor, &end);
		MidiInput *input = state->midi[cue->node];
		if (cue->parameter == -2) {
			if ((cue->midi[0] & 0xf0) == 0xb0 && cue->midi[1] == 64)
				input->sustain[cue->midi[0] & 15] = cue->midi[2];
			else
				remember(&input->messages, cue->midi, cue->midi_size);
		} else if (cue->parameter >= 0)
			values[cue->node][cue->parameter].value = cue->value;
		else {
			// A reset DSP may generate sound by default. Establish silence once per channel,
			// then replay only the notes spanning the destination when Play resumes.
			unsigned channel = 1u << cue->channel;
			if (reset && end <= from && !(silenced[cue->node] & channel)) {
				remember(&input->messages, (uint8_t[]){0xb0 | cue->channel, 123, 0}, 3);
				silenced[cue->node] |= channel;
			}
			held_note(input, cue->channel * 128 + cue->pitch, end > from ? end : 0, cue->velocity);
		}
		if (input && input->messages.failed)
			return "MIDI history exceeds event limit";
		sequencer_shift(cursor);
	}
	for (int i = 0; i < score->nnodes; ++i) {
		MidiInput *input = state->midi[i];
		if (!input)
			continue;
		input->messages.restored = input->messages.count;
		for (unsigned j = 0; j < input->nnotes; ++j) {
			uint64_t end = input->notes[input->order[j]].end;
			if (end < state->next_off)
				state->next_off = end;
		}
	}
	sequencer_seek(cursor, from);
	// Compact in place. Wrapping only visits controls which need restoring.
	for (int i = 0; i < score->nnodes; ++i) {
		const PluginConfig *config = &score->nodes[i].config;
		for (int j = 0; j < config->nparams; ++j) {
			double value = values[i][j].value;
			if (!isnan(value) && !(config->parameters[j].flags & PARAM_OUTPUT))
				state->values[state->count++] = (CueValue){i, j, value};
		}
	}
	return NULL;
}

static void restore_controls(Session *s, const CueState *at) {
	for (size_t j = 0; j < at->count; ++j) {
		const CueValue *v = at->values + j;
		set_control(s, v->node, v->parameter, v->value);
	}
}

static const char *prepare_loop(Revision *r, uint64_t from, uint64_t to, Loop **result) {
	Loop *loop = calloc(1, sizeof(*loop));
	if (!loop)
		return "out of memory";
	const Score *score = &r->score;
	if (to) {
		loop->from = from;
		loop->to = to;
		if (sequencer_init(&loop->cursor, &score->sequence, score->sample_rate, from)) {
			loop_free(loop);
			return "cannot prepare loop";
		}
		const char *error = prepare_cues(&loop->state, score, &loop->cursor, from, 0);
		if (error) {
			loop_free(loop);
			return error;
		}
	}
	*result = loop;
	return NULL;
}

const char *session_loop(Session *s, uint64_t from, uint64_t to, int playing) {
	if (!s->audio || ((from || to) && (from >= to || to > s->frames || to >= (UINT64_C(1) << 53))))
		return "Invalid loop range";
	if (s->pending)
		return "Wait for the pending revision to become active";
	Revision *r = s->active;
	if (atomic_load(&r->loop_edit))
		return "Loop change still pending";
	Loop *loop;
	const char *error = prepare_loop(r, from, to, &loop);
	if (error)
		return error;
	loop_free(r->retired_loop);
	r->retired_loop = NULL;
	atomic_store(&s->capture, CAPTURE_OFF);
	atomic_store(&r->loop_edit, loop);
	if (!playing)
		accept_loop(r);
	return NULL;
}

static size_t capture_limit(const Session *s) {
	return 16 * (s->sample_rate < 96000 ? s->sample_rate : 96000);
}

const char *session_capture(Session *s, int action, const int nodes[MAX_CAPTURE_OUTPUTS], Take *take) {
	*take = (Take){0};
	if (action == CAPTURE_START) {
		Revision *r = s->active;
		if (!r || r->loop_edit || s->pending)
			return "Wait for playback to settle";
		size_t limit = capture_limit(s);
		if (r->loop && r->loop->to - r->loop->from > limit)
			return "Shorten the loop or turn it off to record from the playhead";
		if (nodes[0] == nodes[1])
			return "Expected distinct audio outputs";
		int count = nodes[1] == -1 ? 1 : 2;
		for (int i = 0; i < count; ++i) {
			int id = nodes[i];
			if (id < 0 || id >= s->nnodes || !r->score.nodes[id].channels)
				return "Invalid audio output";
		}
		for (int i = 0; i < count; ++i)
			if (!s->take.samples[i] && !(s->take.samples[i] = malloc(2 * limit * sizeof(float))))
				return "Out of memory";
		atomic_store(&s->capture, CAPTURE_OFF);
		for (int i = 0; i < MAX_CAPTURE_OUTPUTS; ++i)
			atomic_store(&s->capture_nodes[i], nodes[i]);
		atomic_store(&s->capture, CAPTURE_ARMED);
		return NULL;
	}
	int state = atomic_load(&s->capture);
	if (state == CAPTURE_OFF)
		return "Audio capture interrupted";
	for (int i = 0; i < MAX_CAPTURE_OUTPUTS; ++i)
		if (nodes[i] != atomic_load(&s->capture_nodes[i]))
			return "Capture outputs changed";
	if (action == CAPTURE_CANCEL) {
		atomic_store(&s->capture, CAPTURE_OFF);
	} else if (state == CAPTURE_READY) {
		take->frames = s->take.frames;
		take->from = s->take.from;
		for (int i = 0; i < MAX_CAPTURE_OUTPUTS && nodes[i] >= 0; ++i) {
			take->samples[i] = s->take.samples[i];
			s->take.samples[i] = NULL;
		}
		atomic_store(&s->capture, CAPTURE_OFF);
	} else if (action == CAPTURE_FINISH && state == CAPTURE_WRITING)
		atomic_compare_exchange_strong(&s->capture, &state, CAPTURE_ENDING);
	return NULL;
}

static void copy_output(const Session *s, const Score *score, int id, float *out, size_t frames) {
	const float *audio = s->audio + id * BLOCK * 2;
	if (score->nodes[id].channels == 1)
		for (size_t i = 0; i < frames; ++i)
			out[2 * i] = out[2 * i + 1] = audio[i];
	else
		memcpy(out, audio, 2 * frames * sizeof(float));
}

// Copy before the next event or block overwrites the graph's buffers.
// Cancelling and rearming may change the selection, but never frees storage here.
static void capture(Session *s, const Revision *r, size_t frames) {
	int state = atomic_load(&s->capture);
	if (state == CAPTURE_OFF || state == CAPTURE_READY)
		return;
	const Loop *loop = r->loop && r->loop->to ? r->loop : NULL;
	Take *take = &s->take;
	if (state == CAPTURE_ARMED) {
		if (loop && s->time != loop->from)
			return;
		if (!atomic_compare_exchange_strong(&s->capture, &state, CAPTURE_WRITING))
			return;
		take->from = s->time;
		take->frames = 0;
		state = CAPTURE_WRITING;
	}
	if (state == CAPTURE_WRITING) {
		size_t left = capture_limit(s) - take->frames;
		size_t n = frames < left ? frames : left;
		for (int i = 0; i < MAX_CAPTURE_OUTPUTS; ++i) {
			int id = atomic_load(&s->capture_nodes[i]);
			if (id >= 0)
				copy_output(s, &r->score, id, take->samples[i] + 2 * take->frames, n);
		}
		take->frames += n;
		if (n < left && s->time + n < (loop ? loop->to : s->frames))
			return;
	}
	// Finish can arrive during the last block, when there is no next callback.
	if (!atomic_compare_exchange_strong(&s->capture, &state, CAPTURE_READY) && state == CAPTURE_ENDING)
		atomic_compare_exchange_strong(&s->capture, &state, CAPTURE_READY);
}

int session_seek(Session *s, uint64_t from) {
	if (!s->audio)
		return fail(s, "seek requires a prepared session");
	if (from > s->frames || from >= (UINT64_C(1) << 53))
		return fail(s, "position outside score");
	Revision *r = s->active;
	const Score *score = &r->score;
	CueState at = {0};
	r->rewound = 0;
	const char *error = prepare_cues(&at, score, &r->cursor, from, 1);
	if (error) {
		sequencer_seek(&r->cursor, s->time);
		free_cues(&at);
		return fail(s, error);
	}
	session_cancel(s);
	s->capture = CAPTURE_OFF;
	r->at = 0;
	clear_device_queues(s);
	s->next_off = at.next_off;
	restore_controls(s, &at);
	unsigned solo = 0;
	for (int i = 0; i < s->ntracks; ++i) {
		int flags = atomic_load(&s->tracks[i].listen);
		s->tracks[i].level = !(flags & TRACK_MUTE);
		if (flags & TRACK_SOLO)
			solo |= 1u << i;
	}
	for (int i = 0; i < s->nnodes; ++i) {
		const Node *n = score->nodes + i;
		NodeState *state = s->nodes + i;
		free(state->midi_in);
		state->midi_in = at.midi[i];
		if (state->midi_out)
			midi_clear(state->midi_out);
		for (int j = 0; j < n->ninputs; ++j) {
			InputState *input = state->inputs + j;
			input->level = !solo || ((score->nodes[n->inputs[j]].upstream | n->downstream) & solo);
			input->position = 0;
			if (input->length)
				memset(input->delay, 0, input->length * sizeof(float));
		}
		// Reset after restoring parameters; history and queued UI gestures belong to the old position.
		for (int c = 0; c < 2 && state->dsp[c].dsp; ++c)
			reset_dsp(state->dsp[c].dsp);
	}
	free(at.values);
	s->time = from;
	s->playing = 0; // Reconstructed notes begin only when the transport resumes.
	s->error = NULL;
	return 0;
}

static void sync_controls(Session *s, InputLog *log) {
	for (int i = 0; i < s->nnodes; ++i) {
		if (log)
			log->node = i;
		sync_dsp(s->nodes[i].dsp[0].dsp, s->nodes[i].dsp[1].dsp, log);
	}
}
static ProcessTime process_time(const Session *s, const Score *score, int playing) {
	double bpm = score->sequence.bpm;
	return (ProcessTime){
	    .frame = s->time, .bpm = bpm, .beat = (double)s->time / s->sample_rate * bpm / 60, .playing = playing};
}
void session_sync(Session *s) {
	sync_controls(s, NULL);
	const Score *score = session_score(s);
	if (!score)
		return;
	ProcessTime time = process_time(s, score, 0);
	for (int i = 0; i < s->nnodes; ++i)
		for (int c = 0; c < 2; ++c)
			idle_dsp(s->nodes[i].dsp[c].dsp, &time);
}

static void fade(
    const bw_slew_lim_coeffs *coeffs, float *level, float target, float *audio, int channels, size_t frames) {
	if (*level == 1.f && target == 1.f)
		return;
	bw_slew_lim_state state;
	bw_slew_lim_reset_state(coeffs, &state, *level);
	for (size_t i = 0; i < frames; ++i) {
		*level = bw_slew_lim_process1(coeffs, &state, target);
		for (int c = 0; c < channels; ++c)
			audio[i * channels + c] *= *level;
	}
}

static void input_audio(Session *s, const Score *score, int id, int index, unsigned solo,
    const bw_slew_lim_coeffs *slew, float *audio, size_t frames) {
	const Node *node = score->nodes + id;
	int source_id = node->inputs[index];
	const Node *source = score->nodes + source_id;
	const float *input = s->audio + source_id * BLOCK * 2;
	InputState *state = s->nodes[id].inputs + index;
	float *level = &state->level;
	float target = !solo || ((source->upstream | node->downstream) & solo);
	if (!s->clock)
		*level = target;
	if (!state->length)
		bw_buf_copy(input, audio, frames * source->channels);
	else
		for (size_t i = 0; i < frames * source->channels; ++i) {
			audio[i] = state->delay[state->position];
			state->delay[state->position] = input[i];
			if (++state->position == state->length)
				state->position = 0;
		}
	fade(slew, level, target, audio, source->channels, frames);
}

static int process(
    Session *s, const Score *score, int id, unsigned solo, const bw_slew_lim_coeffs *slew, float *out, size_t frames) {
	const Node *node = score->nodes + id;
	NodeState *state = s->nodes + id;
	float input[BLOCK * 2];
	MidiBuffer *messages = state->midi_in ? &state->midi_in->messages : NULL;
	if (node->midi_source)
		return midi_merge(state->midi_out, messages, 0);
	if (!node->ninputs) {
		if (render_plugin(state->dsp, out, NULL, frames, messages, state->midi_out))
			return fail(s, "plugin processing failed");
		return 0;
	}
	if (!node->path) {
		bw_pan_coeffs panner;
		bw_pan_init(&panner);
		bw_pan_set_sample_rate(&panner, s->sample_rate);
		bw_pan_set_pan(&panner, state->values[1]);
		bw_pan_reset_coeffs(&panner);
		bw_balance_coeffs balance;
		bw_balance_init(&balance);
		bw_balance_set_sample_rate(&balance, s->sample_rate);
		bw_balance_set_balance(&balance, state->values[1]);
		bw_balance_reset_coeffs(&balance);
		bw_buf_fill(0, out, 2 * frames);
		// The scheduler has already split at every control change.
		for (int j = 0; j < node->ninputs; ++j) {
			input_audio(s, score, id, j, solo, slew, input, frames);
			int channels = score->nodes[node->inputs[j]].channels;
			bw_buf_scale(input, state->values[0], input, channels * frames);
			if (!bw_has_only_finite(input, channels * frames))
				return fail(s, "non-finite audio");
			if (channels == 1) {
				for (size_t k = frames; k-- > 0;) {
					float x = input[k];
					bw_pan_process1(&panner, x, input + 2 * k, input + 2 * k + 1);
				}
			} else {
				for (float *frame = input; frame < input + 2 * frames; frame += 2)
					bw_balance_process1(&balance, frame[0], frame[1], frame, frame + 1);
			}
			bw_buf_mix(out, input, out, 2 * frames);
		}
		return 0;
	}
	input_audio(s, score, id, 0, solo, slew, input, frames);
	if (state->dsp[1].dsp) {
		float mono[BLOCK], tmp[BLOCK];
		for (int c = 0; c < 2; ++c) {
			for (size_t i = 0; i < frames; ++i)
				mono[i] = input[2 * i + c];
			if (render_plugin(state->dsp + c, tmp, mono, frames, NULL, NULL))
				return fail(s, "plugin processing failed");
			for (size_t i = 0; i < frames; ++i)
				out[2 * i + c] = tmp[i];
		}
	} else {
		if (score->nodes[node->inputs[0]].channels == 1 && node->config.input == 2)
			for (size_t i = frames; i-- > 0;)
				input[2 * i] = input[2 * i + 1] = input[i];
		if (render_plugin(state->dsp, out, input, frames, messages, state->midi_out))
			return fail(s, "plugin processing failed");
	}
	return 0;
}

static int render_audio(Session *s, const Score *score, const bw_slew_lim_coeffs *slew, float *out, size_t frames) {
	ProcessTime time = process_time(s, score, s->playing);
	unsigned solo = 0, mute = 0;
	for (int i = 0; i < s->ntracks; ++i) {
		int flags = atomic_load_explicit(&s->tracks[i].listen, memory_order_relaxed);
		if (flags & TRACK_SOLO)
			solo |= 1u << i;
		if (flags & TRACK_MUTE)
			mute |= 1u << i;
	}
	for (int i = 0; i < score->norder; ++i) {
		int id = score->order[i];
		const Node *node = score->nodes + id;
		float *audio = s->audio + id * BLOCK * 2;
		NodeState *state = s->nodes + id;
		if (node->path)
			state->dsp[0].time = state->dsp[1].time = time;
		if (state->midi_out)
			midi_clear(state->midi_out);
		for (int j = 0; j < node->nmidi_inputs; ++j)
			if (midi_merge(&state->midi_in->messages, s->nodes[node->midi_inputs[j]].midi_out, 0))
				return fail(s, "MIDI buffer overflow");
		if (process(s, score, id, solo, slew, audio, frames))
			return -1;
		if (state->midi_in)
			midi_clear(&state->midi_in->messages);
		if (node->track) {
			int j = node->track - 1;
			TrackState *track = s->tracks + j;
			float target = !(mute & (1u << j));
			if (!s->clock)
				track->level = target;
			fade(slew, &track->level, target, audio, 2, frames);
		}
		if (!bw_has_only_finite(audio, frames * node->channels))
			return fail(s, "non-finite audio");
	}
	if (!s->offline) {
		unsigned cursors[MAX_NODES] = {0};
		for (;;) {
			int first = -1;
			uint32_t earliest = UINT32_MAX;
			for (int i = 0; i < s->nnodes; ++i) {
				MidiBuffer *b = s->nodes[i].midi_out;
				if (atomic_load(&s->midi_capture[i]) && b && cursors[i] < b->count &&
				    b->events[cursors[i]].frame < earliest) {
					earliest = b->events[cursors[i]].frame;
					first = i;
				}
			}
			if (first < 0)
				break;
			MidiBuffer *b = s->nodes[first].midi_out;
			const MidiEvent *e = b->events + cursors[first]++;
			MidiPacket p = {.node = first, .frame = s->clock + e->frame, .size = e->size};
			memcpy(p.data, b->data + e->offset, e->size);
			if (midi_push(s->midi_out, &p))
				return fail(s, "MIDI device output overflow");
		}
	}
	if (score->has_output)
		copy_output(s, score, score->output, out, frames);
	else
		memset(out, 0, 2 * frames * sizeof(float));
	return 0;
}

void session_free(Session *s) {
	session_cancel(s);
	for (int i = 0; i < s->nnodes; ++i) {
		close_plugin(s->nodes[i].dsp);
		close_plugin(s->nodes[i].dsp + 1);
		for (int j = 0; j < s->nodes[i].ninputs; ++j)
			free(s->nodes[i].inputs[j].delay);
		free(s->nodes[i].inputs);
		free(s->nodes[i].midi_in);
		free(s->nodes[i].midi_out);
	}
	revision_free(s->active);
	for (int i = 0; i < MAX_CAPTURE_OUTPUTS; ++i)
		free(s->take.samples[i]);
	free(s->audio);
	record_free(&s->recorder);
	free(s->midi_in);
	free(s->midi_out);
	*s = (Session){0};
}

int session_activate(Session *s, Score *score) {
	if (s->active || s->audio || !score->sealed)
		return fail(s, "activation requires an empty session and a prepared score");
	Revision *r = calloc(1, sizeof(*r));
	if (!r)
		return fail(s, "out of memory");
	r->score = *score;
	Session next = {.modules = s->modules,
	    .sample_rate = score->sample_rate,
	    .frames = score->frames,
	    .nnodes = score->nnodes,
	    .ntracks = score->ntracks};
	const char *error = "out of memory";
	if (sequencer_init(&r->cursor, &r->score.sequence, score->sample_rate, 0))
		goto fail;
	next.audio = calloc(score->nnodes, BLOCK * 2 * sizeof(float));
	next.midi_in = calloc(1, sizeof(MidiQueue));
	next.midi_out = calloc(1, sizeof(MidiQueue));
	if (!next.audio || !next.midi_in || !next.midi_out)
		goto fail;
	for (int i = 0; i < score->nnodes; ++i) {
		const Node *n = score->nodes + i;
		NodeState *state = next.nodes + i;
		if (n->config.midi_output && !(state->midi_out = calloc(1, sizeof(MidiBuffer))))
			goto fail;
		if (n->ninputs && !(state->inputs = calloc(n->ninputs, sizeof(InputState))))
			goto fail;
		state->ninputs = n->ninputs;
		if (!n->path)
			continue;
		int count = n->channels == 2 && n->config.output == 1 ? 2 : 1;
		for (int c = 0; c < count; ++c) {
			state->dsp[c].modules = s->modules;
			if (open_plugin(state->dsp + c, n->path, &n->config, score->sample_rate)) {
				error = "cannot open plugin";
				goto fail;
			}
		}
	}
	if (prepare_latency(&next, score)) {
		error = next.error;
		goto fail;
	}
	next.active = r;
	if (session_seek(&next, 0)) {
		error = next.error;
		next.active = NULL;
		goto fail;
	}
	*score = (Score){0};
	*s = next;
	return 0;
fail:
	session_free(&next);
	sequencer_free(&r->cursor);
	free(r); // The caller still owns the score.
	return fail(s, error);
}

static int same(const char *a, const char *b) {
	return (!a && !b) || (a && b && !strcmp(a, b));
}

static int same_config(const PluginConfig *a, const PluginConfig *b) {
	if (a->midi_output != b->midi_output || a->input != b->input || a->output != b->output || a->midi != b->midi ||
	    a->input_offset != b->input_offset || a->inputs != b->inputs || a->nparams != b->nparams ||
	    a->format != b->format || !same(a->id, b->id) || a->to_ui != b->to_ui || a->to_dsp != b->to_dsp)
		return 0;
	for (int i = 0; i < a->nparams; ++i) {
		const Parameter *x = a->parameters + i, *y = b->parameters + i;
		if (x->id != y->id || x->flags != y->flags || x->minimum != y->minimum || x->maximum != y->maximum)
			return 0;
	}
	return 1;
}

static const char *match_live_score(const Score *active, const Score *next, int *map) {
	if (!active || !active->live || !next->live || !next->sealed || active->sample_rate != next->sample_rate)
		return "Score type changed. Restart playback to apply";
	if (active->sequence.bpm != next->sequence.bpm)
		return "Tempo changed. Restart playback to apply";
	if (active->frames != next->frames)
		return "Duration changed. Restart playback to apply";
	if (active->has_master != next->has_master || active->nnodes != next->nnodes || active->ntracks != next->ntracks)
		return "Graph changed. Restart playback to apply";

	unsigned char used[MAX_NODES] = {0};
	for (int i = 0; i < next->nnodes; ++i) {
		int j = score_find_node(active, next->nodes[i].key);
		if (j < 0 || used[j])
			return "Live updates need matching node IDs. Restart playback to apply";
		used[j] = 1;
		map[i] = j;
	}
	if (next->has_output != active->has_output || (next->has_output && map[next->output] != active->output))
		return "Output changed. Restart playback to apply";
	for (int i = 0; i < next->nnodes; ++i) {
		const Node *a = next->nodes + i, *b = active->nodes + map[i];
		if (!same(a->path, b->path) || !same(a->name, b->name) || a->channels != b->channels || a->track != b->track ||
		    a->midi_source != b->midi_source || a->midi_output != b->midi_output ||
		    a->nmidi_inputs != b->nmidi_inputs || a->ninputs != b->ninputs || !same_config(&a->config, &b->config))
			return "Node changed. Restart playback to apply";
		for (int j = 0; j < a->nmidi_inputs; ++j)
			if (map[a->midi_inputs[j]] != b->midi_inputs[j])
				return "MIDI routing changed. Restart playback to apply";
		for (int j = 0; j < a->ninputs; ++j)
			if (map[a->inputs[j]] != b->inputs[j])
				return "Routing changed. Restart playback to apply";
	}
	return NULL;
}

int session_update(Session *s, Score *next, uint64_t earliest, unsigned revision, int *mapping) {
	const char *error = "Wait for the pending update";
	if (atomic_load(&s->pending))
		goto fail;
	session_collect(s);
	int map[MAX_NODES];
	error = match_live_score(session_score(s), next, map);
	if (error)
		goto fail;
	Revision *current = s->active;
	const Loop *loop = atomic_load(&current->loop_edit);
	if (!loop)
		loop = current->loop;
	uint64_t at = sequence_boundary(&next->sequence, s->sample_rate, earliest);
	// A short range may never reach the next grid. Its end is also a boundary.
	if (loop && loop->to && (at >= loop->to || at < loop->from))
		at = loop->to;
	error = "no update boundary before the end of the score";
	if (at == UINT64_MAX || (at >= s->frames && !(loop && at == loop->to)))
		goto fail;
	Revision *r = calloc(1, sizeof(*r));
	error = "out of memory";
	if (!r)
		goto fail;
	r->score = *next;
	if (sequencer_init(&r->cursor, &r->score.sequence, s->sample_rate, at)) {
		free(r);
		goto fail;
	}
	if (loop && loop->to) {
		error = prepare_loop(r, loop->from, loop->to, &r->loop);
		if (error) {
			sequencer_free(&r->cursor);
			free(r);
			goto fail;
		}
		CueState state = r->loop->state;
		for (int i = 0; i < s->nnodes; ++i)
			r->loop->state.midi[map[i]] = state.midi[i];
		for (size_t i = 0; i < state.count; ++i)
			state.values[i].node = map[state.values[i].node];
	}
	score_remap(&r->score, map);
	r->at = at;
	r->revision = revision;
	if (mapping)
		memcpy(mapping, map, s->nnodes * sizeof(int));
	*next = (Score){0};
	atomic_store(&s->capture, CAPTURE_OFF);
	atomic_store(&s->pending, r);
	return 0;
fail:
	next->error = error;
	return -1;
}

static void transport(Session *s, int playing) {
	if (s->playing == playing)
		return;
	for (int i = 0; i < s->nnodes; ++i) {
		MidiInput *input = s->nodes[i].midi_in;
		if (!input)
			continue;
		for (int ch = 0; ch < 16; ++ch)
			if (input->sustain[ch] && !input->external_sustain[ch])
				midi_add(&input->messages, 0, (uint8_t[]){0xb0 | ch, 64, playing ? input->sustain[ch] : 0}, 3);
		for (unsigned j = 0; j < input->nnotes; ++j) {
			int key = input->order[j];
			ScheduledNote *note = input->notes + key;
			if (note->end && !input->external_notes[key])
				note_message(input, key, playing && note->end > s->time ? note->velocity : 0);
		}
	}
	s->playing = playing;
}

static void adopt_revision(Session *s, Revision *pending) {
	Revision *old = s->active;
	for (int i = 0; i < s->nnodes; ++i) {
		const Node *n = old->score.nodes + i;
		for (int j = 0; j < n->config.nparams; ++j) {
			const Parameter *p = n->config.parameters + j;
			double value = pending->score.nodes[i].config.parameters[j].value;
			if (!(p->flags & PARAM_OUTPUT) && value != p->value)
				set_control(s, i, j, value);
		}
	}
	s->active = pending;
	atomic_store(&s->retired, old);
	atomic_store(&s->revision, pending->revision);
	atomic_store(&s->pending, NULL);
}

static size_t sequence_block(Session *s, size_t frames) {
	Revision *r = s->active;
	Revision *pending = atomic_load(&s->pending);
	// A range edit published during this callback takes effect next block.
	if (pending && atomic_load(&r->loop_edit))
		pending = NULL;
	if (pending && pending->at <= s->time) {
		if (pending->at < s->time) {
			// Publication missed the grid. A wrap also adopts any pending revision.
			pending->at = sequence_boundary(&pending->score.sequence, s->sample_rate, s->time);
			sequencer_seek(&pending->cursor, pending->at);
		} else {
			adopt_revision(s, pending);
			r = pending;
			pending = NULL;
		}
	}
	Sequencer *cursor = &r->cursor;
	// Parameters precede note-offs and note-ons at a shared sample.
	while (sequencer_next(cursor) <= s->time && sequencer_peek(cursor, NULL)->parameter != -1) {
		const Cue *cue = sequencer_peek(cursor, NULL);
		if (cue->parameter == -2) {
			MidiInput *input = s->nodes[cue->node].midi_in;
			midi_add(&input->messages, 0, cue->midi, cue->midi_size);
			if ((cue->midi[0] & 0xf0) == 0xb0 && cue->midi[1] == 64)
				input->sustain[cue->midi[0] & 15] = cue->midi[2];
		} else
			set_control(s, cue->node, cue->parameter, cue->value);
		sequencer_pop(cursor);
	}
	if (s->next_off <= s->time) {
		s->next_off = UINT64_MAX;
		for (int i = 0; i < s->nnodes; ++i) {
			MidiInput *input = s->nodes[i].midi_in;
			if (!input || !input->nnotes)
				continue;
			for (int pitch = 0; pitch < 16 * 128; ++pitch) {
				ScheduledNote *note = input->notes + pitch;
				if (note->end && note->end <= s->time) {
					if (!input->external_notes[pitch])
						note_message(input, pitch, 0);
					held_note(input, pitch, 0, 0);
				}
				if (note->end && note->end < s->next_off)
					s->next_off = note->end;
			}
		}
	}
	while (sequencer_next(cursor) <= s->time) {
		uint64_t end;
		const Cue *cue = sequencer_peek(cursor, &end);
		MidiInput *input = s->nodes[cue->node].midi_in;
		int key = cue->channel * 128 + cue->pitch;
		if (input->notes[key].end || input->external_notes[key])
			note_message(input, key, 0);
		note_message(input, key, cue->velocity);
		held_note(input, key, end, cue->velocity);
		if (end < s->next_off)
			s->next_off = end;
		sequencer_pop(cursor);
	}
	uint64_t next = sequencer_next(cursor);
	if (s->next_off < next)
		next = s->next_off;
	if (pending && pending->at < next)
		next = pending->at;
	if (next - s->time < frames)
		frames = next - s->time;
	return frames;
}

static int render(Session *s, float *out, size_t frames, int playing) {
	if (!s->audio || (playing && frames > s->frames - s->time))
		return fail(s, "render outside session");
	transport(s, playing);
	bw_slew_lim_coeffs slew;
	bw_slew_lim_init(&slew);
	bw_slew_lim_set_sample_rate(&slew, s->sample_rate);
	bw_slew_lim_set_max_rate(&slew, 1.f / .005f);
	bw_slew_lim_reset_coeffs(&slew);
	while (frames) {
		if (atomic_load(&s->midi_in->failed) || atomic_load(&s->midi_out->failed))
			return fail(s, "MIDI device queue overflow");
		const Loop *loop = playing ? s->active->loop : NULL;
		uint64_t until = loop && loop->to ? loop->to : s->frames;
		uint64_t frame = playing ? s->time : s->clock;
		InputLog *log = NULL;
		if (!s->offline && (playing || !s->frames))
			log = record_begin(&s->recorder, frame, !loop || !loop->to || frame == loop->from);
		MidiPacket packet;
		for (unsigned i = 0; i < MIDI_EVENTS && midi_pop(s->midi_in, &packet); ++i) {
			if (!s->offline && device_message(s->nodes[packet.node].midi_in, &packet, playing)) {
				if (log)
					record_end(&s->recorder, frame, 1, NULL);
				return fail(s, "MIDI input overflow");
			}
			if (log && packet.data[0] < 0xf0 && packet.size <= 3) {
				InputEvent event = {.frame = frame, .node = packet.node, .parameter = -1};
				memcpy(event.midi, packet.data, packet.size);
				record_input(log, event);
			}
		}
		sync_controls(s, log);
		size_t n = frames < BLOCK ? frames : BLOCK;
		if (playing)
			n = sequence_block(s, n);
		const Revision *r = s->active;
		int error = render_audio(s, &r->score, &slew, out, n);
		if (log)
			record_end(&s->recorder, frame + n, error || (playing && frame + n == until), error ? NULL : out);
		if (error)
			return -1;
		if (playing) {
			capture(s, r, n);
			s->time += n;
		} else
			record_monitor(&s->recorder, out, n);
		s->clock += n;
		out += 2 * n;
		frames -= n;
	}
	return 0;
}

// Release only sequenced notes. Device-held keys and all DSP history survive.
static void return_to_start(Session *s, Revision *r) {
	const Loop *loop = r->loop;
	const CueState *at = &loop->state;
	transport(s, 0);
	restore_controls(s, at);
	for (int i = 0; i < s->nnodes; ++i) {
		MidiInput *input = s->nodes[i].midi_in;
		if (!input)
			continue;
		const MidiInput *saved = at->midi[i];
		midi_merge(&input->messages, &saved->messages, 0);
		memcpy(input->sustain, saved->sustain, sizeof(input->sustain));
		for (unsigned j = 0; j < input->nnotes; ++j)
			input->notes[input->order[j]].end = 0;
		input->nnotes = saved->nnotes;
		for (unsigned j = 0; j < saved->nnotes; ++j) {
			int key = saved->order[j];
			input->order[j] = key;
			input->notes[key] = saved->notes[key];
		}
	}
	sequencer_restore(&r->cursor, &loop->cursor, r->rewound);
	r->rewound = 1;
	s->next_off = at->next_off;
	s->time = loop->from;
}

int session_play(Session *s, float *out, size_t *frames) {
	Revision *r = s->active;
	if (!r)
		return fail(s, "playback requires a prepared session");
	accept_loop(r);
	if (!r->loop || !r->loop->to) {
		if (s->frames - s->time < *frames)
			*frames = s->frames - s->time;
		return *frames ? session_render(s, out, *frames) : 0;
	}
	if (s->time < r->loop->from || s->time >= r->loop->to)
		return_to_start(s, r);
	size_t left = *frames;
	while (left) {
		uint64_t until = r->loop->to - s->time;
		size_t n = until < left ? (size_t)until : left;
		if (session_render(s, out, n))
			return -1;
		r = s->active;
		out += 2 * n;
		left -= n;
		if (s->time == r->loop->to) {
			Revision *pending = atomic_load(&s->pending);
			if (pending && !atomic_load(&r->loop_edit)) {
				pending->at = 0;
				adopt_revision(s, pending);
				r = pending;
			}
			return_to_start(s, r);
		}
	}
	return 0;
}

int session_render(Session *s, float *out, size_t frames) {
	return render(s, out, frames, 1);
}
int session_monitor(Session *s, float *out, size_t frames) {
	return render(s, out, frames, 0);
}

int session_poll(Session *s) {
	int restart = 0;
	for (int i = 0; i < s->nnodes; ++i)
		for (int c = 0; c < 2; ++c) {
			int status = poll_dsp(s->nodes[i].dsp[c].dsp);
			if (status < 0)
				return fail(s, "plugin callback failed");
			restart |= status;
		}
	return restart;
}
int session_restart(Session *s) {
	for (int i = 0; i < s->nnodes; ++i)
		for (int c = 0; c < 2; ++c)
			if (restart_dsp(s->nodes[i].dsp[c].dsp))
				return fail(s, "plugin configuration changed; prepare the score again");
	return prepare_latency(s, session_score(s));
}

int session_offline(Session *s, int offline) {
	if (!s->audio)
		return fail(s, "render mode requires a prepared session");
	offline = !!offline;
	if (s->offline == offline)
		return 0;
	int failed = 0;
	const char *error = "plugin rejected render mode";
	session_sync(s);
	for (int i = 0; i < s->nnodes; ++i)
		for (int c = 0; c < 2; ++c)
			if (offline_dsp(s->nodes[i].dsp[c].dsp, offline))
				goto rollback;
	if (prepare_latency(s, session_score(s))) {
		error = s->error;
		goto rollback;
	}
	s->offline = offline;
	return 0;
rollback:
	for (int i = 0; i < s->nnodes; ++i)
		for (int c = 0; c < 2; ++c)
			failed |= offline_dsp(s->nodes[i].dsp[c].dsp, s->offline);
	if (failed)
		return fail(s, "cannot restore render mode; prepare the score again");
	if (prepare_latency(s, session_score(s)))
		return -1;
	return fail(s, error);
}

int session_state(Session *s, int node, State *state, int write) {
	if (!state || !s->audio || node < 0 || node >= s->nnodes || !s->nodes[node].dsp[0].dsp)
		return -1;
	session_sync(s);
	State saved = {0};
	int result = state_dsp(s->nodes[node].dsp[0].dsp, write ? &saved : state, write);
	if (!result && !write && s->nodes[node].dsp[1].dsp)
		result = state_dsp(s->nodes[node].dsp[1].dsp, state, 0);
	session_sync(s);
	if (session_poll(s) < 0 || session_restart(s))
		result = -1;
	if (write && !result) {
		state_free(state);
		*state = saved;
	} else
		state_free(&saved);
	return result;
}

int session_midi(Session *s, int node, const uint8_t *data, size_t size) {
	if (!s->audio || node < 0 || node >= s->nnodes || !s->nodes[node].midi_in || !midi_valid(data, size))
		return -1;
	MidiPacket p = {.node = node, .size = size};
	memcpy(p.data, data, size);
	return midi_push(s->midi_in, &p);
}
void session_midi_panic(Session *s) {
	if (!s->midi_in)
		return;
	clear_device_queues(s);
	for (int i = 0; i < s->nnodes; ++i) {
		MidiInput *input = s->nodes[i].midi_in;
		if (!input || !input->external_channels)
			continue;
		for (int key = 0; key < 16 * 128; ++key)
			if (input->external_notes[key]) {
				note_message(input, key, 0);
				input->external_notes[key] = 0;
			}
		for (int ch = 0; ch < 16; ++ch) {
			if (!(input->external_channels & (1u << ch)))
				continue;
			midi_add(&input->messages, 0, (uint8_t[]){0xb0 | ch, 64, 0}, 3);
			midi_add(&input->messages, 0, (uint8_t[]){0xb0 | ch, 123, 0}, 3);
		}
		input->external_channels = 0;
		memset(input->external_sustain, 0, sizeof(input->external_sustain));
	}
}

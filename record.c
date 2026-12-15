#include "record.h"
#include <stdlib.h>
#include <string.h>

enum { OFF, ARMED, ACTIVE, WRITING, DRAIN, ENDING, READY };

static void reserve(Recorder *r) {
	unsigned capacity = atomic_load(&r->capacity);
	if (capacity == MIX_PAGES * MIX_PAGE || capacity - atomic_load(&r->frames) >= MIX_PAGE)
		return;
	float *page = malloc(2 * MIX_PAGE * sizeof(float));
	if (page) {
		r->mix[capacity / MIX_PAGE] = page;
		atomic_store(&r->capacity, capacity + MIX_PAGE);
	}
}

static void free_mix(Recorder *r) {
	unsigned pages = atomic_load(&r->capacity) / MIX_PAGE;
	for (unsigned i = 0; i < pages; ++i)
		free(r->mix[i]);
	atomic_store(&r->capacity, 0);
}

void record_free(Recorder *r) {
	free(r->log.events);
	free_mix(r);
}

void record_poll(Recorder *r) {
	if (r->discarding) {
		// A callback may still be writing the final block or playing the mix.
		if (!record_finish(r, 0) || atomic_load(&r->reading))
			return;
		atomic_store(&r->frames, 0);
		free_mix(r);
		r->discarding = 0;
		return;
	}
	int state = atomic_load(&r->state);
	if ((state == ACTIVE || state == WRITING) && r->capacity)
		reserve(r);
}

void record_discard(Recorder *r) {
	atomic_store(&r->replay, 0);
	r->discarding = 1;
	record_poll(r);
}

const char *record_arm(Recorder *r, int audio) {
	int state = atomic_load(&r->state);
	if (state != OFF && state != READY)
		return "Recording busy";
	record_discard(r);
	if (r->discarding)
		return "Recording busy";
	if (!r->log.events && !(r->log.events = malloc(RECORD_LIMIT * sizeof(InputEvent))))
		return "Out of memory";
	if (audio)
		reserve(r);
	r->log = (InputLog){.events = r->log.events};
	atomic_store(&r->state, ARMED);
	return NULL;
}

const char *record_replay(Recorder *r, int play) {
	if (play && (r->discarding || atomic_load(&r->state) != OFF || !r->frames))
		return "No recorded mix";
	atomic_store(&r->replay, play ? 1 : 0);
	return NULL;
}

int record_waiting(const Recorder *r) {
	return atomic_load(&r->state) == ARMED;
}

int record_ready(const Recorder *r) {
	return atomic_load(&r->state) == READY;
}

const InputLog *record_finish(Recorder *r, int drain) {
	static const InputLog empty;
	int state = atomic_load(&r->state);
	for (;;) {
		if (state == OFF)
			return &empty;
		if (state == ENDING || (drain && (state == WRITING || state == DRAIN)))
			return NULL;
		int next = state == WRITING ? ENDING : drain && state == ACTIVE ? DRAIN : OFF;
		if (atomic_compare_exchange_weak(&r->state, &state, next))
			return next == OFF ? &r->log : NULL;
	}
}

InputLog *record_begin(Recorder *r, uint64_t frame, int at_start) {
	int state = atomic_load(&r->state);
	do {
		if (state != ACTIVE && state != DRAIN && !(state == ARMED && at_start))
			return NULL;
	} while (!atomic_compare_exchange_strong(&r->state, &state, state == DRAIN ? ENDING : WRITING));
	if (state == ARMED)
		r->log.from = frame;
	r->log.to = frame;
	return &r->log;
}

static void copy_mix(Recorder *r, unsigned at, unsigned n, float *out, const float *in) {
	while (n) {
		float *page = r->mix[at / MIX_PAGE] + 2 * (at % MIX_PAGE);
		unsigned count = MIX_PAGE - at % MIX_PAGE;
		if (count > n)
			count = n;
		if (out) {
			memcpy(out, page, 2 * count * sizeof(float));
			out += 2 * count;
		} else {
			memcpy(page, in, 2 * count * sizeof(float));
			in += 2 * count;
		}
		at += count;
		n -= count;
	}
}

void record_monitor(Recorder *r, float *out, unsigned frames) {
	if (!atomic_load(&r->replay))
		return;
	// Claim the pages before checking again. Discard can stop playback at any
	// time, but the control thread only frees the mix between reads.
	atomic_store(&r->reading, 1);
	unsigned cursor = atomic_load(&r->replay);
	unsigned end = atomic_load(&r->frames);
	if (cursor && cursor <= end) {
		unsigned left = end - (cursor - 1);
		copy_mix(r, cursor - 1, left < frames ? left : frames, out, NULL);
		atomic_compare_exchange_strong(&r->replay, &cursor, left <= frames ? 0 : cursor + frames);
	}
	atomic_store(&r->reading, 0);
}

void record_end(Recorder *r, uint64_t until, int last, const float *mix) {
	// If we run out of pages, keep the contiguous prefix and all input events.
	unsigned at = atomic_load(&r->frames), capacity = atomic_load(&r->capacity);
	if (mix && at < capacity && r->log.to - r->log.from == at) {
		unsigned n = until - r->log.to;
		if (n > capacity - at)
			n = capacity - at;
		copy_mix(r, at, n, NULL, mix);
		atomic_store(&r->frames, at + n);
	}
	r->log.to = until;
	int state = WRITING;
	if (!atomic_compare_exchange_strong(&r->state, &state, last || r->log.full ? READY : ACTIVE))
		atomic_store(&r->state, READY); // Finish requested during this block.
}

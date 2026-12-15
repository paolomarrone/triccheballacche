#include "record.h"
#include <stdlib.h>

enum { OFF, ARMED, ACTIVE, WRITING, DRAIN, ENDING, READY };

const char *record_arm(Recorder *r) {
	int state = atomic_load(&r->state);
	if (state != OFF && state != READY)
		return "Recording busy";
	if (!r->log.events && !(r->log.events = malloc(RECORD_LIMIT * sizeof(InputEvent))))
		return "Out of memory";
	r->log = (InputLog){.events = r->log.events};
	atomic_store(&r->state, ARMED);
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

void record_end(Recorder *r, uint64_t until, int last) {
	r->log.to = until;
	int state = WRITING;
	if (!atomic_compare_exchange_strong(&r->state, &state, last || r->log.full ? READY : ACTIVE))
		atomic_store(&r->state, READY); // Finish requested during this block.
}

#ifndef RECORD_H
#define RECORD_H
#include <stdatomic.h>
#include <stdint.h>

// Device input and manual edits at the sample where the engine received them.
// One writer (audio), bounded storage allocated by the control thread.
enum { RECORD_LIMIT = 16384 };
typedef struct {
	uint64_t frame;
	int node, parameter; // -1 for a MIDI channel message.
	union {
		double value;
		uint8_t midi[3];
	};
} InputEvent;

typedef struct {
	InputEvent *events;
	uint64_t from, to;
	unsigned count;
	int node, full;
} InputLog;

static inline void record_input(InputLog *log, InputEvent event) {
	if (log->count == RECORD_LIMIT)
		log->full = 1;
	else
		log->events[log->count++] = event;
}

static inline void record_edit(InputLog *log, int parameter, double value) {
	record_input(log, (InputEvent){.frame = log->to, .node = log->node, .parameter = parameter, .value = value});
}

// Cache the local stereo mix in 1 MiB pages. The control thread publishes
// pages ahead of the writer. Replay neither seeks nor sends MIDI to devices.
enum { MIX_PAGE = 131072, MIX_PAGES = 128 };
typedef struct {
	atomic_int state, reading;
	int discarding; // Control thread only.
	InputLog log;
	float *mix[MIX_PAGES];
	atomic_uint capacity, frames, replay; // Stereo frames. Replay cursor + 1, or zero when stopped.
} Recorder;

const char *record_arm(Recorder *r, int audio);
// Grow the mix and reclaim discarded takes on the control thread.
void record_poll(Recorder *r);
const char *record_replay(Recorder *r, int play);
void record_discard(Recorder *r);
void record_free(Recorder *r);
int record_waiting(const Recorder *r);
int record_ready(const Recorder *r);
// Drain one more block to collect pending edits while audio is running. Retry on NULL.
const InputLog *record_finish(Recorder *r, int drain);
// Audio thread. With a loop, wait for the next A and finish at B.
InputLog *record_begin(Recorder *r, uint64_t frame, int at_start);
void record_end(Recorder *r, uint64_t until, int last, const float *mix);
void record_monitor(Recorder *r, float *out, unsigned frames);
#endif

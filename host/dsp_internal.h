#ifndef DSP_INTERNAL_H
#define DSP_INTERNAL_H
#include "dsp.h"
#include "module.h"
#include <stdatomic.h>

enum { MESSAGE_SLOTS = 64, MAX_MESSAGE = 4096 };
typedef struct {
	atomic_uint read, write;
	size_t sizes[MESSAGE_SLOTS], limit;
	unsigned char *data;
} Messages;
int message_push(Messages *queue, size_t size, const void *data);
// Consumer only. The returned bytes remain valid until pop; pop with NULL discards them.
const void *message_peek(Messages *queue, size_t *size);
int message_pop(Messages *queue, size_t *size, void *data);
void watch_dsp(DSP *dsp, int watching);
void edit_dsp(DSP *dsp, size_t parameter, double value);
int send_dsp(DSP *dsp, size_t size, const void *data);
// Read the latest value. A zero return means the edit is still queued for the DSP.
int read_dsp(DSP *dsp, size_t parameter, double *value);
int receive_dsp(DSP *dsp, size_t *size, void *data);
void dsp_message(void *dsp, size_t size, const void *data);

typedef struct {
	void (*close)(DSP *);
	void (*set)(DSP *, size_t, double);
	void (*reset)(DSP *);
	void (*midi)(DSP *, size_t, const uint8_t *, size_t);
	int (*process)(DSP *, const float **, float **, size_t, const ProcessTime *);
	void (*sync)(DSP *);                      // Audio role, also while the device is stopped.
	void (*idle)(DSP *, const ProcessTime *); // Control thread, no concurrent rendering.
	void (*message)(DSP *, size_t, const void *);
	int (*poll)(DSP *);                // Main thread. 1 requests a quiescent restart, -1 reports an error.
	int (*restart)(DSP *);             // Main thread, no concurrent audio calls.
	int (*offline)(DSP *, int);        // Main thread, stopped; may reactivate the plugin.
	uint32_t (*latency)(DSP *);        // Main thread, active.
	int (*state)(DSP *, State *, int); // Main thread, stopped; save if write != 0.
} DspOps;
struct DSP {
	const DspOps *ops;
	Module *module;
	void *instance;
	PluginConfig config; // Borrows the Plugin's owned parameter table.
	atomic_int viewing, overflow, pending;
	atomic_uint *requested, *applied;
	_Atomic double *wanted, *values;
	Messages to_ui, to_dsp;
	MidiBuffer midi_output;
	size_t midi_frames;
};

int dsp_midi_output(DSP *dsp, uint32_t frame, const uint8_t *data, size_t size);

int perone_open(DSP *dsp, unsigned sample_rate, size_t capacity);
int clap_open(DSP *dsp, unsigned sample_rate, size_t capacity);
int lv2_open(DSP *dsp, unsigned sample_rate, size_t capacity);
int vst3_open(DSP *dsp, unsigned sample_rate, size_t capacity);
#endif

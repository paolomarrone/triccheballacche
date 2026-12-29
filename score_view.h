#ifndef SCORE_VIEW_H
#define SCORE_VIEW_H
#include "score.h"

typedef struct {
	char *file;
	int line, column;
} ScoreFrame;

typedef struct {
	ScoreFrame *frames;
	size_t count;
} ScoreOrigin;

typedef struct {
	size_t count;
	int low, high;
} ScoreSummary;

typedef struct {
	double start, end, period, max_end, min_note_end;
	uint64_t order;
	size_t first_origin, norigins;
	ScoreSummary summary;
	int pitch, velocity; // pitch -1: parameter.
	int parameter, stream;
	uint8_t channel, midi[3], midi_size;
	double value;
} ScoreEvent;

typedef struct {
	int inputs[MAX_NODES], ninputs, channels;
	int midi_inputs[MAX_NODES], nmidi_inputs, midi_in, midi_out;
	unsigned upstream, downstream;
	char *label, *key;
	int site;                      // Origin of the plugin call, or -1.
	char *name, *bundle, *product; // Product JSON is encoded by Janet before teardown.
	Parameter *parameters;
	int nparams;
	ScoreEvent *events;
	size_t *by_order, count;
	size_t *controls, *offsets; // Event indices grouped by parameter, in time order.
} ScoreNode;

// An owned, immutable visual snapshot. Rendering never reads the live DSP or mixer state.
typedef struct {
	ScoreNode nodes[MAX_NODES];
	Track tracks[MAX_TRACKS + 1];
	int nnodes, ntracks, output;
	double end, active_from; // Source tracking starts at this revision's activation, not at hypothetical earlier notes.
	int repeating;
	unsigned sample_rate;
	ScoreOrigin *origins;
	size_t norigins, *references, nreferences;
} ScoreView;

// Copy actual scheduled events. Optional origins attach by node and original event order before indexing.
int score_view_init(ScoreView *view, const Score *score);
int score_view_index(ScoreView *view);
void score_view_free(ScoreView *view);
void score_view_remap(ScoreView *view, const int *mapping);
void score_view_activate(ScoreView *view, uint64_t at);
// Overlapping events in [from, to). Sources use an 80 ms pulse; notes retain their exact duration.
// Returning zero from visit stops the query. Subtrees outside the interval are skipped.
void score_view_visit(const ScoreView *view, int node, double from, double to, int notes_only,
    int (*visit)(const ScoreEvent *, void *), void *context);
// Exact overlap counts and pitch bounds; fully covered subtrees are aggregated at once.
ScoreSummary score_view_summary(const ScoreView *view, int node, double from, double to);
const ScoreEvent *score_view_find(const ScoreView *view, int node, uint64_t order);

enum { SCORE_AUTOMATION_POINTS = 512 };
typedef struct {
	double time, cycle;
	uint64_t order;
	double value;
	int stream;
} ScoreControl;
typedef struct {
	ScoreControl points[SCORE_AUTOMATION_POINTS + 1];
	double low[SCORE_AUTOMATION_POINTS], high[SCORE_AUTOMATION_POINTS];
	size_t count;
	int dense;
} ScoreAutomation;
// Exact held values and changes, or bounded min/max bins when zoomed out.
// Includes the value at from; periodic templates are queried without expanding past cycles.
int score_view_automation(
    const ScoreView *view, int node, int parameter, double from, double to, size_t bins, ScoreAutomation *out);
#endif

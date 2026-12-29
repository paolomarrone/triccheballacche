#include "score_view_json.h"
#include "clip.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

static int integer(double value, double lo, double hi) {
	return isfinite(value) && value >= lo && value <= hi && value == floor(value);
}

static void metadata(Json *json, const ScoreView *view, unsigned revision) {
	json_print(
	    json, ",\"score\":{\"revision\":%u,\"end\":%.17g,\"output\":%d,\"nodes\":[", revision, view->end, view->output);
	for (int i = 0; i < view->nnodes; ++i) {
		const ScoreNode *node = view->nodes + i;
		ScoreSummary summary = node->count ? node->events[node->count / 2].summary : (ScoreSummary){0};
		json_print(json, "%s{\"name\":", i ? "," : "");
		json_string(json, node->name);
		json_print(json, ",\"label\":");
		json_string(json, node->label);
		json_print(json, ",\"channels\":%d", node->channels);
		json_print(json, ",\"midiIn\":%s,\"midiOut\":%s,\"midiInputs\":[", node->midi_in ? "true" : "false",
		    node->midi_out ? "true" : "false");
		for (int j = 0; j < node->nmidi_inputs; ++j)
			json_print(json, "%s%d", j ? "," : "", node->midi_inputs[j]);
		json_print(json, "]");
		json_print(json, ",\"upstream\":%u,\"downstream\":%u,\"inputs\":[", node->upstream, node->downstream);
		for (int j = 0; j < node->ninputs; ++j)
			json_print(json, "%s%d", j ? "," : "", node->inputs[j]);
		json_print(json, "],\"bundle\":");
		json_string(json, node->bundle);
		json_print(json, ",\"key\":");
		json_string(json, node->key);
		if (node->nparams || node->product) {
			json_print(json, ",\"initial\":[");
			for (int j = 0; j < node->nparams; ++j)
				json_print(json, "%s%.17g", j ? "," : "", node->parameters[j].value);
			json_print(json, "]");
			if (node->product && node->site >= 0 && view->origins[node->site].count) {
				const ScoreFrame *site = view->origins[node->site].frames;
				json_print(json, ",\"site\":[");
				json_string(json, site->file);
				json_print(json, ",%d,%d]", site->line, site->column);
			}
		}
		json_print(json, ",\"product\":%s,\"low\":%d,\"high\":%d,\"automation\":[",
		    node->product ? node->product : "null", summary.low, summary.high);
		int count = 0;
		for (int j = 0; j < node->nparams; ++j)
			if (node->offsets[j + 1] > node->offsets[j])
				json_print(json, "%s[%d,%zu]", count++ ? "," : "", j, node->offsets[j + 1] - node->offsets[j]);
		json_print(json, "]}");
	}
	json_print(json, "],\"tracks\":[");
	for (int i = 0; i < view->ntracks; ++i) {
		const Track *track = view->tracks + i;
		json_print(json, "%s[%d,%d", i ? "," : "", track->source, track->mixer);
		for (int j = 0; j < track->count; ++j)
			json_print(json, ",%d", track->effects[j]);
		json_print(json, "]");
	}
	json_print(json, "]}");
}

enum { MAX_FRAMES = 256, MAX_ACTIVE_EVENTS = 8192, MAX_LANES = 8, MAX_NOTES = 512, MAX_BINS = 512 };
enum { EXCERPT_NOTES = 128, EXCERPT_CURVES = 24, EXCERPT_POINTS = 16, EXCERPT_FRAMES_PER_EVENT = 8 };

typedef struct {
	const ScoreView *view;
	const ScoreFrame *frames[MAX_FRAMES];
	size_t count, visited;
	int truncated;
} Frames;

static int event_frames(Frames *out, const ScoreEvent *event, Json *indices) {
	if (++out->visited > MAX_ACTIVE_EVENTS) {
		out->truncated = 1;
		return 0;
	}
	size_t count = 0;
	for (size_t i = 0; i < event->norigins; ++i) {
		const ScoreOrigin *origin = out->view->origins + out->view->references[event->first_origin + i];
		for (size_t j = 0; j < origin->count; ++j) {
			const ScoreFrame *frame = origin->frames + j;
			size_t k = 0;
			for (; k < out->count; ++k)
				if (out->frames[k]->line == frame->line && out->frames[k]->column == frame->column &&
				    !strcmp(out->frames[k]->file, frame->file))
					break;
			if (k == MAX_FRAMES || (indices && count == EXCERPT_FRAMES_PER_EVENT)) {
				out->truncated = 1;
				return 0;
			}
			if (k == out->count)
				out->frames[out->count++] = frame;
			if (indices)
				json_print(indices, "%s%zu", count++ ? "," : "", k);
		}
	}
	return 1;
}

static int collect_frames(const ScoreEvent *event, void *context) {
	return event_frames(context, event, NULL);
}

static void references(Json *json, Frames *frames, const ScoreEvent *event) {
	json_print(json, ",[");
	if (event)
		event_frames(frames, event, json);
	json_print(json, "]");
}

static void write_frames(Json *json, const Frames *frames) {
	json_print(json, ",\"frames\":[");
	for (size_t i = 0; i < frames->count; ++i) {
		json_print(json, "%s[", i ? "," : "");
		json_string(json, frames->frames[i]->file);
		json_print(json, ",%d,%d]", frames->frames[i]->line, frames->frames[i]->column);
	}
	json_print(json, "],\"truncated\":%s", frames->truncated ? "true" : "false");
}

typedef struct {
	Json *json;
	Frames *frames;
	size_t count;
} Notes;

static int write_note(const ScoreEvent *n, void *context) {
	Notes *notes = context;
	json_print(notes->json, "%s[%llu,%.17g,%.17g,%d,%d", notes->count++ ? "," : "", (unsigned long long)n->order,
	    n->start, n->end, n->pitch, n->velocity);
	if (notes->frames)
		references(notes->json, notes->frames, n);
	json_print(notes->json, "]");
	return notes->count < MAX_NOTES;
}

static void write_notes(Json *json, const ScoreView *view, int node, double from, double to, Frames *frames) {
	Notes notes = {.json = json, .frames = frames};
	json_print(json, ",\"notes\":[");
	score_view_visit(view, node, from, to, 1, write_note, &notes);
	json_print(json, "]");
}

static const char *range(
    Json *json, const ScoreView *view, double from, double to, double first, double count, double bins) {
	if (!isfinite(from) || !isfinite(to) || from < 0 || from >= to || !integer(first, 0, view->ntracks) ||
	    !integer(count, 1, MAX_LANES) || !integer(bins, 1, MAX_BINS))
		return "Invalid view range";
	json_print(json, ",\"from\":%.17g,\"to\":%.17g,\"first\":%.0f,\"lanes\":[", from, to, first);
	for (int i = first; i < first + count && i < view->ntracks; ++i) {
		int node = view->tracks[i].source;
		ScoreSummary summary = score_view_summary(view, node, from, to);
		json_print(json, "%s{\"count\":%zu", i != first ? "," : "", summary.count);
		if (summary.count <= MAX_NOTES) {
			write_notes(json, view, node, from, to, NULL);
		} else {
			json_print(json, ",\"density\":[");
			for (int j = 0; j < bins; ++j) {
				double a = from + (to - from) * j / bins, b = from + (to - from) * (j + 1) / bins;
				ScoreSummary bin = score_view_summary(view, node, a, b);
				json_print(json, "%s[%zu,%d,%d]", j ? "," : "", bin.count, bin.low, bin.high);
			}
			json_print(json, "]");
		}
		json_print(json, "}");
	}
	json_print(json, "]");
	return NULL;
}

static void write_points(Json *json, const ScoreAutomation *a, int node, Frames *frames) {
	json_print(json, ",\"points\":[");
	for (size_t i = 0; i < a->count; ++i) {
		const ScoreControl *p = a->points + i;
		json_print(json, "%s[%.17g,%.9g,%.0f", i ? "," : "", p->time, p->value,
		    p->order == UINT64_MAX ? -1.0 : (double)p->order);
		if (frames)
			references(json, frames, score_view_find(frames->view, node, p->order));
		json_print(json, "]");
	}
	json_print(json, "]");
}

static const char *automation(
    Json *json, const ScoreView *view, double node, double parameter, double from, double to, double bins) {
	ScoreAutomation out;
	if (!integer(node, 0, view->nnodes - 1) || !integer(parameter, 0, view->nodes[(int)node].nparams - 1) ||
	    !integer(bins, 1, SCORE_AUTOMATION_POINTS) ||
	    score_view_automation(view, node, parameter, from, to, bins, &out))
		return "Invalid automation range";
	if (view->end > 0)
		to = fmin(to, view->end);
	json_print(json, ",\"node\":%.0f,\"parameter\":%.0f,\"from\":%.17g,\"to\":%.17g", node, parameter, from, to);
	if (out.dense) {
		json_print(json, ",\"initial\":%.9g,\"bins\":[", out.points[0].value);
		for (size_t i = 0; i + 1 < out.count; ++i)
			json_print(json, "%s[%.9g,%.9g,%.9g]", i ? "," : "", out.low[i], out.high[i], out.points[i + 1].value);
		json_print(json, "]");
	} else {
		write_points(json, &out, node, NULL);
	}
	return NULL;
}

static void write_curve(Json *json, const ScoreAutomation *a, int node, Frames *frames) {
	if (!a->dense && a->count <= EXCERPT_POINTS) {
		write_points(json, a, node, frames);
		return;
	}
	double low = a->dense ? a->low[0] : a->points[0].value;
	double high = a->dense ? a->high[0] : low;
	for (size_t i = 1; i < a->count; ++i) {
		low = fmin(low, a->points[i].value);
		high = fmax(high, a->points[i].value);
	}
	json_print(json, ",\"range\":[%.9g,%.9g],\"initial\":%.9g,\"last\":%.9g", low, high, a->points[0].value,
	    a->points[a->count - 1].value);
}

// A bounded slice of the whole graph. Share one frame table across notes and controls.
static const char *excerpt(Json *json, const ScoreView *view, double from, double to) {
	double rate = view->sample_rate;
	double a = round(from * rate), b = round(to * rate);
	if (!rate || !isfinite(a) || !isfinite(b) || from < 0 || a >= b || b >= 0x1p53 ||
	    (view->end > 0 && a / rate >= view->end))
		return "Invalid excerpt range";
	// The index uses unrounded times and strict overlap. A release must round to
	// at least sample a + 1 and an attack to at most b - 1.
	double left = nextafter((a + .5) / rate, -INFINITY), right = (b - .5) / rate;
	Frames frames = {.view = view};
	size_t remaining = EXCERPT_NOTES;
	json_print(json, ",\"parts\":[");
	for (int i = 0; i < view->nnodes; ++i) {
		ScoreSummary s = score_view_summary(view, i, left, right);
		json_print(json, "%s{\"count\":%zu", i ? "," : "", s.count);
		if (s.count > remaining) {
			json_print(json, ",\"pitchRange\":[%d,%d]", s.low, s.high);
		} else if (s.count) {
			write_notes(json, view, i, left, right, &frames);
			remaining -= s.count;
		}
		json_print(json, "}");
	}
	json_print(json, "],\"curves\":[");
	int count = 0;
	for (int i = 0; i < view->nnodes; ++i) {
		const ScoreNode *node = view->nodes + i;
		for (int j = 0; j < node->nparams; ++j) {
			if (node->offsets[j] == node->offsets[j + 1])
				continue;
			if (count == EXCERPT_CURVES) {
				frames.truncated = 1;
				break;
			}
			ScoreAutomation curve;
			if (score_view_automation(view, i, j, a / rate, b / rate, 1, &curve)) {
				json_print(json, "]");
				return "Invalid automation range";
			}
			json_print(json, "%s{\"node\":%d,\"parameter\":%d", count++ ? "," : "", i, j);
			write_curve(json, &curve, i, &frames);
			json_print(json, "}");
		}
	}
	json_print(json, "]");
	write_frames(json, &frames);
	return NULL;
}

// Compare the finite event templates, including loops, without expanding playback.
static void events(Json *json, const ScoreView *view) {
	size_t remaining = 16384;
	for (int i = 0; i < view->nnodes; ++i) {
		if (view->nodes[i].count > remaining) {
			json_print(json, ",\"truncated\":true");
			return;
		}
		remaining -= view->nodes[i].count;
	}
	json_print(json, ",\"rate\":%u,\"events\":[", view->sample_rate);
	for (int i = 0; i < view->nnodes; ++i) {
		const ScoreNode *node = view->nodes + i;
		json_print(json, "%s[", i ? "," : "");
		for (size_t j = 0; j < node->count; ++j) {
			const ScoreEvent *e = node->events + j;
			json_print(json, "%s[%.17g,%.17g,%.17g,%d", j ? "," : "", e->start, e->end, e->period, e->parameter);
			if (e->parameter == -1)
				json_print(json, ",%d,%d,%u", e->pitch, e->velocity, e->channel);
			else if (e->parameter == -2) {
				for (int k = 0; k < e->midi_size; ++k)
					json_print(json, ",%u", e->midi[k]);
			} else
				json_print(json, ",%.17g,%d", e->value, e->stream);
			json_print(json, "]");
		}
		json_print(json, "]");
	}
	json_print(json, "]");
}

int transport_query(const char *op) {
	return !strcmp(op, "range") || !strcmp(op, "origin") || !strcmp(op, "automation") || !strcmp(op, "excerpt") ||
	    !strcmp(op, "events") || !strcmp(op, "capture") || !strcmp(op, "record") || !strcmp(op, "replay");
}

void score_view_write(Json *json, const ScoreView *view, unsigned revision, const char *op, const double args[6]) {
	static const ScoreView empty;
	if (!view)
		view = &empty;
	const char *error = NULL;
	json_print(json, "{\"revision\":%u", revision);
	if (transport_query(op) && args[0] != revision) {
		json_print(json, ",\"stale\":true");
	} else if (!strcmp(op, "score")) {
		metadata(json, view, revision);
	} else if (!strcmp(op, "events")) {
		events(json, view);
	} else if (!strcmp(op, "range")) {
		error = range(json, view, args[1], args[2], args[3], args[4], args[5]);
	} else if (!strcmp(op, "automation")) {
		error = automation(json, view, args[1], args[2], args[3], args[4], args[5]);
	} else if (!strcmp(op, "excerpt")) {
		error = excerpt(json, view, args[1], args[2]);
	} else if (!strcmp(op, "origin")) {
		double node = args[1], order = args[2];
		Frames frames = {.view = view};
		if (integer(node, 0, view->nnodes - 1) && integer(order, 0, 0x1p53 - 1) &&
		    order < view->nodes[(int)node].count) {
			const ScoreEvent *event = score_view_find(view, (int)node, (uint64_t)order);
			if (event)
				collect_frames(event, &frames);
		}
		write_frames(json, &frames);
	} else if (!strcmp(op, "status")) {
		Frames frames = {.view = view};
		double time = args[0];
		for (int i = 0; args[1] && !frames.truncated && i < view->nnodes; ++i)
			score_view_visit(view, i, time, nextafter(time, INFINITY), 0, collect_frames, &frames);
		write_frames(json, &frames);
	} else {
		error = "Unknown query";
	}
	json_print(json, ",\"error\":");
	json_string(json, error);
	json_print(json, "}");
}

static void capture(Json *json, const Transport *t, const double args[6]) {
	Take take = {0};
	const char *error = NULL;
	double from = t->looping ? t->loop_from : 0, to = t->looping ? t->loop_to : 0;
	// Arm before Play so a stopped transport records the very first block.
	if (!t->session || !t->session->frames || t->queued.nnodes || t->revision != args[0] || from != args[1] ||
	    to != args[2] || !integer(args[3], CAPTURE_CANCEL, CAPTURE_FINISH))
		error = "Playback, score or loop changed. Try again.";
	else if (!integer(args[4], 0, MAX_NODES - 1) || !integer(args[5], -1, MAX_NODES - 1))
		error = "Invalid capture source";
	else
		error = session_capture(t->session, args[3], (int[]){args[4], args[5]}, &take);
	json_print(json, "{");
	if (take.samples[0]) {
		unsigned rate = t->session->sample_rate;
		json_print(json, "\"from\":%.17g,\"to\":%.17g,\"wavs\":[", (double)take.from / rate,
		    (double)(take.from + take.frames) / rate);
		for (int i = 0; i < MAX_CAPTURE_OUTPUTS && take.samples[i]; ++i) {
			char *wav = clip_wav(take.samples[i], take.frames, rate, 2);
			free(take.samples[i]);
			if (!wav)
				error = "Cannot encode audio";
			json_print(json, "%s\"%s\"", i ? "," : "", wav ? wav : "");
			free(wav);
		}
		json_print(json, "],");
	}
	json_print(json, "\"error\":");
	json_string(json, error);
	json_print(json, "}");
}

static void recording(Json *json, const Transport *t, const char *op, const double args[6]) {
	Session *s = t->session;
	const char *error = NULL;
	const InputLog *log = NULL;
	if (!s || t->revision != args[0] || t->queued.nnodes)
		error = "Score changed during recording";
	else if (!strcmp(op, "replay")) {
		if (!integer(args[1], 0, 1) || (args[1] && t->playing))
			error = "Replay requires a stopped transport";
		else
			error = record_replay(&s->recorder, args[1]);
	} else if (args[1] == CAPTURE_START)
		error = record_arm(&s->recorder, t->view.output >= 0);
	else if (args[1] == CAPTURE_FINISH)
		log = record_finish(&s->recorder, args[2] == 1);
	else if (args[1] == CAPTURE_CANCEL)
		record_discard(&s->recorder);
	else
		error = "Invalid recording action";
	json_print(json, "{");
	if (log) {
		uint64_t offset = s->frames ? 0 : log->from;
		json_print(json, "\"take\":{\"rate\":%u,\"from\":%.0f,\"to\":%.0f,\"full\":%s,\"events\":[", s->sample_rate,
		    (double)(log->from - offset), (double)(log->to - offset), log->full ? "true" : "false");
		for (unsigned i = 0; i < log->count; ++i) {
			const InputEvent *e = log->events + i;
			json_print(json, "%s[%.0f,%d,%d", i ? "," : "", (double)(e->frame - offset), e->node, e->parameter);
			if (e->parameter < 0) {
				for (size_t j = 0; j < midi_size(e->midi[0]); ++j)
					json_print(json, ",%u", e->midi[j]);
			} else
				json_print(json, ",%.17g", e->value);
			json_print(json, "]");
		}
		json_print(json, "],\"mixFrames\":%u},", atomic_load(&s->recorder.frames));
	}
	json_print(json, "\"error\":");
	json_string(json, error);
	json_print(json, "}");
}

void transport_write(Json *json, const Transport *t, const char *op, double position, const double args[6]) {
	double time = t->playing ? position : t->time;
	json_print(json, "{\"prepared\":%s,\"playing\":%s,\"time\":%.17g,\"revision\":%u,\"controlRevision\":%u,",
	    t->session ? "true" : "false", t->playing ? "true" : "false", time, t->revision, t->control_revision);
	if (t->session && !strcmp(op, "status")) {
		const Recorder *r = &t->session->recorder;
		if (atomic_load(&r->replay))
			json_print(json, "\"replaying\":true,");
		if (record_waiting(r))
			json_print(json, "\"recordWaiting\":true,");
		if (record_ready(r))
			json_print(json, "\"recordReady\":true,");
	}
	if (t->session && !strcmp(op, "score"))
		json_print(json, "\"bpm\":%.17g,", session_score(t->session)->sequence.bpm);
	if (t->loop_to)
		json_print(json, "\"loop\":{\"from\":%.17g,\"to\":%.17g,\"enabled\":%s},", t->loop_from, t->loop_to,
		    t->looping ? "true" : "false");
	else
		json_print(json, "\"loop\":null,");
	json_print(json, "\"queued\":%s,\"live\":%s,\"monitorOnly\":%s,\"view\":", t->queued.nnodes ? "true" : "false",
	    transport_live(t) ? "true" : "false", t->session && !t->session->frames ? "true" : "false");
	if (!strcmp(op, "capture"))
		capture(json, t, args);
	else if (!strcmp(op, "record") || !strcmp(op, "replay"))
		recording(json, t, op, args);
	else if (transport_query(op))
		score_view_write(json, &t->view, t->revision, op, args);
	else if (!strcmp(op, "score") || !strcmp(op, "status"))
		score_view_write(json, &t->view, t->revision, op, (double[6]){time, t->playing});
	else
		json_print(json, "null");
	json_print(json, "}");
}

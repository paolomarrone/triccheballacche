#include "score_janet.h"
#include "script.h"
#include "util.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Only the synchronous Janet adapter has a current context; the C engine does not.
static _Thread_local Score *current;
static _Thread_local Output *output;
static _Thread_local ScoreView *projection;

static int checked(int result) {
	if (result < 0)
		janet_panic(current->error);
	return result;
}

static double number(Janet x, double lo, double hi) {
	double value = janet_getnumber(&x, 0);
	if (!isfinite(value) || value < lo || value > hi)
		janet_panic("number outside range");
	return value;
}

static size_t sample(double seconds) {
	if (!isfinite(seconds) || seconds < 0 || seconds > 3600)
		janet_panic("time outside 0..3600 seconds");
	return (size_t)llround(seconds * current->sample_rate);
}

static int handle(Janet x) {
	int id = janet_getinteger(&x, 0);
	if (id < 0 || id >= current->nnodes)
		janet_panic("invalid node handle");
	return id;
}

static Janet option(Janet opts, const char *key, Janet fallback) {
	Janet x = janet_checktype(opts, JANET_NIL) ? opts : janet_get(opts, janet_ckeywordv(key));
	return janet_checktype(x, JANET_NIL) ? fallback : x;
}

static void options(Janet opts, const char *const *names) {
	if (janet_checktype(opts, JANET_NIL))
		return;
	janet_getdictionary(&opts, 0);
	for (Janet k = janet_next(opts, janet_wrap_nil()); !janet_checktype(k, JANET_NIL); k = janet_next(opts, k)) {
		int found = 0;
		for (int i = 0; names[i]; ++i)
			found |= janet_keyeq(k, names[i]);
		if (!found)
			janet_panicf("unknown option %v", k);
	}
}

static Janet plugin(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 3);
	PluginConfig config = {0};
	Janet binary = janet_get(argv[0], janet_ckeywordv("binary"));
	const char *path = janet_getcstring(&binary, 0);
	script_config(argv[0], argv[1], &config);
	int id = score_plugin(current, path, &config);
	plugin_config_free(&config);
	checked(id);
	script_info(argv[0], argv[2], &current->nodes[id].info);
	return janet_wrap_integer(id);
}

static int keyed_node(const char *key) {
	for (int i = 0; i < current->nnodes; ++i)
		if (current->nodes[i].key && !strcmp(current->nodes[i].key, key))
			return i;
	return -1;
}

static void node_key(int id, const char *key) {
	if (keyed_node(key) >= 0)
		janet_panic("duplicate node identity");
	if (!(current->nodes[id].key = copy_string(key)))
		janet_panic("out of memory");
}

static Janet find_node(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 1);
	int id = keyed_node((const char *)janet_getkeyword(argv, 0));
	if (id < 0)
		janet_panic("unknown node identity");
	return janet_wrap_integer(id);
}

static Janet identity(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 2);
	int id = handle(argv[0]);
	if (current->sealed || current->nodes[id].key)
		janet_panic("node identity already assigned");
	node_key(id, janet_getcstring(argv, 1));
	return janet_wrap_nil();
}

static void optional_key(int id, Janet opts, const char *fallback) {
	Janet key = option(opts, "id", janet_wrap_nil());
	if (!janet_checktype(key, JANET_NIL))
		node_key(id, (const char *)janet_getkeyword(&key, 0));
	else if (fallback)
		node_key(id, fallback);
}

static Janet make_track(int32_t argc, Janet *argv, int master) {
	janet_arity(argc, 1, 2);
	int source = handle(argv[0]);
	Janet opts = argc == 2 ? argv[1] : janet_wrap_nil();
	const char *const keys[] = {"gain", "effects", "pan", "name", "id", NULL};
	options(opts, keys);
	float gain = number(option(opts, "gain", janet_wrap_number(1)), 0, 4);
	float pan = number(option(opts, "pan", janet_wrap_number(0)), -1, 1);
	Janet name = option(opts, "name", janet_wrap_nil());
	const char *label = janet_checktype(name, JANET_NIL) ? NULL : janet_getcstring(&name, 0);
	Janet fx = option(opts, "effects", janet_wrap_nil());
	int ids[MAX_FX], count = 0;
	if (!janet_checktype(fx, JANET_NIL)) {
		JanetView list = janet_getindexed(&fx, 0);
		if (list.len > MAX_FX)
			janet_panic("too many effects");
		for (int i = 0; i < list.len; ++i)
			ids[count++] = handle(list.items[i]);
	}
	int id = checked(score_track(current, source, ids, count, master));
	checked(score_set(current, id, 0, gain));
	checked(score_set(current, id, 1, pan));
	const char *source_key = current->nodes[source].key;
	JanetString fallback = source_key ? janet_formatc("track/%s", source_key) : NULL;
	optional_key(id, opts, master ? "master" : (const char *)fallback);
	if (label && !(current->nodes[id].name = copy_string(label)))
		janet_panic("out of memory");
	return janet_wrap_integer(id);
}

static Janet track(int32_t argc, Janet *argv) {
	return make_track(argc, argv, 0);
}

static Janet master(int32_t argc, Janet *argv) {
	return make_track(argc, argv, 1);
}

static Janet through(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 2);
	return janet_wrap_integer(checked(score_through(current, handle(argv[0]), handle(argv[1]))));
}

static Janet midi_source(int32_t argc, Janet *argv) {
	janet_arity(argc, 0, 1);
	int id = checked(score_midi(current));
	if (argc) {
		const char *key = (const char *)janet_getkeyword(argv, 0);
		node_key(id, key);
		if (!(current->nodes[id].name = copy_string(key)))
			janet_panic("out of memory");
	}
	return janet_wrap_integer(id);
}
static Janet midi_through(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 2);
	return janet_wrap_integer(checked(score_midi_through(current, handle(argv[0]), handle(argv[1]))));
}
static Janet midi_output(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 1);
	return janet_wrap_integer(checked(score_midi_output(current, handle(argv[0]))));
}

static Janet mix(int32_t argc, Janet *argv) {
	janet_arity(argc, 1, 2);
	JanetView inputs = janet_getindexed(argv, 0);
	if (inputs.len < 1 || inputs.len > MAX_NODES)
		janet_panic("invalid mix size");
	int ids[MAX_NODES];
	for (int i = 0; i < inputs.len; ++i)
		ids[i] = handle(inputs.items[i]);
	Janet opts = argc == 2 ? argv[1] : janet_wrap_nil();
	const char *const keys[] = {"gain", "pan", "id", NULL};
	options(opts, keys);
	float gain = number(option(opts, "gain", janet_wrap_number(1)), 0, 4);
	float pan = number(option(opts, "pan", janet_wrap_number(0)), -1, 1);
	int id = checked(score_mix(current, ids, inputs.len));
	optional_key(id, opts, NULL);
	checked(score_set(current, id, 0, gain));
	checked(score_set(current, id, 1, pan));
	return janet_wrap_integer(id);
}

static Janet connect_output(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 1);
	return janet_wrap_integer(checked(score_output(current, handle(argv[0]))));
}

static Janet note(int32_t argc, Janet *argv) {
	janet_arity(argc, 4, 6);
	int id = handle(argv[0]), pitch = janet_getinteger(argv, 3), velocity = argc >= 5 ? janet_getinteger(argv, 4) : 100;
	double time = number(argv[1], 0, 3600), length = number(argv[2], 0, 3600);
	checked(score_cue(current,
	    (Cue){.node = id,
	        .start = (double)sample(time) / current->sample_rate,
	        .end = (double)sample(time + length) / current->sample_rate,
	        .parameter = -1,
	        .pitch = pitch,
	        .velocity = velocity,
	        .channel = argc == 6 ? janet_getinteger(argv, 5) : 0}));
	return janet_wrap_nil();
}

static void midi_bytes(Cue *c, Janet data) {
	JanetView bytes = janet_getindexed(&data, 0);
	if (bytes.len < 1 || bytes.len > 3)
		janet_panic("expected 1..3 MIDI bytes");
	c->midi_size = bytes.len;
	for (int i = 0; i < bytes.len; ++i) {
		int byte = janet_getinteger(bytes.items, i);
		if (byte < 0 || byte > 255)
			janet_panic("invalid MIDI byte");
		c->midi[i] = byte;
	}
}
static Janet midi_event(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 3);
	Cue c = {.node = handle(argv[0]), .start = number(argv[1], 0, 3600), .parameter = -2};
	c.end = c.start;
	midi_bytes(&c, argv[2]);
	checked(score_cue(current, c));
	return janet_wrap_nil();
}

static Janet parameter(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 4);
	int id = handle(argv[0]), p = janet_getinteger(argv, 2);
	checked(score_param(current, id, sample(janet_getnumber(argv, 1)), p, number(argv[3], -FLT_MAX, FLT_MAX)));
	return janet_wrap_nil();
}

static Janet event_count(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 1);
	int id = handle(argv[0]);
	return janet_wrap_number(current->nodes[id].event_count);
}

// Copy optional source annotations while Janet is alive; musical data already belongs to Score.
static Janet project(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 1);
	ScoreView *view = projection;
	if (!view || view->nnodes || !current->sealed)
		janet_panic("Score view requires a sealed score and an empty destination");
	if (score_view_init(view, current))
		janet_panic("Cannot allocate score view");
	Janet locations = janet_get(argv[0], janet_ckeywordv("locations"));
	JanetView origins = janet_getindexed(&locations, 0);
	view->origins = calloc(origins.len, sizeof(ScoreOrigin));
	if (origins.len && !view->origins)
		janet_panic("Cannot copy source origins");
	view->norigins = origins.len;
	for (int i = 0; i < origins.len; ++i) {
		JanetView frames = janet_getindexed(origins.items + i, 0);
		ScoreOrigin *origin = view->origins + i;
		origin->frames = calloc(frames.len, sizeof(ScoreFrame));
		if (frames.len && !origin->frames)
			janet_panic("Cannot copy source frames");
		origin->count = frames.len;
		for (int j = 0; j < frames.len; ++j) {
			Janet f = frames.items[j], file = janet_get(f, janet_ckeywordv("file"));
			Janet line = janet_get(f, janet_ckeywordv("line"));
			Janet column = option(f, "column", janet_wrap_integer(1));
			int row = janet_getinteger(&line, 0), col = janet_getinteger(&column, 0);
			origin->frames[j] =
			    (ScoreFrame){.file = copy_string(janet_getcstring(&file, 0)), .line = row, .column = col};
			if (!origin->frames[j].file)
				janet_panic("Cannot copy source path");
		}
	}
	Janet plugins = janet_get(argv[0], janet_ckeywordv("plugins"));
	JanetView sites = janet_getindexed(&plugins, 0);
	for (int i = 0; i < sites.len; ++i) {
		int id = handle(janet_getindex(sites.items[i], 0));
		Janet source = janet_getindex(sites.items[i], 1);
		int index = janet_getinteger(&source, 0);
		if (index < 0 || index >= origins.len)
			janet_panic("Invalid plugin origin");
		view->nodes[id].site = index;
	}
	Janet events = janet_get(argv[0], janet_ckeywordv("events"));
	JanetView emitted = janet_getindexed(&events, 0);
	for (int i = 0; i < emitted.len; ++i) {
		Janet ids = janet_getindex(emitted.items[i], 2);
		size_t count = janet_getindexed(&ids, 0).len;
		if (count > SIZE_MAX - view->nreferences)
			janet_panic("Too many source references");
		view->nreferences += count;
	}
	view->references = calloc(view->nreferences, sizeof(size_t));
	if (view->nreferences && !view->references)
		janet_panic("Cannot copy source references");
	size_t offset = 0;
	for (int i = 0; i < emitted.len; ++i) {
		Janet record = emitted.items[i], ids = janet_getindex(record, 2);
		JanetView refs = janet_getindexed(&ids, 0);
		int id = handle(janet_getindex(record, 0));
		double order = number(janet_getindex(record, 1), 0, view->nodes[id].count);
		if (order >= view->nodes[id].count || order != floor(order))
			janet_panic("Invalid source event order");
		ScoreEvent *event = view->nodes[id].events + (size_t)order;
		event->first_origin = offset;
		event->norigins = refs.len;
		for (int j = 0; j < refs.len; ++j) {
			int origin = janet_getinteger(refs.items + j, 0);
			if (origin < 0 || (size_t)origin >= view->norigins)
				janet_panic("Invalid source origin");
			view->references[offset++] = origin;
		}
	}
	if (score_view_index(view))
		janet_panic("Cannot index score view");
	return janet_wrap_nil();
}

static Janet end(int32_t argc, Janet *argv) {
	janet_arity(argc, 1, 2);
	Janet opts = argc == 2 ? argv[1] : janet_wrap_nil();
	const char *const names[] = {"format", "normalize", NULL};
	options(opts, names);
	Janet fmt = option(opts, "format", janet_ckeywordv("float"));
	if (!janet_keyeq(fmt, "float") && !janet_keyeq(fmt, "pcm16"))
		janet_panic("format must be :float or :pcm16");
	float normalize = number(option(opts, "normalize", janet_wrap_number(0)), 0, 1);
	uint64_t frames = sample(janet_getnumber(argv, 0));
	if (!frames)
		janet_panic("Duration must be positive");
	checked(score_end(current, frames));
	*output = (Output){janet_keyeq(fmt, "pcm16"), normalize};
	return janet_wrap_nil();
}

static Janet sequence_begin(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 2);
	if (current->live || current->sealed)
		janet_panic("score already declared");
	current->live = 1;
	current->sequence.bpm = number(argv[0], 0.001, 100000);
	current->sequence.quantum = number(argv[1], 0.001, 100000);
	return janet_wrap_nil();
}

static Janet cue(int32_t argc, Janet *argv) {
	janet_arity(argc, 8, 9);
	Cue c = {.node = handle(argv[0]),
	    .start = number(argv[1], -1e9, 1e9),
	    .end = number(argv[2], -1e9, 1e9),
	    .period = number(argv[3], 0, 1e9),
	    .parameter = janet_getinteger(argv, 4),
	    .stream = janet_getinteger(argv, 7)};
	if (c.parameter == -2)
		midi_bytes(&c, argv[5]);
	else if (c.parameter < 0) {
		c.channel = argc == 9 ? janet_getinteger(argv, 8) : 0;
		c.pitch = janet_getinteger(argv, 5);
		c.velocity = janet_getinteger(argv, 6);
	} else
		c.value = number(argv[5], -FLT_MAX, FLT_MAX);
	checked(score_cue(current, c));
	return janet_wrap_nil();
}

static Janet seal(int32_t argc, Janet *argv) {
	janet_fixarity(argc, 1);
	if (!current->live)
		janet_panic("missing sequence");
	uint64_t frames = janet_checktype(argv[0], JANET_NIL) ? UINT64_MAX : sample(janet_getnumber(argv, 0));
	checked(score_end(current, frames));
	return janet_wrap_nil();
}

int prepare_score(Score *s, Output *cfg, const char *path, const char *source, char **diagnostics, ScoreView *view) {
	if (diagnostics)
		*diagnostics = NULL;
	if (view)
		*view = (ScoreView){0};
	if (s->nnodes || s->sealed || !score_rate(s)) {
		s->error = "score requires an empty description and a valid sample rate";
		return 1;
	}
	// Public signatures and documentation live in lib/daw.janet.
	static const JanetReg api[] = {{"plugin", plugin, NULL}, {"key", identity, NULL}, {"node", find_node, NULL},
	    {"track", track, NULL}, {"master", master, NULL}, {"through", through, NULL}, {"mix", mix, NULL},
	    {"output", connect_output, NULL}, {"midi", midi_source, NULL}, {"midi-through", midi_through, NULL},
	    {"midi-output", midi_output, NULL}, {"midi-event", midi_event, NULL}, {"note", note, NULL},
	    {"param", parameter, NULL}, {"end", end, NULL}, {"sequence", sequence_begin, NULL}, {"cue", cue, NULL},
	    {"seal", seal, NULL}, {"event-count", event_count, NULL}, {"project", project, NULL}, {NULL, NULL, NULL}};
	current = s;
	output = cfg;
	projection = view;
	*cfg = (Output){0};
	JanetTable *env = script_env(s->sample_rate);
	if (!env) {
		current = NULL;
		output = NULL;
		projection = NULL;
		return 1;
	}
	JanetBuffer *errors = NULL;
	if (diagnostics) {
		errors = janet_buffer(0);
		janet_setdyn("err", janet_wrap_buffer(errors));
		janet_table_put(env, janet_ckeywordv("err"), janet_wrap_buffer(errors));
	}
	janet_cfuns_prefix(env, "native", api);
	janet_def(env, "daw/script", janet_cstringv(path), NULL);
	int result = janet_dostring(env, script_daw, "lib/daw.janet", NULL);
	if (!result && view)
		result = janet_dostring(env,
		    "(import ./lib/trace :as host-trace)"
		    "(def host/trace-report (host-trace/install (curenv) \"<prepare-score>\"))",
		    "<prepare-score>", NULL);
	if (!result) {
		janet_table_put(env, janet_ckeywordv("source"), janet_cstringv(path));
		janet_table_put(env, janet_ckeywordv("current-file"), janet_cstringv(path));
		result = janet_dostring(env, source ? source : "(dofile daw/script :env (curenv))", path, NULL);
	}
	if (!result && !s->sealed) {
		if (s->nnodes && !s->sequence.count) {
			result = score_end(s, 0);
			if (result)
				janet_eprintf("%s\n", s->error);
		} else {
			janet_eprintf("Missing output graph or (daw/end seconds)/(daw/score pattern)\n");
			result = 1;
		}
	}
	if (!result && view)
		result = janet_dostring(env, "(native/project (host/trace-report))", "<prepare-score>", NULL);
	if (result && view)
		score_view_free(view);
	if (errors && errors->count)
		*diagnostics = copy_string((const char *)janet_string(errors->data, errors->count));
	janet_deinit();
	current = NULL;
	output = NULL;
	projection = NULL;
	if (!result)
		s->error = NULL;
	return result;
}

int load_score(Session *s, Output *cfg, const char *path) {
	Score score = {.sample_rate = s->sample_rate};
	int result = prepare_score(&score, cfg, path, NULL, NULL, NULL);
	if (result)
		s->error = score.error;
	else
		result = session_activate(s, &score);
	score_free(&score);
	return result;
}

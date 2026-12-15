#include "host.h"
#include "clip.h"
#include "score_view_json.h"
#include "snapshot.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

void view_free(ScoreView *view) {
	if (view) {
		score_view_free(view);
		free(view);
	}
}

ScoreView *score_take_view(WebScore *score) {
	ScoreView *view = score->view;
	score->view = NULL;
	return view;
}

void web_score_free(WebScore *score) {
	if (score) {
		session_free(&score->session);
		score_free(&score->description);
		view_free(score->view);
		free(score);
	}
}

static WebScore *prepare(const char *path, const char *source, unsigned sample_rate, int project, int describe) {
	WebScore *score = calloc(1, sizeof(*score));
	if (!score)
		return NULL;
	score->description.sample_rate = sample_rate;
	if (project && !(score->view = calloc(1, sizeof(ScoreView)))) {
		web_score_free(score);
		return NULL;
	}
	if (prepare_score(&score->description, &score->output, path, source, NULL, score->view) ||
	    (!describe && session_activate(&score->session, &score->description))) {
		fprintf(stderr, "Score failed: %s\n",
		    score->description.error   ? score->description.error
		        : score->session.error ? score->session.error
		                               : "Janet error");
		web_score_free(score);
		return NULL;
	}
	return score;
}

WebScore *score_new(const char *path, unsigned sample_rate) {
	return prepare(path, NULL, sample_rate, 0, 0);
}

WebScore *score_prepare(const char *path, const char *source, unsigned sample_rate) {
	return prepare(path, source, sample_rate, 1, 0);
}

size_t score_frames(WebScore *score) {
	return score->session.frames == UINT64_MAX ? 0 : score->session.frames;
}

double score_duration(WebScore *score) {
	Session *s = &score->session;
	return s->frames == UINT64_MAX ? INFINITY : (double)s->frames / s->sample_rate;
}

int score_can_seek(WebScore *score, double seconds) {
	return session_frame(&score->session, seconds) != UINT64_MAX;
}

float score_normalize(WebScore *score) {
	return score->output.normalize;
}

float *score_buffer(WebScore *score) {
	return score->buffer;
}

char *score_preview(const char *path, const char *source, unsigned sample_rate) {
	WebScore *score = prepare(path, source, sample_rate, 0, 0);
	if (!score)
		return NULL;
	char *wav = clip_render(&score->session);
	web_score_free(score);
	return wav;
}

int score_render(WebScore *score) {
	Session *s = &score->session;
	size_t n = s->frames - s->time < BLOCK ? (size_t)(s->frames - s->time) : BLOCK;
	return session_render(s, score->buffer, n) ? -1 : (int)n;
}

DSP *score_dsp(WebScore *score, int node) {
	return node >= 0 && node < score->session.nnodes ? score->session.nodes[node].dsp[0].dsp : NULL;
}

int score_listen(WebScore *score, int track, int flags) {
	return session_listen(&score->session, track, flags);
}

WebScore *score_describe(const char *path, const char *source, unsigned sample_rate) {
	return prepare(path, source, sample_rate, 1, 1);
}

static size_t packed_length;
void *score_pack_web(WebScore *s) {
	return score_pack(&s->description, &s->output, s->view, &packed_length);
}
size_t score_pack_length(void) {
	return packed_length;
}

WebScore *score_import(const void *data, size_t length) {
	WebScore *s = calloc(1, sizeof(*s));
	if (!s)
		return NULL;
	s->view = calloc(1, sizeof(ScoreView));
	if (!s->view || score_unpack(&s->description, &s->output, s->view, data, length)) {
		web_score_free(s);
		return NULL;
	}
	return s;
}
int web_score_activate(WebScore *s) {
	return session_activate(&s->session, &s->description);
}
Transport *transport_new(void) {
	return calloc(1, sizeof(Transport));
}

void transport_free_web(Transport *t) {
	transport_free(t);
	free(t);
}

int transport_attach_web(Transport *t, WebScore *score) {
	if (!score->view || !score->view->nnodes)
		return -1;
	transport_attach(t, &score->session, score->view);
	free(score->view);
	score->view = NULL;
	return 0;
}

char *score_view_json(const ScoreView *view, unsigned revision, const char *op, double a, double b, double c, double d,
    double e, double f) {
	Json json = {0};
	score_view_write(&json, view, revision, op, (double[]){a, b, c, d, e, f});
	return json_take(&json);
}

char *transport_json_web(
    Transport *t, const char *op, double time, double a, double b, double c, double d, double e, double f) {
	Json json = {0};
	transport_write(&json, t, op, time, (double[]){a, b, c, d, e, f});
	return json_take(&json);
}

void *score_state_save(WebScore *score, int node, size_t *length) {
	State buffer = {0};
	if (session_state(&score->session, node, &buffer, 1)) {
		state_free(&buffer);
		return NULL;
	}
	*length = buffer.length;
	return buffer.data ? buffer.data : malloc(1);
}
int score_state_load(WebScore *score, int node, void *data, size_t length) {
	State buffer = {.data = data, .length = length};
	return session_state(&score->session, node, &buffer, 0);
}

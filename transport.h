#ifndef TRANSPORT_H
#define TRANSPORT_H
#include "session.h"
#include "score_view.h"

// Control-thread state shared by both editors. Owns projections, borrows the
// attached session. The platform owns the device and confirms audio transitions.
typedef struct {
	Session *session;
	ScoreView view, queued;
	unsigned revision, control_revision;
	int playing, looping;
	double time, loop_from, loop_to;
} Transport;

// Attach a prepared session, initially stopped, and move its projection. Revisions remain
// monotonic across runs; control_revision changes only when DSPs are replaced.
void transport_attach(Transport *t, Session *session, ScoreView *view);
// Retain the range in seconds across edits of the same document.
const char *transport_loop(Transport *t, double from, double to, double enabled);
void transport_started(Transport *t);
// Audio must be quiescent before acknowledging Stop or Seek.
void transport_stopped(Transport *t);
void transport_seeked(Transport *t);
// Publish a live revision using the musical sample position. Moves both arguments
// on success; failure leaves them owned by the caller and current audio intact.
int transport_update(Transport *t, Score *score, ScoreView *view, uint64_t position);
// Service the recorder and adopt any revision observed at an audio boundary. Returns whether the view changed.
int transport_collect(Transport *t);
int transport_live(const Transport *t);
// Detach before destroying the borrowed session. Retain the last visible score.
void transport_detach(Transport *t);
// Discard the document after stopping audio. Revisions remain monotonic.
void transport_clear(Transport *t);
void transport_free(Transport *t);
#endif

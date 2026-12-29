#ifndef SCORE_VIEW_JSON_H
#define SCORE_VIEW_JSON_H
#include "json_write.h"
#include "transport.h"

// Shared editor protocol. Revision is the first argument of these queries.
// record: revision, action (1 start, 2 finish, -1 cancel), drain pending edits.
// Events are [frame, node, parameter, value] or [frame, node, -1, ...midi].
// replay: revision, play (1 play the recorded mix, 0 stop).
// capture: revision, from, to, action (1 start, 2 finish, 0 poll, -1 cancel), node, second node or -1.
int transport_query(const char *op);
// score: no arguments; status: time, playing; origin: revision, node, order;
// excerpt: revision, from, to;
// events: revision, grouped by node [start, end, period, parameter, ...payload].
// automation: revision, node, parameter, from, to, bin count;
// range: revision, from, to, first lane, lane count, bin count.
void score_view_write(Json *json, const ScoreView *view, unsigned revision, const char *op, const double args[6]);
// Append transport state and the requested view. A stopped transport uses its saved time.
void transport_write(Json *json, const Transport *t, const char *op, double position, const double args[6]);
#endif

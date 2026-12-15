#include "../x11/perone_ui.c"
#include "script.h"
#include <assert.h>
#include <time.h>

static void pump(PeroneUI *ui) {
	for (int i = 0; i < 50; ++i) {
		assert(!perone_poll(ui));
		nanosleep(&(struct timespec){.tv_nsec = 1000000}, NULL);
	}
	XSync(ui->display, False);
}

static void idle(void *instance) {
	(void)instance;
}

static void end_gesture(void *instance) {
	parameter(instance, 0, .5f);
	message(instance, 1, "x");
}

static void test_close_callbacks(void) {
	const perone_ui_api api = {.free = end_gesture};
	unsigned char data[MESSAGE_SLOTS];
	DSP dsp = {.to_dsp = {.limit = 1, .data = data}};
	Session session = {.nnodes = 1};
	session.nodes[0].dsp[0] = (Plugin){.dsp = &dsp, .config = {.nparams = 1}};
	PeroneUI *ui = calloc(1, sizeof(*ui));
	assert(ui);
	ui->session = &session;
	ui->instance = ui;
	ui->api = &api;
	perone_close(ui);
	assert(!atomic_load(&dsp.pending));
	puts("OK: callbacks emitted during native UI destruction cannot edit the DSP");
}

static void test_delayed_widget(void) {
	DSP dsp = {0};
	Revision revision = {0};
	revision.score.nodes[0].info.resizable = 1;
	Session session = {.active = &revision};
	session.nodes[0].dsp[0].dsp = &dsp;
	const perone_ui_api api = {.idle = idle};
	PeroneUI ui = {.session = &session, .api = &api, .width = 100, .height = 100};
	ui.display = XOpenDisplay(NULL);
	Display *plugin = XOpenDisplay(NULL);
	assert(ui.display && plugin);
	ui.parent = XCreateSimpleWindow(ui.display, DefaultRootWindow(ui.display), 0, 0, 100, 100, 0, 0, 0);
	XChangeWindowAttributes(
	    ui.display, ui.parent, CWOverrideRedirect, &(XSetWindowAttributes){.override_redirect = True});
	XSelectInput(ui.display, ui.parent, StructureNotifyMask | SubstructureNotifyMask);
	XSync(ui.display, False);
	// Keep the child's creation buffered on a different connection while the host receives a resize.
	ui.widget = XCreateSimpleWindow(plugin, ui.parent, 0, 0, 100, 100, 0, 0, 0);
	XResizeWindow(ui.display, ui.parent, 200, 300);
	XSync(ui.display, False);
	assert(!perone_poll(&ui) && !ui.ready && ui.width == 200 && ui.height == 300);
	XSync(ui.display, False); // Mapping/resizing the missing child here would cause BadWindow.
	XFlush(plugin);
	pump(&ui);
	XWindowAttributes attributes;
	assert(ui.ready && XGetWindowAttributes(ui.display, ui.widget, &attributes));
	assert(attributes.width == 200 && attributes.height == 300 && attributes.map_state == IsUnviewable);
	XDestroyWindow(plugin, ui.widget);
	XSync(plugin, False);
	XCloseDisplay(plugin);
	XDestroyWindow(ui.display, ui.parent);
	XCloseDisplay(ui.display);
	puts("OK: widget creation on a separate X connection, deferred mapping and resize");
}

static void mouse(PeroneUI *ui, int type, int x, int y) {
	XEvent event = {0};
	event.xbutton.type = type;
	event.xbutton.display = ui->display;
	event.xbutton.window = ui->widget;
	event.xbutton.root = DefaultRootWindow(ui->display);
	event.xbutton.x = x;
	event.xbutton.y = y;
	event.xbutton.button = Button1;
	event.xbutton.state = type == MotionNotify ? Button1Mask : 0;
	event.xbutton.same_screen = True;
	assert(XSendEvent(ui->display, ui->widget, False,
	    type == MotionNotify      ? PointerMotionMask
	        : type == ButtonPress ? ButtonPressMask
	                              : ButtonReleaseMask,
	    &event));
	XSync(ui->display, False);
	pump(ui);
}

static void test_view(const char *bundle, int tibia) {
	Score score = {.sample_rate = 48000};
	Session session = {0};
	char *binary;
	PluginConfig config;
	PluginInfo info = {0};
	assert(!read_bundle(bundle, &binary, &config, &info));
	int id = score_plugin(&score, binary, &config);
	assert(id == 0);
	score.nodes[id].info = info;
	// Exercise an effect with two independent instances and one UI, without an input device.
	NodeState *node = session.nodes;
	assert(!open_plugin(node->dsp, binary, &config, 48000));
	assert(!open_plugin(node->dsp + 1, binary, &config, 48000));
	free(binary);
	Revision *revision = calloc(1, sizeof(*revision));
	assert(revision);
	revision->score = score;
	session.active = revision;
	session.nnodes = 1;
	PeroneUI *ui;
	assert(!perone_open_ui((void **)&ui, &session, 0) && ui);
	// Test host/plugin sizing without a window manager overriding the requested geometry.
	XChangeWindowAttributes(
	    ui->display, ui->parent, CWOverrideRedirect, &(XSetWindowAttributes){.override_redirect = True});
	XUnmapWindow(ui->display, ui->parent);
	pump(ui);
	Window root, parent, *children;
	unsigned count;
	assert(XQueryTree(ui->display, ui->widget, &root, &parent, &children, &count));
	if (children)
		XFree(children);
	assert(parent == ui->parent);
	double value;
	for (int i = 0; i < config.nparams; ++i)
		assert(read_dsp(node->dsp[0].dsp, i, &value));
	float input[BLOCK], before[BLOCK], after[BLOCK], right[BLOCK];
	for (int i = 0; i < BLOCK; ++i)
		input[i] = i % 2 ? .1f : -.1f;
	render_plugin(node->dsp, before, input, BLOCK, NULL, NULL);
	render_plugin(node->dsp + 1, right, input, BLOCK, NULL, NULL);
	pump(ui);
	if (tibia) {
		mouse(ui, ButtonPress, 300, 65);
		mouse(ui, ButtonRelease, 300, 65);
	} else {
		mouse(ui, ButtonPress, 68, 120);
		mouse(ui, MotionNotify, 68, 205);
		mouse(ui, ButtonRelease, 68, 205);
	}
	DSP *dsp = node->dsp[0].dsp;
	assert(!read_dsp(dsp, 0, &value));
	assert(atomic_load(&dsp->values[0]) == config.parameters[0].value); // The UI has not called the DSP.
	sync_dsp(dsp, node->dsp[1].dsp, NULL);
	render_plugin(node->dsp, after, input, BLOCK, NULL, NULL);
	render_plugin(node->dsp + 1, right, input, BLOCK, NULL, NULL);
	assert(!memcmp(after, right, sizeof(after)));
	assert(memcmp(after, before, sizeof(after)));
	assert(atomic_load(&dsp->values[0]) < config.parameters[0].value);
	pump(ui);
	assert(ui->shown[0] == atomic_load(&dsp->values[0]));
	int output = tibia ? 5 : 4;
	assert(ui->shown[output] == atomic_load(&dsp->values[output]));
	// An edit arriving between L and R must wait for the next shared block boundary.
	render_plugin(node->dsp, after, input, BLOCK, NULL, NULL);
	ui->callbacks.set_parameter(ui, 0, config.parameters[0].value);
	render_plugin(node->dsp + 1, right, input, BLOCK, NULL, NULL);
	assert(!memcmp(after, right, sizeof(after)) && !read_dsp(dsp, 0, &value));
	sync_dsp(dsp, node->dsp[1].dsp, NULL);
	assert(atomic_load(&dsp->values[0]) == config.parameters[0].value);
	assert(atomic_load(&node->dsp[1].dsp->values[0]) == config.parameters[0].value);
	pump(ui);
	// A scheduled parameter reaches both the DSP and UI at its sample boundary, without a gesture.
	float automation = tibia ? -12 : 60;
	for (int i = 0; i < 2; ++i)
		render_plugin(node->dsp + i, after, input, 31, NULL, NULL);
	pump(ui);
	assert(ui->shown[0] == config.parameters[0].value);
	for (int i = 0; i < 2; ++i) {
		set_dsp(node->dsp[i].dsp, 0, automation);
		render_plugin(node->dsp + i, after, input, 1, NULL, NULL);
		assert(atomic_load(&node->dsp[i].dsp->values[0]) == automation);
		assert(read_dsp(node->dsp[i].dsp, 0, &value) && value == automation);
	}
	pump(ui);
	assert(ui->shown[0] == automation);
	if (tibia) {
		mouse(ui, ButtonPress, 510, 438);
		mouse(ui, ButtonRelease, 510, 438);
		assert(atomic_load(&dsp->to_dsp.write) - atomic_load(&dsp->to_dsp.read) == 1);
		sync_dsp(dsp, node->dsp[1].dsp, NULL);
		render_plugin(node->dsp, after, input, BLOCK, NULL, NULL);
		// The GUI's reset message reaches the DSP, whose reply starts counting again.
		char data[MAX_MESSAGE + 1];
		size_t size;
		assert(receive_dsp(dsp, &size, data) == 1);
		data[size] = 0;
		assert(fabs(strtod(data, NULL) - .01) < .001);
		assert(!message_push(&dsp->to_ui, size, data));
		pump(ui);
		assert(atomic_load(&dsp->to_ui.read) == atomic_load(&dsp->to_ui.write));
	}
	XResizeWindow(ui->display, ui->parent, 808, 568);
	XSync(ui->display, False);
	pump(ui);
	XWindowAttributes attributes;
	assert(XGetWindowAttributes(ui->display, ui->widget, &attributes));
	assert(attributes.width == 808 && attributes.height == 568);
	// Window-manager close is handled by the host, then UI and DSP are freed in order.
	XEvent close = {0};
	close.xclient.type = ClientMessage;
	close.xclient.window = ui->parent;
	close.xclient.format = 32;
	close.xclient.message_type = XInternAtom(ui->display, "WM_PROTOCOLS", False);
	close.xclient.data.l[0] = ui->quit;
	assert(XSendEvent(ui->display, ui->parent, False, NoEventMask, &close));
	XSync(ui->display, False);
	assert(perone_poll(ui) == 1);
	perone_close(ui);
	assert(!atomic_load(&dsp->viewing));
	plugin_config_free(&config);
	session_free(&session);
	printf("OK: %s: original UI gestures, audio, stereo copies, automation feedback, resize and close\n", bundle);
}

int main(int argc, char **argv) {
	if (argc != 4 || !*argv[1] || !*argv[2] || !*argv[3]) {
		fputs("This test needs the native Tibia C, Tibia C++ and A-SID UI bundles. See `make test-ui`.\n", stderr);
		return 1;
	}
	test_close_callbacks();
	test_delayed_widget();
	test_view(argv[1], 1);
	test_view(argv[2], 1);
	test_view(argv[3], 0);
	return 0;
}

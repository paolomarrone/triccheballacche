#include "native/child.h"
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static int make_pipe(int fd[2]) {
	if (pipe(fd))
		return -1;
	if (!fcntl(fd[0], F_SETFD, FD_CLOEXEC) && !fcntl(fd[1], F_SETFD, FD_CLOEXEC))
		return 0;
	close(fd[0]);
	close(fd[1]);
	return -1;
}

int child_start(Child *child, const char *program, const char *script) {
	int in[2], out[2];
	if (make_pipe(in))
		return -1;
	if (make_pipe(out)) {
		close(in[0]);
		close(in[1]);
		return -1;
	}
	posix_spawn_file_actions_t actions;
	char *const argv[] = {(char *)program, (char *)script, NULL};
	pid_t pid;
	int result = posix_spawn_file_actions_init(&actions);
	if (!result) {
		result = posix_spawn_file_actions_adddup2(&actions, in[0], STDIN_FILENO) ||
		    posix_spawn_file_actions_adddup2(&actions, out[1], STDOUT_FILENO) ||
		    posix_spawnp(&pid, program, &actions, NULL, argv, environ);
		posix_spawn_file_actions_destroy(&actions);
	}
	close(in[0]);
	close(out[1]);
	if (result) {
		close(in[1]);
		close(out[0]);
		return -1;
	}
	// A helper exiting early must only fail writes on this worker.
	sigset_t set;
	sigemptyset(&set);
	sigaddset(&set, SIGPIPE);
	pthread_sigmask(SIG_BLOCK, &set, NULL);
	child->handle = pid;
	child->input = fdopen(in[1], "w");
	child->output = fdopen(out[0], "r");
	if (child->input && child->output)
		return 0;
	if (!child->input)
		close(in[1]);
	if (!child->output)
		close(out[0]);
	child_wait(child);
	return -1;
}

void child_wait(Child *child) {
	if (child->input)
		fclose(child->input);
	if (child->output)
		fclose(child->output);
	while (waitpid(child->handle, NULL, 0) < 0 && errno == EINTR) {
	}
}

#include <stdint.h>

typedef struct probe_context probe_context;
typedef struct probe_session_state *probe_session;

probe_context *context_create(int seed);
probe_context *context_measure(int seed, int64_t *size);
int context_read(probe_context *context);
int context_sum(probe_context *left, probe_context *right);
void context_free(probe_context *context);

int session_open(int, probe_session *, probe_context **, int *);
int session_read(probe_session session);
void session_close(probe_session session);

/* Every function above except the two release functions counts as a call. */
int handle_calls(void);
int handles_created(void);
int handles_released(void);

/* Runs once, inside the next release. */
void handles_on_release(void (*hook)(void));

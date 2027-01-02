/* Extra breakpoints between dispatches preserve allocation identity
 * even when a collection frees objects created before dispatch entry.
 * Only the main thread calls Oseo. No allocator runs on its behalf in
 * the exception handler. The observer writes files only at exit. */
#include "peak-sites.h"

enum { max_actions = 262144, imports = 5 };
static const char *const operations[] = {
    "malloc", "calloc", "realloc", "free", "realpath"
};
static uint64_t stubs[imports], resume_pc, resume_sp;
static struct action {
    int operation, edge;
    uint64_t a, b, result;
} actions[max_actions];
static atomic_int completed;
static uint64_t stub_start, stub_size, source, sources[max_edges];
static uint64_t highest[max_dispatch + 1];

static void setup_boundary(void) {
    locate_image();
    const struct mach_header_64 *image =
        (const struct mach_header_64 *)_dyld_get_image_header(0);
    unsigned long size;
    stub_start = (uint64_t)getsectiondata(image, "__TEXT", "__stubs", &size);
    if (!stub_start || !size) abort();
    stub_size = size;
    const char *path = getenv("OSEO_STUBS");
    if (!path) abort();
    FILE *file = fopen(path, "r");
    if (!file) abort();
    char name[64];
    uint64_t address;
    while (fscanf(file, "%llx %63s", &address, name) == 2) {
        int i = 0;
        while (i < imports && strcmp(name, operations[i])) ++i;
        address += _dyld_get_image_vmaddr_slide(0);
        if (i == imports || stubs[i] || !local_pc(address)) abort();
        stubs[i] = address;
    }
    if (!feof(file) || fclose(file)) abort();
    for (int i = 0; i < imports; ++i) if (!stubs[i]) abort();
}

/* Between dispatches, wait either for a call or for its continuation.
 * During a dispatch, observe those same PCs by stepping as usual. */
static void breakpoints(arm_debug_state64_t *state) {
    if (resume_pc) {
        state->__bvr[0] = resume_pc;
        return;
    }
    for (int i = 0; i < imports; ++i) {
        state->__bvr[i + 1] = stubs[i];
        state->__bcr[i + 1] = state->__bcr[0];
    }
}

static void heap_event(uint64_t pc, const arm_thread_state64_t *state) {
    uint64_t sp = arm_thread_state64_get_sp(*state);
    if (resume_pc) {
        if (pc != resume_pc) {
            if (!depth || (local_pc(pc) &&
                edge_count >= actions[completed].edge)) _exit(118);
            return;
        }
        if (sp != resume_sp) _exit(119);
        actions[completed].result = state->__x[0];
        ++completed;
        resume_pc = 0;
        return;
    }
    for (int i = 0; i < imports; ++i) {
        if (pc != stubs[i]) continue;
        if (completed == max_actions) _exit(120);
        resume_pc = arm_thread_state64_get_lr(*state);
        if (!local_pc(resume_pc)) _exit(121);
        resume_sp = sp;
        actions[completed] = (struct action){
            i, depth ? edge_count + 1 : 0, state->__x[0], state->__x[1], 0
        };
        return;
    }
    if (!depth) _exit(122);
}

/* Capture the branch into a stub even when a tail call has already
 * restored its caller's LR. Never attribute the stub to that caller. */
static void boundary_step(uint64_t pc, uint64_t bytes,
    const arm_thread_state64_t *state) {
    int before = edge_count;
    if (dispatch > max_dispatch) _exit(115);
    if (local_pc(pc) && (!highest[dispatch] || bytes > sites[dispatch].local))
        highest[dispatch] = pc;
    if (pc - stub_start < stub_size && previous - stub_start >= stub_size)
        source = previous;
    trace_peak(pc, bytes, state);
    if (edge_count != before) {
        if (previous - stub_start >= stub_size) source = previous;
        if (!source || !local_pc(source)) _exit(125);
        sources[before] = source;
        source = 0;
    }
}

static void print_boundary(void) {
    const char *watch = getenv("OBSERVE");
    if (!watch) return;
    arm_debug_state64_t off = {0};
    check(thread_set_state(target, ARM_DEBUG_STATE64,
        (thread_state_t)&off, ARM_DEBUG_STATE64_COUNT));
    if (!count || resume_pc) _exit(123);
    int total = completed;
    print_sites();
    char path[4096];
    int n = snprintf(path, sizeof path, "%s.heap", watch);
    if (n < 0 || n >= sizeof path) abort();
    FILE *f = fopen(path, "wx");
    if (!f) abort();
    for (int i = 0; i < total; ++i) {
        const struct action *a = &actions[i];
        fprintf(f, "%d %s %llu %llu %llu\n", a->edge,
            operations[a->operation], a->a, a->b, a->result);
    }
    for (int i = 1; i <= dispatch; ++i) {
        fprintf(f, "local %d", i);
        describe(f, highest[i]);
        fputc('\n', f);
    }
    for (int i = 0; i < edge_count; ++i) {
        fprintf(f, "site %d", i + 1);
        describe(f, sources[i]);
        fprintf(f, " %u\n", (uint32_t)edges[i].arg0);
    }
    fprintf(f, "end %d %d %d %d\n", total, edge_count, count, dispatch);
    if (ferror(f) || fclose(f)) abort();
}

/* Included only in a diagnostic copy of observe-macos.c. Defer symbol
 * lookup and output until after stepping to avoid calling the allocator
 * while the observed thread holds its locks. */
#include <dlfcn.h>
#include <mach-o/getsect.h>

enum { max_dispatch = 135, max_links = 128, max_edges = 65536 };
struct continuation { uint64_t pc, bytes; };
static struct deepest {
    uint64_t pc, bytes, local;
    int links;
    struct continuation chain[max_links];
} sites[max_dispatch + 1];
static struct crossing {
    int id;
    uint64_t from, continuation, to, bytes, arg0, arg1;
} edges[max_edges];
static int edge_count;
static uint64_t image_start, image_size;

static void locate_image(void) {
    unsigned long size;
    const struct mach_header_64 *image =
        (const struct mach_header_64 *)_dyld_get_image_header(0);
    image_start = (uint64_t)getsegmentdata(image, "__TEXT", &size);
    if (image_start != (uint64_t)image || !size) abort();
    image_size = size;
}

static int local_pc(uint64_t pc) {
    return pc - image_start < image_size;
}

static void trace_peak(uint64_t pc, uint64_t bytes,
    const arm_thread_state64_t *state) {
    if (dispatch > max_dispatch) _exit(115);
    struct deepest *site = &sites[dispatch];
    if (local_pc(pc)) {
        if (bytes > site->local) site->local = bytes;
    } else if (local_pc(previous)) {
        if (edge_count == max_edges) _exit(116);
        edges[edge_count++] = (struct crossing){
            dispatch, previous, stack[depth - 1].pc, pc, bytes,
            state->__x[0], state->__x[1]
        };
    }
    if (site->pc && bytes <= site->bytes) return;
    /* AArch64 links and returns leave SP unchanged. The instruction
     * just executed set the new low SP, even at a function boundary. */
    if (depth > max_links) _exit(117);
    site->pc = previous;
    site->bytes = bytes;
    site->links = depth;
    for (int i = 0; i < depth; ++i)
        site->chain[i] = (struct continuation){
            stack[i].pc, stack[0].sp - stack[i].sp
        };
}

static const char *describe(FILE *file, uint64_t pc) {
    Dl_info info;
    if (!dladdr((void *)pc, &info)) abort();
    const char *name = strrchr(info.dli_fname, '/');
    const char *symbol = info.dli_sname;
    fprintf(file, " %s+%llx %s+%llx",
        name ? name + 1 : info.dli_fname, pc - (uint64_t)info.dli_fbase,
        symbol ? symbol : "?",
        symbol ? pc - (uint64_t)info.dli_saddr : 0);
    return symbol ? symbol : "";
}

static void print_sites(void) {
    /* The final peak record publishes the server's writes. */
    if (!atomic_load(&count)) return;
    const char *watch = getenv("OBSERVE");
    if (!watch) return;
    char path[4096];
    int n = snprintf(path, sizeof path, "%s.paths", watch);
    if (n < 0 || n >= sizeof path) abort();
    FILE *file = fopen(path, "wx");
    if (!file) abort();
    for (int i = 1; i <= dispatch; ++i) {
        const struct deepest *s = &sites[i];
        if (!s->pc) abort();
        fprintf(file, "peak %d %llu %llu", i, s->bytes, s->local);
        describe(file, s->pc);
        fputc('\n', file);
        for (int j = s->links - 1; j >= 0; --j) {
            fprintf(file, "return %d %llu", i, s->chain[j].bytes);
            describe(file, s->chain[j].pc);
            fputc('\n', file);
        }
    }
    for (int i = 0; i < edge_count; ++i) {
        const struct crossing *e = &edges[i];
        fprintf(file, "exit %d %llu", e->id, e->bytes);
        /* The last local PC can be a stub. Keep the live
         * continuation separately, including across tail branches. */
        describe(file, e->from);
        describe(file, e->continuation);
        const char *callee = describe(file, e->to);
        if (!strcmp(callee, "malloc")) fprintf(file, " %llu", e->arg0);
        if (!strcmp(callee, "realloc")) fprintf(file, " %llu", e->arg1);
        if (!strcmp(callee, "calloc"))
            fprintf(file, " %llu %llu", e->arg0, e->arg1);
        fputc('\n', file);
    }
    if (ferror(file) || fclose(file)) abort();
}

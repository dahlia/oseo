#include "runtime_internal.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#undef NDEBUG
#include <assert.h>

extern const struct OseoArenaOwner oseo_arena_owner_regexp;
OseoResult oseo_private_entry_compile(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult probe_validation(OseoContext *, OseoRegExpValidation);
OseoResult probe_execution(OseoContext *, OseoRegExpExecution);

static OseoValue string(OseoContext *ctx, const char *s) {
    size_t n = strlen(s);
    uint16_t *units = malloc((n + 1) * sizeof *units);
    assert(units);
    for (size_t i = 0; i < n; ++i) units[i] = (unsigned char)s[i];
    OseoResult result = oseo_string_from_units(ctx, units, n);
    free(units);
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoResult compile(OseoContext *ctx, OseoValue pattern, bool control) {
    OseoValue args[] = {pattern, oseo_boolean(control)};
    OseoResult result = oseo_private_entry_compile(
        ctx, oseo_undefined(), 2, args);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    if (!control) {
        if (result.value == oseo_number(-1)) {
            return probe_validation(ctx, OSEO_REGEXP_ALLOCATION_FAILURE);
        }
        if (result.value == oseo_null()) {
            return probe_validation(ctx, OSEO_REGEXP_LIMIT);
        }
        return result;
    }
    const OseoString *source = string_object(pattern);
    size_t captures = source->length >= 2 && source->units[0] == '(' &&
        source->units[1] != '?' ? 1 : 0;
    OseoRegExpValidation status;
    OseoRegExpProgram *program = oseo_internal_regexp_program_build(
        ctx, source, 0, captures, &status);
    if (!program) return probe_validation(ctx, status);
    result = oseo_internal_ffi_handle_prepare(
        ctx, &oseo_arena_owner_regexp.type);
    if (result.status == OSEO_STATUS_NORMAL) {
        oseo_internal_ffi_handle_adopt(result.value, program);
    } else {
        oseo_internal_regexp_program_release(program);
    }
    return result;
}

typedef struct {
    size_t build, search;
    OseoRegExpExecution outcome;
    int64_t slots[4];
} Observation;

static Observation run(
    const char *pattern, const char *text, bool control, size_t fail,
    bool compile_limit, bool execution_limit
) {
    OseoContext ctx;
    oseo_context_init(&ctx, "probe", 5);
    OseoValue roots[] = {oseo_undefined(), oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, roots, 3};
    oseo_roots_push(&ctx, &frame);
    roots[0] = string(&ctx, pattern);
    roots[1] = string(&ctx, text);
    oseo_context_fail_allocation_at(&ctx, fail);
    OseoResult result = compile(&ctx, roots[0], control);
    Observation seen = {0};
    seen.build = ctx.allocation_attempts;
    if (result.status == OSEO_STATUS_NORMAL) {
        assert(!compile_limit);
        roots[2] = result.value;
        const OseoRegExpProgram *program = oseo_internal_ffi_handle_address(
            roots[2], &oseo_arena_owner_regexp.type);
        assert(program && program->capture_count <= 1);
        seen.outcome = oseo_internal_regexp_program_search(
            &ctx, program, string_object(roots[1]), 0, false, false,
            seen.slots);
        seen.search = ctx.allocation_attempts - seen.build;
        if (seen.outcome == OSEO_REGEXP_EXECUTION_LIMIT ||
            seen.outcome == OSEO_REGEXP_EXECUTION_ALLOCATION) {
            result = probe_execution(&ctx, seen.outcome);
        }
        assert(oseo_internal_ffi_handle_close(&ctx, roots[2]));
    }
    assert(ctx.roots == &frame);
    if (fail || compile_limit || execution_limit) {
        assert(result.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
        assert(!strcmp(ctx.error_code, "OSEO2001"));
        if (fail) assert(ctx.allocation_attempts >= fail);
        if (compile_limit) assert(!strcmp(ctx.error_message,
            "Regular expression pattern exceeds the reviewed matcher limit."));
        if (execution_limit) assert(!strcmp(ctx.error_message,
            "Regular expression matching exceeds the reviewed matcher limit."));
    } else {
        if (result.status != OSEO_STATUS_NORMAL || ctx.has_diagnostic) {
            fprintf(stderr, "pattern=%.80s control=%d %s %s attempts=%zu\n",
                pattern, control, ctx.error_code, ctx.error_message,
                ctx.allocation_attempts);
            abort();
        }
    }
    oseo_roots_pop(&ctx, &frame);
    oseo_context_destroy(&ctx);
    return seen;
}

static Observation compare(
    const char *pattern, const char *text, bool compile_limit,
    bool execution_limit
) {
    Observation c = run(pattern, text, true, 0, compile_limit, execution_limit);
    Observation ts = run(
        pattern, text, false, 0, compile_limit, execution_limit);
    if (c.build != ts.build || c.search != ts.search) {
        fprintf(stderr, "%.80s: C %zu+%zu TS %zu+%zu\n",
            pattern, c.build, c.search, ts.build, ts.search);
        abort();
    }
    assert(c.outcome == ts.outcome);
    assert(!memcmp(c.slots, ts.slots, sizeof c.slots));
    return c;
}

static char *repeat(const char *part, size_t n) {
    size_t width = strlen(part);
    char *s = malloc(n * width + 1);
    assert(s);
    for (size_t i = 0; i < n; ++i) memcpy(s + i * width, part, width);
    s[n * width] = 0;
    return s;
}

static void limits(bool slow_control) {
    /* One instruction per class, despite five UTF-16 units per atom. */
    char *source = repeat("[a-c]", 209716);
    compare(source, "", false, false);
    free(source);

    source = repeat("a", 1048576 - 3);
    compare(source, "", true, false);
    source[1048576 - 4] = 0;
    compare(source, "", false, false);
    free(source);

    /* The final atom fails before the quantifier can allocate a repeat. */
    source = repeat("a", 1048575 + 6);
    memcpy(source + 1048575, "a{1,2}", 7);
    compare(source, "", true, false);
    free(source);

    /* C inserts the fork after the first alternative. The final repeat
     * instruction fits, so normalizing the next class costs attempts. */
    const char suffix[] = "a{1,2}[a-c]|b";
    source = repeat("a", 1048570 + sizeof suffix - 1);
    memcpy(source + 1048570, suffix, sizeof suffix);
    compare(source, "", true, false);
    free(source);

    /* C moves all earlier labels for each fork. Run the quadratic
     * control separately. Always check the native diagnostic here. */
    source = repeat("(?:|a)", 349525);
    if (slow_control) compare(source, "", true, false);
    else run(source, "", false, 0, true, false);
    free(source);

    if (slow_control) {
        /* Only normalize the first literal if both fork and jump fit. */
        source = repeat("[a-c]", 1048576);
        for (size_t n = 1048574; n >= 1048573; --n) {
            memcpy(source + n * 5, "(?:|a)", 7);
            compare(source, "", true, false);
        }
        free(source);
    }

    source = repeat("(?=)", 262144 - 1);
    compare(source, "", true, false);
    source[4 * (262144 - 2)] = 0;
    compare(source, "", false, false);
    free(source);

    char *text = repeat("b", 8388607);
    compare("ac", text, false, false);
    text[8388606] = 'a';
    compare("ac", text, false, true);
    free(text);

    const char stack[] =
        "(?:(?:|a)(?:|a)(?:|a)(?:|a)(?:|a)(?:|a)(?:|a)(?:|a)a)"
        "{524288,524288}(?:|a)";
    text = repeat("a", 524288);
    compare(stack, text, false, true);
    char exact[sizeof stack];
    memcpy(exact, stack, sizeof stack);
    exact[sizeof stack - 7] = 0;
    assert(compare(exact, text, false, false).outcome ==
        OSEO_REGEXP_EXECUTION_MATCHED);
    free(text);
}

static void refused(void) {
    const char *cases[] = {
        "a*", "a|b|c", "[a-d]", "a{3,2}", "a{1,2}b{1,2}",
        "(?=)?", "(?=)a", "(?=)(?=)a"
    };
    for (size_t i = 0; i < sizeof cases / sizeof cases[0]; ++i) {
        OseoContext ctx;
        oseo_context_init(&ctx, "refuse", 6);
        OseoValue source = string(&ctx, cases[i]);
        OseoRootFrame frame = {NULL, &source, 1};
        oseo_roots_push(&ctx, &frame);
        OseoResult result = compile(&ctx, source, false);
        assert(result.status == OSEO_STATUS_NORMAL);
        assert(result.value == oseo_boolean(false));
        oseo_roots_pop(&ctx, &frame);
        oseo_context_destroy(&ctx);
    }
}

static void sweep(const char *pattern, const char *subject) {
    Observation base = compare(pattern, subject, false, false);
    assert(base.outcome == OSEO_REGEXP_EXECUTION_MATCHED);
    for (size_t i = 1; i <= base.build + base.search; ++i) {
        Observation c = run(pattern, subject, true, i, false, false);
        Observation ts = run(pattern, subject, false, i, false, false);
        assert(c.build == ts.build && c.search == ts.search);
    }
}

int main(int argc, char **argv) {
    if (argc == 3) {
        compare(argv[1], argv[2], false, false);
        return 0;
    }
    refused();
    compare("", "abc", false, false);
    compare("()", "", false, false);
    compare("abc", "ab", false, false);
    compare("b|a", "ab", false, false);
    compare("[a-c]", "c", false, false);
    sweep("(aaabbbccc[a-c]{1,3}ac|abc)", "aaabbbcccbac");
    sweep("(?=)(?=)(?=)(?=)(?=)(?=)(?=)(?=)(?=)(?=)(?=)", "");
    sweep("(?:(?:|a)(?:|a)(?:|a)(?:|a)(?:|a)a){1,2}", "aa");
    sweep("(?:(?:|a)(?:|a)(?:|a)(?:|a)a){2,3}(?:|a)", "aa");
    sweep("aaa(?:(?:|a)(?:|a)(?:|a)(?:|a)(?:|a)a){2,3}", "aaaaa");
    if (argc == 2) {
        bool slow = !strcmp(argv[1], "all-limits");
        assert(slow || !strcmp(argv[1], "limits"));
        limits(slow);
        puts("limits ok");
    }
    puts("regexp ok");
}

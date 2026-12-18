/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/* Keep the fixture assertions in optimized builds. */
#ifdef NDEBUG
#undef NDEBUG
#endif

#include "runtime_internal.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

_Static_assert(OSEO_MAX_STRING_LENGTH == 256u, "private String limit");

static struct {
    bool active;
    bool fail_growth;
    const OseoStringBuilder *builder;
    size_t calls;
    size_t failed;
    size_t released;
    size_t length_at_failure;
} trace;

void uri_test_before_append(
    OseoContext *context, const OseoStringBuilder *builder, size_t width
) {
    if (!trace.active) return;
    assert(trace.failed == 0u && trace.released == 0u);
    if (trace.builder == NULL) trace.builder = builder;
    assert(builder == trace.builder);
    trace.calls++;
    if (trace.fail_growth && builder->length == 14u) {
        assert(width == 3u && builder->capacity == 16u);
        context->fail_allocation_at = context->allocation_attempts + 1u;
    }
    if (!trace.fail_growth && builder->length >= 251u) assert(width == 3u);
}

void uri_test_after_reserve(OseoResult result) {
    if (!trace.active || result.status == OSEO_STATUS_NORMAL) return;
    assert(trace.failed == 0u);
    trace.failed = trace.calls;
    trace.length_at_failure = trace.builder->length;
}

void uri_test_release(const OseoStringBuilder *builder) {
    if (!trace.active) return;
    assert(builder == trace.builder && builder->units != NULL);
    assert(trace.failed != 0u && trace.released == 0u);
    assert(builder->length == trace.length_at_failure);
    trace.released++;
}

static OseoValue normal_value(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static void check_failed_append(OseoIntrinsic encoder, bool fail_growth) {
    OseoContext context;
    const char source[] = "failed-append.c";
    oseo_context_init(&context, source, sizeof(source) - 1u);
    OseoValue live[4] = {
        oseo_undefined(), oseo_undefined(), oseo_undefined(), oseo_undefined(),
    };
    OseoRootFrame roots = {NULL, live, 4u};
    oseo_roots_push(&context, &roots);
    live[0] = normal_value(oseo_internal_realm_create(&context));
    OseoRealmScope scope;
    oseo_internal_realm_enter(&context, &scope, live[0]);
    live[1] = normal_value(oseo_intrinsic(&context, encoder));
    live[2] = normal_value(
        oseo_intrinsic(&context, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE)
    );
    oseo_internal_realm_leave(&context, &scope);

    /* Growth fails before a later malformed unit. The String cap fails on
     * the second triplet of one supplementary scalar after the first fits. */
    const size_t prefix = fail_growth ? 14u : 251u;
    uint16_t units[253];
    for (size_t i = 0u; i < prefix; i++) units[i] = 'A';
    units[prefix] = fail_growth ? ' ' : 0xd83du;
    units[prefix + 1u] = fail_growth ? 0xdc00u : 0xde00u;
    live[3] = normal_value(
        oseo_string_from_units(&context, units, prefix + 2u)
    );

    const OseoRealm *caller = context.realm;
    memset(&trace, 0, sizeof(trace));
    trace.active = true;
    trace.fail_growth = fail_growth;
    const OseoResult result = oseo_call_function(
        &context, live[1], oseo_undefined(), 1u, &live[3], oseo_undefined()
    );
    trace.active = false;
    assert(result.status == OSEO_STATUS_THROW);
    assert(context.realm == caller && context.roots == &roots);
    assert(context.realm_record == oseo_undefined());
    assert(trace.calls == (fail_growth ? 15u : 253u));
    assert(trace.failed == trace.calls && trace.released == 1u);
    assert(trace.length_at_failure == (fail_growth ? 14u : 254u));
    assert(context.has_diagnostic == fail_growth);
    assert(strcmp(context.error_code, "OSEO2001") == 0);
    if (fail_growth) {
        assert(result.value == oseo_undefined());
        assert(context.allocation_attempts == context.fail_allocation_at);
        assert(strcmp(context.error_message, "String allocation failed.") == 0);
    } else {
        assert(is_object(result.value));
        assert(ordinary_object(result.value)->prototype == live[2]);
        assert(strcmp(context.error_message, "Invalid string length.") == 0);
    }
    oseo_roots_pop(&context, &roots);
    oseo_context_destroy(&context);
}

static int program_main(int argc, char **argv);

int main(int argc, char **argv) {
    check_failed_append(OSEO_INTRINSIC_ENCODE_URI, false);
    check_failed_append(OSEO_INTRINSIC_ENCODE_URI_COMPONENT, false);
    puts("append 253 failed at length 254 and released once (both encoders)");
    check_failed_append(OSEO_INTRINSIC_ENCODE_URI, true);
    check_failed_append(OSEO_INTRINSIC_ENCODE_URI_COMPONENT, true);
    puts("append 15 failed at length 14 and released once (both encoders)");
    return program_main(argc, argv);
}

#define main program_main

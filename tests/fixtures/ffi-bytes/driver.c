#include "runtime_internal.h"
#include "ranges.h"
#include <stdio.h>
#include <stdlib.h>

OseoResult oseo_private_entry_ffi_bytes_ranges(OseoContext *, OseoValue,
    size_t, const OseoValue *);

/* One operand is a byte length for a fresh buffer or a plain number. */
typedef struct { bool buffer; double value; } Operand;

static const Operand *operands;
static unsigned int observed;

static void check(bool condition, int line) {
    if (!condition) {
        fprintf(stderr, "byte range driver failed at %d\n", line);
        exit(1);
    }
}
#define CHECK(condition) check((condition), __LINE__)

/* The driver keeps no root for a buffer after dispatch returns. */
static OseoResult dispatch(OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t argc, const OseoValue *args,
    OseoValue new_target) {
    (void)callee; (void)receiver; (void)new_target;
    CHECK(argc == 1 && is_number(args[0]));
    unsigned int index = (unsigned int)number_value(args[0]);
    CHECK(index == observed);
    ++observed;
    if (!operands[index].buffer)
        return normal(oseo_number(operands[index].value));
    OseoResult result = oseo_internal_array_buffer_create(context,
        operands[index].value, 0.0, false);
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoArrayBuffer *buffer = array_buffer_object(result.value);
        for (size_t i = 0; i < buffer->byte_length; ++i)
            buffer->data[i] = (unsigned char)(i + 1u);
    }
    return result;
}

static OseoResult call(OseoContext *context, OseoValue *args, int mode,
    const Operand *next, unsigned int count) {
    operands = next;
    observed = 0;
    args[0] = oseo_number(mode);
    OseoResult result = oseo_private_entry_ffi_bytes_ranges(context,
        oseo_undefined(), 2, args);
    CHECK(observed == count);
    return result;
}

int main(void) {
    static const Operand valid[] = {
        {false, 3}, {true, 5}, {true, 4}, {true, 4}, {false, 4}};
    static const Operand empty[] = {
        {false, 0}, {true, 0}, {true, 0}, {true, 0}, {false, 0}};
    static const Operand above[] = {
        {false, 3}, {true, 5}, {true, 4}, {true, 3}, {false, 4}};
    static const Operand fill[] = {{true, 8}, {false, 8}, {false, 9}};
    static const Operand prefix[] = {{true, 8}, {false, 4}};
    OseoContext context;
    oseo_context_init(&context, "bytes", 5);
    context.collect_every_safepoint = true;
    oseo_context_set_function_dispatcher(&context, dispatch);
    OseoValue args[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, args, 2};
    oseo_roots_push(&context, &frame);
    OseoResult r = oseo_environment_create(&context, 0u);
    CHECK(r.status == OSEO_STATUS_NORMAL);
    args[1] = r.value;
    r = oseo_function_create(&context, 0, args[1], NULL, 0, 1,
        OSEO_FUNCTION_ORDINARY, oseo_undefined(), oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE);
    CHECK(r.status == OSEO_STATUS_NORMAL);
    args[1] = r.value;
    r = call(&context, args, 0, valid, 5);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) == 6);
    r = call(&context, args, 0, empty, 5);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) == 0);
    r = call(&context, args, 1, fill, 3);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) == 8);
    r = call(&context, args, 2, prefix, 2);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) == 10);
    CHECK(call_count() == 4);
    r = call(&context, args, 0, above, 5);
    CHECK(r.status == OSEO_STATUS_THROW && call_count() == 4);
    r = call(&context, args, 3, NULL, 0);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) == 4);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    puts("byte ranges ok");
    return 0;
}

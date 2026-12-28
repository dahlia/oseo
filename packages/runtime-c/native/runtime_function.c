/* SPDX-License-Identifier: MIT */
/*
 * Oseo C runtime library.
 *
 * MIT License
 *
 * Copyright (c) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

#include "runtime_internal.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * Function creation, callable metadata, construction, and
 * generic dispatch.
 */

typedef struct {
    size_t first_code_id;
    size_t last_code_id;
    OseoBuiltinDispatcher dispatch;
} OseoBuiltinDispatchRange;

static OseoResult function_prototype_apply(
    OseoContext *context,
    OseoValue target,
    size_t argument_count,
    const OseoValue *arguments
);
static OseoResult function_prototype_bind(
    OseoContext *context,
    OseoValue target,
    size_t argument_count,
    const OseoValue *arguments
);
static OseoResult function_prototype_call(
    OseoContext *context,
    OseoValue target,
    size_t argument_count,
    const OseoValue *arguments
);
static OseoResult function_prototype_to_string(
    OseoContext *context,
    OseoValue target
);
OseoResult oseo_internal_ordinary_has_instance(
    OseoContext *context,
    OseoValue target,
    OseoValue value
);

OseoResult oseo_internal_function_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    (void)callee;
    if (code_id == OSEO_FUNCTION_PROTOTYPE_CODE_ID) {
        return normal(oseo_undefined());
    }
    /* ADR 0016 keeps every form that compiles source text at run time
     * outside the profile, so reaching %Function%'s [[Call]] or
     * [[Construct]] reports that boundary, as the other dynamic-source
     * constructors do. */
    if (code_id == OSEO_FUNCTION_CONSTRUCTOR_CODE_ID) {
        return failure(
            context,
            "OSEO1001",
            "Function compiles source text at run time, which is outside "
            "the admitted profile."
        );
    }
    if (tag_of(new_target) != OSEO_TAG_UNDEFINED) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Function prototype method is not a constructor."
        );
    }
    if (code_id == OSEO_FUNCTION_APPLY_CODE_ID) {
        return function_prototype_apply(
            context,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_FUNCTION_BIND_CODE_ID) {
        return function_prototype_bind(
            context,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_FUNCTION_CALL_CODE_ID) {
        return function_prototype_call(
            context,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_FUNCTION_TO_STRING_CODE_ID) {
        return function_prototype_to_string(context, receiver);
    }
    if (code_id == OSEO_FUNCTION_HAS_INSTANCE_CODE_ID) {
        OseoValue value = argument_count == 0u
            ? oseo_undefined()
            : arguments[0];
        return oseo_internal_ordinary_has_instance(context, receiver, value);
    }
    return oseo_unknown_function(context, code_id);
}

static const OseoBuiltinDispatchRange builtin_dispatch_ranges[] = {
    {OSEO_PROMISE_CODE_ID_RANGE_FIRST,
     OSEO_PROMISE_CODE_ID_RANGE_LAST,
     oseo_internal_promise_builtin_dispatch},
    {OSEO_ERROR_CODE_ID_RANGE_FIRST,
     OSEO_ERROR_CODE_ID_RANGE_LAST,
     oseo_internal_error_builtin_dispatch},
    {OSEO_SYMBOL_CODE_ID_RANGE_FIRST,
     OSEO_SYMBOL_CODE_ID_RANGE_LAST,
     oseo_internal_symbol_builtin_dispatch},
    {OSEO_ITERATOR_CODE_ID_RANGE_FIRST,
     OSEO_ITERATOR_CODE_ID_RANGE_LAST,
     oseo_internal_iterator_builtin_dispatch},
    {OSEO_GENERATOR_CODE_ID_RANGE_FIRST,
     OSEO_GENERATOR_CODE_ID_RANGE_LAST,
     oseo_internal_generator_builtin_dispatch},
    {OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_FIRST,
     OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST,
     oseo_internal_async_generator_builtin_dispatch},
    {OSEO_ARRAY_CODE_ID_RANGE_FIRST,
     OSEO_ARRAY_CODE_ID_RANGE_LAST,
     oseo_internal_array_builtin_dispatch},
    {OSEO_ARGUMENTS_CODE_ID_RANGE_FIRST,
     OSEO_ARGUMENTS_CODE_ID_RANGE_LAST,
     oseo_internal_arguments_builtin_dispatch},
    {OSEO_FUNCTION_CODE_ID_RANGE_FIRST,
     OSEO_FUNCTION_CODE_ID_RANGE_LAST,
     oseo_internal_function_builtin_dispatch},
    {OSEO_OBJECT_CODE_ID_RANGE_FIRST,
     OSEO_OBJECT_CODE_ID_RANGE_LAST,
     oseo_internal_object_builtin_dispatch},
    {OSEO_NUMBER_CODE_ID_RANGE_FIRST,
     OSEO_NUMBER_CODE_ID_RANGE_LAST,
     oseo_internal_number_builtin_dispatch},
    {OSEO_ARRAY_BUFFER_CODE_ID_RANGE_FIRST,
     OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST,
     oseo_internal_array_buffer_builtin_dispatch},
    {OSEO_STRING_CODE_ID_RANGE_FIRST,
     OSEO_STRING_CODE_ID_RANGE_LAST,
     oseo_internal_string_builtin_dispatch},
    {OSEO_MAP_CODE_ID_RANGE_FIRST,
     OSEO_MAP_CODE_ID_RANGE_LAST,
     oseo_internal_map_builtin_dispatch},
    {OSEO_BIGINT_CODE_ID_RANGE_FIRST,
     OSEO_BIGINT_CODE_ID_RANGE_LAST,
     oseo_internal_bigint_builtin_dispatch},
    {OSEO_DATA_VIEW_CODE_ID_RANGE_FIRST,
     OSEO_DATA_VIEW_CODE_ID_RANGE_LAST,
     oseo_internal_data_view_builtin_dispatch},
    {OSEO_REGEXP_CODE_ID_RANGE_FIRST,
     OSEO_REGEXP_CODE_ID_RANGE_LAST,
     oseo_internal_regexp_builtin_dispatch},
    {OSEO_MATH_CODE_ID_RANGE_FIRST,
     OSEO_MATH_CODE_ID_RANGE_LAST,
     oseo_internal_math_builtin_dispatch},
    {OSEO_URI_CODE_ID_RANGE_FIRST,
     OSEO_URI_CODE_ID_RANGE_LAST,
     oseo_internal_uri_builtin_dispatch},
    {OSEO_REFLECT_CODE_ID_RANGE_FIRST,
     OSEO_REFLECT_CODE_ID_RANGE_LAST,
     oseo_internal_reflect_builtin_dispatch},
    {OSEO_PROXY_CODE_ID_RANGE_FIRST,
     OSEO_PROXY_CODE_ID_RANGE_LAST,
     oseo_internal_proxy_builtin_dispatch},
    {OSEO_DATE_CODE_ID_RANGE_FIRST,
     OSEO_DATE_CODE_ID_RANGE_LAST,
     oseo_internal_date_builtin_dispatch},
    {OSEO_JSON_CODE_ID_RANGE_FIRST,
     OSEO_JSON_CODE_ID_RANGE_LAST,
     oseo_internal_json_builtin_dispatch},
    {OSEO_SET_CODE_ID_RANGE_FIRST,
     OSEO_SET_CODE_ID_RANGE_LAST,
     oseo_internal_set_builtin_dispatch},
    {OSEO_TYPED_ARRAY_CODE_ID_RANGE_FIRST,
     OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST,
     oseo_internal_typed_array_builtin_dispatch},
    {OSEO_ATOMICS_CODE_ID_RANGE_FIRST,
     OSEO_ATOMICS_CODE_ID_RANGE_LAST,
     oseo_internal_atomics_builtin_dispatch},
    {OSEO_WEAK_COLLECTION_CODE_ID_RANGE_FIRST,
     OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST,
     oseo_internal_weak_collection_builtin_dispatch},
    {OSEO_BOOLEAN_CODE_ID_RANGE_FIRST,
     OSEO_BOOLEAN_CODE_ID_RANGE_LAST,
     oseo_internal_boolean_builtin_dispatch},
    {OSEO_AGENT_CODE_ID_RANGE_FIRST,
     OSEO_AGENT_CODE_ID_RANGE_LAST,
     oseo_internal_agent_builtin_dispatch},
    {OSEO_REALM_CODE_ID_RANGE_FIRST,
     OSEO_REALM_CODE_ID_RANGE_LAST,
     oseo_internal_realm_builtin_dispatch},
    {OSEO_PROCESS_CODE_ID_RANGE_FIRST,
     OSEO_PROCESS_CODE_ID_RANGE_LAST,
     oseo_internal_process_builtin_dispatch},
    {OSEO_DISPOSAL_CODE_ID_RANGE_FIRST,
     OSEO_DISPOSAL_CODE_ID_RANGE_LAST,
     oseo_internal_disposal_builtin_dispatch},
    {OSEO_FFI_CODE_ID_RANGE_FIRST,
     OSEO_FFI_CODE_ID_RANGE_LAST,
     oseo_internal_ffi_builtin_dispatch},
};

static OseoBuiltinDispatcher builtin_dispatcher(size_t code_id) {
    size_t count =
        sizeof(builtin_dispatch_ranges) / sizeof(builtin_dispatch_ranges[0]);
    for (size_t index = 0u; index < count; index += 1u) {
        const OseoBuiltinDispatchRange *range =
            &builtin_dispatch_ranges[index];
        if (code_id >= range->first_code_id &&
            code_id <= range->last_code_id) {
            return range->dispatch;
        }
    }
    return NULL;
}

bool oseo_internal_builtin_code_id(size_t code_id) {
    return builtin_dispatcher(code_id) != NULL;
}

static bool is_argument_list(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_ARGUMENT_LIST;
}

static OseoArgumentList *argument_list(OseoValue value) {
    return (OseoArgumentList *)heap_object(value);
}

OseoResult oseo_argument_list_create(OseoContext *context) {
    OseoArgumentList *list =
        oseo_internal_allocate_heap_bytes(context, sizeof(*list));
    if (list == NULL) {
        return failure(context, "OSEO2001", "Argument list allocation failed.");
    }
    list->values = NULL;
    list->length = 0u;
    list->capacity = 0u;
    return oseo_internal_publish_heap(
        context,
        &list->header,
        OSEO_HEAP_ARGUMENT_LIST
    );
}

static OseoResult grow_argument_list(
    OseoContext *context,
    OseoValue list_value
) {
    OseoArgumentList *list = argument_list(list_value);
    if (list->length < list->capacity) return normal(list_value);
    size_t capacity = list->capacity == 0u ? 4u : list->capacity * 2u;
    if (capacity < list->capacity ||
        capacity > SIZE_MAX / sizeof(OseoValue)) {
        return failure(
            context,
            "OSEO2001",
            "Argument list storage is too large."
        );
    }
    if (context->collect_every_safepoint) oseo_collect(context);
    list = argument_list(list_value);
    context->allocation_attempts += 1u;
    if (context->fail_allocation_at != 0u &&
        context->allocation_attempts == context->fail_allocation_at) {
        return failure(
            context,
            "OSEO2001",
            "Argument list allocation failed."
        );
    }
    OseoValue *values = malloc(capacity * sizeof(*values));
    if (values == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Argument list allocation failed."
        );
    }
    if (list->length > 0u) {
        memcpy(values, list->values, list->length * sizeof(*values));
    }
    free(list->values);
    list->values = values;
    list->capacity = capacity;
    return normal(list_value);
}

OseoResult oseo_argument_list_append(
    OseoContext *context,
    OseoValue list_value,
    OseoValue value
) {
    if (!is_argument_list(list_value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Argument list append requires a list."
        );
    }
    OseoResult grown = grow_argument_list(context, list_value);
    if (grown.status != OSEO_STATUS_NORMAL) return grown;
    OseoArgumentList *list = argument_list(list_value);
    list->values[list->length] = value;
    list->length += 1u;
    return normal(list_value);
}

OseoResult oseo_argument_list_view(
    OseoContext *context,
    OseoValue list_value,
    size_t *count,
    const OseoValue **arguments
) {
    if (!is_argument_list(list_value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Argument list view requires a list."
        );
    }
    OseoArgumentList *list = argument_list(list_value);
    *count = list->length;
    *arguments = list->values;
    return normal(list_value);
}

static OseoResult require_callable(
    OseoContext *context,
    OseoValue value
) {
    if (is_callable(value)) return normal(value);
    return oseo_internal_throw_error(
        context,
        OSEO_ERROR_TYPE,
        "Function prototype method requires a callable receiver."
    );
}

static OseoResult array_like_length(
    OseoContext *context,
    OseoValue value,
    double *length
) {
    *length = 0.0;
    if (!is_object(value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "An array-like argument list must be an object."
        );
    }
    if (is_array(value)) {
        *length = (double)ordinary_object(value)->array_length;
        return normal(value);
    }
    OseoValue slots[2] = {value, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_ascii_string(context, "length");
    slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_get(context, slots[0], slots[1]);
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_to_number(context, result.value);
    }
    oseo_roots_pop(context, &frame);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    double number = number_value(result.value);
    if (!(number > 0.0)) return normal(value);
    number = floor(number);
    *length = number > 9007199254740991.0
        ? 9007199254740991.0
        : number;
    return normal(value);
}

OseoResult oseo_internal_array_like_list(
    OseoContext *context,
    OseoValue source,
    OseoValue *list
) {
    OseoValue slots[3] = {source, oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 3u};
    oseo_roots_push(context, &frame);
    double length = 0.0;
    OseoResult result = array_like_length(context, slots[0], &length);
    if (result.status == OSEO_STATUS_NORMAL && length > (double)SIZE_MAX) {
        result = failure(
            context,
            "OSEO2001",
            "An array-like argument list is too large."
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_argument_list_create(context);
        slots[1] = result.value;
    }
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && (double)index < length;
         index += 1u) {
        result = oseo_property_key(context, oseo_number((double)index));
        slots[2] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            result = oseo_object_get(context, slots[0], slots[2]);
            slots[2] = result.value;
        }
        if (result.status == OSEO_STATUS_NORMAL) {
            result = oseo_argument_list_append(
                context,
                slots[1],
                slots[2]
            );
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) *list = slots[1];
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult function_prototype_call(
    OseoContext *context,
    OseoValue target,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoResult callable = require_callable(context, target);
    if (callable.status != OSEO_STATUS_NORMAL) return callable;
    OseoValue receiver = argument_count == 0u
        ? oseo_undefined()
        : arguments[0];
    size_t forwarded_count = argument_count == 0u
        ? 0u
        : argument_count - 1u;
    const OseoValue *forwarded = forwarded_count == 0u
        ? NULL
        : arguments + 1u;
    /* Function.prototype.call step 2 performs PrepareForTailCall. */
    return oseo_internal_tail_call(
        context,
        target,
        receiver,
        forwarded_count,
        forwarded
    );
}

static OseoResult function_prototype_apply(
    OseoContext *context,
    OseoValue target,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoResult callable = require_callable(context, target);
    if (callable.status != OSEO_STATUS_NORMAL) return callable;
    OseoValue receiver = argument_count == 0u
        ? oseo_undefined()
        : arguments[0];
    OseoValue source = argument_count < 2u
        ? oseo_undefined()
        : arguments[1];
    /* Both Function.prototype.apply branches perform PrepareForTailCall
     * once the argument list is complete. */
    if (is_nullish(source)) {
        return oseo_internal_tail_call(context, target, receiver, 0u, NULL);
    }
    OseoValue slots[4] = {
        target,
        receiver,
        source,
        oseo_undefined(),
    };
    OseoRootFrame frame = {NULL, slots, 4u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_array_like_list(
        context,
        slots[2],
        &slots[3]
    );
    size_t forwarded_count = 0u;
    const OseoValue *forwarded = NULL;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_argument_list_view(
            context,
            slots[3],
            &forwarded_count,
            &forwarded
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_tail_call(
            context,
            slots[0],
            slots[1],
            forwarded_count,
            forwarded
        );
    }
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult bound_function_name(
    OseoContext *context,
    OseoValue name
) {
    size_t base_length = is_string(name) ? string_object(name)->length : 0u;
    if (base_length > SIZE_MAX / sizeof(uint16_t) - 6u) {
        return failure(context, "OSEO2001", "Bound name is too large.");
    }
    size_t length = base_length + 6u;
    OseoResult valid = oseo_internal_validate_string_length(context, length);
    if (valid.status != OSEO_STATUS_NORMAL) return valid;
    uint16_t *units = malloc(length * sizeof(*units));
    if (units == NULL) {
        return failure(context, "OSEO2001", "Bound name allocation failed.");
    }
    static const char prefix[] = "bound ";
    for (size_t index = 0u; index < 6u; index += 1u) {
        units[index] = (uint16_t)(unsigned char)prefix[index];
    }
    if (base_length > 0u) {
        memcpy(
            units + 6u,
            string_object(name)->units,
            base_length * sizeof(*units)
        );
    }
    OseoValue rooted = name;
    OseoRootFrame frame = {NULL, &rooted, 1u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_allocate_string(context, units, length);
    oseo_roots_pop(context, &frame);
    free(units);
    return result;
}

static OseoResult function_prototype_bind(
    OseoContext *context,
    OseoValue target,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoResult result = require_callable(context, target);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OseoRootFrame frame = {NULL, NULL, 0u};
    result = oseo_roots_allocate(context, &frame, 8u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = target;
    frame.slots[1] = argument_count == 0u
        ? oseo_undefined()
        : arguments[0];
    result = oseo_internal_get_prototype(context, frame.slots[0]);
    frame.slots[7] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_argument_list_create(context);
    }
    frame.slots[2] = result.value;
    for (size_t index = 1u;
         result.status == OSEO_STATUS_NORMAL && index < argument_count;
         index += 1u) {
        result = oseo_argument_list_append(
            context,
            frame.slots[2],
            arguments[index]
        );
    }
    OseoValue length_value = oseo_number(0.0);
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_ascii_string(context, "length");
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_has_own(context, frame.slots[0], frame.slots[3]);
    }
    if (result.status == OSEO_STATUS_NORMAL && oseo_to_boolean(result.value)) {
        result = oseo_object_get(context, frame.slots[0], frame.slots[3]);
        if (result.status == OSEO_STATUS_NORMAL && is_number(result.value)) {
            double target_length = number_value(result.value);
            double bound_count = argument_count == 0u
                ? 0.0
                : (double)(argument_count - 1u);
            double bound_length;
            if (isinf(target_length) && target_length > 0.0) {
                bound_length = INFINITY;
            } else if (!isfinite(target_length)) {
                bound_length = 0.0;
            } else {
                double integer = trunc(target_length);
                bound_length = integer > bound_count
                    ? integer - bound_count
                    : 0.0;
            }
            length_value = oseo_number(bound_length);
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_ascii_string(context, "name");
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_get(context, frame.slots[0], frame.slots[3]);
        frame.slots[4] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = bound_function_name(context, frame.slots[4]);
        frame.slots[4] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_environment_create(context, 0u);
        frame.slots[5] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoString *name = string_object(frame.slots[4]);
        result = oseo_function_create(
            context,
            OSEO_FUNCTION_BIND_CODE_ID,
            frame.slots[5],
            name->units,
            name->length,
            0u,
            OSEO_FUNCTION_BOUND,
            oseo_undefined(),
            oseo_undefined(),
            OSEO_FUNCTION_NAME_PREFIX_NONE
        );
        frame.slots[6] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_ascii_string(context, "length");
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        const OseoPropertyAttributes attributes = {
            true,
            false,
            false,
            false,
        };
        result = oseo_object_define(
            context,
            frame.slots[6],
            frame.slots[3],
            length_value,
            attributes
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoFunction *bound = function_object(frame.slots[6]);
        bound->ordinary.prototype = frame.slots[7];
        bound->bound_target = frame.slots[0];
        bound->bound_this = frame.slots[1];
        bound->bound_arguments = frame.slots[2];
        result = normal(frame.slots[6]);
    }
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult native_function_text(
    OseoContext *context,
    OseoValue target
) {
    OseoValue slots[2] = {target, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    slots[1] = function_object(slots[0])->initial_name;
    OseoResult result = normal(slots[1]);
    size_t name_length = is_string(slots[1])
        ? string_object(slots[1])->length
        : 0u;
    if (function_object(slots[0])->function_kind == OSEO_FUNCTION_BOUND) {
        name_length = 0u;
    }
    static const char prefix[] = "function ";
    static const char suffix[] = "() { [native code] }";
    size_t length = 9u + name_length + 20u;
    uint16_t *units = NULL;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_validate_string_length(context, length);
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        units = malloc(length * sizeof(*units));
        if (units == NULL) {
            result = failure(
                context,
                "OSEO2001",
                "Native function text allocation failed."
            );
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        for (size_t index = 0u; index < 9u; index += 1u) {
            units[index] = (uint16_t)(unsigned char)prefix[index];
        }
        if (name_length > 0u) {
            memcpy(
                units + 9u,
                string_object(slots[1])->units,
                name_length * sizeof(*units)
            );
        }
        for (size_t index = 0u; index < 20u; index += 1u) {
            units[9u + name_length + index] =
                (uint16_t)(unsigned char)suffix[index];
        }
        result = oseo_internal_allocate_string(context, units, length);
    }
    free(units);
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult function_prototype_to_string(
    OseoContext *context,
    OseoValue target
) {
    OseoResult callable = require_callable(context, target);
    if (callable.status != OSEO_STATUS_NORMAL) return callable;
    if (is_proxy(target)) {
        return oseo_internal_ascii_string(
            context, "function () { [native code] }");
    }
    OseoValue source = function_object(target)->source_text;
    if (is_string(source)) return normal(source);
    return native_function_text(context, target);
}

/*
 * SetFunctionName's "get "/"set " prefix, applied to whatever base
 * name the static or computed key path already resolved, mirroring
 * oseo_internal_symbol_name's bracket-wrapping for a symbol key.
 */
static OseoResult accessor_function_name(
    OseoContext *context,
    OseoValue base_name,
    bool setter
) {
    size_t base_length = string_object(base_name)->length;
    if (base_length > SIZE_MAX / sizeof(uint16_t) - 4u) {
        return failure(context, "OSEO2001", "String allocation is too large.");
    }
    size_t length = base_length + 4u;
    OseoResult valid = oseo_internal_validate_string_length(context, length);
    if (valid.status != OSEO_STATUS_NORMAL) return valid;
    uint16_t *units = malloc(length * sizeof(uint16_t));
    if (units == NULL) {
        return failure(context, "OSEO2001", "String allocation failed.");
    }
    static const char get_prefix[] = "get ";
    static const char set_prefix[] = "set ";
    const char *prefix = setter ? set_prefix : get_prefix;
    for (size_t index = 0u; index < 4u; index += 1u) {
        units[index] = (uint16_t)(unsigned char)prefix[index];
    }
    if (base_length > 0u) {
        memcpy(
            units + 4u,
            string_object(base_name)->units,
            base_length * sizeof(uint16_t)
        );
    }
    OseoValue slots[1] = {base_name};
    OseoRootFrame frame = {NULL, slots, 1u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_allocate_string(context, units, length);
    oseo_roots_pop(context, &frame);
    free(units);
    return result;
}

/*
 * Build the two roots every ordinary intrinsic chain reaches. The
 * bootstrap Function.prototype call skips this helper once, then the
 * completed pair is published together so no partial graph is observable.
 */
static OseoResult intrinsic_graph_root(OseoContext *context) {
    OseoValue object_prototype =
        context->realm->intrinsics[OSEO_INTRINSIC_OBJECT_PROTOTYPE];
    OseoValue function_prototype =
        context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION_PROTOTYPE];
    if (is_object(object_prototype) && is_function(function_prototype)) {
        return normal(object_prototype);
    }
    size_t entry_allocations = context->allocations;
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 2u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_object_create(context, oseo_null());
    frame.slots[0] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        context->realm->intrinsics[OSEO_INTRINSIC_OBJECT_PROTOTYPE] =
            frame.slots[0];
        /* %Object.prototype% is an immutable prototype exotic object
         * (10.4.7), so its [[SetPrototypeOf]] accepts only the null it
         * already has. */
        ordinary_object(frame.slots[0])->immutable_prototype = true;
        result = oseo_function_create(
            context,
            OSEO_FUNCTION_PROTOTYPE_CODE_ID,
            oseo_undefined(),
            NULL,
            0u,
            0u,
            OSEO_FUNCTION_INTERNAL,
            oseo_undefined(),
            oseo_undefined(),
            OSEO_FUNCTION_NAME_PREFIX_NONE
        );
        frame.slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION_PROTOTYPE] =
            frame.slots[1];
        result = normal(frame.slots[0]);
        if (context->observe_specialization) {
            context->allocations = entry_allocations;
        }
    } else {
        context->realm->intrinsics[OSEO_INTRINSIC_OBJECT_PROTOTYPE] =
            oseo_undefined();
    }
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult create_function_builtin(
    OseoContext *context,
    size_t code_id,
    const char *name,
    size_t length,
    OseoFunctionKind kind
) {
    size_t name_length = strlen(name);
    if (name_length > 31u) {
        return failure(context, "OSEO2001", "Built-in name is too long.");
    }
    uint16_t units[31];
    for (size_t index = 0u; index < name_length; index += 1u) {
        units[index] = (uint16_t)(unsigned char)name[index];
    }
    OseoValue environment = oseo_undefined();
    OseoRootFrame frame = {NULL, &environment, 1u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_environment_create(context, 0u);
    environment = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_function_create(
            context,
            code_id,
            environment,
            units,
            name_length,
            length,
            kind,
            oseo_undefined(),
            oseo_undefined(),
            OSEO_FUNCTION_NAME_PREFIX_NONE
        );
    }
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult function_prototype_intrinsic(OseoContext *context) {
    OseoValue prototype =
        context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION_PROTOTYPE];
    OseoValue *marker =
        &context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION_HAS_INSTANCE];
    if (is_function(*marker)) return normal(prototype);
    if (is_object(*marker)) return normal(prototype);
    if (!is_function(prototype)) {
        return failure(
            context,
            "OSEO2001",
            "Function prototype is unavailable."
        );
    }
    size_t entry_allocations = context->allocations;
    *marker = prototype;
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 4u);
    if (result.status != OSEO_STATUS_NORMAL) {
        *marker = oseo_undefined();
        return result;
    }
    frame.slots[0] = prototype;
    result = create_function_builtin(
        context,
        OSEO_FUNCTION_CONSTRUCTOR_CODE_ID,
        "Function",
        1u,
        OSEO_FUNCTION_ORDINARY
    );
    frame.slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION] = frame.slots[1];
        OseoFunction *constructor = function_object(frame.slots[1]);
        constructor->prototype_object = frame.slots[0];
        constructor->prototype_writable = false;
    }
    static const OseoIntrinsic intrinsics[] = {
        OSEO_INTRINSIC_FUNCTION_APPLY,
        OSEO_INTRINSIC_FUNCTION_BIND,
        OSEO_INTRINSIC_FUNCTION_CALL,
        OSEO_INTRINSIC_FUNCTION_TO_STRING,
        OSEO_INTRINSIC_FUNCTION_HAS_INSTANCE,
    };
    static const size_t codes[] = {
        OSEO_FUNCTION_APPLY_CODE_ID,
        OSEO_FUNCTION_BIND_CODE_ID,
        OSEO_FUNCTION_CALL_CODE_ID,
        OSEO_FUNCTION_TO_STRING_CODE_ID,
        OSEO_FUNCTION_HAS_INSTANCE_CODE_ID,
    };
    static const char *const names[] = {
        "apply",
        "bind",
        "call",
        "toString",
        "[Symbol.hasInstance]",
    };
    static const size_t lengths[] = {2u, 1u, 1u, 0u, 1u};
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < 5u;
         index += 1u) {
        result = create_function_builtin(
            context,
            codes[index],
            names[index],
            lengths[index],
            OSEO_FUNCTION_INTERNAL
        );
        if (result.status == OSEO_STATUS_NORMAL) {
            context->realm->intrinsics[intrinsics[index]] = result.value;
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_throw_type_error_function(context);
        frame.slots[2] = result.value;
    }
    static const char *const restricted_names[] = {"arguments", "caller"};
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < 2u;
         index += 1u) {
        result = oseo_internal_ascii_string(
            context,
            restricted_names[index]
        );
        frame.slots[3] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            const OseoPropertyAttributes attributes = {
                true,
                false,
                false,
                true,
            };
            result = oseo_object_define_accessor(
                context,
                frame.slots[0],
                frame.slots[3],
                frame.slots[2],
                frame.slots[2],
                true,
                true,
                attributes
            );
        }
    }
    static const OseoIntrinsic properties[] = {
        OSEO_INTRINSIC_FUNCTION,
        OSEO_INTRINSIC_FUNCTION_APPLY,
        OSEO_INTRINSIC_FUNCTION_BIND,
        OSEO_INTRINSIC_FUNCTION_CALL,
        OSEO_INTRINSIC_FUNCTION_TO_STRING,
    };
    static const char *const property_names[] = {
        "constructor",
        "apply",
        "bind",
        "call",
        "toString",
    };
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < 5u;
         index += 1u) {
        result = oseo_internal_ascii_string(context, property_names[index]);
        frame.slots[3] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            const OseoPropertyAttributes attributes = {
                true,
                false,
                true,
                false,
            };
            result = oseo_object_define(
                context,
                frame.slots[0],
                frame.slots[3],
                context->realm->intrinsics[properties[index]],
                attributes
            );
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_well_known_symbol(
            context,
            OSEO_WELL_KNOWN_HAS_INSTANCE
        );
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        const OseoPropertyAttributes attributes = {
            false,
            false,
            false,
            false,
        };
        result = oseo_object_define(
            context,
            frame.slots[0],
            frame.slots[3],
            context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION_HAS_INSTANCE],
            attributes
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = normal(frame.slots[0]);
        if (context->observe_specialization) {
            context->allocations = entry_allocations;
        }
    } else {
        *marker = oseo_undefined();
    }
    oseo_roots_release(context, &frame);
    return result;
}

OseoResult oseo_intrinsic(OseoContext *context, OseoIntrinsic intrinsic) {
    if ((size_t)intrinsic >= OSEO_INTRINSIC_COUNT) {
        return failure(context, "OSEO2001", "Unknown realm intrinsic.");
    }
    OseoResult materialized = normal(oseo_undefined());
    if (intrinsic == OSEO_INTRINSIC_OBJECT_PROTOTYPE ||
        (intrinsic >= OSEO_INTRINSIC_OBJECT &&
         intrinsic <= OSEO_INTRINSIC_OBJECT_SET_PROTOTYPE_OF)) {
        materialized = intrinsic_graph_root(context);
        if (materialized.status == OSEO_STATUS_NORMAL) {
            materialized = oseo_internal_object_prototype(context);
        }
    } else if (
        intrinsic == OSEO_INTRINSIC_FUNCTION_PROTOTYPE ||
        (intrinsic >= OSEO_INTRINSIC_FUNCTION &&
         intrinsic <= OSEO_INTRINSIC_FUNCTION_HAS_INSTANCE)
    ) {
        materialized = intrinsic_graph_root(context);
        if (materialized.status == OSEO_STATUS_NORMAL) {
            materialized = function_prototype_intrinsic(context);
        }
    } else if (
        intrinsic == OSEO_INTRINSIC_ARRAY_PROTOTYPE ||
        intrinsic == OSEO_INTRINSIC_ARRAY_TO_STRING ||
        (intrinsic >= OSEO_INTRINSIC_ARRAY &&
         intrinsic <= OSEO_INTRINSIC_ARRAY_SPECIES_GETTER)
    ) {
        materialized = oseo_internal_array_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_NUMBER_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_NUMBER_PARSE_INT) {
        materialized = oseo_internal_number_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_BOOLEAN_PROTOTYPE ||
               (intrinsic >= OSEO_INTRINSIC_BOOLEAN &&
                intrinsic <= OSEO_INTRINSIC_BOOLEAN_VALUE_OF)) {
        materialized = oseo_internal_boolean_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_IS_FINITE ||
               intrinsic == OSEO_INTRINSIC_IS_NAN) {
        materialized = oseo_internal_global_numeric_intrinsic(
            context,
            intrinsic
        );
    } else if (intrinsic == OSEO_INTRINSIC_STRING_PROTOTYPE ||
               (intrinsic >= OSEO_INTRINSIC_STRING &&
                intrinsic <= OSEO_INTRINSIC_STRING_RAW)) {
        materialized = oseo_internal_string_intrinsic(context);
    } else if (
        intrinsic == OSEO_INTRINSIC_REGEXP_STRING_ITERATOR_PROTOTYPE ||
        intrinsic == OSEO_INTRINSIC_REGEXP_STRING_ITERATOR_NEXT
    ) {
        materialized = oseo_internal_regexp_string_iterator_prototype(context);
    } else if (intrinsic == OSEO_INTRINSIC_BIGINT_PROTOTYPE ||
               (intrinsic >= OSEO_INTRINSIC_BIGINT &&
                intrinsic <= OSEO_INTRINSIC_BIGINT_VALUE_OF)) {
        materialized = oseo_internal_bigint_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_PROMISE_PROTOTYPE ||
               (intrinsic >= OSEO_INTRINSIC_PROMISE &&
                intrinsic <= OSEO_INTRINSIC_PROMISE_SPECIES)) {
        materialized = oseo_internal_promise_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_MAP_ITERATOR_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_MAP_SPECIES) {
        materialized = oseo_internal_map_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_ARRAY_BUFFER_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_ARRAY_BUFFER_SPECIES) {
        materialized = oseo_internal_array_buffer_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_DATA_VIEW_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_DATA_VIEW_SET_BIG_UINT64) {
        materialized = oseo_internal_data_view_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_DATE_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_DATE) {
        materialized = oseo_internal_date_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_REGEXP_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_REGEXP_SPECIES) {
        materialized = oseo_internal_regexp_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_MATH) {
        materialized = oseo_internal_math_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_DECODE_URI &&
               intrinsic <= OSEO_INTRINSIC_ENCODE_URI_COMPONENT) {
        materialized = oseo_internal_uri_intrinsic(context, intrinsic);
    } else if (intrinsic == OSEO_INTRINSIC_ESCAPE ||
               intrinsic == OSEO_INTRINSIC_UNESCAPE) {
        materialized = oseo_internal_uri_intrinsic(context, intrinsic);
    } else if (intrinsic == OSEO_INTRINSIC_REFLECT) {
        materialized = oseo_internal_reflect_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_PROXY) {
        materialized = oseo_internal_proxy_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_PROCESS &&
               intrinsic <= OSEO_INTRINSIC_PROCESS_EXIT_CODE_SET) {
        materialized = oseo_internal_process_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_JSON ||
               intrinsic == OSEO_INTRINSIC_JSON_PARSE) {
        materialized = oseo_internal_json_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_SET_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_SET_SPECIES) {
        materialized = oseo_internal_set_intrinsic(context);
    } else if ((intrinsic >= OSEO_INTRINSIC_TYPED_ARRAY_PROTOTYPE &&
                intrinsic <= OSEO_INTRINSIC_BIGUINT64_ARRAY) ||
               intrinsic == OSEO_INTRINSIC_FLOAT16_ARRAY_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_FLOAT16_ARRAY) {
        materialized = oseo_internal_typed_array_intrinsic(context);
    } else if (
        intrinsic >= OSEO_INTRINSIC_SHARED_ARRAY_BUFFER_PROTOTYPE &&
        intrinsic <= OSEO_INTRINSIC_SHARED_ARRAY_BUFFER_SPECIES
    ) {
        materialized = oseo_internal_shared_array_buffer_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_ATOMICS) {
        materialized = oseo_internal_atomics_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_WEAK_MAP_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_FINALIZATION_REGISTRY_UNREGISTER) {
        materialized = oseo_internal_weak_collection_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_ITERATOR_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_ARRAY_ITERATOR_PROTOTYPE ||
               (intrinsic >= OSEO_INTRINSIC_ITERATOR &&
                intrinsic <= OSEO_INTRINSIC_ITERATOR_TAG_SETTER) ||
               (intrinsic >= OSEO_INTRINSIC_ITERATOR_MAP &&
                intrinsic <= OSEO_INTRINSIC_ITERATOR_FLAT_MAP) ||
               (intrinsic >= OSEO_INTRINSIC_ITERATOR_REDUCE &&
                intrinsic <= OSEO_INTRINSIC_ITERATOR_FIND)) {
        materialized = oseo_internal_array_iterator_prototype(context);
    } else if (intrinsic >= OSEO_INTRINSIC_ITERATOR_HELPER_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_ITERATOR_HELPER_RETURN) {
        materialized = oseo_internal_iterator_helper_prototype(context);
    } else if (intrinsic == OSEO_INTRINSIC_GENERATOR_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_GENERATOR_FUNCTION_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_GENERATOR_FUNCTION) {
        materialized = oseo_internal_generator_prototype(context);
    } else if (intrinsic == OSEO_INTRINSIC_ASYNC_FUNCTION_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_ASYNC_FUNCTION) {
        materialized = oseo_internal_async_function_intrinsic(context);
    } else if (
        intrinsic >= OSEO_INTRINSIC_ASYNC_ITERATOR_PROTOTYPE &&
        intrinsic <= OSEO_INTRINSIC_ASYNC_GENERATOR_FUNCTION
    ) {
        materialized = oseo_internal_async_generator_prototype(context);
    } else if (intrinsic == OSEO_INTRINSIC_SYMBOL_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_SYMBOL ||
               (intrinsic >= OSEO_INTRINSIC_SYMBOL_FOR &&
                intrinsic <= OSEO_INTRINSIC_SYMBOL_DESCRIPTION_GETTER)) {
        materialized = oseo_symbol_intrinsic(context);
    } else if (intrinsic >= OSEO_INTRINSIC_ERROR_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_AGGREGATE_ERROR_PROTOTYPE) {
        OseoErrorKind kind = (OseoErrorKind)(
            intrinsic - OSEO_INTRINSIC_ERROR_PROTOTYPE
        );
        materialized = oseo_internal_error_prototype(context, kind);
    } else if (intrinsic >= OSEO_INTRINSIC_ERROR &&
               intrinsic <= OSEO_INTRINSIC_AGGREGATE_ERROR) {
        OseoErrorKind kind =
            (OseoErrorKind)(intrinsic - OSEO_INTRINSIC_ERROR);
        materialized = oseo_error_intrinsic(context, kind);
    } else if (intrinsic == OSEO_INTRINSIC_SUPPRESSED_ERROR_PROTOTYPE) {
        materialized = oseo_internal_error_prototype(
            context,
            OSEO_ERROR_SUPPRESSED
        );
    } else if (intrinsic == OSEO_INTRINSIC_SUPPRESSED_ERROR) {
        materialized = oseo_error_intrinsic(context, OSEO_ERROR_SUPPRESSED);
    } else if (intrinsic >= OSEO_INTRINSIC_DISPOSABLE_STACK_PROTOTYPE &&
               intrinsic <= OSEO_INTRINSIC_ASYNC_DISPOSABLE_STACK) {
        materialized = oseo_internal_disposal_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_EVAL) {
        materialized = oseo_internal_eval_intrinsic(context);
    } else if (intrinsic == OSEO_INTRINSIC_THROW_TYPE_ERROR) {
        materialized = oseo_internal_throw_type_error_function(context);
    } else if (intrinsic == OSEO_INTRINSIC_ARRAY_PUSH) {
        materialized = oseo_internal_array_push_function(context);
    } else if (intrinsic >= OSEO_INTRINSIC_ARRAY_VALUES &&
               intrinsic <= OSEO_INTRINSIC_GENERATOR_THROW) {
        static const size_t codes[] = {
            OSEO_ARRAY_VALUES_CODE_ID,
            OSEO_ARRAY_ITERATOR_NEXT_CODE_ID,
            OSEO_ITERATOR_SELF_CODE_ID,
            OSEO_GENERATOR_NEXT_CODE_ID,
            OSEO_GENERATOR_RETURN_CODE_ID,
            OSEO_GENERATOR_THROW_CODE_ID,
        };
        size_t index = (size_t)(intrinsic - OSEO_INTRINSIC_ARRAY_VALUES);
        materialized = oseo_internal_iterator_method(context, codes[index]);
    } else if (intrinsic == OSEO_INTRINSIC_ARRAY_KEYS) {
        materialized = oseo_internal_iterator_method(
            context,
            OSEO_ARRAY_KEYS_CODE_ID
        );
    } else if (intrinsic == OSEO_INTRINSIC_ARRAY_ENTRIES) {
        materialized = oseo_internal_iterator_method(
            context,
            OSEO_ARRAY_ENTRIES_CODE_ID
        );
    } else if (intrinsic == OSEO_INTRINSIC_STRING_PROTOTYPE_ITERATOR) {
        materialized = oseo_internal_iterator_method(
            context,
            OSEO_STRING_PROTOTYPE_ITERATOR_CODE_ID
        );
    } else if (intrinsic == OSEO_INTRINSIC_STRING_ITERATOR_PROTOTYPE ||
               intrinsic == OSEO_INTRINSIC_STRING_ITERATOR_NEXT) {
        materialized = oseo_internal_string_iterator_prototype(context);
    } else if (intrinsic >= OSEO_INTRINSIC_PROMISE_THEN &&
               intrinsic <= OSEO_INTRINSIC_PROMISE_FINALLY) {
        static const char *const names[] = {"then", "catch", "finally"};
        size_t index = (size_t)(intrinsic - OSEO_INTRINSIC_PROMISE_THEN);
        materialized = oseo_internal_promise_method_function(
            context,
            names[index]
        );
    } else if (intrinsic >= OSEO_INTRINSIC_ASYNC_GENERATOR_NEXT &&
               intrinsic <= OSEO_INTRINSIC_ASYNC_ITERATOR_SELF) {
        static const size_t codes[] = {
            OSEO_ASYNC_GENERATOR_NEXT_CODE_ID,
            OSEO_ASYNC_GENERATOR_RETURN_CODE_ID,
            OSEO_ASYNC_GENERATOR_THROW_CODE_ID,
            OSEO_ASYNC_ITERATOR_SELF_CODE_ID,
        };
        size_t index =
            (size_t)(intrinsic - OSEO_INTRINSIC_ASYNC_GENERATOR_NEXT);
        materialized = oseo_internal_async_generator_method(
            context,
            codes[index]
        );
    } else {
        return failure(context, "OSEO2001", "Unknown realm intrinsic.");
    }
    if (materialized.status != OSEO_STATUS_NORMAL) return materialized;
    OseoValue value = context->realm->intrinsics[intrinsic];
    if (tag_of(value) == OSEO_TAG_UNDEFINED) {
        return failure(context, "OSEO2001", "Realm intrinsic is unavailable.");
    }
    return normal(value);
}

OseoResult oseo_internal_intrinsic(
    OseoContext *context,
    OseoIntrinsic intrinsic
) {
    return oseo_intrinsic(context, intrinsic);
}

OseoResult oseo_function_create(
    OseoContext *context,
    size_t code_id,
    OseoValue environment,
    const uint16_t *name_units,
    size_t name_length,
    size_t parameter_count,
    OseoFunctionKind function_kind,
    OseoValue lexical_this,
    OseoValue inferred_name,
    OseoFunctionNamePrefix name_prefix
) {
    bool bootstrapping_function_prototype =
        code_id == OSEO_FUNCTION_PROTOTYPE_CODE_ID &&
        tag_of(context->realm->intrinsics[OSEO_INTRINSIC_FUNCTION_PROTOTYPE]) ==
            OSEO_TAG_UNDEFINED;
    if (!bootstrapping_function_prototype && !is_environment(environment)) {
        return failure(context, "OSEO2001", "Invalid function environment.");
    }
    OseoRootFrame frame = {NULL, NULL, 0u};
    switch (function_kind) {
        case OSEO_FUNCTION_ORDINARY:
        case OSEO_FUNCTION_ARROW:
        case OSEO_FUNCTION_ASYNC:
        case OSEO_FUNCTION_ASYNC_ARROW:
        case OSEO_FUNCTION_INTERNAL:
        case OSEO_FUNCTION_METHOD:
        case OSEO_FUNCTION_GENERATOR:
        case OSEO_FUNCTION_ASYNC_GENERATOR:
        case OSEO_FUNCTION_CLASS:
        case OSEO_FUNCTION_BOUND:
            break;
        default:
            return failure(context, "OSEO2001", "Invalid function kind.");
    }
    OseoResult result = oseo_roots_allocate(context, &frame, 10u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[5] = inferred_name;
    if (bootstrapping_function_prototype) {
        frame.slots[8] =
            context->realm->intrinsics[OSEO_INTRINSIC_OBJECT_PROTOTYPE];
        frame.slots[9] = frame.slots[8];
    } else {
        result = oseo_internal_intrinsic(
            context,
            OSEO_INTRINSIC_OBJECT_PROTOTYPE
        );
        frame.slots[8] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            result = oseo_internal_intrinsic(
                context,
                OSEO_INTRINSIC_FUNCTION_PROTOTYPE
            );
            frame.slots[9] = result.value;
        }
        if (result.status != OSEO_STATUS_NORMAL) {
            oseo_roots_release(context, &frame);
            return result;
        }
    }
    frame.slots[7] = function_kind == OSEO_FUNCTION_ARROW ||
        function_kind == OSEO_FUNCTION_ASYNC_ARROW
        ? lexical_this
        : oseo_undefined();
    if (bootstrapping_function_prototype) {
        frame.slots[0] = oseo_undefined();
    } else {
        result = oseo_environment_clone(context, environment);
        frame.slots[0] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) {
            oseo_roots_release(context, &frame);
            return result;
        }
    }
    /* A generator function's `prototype` object inherits from
     * %GeneratorPrototype%, so its generators reach the materialized
     * `next` and `Symbol.iterator` through the specified lookup order,
     * and, unlike a constructor's prototype, it has no `constructor`
     * property. */
    if (function_kind == OSEO_FUNCTION_GENERATOR ||
        function_kind == OSEO_FUNCTION_ASYNC_GENERATOR) {
        result = function_kind == OSEO_FUNCTION_ASYNC_GENERATOR
            ? oseo_internal_async_generator_prototype(context)
            : oseo_internal_generator_prototype(context);
        frame.slots[8] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) {
            oseo_roots_release(context, &frame);
            return result;
        }
    }
    /* A generator, asynchronous generator, or asynchronous function
     * inherits from the function-prototype object of its own kind, which
     * is what makes its `constructor` reach %GeneratorFunction%,
     * %AsyncGeneratorFunction%, or %AsyncFunction% and its
     * `Symbol.toStringTag` report that kind. An asynchronous arrow
     * function is an asynchronous function for this purpose. Every other
     * function inherits from the realm's %Function.prototype%. */
    if (function_kind == OSEO_FUNCTION_GENERATOR ||
        function_kind == OSEO_FUNCTION_ASYNC_GENERATOR ||
        function_kind == OSEO_FUNCTION_ASYNC ||
        function_kind == OSEO_FUNCTION_ASYNC_ARROW) {
        result = function_kind == OSEO_FUNCTION_GENERATOR
            ? oseo_internal_generator_function_intrinsic(context)
            : function_kind == OSEO_FUNCTION_ASYNC_GENERATOR
                ? oseo_internal_async_generator_intrinsic(context)
                : oseo_internal_async_function_intrinsic(context);
        frame.slots[9] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) {
            oseo_roots_release(context, &frame);
            return result;
        }
    }
    if (bootstrapping_function_prototype) {
        result = normal(oseo_undefined());
    } else {
        result = oseo_object_create(context, frame.slots[8]);
    }
    frame.slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL &&
        !bootstrapping_function_prototype &&
        context->observe_specialization && context->allocations > 0u) {
        context->allocations -= 1u;
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_release(context, &frame);
        return result;
    }
    OseoFunction *function =
        oseo_internal_allocate_heap_bytes(context, sizeof(*function));
    if (function == NULL) {
        oseo_roots_release(context, &frame);
        return failure(context, "OSEO2001", "Function allocation failed.");
    }
    function->ordinary.prototype = frame.slots[9];
    function->ordinary.properties = NULL;
    function->ordinary.property_capacity = 0u;
    function->ordinary.property_count = 0u;
    oseo_internal_init_dense_index(&function->ordinary);
    function->ordinary.private_elements = NULL;
    function->ordinary.private_element_capacity = 0u;
    function->ordinary.private_element_count = 0u;
    function->ordinary.shape_id = context->next_shape_id;
    context->next_shape_id += 1u;
    function->ordinary.array_length = 0u;
    function->ordinary.dictionary = false;
    function->ordinary.length_writable = false;
    function->ordinary.extensible = true;
    function->ordinary.module_namespace = false;
    function->ordinary.immutable_prototype = false;
    function->ordinary.global_object = false;
    function->ordinary.error_data = false;
    function->ordinary.number_data = false;
    function->ordinary.number_value = oseo_undefined();
    function->ordinary.primitive_data = false;
    function->ordinary.primitive_value = oseo_undefined();
    function->ordinary.virtual_string_iterator = false;
    function->ordinary.virtual_string_iterator_configurable = false;
    function->ordinary.virtual_string_iterator_enumerable = false;
    function->ordinary.virtual_string_iterator_writable = false;
    function->ordinary.iterator_kind = OSEO_ITERATOR_NONE;
    function->ordinary.iterator_target = oseo_undefined();
    function->ordinary.iterator_index = 0u;
    function->ordinary.regexp_string_iterator = false;
    function->ordinary.regexp_iterator_regexp = oseo_undefined();
    function->ordinary.regexp_iterator_subject = oseo_undefined();
    function->ordinary.regexp_iterator_global = false;
    function->ordinary.regexp_iterator_unicode = false;
    function->ordinary.regexp_iterator_complete = false;
    function->ordinary.async_from_sync = false;
    function->ordinary.async_sync_iterator = oseo_undefined();
    function->ordinary.wrap_for_valid_iterator = false;
    function->ordinary.wrapped_iterator = oseo_undefined();
    function->ordinary.wrapped_next = oseo_undefined();
    function->ordinary.generator = NULL;
    function->ordinary.arguments_object = false;
    function->ordinary.mapped_arguments = false;
    function->environment = frame.slots[0];
    function->lexical_this = frame.slots[7];
    function->lexical_new_target = oseo_undefined();
    function->lexical_super = oseo_undefined();
    function->prototype_object = frame.slots[1];
    function->home_object = oseo_undefined();
    function->initial_name = oseo_undefined();
    function->source_text = oseo_undefined();
    function->realm = context->realm_record;
    function->bound_target = oseo_undefined();
    function->bound_this = oseo_undefined();
    function->bound_arguments = oseo_undefined();
    function->elements = NULL;
    function->element_count = 0u;
    function->element_capacity = 0u;
    function->code_id = code_id;
    function->function_kind = function_kind;
    /* ClassDefinitionEvaluation marks a constructor derived only when
     * the definition has a ClassHeritage, which oseo_class_heritage
     * records. */
    function->derived_constructor = false;
    /* A class's `prototype` is non-writable, non-enumerable, and
     * non-configurable, unlike an ordinary function's writable one. */
    function->prototype_writable = function_kind != OSEO_FUNCTION_CLASS;
    /* MakeConstructor runs after SetFunctionLength and SetFunctionName,
     * so `prototype` follows the two properties defined just below. */
    function->prototype_key_position = 2u;
    function->non_strict = false;
    function->legacy_live = 0u;
    function->legacy_arguments_position = 2u;
    result = oseo_internal_publish_heap(
        context,
        &function->ordinary.header,
        OSEO_HEAP_FUNCTION
    );
    frame.slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        static const uint16_t length_name[] = {
            'l', 'e', 'n', 'g', 't', 'h',
        };
        size_t counted = context->allocations;
        result = oseo_internal_allocate_string(
            context,
            length_name,
            sizeof(length_name) / sizeof(*length_name)
        );
        frame.slots[3] = result.value;
        context->allocations = counted;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoPropertyAttributes attributes = {true, false, false, false};
        result = oseo_object_define(
            context,
            frame.slots[2],
            frame.slots[3],
            oseo_number(parameter_count),
            attributes
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        static const uint16_t name_name[] = {'n', 'a', 'm', 'e'};
        size_t counted = context->allocations;
        result = oseo_internal_allocate_string(
            context,
            name_name,
            sizeof(name_name) / sizeof(*name_name)
        );
        frame.slots[4] = result.value;
        context->allocations = counted;
    }
    if (result.status == OSEO_STATUS_NORMAL &&
        tag_of(frame.slots[5]) == OSEO_TAG_UNDEFINED) {
        size_t counted = context->allocations;
        result =
            oseo_internal_allocate_string(context, name_units, name_length);
        frame.slots[5] = result.value;
        context->allocations = counted;
    }
    /* SetFunctionName wraps a symbol key's description in brackets,
     * producing "[description]", or an empty name for a
     * descriptionless symbol. */
    if (result.status == OSEO_STATUS_NORMAL && is_symbol(frame.slots[5])) {
        size_t counted = context->allocations;
        result = oseo_internal_symbol_name(context, frame.slots[5]);
        frame.slots[5] = result.value;
        context->allocations = counted;
    }
    if (result.status == OSEO_STATUS_NORMAL && !is_string(frame.slots[5])) {
        result = failure(context, "OSEO2001", "Invalid function name.");
    }
    if (result.status == OSEO_STATUS_NORMAL &&
        name_prefix != OSEO_FUNCTION_NAME_PREFIX_NONE) {
        size_t counted = context->allocations;
        result = accessor_function_name(
            context,
            frame.slots[5],
            name_prefix == OSEO_FUNCTION_NAME_PREFIX_SET
        );
        frame.slots[5] = result.value;
        context->allocations = counted;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoPropertyAttributes attributes = {true, false, false, false};
        result = oseo_object_define(
            context,
            frame.slots[2],
            frame.slots[4],
            frame.slots[5],
            attributes
        );
        if (result.status == OSEO_STATUS_NORMAL) {
            function_object(frame.slots[2])->initial_name = frame.slots[5];
        }
    }
    if (result.status == OSEO_STATUS_NORMAL &&
        !bootstrapping_function_prototype &&
        function_kind != OSEO_FUNCTION_GENERATOR &&
        function_kind != OSEO_FUNCTION_ASYNC_GENERATOR) {
        static const uint16_t constructor_name[] = {
            'c', 'o', 'n', 's', 't', 'r', 'u', 'c', 't', 'o', 'r',
        };
        size_t counted = context->allocations;
        result = oseo_internal_allocate_string(
            context,
            constructor_name,
            sizeof(constructor_name) / sizeof(*constructor_name)
        );
        frame.slots[6] = result.value;
        context->allocations = counted;
    }
    if (result.status == OSEO_STATUS_NORMAL &&
        !bootstrapping_function_prototype &&
        function_kind != OSEO_FUNCTION_GENERATOR &&
        function_kind != OSEO_FUNCTION_ASYNC_GENERATOR) {
        OseoPropertyAttributes attributes = {true, false, true, false};
        result = oseo_object_define(
            context,
            frame.slots[1],
            frame.slots[6],
            frame.slots[2],
            attributes
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result.value = frame.slots[2];
    }
    oseo_roots_release(context, &frame);
    return result;
}

OseoResult oseo_function_create_non_strict(
    OseoContext *context,
    size_t code_id,
    OseoValue environment,
    const uint16_t *name_units,
    size_t name_length,
    size_t parameter_count,
    OseoFunctionKind function_kind,
    OseoValue lexical_this,
    OseoValue inferred_name,
    OseoFunctionNamePrefix name_prefix
) {
    OseoResult result = oseo_function_create(
        context,
        code_id,
        environment,
        name_units,
        name_length,
        parameter_count,
        function_kind,
        lexical_this,
        inferred_name,
        name_prefix
    );
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoFunction *function = function_object(result.value);
        function->non_strict = true;
        if (function->function_kind == OSEO_FUNCTION_ORDINARY) {
            function->legacy_live =
                OSEO_LEGACY_ARGUMENTS_LIVE | OSEO_LEGACY_CALLER_LIVE;
            function->legacy_arguments_position =
                function->prototype_key_position;
        }
    }
    return result;
}

OseoResult oseo_internal_legacy_function_keys(OseoContext *context) {
    static const char *const names[2] = {"arguments", "caller"};
    for (size_t index = 0u; index < 2u; index += 1u) {
        if (tag_of(context->legacy_function_keys[index]) !=
            OSEO_TAG_UNDEFINED) {
            continue;
        }
        OseoResult key = oseo_internal_ascii_string(context, names[index]);
        if (key.status != OSEO_STATUS_NORMAL) return key;
        context->legacy_function_keys[index] = key.value;
    }
    return normal(oseo_undefined());
}

/* The most recent running activation of `function`, or NULL. */
static const OseoActivation *latest_activation(
    const OseoContext *context,
    OseoValue function
) {
    for (const OseoActivation *activation = context->activation;
         activation != NULL;
         activation = activation->previous) {
        if (activation->function == function) return activation;
    }
    return NULL;
}

/*
 * The legacy `caller` answer for one activation: the function that made
 * the call that started it, when that function is non-strict generated
 * code, and null otherwise. The record linked below the activation was
 * the running one when the call started, and stays linked as long as
 * the activation does.
 */
static OseoValue activation_caller(const OseoActivation *activation) {
    const OseoActivation *previous = activation->previous;
    if (previous == NULL) return oseo_null();
    OseoValue caller = tag_of(previous->function) == OSEO_TAG_UNDEFINED
        ? previous->caller
        : previous->function;
    if (is_function(caller) && function_object(caller)->non_strict) {
        return caller;
    }
    return oseo_null();
}

bool oseo_internal_legacy_descriptor(
    const OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue *value,
    OseoPropertyAttributes *attributes
) {
    uint8_t live = oseo_internal_legacy_live_key(object_value, key);
    if (live == 0u) return false;
    bool caller = live == OSEO_LEGACY_CALLER_LIVE;
    *attributes = (OseoPropertyAttributes){true, false, false, false};
    const OseoActivation *activation =
        latest_activation(context, object_value);
    if (activation == NULL) {
        *value = oseo_null();
    } else if (caller) {
        *value = activation_caller(activation);
    } else {
        *value = object_value;
    }
    return true;
}

bool oseo_internal_legacy_arguments_pending(
    OseoValue object_value,
    OseoValue key,
    OseoValue value
) {
    return value == object_value &&
        oseo_internal_legacy_live_key(object_value, key) ==
            OSEO_LEGACY_ARGUMENTS_LIVE;
}

OseoResult oseo_internal_legacy_value(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue value
) {
    if (!oseo_internal_legacy_arguments_pending(object_value, key, value)) {
        return normal(value);
    }
    const OseoActivation *activation =
        latest_activation(context, object_value);
    if (activation == NULL) return normal(oseo_null());
    /* A mapped-shape object with no mapped index: `callee` is the
     * ordinary data property V8 reports, and no element aliases a
     * parameter. The activation's arguments stay rooted by the frame
     * that made its call. */
    OseoResult result = oseo_mapped_arguments_create(
        context,
        oseo_undefined(),
        object_value,
        activation->argument_count,
        activation->arguments,
        NULL,
        NULL,
        0u
    );
    if (result.status != OSEO_STATUS_NORMAL) return result;
    ordinary_object(result.value)->mapped_arguments = false;
    if (function_object(object_value)->realm == context->realm_record) {
        return result;
    }
    /* V8 takes the prototype from the running realm but the
     * Symbol.iterator value from the function's own realm (ADR 0034). */
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult rooted = oseo_roots_allocate(context, &frame, 4u);
    if (rooted.status != OSEO_STATUS_NORMAL) return rooted;
    frame.slots[0] = result.value;
    frame.slots[3] = object_value;
    result = oseo_internal_well_known_symbol(context, OSEO_WELL_KNOWN_ITERATOR);
    frame.slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoRealmScope scope;
        oseo_internal_realm_enter(
            context,
            &scope,
            function_object(frame.slots[3])->realm
        );
        result = oseo_internal_iterator_method(
            context,
            OSEO_ARRAY_VALUES_CODE_ID
        );
        oseo_internal_realm_leave(context, &scope);
        frame.slots[2] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_define(
            context,
            frame.slots[0],
            frame.slots[1],
            frame.slots[2],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) result.value = frame.slots[0];
    oseo_roots_release(context, &frame);
    return result;
}

OseoResult oseo_function_set_source(
    OseoContext *context,
    OseoValue function_value,
    const uint16_t *source_units,
    size_t source_length
) {
    if (!is_function(function_value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Function source requires a callable value."
        );
    }
    OseoValue rooted = function_value;
    OseoRootFrame frame = {NULL, &rooted, 1u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_allocate_string(
        context,
        source_units,
        source_length
    );
    if (result.status == OSEO_STATUS_NORMAL) {
        function_object(rooted)->source_text = result.value;
        result = normal(rooted);
    }
    oseo_roots_pop(context, &frame);
    return result;
}

OseoResult oseo_function_environment(
    OseoContext *context,
    OseoValue function_value
) {
    if (!is_function(function_value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Called value is not a function."
        );
    }
    return normal(function_object(function_value)->environment);
}

OseoResult oseo_function_code_id(
    OseoContext *context,
    OseoValue function_value,
    size_t *code_id
) {
    if (!is_function(function_value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Called value is not a function."
        );
    }
    *code_id = function_object(function_value)->code_id;
    return normal(function_value);
}

OseoResult oseo_unknown_function(OseoContext *context, size_t code_id) {
    (void)code_id;
    return failure(context, "OSEO2001", "Function code identity is invalid.");
}

OseoResult oseo_function_prototype(
    OseoContext *context,
    OseoValue function_value
) {
    if (!function_is_constructible(function_value)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Constructed value is not a constructor."
        );
    }
    /* A Proxy owns [[Construct]] and allocates or returns its receiver
     * there. Returning no prototype makes legacy callers' eager receiver
     * irrelevant without reading a function record through the Proxy's
     * shorter heap layout. */
    while (is_function(function_value) &&
           function_object(function_value)->function_kind ==
               OSEO_FUNCTION_BOUND) {
        function_value = function_object(function_value)->bound_target;
    }
    if (is_proxy(function_value)) return normal(oseo_undefined());
    return normal(function_object(function_value)->prototype_object);
}

OseoResult oseo_internal_ordinary_has_instance(
    OseoContext *context,
    OseoValue target,
    OseoValue value
) {
    if (!is_callable(target)) return normal(oseo_boolean(false));
    if (is_function(target) &&
        function_object(target)->function_kind == OSEO_FUNCTION_BOUND) {
        return oseo_instanceof(
            context,
            value,
            function_object(target)->bound_target
        );
    }
    if (!is_object(value)) return normal(oseo_boolean(false));
    OseoValue slots[3] = {target, value, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 3u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_ascii_string(context, "prototype");
    slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_get(context, slots[0], slots[2]);
        slots[2] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL && !is_object(slots[2])) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "The instanceof prototype must be an object."
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoResult prototype = oseo_internal_get_prototype(
            context, slots[1]);
        OseoValue current = prototype.value;
        bool found = false;
        while (prototype.status == OSEO_STATUS_NORMAL && is_object(current)) {
            if (current == slots[2]) {
                found = true;
                break;
            }
            prototype = oseo_internal_get_prototype(context, current);
            current = prototype.value;
        }
        result = prototype.status == OSEO_STATUS_NORMAL
            ? normal(oseo_boolean(found))
            : prototype;
    }
    oseo_roots_pop(context, &frame);
    return result;
}

OseoResult oseo_constructor_receiver(
    OseoContext *context,
    OseoValue prototype
) {
    OseoResult fallback = normal(prototype);
    if (!is_object(prototype)) {
        fallback = oseo_internal_intrinsic(
            context,
            OSEO_INTRINSIC_OBJECT_PROTOTYPE
        );
    }
    if (fallback.status != OSEO_STATUS_NORMAL) return fallback;
    return oseo_object_create(context, fallback.value);
}

/*
 * Get(constructor, "prototype"), the observable half of
 * GetPrototypeFromConstructor. The caller decides the intrinsic default
 * for a non-object result, because every clause names its own and
 * several of those prototypes are built lazily.
 */
OseoResult oseo_internal_constructor_prototype(
    OseoContext *context,
    OseoValue constructor
) {
    OseoValue slots[2] = {constructor, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_ascii_string(context, "prototype");
    slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_get(context, slots[0], slots[1]);
    }
    oseo_roots_pop(context, &frame);
    return result;
}

/*
 * OrdinaryCreateFromConstructor on behalf of a caller that performs
 * `target.[[Construct]]`'s receiver allocation itself, which is what
 * both `super()` and `Reflect.construct` do.
 *
 * The [[Construct]] that will actually run belongs to the innermost
 * bound target, and a bound function's [[Construct]] replaces the new
 * target with its own target whenever the two are the same function, so
 * the effective new target is found by walking the same chain and
 * unwrapping only while it still names the new target.
 *
 * Which receiver that clause needs then follows from the constructor's
 * kind. A derived class constructor creates none: 10.2.2 skips
 * OrdinaryCreateFromConstructor for [[ConstructorKind]] derived and
 * leaves both the read and the allocation to the `super()` inside its
 * body, so this reports `undefined` and reads nothing. An ordinary or
 * base class constructor runs OrdinaryCreateFromConstructor before its
 * body, so reading `prototype` here is at the specified position and
 * the read is a real Get: a bound function has no own `prototype`, so a
 * program can define an accessor one on it and observe it. A built-in
 * constructor also creates its own, because its clause fixes the
 * position of its GetPrototypeFromConstructor relative to the argument
 * conversions that precede it, so this reports `undefined` and reads
 * nothing there as well.
 */
OseoResult oseo_internal_construct_receiver(
    OseoContext *context,
    OseoValue target,
    OseoValue new_target
) {
    if (is_proxy(target)) return normal(oseo_undefined());
    OseoValue effective = new_target;
    OseoValue constructor = target;
    while (is_function(constructor) &&
           function_object(constructor)->function_kind ==
               OSEO_FUNCTION_BOUND) {
        if (constructor == effective) {
            effective = function_object(constructor)->bound_target;
        }
        constructor = function_object(constructor)->bound_target;
    }
    if (is_proxy(constructor)) return normal(oseo_undefined());
    if (is_function(constructor) &&
        function_object(constructor)->derived_constructor) {
        return normal(oseo_undefined());
    }
    size_t code_id = 0u;
    OseoResult identified = oseo_function_code_id(
        context,
        constructor,
        &code_id
    );
    if (identified.status != OSEO_STATUS_NORMAL) return identified;
    if (oseo_internal_builtin_code_id(code_id)) {
        return normal(oseo_undefined());
    }
    OseoValue slots[2] = {effective, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_constructor_prototype(
        context,
        slots[0]
    );
    /* A `prototype` accessor can return a fresh object, so the read
     * lands in a rooted slot before the receiver allocation. */
    slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL && !is_object(slots[1])) {
        result = oseo_internal_constructor_realm_default(
            context,
            slots[0],
            OSEO_INTRINSIC_OBJECT_PROTOTYPE
        );
        slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_constructor_receiver(context, slots[1]);
    }
    oseo_roots_pop(context, &frame);
    return result;
}

/*
 * SuperCall's receiver allocation. `parent` is the super constructor
 * SuperCall step 3 read and step 5 checked; the receiver comes from the
 * running constructor's new target, and stays undefined when the super
 * constructor is itself derived and creates its own.
 */
OseoResult oseo_super_constructor_receiver(
    OseoContext *context,
    OseoValue parent,
    OseoValue new_target
) {
    return oseo_internal_construct_receiver(context, parent, new_target);
}

OseoResult oseo_constructor_result(
    OseoContext *context,
    OseoValue returned,
    OseoValue receiver
) {
    (void)context;
    return normal(
        is_object(returned) || is_promise(returned) ? returned : receiver
    );
}

/*
 * Replaces one freshly created object's [[Prototype]]. Both objects a
 * class definition links are allocated by that definition, so no earlier
 * shape assumption or intrinsic lookup can depend on the old chain; this
 * therefore keeps the object out of dictionary mode, unlike the
 * `Object.setPrototypeOf` path that must assume arbitrary history.
 */
static void relink_prototype(
    OseoContext *context,
    OseoValue object_value,
    OseoValue prototype
) {
    OseoOrdinaryObject *object = ordinary_object(object_value);
    object->prototype = prototype;
    object->shape_id = context->next_shape_id;
    context->next_shape_id += 1u;
}

OseoResult oseo_class_heritage(
    OseoContext *context,
    OseoValue constructor,
    OseoValue heritage
) {
    if (!is_function(constructor)) {
        return failure(context, "OSEO2001", "Class heritage needs a class.");
    }
    /* A ClassHeritage, `extends null` included, makes the constructor
     * derived: its [[Construct]] leaves the receiver to `super()`. */
    function_object(constructor)->derived_constructor = true;
    if (tag_of(heritage) == OSEO_TAG_NULL) {
        OseoValue class_prototype =
            function_object(constructor)->prototype_object;
        if (is_object(class_prototype)) {
            relink_prototype(context, class_prototype, oseo_null());
        }
        return normal(constructor);
    }
    if (!function_is_constructible(heritage)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Class extends value is not a constructor or null."
        );
    }
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 3u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = constructor;
    frame.slots[1] = heritage;
    static const uint16_t prototype_name[] = {
        'p', 'r', 'o', 't', 'o', 't', 'y', 'p', 'e',
    };
    result = oseo_internal_allocate_string(
        context,
        prototype_name,
        sizeof(prototype_name) / sizeof(*prototype_name)
    );
    frame.slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_get(context, frame.slots[1], frame.slots[2]);
    }
    OseoValue parent_prototype = result.value;
    if (result.status == OSEO_STATUS_NORMAL &&
        !is_object(parent_prototype) &&
        tag_of(parent_prototype) != OSEO_TAG_NULL) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Class extends value has a non-object prototype."
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoValue class_prototype =
            function_object(frame.slots[0])->prototype_object;
        if (is_object(class_prototype)) {
            relink_prototype(context, class_prototype, parent_prototype);
        }
        relink_prototype(context, frame.slots[0], frame.slots[1]);
        result = normal(frame.slots[0]);
    }
    oseo_roots_release(context, &frame);
    return result;
}

/*
 * Reserves room for one more entry in a class constructor's element
 * list. The list belongs to the constructor rather than to the heap
 * object graph, so it grows with the same explicit reallocation the
 * property table uses, and the caller reacquires the function pointer.
 */
static OseoResult reserve_class_element(
    OseoContext *context,
    OseoValue constructor
) {
    OseoFunction *function = function_object(constructor);
    if (function->element_count != function->element_capacity) {
        return normal(constructor);
    }
    size_t capacity = function->element_capacity == 0u
        ? 4u
        : function->element_capacity * 2u;
    if (capacity < function->element_capacity ||
        capacity > SIZE_MAX / sizeof(OseoClassElement)) {
        return failure(
            context,
            "OSEO2001",
            "Class element storage is too large."
        );
    }
    if (context->collect_every_safepoint) oseo_collect(context);
    context->allocation_attempts += 1u;
    OseoClassElement *elements =
        context->fail_allocation_at != 0u &&
        context->allocation_attempts == context->fail_allocation_at
            ? NULL
            : malloc(capacity * sizeof(*elements));
    if (elements == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Class element allocation failed."
        );
    }
    function = function_object(constructor);
    if (function->element_count > 0u) {
        memcpy(
            elements,
            function->elements,
            function->element_count * sizeof(*elements)
        );
    }
    free(function->elements);
    function->elements = elements;
    function->element_capacity = capacity;
    return normal(constructor);
}

/* Appends one already-complete record to a constructor's element list. */
static OseoResult append_class_element(
    OseoContext *context,
    OseoValue constructor,
    OseoClassElement element
) {
    if (!is_function(constructor)) {
        return failure(context, "OSEO2001", "Class elements need a class.");
    }
    OseoResult result = reserve_class_element(context, constructor);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OseoFunction *function = function_object(constructor);
    function->elements[function->element_count] = element;
    function->element_count += 1u;
    return normal(constructor);
}

OseoResult oseo_class_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue key,
    OseoValue initializer
) {
    OseoClassElement element = {
        key,
        initializer,
        oseo_undefined(),
        oseo_undefined(),
        OSEO_CLASS_ELEMENT_FIELD,
    };
    return append_class_element(context, constructor, element);
}

OseoResult oseo_class_private_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue initializer
) {
    if (!is_private_name(name)) {
        return failure(
            context,
            "OSEO2001",
            "A private field needs a private name."
        );
    }
    OseoClassElement element = {
        name,
        initializer,
        oseo_undefined(),
        oseo_undefined(),
        OSEO_CLASS_ELEMENT_PRIVATE_FIELD,
    };
    return append_class_element(context, constructor, element);
}

OseoResult oseo_class_private_method_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue value,
    OseoPrivateMethodKind kind
) {
    if (!is_function(constructor)) {
        return failure(context, "OSEO2001", "Class elements need a class.");
    }
    if (!is_private_name(name)) {
        return failure(
            context,
            "OSEO2001",
            "A private method needs a private name."
        );
    }
    if (kind == OSEO_PRIVATE_METHOD) {
        OseoClassElement element = {
            name,
            value,
            oseo_undefined(),
            oseo_undefined(),
            OSEO_CLASS_ELEMENT_PRIVATE_METHOD,
        };
        return append_class_element(context, constructor, element);
    }
    /* A getter and a setter under one private name describe one
     * accessor element, so the second half fills the record the first
     * appended instead of adding a second entry the instance would
     * reject as a duplicate. */
    OseoFunction *function = function_object(constructor);
    for (size_t index = 0u; index < function->element_count; index += 1u) {
        OseoClassElement *element = &function->elements[index];
        if (element->kind != OSEO_CLASS_ELEMENT_PRIVATE_ACCESSOR) continue;
        if (element->key != name) continue;
        if (kind == OSEO_PRIVATE_GETTER) {
            element->getter = value;
        } else {
            element->setter = value;
        }
        return normal(constructor);
    }
    OseoClassElement element = {
        name,
        oseo_undefined(),
        kind == OSEO_PRIVATE_GETTER ? value : oseo_undefined(),
        kind == OSEO_PRIVATE_SETTER ? value : oseo_undefined(),
        OSEO_CLASS_ELEMENT_PRIVATE_ACCESSOR,
    };
    return append_class_element(context, constructor, element);
}

/*
 * Reserves room for one more entry in an object's [[PrivateElements]].
 * The list is per-instance and grows only while a constructor installs
 * the elements its class declared.
 */
static OseoResult reserve_private_element(
    OseoContext *context,
    OseoValue object
) {
    OseoOrdinaryObject *target = ordinary_object(object);
    if (target->private_element_count != target->private_element_capacity) {
        return normal(object);
    }
    size_t capacity = target->private_element_capacity == 0u
        ? 4u
        : target->private_element_capacity * 2u;
    if (capacity < target->private_element_capacity ||
        capacity > SIZE_MAX / sizeof(OseoPrivateElement)) {
        return failure(
            context,
            "OSEO2001",
            "Private element storage is too large."
        );
    }
    if (context->collect_every_safepoint) oseo_collect(context);
    context->allocation_attempts += 1u;
    OseoPrivateElement *elements =
        context->fail_allocation_at != 0u &&
        context->allocation_attempts == context->fail_allocation_at
            ? NULL
            : malloc(capacity * sizeof(*elements));
    if (elements == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Private element allocation failed."
        );
    }
    target = ordinary_object(object);
    if (target->private_element_count > 0u) {
        memcpy(
            elements,
            target->private_elements,
            target->private_element_count * sizeof(*elements)
        );
    }
    free(target->private_elements);
    target->private_elements = elements;
    target->private_element_capacity = capacity;
    return normal(object);
}

/* PrivateElementFind: the entry `object` carries under `name`. */
static OseoPrivateElement *find_private_element(
    OseoValue object,
    OseoValue name
) {
    if (!is_object(object)) return NULL;
    OseoOrdinaryObject *target = ordinary_object(object);
    for (size_t index = 0u;
         index < target->private_element_count;
         index += 1u) {
        if (target->private_elements[index].key == name) {
            return &target->private_elements[index];
        }
    }
    return NULL;
}

/* Appends one private element, which PrivateElementFind must not find. */
static OseoResult add_private_element(
    OseoContext *context,
    OseoValue object,
    OseoPrivateElement element
) {
    if (!is_object(object)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "A private element needs an object."
        );
    }
    if (find_private_element(object, element.key) != NULL) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "This object already carries that private member."
        );
    }
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 5u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = object;
    frame.slots[1] = element.key;
    frame.slots[2] = element.value;
    frame.slots[3] = element.getter;
    frame.slots[4] = element.setter;
    result = reserve_private_element(context, frame.slots[0]);
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoOrdinaryObject *target = ordinary_object(frame.slots[0]);
        OseoPrivateElement stored = {
            frame.slots[1],
            frame.slots[2],
            frame.slots[3],
            frame.slots[4],
            element.kind,
        };
        target->private_elements[target->private_element_count] = stored;
        target->private_element_count += 1u;
        result = normal(frame.slots[0]);
    }
    oseo_roots_release(context, &frame);
    return result;
}

OseoResult oseo_class_static_private_method_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue value,
    OseoPrivateMethodKind kind
) {
    if (!is_function(constructor)) {
        return failure(context, "OSEO2001", "Class elements need a class.");
    }
    if (!is_private_name(name)) {
        return failure(
            context,
            "OSEO2001",
            "A static private method needs a private name."
        );
    }
    if (kind == OSEO_PRIVATE_METHOD) {
        OseoPrivateElement added = {
            name,
            value,
            oseo_undefined(),
            oseo_undefined(),
            OSEO_PRIVATE_ELEMENT_METHOD,
        };
        return add_private_element(context, constructor, added);
    }
    if (kind != OSEO_PRIVATE_GETTER && kind != OSEO_PRIVATE_SETTER) {
        return failure(
            context,
            "OSEO2001",
            "A static private accessor needs a valid half."
        );
    }
    OseoPrivateElement *existing = find_private_element(constructor, name);
    if (existing != NULL) {
        if (existing->kind != OSEO_PRIVATE_ELEMENT_ACCESSOR) {
            return failure(
                context,
                "OSEO2001",
                "A static private accessor conflicts with another element."
            );
        }
        OseoValue *slot =
            kind == OSEO_PRIVATE_GETTER ? &existing->getter : &existing->setter;
        if (tag_of(*slot) != OSEO_TAG_UNDEFINED) {
            return failure(
                context,
                "OSEO2001",
                "A static private accessor half is already defined."
            );
        }
        *slot = value;
        return normal(constructor);
    }
    OseoPrivateElement added = {
        name,
        oseo_undefined(),
        kind == OSEO_PRIVATE_GETTER ? value : oseo_undefined(),
        kind == OSEO_PRIVATE_SETTER ? value : oseo_undefined(),
        OSEO_PRIVATE_ELEMENT_ACCESSOR,
    };
    return add_private_element(context, constructor, added);
}

OseoResult oseo_private_name_create(OseoContext *context) {
    OseoPrivateName *name =
        oseo_internal_allocate_heap_bytes(context, sizeof(*name));
    if (name == NULL) {
        return failure(context, "OSEO2001", "Private name allocation failed.");
    }
    return oseo_internal_publish_heap(
        context,
        &name->header,
        OSEO_HEAP_PRIVATE_NAME
    );
}

OseoResult oseo_private_name_bind(
    OseoContext *context,
    OseoValue environment,
    size_t binding_id
) {
    OseoValue slots[] = {environment, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_cell_create(context, oseo_uninitialized());
    if (result.status == OSEO_STATUS_NORMAL) {
        slots[1] = result.value;
        result = oseo_environment_set(
            context, slots[0], binding_id, slots[1]
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_private_name_create(context);
        if (result.status == OSEO_STATUS_NORMAL) {
            /* Cell initialization cannot allocate or invoke user code. */
            result = oseo_cell_initialize(context, slots[1], result.value);
        }
    }
    oseo_roots_pop(context, &frame);
    return result;
}

OseoResult oseo_private_get(
    OseoContext *context,
    OseoValue object,
    OseoValue name
) {
    if (!is_private_name(name)) {
        return failure(
            context,
            "OSEO2001",
            "A private reference needs a private name."
        );
    }
    /* GetValue converts the base with ToObject first, and no primitive
     * wrapper carries a private element, so every non-object base ends
     * in the same TypeError this reports directly. */
    OseoPrivateElement *element = find_private_element(object, name);
    if (element == NULL) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "This object does not carry that private member."
        );
    }
    if (element->kind != OSEO_PRIVATE_ELEMENT_ACCESSOR) {
        return normal(element->value);
    }
    OseoValue getter = element->getter;
    if (tag_of(getter) == OSEO_TAG_UNDEFINED) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "This private accessor declares no getter."
        );
    }
    return oseo_call_function(
        context,
        getter,
        object,
        0u,
        NULL,
        oseo_undefined()
    );
}

OseoResult oseo_private_in(
    OseoContext *context,
    OseoValue object,
    OseoValue name
) {
    if (!is_private_name(name)) {
        return failure(
            context,
            "OSEO2001",
            "A private brand check needs a private name."
        );
    }
    if (!is_object(object)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "A private brand check needs an object."
        );
    }
    return normal(oseo_boolean(find_private_element(object, name) != NULL));
}

OseoResult oseo_private_set(
    OseoContext *context,
    OseoValue object,
    OseoValue name,
    OseoValue value
) {
    if (!is_private_name(name)) {
        return failure(
            context,
            "OSEO2001",
            "A private reference needs a private name."
        );
    }
    OseoPrivateElement *element = find_private_element(object, name);
    if (element == NULL) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "This object does not carry that private member."
        );
    }
    if (element->kind == OSEO_PRIVATE_ELEMENT_FIELD) {
        element->value = value;
        return normal(value);
    }
    if (element->kind == OSEO_PRIVATE_ELEMENT_METHOD) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "A private method cannot be assigned."
        );
    }
    OseoValue setter = element->setter;
    if (tag_of(setter) == OSEO_TAG_UNDEFINED) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "This private accessor declares no setter."
        );
    }
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 1u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = value;
    result = oseo_call_function(
        context,
        setter,
        object,
        1u,
        &frame.slots[0],
        oseo_undefined()
    );
    if (result.status == OSEO_STATUS_NORMAL) result = normal(frame.slots[0]);
    oseo_roots_release(context, &frame);
    return result;
}

OseoResult oseo_initialize_instance_elements(
    OseoContext *context,
    OseoValue constructor,
    OseoValue instance
) {
    if (!is_function(constructor)) {
        return failure(
            context,
            "OSEO2001",
            "Instance elements need a class constructor."
        );
    }
    if (function_object(constructor)->element_count == 0u) {
        return normal(instance);
    }
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 6u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = constructor;
    frame.slots[1] = instance;
    /* Every private method and accessor is installed before any field
     * initializer runs, so an initializer can already call `this.#m()`
     * even when the method is declared after it. */
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL &&
             index < function_object(frame.slots[0])->element_count;
         index += 1u) {
        /* The list is complete before any instance exists, so re-reading
         * it only guards against a reallocation this loop cannot cause. */
        OseoClassElement element =
            function_object(frame.slots[0])->elements[index];
        if (element.kind != OSEO_CLASS_ELEMENT_PRIVATE_METHOD &&
            element.kind != OSEO_CLASS_ELEMENT_PRIVATE_ACCESSOR) {
            continue;
        }
        frame.slots[2] = element.key;
        frame.slots[3] = element.value;
        frame.slots[4] = element.getter;
        frame.slots[5] = element.setter;
        OseoPrivateElement installed = {
            frame.slots[2],
            frame.slots[3],
            frame.slots[4],
            frame.slots[5],
            element.kind == OSEO_CLASS_ELEMENT_PRIVATE_METHOD
                ? OSEO_PRIVATE_ELEMENT_METHOD
                : OSEO_PRIVATE_ELEMENT_ACCESSOR,
        };
        result = add_private_element(context, frame.slots[1], installed);
    }
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL &&
             index < function_object(frame.slots[0])->element_count;
         index += 1u) {
        OseoClassElement element =
            function_object(frame.slots[0])->elements[index];
        if (element.kind != OSEO_CLASS_ELEMENT_FIELD &&
            element.kind != OSEO_CLASS_ELEMENT_PRIVATE_FIELD) {
            continue;
        }
        frame.slots[2] = element.key;
        frame.slots[3] = element.value;
        frame.slots[4] = oseo_undefined();
        if (tag_of(frame.slots[3]) != OSEO_TAG_UNDEFINED) {
            result = oseo_call_function(
                context,
                frame.slots[3],
                frame.slots[1],
                0u,
                NULL,
                oseo_undefined()
            );
            frame.slots[4] = result.value;
            if (result.status != OSEO_STATUS_NORMAL) break;
        }
        if (element.kind == OSEO_CLASS_ELEMENT_PRIVATE_FIELD) {
            OseoPrivateElement added = {
                frame.slots[2],
                frame.slots[4],
                oseo_undefined(),
                oseo_undefined(),
                OSEO_PRIVATE_ELEMENT_FIELD,
            };
            result = add_private_element(context, frame.slots[1], added);
            continue;
        }
        OseoPropertyAttributes attributes = {true, true, true, false};
        result = oseo_object_define(
            context,
            frame.slots[1],
            frame.slots[2],
            frame.slots[4],
            attributes
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) result = normal(frame.slots[1]);
    oseo_roots_release(context, &frame);
    return result;
}

/*
 * DefineField against a class constructor, which is what a `static`
 * field definition performs once the class is otherwise complete. The
 * initializer runs with the constructor as its receiver, so `this`
 * inside it is the class, and its result is installed as a property or
 * as a private element the constructor carries.
 */
static OseoResult define_static_field(
    OseoContext *context,
    OseoValue constructor,
    OseoValue key,
    OseoValue initializer,
    bool private_element
) {
    if (!is_function(constructor)) {
        return failure(context, "OSEO2001", "Class elements need a class.");
    }
    if (private_element != is_private_name(key)) {
        return failure(
            context,
            "OSEO2001",
            "A static field key does not match its placement."
        );
    }
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 4u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = constructor;
    frame.slots[1] = key;
    frame.slots[2] = initializer;
    frame.slots[3] = oseo_undefined();
    if (tag_of(frame.slots[2]) != OSEO_TAG_UNDEFINED) {
        result = oseo_call_function(
            context,
            frame.slots[2],
            frame.slots[0],
            0u,
            NULL,
            oseo_undefined()
        );
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        if (private_element) {
            OseoPrivateElement added = {
                frame.slots[1],
                frame.slots[3],
                oseo_undefined(),
                oseo_undefined(),
                OSEO_PRIVATE_ELEMENT_FIELD,
            };
            result = add_private_element(context, frame.slots[0], added);
        } else {
            OseoPropertyAttributes attributes = {true, true, true, false};
            result = oseo_object_define(
                context,
                frame.slots[0],
                frame.slots[1],
                frame.slots[3],
                attributes
            );
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) result = normal(frame.slots[0]);
    oseo_roots_release(context, &frame);
    return result;
}

OseoResult oseo_class_static_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue key,
    OseoValue initializer
) {
    return define_static_field(context, constructor, key, initializer, false);
}

OseoResult oseo_class_static_private_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue initializer
) {
    return define_static_field(context, constructor, name, initializer, true);
}

void oseo_bind_home_object(OseoValue function, OseoValue home) {
    if (!is_function(function)) return;
    function_object(function)->home_object = home;
}

void oseo_bind_arrow_context(
    OseoValue function,
    OseoValue enclosing,
    OseoValue new_target
) {
    if (!function_has_lexical_this(function)) return;
    OseoFunction *arrow = function_object(function);
    arrow->lexical_new_target = new_target;
    if (!is_function(enclosing)) return;
    OseoFunction *outer = function_object(enclosing);
    arrow->home_object = outer->home_object;
    arrow->lexical_super = function_has_lexical_this(enclosing)
        ? outer->lexical_super
        : enclosing;
}

OseoValue oseo_super_base(OseoValue callee) {
    if (!is_function(callee)) return oseo_undefined();
    OseoValue home = function_object(callee)->home_object;
    if (!is_object(home)) return oseo_undefined();
    return ordinary_object(home)->prototype;
}

OseoResult oseo_super_property_delete(OseoContext *context) {
    return oseo_internal_throw_error(
        context,
        OSEO_ERROR_REFERENCE,
        "Cannot delete a super property reference."
    );
}

OseoResult oseo_super_constructor(OseoContext *context, OseoValue callee) {
    (void)context;
    OseoValue context_function = callee;
    if (function_has_lexical_this(callee)) {
        context_function = function_object(callee)->lexical_super;
    }
    OseoValue parent = is_function(context_function)
        ? function_object(context_function)->ordinary.prototype
        : oseo_undefined();
    return normal(parent);
}

OseoResult oseo_super_constructor_check(
    OseoContext *context,
    OseoValue parent
) {
    if (!function_is_constructible(parent)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Super constructor is not a constructor."
        );
    }
    return normal(parent);
}

OseoResult oseo_bind_this(
    OseoContext *context,
    OseoValue cell,
    OseoValue value
) {
    if (!is_cell(cell)) {
        return failure(context, "OSEO2001", "Value is not a binding cell.");
    }
    if (tag_of(cell_object(cell)->value) != OSEO_TAG_UNINITIALIZED) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_REFERENCE,
            "Super constructor was already called in this constructor."
        );
    }
    cell_object(cell)->value = value;
    return normal(value);
}

static OseoResult derived_result_in_realm(
    OseoContext *context,
    OseoValue returned,
    OseoValue cell,
    OseoValue realm
) {
    if (is_object(returned) || is_promise(returned)) return normal(returned);
    /* Construct resumes the caller before interpreting the body's normal
     * completion. Body throws and this reads still use the callee realm. */
    OseoRealmScope scope;
    oseo_internal_realm_enter(context, &scope, realm);
    OseoResult result;
    if (tag_of(returned) != OSEO_TAG_UNDEFINED) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Derived constructor returned a non-object value."
        );
    } else {
        result = oseo_cell_get(context, cell);
    }
    oseo_internal_realm_leave(context, &scope);
    return result;
}

OseoResult oseo_derived_constructor_result(
    OseoContext *context,
    OseoValue returned,
    OseoValue cell
) {
    OseoValue realm = context->constructor_scope == NULL
        ? context->realm_record
        : context->constructor_scope->realm_record;
    return derived_result_in_realm(context, returned, cell, realm);
}

static OseoResult call_bound_function(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 5u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = callee;
    frame.slots[1] = receiver;
    frame.slots[2] = new_target;
    frame.slots[3] = function_object(frame.slots[0])->bound_target;
    frame.slots[4] = function_object(frame.slots[0])->bound_this;
    OseoValue combined = oseo_undefined();
    OseoRootFrame combined_frame = {NULL, &combined, 1u};
    oseo_roots_push(context, &combined_frame);
    result = oseo_argument_list_create(context);
    combined = result.value;
    size_t bound_count = 0u;
    const OseoValue *bound_values = NULL;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_argument_list_view(
            context,
            function_object(frame.slots[0])->bound_arguments,
            &bound_count,
            &bound_values
        );
    }
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < bound_count;
         index += 1u) {
        result = oseo_argument_list_append(
            context,
            combined,
            bound_values[index]
        );
    }
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < argument_count;
         index += 1u) {
        result = oseo_argument_list_append(
            context,
            combined,
            arguments[index]
        );
    }
    size_t combined_count = 0u;
    const OseoValue *combined_values = NULL;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_argument_list_view(
            context,
            combined,
            &combined_count,
            &combined_values
        );
    }
    bool constructing = tag_of(frame.slots[2]) != OSEO_TAG_UNDEFINED;
    if (result.status == OSEO_STATUS_NORMAL && !constructing) {
        /* A bound function's [[Call]] creates no execution context and
         * returns the target's result unchanged, so it forwards through
         * the trampoline instead of nesting one more native call. */
        result = oseo_internal_tail_call(
            context,
            frame.slots[3],
            frame.slots[4],
            combined_count,
            combined_values
        );
    } else if (result.status == OSEO_STATUS_NORMAL) {
        OseoValue forwarded_target = frame.slots[2] == frame.slots[0]
            ? frame.slots[3]
            : frame.slots[2];
        result = oseo_call_function(
            context,
            frame.slots[3],
            frame.slots[1],
            combined_count,
            combined_values,
            forwarded_target
        );
    }
    oseo_roots_pop(context, &combined_frame);
    oseo_roots_release(context, &frame);
    return result;
}

/*
 * Function.prototype.call, Function.prototype.apply, Reflect.apply, and
 * Reflect.construct: the built-ins whose call counts as made by the code
 * that called them.
 */
static bool forwarding_builtin(size_t code_id) {
    return code_id == OSEO_FUNCTION_CALL_CODE_ID ||
        code_id == OSEO_FUNCTION_APPLY_CODE_ID ||
        code_id == OSEO_REFLECT_APPLY_CODE_ID ||
        code_id == OSEO_REFLECT_CONSTRUCT_CODE_ID;
}

/*
 * The part of [[Call]] and [[Construct]] that runs once the callee's
 * realm, if it has one, is the running realm.
 */
static OseoResult call_in_running_realm(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    /* A class constructor has [[IsClassConstructor]] true, so [[Call]]
     * always throws; only [[Construct]], which supplies a new target,
     * reaches its body. */
    if (is_function(callee) &&
        function_object(callee)->function_kind == OSEO_FUNCTION_CLASS &&
        tag_of(new_target) == OSEO_TAG_UNDEFINED) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "Class constructor cannot be invoked without 'new'."
        );
    }
    if (function_has_lexical_this(callee)) {
        OseoFunction *function = function_object(callee);
        receiver = function->lexical_this;
        new_target = function->lexical_new_target;
    }
    if (is_function(callee) &&
        function_object(callee)->function_kind == OSEO_FUNCTION_BOUND) {
        OseoResult entered = oseo_call_enter(context);
        if (entered.status != OSEO_STATUS_NORMAL) return entered;
        OseoResult result = call_bound_function(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            new_target
        );
        oseo_call_leave(context);
        return result;
    }
    size_t code_id = 0u;
    OseoResult result = oseo_function_code_id(context, callee, &code_id);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_call_enter(context);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OseoBuiltinDispatcher dispatch = builtin_dispatcher(code_id);
    /* The four forwarding built-ins record no activation, so the call
     * they make counts as made by their own caller (ADR 0034). Every
     * other built-in does, and reports null to the functions it calls. */
    bool tracked = dispatch == NULL || !forwarding_builtin(code_id);
    OseoActivation activation;
    if (tracked) {
        oseo_internal_activation_push(
            context,
            &activation,
            callee,
            argument_count,
            arguments
        );
    }
    if (dispatch != NULL) {
        result = dispatch(
            context,
            code_id,
            callee,
            receiver,
            argument_count,
            arguments,
            new_target
        );
    } else if (context->function_dispatcher == NULL) {
        result = failure(
            context,
            "OSEO2001",
            "No generated function dispatcher is installed."
        );
    } else {
        result = context->function_dispatcher(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            new_target
        );
        OseoFunctionKind kind = function_object(callee)->function_kind;
        bool async_function = kind == OSEO_FUNCTION_ASYNC ||
            kind == OSEO_FUNCTION_ASYNC_ARROW;
        if (async_function && result.status == OSEO_STATUS_NORMAL) {
            result = oseo_async_function_start(context, result.value);
        } else if (async_function &&
                   result.status == OSEO_STATUS_THROW &&
                   !context->has_diagnostic) {
            OseoValue reason = result.value;
            oseo_context_clear_language_error(context);
            result = oseo_async_function_reject(context, reason);
        } else if ((kind == OSEO_FUNCTION_GENERATOR ||
                    kind == OSEO_FUNCTION_ASYNC_GENERATOR) &&
                   result.status == OSEO_STATUS_NORMAL) {
            /* EvaluateBody reads the function's `prototype` after
             * FunctionDeclarationInstantiation, which the prologue has
             * just finished. */
            result = oseo_internal_generator_created(
                context,
                callee,
                result.value
            );
        }
    }
    if (tracked) oseo_internal_activation_pop(context, &activation);
    oseo_call_leave(context);
    return result;
}

/*
 * One [[Call]] or [[Construct]] step. Its result may carry
 * OSEO_STATUS_TAIL_CALL when the callee, or a bound function, Proxy, or
 * built-in forwarding on its behalf, ended in a tail call; only the
 * trampoline below and its public wrappers see that status.
 */
static OseoResult call_once(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    if (is_proxy(callee)) {
        OseoResult entered = oseo_call_enter(context);
        if (entered.status != OSEO_STATUS_NORMAL) return entered;
        OseoResult result = oseo_internal_proxy_call(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            new_target
        );
        oseo_call_leave(context);
        return result;
    }
    if (!is_function(callee) ||
        function_object(callee)->function_kind == OSEO_FUNCTION_BOUND) {
        return call_in_running_realm(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            new_target
        );
    }
    /* PrepareForOrdinaryCall and a built-in function's [[Call]] both make
     * the callee's [[Realm]] the running realm, and the caller's realm is
     * restored when the callee returns or throws. A bound function or a
     * Proxy has no realm of its own and never switches. */
    OseoConstructorScope constructor_scope = {
        context->realm_record, context->constructor_scope
    };
    context->constructor_scope = &constructor_scope;
    OseoRealmScope scope;
    oseo_internal_realm_enter(context, &scope, function_object(callee)->realm);
    OseoResult result = call_in_running_realm(
        context,
        callee,
        receiver,
        argument_count,
        arguments,
        new_target
    );
    oseo_internal_realm_leave(context, &scope);
    context->constructor_scope = constructor_scope.previous;
    return result;
}

static OseoTailCall *tail_call_record(OseoContext *context) {
    if (context->tail_call == NULL) {
        OseoTailCall *record = malloc(sizeof(OseoTailCall));
        if (record == NULL) return NULL;
        record->callee = oseo_undefined();
        record->receiver = oseo_undefined();
        record->realm_record = oseo_undefined();
        record->this_cell = oseo_undefined();
        record->constructor_realm = oseo_undefined();
        record->caller = oseo_undefined();
        record->arguments = NULL;
        record->argument_count = 0u;
        record->argument_capacity = 0u;
        record->host = 0u;
        record->pending = false;
        record->derived = false;
        context->tail_call = record;
    }
    return context->tail_call;
}

/*
 * Stores one owed call. Nothing runs between a recording site and the
 * trampoline that takes the record, so a record that is already pending
 * is an internal invariant failure rather than a call to overwrite. A
 * buffer that must grow is replaced, never reallocated in place: the new
 * buffer is filled from `arguments` before the old one is freed, so an
 * argument pointer into the old buffer stays valid for the copy.
 */
static OseoResult record_tail_call(
    OseoContext *context,
    unsigned host,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    bool derived,
    OseoValue this_cell,
    OseoValue caller
) {
    OseoTailCall *record = tail_call_record(context);
    if (record == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Tail call record allocation failed."
        );
    }
    if (record->pending) {
        return failure(
            context,
            "OSEO2001",
            "A tail call is already pending."
        );
    }
    if (argument_count > record->argument_capacity) {
        if (argument_count > SIZE_MAX / sizeof(OseoValue)) {
            return failure(
                context,
                "OSEO2001",
                "Tail call argument list is too large."
            );
        }
        OseoValue *grown = malloc(argument_count * sizeof(OseoValue));
        if (grown == NULL) {
            return failure(
                context,
                "OSEO2001",
                "Tail call argument allocation failed."
            );
        }
        memcpy(grown, arguments, argument_count * sizeof(OseoValue));
        free(record->arguments);
        record->arguments = grown;
        record->argument_capacity = argument_count;
    } else if (argument_count > 0u) {
        memmove(
            record->arguments,
            arguments,
            argument_count * sizeof(OseoValue)
        );
    }
    record->host = host;
    record->callee = callee;
    record->receiver = receiver;
    record->realm_record = context->realm_record;
    record->this_cell = this_cell;
    record->constructor_realm = derived && context->constructor_scope != NULL
        ? context->constructor_scope->realm_record
        : context->realm_record;
    record->argument_count = argument_count;
    record->caller = caller;
    record->derived = derived;
    record->pending = true;
    return (OseoResult){OSEO_STATUS_TAIL_CALL, oseo_undefined()};
}

static void clear_tail_call(OseoTailCall *record) {
    record->host = 0u;
    record->callee = oseo_undefined();
    record->receiver = oseo_undefined();
    record->realm_record = oseo_undefined();
    record->this_cell = oseo_undefined();
    record->constructor_realm = oseo_undefined();
    record->caller = oseo_undefined();
    record->argument_count = 0u;
    record->pending = false;
    record->derived = false;
}

OseoResult oseo_internal_tail_call(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    return record_tail_call(
        context,
        0u,
        callee,
        receiver,
        argument_count,
        arguments,
        false,
        oseo_undefined(),
        oseo_internal_activation_current_caller(context)
    );
}

void oseo_internal_tail_call_release(OseoContext *context) {
    OseoTailCall *record = context->tail_call;
    if (record == NULL) return;
    free(record->arguments);
    free(record);
    context->tail_call = NULL;
}

OseoResult oseo_tail_call(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    /* EvaluateCall steps 3 and 4 throw before PrepareForTailCall, so the
     * ordinary call path raises that TypeError in the calling frame. */
    if (!is_callable(callee)) {
        return oseo_call_function(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            oseo_undefined()
        );
    }
    return record_tail_call(
        context,
        0u,
        callee,
        receiver,
        argument_count,
        arguments,
        false,
        oseo_undefined(),
        oseo_undefined()
    );
}

OseoResult oseo_tail_host_call(
    OseoContext *context,
    OseoTailHost host,
    size_t argument_count,
    const OseoValue *arguments
) {
    return record_tail_call(
        context,
        (unsigned)host,
        oseo_undefined(),
        oseo_undefined(),
        argument_count,
        arguments,
        false,
        oseo_undefined(),
        oseo_undefined()
    );
}

OseoResult oseo_tail_host_call_derived(
    OseoContext *context,
    OseoTailHost host,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue this_cell
) {
    return record_tail_call(
        context,
        (unsigned)host,
        oseo_undefined(),
        oseo_undefined(),
        argument_count,
        arguments,
        true,
        this_cell,
        oseo_undefined()
    );
}

/* One trampoline step's call: a host intrinsic or [[Call]]. */
static OseoResult tail_call_step(
    OseoContext *context,
    unsigned host,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    if (host == (unsigned)OSEO_TAIL_HOST_CONSOLE_LOG) {
        return oseo_console_log(context, argument_count, arguments);
    }
    if (host == (unsigned)OSEO_TAIL_HOST_SET_TIMEOUT) {
        return oseo_set_timeout(context, argument_count, arguments);
    }
    if (host == (unsigned)OSEO_TAIL_HOST_CLEAR_TIMEOUT) {
        return oseo_clear_timeout(
            context,
            argument_count == 0u ? oseo_undefined() : arguments[0]
        );
    }
    if (host != 0u) {
        return failure(context, "OSEO2001", "Tail call host is invalid.");
    }
    return call_once(
        context,
        callee,
        receiver,
        argument_count,
        arguments,
        oseo_undefined()
    );
}

OseoResult oseo_tail_call_derived(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue this_cell
) {
    if (!is_callable(callee)) {
        return oseo_call_function(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            oseo_undefined()
        );
    }
    return record_tail_call(
        context,
        0u,
        callee,
        receiver,
        argument_count,
        arguments,
        true,
        this_cell,
        oseo_undefined()
    );
}

/*
 * Performs pending tail calls until one completes without owing another.
 * Each step moves the record into a root frame of its own before the
 * call runs, so a nested call or trampoline inside the callee finds the
 * record free, and the step's frame, realm scope, call depth, and frame
 * budget are all released before the next step begins: a chain of any
 * length holds one step's resources. Only the first step can come from a
 * derived class constructor, since every later step is a [[Call]], which
 * never evaluates a class constructor body; its `this` cell and realm stay
 * rooted here until the chain's final value passes the constructor's
 * result rules.
 */
static OseoResult run_tail_calls(OseoContext *context) {
    OseoTailCall *record = context->tail_call;
    OseoValue continuation[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame continuation_frame = {NULL, continuation, 2u};
    oseo_roots_push(context, &continuation_frame);
    bool derived = record->derived;
    if (derived) {
        continuation[0] = record->this_cell;
        continuation[1] = record->constructor_realm;
    }
    OseoResult result;
    for (;;) {
        OseoRootFrame frame = {NULL, NULL, 0u};
        size_t argument_count = record->argument_count;
        result = oseo_roots_allocate(context, &frame, argument_count + 3u);
        if (result.status != OSEO_STATUS_NORMAL) {
            clear_tail_call(record);
            break;
        }
        unsigned host = record->host;
        frame.slots[0] = record->callee;
        frame.slots[1] = record->receiver;
        frame.slots[2] = record->realm_record;
        if (argument_count > 0u) {
            memcpy(
                frame.slots + 3u,
                record->arguments,
                argument_count * sizeof(OseoValue)
            );
        }
        /* The step's call counts as made by the function that owed it,
         * not by the frame running this trampoline (ADR 0034). The
         * boundary record keeps that function linked for the step. */
        OseoActivation boundary;
        oseo_internal_activation_push(
            context,
            &boundary,
            oseo_undefined(),
            0u,
            NULL
        );
        boundary.caller = record->caller;
        clear_tail_call(record);
        OseoRealmScope scope;
        oseo_internal_realm_enter(context, &scope, frame.slots[2]);
        result = tail_call_step(
            context,
            host,
            frame.slots[0],
            frame.slots[1],
            argument_count,
            frame.slots + 3u
        );
        oseo_internal_realm_leave(context, &scope);
        oseo_internal_activation_pop(context, &boundary);
        oseo_roots_release(context, &frame);
        if (result.status != OSEO_STATUS_TAIL_CALL) break;
        if (record->derived) {
            clear_tail_call(record);
            result = failure(
                context,
                "OSEO2001",
                "A derived constructor tail call followed a [[Call]]."
            );
            break;
        }
    }
    if (derived && result.status == OSEO_STATUS_NORMAL) {
        result = derived_result_in_realm(
            context,
            result.value,
            continuation[0],
            continuation[1]
        );
    }
    oseo_roots_pop(context, &continuation_frame);
    return result;
}

OseoResult oseo_call_complete(OseoContext *context, OseoResult result) {
    if (result.status != OSEO_STATUS_TAIL_CALL) return result;
    return run_tail_calls(context);
}

OseoResult oseo_call_function(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    return oseo_call_complete(
        context,
        call_once(
            context,
            callee,
            receiver,
            argument_count,
            arguments,
            new_target
        )
    );
}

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
#include "runtime_unicode_tables.h"
#include "runtime_unicode_table_views.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * String values and the string half of property keys: allocation,
 * content equality, ASCII name matching, canonical array-index
 * recognition, and the own properties a String exotic object exposes.
 * Every component that compares, builds, or classifies a property key
 * name reaches this unit through the internal header. The same unit
 * owns the realm's `String` constructor, %String.prototype%, the String
 * exotic objects `new String` creates, and the `fromCharCode`,
 * `fromCodePoint`, and `raw` statics. Case conversion, trimming,
 * normalization, and deterministic locale comparison read only the pinned
 * tables in the generated runtime Unicode header.
 */

OseoResult oseo_private_string_code_unit(
    OseoContext *context, OseoValue string, OseoValue index
) {
    if (!is_string(string)) {
        return failure(
            context, "OSEO2001", "codeUnitAt input must be a String."
        );
    }
    if (!is_number(index)) {
        return failure(
            context, "OSEO2001", "codeUnitAt index must be an integral Number."
        );
    }
    double position = number_value(index);
    if (!isfinite(position) || trunc(position) != position) {
        return failure(
            context, "OSEO2001", "codeUnitAt index must be an integral Number."
        );
    }
    const OseoString *text = string_object(string);
    if (position < 0.0 || position >= (double)text->length) {
        return failure(
            context, "OSEO2001", "codeUnitAt index is outside the String."
        );
    }
    return normal(oseo_value_box_smi(text->units[(size_t)position]));
}

OseoResult oseo_private_string_length(OseoContext *context, OseoValue string) {
    if (!is_string(string)) {
        return failure(context, "OSEO2001", "length input must be a String.");
    }
    return normal(oseo_number((double)string_object(string)->length));
}

OseoResult oseo_internal_validate_string_length(
    OseoContext *context,
    size_t length
) {
    if (length > OSEO_MAX_STRING_LENGTH) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_RANGE,
            "Invalid string length."
        );
    }
    return normal(oseo_undefined());
}

/* FNV-1a over the code units, for the string table's index. */
static uint32_t string_table_hash(const uint16_t *units, size_t length) {
    uint32_t hash = UINT32_C(2166136261);
    for (size_t index = 0u; index < length; index += 1u) {
        hash = (hash ^ (uint32_t)units[index]) * UINT32_C(16777619);
    }
    return hash;
}

/* Returns the shared string with exactly these units, or zero. */
static OseoValue string_table_find(
    const OseoStringTable *table,
    uint32_t hash,
    const uint16_t *units,
    size_t length
) {
    if (table == NULL || table->slot_capacity == 0u) return 0u;
    size_t mask = table->slot_capacity - 1u;
    for (size_t slot = hash & mask;; slot = (slot + 1u) & mask) {
        uint32_t position = table->slots[slot];
        if (position == 0u) return 0u;
        OseoValue entry = table->entries[position - 1u];
        const OseoString *string = string_object(entry);
        if (string->length == length &&
            (length == 0u ||
             memcmp(string->units, units, length * sizeof(uint16_t)) == 0)) {
            return entry;
        }
    }
}

/* Places entry `position` in an index with at least one empty slot. */
static void string_table_index(OseoStringTable *table, size_t position) {
    size_t mask = table->slot_capacity - 1u;
    size_t slot = table->hashes[position] & mask;
    while (table->slots[slot] != 0u) slot = (slot + 1u) & mask;
    table->slots[slot] = (uint32_t)(position + 1u);
}

/* Rebuilds the index of a table whose entries moved. */
static void string_table_reindex(OseoStringTable *table) {
    memset(table->slots, 0, table->slot_capacity * sizeof(*table->slots));
    for (size_t position = 0u; position < table->count; position += 1u) {
        string_table_index(table, position);
    }
}

/*
 * Shares a freshly published string. Growth uses the ordinary allocator
 * without a safepoint, and a failed growth only leaves the string
 * unshared, so neither path changes what the caller observes.
 */
static void string_table_insert(
    OseoContext *context,
    OseoValue value,
    uint32_t hash
) {
    OseoStringTable *table = context->string_table;
    if (table == NULL) {
        table = calloc(1u, sizeof(*table));
        if (table == NULL) return;
        context->string_table = table;
    }
    if (table->count == UINT32_MAX - 1u) return;
    if (table->count == table->capacity) {
        size_t capacity = table->capacity == 0u ? 64u : table->capacity * 2u;
        if (capacity > SIZE_MAX / sizeof(OseoValue)) return;
        OseoValue *entries =
            realloc(table->entries, capacity * sizeof(*entries));
        if (entries == NULL) return;
        table->entries = entries;
        uint32_t *hashes = realloc(table->hashes, capacity * sizeof(*hashes));
        if (hashes == NULL) return;
        table->hashes = hashes;
        table->capacity = capacity;
    }
    if ((table->count + 1u) * 2u > table->slot_capacity) {
        size_t slot_capacity =
            table->slot_capacity == 0u ? 128u : table->slot_capacity * 2u;
        if (slot_capacity > SIZE_MAX / sizeof(uint32_t)) return;
        uint32_t *slots = calloc(slot_capacity, sizeof(*slots));
        if (slots == NULL) return;
        free(table->slots);
        table->slots = slots;
        table->slot_capacity = slot_capacity;
        string_table_reindex(table);
    }
    table->entries[table->count] = value;
    table->hashes[table->count] = hash;
    string_table_index(table, table->count);
    table->count += 1u;
}

void oseo_internal_string_table_sweep(OseoContext *context) {
    OseoStringTable *table = context->string_table;
    if (table == NULL) return;
    size_t kept = 0u;
    for (size_t position = 0u; position < table->count; position += 1u) {
        if (!heap_object(table->entries[position])->marked) continue;
        table->entries[kept] = table->entries[position];
        table->hashes[kept] = table->hashes[position];
        kept += 1u;
    }
    if (kept == table->count) return;
    table->count = kept;
    string_table_reindex(table);
}

void oseo_internal_string_table_release(OseoContext *context) {
    OseoStringTable *table = context->string_table;
    if (table == NULL) return;
    free(table->entries);
    free(table->hashes);
    free(table->slots);
    free(table);
    context->string_table = NULL;
}

static OseoResult allocate_string(
    OseoContext *context,
    const uint16_t *units,
    size_t length,
    bool intern
) {
    OseoResult valid = oseo_internal_validate_string_length(context, length);
    if (valid.status != OSEO_STATUS_NORMAL) return valid;
    bool shareable = length <= OSEO_STRING_TABLE_MAX_UNITS;
    uint32_t hash = shareable ? string_table_hash(units, length) : 0u;
    if (shareable) {
        OseoValue shared =
            string_table_find(context->string_table, hash, units, length);
        if (shared != 0u) return normal(shared);
    }
    if (length > (SIZE_MAX - sizeof(OseoString)) / sizeof(uint16_t)) {
        return failure(context, "OSEO2001", "String allocation is too large.");
    }
    size_t size = sizeof(OseoString) + length * sizeof(uint16_t);
    OseoString *object = oseo_internal_allocate_heap_bytes(context, size);
    if (object == NULL) {
        return failure(context, "OSEO2001", "String allocation failed.");
    }
    object->length = length;
    if (length > 0u) memcpy(object->units, units, length * sizeof(uint16_t));
    OseoResult published = oseo_internal_publish_heap(
        context, &object->header, OSEO_HEAP_STRING);
    if (published.status == OSEO_STATUS_NORMAL && shareable && intern) {
        string_table_insert(context, published.value, hash);
    }
    return published;
}

OseoResult oseo_internal_allocate_string(
    OseoContext *context,
    const uint16_t *units,
    size_t length
) {
    return allocate_string(context, units, length, true);
}

OseoResult oseo_internal_allocate_uninterned_string(
    OseoContext *context,
    const uint16_t *units,
    size_t length
) {
    return allocate_string(context, units, length, false);
}

OseoResult oseo_string_from_units(
    OseoContext *context,
    const uint16_t *units,
    size_t length
) {
    return oseo_internal_allocate_string(context, units, length);
}

OseoResult oseo_internal_ascii_string(OseoContext *context, const char *text) {
    uint16_t units[32];
    size_t length = strlen(text);
    if (length > sizeof(units) / sizeof(*units)) {
        return failure(context, "OSEO2001", "Internal property name is long.");
    }
    for (size_t index = 0u; index < length; index += 1u) {
        units[index] = (uint16_t)(unsigned char)text[index];
    }
    return oseo_internal_allocate_string(context, units, length);
}

bool oseo_internal_string_is_ascii(OseoValue value, const char *text) {
    if (!is_string(value)) return false;
    OseoString *string = string_object(value);
    size_t length = strlen(text);
    if (string->length != length) return false;
    for (size_t index = 0u; index < length; index += 1u) {
        if (string->units[index] !=
            (uint16_t)(unsigned char)text[index]) return false;
    }
    return true;
}

bool oseo_internal_string_equal(OseoValue left, OseoValue right) {
    if (!is_string(left) || !is_string(right)) return false;
    OseoString *left_string = string_object(left);
    OseoString *right_string = string_object(right);
    return left_string->length == right_string->length &&
        memcmp(
            left_string->units,
            right_string->units,
            left_string->length * sizeof(uint16_t)
        ) == 0;
}

/*
 * Property keys are strings compared by content or symbols by identity,
 * where two representatives of one registry entry name one symbol.
 */
bool oseo_internal_property_key_equal(OseoValue left, OseoValue right) {
    if (is_string(left) && is_string(right)) {
        return oseo_internal_string_equal(left, right);
    }
    return left == right || same_registered_symbol(left, right);
}

bool oseo_internal_array_index(OseoValue key, uint32_t *result) {
    if (!is_string(key)) return false;
    OseoString *string = string_object(key);
    if (string->length == 0u || string->length > 10u) return false;
    if (string->length > 1u && string->units[0] == UINT16_C(0x30)) {
        return false;
    }
    uint64_t value = 0u;
    for (size_t index = 0u; index < string->length; index += 1u) {
        uint16_t unit = string->units[index];
        if (unit < UINT16_C(0x30) || unit > UINT16_C(0x39)) return false;
        value = value * UINT64_C(10) + (uint64_t)(unit - UINT16_C(0x30));
        if (value > UINT64_C(4294967294)) return false;
    }
    *result = (uint32_t)value;
    return true;
}

bool oseo_internal_string_own_property(
    OseoValue string_value,
    OseoValue key,
    uint32_t *index
) {
    if (!is_string(string_value)) return false;
    if (oseo_internal_string_is_ascii(key, "length")) return true;
    uint32_t candidate = 0u;
    if (!oseo_internal_array_index(key, &candidate) ||
        candidate >= string_object(string_value)->length) return false;
    if (index != NULL) *index = candidate;
    return true;
}

bool oseo_internal_string_data(OseoValue value) {
    return is_object(value) && ordinary_object(value)->primitive_data &&
        is_string(ordinary_object(value)->primitive_value);
}

/*
 * True when the whole run of wrapper definitions may append without a
 * duplicate-key scan. Every key the run produces is a distinct
 * canonical index or `length`, and no user code runs between two of
 * them, so an empty extensible ordinary object stays free of the
 * collisions [[DefineOwnProperty]] exists to detect. A wrapper that
 * arrives with any own property, or that is not an ordinary object,
 * takes the ordinary definition path instead.
 */
static bool string_wrapper_may_append(OseoValue wrapper) {
    if (!is_object(wrapper) || is_array(wrapper) || is_function(wrapper)) {
        return false;
    }
    const OseoOrdinaryObject *object = ordinary_object(wrapper);
    return object->extensible && !object->module_namespace &&
        object->property_count == 0u;
}

static OseoResult define_wrapper_property(
    OseoContext *context,
    bool append,
    OseoValue wrapper,
    OseoValue key,
    OseoValue value,
    OseoPropertyAttributes attributes
) {
    return append
        ? oseo_internal_append_own_property(
              context, wrapper, key, value, attributes)
        : oseo_object_define(context, wrapper, key, value, attributes);
}

OseoResult oseo_internal_string_wrapper_properties(
    OseoContext *context,
    OseoValue string_value,
    OseoValue wrapper
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 4u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = string_value;
    frame.slots[1] = wrapper;
    bool append = string_wrapper_may_append(frame.slots[1]);
    size_t length = string_object(frame.slots[0])->length;
    for (size_t index = 0u; index < length; index += 1u) {
        char key_text[24];
        (void)snprintf(key_text, sizeof(key_text), "%zu", index);
        result = oseo_internal_ascii_string(context, key_text);
        frame.slots[2] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        uint16_t unit = string_object(frame.slots[0])->units[index];
        result = oseo_internal_allocate_string(context, &unit, 1u);
        frame.slots[3] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        result = define_wrapper_property(
            context,
            append,
            frame.slots[1],
            frame.slots[2],
            frame.slots[3],
            (OseoPropertyAttributes){false, true, false, false}
        );
        if (result.status != OSEO_STATUS_NORMAL) break;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_ascii_string(context, "length");
        frame.slots[2] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = define_wrapper_property(
            context,
            append,
            frame.slots[1],
            frame.slots[2],
            oseo_number((double)string_object(frame.slots[0])->length),
            (OseoPropertyAttributes){false, false, false, false}
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) result = normal(frame.slots[1]);
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult string_builder_reserve(
    OseoContext *context,
    OseoStringBuilder *builder,
    size_t additional
) {
    if (additional > SIZE_MAX - builder->length) {
        return failure(context, "OSEO2001", "String allocation is too large.");
    }
    size_t required = builder->length + additional;
    OseoResult valid = oseo_internal_validate_string_length(
        context,
        required
    );
    if (valid.status != OSEO_STATUS_NORMAL) return valid;
    if (required <= builder->capacity) return normal(oseo_undefined());
    size_t capacity = builder->capacity == 0u ? 16u : builder->capacity;
    while (capacity < required) {
        if (capacity > OSEO_MAX_STRING_LENGTH / 2u) {
            capacity = required;
            break;
        }
        capacity *= 2u;
    }
    uint16_t *units = oseo_internal_reallocate_work_bytes(
        context, builder->units, capacity * sizeof(uint16_t)
    );
    if (units == NULL) {
        return failure(context, "OSEO2001", "String allocation failed.");
    }
    builder->units = units;
    builder->capacity = capacity;
    return normal(oseo_undefined());
}

static OseoResult string_builder_append_unit(
    OseoContext *context,
    OseoStringBuilder *builder,
    uint16_t unit
) {
    OseoResult result = string_builder_reserve(context, builder, 1u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    builder->units[builder->length] = unit;
    builder->length += 1u;
    return result;
}

OseoResult oseo_internal_string_builder_append(
    OseoContext *context,
    OseoStringBuilder *builder,
    const uint16_t *units,
    size_t length
) {
    if (length == 0u) return normal(oseo_undefined());
    OseoResult result = string_builder_reserve(context, builder, length);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    memcpy(
        builder->units + builder->length,
        units,
        length * sizeof(uint16_t)
    );
    builder->length += length;
    return result;
}

void oseo_internal_string_builder_release(OseoStringBuilder *builder) {
    free(builder->units);
    builder->units = NULL;
    builder->length = 0u;
    builder->capacity = 0u;
}

_Static_assert(OSEO_PRIVATE_STRING_OPEN == 0,
    "A zero-initialized private string builder must be open.");

OseoResult oseo_private_string_append_unit(
    OseoContext *context, OseoPrivateStringBuilder *builder, OseoValue unit
) {
    if (builder->state != OSEO_PRIVATE_STRING_OPEN) {
        return failure(context, "OSEO2001", "String builder is not open.");
    }
    const char *message = "appendUnit requires an integral Number in 0..65535.";
    if (!is_number(unit)) return failure(context, "OSEO2001", message);
    double number = number_value(unit);
    if (!(number >= 0.0 && number <= UINT16_MAX) || trunc(number) != number) {
        return failure(context, "OSEO2001", message);
    }
    OseoResult result = string_builder_append_unit(
        context, &builder->base, (uint16_t)number
    );
    if (result.status != OSEO_STATUS_NORMAL) {
        builder->state = OSEO_PRIVATE_STRING_FAILED;
    }
    return result;
}

OseoResult oseo_private_string_finish(
    OseoContext *context, OseoPrivateStringBuilder *builder
) {
    if (builder->state != OSEO_PRIVATE_STRING_OPEN) {
        return failure(context, "OSEO2001", "String builder is not open.");
    }
    builder->state = OSEO_PRIVATE_STRING_FINISHED;
    OseoResult result = oseo_internal_allocate_string(
        context, builder->base.units, builder->base.length
    );
    oseo_internal_string_builder_release(&builder->base);
    return result;
}

void oseo_private_string_release(OseoPrivateStringBuilder *builder) {
    oseo_internal_string_builder_release(&builder->base);
}

typedef struct {
    uint32_t *values;
    size_t length;
    size_t capacity;
} OseoCodePointBuilder;

static OseoValue string_builtin_argument(
    size_t argument_count,
    const OseoValue *arguments,
    size_t index
);

static OseoResult string_method_subject(
    OseoContext *context,
    OseoValue receiver
);

static OseoResult code_point_builder_reserve(
    OseoContext *context,
    OseoCodePointBuilder *builder,
    size_t additional
) {
    if (additional > SIZE_MAX - builder->length) {
        return failure(context, "OSEO2001", "String allocation is too large.");
    }
    size_t required = builder->length + additional;
    if (required <= builder->capacity) return normal(oseo_undefined());
    size_t capacity = builder->capacity == 0u ? 16u : builder->capacity;
    while (capacity < required) {
        if (capacity > SIZE_MAX / 2u) {
            capacity = required;
            break;
        }
        capacity *= 2u;
    }
    if (capacity > SIZE_MAX / sizeof(uint32_t)) {
        return failure(context, "OSEO2001", "String allocation is too large.");
    }
    uint32_t *values = realloc(
        builder->values,
        capacity * sizeof(uint32_t)
    );
    if (values == NULL) {
        return failure(context, "OSEO2001", "String allocation failed.");
    }
    builder->values = values;
    builder->capacity = capacity;
    return normal(oseo_undefined());
}

static OseoResult code_point_builder_append(
    OseoContext *context,
    OseoCodePointBuilder *builder,
    uint32_t value
) {
    OseoResult result = code_point_builder_reserve(context, builder, 1u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    builder->values[builder->length] = value;
    builder->length += 1u;
    return result;
}

static void code_point_builder_release(OseoCodePointBuilder *builder) {
    free(builder->values);
    builder->values = NULL;
    builder->length = 0u;
    builder->capacity = 0u;
}

static uint32_t string_next_code_point(
    const OseoString *string,
    size_t *cursor
) {
    uint16_t first = string->units[*cursor];
    *cursor += 1u;
    if (first < UINT16_C(0xd800) || first > UINT16_C(0xdbff) ||
        *cursor >= string->length) return first;
    uint16_t second = string->units[*cursor];
    if (second < UINT16_C(0xdc00) || second > UINT16_C(0xdfff)) return first;
    *cursor += 1u;
    return UINT32_C(0x10000) +
        ((uint32_t)(first - UINT16_C(0xd800)) << 10u) +
        (uint32_t)(second - UINT16_C(0xdc00));
}

static OseoResult code_points_from_string(
    OseoContext *context,
    const OseoString *string,
    OseoCodePointBuilder *builder
) {
    OseoResult result = code_point_builder_reserve(
        context,
        builder,
        string->length
    );
    if (result.status != OSEO_STATUS_NORMAL) return result;
    size_t cursor = 0u;
    while (cursor < string->length) {
        builder->values[builder->length] = string_next_code_point(
            string,
            &cursor
        );
        builder->length += 1u;
    }
    return result;
}

static OseoResult string_from_code_points(
    OseoContext *context,
    const OseoCodePointBuilder *builder
) {
    OseoStringBuilder units = {NULL, 0u, 0u};
    OseoResult result = normal(oseo_undefined());
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < builder->length;
         index += 1u) {
        uint32_t code_point = builder->values[index];
        if (code_point <= UINT32_C(0xffff)) {
            result = string_builder_append_unit(
                context,
                &units,
                (uint16_t)code_point
            );
        } else {
            uint32_t value = code_point - UINT32_C(0x10000);
            result = string_builder_append_unit(
                context,
                &units,
                (uint16_t)(UINT32_C(0xd800) + (value >> 10u))
            );
            if (result.status == OSEO_STATUS_NORMAL) {
                result = string_builder_append_unit(
                    context,
                    &units,
                    (uint16_t)(UINT32_C(0xdc00) +
                        (value & UINT32_C(0x3ff)))
                );
            }
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(
            context,
            units.units,
            units.length
        );
    }
    oseo_internal_string_builder_release(&units);
    return result;
}

static const OseoUnicodeMapping *unicode_mapping_find(
    const OseoUnicodeMapping *mappings,
    size_t count,
    uint32_t code_point
) {
    size_t low = 0u;
    size_t high = count;
    while (low < high) {
        size_t middle = low + (high - low) / 2u;
        uint32_t candidate = mappings[middle].code_point;
        if (candidate < code_point) low = middle + 1u;
        else high = middle;
    }
    return low < count && mappings[low].code_point == code_point
        ? &mappings[low]
        : NULL;
}

OSEO_PRIVATE_TABLE_DEFINE(oseo_unicode_uppercase, OseoUnicodeMapping)
OSEO_PRIVATE_TABLE_DEFINE(oseo_unicode_mapping_values, uint32_t)

const OseoUnicodeMapping *oseo_private_unicode_uppercase_find(
    uint32_t code_point
) {
    return unicode_mapping_find(
        oseo_unicode_uppercase,
        sizeof(oseo_unicode_uppercase) / sizeof(oseo_unicode_uppercase[0]),
        code_point
    );
}

bool oseo_private_table_key(OseoValue value, const char *key) {
    return oseo_internal_string_is_ascii(value, key);
}

bool oseo_private_table_index(OseoValue value, size_t limit, size_t *index) {
    if (!is_number(value)) return false;
    double number = number_value(value);
    if (!(number >= 0.0 && number < 0x1p53 && number < (double)limit) ||
        trunc(number) != number) return false;
    *index = (size_t)number;
    return true;
}

OseoResult oseo_private_table_count(OseoContext *context, size_t count) {
    if ((uint64_t)count > UINT64_C(9007199254740991)) {
        return oseo_private_table_invalid(context);
    }
    return normal(oseo_number((double)count));
}

OseoResult oseo_private_table_invalid(OseoContext *context) {
    return failure(context, "OSEO2001", "Invalid private table access.");
}

OseoResult oseo_private_table_bigint(
    OseoContext *context, uint64_t magnitude, bool negative
) {
    return oseo_internal_bigint_from_uint64(context, magnitude, negative);
}

static uint8_t unicode_combining_class(uint32_t code_point) {
    size_t count = sizeof(oseo_unicode_combining_classes) /
        sizeof(oseo_unicode_combining_classes[0]);
    size_t low = 0u;
    size_t high = count;
    while (low < high) {
        size_t middle = low + (high - low) / 2u;
        if (oseo_unicode_combining_classes[middle].start <= code_point) {
            low = middle + 1u;
        } else {
            high = middle;
        }
    }
    return low == 0u ? 0u : oseo_unicode_combining_classes[low - 1u].value;
}

static bool unicode_set_has(
    const uint32_t *boundaries,
    size_t count,
    uint32_t code_point
) {
    size_t low = 0u;
    size_t high = count;
    while (low < high) {
        size_t middle = low + (high - low) / 2u;
        if (boundaries[middle] <= code_point) low = middle + 1u;
        else high = middle;
    }
    return (low & 1u) != 0u;
}

static bool unicode_cased(uint32_t code_point) {
    return unicode_set_has(
        oseo_unicode_cased,
        sizeof(oseo_unicode_cased) / sizeof(oseo_unicode_cased[0]),
        code_point
    );
}

static bool unicode_case_ignorable(uint32_t code_point) {
    return unicode_set_has(
        oseo_unicode_case_ignorable,
        sizeof(oseo_unicode_case_ignorable) /
            sizeof(oseo_unicode_case_ignorable[0]),
        code_point
    );
}

bool oseo_internal_unicode_id_start(uint32_t code_point) {
    return unicode_set_has(
        oseo_unicode_id_start,
        sizeof(oseo_unicode_id_start) / sizeof(oseo_unicode_id_start[0]),
        code_point
    );
}

bool oseo_internal_unicode_id_continue(uint32_t code_point) {
    return unicode_set_has(
        oseo_unicode_id_continue,
        sizeof(oseo_unicode_id_continue) /
            sizeof(oseo_unicode_id_continue[0]),
        code_point
    );
}

static bool unicode_final_sigma(
    const OseoCodePointBuilder *subject,
    size_t index
) {
    bool preceded = false;
    size_t cursor = index;
    while (cursor > 0u) {
        cursor -= 1u;
        uint32_t code_point = subject->values[cursor];
        if (unicode_case_ignorable(code_point)) continue;
        preceded = unicode_cased(code_point);
        break;
    }
    if (!preceded) return false;
    for (cursor = index + 1u; cursor < subject->length; cursor += 1u) {
        uint32_t code_point = subject->values[cursor];
        if (unicode_case_ignorable(code_point)) continue;
        return !unicode_cased(code_point);
    }
    return true;
}

static OseoResult string_convert_case(
    OseoContext *context,
    OseoValue receiver,
    bool uppercase
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 2u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[1] = result.value;
    OseoCodePointBuilder input = {NULL, 0u, 0u};
    OseoCodePointBuilder output = {NULL, 0u, 0u};
    if (result.status == OSEO_STATUS_NORMAL) {
        result = code_points_from_string(
            context,
            string_object(frame.slots[1]),
            &input
        );
    }
    const OseoUnicodeMapping *mappings = uppercase
        ? oseo_unicode_uppercase
        : oseo_unicode_lowercase;
    size_t mapping_count = uppercase
        ? sizeof(oseo_unicode_uppercase) /
            sizeof(oseo_unicode_uppercase[0])
        : sizeof(oseo_unicode_lowercase) /
            sizeof(oseo_unicode_lowercase[0]);
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < input.length;
         index += 1u) {
        uint32_t code_point = input.values[index];
        if (!uppercase && code_point == UINT32_C(0x3a3) &&
            unicode_final_sigma(&input, index)) {
            result = code_point_builder_append(
                context,
                &output,
                UINT32_C(0x3c2)
            );
            continue;
        }
        const OseoUnicodeMapping *mapping = unicode_mapping_find(
            mappings,
            mapping_count,
            code_point
        );
        if (mapping == NULL) {
            result = code_point_builder_append(context, &output, code_point);
            continue;
        }
        for (size_t item = 0u;
             result.status == OSEO_STATUS_NORMAL && item < mapping->length;
             item += 1u) {
            result = code_point_builder_append(
                context,
                &output,
                oseo_unicode_mapping_values[mapping->offset + item]
            );
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_from_code_points(context, &output);
    }
    code_point_builder_release(&input);
    code_point_builder_release(&output);
    oseo_roots_release(context, &frame);
    return result;
}

static bool string_trim_code_unit(uint16_t unit) {
    return unit == UINT16_C(0x0009) || unit == UINT16_C(0x000a) ||
        unit == UINT16_C(0x000b) || unit == UINT16_C(0x000c) ||
        unit == UINT16_C(0x000d) || unit == UINT16_C(0x0020) ||
        unit == UINT16_C(0x00a0) || unit == UINT16_C(0x1680) ||
        (unit >= UINT16_C(0x2000) && unit <= UINT16_C(0x200a)) ||
        unit == UINT16_C(0x2028) || unit == UINT16_C(0x2029) ||
        unit == UINT16_C(0x202f) || unit == UINT16_C(0x205f) ||
        unit == UINT16_C(0x3000) || unit == UINT16_C(0xfeff);
}

static OseoResult string_trim(
    OseoContext *context,
    OseoValue receiver,
    bool trim_start,
    bool trim_end
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 2u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        OseoString *subject = string_object(frame.slots[1]);
        size_t start = 0u;
        size_t end = subject->length;
        if (trim_start) {
            while (start < end && string_trim_code_unit(
                subject->units[start])) start += 1u;
        }
        if (trim_end) {
            while (end > start && string_trim_code_unit(
                subject->units[end - 1u])) end -= 1u;
        }
        result = oseo_internal_allocate_string(
            context,
            start == 0u ? subject->units : subject->units + start,
            end - start
        );
    }
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult normalize_append_decomposed(
    OseoContext *context,
    OseoCodePointBuilder *output,
    uint32_t code_point
) {
    return code_point_builder_append(context, output, code_point);
}

/*
 * Stably order each non-starter run after decomposition. Counting the fixed
 * canonical-combining-class range keeps one descending run linear instead of
 * shifting its already appended suffix once for every code point.
 */
static OseoResult normalize_order(
    OseoContext *context,
    OseoCodePointBuilder *output
) {
    if (output->length < 2u) return normal(oseo_undefined());
    uint8_t prior = unicode_combining_class(output->values[0]);
    bool requires_ordering = false;
    for (size_t index = 1u; index < output->length; index += 1u) {
        uint8_t combining = unicode_combining_class(output->values[index]);
        if (combining != 0u && prior > combining) {
            requires_ordering = true;
            break;
        }
        prior = combining;
    }
    if (!requires_ordering) return normal(oseo_undefined());
    OseoCodePointBuilder ordered = {NULL, 0u, 0u};
    OseoResult result = code_point_builder_reserve(
        context,
        &ordered,
        output->length
    );
    if (result.status != OSEO_STATUS_NORMAL) return result;
    ordered.length = output->length;
    size_t run_start = 0u;
    while (run_start < output->length) {
        if (unicode_combining_class(output->values[run_start]) == 0u) {
            ordered.values[run_start] = output->values[run_start];
            run_start += 1u;
            continue;
        }
        size_t counts[256] = {0u};
        size_t run_end = run_start;
        while (run_end < output->length) {
            uint8_t combining = unicode_combining_class(
                output->values[run_end]
            );
            if (combining == 0u) break;
            counts[combining] += 1u;
            run_end += 1u;
        }
        size_t offset = run_start;
        for (size_t combining = 1u; combining < 256u; combining += 1u) {
            size_t count = counts[combining];
            counts[combining] = offset;
            offset += count;
        }
        for (size_t index = run_start; index < run_end; index += 1u) {
            uint8_t combining = unicode_combining_class(
                output->values[index]
            );
            ordered.values[counts[combining]] = output->values[index];
            counts[combining] += 1u;
        }
        run_start = run_end;
    }
    memcpy(
        output->values,
        ordered.values,
        output->length * sizeof(*output->values)
    );
    code_point_builder_release(&ordered);
    return normal(oseo_undefined());
}

static OseoResult normalize_decompose(
    OseoContext *context,
    OseoCodePointBuilder *output,
    uint32_t code_point,
    bool compatibility
) {
    const uint32_t s_base = UINT32_C(0xac00);
    const uint32_t l_base = UINT32_C(0x1100);
    const uint32_t v_base = UINT32_C(0x1161);
    const uint32_t t_base = UINT32_C(0x11a7);
    const uint32_t l_count = UINT32_C(19);
    const uint32_t v_count = UINT32_C(21);
    const uint32_t t_count = UINT32_C(28);
    const uint32_t n_count = v_count * t_count;
    const uint32_t s_count = l_count * n_count;
    if (code_point >= s_base && code_point < s_base + s_count) {
        uint32_t index = code_point - s_base;
        OseoResult result = normalize_append_decomposed(
            context,
            output,
            l_base + index / n_count
        );
        if (result.status == OSEO_STATUS_NORMAL) {
            result = normalize_append_decomposed(
                context,
                output,
                v_base + (index % n_count) / t_count
            );
        }
        if (result.status == OSEO_STATUS_NORMAL && index % t_count != 0u) {
            result = normalize_append_decomposed(
                context,
                output,
                t_base + index % t_count
            );
        }
        return result;
    }
    const OseoUnicodeMapping *mapping = NULL;
    if (compatibility) {
        mapping = unicode_mapping_find(
            oseo_unicode_compat_decomposition,
            sizeof(oseo_unicode_compat_decomposition) /
                sizeof(oseo_unicode_compat_decomposition[0]),
            code_point
        );
    }
    if (mapping == NULL) {
        mapping = unicode_mapping_find(
            oseo_unicode_canonical_decomposition,
            sizeof(oseo_unicode_canonical_decomposition) /
                sizeof(oseo_unicode_canonical_decomposition[0]),
            code_point
        );
    }
    if (mapping == NULL) {
        return normalize_append_decomposed(context, output, code_point);
    }
    OseoResult result = normal(oseo_undefined());
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < mapping->length;
         index += 1u) {
        result = normalize_decompose(
            context,
            output,
            oseo_unicode_mapping_values[mapping->offset + index],
            compatibility
        );
    }
    return result;
}

static uint32_t normalize_compose_pair(uint32_t first, uint32_t second) {
    const uint32_t s_base = UINT32_C(0xac00);
    const uint32_t l_base = UINT32_C(0x1100);
    const uint32_t v_base = UINT32_C(0x1161);
    const uint32_t t_base = UINT32_C(0x11a7);
    const uint32_t l_count = UINT32_C(19);
    const uint32_t v_count = UINT32_C(21);
    const uint32_t t_count = UINT32_C(28);
    const uint32_t n_count = v_count * t_count;
    const uint32_t s_count = l_count * n_count;
    if (first >= l_base && first < l_base + l_count &&
        second >= v_base && second < v_base + v_count) {
        return s_base + ((first - l_base) * v_count +
            (second - v_base)) * t_count;
    }
    if (first >= s_base && first < s_base + s_count &&
        (first - s_base) % t_count == 0u && second > t_base &&
        second < t_base + t_count) {
        return first + second - t_base;
    }
    size_t count = sizeof(oseo_unicode_compositions) /
        sizeof(oseo_unicode_compositions[0]);
    size_t low = 0u;
    size_t high = count;
    while (low < high) {
        size_t middle = low + (high - low) / 2u;
        OseoUnicodeComposition candidate = oseo_unicode_compositions[middle];
        if (candidate.first < first ||
            (candidate.first == first && candidate.second < second)) {
            low = middle + 1u;
        } else {
            high = middle;
        }
    }
    if (low < count && oseo_unicode_compositions[low].first == first &&
        oseo_unicode_compositions[low].second == second) {
        return oseo_unicode_compositions[low].composite;
    }
    return 0u;
}

static void normalize_compose(OseoCodePointBuilder *output) {
    if (output->length < 2u) return;
    size_t result_length = 1u;
    size_t starter_index = 0u;
    uint32_t starter = output->values[0];
    uint8_t prior_combining = unicode_combining_class(starter);
    for (size_t index = 1u; index < output->length; index += 1u) {
        uint32_t code_point = output->values[index];
        uint8_t combining = unicode_combining_class(code_point);
        uint32_t composite = 0u;
        if (prior_combining < combining || prior_combining == 0u) {
            composite = normalize_compose_pair(starter, code_point);
        }
        if (composite != 0u) {
            output->values[starter_index] = composite;
            starter = composite;
            continue;
        }
        output->values[result_length] = code_point;
        if (combining == 0u) {
            starter_index = result_length;
            starter = code_point;
        }
        result_length += 1u;
        prior_combining = combining;
    }
    output->length = result_length;
}

static OseoResult normalize_subject(
    OseoContext *context,
    OseoValue subject,
    bool compatibility,
    bool compose
) {
    OseoCodePointBuilder input = {NULL, 0u, 0u};
    OseoCodePointBuilder output = {NULL, 0u, 0u};
    OseoResult result = code_points_from_string(
        context,
        string_object(subject),
        &input
    );
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < input.length;
         index += 1u) {
        result = normalize_decompose(
            context,
            &output,
            input.values[index],
            compatibility
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = normalize_order(context, &output);
    }
    if (result.status == OSEO_STATUS_NORMAL && compose) {
        normalize_compose(&output);
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_from_code_points(context, &output);
    }
    code_point_builder_release(&input);
    code_point_builder_release(&output);
    return result;
}

static OseoResult string_normalize(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 3u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    frame.slots[1] = string_builtin_argument(argument_count, arguments, 0u);
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[2] = result.value;
    bool compatibility = false;
    bool compose = true;
    if (result.status == OSEO_STATUS_NORMAL &&
        tag_of(frame.slots[1]) != OSEO_TAG_UNDEFINED) {
        result = oseo_internal_value_string(context, frame.slots[1]);
        frame.slots[1] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            if (oseo_internal_string_is_ascii(frame.slots[1], "NFC")) {
                compatibility = false;
                compose = true;
            } else if (oseo_internal_string_is_ascii(
                frame.slots[1], "NFD")) {
                compatibility = false;
                compose = false;
            } else if (oseo_internal_string_is_ascii(
                frame.slots[1], "NFKC")) {
                compatibility = true;
                compose = true;
            } else if (oseo_internal_string_is_ascii(
                frame.slots[1], "NFKD")) {
                compatibility = true;
                compose = false;
            } else {
                result = oseo_internal_throw_error(
                    context,
                    OSEO_ERROR_RANGE,
                    "Invalid Unicode normalization form."
                );
            }
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = normalize_subject(
            context,
            frame.slots[2],
            compatibility,
            compose
        );
    }
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult string_locale_compare(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 4u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    frame.slots[1] = string_builtin_argument(argument_count, arguments, 0u);
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_value_string(context, frame.slots[1]);
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = normalize_subject(context, frame.slots[2], false, false);
        frame.slots[2] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = normalize_subject(context, frame.slots[3], false, false);
        frame.slots[3] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        const OseoString *left = string_object(frame.slots[2]);
        const OseoString *right = string_object(frame.slots[3]);
        size_t common = left->length < right->length
            ? left->length
            : right->length;
        int comparison = 0;
        for (size_t index = 0u; index < common; index += 1u) {
            if (left->units[index] < right->units[index]) {
                comparison = -1;
                break;
            }
            if (left->units[index] > right->units[index]) {
                comparison = 1;
                break;
            }
        }
        double order = comparison < 0 ||
            (comparison == 0 && left->length < right->length)
            ? -1.0
            : comparison > 0 ||
                (comparison == 0 && left->length > right->length)
                ? 1.0
                : 0.0;
        result = normal(oseo_number(order));
    }
    oseo_roots_release(context, &frame);
    return result;
}

/* ToUint16 (7.1.7) over an already converted Number. */
static uint16_t string_to_uint16(double value) {
    if (!isfinite(value) || value == 0.0) return 0u;
    double modulo = fmod(trunc(value), 65536.0);
    if (modulo < 0.0) modulo += 65536.0;
    return (uint16_t)modulo;
}

static OseoValue string_builtin_argument(
    size_t argument_count,
    const OseoValue *arguments,
    size_t index
) {
    return index < argument_count ? arguments[index] : oseo_undefined();
}

/* ToIntegerOrInfinity over one already rooted input value. */
static OseoResult string_integer_or_infinity(
    OseoContext *context,
    OseoValue value
) {
    OseoResult result = oseo_internal_to_number(context, value);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    double number = number_value(result.value);
    if (isnan(number) || number == 0.0) number = 0.0;
    else if (isfinite(number)) number = trunc(number);
    return normal(oseo_number(number));
}

static OseoResult string_method_subject(
    OseoContext *context,
    OseoValue receiver
) {
    if (is_nullish(receiver)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "String method receiver is nullish."
        );
    }
    return oseo_internal_value_string(context, receiver);
}

static OseoResult string_repeat(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoValue slots[3] = {
        receiver,
        string_builtin_argument(argument_count, arguments, 0u),
        oseo_undefined(),
    };
    OseoRootFrame frame = {NULL, slots, 3u};
    oseo_roots_push(context, &frame);
    OseoResult result = string_method_subject(context, slots[0]);
    slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, slots[1]);
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_pop(context, &frame);
        return result;
    }
    double count_number = number_value(result.value);
    if (count_number < 0.0 || count_number == INFINITY) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_RANGE,
            "Invalid repeat count."
        );
        oseo_roots_pop(context, &frame);
        return result;
    }
    const OseoString *subject = string_object(slots[2]);
    if (subject->length == 0u || count_number == 0.0) {
        result = oseo_internal_allocate_string(context, NULL, 0u);
        oseo_roots_pop(context, &frame);
        return result;
    }
    if (count_number > (double)(OSEO_MAX_STRING_LENGTH / subject->length)) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_RANGE,
            "Invalid string length."
        );
        oseo_roots_pop(context, &frame);
        return result;
    }
    size_t count = (size_t)count_number;
    size_t length = subject->length * count;
    uint16_t *units = malloc(length * sizeof(uint16_t));
    if (units == NULL) {
        result = failure(context, "OSEO2001", "String allocation failed.");
        oseo_roots_pop(context, &frame);
        return result;
    }
    memcpy(units, subject->units, subject->length * sizeof(uint16_t));
    size_t copied = subject->length;
    while (copied < length) {
        size_t chunk = copied < length - copied ? copied : length - copied;
        memcpy(units + copied, units, chunk * sizeof(uint16_t));
        copied += chunk;
    }
    result = oseo_internal_allocate_string(context, units, length);
    free(units);
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult string_pad(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    bool at_start
) {
    OseoValue slots[5] = {
        receiver,
        string_builtin_argument(argument_count, arguments, 0u),
        string_builtin_argument(argument_count, arguments, 1u),
        oseo_undefined(),
        oseo_undefined(),
    };
    OseoRootFrame frame = {NULL, slots, 5u};
    oseo_roots_push(context, &frame);
    OseoResult result = string_method_subject(context, slots[0]);
    slots[3] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, slots[1]);
    }
    double target_number = 0.0;
    if (result.status == OSEO_STATUS_NORMAL) {
        target_number = number_value(result.value);
        if (!(target_number > 0.0)) target_number = 0.0;
        else if (target_number == INFINITY ||
                 target_number > 9007199254740991.0) {
            target_number = 9007199254740991.0;
        }
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_pop(context, &frame);
        return result;
    }
    const OseoString *subject = string_object(slots[3]);
    if (target_number <= (double)subject->length) {
        result = normal(slots[3]);
        oseo_roots_pop(context, &frame);
        return result;
    }
    if (tag_of(slots[2]) == OSEO_TAG_UNDEFINED) {
        result = oseo_internal_ascii_string(context, " ");
        slots[4] = result.value;
    } else {
        result = oseo_internal_value_string(context, slots[2]);
        slots[4] = result.value;
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_pop(context, &frame);
        return result;
    }
    const OseoString *filler = string_object(slots[4]);
    if (filler->length == 0u) {
        result = normal(slots[3]);
        oseo_roots_pop(context, &frame);
        return result;
    }
    if (target_number > (double)OSEO_MAX_STRING_LENGTH) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_RANGE,
            "Invalid string length."
        );
        oseo_roots_pop(context, &frame);
        return result;
    }
    size_t target = (size_t)target_number;
    size_t fill_length = target - subject->length;
    uint16_t *units = malloc(target * sizeof(uint16_t));
    if (units == NULL) {
        result = failure(context, "OSEO2001", "String allocation failed.");
        oseo_roots_pop(context, &frame);
        return result;
    }
    size_t fill_offset = at_start ? 0u : subject->length;
    for (size_t index = 0u; index < fill_length; index += 1u) {
        units[fill_offset + index] = filler->units[index % filler->length];
    }
    size_t subject_offset = at_start ? fill_length : 0u;
    memcpy(
        units + subject_offset,
        subject->units,
        subject->length * sizeof(uint16_t)
    );
    result = oseo_internal_allocate_string(context, units, target);
    free(units);
    oseo_roots_pop(context, &frame);
    return result;
}

static bool string_is_leading_surrogate(uint16_t unit) {
    return unit >= UINT16_C(0xd800) && unit <= UINT16_C(0xdbff);
}

static bool string_is_trailing_surrogate(uint16_t unit) {
    return unit >= UINT16_C(0xdc00) && unit <= UINT16_C(0xdfff);
}

static bool string_is_well_formed_value(const OseoString *subject) {
    for (size_t index = 0u; index < subject->length; index += 1u) {
        uint16_t unit = subject->units[index];
        if (string_is_leading_surrogate(unit)) {
            if (index + 1u >= subject->length ||
                !string_is_trailing_surrogate(subject->units[index + 1u])) {
                return false;
            }
            index += 1u;
        } else if (string_is_trailing_surrogate(unit)) {
            return false;
        }
    }
    return true;
}

static OseoResult string_well_formed(
    OseoContext *context,
    OseoValue receiver,
    bool repair
) {
    OseoValue slots[2] = {receiver, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    OseoResult result = string_method_subject(context, slots[0]);
    slots[1] = result.value;
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_pop(context, &frame);
        return result;
    }
    const OseoString *subject = string_object(slots[1]);
    bool well_formed = string_is_well_formed_value(subject);
    if (!repair) {
        result = normal(oseo_boolean(well_formed));
        oseo_roots_pop(context, &frame);
        return result;
    }
    if (well_formed) {
        result = normal(slots[1]);
        oseo_roots_pop(context, &frame);
        return result;
    }
    uint16_t *units = malloc(subject->length * sizeof(uint16_t));
    if (units == NULL) {
        result = failure(context, "OSEO2001", "String allocation failed.");
        oseo_roots_pop(context, &frame);
        return result;
    }
    for (size_t index = 0u; index < subject->length; index += 1u) {
        uint16_t unit = subject->units[index];
        bool paired_lead = string_is_leading_surrogate(unit) &&
            index + 1u < subject->length &&
            string_is_trailing_surrogate(subject->units[index + 1u]);
        units[index] = string_is_trailing_surrogate(unit) ||
                (string_is_leading_surrogate(unit) && !paired_lead)
            ? UINT16_C(0xfffd)
            : unit;
        if (paired_lead) {
            index += 1u;
            units[index] = subject->units[index];
        }
    }
    result = oseo_internal_allocate_string(
        context,
        units,
        subject->length
    );
    free(units);
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult string_at_index(
    OseoContext *context,
    size_t code_id,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 3u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    frame.slots[1] = string_builtin_argument(
        argument_count,
        arguments,
        0u
    );
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, frame.slots[1]);
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_release(context, &frame);
        return result;
    }

    double position = number_value(result.value);
    size_t length = string_object(frame.slots[2])->length;
    if (code_id == OSEO_STRING_AT_CODE_ID && position < 0.0) {
        position += (double)length;
    }
    if (position < 0.0 || !(position < (double)length)) {
        if (code_id == OSEO_STRING_CHAR_AT_CODE_ID) {
            result = oseo_internal_allocate_string(context, NULL, 0u);
        } else if (code_id == OSEO_STRING_CHAR_CODE_AT_CODE_ID) {
            result = normal(oseo_number(NAN));
        } else {
            result = normal(oseo_undefined());
        }
        oseo_roots_release(context, &frame);
        return result;
    }

    size_t index = (size_t)position;
    uint16_t first = string_object(frame.slots[2])->units[index];
    if (code_id == OSEO_STRING_CHAR_CODE_AT_CODE_ID) {
        result = normal(oseo_number((double)first));
    } else if (code_id == OSEO_STRING_CODE_POINT_AT_CODE_ID &&
               first >= UINT16_C(0xd800) &&
               first <= UINT16_C(0xdbff) && index + 1u < length) {
        uint16_t second = string_object(frame.slots[2])->units[index + 1u];
        if (second >= UINT16_C(0xdc00) && second <= UINT16_C(0xdfff)) {
            uint32_t code_point = UINT32_C(0x10000) +
                ((uint32_t)(first - UINT16_C(0xd800)) << 10u) +
                (uint32_t)(second - UINT16_C(0xdc00));
            result = normal(oseo_number((double)code_point));
        } else {
            result = normal(oseo_number((double)first));
        }
    } else if (code_id == OSEO_STRING_CODE_POINT_AT_CODE_ID) {
        result = normal(oseo_number((double)first));
    } else {
        result = oseo_internal_allocate_string(context, &first, 1u);
    }
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult string_this_value(
    OseoContext *context,
    OseoValue receiver
) {
    if (is_string(receiver)) return normal(receiver);
    if (oseo_internal_string_data(receiver)) {
        return normal(ordinary_object(receiver)->primitive_value);
    }
    return oseo_internal_throw_error(
        context,
        OSEO_ERROR_TYPE,
        "String.prototype method requires a String receiver."
    );
}

static bool string_matches_at(
    const OseoString *subject,
    const OseoString *search,
    size_t position
) {
    if (position > subject->length ||
        search->length > subject->length - position) return false;
    return search->length == 0u ||
        memcmp(
            subject->units + position,
            search->units,
            search->length * sizeof(uint16_t)
        ) == 0;
}

static size_t string_clamped_position(double position, size_t length) {
    if (!(position > 0.0)) return 0u;
    if (!(position < (double)length)) return length;
    return (size_t)position;
}

static size_t string_relative_position(double position, size_t length) {
    if (position == -INFINITY) return 0u;
    if (position < 0.0) {
        double relative = (double)length + position;
        return relative > 0.0 ? (size_t)relative : 0u;
    }
    return string_clamped_position(position, length);
}

static OseoResult string_is_regexp(
    OseoContext *context,
    OseoValue value,
    bool *regexp
) {
    return oseo_internal_is_regexp(context, value, regexp);
}

static OseoResult string_concat(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoStringBuilder builder = {NULL, 0u, 0u};
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 2u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_string_builder_append(
            context,
            &builder,
            string_object(frame.slots[1])->units,
            string_object(frame.slots[1])->length
        );
    }
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < argument_count;
         index += 1u) {
        result = oseo_internal_value_string(context, arguments[index]);
        frame.slots[1] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            result = oseo_internal_string_builder_append(
                context,
                &builder,
                string_object(frame.slots[1])->units,
                string_object(frame.slots[1])->length
            );
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(
            context,
            builder.units,
            builder.length
        );
    }
    oseo_internal_string_builder_release(&builder);
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult string_search(
    OseoContext *context,
    size_t code_id,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 5u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    frame.slots[1] = string_builtin_argument(argument_count, arguments, 0u);
    frame.slots[2] = string_builtin_argument(argument_count, arguments, 1u);
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[3] = result.value;

    bool rejects_regexp = code_id == OSEO_STRING_INCLUDES_CODE_ID ||
        code_id == OSEO_STRING_STARTS_WITH_CODE_ID ||
        code_id == OSEO_STRING_ENDS_WITH_CODE_ID;
    bool regexp = false;
    if (result.status == OSEO_STATUS_NORMAL && rejects_regexp) {
        result = string_is_regexp(context, frame.slots[1], &regexp);
    }
    if (result.status == OSEO_STATUS_NORMAL && regexp) {
        result = oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "String search argument must not be a RegExp."
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_value_string(context, frame.slots[1]);
        frame.slots[4] = result.value;
    }

    double position = 0.0;
    if (result.status == OSEO_STATUS_NORMAL &&
        code_id == OSEO_STRING_LAST_INDEX_OF_CODE_ID) {
        result = oseo_internal_to_number(context, frame.slots[2]);
        if (result.status == OSEO_STATUS_NORMAL) {
            position = number_value(result.value);
            if (isnan(position)) position = INFINITY;
            else if (isfinite(position)) position = trunc(position);
        }
    } else if (result.status == OSEO_STATUS_NORMAL &&
               code_id == OSEO_STRING_ENDS_WITH_CODE_ID &&
               tag_of(frame.slots[2]) == OSEO_TAG_UNDEFINED) {
        position = (double)string_object(frame.slots[3])->length;
    } else if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, frame.slots[2]);
        if (result.status == OSEO_STATUS_NORMAL) {
            position = number_value(result.value);
        }
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_release(context, &frame);
        return result;
    }

    const OseoString *subject = string_object(frame.slots[3]);
    const OseoString *search = string_object(frame.slots[4]);
    size_t start = string_clamped_position(position, subject->length);
    if (code_id == OSEO_STRING_STARTS_WITH_CODE_ID) {
        result = normal(oseo_boolean(string_matches_at(
            subject,
            search,
            start
        )));
    } else if (code_id == OSEO_STRING_ENDS_WITH_CODE_ID) {
        bool matches = search->length <= start &&
            string_matches_at(subject, search, start - search->length);
        result = normal(oseo_boolean(matches));
    } else if (code_id == OSEO_STRING_INDEX_OF_CODE_ID ||
               code_id == OSEO_STRING_INCLUDES_CODE_ID) {
        size_t found = SIZE_MAX;
        if (search->length <= subject->length) {
            size_t limit = subject->length - search->length;
            for (size_t index = start; index <= limit; index += 1u) {
                if (string_matches_at(subject, search, index)) {
                    found = index;
                    break;
                }
            }
        }
        result = code_id == OSEO_STRING_INCLUDES_CODE_ID
            ? normal(oseo_boolean(found != SIZE_MAX))
            : normal(oseo_number(
                  found == SIZE_MAX ? -1.0 : (double)found));
    } else {
        size_t found = SIZE_MAX;
        if (search->length <= subject->length) {
            size_t latest = subject->length - search->length;
            if (start < latest) latest = start;
            for (size_t index = latest;; index -= 1u) {
                if (string_matches_at(subject, search, index)) {
                    found = index;
                    break;
                }
                if (index == 0u) break;
            }
        }
        result = normal(oseo_number(
            found == SIZE_MAX ? -1.0 : (double)found));
    }
    oseo_roots_release(context, &frame);
    return result;
}

static OseoResult string_slice(
    OseoContext *context,
    size_t code_id,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 4u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    frame.slots[1] = string_builtin_argument(argument_count, arguments, 0u);
    frame.slots[2] = string_builtin_argument(argument_count, arguments, 1u);
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[3] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, frame.slots[1]);
    }
    double start = result.status == OSEO_STATUS_NORMAL
        ? number_value(result.value)
        : 0.0;
    double end = 0.0;
    if (result.status == OSEO_STATUS_NORMAL &&
        tag_of(frame.slots[2]) == OSEO_TAG_UNDEFINED) {
        end = (double)string_object(frame.slots[3])->length;
    } else if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, frame.slots[2]);
        if (result.status == OSEO_STATUS_NORMAL) {
            end = number_value(result.value);
        }
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_release(context, &frame);
        return result;
    }

    const OseoString *subject = string_object(frame.slots[3]);
    size_t from;
    size_t to;
    if (code_id == OSEO_STRING_SLICE_CODE_ID) {
        from = string_relative_position(start, subject->length);
        to = string_relative_position(end, subject->length);
        if (to < from) to = from;
    } else {
        from = string_clamped_position(start, subject->length);
        to = string_clamped_position(end, subject->length);
        if (from > to) {
            size_t swap = from;
            from = to;
            to = swap;
        }
    }
    result = oseo_internal_allocate_string(
        context,
        subject->units + from,
        to - from
    );
    oseo_roots_release(context, &frame);
    return result;
}

/*
 * String.prototype.substr(start, length), B.2.2.1. The start is relative
 * to the end when negative, the length is clamped to what remains, and
 * an absent length takes the rest of the string. Both conversions run
 * after the receiver's ToString, start before length.
 */
static OseoResult string_substr(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 4u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    frame.slots[0] = receiver;
    frame.slots[1] = string_builtin_argument(argument_count, arguments, 0u);
    frame.slots[2] = string_builtin_argument(argument_count, arguments, 1u);
    result = string_method_subject(context, frame.slots[0]);
    frame.slots[3] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, frame.slots[1]);
    }
    double start = result.status == OSEO_STATUS_NORMAL
        ? number_value(result.value)
        : 0.0;
    double length = 0.0;
    if (result.status == OSEO_STATUS_NORMAL &&
        tag_of(frame.slots[2]) == OSEO_TAG_UNDEFINED) {
        length = (double)string_object(frame.slots[3])->length;
    } else if (result.status == OSEO_STATUS_NORMAL) {
        result = string_integer_or_infinity(context, frame.slots[2]);
        if (result.status == OSEO_STATUS_NORMAL) {
            length = number_value(result.value);
        }
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        oseo_roots_release(context, &frame);
        return result;
    }
    const OseoString *subject = string_object(frame.slots[3]);
    size_t from = string_relative_position(start, subject->length);
    size_t count = string_clamped_position(length, subject->length - from);
    result = oseo_internal_allocate_string(
        context,
        subject->units + from,
        count
    );
    oseo_roots_release(context, &frame);
    return result;
}

/*
 * One Annex B HTML method of B.2.2.2 through B.2.2.14: the tag it wraps
 * the string in and the attribute it writes, or an empty attribute for
 * the eight methods that take no argument.
 */
typedef struct {
    const char *name;
    const char *tag;
    const char *attribute;
} OseoStringHtmlMethod;

static const OseoStringHtmlMethod string_html_methods[] = {
    {"anchor", "a", "name"},
    {"big", "big", ""},
    {"blink", "blink", ""},
    {"bold", "b", ""},
    {"fixed", "tt", ""},
    {"fontcolor", "font", "color"},
    {"fontsize", "font", "size"},
    {"italics", "i", ""},
    {"link", "a", "href"},
    {"small", "small", ""},
    {"strike", "strike", ""},
    {"sub", "sub", ""},
    {"sup", "sup", ""},
};

_Static_assert(
    sizeof(string_html_methods) / sizeof(string_html_methods[0]) ==
        OSEO_STRING_HTML_METHOD_COUNT,
    "The HTML method table must match its reviewed code-ID range."
);

/* Append the ASCII text `text` to `builder`. */
static OseoResult string_builder_append_ascii(
    OseoContext *context,
    OseoStringBuilder *builder,
    const char *text
) {
    OseoResult result = normal(oseo_undefined());
    for (const char *unit = text;
         result.status == OSEO_STATUS_NORMAL && *unit != '\0';
         unit += 1) {
        result = string_builder_append_unit(
            context,
            builder,
            (uint16_t)(unsigned char)*unit
        );
    }
    return result;
}

/*
 * CreateHTML(string, tag, attribute, value), B.2.2.2.1. The receiver's
 * ToString runs before the attribute value's, and every quotation mark
 * in the attribute value becomes `&quot;`; no other unit is escaped.
 */
static OseoResult string_create_html(
    OseoContext *context,
    const OseoStringHtmlMethod *method,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoValue slots[3] = {
        receiver,
        string_builtin_argument(argument_count, arguments, 0u),
        oseo_undefined(),
    };
    OseoRootFrame frame = {NULL, slots, 3u};
    oseo_roots_push(context, &frame);
    OseoStringBuilder builder = {NULL, 0u, 0u};
    bool attributed = method->attribute[0] != '\0';
    OseoResult result = string_method_subject(context, slots[0]);
    slots[0] = result.value;
    if (result.status == OSEO_STATUS_NORMAL && attributed) {
        result = oseo_internal_value_string(context, slots[1]);
        slots[2] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_builder_append_ascii(context, &builder, "<");
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_builder_append_ascii(context, &builder, method->tag);
    }
    if (result.status == OSEO_STATUS_NORMAL && attributed) {
        result = string_builder_append_ascii(context, &builder, " ");
        if (result.status == OSEO_STATUS_NORMAL) {
            result = string_builder_append_ascii(
                context,
                &builder,
                method->attribute
            );
        }
        if (result.status == OSEO_STATUS_NORMAL) {
            result = string_builder_append_ascii(context, &builder, "=\"");
        }
        const OseoString *value = result.status == OSEO_STATUS_NORMAL
            ? string_object(slots[2])
            : NULL;
        for (size_t index = 0u;
             result.status == OSEO_STATUS_NORMAL && index < value->length;
             index += 1u) {
            uint16_t unit = value->units[index];
            result = unit == (uint16_t)'"'
                ? string_builder_append_ascii(context, &builder, "&quot;")
                : string_builder_append_unit(context, &builder, unit);
        }
        if (result.status == OSEO_STATUS_NORMAL) {
            result = string_builder_append_ascii(context, &builder, "\"");
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_builder_append_ascii(context, &builder, ">");
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        const OseoString *subject = string_object(slots[0]);
        result = oseo_internal_string_builder_append(
            context,
            &builder,
            subject->units,
            subject->length
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_builder_append_ascii(context, &builder, "</");
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_builder_append_ascii(context, &builder, method->tag);
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_builder_append_ascii(context, &builder, ">");
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(
            context,
            builder.units,
            builder.length
        );
    }
    oseo_internal_string_builder_release(&builder);
    oseo_roots_pop(context, &frame);
    return result;
}

static OseoResult string_from_char_code(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoStringBuilder builder = {NULL, 0u, 0u};
    OseoResult result = normal(oseo_undefined());
    for (size_t index = 0u; index < argument_count; index += 1u) {
        result = oseo_internal_to_number(context, arguments[index]);
        if (result.status != OSEO_STATUS_NORMAL) break;
        result = string_builder_append_unit(
            context,
            &builder,
            string_to_uint16(number_value(result.value))
        );
        if (result.status != OSEO_STATUS_NORMAL) {
            break;
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(
            context,
            builder.units,
            builder.length
        );
    }
    oseo_internal_string_builder_release(&builder);
    return result;
}

static OseoResult string_from_code_point(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
) {
    OseoStringBuilder builder = {NULL, 0u, 0u};
    OseoResult result = normal(oseo_undefined());
    for (size_t index = 0u; index < argument_count; index += 1u) {
        result = oseo_internal_to_number(context, arguments[index]);
        if (result.status != OSEO_STATUS_NORMAL) break;
        double next = number_value(result.value);
        if (!isfinite(next) || trunc(next) != next || next < 0.0 ||
            next > 1114111.0) {
            result = oseo_internal_throw_error(
                context,
                OSEO_ERROR_RANGE,
                "String.fromCodePoint received an invalid code point."
            );
            break;
        }
        uint32_t code_point = (uint32_t)next;
        if (code_point <= UINT32_C(0xffff)) {
            result = string_builder_append_unit(
                context,
                &builder,
                (uint16_t)code_point
            );
        } else {
            uint32_t rest = code_point - UINT32_C(0x10000);
            uint16_t pair[] = {
                (uint16_t)(UINT32_C(0xd800) + (rest >> 10u)),
                (uint16_t)(UINT32_C(0xdc00) + (rest & UINT32_C(0x3ff))),
            };
            result = oseo_internal_string_builder_append(
                context,
                &builder,
                pair,
                2u
            );
        }
        if (result.status != OSEO_STATUS_NORMAL) break;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(
            context,
            builder.units,
            builder.length
        );
    }
    oseo_internal_string_builder_release(&builder);
    return result;
}

/* LengthOfArrayLike (7.3.18) reported as an exact non-negative double. */
static OseoResult string_length_of_array_like(
    OseoContext *context,
    OseoValue object_value,
    double *length
) {
    OseoValue slots[2] = {object_value, oseo_undefined()};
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
    double value = number_value(result.value);
    if (isnan(value)) value = 0.0;
    else value = trunc(value);
    if (!(value > 0.0)) value = 0.0;
    else if (value > 9007199254740991.0) value = 9007199254740991.0;
    *length = value;
    return normal(oseo_number(value));
}

static OseoResult string_raw(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
) {
    size_t substitution_count = argument_count == 0u
        ? 0u
        : argument_count - 1u;
    OseoStringBuilder builder = {NULL, 0u, 0u};
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 3u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_internal_to_object(
        context,
        argument_count == 0u ? oseo_undefined() : arguments[0]
    );
    frame.slots[0] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_ascii_string(context, "raw");
        frame.slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_get(context, frame.slots[0], frame.slots[1]);
        frame.slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_to_object(context, frame.slots[1]);
        frame.slots[1] = result.value;
    }
    double literal_count = 0.0;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = string_length_of_array_like(
            context,
            frame.slots[1],
            &literal_count
        );
    }
    for (double next = 0.0;
         result.status == OSEO_STATUS_NORMAL && next < literal_count;
         next += 1.0) {
        char key_text[32];
        (void)snprintf(key_text, sizeof(key_text), "%.0f", next);
        result = oseo_internal_ascii_string(context, key_text);
        frame.slots[2] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        result = oseo_object_get(context, frame.slots[1], frame.slots[2]);
        frame.slots[2] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        result = oseo_internal_value_string(context, frame.slots[2]);
        frame.slots[2] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        result = oseo_internal_string_builder_append(
            context,
            &builder,
            string_object(frame.slots[2])->units,
            string_object(frame.slots[2])->length
        );
        if (result.status != OSEO_STATUS_NORMAL) {
            break;
        }
        if (next + 1.0 >= literal_count) break;
        if (next >= (double)substitution_count) continue;
        result = oseo_internal_value_string(
            context,
            arguments[(size_t)next + 1u]
        );
        frame.slots[2] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        result = oseo_internal_string_builder_append(
            context,
            &builder,
            string_object(frame.slots[2])->units,
            string_object(frame.slots[2])->length
        );
        if (result.status != OSEO_STATUS_NORMAL) {
            break;
        }
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(
            context,
            builder.units,
            builder.length
        );
    }
    oseo_internal_string_builder_release(&builder);
    oseo_roots_release(context, &frame);
    return result;
}

/*
 * The String constructor (22.1.1.1). A call with a Symbol argument
 * renders SymbolDescriptiveString instead of throwing, which is the one
 * conversion difference between calling and constructing. Construction
 * runs StringCreate, which takes its prototype from
 * GetPrototypeFromConstructor(NewTarget, "%String.prototype%") after
 * the argument's ToString, then brands the object it creates with
 * [[StringData]] and gives it the exotic own properties. A new target
 * whose `prototype` is an accessor therefore observes that order, and
 * an abrupt getter reports after the conversion. The read is a real Get
 * because `Reflect.construct` can name a bound function, which owns no
 * synthetic `prototype` slot.
 */
static OseoResult string_construct(
    OseoContext *context,
    OseoValue new_target,
    size_t argument_count,
    const OseoValue *arguments,
    bool constructing
) {
    /* Slots: 0 the new target, 1 the converted string, 2 the wrapper.
     * The conversion is a safepoint and can run arbitrary code, so the
     * new target is rooted across it. */
    OseoValue slots[3] = {new_target, oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 3u};
    oseo_roots_push(context, &frame);
    bool descriptive =
        argument_count > 0u && !constructing && is_symbol(arguments[0]);
    OseoResult result;
    if (descriptive) {
        result = oseo_internal_symbol_text(context, arguments[0]);
    } else if (argument_count == 0u) {
        result = oseo_internal_allocate_string(context, NULL, 0u);
    } else {
        result = oseo_internal_value_string(context, arguments[0]);
    }
    slots[1] = result.value;
    if (!descriptive && result.status == OSEO_STATUS_NORMAL && constructing) {
        result = oseo_internal_constructor_prototype(context, slots[0]);
        slots[2] = result.value;
        if (result.status == OSEO_STATUS_NORMAL && !is_object(slots[2])) {
            result = oseo_internal_constructor_realm_default(
                context,
                slots[0],
                OSEO_INTRINSIC_STRING_PROTOTYPE
            );
            slots[2] = result.value;
        }
        if (result.status == OSEO_STATUS_NORMAL) {
            result = oseo_object_create(context, slots[2]);
            slots[2] = result.value;
        }
        if (result.status == OSEO_STATUS_NORMAL) {
            OseoOrdinaryObject *wrapper = ordinary_object(slots[2]);
            wrapper->primitive_data = true;
            wrapper->primitive_value = slots[1];
            result = oseo_internal_string_wrapper_properties(
                context,
                slots[1],
                slots[2]
            );
        }
        if (result.status == OSEO_STATUS_NORMAL) result = normal(slots[2]);
    }
    oseo_roots_pop(context, &frame);
    return result;
}

OseoResult oseo_internal_string_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    (void)callee;
    if (code_id == OSEO_STRING_CONSTRUCTOR_CODE_ID) {
        return string_construct(
            context,
            new_target,
            argument_count,
            arguments,
            tag_of(new_target) != OSEO_TAG_UNDEFINED
        );
    }
    if (tag_of(new_target) != OSEO_TAG_UNDEFINED) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "String method is not a constructor."
        );
    }
    if (code_id == OSEO_STRING_AT_CODE_ID ||
        code_id == OSEO_STRING_CHAR_AT_CODE_ID ||
        code_id == OSEO_STRING_CHAR_CODE_AT_CODE_ID ||
        code_id == OSEO_STRING_CODE_POINT_AT_CODE_ID) {
        return string_at_index(
            context,
            code_id,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_TO_STRING_CODE_ID ||
        code_id == OSEO_STRING_VALUE_OF_CODE_ID) {
        return string_this_value(context, receiver);
    }
    if (code_id == OSEO_STRING_CONCAT_CODE_ID) {
        return string_concat(context, receiver, argument_count, arguments);
    }
    if (code_id == OSEO_STRING_INDEX_OF_CODE_ID ||
        code_id == OSEO_STRING_LAST_INDEX_OF_CODE_ID ||
        code_id == OSEO_STRING_INCLUDES_CODE_ID ||
        code_id == OSEO_STRING_STARTS_WITH_CODE_ID ||
        code_id == OSEO_STRING_ENDS_WITH_CODE_ID) {
        return string_search(
            context,
            code_id,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_SLICE_CODE_ID ||
        code_id == OSEO_STRING_SUBSTRING_CODE_ID) {
        return string_slice(
            context,
            code_id,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_SUBSTR_CODE_ID) {
        return string_substr(context, receiver, argument_count, arguments);
    }
    if (code_id >= OSEO_STRING_HTML_CODE_ID_FIRST &&
        code_id <= OSEO_STRING_HTML_CODE_ID_LAST) {
        return string_create_html(
            context,
            &string_html_methods[code_id - OSEO_STRING_HTML_CODE_ID_FIRST],
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_LOWERCASE_CODE_ID ||
        code_id == OSEO_STRING_UPPERCASE_CODE_ID) {
        return string_convert_case(
            context,
            receiver,
            code_id == OSEO_STRING_UPPERCASE_CODE_ID
        );
    }
    if (code_id == OSEO_STRING_TRIM_CODE_ID ||
        code_id == OSEO_STRING_TRIM_START_CODE_ID ||
        code_id == OSEO_STRING_TRIM_END_CODE_ID) {
        return string_trim(
            context,
            receiver,
            code_id != OSEO_STRING_TRIM_END_CODE_ID,
            code_id != OSEO_STRING_TRIM_START_CODE_ID
        );
    }
    if (code_id == OSEO_STRING_NORMALIZE_CODE_ID) {
        return string_normalize(
            context,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_LOCALE_COMPARE_CODE_ID) {
        return string_locale_compare(
            context,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_REPEAT_CODE_ID) {
        return string_repeat(context, receiver, argument_count, arguments);
    }
    if (code_id == OSEO_STRING_PAD_START_CODE_ID ||
        code_id == OSEO_STRING_PAD_END_CODE_ID) {
        return string_pad(
            context,
            receiver,
            argument_count,
            arguments,
            code_id == OSEO_STRING_PAD_START_CODE_ID
        );
    }
    if (code_id == OSEO_STRING_IS_WELL_FORMED_CODE_ID ||
        code_id == OSEO_STRING_TO_WELL_FORMED_CODE_ID) {
        return string_well_formed(
            context,
            receiver,
            code_id == OSEO_STRING_TO_WELL_FORMED_CODE_ID
        );
    }
    if (code_id == OSEO_STRING_MATCH_CODE_ID ||
        code_id == OSEO_STRING_MATCH_ALL_CODE_ID ||
        code_id == OSEO_STRING_SEARCH_CODE_ID ||
        code_id == OSEO_STRING_SPLIT_CODE_ID ||
        code_id == OSEO_STRING_REPLACE_CODE_ID ||
        code_id == OSEO_STRING_REPLACE_ALL_CODE_ID) {
        return oseo_internal_string_protocol_dispatch(
            context,
            code_id,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_REGEXP_STRING_ITERATOR_NEXT_CODE_ID) {
        return oseo_internal_string_protocol_dispatch(
            context,
            code_id,
            receiver,
            argument_count,
            arguments
        );
    }
    if (code_id == OSEO_STRING_FROM_CHAR_CODE_CODE_ID) {
        return string_from_char_code(context, argument_count, arguments);
    }
    if (code_id == OSEO_STRING_FROM_CODE_POINT_CODE_ID) {
        return string_from_code_point(context, argument_count, arguments);
    }
    if (code_id == OSEO_STRING_RAW_CODE_ID) {
        return string_raw(context, argument_count, arguments);
    }
    if (code_id == OSEO_STRING_UNADMITTED_METHOD_CODE_ID) {
        return failure(
            context,
            "OSEO2001",
            "String prototype method is not admitted in this M5b node."
        );
    }
    return oseo_unknown_function(context, code_id);
}

static OseoResult create_string_function(
    OseoContext *context,
    size_t code_id,
    const char *name,
    size_t length,
    OseoFunctionKind kind
) {
    size_t name_length = strlen(name);
    uint16_t units[31];
    if (name_length > sizeof(units) / sizeof(*units)) {
        return failure(context, "OSEO2001", "Built-in name is too long.");
    }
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

static OseoResult define_string_property(
    OseoContext *context,
    OseoValue object,
    const char *name,
    OseoValue value,
    OseoPropertyAttributes attributes
) {
    OseoValue slots[3] = {object, value, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 3u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_ascii_string(context, name);
    slots[2] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_define(
            context,
            slots[0],
            slots[2],
            slots[1],
            attributes
        );
    }
    oseo_roots_pop(context, &frame);
    return result;
}

OseoResult oseo_internal_string_intrinsic(OseoContext *context) {
    OseoValue *marker = &context->realm->intrinsics[OSEO_INTRINSIC_STRING_RAW];
    if (tag_of(*marker) != OSEO_TAG_UNDEFINED) {
        return normal(context->realm->intrinsics[OSEO_INTRINSIC_STRING]);
    }
    size_t entry_allocations = context->allocations;
    OseoRootFrame frame = {NULL, NULL, 0u};
    /*
     * Slots 3 and 4 keep trimStart and trimEnd so that the Annex B
     * trimLeft and trimRight properties can name the same functions.
     */
    OseoResult result = oseo_roots_allocate(context, &frame, 5u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_internal_intrinsic(
        context,
        OSEO_INTRINSIC_OBJECT_PROTOTYPE
    );
    frame.slots[0] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_create(context, frame.slots[0]);
        frame.slots[0] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_allocate_string(context, NULL, 0u);
        frame.slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        /*
         * %String.prototype% is itself a String exotic object whose
         * [[StringData]] is the empty String, so it carries the same
         * brand and the same non-writable `length` an instance does.
         */
        OseoOrdinaryObject *prototype = ordinary_object(frame.slots[0]);
        prototype->primitive_data = true;
        prototype->primitive_value = frame.slots[1];
        prototype->virtual_string_iterator = true;
        prototype->virtual_string_iterator_configurable = true;
        prototype->virtual_string_iterator_enumerable = false;
        prototype->virtual_string_iterator_writable = true;
        context->realm->intrinsics[OSEO_INTRINSIC_STRING_PROTOTYPE] =
            frame.slots[0];
        /*
         * The marker slot is claimed before the remaining allocations so
         * a nested materialization cannot start a second construction;
         * the failure path below clears every slot again.
         */
        *marker = frame.slots[0];
        result = oseo_internal_string_wrapper_properties(
            context,
            frame.slots[1],
            frame.slots[0]
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_install_primitive_wrapper_methods(
            context,
            frame.slots[0],
            true
        );
    }
    static const size_t access_codes[] = {
        OSEO_STRING_AT_CODE_ID,
        OSEO_STRING_CHAR_AT_CODE_ID,
        OSEO_STRING_CHAR_CODE_AT_CODE_ID,
        OSEO_STRING_CODE_POINT_AT_CODE_ID,
        OSEO_STRING_TO_STRING_CODE_ID,
        OSEO_STRING_VALUE_OF_CODE_ID,
        OSEO_STRING_CONCAT_CODE_ID,
        OSEO_STRING_INDEX_OF_CODE_ID,
        OSEO_STRING_LAST_INDEX_OF_CODE_ID,
        OSEO_STRING_INCLUDES_CODE_ID,
        OSEO_STRING_STARTS_WITH_CODE_ID,
        OSEO_STRING_ENDS_WITH_CODE_ID,
        OSEO_STRING_SLICE_CODE_ID,
        OSEO_STRING_SUBSTRING_CODE_ID,
        OSEO_STRING_MATCH_CODE_ID,
        OSEO_STRING_MATCH_ALL_CODE_ID,
        OSEO_STRING_SEARCH_CODE_ID,
        OSEO_STRING_SPLIT_CODE_ID,
        OSEO_STRING_REPLACE_CODE_ID,
        OSEO_STRING_REPLACE_ALL_CODE_ID,
        OSEO_STRING_LOCALE_COMPARE_CODE_ID,
        OSEO_STRING_LOWERCASE_CODE_ID,
        OSEO_STRING_UPPERCASE_CODE_ID,
        OSEO_STRING_LOWERCASE_CODE_ID,
        OSEO_STRING_UPPERCASE_CODE_ID,
        OSEO_STRING_TRIM_CODE_ID,
        OSEO_STRING_TRIM_START_CODE_ID,
        OSEO_STRING_TRIM_END_CODE_ID,
        OSEO_STRING_NORMALIZE_CODE_ID,
        OSEO_STRING_REPEAT_CODE_ID,
        OSEO_STRING_PAD_START_CODE_ID,
        OSEO_STRING_PAD_END_CODE_ID,
        OSEO_STRING_IS_WELL_FORMED_CODE_ID,
        OSEO_STRING_TO_WELL_FORMED_CODE_ID,
        OSEO_STRING_SUBSTR_CODE_ID,
        OSEO_STRING_HTML_CODE_ID_FIRST + 0u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 1u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 2u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 3u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 4u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 5u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 6u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 7u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 8u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 9u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 10u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 11u,
        OSEO_STRING_HTML_CODE_ID_FIRST + 12u,
    };
    static const char *const access_names[] = {
        "at",
        "charAt",
        "charCodeAt",
        "codePointAt",
        "toString",
        "valueOf",
        "concat",
        "indexOf",
        "lastIndexOf",
        "includes",
        "startsWith",
        "endsWith",
        "slice",
        "substring",
        "match",
        "matchAll",
        "search",
        "split",
        "replace",
        "replaceAll",
        "localeCompare",
        "toLocaleLowerCase",
        "toLocaleUpperCase",
        "toLowerCase",
        "toUpperCase",
        "trim",
        "trimStart",
        "trimEnd",
        "normalize",
        "repeat",
        "padStart",
        "padEnd",
        "isWellFormed",
        "toWellFormed",
        "substr",
        "anchor",
        "big",
        "blink",
        "bold",
        "fixed",
        "fontcolor",
        "fontsize",
        "italics",
        "link",
        "small",
        "strike",
        "sub",
        "sup",
    };
    static const size_t access_lengths[] = {
        1u, 1u, 1u, 1u, 0u, 0u, 1u,
        1u, 1u, 1u, 1u, 1u, 2u, 2u,
        1u, 1u, 1u, 2u, 2u, 2u,
        1u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u,
        1u, 1u, 1u, 0u, 0u,
        2u, 1u, 0u, 0u, 0u, 0u, 1u, 1u, 0u, 1u, 0u, 0u, 0u, 0u,
    };
    _Static_assert(
        sizeof(access_codes) / sizeof(access_codes[0]) ==
                sizeof(access_names) / sizeof(access_names[0]) &&
            sizeof(access_codes) / sizeof(access_codes[0]) ==
                sizeof(access_lengths) / sizeof(access_lengths[0]),
        "Every String.prototype method needs a name and a length."
    );
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL &&
             index < sizeof(access_codes) / sizeof(access_codes[0]);
         index += 1u) {
        result = create_string_function(
            context,
            access_codes[index],
            access_names[index],
            access_lengths[index],
            OSEO_FUNCTION_INTERNAL
        );
        frame.slots[1] = result.value;
        if (result.status == OSEO_STATUS_NORMAL) {
            result = define_string_property(
                context,
                frame.slots[0],
                access_names[index],
                frame.slots[1],
                (OseoPropertyAttributes){true, false, true, false}
            );
        }
        if (access_codes[index] == OSEO_STRING_TRIM_START_CODE_ID) {
            frame.slots[3] = frame.slots[1];
        } else if (access_codes[index] == OSEO_STRING_TRIM_END_CODE_ID) {
            frame.slots[4] = frame.slots[1];
        }
    }
    /*
     * B.2.2.15 and B.2.2.16: the initial values of trimLeft and trimRight
     * are the trimStart and trimEnd function objects themselves, so the
     * aliases keep those names.
     */
    if (result.status == OSEO_STATUS_NORMAL) {
        result = define_string_property(
            context,
            frame.slots[0],
            "trimLeft",
            frame.slots[3],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = define_string_property(
            context,
            frame.slots[0],
            "trimRight",
            frame.slots[4],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_iterator_method(
            context,
            OSEO_STRING_PROTOTYPE_ITERATOR_CODE_ID
        );
        frame.slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_internal_well_known_symbol(
            context,
            OSEO_WELL_KNOWN_ITERATOR
        );
        frame.slots[2] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = oseo_object_define(
            context,
            frame.slots[0],
            frame.slots[2],
            frame.slots[1],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        result = create_string_function(
            context,
            OSEO_STRING_CONSTRUCTOR_CODE_ID,
            "String",
            1u,
            OSEO_FUNCTION_ORDINARY
        );
        frame.slots[1] = result.value;
    }
    if (result.status == OSEO_STATUS_NORMAL) {
        context->realm->intrinsics[OSEO_INTRINSIC_STRING] = frame.slots[1];
        OseoFunction *constructor = function_object(frame.slots[1]);
        constructor->prototype_object = frame.slots[0];
        constructor->prototype_writable = false;
        result = define_string_property(
            context,
            frame.slots[0],
            "constructor",
            frame.slots[1],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    static const OseoIntrinsic static_intrinsics[] = {
        OSEO_INTRINSIC_STRING_FROM_CHAR_CODE,
        OSEO_INTRINSIC_STRING_FROM_CODE_POINT,
        OSEO_INTRINSIC_STRING_RAW,
    };
    static const size_t static_codes[] = {
        OSEO_STRING_FROM_CHAR_CODE_CODE_ID,
        OSEO_STRING_FROM_CODE_POINT_CODE_ID,
        OSEO_STRING_RAW_CODE_ID,
    };
    static const char *const static_names[] = {
        "fromCharCode",
        "fromCodePoint",
        "raw",
    };
    for (size_t index = 0u;
         result.status == OSEO_STATUS_NORMAL && index < 3u;
         index += 1u) {
        result = create_string_function(
            context,
            static_codes[index],
            static_names[index],
            1u,
            OSEO_FUNCTION_INTERNAL
        );
        frame.slots[2] = result.value;
        if (result.status != OSEO_STATUS_NORMAL) break;
        context->realm->intrinsics[static_intrinsics[index]] = frame.slots[2];
        result = define_string_property(
            context,
            frame.slots[1],
            static_names[index],
            frame.slots[2],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    if (result.status != OSEO_STATUS_NORMAL) {
        context->realm->intrinsics[OSEO_INTRINSIC_STRING_PROTOTYPE] =
            oseo_undefined();
        for (size_t index = OSEO_INTRINSIC_STRING;
             index <= OSEO_INTRINSIC_STRING_RAW;
             index += 1u) {
            context->realm->intrinsics[index] = oseo_undefined();
        }
        context->realm->intrinsics[OSEO_INTRINSIC_STRING_PROTOTYPE_ITERATOR] =
            oseo_undefined();
    } else if (context->observe_specialization) {
        context->allocations = entry_allocations;
    }
    oseo_roots_release(context, &frame);
    return result.status == OSEO_STATUS_NORMAL
        ? normal(context->realm->intrinsics[OSEO_INTRINSIC_STRING])
        : result;
}

OseoResult oseo_internal_install_string_global(
    OseoContext *context,
    OseoValue global
) {
    OseoValue slots[2] = {global, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    OseoResult result = oseo_internal_string_intrinsic(context);
    slots[1] = result.value;
    if (result.status == OSEO_STATUS_NORMAL) {
        result = define_string_property(
            context,
            slots[0],
            "String",
            slots[1],
            (OseoPropertyAttributes){true, false, true, false}
        );
    }
    OseoValue global_value = slots[0];
    oseo_roots_pop(context, &frame);
    return result.status == OSEO_STATUS_NORMAL
        ? normal(global_value)
        : result;
}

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

#ifndef OSEO_RUNTIME_H
#define OSEO_RUNTIME_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Shared frame ceiling, also used to omit bodies that cannot be entered. */
#define OSEO_MAX_ACTIVE_FRAME_SLOTS 65536u

/* Toolchains describe callable C temporaries independently of heap roots. */
#ifndef OSEO_CALLABLE_FRAME_MULTIPLIER
#define OSEO_CALLABLE_FRAME_MULTIPLIER 1u
#endif
#ifndef OSEO_CALLABLE_FRAME_BASE_SLOTS
#define OSEO_CALLABLE_FRAME_BASE_SLOTS 32u
#endif
#define OSEO_CALLABLE_FRAME_COST(slots) \
    ((slots) <= OSEO_CALLABLE_FRAME_BASE_SLOTS ? (slots) : \
        (slots) > OSEO_CALLABLE_FRAME_BASE_SLOTS + \
            (OSEO_MAX_ACTIVE_FRAME_SLOTS - OSEO_CALLABLE_FRAME_BASE_SLOTS) / \
                OSEO_CALLABLE_FRAME_MULTIPLIER ? \
            OSEO_MAX_ACTIVE_FRAME_SLOTS + 1u : \
            OSEO_CALLABLE_FRAME_BASE_SLOTS + \
                ((slots) - OSEO_CALLABLE_FRAME_BASE_SLOTS) * \
                    OSEO_CALLABLE_FRAME_MULTIPLIER)

typedef uint64_t OseoValue;

typedef enum {
    OSEO_STATUS_NORMAL = 0,
    OSEO_STATUS_THROW = 1,
    /*
     * A PrepareForTailCall site recorded the call it owes in the context
     * and discarded its own frame. Only a generated function body that
     * returns `oseo_tail_call`'s result, and the runtime's own
     * PrepareForTailCall sites, produce it. `oseo_call_function` and
     * `oseo_call_complete` perform every recorded call before they
     * return, so no other consumer ever observes this status.
     */
    OSEO_STATUS_TAIL_CALL = 2,
} OseoStatus;

typedef enum {
    OSEO_FUNCTION_ORDINARY = 0,
    OSEO_FUNCTION_ARROW = 1,
    OSEO_FUNCTION_ASYNC = 2,
    OSEO_FUNCTION_ASYNC_ARROW = 3,
    OSEO_FUNCTION_INTERNAL = 4,
    /* Dynamic `this`, like ordinary, but never constructible and without
     * an own `prototype` property, matching MethodDefinition semantics.
     * Getter and setter closures share this kind: SetFunctionName's
     * "get "/"set " prefix is orthogonal to constructibility and is
     * requested separately through OseoFunctionNamePrefix. */
    OSEO_FUNCTION_METHOD = 5,
    /* Dynamic `this` and never constructible. Calling one runs only the
     * environment and parameter prologue and returns a suspended
     * generator whose `prototype` object reaches the realm-owned
     * %GeneratorPrototype% methods. */
    OSEO_FUNCTION_GENERATOR = 6,
    /* A class constructor: constructible, with a non-writable,
     * non-enumerable, non-configurable `prototype` object that carries
     * the class's methods, and never callable without `new`. */
    OSEO_FUNCTION_CLASS = 7,
    /* Like OSEO_FUNCTION_GENERATOR, but the generator it returns reports
     * every step through a promise and its body suspends to await as
     * well as to yield. Its `prototype` object reaches the realm-owned
     * %AsyncGeneratorPrototype% methods. */
    OSEO_FUNCTION_ASYNC_GENERATOR = 8,
    /* BoundFunction exotic object. Calls prepend the captured arguments and
     * use the captured receiver; construction forwards to a constructible
     * target and substitutes that target for the bound new target. */
    OSEO_FUNCTION_BOUND = 9,
} OseoFunctionKind;

/*
 * The SetFunctionName prefix applied to an accessor closure's `name`
 * after the ordinary static-key or computed-key name resolves, so both
 * paths share one prefixing step.
 */
typedef enum {
    OSEO_FUNCTION_NAME_PREFIX_NONE = 0,
    OSEO_FUNCTION_NAME_PREFIX_GET = 1,
    OSEO_FUNCTION_NAME_PREFIX_SET = 2,
} OseoFunctionNamePrefix;

typedef struct {
    OseoStatus status;
    OseoValue value;
} OseoResult;

typedef struct OseoRootFrame OseoRootFrame;
typedef struct OseoHeapObject OseoHeapObject;
typedef struct OseoContext OseoContext;
typedef struct OseoConstructorScope OseoConstructorScope;
typedef struct OseoActivation OseoActivation;

typedef OseoResult (*OseoFunctionDispatcher)(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);

/* One immutable host Script, compiled and linked before execution. */
typedef struct {
    const uint16_t *source;
    size_t source_length;
    OseoFunctionDispatcher evaluate;
    size_t frame_cost;
    bool syntax_error;
    const char *message;
} OseoHostScript;

/*
 * Enters one generator body at its saved resume point. The runtime
 * never resumes a generator without this dispatcher, which generated
 * code installs alongside the function dispatcher.
 */
typedef OseoResult (*OseoGeneratorDispatcher)(
    OseoContext *context,
    OseoValue generator
);

typedef enum {
    OSEO_PROMISE_PENDING = 0,
    OSEO_PROMISE_FULFILLED = 1,
    OSEO_PROMISE_REJECTED = 2,
    OSEO_PROMISE_INVALID = 3,
} OseoPromiseState;

/*
 * The host's decision at a rejection checkpoint that finds an unhandled
 * rejection (ADR 0030). Both policies mark the promise reported and count
 * it. Fatal, the zero value every context starts with, then returns the
 * first reason as a throw so the program fails. Observe continues. Only
 * generated setup for a test262 harness run selects it, through an
 * explicit compiler option that ordinary executables never set.
 */
typedef enum {
    OSEO_UNHANDLED_REJECTION_FATAL = 0,
    OSEO_UNHANDLED_REJECTION_OBSERVE = 1,
} OseoUnhandledRejectionPolicy;

/*
 * The named error intrinsics owned by the runtime. The enumerators
 * index the per-context constructor and prototype tables, so they
 * must stay contiguous from zero.
 */
typedef enum {
    OSEO_ERROR_ERROR = 0,
    OSEO_ERROR_EVAL = 1,
    OSEO_ERROR_RANGE = 2,
    OSEO_ERROR_REFERENCE = 3,
    OSEO_ERROR_SYNTAX = 4,
    OSEO_ERROR_TYPE = 5,
    OSEO_ERROR_URI = 6,
    OSEO_ERROR_AGGREGATE = 7,
    OSEO_ERROR_SUPPRESSED = 8,
} OseoErrorKind;

/*
 * Realm-owned intrinsic identities. The table is the single permanent
 * collector root for intrinsic objects and functions; component-specific
 * builders fill their assigned slots without creating parallel caches.
 */
typedef enum {
    OSEO_INTRINSIC_OBJECT_PROTOTYPE = 0,
    OSEO_INTRINSIC_FUNCTION_PROTOTYPE = 1,
    OSEO_INTRINSIC_ARRAY_PROTOTYPE = 2,
    OSEO_INTRINSIC_PROMISE_PROTOTYPE = 3,
    OSEO_INTRINSIC_ITERATOR_PROTOTYPE = 4,
    OSEO_INTRINSIC_ARRAY_ITERATOR_PROTOTYPE = 5,
    OSEO_INTRINSIC_GENERATOR_PROTOTYPE = 6,
    OSEO_INTRINSIC_ASYNC_ITERATOR_PROTOTYPE = 7,
    OSEO_INTRINSIC_ASYNC_GENERATOR_PROTOTYPE = 8,
    OSEO_INTRINSIC_ASYNC_GENERATOR_FUNCTION_PROTOTYPE = 9,
    OSEO_INTRINSIC_ASYNC_GENERATOR_FUNCTION = 10,
    OSEO_INTRINSIC_SYMBOL_PROTOTYPE = 11,
    OSEO_INTRINSIC_SYMBOL = 12,
    OSEO_INTRINSIC_ERROR_PROTOTYPE = 13,
    OSEO_INTRINSIC_EVAL_ERROR_PROTOTYPE = 14,
    OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE = 15,
    OSEO_INTRINSIC_REFERENCE_ERROR_PROTOTYPE = 16,
    OSEO_INTRINSIC_SYNTAX_ERROR_PROTOTYPE = 17,
    OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE = 18,
    OSEO_INTRINSIC_URI_ERROR_PROTOTYPE = 19,
    OSEO_INTRINSIC_AGGREGATE_ERROR_PROTOTYPE = 20,
    OSEO_INTRINSIC_ERROR = 21,
    OSEO_INTRINSIC_EVAL_ERROR = 22,
    OSEO_INTRINSIC_RANGE_ERROR = 23,
    OSEO_INTRINSIC_REFERENCE_ERROR = 24,
    OSEO_INTRINSIC_SYNTAX_ERROR = 25,
    OSEO_INTRINSIC_TYPE_ERROR = 26,
    OSEO_INTRINSIC_URI_ERROR = 27,
    OSEO_INTRINSIC_AGGREGATE_ERROR = 28,
    OSEO_INTRINSIC_THROW_TYPE_ERROR = 29,
    OSEO_INTRINSIC_ARRAY_PUSH = 30,
    OSEO_INTRINSIC_ARRAY_VALUES = 31,
    OSEO_INTRINSIC_ARRAY_ITERATOR_NEXT = 32,
    OSEO_INTRINSIC_ITERATOR_SELF = 33,
    OSEO_INTRINSIC_GENERATOR_NEXT = 34,
    OSEO_INTRINSIC_GENERATOR_RETURN = 35,
    OSEO_INTRINSIC_GENERATOR_THROW = 36,
    OSEO_INTRINSIC_PROMISE_THEN = 37,
    OSEO_INTRINSIC_PROMISE_CATCH = 38,
    OSEO_INTRINSIC_PROMISE_FINALLY = 39,
    OSEO_INTRINSIC_ASYNC_GENERATOR_NEXT = 40,
    OSEO_INTRINSIC_ASYNC_GENERATOR_RETURN = 41,
    OSEO_INTRINSIC_ASYNC_GENERATOR_THROW = 42,
    OSEO_INTRINSIC_ASYNC_ITERATOR_SELF = 43,
    OSEO_INTRINSIC_OBJECT = 44,
    OSEO_INTRINSIC_OBJECT_HAS_OWN_PROPERTY = 45,
    OSEO_INTRINSIC_OBJECT_IS_PROTOTYPE_OF = 46,
    OSEO_INTRINSIC_OBJECT_PROPERTY_IS_ENUMERABLE = 47,
    OSEO_INTRINSIC_OBJECT_TO_STRING = 48,
    OSEO_INTRINSIC_OBJECT_TO_LOCALE_STRING = 49,
    OSEO_INTRINSIC_OBJECT_VALUE_OF = 50,
    OSEO_INTRINSIC_OBJECT_GET_PROTOTYPE_OF = 51,
    OSEO_INTRINSIC_OBJECT_IS = 52,
    OSEO_INTRINSIC_OBJECT_SET_PROTOTYPE_OF = 53,
    OSEO_INTRINSIC_BOOLEAN_PROTOTYPE = 54,
    OSEO_INTRINSIC_STRING_PROTOTYPE = 55,
    OSEO_INTRINSIC_BIGINT_PROTOTYPE = 56,
    OSEO_INTRINSIC_FUNCTION = 57,
    OSEO_INTRINSIC_FUNCTION_APPLY = 58,
    OSEO_INTRINSIC_FUNCTION_BIND = 59,
    OSEO_INTRINSIC_FUNCTION_CALL = 60,
    OSEO_INTRINSIC_FUNCTION_TO_STRING = 61,
    OSEO_INTRINSIC_FUNCTION_HAS_INSTANCE = 62,
    OSEO_INTRINSIC_ITERATOR = 63,
    OSEO_INTRINSIC_ITERATOR_FROM = 64,
    OSEO_INTRINSIC_WRAP_FOR_VALID_ITERATOR_PROTOTYPE = 65,
    OSEO_INTRINSIC_WRAP_FOR_VALID_ITERATOR_NEXT = 66,
    OSEO_INTRINSIC_WRAP_FOR_VALID_ITERATOR_RETURN = 67,
    OSEO_INTRINSIC_ITERATOR_CONSTRUCTOR_GETTER = 68,
    OSEO_INTRINSIC_ITERATOR_CONSTRUCTOR_SETTER = 69,
    OSEO_INTRINSIC_ITERATOR_TAG_GETTER = 70,
    OSEO_INTRINSIC_ITERATOR_TAG_SETTER = 71,
    OSEO_INTRINSIC_NUMBER_PROTOTYPE = 72,
    OSEO_INTRINSIC_NUMBER = 73,
    OSEO_INTRINSIC_NUMBER_IS_FINITE = 74,
    OSEO_INTRINSIC_NUMBER_IS_INTEGER = 75,
    OSEO_INTRINSIC_NUMBER_IS_NAN = 76,
    OSEO_INTRINSIC_NUMBER_IS_SAFE_INTEGER = 77,
    OSEO_INTRINSIC_NUMBER_PARSE_FLOAT = 78,
    OSEO_INTRINSIC_NUMBER_PARSE_INT = 79,
    OSEO_INTRINSIC_PROMISE = 80,
    OSEO_INTRINSIC_PROMISE_ALL = 81,
    OSEO_INTRINSIC_PROMISE_ALL_SETTLED = 82,
    OSEO_INTRINSIC_PROMISE_ANY = 83,
    OSEO_INTRINSIC_PROMISE_RACE = 84,
    OSEO_INTRINSIC_PROMISE_REJECT = 85,
    OSEO_INTRINSIC_PROMISE_RESOLVE = 86,
    OSEO_INTRINSIC_PROMISE_TRY = 87,
    OSEO_INTRINSIC_PROMISE_WITH_RESOLVERS = 88,
    OSEO_INTRINSIC_PROMISE_SPECIES = 89,
    OSEO_INTRINSIC_ARRAY_BUFFER_PROTOTYPE = 90,
    OSEO_INTRINSIC_ARRAY_BUFFER = 91,
    OSEO_INTRINSIC_ARRAY_BUFFER_IS_VIEW = 92,
    OSEO_INTRINSIC_ARRAY_BUFFER_BYTE_LENGTH = 93,
    OSEO_INTRINSIC_ARRAY_BUFFER_DETACHED = 94,
    OSEO_INTRINSIC_ARRAY_BUFFER_MAX_BYTE_LENGTH = 95,
    OSEO_INTRINSIC_ARRAY_BUFFER_RESIZABLE = 96,
    OSEO_INTRINSIC_ARRAY_BUFFER_RESIZE = 97,
    OSEO_INTRINSIC_ARRAY_BUFFER_SLICE = 98,
    OSEO_INTRINSIC_ARRAY_BUFFER_TRANSFER = 99,
    OSEO_INTRINSIC_ARRAY_BUFFER_TRANSFER_TO_FIXED_LENGTH = 100,
    OSEO_INTRINSIC_ARRAY_BUFFER_SPECIES = 101,
    OSEO_INTRINSIC_ARRAY = 102,
    OSEO_INTRINSIC_ARRAY_FROM = 103,
    OSEO_INTRINSIC_ARRAY_IS_ARRAY = 104,
    OSEO_INTRINSIC_ARRAY_OF = 105,
    OSEO_INTRINSIC_ARRAY_SPECIES_GETTER = 106,
    OSEO_INTRINSIC_STRING = 107,
    OSEO_INTRINSIC_STRING_FROM_CHAR_CODE = 108,
    OSEO_INTRINSIC_STRING_FROM_CODE_POINT = 109,
    OSEO_INTRINSIC_STRING_RAW = 110,
    OSEO_INTRINSIC_REGEXP_STRING_ITERATOR_PROTOTYPE = 111,
    OSEO_INTRINSIC_REGEXP_STRING_ITERATOR_NEXT = 112,
    OSEO_INTRINSIC_MAP_ITERATOR_PROTOTYPE = 113,
    OSEO_INTRINSIC_MAP_ITERATOR_NEXT = 114,
    OSEO_INTRINSIC_MAP_PROTOTYPE = 115,
    OSEO_INTRINSIC_MAP_GET = 116,
    OSEO_INTRINSIC_MAP_SET = 117,
    OSEO_INTRINSIC_MAP_HAS = 118,
    OSEO_INTRINSIC_MAP_DELETE = 119,
    OSEO_INTRINSIC_MAP_CLEAR = 120,
    OSEO_INTRINSIC_MAP_FOR_EACH = 121,
    OSEO_INTRINSIC_MAP_ENTRIES = 122,
    OSEO_INTRINSIC_MAP_KEYS = 123,
    OSEO_INTRINSIC_MAP_VALUES = 124,
    OSEO_INTRINSIC_MAP_SIZE_GETTER = 125,
    OSEO_INTRINSIC_MAP = 126,
    OSEO_INTRINSIC_MAP_GROUP_BY = 127,
    OSEO_INTRINSIC_MAP_SPECIES = 128,
    OSEO_INTRINSIC_BIGINT = 129,
    OSEO_INTRINSIC_BIGINT_AS_INT_N = 130,
    OSEO_INTRINSIC_BIGINT_AS_UINT_N = 131,
    OSEO_INTRINSIC_BIGINT_TO_STRING = 132,
    OSEO_INTRINSIC_BIGINT_TO_LOCALE_STRING = 133,
    OSEO_INTRINSIC_BIGINT_VALUE_OF = 134,
    OSEO_INTRINSIC_DATA_VIEW_PROTOTYPE = 135,
    OSEO_INTRINSIC_DATA_VIEW = 136,
    OSEO_INTRINSIC_DATA_VIEW_BUFFER = 137,
    OSEO_INTRINSIC_DATA_VIEW_BYTE_LENGTH = 138,
    OSEO_INTRINSIC_DATA_VIEW_BYTE_OFFSET = 139,
    OSEO_INTRINSIC_DATA_VIEW_GET_INT8 = 140,
    OSEO_INTRINSIC_DATA_VIEW_GET_UINT8 = 141,
    OSEO_INTRINSIC_DATA_VIEW_GET_INT16 = 142,
    OSEO_INTRINSIC_DATA_VIEW_GET_UINT16 = 143,
    OSEO_INTRINSIC_DATA_VIEW_GET_INT32 = 144,
    OSEO_INTRINSIC_DATA_VIEW_GET_UINT32 = 145,
    OSEO_INTRINSIC_DATA_VIEW_GET_FLOAT16 = 146,
    OSEO_INTRINSIC_DATA_VIEW_GET_FLOAT32 = 147,
    OSEO_INTRINSIC_DATA_VIEW_GET_FLOAT64 = 148,
    OSEO_INTRINSIC_DATA_VIEW_GET_BIG_INT64 = 149,
    OSEO_INTRINSIC_DATA_VIEW_GET_BIG_UINT64 = 150,
    OSEO_INTRINSIC_DATA_VIEW_SET_INT8 = 151,
    OSEO_INTRINSIC_DATA_VIEW_SET_UINT8 = 152,
    OSEO_INTRINSIC_DATA_VIEW_SET_INT16 = 153,
    OSEO_INTRINSIC_DATA_VIEW_SET_UINT16 = 154,
    OSEO_INTRINSIC_DATA_VIEW_SET_INT32 = 155,
    OSEO_INTRINSIC_DATA_VIEW_SET_UINT32 = 156,
    OSEO_INTRINSIC_DATA_VIEW_SET_FLOAT16 = 157,
    OSEO_INTRINSIC_DATA_VIEW_SET_FLOAT32 = 158,
    OSEO_INTRINSIC_DATA_VIEW_SET_FLOAT64 = 159,
    OSEO_INTRINSIC_DATA_VIEW_SET_BIG_INT64 = 160,
    OSEO_INTRINSIC_DATA_VIEW_SET_BIG_UINT64 = 161,
    OSEO_INTRINSIC_REGEXP_PROTOTYPE = 162,
    OSEO_INTRINSIC_REGEXP = 163,
    OSEO_INTRINSIC_REGEXP_SPECIES = 164,
    OSEO_INTRINSIC_MATH = 165,
    OSEO_INTRINSIC_GENERATOR_FUNCTION_PROTOTYPE = 166,
    OSEO_INTRINSIC_GENERATOR_FUNCTION = 167,
    OSEO_INTRINSIC_ASYNC_FUNCTION_PROTOTYPE = 168,
    OSEO_INTRINSIC_ASYNC_FUNCTION = 169,
    OSEO_INTRINSIC_ITERATOR_MAP = 170,
    OSEO_INTRINSIC_ITERATOR_FILTER = 171,
    OSEO_INTRINSIC_ITERATOR_TAKE = 172,
    OSEO_INTRINSIC_ITERATOR_DROP = 173,
    OSEO_INTRINSIC_ITERATOR_FLAT_MAP = 174,
    OSEO_INTRINSIC_ITERATOR_HELPER_PROTOTYPE = 175,
    OSEO_INTRINSIC_ITERATOR_HELPER_NEXT = 176,
    OSEO_INTRINSIC_ITERATOR_HELPER_RETURN = 177,
    OSEO_INTRINSIC_DECODE_URI = 178,
    OSEO_INTRINSIC_DECODE_URI_COMPONENT = 179,
    OSEO_INTRINSIC_ENCODE_URI = 180,
    OSEO_INTRINSIC_ENCODE_URI_COMPONENT = 181,
    OSEO_INTRINSIC_IS_FINITE = 182,
    OSEO_INTRINSIC_IS_NAN = 183,
    OSEO_INTRINSIC_REFLECT = 184,
    OSEO_INTRINSIC_ARRAY_KEYS = 185,
    OSEO_INTRINSIC_ARRAY_ENTRIES = 186,
    OSEO_INTRINSIC_PROXY = 187,
    OSEO_INTRINSIC_ITERATOR_REDUCE = 188,
    OSEO_INTRINSIC_ITERATOR_TO_ARRAY = 189,
    OSEO_INTRINSIC_ITERATOR_FOR_EACH = 190,
    OSEO_INTRINSIC_ITERATOR_SOME = 191,
    OSEO_INTRINSIC_ITERATOR_EVERY = 192,
    OSEO_INTRINSIC_ITERATOR_FIND = 193,
    OSEO_INTRINSIC_DATE_PROTOTYPE = 194,
    OSEO_INTRINSIC_DATE = 195,
    OSEO_INTRINSIC_STRING_ITERATOR_PROTOTYPE = 196,
    OSEO_INTRINSIC_STRING_ITERATOR_NEXT = 197,
    OSEO_INTRINSIC_STRING_PROTOTYPE_ITERATOR = 198,
    OSEO_INTRINSIC_JSON = 199,
    OSEO_INTRINSIC_JSON_PARSE = 200,
    OSEO_INTRINSIC_SET_PROTOTYPE = 201,
    OSEO_INTRINSIC_SET = 202,
    OSEO_INTRINSIC_SET_ADD = 203,
    OSEO_INTRINSIC_SET_CLEAR = 204,
    OSEO_INTRINSIC_SET_DELETE = 205,
    OSEO_INTRINSIC_SET_ENTRIES = 206,
    OSEO_INTRINSIC_SET_FOR_EACH = 207,
    OSEO_INTRINSIC_SET_HAS = 208,
    OSEO_INTRINSIC_SET_SIZE = 209,
    OSEO_INTRINSIC_SET_VALUES = 210,
    OSEO_INTRINSIC_SET_ITERATOR_PROTOTYPE = 211,
    OSEO_INTRINSIC_SET_ITERATOR_NEXT = 212,
    OSEO_INTRINSIC_SET_SPECIES = 213,
    OSEO_INTRINSIC_TYPED_ARRAY_PROTOTYPE = 214,
    OSEO_INTRINSIC_TYPED_ARRAY = 215,
    OSEO_INTRINSIC_INT8_ARRAY_PROTOTYPE = 216,
    OSEO_INTRINSIC_INT8_ARRAY = 217,
    OSEO_INTRINSIC_UINT8_ARRAY_PROTOTYPE = 218,
    OSEO_INTRINSIC_UINT8_ARRAY = 219,
    OSEO_INTRINSIC_UINT8_CLAMPED_ARRAY_PROTOTYPE = 220,
    OSEO_INTRINSIC_UINT8_CLAMPED_ARRAY = 221,
    OSEO_INTRINSIC_INT16_ARRAY_PROTOTYPE = 222,
    OSEO_INTRINSIC_INT16_ARRAY = 223,
    OSEO_INTRINSIC_UINT16_ARRAY_PROTOTYPE = 224,
    OSEO_INTRINSIC_UINT16_ARRAY = 225,
    OSEO_INTRINSIC_INT32_ARRAY_PROTOTYPE = 226,
    OSEO_INTRINSIC_INT32_ARRAY = 227,
    OSEO_INTRINSIC_UINT32_ARRAY_PROTOTYPE = 228,
    OSEO_INTRINSIC_UINT32_ARRAY = 229,
    OSEO_INTRINSIC_FLOAT32_ARRAY_PROTOTYPE = 230,
    OSEO_INTRINSIC_FLOAT32_ARRAY = 231,
    OSEO_INTRINSIC_FLOAT64_ARRAY_PROTOTYPE = 232,
    OSEO_INTRINSIC_FLOAT64_ARRAY = 233,
    OSEO_INTRINSIC_BIGINT64_ARRAY_PROTOTYPE = 234,
    OSEO_INTRINSIC_BIGINT64_ARRAY = 235,
    OSEO_INTRINSIC_BIGUINT64_ARRAY_PROTOTYPE = 236,
    OSEO_INTRINSIC_BIGUINT64_ARRAY = 237,
    OSEO_INTRINSIC_ARRAY_TO_STRING = 238,
    OSEO_INTRINSIC_SHARED_ARRAY_BUFFER_PROTOTYPE = 239,
    OSEO_INTRINSIC_SHARED_ARRAY_BUFFER = 240,
    OSEO_INTRINSIC_SHARED_ARRAY_BUFFER_SPECIES = 241,
    OSEO_INTRINSIC_ATOMICS = 242,
    OSEO_INTRINSIC_WEAK_MAP_PROTOTYPE = 243,
    OSEO_INTRINSIC_WEAK_MAP = 244,
    OSEO_INTRINSIC_WEAK_MAP_DELETE = 245,
    OSEO_INTRINSIC_WEAK_MAP_GET = 246,
    OSEO_INTRINSIC_WEAK_MAP_HAS = 247,
    OSEO_INTRINSIC_WEAK_MAP_SET = 248,
    OSEO_INTRINSIC_WEAK_SET_PROTOTYPE = 249,
    OSEO_INTRINSIC_WEAK_SET = 250,
    OSEO_INTRINSIC_WEAK_SET_ADD = 251,
    OSEO_INTRINSIC_WEAK_SET_DELETE = 252,
    OSEO_INTRINSIC_WEAK_SET_HAS = 253,
    OSEO_INTRINSIC_WEAK_REF_PROTOTYPE = 254,
    OSEO_INTRINSIC_WEAK_REF = 255,
    OSEO_INTRINSIC_WEAK_REF_DEREF = 256,
    OSEO_INTRINSIC_FINALIZATION_REGISTRY_PROTOTYPE = 257,
    OSEO_INTRINSIC_FINALIZATION_REGISTRY = 258,
    OSEO_INTRINSIC_FINALIZATION_REGISTRY_REGISTER = 259,
    OSEO_INTRINSIC_FINALIZATION_REGISTRY_UNREGISTER = 260,
    OSEO_INTRINSIC_SYMBOL_FOR = 261,
    OSEO_INTRINSIC_SYMBOL_KEY_FOR = 262,
    OSEO_INTRINSIC_SYMBOL_TO_STRING = 263,
    OSEO_INTRINSIC_SYMBOL_VALUE_OF = 264,
    OSEO_INTRINSIC_SYMBOL_TO_PRIMITIVE = 265,
    OSEO_INTRINSIC_SYMBOL_DESCRIPTION_GETTER = 266,
    OSEO_INTRINSIC_BOOLEAN = 267,
    OSEO_INTRINSIC_BOOLEAN_TO_STRING = 268,
    OSEO_INTRINSIC_BOOLEAN_VALUE_OF = 269,
    OSEO_INTRINSIC_EVAL = 270,
    OSEO_INTRINSIC_FLOAT16_ARRAY_PROTOTYPE = 271,
    OSEO_INTRINSIC_FLOAT16_ARRAY = 272,
    OSEO_INTRINSIC_ESCAPE = 273,
    OSEO_INTRINSIC_UNESCAPE = 274,
    OSEO_INTRINSIC_SUPPRESSED_ERROR_PROTOTYPE = 275,
    OSEO_INTRINSIC_SUPPRESSED_ERROR = 276,
    OSEO_INTRINSIC_DISPOSABLE_STACK_PROTOTYPE = 277,
    OSEO_INTRINSIC_DISPOSABLE_STACK = 278,
    OSEO_INTRINSIC_ASYNC_DISPOSABLE_STACK_PROTOTYPE = 279,
    OSEO_INTRINSIC_ASYNC_DISPOSABLE_STACK = 280,
    OSEO_INTRINSIC_PROCESS = 281,
    OSEO_INTRINSIC_PROCESS_ARGV = 282,
    OSEO_INTRINSIC_PROCESS_ENV = 283,
    OSEO_INTRINSIC_PROCESS_STDOUT = 284,
    OSEO_INTRINSIC_PROCESS_STDERR = 285,
    OSEO_INTRINSIC_PROCESS_FS = 286,
    OSEO_INTRINSIC_PROCESS_EXIT = 287,
    OSEO_INTRINSIC_PROCESS_STDOUT_WRITE = 288,
    OSEO_INTRINSIC_PROCESS_STDERR_WRITE = 289,
    OSEO_INTRINSIC_PROCESS_READ_FILE_SYNC = 290,
    OSEO_INTRINSIC_PROCESS_EXIT_CODE_GET = 291,
    OSEO_INTRINSIC_PROCESS_EXIT_CODE_SET = 292,
    OSEO_INTRINSIC_COUNT = 293,
} OseoIntrinsic;

typedef struct {
    bool configurable;
    bool enumerable;
    /* Meaningless when accessor is true; an accessor descriptor has
     * [[Get]]/[[Set]] instead of [[Writable]]. */
    bool writable;
    bool accessor;
} OseoPropertyAttributes;

typedef struct {
    size_t shape_id;
    size_t slot;
} OseoPropertyCache;

/*
 * One saved abrupt completion of generated code. `kind` is 0 normal,
 * 1 return, 2 throw, and 3 jump; `target` and `depth` name the block
 * and cleanup nesting a jump resumes at, and the remaining fields
 * restore the diagnostic location of a saved throw. The completion's
 * value lives in the owning frame's root slots so the collector traces
 * it. A generator body's records belong to its generator record, so
 * they survive suspension along with the roots they describe.
 */
typedef struct {
    int kind;
    size_t target;
    size_t depth;
    size_t line;
    size_t column;
    const char *source_id;
    size_t source_id_length;
    const char *error_code;
    const char *error_message;
} OseoCompletionRecord;

struct OseoRootFrame {
    OseoRootFrame *previous;
    OseoValue *slots;
    size_t slot_count;
};

/*
 * The clock and wakeup adapter boundary that ADR 0025 accepts from
 * PLAN-NIO.md.
 *
 * The scheduler reads two independent clock domains through this table
 * and waits through it. `monotonic` reports nanoseconds from an
 * adapter-chosen origin that never decrease, and only that domain drives
 * timer deadlines. `real_time` reports milliseconds from the Unix epoch,
 * which may move in either direction and never drives a deadline.
 * `wait` blocks until the monotonic `deadline` passes, or indefinitely
 * when `has_deadline` is false, unless a wakeup arrives first; it may
 * also return early, so a caller rereads the monotonic clock instead of
 * trusting the reason. `wake` is the one operation another thread may
 * call, and wakeups that arrive while nobody waits coalesce into one
 * early return. `describe` names the selected facilities, with NULL for
 * an absent capability, and `close` releases the adapter state once the
 * last waker has stopped.
 *
 * The table carries behavior only. No operation runs JavaScript, owns a
 * job queue, or keeps an executable alive: liveness stays a scheduler
 * query over its own referenced work, and no platform handle crosses
 * this boundary. Synthetic clock and completion commands belong to a
 * deterministic test adapter's own interface, never to this table.
 */
typedef enum {
    OSEO_CLOCK_WAIT_DEADLINE = 0,
    OSEO_CLOCK_WAIT_WAKEUP = 1,
    OSEO_CLOCK_WAIT_FAILED = 2,
} OseoClockWaitResult;

/*
 * The capability record of one clock adapter. `fallback` is true when
 * the adapter selected a recorded fallback for waiting or real time
 * instead of the target's primary facility.
 */
typedef struct {
    const char *backend;
    const char *monotonic;
    const char *real_time;
    const char *wait;
    const char *wakeup;
    bool fallback;
} OseoClockCapabilities;

typedef struct {
    bool (*monotonic)(void *state, uint64_t *nanoseconds);
    bool (*real_time)(void *state, double *milliseconds);
    OseoClockWaitResult (*wait)(
        void *state,
        bool has_deadline,
        uint64_t deadline
    );
    bool (*wake)(void *state);
    void (*describe)(void *state, OseoClockCapabilities *capabilities);
    void (*close)(void *state);
} OseoClockAdapter;

/*
 * Facilities the platform clock adapter treats as unavailable when it
 * opens, as a restricted sandbox or an older kernel would. They exercise
 * the recorded fallback and owned-failure paths at the same selection
 * point a real setup failure reaches; they are not adapter operations.
 */
#define OSEO_CLOCK_RESTRICT_MONOTONIC ((unsigned)1u << 0u)
#define OSEO_CLOCK_RESTRICT_REAL_TIME ((unsigned)1u << 1u)
#define OSEO_CLOCK_RESTRICT_PRIMARY_WAKEUP ((unsigned)1u << 2u)
#define OSEO_CLOCK_RESTRICT_PIPE_WAKEUP ((unsigned)1u << 3u)

/*
 * The realm-owned state of one Realm Record (ADR 0027). A context starts
 * with its initial realm and may create more; each realm has its own
 * intrinsic graph, global object, literal caches, and Math.random state,
 * while the context it belongs to keeps the agent's heap and queues.
 * Generated code never reads these fields: it reaches them through the
 * runtime entry points, which consult the running realm.
 */
typedef struct {
    /* The realm's single intrinsic graph, indexed by OseoIntrinsic. */
    OseoValue intrinsics[OSEO_INTRINSIC_COUNT];
    /*
     * The realm's global this value, which is the [[GlobalThisValue]] a
     * Global Environment Record binds. It is created on first use and
     * permanently rooted afterwards so every Script top-level `this` and
     * every non-strict nullish receiver observe one identity.
     */
    OseoValue global_this;
    /* Private declarative storage, never exposed as global properties. */
    OseoValue global_lexicals;
    /*
     * Realm-local GetTemplateObject cache, which is the realm's
     * [[TemplateMap]]. The private entry layout stays behind this public
     * generated-code boundary.
     */
    void *template_cache;
    size_t template_cache_count;
    size_t template_cache_capacity;
    /*
     * Realm-local ahead-of-time regular expression literal cache. The
     * private entry layout and its addressing stay behind this public
     * generated-code boundary; `capacity` is the table size and `count`
     * is how many of its slots are occupied.
     */
    void *regexp_literal_cache;
    size_t regexp_literal_cache_count;
    size_t regexp_literal_cache_capacity;
    /*
     * The realm's Math.random source. ECMA-262 leaves the strategy to
     * the implementation but requires distinct realms to draw distinct
     * sequences, and this runtime keeps every observable schedule
     * reproducible, so the generator is a xorshift128+ state seeded from
     * the realm's own initialization ordinal rather than host entropy.
     */
    uint64_t random_state[2];
} OseoRealm;

struct OseoContext {
    /* F5-01: at most one live scratch lease across all agent realms. */
    struct OseoPrivateLease *ffi_lease;
    /* F5-07: the thread that initialized the context, which never changes,
     * and whether this context's collector is running. */
    uint64_t ffi_thread;
    bool ffi_collecting;
    /* F5-08: the innermost value record that a native site has lent. */
    struct OseoPrivateRecord *ffi_record;
    const OseoHostScript *host_scripts;
    size_t host_script_count;
    OseoRootFrame *roots;
    OseoHeapObject *objects;
    OseoFunctionDispatcher function_dispatcher;
    OseoGeneratorDispatcher generator_dispatcher;
    OseoValue async_call_capability;
    OseoValue microtask_head;
    OseoValue microtask_tail;
    OseoValue pending_rejections;
    OseoValue pending_rejection_tail;
    /*
     * The initial realm, created with the context, and the running
     * execution context's realm. `realm` points at `initial_realm` or at
     * the record inside the realm heap object `realm_record` names;
     * `realm_record` is undefined exactly while the initial realm runs.
     * Every realm of one context shares its heap, collector, job queues,
     * well-known symbols, and symbol registry (ADR 0027).
     */
    /* Startup strings outlive the context; snapshots are traced intrinsics. */
    int process_argc;
    char **process_argv;
    bool process_has_exit_code;
    int32_t process_exit_code;
    bool process_stdout_closed;
    bool process_stderr_closed;
    OseoRealm initial_realm;
    OseoRealm *realm;
    OseoValue realm_record;
    /* Saved caller realm for result checks; the call scope owns its life. */
    OseoConstructorScope *constructor_scope;
    /*
     * The most recent function activation that is still running, or NULL
     * at top level and in job dispatch. Each record lives in the frame of
     * the call that started it, and the legacy `caller` and `arguments`
     * properties of non-strict functions read the chain (ADR 0034).
     */
    OseoActivation *activation;
    /*
     * The `arguments` and `caller` key strings, created on the first own-key
     * listing of a function that has them and rooted for the context's
     * lifetime, so a listing never allocates them in its copying pass.
     */
    OseoValue legacy_function_keys[2];
    /*
     * The agent's well-known symbols are a separate edition-fixed table
     * that every realm of the context shares.
     */
    OseoValue well_known_symbols[15];
    /*
     * The agent's representatives of GlobalSymbolRegistry entries. The
     * registry itself is process-wide; this open-addressed table, whose
     * empty slots hold undefined, gives each entry one collector-rooted
     * Symbol per context, so `Symbol.for` returns the same heap value on
     * every call in every realm of the context. Identity is the entry, so
     * two contexts' representatives of one entry compare equal wherever a
     * symbol identity rule applies. Registered symbols cannot be
     * collected, which matches their unbounded observable lifetime.
     */
    OseoValue *registered_symbols;
    size_t registered_symbol_count;
    size_t registered_symbol_capacity;
    /* Private stack of active array stringification receivers. */
    void *array_string_stack;
    OseoValue timer_head;
    /*
     * The realm's WaiterList store: every pending `Atomics.waitAsync`
     * waiter in the FIFO order its call added it. The private record
     * layout stays behind this public generated-code boundary.
     */
    OseoValue atomics_waiter_head;
    OseoValue atomics_waiter_tail;
    /*
     * This realm's agent record when `oseo_test262_host_install` or an
     * agent start made it one agent of a multi-agent cluster, and NULL
     * for the only agent of an ordinary program. The private layout stays
     * behind this public generated-code boundary.
     */
    void *agent;
    /* Agent [[CanBlock]], shared by its realms; child contexts start true. */
    bool agent_can_block;
    /* The callback `$262.agent.receiveBroadcast` registered, rooted. */
    OseoValue agent_broadcast_callback;
    /*
     * The table of native operations this agent started, and NULL until
     * the first one is prepared (FFI rollout unit F4-09, ADR 0039). The
     * private layout stays behind this public generated-code boundary;
     * the collector traces the roots its records hold.
     */
    void *ffi_operations;
    /* Collector-owned FIFO of finalization cells ready for a later runtime
     * checkpoint. Collection queues records but never invokes user code. */
    OseoValue finalization_head;
    OseoValue finalization_tail;
    uint64_t next_finalization_order;
    size_t finalization_pending_count;
    /*
     * Exact counts of published records on this context's object list,
     * including unreachable and consumed records until its sweep removes
     * them. Only empty owner-local weak/finalization scans may use these;
     * strong and ephemeron tracing can also visit another context's heap.
     */
    size_t ephemeron_table_count;
    size_t weak_reference_count;
    size_t finalization_registry_count;
    size_t finalization_cell_count;
    /*
     * Native resources whose handles a collection freed while they were
     * open, in the order it freed them. The private record layout stays
     * behind this public generated-code boundary. The collector only
     * appends here, and the owning agent releases the queue outside it.
     */
    void *native_cleanup_head;
    void *native_cleanup_tail;
    /*
     * The current job's KeptAlive set. The private open-addressed layout
     * stays behind this public generated-code boundary; every occupied
     * slot is a strong root until the event loop clears it.
     */
    void *kept_objects;
    size_t kept_object_count;
    size_t kept_object_capacity;
    /*
     * The pending tail call between the PrepareForTailCall site that
     * recorded it and the trampoline that performs it, NULL until the
     * first one. The private record layout stays behind this public
     * generated-code boundary; the collector traces it while a call is
     * pending.
     */
    void *tail_call;
    /*
     * Live short strings this context shares instead of allocating again,
     * NULL until the first one. The private table layout stays behind
     * this public generated-code boundary; its entries are weak, and each
     * collection forgets the strings it frees.
     */
    void *string_table;
    /*
     * The module table a module graph's top-level script installs, NULL
     * for a Script program. The private layout stays behind this public
     * generated-code boundary; the collector traces every entry's values.
     */
    void *module_table;
    const char *source_id;
    size_t source_id_length;
    const char *error_code;
    const char *error_message;
    bool has_diagnostic;
    size_t active_frame_slots;
    size_t call_depth;
    size_t line;
    size_t column;
    size_t guard_hits;
    size_t guard_misses;
    size_t overflow_misses;
    size_t generic_addition_calls;
    size_t next_shape_id;
    size_t allocations;
    size_t allocation_attempts;
    size_t collections;
    size_t rejection_handled_count;
    size_t unhandled_rejection_count;
    /* Shared by this context's realms; child agents copy the main's. */
    OseoUnhandledRejectionPolicy unhandled_rejection_policy;
    /*
     * The realm's clock adapter and its state, NULL until the first
     * clock use opens the platform adapter or an embedder installs one.
     * `clock_origin` is the monotonic reading at the first scheduler
     * clock use, and `clock_milliseconds` is the scheduler time cached
     * for the current task: whole milliseconds elapsed since that origin,
     * read once when a timer turn starts so that every deadline one task
     * computes shares one base.
     */
    const OseoClockAdapter *clock_adapter;
    void *clock_state;
    uint64_t clock_origin;
    unsigned clock_restrictions;
    bool clock_started;
    uint64_t clock_milliseconds;
    uint64_t next_timer_id;
    uint64_t next_timer_order;
    size_t fail_allocation_at;
    bool observe_specialization;
    bool collect_every_safepoint;
};

/* The normalized RegExp flag set, shared by the constructor, the
 * prototype accessors, and the matcher. */
#define OSEO_REGEXP_FLAG_D ((uint16_t)1u << 0u)
#define OSEO_REGEXP_FLAG_G ((uint16_t)1u << 1u)
#define OSEO_REGEXP_FLAG_I ((uint16_t)1u << 2u)
#define OSEO_REGEXP_FLAG_M ((uint16_t)1u << 3u)
#define OSEO_REGEXP_FLAG_S ((uint16_t)1u << 4u)
#define OSEO_REGEXP_FLAG_U ((uint16_t)1u << 5u)
#define OSEO_REGEXP_FLAG_V ((uint16_t)1u << 6u)
#define OSEO_REGEXP_FLAG_Y ((uint16_t)1u << 7u)

/*
 * One matcher instruction opcode.
 *
 * runtime_regexp_matcher.c executes the program these build into and
 * is the runtime's semantic authority for choice order, captures,
 * assertions, and Unicode traversal. The encoding is generated-code
 * ABI because an ahead-of-time literal descriptor supplies a program
 * the build already compiled.
 */
typedef enum {
    OSEO_REGEXP_OP_ACCEPT = 0,
    OSEO_REGEXP_OP_FAIL = 1,
    OSEO_REGEXP_OP_CONSUME = 2,
    OSEO_REGEXP_OP_EDGE = 3,
    OSEO_REGEXP_OP_BOUNDARY = 4,
    OSEO_REGEXP_OP_SAVE = 5,
    OSEO_REGEXP_OP_FORK = 6,
    OSEO_REGEXP_OP_JUMP = 7,
    OSEO_REGEXP_OP_REPEAT = 8,
    OSEO_REGEXP_OP_REPEAT_INIT = 9,
    OSEO_REGEXP_OP_REPEAT_ENTER = 10,
    OSEO_REGEXP_OP_REPEAT_END = 11,
    OSEO_REGEXP_OP_LOOK_START = 12,
    OSEO_REGEXP_OP_LOOK_END = 13,
    OSEO_REGEXP_OP_BACKREFERENCE = 14,
} OseoRegExpOpcode;

/* Per-instruction modifiers. `END_EDGE` distinguishes `$` from `^`. */
#define OSEO_REGEXP_INSTRUCTION_BACKWARD ((uint8_t)0x01u)
#define OSEO_REGEXP_INSTRUCTION_NEGATED ((uint8_t)0x02u)
#define OSEO_REGEXP_INSTRUCTION_GREEDY ((uint8_t)0x04u)
#define OSEO_REGEXP_INSTRUCTION_MULTILINE ((uint8_t)0x08u)
#define OSEO_REGEXP_INSTRUCTION_IGNORE_CASE ((uint8_t)0x10u)
#define OSEO_REGEXP_INSTRUCTION_END_EDGE ((uint8_t)0x20u)

/*
 * One matcher instruction.
 *
 * The four operands are opcode-specific: a set index, a register slot, a
 * program address, or a repetition-bound index. Keeping them uniform
 * makes the program one flat array an ahead-of-time lowering emits
 * without reshaping.
 */
typedef struct {
    uint8_t opcode;
    uint8_t modifiers;
    uint32_t operands[4];
} OseoRegExpInstruction;

/*
 * One quantifier's repetition metadata, held out of line so an
 * instruction stays four 32-bit operands wide. `clear_from` through
 * `clear_to` is the capture register range each iteration resets, which
 * is empty when the quantified atom encloses no capturing group.
 */
typedef struct {
    uint64_t minimum;
    uint64_t maximum;
    uint32_t clear_from;
    uint32_t clear_to;
} OseoRegExpRepeat;

/* One capturing group's optional name, as a span of `name_units`. */
typedef struct {
    uint32_t name_offset;
    uint32_t name_length;
    bool named;
} OseoRegExpCapture;

/*
 * One immutable compiled matcher program.
 *
 * A program built from a dynamic pattern owns every array as a single
 * allocation reachable only through the artifact that holds it, so
 * publication transfers ownership and destruction releases it. A program
 * an ahead-of-time literal descriptor supplies is static generated data
 * the artifact only borrows. The program holds no managed value and no
 * mutable field either way, so equal programs are shared while each
 * evaluation still owns its object identity and `lastIndex`.
 *
 * Register 0 and 1 hold the whole match and registers `2 * index` and
 * `2 * index + 1` hold capturing group `index`. The remaining registers
 * are repetition counters, repetition positions, and lookaround frames.
 */
typedef struct {
    OseoRegExpInstruction *instructions;
    size_t instruction_count;
    /* Concatenated inversion lists; set `index` is the half-open range
     * `set_offsets[index]` through `set_offsets[index + 1]`. */
    uint32_t *set_boundaries;
    uint32_t *set_offsets;
    size_t set_count;
    OseoRegExpRepeat *repeats;
    size_t repeat_count;
    uint16_t *name_units;
    size_t name_unit_count;
    OseoRegExpCapture *captures;
    size_t capture_count;
    size_t registers;
    /*
     * The optional `Canonicalize` table an ahead-of-time descriptor
     * carries. `canonical_characters` ascends, and the character it
     * holds at one position canonicalizes to `canonical_values` at the
     * same position. A program without the table answers from the rule
     * the runtime links, which decides ASCII exactly and refuses a
     * pattern whose sets can reach a class it cannot decide.
     */
    const uint32_t *canonical_characters;
    const uint32_t *canonical_values;
    size_t canonical_count;
    bool unicode_mode;
    bool ignore_case;
    bool has_group_names;
} OseoRegExpProgram;

/*
 * One regular expression literal the build already compiled.
 *
 * The descriptor is immutable generated data: `program` is the matcher
 * artifact `@oseo/compiler` produced for this literal, and `source_units`
 * and `flag_units` are the written pattern and flag text the `source`,
 * `flags`, and `toString` behavior reports. Every evaluation of the
 * literal allocates a fresh object with its own `lastIndex` over one
 * shared artifact, so nothing here is per-evaluation state.
 */
typedef struct {
    const uint16_t *source_units;
    size_t source_length;
    const uint16_t *flag_units;
    size_t flag_length;
    OseoRegExpProgram *program;
    uint16_t flag_mask;
} OseoRegExpLiteral;

/* Private inline primitives used by generated guarded native paths. */
static inline bool oseo_value_is_smi(OseoValue value) {
    return (value & UINT64_C(0x7fff000000000000)) ==
        UINT64_C(0x7ff9000000000000);
}

static inline int64_t oseo_value_unbox_smi(OseoValue value) {
    uint64_t payload = value & UINT64_C(0x0000ffffffffffff);
    if ((payload & UINT64_C(0x0000800000000000)) == 0u) {
        return (int64_t)payload;
    }
    uint64_t magnitude =
        ((~payload) & UINT64_C(0x0000ffffffffffff)) + UINT64_C(1);
    return -(int64_t)magnitude;
}

static inline bool oseo_smi_try_add(
    int64_t left,
    int64_t right,
    int64_t *result
) {
    const int64_t minimum = INT64_C(-140737488355328);
    const int64_t maximum = INT64_C(140737488355327);
    if (left < minimum || left > maximum ||
        right < minimum || right > maximum) {
        return false;
    }
    if ((right > 0 && left > maximum - right) ||
        (right < 0 && left < minimum - right)) {
        return false;
    }
    *result = left + right;
    return true;
}

static inline OseoValue oseo_value_box_smi(int64_t value) {
    return UINT64_C(0x7ff9000000000000) |
        ((uint64_t)value & UINT64_C(0x0000ffffffffffff));
}

void oseo_context_init(
    OseoContext *context,
    const char *source_id,
    size_t source_id_length
);
/* Materializes and returns one realm-owned intrinsic identity. */
OseoResult oseo_intrinsic(OseoContext *context, OseoIntrinsic intrinsic);
void oseo_context_destroy(OseoContext *context);
void oseo_context_fail_allocation_at(OseoContext *context, size_t attempt);
/*
 * Clock boundary operations. `oseo_context_set_clock` installs an adapter
 * before the realm's first clock use and hands its state to the realm,
 * which closes it when the context is destroyed.
 * `oseo_context_restrict_clock` applies OSEO_CLOCK_RESTRICT_* bits to the
 * platform adapter before it opens. `oseo_clock_open` opens the adapter
 * on the realm's own thread and reports whether cross-thread wakeup is
 * available; after it returns, `oseo_clock_wake` may be called from any
 * thread until destruction. `oseo_clock_real_time` reads epoch
 * milliseconds and never touches the scheduler clock.
 */
void oseo_context_set_clock(
    OseoContext *context,
    const OseoClockAdapter *adapter,
    void *state
);
void oseo_context_restrict_clock(
    OseoContext *context,
    unsigned restrictions
);
bool oseo_clock_open(OseoContext *context);
bool oseo_clock_wake(OseoContext *context);
bool oseo_clock_real_time(OseoContext *context, double *milliseconds);
void oseo_clock_capabilities(
    OseoContext *context,
    OseoClockCapabilities *capabilities
);
void oseo_context_clear_language_error(OseoContext *context);
void oseo_context_location(
    OseoContext *context,
    size_t line,
    size_t column
);
void oseo_context_source_location(
    OseoContext *context,
    const char *source_id,
    size_t source_id_length,
    size_t line,
    size_t column
);
void oseo_context_print_error(const OseoContext *context);
void oseo_context_print_thrown(OseoContext *context, OseoValue thrown);
void oseo_context_print_observations(const OseoContext *context);
void oseo_context_set_function_dispatcher(
    OseoContext *context,
    OseoFunctionDispatcher dispatcher
);
void oseo_context_set_generator_dispatcher(
    OseoContext *context,
    OseoGeneratorDispatcher dispatcher
);

OseoResult oseo_call_enter(OseoContext *context);
void oseo_call_leave(OseoContext *context);
OseoResult oseo_frame_enter(OseoContext *context, size_t slot_count);
void oseo_frame_leave(OseoContext *context, size_t slot_count);

void oseo_roots_push(OseoContext *context, OseoRootFrame *frame);
void oseo_roots_pop(OseoContext *context, OseoRootFrame *frame);
OseoResult oseo_roots_allocate(
    OseoContext *context,
    OseoRootFrame *frame,
    size_t slot_count
);
void oseo_roots_release(OseoContext *context, OseoRootFrame *frame);
void oseo_collect(OseoContext *context);

OseoValue oseo_undefined(void);
OseoValue oseo_uninitialized(void);
OseoResult oseo_read_binding(OseoContext *context, OseoValue value);
OseoResult oseo_write_immutable_binding(OseoContext *context);
OseoValue oseo_null(void);
OseoValue oseo_boolean(bool value);
OseoValue oseo_number(double value);
bool oseo_to_boolean(OseoValue value);

/* Capture the native invocation before any user code can observe process. */
void oseo_process_start(OseoContext *context, int argc, char **argv);
/* Flush streams and select the normal-completion exit status. */
int oseo_process_finish(OseoContext *context);
/* Compiler-owned builtin export lookup; arguments are module/export indexes. */
OseoResult oseo_builtin_export(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);

OseoResult oseo_string_from_units(
    OseoContext *context,
    const uint16_t *units,
    size_t length
);
OseoResult oseo_environment_create(OseoContext *context, size_t slot_count);
OseoResult oseo_environment_clone(
    OseoContext *context,
    OseoValue environment
);
OseoResult oseo_environment_get(
    OseoContext *context,
    OseoValue environment,
    size_t index
);
OseoResult oseo_environment_set(
    OseoContext *context,
    OseoValue environment,
    size_t index,
    OseoValue value
);
OseoResult oseo_cell_create(OseoContext *context, OseoValue value);
/*
 * A hidden cell standing for one unresolvable global reference. The
 * compiler emits it for a name no realm binding resolves, so reading the
 * cell throws exactly the ReferenceError GetValue produces for an
 * unresolvable Reference. `message` is a generated static string naming
 * that reference and must outlive the program; nothing writes the cell.
 */
OseoResult oseo_unresolvable_cell_create(
    OseoContext *context,
    const char *message
);
/* A statically selected native operation's operands and source position.
 * first/second are environment slot/binding ID for a read, object/key slots
 * for a property get, and input slot/unused for key conversion. output is
 * the destination root slot. All slots belong to the caller's rooted frame.
 * A null source_id preserves the current source identity, like
 * oseo_context_location. This record does not select an operation. */
typedef struct {
    size_t output, first, second;
    const char *source_id;
    size_t source_id_length, line, column;
} OseoGeneratedOperation;

bool oseo_generated_binding_read_at(
    OseoContext *context, OseoValue *roots,
    const OseoGeneratedOperation *operation, OseoResult *result
);
void oseo_generated_property_key_at(
    OseoContext *context, OseoValue *roots,
    const OseoGeneratedOperation *operation, OseoResult *result
);
void oseo_generated_property_get_at(
    OseoContext *context, OseoValue *roots,
    const OseoGeneratedOperation *operation, OseoResult *result
);
void oseo_generated_operation_location(
    OseoContext *context, const OseoGeneratedOperation *operation
);

/* Generated operation compositions keep result and root stores in the archive.
 * A false binding-read result means environment lookup failed, before the
 * cell read and output store; a cell's throw still reaches the MIR handler. */
bool oseo_generated_binding_read(
    OseoContext *context, OseoValue environment, size_t index,
    OseoResult *result, OseoValue *output
);
void oseo_generated_property_key(
    OseoContext *context, OseoValue input,
    OseoResult *result, OseoValue *output
);
void oseo_generated_property_get(
    OseoContext *context, OseoValue object, OseoValue key,
    OseoResult *result, OseoValue *output
);

OseoResult oseo_cell_get(OseoContext *context, OseoValue cell);
OseoResult oseo_cell_initialize(
    OseoContext *context,
    OseoValue cell,
    OseoValue value
);
OseoResult oseo_cell_set(
    OseoContext *context,
    OseoValue cell,
    OseoValue value
);
OseoResult oseo_module_namespace_create(
    OseoContext *context,
    OseoValue environment,
    size_t count,
    const uint16_t *const *names,
    const size_t *name_lengths,
    const size_t *binding_ids
);
/*
 * GlobalDeclarationInstantiation's binding creation for one Script.
 * Lexical names are checked for restricted non-configurable global
 * properties before any mutation. Each var or function entry then
 * preserves an existing property or creates a writable, enumerable,
 * non-configurable own property whose storage is the binding cell in
 * `environment`. A preserved property remains ordinary object storage;
 * its environment cell retains the object and key so reads and writes
 * continue to observe inherited properties, deletion, accessors, and
 * descriptor changes. The caller passes names in ECMA-262 creation order,
 * and the cells must already exist. Module code never calls this; it adds no
 * global object property. The line and column tables locate the matching
 * declarations so a failed global-record check reports the declaration it
 * rejected. An entry that `web_legacy_functions` marks, which may be NULL
 * when none is, is an Annex B.3.2.2 block-level function name: it skips the
 * checks that reject a declaration, and creation leaves its cell detached
 * from the global object when a lexical binding holds the name or the
 * object is not extensible and lacks the property. Successive calls do not
 * retain the Global Environment Record's [[VarNames]] or declarative names,
 * so multi-Script realm sequencing remains outside this ABI. The realm also
 * installs every admitted intrinsic global,
 * the standard `Infinity`, `NaN`, and `undefined` value properties, and the
 * writable, non-enumerable, configurable `globalThis` property that binds
 * the global object to itself.
 */
OseoResult oseo_global_object_create(
    OseoContext *context,
    OseoValue environment,
    size_t lexical_count,
    const uint16_t *const *lexical_names,
    const size_t *lexical_name_lengths,
    const size_t *lexical_lines,
    const size_t *lexical_columns,
    size_t binding_count,
    const uint16_t *const *names,
    const size_t *name_lengths,
    const size_t *binding_lines,
    const size_t *binding_columns,
    const size_t *binding_ids,
    const bool *function_declarations,
    const bool *web_legacy_functions
);
/*
 * SetMutableBinding for a binding the global object also exposes as a
 * property. It writes the cell unless [[DefineOwnProperty]] made that
 * property non-writable, in which case the assignment fails the way the
 * equivalent property assignment fails: with a TypeError in strict code
 * and silently outside it.
 */
/* Resolve an identifier against persistent Script lexicals, then globals. */
OseoResult oseo_global_environment(OseoContext *context, OseoValue key);
/* Publish validated Script lexical cells from a fresh Script environment. */
OseoResult oseo_script_lexicals_install(
    OseoContext *context, OseoValue environment, size_t count,
    const uint16_t *const *names, const size_t *lengths,
    const size_t *ids, const bool *mutable_bindings
);

OseoResult oseo_global_binding_set(
    OseoContext *context,
    OseoValue cell,
    OseoValue value,
    bool strict
);
/*
 * Initializes a newly created global binding, but preserves the value of an
 * existing global object property whose cell was reused during declaration
 * instantiation.
 */
OseoResult oseo_global_binding_initialize(
    OseoContext *context,
    OseoValue cell,
    OseoValue value
);
/* Initializes or replaces a permitted global function declaration. */
OseoResult oseo_global_function_initialize(
    OseoContext *context,
    OseoValue cell,
    OseoValue value
);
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
);
/*
 * `oseo_function_create` for a function whose code is non-strict. Such a
 * function can be reported as another function's legacy `caller`, and a
 * non-strict OSEO_FUNCTION_ORDINARY function also gets the own `caller`
 * and `arguments` properties that ADR 0034 defines.
 */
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
);
/** Retains the original ECMAScript source text for callable reflection. */
OseoResult oseo_function_set_source(
    OseoContext *context,
    OseoValue function_value,
    const uint16_t *source_units,
    size_t source_length
);
OseoResult oseo_function_environment(
    OseoContext *context,
    OseoValue function
);
OseoResult oseo_function_code_id(
    OseoContext *context,
    OseoValue function,
    size_t *code_id
);
OseoResult oseo_unknown_function(OseoContext *context, size_t code_id);
OseoResult oseo_call_function(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * EvaluateCall for a call in tail position, after its arguments are
 * evaluated. A value that is not callable throws here, in the calling
 * frame, exactly as `oseo_call_function` would. Otherwise the call is
 * recorded with the running realm and OSEO_STATUS_TAIL_CALL is returned;
 * the generated body releases its roots and returns that result, and the
 * enclosing `oseo_call_function` or `oseo_call_complete` performs the
 * call. The arguments are copied, so they may live in the caller's
 * frame.
 */
OseoResult oseo_tail_call(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * `oseo_tail_call` from a derived class constructor body. The `this`
 * binding cell travels with the call, and once the chain completes
 * normally the trampoline applies the derived constructor result rules
 * to its value in the realm that made the call.
 */
OseoResult oseo_tail_call_derived(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue this_cell
);
/*
 * The host intrinsics a generated body may call in tail position without
 * a callable value of their own. The calling frame is discarded before
 * each intrinsic, including `clearTimeout`, as PrepareForTailCall
 * requires even when the target runs no user code or allocation.
 */
typedef enum {
    OSEO_TAIL_HOST_CONSOLE_LOG = 1,
    OSEO_TAIL_HOST_SET_TIMEOUT = 2,
    OSEO_TAIL_HOST_CLEAR_TIMEOUT = 3,
} OseoTailHost;
/*
 * `oseo_tail_call` for one host intrinsic: the arguments are copied and
 * the intrinsic runs as the next trampoline step, in the realm that made
 * the call. `clearTimeout` uses its first argument or undefined when
 * absent, ignores extra arguments after their evaluation, and preserves
 * the direct intrinsic's numeric-handle-only contract and undefined result.
 */
OseoResult oseo_tail_host_call(
    OseoContext *context,
    OseoTailHost host,
    size_t argument_count,
    const OseoValue *arguments
);
/* `oseo_tail_host_call` from a derived class constructor body. */
OseoResult oseo_tail_host_call_derived(
    OseoContext *context,
    OseoTailHost host,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue this_cell
);
/*
 * Completes a direct call of a generated function body: a result with
 * OSEO_STATUS_TAIL_CALL performs the recorded calls, and any other result
 * is returned unchanged.
 */
OseoResult oseo_call_complete(OseoContext *context, OseoResult result);
/*
 * Creates one suspended generator for a call to `callee`. The record
 * owns `slot_count` collector-traced root slots and `completion_count`
 * saved completion records, so the generator body's frame survives every
 * suspension. The generator's [[Prototype]] is the function's
 * `prototype` object when that is an object, and null otherwise.
 */
OseoResult oseo_generator_create(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t slot_count,
    size_t completion_count
);
/*
 * The generator record's stable interior pointers and saved state.
 * Generated body code reacquires each on entry; the collector never
 * moves a generator, so the pointers stay valid across safepoints.
 */
OseoValue *oseo_generator_slots(OseoValue generator);
OseoCompletionRecord *oseo_generator_completions(OseoValue generator);
OseoValue oseo_generator_callee(OseoValue generator);
OseoValue oseo_generator_receiver(OseoValue generator);
OseoValue oseo_generator_sent(OseoValue generator);
size_t oseo_generator_resume_point(OseoValue generator);
/*
 * How the pending resumption delivers `sent`. A normal resumption
 * continues at the suspension's resume block; a return resumption leaves
 * the body from the suspension point, so generated code branches to the
 * block that runs the enclosing `finally` and iterator-close chain; a
 * throw resumption raises `sent` at the suspension point. The prototype
 * throw methods deliver a throw resumption to either body kind, and an
 * awaited rejection delivers one to an asynchronous body.
 */
#define OSEO_GENERATOR_RESUME_NEXT ((size_t)0u)
#define OSEO_GENERATOR_RESUME_RETURN ((size_t)1u)
#define OSEO_GENERATOR_RESUME_THROW ((size_t)2u)
size_t oseo_generator_resume_kind(OseoValue generator);
/*
 * What a pending suspension asked its driver for. A yield leaves an
 * iteration step; an await leaves an operand the driver settles before
 * it resumes the body, and no consumer observes it. Only an asynchronous
 * generator body suspends to await.
 */
#define OSEO_GENERATOR_SUSPEND_YIELD ((size_t)0u)
#define OSEO_GENERATOR_SUSPEND_AWAIT ((size_t)1u)
/*
 * Records the block that the next resumption continues at and marks the
 * generator suspended. Generated code calls this immediately before
 * leaving a body with a yielded or awaited value. `result_object` is
 * true when that value already is a complete iterator result object, as
 * it is for a synchronous `yield*`, which forwards the inner iterator's
 * own result unchanged.
 */
void oseo_generator_suspend(
    OseoContext *context,
    OseoValue generator,
    size_t resume_point,
    bool result_object,
    size_t suspend_reason
);
/*
 * %GeneratorPrototype%.next: resumes a suspended generator with `sent`
 * and returns a fresh { value, done } object. A completed generator
 * returns { undefined, true } without entering the body, and a running
 * one throws a TypeError.
 */
OseoResult oseo_generator_next(
    OseoContext *context,
    OseoValue generator,
    OseoValue sent
);
/*
 * %GeneratorPrototype%.return: resumes a suspended generator with a
 * return completion so every enclosing `finally` and iterator close in
 * the body runs, then returns a fresh { value, done } object. A body
 * that yields again from a `finally` reports { yielded, false }. A
 * generator suspended at its start or already completed returns
 * { value, true } without entering the body, and a running one throws a
 * TypeError. `IteratorClose` reaches this through the `return` method.
 */
OseoResult oseo_generator_return(
    OseoContext *context,
    OseoValue generator,
    OseoValue value
);
/*
 * %GeneratorPrototype%.throw: resumes a suspended generator with a
 * throw completion. An unstarted or completed generator completes
 * immediately and re-throws the value. A running generator throws a
 * TypeError.
 */
OseoResult oseo_generator_throw(
    OseoContext *context,
    OseoValue generator,
    OseoValue value
);
/*
 * %AsyncGeneratorPrototype%.next, .return, and .throw. Each enqueues one
 * AsyncGeneratorRequest and returns its promise immediately: the step
 * runs only while the queue's head owns it, so a call that arrives while
 * the body is running or awaiting waits its turn instead of reaching a
 * running body. A completed generator reports { undefined, true } from
 * `next`, awaits the value it reports done from `return`, and rejects
 * from `throw`. A receiver that is not an asynchronous generator rejects
 * with a TypeError rather than throwing it.
 */
OseoResult oseo_async_generator_next(
    OseoContext *context,
    OseoValue generator,
    OseoValue sent
);
OseoResult oseo_async_generator_return(
    OseoContext *context,
    OseoValue generator,
    OseoValue value
);
OseoResult oseo_async_generator_throw(
    OseoContext *context,
    OseoValue generator,
    OseoValue reason
);
/*
 * Starts the hidden traced frame of an ordinary asynchronous function, or
 * converts an abrupt parameter prologue into its returned rejection.
 */
OseoResult oseo_async_function_start(
    OseoContext *context,
    OseoValue frame
);
OseoResult oseo_async_function_reject(
    OseoContext *context,
    OseoValue reason
);
OseoResult oseo_argument_list_create(OseoContext *context);
OseoResult oseo_argument_list_append(
    OseoContext *context,
    OseoValue list,
    OseoValue value
);
OseoResult oseo_argument_list_view(
    OseoContext *context,
    OseoValue list,
    size_t *count,
    const OseoValue **arguments
);
OseoResult oseo_function_prototype(
    OseoContext *context,
    OseoValue function
);
OseoResult oseo_constructor_result(
    OseoContext *context,
    OseoValue returned,
    OseoValue receiver
);
OseoResult oseo_constructor_receiver(
    OseoContext *context,
    OseoValue prototype
);
/*
 * Links a derived class to its `extends` operand. `heritage` must be
 * null or a constructor whose `prototype` is an object or null;
 * otherwise this throws a TypeError. On success the constructor's
 * [[Prototype]] becomes `heritage` and the class `prototype` object's
 * [[Prototype]] becomes the parent's `prototype`, so static and instance
 * lookups both walk into the parent. A null heritage leaves both null,
 * which is what an ordinary function's [[Prototype]] already is here,
 * and leaves `super()` with no constructor to reach.
 */
OseoResult oseo_class_heritage(
    OseoContext *context,
    OseoValue constructor,
    OseoValue heritage
);
/*
 * Appends one instance field to a class constructor's [[Fields]]: the
 * key the class body evaluated and the closure that produces the value,
 * or `undefined` for a field declared without an initializer. Fields
 * are recorded in class-body order and run in that order.
 */
OseoResult oseo_class_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue key,
    OseoValue initializer
);
/*
 * Creates one Private Name. Identity is the allocation itself, so a
 * class body evaluated twice produces names that never match and an
 * instance of one evaluation fails the other's brand check.
 */
OseoResult oseo_private_name_create(OseoContext *context);
/*
 * Replace one lexical cell and initialize it to a fresh private identity.
 * All intermediate roots live only until this bounded operation returns;
 * closures from earlier evaluations retain their original cells.
 */
OseoResult oseo_private_name_bind(
    OseoContext *context,
    OseoValue environment,
    size_t binding_id
);
/*
 * Appends one private field to a class constructor's element list: the
 * private name and the closure that produces the value, or `undefined`
 * for a field declared without an initializer.
 */
OseoResult oseo_class_private_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue initializer
);
/* Which half of a private element one class body definition supplies. */
typedef enum {
    OSEO_PRIVATE_METHOD = 0,
    OSEO_PRIVATE_GETTER = 1,
    OSEO_PRIVATE_SETTER = 2,
} OseoPrivateMethodKind;
/*
 * Appends one private method or accessor half to a class constructor's
 * element list. A getter and a setter recorded under the same private
 * name merge into the one accessor element that name reaches, whichever
 * order the class body defines them in.
 */
OseoResult oseo_class_private_method_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue value,
    OseoPrivateMethodKind kind
);
/*
 * Installs one static private method or accessor half directly on
 * the class constructor. A getter and setter under the same private
 * name merge into one accessor element, whichever order defines them.
 */
OseoResult oseo_class_static_private_method_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue value,
    OseoPrivateMethodKind kind
);
/*
 * PrivateGet: the value `object` carries under one private name. A
 * field or method element yields its value, an accessor element runs
 * its getter against the object, and an object whose class never
 * installed the element throws a TypeError, because a private name
 * cannot be an absent property key.
 */
OseoResult oseo_private_get(
    OseoContext *context,
    OseoValue object,
    OseoValue name
);
/*
 * PrivateBrandCheck: reports whether `object` carries an element under
 * one private name. An object with another brand returns false. A
 * non-object operand throws a TypeError.
 */
OseoResult oseo_private_in(
    OseoContext *context,
    OseoValue object,
    OseoValue name
);
/*
 * PrivateSet: replaces the value `object` carries under one private
 * name and reports the assigned value. Only a field element and an
 * accessor element with a setter accept a write; a method element, a
 * getter-only accessor, and an object without the element all throw a
 * TypeError.
 */
OseoResult oseo_private_set(
    OseoContext *context,
    OseoValue object,
    OseoValue name,
    OseoValue value
);
/*
 * InitializeInstanceElements: installs `constructor`'s recorded private
 * methods and accessors on `instance`, then runs its field
 * initializers in class-body order. Each public field result becomes an
 * own writable, enumerable, configurable data property and each private
 * field result becomes a private element. Every initializer is called
 * with the instance as its receiver and no arguments, and an abrupt
 * completion stops the remaining elements.
 */
OseoResult oseo_initialize_instance_elements(
    OseoContext *context,
    OseoValue constructor,
    OseoValue instance
);
/*
 * DefineField with a class constructor as the receiver, which is how a
 * `static` field is initialized. The initializer, or `undefined` for a
 * field declared without one, is called with the constructor as its
 * receiver and no arguments, and the result becomes an own writable,
 * enumerable, configurable data property of the constructor.
 */
OseoResult oseo_class_static_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue key,
    OseoValue initializer
);
/*
 * The same definition for a `static #name` field, whose result becomes
 * a private element the constructor itself carries rather than a
 * property. A private reference whose lexical environment resolves the
 * name reaches it only when its selected object has that element.
 */
OseoResult oseo_class_static_private_field_define(
    OseoContext *context,
    OseoValue constructor,
    OseoValue name,
    OseoValue initializer
);
/*
 * Records one class element's [[HomeObject]]: the class prototype
 * object for an instance element and the constructor for a static one.
 * A value that is not a function is ignored, because only a function
 * carries the slot.
 */
void oseo_bind_home_object(OseoValue function, OseoValue home);
/*
 * Captures an arrow function's lexical execution context. The receiver
 * is already supplied to function creation; this adds the enclosing
 * function's home object and super-constructor context plus new.target.
 */
void oseo_bind_arrow_context(
    OseoValue function,
    OseoValue enclosing,
    OseoValue new_target
);
/*
 * GetSuperBase: the [[Prototype]] of the running function's home
 * object, where a `super` property reference starts its lookup. A
 * function without a home object, or a home object without a prototype,
 * yields a nullish value that the reference itself rejects, so this
 * reports no completion of its own.
 */
OseoValue oseo_super_base(OseoValue callee);
/*
 * A `super.x` read. The lookup starts at `base` while a getter runs
 * against `receiver`, which is the `this` of the class element holding
 * the reference.
 */
OseoResult oseo_super_get(
    OseoContext *context,
    OseoValue base,
    OseoValue key,
    OseoValue receiver
);
/*
 * A `super.x = v` write, which is Set with a receiver distinct from the
 * object the lookup walks. A setter found on `base` or its prototype
 * chain runs against `receiver`; otherwise the assignment creates or
 * updates an own property of `receiver` and never reaches a setter that
 * only `receiver`'s own chain would find. A read-only property on
 * either side reports a TypeError in strict code and is ignored
 * otherwise.
 */
OseoResult oseo_super_set(
    OseoContext *context,
    OseoValue base,
    OseoValue key,
    OseoValue value,
    OseoValue receiver,
    bool strict
);
/*
 * The `delete` evaluation's rejection of a `super` property reference.
 * The receiver and the key expression have already been evaluated and
 * the key was deliberately not converted, so this only raises the
 * ReferenceError that step and reports no normal completion.
 */
OseoResult oseo_super_property_delete(OseoContext *context);
/*
 * GetSuperConstructor: the running constructor's own [[Prototype]],
 * read before the `super(...)` arguments are evaluated, 13.3.7.1 step 3.
 * It never throws; the value may be any object or undefined.
 */
OseoResult oseo_super_constructor(
    OseoContext *context,
    OseoValue callee
);
/*
 * SuperCall step 5: throws a TypeError when the value GetSuperConstructor
 * read is not a constructor, which is how `class C extends null {}`
 * rejects `super()`. It runs after the arguments are evaluated, so an
 * argument side effect is observed even when the call then throws.
 */
OseoResult oseo_super_constructor_check(
    OseoContext *context,
    OseoValue parent
);
/*
 * SuperCall's OrdinaryCreateFromConstructor: the receiver the super
 * constructor's [[Construct]] starts from, taken from the running
 * constructor's new target. The `prototype` read is a real Get when the
 * super constructor is an ordinary or base class constructor, whose
 * clause performs it at this position, and the synthetic slot when it
 * is a built-in, whose clause performs its own Get later. The result is
 * undefined when the super constructor is itself derived, because that
 * clause creates no receiver at all.
 */
OseoResult oseo_super_constructor_receiver(
    OseoContext *context,
    OseoValue parent,
    OseoValue new_target
);
/*
 * BindThisValue. A derived constructor's `this` cell starts
 * uninitialized, so a second `super()` in the same invocation throws a
 * ReferenceError rather than replacing the receiver.
 */
OseoResult oseo_bind_this(
    OseoContext *context,
    OseoValue cell,
    OseoValue value
);
/*
 * A derived constructor's completion value. An object stands as
 * written, `undefined` yields the bound `this` and therefore throws a
 * ReferenceError when `super()` never ran, and any other value is a
 * TypeError.
 */
OseoResult oseo_derived_constructor_result(
    OseoContext *context,
    OseoValue returned,
    OseoValue cell
);
OseoResult oseo_array_create(OseoContext *context, size_t length);
/*
 * Append operations are for monotonic generated array accumulation. The
 * array must not already own the property named by its current length.
 */
OseoResult oseo_array_append(
    OseoContext *context,
    OseoValue array,
    OseoValue value
);
OseoResult oseo_array_append_hole(
    OseoContext *context,
    OseoValue array
);
/*
 * Returns the frozen template object for one generated parse site, creating
 * its frozen raw array and realm-local cache entry on first evaluation.
 */
OseoResult oseo_template_object(
    OseoContext *context,
    const void *site,
    size_t count,
    const uint16_t *const *cooked,
    const size_t *cooked_lengths,
    const bool *cooked_defined,
    const uint16_t *const *raw,
    const size_t *raw_lengths
);
/*
 * Evaluates one ahead-of-time compiled regular expression literal.
 *
 * The descriptor is compiled generated data, so no pattern is parsed or
 * compiled here. The realm keeps one immutable matcher artifact per
 * descriptor and this returns a fresh RegExp object over it whose own
 * `lastIndex` starts at zero, which is what keeps repeated evaluation of
 * one literal from sharing observable state.
 */
OseoResult oseo_regexp_literal(
    OseoContext *context,
    const OseoRegExpLiteral *literal
);
OseoResult oseo_object_create(OseoContext *context, OseoValue prototype);
OseoResult oseo_object_literal_create(OseoContext *context);
/*
 * CreateUnmappedArgumentsObject (10.4.4.6) for one admitted function
 * invocation that is strict, has a non-simple parameter list, or both.
 * Indexed properties snapshot the call arguments and `length` records
 * their count; `callee` is the non-configurable poisoned accessor whose
 * [[Get]] and [[Set]] are both %ThrowTypeError%, so the object never
 * exposes the running function. A non-strict function with a simple
 * parameter list instead calls oseo_mapped_arguments_create, which is
 * the only shape that keeps `callee` an ordinary data property.
 */
OseoResult oseo_arguments_create(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * Creates the mapped arguments exotic object (10.4.4.7) for one
 * admitted non-strict function invocation whose parameter list is
 * simple. Indexed properties snapshot the call arguments the same way
 * oseo_arguments_create does; `mapped_indices` then names, in
 * ascending order, the `mapped_count` indices that alias their
 * parameter's own binding cell in `environment`, keyed by
 * `mapped_binding_ids` at the same position. `length` and `callee`
 * match the unmapped object's own attributes and values.
 */
OseoResult oseo_mapped_arguments_create(
    OseoContext *context,
    OseoValue environment,
    OseoValue callee,
    size_t argument_count,
    const OseoValue *arguments,
    const size_t *mapped_indices,
    const size_t *mapped_binding_ids,
    size_t mapped_count
);
/* ToObject: retain objects; box primitives; reject null and undefined. */
OseoResult oseo_to_object(OseoContext *context, OseoValue value);
OseoResult oseo_require_object_coercible(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_require_delete_object_coercible(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_object_rest(
    OseoContext *context,
    OseoValue source,
    size_t excluded_count,
    const OseoValue *excluded_keys
);
OseoResult oseo_object_spread(
    OseoContext *context,
    OseoValue target,
    OseoValue source
);
OseoResult oseo_property_key(OseoContext *context, OseoValue value);
OseoResult oseo_object_define(
    OseoContext *context,
    OseoValue object,
    OseoValue key,
    OseoValue value,
    OseoPropertyAttributes attributes
);
/*
 * Defines an accessor property descriptor, generalizing
 * PropertyDefinitionEvaluation for an object literal getter or setter
 * clause (has_getter xor has_setter, attributes always
 * {true, true, false, true}) and Object.defineProperty's accessor
 * descriptors (either slot present, explicit attributes). When the
 * existing own property is already an accessor, an absent slot is
 * preserved from it; otherwise, including when converting an existing
 * data property, an absent slot starts undefined. attributes.accessor
 * must be true and attributes.writable is ignored.
 */
OseoResult oseo_object_define_accessor(
    OseoContext *context,
    OseoValue object,
    OseoValue key,
    OseoValue getter,
    OseoValue setter,
    bool has_getter,
    bool has_setter,
    OseoPropertyAttributes attributes
);
OseoResult oseo_object_delete(
    OseoContext *context,
    OseoValue object,
    OseoValue key,
    bool strict
);
OseoResult oseo_object_get(
    OseoContext *context,
    OseoValue object,
    OseoValue key
);
bool oseo_value_is_object(OseoValue value);
bool oseo_property_cache_matches(
    OseoValue object,
    const OseoPropertyCache *cache
);
OseoValue oseo_property_cache_load(
    OseoValue object,
    const OseoPropertyCache *cache
);
void oseo_property_cache_update(
    OseoValue object,
    OseoValue key,
    OseoPropertyCache *cache
);
OseoResult oseo_object_has_own(
    OseoContext *context,
    OseoValue object,
    OseoValue key
);
OseoResult oseo_object_set(
    OseoContext *context,
    OseoValue object,
    OseoValue key,
    OseoValue value,
    bool strict
);
OseoResult oseo_object_set_prototype(
    OseoContext *context,
    OseoValue object,
    OseoValue prototype
);
/** Implements the object-literal prototype setter while leaving the existing
 * object prototype mutation path authoritative for object and null values. */
OseoResult oseo_object_literal_set_prototype(
    OseoContext *context,
    OseoValue object,
    OseoValue prototype
);
OseoResult oseo_object_builtin_create(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_object_builtin_define_property(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_object_builtin_get_own_property_descriptor(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_object_builtin_keys(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_object_builtin_set_prototype_of(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * EnumerateObjectProperties (14.7.5.9), the only consumer of which is a
 * for-in head. It is not the iterator protocol: acquisition reads no
 * `Symbol.iterator` and no `next` method, no step runs user code, and
 * the record is never closed, so an abrupt head target or body leaves
 * the loop without a cleanup call.
 *
 * `oseo_enumerate_get` reports `done` for a nullish subject and leaves
 * `record` undefined, which is the break completion
 * ForIn/OfHeadEvaluation returns before ToObject runs.
 * `oseo_enumerate_next` reports `done` once every own and inherited
 * enumerable string key has been reported at most once.
 */
OseoResult oseo_enumerate_get(
    OseoContext *context,
    OseoValue subject,
    OseoValue *record,
    bool *done
);
OseoResult oseo_enumerate_next(
    OseoContext *context,
    OseoValue record,
    OseoValue *key,
    bool *done
);
/*
 * Acquire a synchronous iterator and read its next property once.
 * On success, result.value is the iterator and *next_method is the
 * captured value, which need not be callable. Getter errors propagate
 * during acquisition; callability is checked when stepping.
 * next_method points to a caller-owned output slot. On a normal return,
 * no allocation occurs between storing the captured value and returning.
 * Root the returned iterator and captured value before any subsequent
 * allocation, suspension, or step.
 */
OseoResult oseo_iterator_get(
    OseoContext *context,
    OseoValue iterable,
    OseoValue *next_method
);
/*
 * Step with the captured next value without rereading the property.
 * The caller must keep next_method rooted throughout each call; this
 * helper roots the iterator and result values, but not that captured
 * method. Keep *value rooted if it must survive later allocations.
 */
OseoResult oseo_iterator_next(
    OseoContext *context,
    OseoValue iterator,
    OseoValue next_method,
    OseoValue *value,
    bool *done
);
OseoResult oseo_iterator_close(
    OseoContext *context,
    OseoValue iterator,
    bool from_error
);
/*
 * The DisposeCapability of one `using` or `await using` scope (ADR 0017
 * cleanup region). `create` makes an empty capability, and `add` performs
 * AddDisposableResource for one declared value and returns that value.
 * `dispose` runs DisposeResources synchronously from the pending
 * completion, given whether it is a throw and its value; it throws only
 * when a dispose method failed, with that error or a SuppressedError
 * chain, and otherwise lets the region resume its own completion.
 *
 * The asynchronous form runs in the generated frame (ADR 0011). `begin`
 * starts DisposeResources and stops at its first Await; while `awaiting`
 * answers true, generated code awaits `await_value` and passes the
 * settlement to `continue`, which runs to the next Await or the end.
 * `result` then reports the final completion the way `dispose` does. A
 * scope that holds no resource finishes inside `begin` without awaiting.
 */
OseoResult oseo_dispose_scope_create(OseoContext *context, bool async);
OseoResult oseo_dispose_scope_add(
    OseoContext *context,
    OseoValue scope,
    OseoValue value,
    bool async
);
OseoResult oseo_dispose_scope_dispose(
    OseoContext *context,
    OseoValue scope,
    bool throwing,
    OseoValue completion
);
OseoResult oseo_dispose_scope_begin(
    OseoContext *context,
    OseoValue scope,
    bool throwing,
    OseoValue completion
);
OseoResult oseo_dispose_scope_awaiting(OseoContext *context, OseoValue scope);
OseoResult oseo_dispose_scope_await_value(
    OseoContext *context,
    OseoValue scope
);
OseoResult oseo_dispose_scope_continue(
    OseoContext *context,
    OseoValue scope,
    bool fulfilled,
    OseoValue value
);
OseoResult oseo_dispose_scope_result(OseoContext *context, OseoValue scope);
/*
 * Acquire an asynchronous iterator through Symbol.asyncIterator, or wrap
 * a synchronous iterator when that method is absent. On success, direct
 * async acquisition captures a callable next_method. The sync fallback
 * returns a wrapper and the arbitrary, possibly non-callable next value
 * captured by oseo_iterator_get.
 * next_method must point to a caller-owned output slot rooted before
 * entry: the fallback allocates its wrapper after writing that slot.
 * Keep the returned iterator and captured value rooted across later
 * allocations, suspension, and steps. The step and close entry points
 * accept either iterator form; steps await results and report value
 * and done through their output parameters.
 */
OseoResult oseo_async_iterator_get(
    OseoContext *context,
    OseoValue iterable,
    OseoValue *next_method
);
OseoResult oseo_async_iterator_next(
    OseoContext *context,
    OseoValue iterator,
    OseoValue next_method,
    OseoValue *value,
    bool *done
);
/*
 * Start one asynchronous iterator step without draining jobs. The returned
 * value is the operand of the generated traced-frame Await, which owns the
 * step's sole PromiseResolve. The settled result is inspected through
 * oseo_async_iterator_result after the frame resumes.
 */
OseoResult oseo_async_iterator_next_start(
    OseoContext *context,
    OseoValue iterator,
    OseoValue next_method
);
OseoResult oseo_async_iterator_result(
    OseoContext *context,
    OseoValue settled,
    bool value_only,
    bool value_when_done,
    OseoValue iterator,
    bool throw_on_value_only,
    OseoValue *value,
    bool *done
);
OseoResult oseo_async_iterator_close(
    OseoContext *context,
    OseoValue iterator,
    bool from_error
);
/*
 * Start and finish AsyncIteratorClose around a traced-frame suspension.
 * `needs_await` is false when no asynchronous return result exists.
 * The saved throw mode preserves an in-flight throw. `skip_validation`
 * is always false: a wrapped synchronous iterator resolves its promise
 * with a result object whose inherited `then` may fulfill it with a
 * primitive, so every awaited close result is validated.
 */
OseoResult oseo_async_iterator_close_start(
    OseoContext *context,
    OseoValue iterator,
    bool from_error,
    OseoValue *skip_validation,
    bool *needs_await
);
OseoResult oseo_async_iterator_close_result(
    OseoContext *context,
    OseoValue settled,
    bool ignore_result,
    bool skip_validation
);
/*
 * One `yield*` delegation step over a normal resumption: call the
 * iterator record's captured next method with `sent`, then read `done`
 * and `value` from the result. Unlike oseo_iterator_next, `value`
 * receives IteratorValue even when the result is done, because the
 * delegating expression reports that value as its own.
 */
OseoResult oseo_iterator_delegate_next(
    OseoContext *context,
    OseoValue iterator,
    OseoValue next_method,
    OseoValue sent,
    OseoValue *value,
    bool *done
);
/*
 * One `yield*` delegation step over a return resumption: read the
 * iterator's `return` method and, when it exists, call it with `sent`
 * and report the result's `done` and `value`. An iterator with no
 * `return` method reports done with `sent` itself, which is the return
 * completion the delegating body then leaves through.
 */
OseoResult oseo_iterator_delegate_return(
    OseoContext *context,
    OseoValue iterator,
    OseoValue sent,
    OseoValue *value,
    bool *done
);
/*
 * One `yield*` delegation step over a throw resumption: read the
 * iterator's `throw` method and, when it exists, call it with `sent`
 * and report the result's `done` and `value`. An iterator with no
 * `throw` method closes the iterator and throws a TypeError.
 */
OseoResult oseo_iterator_delegate_throw(
    OseoContext *context,
    OseoValue iterator,
    OseoValue sent,
    OseoValue *value,
    bool *done
);
/*
 * The three delegation steps a `yield*` inside an asynchronous generator
 * takes. Each awaits the inner iterator's result before reading `done`
 * and `value`, and each accepts either an asynchronous iterator or the
 * wrapper `oseo_async_iterator_get` builds over a synchronous one.
 *
 * A return step over an iterator with no `return` method reports done
 * with `sent`, which is the return completion the delegating body then
 * leaves through. A throw step over an iterator with no `throw` method
 * closes that iterator and reports a TypeError, because the delegating
 * body has no way to deliver the throw completion it received.
 */
OseoResult oseo_async_iterator_delegate_next(
    OseoContext *context,
    OseoValue iterator,
    OseoValue next_method,
    OseoValue sent,
    OseoValue *value,
    bool *done
);
OseoResult oseo_async_iterator_delegate_return(
    OseoContext *context,
    OseoValue iterator,
    OseoValue sent,
    OseoValue *value,
    bool *done
);
OseoResult oseo_async_iterator_delegate_throw(
    OseoContext *context,
    OseoValue iterator,
    OseoValue reason,
    OseoValue *value,
    bool *done
);
/*
 * Start asynchronous yield-delegation steps without draining jobs. Each
 * returned value is the operand of the generated traced-frame Await, which
 * owns the step's sole PromiseResolve. `value_only` is true only when a
 * native asynchronous iterator has no `return` method and that Await directly
 * consumes the delivered completion value.
 */
OseoResult oseo_async_iterator_delegate_next_start(
    OseoContext *context,
    OseoValue iterator,
    OseoValue next_method,
    OseoValue sent,
    OseoValue *value_only
);
OseoResult oseo_async_iterator_delegate_return_start(
    OseoContext *context,
    OseoValue iterator,
    OseoValue sent,
    OseoValue *value_only
);
OseoResult oseo_async_iterator_delegate_throw_start(
    OseoContext *context,
    OseoValue iterator,
    OseoValue reason,
    OseoValue *value_only
);
OseoResult oseo_error_intrinsic(OseoContext *context, OseoErrorKind kind);
OseoResult oseo_symbol_intrinsic(OseoContext *context);
/*
 * ResolveThisBinding for a this environment whose [[ThisMode]] is
 * global. A nullish receiver resolves to the realm's global this value,
 * which this call creates on first use and then keeps permanently
 * rooted. Other receivers go through ToObject in the running callee realm:
 * an object retains its identity and a primitive gets a fresh branded box.
 * Generated non-strict function entries call this once before parameters
 * and retain the result as their receiver, including across suspension.
 * Script top level reaches the global value through its undefined receiver.
 * The global value is an ordinary extensible object
 * whose own properties include the standard value properties, its own
 * `globalThis` self reference, and the var-scoped bindings
 * `oseo_global_object_create` installed for the running Script.
 */
OseoResult oseo_this_value(OseoContext *context, OseoValue receiver);
OseoResult oseo_negate(OseoContext *context, OseoValue value);
OseoResult oseo_typeof(OseoContext *context, OseoValue value);
OseoResult oseo_bigint_literal(
    OseoContext *context,
    const char *digits,
    uint32_t radix
);
OseoResult oseo_to_number(OseoContext *context, OseoValue value);
OseoResult oseo_to_numeric(OseoContext *context, OseoValue value);
OseoResult oseo_numeric_one(OseoContext *context, OseoValue value);
OseoResult oseo_to_string(OseoContext *context, OseoValue value);
OseoResult oseo_bitwise_not(OseoContext *context, OseoValue value);
OseoResult oseo_add(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_subtract(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_multiply(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_divide(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_remainder(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_exponentiate(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_bitwise_and(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_bitwise_or(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_bitwise_xor(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_shift_left(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_shift_right(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_shift_right_unsigned(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_strict_equal(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_loose_equal(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_not_loose_equal(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_has_property(
    OseoContext *context,
    OseoValue key,
    OseoValue object_value
);
OseoResult oseo_instanceof(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_not_strict_equal(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_less_than(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_less_equal(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_greater_than(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_greater_equal(
    OseoContext *context,
    OseoValue left,
    OseoValue right
);
OseoResult oseo_console_log(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * Installs a module graph's table and performs Evaluate on its entry,
 * returning the entry's top-level capability promise. The arguments are
 * the entry index, the module count, and per module its evaluator, a
 * top-level await flag of 0 or 1, its namespace object or undefined, its
 * requested module count, and the requested module indices in source
 * order. An entry index equal to the module count installs the table
 * without evaluating any module and returns undefined, for a Script
 * whose `import()` calls are the only requests.
 */
OseoResult oseo_module_graph_evaluate(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * EvaluateImportCall for one static-specifier `import()` whose target is
 * the module table entry named by the single argument. Returns a new
 * promise from the current realm's intrinsic %Promise%; the target is
 * linked and evaluated only in a later job.
 */
OseoResult oseo_module_import(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * Performs Evaluate on one installed module table entry and returns its
 * cycle root's top-level capability promise, creating it when absent.
 */
OseoResult oseo_module_evaluate(OseoContext *context, size_t module_index);

OseoResult oseo_promise_resolve(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_promise_all(
    OseoContext *context,
    OseoValue iterable
);
OseoResult oseo_promise_resolve_into(
    OseoContext *context,
    OseoValue promise,
    OseoValue value
);
OseoResult oseo_promise_reject_into(
    OseoContext *context,
    OseoValue promise,
    OseoValue reason
);
OseoResult oseo_promise_then(
    OseoContext *context,
    OseoValue promise,
    OseoValue on_fulfilled,
    OseoValue on_rejected
);
OseoResult oseo_promise_async_call(
    OseoContext *context,
    OseoValue execution
);
OseoResult oseo_promise_await_then(
    OseoContext *context,
    OseoValue promise,
    OseoValue on_fulfilled
);
OseoResult oseo_promise_finally(
    OseoContext *context,
    OseoValue promise,
    OseoValue on_finally
);
OseoPromiseState oseo_promise_state(OseoValue promise);
OseoResult oseo_promise_result(
    OseoContext *context,
    OseoValue promise
);
OseoResult oseo_jobs_drain(OseoContext *context);
OseoResult oseo_rejection_checkpoint(OseoContext *context);
OseoResult oseo_set_timeout(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_clear_timeout(
    OseoContext *context,
    OseoValue handle
);
OseoResult oseo_entry_task_checkpoint(
    OseoContext *context,
    OseoResult completion
);
OseoResult oseo_event_loop_run(
    OseoContext *context,
    OseoValue entry_promise
);

/*
 * One literal run of an agent source template. The units are the cooked
 * UTF-16 text between two numeric holes.
 */
typedef struct {
    const uint16_t *units;
    size_t length;
} OseoAgentSegment;

/*
 * The generated evaluation of one agent Script: it installs the program's
 * dispatchers on an agent realm the runtime already initialized, evaluates
 * the Script, and runs that agent's event loop, returning the completion.
 */
typedef OseoResult (*OseoAgentEntry)(OseoContext *context);

/*
 * One agent program compiled ahead of time from a `$262.agent.start`
 * source template. `segments` holds `segment_count` literal runs with one
 * numeric hole between each adjacent pair; `$262.agent.start` evaluates
 * this program when its source text is exactly those runs around decimal
 * integer or BigInt literals, and each hole's value is what
 * `oseo_agent_hole` reads.
 */
typedef struct {
    const OseoAgentSegment *segments;
    size_t segment_count;
    OseoAgentEntry entry;
    const char *source_id;
    size_t source_id_length;
} OseoAgentProgram;

/*
 * Makes this realm the main agent of a new agent cluster and installs the
 * test262 host object `$262`, whose `agent` property starts the listed
 * agent programs. Generated code calls it once, after the dispatchers are
 * set and before the Script evaluates. The table is static generated data
 * that must outlive the process's agents.
 */
OseoResult oseo_test262_host_install(
    OseoContext *context,
    const OseoAgentProgram *programs,
    size_t program_count
);
/*
 * The value of one numeric hole of the running agent program: the Number
 * or, for a literal with the `n` suffix, the BigInt its source text held.
 */
OseoResult oseo_agent_hole(OseoContext *context, size_t index);
/*
 * Sets an agent program function's source text: `run_count` literal runs
 * with, between each adjacent pair, the literal text the running agent's
 * start source held at hole `holes[i]`, so reflection reads the source the
 * agent was started with.
 */
OseoResult oseo_agent_function_set_source(
    OseoContext *context,
    OseoValue function_value,
    const OseoAgentSegment *runs,
    size_t run_count,
    const size_t *holes
);

#endif

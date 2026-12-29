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

#ifndef OSEO_RUNTIME_INTERNAL_H
#define OSEO_RUNTIME_INTERNAL_H

/*
 * Package-private representations and helpers shared by the Oseo
 * C runtime translation units. Generated C and direct native
 * fixtures include oseo_runtime.h only; nothing outside
 * @oseo/runtime-c may include this header.
 */

#include "oseo_runtime.h"
#include "runtime_private_string.h"

/* F5-01: synchronous scratch storage. The adapter validates all arguments
 * before borrowing. No allocation, reentry or escape during a borrow.
 */
#include "runtime_private_lease.h"

OseoResult oseo_internal_ffi_lease_acquire(
    OseoContext *, OseoPrivateLease *, unsigned width, size_t capacity);
OseoPrivateLease *oseo_internal_ffi_lease_lookup(
    OseoContext *, OseoValue token, unsigned width);
bool oseo_internal_ffi_lease_fits(
    const OseoPrivateLease *, OseoLeaseAccess, size_t count);
void *oseo_internal_ffi_lease_borrow(
    OseoPrivateLease *, OseoLeaseAccess, size_t count);
bool oseo_internal_ffi_lease_finish(
    OseoPrivateLease *, double reported);

/* F5-07: reverse entries. A registered native site calls one private entry
 * through the constant that its generated adapter defines:
 *
 *     OSEO_FFI_HOOK_SITE(text);
 *     OseoHookResult r = oseo_ffi_site_text(context, values, count, lease);
 *
 * The call takes and returns no address. End every borrow of the lease
 * before it, borrow again after it, and keep the lease alive and untouched
 * during it. `values` are rooted for the call; root a managed result before
 * the next safepoint.
 */
typedef enum {
    /* The contract holds. `value` or `length` has the result. */
    OSEO_HOOK_NORMAL,
    /* `value` was thrown, or the context holds a fatal diagnostic. */
    OSEO_HOOK_THROW,
    /* The entry returned the declared failure numbered `failure`. */
    OSEO_HOOK_DECLINED,
    /* The caller is another thread or the collector. The entry did not run
     * and the context was not touched, so no diagnostic explains it. */
    OSEO_HOOK_REFUSED,
} OseoHookStatus;

typedef struct {
    OseoHookStatus status;
    unsigned failure;
    /* Elements of a writable lease that hold the output. */
    size_t length;
    OseoValue value;
} OseoHookResult;

typedef OseoHookResult (*OseoHookEntry)(
    OseoContext *, const OseoValue *values, size_t count, OseoPrivateLease *);

#define OSEO_FFI_HOOK_SITE(name) extern const OseoHookEntry oseo_ffi_site_##name

typedef enum {
    OSEO_HOOK_VALUE, OSEO_HOOK_NUMBER, OSEO_HOOK_STATUS
} OseoHookResultKind;

/* The registered contract. `access` is idle when no lease is declared. */
typedef struct {
    size_t values;
    unsigned width;
    OseoLeaseAccess access;
    OseoHookResultKind result;
    unsigned failures;
} OseoHookContract;

typedef struct {
    OseoRootFrame frame;
    OseoPrivateLease *lease;
} OseoHookCall;

/* A nonzero number that no other thread of the process ever has. */
uint64_t oseo_internal_ffi_hook_thread(void);
bool oseo_internal_ffi_hook_enter(
    OseoContext *, const OseoHookContract *, OseoHookCall *, OseoValue *roots,
    const OseoValue *values, size_t count, OseoPrivateLease *,
    OseoHookResult *refused);
OseoHookResult oseo_internal_ffi_hook_leave(
    OseoContext *, const OseoHookContract *, OseoHookCall *, OseoResult);

/* The lender's half of an adopted lease, called only by the two above. */
bool oseo_internal_ffi_lease_lendable(
    const OseoContext *, const OseoPrivateLease *, unsigned width);
OseoValue oseo_internal_ffi_lease_lend(
    OseoPrivateLease *, const OseoRootFrame *hook, OseoLeaseAccess);
void oseo_internal_ffi_lease_reclaim(
    OseoPrivateLease *, OseoLeaseAccess, size_t length);

/* F5-08: rooted value records. A native site lends declared values to the
 * entry that its hook calls:
 *
 *     OSEO_FFI_RECORD(fields);
 *     OseoPrivateRecord record = {0};
 *     if (!oseo_internal_ffi_record_lend(context, &record,
 *             &oseo_ffi_record_fields, values, count, answer, &token,
 *             &result)) return result;
 *     result = oseo_ffi_site_name(context, &token, 1u, NULL);
 *     oseo_internal_ffi_record_reclaim(&record);
 *
 * Push no root frame between the first call and the hook, and lend one
 * record to each hook call. A record that lends fewer slots than its layout
 * declares has only those. A managed result is unrooted after the hook
 * returns, and may be rooted before or after the record is reclaimed.
 */
#include "runtime_private_record.h"

typedef struct OseoPrivateRecord OseoPrivateRecord;

/* Receives the entry's value for one key slot while the call is running.
 * The value is rooted by the entry and the slots by the record. A throw
 * reaches the entry unchanged. */
typedef OseoResult (*OseoRecordAnswer)(
    OseoContext *, const OseoPrivateRecord *, size_t index, OseoValue value);

struct OseoPrivateRecord {
    OseoContext *owner;
    /* The record of the call that this one reentered from. */
    OseoPrivateRecord *outer;
    const OseoRecordLayout *layout;
    /* `count` declared slots, then the token and the realm. */
    OseoRootFrame frame;
    size_t count;
    OseoRecordAnswer answer;
    OseoPrivateRecordView *view;
    /* An entry opens a record once, even after its view is released. */
    bool adopted;
};

/* False leaves the outcome in the last argument and lends nothing. */
bool oseo_internal_ffi_record_lend(
    OseoContext *, OseoPrivateRecord *, const OseoRecordLayout *,
    const OseoValue *values, size_t count, OseoRecordAnswer,
    OseoValue *token, OseoHookResult *refused);
OseoValue oseo_internal_ffi_record_slot(
    const OseoPrivateRecord *, size_t index);
void oseo_internal_ffi_record_reclaim(OseoPrivateRecord *);

#include <stdatomic.h>
#include <string.h>

#define OSEO_CANONICAL_NAN UINT64_C(0x7ff8000000000000)
/* 2^53 - 1, the largest integer ToIndex admits. */
#define OSEO_INDEX_LIMIT 9007199254740991.0
#define OSEO_MAX_CALL_DEPTH ((size_t)256u)
/* Node.js and Deno expose this V8 UTF-16 string ceiling. */
#define OSEO_MAX_STRING_LENGTH ((size_t)536870888u)
#define OSEO_PAYLOAD_MASK UINT64_C(0x0000ffffffffffff)
#define OSEO_TAG_SHIFT 48u
#define OSEO_TAG_SMI UINT64_C(1)
#define OSEO_TAG_UNDEFINED UINT64_C(2)
#define OSEO_TAG_NULL UINT64_C(3)
#define OSEO_TAG_BOOLEAN UINT64_C(4)
#define OSEO_TAG_HEAP UINT64_C(5)
#define OSEO_TAG_UNINITIALIZED UINT64_C(6)
#define OSEO_SMI_MIN INT64_C(-140737488355328)
#define OSEO_SMI_MAX INT64_C(140737488355327)
#define OSEO_UNHANDLED_THROW_MESSAGE "Unhandled JavaScript throw."
/*
 * The rejection checkpoint's host-policy diagnostic. The exit reporter
 * keeps it for every rejection reason, so an unhandled rejection reads
 * the same whether its reason is an error instance or any other value.
 */
#define OSEO_UNHANDLED_REJECTION_MESSAGE "Unhandled promise rejection."

/*
 * Runtime-owned functions use disjoint, fixed-width code ranges. A
 * component may add entries inside its range without renumbering any
 * other component or extending one shared sequence.
 */
#define OSEO_BUILTIN_CODE_RANGE_SIZE ((size_t)256u)
#define OSEO_BUILTIN_CODE_RANGE_LAST(index) \
    (SIZE_MAX - (index) * OSEO_BUILTIN_CODE_RANGE_SIZE)
#define OSEO_BUILTIN_CODE_RANGE_FIRST(index) \
    (OSEO_BUILTIN_CODE_RANGE_LAST(index) - \
     (OSEO_BUILTIN_CODE_RANGE_SIZE - 1u))

#define OSEO_PROMISE_CODE_ID_RANGE_INDEX ((size_t)0u)
#define OSEO_PROMISE_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_PROMISE_CODE_ID_RANGE_INDEX)
#define OSEO_PROMISE_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_PROMISE_CODE_ID_RANGE_INDEX)
#define OSEO_PROMISE_RESOLVE_CODE_ID OSEO_PROMISE_CODE_ID_RANGE_LAST
#define OSEO_PROMISE_REJECT_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 1u)
#define OSEO_PROMISE_THEN_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 2u)
#define OSEO_PROMISE_CATCH_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 3u)
#define OSEO_PROMISE_FINALLY_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 4u)
#define OSEO_PROMISE_AGGREGATE_FULFILL_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 5u)
#define OSEO_PROMISE_AGGREGATE_REJECT_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 6u)
#define OSEO_PROMISE_FINALLY_FULFILL_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 7u)
#define OSEO_PROMISE_FINALLY_REJECT_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 8u)
#define OSEO_PROMISE_FINALLY_CONTINUE_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 9u)
#define OSEO_PROMISE_CONSTRUCTOR_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 10u)
#define OSEO_PROMISE_STATIC_RESOLVE_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 11u)
#define OSEO_PROMISE_STATIC_REJECT_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 12u)
#define OSEO_PROMISE_WITH_RESOLVERS_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 13u)
#define OSEO_PROMISE_TRY_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 14u)
#define OSEO_PROMISE_SPECIES_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 15u)
/* GetCapabilitiesExecutor: the anonymous executor NewPromiseCapability
 * hands to an arbitrary constructor so it can capture that
 * constructor's resolving functions. */
#define OSEO_PROMISE_CAPABILITY_EXECUTOR_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 16u)
#define OSEO_PROMISE_ALL_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 17u)
#define OSEO_PROMISE_RACE_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 18u)
#define OSEO_PROMISE_ALL_SETTLED_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 19u)
#define OSEO_PROMISE_ANY_CODE_ID \
    (OSEO_PROMISE_CODE_ID_RANGE_LAST - 20u)

#define OSEO_ERROR_CODE_ID_RANGE_INDEX ((size_t)1u)
#define OSEO_ERROR_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ERROR_CODE_ID_RANGE_INDEX)
#define OSEO_ERROR_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ERROR_CODE_ID_RANGE_INDEX)
/*
 * Error constructor code IDs occupy one contiguous block indexed by
 * OseoErrorKind from the top of the error component's range.
 */
#define OSEO_ERROR_KIND_COUNT ((size_t)9u)
#define OSEO_ERROR_CONSTRUCT_LAST_CODE_ID OSEO_ERROR_CODE_ID_RANGE_LAST
#define OSEO_ERROR_CONSTRUCT_FIRST_CODE_ID \
    (OSEO_ERROR_CODE_ID_RANGE_LAST - (OSEO_ERROR_KIND_COUNT - 1u))
#define OSEO_ERROR_TO_STRING_CODE_ID \
    (OSEO_ERROR_CODE_ID_RANGE_LAST - OSEO_ERROR_KIND_COUNT)
#define OSEO_ERROR_IS_ERROR_CODE_ID \
    (OSEO_ERROR_CODE_ID_RANGE_LAST - OSEO_ERROR_KIND_COUNT - 1u)

#define OSEO_SYMBOL_CODE_ID_RANGE_INDEX ((size_t)2u)
#define OSEO_SYMBOL_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_SYMBOL_CODE_ID_RANGE_INDEX)
#define OSEO_SYMBOL_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_SYMBOL_CODE_ID_RANGE_INDEX)
#define OSEO_SYMBOL_CONSTRUCT_CODE_ID OSEO_SYMBOL_CODE_ID_RANGE_LAST
#define OSEO_SYMBOL_FOR_CODE_ID \
    (OSEO_SYMBOL_CODE_ID_RANGE_LAST - 1u)
#define OSEO_SYMBOL_KEY_FOR_CODE_ID \
    (OSEO_SYMBOL_CODE_ID_RANGE_LAST - 2u)
#define OSEO_SYMBOL_TO_STRING_CODE_ID \
    (OSEO_SYMBOL_CODE_ID_RANGE_LAST - 3u)
#define OSEO_SYMBOL_VALUE_OF_CODE_ID \
    (OSEO_SYMBOL_CODE_ID_RANGE_LAST - 4u)
#define OSEO_SYMBOL_TO_PRIMITIVE_CODE_ID \
    (OSEO_SYMBOL_CODE_ID_RANGE_LAST - 5u)
#define OSEO_SYMBOL_DESCRIPTION_GETTER_CODE_ID \
    (OSEO_SYMBOL_CODE_ID_RANGE_LAST - 6u)

#define OSEO_ITERATOR_CODE_ID_RANGE_INDEX ((size_t)3u)
#define OSEO_ITERATOR_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ITERATOR_CODE_ID_RANGE_INDEX)
#define OSEO_ITERATOR_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ITERATOR_CODE_ID_RANGE_INDEX)
#define OSEO_ARRAY_VALUES_CODE_ID OSEO_ITERATOR_CODE_ID_RANGE_LAST
#define OSEO_ARRAY_ITERATOR_NEXT_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 1u)
#define OSEO_ITERATOR_SELF_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 2u)
#define OSEO_ASYNC_FROM_SYNC_FULFILL_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 3u)
#define OSEO_ASYNC_FROM_SYNC_REJECT_CLOSE_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 4u)
#define OSEO_ITERATOR_CONSTRUCTOR_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 5u)
#define OSEO_ITERATOR_FROM_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 6u)
#define OSEO_WRAP_FOR_VALID_ITERATOR_NEXT_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 7u)
#define OSEO_WRAP_FOR_VALID_ITERATOR_RETURN_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 8u)
#define OSEO_ITERATOR_CONSTRUCTOR_GETTER_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 9u)
#define OSEO_ITERATOR_CONSTRUCTOR_SETTER_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 10u)
#define OSEO_ITERATOR_TAG_GETTER_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 11u)
#define OSEO_ITERATOR_TAG_SETTER_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 12u)
/* The five lazy iterator helper methods and the two
 * %IteratorHelperPrototype% methods every helper object they return
 * shares. */
#define OSEO_ITERATOR_MAP_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 13u)
#define OSEO_ITERATOR_FILTER_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 14u)
#define OSEO_ITERATOR_TAKE_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 15u)
#define OSEO_ITERATOR_DROP_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 16u)
#define OSEO_ITERATOR_FLAT_MAP_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 17u)
#define OSEO_ITERATOR_HELPER_NEXT_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 18u)
#define OSEO_ITERATOR_HELPER_RETURN_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 19u)
#define OSEO_ARRAY_KEYS_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 20u)
#define OSEO_ARRAY_ENTRIES_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 21u)
/* The six eager iterator helper methods. They drain the record they
 * capture instead of returning a helper object, so they need no state
 * beyond the loop that reads it. */
#define OSEO_ITERATOR_REDUCE_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 22u)
#define OSEO_ITERATOR_TO_ARRAY_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 23u)
#define OSEO_ITERATOR_FOR_EACH_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 24u)
#define OSEO_ITERATOR_SOME_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 25u)
#define OSEO_ITERATOR_EVERY_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 26u)
#define OSEO_ITERATOR_FIND_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 27u)
#define OSEO_STRING_PROTOTYPE_ITERATOR_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 28u)
#define OSEO_STRING_ITERATOR_NEXT_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 29u)
#define OSEO_ITERATOR_CONCAT_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 30u)
#define OSEO_ITERATOR_ZIP_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 31u)
#define OSEO_ITERATOR_ZIP_KEYED_CODE_ID \
    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 32u)

#define OSEO_GENERATOR_CODE_ID_RANGE_INDEX ((size_t)4u)
#define OSEO_GENERATOR_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_GENERATOR_CODE_ID_RANGE_INDEX)
#define OSEO_GENERATOR_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_GENERATOR_CODE_ID_RANGE_INDEX)
#define OSEO_GENERATOR_NEXT_CODE_ID OSEO_GENERATOR_CODE_ID_RANGE_LAST
#define OSEO_GENERATOR_RETURN_CODE_ID \
    (OSEO_GENERATOR_CODE_ID_RANGE_LAST - 1u)
#define OSEO_GENERATOR_THROW_CODE_ID \
    (OSEO_GENERATOR_CODE_ID_RANGE_LAST - 2u)
#define OSEO_ASYNC_ITERATOR_SELF_CODE_ID \
    (OSEO_GENERATOR_CODE_ID_RANGE_LAST - 3u)
/* %AsyncGeneratorFunction%. The intrinsic exists so the asynchronous
 * generator prototype chain and its `constructor` links are complete,
 * but reaching its [[Call]] or [[Construct]] means source text became
 * known only at run time, which ADR 0016 keeps outside the profile. The
 * frontend rejects every dynamic source form it can see, so this entry
 * point reports the same boundary for the one reference a property chain
 * can still reach. */
#define OSEO_ASYNC_GENERATOR_FUNCTION_CODE_ID \
    (OSEO_GENERATOR_CODE_ID_RANGE_LAST - 4u)
/* %GeneratorFunction% and %AsyncFunction%. Both exist for the same
 * reason %AsyncGeneratorFunction% does: the prototype chain a generator
 * function, an asynchronous function, and a generator object expose
 * through Object.getPrototypeOf ends at a real constructor whose
 * `constructor` and `prototype` links close. Reaching either one's
 * [[Call]] or [[Construct]] still means source text became known only at
 * run time, which ADR 0016 keeps outside the profile. */
#define OSEO_GENERATOR_FUNCTION_CODE_ID \
    (OSEO_GENERATOR_CODE_ID_RANGE_LAST - 5u)
#define OSEO_ASYNC_FUNCTION_CODE_ID \
    (OSEO_GENERATOR_CODE_ID_RANGE_LAST - 6u)

#define OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_INDEX ((size_t)5u)
#define OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_INDEX)
#define OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_INDEX)
#define OSEO_ASYNC_GENERATOR_NEXT_CODE_ID \
    OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST
#define OSEO_ASYNC_GENERATOR_RETURN_CODE_ID \
    (OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST - 1u)
#define OSEO_ASYNC_GENERATOR_THROW_CODE_ID \
    (OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST - 2u)
/* The two reactions one asynchronous generator await installs on the
 * operand it suspended with. Each carries the generator in slot 0 of its
 * own environment and resumes the body with the settled value. */
#define OSEO_ASYNC_GENERATOR_FULFILL_CODE_ID \
    (OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST - 3u)
#define OSEO_ASYNC_GENERATOR_REJECT_CODE_ID \
    (OSEO_ASYNC_GENERATOR_CODE_ID_RANGE_LAST - 4u)

#define OSEO_ARRAY_CODE_ID_RANGE_INDEX ((size_t)6u)
#define OSEO_ARRAY_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ARRAY_CODE_ID_RANGE_INDEX)
#define OSEO_ARRAY_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ARRAY_CODE_ID_RANGE_INDEX)
#define OSEO_ARRAY_PUSH_CODE_ID OSEO_ARRAY_CODE_ID_RANGE_LAST
#define OSEO_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 1u)
#define OSEO_ARRAY_FROM_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 2u)
#define OSEO_ARRAY_IS_ARRAY_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 3u)
#define OSEO_ARRAY_OF_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 4u)
#define OSEO_ARRAY_SPECIES_GETTER_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 5u)
#define OSEO_ARRAY_EVERY_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 7u)
#define OSEO_ARRAY_FOR_EACH_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 8u)
#define OSEO_ARRAY_SOME_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 9u)
#define OSEO_ARRAY_FILTER_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 10u)
#define OSEO_ARRAY_MAP_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 11u)
#define OSEO_ARRAY_CONCAT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 12u)
#define OSEO_ARRAY_FLAT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 13u)
#define OSEO_ARRAY_FLAT_MAP_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 14u)
#define OSEO_ARRAY_JOIN_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 15u)
#define OSEO_ARRAY_SLICE_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 16u)
#define OSEO_ARRAY_TO_LOCALE_STRING_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 17u)
#define OSEO_ARRAY_TO_STRING_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 18u)
#define OSEO_ARRAY_SORT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 19u)
#define OSEO_ARRAY_TO_SORTED_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 20u)
#define OSEO_ARRAY_REDUCE_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 21u)
#define OSEO_ARRAY_REDUCE_RIGHT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 22u)
#define OSEO_ARRAY_AT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 23u)
#define OSEO_ARRAY_INCLUDES_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 24u)
#define OSEO_ARRAY_INDEX_OF_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 25u)
#define OSEO_ARRAY_LAST_INDEX_OF_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 26u)
#define OSEO_ARRAY_POP_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 27u)
#define OSEO_ARRAY_SHIFT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 28u)
#define OSEO_ARRAY_UNSHIFT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 29u)
#define OSEO_ARRAY_SPLICE_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 30u)
#define OSEO_ARRAY_FILL_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 31u)
#define OSEO_ARRAY_COPY_WITHIN_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 32u)
#define OSEO_ARRAY_REVERSE_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 33u)
#define OSEO_ARRAY_FIND_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 34u)
#define OSEO_ARRAY_FIND_INDEX_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 35u)
#define OSEO_ARRAY_FIND_LAST_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 36u)
#define OSEO_ARRAY_FIND_LAST_INDEX_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 37u)
#define OSEO_ARRAY_TO_REVERSED_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 38u)
#define OSEO_ARRAY_TO_SPLICED_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 39u)
#define OSEO_ARRAY_WITH_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 40u)
#define OSEO_ARRAY_FROM_ASYNC_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 41u)
/* The two reactions every Await of one Array.fromAsync call installs.
 * Both share that call's state environment and resume its closure with
 * the settled value. */
#define OSEO_ARRAY_FROM_ASYNC_FULFILL_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 42u)
#define OSEO_ARRAY_FROM_ASYNC_REJECT_CODE_ID \
    (OSEO_ARRAY_CODE_ID_RANGE_LAST - 43u)

#define OSEO_ARGUMENTS_CODE_ID_RANGE_INDEX ((size_t)7u)
#define OSEO_ARGUMENTS_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ARGUMENTS_CODE_ID_RANGE_INDEX)
#define OSEO_ARGUMENTS_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ARGUMENTS_CODE_ID_RANGE_INDEX)
/* %ThrowTypeError%. CreateUnmappedArgumentsObject installs it as both
 * the [[Get]] and the [[Set]] of the arguments object's non-configurable
 * `callee`, so every read or write of that property throws a TypeError
 * instead of exposing the running function. */
#define OSEO_THROW_TYPE_ERROR_CODE_ID \
    OSEO_ARGUMENTS_CODE_ID_RANGE_LAST

#define OSEO_FUNCTION_CODE_ID_RANGE_INDEX ((size_t)8u)
#define OSEO_FUNCTION_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_FUNCTION_CODE_ID_RANGE_INDEX)
#define OSEO_FUNCTION_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_FUNCTION_CODE_ID_RANGE_INDEX)
#define OSEO_FUNCTION_PROTOTYPE_CODE_ID OSEO_FUNCTION_CODE_ID_RANGE_LAST
#define OSEO_FUNCTION_CONSTRUCTOR_CODE_ID \
    (OSEO_FUNCTION_CODE_ID_RANGE_LAST - 1u)
#define OSEO_FUNCTION_APPLY_CODE_ID \
    (OSEO_FUNCTION_CODE_ID_RANGE_LAST - 2u)
#define OSEO_FUNCTION_BIND_CODE_ID \
    (OSEO_FUNCTION_CODE_ID_RANGE_LAST - 3u)
#define OSEO_FUNCTION_CALL_CODE_ID \
    (OSEO_FUNCTION_CODE_ID_RANGE_LAST - 4u)
#define OSEO_FUNCTION_TO_STRING_CODE_ID \
    (OSEO_FUNCTION_CODE_ID_RANGE_LAST - 5u)
#define OSEO_FUNCTION_HAS_INSTANCE_CODE_ID \
    (OSEO_FUNCTION_CODE_ID_RANGE_LAST - 6u)

#define OSEO_OBJECT_CODE_ID_RANGE_INDEX ((size_t)9u)
#define OSEO_OBJECT_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_OBJECT_CODE_ID_RANGE_INDEX)
#define OSEO_OBJECT_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_OBJECT_CODE_ID_RANGE_INDEX)
#define OSEO_OBJECT_CONSTRUCTOR_CODE_ID OSEO_OBJECT_CODE_ID_RANGE_LAST
#define OSEO_OBJECT_HAS_OWN_PROPERTY_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 1u)
#define OSEO_OBJECT_IS_PROTOTYPE_OF_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 2u)
#define OSEO_OBJECT_PROPERTY_IS_ENUMERABLE_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 3u)
#define OSEO_OBJECT_TO_STRING_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 4u)
#define OSEO_OBJECT_TO_LOCALE_STRING_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 5u)
#define OSEO_OBJECT_VALUE_OF_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 6u)
#define OSEO_OBJECT_GET_PROTOTYPE_OF_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 7u)
#define OSEO_OBJECT_IS_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 8u)
#define OSEO_OBJECT_SET_PROTOTYPE_OF_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 9u)
#define OSEO_OBJECT_PRIMITIVE_WRAPPER_METHOD_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 10u)
#define OSEO_OBJECT_CREATE_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 11u)
#define OSEO_OBJECT_DEFINE_PROPERTY_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 12u)
#define OSEO_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 13u)
#define OSEO_OBJECT_KEYS_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 14u)
#define OSEO_OBJECT_GET_OWN_PROPERTY_DESCRIPTORS_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 16u)
#define OSEO_OBJECT_FREEZE_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 17u)
#define OSEO_OBJECT_IS_EXTENSIBLE_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 18u)
#define OSEO_OBJECT_IS_FROZEN_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 19u)
#define OSEO_OBJECT_IS_SEALED_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 20u)
#define OSEO_OBJECT_PREVENT_EXTENSIONS_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 21u)
#define OSEO_OBJECT_SEAL_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 22u)
#define OSEO_OBJECT_DEFINE_PROPERTIES_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 23u)
#define OSEO_OBJECT_ASSIGN_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 24u)
#define OSEO_OBJECT_ENTRIES_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 25u)
#define OSEO_OBJECT_FROM_ENTRIES_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 26u)
#define OSEO_OBJECT_GET_OWN_PROPERTY_NAMES_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 27u)
#define OSEO_OBJECT_GET_OWN_PROPERTY_SYMBOLS_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 28u)
#define OSEO_OBJECT_GROUP_BY_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 29u)
#define OSEO_OBJECT_HAS_OWN_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 30u)
#define OSEO_OBJECT_VALUES_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 31u)
/* The Object.prototype.__proto__ accessor halves and the four legacy
 * accessor methods of ECMA-262 20.1.3.8 through 20.1.3.12. */
#define OSEO_OBJECT_PROTO_GET_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 32u)
#define OSEO_OBJECT_PROTO_SET_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 33u)
#define OSEO_OBJECT_DEFINE_GETTER_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 34u)
#define OSEO_OBJECT_DEFINE_SETTER_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 35u)
#define OSEO_OBJECT_LOOKUP_GETTER_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 36u)
#define OSEO_OBJECT_LOOKUP_SETTER_CODE_ID \
    (OSEO_OBJECT_CODE_ID_RANGE_LAST - 37u)

#define OSEO_NUMBER_CODE_ID_RANGE_INDEX ((size_t)10u)
#define OSEO_NUMBER_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_NUMBER_CODE_ID_RANGE_INDEX)
#define OSEO_NUMBER_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_NUMBER_CODE_ID_RANGE_INDEX)
#define OSEO_NUMBER_CONSTRUCTOR_CODE_ID OSEO_NUMBER_CODE_ID_RANGE_LAST
#define OSEO_NUMBER_IS_FINITE_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 1u)
#define OSEO_NUMBER_IS_INTEGER_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 2u)
#define OSEO_NUMBER_IS_NAN_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 3u)
#define OSEO_NUMBER_IS_SAFE_INTEGER_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 4u)
#define OSEO_NUMBER_PARSE_FLOAT_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 5u)
#define OSEO_NUMBER_PARSE_INT_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 6u)
#define OSEO_NUMBER_VALUE_OF_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 7u)
#define OSEO_NUMBER_TO_STRING_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 8u)
#define OSEO_NUMBER_TO_FIXED_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 9u)
#define OSEO_NUMBER_TO_EXPONENTIAL_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 10u)
#define OSEO_NUMBER_TO_PRECISION_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 11u)
#define OSEO_NUMBER_TO_LOCALE_STRING_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 12u)
/*
 * The two global numeric predicates of 19.2.2 and 19.2.3 live in the
 * Number range because they are the ToNumber-converting counterparts of
 * the Number statics and share that component. The global parseFloat
 * and parseInt properties are the %parseFloat% and %parseInt% function
 * objects the Number statics already bind, so they need no ID of their
 * own.
 */
#define OSEO_GLOBAL_IS_FINITE_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 13u)
#define OSEO_GLOBAL_IS_NAN_CODE_ID \
    (OSEO_NUMBER_CODE_ID_RANGE_LAST - 14u)

#define OSEO_ARRAY_BUFFER_CODE_ID_RANGE_INDEX ((size_t)11u)
#define OSEO_ARRAY_BUFFER_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ARRAY_BUFFER_CODE_ID_RANGE_INDEX)
#define OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ARRAY_BUFFER_CODE_ID_RANGE_INDEX)
#define OSEO_ARRAY_BUFFER_CONSTRUCTOR_CODE_ID \
    OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST
#define OSEO_ARRAY_BUFFER_IS_VIEW_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 1u)
#define OSEO_ARRAY_BUFFER_SPECIES_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 2u)
#define OSEO_ARRAY_BUFFER_BYTE_LENGTH_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 3u)
#define OSEO_ARRAY_BUFFER_DETACHED_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 4u)
#define OSEO_ARRAY_BUFFER_MAX_BYTE_LENGTH_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 5u)
#define OSEO_ARRAY_BUFFER_RESIZABLE_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 6u)
#define OSEO_ARRAY_BUFFER_RESIZE_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 7u)
#define OSEO_ARRAY_BUFFER_SLICE_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 8u)
#define OSEO_ARRAY_BUFFER_TRANSFER_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 9u)
#define OSEO_ARRAY_BUFFER_TRANSFER_TO_FIXED_LENGTH_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 10u)
/*
 * %SharedArrayBuffer% shares the component and its Data Block helpers, so
 * its constructor, accessors, methods, and species getter count down from
 * the ArrayBuffer entries inside the same range.
 */
#define OSEO_SHARED_ARRAY_BUFFER_CONSTRUCTOR_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 11u)
#define OSEO_SHARED_ARRAY_BUFFER_SPECIES_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 12u)
#define OSEO_SHARED_ARRAY_BUFFER_BYTE_LENGTH_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 13u)
#define OSEO_SHARED_ARRAY_BUFFER_GROWABLE_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 14u)
#define OSEO_SHARED_ARRAY_BUFFER_MAX_BYTE_LENGTH_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 15u)
#define OSEO_SHARED_ARRAY_BUFFER_GROW_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 16u)
#define OSEO_SHARED_ARRAY_BUFFER_SLICE_CODE_ID \
    (OSEO_ARRAY_BUFFER_CODE_ID_RANGE_LAST - 17u)

#define OSEO_STRING_CODE_ID_RANGE_INDEX ((size_t)12u)
#define OSEO_STRING_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_STRING_CODE_ID_RANGE_INDEX)
#define OSEO_STRING_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_STRING_CODE_ID_RANGE_INDEX)
#define OSEO_STRING_CONSTRUCTOR_CODE_ID OSEO_STRING_CODE_ID_RANGE_LAST
#define OSEO_STRING_FROM_CHAR_CODE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 1u)
#define OSEO_STRING_FROM_CODE_POINT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 2u)
#define OSEO_STRING_RAW_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 3u)
#define OSEO_STRING_UNADMITTED_METHOD_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 4u)
#define OSEO_STRING_AT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 5u)
#define OSEO_STRING_CHAR_AT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 6u)
#define OSEO_STRING_CHAR_CODE_AT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 7u)
#define OSEO_STRING_CODE_POINT_AT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 8u)
#define OSEO_STRING_TO_STRING_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 9u)
#define OSEO_STRING_VALUE_OF_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 10u)
#define OSEO_STRING_CONCAT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 11u)
#define OSEO_STRING_INDEX_OF_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 12u)
#define OSEO_STRING_LAST_INDEX_OF_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 13u)
#define OSEO_STRING_INCLUDES_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 14u)
#define OSEO_STRING_STARTS_WITH_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 15u)
#define OSEO_STRING_ENDS_WITH_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 16u)
#define OSEO_STRING_SLICE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 17u)
#define OSEO_STRING_SUBSTRING_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 18u)
#define OSEO_STRING_MATCH_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 19u)
#define OSEO_STRING_MATCH_ALL_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 20u)
#define OSEO_STRING_SEARCH_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 21u)
#define OSEO_STRING_SPLIT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 22u)
#define OSEO_REGEXP_STRING_ITERATOR_NEXT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 23u)
#define OSEO_STRING_REPLACE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 24u)
#define OSEO_STRING_REPLACE_ALL_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 25u)
#define OSEO_STRING_LOWERCASE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 26u)
#define OSEO_STRING_UPPERCASE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 27u)
#define OSEO_STRING_TRIM_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 28u)
#define OSEO_STRING_TRIM_START_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 29u)
#define OSEO_STRING_TRIM_END_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 30u)
#define OSEO_STRING_NORMALIZE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 31u)
#define OSEO_STRING_LOCALE_COMPARE_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 32u)
#define OSEO_STRING_REPEAT_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 33u)
#define OSEO_STRING_PAD_START_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 34u)
#define OSEO_STRING_PAD_END_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 35u)
#define OSEO_STRING_IS_WELL_FORMED_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 36u)
#define OSEO_STRING_TO_WELL_FORMED_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 37u)
/*
 * The Annex B String.prototype methods of B.2.2. The thirteen HTML
 * methods keep the dense order of `string_html_methods`, so a code ID
 * is OSEO_STRING_HTML_CODE_ID_FIRST plus that method's table index.
 */
#define OSEO_STRING_SUBSTR_CODE_ID \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 38u)
#define OSEO_STRING_HTML_METHOD_COUNT ((size_t)13u)
#define OSEO_STRING_HTML_CODE_ID_FIRST \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 51u)
#define OSEO_STRING_HTML_CODE_ID_LAST \
    (OSEO_STRING_CODE_ID_RANGE_LAST - 39u)

#define OSEO_MAP_CODE_ID_RANGE_INDEX ((size_t)13u)
#define OSEO_MAP_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_MAP_CODE_ID_RANGE_INDEX)
#define OSEO_MAP_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_MAP_CODE_ID_RANGE_INDEX)
#define OSEO_MAP_CONSTRUCTOR_CODE_ID OSEO_MAP_CODE_ID_RANGE_LAST
#define OSEO_MAP_GET_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 1u)
#define OSEO_MAP_SET_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 2u)
#define OSEO_MAP_HAS_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 3u)
#define OSEO_MAP_DELETE_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 4u)
#define OSEO_MAP_CLEAR_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 5u)
#define OSEO_MAP_FOR_EACH_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 6u)
#define OSEO_MAP_ENTRIES_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 7u)
#define OSEO_MAP_KEYS_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 8u)
#define OSEO_MAP_VALUES_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 9u)
#define OSEO_MAP_SIZE_GETTER_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 10u)
#define OSEO_MAP_GROUP_BY_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 11u)
#define OSEO_MAP_SPECIES_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 12u)
#define OSEO_MAP_ITERATOR_NEXT_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 13u)
#define OSEO_MAP_GET_OR_INSERT_CODE_ID (OSEO_MAP_CODE_ID_RANGE_LAST - 14u)
#define OSEO_MAP_GET_OR_INSERT_COMPUTED_CODE_ID \
    (OSEO_MAP_CODE_ID_RANGE_LAST - 15u)

#define OSEO_BIGINT_CODE_ID_RANGE_INDEX ((size_t)14u)
#define OSEO_BIGINT_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_BIGINT_CODE_ID_RANGE_INDEX)
#define OSEO_BIGINT_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_BIGINT_CODE_ID_RANGE_INDEX)
#define OSEO_BIGINT_CONSTRUCTOR_CODE_ID OSEO_BIGINT_CODE_ID_RANGE_LAST
#define OSEO_BIGINT_AS_INT_N_CODE_ID (OSEO_BIGINT_CODE_ID_RANGE_LAST - 1u)
#define OSEO_BIGINT_AS_UINT_N_CODE_ID (OSEO_BIGINT_CODE_ID_RANGE_LAST - 2u)
#define OSEO_BIGINT_TO_STRING_CODE_ID (OSEO_BIGINT_CODE_ID_RANGE_LAST - 3u)
#define OSEO_BIGINT_TO_LOCALE_STRING_CODE_ID \
    (OSEO_BIGINT_CODE_ID_RANGE_LAST - 4u)
#define OSEO_BIGINT_VALUE_OF_CODE_ID (OSEO_BIGINT_CODE_ID_RANGE_LAST - 5u)

#define OSEO_DATA_VIEW_CODE_ID_RANGE_INDEX ((size_t)15u)
#define OSEO_DATA_VIEW_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_DATA_VIEW_CODE_ID_RANGE_INDEX)
#define OSEO_DATA_VIEW_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_DATA_VIEW_CODE_ID_RANGE_INDEX)
#define OSEO_DATA_VIEW_CONSTRUCTOR_CODE_ID OSEO_DATA_VIEW_CODE_ID_RANGE_LAST
#define OSEO_DATA_VIEW_BUFFER_CODE_ID \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 1u)
#define OSEO_DATA_VIEW_BYTE_LENGTH_CODE_ID \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 2u)
#define OSEO_DATA_VIEW_BYTE_OFFSET_CODE_ID \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 3u)
/*
 * The eleven get and eleven set accessors keep the element-type order of
 * `OseoDataViewElement`, so a code ID is the range last minus four or
 * fifteen plus that element index and dispatch needs no table.
 */
#define OSEO_DATA_VIEW_GET_CODE_ID_FIRST \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 14u)
#define OSEO_DATA_VIEW_GET_CODE_ID_LAST \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 4u)
#define OSEO_DATA_VIEW_SET_CODE_ID_FIRST \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 25u)
#define OSEO_DATA_VIEW_SET_CODE_ID_LAST \
    (OSEO_DATA_VIEW_CODE_ID_RANGE_LAST - 15u)

#define OSEO_REGEXP_CODE_ID_RANGE_INDEX ((size_t)16u)
#define OSEO_REGEXP_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_REGEXP_CODE_ID_RANGE_INDEX)
#define OSEO_REGEXP_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_REGEXP_CODE_ID_RANGE_INDEX)
#define OSEO_REGEXP_CONSTRUCTOR_CODE_ID OSEO_REGEXP_CODE_ID_RANGE_LAST
#define OSEO_REGEXP_SPECIES_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 1u)
#define OSEO_REGEXP_EXEC_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 2u)
#define OSEO_REGEXP_TEST_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 3u)
#define OSEO_REGEXP_TO_STRING_CODE_ID \
    (OSEO_REGEXP_CODE_ID_RANGE_LAST - 4u)
#define OSEO_REGEXP_FLAGS_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 5u)
#define OSEO_REGEXP_SOURCE_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 6u)
/*
 * The eight individual flag accessors keep the order `flags` prints, so a
 * code ID is the range last minus seven minus that flag's index and the
 * dispatch needs no table.
 */
#define OSEO_REGEXP_FLAG_ACCESSOR_CODE_ID_LAST \
    (OSEO_REGEXP_CODE_ID_RANGE_LAST - 7u)
#define OSEO_REGEXP_FLAG_ACCESSOR_CODE_ID_FIRST \
    (OSEO_REGEXP_CODE_ID_RANGE_LAST - 14u)
/*
 * The five well-known symbol methods occupy one contiguous block that
 * ends at the `escape` static, so the dispatcher routes the whole block
 * to the symbol-method component with one range test.
 */
#define OSEO_REGEXP_MATCH_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 15u)
#define OSEO_REGEXP_MATCH_ALL_CODE_ID \
    (OSEO_REGEXP_CODE_ID_RANGE_LAST - 16u)
#define OSEO_REGEXP_SEARCH_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 17u)
#define OSEO_REGEXP_SPLIT_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 18u)
#define OSEO_REGEXP_REPLACE_CODE_ID \
    (OSEO_REGEXP_CODE_ID_RANGE_LAST - 19u)
#define OSEO_REGEXP_ESCAPE_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 20u)
/* Annex B's RegExp.prototype.compile, below the symbol-method block. */
#define OSEO_REGEXP_COMPILE_CODE_ID (OSEO_REGEXP_CODE_ID_RANGE_LAST - 21u)

#define OSEO_MATH_CODE_ID_RANGE_INDEX ((size_t)17u)
#define OSEO_MATH_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_MATH_CODE_ID_RANGE_INDEX)
#define OSEO_MATH_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_MATH_CODE_ID_RANGE_INDEX)
/*
 * The Math function properties keep one dense order, so a code ID is
 * the range last minus that function's index in `math_functions` and
 * the dispatch needs no separate table. The first and last IDs bound
 * the range the builder and the dispatcher both walk.
 */
#define OSEO_MATH_FUNCTION_COUNT ((size_t)37u)
#define OSEO_MATH_FUNCTION_CODE_ID_LAST OSEO_MATH_CODE_ID_RANGE_LAST
#define OSEO_MATH_FUNCTION_CODE_ID_FIRST \
    (OSEO_MATH_CODE_ID_RANGE_LAST - (OSEO_MATH_FUNCTION_COUNT - 1u))

#define OSEO_URI_CODE_ID_RANGE_INDEX ((size_t)18u)
#define OSEO_URI_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_URI_CODE_ID_RANGE_INDEX)
#define OSEO_URI_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_URI_CODE_ID_RANGE_INDEX)
/*
 * The four URI handling functions and the two Annex B escape functions
 * keep one dense order, so a code ID is the range last minus that
 * function's index in `uri_functions` and the dispatch needs no separate
 * table. The first and last IDs bound the range the builder and the
 * dispatcher both walk.
 */
#define OSEO_URI_FUNCTION_COUNT ((size_t)6u)
#define OSEO_URI_FUNCTION_CODE_ID_LAST OSEO_URI_CODE_ID_RANGE_LAST
#define OSEO_URI_FUNCTION_CODE_ID_FIRST \
    (OSEO_URI_CODE_ID_RANGE_LAST - (OSEO_URI_FUNCTION_COUNT - 1u))

#define OSEO_REFLECT_CODE_ID_RANGE_INDEX ((size_t)19u)
#define OSEO_REFLECT_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_REFLECT_CODE_ID_RANGE_INDEX)
#define OSEO_REFLECT_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_REFLECT_CODE_ID_RANGE_INDEX)
/*
 * The thirteen Reflect function properties keep one dense order, so a
 * code ID is the range last minus that function's index in
 * `reflect_functions` and the dispatch needs no separate table. The
 * first and last IDs bound the range the builder and the dispatcher
 * both walk.
 */
#define OSEO_REFLECT_FUNCTION_COUNT ((size_t)13u)
/* `reflect_functions` lists apply first and construct second. */
#define OSEO_REFLECT_APPLY_CODE_ID OSEO_REFLECT_CODE_ID_RANGE_LAST
#define OSEO_REFLECT_CONSTRUCT_CODE_ID (OSEO_REFLECT_CODE_ID_RANGE_LAST - 1u)
#define OSEO_REFLECT_FUNCTION_CODE_ID_LAST OSEO_REFLECT_CODE_ID_RANGE_LAST
#define OSEO_REFLECT_FUNCTION_CODE_ID_FIRST \
    (OSEO_REFLECT_CODE_ID_RANGE_LAST - (OSEO_REFLECT_FUNCTION_COUNT - 1u))

#define OSEO_PROXY_CODE_ID_RANGE_INDEX ((size_t)20u)
#define OSEO_PROXY_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_PROXY_CODE_ID_RANGE_INDEX)
#define OSEO_PROXY_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_PROXY_CODE_ID_RANGE_INDEX)
#define OSEO_PROXY_CONSTRUCTOR_CODE_ID OSEO_PROXY_CODE_ID_RANGE_LAST
#define OSEO_PROXY_REVOCABLE_CODE_ID (OSEO_PROXY_CODE_ID_RANGE_LAST - 1u)
#define OSEO_PROXY_REVOKE_CODE_ID (OSEO_PROXY_CODE_ID_RANGE_LAST - 2u)

#define OSEO_DATE_CODE_ID_RANGE_INDEX ((size_t)21u)
#define OSEO_DATE_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_DATE_CODE_ID_RANGE_INDEX)
#define OSEO_DATE_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_DATE_CODE_ID_RANGE_INDEX)
#define OSEO_DATE_CONSTRUCTOR_CODE_ID OSEO_DATE_CODE_ID_RANGE_LAST
#define OSEO_DATE_NOW_CODE_ID (OSEO_DATE_CODE_ID_RANGE_LAST - 1u)
#define OSEO_DATE_PARSE_CODE_ID (OSEO_DATE_CODE_ID_RANGE_LAST - 2u)
#define OSEO_DATE_UTC_CODE_ID (OSEO_DATE_CODE_ID_RANGE_LAST - 3u)
/*
 * The prototype methods count down from here in `date_methods` order, so
 * an entry's index is the only identity the builder and the dispatcher
 * share. `OSEO_DATE_METHOD_COUNT` closes the block.
 */
#define OSEO_DATE_METHOD_CODE_ID_LAST (OSEO_DATE_CODE_ID_RANGE_LAST - 4u)
#define OSEO_DATE_METHOD_CODE_ID_FIRST \
    (OSEO_DATE_METHOD_CODE_ID_LAST - (OSEO_DATE_METHOD_COUNT - 1u))

#define OSEO_JSON_CODE_ID_RANGE_INDEX ((size_t)22u)
#define OSEO_JSON_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_JSON_CODE_ID_RANGE_INDEX)
#define OSEO_JSON_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_JSON_CODE_ID_RANGE_INDEX)
#define OSEO_JSON_PARSE_CODE_ID OSEO_JSON_CODE_ID_RANGE_LAST
#define OSEO_JSON_STRINGIFY_CODE_ID (OSEO_JSON_CODE_ID_RANGE_LAST - 1u)
#define OSEO_JSON_RAW_JSON_CODE_ID (OSEO_JSON_CODE_ID_RANGE_LAST - 2u)
#define OSEO_JSON_IS_RAW_JSON_CODE_ID (OSEO_JSON_CODE_ID_RANGE_LAST - 3u)

#define OSEO_SET_CODE_ID_RANGE_INDEX ((size_t)23u)
#define OSEO_SET_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_SET_CODE_ID_RANGE_INDEX)
#define OSEO_SET_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_SET_CODE_ID_RANGE_INDEX)
#define OSEO_SET_CONSTRUCTOR_CODE_ID OSEO_SET_CODE_ID_RANGE_LAST
#define OSEO_SET_ADD_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 1u)
#define OSEO_SET_CLEAR_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 2u)
#define OSEO_SET_DELETE_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 3u)
#define OSEO_SET_ENTRIES_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 4u)
#define OSEO_SET_FOR_EACH_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 5u)
#define OSEO_SET_HAS_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 6u)
#define OSEO_SET_SIZE_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 7u)
#define OSEO_SET_VALUES_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 8u)
#define OSEO_SET_ITERATOR_NEXT_CODE_ID \
    (OSEO_SET_CODE_ID_RANGE_LAST - 9u)
#define OSEO_SET_SPECIES_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 10u)
#define OSEO_SET_UNION_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 11u)
#define OSEO_SET_INTERSECTION_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 12u)
#define OSEO_SET_DIFFERENCE_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 13u)
#define OSEO_SET_SYMMETRIC_DIFFERENCE_CODE_ID \
    (OSEO_SET_CODE_ID_RANGE_LAST - 14u)
#define OSEO_SET_IS_SUBSET_OF_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 15u)
#define OSEO_SET_IS_SUPERSET_OF_CODE_ID (OSEO_SET_CODE_ID_RANGE_LAST - 16u)
#define OSEO_SET_IS_DISJOINT_FROM_CODE_ID \
    (OSEO_SET_CODE_ID_RANGE_LAST - 17u)

#define OSEO_TYPED_ARRAY_CODE_ID_RANGE_INDEX ((size_t)24u)
#define OSEO_TYPED_ARRAY_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_TYPED_ARRAY_CODE_ID_RANGE_INDEX)
#define OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_TYPED_ARRAY_CODE_ID_RANGE_INDEX)
#define OSEO_TYPED_ARRAY_CONSTRUCTOR_CODE_ID \
    OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST
#define OSEO_INT8_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 1u)
#define OSEO_UINT8_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 2u)
#define OSEO_UINT8_CLAMPED_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 3u)
#define OSEO_INT16_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 4u)
#define OSEO_UINT16_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 5u)
#define OSEO_INT32_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 6u)
#define OSEO_UINT32_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 7u)
#define OSEO_FLOAT32_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 8u)
#define OSEO_FLOAT64_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 9u)
#define OSEO_BIGINT64_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 10u)
#define OSEO_BIGUINT64_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 11u)
#define OSEO_TYPED_ARRAY_BUFFER_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 12u)
#define OSEO_TYPED_ARRAY_BYTE_LENGTH_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 13u)
#define OSEO_TYPED_ARRAY_BYTE_OFFSET_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 14u)
#define OSEO_TYPED_ARRAY_LENGTH_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 15u)
#define OSEO_TYPED_ARRAY_TO_STRING_TAG_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 16u)
#define OSEO_TYPED_ARRAY_AT_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 17u)
#define OSEO_TYPED_ARRAY_ENTRIES_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 18u)
#define OSEO_TYPED_ARRAY_KEYS_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 19u)
#define OSEO_TYPED_ARRAY_SET_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 20u)
#define OSEO_TYPED_ARRAY_SUBARRAY_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 21u)
#define OSEO_TYPED_ARRAY_VALUES_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 22u)
#define OSEO_TYPED_ARRAY_SPECIES_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 23u)
#define OSEO_TYPED_ARRAY_EVERY_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 24u)
#define OSEO_TYPED_ARRAY_FILTER_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 25u)
#define OSEO_TYPED_ARRAY_FOR_EACH_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 26u)
#define OSEO_TYPED_ARRAY_MAP_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 27u)
#define OSEO_TYPED_ARRAY_REDUCE_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 28u)
#define OSEO_TYPED_ARRAY_REDUCE_RIGHT_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 29u)
#define OSEO_TYPED_ARRAY_SOME_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 30u)
#define OSEO_TYPED_ARRAY_FIND_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 31u)
#define OSEO_TYPED_ARRAY_FIND_INDEX_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 32u)
#define OSEO_TYPED_ARRAY_FIND_LAST_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 33u)
#define OSEO_TYPED_ARRAY_FIND_LAST_INDEX_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 34u)
#define OSEO_TYPED_ARRAY_INCLUDES_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 35u)
#define OSEO_TYPED_ARRAY_INDEX_OF_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 36u)
#define OSEO_TYPED_ARRAY_JOIN_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 37u)
#define OSEO_TYPED_ARRAY_LAST_INDEX_OF_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 38u)
#define OSEO_TYPED_ARRAY_TO_LOCALE_STRING_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 39u)
#define OSEO_TYPED_ARRAY_COPY_WITHIN_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 40u)
#define OSEO_TYPED_ARRAY_FILL_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 41u)
#define OSEO_TYPED_ARRAY_REVERSE_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 42u)
#define OSEO_TYPED_ARRAY_SLICE_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 43u)
#define OSEO_TYPED_ARRAY_TO_REVERSED_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 44u)
#define OSEO_TYPED_ARRAY_WITH_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 45u)
#define OSEO_TYPED_ARRAY_SORT_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 46u)
#define OSEO_TYPED_ARRAY_TO_SORTED_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 47u)
#define OSEO_TYPED_ARRAY_FROM_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 48u)
#define OSEO_TYPED_ARRAY_OF_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 49u)
#define OSEO_FLOAT16_ARRAY_CONSTRUCTOR_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 50u)
/* The Uint8Array base64 and hex functions, in creation order. */
#define OSEO_UINT8_ARRAY_FROM_BASE64_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 51u)
#define OSEO_UINT8_ARRAY_FROM_HEX_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 52u)
#define OSEO_UINT8_ARRAY_TO_BASE64_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 53u)
#define OSEO_UINT8_ARRAY_SET_FROM_BASE64_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 54u)
#define OSEO_UINT8_ARRAY_TO_HEX_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 55u)
#define OSEO_UINT8_ARRAY_SET_FROM_HEX_CODE_ID \
    (OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - 56u)

#define OSEO_ATOMICS_CODE_ID_RANGE_INDEX ((size_t)25u)
#define OSEO_ATOMICS_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_ATOMICS_CODE_ID_RANGE_INDEX)
#define OSEO_ATOMICS_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_ATOMICS_CODE_ID_RANGE_INDEX)
/*
 * The fourteen Atomics functions count down from the range end in
 * `OseoAtomicsOperation` order, so an operation's index is the only
 * identity the builder and the dispatcher share.
 */
#define OSEO_ATOMICS_FUNCTION_CODE_ID_LAST OSEO_ATOMICS_CODE_ID_RANGE_LAST
#define OSEO_ATOMICS_FUNCTION_CODE_ID_FIRST \
    (OSEO_ATOMICS_CODE_ID_RANGE_LAST - (OSEO_ATOMICS_OPERATION_COUNT - 1u))

#define OSEO_WEAK_COLLECTION_CODE_ID_RANGE_INDEX ((size_t)26u)
#define OSEO_WEAK_COLLECTION_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_WEAK_COLLECTION_CODE_ID_RANGE_INDEX)
#define OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_WEAK_COLLECTION_CODE_ID_RANGE_INDEX)
#define OSEO_WEAK_MAP_CONSTRUCTOR_CODE_ID \
    OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST
#define OSEO_WEAK_MAP_DELETE_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 1u)
#define OSEO_WEAK_MAP_GET_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 2u)
#define OSEO_WEAK_MAP_HAS_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 3u)
#define OSEO_WEAK_MAP_SET_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 4u)
#define OSEO_WEAK_SET_CONSTRUCTOR_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 5u)
#define OSEO_WEAK_SET_ADD_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 6u)
#define OSEO_WEAK_SET_DELETE_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 7u)
#define OSEO_WEAK_SET_HAS_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 8u)
#define OSEO_WEAK_REF_CONSTRUCTOR_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 9u)
#define OSEO_WEAK_REF_DEREF_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 10u)
#define OSEO_FINALIZATION_REGISTRY_CONSTRUCTOR_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 11u)
#define OSEO_FINALIZATION_REGISTRY_REGISTER_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 12u)
#define OSEO_FINALIZATION_REGISTRY_UNREGISTER_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 13u)
#define OSEO_WEAK_MAP_GET_OR_INSERT_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 14u)
#define OSEO_WEAK_MAP_GET_OR_INSERT_COMPUTED_CODE_ID \
    (OSEO_WEAK_COLLECTION_CODE_ID_RANGE_LAST - 15u)

#define OSEO_BOOLEAN_CODE_ID_RANGE_INDEX ((size_t)27u)
#define OSEO_BOOLEAN_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_BOOLEAN_CODE_ID_RANGE_INDEX)
#define OSEO_BOOLEAN_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_BOOLEAN_CODE_ID_RANGE_INDEX)
#define OSEO_BOOLEAN_CONSTRUCTOR_CODE_ID OSEO_BOOLEAN_CODE_ID_RANGE_LAST
#define OSEO_BOOLEAN_TO_STRING_CODE_ID \
    (OSEO_BOOLEAN_CODE_ID_RANGE_LAST - 1u)
#define OSEO_BOOLEAN_VALUE_OF_CODE_ID \
    (OSEO_BOOLEAN_CODE_ID_RANGE_LAST - 2u)

/*
 * The test262 host's `$262.agent` functions. The main agent's object holds
 * the first five and every other agent's object holds the last five, with
 * `sleep` and `monotonicNow` in both.
 */
#define OSEO_AGENT_CODE_ID_RANGE_INDEX ((size_t)28u)
#define OSEO_AGENT_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_AGENT_CODE_ID_RANGE_INDEX)
#define OSEO_AGENT_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_AGENT_CODE_ID_RANGE_INDEX)
#define OSEO_AGENT_START_CODE_ID OSEO_AGENT_CODE_ID_RANGE_LAST
#define OSEO_AGENT_BROADCAST_CODE_ID (OSEO_AGENT_CODE_ID_RANGE_LAST - 1u)
#define OSEO_AGENT_GET_REPORT_CODE_ID (OSEO_AGENT_CODE_ID_RANGE_LAST - 2u)
#define OSEO_AGENT_SLEEP_CODE_ID (OSEO_AGENT_CODE_ID_RANGE_LAST - 3u)
#define OSEO_AGENT_MONOTONIC_NOW_CODE_ID (OSEO_AGENT_CODE_ID_RANGE_LAST - 4u)
#define OSEO_AGENT_RECEIVE_BROADCAST_CODE_ID \
    (OSEO_AGENT_CODE_ID_RANGE_LAST - 5u)
#define OSEO_AGENT_REPORT_CODE_ID (OSEO_AGENT_CODE_ID_RANGE_LAST - 6u)
#define OSEO_AGENT_LEAVING_CODE_ID (OSEO_AGENT_CODE_ID_RANGE_LAST - 7u)

/*
 * The realm component: %eval%, whose [[Call]] reports the ADR 0016
 * boundary, and the test262 host's `$262.createRealm` (ADR 0027).
 */
#define OSEO_REALM_CODE_ID_RANGE_INDEX ((size_t)29u)
#define OSEO_REALM_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_REALM_CODE_ID_RANGE_INDEX)
#define OSEO_REALM_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_REALM_CODE_ID_RANGE_INDEX)
#define OSEO_EVAL_CODE_ID OSEO_REALM_CODE_ID_RANGE_LAST
#define OSEO_CREATE_REALM_CODE_ID (OSEO_REALM_CODE_ID_RANGE_LAST - 1u)
#define OSEO_HOST_EVAL_SCRIPT_CODE_ID (OSEO_REALM_CODE_ID_RANGE_LAST - 2u)
#define OSEO_HOST_PRINT_CODE_ID (OSEO_REALM_CODE_ID_RANGE_LAST - 3u)

/*
 * The explicit resource management component: %DisposableStack%,
 * %AsyncDisposableStack%, and their methods, the dispose methods of
 * %Iterator.prototype% and %AsyncIteratorPrototype%, and the internal
 * reactions that resume an asynchronous disposal after each Await.
 */
#define OSEO_DISPOSAL_CODE_ID_RANGE_INDEX ((size_t)30u)
#define OSEO_DISPOSAL_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_DISPOSAL_CODE_ID_RANGE_INDEX)
#define OSEO_DISPOSAL_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_DISPOSAL_CODE_ID_RANGE_INDEX)
#define OSEO_DISPOSABLE_STACK_CONSTRUCTOR_CODE_ID \
    OSEO_DISPOSAL_CODE_ID_RANGE_LAST
#define OSEO_DISPOSABLE_STACK_ADOPT_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 1u)
#define OSEO_DISPOSABLE_STACK_DEFER_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 2u)
#define OSEO_DISPOSABLE_STACK_DISPOSE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 3u)
#define OSEO_DISPOSABLE_STACK_DISPOSED_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 4u)
#define OSEO_DISPOSABLE_STACK_MOVE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 5u)
#define OSEO_DISPOSABLE_STACK_USE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 6u)
#define OSEO_ASYNC_DISPOSABLE_STACK_CONSTRUCTOR_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 7u)
#define OSEO_ASYNC_DISPOSABLE_STACK_ADOPT_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 8u)
#define OSEO_ASYNC_DISPOSABLE_STACK_DEFER_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 9u)
#define OSEO_ASYNC_DISPOSABLE_STACK_DISPOSE_ASYNC_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 10u)
#define OSEO_ASYNC_DISPOSABLE_STACK_DISPOSED_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 11u)
#define OSEO_ASYNC_DISPOSABLE_STACK_MOVE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 12u)
#define OSEO_ASYNC_DISPOSABLE_STACK_USE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 13u)
#define OSEO_ITERATOR_DISPOSE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 14u)
#define OSEO_ASYNC_ITERATOR_ASYNC_DISPOSE_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 15u)
/* The fulfillment reaction %AsyncIteratorPrototype%[@@asyncDispose]
 * attaches to the `return` result, which discards that result. */
#define OSEO_ASYNC_ITERATOR_DISPOSE_UNWRAP_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 16u)
/* The two reactions that resume one asynchronous DisposeResources. */
#define OSEO_ASYNC_DISPOSE_FULFILLED_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 17u)
#define OSEO_ASYNC_DISPOSE_REJECTED_CODE_ID \
    (OSEO_DISPOSAL_CODE_ID_RANGE_LAST - 18u)

/* ADR 0038 process functions own range 31. */
#define OSEO_PROCESS_CODE_ID_RANGE_INDEX ((size_t)31u)
#define OSEO_PROCESS_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_PROCESS_CODE_ID_RANGE_INDEX)
#define OSEO_PROCESS_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_PROCESS_CODE_ID_RANGE_INDEX)

/* FFI rollout functions own range 32. */
#define OSEO_FFI_CODE_ID_RANGE_INDEX ((size_t)32u)
#define OSEO_FFI_CODE_ID_RANGE_FIRST \
    OSEO_BUILTIN_CODE_RANGE_FIRST(OSEO_FFI_CODE_ID_RANGE_INDEX)
#define OSEO_FFI_CODE_ID_RANGE_LAST \
    OSEO_BUILTIN_CODE_RANGE_LAST(OSEO_FFI_CODE_ID_RANGE_INDEX)
#define OSEO_FFI_HANDLE_CLOSE_CODE_ID (OSEO_FFI_CODE_ID_RANGE_LAST - 0u)

/* Well-known symbol table indexes shared with the public context. */
#define OSEO_WELL_KNOWN_ASYNC_ITERATOR ((size_t)0u)
#define OSEO_WELL_KNOWN_HAS_INSTANCE ((size_t)1u)
#define OSEO_WELL_KNOWN_IS_CONCAT_SPREADABLE ((size_t)2u)
#define OSEO_WELL_KNOWN_ITERATOR ((size_t)3u)
#define OSEO_WELL_KNOWN_MATCH ((size_t)4u)
#define OSEO_WELL_KNOWN_MATCH_ALL ((size_t)5u)
#define OSEO_WELL_KNOWN_REPLACE ((size_t)6u)
#define OSEO_WELL_KNOWN_SEARCH ((size_t)7u)
#define OSEO_WELL_KNOWN_SPECIES ((size_t)8u)
#define OSEO_WELL_KNOWN_SPLIT ((size_t)9u)
#define OSEO_WELL_KNOWN_TO_PRIMITIVE ((size_t)10u)
#define OSEO_WELL_KNOWN_TO_STRING_TAG ((size_t)11u)
#define OSEO_WELL_KNOWN_UNSCOPABLES ((size_t)12u)
/* The explicit resource management symbols follow the thirteen older
 * entries, so the earlier indexes keep their places. */
#define OSEO_WELL_KNOWN_ASYNC_DISPOSE ((size_t)13u)
#define OSEO_WELL_KNOWN_DISPOSE ((size_t)14u)
#define OSEO_WELL_KNOWN_SYMBOL_COUNT ((size_t)15u)

/*
 * The preferred-type hint passed to the generic ToPrimitive. It is the
 * specification's PreferredType with its three values, and the hint
 * string a @@toPrimitive method receives names the same three.
 */
typedef enum {
    OSEO_TO_PRIMITIVE_DEFAULT = 0,
    OSEO_TO_PRIMITIVE_NUMBER = 1,
    OSEO_TO_PRIMITIVE_STRING = 2,
} OseoToPrimitiveHint;

typedef enum {
    OSEO_HEAP_STRING = 1,
    OSEO_HEAP_ENVIRONMENT = 2,
    OSEO_HEAP_OBJECT = 3,
    OSEO_HEAP_ARRAY = 4,
    OSEO_HEAP_CELL = 5,
    OSEO_HEAP_FUNCTION = 6,
    OSEO_HEAP_PROMISE = 7,
    OSEO_HEAP_PROMISE_REACTION = 8,
    OSEO_HEAP_JOB = 9,
    OSEO_HEAP_PROMISE_AGGREGATE = 10,
    OSEO_HEAP_TIMER = 11,
    OSEO_HEAP_SYMBOL = 12,
    OSEO_HEAP_ARGUMENT_LIST = 13,
    OSEO_HEAP_PRIVATE_NAME = 14,
    OSEO_HEAP_ASYNC_GENERATOR_REQUEST = 15,
    OSEO_HEAP_BIGINT = 16,
    OSEO_HEAP_ENUMERATION = 17,
    OSEO_HEAP_ARRAY_BUFFER = 18,
    OSEO_HEAP_MAP = 19,
    OSEO_HEAP_MAP_ITERATOR = 20,
    OSEO_HEAP_DATA_VIEW = 21,
    OSEO_HEAP_REGEXP_MATCHER = 22,
    OSEO_HEAP_REGEXP = 23,
    OSEO_HEAP_ITERATOR_HELPER = 24,
    OSEO_HEAP_PROXY = 25,
    OSEO_HEAP_DATE = 26,
    OSEO_HEAP_SET = 27,
    OSEO_HEAP_SET_ITERATOR = 28,
    OSEO_HEAP_TYPED_ARRAY = 29,
    OSEO_HEAP_EPHEMERON_TABLE = 30,
    OSEO_HEAP_EPHEMERON_ENTRY = 31,
    OSEO_HEAP_WEAK_REFERENCE = 32,
    OSEO_HEAP_FINALIZATION_REGISTRY = 33,
    OSEO_HEAP_FINALIZATION_CELL = 34,
    OSEO_HEAP_ATOMICS_WAITER = 35,
    OSEO_HEAP_WEAK_MAP = 36,
    OSEO_HEAP_WEAK_SET = 37,
    OSEO_HEAP_WEAK_REF = 38,
    OSEO_HEAP_FINALIZATION_REGISTRY_OBJECT = 39,
    OSEO_HEAP_REALM = 40,
    OSEO_HEAP_DISPOSABLE_STACK = 41,
    /* ADR 0038 holds 42 through 45. */
    OSEO_HEAP_NATIVE_HANDLE = 46,
} OseoHeapKind;

typedef struct {
    bool has_enumerable;
    bool enumerable;
    bool has_configurable;
    bool configurable;
    bool has_writable;
    bool writable;
    bool has_value;
    bool has_getter;
    bool has_setter;
} OseoConvertedDescriptor;

struct OseoHeapObject {
    OseoHeapObject *next;
    OseoHeapObject *trace_next;
    OseoHeapObject *ephemeron_pending;
    OseoHeapKind kind;
    bool marked;
    /*
     * True for an object that has to outlive the context that allocated
     * it, which today is a registered symbol representative and the
     * description it holds. `oseo_internal_retire_registered_symbols`
     * selects exactly these when a context is destroyed. Ordinary
     * collection ignores the flag: while the context lives, its own roots
     * keep the object and its own sweep may clear the mark like any other.
     */
    bool retained;
    /*
     * [[IsRawJSON]]: set only on the frozen null-prototype object that
     * JSON.rawJSON creates, which JSON.stringify emits as its `rawJSON`
     * text. The flag is in the header so every object, whatever its kind
     * or realm, answers JSON.isRawJSON without a lookup.
     */
    bool raw_json;
};

/* Active native array stringification across user-code re-entry. */
typedef struct OseoArrayStringAncestor {
    OseoValue value;
    const struct OseoArrayStringAncestor *previous;
} OseoArrayStringAncestor;

typedef struct {
    OseoHeapObject header;
    size_t length;
    uint16_t units[];
} OseoString;

/* One normalized, immutable arbitrary-precision integer. */
typedef struct {
    OseoHeapObject header;
    bool negative;
    size_t length;
    uint32_t limbs[];
} OseoBigInt;

/*
 * The value slots are followed in the same allocation by heap_word_count
 * uint64_t bitmap words. Bit i describes whether slot i is a tagged heap
 * value, not whether its referent is marked. Create/set/clone own every
 * slot write and keep the bitmap exact; unused bits in its last word are
 * zero. Binding-cell mutation does not change the environment's edge to
 * the cell. No collection can occur between a slot store and its bit store.
 */
typedef struct {
    OseoHeapObject header;
    size_t slot_count;
    size_t heap_word_count;
    OseoValue slots[];
} OseoEnvironment;

typedef struct {
    OseoHeapObject header;
    OseoValue value;
    /*
     * An existing global-object property remains the storage selected by
     * Object Environment Record operations. These two roots make this cell
     * a live reference to that property instead of a copied value.
     */
    OseoValue object;
    OseoValue key;
    bool object_environment;
    /*
     * False only after [[DefineOwnProperty]] made the global-object
     * property this cell backs non-writable. A global var or function
     * binding and its property share this one storage location, so the
     * property's [[Writable]] attribute has to reach the binding's own
     * assignment path as well.
     */
    bool writable;
    /*
     * Non-NULL only for a cell that stands for one unresolvable global
     * reference. Reading it throws that ReferenceError; nothing ever
     * writes it. The pointer is a generated static string, so it
     * outlives every cell that carries it and needs no tracing.
     */
    const char *unresolvable_message;
} OseoCell;

typedef struct {
    OseoHeapObject header;
    /* The description string, or undefined for a bare Symbol(). */
    OseoValue description;
    /*
     * Null for a unique or well-known symbol. A registered symbol points
     * at its process-wide immutable registry entry; each realm keeps one
     * rooted representative per entry in `registered_symbols`. The entry
     * is what symbol identity compares, so this field is the only thing
     * that joins two realms' representatives of one registered symbol.
     */
    const void *registry_entry;
} OseoSymbol;

/*
 * One Private Name. Identity is the allocation itself and nothing else,
 * so two names one class body spells the same way never match. A
 * private name is never a property key, and no expression in this
 * profile yields one to source code, so it carries no description: the
 * spelled `#name` stays in the inspectable MIR instead.
 */
typedef struct {
    OseoHeapObject header;
} OseoPrivateName;

typedef struct {
    OseoHeapObject header;
    OseoValue *values;
    size_t length;
    size_t capacity;
} OseoArgumentList;

/*
 * Collector-only ephemeron storage. The table strongly owns its entry
 * records, but an entry's key and value are not ordinary tracing edges.
 * A marked key activates its value during the collector's fixed point;
 * an unmarked key unlinks the entry before sweep, so a linked entry is
 * always live.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue head;
    OseoValue tail;
    size_t live_count;
    /*
     * Open-addressed index from a key's heap address to its linked entry,
     * owned by the table and freed by the sweep. A zero slot is empty and
     * OSEO_EPHEMERON_INDEX_TOMBSTONE marks a removed entry, so
     * `index_used` counts live and removed slots while `live_count` counts
     * linked entries. The collector replaces a dead entry's slot with a
     * tombstone when it unlinks that entry, which keeps lookup in step with
     * clearing without allocating during collection.
     */
    OseoValue *index;
    size_t index_capacity;
    size_t index_used;
} OseoEphemeronTable;

/* A removed index slot. It is no tagged heap value, so no key matches it. */
#define OSEO_EPHEMERON_INDEX_TOMBSTONE UINT64_C(1)

/*
 * `previous` is an untraced back link: its target is always reachable
 * through the same chain, and it lets a source-level delete unlink an
 * indexed entry without walking from the head.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue previous;
    OseoValue key;
    OseoValue value;
} OseoEphemeronEntry;

/* A weak target is inspected only after the ephemeron fixed point. */
typedef struct {
    OseoHeapObject header;
    OseoValue target;
} OseoWeakReference;

/*
 * One realm created after the context's initial realm (ADR 0027). The
 * record is internal and never a language value: a function's [[Realm]]
 * slot, the context's running realm, and the host object that created
 * it reach the record, and the collector frees it with its caches once
 * none of them does. The initial realm lives in the context instead and
 * is named by undefined wherever a realm value is stored.
 */
typedef struct {
    OseoHeapObject header;
    OseoRealm realm;
} OseoRealmRecord;

/*
 * Finalization cells stay in registration order under their registry.
 * The target is weak. The holdings and registry are strong while the cell
 * is live or queued, and queue_next links the collector-owned cleanup FIFO.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue queue_next;
    OseoValue registry;
    OseoValue target;
    OseoValue holdings;
    /* Weak like the target: undefined when absent or after it dies. */
    OseoValue unregister_token;
    uint64_t registration_order;
    bool queued;
    /*
     * True once the scheduler consumed the record or an unregister removed
     * it. A removed record that is still queued stays on the FIFO until the
     * cleanup dequeue skips it.
     */
    bool processed;
} OseoFinalizationCell;

typedef struct {
    OseoHeapObject header;
    OseoValue callback;
    OseoValue cell_head;
    OseoValue cell_tail;
} OseoFinalizationRegistry;

/*
 * One EnumerateObjectProperties (14.7.5.9) record. It is never reachable
 * from ECMAScript code, so it has no prototype, no `next` property, and
 * no close: a for-in head steps it directly.
 *
 * `candidates` is the flattened level and own-key list snapshotted when
 * the enumeration is acquired. `visited` records each key whose live
 * descriptor has been found while stepping, whether or not that descriptor
 * was enumerable, so nearer properties suppress equal inherited keys. A
 * candidate reads its descriptor only when it is processed, which makes a
 * deletion before that step visible without repeating an observable Proxy
 * [[GetOwnProperty]] trap in the same step.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue receiver;
    OseoValue candidates;
    OseoValue visited;
    size_t index;
} OseoEnumeration;

typedef struct {
    OseoPropertyAttributes attributes;
    OseoValue key;
    /* Unused, and left undefined, when attributes.accessor is true. */
    OseoValue value;
    /* [[Get]] and [[Set]], each undefined when absent. Unused, and left
     * undefined, when attributes.accessor is false. */
    OseoValue getter;
    OseoValue setter;
} OseoProperty;

/*
 * The [[GeneratorState]] values this profile can observe. A suspended
 * generator leaves through a next, a return, or a throw resumption, or
 * stays suspended; `%GeneratorPrototype%.throw` delivers the throw
 * resumption to a synchronous generator.
 *
 * An asynchronous generator adds `OSEO_GENERATOR_AWAITING`, which is
 * [[AsyncGeneratorState]] `executing` with the body parked on a settled
 * promise rather than running: the driver has returned to its caller and
 * a queued reaction owns the next resumption.
 */
typedef enum {
    OSEO_GENERATOR_SUSPENDED_START = 0,
    OSEO_GENERATOR_SUSPENDED_YIELD = 1,
    OSEO_GENERATOR_EXECUTING = 2,
    OSEO_GENERATOR_COMPLETED = 3,
    OSEO_GENERATOR_AWAITING = 4,
} OseoGeneratorState;

/*
 * One AsyncGeneratorRequest: the promise capability that reports the
 * step this request asked for, the value it delivers, and which
 * completion the resumption carries. Requests form a singly linked
 * first-in queue on the generator record, so a `next` that arrives while
 * the body is running waits instead of reaching a running body.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue capability;
    OseoValue value;
    size_t resume_kind;
} OseoAsyncGeneratorRequest;

/*
 * [[GeneratorContext]]: the suspended body frame of one generator.
 * `slots` and `completions` point into the same allocation as the
 * record, so a generator has one stable interior address for the whole
 * of its life and generated code can reacquire `roots` after any
 * safepoint. The collector traces every slot through the owning object.
 */
typedef struct {
    OseoValue callee;
    OseoValue receiver;
    /* The value the pending resumption delivers as the yield result. */
    OseoValue sent;
    /*
     * The promise capability owned by an ordinary asynchronous function
     * frame. Generator records leave it undefined.
     */
    OseoValue async_function_capability;
    /* The pending AsyncGeneratorRequest queue, empty on a synchronous
     * generator. The head request owns the running or parked step. */
    OseoValue request_head;
    OseoValue request_tail;
    OseoValue *slots;
    OseoCompletionRecord *completions;
    size_t slot_count;
    size_t completion_count;
    size_t resume_point;
    /*
     * OSEO_GENERATOR_RESUME_NEXT, OSEO_GENERATOR_RESUME_RETURN, or
     * OSEO_GENERATOR_RESUME_THROW: how the pending resumption delivers
     * `sent`. Generated code reads it at the resume point, so it stays
     * valid for exactly one resumption.
     */
    size_t resume_kind;
    /*
     * OSEO_GENERATOR_SUSPEND_YIELD or OSEO_GENERATOR_SUSPEND_AWAIT: what
     * the pending suspension asked its driver for. Only an asynchronous
     * body suspends to await, and the reason stays valid until the
     * suspension it describes is resumed.
     */
    size_t suspend_reason;
    OseoGeneratorState state;
    /*
     * True for a body created from an asynchronous generator function,
     * whose steps are reported through promises and whose `await`
     * operands suspend the same frame.
     */
    bool asynchronous;
    /*
     * True when this internal frame belongs to an ordinary asynchronous
     * function. The object carrying the frame is never exposed.
     */
    bool async_function;
    /*
     * True while the generator is parked on AsyncGeneratorAwaitReturn:
     * `return` reached a body that never started or already completed,
     * so no frame is entered and the settled value becomes the head
     * request's own final step.
     */
    bool awaiting_return;
    /*
     * True when the pending suspension already yielded a complete
     * iterator result object, as `yield*` does by forwarding the inner
     * iterator's own result. The resumption then reports that object
     * unchanged instead of creating a fresh one.
     */
    bool yielded_result_object;
} OseoGenerator;

/* Which slot of one object's [[PrivateElements]] entry is live. */
typedef enum {
    OSEO_PRIVATE_ELEMENT_FIELD = 0,
    OSEO_PRIVATE_ELEMENT_METHOD = 1,
    OSEO_PRIVATE_ELEMENT_ACCESSOR = 2,
} OseoPrivateElementKind;

/*
 * One entry of an object's [[PrivateElements]]. `key` is a private name,
 * so no string or symbol can name the entry and no property
 * enumeration, descriptor, or prototype walk reaches it.
 */
typedef struct {
    OseoValue key;
    /* The field value or the method function; undefined otherwise. */
    OseoValue value;
    /* [[Get]] and [[Set]] of an accessor element, each possibly
     * undefined; undefined for every other kind. */
    OseoValue getter;
    OseoValue setter;
    OseoPrivateElementKind kind;
} OseoPrivateElement;

/* Which built-in sequence and result shape one iterator instance emits. */
typedef enum {
    OSEO_ITERATOR_NONE = 0,
    OSEO_ARRAY_ITERATOR_KEY = 1,
    OSEO_ARRAY_ITERATOR_VALUE = 2,
    OSEO_ARRAY_ITERATOR_KEY_AND_VALUE = 3,
    OSEO_STRING_ITERATOR_VALUE = 4,
} OseoIteratorKind;

typedef struct {
    OseoHeapObject header;
    OseoValue prototype;
    OseoProperty *properties;
    size_t property_capacity;
    size_t property_count;
    /*
     * [[PrivateElements]], in the order one class installed them. It is
     * not property storage: it grows only through the class that
     * declared the names, and only a private reference reads it.
     */
    OseoPrivateElement *private_elements;
    size_t private_element_capacity;
    size_t private_element_count;
    size_t shape_id;
    uint32_t array_length;
    bool dictionary;
    bool length_writable;
    /* [[Extensible]], false for frozen arrays and module namespaces. */
    bool extensible;
    bool module_namespace;
    /*
     * An immutable prototype exotic object, whose [[SetPrototypeOf]]
     * accepts only the prototype it already has. ECMA-262 gives this
     * behavior to %Object.prototype% as well as to module namespaces,
     * which carry it through `module_namespace` above.
     */
    bool immutable_prototype;
    /*
     * The realm's global this value, whose var-scoped Script bindings
     * are own properties storing the binding cell instead of the value.
     * Every operation that reads or writes such a property goes through
     * the cell, so a binding and its property never diverge.
     */
    bool global_object;
    /* The [[ErrorData]] brand Object.prototype.toString observes. */
    bool error_data;
    /* [[NumberData]] exists exactly when number_data is true, and this slot
     * always contains an immediate Number value. */
    bool number_data;
    OseoValue number_value;
    /* [[BooleanData]], [[StringData]], [[SymbolData]], or [[BigIntData]].
     * Number wrappers retain their existing dedicated brand above. */
    bool primitive_data;
    OseoValue primitive_value;
    /* Internal installation state independent of mutable own properties. */
    bool primitive_wrapper_methods_initialized;
    /* Bootstrap descriptor used until String initialization installs the
     * concrete iterator function into the ordinary property vector. */
    bool virtual_string_iterator;
    /* Descriptor state retained while the iterator remains virtual. */
    bool virtual_string_iterator_configurable;
    bool virtual_string_iterator_enumerable;
    bool virtual_string_iterator_writable;
    /* Array and String iterator state: the kind brands the object, while
     * the target and cursor are traced and advanced by that kind's next. */
    OseoIteratorKind iterator_kind;
    OseoValue iterator_target;
    size_t iterator_index;
    /*
     * RegExp String Iterator state (22.2.9.1). The iterating RegExp object
     * and the iterated String are collector-traced. The cursor itself lives
     * in the RegExp object's own `lastIndex`, so the record holds only the
     * [[Global]] and [[Unicode]] decisions CreateRegExpStringIterator froze
     * and the [[Done]] flag.
     */
    bool regexp_string_iterator;
    OseoValue regexp_iterator_regexp;
    OseoValue regexp_iterator_subject;
    bool regexp_iterator_global;
    bool regexp_iterator_unicode;
    bool regexp_iterator_complete;
    /*
     * AsyncFromSyncIterator state. A `for await` head whose iterable has
     * no Symbol.asyncIterator method wraps the synchronous iterator in a
     * flagged object, which is the only representation of that wrapper:
     * it never reaches user code, so it carries no prototype and no
     * `next` property, and the asynchronous step and close entry points
     * read the wrapped iterator from here instead.
     */
    bool async_from_sync;
    OseoValue async_sync_iterator;
    /* Iterator.from wrappers retain the direct iterator record. */
    bool wrap_for_valid_iterator;
    OseoValue wrapped_iterator;
    OseoValue wrapped_next;
    /* Both mapped and unmapped arguments objects carry the Arguments tag. */
    bool arguments_object;
    /*
     * A mapped arguments exotic object (10.4.4). Each own index property
     * this unit maps stores its parameter's own binding cell as the
     * property's slot value, so cell_backed_property recognizes it and
     * routes [[Get]]/[[Set]]/[[GetOwnProperty]] through the cell the
     * same way it already does for a global or namespace binding.
     * [[DefineOwnProperty]] additionally severs the alias here: an
     * explicit non-writable redefinition, or a redefinition into an
     * accessor, replaces the slot with a plain snapshot so the index and
     * the parameter stop observing each other.
     */
    bool mapped_arguments;
    /* Non-NULL exactly on a generator object, which owns the record. */
    OseoGenerator *generator;
    /*
     * An index lookup hint. While `dense_index_known` holds, slots
     * [dense_index_base, dense_index_base + dense_index_count) store the
     * array index keys 0 through dense_index_count - 1 in order and no
     * other slot stores an array index, so an index lookup finds its
     * slot or misses without a scan. A change the property-vector
     * helpers cannot follow clears the flag for good, which restores the
     * plain linear search. Every allocation starts it through
     * oseo_internal_init_dense_index. It follows every other member so
     * that the flag prefix from array_length through number_value keeps
     * its original layout.
     */
    size_t dense_index_base;
    uint32_t dense_index_count;
    bool dense_index_known;
} OseoOrdinaryObject;

/* A Proxy exotic retains its construction-time target and handler. */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue target;
    OseoValue handler;
    bool callable;
    bool constructible;
    bool revoked;
} OseoProxy;

/* One realm-local GetTemplateObject cache entry, keyed by a generated site. */
typedef struct {
    const void *site;
    OseoValue object;
} OseoTemplateCacheEntry;

/*
 * One realm-local ahead-of-time literal artifact, keyed by its generated
 * descriptor. The entry is what makes every evaluation of one literal
 * share one immutable matcher while allocating a fresh object.
 *
 * The entries form an open-addressed table whose capacity is a power of
 * two, and a null `literal` marks an unused slot. Keying by address makes
 * one evaluation's lookup independent of how many literal sites the
 * program has, which a linear scan would make quadratic in that count.
 */
typedef struct {
    const OseoRegExpLiteral *literal;
    OseoValue matcher;
} OseoRegExpLiteralCacheEntry;

/* Which instance element one class constructor record describes. */
typedef enum {
    OSEO_CLASS_ELEMENT_FIELD = 0,
    OSEO_CLASS_ELEMENT_PRIVATE_FIELD = 1,
    OSEO_CLASS_ELEMENT_PRIVATE_METHOD = 2,
    OSEO_CLASS_ELEMENT_PRIVATE_ACCESSOR = 3,
} OseoClassElementKind;

/*
 * One entry of a class constructor's [[Fields]] and [[PrivateMethods]].
 * `key` is the property key the class body evaluated for a public
 * field, and the private name the class evaluation created otherwise.
 * `value` is the closure that produces one instance's field value,
 * undefined for a field declared without an initializer, or the
 * function of a private method; `getter` and `setter` carry the two
 * halves of a private accessor, each possibly undefined.
 */
typedef struct {
    OseoValue key;
    OseoValue value;
    OseoValue getter;
    OseoValue setter;
    OseoClassElementKind kind;
} OseoClassElement;

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue environment;
    OseoValue lexical_this;
    /*
     * Arrows capture the construction target and the function that
     * supplies their `super()` context. Non-arrows keep both undefined.
     */
    OseoValue lexical_new_target;
    OseoValue lexical_super;
    OseoValue prototype_object;
    /*
     * The object a `super.x` reference in this function's body looks
     * through: the class prototype object for an instance element and
     * the constructor itself for a static one. It stays undefined for
     * every function a class definition does not claim, and a class
     * definition sets it before it defines the element's property.
     */
    OseoValue home_object;
    /* Initial SetFunctionName result, independent of later property changes. */
    OseoValue initial_name;
    /* Original source, or undefined for built-in and bound functions. */
    OseoValue source_text;
    /*
     * [[Realm]]: the realm record that was running when the function was
     * created, or undefined for the context's initial realm. Calling the
     * function enters this realm; a bound function keeps the value but
     * never enters it, because only its target has a [[Realm]].
     */
    OseoValue realm;
    /* BoundFunction exotic state, undefined outside OSEO_FUNCTION_BOUND. */
    OseoValue bound_target;
    OseoValue bound_this;
    OseoValue bound_arguments;
    /*
     * [[Fields]] and [[PrivateMethods]], in class-body order and
     * non-NULL only on a class constructor whose body declared instance
     * elements. The list is complete before the class definition
     * finishes, so an instance can never observe it growing.
     */
    OseoClassElement *elements;
    size_t element_count;
    size_t element_capacity;
    size_t code_id;
    OseoFunctionKind function_kind;
    /*
     * ClassDefinitionEvaluation's [[ConstructorKind]]: true exactly when
     * the class definition had a ClassHeritage, including `extends
     * null`. A derived constructor's [[Construct]] creates no
     * `this` before the body; its `super()` does, so a caller must not
     * create a receiver for it or read the new target's `prototype` at
     * its own position.
     */
    bool derived_constructor;
    bool prototype_writable;
    /*
     * Where the synthetic `prototype` sits in OrdinaryOwnPropertyKeys
     * order: it is created after `length` and `name`, so it follows
     * exactly this many of the object's leading non-index string keys.
     * The property vector does not store `prototype`, and removal keeps
     * the surviving properties in creation order, so the count is two
     * at creation and drops by one whenever one of those two original
     * properties is deleted. A property later recreated under the same
     * name is appended instead, and the unchanged count keeps it after
     * `prototype` the way its later creation requires.
     */
    size_t prototype_key_position;
    /*
     * True when the function's code is non-strict, as only generated code
     * creates it through oseo_function_create_non_strict. Such a function
     * can be reported as a caller (ADR 0034); a built-in never is.
     */
    bool non_strict;
    /*
     * OSEO_LEGACY_ARGUMENTS_LIVE and OSEO_LEGACY_CALLER_LIVE: which of
     * the function's own `arguments` and `caller` properties are still
     * the synthetic live ones, kept outside the property vector. A
     * [[DefineOwnProperty]] moves one into the vector with the value it
     * has at that moment, and [[Delete]] removes it; either clears its
     * bit (ADR 0034).
     */
    uint8_t legacy_live;
    /*
     * The string-key rank in front of which the live `arguments`
     * appears in own-key order. It equals `prototype_key_position`
     * until `caller` moves into the vector ahead of `prototype`, and
     * deletion of an earlier key lowers both alike.
     */
    size_t legacy_arguments_position;
} OseoFunction;

#define OSEO_LEGACY_ARGUMENTS_LIVE ((uint8_t)1u)
#define OSEO_LEGACY_CALLER_LIVE ((uint8_t)2u)

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue result;
    OseoValue reaction_head;
    OseoValue reaction_tail;
    OseoValue unhandled_next;
    /*
     * The realm the promise was created in, undefined for the initial
     * realm. A promise is created by the %Promise% of the running realm,
     * which also creates its resolving functions, so settling the
     * allocation-free capability enters this realm as calling those
     * functions would.
     */
    OseoValue realm;
    const char *rejection_source_id;
    size_t rejection_source_id_length;
    size_t rejection_line;
    size_t rejection_column;
    OseoPromiseState state;
    bool handled;
    bool pending_report;
    bool reported;
    /* An OseoPromiseNative value; see the F4-09 block below. */
    uint8_t native_settlement;
} OseoPromise;

/*
 * One Shared Data Block. Unlike an ArrayBuffer's block it has no single
 * owner: every SharedArrayBuffer object that views it, in whichever agent
 * of the cluster created or received it, holds one reference, and the last
 * release frees it. `byte_length` is the block's own
 * [[ArrayBufferByteLengthData]], so a grow in one agent is the length every
 * other agent's buffer object reads, and `growable` and `max_byte_length`
 * let an agent that receives the block recreate the same buffer shape. The
 * bytes follow the header in the same allocation, reserved at the growable
 * maximum, so the block never moves. Agents of one cluster take turns on
 * one executing thread, and every read and write of the header or the
 * bytes happens on the thread that holds that turn, so the handoff's lock
 * orders them; the reference count is atomic only so that no release ever
 * depends on that argument.
 */
typedef struct {
    _Atomic size_t references;
    size_t byte_length;
    /* [[ArrayBufferMaxByteLength]] of a growable block, else 0. */
    size_t max_byte_length;
    bool growable;
    uint8_t bytes[];
} OseoSharedBlock;

/*
 * One ArrayBuffer. The Data Block lives outside the traced heap because
 * it holds bytes rather than values, so `data` is plain host memory that
 * exactly one buffer owns for the whole of its life: nothing else stores
 * the pointer, `array_buffer_detach` is the only operation that releases
 * it early, and the collector releases whatever survives when the object
 * dies. Every operation that hands the block to a copy allocates a
 * second block instead of sharing this one, which is what keeps transfer
 * free of both a stale pointer and a second owner.
 *
 * `data` is NULL exactly when no block is held, which is the detached
 * state and also the zero-byte allocation, so `detached` rather than the
 * pointer decides which of the two an operation observes.
 * `byte_length` is [[ArrayBufferByteLength]] and is 0 once detached. A
 * resizable buffer allocates `max_byte_length` bytes up front, as
 * AllocateArrayBuffer specifies, so `resize` moves `byte_length` inside
 * one stable block and never reallocates. A SharedArrayBuffer is the one
 * exception to the single owner: its bytes belong to the referenced
 * OseoSharedBlock above, which outlives any one buffer object.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    uint8_t *data;
    size_t byte_length;
    /* [[ArrayBufferMaxByteLength]], present only when resizable. */
    size_t max_byte_length;
    bool resizable;
    bool detached;
    /*
     * IsSharedArrayBuffer. A shared buffer is a SharedArrayBuffer: its
     * block is a Shared Data Block, `resizable` means growable, it is
     * never detached, and its length only grows. `block` is the shared
     * block this object references, and `data` points at its bytes, or
     * is NULL for an empty block. The block, not this object, owns the
     * length: read it through `array_buffer_current_length`,
     * because another agent's buffer object may have grown it.
     */
    bool shared;
    OseoSharedBlock *block;
} OseoArrayBuffer;

/*
 * The eleven DataView element types, in the order the prototype's get and
 * set accessors are created and dispatched. `OSEO_DATA_VIEW_ELEMENT_COUNT`
 * closes the range; nothing else may be appended without moving the code
 * IDs derived from these indexes.
 */
typedef enum {
    OSEO_DATA_VIEW_INT8 = 0,
    OSEO_DATA_VIEW_UINT8 = 1,
    OSEO_DATA_VIEW_INT16 = 2,
    OSEO_DATA_VIEW_UINT16 = 3,
    OSEO_DATA_VIEW_INT32 = 4,
    OSEO_DATA_VIEW_UINT32 = 5,
    OSEO_DATA_VIEW_FLOAT16 = 6,
    OSEO_DATA_VIEW_FLOAT32 = 7,
    OSEO_DATA_VIEW_FLOAT64 = 8,
    OSEO_DATA_VIEW_BIGINT64 = 9,
    OSEO_DATA_VIEW_BIGUINT64 = 10,
    OSEO_DATA_VIEW_ELEMENT_COUNT = 11,
} OseoDataViewElement;

/*
 * One DataView. `buffer` is [[ViewedArrayBuffer]] and is always an
 * ArrayBuffer value, so the collector traces it as an ordinary field and
 * the view keeps its buffer, and therefore that buffer's Data Block,
 * alive. A view never owns, allocates, or releases a Data Block: it holds
 * no pointer into one, and every access rereads the buffer's current
 * `data`, `byte_length`, and `detached` state through this reference.
 *
 * `byte_offset` is [[ByteOffset]]. `byte_length` is [[ByteLength]] when
 * `track_length` is false; when `track_length` is true, [[ByteLength]] is
 * the specification's `auto` and `byte_length` is meaningless, so every
 * read goes through `data_view_byte_length` instead of this field. A
 * length-tracking view exists only over a resizable buffer, but a later
 * transfer can detach that buffer, so neither flag implies the buffer's
 * current state.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue buffer;
    size_t byte_offset;
    size_t byte_length;
    bool track_length;
} OseoDataView;

/*
 * The twelve element representations of ECMA-262 2025 Table 73. Float16
 * was admitted after the other eleven, so it takes the next value and the
 * existing values stay stable.
 */
typedef enum {
    OSEO_TYPED_ARRAY_INT8 = 0,
    OSEO_TYPED_ARRAY_UINT8 = 1,
    OSEO_TYPED_ARRAY_UINT8_CLAMPED = 2,
    OSEO_TYPED_ARRAY_INT16 = 3,
    OSEO_TYPED_ARRAY_UINT16 = 4,
    OSEO_TYPED_ARRAY_INT32 = 5,
    OSEO_TYPED_ARRAY_UINT32 = 6,
    OSEO_TYPED_ARRAY_FLOAT32 = 7,
    OSEO_TYPED_ARRAY_FLOAT64 = 8,
    OSEO_TYPED_ARRAY_BIGINT64 = 9,
    OSEO_TYPED_ARRAY_BIGUINT64 = 10,
    OSEO_TYPED_ARRAY_FLOAT16 = 11,
} OseoTypedArrayKind;

/*
 * One typed view over an ArrayBuffer-owned Data Block. The view never owns
 * or caches the byte pointer, so a collection, resize, transfer, or detach
 * cannot leave a stale pointer. `array_length` is SIZE_MAX for a
 * length-tracking view over a resizable buffer.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue viewed_buffer;
    size_t byte_offset;
    size_t array_length;
    OseoTypedArrayKind element_kind;
} OseoTypedArray;

/*
 * One `Date.prototype` method. The enumerator order is the order the
 * prototype creates its properties in and the order the code IDs count
 * down from `OSEO_DATE_METHOD_CODE_ID_LAST`, so an entry's index is the
 * only identity the builder and the dispatcher share.
 * `[Symbol.toPrimitive]` follows the ECMA-262 21.4.4 methods because it
 * is the one entry keyed by a symbol rather than by its name; the Annex B
 * `getYear` and `setYear` come after it so no earlier code ID moves.
 */
typedef enum {
    OSEO_DATE_GET_DATE = 0,
    OSEO_DATE_GET_DAY = 1,
    OSEO_DATE_GET_FULL_YEAR = 2,
    OSEO_DATE_GET_HOURS = 3,
    OSEO_DATE_GET_MILLISECONDS = 4,
    OSEO_DATE_GET_MINUTES = 5,
    OSEO_DATE_GET_MONTH = 6,
    OSEO_DATE_GET_SECONDS = 7,
    OSEO_DATE_GET_TIME = 8,
    OSEO_DATE_GET_TIMEZONE_OFFSET = 9,
    OSEO_DATE_GET_UTC_DATE = 10,
    OSEO_DATE_GET_UTC_DAY = 11,
    OSEO_DATE_GET_UTC_FULL_YEAR = 12,
    OSEO_DATE_GET_UTC_HOURS = 13,
    OSEO_DATE_GET_UTC_MILLISECONDS = 14,
    OSEO_DATE_GET_UTC_MINUTES = 15,
    OSEO_DATE_GET_UTC_MONTH = 16,
    OSEO_DATE_GET_UTC_SECONDS = 17,
    OSEO_DATE_SET_DATE = 18,
    OSEO_DATE_SET_FULL_YEAR = 19,
    OSEO_DATE_SET_HOURS = 20,
    OSEO_DATE_SET_MILLISECONDS = 21,
    OSEO_DATE_SET_MINUTES = 22,
    OSEO_DATE_SET_MONTH = 23,
    OSEO_DATE_SET_SECONDS = 24,
    OSEO_DATE_SET_TIME = 25,
    OSEO_DATE_SET_UTC_DATE = 26,
    OSEO_DATE_SET_UTC_FULL_YEAR = 27,
    OSEO_DATE_SET_UTC_HOURS = 28,
    OSEO_DATE_SET_UTC_MILLISECONDS = 29,
    OSEO_DATE_SET_UTC_MINUTES = 30,
    OSEO_DATE_SET_UTC_MONTH = 31,
    OSEO_DATE_SET_UTC_SECONDS = 32,
    OSEO_DATE_TO_DATE_STRING = 33,
    OSEO_DATE_TO_ISO_STRING = 34,
    OSEO_DATE_TO_JSON = 35,
    OSEO_DATE_TO_LOCALE_DATE_STRING = 36,
    OSEO_DATE_TO_LOCALE_STRING = 37,
    OSEO_DATE_TO_LOCALE_TIME_STRING = 38,
    OSEO_DATE_TO_STRING = 39,
    OSEO_DATE_TO_TIME_STRING = 40,
    OSEO_DATE_TO_UTC_STRING = 41,
    OSEO_DATE_VALUE_OF = 42,
    OSEO_DATE_TO_PRIMITIVE = 43,
    /* The Annex B methods of B.2.3, after the symbol-keyed entry. */
    OSEO_DATE_GET_YEAR = 44,
    OSEO_DATE_SET_YEAR = 45,
    OSEO_DATE_METHOD_COUNT = 46,
} OseoDateMethod;

/*
 * One Date. `time_value` is [[DateValue]]: either NaN or an integral
 * Number in the reviewed time-value range, which TimeClip establishes at
 * every write. The slot holds no heap reference, so the collector traces
 * a Date exactly as it traces an ordinary object and no release path
 * owns anything beyond the ordinary property storage.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    double time_value;
} OseoDate;

/*
 * The outcome of validating or compiling one dynamic pattern.
 *
 * `INVALID` is the specified catchable `SyntaxError`, `UNSUPPORTED` is a
 * construct a later graph node owns and reports as a located `OSEO2001`
 * boundary, and `LIMIT` is one of the reviewed owned resource bounds.
 */
typedef enum {
    OSEO_REGEXP_VALID = 0,
    OSEO_REGEXP_INVALID = 1,
    OSEO_REGEXP_UNSUPPORTED = 2,
    OSEO_REGEXP_LIMIT = 3,
    OSEO_REGEXP_ALLOCATION_FAILURE = 4,
} OseoRegExpValidation;

/* The outcome of one match attempt over one program. */
typedef enum {
    OSEO_REGEXP_EXECUTION_MATCHED = 0,
    OSEO_REGEXP_EXECUTION_UNMATCHED = 1,
    OSEO_REGEXP_EXECUTION_LIMIT = 2,
    OSEO_REGEXP_EXECUTION_ALLOCATION = 3,
} OseoRegExpExecution;

/*
 * One immutable matcher artifact over one compiled program. The
 * generic matcher consumes UTF-16 source and the normalized flag mask;
 * keeping both as traced values makes the artifact independent from the
 * RegExp wrapper that owns it and lets a later executor allocate only its
 * mutable work area. `program` is native memory this artifact alone
 * owns unless `owns_program` is false, which is how every artifact
 * built from one ahead-of-time literal descriptor shares its static
 * program.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue source;
    OseoValue flags;
    OseoRegExpProgram *program;
    size_t capture_count;
    size_t instruction_count;
    uint16_t flag_mask;
    bool owns_program;
} OseoRegExpMatcher;

/*
 * One initialized RegExp object. `matcher` is undefined only between
 * RegExpAlloc and a successful RegExpInitialize; no such partial object is
 * returned to source code. `lastIndex` is ordinary own property storage so
 * every generic property operation observes its specified descriptor.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue matcher;
} OseoRegExp;

/* One insertion-ordered Set element slot. A deleted slot remains in the
 * sequence so iterators already past it keep their cursor, while a re-added
 * value receives a fresh slot at the end. */
typedef struct {
    OseoValue value;
    bool present;
} OseoSetElement;

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoSetElement *elements;
    size_t element_capacity;
    size_t element_count;
    size_t size;
} OseoSet;

typedef enum {
    OSEO_SET_ITERATOR_VALUE = 0,
    OSEO_SET_ITERATOR_ENTRY = 1,
} OseoSetIteratorKind;

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue set;
    size_t index;
    OseoSetIteratorKind kind;
    bool done;
} OseoSetIterator;

/*
 * Source-visible weak collections wrap the collector-only ephemeron,
 * weak-reference, and finalization records declared earlier.
 * A WeakMap or WeakSet strongly owns one ephemeron table, a WeakRef one
 * weak reference, and a FinalizationRegistry one registry record, so the
 * collector's fixed point, clearing, and scheduling apply unchanged. The
 * two collection kinds share a layout; WeakSet stores undefined values.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue table;
} OseoWeakCollection;

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue reference;
} OseoWeakRef;

/*
 * A DisposableStack or AsyncDisposableStack, or a DisposeCapability. A
 * stack's traced `capability` is the separate capability record it adds
 * to and disposes, so a method that captured it keeps adding to the same
 * record even after `move` hands that record to another stack; a
 * capability record, whether a stack's or a `using` scope's, has
 * `capability_only` set and no capability of its own. A capability's
 * `resources` holds `resource_count` traced values,
 * three per DisposableResource in the order they were added: the
 * resource value, its dispose method (undefined for the null resource of
 * an asynchronous hint), and a Number of OSEO_DISPOSE_* flags. The host
 * buffer belongs to this record alone; `move` hands it to a new stack and
 * leaves this one empty.
 *
 * The remaining fields are one DisposeResources in progress. `has_error`
 * and the traced `error` are its completion. An asynchronous run also
 * keeps the resources still to visit (`cursor`), the needsAwait and
 * hasAwaited flags, what its pending Await is for (`phase`), the traced
 * promise it settles when it finishes (undefined for a `using` scope),
 * and the two traced reactions that resume it. A `using` scope's run
 * instead stops at each Await with the traced `await_value`, which
 * generated code awaits in its own suspended frame before continuing.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue *resources;
    size_t resource_count;
    size_t resource_capacity;
    bool async;
    bool disposed;
    /* A capability record, which no source value can reach. */
    bool capability_only;
    bool has_error;
    /* A dispose method's failure replaced the completion the run began
     * with, so generated code must throw the stored error itself. */
    bool error_changed;
    bool needs_await;
    bool has_awaited;
    /* A `using` scope's run stopped at an Await of `await_value`. */
    bool awaiting;
    int phase;
    size_t cursor;
    OseoValue capability;
    OseoValue error;
    OseoValue await_value;
    OseoValue promise;
    OseoValue on_fulfilled;
    OseoValue on_rejected;
} OseoDisposableStack;

/* The pending Await settles a dispose method's result. */
#define OSEO_DISPOSE_PHASE_RESULT 0
/* The pending Await(undefined) precedes a synchronous resource. */
#define OSEO_DISPOSE_PHASE_TICK 1
/* The pending Await(undefined) ends the run. */
#define OSEO_DISPOSE_PHASE_FINAL 2
/* The run has finished and its completion waits in the record. */
#define OSEO_DISPOSE_PHASE_DONE 3

/* The resource was added with the async-dispose hint. */
#define OSEO_DISPOSE_ASYNC_HINT 1
/* `adopt`: the method is called with undefined and the value argument. */
#define OSEO_DISPOSE_ADOPTED 2
/* An async-dispose hint fell back to @@dispose, so the method's result is
 * discarded and replaced by a promise for undefined. */
#define OSEO_DISPOSE_SYNC_FALLBACK 4

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue registry;
} OseoFinalizationRegistryObject;

typedef enum {
    OSEO_REACTION_NORMAL = 0,
    OSEO_REACTION_ALL = 1,
    OSEO_REACTION_RACE = 2,
    OSEO_REACTION_ALL_SETTLED = 3,
    OSEO_REACTION_ANY = 4,
    /*
     * The fulfilled and rejected steps ExecuteAsyncModule attaches to an
     * asynchronous module's evaluation promise; `index` names the module
     * table entry and both handler slots hold its evaluator.
     */
    OSEO_REACTION_MODULE = 5,
    /*
     * The two steps of ContinueDynamicImport for one `import()` call.
     * `capability` holds the call's promise and `index` the target's
     * module table entry; both handler slots hold the target's evaluator,
     * which only supplies the job's realm. The first step runs Link and
     * Evaluate; the second settles the call's promise from the evaluation
     * promise it was attached to.
     */
    OSEO_REACTION_IMPORT_EVALUATE = 6,
    OSEO_REACTION_IMPORT_SETTLE = 7,
} OseoReactionKind;

typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue on_fulfilled;
    OseoValue on_rejected;
    OseoValue capability;
    OseoValue aggregate;
    size_t index;
    OseoReactionKind kind;
} OseoPromiseReaction;

typedef struct {
    OseoHeapObject header;
    OseoValue capability;
    OseoValue values;
    size_t remaining;
    bool settled;
} OseoPromiseAggregate;

/* The Cyclic Module Record [[Status]] values after linking. */
typedef enum {
    OSEO_MODULE_LINKED = 0,
    OSEO_MODULE_EVALUATING = 1,
    OSEO_MODULE_EVALUATING_ASYNC = 2,
    OSEO_MODULE_EVALUATED = 3,
} OseoModuleStatus;

/* An empty [[CycleRoot]] or DFS index. */
#define OSEO_MODULE_NONE SIZE_MAX
/* The unset and done values of [[AsyncEvaluationOrder]]. */
#define OSEO_MODULE_ASYNC_UNSET 0u
#define OSEO_MODULE_ASYNC_DONE UINT64_MAX

/*
 * One module table entry: the build's compiled evaluator, top-level
 * await flag, namespace object, and static requested modules in source
 * order, followed by the evaluation state of a Cyclic Module Record.
 * Module indices name entries of the same table. The four values are
 * traced through the context, which keeps the table for the life of the
 * program. The namespace is undefined for a module no `import()` names.
 */
typedef struct {
    OseoValue evaluator;
    OseoValue namespace_object;
    OseoValue top_level_capability;
    OseoValue evaluation_error;
    bool errored;
    bool has_top_level_await;
    /* Set only while GatherAvailableAncestors lists this module. */
    bool gathered;
    OseoModuleStatus status;
    size_t dfs_index;
    size_t dfs_ancestor_index;
    size_t cycle_root;
    uint64_t async_evaluation_order;
    size_t pending_async_dependencies;
    size_t *async_parents;
    size_t async_parent_count;
    size_t async_parent_capacity;
    size_t *requested;
    size_t requested_count;
} OseoModuleRecord;

/*
 * One InnerModuleEvaluation activation on the driver's explicit frame
 * stack: the module, its next request position, and whether that request
 * entered a module whose frame is above this one.
 */
typedef struct {
    size_t module;
    size_t position;
    bool entered_request;
} OseoModuleFrame;

/*
 * The program's module table, installed once by the module graph's
 * top-level script. `stack` is the InnerModuleEvaluation stack and
 * `frames` its activations, each bounded by the module count because a
 * module enters at most once per Evaluate. `async_evaluation_count` is
 * the agent's module async evaluation count, which this runtime never
 * resets.
 */
typedef struct {
    OseoModuleRecord *records;
    size_t count;
    size_t *stack;
    size_t stack_count;
    OseoModuleFrame *frames;
    size_t frame_count;
    uint64_t async_evaluation_count;
    /* True while Evaluate walks the graph and runs evaluators. */
    bool evaluating;
} OseoModuleTable;

typedef enum {
    OSEO_JOB_REACTION = 1,
    OSEO_JOB_THENABLE = 2,
} OseoJobKind;

typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue primary;
    OseoValue secondary;
    OseoValue argument;
    /*
     * The realm HostEnqueuePromiseJob receives: the realm of the
     * reaction's handler or of the thenable's `then`, and the realm that
     * enqueued the job when there is no such function or GetFunctionRealm
     * would throw. The job runs with this realm as the running realm.
     */
    OseoValue realm;
    OseoJobKind kind;
    bool fulfilled;
} OseoJob;

/*
 * One host timeout job. A `setTimeout` timer calls `callback` with the
 * values in `arguments`. A timer whose `waiter` is an Atomics waiter is
 * the EnqueueAtomicsWaitAsyncTimeoutJob of that waiter instead: it has no
 * callback, takes id 0 so `clearTimeout` can never name it, and times the
 * waiter out only if the waiter is still in its list when the job runs.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue callback;
    OseoValue arguments;
    OseoValue waiter;
    uint64_t deadline;
    uint64_t id;
    uint64_t order;
    size_t argument_count;
    bool canceled;
} OseoTimer;

/*
 * The fourteen Atomics functions, in code-ID and creation order. `pause`
 * was admitted after the other thirteen, so it takes the next value and
 * the existing code IDs stay stable.
 */
typedef enum {
    OSEO_ATOMICS_ADD = 0,
    OSEO_ATOMICS_AND = 1,
    OSEO_ATOMICS_COMPARE_EXCHANGE = 2,
    OSEO_ATOMICS_EXCHANGE = 3,
    OSEO_ATOMICS_IS_LOCK_FREE = 4,
    OSEO_ATOMICS_LOAD = 5,
    OSEO_ATOMICS_NOTIFY = 6,
    OSEO_ATOMICS_OR = 7,
    OSEO_ATOMICS_STORE = 8,
    OSEO_ATOMICS_SUB = 9,
    OSEO_ATOMICS_WAIT = 10,
    OSEO_ATOMICS_WAIT_ASYNC = 11,
    OSEO_ATOMICS_XOR = 12,
    OSEO_ATOMICS_PAUSE = 13,
    OSEO_ATOMICS_OPERATION_COUNT = 14,
} OseoAtomicsOperation;

/*
 * One Waiter Record of an `Atomics.waitAsync` call. A waiter's WaiterList
 * is the pair of its Shared Data Block and `byte_index`. The context's
 * FIFO list roots every pending waiter of this agent, and a waiter roots
 * its buffer, which keeps the block alive, its promise, and the timeout
 * job in `timer`, which is undefined for an infinite timeout. `listed` is
 * whether the waiter is still pending, which the timeout job reads.
 *
 * In an ordinary program this agent is the whole cluster, the context
 * list is the WaiterList store, and `Atomics.wait` never creates a
 * waiter: a waiting agent is suspended, so no code in the cluster can run
 * to notify it. In a multi-agent cluster the store is the cluster's, and
 * `record` is this waiter's entry there, which runtime_agent.c owns.
 */
typedef struct {
    OseoHeapObject header;
    OseoValue next;
    OseoValue buffer;
    OseoValue promise;
    OseoValue timer;
    const OseoSharedBlock *block;
    void *record;
    size_t byte_index;
    bool listed;
} OseoAtomicsWaiter;

/*
 * One [[MapData]] record. A deleted entry becomes a tombstone in place
 * (`live` false, both values cleared) instead of being removed, because
 * %MapIteratorPrototype%.next holds a plain index into this array and a
 * removal that shifted later entries would skip or misalign a
 * concurrently live iterator over the same map.
 */
typedef struct {
    OseoValue key;
    OseoValue value;
    bool live;
} OseoMapEntry;

typedef struct {
    OseoOrdinaryObject ordinary;
    OseoMapEntry *entries;
    size_t entry_count;
    size_t entry_capacity;
    /* The live record count, kept incrementally so
     * Map.prototype.size never scans past tombstones. */
    size_t live_count;
} OseoMap;

/* [[MapIterationKind]]. */
typedef enum {
    OSEO_MAP_ITERATION_KEY = 0,
    OSEO_MAP_ITERATION_VALUE = 1,
    OSEO_MAP_ITERATION_KEY_VALUE = 2,
} OseoMapIterationKind;

/*
 * The lazy helper an %Iterator.prototype% method returns (27.1.4). Each
 * kind is the ECMA-262 abstract closure that helper creates, so the kind
 * alone decides what one resumption does.
 */
typedef enum {
    OSEO_ITERATOR_HELPER_MAP = 0,
    OSEO_ITERATOR_HELPER_FILTER = 1,
    OSEO_ITERATOR_HELPER_TAKE = 2,
    OSEO_ITERATOR_HELPER_DROP = 3,
    OSEO_ITERATOR_HELPER_FLAT_MAP = 4,
    /*
     * Iterator.concat. It has no underlying iterator: `callback` holds
     * an internal array of [[OpenMethod]] and [[Iterable]] pairs,
     * `remaining` the pair count, `counter` the next pair to open, and
     * the inner fields the iterator currently being forwarded.
     */
    OSEO_ITERATOR_HELPER_CONCAT = 5,
    /*
     * Iterator.zip and Iterator.zipKeyed. They have no single
     * underlying iterator: `callback` holds an internal array of
     * iterator, next method, and padding triples, where a null iterator
     * has left [[UnderlyingIterators]]; `remaining` is the iterator
     * count; `counter` the mode; and `underlying_next` the internal key
     * array of zipKeyed, or undefined for zip.
     */
    OSEO_ITERATOR_HELPER_ZIP = 6,
} OseoIteratorHelperKind;

/*
 * [[GeneratorState]] of one helper. The helper closures suspend only at
 * their single yield, so the four specified states are what a
 * resumption, a `return`, and the re-entrancy check need: a helper that
 * has never run closes its underlying iterator directly, a suspended one
 * resumes its loop, an executing one rejects re-entry, and a completed
 * one answers `done` without touching the underlying iterator again.
 */
typedef enum {
    OSEO_ITERATOR_HELPER_SUSPENDED_START = 0,
    OSEO_ITERATOR_HELPER_SUSPENDED_YIELD = 1,
    OSEO_ITERATOR_HELPER_EXECUTING = 2,
    OSEO_ITERATOR_HELPER_COMPLETED = 3,
} OseoIteratorHelperState;

/*
 * One Iterator Helper object. It is an ordinary object with the extra
 * state its closure would have captured: the [[UnderlyingIterator]]
 * record, the mapper or predicate, the counter that record passes to
 * that callback, the remaining count `take` and `drop` decrement, and
 * the inner iterator record `flatMap` is currently flattening.
 *
 * Every value here is traced through this object alone, so a helper the
 * program still holds keeps its underlying iterator, its callback, and
 * its in-flight inner iterator alive across a collection at any
 * safepoint inside a resumption.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoValue underlying_iterator;
    OseoValue underlying_next;
    /* The mapper or predicate; undefined for `take` and `drop`. */
    OseoValue callback;
    /* The flatMap inner iterator record, live while `inner_alive`. */
    OseoValue inner_iterator;
    OseoValue inner_next;
    /*
     * `take`'s and `drop`'s remaining count, possibly infinite. The
     * specified countdown is over mathematical values, and subtracting
     * one from a double above 2**53 does not change it, so a limit that
     * large would never reach zero here. That is unobservable: reaching
     * it needs more than 2**53 steps of the underlying iterator, which
     * no program can perform.
     */
    double remaining;
    /* The counter one callback receives as its second argument. */
    double counter;
    bool inner_alive;
    /* True once `drop` has skipped its prefix. */
    bool prefix_dropped;
    OseoIteratorHelperKind kind;
    OseoIteratorHelperState state;
} OseoIteratorHelper;

typedef struct {
    OseoOrdinaryObject ordinary;
    /*
     * [[Map]]. Undefined once exhausted, matching
     * %MapIteratorPrototype%.next's specified step of setting it to
     * undefined after the entries list is exhausted, so a repeated call
     * takes the same short return without re-deriving that state.
     */
    OseoValue target;
    /* [[MapNextIndex]]. */
    size_t index;
    OseoMapIterationKind kind;
} OseoMapIterator;

/* The dense index hint of an empty property vector, which always holds. */
static inline void oseo_internal_init_dense_index(OseoOrdinaryObject *object) {
    object->dense_index_base = 0u;
    object->dense_index_count = 0u;
    object->dense_index_known = true;
}

static inline OseoValue tagged(uint64_t tag, uint64_t payload) {
    return OSEO_CANONICAL_NAN | (tag << OSEO_TAG_SHIFT) |
        (payload & OSEO_PAYLOAD_MASK);
}
static inline uint64_t tag_of(OseoValue value) {
    if ((value & OSEO_CANONICAL_NAN) != OSEO_CANONICAL_NAN) {
        return 0u;
    }
    return (value >> OSEO_TAG_SHIFT) & UINT64_C(7);
}
static inline OseoHeapObject *heap_object(OseoValue value) {
    uintptr_t address = (uintptr_t)(value & OSEO_PAYLOAD_MASK);
    return (OseoHeapObject *)address;
}
static inline OseoString *string_object(OseoValue value) {
    return (OseoString *)heap_object(value);
}
static inline OseoEnvironment *environment_object(OseoValue value) {
    return (OseoEnvironment *)heap_object(value);
}
/* OseoValue is uint64_t, so the suffix needs no alignment or alias cast. */
static inline uint64_t *environment_heap_bitmap(OseoEnvironment *environment) {
    return environment->slots + environment->slot_count;
}
static inline OseoOrdinaryObject *ordinary_object(OseoValue value) {
    return (OseoOrdinaryObject *)heap_object(value);
}
static inline OseoCell *cell_object(OseoValue value) {
    return (OseoCell *)heap_object(value);
}
static inline OseoPrivateName *private_name_object(OseoValue value) {
    return (OseoPrivateName *)heap_object(value);
}
static inline OseoSymbol *symbol_object(OseoValue value) {
    return (OseoSymbol *)heap_object(value);
}
static inline OseoFunction *function_object(OseoValue value) {
    return (OseoFunction *)heap_object(value);
}
static inline OseoProxy *proxy_object(OseoValue value) {
    return (OseoProxy *)heap_object(value);
}
static inline OseoPromise *promise_object(OseoValue value) {
    return (OseoPromise *)heap_object(value);
}
static inline OseoPromiseReaction *reaction_object(OseoValue value) {
    return (OseoPromiseReaction *)heap_object(value);
}
static inline OseoPromiseAggregate *aggregate_object(OseoValue value) {
    return (OseoPromiseAggregate *)heap_object(value);
}
static inline OseoJob *job_object(OseoValue value) {
    return (OseoJob *)heap_object(value);
}
static inline OseoAsyncGeneratorRequest *request_object(OseoValue value) {
    return (OseoAsyncGeneratorRequest *)heap_object(value);
}
static inline OseoTimer *timer_object(OseoValue value) {
    return (OseoTimer *)heap_object(value);
}
static inline OseoAtomicsWaiter *atomics_waiter_object(OseoValue value) {
    return (OseoAtomicsWaiter *)heap_object(value);
}
static inline OseoMap *map_object(OseoValue value) {
    return (OseoMap *)heap_object(value);
}
static inline OseoMapIterator *map_iterator_object(OseoValue value) {
    return (OseoMapIterator *)heap_object(value);
}
static inline OseoEphemeronTable *ephemeron_table_object(OseoValue value) {
    return (OseoEphemeronTable *)heap_object(value);
}
static inline OseoEphemeronEntry *ephemeron_entry_object(OseoValue value) {
    return (OseoEphemeronEntry *)heap_object(value);
}
static inline OseoWeakReference *weak_reference_object(OseoValue value) {
    return (OseoWeakReference *)heap_object(value);
}
static inline OseoFinalizationRegistry *finalization_registry_object(
    OseoValue value
) {
    return (OseoFinalizationRegistry *)heap_object(value);
}
static inline OseoFinalizationCell *finalization_cell_object(OseoValue value) {
    return (OseoFinalizationCell *)heap_object(value);
}
static inline OseoResult normal(OseoValue value) {
    OseoResult result = {OSEO_STATUS_NORMAL, value};
    return result;
}
static inline OseoResult failure(
    OseoContext *context,
    const char *code,
    const char *message
) {
    context->error_code = code;
    context->error_message = message;
    context->has_diagnostic = true;
    OseoResult result = {OSEO_STATUS_THROW, oseo_undefined()};
    return result;
}
static inline uint64_t double_bits(double value) {
    uint64_t bits;
    memcpy(&bits, &value, sizeof(bits));
    return bits;
}
static inline double bits_double(uint64_t bits) {
    double value;
    memcpy(&value, &bits, sizeof(value));
    return value;
}
static inline bool is_number(OseoValue value) {
    return tag_of(value) == 0u || tag_of(value) == OSEO_TAG_SMI;
}
static inline bool is_string(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_STRING;
}
static inline bool is_bigint(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_BIGINT;
}
static inline OseoBigInt *bigint_object(OseoValue value) {
    return (OseoBigInt *)heap_object(value);
}
static inline bool is_environment(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_ENVIRONMENT;
}
static inline bool is_cell(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_CELL;
}
static inline bool is_symbol(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_SYMBOL;
}
/*
 * True when left and right are two distinct heap values that represent one
 * GlobalSymbolRegistry entry. The registry is process-wide while each
 * context roots its own representative per entry, so a representative that
 * crosses a context boundary is a distinct heap value naming the same
 * registered symbol. Every symbol identity rule, strict and loose equality,
 * SameValue, SameValueZero, and property-key equality among them, consults
 * this after its ordinary pointer test fails. Comparing entry pointers keeps
 * identity exact without any context reading or tracing another context's
 * heap. A unique or well-known symbol has no entry and so never matches one.
 * `oseo_internal_local_symbol` covers the storing side of the same rule.
 */
static inline bool same_registered_symbol(
    OseoValue left,
    OseoValue right
) {
    if (!is_symbol(left) || !is_symbol(right)) return false;
    const void *entry = symbol_object(left)->registry_entry;
    return entry != NULL && entry == symbol_object(right)->registry_entry;
}
static inline bool is_private_name(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_PRIVATE_NAME;
}
static inline bool is_array_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_OBJECT &&
        ordinary_object(value)->iterator_kind >= OSEO_ARRAY_ITERATOR_KEY &&
        ordinary_object(value)->iterator_kind <=
            OSEO_ARRAY_ITERATOR_KEY_AND_VALUE;
}
static inline bool is_string_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_OBJECT &&
        ordinary_object(value)->iterator_kind == OSEO_STRING_ITERATOR_VALUE;
}
static inline bool is_regexp_string_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_OBJECT &&
        ordinary_object(value)->regexp_string_iterator;
}
static inline bool is_async_from_sync_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_OBJECT &&
        ordinary_object(value)->async_from_sync;
}
static inline bool is_wrap_for_valid_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_OBJECT &&
        ordinary_object(value)->wrap_for_valid_iterator;
}
static inline bool is_function(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_FUNCTION;
}
static inline bool is_proxy(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_PROXY;
}
static inline bool is_callable(OseoValue value) {
    return is_function(value) ||
        (is_proxy(value) && proxy_object(value)->callable);
}
static inline bool function_is_constructible(OseoValue value) {
    if (is_proxy(value)) return proxy_object(value)->constructible;
    if (!is_function(value)) return false;
    OseoFunctionKind kind;
    while (true) {
        kind = function_object(value)->function_kind;
        if (kind != OSEO_FUNCTION_BOUND) break;
        value = function_object(value)->bound_target;
        if (is_proxy(value)) return proxy_object(value)->constructible;
        if (!is_function(value)) return false;
    }
    if (kind == OSEO_FUNCTION_INTERNAL &&
        function_object(value)->code_id == OSEO_PROXY_CONSTRUCTOR_CODE_ID) {
        return true;
    }
    return kind == OSEO_FUNCTION_ORDINARY || kind == OSEO_FUNCTION_CLASS;
}
/*
 * True for the functions that own a synthetic `prototype` data
 * property. A generator function is not constructible yet still exposes
 * the object that serves %GeneratorPrototype% to its generators, and a
 * class constructor exposes the object that carries its methods.
 * `prototype_writable` distinguishes the writable ordinary and generator
 * property from a class's read-only one.
 */
static inline bool function_has_prototype_property(OseoValue value) {
    if (!is_function(value)) return false;
    OseoFunctionKind kind = function_object(value)->function_kind;
    return kind == OSEO_FUNCTION_ORDINARY ||
        kind == OSEO_FUNCTION_GENERATOR ||
        kind == OSEO_FUNCTION_ASYNC_GENERATOR ||
        kind == OSEO_FUNCTION_CLASS;
}

/*
 * True for a non-strict `function` declaration or expression that is
 * neither async nor a generator: the functions created with own
 * `caller` and `arguments` properties and reported as callers
 * (ADR 0034). Every one also has `prototype`.
 */
static inline bool oseo_internal_has_legacy_caller(OseoValue value) {
    if (!is_function(value)) return false;
    const OseoFunction *function = function_object(value);
    return function->non_strict &&
        function->function_kind == OSEO_FUNCTION_ORDINARY;
}

/*
 * The OSEO_LEGACY_*_LIVE bit for `key` when it names a still-live
 * synthetic `arguments` or `caller` of `value`, and 0 otherwise. A
 * property moved into the vector or deleted answers 0 and is then an
 * ordinary property or absent.
 */
bool oseo_internal_string_is_ascii(OseoValue value, const char *text);
static inline uint8_t oseo_internal_legacy_live_key(
    OseoValue value,
    OseoValue key
) {
    if (!is_function(value)) return 0u;
    uint8_t live = function_object(value)->legacy_live;
    if (live == 0u) return 0u;
    if ((live & OSEO_LEGACY_CALLER_LIVE) != 0u &&
        oseo_internal_string_is_ascii(key, "caller")) {
        return OSEO_LEGACY_CALLER_LIVE;
    }
    if ((live & OSEO_LEGACY_ARGUMENTS_LIVE) != 0u &&
        oseo_internal_string_is_ascii(key, "arguments")) {
        return OSEO_LEGACY_ARGUMENTS_LIVE;
    }
    return 0u;
}
static inline bool is_generator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_OBJECT &&
        ordinary_object(value)->generator != NULL;
}
/* True for the generator record an asynchronous generator function
 * created, which reports every step through a promise. */
static inline bool is_async_generator(OseoValue value) {
    return is_generator(value) &&
        ordinary_object(value)->generator->asynchronous &&
        !ordinary_object(value)->generator->async_function;
}
static inline bool function_has_lexical_this(OseoValue value) {
    if (!is_function(value)) return false;
    OseoFunctionKind kind = function_object(value)->function_kind;
    return kind == OSEO_FUNCTION_ARROW ||
        kind == OSEO_FUNCTION_ASYNC_ARROW;
}
static inline bool is_promise(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_PROMISE;
}
static inline bool is_array_buffer(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_ARRAY_BUFFER;
}
static inline OseoArrayBuffer *array_buffer_object(OseoValue value) {
    return (OseoArrayBuffer *)heap_object(value);
}
/*
 * [[ArrayBufferByteLength]]. A shared buffer reads it from its Shared Data
 * Block, which every agent's buffer object for that block observes.
 */
static inline size_t array_buffer_current_length(
    const OseoArrayBuffer *buffer
) {
    return buffer->block != NULL
        ? buffer->block->byte_length
        : buffer->byte_length;
}
static inline bool is_data_view(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_DATA_VIEW;
}
static inline OseoDataView *data_view_object(OseoValue value) {
    return (OseoDataView *)heap_object(value);
}
static inline bool is_date(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_DATE;
}
static inline OseoDate *date_object(OseoValue value) {
    return (OseoDate *)heap_object(value);
}
static inline bool is_regexp(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_REGEXP;
}
static inline OseoRegExp *regexp_object(OseoValue value) {
    return (OseoRegExp *)heap_object(value);
}
static inline OseoRegExpMatcher *regexp_matcher_object(OseoValue value) {
    return (OseoRegExpMatcher *)heap_object(value);
}
static inline bool is_map(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_MAP;
}
static inline bool is_map_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_MAP_ITERATOR;
}
static inline bool is_iterator_helper(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_ITERATOR_HELPER;
}
static inline OseoIteratorHelper *iterator_helper_object(OseoValue value) {
    return (OseoIteratorHelper *)heap_object(value);
}
static inline bool is_set(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_SET;
}
static inline OseoSet *set_object(OseoValue value) {
    return (OseoSet *)heap_object(value);
}
static inline bool is_set_iterator(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_SET_ITERATOR;
}
static inline OseoSetIterator *set_iterator_object(OseoValue value) {
    return (OseoSetIterator *)heap_object(value);
}
static inline bool is_typed_array(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_TYPED_ARRAY;
}
static inline OseoTypedArray *typed_array_object(OseoValue value) {
    return (OseoTypedArray *)heap_object(value);
}
static inline bool is_weak_map(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_WEAK_MAP;
}
static inline bool is_weak_set(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_WEAK_SET;
}
static inline OseoWeakCollection *weak_collection_object(OseoValue value) {
    return (OseoWeakCollection *)heap_object(value);
}
static inline bool is_weak_ref(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_WEAK_REF;
}
static inline OseoWeakRef *weak_ref_object(OseoValue value) {
    return (OseoWeakRef *)heap_object(value);
}
static inline bool is_disposable_stack(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_DISPOSABLE_STACK;
}
static inline OseoDisposableStack *disposable_stack_object(OseoValue value) {
    return (OseoDisposableStack *)heap_object(value);
}
static inline bool is_realm_record(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_REALM;
}
static inline OseoRealmRecord *realm_record_object(OseoValue value) {
    return (OseoRealmRecord *)heap_object(value);
}
static inline bool is_finalization_registry_object(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_FINALIZATION_REGISTRY_OBJECT;
}
static inline OseoFinalizationRegistryObject *
finalization_registry_wrapper_object(OseoValue value) {
    return (OseoFinalizationRegistryObject *)heap_object(value);
}
static inline bool is_object(OseoValue value) {
    if (tag_of(value) != OSEO_TAG_HEAP) return false;
    OseoHeapKind kind = heap_object(value)->kind;
    return kind == OSEO_HEAP_OBJECT || kind == OSEO_HEAP_ARRAY ||
        kind == OSEO_HEAP_FUNCTION || kind == OSEO_HEAP_PROMISE ||
        kind == OSEO_HEAP_ARRAY_BUFFER || kind == OSEO_HEAP_MAP ||
        kind == OSEO_HEAP_MAP_ITERATOR || kind == OSEO_HEAP_DATA_VIEW ||
        kind == OSEO_HEAP_DATE || kind == OSEO_HEAP_REGEXP ||
        kind == OSEO_HEAP_ITERATOR_HELPER || kind == OSEO_HEAP_PROXY ||
        kind == OSEO_HEAP_SET || kind == OSEO_HEAP_SET_ITERATOR ||
        kind == OSEO_HEAP_TYPED_ARRAY || kind == OSEO_HEAP_WEAK_MAP ||
        kind == OSEO_HEAP_WEAK_SET || kind == OSEO_HEAP_WEAK_REF ||
        kind == OSEO_HEAP_FINALIZATION_REGISTRY_OBJECT ||
        kind == OSEO_HEAP_DISPOSABLE_STACK ||
        kind == OSEO_HEAP_NATIVE_HANDLE;
}
static inline bool is_enumeration(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_ENUMERATION;
}
static inline OseoEnumeration *enumeration_object(OseoValue value) {
    return (OseoEnumeration *)heap_object(value);
}
static inline bool is_array(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_ARRAY;
}
static inline int64_t smi_value(OseoValue value) {
    uint64_t payload = value & OSEO_PAYLOAD_MASK;
    if ((payload & UINT64_C(0x0000800000000000)) != 0u) {
        payload |= UINT64_C(0xffff000000000000);
    }
    return (int64_t)payload;
}
static inline double number_value(OseoValue value) {
    if (tag_of(value) == OSEO_TAG_SMI) return (double)smi_value(value);
    return bits_double(value);
}
static inline bool is_nullish(OseoValue value) {
    uint64_t tag = tag_of(value);
    return tag == OSEO_TAG_NULL || tag == OSEO_TAG_UNDEFINED;
}
/*
 * Cross-component helpers. Each is defined in exactly one
 * runtime translation unit.
 */
typedef OseoResult (*OseoBuiltinDispatcher)(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_realm_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * Materializes the running realm's %eval%. Defined in runtime_realm.c.
 */
OseoResult oseo_internal_eval_intrinsic(OseoContext *context);
/*
 * Adds the realm members of the test262 host to `host`, the `$262` object
 * of the running realm: `createRealm`, which creates a realm and returns
 * that realm's own host object, and `global`, the running realm's global
 * object. Defined in runtime_realm.c.
 */
OseoResult oseo_internal_realm_host_install(
    OseoContext *context,
    OseoValue host
);
OseoResult oseo_internal_function_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * True when `code_id` names one of the reserved built-in ranges, so the
 * function that carries it runs a runtime component rather than
 * generated code. A built-in constructor owns the position at which it
 * performs GetPrototypeFromConstructor, so a caller that pre-creates the
 * ordinary receiver must not read `newTarget`'s `prototype` for it.
 */
bool oseo_internal_builtin_code_id(size_t code_id);

/*
 * GetPrototypeFromConstructor's observable step, Get(constructor,
 * "prototype"), for a built-in constructor that performs
 * OrdinaryCreateFromConstructor at the position its own clause gives
 * it. A bound function owns no `prototype`, so a program can define an
 * accessor one on it and observe both the call and an abrupt
 * completion; reading the synthetic slot would observe neither. The
 * caller applies the intrinsic default for a non-object result, because
 * each clause names its own and several of them are built lazily.
 * Defined in runtime_function.c.
 */
OseoResult oseo_internal_constructor_prototype(
    OseoContext *context,
    OseoValue constructor
);

/*
 * The receiver an ordinary [[Construct]] allocates for `constructor`
 * from the `prototype` value already read: that object, or the
 * %Object.prototype% of GetFunctionRealm(constructor) for any other
 * value. A Proxy constructor owns its receiver, so the running realm's
 * default serves only as an unused placeholder there. Defined in
 * runtime_function.c.
 */
OseoResult oseo_internal_function_receiver(
    OseoContext *context,
    OseoValue constructor,
    OseoValue prototype
);

/*
 * GetFunctionRealm. The result value is the realm record of the function
 * the bound-function and Proxy walk reaches, undefined for the initial
 * realm, and the running realm's record for any other object, as the
 * clause's final step requires. Reaching a revoked Proxy throws a
 * TypeError of the running realm. Defined in runtime_function.c.
 */
OseoResult oseo_internal_function_realm(
    OseoContext *context,
    OseoValue constructor
);

/*
 * The realm an execution of `function` that the runtime starts itself
 * runs in: GetFunctionRealm of a callable, or the running realm for a
 * non-callable value and wherever GetFunctionRealm would throw, as
 * NewPromiseReactionJob and NewPromiseResolveThenableJob require. A
 * generator resumption uses it for the generator function's realm. It
 * never throws or allocates. Defined in runtime_realm.c.
 */
OseoValue oseo_internal_callee_realm(OseoContext *context, OseoValue function);

/*
 * The realm-owned state a realm value names: the initial realm for
 * undefined and the record of a realm heap object otherwise. Defined in
 * runtime_function.c.
 */
OseoRealm *oseo_internal_realm_state(
    OseoContext *context,
    OseoValue realm_value
);

/*
 * One intrinsic of the realm `realm_value` names, materialized in that
 * realm. Every function and object the materialization creates belongs
 * to that realm, so the running realm is entered for its duration and
 * restored before returning. Defined in runtime_function.c.
 */
OseoResult oseo_internal_realm_intrinsic(
    OseoContext *context,
    OseoValue realm_value,
    OseoIntrinsic intrinsic
);

/*
 * The second half of GetPrototypeFromConstructor for a `prototype` read
 * that produced a non-object: the named intrinsic default of
 * GetFunctionRealm(constructor). Call this only after the observable
 * `prototype` read, because a revoked Proxy throws here and nowhere
 * else. Defined in runtime_function.c.
 */
OseoResult oseo_internal_constructor_realm_default(
    OseoContext *context,
    OseoValue constructor,
    OseoIntrinsic intrinsic
);

/*
 * One saved running realm. Entering another realm roots the record it
 * leaves, so a realm that only the running execution context named
 * stays alive until the matching leave restores it.
 */
typedef struct {
    OseoRealm *realm;
    OseoValue record;
    OseoRootFrame frame;
    bool entered;
} OseoRealmScope;

/*
 * Makes `realm_value` the running realm until the matching
 * `oseo_internal_realm_leave`. Scopes nest strictly with the root stack,
 * so a caller leaves before it pops any frame it pushed after entering.
 * Entering the realm that already runs changes and roots nothing.
 * Defined in runtime_function.c.
 */
void oseo_internal_realm_enter(
    OseoContext *context,
    OseoRealmScope *scope,
    OseoValue realm_value
);
void oseo_internal_realm_leave(OseoContext *context, OseoRealmScope *scope);

/*
 * One running activation in the chain that `context->activation` heads
 * (ADR 0034). `function` is the callee whose code runs, a built-in
 * function included, or undefined for a boundary record: the tail call
 * trampoline pushes one around each step so that the call it performs
 * counts as made by `caller`, the function that owed it, or by no
 * function when `caller` is undefined. `arguments` points at the
 * `argument_count` values the callee received; they stay rooted by the
 * frame that made the call for as long as the record is linked.
 */
struct OseoActivation {
    OseoActivation *previous;
    OseoValue function;
    OseoValue caller;
    const OseoValue *arguments;
    size_t argument_count;
};

static inline void oseo_internal_activation_push(
    OseoContext *context,
    OseoActivation *activation,
    OseoValue function,
    size_t argument_count,
    const OseoValue *arguments
) {
    activation->previous = context->activation;
    activation->function = function;
    activation->caller = oseo_undefined();
    activation->arguments = arguments;
    activation->argument_count = argument_count;
    context->activation = activation;
}

static inline void oseo_internal_activation_pop(
    OseoContext *context,
    OseoActivation *activation
) {
    context->activation = activation->previous;
}

/*
 * The function that counts as making a call started now: the running
 * activation's function, a boundary record's `caller`, or undefined at
 * top level.
 */
static inline OseoValue oseo_internal_activation_current_caller(
    const OseoContext *context
) {
    const OseoActivation *top = context->activation;
    if (top == NULL) return oseo_undefined();
    return tag_of(top->function) == OSEO_TAG_UNDEFINED
        ? top->caller
        : top->function;
}

/*
 * Answers [[GetOwnProperty]] for a still-live `caller` or `arguments`
 * (oseo_internal_legacy_live_key), without allocating. Both are
 * non-writable, non-enumerable, and configurable. `*value` is the
 * `caller` value, or null for an inactive function's `arguments`; for an
 * active function's `arguments` it is the function itself, which
 * oseo_internal_legacy_arguments_pending recognizes and
 * oseo_internal_legacy_value replaces before any code sees it.
 */
bool oseo_internal_legacy_descriptor(
    const OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue *value,
    OseoPropertyAttributes *attributes
);
/*
 * Moves a still-live `arguments` or `caller` of `object_value` into the
 * property vector with the value it has now, so that the validation and
 * update that follow treat it as the configurable, non-writable data
 * property it is (ADR 0034). The new slot keeps the own-key position
 * the live property had: in front of the string key at its rank. Any
 * other key is left alone. Allocates; the caller roots both values.
 */
OseoResult oseo_internal_legacy_materialize(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key
);
/*
 * Creates `context->legacy_function_keys` on first use: the `arguments`
 * and `caller` key strings, in own-key order.
 */
OseoResult oseo_internal_legacy_function_keys(OseoContext *context);
bool oseo_internal_legacy_arguments_pending(
    OseoValue object_value,
    OseoValue key,
    OseoValue value
);
/*
 * Replaces a pending `arguments` value with a new arguments object for
 * the function's most recent activation, created in the running realm.
 * Any other value is returned unchanged.
 */
OseoResult oseo_internal_legacy_value(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue value
);

/* The matching realm scope roots this record until the call returns. */
struct OseoConstructorScope {
    OseoValue realm_record;
    OseoConstructorScope *previous;
};

/*
 * The one call a PrepareForTailCall site owes after it discarded its own
 * frame (ECMA-262 15.10.3). `realm_record` is the running realm at that
 * site, which stays the realm of any error the call itself raises before
 * a callee switches to its own. A nonzero `host` names the OseoTailHost
 * intrinsic to run instead of calling `callee`. `this_cell` is the `this`
 * binding of a derived class constructor when `derived` is set. Its
 * constructor_realm is the caller restored for the final result check.
 * `arguments` is a private buffer whose capacity only grows; only its
 * first `argument_count` entries are live, and only while `pending`.
 */
typedef struct {
    OseoValue callee;
    OseoValue receiver;
    OseoValue realm_record;
    OseoValue this_cell;
    OseoValue constructor_realm;
    OseoValue *arguments;
    size_t argument_count;
    size_t argument_capacity;
    /*
     * The function that counts as making the call (ADR 0034): undefined
     * for a tail call in generated code, which is always strict, and the
     * function that called a forwarding built-in for a runtime site.
     */
    OseoValue caller;
    unsigned host;
    bool pending;
    bool derived;
} OseoTailCall;

/*
 * Records a call that a runtime PrepareForTailCall site owes once it has
 * checked that `callee` is callable, and returns OSEO_STATUS_TAIL_CALL.
 * `arguments` may point anywhere, including into memory the caller
 * releases right after this returns. Defined in runtime_function.c.
 */
OseoResult oseo_internal_tail_call(
    OseoContext *context,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
);
/* Frees the context's tail call record during context destruction. */
void oseo_internal_tail_call_release(OseoContext *context);

/*
 * Live strings of at most OSEO_STRING_TABLE_MAX_UNITS code units that the
 * context has allocated, which later requests for the same units share
 * instead of allocating again. A string is immutable and can be neither a
 * WeakRef target nor a weak collection key, so sharing one is not
 * observable. Property names dominate these requests: every function's
 * `length` and `name` keys, iterator result keys, array index keys, and
 * generated literals. Entries are weak: the table roots nothing, and each
 * collection drops the entries whose strings it frees. `entries` and
 * `hashes` are parallel arrays in insertion order. `slots` is an
 * open-addressing index whose nonzero values are one plus an entry
 * position; its capacity is a power of two at least twice `count`.
 * Defined in runtime_string.c.
 */
#define OSEO_STRING_TABLE_MAX_UNITS 32u
typedef struct {
    OseoValue *entries;
    uint32_t *hashes;
    size_t count;
    size_t capacity;
    uint32_t *slots;
    size_t slot_capacity;
} OseoStringTable;

/* Drops entries whose strings are unmarked; runs before the sweep. */
void oseo_internal_string_table_sweep(OseoContext *context);
/* Frees the context's string table during context destruction. */
void oseo_internal_string_table_release(OseoContext *context);

/*
 * Prepares one realm's state and releases the caches it owns. Realm
 * initialization takes the next process-wide realm ordinal, which seeds
 * the realm's Math.random. Defined in runtime_core.c.
 */
void oseo_internal_realm_init(OseoRealm *realm);
void oseo_internal_realm_release(OseoRealm *realm);

/*
 * CreateRealm followed by SetDefaultGlobalBindings: a new realm record
 * whose global object holds every standard global this profile installs.
 * The running realm is unchanged afterwards. Defined in
 * runtime_binding.c.
 */
OseoResult oseo_internal_realm_create(OseoContext *context);

/*
 * The global object of the realm `realm_value` names, created on first
 * use. Defined in runtime_binding.c.
 */
OseoResult oseo_internal_realm_global(
    OseoContext *context,
    OseoValue realm_value
);

/*
 * OrdinaryCreateFromConstructor for a caller that performs
 * `target.[[Construct]]`'s receiver allocation itself. The result is
 * the fresh receiver, or undefined when `target` creates its own: a
 * derived class constructor whose `super()` creates it, and every
 * built-in constructor, which owns the position of its own
 * GetPrototypeFromConstructor. Defined in runtime_function.c.
 */
OseoResult oseo_internal_construct_receiver(
    OseoContext *context,
    OseoValue target,
    OseoValue new_target
);
/* OrdinaryHasInstance, shared by instanceof and @@hasInstance dispatch. */
OseoResult oseo_internal_ordinary_has_instance(
    OseoContext *context,
    OseoValue target,
    OseoValue value
);
/*
 * CreateListFromArrayLike (7.3.18). `source` and the slot `list`
 * addresses must both already be rooted by the caller, because the
 * element reads and the list growth are safepoints. On a normal
 * completion `*list` holds one argument list whose elements
 * `oseo_argument_list_view` reports, and a source that is not an object
 * is a TypeError. `Function.prototype.apply` reaches this only after
 * its own nullish shortcut, while `Reflect.apply` and
 * `Reflect.construct` reach it for every argument list they receive.
 */
OseoResult oseo_internal_array_like_list(
    OseoContext *context,
    OseoValue source,
    OseoValue *list
);
OseoResult oseo_internal_promise_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_error_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_symbol_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_iterator_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_generator_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_async_generator_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_array_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_arguments_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_object_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_number_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_boolean_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_math_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_uri_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_reflect_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_proxy_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_json_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_array_buffer_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_set_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_typed_array_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * Releases one ArrayBuffer's Data Block. The collector calls it for a
 * buffer it is about to destroy, and DetachArrayBuffer calls it while
 * the buffer stays alive; both leave the object in the detached state,
 * so the block is freed exactly once either way.
 */
void oseo_internal_array_buffer_release(OseoHeapObject *object);
/* Materializes %ArrayBuffer% with its prototype, accessors, prototype
 * methods, `isView`, and species accessor, and returns the constructor. */
OseoResult oseo_internal_array_buffer_intrinsic(OseoContext *context);
OseoResult oseo_internal_array_buffer_create(
    OseoContext *context,
    double byte_length,
    double max_byte_length,
    bool resizable
);
OseoResult oseo_internal_install_array_buffer_global(
    OseoContext *context,
    OseoValue global
);
/* Materializes %SharedArrayBuffer% with its prototype, accessors, grow,
 * slice, and species accessor, and returns the constructor. */
OseoResult oseo_internal_shared_array_buffer_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_shared_array_buffer_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_atomics_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/* Materializes the %Atomics% namespace object and its functions. */
OseoResult oseo_internal_atomics_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_atomics_global(
    OseoContext *context,
    OseoValue global
);
/*
 * Runs one waiter's timeout job: a waiter still in its list leaves it and
 * its promise resolves to "timed-out", and a waiter a notification already
 * removed is left alone. Nothing here drains jobs; the timer turn that
 * called it does.
 */
/*
 * Owned by runtime_event_loop.c: enqueues one waiter's timeout job at
 * `deadline`, whole milliseconds in the realm's monotonic domain. The
 * caller has started the clock.
 */
OseoResult oseo_internal_atomics_timeout_enqueue(
    OseoContext *context,
    OseoValue waiter,
    uint64_t deadline
);
OseoResult oseo_internal_atomics_waiter_timeout(
    OseoContext *context,
    OseoValue waiter
);
/*
 * Resolves one pending waitAsync waiter of this agent to "ok" after
 * another agent's `Atomics.notify` removed it from the cluster store: the
 * waiter leaves the context list and its timeout job is canceled.
 */
OseoResult oseo_internal_atomics_waiter_notified(
    OseoContext *context,
    OseoValue waiter
);

/* Shared Data Block references, owned by runtime_array_buffer.c. */
void oseo_internal_shared_block_retain(OseoSharedBlock *block);
void oseo_internal_shared_block_release(OseoSharedBlock *block);
/*
 * A new %SharedArrayBuffer.prototype%-prototyped buffer of this realm
 * over an existing block, which it references.
 */
OseoResult oseo_internal_shared_array_buffer_from_block(
    OseoContext *context,
    OseoSharedBlock *block
);

/*
 * Agent cluster operations, owned by runtime_agent.c. Every one of them
 * is a no-op or reports "nothing to do" for a context whose `agent` is
 * NULL, which is the single agent of an ordinary program.
 *
 * Agents of one cluster take turns on one executing thread: exactly one
 * agent evaluates at a time, and the turn passes only at the points below.
 * `yield` offers the turn to the next ready agent and returns once this
 * agent holds it again.
 */
OseoResult oseo_internal_agent_yield(OseoContext *context);
/*
 * Atomics.wait for an agent of a multi-agent cluster: lists a blocking
 * waiter on the block and index, suspends the agent until a notification
 * or the timeout in milliseconds, and reports which ended it.
 */
OseoResult oseo_internal_agent_suspend(
    OseoContext *context,
    const OseoSharedBlock *block,
    size_t byte_index,
    double timeout,
    bool *notified
);
/* Lists one new waitAsync waiter of this agent in the cluster store. */
OseoResult oseo_internal_agent_list_waiter(
    OseoContext *context,
    OseoValue waiter
);
/*
 * Removes one waitAsync waiter of this agent from the cluster store on
 * timeout, reporting false when a notification already removed it.
 */
bool oseo_internal_agent_unlist_waiter(OseoContext *context, OseoValue waiter);
/*
 * Removes the first waiter on the block and index from the cluster store,
 * reporting whether there was one. A blocking waiter wakes and another
 * agent's waitAsync waiter resolves in that agent later; this agent's own
 * waitAsync waiter is returned in `own_waiter` for synchronous resolution.
 */
bool oseo_internal_agent_notify_one(
    OseoContext *context,
    const OseoSharedBlock *block,
    size_t byte_index,
    OseoValue *own_waiter
);
/*
 * Takes this agent's incoming work: a broadcast becomes a due timer
 * callback task, and each waiter another agent notified resolves to "ok".
 * `ran` reports whether anything arrived.
 */
OseoResult oseo_internal_agent_receive(OseoContext *context, bool *ran);
/* Whether an agent's event loop with no due work must keep waiting. */
bool oseo_internal_agent_keeps_alive(OseoContext *context);
/*
 * Gives up the turn until incoming work arrives or, when `has_deadline`
 * is set, the monotonic `deadline` in whole milliseconds passes.
 */
OseoResult oseo_internal_agent_idle(
    OseoContext *context,
    bool has_deadline,
    uint64_t deadline
);
/*
 * The cluster's part of destroying a realm. The main agent keeps the turn
 * for good, so no other agent evaluates while the process exits.
 */
void oseo_internal_agent_context_destroy(OseoContext *context);
OseoResult oseo_internal_agent_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/* Materializes %Set%, %Set.prototype%, and %SetIteratorPrototype%. */
OseoResult oseo_internal_set_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_set_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_weak_collection_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * Materializes %WeakMap%, %WeakSet%, %WeakRef%, %FinalizationRegistry%,
 * and their prototypes as one realm-owned cluster.
 */
OseoResult oseo_internal_weak_collection_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_weak_collection_globals(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_disposal_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * Materializes %DisposableStack%, %AsyncDisposableStack%, and their
 * prototypes as one realm-owned cluster, and binds both constructors as
 * writable, non-enumerable, configurable global properties.
 */
OseoResult oseo_internal_disposal_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_disposal_globals(
    OseoContext *context,
    OseoValue global
);
/*
 * Creates %Iterator.prototype%[@@dispose] (OSEO_ITERATOR_DISPOSE_CODE_ID)
 * or %AsyncIteratorPrototype%[@@asyncDispose]
 * (OSEO_ASYNC_ITERATOR_ASYNC_DISPOSE_CODE_ID) for the prototype builder
 * that installs it.
 */
OseoResult oseo_internal_iterator_dispose_function(
    OseoContext *context,
    size_t code_id
);
/*
 * Creates a SuppressedError of the running realm with own `error` and
 * `suppressed` properties and no `message`, as DisposeResources does.
 */
/*
 * The DisposeCapability operations `using` declarations share with the
 * stacks. `create` makes an unexposed, empty capability; `add` performs
 * AddDisposableResource without a method and returns the value; `dispose`
 * runs DisposeResources synchronously from the given completion and
 * returns its result. `dispose_async` starts the asynchronous form and
 * settles `promise` when it ends, or, with an undefined `promise`, leaves
 * the final completion for `completion` once `done` answers true.
 */
OseoResult oseo_internal_dispose_capability_create(
    OseoContext *context,
    bool async
);
OseoResult oseo_internal_dispose_capability_add(
    OseoContext *context,
    OseoValue capability,
    OseoValue value,
    bool async
);
OseoResult oseo_internal_dispose_capability_dispose(
    OseoContext *context,
    OseoValue capability,
    bool has_completion,
    OseoValue completion
);
OseoResult oseo_internal_dispose_capability_dispose_async(
    OseoContext *context,
    OseoValue capability,
    OseoValue promise,
    bool has_completion,
    OseoValue completion
);
bool oseo_internal_dispose_capability_done(OseoValue capability);
OseoResult oseo_internal_dispose_capability_completion(
    OseoContext *context,
    OseoValue capability
);
OseoResult oseo_internal_suppressed_error_create(
    OseoContext *context,
    OseoValue error,
    OseoValue suppressed
);
/*
 * AddToKeptObjects. The value stays a strong root until the next
 * oseo_internal_clear_kept_objects, which the job queue calls before every
 * promise job and the event loop calls before every timer turn and cleanup
 * checkpoint, including the jobs and timer turns an internal await drives.
 */
OseoResult oseo_internal_keep_during_job(
    OseoContext *context,
    OseoValue value
);
/* ClearKeptObjects. It releases the roots without collecting. */
void oseo_internal_clear_kept_objects(OseoContext *context);
/*
 * Runs one cleanup job, CleanupFinalizationRegistry for the registry of the
 * oldest queued finalization record, if any. The job calls that registry's
 * callback for each of its queued records in queue order, including one
 * queued while the job runs, and stops at the first abrupt callback. `ran`
 * reports whether a job ran; the caller owns the surrounding job
 * checkpoint, so no promise job runs between two of the job's callbacks.
 */
OseoResult oseo_internal_finalization_cleanup_job(
    OseoContext *context,
    bool *ran
);
/* Materializes %TypedArray% and every concrete constructor/prototype pair. */
OseoResult oseo_internal_typed_array_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_typed_array_globals(
    OseoContext *context,
    OseoValue global
);
/*
 * CanonicalNumericIndexString for a TypedArray property key.
 * `*numeric` reports that the key is one, so a view's integer-indexed
 * exotic methods answer it and ordinary lookup never runs.
 * `*index` is then the element index the key names, or SIZE_MAX when the
 * number is not a non-negative integral value other than -0 that fits
 * size_t. No view is that long, so SIZE_MAX is never a valid integer
 * index, yet a write through it still converts its value.
 */
OseoResult oseo_internal_typed_array_numeric_key(
    OseoContext *context,
    OseoValue key,
    bool *numeric,
    size_t *index
);
/* TypedArrayGetElement; undefined for an invalid index. */
OseoResult oseo_internal_typed_array_get_index(
    OseoContext *context,
    OseoValue view,
    size_t index,
    bool *present
);
/* IsValidIntegerIndex for an already classified index. */
bool oseo_internal_typed_array_has_index(OseoValue view, size_t index);
/* TypedArraySetElement: converts, then writes if valid. */
OseoResult oseo_internal_typed_array_set_index(
    OseoContext *context,
    OseoValue view,
    size_t index,
    OseoValue value,
    bool *present
);
/*
 * The integer-indexed branch of a view's [[GetOwnProperty]].
 * `*handled` is true exactly when `object` is a TypedArray and `key` is a
 * canonical numeric string, and the caller must then skip ordinary
 * lookup. `*found` reports a valid index, whose element is always a
 * writable, enumerable, and configurable data property holding
 * `result.value`. Loading a BigInt element allocates, so a caller that
 * keeps the value across a safepoint roots it.
 */
OseoResult oseo_internal_typed_array_own_property(
    OseoContext *context,
    OseoValue object,
    OseoValue key,
    bool *handled,
    bool *found
);
/*
 * A view's [[DefineOwnProperty]] for a classified numeric key.
 * `*refusal` names why the definition returned false; otherwise a
 * descriptor with a value writes the element through
 * TypedArraySetElement.
 */
OseoResult oseo_internal_typed_array_define_index(
    OseoContext *context,
    OseoValue view,
    size_t index,
    const OseoConvertedDescriptor *descriptor,
    OseoValue value,
    const char **refusal
);
/*
 * The leading integer-index keys of a view's [[OwnPropertyKeys]]: its
 * current length, zero when out of bounds, and zero for every other
 * object. A view's property vector never holds a canonical
 * numeric key, so these never duplicate a stored key.
 */
size_t oseo_internal_typed_array_index_key_count(OseoValue object);
OseoResult oseo_internal_typed_array_index_key(
    OseoContext *context,
    size_t index
);
/*
 * ValidateTypedArray for a caller outside this component: throws the
 * TypeError for a value that is not a TypedArray or whose view is detached
 * or out of bounds, and otherwise reports TypedArrayLength.
 */
OseoResult oseo_internal_typed_array_validate(
    OseoContext *context,
    OseoValue value,
    size_t *length
);
/*
 * IsTypedArrayOutOfBounds together with the current buffer byte length,
 * which RevalidateAtomicAccess compares against. A detached buffer is out
 * of bounds and reports zero.
 */
bool oseo_internal_typed_array_out_of_bounds(
    OseoValue view,
    size_t *buffer_byte_length
);
/* TypedArrayElementSize. */
size_t oseo_internal_typed_array_element_size(OseoTypedArrayKind kind);
/* IsTypedArrayFixedLength, which [[PreventExtensions]] reads. */
bool oseo_internal_typed_array_fixed_length(OseoValue view);
/*
 * The TypedArray step of %ArrayIteratorPrototype%.next: throws
 * a TypeError for a detached or out-of-bounds view.
 */
OseoResult oseo_internal_typed_array_iteration_length(
    OseoContext *context,
    OseoValue view,
    double *length
);
void *oseo_internal_allocate_heap_bytes(OseoContext *context, size_t size);
/*
 * Clears the collector mark on every object this context still owns. A
 * context that roots a value another context owns marks that value during
 * its own collection, and only the owning heap's sweep clears such a mark,
 * so the owner drops every mark before its last sweep rather than leaving
 * a foreign mark to keep an object alive after the context is gone.
 */
void oseo_internal_clear_heap_marks(OseoContext *context);
OseoResult oseo_internal_error_construct(
    OseoContext *context,
    OseoValue callee,
    OseoValue new_target,
    size_t code_id,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_internal_error_prototype(
    OseoContext *context,
    OseoErrorKind kind
);
OseoResult oseo_internal_error_to_string(
    OseoContext *context,
    OseoValue receiver
);
OseoResult oseo_internal_throw_error(
    OseoContext *context,
    OseoErrorKind kind,
    const char *message
);
OseoResult oseo_internal_publish_heap(
    OseoContext *context,
    OseoHeapObject *object,
    OseoHeapKind kind
);
/*
 * Collector-level weak-edge contract. These helpers are private runtime
 * operations for the later JavaScript weak-collection component. They do
 * not install globals, intrinsics, prototypes, or source-visible methods.
 */
OseoResult oseo_internal_ephemeron_table_create(OseoContext *context);
OseoResult oseo_internal_ephemeron_set(
    OseoContext *context,
    OseoValue table,
    OseoValue key,
    OseoValue value
);
bool oseo_internal_ephemeron_get(
    OseoValue table,
    OseoValue key,
    OseoValue *value
);
/*
 * Unlinks a key's live entry and its index slot. Returns false without
 * mutation when the key has no entry.
 */
bool oseo_internal_ephemeron_delete(OseoValue table, OseoValue key);
size_t oseo_internal_ephemeron_live_count(OseoValue table);
OseoResult oseo_internal_weak_reference_create(
    OseoContext *context,
    OseoValue target
);
OseoValue oseo_internal_weak_reference_target(OseoValue reference);
OseoResult oseo_internal_finalization_registry_create(
    OseoContext *context,
    OseoValue callback
);
OseoResult oseo_internal_finalization_register(
    OseoContext *context,
    OseoValue registry,
    OseoValue target,
    OseoValue holdings
);
/*
 * Registers like oseo_internal_finalization_register and records a weak
 * unregister token, which is undefined when the registration has none.
 */
OseoResult oseo_internal_finalization_register_token(
    OseoContext *context,
    OseoValue registry,
    OseoValue target,
    OseoValue holdings,
    OseoValue unregister_token
);
/*
 * Removes every unconsumed cell whose token is `unregister_token`,
 * including one already queued for cleanup. Returns whether any was
 * removed. It neither allocates nor invokes user code.
 */
bool oseo_internal_finalization_unregister(
    OseoContext *context,
    OseoValue registry,
    OseoValue unregister_token
);
/*
 * Pops one cleanup record without allocating or invoking user code. The
 * caller supplies rooted output slots and schedules callback execution at
 * its explicit host checkpoint.
 */
bool oseo_internal_finalization_take_cleanup(
    OseoContext *context,
    OseoValue *registry,
    OseoValue *holdings
);
/*
 * Pops the oldest unconsumed record that belongs to `registry`, leaving
 * other registries' records queued in order. Like the unrestricted
 * dequeue, it neither allocates nor invokes user code, and `holdings` is a
 * caller-rooted output slot.
 */
bool oseo_internal_finalization_take_registry_cleanup(
    OseoContext *context,
    OseoValue registry,
    OseoValue *holdings
);
/*
 * Unmanaged allocation for a component's own work area, routed through the
 * same deterministic allocation-attempt counter the managed allocator
 * uses so an allocation sweep can fail it once and observe the cleanup.
 *
 * It never collects. A caller holds raw interior pointers across these
 * calls, and the block it returns is owned by that caller rather than by
 * the collector, so the caller releases it with free.
 */
void *oseo_internal_allocate_work_bytes(OseoContext *context, size_t size);
void *oseo_internal_reallocate_work_bytes(
    OseoContext *context,
    void *block,
    size_t size
);
OseoResult oseo_internal_allocate_string(
    OseoContext *context,
    const uint16_t *units,
    size_t length
);
/*
 * Allocate like oseo_internal_allocate_string, sharing an existing table
 * entry, but never add a new string to the table. The process snapshot of
 * host arguments, environment, and executable path uses it, so host state
 * cannot decide which later program strings are shared. The observed
 * allocation count and the other program counters then do not depend on
 * the environment; the collection count still grows with startup work.
 */
OseoResult oseo_internal_allocate_uninterned_string(
    OseoContext *context,
    const uint16_t *units,
    size_t length
);
/* Reject a string length before a component allocates a staging buffer. */
OseoResult oseo_internal_validate_string_length(
    OseoContext *context,
    size_t length
);
/*
 * Number::toString's radix-10 algorithm (6.1.6.1.20), owned by
 * runtime_primitive.c because the generic ToString conversion path uses it
 * for every primitive-to-string coercion. runtime_number.c reuses it for
 * Number.prototype.toString() and toLocaleString's no-radix formatting.
 */
size_t oseo_internal_number_text(double value, char *output, size_t capacity);
/*
 * Extracts the shortest round-trip decimal significant digits of a finite,
 * nonzero, non-negative double, with no sign and no decimal point: value ==
 * 0.d[0]d[1]...d[*digit_count - 1] * 10^*decimal_exponent. Shared by
 * Number::toString(x, 10) and Number.prototype.toExponential's
 * free-precision (fractionDigits undefined) branch.
 */
void oseo_internal_number_shortest_digits(
    double value,
    char digits[18],
    size_t *digit_count,
    int *decimal_exponent
);
/*
 * String and property-key helpers owned by runtime_string.c. A string
 * property key names a property by content rather than by identity, so
 * key equality, ASCII name matching, canonical array-index recognition,
 * and the own properties a String exotic object exposes all resolve
 * here rather than in each component that asks about a key.
 */
OseoResult oseo_internal_ascii_string(OseoContext *context, const char *text);
bool oseo_internal_string_equal(OseoValue left, OseoValue right);
bool oseo_internal_property_key_equal(OseoValue left, OseoValue right);
bool oseo_internal_array_index(OseoValue key, uint32_t *result);
/*
 * True when key names an own property of the String exotic object
 * string_value stands for, which is `length` or an in-range code unit
 * index. *index receives the index when the key is one, and is left
 * alone otherwise.
 */
bool oseo_internal_string_own_property(
    OseoValue string_value,
    OseoValue key,
    uint32_t *index
);
/*
 * True for a String exotic object, meaning an ordinary object whose
 * [[StringData]] slot holds a String value. The wrapper brand shares
 * the primitive slot every non-Number wrapper uses, so the string case
 * is recognized here rather than by a second dedicated flag.
 */
bool oseo_internal_string_data(OseoValue value);
/*
 * Defines the own properties StringCreate gives one String exotic
 * object: one non-writable, non-configurable, enumerable index property
 * per code unit and a non-writable, non-enumerable, non-configurable
 * `length`. `wrapper` must already carry the [[StringData]] slot the
 * properties describe, and both values stay rooted through the caller's
 * frame slots while the definitions allocate.
 */
OseoResult oseo_internal_string_wrapper_properties(
    OseoContext *context,
    OseoValue string_value,
    OseoValue wrapper
);
OseoResult oseo_internal_string_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/* Implements String.prototype match, matchAll, search, and split after
 * their component-owned built-in dispatcher selects one of their code IDs. */
OseoResult oseo_internal_string_protocol_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
);
/* The dedicated iterator prototype and next operation used by matchAll. */
OseoResult oseo_internal_regexp_string_iterator_prototype(
    OseoContext *context
);
/*
 * CreateRegExpStringIterator (22.2.9.1). The iterator freezes the
 * `global` and `unicode` decisions its creator already read from
 * `flags`, and every step afterwards reads and writes `lastIndex` on
 * `regexp` itself.
 */
OseoResult oseo_internal_regexp_string_iterator_create(
    OseoContext *context,
    OseoValue regexp,
    OseoValue subject,
    bool global,
    bool unicode
);
OseoResult oseo_internal_string_builder_append(
    OseoContext *context,
    OseoStringBuilder *builder,
    const uint16_t *units,
    size_t length
);
void oseo_internal_string_builder_release(OseoStringBuilder *builder);
/*
 * GetSubstitution (22.1.3.19.1), appended into `builder`. `captures` is
 * either undefined or a private Array whose elements are the capture
 * strings and undefined for a capture that did not participate, and
 * `named_captures` is either undefined or the object `$<name>` reads.
 * Substituted text is never rescanned.
 */
OseoResult oseo_internal_get_substitution(
    OseoContext *context,
    OseoStringBuilder *builder,
    OseoValue matched,
    OseoValue subject,
    size_t position,
    OseoValue captures,
    OseoValue named_captures,
    OseoValue replacement
);
/* Materializes %String% together with %String.prototype% and its
 * fromCharCode, fromCodePoint, and raw statics, and returns the
 * constructor. */
OseoResult oseo_internal_string_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_string_global(
    OseoContext *context,
    OseoValue global
);

typedef enum {
    OSEO_BIGINT_ADD,
    OSEO_BIGINT_SUBTRACT,
    OSEO_BIGINT_MULTIPLY,
    OSEO_BIGINT_DIVIDE,
    OSEO_BIGINT_REMAINDER,
    OSEO_BIGINT_EXPONENTIATE,
    OSEO_BIGINT_AND,
    OSEO_BIGINT_OR,
    OSEO_BIGINT_XOR,
    OSEO_BIGINT_SHIFT_LEFT,
    OSEO_BIGINT_SHIFT_RIGHT,
} OseoBigIntOperator;

OseoResult oseo_internal_bigint_binary(
    OseoContext *context,
    OseoValue left,
    OseoValue right,
    OseoBigIntOperator operator
);
OseoResult oseo_internal_bigint_negate(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_internal_bigint_not(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_internal_bigint_string(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_internal_string_to_bigint(
    OseoContext *context,
    const OseoString *string,
    bool *valid
);
int oseo_internal_bigint_compare(OseoValue left, OseoValue right);
int oseo_internal_bigint_compare_number(OseoValue integer, double number);
bool oseo_internal_bigint_equal(OseoValue left, OseoValue right);
bool oseo_internal_bigint_is_zero(OseoValue value);
double oseo_internal_bigint_to_number(OseoValue value);
double oseo_internal_integer_digits_to_number(
    const uint16_t *units,
    size_t length,
    uint32_t radix
);
/*
 * NumberToBigInt over an already integral finite double. The caller
 * rejects NaN, an infinity, and a fractional value with the specified
 * RangeError before reaching this exact conversion.
 */
OseoResult oseo_internal_bigint_from_integral_number(
    OseoContext *context,
    double number
);
/*
 * The BigInt text in one radix from 2 through 36, using the lowercase
 * letters a through z for the digit values 10 through 35. Radix 10
 * produces exactly the ToString(BigInt) spelling.
 */
OseoResult oseo_internal_bigint_radix_string(
    OseoContext *context,
    OseoValue value,
    uint32_t radix
);
/*
 * BigInt.asIntN and BigInt.asUintN: the exact value modulo 2**bits,
 * interpreted as signed when `signed_result` is true. `bits` is the
 * already converted ToIndex result, so it may exceed the reviewed
 * magnitude ceiling; a request whose result would cross that ceiling
 * throws the same catchable RangeError as every other oversized
 * BigInt operation.
 */
OseoResult oseo_internal_bigint_as_width(
    OseoContext *context,
    OseoValue value,
    double bits,
    bool signed_result
);
/*
 * The exact 64-bit two's-complement image of one BigInt, which is
 * ToBigUint64 and, reinterpreted, ToBigInt64. The result is a plain
 * integer rather than a BigInt, so a caller that stores raw bytes never
 * reads a limb and no allocation can fail on the way.
 */
uint64_t oseo_internal_bigint_to_raw_uint64(OseoValue value);
/*
 * One BigInt whose value is `magnitude`, negated when `negative` is true.
 * The caller supplies the sign separately because the magnitude is an
 * unsigned 64-bit integer, so -2**63 is expressible.
 */
OseoResult oseo_internal_bigint_from_uint64(
    OseoContext *context,
    uint64_t magnitude,
    bool negative
);
/*
 * Reads the own property descriptor named by key, including the
 * synthetic `prototype` and array `length` descriptors. A module
 * namespace export returns its stored cell, while namespace metadata
 * returns its plain value. *value is the data value, or undefined for
 * an accessor property; *getter and *setter are each undefined unless
 * the property is an accessor with that slot present. Concrete values stay
 * caller-rooted.
 */
bool oseo_internal_own_descriptor(
    OseoValue object_value,
    OseoValue key,
    OseoValue *value,
    OseoPropertyAttributes *attributes,
    OseoValue *getter,
    OseoValue *setter
);
/*
 * Reads the bootstrap descriptor state of %String.prototype%'s iterator.
 * The descriptor carries attributes only until String initialization
 * installs the concrete function. Components that classify or rebuild the
 * property use this directly; every reflective own-property query goes through
 * oseo_internal_own_property_descriptor instead so that the virtual
 * property cannot be visible to one query and absent from another.
 */
bool oseo_internal_virtual_string_iterator_descriptor(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoPropertyAttributes *attributes
);
/*
 * OrdinaryGetOwnProperty (10.1.5.1) over every own property a program can
 * observe, including the virtual %String.prototype%[@@iterator]. The
 * bootstrap property reports attributes with an undefined value. No user code
 * can observe that construction state, and the completed intrinsic exposes the
 * concrete function through this ordinary descriptor path.
 */
bool oseo_internal_own_property_descriptor(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue *value,
    OseoPropertyAttributes *attributes,
    OseoValue *getter,
    OseoValue *setter
);
/*
 * The binding read a module namespace's [[GetOwnProperty]] (10.4.6.5)
 * performs for an export. `stored` is the value an own-descriptor query
 * returned for object_value. When it is a namespace export's binding
 * cell, the cell is read through [[Get]] and an uninitialized binding
 * throws a ReferenceError; every other object, key, and namespace
 * metadata property completes normally without a read. Each consumer
 * that reports a descriptor's presence or attributes without
 * dereferencing the cell calls this immediately after its query, so
 * hasOwnProperty, enumeration, and integrity tests observe the same
 * abrupt completion Object.getOwnPropertyDescriptor does.
 */
OseoResult oseo_internal_namespace_export_ready(
    OseoContext *context,
    OseoValue object_value,
    OseoValue stored
);
/*
 * True when a String primitive or wrapper reaches %String.prototype%'s
 * untouched virtual bootstrap iterator without a nearer own replacement.
 * Materializing the String iterator installs an own property and makes this
 * compatibility path dormant.
 */
bool oseo_internal_uses_virtual_string_iterator(
    OseoValue source,
    OseoValue string_prototype,
    OseoValue iterator_key
);
/*
 * Ordinary object layout helpers owned by runtime_object.c. The
 * property vector is the one storage location for an object's own
 * properties, so every component that finds, adds, or removes one goes
 * through these instead of walking the vector itself.
 */
size_t oseo_internal_own_property_index(
    const OseoOrdinaryObject *object,
    OseoValue key
);
bool oseo_internal_remove_property(OseoOrdinaryObject *object, size_t index);
/*
 * Keeps the dense index hint after a key was stored in `slot`, by
 * appending or by inserting before later slots. Every site that stores
 * a key in the property vector calls it once the key and the
 * incremented count are in place; removal keeps the hint itself.
 */
void oseo_internal_note_property_inserted(
    OseoOrdinaryObject *object,
    size_t slot
);
/*
 * Reserves room for one more own property. The call is a safepoint and
 * moves the property vector, so a caller reacquires both the object and
 * any property pointer afterward.
 */
OseoResult oseo_internal_grow_properties(
    OseoContext *context,
    OseoValue object_value
);
/*
 * Appends one own data property, skipping the duplicate-key scan
 * [[DefineOwnProperty]] begins with. It exists for one caller shape:
 * an object the caller created empty and is filling with keys it knows
 * are pairwise distinct, where that scan would make defining n
 * properties quadratic without changing any observable result.
 *
 * The caller must have established, for the whole run of appends, that
 * object_value is an extensible ordinary object with no own property,
 * no module-namespace or array-exotic behavior, and no synthetic
 * `prototype`, and that no key repeats. Every other definition,
 * including one on an object user code has already touched, belongs to
 * oseo_object_define.
 */
OseoResult oseo_internal_append_own_property(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue value,
    OseoPropertyAttributes attributes
);
/*
 * True when one own property of object_value keeps its value in the
 * binding cell `stored` instead of the property slot. Namespace
 * exports, realm global bindings, and mapped arguments indices use
 * this representation; namespace metadata does not.
 */
bool oseo_internal_cell_backed_property(
    OseoValue object_value,
    OseoValue stored
);
/*
 * Rejects a key that is neither a string nor a symbol as a host
 * diagnostic. Every property operation applies it before it looks at
 * the object.
 */
OseoResult oseo_internal_require_property_key(
    OseoContext *context,
    OseoValue key
);
/*
 * OrdinarySet (10.1.9) with an explicit receiver, reporting the
 * specification's boolean through `*refusal` rather than as the
 * language error an assignment raises. `*refusal` is NULL when the
 * write applied and otherwise names why [[Set]] returned false, so
 * `super.x = v` can throw that exact TypeError in strict code, ignore
 * it otherwise, and `Reflect.set` can report `false`. An abrupt
 * completion comes only from a setter this ran or from a conversion no
 * boolean can carry. `base` must be an object.
 */
OseoResult oseo_internal_set_with_receiver(
    OseoContext *context,
    OseoValue base,
    OseoValue key,
    OseoValue value,
    OseoValue receiver,
    const char **refusal
);
/*
 * [[SetPrototypeOf]] (10.1.2 and 10.4.6.1) reporting the
 * specification's boolean through `*refusal` rather than as the
 * TypeError `Object.setPrototypeOf` raises. `object_value` must be an
 * object and `prototype` must be an object or null; the caller owns
 * both of those TypeErrors, which stay thrown for `Reflect` too.
 */
OseoResult oseo_internal_set_prototype_reported(
    OseoContext *context,
    OseoValue object_value,
    OseoValue prototype,
    const char **refusal
);
OseoResult oseo_internal_get_prototype(
    OseoContext *context,
    OseoValue object_value
);
OseoResult oseo_internal_is_extensible(
    OseoContext *context,
    OseoValue object_value
);
OseoResult oseo_internal_prevent_extensions_reported(
    OseoContext *context,
    OseoValue object_value,
    const char **refusal
);
OseoResult oseo_internal_proxy_get(
    OseoContext *context,
    OseoValue proxy,
    OseoValue key,
    OseoValue receiver
);
OseoResult oseo_internal_proxy_set(
    OseoContext *context,
    OseoValue proxy,
    OseoValue key,
    OseoValue value,
    OseoValue receiver,
    const char **refusal
);
OseoResult oseo_internal_proxy_set_prototype(
    OseoContext *context,
    OseoValue proxy,
    OseoValue prototype,
    const char **refusal
);
OseoResult oseo_internal_proxy_has(
    OseoContext *context,
    OseoValue proxy,
    OseoValue key
);
OseoResult oseo_internal_proxy_get_own_property(
    OseoContext *context,
    OseoValue proxy,
    OseoValue key,
    bool *found,
    OseoValue *value,
    OseoPropertyAttributes *attributes,
    OseoValue *getter,
    OseoValue *setter
);
OseoResult oseo_internal_proxy_define_own_property(
    OseoContext *context,
    OseoValue proxy,
    OseoValue key,
    const OseoConvertedDescriptor *descriptor,
    OseoValue value,
    OseoValue getter,
    OseoValue setter,
    const char **refusal
);
OseoResult oseo_internal_proxy_delete(
    OseoContext *context,
    OseoValue proxy,
    OseoValue key,
    bool strict
);
OseoResult oseo_internal_proxy_call(
    OseoContext *context,
    OseoValue proxy,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_is_array(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_internal_to_property_descriptor(
    OseoContext *context,
    OseoValue descriptor_value,
    OseoValue *value_slot,
    OseoValue *getter_slot,
    OseoValue *setter_slot,
    OseoConvertedDescriptor *descriptor
);
OseoResult oseo_internal_define_converted_property(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    const OseoConvertedDescriptor *descriptor,
    OseoValue value,
    OseoValue getter,
    OseoValue setter,
    const char **refusal
);
/*
 * OrdinaryDefineOwnProperty (10.1.6) for a data and an accessor
 * descriptor, reporting a refusal through `*refusal` instead of raising
 * it. `*refusal` is NULL when the definition applied and otherwise
 * names why ValidateAndApplyPropertyDescriptor returned false.
 * `oseo_object_define`, `oseo_internal_object_define_data`, and
 * `oseo_object_define_accessor` are the throwing forms of these, so the
 * refusal rules stay in one place for both.
 *
 * `absent_writable` says the applied descriptor carried no [[Writable]]
 * field, so `attributes.writable` is the property's current one. An
 * array `length` definition coerces its value, which is the one step of
 * a definition that runs user code, so it reads that field again after
 * the coercion instead of trusting the caller's copy.
 *
 * A canonical numeric key of a TypedArray goes to the view's own
 * [[DefineOwnProperty]] instead, reading `attributes` as present fields
 * except for [[Writable]] when `absent_writable` is set.
 */
OseoResult oseo_internal_define_data_reported(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue value,
    OseoPropertyAttributes attributes,
    bool has_value,
    bool absent_writable,
    const char **refusal
);
OseoResult oseo_internal_define_accessor_reported(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue getter,
    OseoValue setter,
    bool has_getter,
    bool has_setter,
    OseoPropertyAttributes attributes,
    const char **refusal
);
/*
 * The array `length` property's shared [[Set]] and [[DefineOwnProperty]]
 * body, including the descending truncation that stops at the first
 * non-configurable element. `allow_same_value` admits a redefinition
 * that leaves a non-writable length unchanged, and *valid_length reports
 * whether the requested value was a valid array length at all.
 */
OseoResult oseo_internal_set_array_length(
    OseoContext *context,
    OseoOrdinaryObject *array,
    OseoValue value,
    bool strict,
    bool allow_same_value,
    bool *valid_length
);
/* Materializes Array together with its prototype, statics, and species. */
OseoResult oseo_internal_array_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_array_global(
    OseoContext *context,
    OseoValue global
);
/* Runs ArraySetLength's separate ToUint32 and ToNumber observations. */
OseoResult oseo_internal_to_array_length(
    OseoContext *context,
    OseoValue value,
    uint32_t *requested
);
/*
 * PerformPromiseThen with the module driver's internal reaction, which
 * reads no `then` property and creates no derived promise.
 */
OseoResult oseo_internal_promise_then_module(
    OseoContext *context,
    OseoValue promise,
    OseoValue evaluator,
    size_t module_index
);
/*
 * Runs AsyncModuleExecutionFulfilled or AsyncModuleExecutionRejected for
 * one module table entry from its reaction job.
 */
OseoResult oseo_internal_module_async_settled(
    OseoContext *context,
    size_t module_index,
    OseoValue argument,
    bool fulfilled
);
/*
 * PerformPromiseThen with one step of ContinueDynamicImport. An undefined
 * `promise` stands for the already fulfilled LoadRequestedModules promise,
 * so the reaction job is queued at once.
 */
OseoResult oseo_internal_promise_then_import(
    OseoContext *context,
    OseoValue promise,
    OseoValue capability,
    OseoValue evaluator,
    size_t module_index,
    OseoReactionKind kind
);
/* Runs one ContinueDynamicImport step from its reaction job. */
OseoResult oseo_internal_module_import_step(
    OseoContext *context,
    OseoReactionKind kind,
    size_t module_index,
    OseoValue capability,
    OseoValue argument,
    bool fulfilled
);
/* Frees the module table; the final collection then frees its values. */
void oseo_internal_module_table_release(OseoContext *context);
OseoResult oseo_internal_promise_aggregate_settle(
    OseoContext *context,
    OseoValue reaction_value,
    OseoValue argument,
    bool fulfilled
);
OseoResult oseo_internal_promise_finally_continuation_create(
    OseoContext *context,
    OseoValue preserved,
    bool fulfilled
);
OseoResult oseo_internal_promise_finally_invoke(
    OseoContext *context,
    OseoValue promise_value,
    OseoValue on_finally
);
OseoResult oseo_internal_promise_invoke_then(
    OseoContext *context,
    OseoValue promise_value,
    OseoValue on_fulfilled,
    OseoValue on_rejected
);
/* One fresh pending promise with no resolving functions, which is the
 * capability every internal await and asynchronous generator step
 * reports through. */
OseoResult oseo_internal_promise_create(OseoContext *context);
OseoResult oseo_internal_promise_prototype(OseoContext *context);
/* Materializes %Promise% together with its prototype, statics, and
 * species accessor, and returns the constructor. */
OseoResult oseo_internal_promise_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_promise_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_map_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_map_prototype(OseoContext *context);
/* Materializes %Map%, %Map.prototype%, and %MapIteratorPrototype%
 * together with every own property ECMA-262 gives them, and returns the
 * constructor. */
OseoResult oseo_internal_map_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_map_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_bigint_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/*
 * ToBigInt(argument), 7.1.13. An Object first reaches ToPrimitive with
 * the number hint; a Number is the specified TypeError rather than the
 * callable intrinsic's NumberToBigInt branch.
 */
OseoResult oseo_internal_to_bigint(OseoContext *context, OseoValue value);
/* Materializes %BigInt% together with %BigInt.prototype% and every own
 * property ECMA-262 gives them, and returns the intrinsic. */
OseoResult oseo_internal_bigint_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_bigint_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_data_view_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
OseoResult oseo_internal_date_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/* Materializes %Date% together with %Date.prototype% and every own
 * property ECMA-262 gives them, and returns the constructor. */
OseoResult oseo_internal_date_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_date_global(
    OseoContext *context,
    OseoValue global
);
/*
 * NumericToRawBytes and RawBytesToNumeric for Float16: the exact
 * roundTiesToEven binary16 encoding DataView's setFloat16 stores, and the
 * exact Number one binary16 encoding denotes. TypedArray elements share
 * them so the two views of one Data Block agree bit for bit.
 */
uint16_t oseo_internal_float16_bits(double value);
double oseo_internal_float16_number(uint16_t bits);
/* Materializes %DataView% together with %DataView.prototype% and every
 * own property ECMA-262 gives them, and returns the constructor. */
OseoResult oseo_internal_data_view_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_data_view_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_regexp_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);
/* Materializes %RegExp% and its initialization-only prototype surface. */
OseoResult oseo_internal_regexp_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_regexp_global(
    OseoContext *context,
    OseoValue global
);
/* IsRegExp, shared by the constructor and String predicate methods. */
OseoResult oseo_internal_is_regexp(
    OseoContext *context,
    OseoValue value,
    bool *regexp
);
/*
 * Implements the RegExp.prototype well-known symbol methods and the
 * `RegExp.escape` static after the RegExp built-in dispatcher selects
 * one of their code IDs.
 */
OseoResult oseo_internal_regexp_symbol_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
);
/*
 * RegExpExec (22.2.7.1): an own or inherited callable `exec` is called
 * with the receiver and its non-object, non-null result is a TypeError;
 * otherwise built-in execution runs and a receiver without the internal
 * slot is a TypeError.
 */
OseoResult oseo_internal_regexp_exec(
    OseoContext *context,
    OseoValue regexp,
    OseoValue subject
);
/*
 * RegExpCreate (22.2.4.1) over %RegExp.prototype%, which is what
 * RegExpAlloc(%RegExp%) reaches because the constructor's `prototype`
 * property is neither writable nor configurable.
 */
OseoResult oseo_internal_regexp_create(
    OseoContext *context,
    OseoValue pattern,
    OseoValue flags
);
/*
 * The iteration step @@match, @@replace, and the RegExp String iterator
 * share once a global execution produced a match: an empty match advances
 * `lastIndex` on the RegExp itself by one code unit, or by one code point
 * when `unicode` is true, so the next execution cannot repeat it.
 */
OseoResult oseo_internal_regexp_iteration_step(
    OseoContext *context,
    OseoValue regexp,
    OseoValue subject,
    OseoValue match,
    bool unicode
);
/*
 * Compile one already validated pattern into an owned matcher program,
 * or report the first construct the generic matcher cannot lower. The
 * result is native memory the caller owns and must release with
 * oseo_internal_regexp_program_release.
 */
OseoRegExpProgram *oseo_internal_regexp_program_build(
    OseoContext *context,
    const OseoString *source,
    uint16_t flag_mask,
    size_t capture_count,
    OseoRegExpValidation *status
);
void oseo_internal_regexp_program_release(OseoRegExpProgram *program);
/*
 * Decode one RegExpIdentifierName starting at `start`, just after the
 * `<` of a group specifier or a named reference, and apply its early
 * errors. On success `*end` is the index of the closing `>` and
 * `*unit_count`, when not NULL, is the decoded name's length in UTF-16
 * code units. `units`, when not NULL, receives the decoded name; it never
 * needs more units than the name's source text spans.
 */
bool oseo_internal_regexp_group_name(
    const OseoString *source,
    size_t start,
    size_t *end,
    uint16_t *units,
    size_t *unit_count
);
/* The pinned Unicode `ID_Start` and `ID_Continue` properties. */
bool oseo_internal_unicode_id_start(uint32_t code_point);
bool oseo_internal_unicode_id_continue(uint32_t code_point);
/*
 * Search for the first match at or after `start_index`, writing the
 * half-open capture spans into `captures`, which holds
 * `2 * (capture_count + 1)` entries and uses -1 for a capture that did
 * not participate. A sticky search attempts only the given position.
 * The search allocates only an unmanaged work area, so it reaches no
 * safepoint and observes no managed state. `scan_eligible` is true only
 * for the exact flag sets empty, u or v; the program proof still must pass.
 */
OseoRegExpExecution oseo_internal_regexp_program_search(
    OseoContext *context,
    const OseoRegExpProgram *program,
    const OseoString *subject,
    size_t start_index,
    bool sticky,
    bool scan_eligible,
    int64_t *captures
);
/* The lazily created, permanently rooted %AsyncGeneratorPrototype%
 * methods and its `Symbol.asyncIterator`, selected by code id. */
OseoResult oseo_internal_async_generator_method(
    OseoContext *context,
    size_t code_id
);
/* Discards one generator's [[GeneratorContext]] and marks it completed,
 * which both drivers do on every path that leaves a body for good. */
void oseo_internal_generator_complete(OseoValue generator);
OseoResult oseo_internal_promise_method_function(
    OseoContext *context,
    const char *name
);
bool oseo_internal_string_is_ascii(OseoValue value, const char *text);
/* Materializes one slot of the realm-owned intrinsic graph. */
OseoResult oseo_internal_intrinsic(
    OseoContext *context,
    OseoIntrinsic intrinsic
);
/* Completes the realm root object with the Object.prototype methods. */
OseoResult oseo_internal_object_prototype(OseoContext *context);
OseoResult oseo_internal_to_object(OseoContext *context, OseoValue value);
OseoResult oseo_internal_to_object_for_property(
    OseoContext *context,
    OseoValue value
);
OseoResult oseo_internal_install_primitive_wrapper_methods(
    OseoContext *context,
    OseoValue prototype,
    bool include_index_of
);
/* Materializes one realm-owned primitive wrapper prototype. */
OseoResult oseo_internal_primitive_wrapper_prototype(
    OseoContext *context,
    OseoIntrinsic intrinsic
);
OseoResult oseo_internal_install_object_global(
    OseoContext *context,
    OseoValue global
);
/* Which own keys one OrdinaryOwnPropertyKeys snapshot keeps. */
typedef enum {
    OSEO_OWN_KEY_ALL = 0,
    OSEO_OWN_KEY_STRINGS = 1,
    OSEO_OWN_KEY_SYMBOLS = 2,
} OseoOwnKeyFilter;
OseoResult oseo_internal_proxy_own_keys(
    OseoContext *context,
    OseoValue proxy,
    OseoOwnKeyFilter filter
);

/*
 * An object's [[OwnPropertyKeys]] as one fresh array. For an ordinary
 * object that is OrdinaryOwnPropertyKeys (10.1.11.1): integer indices in
 * ascending numeric order, then the remaining string keys in creation
 * order, then the symbol keys in creation order. A module namespace
 * (10.4.6.11) instead lists every export name in the code-unit order of
 * its [[Exports]] list, integer-like names included, then its symbol
 * keys; linking creates its exports in that order. A proxy goes to
 * oseo_internal_proxy_own_keys. `filter` selects which keys the
 * array keeps, so `Object.getOwnPropertyNames`,
 * `Object.getOwnPropertySymbols`, and `Reflect.ownKeys` share one
 * ordering rather than three.
 */
OseoResult oseo_internal_own_key_array(
    OseoContext *context,
    OseoValue object_value,
    OseoOwnKeyFilter filter
);

/*
 * Whether an object's [[GetOwnProperty]](key), a Proxy trap included,
 * finds an enumerable property. The descriptor's value is not kept.
 */
OseoResult oseo_internal_own_property_enumerable(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    bool *enumerable
);

/*
 * ToPropertyDescriptor (6.2.6.5) followed by the target's
 * [[DefineOwnProperty]], reporting a refusal through `*refusal` rather
 * than as a thrown error. `*refusal` is NULL when the definition
 * applied and otherwise names why ValidateAndApplyPropertyDescriptor
 * returned false, which is what lets `Object.defineProperty` throw that
 * exact TypeError while `Reflect.defineProperty` reports `false`. An
 * abrupt completion is a conversion, allocation, or user-code failure
 * that no boolean can carry. `object_value` must be an object and both
 * it and `key` must already be rooted by the caller.
 */
OseoResult oseo_internal_define_from_descriptor(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue descriptor_value,
    const char **refusal
);
OseoResult oseo_internal_number_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_number_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_boolean_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_boolean_global(
    OseoContext *context,
    OseoValue global
);
/*
 * One of the realm's two lazily created global numeric predicates,
 * `isFinite` or `isNaN`, and the global installation that binds those
 * two together with the %parseFloat% and %parseInt% function objects the
 * Number statics share as writable, non-enumerable, configurable
 * properties. `intrinsic` must be OSEO_INTRINSIC_IS_FINITE or
 * OSEO_INTRINSIC_IS_NAN.
 */
OseoResult oseo_internal_global_numeric_intrinsic(
    OseoContext *context,
    OseoIntrinsic intrinsic
);
OseoResult oseo_internal_install_global_numeric_functions(
    OseoContext *context,
    OseoValue global
);
/* The realm's lazily created Math namespace object. */
OseoResult oseo_internal_math_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_math_global(
    OseoContext *context,
    OseoValue global
);
/*
 * One of the realm's six lazily created global string functions and the
 * global installation that binds all six as writable, non-enumerable,
 * configurable properties. `intrinsic` must be one of the four URI
 * handling function numbers from OSEO_INTRINSIC_DECODE_URI through
 * OSEO_INTRINSIC_ENCODE_URI_COMPONENT, or OSEO_INTRINSIC_ESCAPE or
 * OSEO_INTRINSIC_UNESCAPE for the Annex B pair.
 */
OseoResult oseo_internal_uri_intrinsic(
    OseoContext *context,
    OseoIntrinsic intrinsic
);
OseoResult oseo_internal_install_uri_global(
    OseoContext *context,
    OseoValue global
);
/*
 * The realm's lazily created Reflect namespace object and the global
 * installation that binds it as a writable, non-enumerable,
 * configurable property. Reflect is an ordinary object with neither
 * [[Call]] nor [[Construct]], so the namespace and each of its thirteen
 * function properties are created together.
 */
OseoResult oseo_internal_reflect_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_reflect_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_proxy_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_proxy_global(
    OseoContext *context,
    OseoValue global
);
/* Initial-realm process snapshots, builtin exports, and standard streams. */
OseoResult oseo_internal_process_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_process_global(
    OseoContext *context, OseoValue global);
OseoResult oseo_internal_process_builtin_dispatch(
    OseoContext *context, size_t code_id, OseoValue callee,
    OseoValue receiver, size_t argument_count,
    const OseoValue *arguments, OseoValue new_target);
OseoResult oseo_internal_process_write(
    OseoContext *context, bool standard_error,
    const unsigned char *bytes, size_t length, bool strict);
OseoResult oseo_internal_process_write_string(
    OseoContext *context, bool standard_error,
    OseoValue string, bool strict);

/*
 * The realm's lazily created JSON namespace, its JSON.parse function,
 * and the replaceable global property that exposes the namespace.
 */
OseoResult oseo_internal_json_intrinsic(OseoContext *context);
OseoResult oseo_internal_install_json_global(
    OseoContext *context,
    OseoValue global
);
OseoResult oseo_internal_to_number(OseoContext *context, OseoValue value);
/*
 * Number::exponentiate over two already converted Numbers, 6.1.6.1.3.
 * The `**` operator and Math.pow share it so the two cases where C
 * `pow` disagrees with the specification are decided in one place.
 */
double oseo_internal_number_exponentiate(double base, double exponent);
/* ToUint32 over an already converted Number, 7.1.7. */
uint32_t oseo_internal_number_to_uint32(double number);
/*
 * ToIndex(value), 7.1.22, reporting the admitted integer through
 * `index`. `description` is the complete RangeError message a rejected
 * value receives, so a caller names its own argument.
 */
OseoResult oseo_internal_to_index(
    OseoContext *context,
    OseoValue value,
    const char *description,
    double *index
);
OseoResult oseo_internal_canonical_numeric_index(
    OseoContext *context,
    OseoValue key,
    bool *result
);
OseoResult oseo_internal_to_primitive(
    OseoContext *context,
    OseoValue value,
    OseoToPrimitiveHint hint
);
/*
 * OrdinaryToPrimitive(O, hint), 7.1.1.1, without the @@toPrimitive
 * dispatch ToPrimitive performs first. `Date.prototype[Symbol.toPrimitive]`
 * is the one admitted caller: it is itself the method that dispatch would
 * find, so it must reach the valueOf and toString lookups directly rather
 * than re-entering ToPrimitive.
 */
OseoResult oseo_internal_ordinary_to_primitive(
    OseoContext *context,
    OseoValue value,
    OseoToPrimitiveHint hint
);
bool oseo_internal_same_value(OseoValue left, OseoValue right);
/* SameValueZero: SameValue, but +0 and -0 compare equal. */
bool oseo_internal_same_value_zero(OseoValue left, OseoValue right);
OseoResult oseo_internal_object_define_data(
    OseoContext *context,
    OseoValue object_value,
    OseoValue key,
    OseoValue value,
    OseoPropertyAttributes attributes,
    bool has_value
);
/*
 * The representative of `value` this context owns. A non-symbol, a unique
 * or well-known symbol, and a representative this context already holds
 * answer themselves; a registered representative another context created
 * answers this context's own representative of the same registry entry,
 * created here from the shared key when this context has not seen it.
 *
 * Every operation that stores a symbol in an identity position, a property
 * key, a Map key, or a Set element, stores this value, so every key a
 * lookup probes is one this context owns. A value position, an ordinary
 * property value or a Map value among them, keeps whatever representative
 * reached it. Such a value stays valid because
 * `oseo_internal_retire_registered_symbols` makes a representative outlive
 * the context that created it.
 * A foreign representative this context traces leaves a mark only the
 * owning heap's sweep clears, so a context drops every mark its heap
 * carries before its final sweep. `same_registered_symbol` decides identity,
 * so a stored key resolves whichever representative a lookup presents. The
 * result is rooted by `registered_symbols`, so a caller may hold it across
 * a later safepoint without rooting it.
 */
OseoResult oseo_internal_local_symbol(OseoContext *context, OseoValue value);
/*
 * Takes every retained object out of this heap and keeps it for the rest of
 * the process. A representative is the one value a context hands to another
 * context, and a receiving context may store it in any value position, so
 * freeing it with its creator would leave the receiving heap holding a
 * dangling pointer that no localization of identity positions can prevent.
 * Retiring costs one symbol and one string for each key the context
 * registered, so the process retains a pair for every destroyed context
 * and key rather than one per key.
 *
 * Only `oseo_context_destroy` calls this, once, before its final
 * collection. A retired object leaves with its mark set, so no later
 * collection in any context traces it and no sweep list holds it.
 */
void oseo_internal_retire_registered_symbols(OseoContext *context);
OseoResult oseo_internal_symbol_create(
    OseoContext *context,
    OseoValue description
);
OseoResult oseo_internal_symbol_text(
    OseoContext *context,
    OseoValue symbol
);
OseoResult oseo_internal_symbol_name(
    OseoContext *context,
    OseoValue symbol
);
OseoResult oseo_internal_well_known_symbol(
    OseoContext *context,
    size_t index
);
/* The lazily created, permanently rooted %GeneratorPrototype%.
 * Reaching it creates the whole synchronous generator intrinsic
 * cluster, because %GeneratorPrototype%, %GeneratorFunction.prototype%,
 * and %GeneratorFunction% name one another. */
OseoResult oseo_internal_generator_prototype(OseoContext *context);
/* %GeneratorFunction.prototype%, the object every generator function
 * has as its [[Prototype]]. */
OseoResult oseo_internal_generator_function_intrinsic(OseoContext *context);
/* %AsyncFunction.prototype%, the object every asynchronous function and
 * asynchronous arrow function has as its [[Prototype]]. Reaching it
 * creates %AsyncFunction% with it, because the two name each other. */
OseoResult oseo_internal_async_function_intrinsic(OseoContext *context);
/*
 * OrdinaryCreateFromConstructor for one generator object, applied where
 * EvaluateBody reaches it: after FunctionDeclarationInstantiation. The
 * prologue has to allocate the record before it instantiates parameters,
 * because a parameter is initialized into the record's traced slots, so
 * a parameter initializer that replaces its own function's `prototype`
 * would otherwise be read one step too early. Relinking when the call
 * returns is unobservable, because that result is the first time the
 * object reaches the program.
 */
OseoResult oseo_internal_generator_created(
    OseoContext *context,
    OseoValue callee,
    OseoValue generator
);
OseoResult oseo_internal_array_prototype(OseoContext *context);
OseoResult oseo_internal_array_iterator_prototype(OseoContext *context);
/* The same for %AsyncGeneratorPrototype%. Reaching it creates the whole
 * asynchronous generator intrinsic cluster, because its `constructor`
 * and the chain above it are circular. */
OseoResult oseo_internal_async_generator_prototype(OseoContext *context);
/* %AsyncGeneratorFunction.prototype%, the object every asynchronous
 * generator function has as its [[Prototype]]. */
OseoResult oseo_internal_async_generator_intrinsic(OseoContext *context);
/*
 * Resumes one asynchronous generator parked on an awaited operand. The
 * two await reactions call this with the settled value and the
 * completion the settlement carries, and it drives the request queue
 * from there.
 */
OseoResult oseo_internal_async_generator_awaited(
    OseoContext *context,
    OseoValue generator,
    OseoValue value,
    bool rejected
);
/* Builds one fresh { value, done } iterator result object. */
OseoResult oseo_internal_iterator_result(
    OseoContext *context,
    OseoValue value,
    bool done
);
OseoResult oseo_internal_array_iterator_create(
    OseoContext *context,
    OseoValue receiver,
    OseoIteratorKind kind
);
OseoResult oseo_internal_array_iterator_next(
    OseoContext *context,
    OseoValue iterator
);
OseoResult oseo_internal_string_iterator_create(
    OseoContext *context,
    OseoValue receiver
);
OseoResult oseo_internal_string_iterator_next(
    OseoContext *context,
    OseoValue iterator
);
OseoResult oseo_internal_string_iterator_prototype(OseoContext *context);
bool oseo_internal_iterator_key_matches(
    OseoContext *context,
    OseoValue key
);
OseoResult oseo_internal_iterator_method(
    OseoContext *context,
    size_t code_id
);
/*
 * %IteratorHelperPrototype% and its two methods. The object is built on
 * first use rather than with %IteratorPrototype%, because a realm that
 * never calls a helper method never creates a helper object.
 */
OseoResult oseo_internal_iterator_helper_prototype(OseoContext *context);
OseoResult oseo_internal_async_from_sync_fulfilled(
    OseoContext *context,
    OseoValue callee,
    OseoValue value
);
OseoResult oseo_internal_async_from_sync_rejected(
    OseoContext *context,
    OseoValue callee,
    OseoValue reason
);
/*
 * CreateAsyncFromSyncIterator over an acquired synchronous iterator. The
 * result is the internal wrapper record that oseo_async_iterator_next_start
 * and oseo_async_iterator_close_start recognize; its next method is the
 * synchronous iterator's own.
 */
OseoResult oseo_internal_async_from_sync_wrap(
    OseoContext *context,
    OseoValue sync_iterator
);
/*
 * The realm's single %ThrowTypeError% intrinsic, created on first use
 * and cached afterwards so every unmapped arguments object's `callee`
 * accessor observes one function identity, as 10.2.4.1 requires.
 */
OseoResult oseo_internal_throw_type_error_function(OseoContext *context);
/* The realm-owned %Array.prototype%.push function and its generic
 * body. The body deliberately uses ordinary Get and Set so borrowed calls
 * preserve accessors, abrupt completion, and array length semantics. */
OseoResult oseo_internal_array_push_function(OseoContext *context);
OseoResult oseo_internal_array_push(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
);
OseoResult oseo_internal_value_string(OseoContext *context, OseoValue value);
OseoResult oseo_internal_array_join_element_string(
    OseoContext *context,
    OseoValue value,
    OseoValue array
);
OseoResult oseo_internal_jobs_drain_until(
    OseoContext *context,
    OseoValue promise
);
bool oseo_internal_jobs_reached_promise(OseoValue promise);
/*
 * The scheduler side of the clock boundary, owned by runtime_clock.c.
 * `clock_start` takes the monotonic origin at the realm's first scheduler
 * clock use and is idempotent. `clock_now` reports whole milliseconds
 * elapsed since that origin, never less than the cached scheduler time.
 * `clock_wait_until` performs one adapter wait toward a deadline in that
 * millisecond domain; it may return before the deadline, so the caller
 * rereads `clock_now`. A missing monotonic clock or a failed wait is an
 * owned host diagnostic, never a substituted real-time reading.
 */
OseoResult oseo_internal_clock_start(OseoContext *context);
/* Closes the realm's adapter during context destruction. */
void oseo_internal_clock_destroy(OseoContext *context);
OseoResult oseo_internal_clock_now(
    OseoContext *context,
    uint64_t *milliseconds
);
OseoResult oseo_internal_clock_wait_until(
    OseoContext *context,
    uint64_t deadline
);
/*
 * The platform clock adapter, owned by runtime_clock_posix.c, the one
 * translation unit that includes operating-system headers. It selects its
 * facilities once, honoring OSEO_CLOCK_RESTRICT_* bits, stores its state
 * through `state`, and always returns an adapter: an unavailable
 * facility is a recorded fallback or an absent capability, not a NULL.
 */
const OseoClockAdapter *oseo_internal_platform_clock_open(
    unsigned restrictions,
    void **state
);
/*
 * Await one value from a position the frontend did not split into
 * continuations, which is one step of a `for await` head. It runs the
 * scheduler until the awaited promise settles and reports a stalled
 * asynchronous iteration as a host diagnostic.
 */
OseoResult oseo_internal_await_step(OseoContext *context, OseoValue value);
/* The well-known Symbol.asyncIterator identity. */
bool oseo_internal_async_iterator_key_matches(
    OseoContext *context,
    OseoValue key
);

/*
 * Owned native handles of the FFI rollout, owned by runtime_ffi_handle.c.
 *
 * A generated adapter module defines one static type record per resource
 * it declares. The record's address is the identity of the type and of its
 * provider, so a handle from another module never matches.
 *
 * `release` runs on the agent that owns the context, outside collection. It
 * must return normally and must not reenter the runtime.
 */
typedef struct {
    void (*release)(void *address);
} OseoNativeResourceType;

/* The part of a handle that can outlive it in the cleanup queue. */
typedef struct OseoNativeResource {
    struct OseoNativeResource *next_cleanup;
    const OseoNativeResourceType *type;
    /* NULL until the provider's resource is adopted. */
    void *address;
} OseoNativeResource;

/*
 * The opaque object that owns a resource. `resource` is NULL once the
 * handle is closed, and every alias reads that one field. The object has no
 * prototype, cannot be extended, and has `close` as its only property.
 */
typedef struct {
    OseoOrdinaryObject ordinary;
    OseoNativeResource *resource;
} OseoNativeHandle;

/*
 * Creates an empty handle, and drains the cleanup queue once its last
 * allocation is done. An adapter calls this before the provider, so that
 * adopting the provider's resource cannot fail.
 */
OseoResult oseo_internal_ffi_handle_prepare(
    OseoContext *context,
    const OseoNativeResourceType *type
);
/* Gives an empty handle its resource. A NULL address leaves it empty. */
void oseo_internal_ffi_handle_adopt(OseoValue handle, void *address);
/* The address of an open handle of exactly `type`, or NULL. */
void *oseo_internal_ffi_handle_address(
    OseoValue handle,
    const OseoNativeResourceType *type
);
/*
 * Closes an open handle, releases its resource, and drains the queue. Any
 * other value is left alone. Returns whether this call released it.
 */
bool oseo_internal_ffi_handle_close(OseoContext *context, OseoValue handle);
/* The collector's half: queues an open resource and never releases it. */
void oseo_internal_ffi_handle_sweep(
    OseoContext *context,
    OseoHeapObject *object
);
/*
 * Releases every queued resource, oldest entry first. Call it only on the
 * owning agent, outside collection and outside any provider call.
 */
void oseo_internal_ffi_handles_drain(OseoContext *context);

/*
 * FFI rollout unit F4-09: the completion contract (ADR 0039).
 *
 * A promise that a native operation settles carries a mark. While the
 * mark is not NONE, each reaction reserves its job when it attaches, so
 * settling the promise and queueing those jobs allocates nothing. While
 * it is OWNED the operation is in flight and only its delivery may settle
 * the promise; `oseo_promise_resolve_into` and `oseo_promise_reject_into`
 * refuse every other caller with a host diagnostic. RELEASED lets any
 * trusted caller settle it and keeps the reservation. An ordinary promise
 * stays NONE and allocates exactly as before.
 */
typedef enum {
    OSEO_PROMISE_NATIVE_NONE = 0,
    OSEO_PROMISE_NATIVE_OWNED = 1,
    OSEO_PROMISE_NATIVE_RELEASED = 2,
} OseoPromiseNative;

#include "runtime_ffi_completion.h"

/*
 * The scheduler's side of the contract. The event loop, the collector,
 * and context teardown call the wrappers below; a bridge does not.
 *
 * `OseoContext.ffi_operations` is NULL until the context prepares its
 * first operation and afterwards points at a table that begins with a
 * pointer to these hooks. Calling through them keeps every reference to
 * runtime_ffi_completion.c out of the units that all programs link, so an
 * executable that contains no bridge does not contain that unit either,
 * and each wrapper costs such a program one comparison.
 */
typedef struct {
    /* True while a published operation still awaits its delivery. */
    bool (*referenced)(const OseoContext *context);
    /* True when a posted completion awaits its delivery task. */
    bool (*ready)(OseoContext *context);
    OseoResult (*deliver)(OseoContext *context, bool *delivered);
    OseoResult (*wait)(
        OseoContext *context,
        bool has_deadline,
        uint64_t deadline
    );
    void (*trace)(
        const OseoContext *context,
        void (*visit)(OseoValue value, void *state),
        void *state
    );
    void (*destroy)(OseoContext *context);
} OseoOperationHooks;

static inline const OseoOperationHooks *oseo_internal_ffi_operation_hooks(
    const OseoContext *context
) {
    const OseoOperationHooks *const *table = context->ffi_operations;
    return table == NULL ? NULL : *table;
}

static inline bool oseo_internal_ffi_operations_referenced(
    const OseoContext *context
) {
    const OseoOperationHooks *hooks =
        oseo_internal_ffi_operation_hooks(context);
    return hooks != NULL && hooks->referenced(context);
}

static inline bool oseo_internal_ffi_completions_ready(OseoContext *context) {
    const OseoOperationHooks *hooks =
        oseo_internal_ffi_operation_hooks(context);
    return hooks != NULL && hooks->ready(context);
}

/*
 * Delivers the oldest posted completion and settles its promise. The
 * caller runs it as a task of its own and drains promise jobs afterwards.
 */
static inline OseoResult oseo_internal_ffi_completions_deliver(
    OseoContext *context,
    bool *delivered
) {
    const OseoOperationHooks *hooks =
        oseo_internal_ffi_operation_hooks(context);
    *delivered = false;
    return hooks == NULL
        ? (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()}
        : hooks->deliver(context, delivered);
}

/*
 * Blocks until a completion is posted or the deadline in scheduler
 * milliseconds passes. It returns at once when one is already posted, and
 * also for a context without operations, which has nothing to wait for.
 */
static inline OseoResult oseo_internal_ffi_completions_wait(
    OseoContext *context,
    bool has_deadline,
    uint64_t deadline
) {
    const OseoOperationHooks *hooks =
        oseo_internal_ffi_operation_hooks(context);
    return hooks == NULL
        ? (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()}
        : hooks->wait(context, has_deadline, deadline);
}

/* Visits every root of every operation the context still holds. */
static inline void oseo_internal_ffi_operations_trace(
    const OseoContext *context,
    void (*visit)(OseoValue value, void *state),
    void *state
) {
    const OseoOperationHooks *hooks =
        oseo_internal_ffi_operation_hooks(context);
    if (hooks != NULL) hooks->trace(context, visit, state);
}

/*
 * Ends every operation without settling a promise: it asks each one in
 * flight to cancel, releases posted storage, closes the queue so later
 * posts are refused, and drops the context's reference.
 */
static inline void oseo_internal_ffi_operations_destroy(OseoContext *context) {
    const OseoOperationHooks *hooks =
        oseo_internal_ffi_operation_hooks(context);
    if (hooks != NULL) hooks->destroy(context);
}

OseoResult oseo_internal_ffi_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
);

/*
 * F5-02. One program type per arena grant. The native owner checks the
 * complete arrays, then takes only those that the artifact will own.
 * Finish must not collect or reenter. On failure leave all arrays in the
 * arena. On success set the non-null address after the last fallible step.
 */
struct OseoPrivateArena;
struct OseoArenaOwner {
    OseoNativeResourceType type;
    OseoResult (*finish)(
        OseoContext *, struct OseoPrivateArena *, void **address);
};

#endif

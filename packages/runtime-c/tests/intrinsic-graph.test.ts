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

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { cRuntimeProvider } from "../src/index.ts";

const assets = await Promise.all(
  cRuntimeProvider
    .getRuntimeInput()
    .assets.map(
      async (asset) => [asset.name, await readFile(asset.url, "utf8")] as const,
    ),
);
const sources = new Map(assets);

test("owns every intrinsic through one realm table", () => {
  const publicHeader = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";

  assert.match(publicHeader, /OseoValue intrinsics\[OSEO_INTRINSIC_COUNT\]/u);
  assert.match(
    publicHeader,
    /OseoResult oseo_intrinsic\(OseoContext \*context,/u,
  );
  assert.match(memorySource, /index < OSEO_INTRINSIC_COUNT; index \+= 1u/u);
  assert.doesNotMatch(internalHeader, /default_intrinsics/u);
  assert.doesNotMatch(internalHeader, /OseoVirtualProperty/u);
});

test("keeps realm-owned state in collected realm records", () => {
  const publicHeader = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const arraySource = sources.get("runtime_array.c") ?? "";
  const promiseSource = sources.get("runtime_promise.c") ?? "";
  const realmSource = sources.get("runtime_realm.c") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";

  // The context embeds its initial realm and points at the running one;
  // the well-known symbols and the registry stay shared by every realm.
  assert.match(
    publicHeader,
    /OseoRealm initial_realm;\s*OseoRealm \*realm;\s*OseoValue realm_record;/u,
  );
  assert.match(publicHeader, /OSEO_INTRINSIC_EVAL = 270/u);
  assert.match(internalHeader, /OSEO_HEAP_REALM = 40/u);
  assert.match(internalHeader, /OseoValue realm;\n {4}\/\* BoundFunction/u);
  // The collector traces the initial realm, the running realm's record,
  // every realm record, and every function's and job's [[Realm]].
  assert.match(memorySource, /mark_realm\(&context->initial_realm/u);
  assert.match(memorySource, /mark_value\(context->realm_record/u);
  assert.match(memorySource, /mark_value\(function->realm, worklist\)/u);
  assert.match(memorySource, /mark_value\(job->realm, worklist\)/u);
  assert.match(memorySource, /mark_value\(promise->realm, worklist\)/u);
  assert.match(promiseSource, /promise_object\(capability\)->realm/u);
  assert.match(memorySource, /oseo_internal_realm_release\(/u);
  // A call enters the callee's realm; a bound function and a Proxy do not.
  assert.match(
    functionSource,
    new RegExp(
      String.raw`oseo_internal_realm_enter\(context, &scope, ` +
        String.raw`function_object\(callee\)->realm\)`,
      "u",
    ),
  );
  assert.match(functionSource, /function->realm = context->realm_record;/u);
  assert.match(promiseSource, /job_object\(frame\.slots\[0\]\)->realm/u);
  assert.match(arraySource, /state->intrinsics\[OSEO_INTRINSIC_ARRAY\]/u);
  assert.match(realmSource, /OSEO_HEAP_REALM/u);
  assert.match(realmSource, /"OSEO1001",\n\s+"eval compiles source text/u);
  assert.match(bindingSource, /"eval",\n {4}\};/u);
  assert.doesNotMatch(internalHeader, /oseo_internal_validate_function_realm/u);
});

test("materializes ordinary roots instead of name-compared properties", () => {
  const functionSource = sources.get("runtime_function.c") ?? "";
  const objectSource = sources.get("runtime_object.c") ?? "";
  const propertySource = sources.get("runtime_property.c") ?? "";

  assert.match(
    functionSource,
    /OSEO_INTRINSIC_OBJECT_PROTOTYPE[\s\S]*OSEO_INTRINSIC_FUNCTION_PROTOTYPE/u,
  );
  assert.match(
    objectSource,
    /oseo_object_literal_create[\s\S]*OSEO_INTRINSIC_OBJECT_PROTOTYPE/u,
  );
  assert.doesNotMatch(propertySource, /virtual_property/u);
  assert.doesNotMatch(propertySource, /string_is_ascii\(key, "push"\)/u);
  assert.doesNotMatch(propertySource, /string_is_ascii\(key, "then"\)/u);
});

test("populates the realm-owned Object prototype", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const intrinsic of [
    "OBJECT_HAS_OWN_PROPERTY",
    "OBJECT_IS_PROTOTYPE_OF",
    "OBJECT_PROPERTY_IS_ENUMERABLE",
    "OBJECT_TO_STRING",
    "OBJECT_TO_LOCALE_STRING",
    "OBJECT_VALUE_OF",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    // ECMA-262 20.1.3.8 through 20.1.3.12, normative optional.
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
  ]) {
    assert.match(objectBuiltins, new RegExp(`"${property}"`, "u"));
  }
  // The accessor halves run real bodies; no omitted-accessor state remains.
  assert.match(objectBuiltins, /OSEO_OBJECT_PROTO_GET_CODE_ID\) \{/u);
  assert.match(objectBuiltins, /OSEO_OBJECT_PROTO_SET_CODE_ID\) \{/u);
  for (const source of sources.values()) {
    assert.doesNotMatch(source, /omitted_accessors|annexb_proto_/u);
  }
  assert.match(
    objectBuiltins,
    /const OseoPropertyAttributes attributes = \{true, false, true, false\}/u,
  );
});

test("populates the realm-owned Symbol intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const symbols = sources.get("runtime_symbol.c") ?? "";

  for (const [index, intrinsic] of [
    "SYMBOL_FOR",
    "SYMBOL_KEY_FOR",
    "SYMBOL_TO_STRING",
    "SYMBOL_VALUE_OF",
    "SYMBOL_TO_PRIMITIVE",
    "SYMBOL_DESCRIPTION_GETTER",
  ].entries()) {
    assert.match(
      header,
      new RegExp(`OSEO_INTRINSIC_${intrinsic} = ${261 + index},`, "u"),
    );
  }
  for (const property of [
    "constructor",
    "description",
    "for",
    "keyFor",
    "toString",
    "valueOf",
  ]) {
    assert.match(symbols, new RegExp(`"${property}"`, "u"));
  }
  assert.match(symbols, /static atomic_flag symbol_registry_lock/u);
  assert.match(internalHeader, /registry_entry/u);
  assert.match(header, /registered_symbols/u);
});

test("populates the realm-owned Object constructor cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const functions = sources.get("runtime_function.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const intrinsic of [
    "OBJECT",
    "OBJECT_GET_PROTOTYPE_OF",
    "OBJECT_IS",
    "OBJECT_SET_PROTOTYPE_OF",
    "BOOLEAN_PROTOTYPE",
    "STRING_PROTOTYPE",
    "BIGINT_PROTOTYPE",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of ["getPrototypeOf", "is", "setPrototypeOf"]) {
    assert.match(objectBuiltins, new RegExp(`"${property}"`, "u"));
  }
  assert.match(objectBuiltins, /oseo_internal_to_object/u);
  assert.match(objectBuiltins, /primitive_value/u);
  assert.match(objectBuiltins, /oseo_internal_same_value/u);
  assert.match(functions, /intrinsic == OSEO_INTRINSIC_BOOLEAN_PROTOTYPE/u);
  assert.match(functions, /intrinsic <= OSEO_INTRINSIC_ASYNC_ITERATOR_SELF/u);
});

test("populates Array iteration, species, and copying methods", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";

  for (const method of [
    "concat",
    "every",
    "filter",
    "flat",
    "flatMap",
    "forEach",
    "join",
    "map",
    "slice",
    "some",
    "toLocaleString",
    "toString",
  ]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of [
    "CONCAT",
    "EVERY",
    "FILTER",
    "FLAT",
    "FLAT_MAP",
    "FOR_EACH",
    "JOIN",
    "MAP",
    "SLICE",
    "SOME",
    "TO_LOCALE_STRING",
    "TO_STRING",
  ]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }
  assert.match(arraySource, /array_iteration[\s\S]*oseo_has_property/u);
  assert.match(arraySource, /array_iteration[\s\S]*oseo_call_function/u);
  assert.match(
    arraySource,
    /array_species_create[\s\S]*OSEO_WELL_KNOWN_SPECIES/u,
  );
  assert.match(
    arraySource,
    /array_species_mapping[\s\S]*create_index_property/u,
  );
  assert.match(
    arraySource,
    /array_is_concat_spreadable[\s\S]*OSEO_WELL_KNOWN_IS_CONCAT_SPREADABLE/u,
  );
  assert.match(arraySource, /array_concat[\s\S]*array_species_create/u);
  assert.match(arraySource, /flatten_into_array[\s\S]*create_index_property/u);
  assert.match(arraySource, /array_slice[\s\S]*array_species_create/u);
  assert.match(arraySource, /array_join[\s\S]*toLocaleString/u);
});

test("populates Array sorting methods over one stable merge", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = arraySource.indexOf(opening, arraySource.indexOf("{"));
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = arraySource.indexOf("\nstatic ", begin + opening.length);
    return arraySource.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of ["sort", "toSorted"]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["SORT", "TO_SORTED"]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }

  // The comparator is rejected before the receiver conversion, so a
  // non-callable comparator throws before any `length` read is observable.
  const sorting = definition("array_sorting");
  assert.match(
    sorting,
    /comparator is not callable[\s\S]*oseo_internal_to_object/u,
  );
  // `sort` publishes through Set and DeletePropertyOrThrow, while `toSorted`
  // fills the plain Array it allocated without reaching species allocation.
  assert.match(sorting, /oseo_object_set/u);
  assert.match(sorting, /oseo_object_delete/u);
  assert.match(sorting, /create_index_property/u);
  assert.doesNotMatch(sorting, /array_species_create/u);

  // Collection reads every index before the first comparison; `sort` skips
  // holes and `toSorted` reads through them.
  const collection = definition("sort_indexed_properties");
  assert.match(
    collection,
    /read_through_holes[\s\S]*oseo_has_property[\s\S]*oseo_object_get/u,
  );
  assert.match(collection, /array_sort_list_append[\s\S]*array_merge_sort/u);

  // Undefined elements order without reaching the comparator, and the
  // default comparator compares the ToString results.
  const compare = definition("compare_array_elements");
  assert.match(
    compare,
    /OSEO_TAG_UNDEFINED[\s\S]*oseo_to_string[\s\S]*oseo_less_than/u,
  );
  assert.match(definition("array_merge_sort"), /compare_array_elements/u);
});

test("populates Array reduction methods over one accumulator loop", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = arraySource.indexOf(opening, arraySource.indexOf("{"));
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = arraySource.indexOf("\nstatic ", begin + opening.length);
    return arraySource.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of ["reduce", "reduceRight"]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["REDUCE", "REDUCE_RIGHT"]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }

  // Receiver conversion and the length read precede the callable check,
  // and the empty-without-initial TypeError follows both.
  const reduction = definition("array_reduction");
  assert.match(
    reduction,
    /oseo_internal_to_object[\s\S]*array_like_length[\s\S]*not callable/u,
  );
  assert.match(reduction, /not callable[\s\S]*needs an initial value/u);
  // Present elements travel the shared HasProperty/Get path, and the
  // callback receives four arguments with an undefined this value.
  assert.match(
    reduction,
    /oseo_has_property[\s\S]*oseo_object_get[\s\S]*oseo_call_function/u,
  );
  assert.match(reduction, /4u,/u);
  // Both methods return the rooted accumulator without allocating a
  // result array, so no species or constructor read is reachable.
  assert.doesNotMatch(reduction, /array_species_create/u);
  // One shared loop flips traversal direction for reduceRight.
  assert.match(reduction, /from_right \? length - 1\.0 : 0\.0/u);
});

test("populates Array index search methods with both comparisons", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = arraySource.indexOf(opening, arraySource.indexOf("{"));
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = arraySource.indexOf("\nstatic ", begin + opening.length);
    return arraySource.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of ["at", "includes", "indexOf", "lastIndexOf"]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["AT", "INCLUDES", "INDEX_OF", "LAST_INDEX_OF"]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }

  const search = definition("array_index_search");
  const relativeIndexPattern = new RegExp(
    "oseo_internal_to_object[\\s\\S]*array_like_length" +
      "[\\s\\S]*array_integer_or_infinity",
    "u",
  );
  assert.match(search, relativeIndexPattern);
  assert.match(search, /oseo_has_property[\s\S]*oseo_object_get/u);
  assert.match(search, /oseo_internal_same_value_zero/u);
  assert.match(search, /oseo_strict_equal/u);
  assert.match(search, /length - 1\.0/u);

  const at = definition("array_at");
  assert.match(at, relativeIndexPattern);
  assert.match(at, /length \+ relative/u);
  assert.match(at, /oseo_object_get/u);
  assert.doesNotMatch(at, /oseo_has_property/u);
});

test("materializes all three Array iterator result kinds", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";

  for (const method of ["entries", "keys", "values"]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["ENTRIES", "KEYS", "VALUES"]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }
  for (const intrinsic of ["ARRAY_ENTRIES", "ARRAY_KEYS", "ARRAY_VALUES"]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }

  assert.match(
    iteratorSource,
    /oseo_internal_array_iterator_create[\s\S]*oseo_internal_to_object/u,
  );
  assert.match(
    iteratorSource,
    /OSEO_ARRAY_ITERATOR_KEY[\s\S]*OSEO_ARRAY_ITERATOR_KEY_AND_VALUE/u,
  );
  assert.match(
    iteratorSource,
    /OSEO_ARRAY_ITERATOR_KEY_AND_VALUE[\s\S]*oseo_array_create/u,
  );
  assert.match(iteratorSource, /"Array Iterator"/u);
  assert.match(arraySource, /OSEO_INTRINSIC_ARRAY_VALUES/u);
  assert.match(arraySource, /OSEO_WELL_KNOWN_ITERATOR/u);
});

test("materializes the String iterator over shared iterator state", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const stringSource = sources.get("runtime_string.c") ?? "";

  for (const intrinsic of [
    "STRING_ITERATOR_PROTOTYPE",
    "STRING_ITERATOR_NEXT",
    "STRING_PROTOTYPE_ITERATOR",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  assert.match(internalHeader, /OSEO_STRING_ITERATOR_VALUE/u);
  assert.match(internalHeader, /is_string_iterator/u);
  assert.match(iteratorSource, /oseo_internal_string_iterator_create/u);
  assert.match(iteratorSource, /oseo_internal_string_iterator_next/u);
  assert.match(iteratorSource, /"String Iterator"/u);
  assert.match(iteratorSource, /UINT16_C\(0xd800\)/u);
  assert.match(iteratorSource, /UINT16_C\(0xdc00\)/u);
  assert.match(memorySource, /mark_value\(ordinary->iterator_target/u);
  assert.match(stringSource, /OSEO_STRING_PROTOTYPE_ITERATOR_CODE_ID/u);
  assert.match(stringSource, /OSEO_WELL_KNOWN_ITERATOR/u);
});

test("populates Array predicate search methods over one loop", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = arraySource.indexOf(opening, arraySource.indexOf("{"));
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = arraySource.indexOf("\nstatic ", begin + opening.length);
    return arraySource.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of ["find", "findIndex", "findLast", "findLastIndex"]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["FIND", "FIND_INDEX", "FIND_LAST", "FIND_LAST_INDEX"]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }

  // Receiver conversion and the length read precede the callable check.
  const search = definition("array_predicate_search");
  assert.match(
    search,
    /oseo_internal_to_object[\s\S]*array_like_length[\s\S]*not callable/u,
  );
  // Every index is read with Get rather than filtered through
  // HasProperty, so a hole reaches the predicate as undefined, and the
  // predicate receives three arguments with the caller's this value.
  assert.doesNotMatch(search, /oseo_has_property/u);
  assert.match(search, /oseo_object_get[\s\S]*oseo_call_function/u);
  assert.match(search, /3u,/u);
  // The four methods return the rooted element or its index without
  // allocating a result array, so no species or constructor read is
  // reachable.
  assert.doesNotMatch(search, /array_species_create/u);
  assert.match(search, /wants_index \? oseo_number\(index\) : frame\.slots/u);
  assert.match(search, /wants_index \? oseo_number\(-1\.0\) : oseo_undefined/u);
  // One shared loop flips traversal direction for the findLast pair.
  assert.match(search, /from_last \? length - 1\.0 : 0\.0/u);
});

test("populates Array mutation methods with hole-preserving moves", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = arraySource.indexOf(opening, arraySource.indexOf("{"));
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = arraySource.indexOf("\nstatic ", begin + opening.length);
    return arraySource.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of [
    "copyWithin",
    "fill",
    "pop",
    "push",
    "reverse",
    "shift",
    "splice",
    "unshift",
  ]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of [
    "COPY_WITHIN",
    "FILL",
    "POP",
    "PUSH",
    "REVERSE",
    "SHIFT",
    "SPLICE",
    "UNSHIFT",
  ]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }

  const move = definition("array_move_property");
  assert.match(move, /oseo_has_property[\s\S]*oseo_object_get/u);
  assert.match(move, /oseo_object_set/u);
  assert.match(move, /oseo_object_delete/u);

  const splice = definition("array_splice");
  assert.match(splice, /array_species_create/u);
  assert.match(splice, /create_index_property/u);
  assert.match(splice, /array_move_property/u);
  assert.match(splice, /array_set_length/u);

  const reverse = definition("array_reverse_pair");
  assert.match(reverse, /oseo_has_property[\s\S]*oseo_object_get/u);
  assert.match(reverse, /oseo_object_set/u);
  assert.match(reverse, /oseo_object_delete/u);

  for (const name of [
    "array_copy_within",
    "array_fill",
    "array_pop",
    "array_shift",
    "array_unshift",
  ]) {
    assert.match(definition(name), /oseo_internal_to_object/u);
  }
  assert.doesNotMatch(
    arraySource,
    /unadmitted_names\[\][\s\S]*"(?:pop|reverse|shift|splice|unshift)"/u,
  );
});

test("populates Array change-by-copy methods with plain allocation", () => {
  const arraySource = sources.get("runtime_array.c") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = arraySource.indexOf(opening, arraySource.indexOf("{"));
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = arraySource.indexOf("\nstatic ", begin + opening.length);
    return arraySource.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of ["toReversed", "toSpliced", "with"]) {
    assert.match(arraySource, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["TO_REVERSED", "TO_SPLICED", "WITH"]) {
    assert.match(internalHeader, new RegExp(`OSEO_ARRAY_${code}_CODE_ID`, "u"));
  }

  for (const name of ["array_to_reversed", "array_to_spliced", "array_with"]) {
    const method = definition(name);
    assert.match(method, /oseo_internal_to_object/u);
    assert.match(method, /array_like_length/u);
    assert.match(method, /oseo_array_create/u);
    assert.match(method, /create_index_property/u);
    assert.doesNotMatch(method, /array_species_create/u);
    assert.doesNotMatch(method, /oseo_object_set/u);
  }
  assert.match(definition("array_to_reversed"), /length - index - 1\.0/u);
  assert.match(definition("array_to_spliced"), /actual_start \+ delete_count/u);
  assert.match(definition("array_with"), /index != actual_index/u);
});

test("orders Object.defineProperty conversion before descriptors", () => {
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  assert.match(
    objectBuiltins,
    new RegExp(
      "oseo_object_builtin_define_property[\\s\\S]*" +
        "oseo_property_key[\\s\\S]*" +
        "Object\\.defineProperty requires an object descriptor",
      "u",
    ),
  );
  assert.match(
    objectBuiltins,
    /OSEO_OBJECT_DEFINE_PROPERTY_CODE_ID[\s\S]*"defineProperty"/u,
  );
});

test("reports descriptors through one FromPropertyDescriptor body", () => {
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  // Both queries report one property through the same field order, and
  // the plural one owns the ordinary own-key walk rather than repeating
  // the singular entry point per key.
  assert.match(
    objectBuiltins,
    new RegExp(
      "from_property_descriptor[\\s\\S]*" +
        '"get"[\\s\\S]*"value"[\\s\\S]*"set"[\\s\\S]*"writable"[\\s\\S]*' +
        '"enumerable"[\\s\\S]*"configurable"',
      "u",
    ),
  );
  assert.match(
    objectBuiltins,
    new RegExp(
      String.raw`oseo_internal_to_object\(context, value\)[\s\S]*` +
        String.raw`snapshot_own_keys\(context, &frame, key_count\)[\s\S]*` +
        String.raw`own_property_query\([\s\S]*` +
        String.raw`from_property_descriptor\(context, &descriptor`,
      "u",
    ),
  );
  assert.match(
    objectBuiltins,
    new RegExp(
      "OSEO_OBJECT_GET_OWN_PROPERTY_DESCRIPTORS_CODE_ID[\\s\\S]*" +
        '"getOwnPropertyDescriptors"',
      "u",
    ),
  );
  assert.doesNotMatch(objectBuiltins, /deferred_static_names/u);
});

test("collects every defineProperties descriptor before mutation", () => {
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  // One ToPropertyDescriptor body serves both define entry points, the
  // plural one reuses the ordinary own-key walk, and its whole
  // collection loop completes before the first definition runs.
  assert.match(
    objectBuiltins,
    new RegExp(
      "oseo_object_builtin_define_property[\\s\\S]*" +
        "to_property_descriptor\\([\\s\\S]*" +
        "define_converted_property\\(",
      "u",
    ),
  );
  assert.match(
    objectBuiltins,
    new RegExp(
      String.raw`static OseoResult object_define_properties\([\s\S]*` +
        "Object\\.defineProperties requires an object target[\\s\\S]*" +
        String.raw`snapshot_own_keys\(context, &frame, key_count\)[\s\S]*` +
        "A property descriptor must be an object[\\s\\S]*" +
        String.raw`to_property_descriptor\([\s\S]*` +
        "index < collected[\\s\\S]*" +
        String.raw`define_converted_property\(`,
      "u",
    ),
  );
  assert.match(
    objectBuiltins,
    /OSEO_OBJECT_DEFINE_PROPERTIES_CODE_ID[\s\S]*"defineProperties"/u,
  );
  assert.doesNotMatch(objectBuiltins, /deferred_static_names/u);
});

test("creates over the shared defineProperties collection", () => {
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  // The prototype check precedes the properties read, an undefined
  // properties argument returns the fresh object directly, and any other
  // value flows through the one ObjectDefineProperties body the plural
  // define entry point owns.
  assert.match(
    objectBuiltins,
    new RegExp(
      String.raw`OseoResult oseo_object_builtin_create\([\s\S]*` +
        "Object\\.create requires an object or null prototype[\\s\\S]*" +
        String.raw`oseo_object_create\(context, prototype\)[\s\S]*` +
        String.raw`object_define_properties\(context, 2u, define_arguments\)`,
      "u",
    ),
  );
  assert.doesNotMatch(objectBuiltins, /unsupported in M3/u);
  assert.match(objectBuiltins, /OSEO_OBJECT_CREATE_CODE_ID[\s\S]*"create"/u);
  assert.doesNotMatch(objectBuiltins, /deferred_static_names/u);
});

test("owns Object integrity transitions and queries", () => {
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const name of [
    "freeze",
    "isExtensible",
    "isFrozen",
    "isSealed",
    "preventExtensions",
    "seal",
  ]) {
    assert.match(objectBuiltins, new RegExp(`"${name}"`, "u"));
  }
  assert.match(objectBuiltins, /object_set_integrity_level/u);
  assert.match(objectBuiltins, /object_test_integrity_level/u);
  assert.match(objectBuiltins, /object->extensible = false/u);
  assert.doesNotMatch(objectBuiltins, /deferred_static_names/u);
});

test("owns Object key, entry, assignment, and grouping statics", () => {
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const name of [
    "assign",
    "entries",
    "fromEntries",
    "getOwnPropertyNames",
    "getOwnPropertySymbols",
    "groupBy",
    "hasOwn",
    "keys",
    "values",
  ]) {
    assert.match(objectBuiltins, new RegExp(`"${name}"`, "u"));
  }
  assert.match(objectBuiltins, /snapshot_own_keys/u);
  assert.match(objectBuiltins, /object_enumerable_own_properties/u);
  assert.match(objectBuiltins, /object_close_after_abrupt/u);
  assert.match(objectBuiltins, /object_add_grouped_value/u);
  assert.doesNotMatch(objectBuiltins, /deferred_static_names/u);
});

test("answers own-property queries through one descriptor primitive", () => {
  const descriptorSource = sources.get("runtime_descriptor.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";
  const primitiveSource = sources.get("runtime_primitive.c") ?? "";
  const propertySource = sources.get("runtime_property.c") ?? "";

  assert.match(
    descriptorSource,
    new RegExp(
      String.raw`bool oseo_internal_own_property_descriptor\([\s\S]*?` +
        String.raw`oseo_internal_own_descriptor\([\s\S]*?` +
        String.raw`oseo_internal_virtual_string_iterator_descriptor\(`,
      "u",
    ),
  );
  // Every reflective own-property answer comes from the shared primitive,
  // so the virtual String iterator cannot be visible to one query and
  // absent from another. The remaining direct caller is the string-keyed
  // default-conversion lookup, which no symbol key can reach.
  for (const source of [objectBuiltins, propertySource]) {
    assert.doesNotMatch(source, /[^_]oseo_internal_own_descriptor\(/u);
  }
  assert.match(
    primitiveSource,
    /oseo_has_property\([\s\S]*?oseo_internal_own_property_descriptor\(/u,
  );
  assert.match(objectBuiltins, /oseo_internal_own_property_descriptor\(/u);
  assert.match(propertySource, /oseo_internal_own_property_descriptor\(/u);
});

test("installs the module namespace toStringTag descriptor", () => {
  const bindings = sources.get("runtime_binding.c") ?? "";

  assert.match(
    bindings,
    /oseo_module_namespace_create[\s\S]*OSEO_WELL_KNOWN_TO_STRING_TAG/u,
  );
  assert.match(bindings, /oseo_module_namespace_create[\s\S]*"Module"/u);
});

test("populates the realm-owned Function prototype", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";

  for (const intrinsic of [
    "FUNCTION",
    "FUNCTION_APPLY",
    "FUNCTION_BIND",
    "FUNCTION_CALL",
    "FUNCTION_TO_STRING",
    "FUNCTION_HAS_INSTANCE",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "arguments",
    "caller",
    "constructor",
    "apply",
    "bind",
    "call",
    "toString",
  ]) {
    assert.match(functionSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(functionSource, /OSEO_WELL_KNOWN_HAS_INSTANCE/u);
  assert.match(functionSource, /oseo_internal_throw_type_error_function/u);
});

test("populates the realm-owned function intrinsic chains", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const generatorSource = sources.get("runtime_generator.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const intrinsic of [
    "GENERATOR_PROTOTYPE",
    "GENERATOR_FUNCTION_PROTOTYPE",
    "GENERATOR_FUNCTION",
    "ASYNC_FUNCTION_PROTOTYPE",
    "ASYNC_FUNCTION",
    "ASYNC_GENERATOR_PROTOTYPE",
    "ASYNC_GENERATOR_FUNCTION_PROTOTYPE",
    "ASYNC_GENERATOR_FUNCTION",
    "ASYNC_ITERATOR_PROTOTYPE",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const name of [
    "GeneratorFunction",
    "AsyncFunction",
    "AsyncGeneratorFunction",
    "Generator",
    "AsyncGenerator",
  ]) {
    assert.match(generatorSource, new RegExp(`"${name}"`, "u"));
  }
  // Every link is an ordinary own property of the object the
  // specification places it on, defined through the shared helpers
  // rather than synthesized by a property read.
  for (const property of ["constructor", "prototype", "next", "return"]) {
    assert.match(generatorSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(generatorSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  // Each constructor is an ordinary built-in whose [[Prototype]] is
  // %Function%, and only its dispatch reports the ADR 0016 boundary.
  assert.match(
    generatorSource,
    /dynamic_source_constructor[\s\S]*?OSEO_INTRINSIC_FUNCTION\b/u,
  );
  for (const code of [
    "OSEO_GENERATOR_FUNCTION_CODE_ID",
    "OSEO_ASYNC_FUNCTION_CODE_ID",
    "OSEO_ASYNC_GENERATOR_FUNCTION_CODE_ID",
  ]) {
    assert.match(internalHeader, new RegExp(code, "u"));
    assert.match(generatorSource, new RegExp(`${code}`, "u"));
  }
  assert.match(generatorSource, /compiles source text at run time/u);
  // A function of each kind inherits from its own realm prototype.
  assert.match(
    functionSource,
    /oseo_internal_generator_function_intrinsic\(context\)/u,
  );
  assert.match(
    functionSource,
    /oseo_internal_async_function_intrinsic\(context\)/u,
  );
  // Reflection over a generator function or generator object is an
  // ordinary prototype read rather than an owned boundary.
  assert.doesNotMatch(objectBuiltins, /Generator intrinsic reflection/u);
  // A generator object resolves its own [[Prototype]] where EvaluateBody
  // reads it, after FunctionDeclarationInstantiation, so the call that
  // produces it finishes the read the prologue could not.
  assert.match(
    generatorSource,
    /oseo_internal_generator_created[\s\S]*?prototype_object/u,
  );
  assert.match(
    functionSource,
    /OSEO_FUNCTION_ASYNC_GENERATOR[\s\S]*?oseo_internal_generator_created/u,
  );
});

test("populates the realm-owned Array constructor", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const arraySource = sources.get("runtime_array.c") ?? "";

  for (const intrinsic of [
    "ARRAY",
    "ARRAY_FROM",
    "ARRAY_IS_ARRAY",
    "ARRAY_OF",
    "ARRAY_SPECIES_GETTER",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of ["constructor", "from", "isArray", "of", "push"]) {
    assert.match(arraySource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(arraySource, /OSEO_WELL_KNOWN_SPECIES/u);
  assert.match(arraySource, /array_create_with_prototype\(\s*context,\s*0u,/u);
});

test("populates the realm-owned Iterator intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";

  for (const intrinsic of [
    "ITERATOR",
    "ITERATOR_FROM",
    "WRAP_FOR_VALID_ITERATOR_PROTOTYPE",
    "WRAP_FOR_VALID_ITERATOR_NEXT",
    "WRAP_FOR_VALID_ITERATOR_RETURN",
    "ITERATOR_CONSTRUCTOR_GETTER",
    "ITERATOR_CONSTRUCTOR_SETTER",
    "ITERATOR_TAG_GETTER",
    "ITERATOR_TAG_SETTER",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  assert.match(iteratorSource, /OSEO_ITERATOR_CONSTRUCTOR_CODE_ID/u);
  assert.match(iteratorSource, /OSEO_ITERATOR_FROM_CODE_ID/u);
  assert.match(iteratorSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(iteratorSource, /wrap_for_valid_iterator/u);
});

test("populates the lazy iterator helper cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";

  for (const intrinsic of [
    "ITERATOR_MAP",
    "ITERATOR_FILTER",
    "ITERATOR_TAKE",
    "ITERATOR_DROP",
    "ITERATOR_FLAT_MAP",
    "ITERATOR_HELPER_PROTOTYPE",
    "ITERATOR_HELPER_NEXT",
    "ITERATOR_HELPER_RETURN",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of ["map", "filter", "take", "drop", "flatMap"]) {
    assert.match(iteratorSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(iteratorSource, /"Iterator Helper"/u);
  // Every helper is one heap kind with its own traced closure state, so
  // the collector reaches the underlying record, the callback, and the
  // in-flight flatMap inner record through the helper alone.
  assert.match(internalHeader, /OSEO_HEAP_ITERATOR_HELPER/u);
  assert.match(internalHeader, /OseoIteratorHelperState/u);
  assert.match(memorySource, /helper->underlying_iterator/u);
  assert.match(memorySource, /helper->inner_iterator/u);
  // Argument validation closes the underlying iterator before the
  // captured `next` is ever read.
  const validation = iteratorSource.indexOf(
    "result = helper_close_after_abrupt(context, slots[0], result);",
  );
  const capture = iteratorSource.indexOf(
    "result = helper_get_iterator_direct(context, slots[0], &slots[2]);",
  );
  assert.ok(validation > 0 && capture > validation);
});

test("populates the eager iterator helper cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";

  for (const intrinsic of [
    "ITERATOR_REDUCE",
    "ITERATOR_TO_ARRAY",
    "ITERATOR_FOR_EACH",
    "ITERATOR_SOME",
    "ITERATOR_EVERY",
    "ITERATOR_FIND",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const code of [
    "OSEO_ITERATOR_REDUCE_CODE_ID",
    "OSEO_ITERATOR_TO_ARRAY_CODE_ID",
    "OSEO_ITERATOR_FOR_EACH_CODE_ID",
    "OSEO_ITERATOR_SOME_CODE_ID",
    "OSEO_ITERATOR_EVERY_CODE_ID",
    "OSEO_ITERATOR_FIND_CODE_ID",
  ]) {
    assert.match(internalHeader, new RegExp(code, "u"));
    assert.match(iteratorSource, new RegExp(code, "u"));
  }
  for (const property of [
    "reduce",
    "toArray",
    "forEach",
    "some",
    "every",
    "find",
  ]) {
    assert.match(iteratorSource, new RegExp(`"${property}"`, "u"));
  }
  // The eager methods drain the record they capture, so they add no heap
  // kind: the accumulator, the collected array, and the callback argument
  // list live in one root frame for the length of the loop.
  assert.match(iteratorSource, /oseo_roots_allocate\(context, &frame, 8u\)/u);
  // Argument validation closes the record before the captured `next` is
  // ever read, which is what keeps a failing callback away from the
  // receiver's `next` getter.
  const validation = iteratorSource.indexOf(
    "result = iterator_type_error(context, eager_callback_errors[kind]);",
  );
  const capture = iteratorSource.indexOf(
    "result = helper_get_iterator_direct(\n        context,\n" +
      "        frame.slots[0],\n        &frame.slots[2]\n    );",
  );
  assert.ok(validation > 0 && capture > validation);
});

test("populates the realm-owned Number intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const numberSource = sources.get("runtime_number.c") ?? "";

  for (const intrinsic of [
    "NUMBER_PROTOTYPE",
    "NUMBER",
    "NUMBER_IS_FINITE",
    "NUMBER_IS_INTEGER",
    "NUMBER_IS_NAN",
    "NUMBER_IS_SAFE_INTEGER",
    "NUMBER_PARSE_FLOAT",
    "NUMBER_PARSE_INT",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "EPSILON",
    "MAX_SAFE_INTEGER",
    "MAX_VALUE",
    "MIN_SAFE_INTEGER",
    "MIN_VALUE",
    "NaN",
    "NEGATIVE_INFINITY",
    "POSITIVE_INFINITY",
    "isFinite",
    "isInteger",
    "isNaN",
    "isSafeInteger",
    "parseFloat",
    "parseInt",
    "toString",
    "valueOf",
    "toFixed",
    "toExponential",
    "toPrecision",
    "toLocaleString",
  ]) {
    assert.match(numberSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(numberSource, /number_data/u);
});

test("populates the realm-owned Boolean intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const booleanSource = sources.get("runtime_boolean.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const intrinsic of [
    "BOOLEAN_PROTOTYPE",
    "BOOLEAN",
    "BOOLEAN_TO_STRING",
    "BOOLEAN_VALUE_OF",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of ["Boolean", "constructor", "toString", "valueOf"]) {
    assert.match(booleanSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(internalHeader, /OSEO_BOOLEAN_CONSTRUCTOR_CODE_ID/u);
  assert.match(internalHeader, /OSEO_BOOLEAN_TO_STRING_CODE_ID/u);
  assert.match(internalHeader, /OSEO_BOOLEAN_VALUE_OF_CODE_ID/u);
  assert.match(booleanSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(booleanSource, /primitive_data/u);
  assert.match(booleanSource, /OSEO_TAG_BOOLEAN/u);
  assert.match(bindingSource, /oseo_internal_install_boolean_global/u);
  assert.match(
    objectBuiltins,
    /intrinsic == OSEO_INTRINSIC_BOOLEAN_PROTOTYPE/u,
  );
});

test("populates the realm-owned Math namespace object", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const mathSource = sources.get("runtime_math.c") ?? "";

  assert.match(header, /OSEO_INTRINSIC_MATH/u);
  assert.match(bindingSource, /oseo_internal_install_math_global/u);
  // The enum member is public, so a direct `oseo_intrinsic` request
  // reaches the same materialization the global installation uses.
  assert.match(
    functionSource,
    /OSEO_INTRINSIC_MATH\)[\s\S]{0,40}oseo_internal_math_intrinsic/u,
  );
  for (const property of [
    "E",
    "LN10",
    "LN2",
    "LOG10E",
    "LOG2E",
    "PI",
    "SQRT1_2",
    "SQRT2",
    "abs",
    "acos",
    "acosh",
    "asin",
    "asinh",
    "atan",
    "atanh",
    "atan2",
    "cbrt",
    "ceil",
    "clz32",
    "cos",
    "cosh",
    "exp",
    "expm1",
    "f16round",
    "floor",
    "fround",
    "hypot",
    "imul",
    "log",
    "log1p",
    "log10",
    "log2",
    "max",
    "min",
    "pow",
    "random",
    "round",
    "sign",
    "sin",
    "sinh",
    "sqrt",
    "tan",
    "tanh",
    "trunc",
    "sumPrecise",
  ]) {
    assert.match(mathSource, new RegExp(`"${property}"`, "u"));
  }
  // The namespace is an ordinary object, so it never becomes a function
  // and its methods share the one dense code-ID range.
  assert.match(mathSource, /oseo_object_create\(context, frame\.slots\[0\]\)/u);
  assert.match(mathSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(mathSource, /OSEO_MATH_FUNCTION_CODE_ID_LAST - operation/u);
  assert.doesNotMatch(mathSource, /OSEO_FUNCTION_ORDINARY/u);
});

test("populates the realm-owned URI handling functions", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const uriSource = sources.get("runtime_uri.c") ?? "";

  for (const intrinsic of [
    "DECODE_URI",
    "DECODE_URI_COMPONENT",
    "ENCODE_URI",
    "ENCODE_URI_COMPONENT",
    "ESCAPE",
    "UNESCAPE",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  // The Annex B pair takes the two realm slots after Float16Array.
  assert.match(header, /OSEO_INTRINSIC_ESCAPE = 273/u);
  assert.match(header, /OSEO_INTRINSIC_UNESCAPE = 274/u);
  for (const property of [
    "decodeURI",
    "decodeURIComponent",
    "encodeURI",
    "encodeURIComponent",
    "escape",
    "unescape",
  ]) {
    assert.match(uriSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(internalHeader, /oseo_internal_install_uri_global/u);
  assert.match(bindingSource, /oseo_internal_install_uri_global/u);
  // The enum members are public, so a direct `oseo_intrinsic` request
  // reaches the same materialization the global installation uses.
  assert.match(
    functionSource,
    new RegExp(
      "OSEO_INTRINSIC_ENCODE_URI_COMPONENT\\)[\\s\\S]{0,60}" +
        "oseo_internal_uri_intrinsic",
      "u",
    ),
  );
  assert.match(
    functionSource,
    new RegExp(
      "intrinsic == OSEO_INTRINSIC_UNESCAPE\\)[\\s\\S]{0,60}" +
        "oseo_internal_uri_intrinsic",
      "u",
    ),
  );
  // Each function is an ordinary built-in that is not a constructor, and
  // the six share one dense code-ID range the dispatcher indexes.
  assert.match(uriSource, /OSEO_FUNCTION_INTERNAL/u);
  assert.doesNotMatch(uriSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(uriSource, /OSEO_URI_FUNCTION_CODE_ID_LAST - operation/u);
  assert.match(uriSource, /OSEO_ERROR_URI/u);
});

test("populates the realm-owned global numeric functions", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const numberSource = sources.get("runtime_number.c") ?? "";

  for (const intrinsic of ["IS_FINITE", "IS_NAN"]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const code of ["GLOBAL_IS_FINITE", "GLOBAL_IS_NAN"]) {
    assert.match(
      internalHeader,
      new RegExp(
        `#define OSEO_${code}_CODE_ID \\\\\\n` +
          String.raw`\s+\(OSEO_NUMBER_CODE_ID_RANGE_LAST - \d+u\)`,
        "u",
      ),
    );
  }
  assert.match(
    internalHeader,
    /oseo_internal_install_global_numeric_functions/u,
  );
  assert.match(
    bindingSource,
    /oseo_internal_install_global_numeric_functions/u,
  );
  // The enum members are public, so a direct `oseo_intrinsic` request
  // reaches the same materialization the global installation uses.
  assert.match(
    functionSource,
    new RegExp(
      "OSEO_INTRINSIC_IS_NAN\\)[\\s\\S]{0,80}" +
        "oseo_internal_global_numeric_intrinsic",
      "u",
    ),
  );
  // The global parseFloat and parseInt properties are the %parseFloat%
  // and %parseInt% objects the Number statics already bind, and the two
  // predicates convert their operand with ToNumber before they inspect
  // it, unlike the Number statics of the same names.
  const installation = numberSource.slice(
    numberSource.indexOf("oseo_internal_install_global_numeric_functions("),
  );
  assert.match(installation, /OSEO_INTRINSIC_NUMBER_PARSE_FLOAT/u);
  assert.match(installation, /OSEO_INTRINSIC_NUMBER_PARSE_INT/u);
  assert.match(
    installation,
    /"isFinite",\s*"isNaN",\s*"parseFloat",\s*"parseInt",/u,
  );
  assert.match(
    numberSource,
    /static OseoResult global_is_nan\([\s\S]{0,200}oseo_internal_to_number/u,
  );
  assert.match(
    numberSource,
    /static OseoResult global_is_finite\([\s\S]{0,200}oseo_internal_to_number/u,
  );
});

test("populates the realm-owned Reflect namespace object", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const reflectSource = sources.get("runtime_reflect.c") ?? "";

  assert.match(header, /OSEO_INTRINSIC_REFLECT/u);
  assert.match(internalHeader, /oseo_internal_install_reflect_global/u);
  assert.match(bindingSource, /oseo_internal_install_reflect_global/u);
  // The enum member is public, so a direct `oseo_intrinsic` request
  // reaches the same materialization the global installation uses.
  assert.match(
    functionSource,
    /OSEO_INTRINSIC_REFLECT\)[\s\S]{0,60}oseo_internal_reflect_intrinsic/u,
  );
  for (const property of [
    "apply",
    "construct",
    "defineProperty",
    "deleteProperty",
    "get",
    "getOwnPropertyDescriptor",
    "getPrototypeOf",
    "has",
    "isExtensible",
    "ownKeys",
    "preventExtensions",
    "set",
    "setPrototypeOf",
  ]) {
    assert.match(reflectSource, new RegExp(`"${property}"`, "u"));
  }
  // The namespace is an ordinary object, so it never becomes a function
  // and its thirteen methods share one dense code-ID range.
  assert.match(
    reflectSource,
    /oseo_object_create\(context, frame\.slots\[0\]\)/u,
  );
  assert.match(reflectSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(reflectSource, /OSEO_REFLECT_FUNCTION_CODE_ID_LAST - code_id/u);
  assert.match(reflectSource, /OSEO_FUNCTION_INTERNAL/u);
  assert.doesNotMatch(reflectSource, /OSEO_FUNCTION_ORDINARY/u);
});

test("populates Proxy and routes every essential internal method", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const proxySource = sources.get("runtime_proxy.c") ?? "";

  assert.match(header, /OSEO_INTRINSIC_PROXY/u);
  assert.match(internalHeader, /OSEO_HEAP_PROXY/u);
  assert.match(internalHeader, /OSEO_PROXY_CODE_ID_RANGE_INDEX/u);
  assert.match(bindingSource, /oseo_internal_install_proxy_global/u);
  assert.match(
    functionSource,
    /OSEO_INTRINSIC_PROXY\)[\s\S]{0,60}oseo_internal_proxy_intrinsic/u,
  );
  for (const trap of [
    "apply",
    "construct",
    "defineProperty",
    "deleteProperty",
    "get",
    "getOwnPropertyDescriptor",
    "getPrototypeOf",
    "has",
    "isExtensible",
    "ownKeys",
    "preventExtensions",
    "set",
    "setPrototypeOf",
  ]) {
    assert.match(proxySource, new RegExp(`"${trap}"`, "u"));
  }
  assert.match(proxySource, /oseo_internal_proxy_define_own_property/u);
  assert.match(proxySource, /oseo_internal_proxy_own_keys/u);
  assert.equal(proxySource.match(/oseo_call_enter\(context\)/gu)?.length, 11);
  assert.match(proxySource, /static OseoResult proxy_complete/u);
  assert.match(proxySource, /OSEO_PROXY_REVOKE_CODE_ID/u);
  assert.match(proxySource, /OSEO_FUNCTION_INTERNAL/u);
});

test("populates the realm-owned JSON algorithms", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const jsonSource = sources.get("runtime_json.c") ?? "";
  const symbolSource = sources.get("runtime_symbol.c") ?? "";

  for (const intrinsic of ["JSON", "JSON_PARSE"]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  assert.match(internalHeader, /OSEO_JSON_PARSE_CODE_ID/u);
  assert.match(internalHeader, /OSEO_JSON_STRINGIFY_CODE_ID/u);
  assert.match(jsonSource, /json_parse_value/u);
  assert.match(jsonSource, /json_internalize/u);
  assert.match(jsonSource, /json_serialize_property/u);
  assert.match(jsonSource, /json_serialize_array/u);
  assert.match(jsonSource, /json_serialize_object/u);
  assert.match(jsonSource, /json_quote_string/u);
  assert.match(jsonSource, /json_replacer_property_list/u);
  assert.match(jsonSource, /json_has_ancestor/u);
  assert.doesNotMatch(jsonSource, /JSON\.stringify is not admitted/u);
  assert.match(jsonSource, /oseo_to_string[\s\S]*json_parse_text/u);
  assert.match(jsonSource, /is_callable\(frame\.slots\[1\]\)/u);
  assert.match(jsonSource, /oseo_internal_is_array/u);
  assert.match(jsonSource, /oseo_internal_own_key_array/u);
  assert.match(jsonSource, /oseo_internal_proxy_get_own_property/u);
  assert.match(jsonSource, /oseo_call_function/u);
  assert.match(
    symbolSource,
    /OSEO_WELL_KNOWN_TO_STRING_TAG[\s\S]*frame\.slots\[2\][\s\S]*tag/u,
  );
});

test("populates the realm-owned TypedArray constructor cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const memory = sources.get("runtime_memory.c") ?? "";
  const properties = sources.get("runtime_property.c") ?? "";
  const typedArrays = sources.get("runtime_typed_array.c") ?? "";

  for (const intrinsic of [
    "TYPED_ARRAY_PROTOTYPE",
    "TYPED_ARRAY",
    "INT8_ARRAY",
    "UINT8_ARRAY",
    "UINT8_CLAMPED_ARRAY",
    "INT16_ARRAY",
    "UINT16_ARRAY",
    "INT32_ARRAY",
    "UINT32_ARRAY",
    "FLOAT32_ARRAY",
    "FLOAT64_ARRAY",
    "BIGINT64_ARRAY",
    "BIGUINT64_ARRAY",
    "FLOAT16_ARRAY",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  // Float16Array was admitted after the other eleven, so its pair takes
  // the next realm slots and leaves every older slot where it was. The
  // last-built constructor is the cluster's in-progress marker.
  assert.match(header, /OSEO_INTRINSIC_BIGUINT64_ARRAY = 237/u);
  assert.match(header, /OSEO_INTRINSIC_FLOAT16_ARRAY_PROTOTYPE = 271/u);
  assert.match(header, /OSEO_INTRINSIC_FLOAT16_ARRAY = 272/u);
  assert.match(
    typedArrays,
    new RegExp(
      String.raw`OseoValue \*marker =\s*&context->realm->` +
        String.raw`intrinsics\[OSEO_INTRINSIC_FLOAT16_ARRAY\];`,
      "u",
    ),
  );
  // Both element directions reuse DataView's exact binary16 conversion.
  assert.match(
    typedArrays,
    new RegExp(
      String.raw`case OSEO_TYPED_ARRAY_FLOAT16: \{\s*` +
        String.raw`uint16_t stored = oseo_internal_float16_bits\(number\);`,
      "u",
    ),
  );
  assert.match(
    typedArrays,
    new RegExp(
      String.raw`case OSEO_TYPED_ARRAY_FLOAT16: \{\s*uint16_t stored;\s*` +
        String.raw`memcpy\(&stored, source, sizeof\(stored\)\);\s*` +
        String.raw`return oseo_internal_float16_number\(stored\);`,
      "u",
    ),
  );
  assert.match(typedArrays, /typed_array_from_buffer/u);
  assert.match(typedArrays, /typed_array_from_iterable/u);
  assert.match(typedArrays, /typed_array_from_typed_array/u);
  assert.match(typedArrays, /typed_array_from_length/u);
  assert.match(memory, /OSEO_HEAP_TYPED_ARRAY/u);
  assert.match(memory, /viewed_buffer/u);
  assert.match(properties, /oseo_internal_typed_array_own_property/u);
  assert.match(properties, /oseo_internal_typed_array_numeric_key/u);
  assert.match(properties, /oseo_internal_typed_array_set_index/u);
});

test("installs the core TypedArray prototype surface", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const arrays = sources.get("runtime_array.c") ?? "";
  const descriptors = sources.get("runtime_descriptor.c") ?? "";
  const iterators = sources.get("runtime_iterator.c") ?? "";
  const typedArrays = sources.get("runtime_typed_array.c") ?? "";

  // toString shares the Array method's realm-slot identity, so replacing
  // Array.prototype.toString before the cluster materializes cannot
  // change what %TypedArray.prototype%.toString is.
  assert.match(header, /OSEO_INTRINSIC_ARRAY_TO_STRING = 238/u);
  assert.match(
    arrays,
    /OSEO_ARRAY_TO_STRING_CODE_ID[\s\S]*OSEO_INTRINSIC_ARRAY_TO_STRING\] =/u,
  );
  assert.match(
    typedArrays,
    new RegExp(
      String.raw`static OseoResult typed_array_install_core\([\s\S]*` +
        '"byteOffset"[\\s\\S]*"subarray"[\\s\\S]*' +
        "OSEO_WELL_KNOWN_ITERATOR[\\s\\S]*OSEO_INTRINSIC_ARRAY_TO_STRING" +
        "[\\s\\S]*OSEO_WELL_KNOWN_TO_STRING_TAG[\\s\\S]*" +
        "OSEO_WELL_KNOWN_SPECIES",
      "u",
    ),
  );
  // The failure path of the cluster clears only its own slots.
  assert.match(typedArrays, /index <= OSEO_INTRINSIC_BIGUINT64_ARRAY;/u);
  assert.match(
    typedArrays,
    new RegExp(
      String.raw`intrinsics\[OSEO_INTRINSIC_FLOAT16_ARRAY_PROTOTYPE\] =\s*` +
        String.raw`oseo_undefined\(\);\s*context->realm->` +
        String.raw`intrinsics\[OSEO_INTRINSIC_FLOAT16_ARRAY\] =\s*` +
        String.raw`oseo_undefined\(\);`,
      "u",
    ),
  );
  assert.match(descriptors, /oseo_internal_typed_array_define_index\(/u);
  assert.match(iterators, /oseo_internal_typed_array_iteration_length\(/u);
  assert.doesNotMatch(typedArrays, /typed_array_deferred_accessor/u);
});

test("populates TypedArray mutation methods with bit-level moves", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const typedArrays = sources.get("runtime_typed_array.c") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = typedArrays.indexOf(opening);
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = typedArrays.indexOf("\nstatic ", begin + opening.length);
    return typedArrays.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of [
    "copyWithin",
    "fill",
    "reverse",
    "slice",
    "toReversed",
    "with",
  ]) {
    assert.match(typedArrays, new RegExp(`"${method}"`, "u"));
  }
  for (const code of [
    "COPY_WITHIN",
    "FILL",
    "REVERSE",
    "SLICE",
    "TO_REVERSED",
    "WITH",
  ]) {
    assert.match(
      internalHeader,
      new RegExp(`OSEO_TYPED_ARRAY_${code}_CODE_ID`, "u"),
    );
  }
  // The deferred diagnostic these six names shared is retired.
  assert.doesNotMatch(typedArrays, /mutation methods are not admitted yet/u);

  // fill always revalidates; copyWithin only for a positive count.
  for (const name of ["typed_array_copy_within", "typed_array_fill"]) {
    const method = definition(name);
    assert.match(method, /typed_array_integer_or_infinity/u);
    assert.match(method, /typed_array_out_of_bounds\(view\)/u);
  }
  // Same-kind copies move bytes; only a species result converts elements.
  assert.match(definition("typed_array_reverse"), /memcpy/u);
  assert.match(definition("typed_array_to_reversed"), /memcpy/u);
  assert.match(definition("typed_array_slice"), /typed_array_species_create/u);
  assert.match(
    definition("typed_array_slice"),
    /element_kind == target->element_kind/u,
  );
  // with and toReversed allocate their own kind without a species lookup.
  for (const name of ["typed_array_to_reversed", "typed_array_with"]) {
    const method = definition(name);
    assert.match(method, /typed_array_create_same_type/u);
    assert.doesNotMatch(method, /typed_array_species_create/u);
  }
  /*
   * with resolves a negative index against the length snapshotted before
   * the conversions and then answers IsValidIntegerIndex against the view
   * they left behind. V8, and so both reference hosts, use the later
   * length for both, which keeps that combination out of the generated
   * host comparison, so this assertion is where the source-level choice
   * is pinned alongside the two reviewed negative-index-resize paths.
   */
  const withMethod = definition("typed_array_with");
  assert.match(
    withMethod,
    /actual = relative >= 0\.0 \? relative : \(double\)length \+ relative;/u,
  );
  assert.match(withMethod, /size_t current = typed_array_length\(view\);/u);
  assert.match(withMethod, /actual >= \(double\)current/u);
  assert.match(withMethod, /OSEO_ERROR_RANGE/u);
});

test("populates TypedArray sorting with stable numeric snapshots", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const typedArrays = sources.get("runtime_typed_array.c") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = typedArrays.indexOf(opening);
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = typedArrays.indexOf("\nstatic ", begin + opening.length);
    return typedArrays.slice(begin, next < 0 ? undefined : next);
  };

  for (const method of ["sort", "toSorted"]) {
    assert.match(typedArrays, new RegExp(`"${method}"`, "u"));
  }
  for (const code of ["SORT", "TO_SORTED"]) {
    assert.match(
      internalHeader,
      new RegExp(`OSEO_TYPED_ARRAY_${code}_CODE_ID`, "u"),
    );
  }
  assert.doesNotMatch(
    typedArrays,
    /TypedArray sorting methods are not admitted yet/u,
  );

  const compare = definition("typed_array_compare_elements");
  assert.match(compare, /oseo_call_function/u);
  assert.match(compare, /oseo_internal_to_number/u);
  assert.match(compare, /oseo_internal_bigint_compare/u);
  assert.match(compare, /isnan/u);
  assert.match(compare, /signbit/u);

  const merge = definition("typed_array_merge_sort");
  assert.match(merge, /typed_array_compare_elements/u);
  assert.match(merge, /if \(order > 0\.0\)/u);
  assert.match(merge, /target\[output\] = source\[left\]/u);

  const sorting = definition("typed_array_sorting");
  assert.ok(
    sorting.indexOf("!is_callable(comparator)") <
      sorting.indexOf("typed_array_validate(context, slots[0])"),
    "comparator validation must precede receiver validation",
  );
  assert.match(sorting, /typed_array_create_same_type/u);
  assert.doesNotMatch(sorting, /typed_array_species_create/u);
  assert.ok(
    sorting.indexOf("typed_array_iteration_element") <
      sorting.indexOf("typed_array_merge_sort"),
    "sorting must compare a captured element snapshot",
  );
  assert.match(sorting, /oseo_internal_typed_array_set_index/u);
});

test("populates the TypedArray statics over one constructor path", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const typedArrays = sources.get("runtime_typed_array.c") ?? "";
  const definition = (name: string): string => {
    const opening = `static OseoResult ${name}(`;
    const begin = typedArrays.indexOf(opening);
    assert.ok(begin >= 0, `${name} needs one definition`);
    const next = typedArrays.indexOf("\nstatic ", begin + opening.length);
    return typedArrays.slice(begin, next < 0 ? undefined : next);
  };

  for (const code of ["FROM", "OF"]) {
    assert.match(
      internalHeader,
      new RegExp(`OSEO_TYPED_ARRAY_${code}_CODE_ID`, "u"),
    );
  }
  // The statics complete the shared component, so no TypedArray lookup,
  // deletion, or own-key walk stops at a deferred boundary any more.
  assert.doesNotMatch(internalHeader, /typed_array_deferred/u);
  for (const [name, source] of sources) {
    assert.doesNotMatch(source, /typed_array_deferred/u, name);
    assert.doesNotMatch(source, /TypedArray static APIs/u, name);
    assert.doesNotMatch(source, /own-key reflection is not admitted/u, name);
  }
  const install = definition("typed_array_install_core");
  assert.match(install, /"of", "from"/u);
  assert.match(install, /static_lengths\[\] = \{0u, 1u\}/u);

  // Species creation and the statics share TypedArrayCreateFromConstructor.
  const create = definition("typed_array_create_from_constructor");
  assert.match(create, /typed_array_construct_with/u);
  assert.match(create, /typed_array_validate/u);
  assert.match(create, /is_number\(arguments\[0\]\)/u);
  assert.match(
    definition("typed_array_species_create"),
    /typed_array_create_from_constructor/u,
  );

  const from = definition("typed_array_static_from");
  const order = [
    "function_is_constructible(receiver)",
    "!is_callable(mapper)",
    "OSEO_WELL_KNOWN_ITERATOR",
    "typed_array_iterator_to_list",
    "oseo_internal_to_object",
    "typed_array_length_of_array_like",
    "typed_array_create_from_constructor",
    "oseo_call_function",
    "typed_array_store",
  ].map((step) => {
    const index = from.indexOf(step);
    assert.ok(index >= 0, `from needs ${step}`);
    return index;
  });
  assert.deepEqual(
    order,
    order.toSorted((left, right) => left - right),
    "from must validate, collect, construct, map, and store in order",
  );
  assert.doesNotMatch(from, /typed_array_species_create/u);

  const of = definition("typed_array_static_of");
  assert.ok(
    of.indexOf("function_is_constructible(receiver)") <
      of.indexOf("typed_array_create_from_constructor"),
  );
  assert.ok(
    of.indexOf("typed_array_create_from_constructor") <
      of.indexOf("typed_array_store"),
  );
});

test("populates the realm-owned ArrayBuffer intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const bufferSource = sources.get("runtime_array_buffer.c") ?? "";

  for (const intrinsic of [
    "ARRAY_BUFFER_PROTOTYPE",
    "ARRAY_BUFFER",
    "ARRAY_BUFFER_IS_VIEW",
    "ARRAY_BUFFER_BYTE_LENGTH",
    "ARRAY_BUFFER_DETACHED",
    "ARRAY_BUFFER_MAX_BYTE_LENGTH",
    "ARRAY_BUFFER_RESIZABLE",
    "ARRAY_BUFFER_RESIZE",
    "ARRAY_BUFFER_SLICE",
    "ARRAY_BUFFER_TRANSFER",
    "ARRAY_BUFFER_TRANSFER_TO_FIXED_LENGTH",
    "ARRAY_BUFFER_SPECIES",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "ArrayBuffer",
    "byteLength",
    "constructor",
    "detached",
    "isView",
    "maxByteLength",
    "prototype",
    "resizable",
    "resize",
    "slice",
    "transfer",
    "transferToFixedLength",
  ]) {
    assert.match(bufferSource, new RegExp(`"${property}"`, "u"));
  }
  // The constructor is an ordinary constructible function reached through
  // the realm's own global property, the four state queries are
  // getter-only accessors, and the species accessor is a getter-only
  // symbol-keyed property on the constructor.
  assert.match(bufferSource, /OSEO_ARRAY_BUFFER_CONSTRUCTOR_CODE_ID/u);
  assert.match(bufferSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(bufferSource, /OSEO_FUNCTION_NAME_PREFIX_GET/u);
  assert.match(bufferSource, /OSEO_WELL_KNOWN_SPECIES/u);
  assert.match(bufferSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(bufferSource, /oseo_object_define_accessor/u);
  assert.match(internalHeader, /oseo_internal_install_array_buffer_global/u);
  assert.match(bindingSource, /oseo_internal_install_array_buffer_global/u);
});

test("owns each ArrayBuffer data block through exactly one buffer", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bufferSource = sources.get("runtime_array_buffer.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";

  // The Data Block is a separate host allocation, so the heap kind, the
  // collector's destruction path, and the detaching release all have to
  // name the same single owner.
  assert.match(internalHeader, /OSEO_HEAP_ARRAY_BUFFER = 18/u);
  assert.match(internalHeader, /uint8_t \*data;/u);
  assert.match(
    memorySource,
    new RegExp(
      String.raw`destroy_heap_object[\s\S]*OSEO_HEAP_ARRAY_BUFFER[\s\S]*` +
        String.raw`oseo_internal_array_buffer_release`,
      "u",
    ),
  );
  // Releasing leaves the record detached, so the collector cannot free a
  // block a transfer already gave up.
  assert.match(
    bufferSource,
    new RegExp(
      String.raw`oseo_internal_array_buffer_release\([\s\S]*?` +
        String.raw`buffer->data = NULL;[\s\S]*?buffer->detached = true;`,
      "u",
    ),
  );
  // Every copy allocates its own block instead of sharing the source's.
  assert.match(bufferSource, /memcpy\(to->data, from->data/u);
  assert.doesNotMatch(bufferSource, /->data = [a-z_]*->data/u);
  assert.doesNotMatch(bufferSource, /realloc/u);
});

test("populates the realm-owned Set intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const setSource = sources.get("runtime_set.c") ?? "";

  for (const intrinsic of [
    "SET_PROTOTYPE",
    "SET",
    "SET_ADD",
    "SET_CLEAR",
    "SET_DELETE",
    "SET_ENTRIES",
    "SET_FOR_EACH",
    "SET_HAS",
    "SET_SIZE",
    "SET_VALUES",
    "SET_ITERATOR_PROTOTYPE",
    "SET_ITERATOR_NEXT",
    "SET_SPECIES",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "Set",
    "add",
    "clear",
    "constructor",
    "delete",
    "entries",
    "forEach",
    "has",
    "keys",
    "next",
    "size",
    "values",
  ]) {
    assert.match(setSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(setSource, /OSEO_SET_CONSTRUCTOR_CODE_ID/u);
  assert.match(setSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(setSource, /OSEO_WELL_KNOWN_ITERATOR/u);
  assert.match(setSource, /OSEO_WELL_KNOWN_SPECIES/u);
  assert.match(setSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(setSource, /oseo_object_define_accessor/u);
  assert.match(internalHeader, /oseo_internal_install_set_global/u);
  assert.match(bindingSource, /oseo_internal_install_set_global/u);
});

test("traces ordered Set elements and live iterator state", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const setSource = sources.get("runtime_set.c") ?? "";

  assert.match(internalHeader, /OSEO_HEAP_SET = 27/u);
  assert.match(internalHeader, /OSEO_HEAP_SET_ITERATOR = 28/u);
  assert.match(internalHeader, /OseoSetElement \*elements;/u);
  assert.match(memorySource, /set->elements\[index\]\.value/u);
  assert.match(memorySource, /OseoSetIterator \*\)object\)->set/u);
  assert.match(memorySource, /free\(\(\(OseoSet \*\)object\)->elements\)/u);
  assert.match(setSource, /oseo_internal_same_value_zero/u);
  assert.match(setSource, /set->elements\[index\]\.present = false/u);
  assert.match(setSource, /iterator->index \+= 1u/u);
});

test("installs the Set composition methods over GetSetRecord", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const setSource = sources.get("runtime_set.c") ?? "";

  for (const [name, code] of [
    ["union", "UNION"],
    ["intersection", "INTERSECTION"],
    ["difference", "DIFFERENCE"],
    ["symmetricDifference", "SYMMETRIC_DIFFERENCE"],
    ["isSubsetOf", "IS_SUBSET_OF"],
    ["isSupersetOf", "IS_SUPERSET_OF"],
    ["isDisjointFrom", "IS_DISJOINT_FROM"],
  ] as const) {
    assert.match(setSource, new RegExp(`"${name}"`, "u"));
    assert.match(
      internalHeader,
      new RegExp(`#define OSEO_SET_${code}_CODE_ID`, "u"),
    );
    assert.match(setSource, new RegExp(`OSEO_SET_${code}_CODE_ID`, "u"));
  }
  assert.doesNotMatch(internalHeader, /OSEO_INTRINSIC_SET_UNION/u);
  for (const property of ["size", "has", "keys", "next"]) {
    assert.match(setSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(setSource, /OSEO_ERROR_RANGE/u);
  assert.match(setSource, /OSEO_INTRINSIC_SET_PROTOTYPE/u);
  assert.match(setSource, /oseo_iterator_close\(/u);
});

test("populates the realm-owned weak collection intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const weakSource = sources.get("runtime_weak_collection.c") ?? "";

  for (const intrinsic of [
    "WEAK_MAP_PROTOTYPE",
    "WEAK_MAP",
    "WEAK_MAP_DELETE",
    "WEAK_MAP_GET",
    "WEAK_MAP_HAS",
    "WEAK_MAP_SET",
    "WEAK_SET_PROTOTYPE",
    "WEAK_SET",
    "WEAK_SET_ADD",
    "WEAK_SET_DELETE",
    "WEAK_SET_HAS",
    "WEAK_REF_PROTOTYPE",
    "WEAK_REF",
    "WEAK_REF_DEREF",
    "FINALIZATION_REGISTRY_PROTOTYPE",
    "FINALIZATION_REGISTRY",
    "FINALIZATION_REGISTRY_REGISTER",
    "FINALIZATION_REGISTRY_UNREGISTER",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic} = `, "u"));
  }
  // The cluster owns the last realm slots, so it pins the table's size.
  assert.match(
    header,
    /OSEO_INTRINSIC_FINALIZATION_REGISTRY_UNREGISTER = 260/u,
  );
  assert.match(header, /OSEO_INTRINSIC_COUNT = 293/u);
  for (const property of [
    "WeakMap",
    "WeakSet",
    "WeakRef",
    "FinalizationRegistry",
    "add",
    "constructor",
    "delete",
    "deref",
    "get",
    "has",
    "register",
    "set",
    "unregister",
  ]) {
    assert.match(weakSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(weakSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(weakSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  // CanBeHeldWeakly takes every object and every symbol the Symbol registry
  // did not return, which is what excludes a registered symbol.
  assert.match(weakSource, /if \(is_object\(value\)\) return true;/u);
  assert.match(
    weakSource,
    /is_symbol\(value\) &&\s*symbol_object\(value\)->registry_entry == NULL/u,
  );
  assert.match(
    internalHeader,
    /oseo_internal_install_weak_collection_globals/u,
  );
  assert.match(bindingSource, /oseo_internal_install_weak_collection_globals/u);
});

test("wraps collector weak records and owns job-scoped kept objects", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const weakSource = sources.get("runtime_weak_collection.c") ?? "";
  const eventLoopSource = sources.get("runtime_event_loop.c") ?? "";

  assert.match(internalHeader, /OSEO_HEAP_WEAK_MAP = 36/u);
  assert.match(internalHeader, /OSEO_HEAP_WEAK_SET = 37/u);
  assert.match(internalHeader, /OSEO_HEAP_WEAK_REF = 38/u);
  assert.match(internalHeader, /OSEO_HEAP_FINALIZATION_REGISTRY_OBJECT = 39/u);
  assert.match(internalHeader, /OseoValue \*index;/u);
  assert.match(internalHeader, /OseoValue unregister_token;/u);
  assert.match(header, /void \*kept_objects;/u);
  assert.match(memorySource, /OseoWeakCollection \*\)object\)->table/u);
  assert.match(memorySource, /OseoWeakRef \*\)object\)->reference/u);
  assert.match(memorySource, /index < context->kept_object_capacity;/u);
  assert.match(memorySource, /\*slot = OSEO_EPHEMERON_INDEX_TOMBSTONE;/u);
  assert.match(
    memorySource,
    /free\(\(\(OseoEphemeronTable \*\)object\)->index\)/u,
  );
  assert.match(weakSource, /oseo_internal_ephemeron_delete/u);
  assert.match(weakSource, /oseo_internal_keep_during_job/u);
  assert.match(weakSource, /oseo_internal_finalization_take_cleanup/u);
  assert.doesNotMatch(memorySource, /oseo_call_function/u);
  assert.match(eventLoopSource, /oseo_internal_clear_kept_objects/u);
  assert.match(eventLoopSource, /oseo_internal_finalization_cleanup_job/u);
});

test("populates the realm-owned Promise intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const promiseSource = sources.get("runtime_promise.c") ?? "";

  for (const intrinsic of [
    "PROMISE_PROTOTYPE",
    "PROMISE",
    "PROMISE_ALL",
    "PROMISE_ALL_SETTLED",
    "PROMISE_ANY",
    "PROMISE_RACE",
    "PROMISE_REJECT",
    "PROMISE_RESOLVE",
    "PROMISE_TRY",
    "PROMISE_WITH_RESOLVERS",
    "PROMISE_SPECIES",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "all",
    "allSettled",
    "any",
    "race",
    "reject",
    "resolve",
    "try",
    "withResolvers",
    "constructor",
    "then",
    "catch",
    "finally",
    "promise",
    "Promise",
  ]) {
    assert.match(promiseSource, new RegExp(`"${property}"`, "u"));
  }
  // The constructor is an ordinary constructible function reached through
  // the realm's own global property, and the species accessor is a
  // getter-only symbol-keyed property on it.
  assert.match(promiseSource, /OSEO_PROMISE_CONSTRUCTOR_CODE_ID/u);
  assert.match(internalHeader, /OSEO_PROMISE_ALL_SETTLED_CODE_ID/u);
  assert.match(internalHeader, /OSEO_PROMISE_ANY_CODE_ID/u);
  assert.doesNotMatch(internalHeader, /OSEO_PROMISE_DEFERRED_STATIC_CODE_ID/u);
  assert.match(promiseSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(promiseSource, /OSEO_WELL_KNOWN_SPECIES/u);
  assert.match(promiseSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(promiseSource, /oseo_object_define_accessor/u);
  assert.match(internalHeader, /oseo_internal_install_promise_global/u);
  assert.match(bindingSource, /oseo_internal_install_promise_global/u);
  // The retired M4 fast paths no longer exist as generated-code entry
  // points, so no program can bypass the materialized properties.
  assert.doesNotMatch(header, /oseo_promise_construct/u);
  assert.doesNotMatch(header, /oseo_promise_race/u);
  assert.doesNotMatch(header, /oseo_promise_reject\(/u);
});

test("populates the realm-owned String intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const stringSource = sources.get("runtime_string.c") ?? "";
  const matchSource = sources.get("runtime_string_match.c") ?? "";
  const regexpSource = sources.get("runtime_regexp.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const intrinsic of [
    "STRING_PROTOTYPE",
    "STRING",
    "STRING_FROM_CHAR_CODE",
    "STRING_FROM_CODE_POINT",
    "STRING_RAW",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "at",
    "charAt",
    "charCodeAt",
    "codePointAt",
    "concat",
    "constructor",
    "endsWith",
    "fromCharCode",
    "fromCodePoint",
    "includes",
    "isWellFormed",
    "indexOf",
    "lastIndexOf",
    "length",
    "localeCompare",
    "match",
    "matchAll",
    "normalize",
    "padEnd",
    "padStart",
    "raw",
    "repeat",
    "replace",
    "replaceAll",
    "search",
    "slice",
    "split",
    "startsWith",
    "String",
    "substring",
    "toLocaleLowerCase",
    "toLocaleUpperCase",
    "toLowerCase",
    "toString",
    "toUpperCase",
    "toWellFormed",
    "trim",
    "trimEnd",
    "trimStart",
    "valueOf",
    // Annex B B.2.2.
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
    "trimLeft",
    "trimRight",
  ]) {
    assert.match(stringSource, new RegExp(`"${property}"`, "u"));
  }
  // trimLeft and trimRight name the trimStart and trimEnd functions
  // rather than two functions of their own, and the HTML methods share
  // one dense code-ID run.
  assert.match(internalHeader, /OSEO_STRING_SUBSTR_CODE_ID/u);
  assert.match(
    internalHeader,
    /OSEO_STRING_HTML_METHOD_COUNT \(\(size_t\)13u\)/u,
  );
  assert.match(stringSource, /"trimLeft",\s*frame\.slots\[3\]/u);
  assert.match(stringSource, /"trimRight",\s*frame\.slots\[4\]/u);
  assert.match(stringSource, /static OseoResult normalize_order\(/u);
  assert.match(stringSource, /size_t counts\[256\] = \{0u\}/u);
  assert.doesNotMatch(stringSource, /normalize_append_ordered/u);
  // The constructor is an ordinary constructible function reached through
  // the realm's own global property.
  assert.match(stringSource, /OSEO_STRING_CONSTRUCTOR_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_AT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_CHAR_AT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_CHAR_CODE_AT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_CODE_POINT_AT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_TO_STRING_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_VALUE_OF_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_CONCAT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_INDEX_OF_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_LAST_INDEX_OF_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_INCLUDES_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_STARTS_WITH_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_ENDS_WITH_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_SLICE_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_SUBSTRING_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_MATCH_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_MATCH_ALL_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_SEARCH_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_SPLIT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_REPLACE_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_REPLACE_ALL_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_LOCALE_COMPARE_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_LOWERCASE_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_UPPERCASE_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_TRIM_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_TRIM_START_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_TRIM_END_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_NORMALIZE_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_REPEAT_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_PAD_START_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_PAD_END_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_IS_WELL_FORMED_CODE_ID/u);
  assert.match(stringSource, /OSEO_STRING_TO_WELL_FORMED_CODE_ID/u);
  assert.match(header, /OSEO_INTRINSIC_REGEXP_STRING_ITERATOR_PROTOTYPE/u);
  assert.match(header, /OSEO_INTRINSIC_REGEXP_STRING_ITERATOR_NEXT/u);
  assert.match(internalHeader, /bool regexp_string_iterator;/u);
  assert.match(internalHeader, /OseoValue regexp_iterator_subject;/u);
  assert.match(internalHeader, /OseoValue regexp_iterator_regexp;/u);
  assert.match(
    memorySource,
    /mark_value\(ordinary->regexp_iterator_subject, worklist\)/u,
  );
  assert.match(
    memorySource,
    /mark_value\(ordinary->regexp_iterator_regexp, worklist\)/u,
  );
  assert.match(stringSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(internalHeader, /oseo_internal_install_string_global/u);
  assert.match(bindingSource, /oseo_internal_install_string_global/u);
  // %String.prototype% and every String exotic object take their own
  // properties from one owner rather than from a second definition
  // beside ToObject.
  assert.match(stringSource, /oseo_internal_string_wrapper_properties/u);
  assert.match(objectBuiltins, /oseo_internal_string_wrapper_properties/u);
  assert.doesNotMatch(objectBuiltins, /define_string_wrapper_properties/u);
  // Object.prototype.toString reads the [[StringData]] brand instead of
  // reporting a plain object.
  assert.match(
    objectBuiltins,
    /object_builtin_tag[\s\S]*primitive_data[\s\S]*return "String"/u,
  );
  // replace and replaceAll dispatch through Symbol.replace, share the
  // GetSubstitution body, and reach the functional replacer through the
  // ordinary call path rather than a generated-code entry point.
  assert.match(matchSource, /OSEO_WELL_KNOWN_REPLACE/u);
  assert.match(matchSource, /string_require_global_flags/u);
  assert.match(
    matchSource,
    /string_replace\([\s\S]*string_protocol_method[\s\S]*match_subject/u,
  );
  assert.match(
    matchSource,
    new RegExp(
      String.raw`string_replace\([\s\S]*oseo_call_function` +
        String.raw`[\s\S]*oseo_internal_get_substitution`,
      "u",
    ),
  );
  assert.doesNotMatch(header, /oseo_string_replace/u);
  // The unadmitted-method placeholder no longer covers either name.
  assert.doesNotMatch(stringSource, /unadmitted_names\[\] = \{[^}]*"replace"/u);
  // %RegExp.prototype% carries the real [Symbol.replace] method, so a
  // RegExp operand reaches it through GetMethod instead of falling through
  // to the String search this node admits.
  assert.match(
    regexpSource,
    /symbol_methods\[\] = \{[^}]*"\[Symbol\.replace\]"/u,
  );
  assert.match(regexpSource, /OSEO_REGEXP_REPLACE_CODE_ID/u);
  assert.match(internalHeader, /OSEO_REGEXP_REPLACE_CODE_ID/u);
});

test("routes the RegExp symbol methods and String dispatch", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const privateStringHeader = sources.get("runtime_private_string.h") ?? "";
  const matchSource = sources.get("runtime_string_match.c") ?? "";
  const regexpSource = sources.get("runtime_regexp.c") ?? "";
  const symbolSource = sources.get("runtime_regexp_symbol.c") ?? "";
  const stringSource = sources.get("runtime_string.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";

  // The five symbol methods and the escape static share one contiguous
  // block of the RegExp range, which one range test hands to the
  // symbol-method component.
  for (const code of [
    "OSEO_REGEXP_MATCH_CODE_ID",
    "OSEO_REGEXP_MATCH_ALL_CODE_ID",
    "OSEO_REGEXP_REPLACE_CODE_ID",
    "OSEO_REGEXP_SEARCH_CODE_ID",
    "OSEO_REGEXP_SPLIT_CODE_ID",
    "OSEO_REGEXP_ESCAPE_CODE_ID",
  ]) {
    assert.match(internalHeader, new RegExp(`#define ${code} `, "u"));
    assert.match(symbolSource, new RegExp(code, "u"));
  }
  assert.doesNotMatch(internalHeader, /_DEFERRED_CODE_ID/u);
  assert.match(
    regexpSource,
    new RegExp(
      String.raw`OSEO_REGEXP_ESCAPE_CODE_ID &&[\s\S]*?` +
        "oseo_internal_regexp_symbol_dispatch",
      "u",
    ),
  );
  // Every method executes through RegExpExec rather than through the
  // built-in matcher directly, so an overridden `exec` is observed.
  assert.match(symbolSource, /oseo_internal_regexp_exec/u);
  assert.match(symbolSource, /symbol_species_constructor/u);
  assert.match(symbolSource, /oseo_constructor_result/u);
  // String.prototype match, matchAll, and search reach the symbol methods
  // through RegExpCreate and Invoke instead of a String-only fallback.
  assert.match(
    matchSource,
    new RegExp(
      String.raw`string_regexp_dispatch\([\s\S]*` +
        String.raw`oseo_internal_regexp_create[\s\S]*oseo_call_function`,
      "u",
    ),
  );
  assert.doesNotMatch(matchSource, /fallback_regexp_/u);
  assert.doesNotMatch(matchSource, /is not admitted yet/u);
  // The RegExp String iterator holds the iterating RegExp and its frozen
  // global and unicode decisions, and the collector traces both values.
  assert.match(internalHeader, /bool regexp_iterator_global;/u);
  assert.match(internalHeader, /bool regexp_iterator_unicode;/u);
  assert.match(
    matchSource,
    new RegExp(
      "oseo_internal_regexp_string_iterator_create" +
        String.raw`[\s\S]*regexp_iterator_regexp = `,
      "u",
    ),
  );
  assert.match(
    memorySource,
    /mark_value\(ordinary->regexp_iterator_regexp, worklist\)/u,
  );
  // One UTF-16 accumulator serves every component that assembles a
  // result in pieces.
  assert.match(stringSource, /OseoResult oseo_internal_string_builder_append/u);
  assert.match(privateStringHeader, /\} OseoStringBuilder;/u);
  assert.equal((symbolSource.match(/typedef struct \{/gu) ?? []).length, 0);
});

test("populates the realm-owned Map intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const mapSource = sources.get("runtime_map.c") ?? "";

  for (const intrinsic of [
    "MAP_ITERATOR_PROTOTYPE",
    "MAP_ITERATOR_NEXT",
    "MAP_PROTOTYPE",
    "MAP_GET",
    "MAP_SET",
    "MAP_HAS",
    "MAP_DELETE",
    "MAP_CLEAR",
    "MAP_FOR_EACH",
    "MAP_ENTRIES",
    "MAP_KEYS",
    "MAP_VALUES",
    "MAP_SIZE_GETTER",
    "MAP",
    "MAP_GROUP_BY",
    "MAP_SPECIES",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "get",
    "set",
    "has",
    "delete",
    "clear",
    "forEach",
    "entries",
    "keys",
    "values",
    "size",
    "groupBy",
    "constructor",
    "Map",
    "next",
  ]) {
    assert.match(mapSource, new RegExp(`"${property}"`, "u"));
  }
  // The constructor is an ordinary constructible function reached through
  // the realm's own global property, `entries` and `[Symbol.iterator]`
  // share one function object, and the species accessor is a getter-only
  // symbol-keyed property on the constructor.
  assert.match(mapSource, /OSEO_MAP_CONSTRUCTOR_CODE_ID/u);
  assert.match(mapSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(mapSource, /OSEO_INTRINSIC_MAP_ENTRIES\] = frame\.slots\[2\]/u);
  assert.match(mapSource, /OSEO_WELL_KNOWN_ITERATOR/u);
  assert.match(mapSource, /OSEO_WELL_KNOWN_SPECIES/u);
  assert.match(mapSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  assert.match(mapSource, /oseo_object_define_accessor/u);
  assert.match(internalHeader, /oseo_internal_install_map_global/u);
  assert.match(bindingSource, /oseo_internal_install_map_global/u);
});

test("keeps Map deletions as in-place tombstones for live iterators", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const mapSource = sources.get("runtime_map.c") ?? "";

  // A deleted or cleared record is marked dead in place instead of being
  // removed, which is what keeps %MapIteratorPrototype%.next's own plain
  // index valid across a concurrent delete.
  assert.match(internalHeader, /OSEO_HEAP_MAP = 19/u);
  assert.match(internalHeader, /OSEO_HEAP_MAP_ITERATOR = 20/u);
  assert.match(internalHeader, /bool live;/u);
  assert.doesNotMatch(mapSource, /oseo_internal_remove_property/u);
  assert.match(
    mapSource,
    new RegExp(
      String.raw`map_prototype_delete[\s\S]*?` +
        String.raw`entries\[index\]\.live = false`,
      "u",
    ),
  );
  assert.match(
    memorySource,
    new RegExp(
      String.raw`destroy_heap_object[\s\S]*OSEO_HEAP_MAP[\s\S]*` +
        String.raw`free\(\(\(OseoMap \*\)object\)->entries\)`,
      "u",
    ),
  );
});

test("populates the realm-owned BigInt intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const bigintSource = sources.get("runtime_bigint_object.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";

  for (const intrinsic of [
    "BIGINT_PROTOTYPE",
    "BIGINT",
    "BIGINT_AS_INT_N",
    "BIGINT_AS_UINT_N",
    "BIGINT_TO_STRING",
    "BIGINT_TO_LOCALE_STRING",
    "BIGINT_VALUE_OF",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "BigInt",
    "asIntN",
    "asUintN",
    "constructor",
    "toLocaleString",
    "toString",
    "valueOf",
  ]) {
    assert.match(bigintSource, new RegExp(`"${property}"`, "u"));
  }
  // The ordinary kind makes IsConstructor true. Its dispatch rejects every
  // construction before conversion, and its synthetic prototype property is
  // fixed to the specified %BigInt.prototype% identity.
  assert.match(bigintSource, /OSEO_FUNCTION_INTERNAL/u);
  assert.match(bigintSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(
    bigintSource,
    /function_object\(frame\.slots\[0\]\)->prototype_object/u,
  );
  assert.match(bigintSource, /constructor->prototype_writable = false/u);
  assert.match(bigintSource, /if \(constructing\)[\s\S]*OSEO_ERROR_TYPE/u);
  assert.match(bigintSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  // %BigInt.prototype% is an ordinary object: the wrapper-prototype
  // builder hands it to this cluster instead of branding it with a
  // primitive value the way it brands %Boolean.prototype%.
  assert.match(objectBuiltins, /intrinsic == OSEO_INTRINSIC_BIGINT_PROTOTYPE/u);
  assert.doesNotMatch(objectBuiltins, /oseo_bigint_literal/u);
  // The object model reads no limb; the representation stays behind the
  // private operations runtime_bigint.c exports.
  assert.doesNotMatch(bigintSource, /limbs/u);
  assert.match(internalHeader, /oseo_internal_bigint_as_width/u);
  assert.match(internalHeader, /oseo_internal_install_bigint_global/u);
  assert.match(bindingSource, /oseo_internal_install_bigint_global/u);
});

test("populates the realm-owned DataView intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const bufferSource = sources.get("runtime_array_buffer.c") ?? "";
  const viewSource = sources.get("runtime_data_view.c") ?? "";

  for (const intrinsic of [
    "DATA_VIEW_PROTOTYPE",
    "DATA_VIEW",
    "DATA_VIEW_BUFFER",
    "DATA_VIEW_BYTE_LENGTH",
    "DATA_VIEW_BYTE_OFFSET",
    "DATA_VIEW_GET_INT8",
    "DATA_VIEW_GET_BIG_UINT64",
    "DATA_VIEW_SET_INT8",
    "DATA_VIEW_SET_BIG_UINT64",
  ]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "DataView",
    "buffer",
    "byteLength",
    "byteOffset",
    "constructor",
    "getBigInt64",
    "getBigUint64",
    "getFloat16",
    "getFloat32",
    "getFloat64",
    "getInt8",
    "getInt16",
    "getInt32",
    "getUint8",
    "getUint16",
    "getUint32",
    "setBigInt64",
    "setBigUint64",
    "setFloat16",
    "setFloat32",
    "setFloat64",
    "setInt8",
    "setInt16",
    "setInt32",
    "setUint8",
    "setUint16",
    "setUint32",
  ]) {
    assert.match(viewSource, new RegExp(`"${property}"`, "u"));
  }
  assert.match(viewSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(
    viewSource,
    /OseoFunction \*constructor = function_object\(frame\.slots\[1\]\)/u,
  );
  assert.match(viewSource, /constructor->prototype_writable = false/u);
  assert.match(viewSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  // A view owns no Data Block: nothing in the component allocates, frees,
  // or resizes one, and the collector traces the buffer instead of
  // releasing anything of the view's own.
  assert.doesNotMatch(viewSource, /\bfree\s*\(/u);
  assert.doesNotMatch(viewSource, /oseo_internal_array_buffer_release/u);
  assert.match(
    memorySource,
    new RegExp(
      String.raw`OSEO_HEAP_DATA_VIEW\) \{` +
        String.raw`[\s\S]*?mark_value\(\(\(OseoDataView \*\)object\)->buffer`,
      "u",
    ),
  );
  // Detachment and out-of-bounds are rechecked at every access rather than
  // cached in the view, and the element bytes move through a local copy so
  // no access assumes an aligned block.
  assert.match(viewSource, /data_view_out_of_bounds/u);
  assert.match(viewSource, /memcpy\(raw, buffer->data \+ offset, /u);
  assert.match(viewSource, /memcpy\(buffer->data \+ offset, raw, /u);
  // The BigInt element types reach the representation only through the
  // owning component's exported raw-integer operations.
  assert.doesNotMatch(viewSource, /limbs/u);
  assert.match(internalHeader, /oseo_internal_bigint_to_raw_uint64/u);
  assert.match(internalHeader, /oseo_internal_bigint_from_uint64/u);
  assert.match(internalHeader, /oseo_internal_install_data_view_global/u);
  assert.match(bindingSource, /oseo_internal_install_data_view_global/u);
  // ArrayBuffer.isView now reports the one admitted view kind.
  assert.match(bufferSource, /is_data_view\(arguments\[0\]\)/u);
});

test("populates the realm-owned Date intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const objectSource = sources.get("runtime_object_builtin.c") ?? "";
  const primitiveSource = sources.get("runtime_primitive.c") ?? "";
  const dateSource = sources.get("runtime_date.c") ?? "";

  for (const intrinsic of ["DATE_PROTOTYPE", "DATE"]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic} =`, "u"));
  }
  for (const property of [
    "Date",
    "constructor",
    "now",
    "parse",
    "UTC",
    "getDate",
    "getDay",
    "getFullYear",
    "getHours",
    "getMilliseconds",
    "getMinutes",
    "getMonth",
    "getSeconds",
    "getTime",
    "getTimezoneOffset",
    "getUTCDate",
    "getUTCDay",
    "getUTCFullYear",
    "getUTCHours",
    "getUTCMilliseconds",
    "getUTCMinutes",
    "getUTCMonth",
    "getUTCSeconds",
    "setDate",
    "setFullYear",
    "setHours",
    "setMilliseconds",
    "setMinutes",
    "setMonth",
    "setSeconds",
    "setTime",
    "setUTCDate",
    "setUTCFullYear",
    "setUTCHours",
    "setUTCMilliseconds",
    "setUTCMinutes",
    "setUTCMonth",
    "setUTCSeconds",
    "toDateString",
    "toISOString",
    "toJSON",
    "toLocaleDateString",
    "toLocaleString",
    "toLocaleTimeString",
    "toString",
    "toTimeString",
    "toUTCString",
    "valueOf",
    "[Symbol.toPrimitive]",
    // Annex B B.2.3.
    "getYear",
    "setYear",
    "toGMTString",
  ]) {
    assert.ok(
      dateSource.includes(`"${property}"`),
      `${property} needs an own-property definition`,
    );
  }
  // toGMTString names the toUTCString function rather than one of its own.
  assert.match(internalHeader, /OSEO_DATE_METHOD_COUNT = 46/u);
  assert.match(dateSource, /"toGMTString",\s*frame\.slots\[4\]/u);
  assert.match(dateSource, /OSEO_FUNCTION_ORDINARY/u);
  assert.match(
    dateSource,
    /OseoFunction \*constructor = function_object\(frame\.slots\[1\]\)/u,
  );
  assert.match(dateSource, /constructor->prototype_writable = false/u);
  assert.match(dateSource, /OSEO_WELL_KNOWN_TO_PRIMITIVE/u);
  // A Date holds no heap reference of its own, so the collector traces it
  // through the ordinary object path and nothing in the component frees.
  assert.match(
    memorySource,
    new RegExp(String.raw`object->kind == OSEO_HEAP_DATE \|\|`, "u"),
  );
  assert.doesNotMatch(dateSource, /\bfree\s*\(/u);
  // The realm's local time zone is UTC, and every LocalTime and UTC call
  // routes through one adjustment, because the clock adapter supplies no
  // time zone.
  assert.match(
    dateSource,
    /static double date_local_time_zone_adjustment\(void\) \{\s*return 0\.0;/u,
  );
  // The current time is the clock component's real-time capability, read
  // in exactly one place. The component reads no host clock of its own,
  // never starts the scheduler's monotonic clock, and reaches no other
  // host facility.
  assert.equal(dateSource.match(/oseo_clock_real_time\(/gu)?.length, 1);
  assert.doesNotMatch(
    dateSource,
    /timespec_get|clock_gettime|\btime\(|oseo_internal_clock_|<time\.h>/u,
  );
  assert.doesNotMatch(dateSource, /localtime|mktime|gmtime|tzset/u);
  // Object.prototype.toString reports the Date builtinTag, the global
  // property is installed from the binding record, and @@toPrimitive
  // reaches OrdinaryToPrimitive without re-entering ToPrimitive.
  assert.match(objectSource, /if \(is_date\(receiver\)\) return "Date";/u);
  assert.match(internalHeader, /oseo_internal_install_date_global/u);
  assert.match(bindingSource, /oseo_internal_install_date_global/u);
  assert.match(primitiveSource, /oseo_internal_ordinary_to_primitive/u);
  assert.match(dateSource, /oseo_internal_ordinary_to_primitive/u);
});

test("populates the realm-owned RegExp intrinsic cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const objectSource = sources.get("runtime_object_builtin.c") ?? "";
  const regexpSource = sources.get("runtime_regexp.c") ?? "";

  for (const intrinsic of ["REGEXP_PROTOTYPE", "REGEXP", "REGEXP_SPECIES"]) {
    assert.match(header, new RegExp(`OSEO_INTRINSIC_${intrinsic}`, "u"));
  }
  for (const property of [
    "RegExp",
    "constructor",
    "dotAll",
    "exec",
    "flags",
    "global",
    "hasIndices",
    "ignoreCase",
    "lastIndex",
    "multiline",
    "source",
    "sticky",
    "test",
    "toString",
    "unicode",
    "unicodeSets",
  ]) {
    assert.match(regexpSource, new RegExp(`"${property}"`, "u"));
  }
  for (const symbol of ["MATCH", "MATCH_ALL", "SEARCH", "SPLIT"]) {
    assert.match(regexpSource, new RegExp(`OSEO_WELL_KNOWN_${symbol}`, "u"));
  }
  assert.match(regexpSource, /OSEO_WELL_KNOWN_SPECIES/u);
  assert.match(regexpSource, /regexp_prototype_from_target/u);
  assert.match(regexpSource, /regexp_allocate[\s\S]*regexp_initialize/u);
  assert.match(
    regexpSource,
    /\(OseoPropertyAttributes\)\{false, false, true, false\}/u,
  );
  assert.match(regexpSource, /OSEO_ERROR_SYNTAX/u);
  assert.match(regexpSource, /OSEO_HEAP_REGEXP_MATCHER/u);
  assert.match(internalHeader, /oseo_internal_is_regexp/u);
  assert.match(internalHeader, /oseo_internal_install_regexp_global/u);
  assert.match(bindingSource, /oseo_internal_install_regexp_global/u);
  assert.match(objectSource, /is_regexp\(receiver\)[\s\S]*"RegExp"/u);
  assert.match(
    memorySource,
    /OSEO_HEAP_REGEXP_MATCHER[\s\S]*mark_value\(matcher->source/u,
  );
  assert.match(
    memorySource,
    new RegExp(
      String.raw`OSEO_HEAP_REGEXP\)[\s\S]*mark_value\(` +
        String.raw`\(\(OseoRegExp \*\)object\)->matcher`,
      "u",
    ),
  );
});

test("routes generic string coercion through the realm-owned methods", () => {
  const primitiveSource = sources.get("runtime_primitive.c") ?? "";
  const objectBuiltins = sources.get("runtime_object_builtin.c") ?? "";
  // The first occurrence is the forward declaration the mutually
  // recursive conversion pair needs, so the body is the last one.
  const opening = "static OseoResult to_primitive_value(";
  const begin = primitiveSource.lastIndexOf(opening);
  assert.ok(begin >= 0, "to_primitive_value needs one definition");
  const next = primitiveSource.indexOf("\nOseoResult ", begin);
  const conversion = primitiveSource.slice(begin, next < 0 ? undefined : next);

  // OrdinaryToPrimitive reads each method with the ordinary property
  // lookup and calls whatever it finds, so a receiver whose nearest
  // toString is %Object.prototype.toString% reaches that function.
  assert.match(
    conversion,
    new RegExp(
      String.raw`OSEO_WELL_KNOWN_TO_PRIMITIVE[\s\S]*oseo_object_get` +
        String.raw`[\s\S]*oseo_call_function`,
      "u",
    ),
  );

  // No private text substitute may shadow the materialized methods: the
  // retired virtual tag helper, its intrinsic-kind selector, and the
  // function and promise diagnostic with its numeric shortcut are gone,
  // and the conversion no longer branches on the found method's identity.
  assert.doesNotMatch(primitiveSource, /default_object_tag_text/u);
  assert.doesNotMatch(primitiveSource, /DefaultConversionKind/u);
  assert.doesNotMatch(primitiveSource, /Function and promise text/u);
  assert.doesNotMatch(conversion, /OSEO_INTRINSIC_OBJECT_TO_STRING/u);

  // The tag itself stays one composition of builtinTag with a string
  // @@toStringTag inside Object.prototype.toString.
  assert.match(
    objectBuiltins,
    new RegExp(
      String.raw`object_prototype_to_string[\s\S]*` +
        String.raw`OSEO_WELL_KNOWN_TO_STRING_TAG[\s\S]*object_tag_text`,
      "u",
    ),
  );
});

test("populates the single-agent shared memory clusters", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const bindingSource = sources.get("runtime_binding.c") ?? "";
  const bufferSource = sources.get("runtime_array_buffer.c") ?? "";
  const atomicsSource = sources.get("runtime_atomics.c") ?? "";
  const eventLoopSource = sources.get("runtime_event_loop.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";

  assert.match(header, /OSEO_INTRINSIC_SHARED_ARRAY_BUFFER_PROTOTYPE = 239/u);
  assert.match(header, /OSEO_INTRINSIC_SHARED_ARRAY_BUFFER = 240/u);
  assert.match(header, /OSEO_INTRINSIC_SHARED_ARRAY_BUFFER_SPECIES = 241/u);
  assert.match(header, /OSEO_INTRINSIC_ATOMICS = 242/u);
  assert.match(header, /OSEO_INTRINSIC_COUNT = 293/u);
  // ValidateIntegerTypedArray rejects every floating element type,
  // including Float16, before any index conversion.
  assert.match(
    atomicsSource,
    new RegExp(
      String.raw`kind != OSEO_TYPED_ARRAY_UINT8_CLAMPED &&\s*` +
        String.raw`kind != OSEO_TYPED_ARRAY_FLOAT16 &&\s*` +
        String.raw`kind != OSEO_TYPED_ARRAY_FLOAT32 &&\s*` +
        String.raw`kind != OSEO_TYPED_ARRAY_FLOAT64;`,
      "u",
    ),
  );
  assert.match(internalHeader, /OSEO_HEAP_ATOMICS_WAITER = 35/u);
  // A SharedArrayBuffer is the ArrayBuffer record with the shared brand,
  // so views, DataView, and the collector reach both kinds through one
  // representation while every prototype member checks the brand. Its
  // bytes belong to the reference-counted Shared Data Block it names.
  assert.match(
    internalHeader,
    /bool shared;\s*OseoSharedBlock \*block;\s*\} OseoArrayBuffer;/u,
  );
  assert.match(
    bufferSource,
    /array_buffer_receiver[\s\S]*array_buffer_object\(receiver\)->shared/u,
  );
  assert.match(bufferSource, /shared_array_buffer_receiver/u);
  assert.match(bufferSource, /shared_array_buffer_grow/u);
  for (const property of [
    "SharedArrayBuffer",
    "byteLength",
    "growable",
    "maxByteLength",
    "grow",
    "slice",
  ]) {
    assert.match(bufferSource, new RegExp(`"${property}"`, "u"));
  }
  for (const name of [
    "add",
    "and",
    "compareExchange",
    "exchange",
    "isLockFree",
    "load",
    "notify",
    "or",
    "store",
    "sub",
    "wait",
    "waitAsync",
    "xor",
    "pause",
  ]) {
    assert.match(atomicsSource, new RegExp(`\\{"${name}", \\du\\}`, "u"));
  }
  // pause is appended after xor, so the earlier code IDs keep their values.
  assert.match(internalHeader, /OSEO_ATOMICS_PAUSE = 13,/u);
  assert.match(internalHeader, /OSEO_ATOMICS_OPERATION_COUNT = 14,/u);
  assert.match(atomicsSource, /"Atomics"/u);
  assert.match(atomicsSource, /OSEO_WELL_KNOWN_TO_STRING_TAG/u);
  // Every access revalidates after the argument conversions, and a same
  // agent notification resolves the promise synchronously instead of
  // enqueueing a generic job.
  assert.match(atomicsSource, /atomics_revalidate\(context/u);
  assert.match(
    atomicsSource,
    /atomics_resolve_waiter[\s\S]*oseo_promise_resolve_into\(/u,
  );
  // The waiter store and the timeout job stay collector roots.
  assert.match(memorySource, /mark_value\(context->atomics_waiter_head/u);
  assert.match(memorySource, /mark_value\(timer->waiter, worklist\)/u);
  assert.match(
    memorySource,
    /OSEO_HEAP_ATOMICS_WAITER[\s\S]*mark_value\(waiter->promise/u,
  );
  // A waiter timeout never shares an id with setTimeout, so clearTimeout
  // can never cancel it.
  assert.match(eventLoopSource, /timer->id = 0u;/u);
  assert.match(eventLoopSource, /timer->id != 0u &&/u);
  assert.match(
    bindingSource,
    new RegExp(
      "oseo_internal_install_shared_array_buffer_global" +
        String.raw`[\s\S]*oseo_internal_install_atomics_global`,
      "u",
    ),
  );
});

test("shares Shared Data Blocks and waiters across an agent cluster", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const agentSource = sources.get("runtime_agent.c") ?? "";
  const atomicsSource = sources.get("runtime_atomics.c") ?? "";
  const bufferSource = sources.get("runtime_array_buffer.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  // The block, not a buffer object, owns the bytes, the length every
  // agent reads, and the reference count the last release drops.
  assert.match(
    internalHeader,
    new RegExp(
      String.raw`_Atomic size_t references;\s*size_t byte_length;` +
        String.raw`[\s\S]*\} OseoSharedBlock;`,
      "u",
    ),
  );
  assert.match(
    internalHeader,
    /array_buffer_current_length[\s\S]*buffer->block->byte_length/u,
  );
  assert.match(bufferSource, /buffer->block->byte_length = length;/u);
  assert.match(bufferSource, /oseo_internal_shared_block_release/u);
  // The host object and its entry points are generated-code ABI, and the
  // context roots the broadcast callback the agent registered.
  assert.match(header, /OseoResult oseo_test262_host_install\(/u);
  assert.match(header, /OseoResult oseo_agent_hole\(/u);
  assert.match(header, /void \*agent;/u);
  assert.match(header, /OseoValue agent_broadcast_callback;/u);
  assert.match(
    memorySource,
    /mark_value\(context->agent_broadcast_callback, &worklist\)/u,
  );
  for (const name of [
    "start",
    "broadcast",
    "getReport",
    "sleep",
    "monotonicNow",
    "receiveBroadcast",
    "report",
    "leaving",
  ]) {
    assert.match(agentSource, new RegExp(`\\{"${name}", OSEO_AGENT_`, "u"));
  }
  // A waiter's WaiterList is its block and byte index, and in a cluster
  // Atomics reaches the cluster store for notification and suspension.
  assert.match(atomicsSource, /record->block == block/u);
  assert.match(atomicsSource, /oseo_internal_agent_notify_one\(/u);
  assert.match(atomicsSource, /oseo_internal_agent_suspend\(/u);
  assert.match(atomicsSource, /oseo_internal_agent_yield\(context\)/u);
});

test("installs Error.isError as one [[ErrorData]] query", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const errorSource = sources.get("runtime_error.c") ?? "";
  // The code ID sits below toString in the error range, so it cannot
  // collide with a constructor kind.
  assert.match(
    internalHeader,
    new RegExp(
      String.raw`#define OSEO_ERROR_IS_ERROR_CODE_ID \\\n {4}` +
        String.raw`\(OSEO_ERROR_CODE_ID_RANGE_LAST - OSEO_ERROR_KIND_COUNT` +
        String.raw` - 1u\)`,
      "u",
    ),
  );
  // Only %Error% owns the function; the other constructors inherit it.
  // toString's block precedes it with the same guard, so take the last.
  const ownerGuard = errorSource.lastIndexOf(
    "kind == OSEO_ERROR_ERROR) {\n        result = oseo_environment_create",
  );
  assert.ok(ownerGuard > 0);
  assert.ok(
    errorSource.indexOf("is_error_units", ownerGuard) - ownerGuard < 300,
  );
  // The answer reads the object header flag alone, so a proxy reports
  // false without consulting its target or any handler trap.
  assert.match(
    errorSource,
    /is_object\(argument\) && ordinary_object\(argument\)->error_data/u,
  );
});

test("sums Math.sumPrecise operands exactly before one rounding", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const mathSource = sources.get("runtime_math.c") ?? "";
  // The function is appended, so the earlier code IDs keep their places.
  assert.match(mathSource, /OSEO_MATH_SUM_PRECISE = 36,/u);
  assert.match(internalHeader, /OSEO_MATH_FUNCTION_COUNT \(\(size_t\)37u\)/u);
  // Enough limbs for 2**53 values below 2**1024 at 2**-1074 resolution.
  assert.match(mathSource, /OSEO_SUM_PRECISE_LIMBS \(\(size_t\)35u\)/u);
  // A non-Number closes the iterator before its TypeError propagates.
  assert.match(mathSource, /oseo_iterator_close\(context, slots\[0\], true\)/u);
});

test("adds the upsert methods without intrinsic slots", () => {
  const mapSource = sources.get("runtime_map.c") ?? "";
  const weakSource = sources.get("runtime_weak_collection.c") ?? "";
  for (const name of ["getOrInsert", "getOrInsertComputed"]) {
    assert.match(mapSource, new RegExp(`"${name}"`, "u"));
    assert.match(weakSource, new RegExp(`"${name}"`, "u"));
  }
  // The intrinsic table keeps its size; the WeakMap method table marks
  // the two methods with the count sentinel and the builder skips it.
  assert.match(
    weakSource,
    /if \(entry->intrinsic != OSEO_INTRINSIC_COUNT\) \{/u,
  );
  // A computed insertion looks the key up again after the callback, so
  // a record the callback created takes the computed value.
  assert.match(mapSource, /index = map_entry_find\(map, slots\[2\]\);/u);
  assert.match(weakSource, /oseo_internal_ephemeron_set\(\n {12}context,/u);
});

test("runs Iterator.concat as an iterator helper without an underlying", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";
  // The helper kind reuses %IteratorHelperPrototype% and the helper's
  // traced fields, so no heap kind or traced field is added.
  assert.match(internalHeader, /OSEO_ITERATOR_HELPER_CONCAT = 5,/u);
  assert.ok(
    iteratorSource.includes(
      "OSEO_ITERATOR_HELPER_CONCAT,\n            oseo_undefined(),\n" +
        "            oseo_undefined(),",
    ),
  );
  // return closes only the active inner iterator and never an
  // underlying one, which concat does not have.
  assert.match(
    iteratorSource,
    /if \(result\.status == OSEO_STATUS_NORMAL && !concat\) \{/u,
  );
});

test("runs Iterator.zip as an iterator helper over a record array", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const iteratorSource = sources.get("runtime_iterator.c") ?? "";
  // zip and zipKeyed take the next two iterator code IDs and no
  // intrinsic slot, and their helper kind reuses the helper's traced
  // fields, so no heap kind or traced field is added.
  assert.match(internalHeader, /OSEO_ITERATOR_HELPER_ZIP = 6,/u);
  assert.ok(
    internalHeader.includes(
      "#define OSEO_ITERATOR_ZIP_KEYED_CODE_ID \\\n" +
        "    (OSEO_ITERATOR_CODE_ID_RANGE_LAST - 32u)",
    ),
  );
  assert.ok(
    iteratorSource.includes(
      "OSEO_ITERATOR_HELPER_ZIP,\n            oseo_undefined(),\n" +
        "            slots[4],\n            slots[3],",
    ),
  );
  // return closes the open iterators through IteratorCloseAll, never an
  // underlying iterator, which a zip helper does not have.
  assert.ok(
    iteratorSource.includes(
      "if (helper->kind == OSEO_ITERATOR_HELPER_ZIP) {\n" +
        "        return iterator_zip_return(context, receiver, " +
        "suspended_yield);",
    ),
  );
});

test("runs Array.fromAsync over one shared state record", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const arraySource = sources.get("runtime_array.c") ?? "";
  // The function and its two reactions take the array range's next code
  // IDs and no intrinsic slot.
  for (const [name, offset] of [
    ["OSEO_ARRAY_FROM_ASYNC_CODE_ID", 41],
    ["OSEO_ARRAY_FROM_ASYNC_FULFILL_CODE_ID", 42],
    ["OSEO_ARRAY_FROM_ASYNC_REJECT_CODE_ID", 43],
  ] as const) {
    assert.ok(
      internalHeader.includes(
        `#define ${name} \\\n` +
          `    (OSEO_ARRAY_CODE_ID_RANGE_LAST - ${offset}u)`,
      ),
      name,
    );
  }
  assert.doesNotMatch(internalHeader, /OSEO_INTRINSIC_ARRAY_FROM_ASYNC/u);
  // A reaction captures a copy of its environment, so it holds the state
  // record through a one-slot holder rather than the record itself.
  assert.ok(
    arraySource.includes(
      "result = oseo_environment_create(context, 1u);\n" +
        "    slots[1] = result.value;",
    ),
  );
  assert.ok(
    arraySource.includes("environment_object(slots[0])->slot_count == 1u"),
  );
  // Every Await resolves through %Promise% before attaching the reactions.
  assert.ok(
    arraySource.includes(
      "OseoResult result = oseo_promise_resolve(context, slots[1]);\n" +
        "    slots[1] = result.value;\n" +
        "    if (result.status == OSEO_STATUS_NORMAL) {\n" +
        "        result = oseo_promise_then(",
    ),
  );
});

test("marks raw JSON objects in the heap header", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  const jsonSource = sources.get("runtime_json.c") ?? "";
  // [[IsRawJSON]] is a header flag that every published heap object
  // starts without, so JSON.isRawJSON reads it for any object and realm.
  assert.match(
    internalHeader,
    /bool retained;\n(?:.*\n)*? {4}bool raw_json;\n\};/u,
  );
  assert.ok(
    memorySource.includes(
      "object->retained = false;\n    object->raw_json = false;",
    ),
  );
  assert.ok(
    jsonSource.includes("heap_object(frame.slots[1])->raw_json = true;"),
  );
  // The two functions take the JSON range's next code IDs and no slot.
  for (const [name, offset] of [
    ["OSEO_JSON_RAW_JSON_CODE_ID", 2],
    ["OSEO_JSON_IS_RAW_JSON_CODE_ID", 3],
  ] as const) {
    assert.ok(
      internalHeader.includes(
        `#define ${name} (OSEO_JSON_CODE_ID_RANGE_LAST - ${offset}u)`,
      ),
      name,
    );
  }
  // A parse record is built only for a callable reviver.
  assert.ok(jsonSource.includes("reviving ? &frame.slots[5] : NULL"));
});

test("installs the Uint8Array base64 methods only on Uint8Array", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const typedSource = sources.get("runtime_typed_array.c") ?? "";
  // The six functions follow Float16Array's constructor in the typed
  // array code range, so earlier code IDs keep their values.
  const names = [
    "FROM_BASE64",
    "FROM_HEX",
    "TO_BASE64",
    "SET_FROM_BASE64",
    "TO_HEX",
    "SET_FROM_HEX",
  ];
  for (const [index, name] of names.entries()) {
    assert.match(
      internalHeader,
      new RegExp(
        `OSEO_UINT8_ARRAY_${name}_CODE_ID \\\\\\n` +
          ` {4}\\(OSEO_TYPED_ARRAY_CODE_ID_RANGE_LAST - ${51 + index}u\\)`,
        "u",
      ),
    );
  }
  // Only the Uint8Array constructor and prototype receive them, and they
  // own no intrinsic slot.
  assert.match(
    typedSource,
    /index == OSEO_TYPED_ARRAY_UINT8\) \{\n {12}result = base64_install\(/u,
  );
  assert.doesNotMatch(internalHeader, /OSEO_INTRINSIC_UINT8_ARRAY_FROM/u);
  // setFromBase64 copies the decoded prefix before a SyntaxError.
  assert.match(
    typedSource,
    /if \(decoded\.error\) result = base64_syntax_error\(context, hex\);/u,
  );
});

test("populates the explicit resource management intrinsics", () => {
  const header = sources.get("oseo_runtime.h") ?? "";
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const disposalSource = sources.get("runtime_disposal.c") ?? "";
  const errorSource = sources.get("runtime_error.c") ?? "";
  const symbolSource = sources.get("runtime_symbol.c") ?? "";
  const functionSource = sources.get("runtime_function.c") ?? "";
  const memorySource = sources.get("runtime_memory.c") ?? "";
  // SuppressedError is the ninth error kind, and the six new realm
  // slots follow the Annex B pair.
  assert.match(header, /OSEO_ERROR_SUPPRESSED = 8,/u);
  assert.match(internalHeader, /OSEO_ERROR_KIND_COUNT \(\(size_t\)9u\)/u);
  assert.match(header, /OSEO_INTRINSIC_SUPPRESSED_ERROR_PROTOTYPE = 275/u);
  assert.match(header, /OSEO_INTRINSIC_SUPPRESSED_ERROR = 276/u);
  assert.match(header, /OSEO_INTRINSIC_DISPOSABLE_STACK_PROTOTYPE = 277/u);
  assert.match(header, /OSEO_INTRINSIC_DISPOSABLE_STACK = 278/u);
  assert.match(
    header,
    /OSEO_INTRINSIC_ASYNC_DISPOSABLE_STACK_PROTOTYPE = 279/u,
  );
  assert.match(header, /OSEO_INTRINSIC_ASYNC_DISPOSABLE_STACK = 280/u);
  assert.match(errorSource, /"SuppressedError",\n\};/u);
  assert.match(
    functionSource,
    new RegExp(
      String.raw`intrinsic == OSEO_INTRINSIC_SUPPRESSED_ERROR\)` +
        String.raw`[\s\S]{0,40}oseo_error_intrinsic`,
      "u",
    ),
  );
  // The two symbols are appended, so the thirteen older indexes keep
  // their places, and the context table grows with them.
  assert.match(
    internalHeader,
    /OSEO_WELL_KNOWN_ASYNC_DISPOSE \(\(size_t\)13u\)/u,
  );
  assert.match(internalHeader, /OSEO_WELL_KNOWN_DISPOSE \(\(size_t\)14u\)/u);
  assert.match(
    internalHeader,
    /OSEO_WELL_KNOWN_SYMBOL_COUNT \(\(size_t\)15u\)/u,
  );
  assert.match(header, /OseoValue well_known_symbols\[15\];/u);
  assert.match(symbolSource, /"asyncDispose",\n {8}"dispose",\n {4}\};/u);
  assert.match(
    symbolSource,
    /"Symbol.asyncDispose",\n {8}"Symbol.dispose",\n {4}\};/u,
  );
  // Both stacks share one heap kind whose resource buffer and driver
  // values the collector traces.
  assert.match(internalHeader, /OSEO_HEAP_DISPOSABLE_STACK = 41,/u);
  for (const field of ["error", "promise", "on_fulfilled", "on_rejected"]) {
    assert.match(memorySource, new RegExp(`mark_value\\(stack->${field}`, "u"));
  }
  assert.match(memorySource, /mark_value\(stack->resources\[index\]/u);
  assert.match(
    memorySource,
    /free\(\(\(OseoDisposableStack \*\)object\)->resources\)/u,
  );
  for (const name of [
    "adopt",
    "defer",
    "dispose",
    "disposeAsync",
    "move",
    "use",
  ]) {
    assert.match(disposalSource, new RegExp(`"${name}", [012]u\\}`, "u"));
  }
  assert.match(disposalSource, /"\[Symbol.dispose\]"/u);
  assert.match(disposalSource, /"\[Symbol.asyncDispose\]"/u);
  assert.match(disposalSource, /"DisposableStack",/u);
  assert.match(disposalSource, /"AsyncDisposableStack",/u);
});

test("installs RegExp.prototype.compile without an intrinsic slot", () => {
  const internalHeader = sources.get("runtime_internal.h") ?? "";
  const regexpSource = sources.get("runtime_regexp.c") ?? "";
  // The code ID sits below the symbol-method block, so the range test that
  // routes that block to runtime_regexp_symbol.c never reaches it.
  assert.match(
    internalHeader,
    new RegExp(
      "#define OSEO_REGEXP_COMPILE_CODE_ID " +
        "\\(OSEO_REGEXP_CODE_ID_RANGE_LAST - 21u\\)",
      "u",
    ),
  );
  assert.match(regexpSource, /"compile",\n {4}\};/u);
  assert.match(
    regexpSource,
    /static const size_t prototype_method_lengths\[\] = \{1u, 1u, 0u, 2u\};/u,
  );
  // The receiver keeps its identity: RegExpInitialize replaces only its
  // matcher, and the lastIndex reset runs on the same object afterwards.
  assert.match(
    regexpSource,
    /result = regexp_set_last_index\(context, frame\.slots\[0\], 0\.0\);/u,
  );
});

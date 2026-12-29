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

import type { RuntimeInput, RuntimeInputProvider } from "@oseo/compiler";

const runtimeInput: RuntimeInput = {
  abiVersion: "m5-172",
  assets: [
    {
      kind: "header",
      name: "oseo_runtime.h",
      url: new URL("../native/oseo_runtime.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_internal.h",
      url: new URL("../native/runtime_internal.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_string.h",
      url: new URL("../native/runtime_private_string.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_uri_scan.generated.h",
      url: new URL("../native/runtime_uri_scan.generated.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_unicode_tables.h",
      url: new URL("../native/runtime_unicode_tables.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_realm.h",
      url: new URL("../native/runtime_private_realm.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_lease.h",
      url: new URL("../native/runtime_private_lease.h", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_core.c",
      url: new URL("../native/runtime_core.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_memory.c",
      url: new URL("../native/runtime_memory.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_process.c",
      url: new URL("../native/runtime_process.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_binding.c",
      url: new URL("../native/runtime_binding.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_string.c",
      url: new URL("../native/runtime_string.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_string_match.c",
      url: new URL("../native/runtime_string_match.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_object.c",
      url: new URL("../native/runtime_object.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_property.c",
      url: new URL("../native/runtime_property.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_descriptor.c",
      url: new URL("../native/runtime_descriptor.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_array.c",
      url: new URL("../native/runtime_array.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_object_builtin.c",
      url: new URL("../native/runtime_object_builtin.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_number.c",
      url: new URL("../native/runtime_number.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_boolean.c",
      url: new URL("../native/runtime_boolean.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_array_buffer.c",
      url: new URL("../native/runtime_array_buffer.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_set.c",
      url: new URL("../native/runtime_set.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_typed_array.c",
      url: new URL("../native/runtime_typed_array.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_weak_collection.c",
      url: new URL("../native/runtime_weak_collection.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_disposal.c",
      url: new URL("../native/runtime_disposal.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_arguments.c",
      url: new URL("../native/runtime_arguments.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_enumeration.c",
      url: new URL("../native/runtime_enumeration.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_function.c",
      url: new URL("../native/runtime_function.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_error.c",
      url: new URL("../native/runtime_error.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_symbol.c",
      url: new URL("../native/runtime_symbol.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_iterator.c",
      url: new URL("../native/runtime_iterator.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_generator.c",
      url: new URL("../native/runtime_generator.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_async_generator.c",
      url: new URL("../native/runtime_async_generator.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_bigint.c",
      url: new URL("../native/runtime_bigint.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_primitive.c",
      url: new URL("../native/runtime_primitive.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_promise.c",
      url: new URL("../native/runtime_promise.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_module.c",
      url: new URL("../native/runtime_module.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_event_loop.c",
      url: new URL("../native/runtime_event_loop.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_clock.c",
      url: new URL("../native/runtime_clock.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_clock_posix.c",
      url: new URL("../native/runtime_clock_posix.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_map.c",
      url: new URL("../native/runtime_map.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_bigint_object.c",
      url: new URL("../native/runtime_bigint_object.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_data_view.c",
      url: new URL("../native/runtime_data_view.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_date.c",
      url: new URL("../native/runtime_date.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_regexp.c",
      url: new URL("../native/runtime_regexp.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_regexp_matcher.c",
      url: new URL("../native/runtime_regexp_matcher.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_regexp_symbol.c",
      url: new URL("../native/runtime_regexp_symbol.c", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_math_scalar.generated.h",
      url: new URL(
        "../native/runtime_math_scalar.generated.h",
        import.meta.url,
      ),
    },
    {
      kind: "source",
      name: "runtime_math.c",
      url: new URL("../native/runtime_math.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_uri.c",
      url: new URL("../native/runtime_uri.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_reflect.c",
      url: new URL("../native/runtime_reflect.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_proxy.c",
      url: new URL("../native/runtime_proxy.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_json.c",
      url: new URL("../native/runtime_json.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_atomics.c",
      url: new URL("../native/runtime_atomics.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_agent.c",
      url: new URL("../native/runtime_agent.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_realm.c",
      url: new URL("../native/runtime_realm.c", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_ffi_lease.c",
      url: new URL("../native/runtime_ffi_lease.c", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_table.h",
      url: new URL("../native/runtime_private_table.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_unicode_table_views.h",
      url: new URL("../native/runtime_unicode_table_views.h", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_ffi_handle.c",
      url: new URL("../native/runtime_ffi_handle.c", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_bigint.h",
      url: new URL("../native/runtime_private_bigint.h", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_ffi_hook.c",
      url: new URL("../native/runtime_ffi_hook.c", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_arena.h",
      url: new URL("../native/runtime_private_arena.h", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_ffi_arena.c",
      url: new URL("../native/runtime_ffi_arena.c", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_record.h",
      url: new URL("../native/runtime_private_record.h", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_ffi_record.c",
      url: new URL("../native/runtime_ffi_record.c", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_ffi_completion.h",
      url: new URL("../native/runtime_ffi_completion.h", import.meta.url),
    },
    {
      kind: "header",
      name: "runtime_private_operation.h",
      url: new URL("../native/runtime_private_operation.h", import.meta.url),
    },
    {
      kind: "source",
      name: "runtime_ffi_completion.c",
      url: new URL("../native/runtime_ffi_completion.c", import.meta.url),
    },
  ],
};

/** Reviewed C runtime inputs kept separate from generated JavaScript. */
export const cRuntimeProvider: RuntimeInputProvider = {
  getRuntimeInput(): RuntimeInput {
    return runtimeInput;
  },
};

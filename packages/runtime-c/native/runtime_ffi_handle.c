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

#include <stdlib.h>

/*
 * Owned native handles for generated FFI adapters: creation, the one
 * transition from open to closed, and the queue that keeps release
 * functions out of the collector.
 */

static void initialize_ordinary(
    OseoContext *context,
    OseoOrdinaryObject *object,
    OseoValue prototype
) {
    object->prototype = prototype;
    object->properties = NULL;
    object->property_capacity = 0u;
    object->property_count = 0u;
    oseo_internal_init_dense_index(object);
    object->private_elements = NULL;
    object->private_element_capacity = 0u;
    object->private_element_count = 0u;
    object->shape_id = context->next_shape_id;
    context->next_shape_id += 1u;
    object->array_length = 0u;
    object->dictionary = false;
    object->length_writable = false;
    object->extensible = true;
    object->module_namespace = false;
    object->immutable_prototype = false;
    object->global_object = false;
    object->error_data = false;
    object->number_data = false;
    object->number_value = oseo_undefined();
    object->primitive_data = false;
    object->primitive_value = oseo_undefined();
    object->primitive_wrapper_methods_initialized = false;
    object->virtual_string_iterator = false;
    object->virtual_string_iterator_configurable = false;
    object->virtual_string_iterator_enumerable = false;
    object->virtual_string_iterator_writable = false;
    object->iterator_kind = OSEO_ITERATOR_NONE;
    object->iterator_target = oseo_undefined();
    object->iterator_index = 0u;
    object->regexp_string_iterator = false;
    object->regexp_iterator_regexp = oseo_undefined();
    object->regexp_iterator_subject = oseo_undefined();
    object->regexp_iterator_global = false;
    object->regexp_iterator_unicode = false;
    object->regexp_iterator_complete = false;
    object->async_from_sync = false;
    object->async_sync_iterator = oseo_undefined();
    object->wrap_for_valid_iterator = false;
    object->wrapped_iterator = oseo_undefined();
    object->wrapped_next = oseo_undefined();
    object->arguments_object = false;
    object->mapped_arguments = false;
    object->generator = NULL;
}

static bool is_native_handle(OseoValue value) {
    return tag_of(value) == OSEO_TAG_HEAP &&
        heap_object(value)->kind == OSEO_HEAP_NATIVE_HANDLE;
}

static OseoNativeHandle *native_handle_object(OseoValue value) {
    return (OseoNativeHandle *)heap_object(value);
}

/* The record is gone before the release function runs. */
static void release_resource(OseoNativeResource *resource) {
    void *address = resource->address;
    const OseoNativeResourceType *type = resource->type;
    free(resource);
    type->release(address);
}

OseoResult oseo_internal_ffi_handle_prepare(
    OseoContext *context,
    const OseoNativeResourceType *type
) {
    static const uint16_t close_units[] = {'c', 'l', 'o', 's', 'e'};
    OseoNativeHandle *handle =
        oseo_internal_allocate_heap_bytes(context, sizeof(*handle));
    if (handle == NULL) {
        return failure(context, "OSEO2001", "Native handle allocation failed.");
    }
    initialize_ordinary(context, &handle->ordinary, oseo_null());
    handle->resource = NULL;
    OseoResult result = oseo_internal_publish_heap(
        context,
        &handle->ordinary.header,
        OSEO_HEAP_NATIVE_HANDLE
    );
    if (result.status != OSEO_STATUS_NORMAL) return result;
    /* The handle, its close function's environment, that function, and the
     * property key. */
    OseoValue slots[4] = {
        result.value, oseo_undefined(), oseo_undefined(), oseo_undefined()
    };
    OseoRootFrame frame = {NULL, slots, 4u};
    oseo_roots_push(context, &frame);
    OseoNativeResource *resource =
        oseo_internal_allocate_work_bytes(context, sizeof(*resource));
    if (resource == NULL) {
        result = failure(
            context,
            "OSEO2001",
            "Native resource allocation failed."
        );
        goto done;
    }
    resource->next_cleanup = NULL;
    resource->type = type;
    resource->address = NULL;
    handle->resource = resource;
    result = oseo_environment_create(context, 0u);
    if (result.status != OSEO_STATUS_NORMAL) goto done;
    slots[1] = result.value;
    result = oseo_function_create(
        context,
        OSEO_FFI_HANDLE_CLOSE_CODE_ID,
        slots[1],
        close_units,
        sizeof(close_units) / sizeof(close_units[0]),
        0u,
        OSEO_FUNCTION_INTERNAL,
        oseo_undefined(),
        oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE
    );
    if (result.status != OSEO_STATUS_NORMAL) goto done;
    slots[2] = result.value;
    result = oseo_internal_ascii_string(context, "close");
    if (result.status != OSEO_STATUS_NORMAL) goto done;
    slots[3] = result.value;
    result = oseo_object_define(
        context,
        slots[0],
        slots[3],
        slots[2],
        (OseoPropertyAttributes){false, false, false, false}
    );
    if (result.status != OSEO_STATUS_NORMAL) goto done;
    handle->ordinary.extensible = false;
    /* A collection above may have queued resources. Release them before the
     * provider acquires another one. */
    oseo_internal_ffi_handles_drain(context);
    result = normal(slots[0]);
done:
    oseo_roots_pop(context, &frame);
    return result;
}

void oseo_internal_ffi_handle_adopt(OseoValue handle, void *address) {
    native_handle_object(handle)->resource->address = address;
}

void *oseo_internal_ffi_handle_address(
    OseoValue handle,
    const OseoNativeResourceType *type
) {
    if (!is_native_handle(handle)) return NULL;
    const OseoNativeResource *resource = native_handle_object(handle)->resource;
    return resource != NULL && resource->type == type
        ? resource->address
        : NULL;
}

bool oseo_internal_ffi_handle_close(OseoContext *context, OseoValue handle) {
    if (!is_native_handle(handle)) return false;
    OseoNativeResource *resource = native_handle_object(handle)->resource;
    bool open = resource != NULL && resource->address != NULL;
    if (open) {
        /* Closed first, so nothing can use the resource during release. */
        native_handle_object(handle)->resource = NULL;
        release_resource(resource);
    }
    oseo_internal_ffi_handles_drain(context);
    return open;
}

void oseo_internal_ffi_handle_sweep(
    OseoContext *context,
    OseoHeapObject *object
) {
    OseoNativeResource *resource = ((OseoNativeHandle *)object)->resource;
    if (resource == NULL) return;
    if (resource->address == NULL) {
        free(resource);
        return;
    }
    OseoNativeResource *tail = context->native_cleanup_tail;
    if (tail == NULL) {
        context->native_cleanup_head = resource;
    } else {
        tail->next_cleanup = resource;
    }
    context->native_cleanup_tail = resource;
}

void oseo_internal_ffi_handles_drain(OseoContext *context) {
    while (context->native_cleanup_head != NULL) {
        OseoNativeResource *resource = context->native_cleanup_head;
        context->native_cleanup_head = resource->next_cleanup;
        if (context->native_cleanup_head == NULL) {
            context->native_cleanup_tail = NULL;
        }
        release_resource(resource);
    }
}

OseoResult oseo_internal_ffi_builtin_dispatch(
    OseoContext *context,
    size_t code_id,
    OseoValue callee,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments,
    OseoValue new_target
) {
    (void)callee;
    (void)argument_count;
    (void)arguments;
    if (code_id != OSEO_FFI_HANDLE_CLOSE_CODE_ID) {
        return failure(context, "OSEO2001", "Unknown FFI function.");
    }
    if (tag_of(new_target) != OSEO_TAG_UNDEFINED ||
        !is_native_handle(receiver)) {
        return oseo_internal_throw_error(
            context,
            OSEO_ERROR_TYPE,
            "close must be called on a native handle."
        );
    }
    return normal(
        oseo_boolean(oseo_internal_ffi_handle_close(context, receiver))
    );
}

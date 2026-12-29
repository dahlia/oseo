/*
 * Inserted into a copy of runtime_function.c before
 * oseo_initialize_instance_elements(), whose field loop then calls
 * initialize_fields(). Private methods and accessors stay with the original.
 */
enum { ELEMENT_FIELDS = 3, ELEMENT_SLOTS = 1 + 2 * ELEMENT_FIELDS };

OSEO_FFI_RECORD(elements);
OSEO_FFI_HOOK_SITE(elements);

size_t reentrant_calls;
size_t reentrant_live;
size_t reentrant_peak;
OseoValue reentrant_token;

/* What the C loop does with an initializer's result. */
static OseoResult insert_field(
    OseoContext *context, const OseoPrivateRecord *record, size_t index,
    OseoValue value
) {
    const OseoValue instance = oseo_internal_ffi_record_slot(record, 0u);
    const OseoValue key = oseo_internal_ffi_record_slot(record, index);
    if (is_private_name(key)) {
        return add_private_element(context, instance, (OseoPrivateElement){
            key, value, oseo_undefined(), oseo_undefined(),
            OSEO_PRIVATE_ELEMENT_FIELD,
        });
    }
    return oseo_object_define(context, instance, key, value,
        (OseoPropertyAttributes){true, true, true, false});
}

static OseoResult call_helper(
    OseoContext *context, const OseoValue *values, size_t count
) {
    OseoPrivateRecord record = {0};
    OseoHookResult result;
    OseoValue token;
    if (oseo_internal_ffi_record_lend(context, &record,
            &oseo_ffi_record_elements, values, count, insert_field, &token,
            &result)) {
        ++reentrant_calls;
        reentrant_token = token;
        if (++reentrant_live > reentrant_peak) reentrant_peak = reentrant_live;
        result = oseo_ffi_site_elements(context, &token, 1u, NULL);
        --reentrant_live;
        oseo_internal_ffi_record_reclaim(&record);
    }
    if (result.status == OSEO_HOOK_THROW) {
        return (OseoResult){OSEO_STATUS_THROW, result.value};
    }
    if (result.status != OSEO_HOOK_NORMAL) {
        return failure(context, "OSEO3001",
            "The class element helper did not run.");
    }
    return normal(oseo_undefined());
}

/* The caller roots both values, so the list is found again for each batch. */
static OseoResult initialize_fields(
    OseoContext *context, OseoValue constructor, OseoValue instance
) {
    size_t next = 0u;
    while (true) {
        const OseoFunction *function = function_object(constructor);
        OseoValue values[ELEMENT_SLOTS] = {instance};
        size_t count = 1u;
        for (; next < function->element_count && count < ELEMENT_SLOTS;
             ++next) {
            const OseoClassElement *element = &function->elements[next];
            if (element->kind != OSEO_CLASS_ELEMENT_FIELD &&
                element->kind != OSEO_CLASS_ELEMENT_PRIVATE_FIELD) continue;
            values[count++] = element->key;
            values[count++] = element->value;
        }
        if (count == 1u) return normal(oseo_undefined());
        OseoResult result = call_helper(context, values, count);
        if (result.status != OSEO_STATUS_NORMAL) return result;
    }
}

/* Calls the helper with a token whose record is gone. */
OseoResult reentrant_replay(OseoContext *context) {
    OseoHookResult result = oseo_ffi_site_elements(
        context, &reentrant_token, 1u, NULL);
    return (OseoResult){
        result.status == OSEO_HOOK_NORMAL
            ? OSEO_STATUS_NORMAL : OSEO_STATUS_THROW,
        result.value,
    };
}


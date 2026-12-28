#ifndef CAPABILITY_TABLE_H
#define CAPABILITY_TABLE_H

#include "runtime_internal.h"

typedef struct CapabilityCase {
    uint32_t code;
    int16_t delta;
    uint8_t flags;
} CapabilityCase;

extern const CapabilityCase capability_cases[2];

/* Holds the registered hook site named "convert". */
OseoResult capability_site_convert(OseoContext *context, double value);

#endif

#include "oseo_runtime.h"

typedef struct {
    uint8_t opcode, modifiers;
    uint32_t a, b, c, d;
} Instruction;
typedef struct {
    uint32_t name_offset, name_length;
    uint8_t named;
} Capture;

typedef struct { uint32_t value; } Boundary;
typedef struct { uint32_t value; } Offset;
typedef struct { uint32_t value; } Label;
typedef struct { uint32_t value; } Block;
typedef struct { uint32_t value; } SetKey;
typedef struct { uint32_t value; } Literal;
typedef struct { uint32_t value; } Range;
typedef struct { uint32_t value; } Sorted;
typedef struct { uint32_t value; } Union;
typedef struct { uint32_t value; } Closed;

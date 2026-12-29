#include "runtime_internal.h"
#include "runtime_private_arena.h"
#include "program.h"
#include <string.h>

/* The registry describes scalar members, not array members or C bools.
 * Establish the matcher's exact effective types in place before adoption.
 */
_Static_assert(sizeof(Instruction) == sizeof(OseoRegExpInstruction),
    "instruction stride");
_Static_assert(sizeof(Capture) == sizeof(OseoRegExpCapture), "capture stride");
_Static_assert(sizeof(Boundary) == sizeof(uint32_t), "boundary stride");
_Static_assert(sizeof(Offset) == sizeof(uint32_t), "offset stride");

static void destroy(void *address) {
    oseo_internal_regexp_program_release(address);
}

static OseoResult malformed(OseoContext *ctx) {
    return failure(ctx, "OSEO2001", "Incomplete RegExp artifact.");
}

static OseoResult finish(
    OseoContext *ctx, OseoPrivateArena *arena, void **address
) {
    OseoArenaArray *rows = arena->arrays;
    size_t n = rows[0].length;
    size_t sets = rows[1].length / 2;
    if (arena->count != 13 || n < 4 || n > 1048576 ||
        rows[0].layout->size != sizeof(Instruction) ||
        rows[1].layout->size != sizeof(uint32_t) ||
        rows[2].layout->size != sizeof(uint32_t) ||
        rows[3].layout->size != sizeof(OseoRegExpRepeat) ||
        rows[4].layout->size != sizeof(Capture) ||
        rows[1].length != sets * 2 || rows[2].length != (sets ? sets + 1 : 0)
        || rows[3].length > 1 || rows[4].length > 1) return malformed(ctx);
    for (size_t i = 0; i < rows[2].length; ++i) {
        uint32_t offset;
        memcpy(&offset, rows[2].data + i * sizeof offset, sizeof offset);
        if (offset != 2 * i) return malformed(ctx);
    }
    if (rows[4].length) {
        OseoRegExpCapture capture = {0};
        Capture raw;
        memcpy(&raw, rows[4].data, sizeof raw);
        if (raw.named || raw.name_offset || raw.name_length) {
            return malformed(ctx);
        }
        memcpy(rows[4].data, &capture, sizeof capture);
    }
    if (rows[3].length) {
        OseoRegExpRepeat repeat;
        memcpy(&repeat, rows[3].data, sizeof repeat);
        if (repeat.minimum > repeat.maximum || repeat.clear_from ||
            repeat.clear_to) return malformed(ctx);
        memcpy(rows[3].data, &repeat, sizeof repeat);
    }
    size_t registers = 2 * (1 + rows[4].length);
    size_t repeats = 0;
    for (size_t i = 0; i < n; ++i) {
        Instruction ins;
        unsigned char *slot = rows[0].data + i * sizeof ins;
        memcpy(&ins, slot, sizeof ins);
        if ((i == 0 && ins.opcode != OSEO_REGEXP_OP_SAVE) ||
            (i == n - 2 && ins.opcode != OSEO_REGEXP_OP_ACCEPT) ||
            (i == n - 1 && ins.opcode != OSEO_REGEXP_OP_FAIL)) {
            return malformed(ctx);
        }
        switch (ins.opcode) {
            case OSEO_REGEXP_OP_SAVE:
                if (ins.a >= 2 * (1 + rows[4].length)) return malformed(ctx);
                break;
            case OSEO_REGEXP_OP_FORK:
                if (ins.b >= n) return malformed(ctx);
                /* fall through */
            case OSEO_REGEXP_OP_JUMP:
                if (ins.a >= n) return malformed(ctx);
                break;
            case OSEO_REGEXP_OP_CONSUME:
                if (ins.a >= sets) return malformed(ctx);
                break;
            case OSEO_REGEXP_OP_REPEAT_INIT:
                if (ins.a != registers || ++repeats > rows[3].length) {
                    return malformed(ctx);
                }
                registers += 2;
                break;
            case OSEO_REGEXP_OP_REPEAT:
            case OSEO_REGEXP_OP_REPEAT_END:
            case OSEO_REGEXP_OP_REPEAT_ENTER:
                if (ins.d >= repeats || ins.a + 2u != registers ||
                    (ins.opcode == OSEO_REGEXP_OP_REPEAT_ENTER
                        ? ins.b >= registers : ins.b >= n) ||
                    (ins.opcode == OSEO_REGEXP_OP_REPEAT_END
                        ? ins.c >= registers : ins.c >= n)) {
                    return malformed(ctx);
                }
                break;
            case OSEO_REGEXP_OP_LOOK_START:
                if (ins.a != registers++ || ins.b >= n || ins.c >= n) {
                    return malformed(ctx);
                }
                break;
            case OSEO_REGEXP_OP_LOOK_END:
                if (ins.a >= registers || ins.b >= n) return malformed(ctx);
                break;
            case OSEO_REGEXP_OP_ACCEPT:
            case OSEO_REGEXP_OP_FAIL:
                break;
            default: return malformed(ctx);
        }
        OseoRegExpInstruction target = {
            ins.opcode, ins.modifiers, {ins.a, ins.b, ins.c, ins.d}
        };
        memcpy(slot, &target, sizeof target);
    }
    if (registers > 262144 || repeats != rows[3].length) return malformed(ctx);
    OseoRegExpProgram *program =
        oseo_internal_allocate_work_bytes(ctx, sizeof *program);
    if (!program) return failure(ctx, "OSEO2001", "Publication failed.");
    *program = (OseoRegExpProgram){
        .instructions = oseo_private_arena_take(arena, 0),
        .instruction_count = n,
        .set_boundaries = oseo_private_arena_take(arena, 1),
        .set_offsets = oseo_private_arena_take(arena, 2),
        .set_count = sets,
        .repeats = oseo_private_arena_take(arena, 3),
        .repeat_count = repeats,
        .captures = oseo_private_arena_take(arena, 4),
        .capture_count = rows[4].length,
        .registers = registers
    };
    *address = program;
    return normal(oseo_undefined());
}

const struct OseoArenaOwner oseo_arena_owner_regexp = {{destroy}, finish};

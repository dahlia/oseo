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


#ifndef OSEO_FFI_SCALAR_PROBE_H
#define OSEO_FFI_SCALAR_PROBE_H

#include <limits.h>
#include <stdint.h>
#include <sys/types.h>

typedef int16_t probe_count_t;

#define DECLARE_SCALAR(ID, TYPE, MIN, MAX) \
    void scalar_put_##ID(TYPE value); \
    TYPE scalar_last_##ID(void); \
    TYPE scalar_min_##ID(void); \
    TYPE scalar_max_##ID(void);

#define EACH_SCALAR(X) \
    X(i8, int8_t, INT8_MIN, INT8_MAX) \
    X(u8, uint8_t, 0, UINT8_MAX) \
    X(i16, int16_t, INT16_MIN, INT16_MAX) \
    X(u16, uint16_t, 0, UINT16_MAX) \
    X(i32, int32_t, INT32_MIN, INT32_MAX) \
    X(u32, uint32_t, 0, UINT32_MAX) \
    X(uint, unsigned int, 0, UINT_MAX) \
    X(i64, int64_t, INT64_MIN, INT64_MAX) \
    X(u64, uint64_t, 0, UINT64_MAX) \
    X(size, size_t, 0, SIZE_MAX) \
    X(ssize, ssize_t, INT64_MIN, INT64_MAX) \
    X(off, off_t, INT64_MIN, INT64_MAX) \
    X(alias, probe_count_t, INT16_MIN, INT16_MAX)

EACH_SCALAR(DECLARE_SCALAR)
#undef DECLARE_SCALAR

int scalar_calls(void);

#endif

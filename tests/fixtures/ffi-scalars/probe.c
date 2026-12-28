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


#include "probe.h"

static int calls = 0;

#define DEFINE_SCALAR(ID, TYPE, MIN, MAX) \
    static TYPE last_##ID; \
    void scalar_put_##ID(TYPE value) { \
        last_##ID = value; \
        ++calls; \
    } \
    TYPE scalar_last_##ID(void) { return last_##ID; } \
    TYPE scalar_min_##ID(void) { return (MIN); } \
    TYPE scalar_max_##ID(void) { return (MAX); }

EACH_SCALAR(DEFINE_SCALAR)
#undef DEFINE_SCALAR

int scalar_calls(void) { return calls; }

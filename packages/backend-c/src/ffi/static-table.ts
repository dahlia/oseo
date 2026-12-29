/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * The fixed C templates incorporated into compiled programs are under
 * the MIT license. The GPL notice covers the surrounding code. See
 * docs/runtime-support-surface.md for the licensing boundary.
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

import type {
  FfiScalarLayout,
  FfiTableLayout,
  RegisteredFfiCapability,
  RuntimeInput,
} from "@oseo/compiler";

function cType({ signed, bits }: FfiScalarLayout): string {
  return `${signed ? "int" : "uint"}${bits}_t`;
}

function widthCheck(label: string, expression: string, type: string): string {
  return (
    `_Static_assert(_Generic(${expression}, ${type}: 1, default: 0),\n` +
    `    "${label}: type or width");`
  );
}

/** Check the typed accessor against the owner declaration before C can link. */
function tableAssertions({ name, element }: FfiTableLayout): string {
  const type =
    element.kind === "scalar" ? cType(element.scalar) : element.record.name;
  const signature = widthCheck(
    name,
    `&oseo_private_table_data_${name}`,
    `const ${type} *(*)(size_t *)`,
  );
  if (element.kind === "scalar") {
    return [
      signature,
      `_Static_assert(_Alignof(${type}) == ${element.scalar.bits / 8},\n` +
        `    "${name}: alignment");`,
    ].join("\n");
  }
  const { size, alignment, fields } = element.record;
  return [
    signature,
    `_Static_assert(sizeof(${type}) == ${size}, "${name}: record size");`,
    `_Static_assert(_Alignof(${type}) == ${alignment},\n` +
      `    "${name}: record alignment");`,
    ...fields.flatMap((field) => {
      const label = `${name}.${field.name}`;
      const offset = `offsetof(${type}, ${field.name})`;
      return [
        widthCheck(
          label,
          `&((${type} *)0)->${field.name}`,
          `${cType(field)} *`,
        ),
        `_Static_assert(${offset} == ${field.offset},\n` +
          `    "${label}: offset");`,
      ];
    }),
  ].join("\n");
}

function scalarRead(layout: FfiScalarLayout, expression: string): string {
  if (layout.bits < 64) {
    return (
      `return (OseoResult){OSEO_STATUS_NORMAL,\n` +
      `    oseo_number((double)${expression})};`
    );
  }
  const args = layout.signed
    ? `value < 0 ? 0u - (uint64_t)value : (uint64_t)value, value < 0`
    : "value, false";
  return `return oseo_private_table_bigint(context,\n    ${args});`;
}

function tableFields({ element }: FfiTableLayout): readonly string[] {
  const fields =
    element.kind === "scalar"
      ? [{ scalar: element.scalar, expression: "data[position]" }]
      : element.record.fields.map((field) => ({
          scalar: field,
          expression: `data[position].${field.name}`,
        }));
  return fields.map(({ scalar, expression }, index) => {
    const load =
      scalar.bits === 64 ? `${cType(scalar)} value = ${expression};\n` : "";
    return `case ${index}: {\n${load}${scalarRead(scalar, expression)}\n}`;
  });
}

function tableReader(id: string, table: FfiTableLayout, type: string): string {
  const { name } = table;
  const fields = tableFields(table);
  return `    if (oseo_private_table_key(table, "${id}")) {
        size_t count;
        const ${type} *data = oseo_private_table_data_${name}(&count);
        if (length_only) return oseo_private_table_count(context, count);
        size_t position, column;
        if (!oseo_private_table_index(index, count, &position) ||
            !oseo_private_table_index(field, ${fields.length}, &column)) {
            return oseo_private_table_invalid(context);
        }
        switch (column) {
${fields
  .map((field) =>
    field
      .split("\n")
      .map((line) => `        ${line}`)
      .join("\n"),
  )
  .join("\n")}
        }
    }`;
}

/**
 * The grant's first native input declares the typed accessor. Further inputs
 * pin the owner and data without including their definitions in the entry.
 */
export function emitFfiTables(
  grants: readonly RegisteredFfiCapability[],
  assets: RuntimeInput["assets"],
): string {
  const headers = new Set<string>();
  const checks: string[] = [];
  const readers: string[] = [];
  const recordNames = new Set(
    grants.flatMap(({ capability }) =>
      capability.kind === "table" && capability.table.element.kind === "record"
        ? [capability.table.element.record.name]
        : [],
    ),
  );
  for (const { id, capability, nativeInputs } of grants) {
    if (capability.kind !== "table") continue;
    const header = nativeInputs?.[0];
    if (
      header == null ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.h$/u.test(header) ||
      !assets.some((asset) => asset.kind === "header" && asset.name === header)
    ) {
      throw new Error(`Private table ${id} needs a native declaration header.`);
    }
    headers.add(header);
    checks.push(tableAssertions(capability.table));
    const { element } = capability.table;
    let type: string;
    if (element.kind === "scalar") {
      type = cType(element.scalar);
    } else {
      type = `OseoPrivateTableElement_${readers.length}`;
      while (recordNames.has(type)) type += "_";
      checks.push(`typedef ${element.record.name} ${type};`);
    }
    readers.push(tableReader(id, capability.table, type));
  }
  return `#include "runtime_private_table.h"
${[...headers].map((name) => `#include "${name}"`).join("\n")}

${checks.join("\n")}

static OseoResult oseo_private_table_access(
    OseoContext *context, OseoValue table, OseoValue index, OseoValue field,
    bool length_only
) {
${readers.join("\n")}
    return oseo_private_table_invalid(context);
}

#define oseo_private_table_length(context, table) \\
    oseo_private_table_access(context, table, \\
        oseo_undefined(), oseo_undefined(), true)
#define oseo_private_table_read(context, table, index, field) \\
    oseo_private_table_access(context, table, index, field, false)

`;
}

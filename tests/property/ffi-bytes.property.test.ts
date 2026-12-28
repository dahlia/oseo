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
import test from "node:test";
import fc from "fast-check";

import {
  cBackend,
  emitFfiAdapter,
} from "../../packages/backend-c/src/index.ts";
import {
  targetForExecutionHost,
  type FfiByteRange,
} from "../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../packages/host/src/index.ts";
import { parseFfiDeclaration } from "../../packages/parser-babel/src/index.ts";
import { withNativeFixture } from "../../packages/testkit/src/index.ts";
import { withRangesProgram } from "../fixtures/ffi-bytes/program.ts";
import { nativeToolchain } from "../native-toolchain.ts";

const { assertAsyncProperty, assertProperty, propertySize } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);

const large = propertySize() === "large";
const host =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);
const access = fc.constantFrom("in" as const, "out" as const, "inout" as const);

const maxRanges = large ? 12 : 5;
const signature = fc.record({
  ranges: fc.array(
    fc.record({
      access,
      pointer: fc.constantFrom("bytes" as const, "ubytes" as const),
      bound: fc.nat(255),
      type: fc.constantFrom(
        "ArrayBuffer",
        "Uint8Array",
        "ArrayBuffer | Uint8Array",
      ),
      space: fc.constantFrom("", " "),
    }),
    { minLength: 1, maxLength: maxRanges },
  ),
  sizes: fc.array(fc.nat(255), { minLength: 1, maxLength: 3 }),
});

const conflicts = (a: FfiByteRange, b: FfiByteRange) =>
  a.access !== "in" || b.access !== "in";

test("byte range signatures keep access, pointee, and conflicts", () => {
  assertProperty(
    "FFI byte range signatures",
    fc.property(signature, ({ ranges, sizes }) => {
      // Interleave the bounds so that each can precede or follow its range.
      const order: (number | undefined)[] = ranges.map((_, index) => index);
      for (const position of sizes) {
        order.splice(position % (order.length + 1), 0, undefined);
      }
      const bounds = order.flatMap((item, at) => (item == null ? [at] : []));
      const parts = order.map((item) => {
        if (item == null) return { abi: "size_t", type: "number" };
        const { access: mode, bound, pointer, space, type } = ranges[item]!;
        const name = `p${bounds[bound % bounds.length]!}`;
        return { abi: `${mode} ${pointer}${space}[${name}]`, type };
      });
      const source = [
        "// @oseo-ffi-version 2",
        '// @oseo-ffi-include "probe.h"',
        "// @oseo-ffi external",
        `// @oseo-ffi-abi (${parts.map((p) => p.abi)}) -> void`,
        `export function fn(${parts.map((p, i) => `p${i}: ${p.type}`)}): void;`,
      ].join("\n");
      const parsed = parseFfiDeclaration({
        sourceId: "fixture.ffi.d.ts",
        source,
      });
      assert.deepEqual(parsed.diagnostics, []);
      const { parameters } = parsed.declaration!.bindings[0]!;
      const records = parameters.map((p) => (p.kind === "range" ? p : null));
      for (const [at, item] of order.entries()) {
        const record = records[at];
        if (item == null || record == null) {
          assert.equal(item == null, record == null);
          continue;
        }
        const range = ranges[item]!;
        assert.equal(record.access, range.access);
        assert.equal(record.pointer, range.pointer);
        assert.equal(record.lengthIndex, bounds[range.bound % bounds.length]);
        assert.deepEqual(
          record.exclusive,
          records.flatMap((other, index) =>
            other != null && conflicts(record, other) ? [index] : [],
          ),
        );
      }
      const { source: adapter } = emitFfiAdapter(
        {
          abiVersion: "1",
          canonicalId: "fixture.ffi.js",
          declaration: parsed.declaration!,
          moduleIndex: 0,
          sourceHash: "property",
          trustedImporters: new Set(),
        },
        new Map([["probe.h", "probe.h"]]),
      );
      const types = order.map((item) => {
        if (item == null) return "size_t";
        const { access: mode, pointer } = ranges[item]!;
        const pointee = pointer === "bytes" ? "void" : "unsigned char";
        return `${mode === "in" ? "const " : ""}${pointee} *`;
      });
      assert.ok(
        adapter.includes(`void (*)(${types.join(", ")}): &external`),
        adapter,
      );
      // Each conflicting pair is compared exactly once.
      const pairs = records.flatMap((a, i) =>
        records
          .slice(i + 1)
          .filter((b) => a != null && b != null && conflicts(a, b)),
      );
      assert.equal(adapter.split(" == b").length - 1, pairs.length);
    }),
    {
      domain: "FFI byte range signatures",
      numRuns: 250,
      profile: "ffi-bytes-v2",
      seed: 0x6000b300,
      sizeLimit: `${maxRanges} ranges and 3 bounds`,
      timeLimitMilliseconds: 20_000,
    },
  );
});

/** What a buffer looks like when the calls begin. */
const states = ["plain", "detached", "resizable", "shared"] as const;
/** What the program passes for one operand. */
const forms = ["buffer", "view", "rest", "clamped", "data", "null"] as const;

interface Storage {
  readonly size: number;
  readonly state: (typeof states)[number];
}

interface Operand {
  readonly storage: number;
  readonly form: (typeof forms)[number];
  readonly offset: number;
  readonly length: number;
}

interface Call {
  readonly n: number;
  readonly input: number;
  readonly output: number;
  readonly state: number;
  readonly m: number;
}

interface Scenario {
  readonly collect: boolean;
  readonly storages: readonly Storage[];
  readonly operands: readonly Operand[];
  readonly calls: readonly Call[];
}

const program = `
import { callCount, exchange, nextNumber } from "./ranges.ffi.js";
const buffers = [];
const operands = [];
for (let count = nextNumber(); count > 0; count--) {
  const size = nextNumber();
  const state = nextNumber();
  const options = { maxByteLength: size + 4 };
  const buffer = state === 3 ? new SharedArrayBuffer(size)
    : state === 2 ? new ArrayBuffer(size, options)
    : new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < size; i++) {
    bytes[i] = 31 * buffers.length + 7 * i + 1;
  }
  buffers.push({ buffer, state });
}
for (let count = nextNumber(); count > 0; count--) {
  const { buffer } = buffers[nextNumber()];
  const form = nextNumber();
  const offset = nextNumber();
  const length = nextNumber();
  operands.push(
    form === 0 ? buffer
      : form === 1 ? new Uint8Array(buffer, offset, length)
      : form === 2 ? new Uint8Array(buffer, offset)
      : form === 3 ? new Uint8ClampedArray(buffer, offset, length)
      : form === 4 ? new DataView(buffer, offset, length)
      : null,
  );
}
for (const { buffer, state } of buffers) if (state === 1) buffer.transfer();
for (let count = nextNumber(); count > 0; count--) {
  const n = nextNumber();
  const input = operands[nextNumber()];
  const output = operands[nextNumber()];
  const state = operands[nextNumber()];
  const m = nextNumber();
  let line;
  try { line = String(exchange(n, input, output, state, m)); }
  catch (error) { line = error.name; }
  line += " " + callCount();
  for (const { buffer, state } of buffers) {
    line += "|";
    if (state === 1) continue;
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.length; i++) line += bytes[i] + ",";
  }
  console.log(line);
}
`;

const maxSize = large ? 24 : 12;
const weighted = <T>(first: T, rest: readonly T[]) =>
  fc.oneof(
    { weight: 12, arbitrary: fc.constant(first) },
    { weight: 1, arbitrary: fc.constantFrom(...rest) },
  );
const invalidSizes = fc.constantFrom(
  -1,
  0.5,
  2 ** 32,
  2 ** 32 + 1,
  Number.MAX_SAFE_INTEGER,
  2 ** 53,
  2 ** 64,
);

/**
 * Offsets favor multiples of one width and bounds favor that width, so
 * ranges of one buffer often touch, coincide, or overlap by a few bytes.
 * Empty bounds are common because an empty range conflicts with nothing.
 */
const scenarios: fc.Arbitrary<Scenario> = fc
  .record({
    storages: fc.array(
      fc.record({
        size: fc.oneof(
          { weight: 1, arbitrary: fc.nat(maxSize) },
          { weight: 3, arbitrary: fc.constant(maxSize) },
        ),
        state: weighted<Storage["state"]>("plain", states.slice(1)),
      }),
      { minLength: 1, maxLength: 3 },
    ),
    width: fc.integer({ min: 1, max: 4 }),
  })
  .chain(({ storages, width }) =>
    fc
      .array(
        fc
          .record({
            storage: fc.nat(storages.length - 1),
            form: fc.oneof(
              { weight: 4, arbitrary: fc.constant("buffer" as const) },
              { weight: 12, arbitrary: fc.constant("view" as const) },
              { weight: 6, arbitrary: fc.constant("rest" as const) },
              { weight: 1, arbitrary: fc.constantFrom(...forms.slice(3)) },
            ),
          })
          .chain(({ form, storage }) => {
            const limit = storages[storage]!.size;
            return fc
              .oneof(
                { weight: 1, arbitrary: fc.nat(limit) },
                {
                  weight: 3,
                  arbitrary: fc
                    .nat(Math.floor(limit / width))
                    .map((index) => index * width),
                },
              )
              .chain((offset) =>
                fc.record({
                  form: fc.constant(form),
                  storage: fc.constant(storage),
                  offset: fc.constant(offset),
                  length: fc.oneof(
                    { weight: 1, arbitrary: fc.nat(limit - offset) },
                    { weight: 2, arbitrary: fc.constant(limit - offset) },
                  ),
                }),
              );
          }),
        { minLength: 3, maxLength: 8 },
      )
      .chain((operands) => {
        const operand = fc.nat(operands.length - 1);
        const size = fc.oneof(
          { weight: 10, arbitrary: fc.constant(width) },
          { weight: 4, arbitrary: fc.constant(0) },
          { weight: 4, arbitrary: fc.nat(2 * width) },
          { weight: 3, arbitrary: fc.nat(maxSize + 1) },
          { weight: 1, arbitrary: invalidSizes },
        );
        return fc.record({
          // Forced collection dominates the run time of a scenario.
          collect: fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
          storages: fc.constant(storages),
          operands: fc.constant(operands),
          calls: fc.array(
            fc.record({
              n: size,
              input: operand,
              output: operand,
              state: operand,
              m: size,
            }),
            { minLength: 1, maxLength: large ? 12 : 8 },
          ),
        });
      }),
  );

/** Text protocol read by the program through the numeric provider. */
function encode({ calls, operands, storages }: Scenario): string {
  return [
    storages.length,
    ...storages.flatMap((s) => [s.size, states.indexOf(s.state)]),
    operands.length,
    ...operands.flatMap((o) => [
      o.storage,
      forms.indexOf(o.form),
      o.offset,
      o.length,
    ]),
    calls.length,
    ...calls.flatMap((c) => [c.n, c.input, c.output, c.state, c.m]),
  ].join(" ");
}

const invalidSize = (value: number): boolean =>
  !Number.isSafeInteger(value) || value < 0;

function invalidRange(scenario: Scenario, index: number): boolean {
  const { form, storage } = scenario.operands[index]!;
  return (
    !["buffer", "view", "rest"].includes(form) ||
    scenario.storages[storage]!.state !== "plain"
  );
}

interface Position {
  readonly storage: number;
  readonly at: number;
}

/** The borrowed bytes in order, or nothing when the bound exceeds them. */
function span(
  { operands, storages }: Scenario,
  index: number,
  bound: number,
): readonly Position[] | undefined {
  const { form, length, offset, storage } = operands[index]!;
  const start = form === "buffer" ? 0 : offset;
  const extent = form === "view" ? length : storages[storage]!.size - start;
  return bound > extent
    ? undefined
    : Array.from({ length: bound }, (_, i) => ({ storage, at: start + i }));
}

function disjoint(ranges: readonly (readonly Position[])[]): boolean {
  const keys = ranges.flat().map(({ at, storage }) => `${storage}:${at}`);
  return new Set(keys).size === keys.length;
}

/** The contract stated over byte positions, without addresses. */
function model(scenario: Scenario): readonly string[] {
  const { calls, storages } = scenario;
  const memory = storages.map((storage, index) =>
    Uint8Array.from({ length: storage.size }, (_, i) => 31 * index + 7 * i + 1),
  );
  let provided = 0;
  const evaluate = ({ input, m, n, output, state }: Call): string => {
    if (invalidSize(n)) return "RangeError";
    if ([input, output, state].some((i) => invalidRange(scenario, i))) {
      return "TypeError";
    }
    if (invalidSize(m)) return "RangeError";
    const read = span(scenario, input, n);
    const written = span(scenario, output, m);
    const updated = span(scenario, state, m);
    if (
      read == null ||
      written == null ||
      updated == null ||
      !disjoint([read, written, updated])
    ) {
      return "RangeError";
    }
    provided++;
    const sum = read.reduce((a, p) => a + memory[p.storage]![p.at]!, 0);
    for (const [i, { at, storage }] of written.entries()) {
      memory[storage]![at] = sum + 3 * i + 1;
    }
    for (const [i, { at, storage }] of updated.entries()) {
      memory[storage]![at]! ^= 0xa5 + i;
    }
    return String(sum);
  };
  return calls.map((call) => {
    const result = evaluate(call);
    const contents = memory.map((bytes, index) =>
      storages[index]!.state === "detached"
        ? ""
        : Array.from(bytes, (byte) => `${byte},`).join(""),
    );
    return [`${result} ${provided}`, ...contents].join("|");
  });
}

test(
  "native byte ranges match a model over byte positions",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    await withRangesProgram(program, (input, runtime) =>
      withNativeFixture(
        {
          backend: cBackend,
          host,
          input,
          operation: "execute",
          runtime,
          target: nativeTarget!,
          toolchain: nativeToolchain,
        },
        async ({ executablePath }) => {
          await assertAsyncProperty(
            "native FFI byte ranges",
            fc.asyncProperty(scenarios, async (scenario) => {
              const observed = await host.run({
                args: [],
                command: executablePath,
                cwd: process.cwd(),
                environment: {
                  variables: scenario.collect
                    ? { OSEO_GC_EVERY_SAFEPOINT: "1" }
                    : {},
                },
                input: encode(scenario),
              });
              assert.equal(observed.exitStatus, 0, observed.stderr);
              assert.deepEqual(
                observed.stdout.trimEnd().split("\n"),
                model(scenario),
              );
            }),
            {
              domain: "borrowed ranges across three buffers",
              numRuns: 250,
              profile: "ffi-bytes-v2",
              seed: 0x6000b301,
              sizeLimit: `3 buffers of ${maxSize} bytes, 8 operands`,
              timeLimitMilliseconds: 180_000,
            },
          );
        },
      ),
    );
  },
);

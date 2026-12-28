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
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { emitFfiAdapter } from "../packages/backend-c/src/index.ts";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { withNativeFixture } from "../packages/testkit/src/index.ts";
import {
  scalarCases,
  scalarDeclaration,
  scalarFixtures,
  scalarHost,
  scalarRegistration,
  withScalarInputs,
} from "./fixtures/ffi-scalars/fixture.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(scalarHost.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
const forced = { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } };
const parse = (source: string) =>
  parseFfiDeclaration({ sourceId: "probe.ffi.d.ts", source });

test("scalar descriptors enforce the version, carrier and C spellings", () => {
  for (const scalar of scalarCases.filter((c) => c.id !== "alias")) {
    const source = scalarDeclaration([scalar]);
    const checked = parse(source);
    assert.deepEqual(checked.diagnostics, [], scalar.abi);
    assert.equal(
      checked.declaration?.bindings[1]?.parameters[0]?.kind,
      "integer",
    );
    const other = scalar.carrier === "bigint" ? "number" : "bigint";
    for (const changed of [
      source.replace("version 2", "version 1"),
      source.replace(`value: ${scalar.carrier}`, `value: ${other}`),
      source.replace(`max0(): ${scalar.carrier}`, `max0(): ${other}`),
      source.replace(`-> ${scalar.abi}`, `-> ${scalar.abi} as unsupported`),
    ]) {
      assert.equal(parse(changed).declaration, undefined, changed);
    }
  }
  const alias = scalarCases.at(-1)!;
  assert.equal(parse(scalarDeclaration([alias])).declaration, undefined);
  for (const abi of ["float", "_Bool", "int8_t as bigint", "unsigned int *"]) {
    assert.equal(
      parse(scalarDeclaration([{ ...alias, abi }])).declaration,
      undefined,
    );
  }
});

test(
  "scalar limits reach the C provider with exact carriers",
  { skip },
  async () => {
    const args: string[] = [];
    const expected: string[] = [];
    const safe = BigInt(Number.MAX_SAFE_INTEGER);
    for (const [index, { bits, signed, carrier }] of scalarCases.entries()) {
      const half = 1n << BigInt(signed ? bits - 1 : bits);
      const min = signed ? -half : 0n;
      const max = half - 1n;
      const asResult = (value: bigint) =>
        carrier === "number" && (value < -safe || value > safe)
          ? "RangeError"
          : String(value);
      args.push(String(index), "limits", "");
      expected.push(`${asResult(min)} ${asResult(max)}`);

      const tag = carrier === "bigint" ? "b" : "n";
      // The BigInt carriers exercise exact C endpoints and one-past values.
      // The Number carriers also exercise the safe endpoints.
      const lo = carrier === "number" && min < -safe ? -safe : min;
      const hi = carrier === "number" && max > safe ? safe : max;
      for (const bound of [lo, hi, 0n]) {
        args.push(String(index), tag, String(bound));
        expected.push(`undefined 1 ${bound}`);
      }
      for (const edge of new Set([lo - 1n, hi + 1n, min - 1n, max + 1n])) {
        args.push(String(index), tag, String(edge));
        expected.push("RangeError 0 true");
      }
      for (const number of [
        "0.5",
        "-0.5",
        "NaN",
        "Infinity",
        "-Infinity",
        "-0",
      ]) {
        args.push(String(index), "n", number);
        expected.push(
          carrier === "bigint"
            ? "TypeError 0 true"
            : number === "-0"
              ? "undefined 1 0"
              : "RangeError 0 true",
        );
      }
      args.push(String(index), tag === "n" ? "b" : "n", "0");
      expected.push("TypeError 0 true");
    }
    await withScalarInputs(nativeTarget!.name, (inputs) =>
      withNativeFixture(
        {
          ...inputs,
          toolchain: nativeToolchain,
          operation: "execute",
          target: nativeTarget!,
          execution: { args, environment: forced },
        },
        (observed) =>
          assert.deepEqual(observed.stdout.trimEnd().split("\n"), expected),
      ),
    );
  },
);

test(
  "cross-links the scalar probe for static AArch64 Linux",
  { skip: crossSkip },
  async () => {
    const target = describeTarget("linux-aarch64-musl");
    await withScalarInputs(target.name, (inputs) =>
      withNativeFixture(
        { ...inputs, toolchain: nativeToolchain, operation: "compile", target },
        async ({ executablePath }) => {
          const image = await readFile(executablePath);
          assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
          assert.equal(image.readUInt16LE(18), 183);
          const tableOffset = Number(image.readBigUInt64LE(32));
          for (let i = 0; i < image.readUInt16LE(56); i++) {
            const type = image.readUInt32LE(
              tableOffset + i * image.readUInt16LE(54),
            );
            assert.ok(
              type !== 2 && type !== 3,
              "static ELF has no dynamic loader",
            );
          }
        },
      ),
    );
  },
);

test("prepared scalar adapters link cold and warm", { skip }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-ffi-scalar-archive-"));
  const url = (name: string) => pathToFileURL(join(directory, name));
  const declaration = scalarDeclaration(
    scalarCases.filter(
      ({ id, carrier }) => id === "u64" && carrier === "bigint",
    ),
  );
  const types = url("probe.ffi.d.ts");
  const entry = url("entry.ts");
  const compiledAdapters: string[] = [];
  const host = {
    ...scalarHost,
    run(request: Parameters<typeof scalarHost.run>[0]) {
      if (request.args.includes("-c")) {
        compiledAdapters.push(
          ...request.args.filter((arg) => arg.endsWith("internal_ffi_0.c")),
        );
      }
      return scalarHost.run(request);
    },
  };
  try {
    await writeFile(types, declaration);
    await writeFile(
      entry,
      [
        'import { put0, last0 } from "./probe.ffi.js";',
        "export function probe(value: bigint) { put0(value); return last0(); }",
      ].join("\n"),
    );
    const original = cRuntimeProvider.getRuntimeInput();
    const runtime = {
      getRuntimeInput: () => ({
        ...original,
        assets: [
          ...original.assets,
          {
            kind: "header" as const,
            name: "probe.h",
            url: new URL("probe.h", scalarFixtures),
          },
          {
            kind: "source" as const,
            name: "probe.c",
            url: new URL("probe.c", scalarFixtures),
          },
        ],
        generatedInputs: [
          {
            kind: "ffi-adapter" as const,
            name: "internal_ffi_0.c",
            moduleIndex: 0,
            url: types,
            logicalHeader: "probe.h",
            header: "probe.h",
            provider: "probe.c",
            trustedEntries: [entry.href],
          },
          {
            kind: "private-ffi-entry" as const,
            name: "entry.c",
            url: entry,
            exportName: "probe",
            symbol: "oseo_private_entry_ffi_scalars_probe",
          },
        ],
      }),
    };
    const prepare = () =>
      prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
    const prepared = await prepare();
    const source = await readFile(new URL("driver.c", scalarFixtures), "utf8");
    const run = () =>
      runNativeUnits(
        {
          sources: [{ source, sourceName: "driver.c" }],
          prebuiltObjectPaths: [],
        },
        "driver.c",
        host,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        { environment: forced },
        runtime,
      );
    const cold = await run();
    assert.equal(cold.exitStatus, 0, cold.stderr);
    assert.equal(compiledAdapters.length, 1);
    const warm = await run();
    assert.equal(warm.exitStatus, 0, warm.stderr);
    assert.equal(compiledAdapters.length, 1);
    await writeFile(types, declaration + "\n");
    await assert.rejects(run(), /generated runtime input/iu);
    assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "asserts scalar widths and typedef signedness with real target headers",
  { skip: crossSkip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-ffi-scalar-types-"));
    const header = await readFile(new URL("probe.h", scalarFixtures), "utf8");
    const headerPath = join(directory, "probe.h");
    try {
      const runtime = cRuntimeProvider.getRuntimeInput();
      await Promise.all(
        runtime.assets
          .filter((a) => a.kind === "header")
          .map((a) => copyFile(a.url, join(directory, a.name))),
      );
      const environment = await scalarHost.captureEnvironment!(
        nativeToolchain.environment!,
      );

      /* eslint-disable no-await-in-loop -- Each variant shares a stage. */
      for (const name of [
        "linux-x86_64-gnu",
        "linux-aarch64-musl",
        "macos-aarch64",
      ] as const) {
        const module = scalarRegistration(name);
        const adapter = emitFfiAdapter(
          module,
          new Map([["probe.h", "probe.h"]]),
        );
        const source = join(directory, adapter.name);
        await writeFile(source, adapter.source);
        const plan = nativeToolchain.createBuildPlan({
          generatedSourcePath: source,
          workingDirectory: directory,
          runtimeDirectory: directory,
          runtimeSourcePaths: [source],
          target: describeTarget(name),
          buildConfiguration: nativeBuildConfiguration,
          environment: environment!,
        });
        for (const width of ["int16_t", "uint16_t", "int32_t"] as const) {
          await writeFile(
            headerPath,
            header.replace("typedef int16_t", `typedef ${width}`),
          );
          const observation = await scalarHost.run(plan.requests[0]!);
          if (width === "int16_t") {
            assert.equal(
              observation.exitStatus,
              0,
              `${name}: ${observation.stderr}`,
            );
          } else {
            assert.notEqual(observation.exitStatus, 0, name);
            assert.match(
              observation.stderr,
              /FFI scalar width or signedness: probe_count_t/u,
            );
          }
        }
      }
      /* eslint-enable no-await-in-loop */
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

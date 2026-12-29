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
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parse } from "@babel/parser";

import {
  type NativeExecutionOptions,
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import {
  arithmeticRow,
  entryName,
  entrySymbol,
  fixture,
  host,
  observeBigIntArchive,
  withBigIntWorkspace,
} from "./ffi-probes/bigint/workspace.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { isObject } from "../tools/value-kinds.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const target = targetForExecutionHost(host.executionHost!);
const skip = target == null ? "requires a supported native host" : false;

// In this fixture each input can appear only in its parameter declaration
// and its view constructor. Generic C operators can otherwise dispatch to
// BigInt arithmetic without naming the BigInt helper in the emitted unit.
function assertScalarArithmetic(source: string): void {
  const { program, tokens } = parse(source, {
    sourceType: "module",
    plugins: ["typescript"],
    tokens: true,
  });
  const imports = program.body
    .filter((statement) => statement.type === "ImportDeclaration")
    .flatMap((declaration) => declaration.specifiers);
  let publicationImports = 0;
  for (const specifier of imports) {
    assert.ok(specifier.type === "ImportSpecifier");
    const imported =
      specifier.imported.type === "Identifier"
        ? specifier.imported.name
        : specifier.imported.value;
    if (imported === "publishBigInt") {
      publicationImports++;
      assert.equal(
        specifier.local.name,
        imported,
        "The fixture must import publication without an alias.",
      );
    }
  }
  assert.equal(publicationImports, 1);
  const lexemes =
    tokens?.flatMap(({ type, value, start, end }) => {
      if (!isObject(type)) return [];
      return [type.label === "name" ? String(value) : source.slice(start, end)];
    }) ?? [];
  const exported = program.body.find(
    (statement) => statement.type === "ExportNamedDeclaration",
  );
  assert.ok(exported?.declaration?.type === "FunctionDeclaration");
  const { body, params } = exported.declaration;
  assert.equal(params.length, 3);
  for (const parameter of params.slice(1)) {
    assert.ok(parameter.type === "Identifier");
    const operand = parameter.name;
    const occurrences = lexemes.flatMap((lexeme, index) =>
      lexeme === operand ? [index] : [],
    );
    assert.equal(
      occurrences.length,
      2,
      `The ${operand} operand must be used only to open a view.`,
    );
    const [declaration, use] = occurrences;
    assert.deepEqual(lexemes.slice(declaration!, declaration! + 3), [
      operand,
      ":",
      "bigint",
    ]);
    assert.deepEqual(lexemes.slice(use! - 2, use! + 2), [
      "openBigIntView",
      "(",
      operand,
      ")",
    ]);
  }

  const statements = body.body.flatMap((statement) =>
    statement.type === "IfStatement" &&
    statement.consequent.type === "BlockStatement"
      ? statement.consequent.body
      : [statement],
  );
  const returnedPublications = statements.filter(
    (statement) =>
      statement.type === "ReturnStatement" &&
      statement.argument?.type === "CallExpression" &&
      statement.argument.callee.type === "Identifier" &&
      statement.argument.callee.name === "publishBigInt",
  );
  const publishUses = lexemes.filter((lexeme) => lexeme === "publishBigInt");
  assert.equal(
    publishUses.length,
    returnedPublications.length + 1,
    "Each publication must be returned directly.",
  );
  assert.ok(returnedPublications.length >= 2);
}

test("the oracle refuses direct BigInt operand operations", async () => {
  const entry = await readFile(fixture("arithmetic.ts"), "utf8");
  assertScalarArithmetic(entry);
  for (const operator of ["+", "*"]) {
    const delegated = entry.replace(
      "if (multiply) {",
      `if (multiply) { return left ${operator} right;`,
    );
    assert.notEqual(delegated, entry);
    assert.throws(
      () => assertScalarArithmetic(delegated),
      /only to open a view/u,
    );
  }

  const aliased = entry
    .replace("left: bigint", "lhs: bigint")
    .replace("right: bigint", "rhs: bigint")
    .replace(
      "let a: symbol = openBigIntView(left);",
      `
      const left: bigint = lhs;
      const right: bigint = rhs;
      if (multiply && lhs === rhs) return lhs * rhs;
      let a: symbol = openBigIntView(left);
    `,
    );
  assert.match(aliased, /return lhs \* rhs/u);
  assert.throws(() => assertScalarArithmetic(aliased), /only to open a view/u);
});

test("the oracle refuses arithmetic on a published BigInt", async () => {
  const entry = await readFile(fixture("arithmetic.ts"), "utf8");
  const publish = "publishBigInt(output, length, aNegative !== bNegative)";
  for (const operator of ["+", "*"]) {
    const delegated = entry.replace(
      `return ${publish};`,
      `const value = ${publish}; return value ${operator} value;`,
    );
    assert.notEqual(delegated, entry);
    assert.throws(
      () => assertScalarArithmetic(delegated),
      /returned directly/u,
    );
  }

  const aliased = entry
    .replace(
      "  publishBigInt,",
      ["  publishBigInt,", '  "publishBigInt" as finish,'].join("\n"),
    )
    .replace(
      `return ${publish};`,
      `
      if (aLength === 1 && bigintLimbAt(a, 0) === 0) {
        const value = finish(output, length, false);
        return value * value;
      }
      return ${publish};
    `,
    );
  assert.match(aliased, /"publishBigInt" as finish/u);
  assert.match(aliased, /const value = finish\(/u);
  assert.throws(() => assertScalarArithmetic(aliased), /without an alias/u);
});

test(
  "the private arithmetic matches native and host BigInt",
  { skip },
  async () => {
    const [entry, driver] = await Promise.all([
      readFile(fixture("arithmetic.ts"), "utf8"),
      readFile(fixture("driver.c"), "utf8"),
    ]);
    const limb = (1n << 30n) - 1n;
    const many = (1n << 180n) - 1n;
    const full = (1n << 65536n) - 1n;
    const allLowLimbs = (1n << 65520n) - 1n;
    const signedPairs = [
      [limb, limb],
      [many, limb],
      [1n << 180n, many],
      [many, 1n << 180n],
      [0n, many],
    ].flatMap(([left, right]) => [
      [left!, right!],
      [-left!, right!],
      [left!, -right!],
      [-left!, -right!],
    ]);
    const rows = signedPairs.flatMap(([left, right]) => [
      arithmeticRow(false, left!, right!),
      arithmeticRow(true, left!, right!),
    ]);
    rows.push(
      arithmeticRow(false, 0n, 0n),
      arithmeticRow(true, 0n, 0n),
      arithmeticRow(false, allLowLimbs, 1n),
      arithmeticRow(false, full, -full),
      arithmeticRow(false, full, 1n),
      arithmeticRow(false, -full, -1n),
      arithmeticRow(true, full, -1n),
      arithmeticRow(true, full, 0n),
      arithmeticRow(true, full, 2n),
    );
    await withBigIntWorkspace(entry, "arithmetic", async (workspace) => {
      const { directory, input, runtime } = workspace;
      const archive = observeBigIntArchive(directory);
      const prepared = await prepareNativeRuntime(
        archive.host,
        nativeToolchain,
        target!,
        runtime,
        nativeBuildConfiguration,
      );
      const generated = prepared.assets.find(({ name }) => name === entryName);
      assert.ok(generated);
      assert.doesNotMatch(
        generated.contents,
        /\boseo_(?:internal_)?bigint_\w+\s*\(/u,
      );
      assert.match(generated.contents, /\boseo_private_bigint_publish\(/u);
      assert.match(generated.contents, /\boseo_private_lease_write\(/u);
      const run = (
        source: string,
        execution?: NativeExecutionOptions,
        provider = runtime,
      ) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          archive.host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          execution,
          provider,
        );
      const cold = await run(driver, {
        args: ["allocation-sweep"],
        input: rows.join(""),
        environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
      });
      assert.equal(
        cold.exitStatus,
        0,
        [cold.stderr, ...archive.failures].join("\n"),
      );
      assert.equal(
        cold.stdout,
        "allocation sweep ok\n" + "ok\n".repeat(rows.length),
      );
      assert.equal(archive.entryCompilations, 1);

      const warm = await run(driver, {
        input: arithmeticRow(true, many, limb),
      });
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "ok\n");
      assert.equal(archive.entryCompilations, 1);

      const program = join(directory, "program.js");
      await writeFile(program, "console.log(1n + 2n);\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        archive.host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      const standalone = await run(emitted.stdout);
      assert.equal(standalone.exitStatus, 0, standalone.stderr);
      assert.equal(standalone.stdout, "3\n");
      assert.equal(archive.entryCompilations, 1);

      const requests = archive.buildRequests;
      await assert.rejects(
        run(driver, undefined, {
          getRuntimeInput: () => ({
            ...input,
            ffiCapabilities: input.ffiCapabilities!.filter(
              ({ capability }) => capability.kind !== "lease",
            ),
          }),
        }),
        /capability registration/iu,
      );
      assert.equal(archive.buildRequests, requests);
    });
  },
);

test(
  "the private arithmetic links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    const [entry, driver] = await Promise.all([
      readFile(fixture("arithmetic.ts"), "utf8"),
      readFile(fixture("driver.c"), "utf8"),
    ]);
    await withBigIntWorkspace(
      entry,
      "arithmetic",
      async ({ runtime, directory }) => {
        const crossTarget = describeTarget("linux-aarch64-musl");
        const prepared = await prepareNativeRuntime(
          host,
          nativeToolchain,
          crossTarget,
          runtime,
          nativeBuildConfiguration,
        );
        const generatedSourcePath = join(directory, "driver.c");
        await writeFile(generatedSourcePath, driver);
        await Promise.all(
          prepared.assets.map(({ name, contents }) =>
            writeFile(join(directory, name), contents),
          ),
        );
        const plan = nativeToolchain.createBuildPlan({
          target: crossTarget,
          compilerPath: prepared.compilerPath,
          environment: prepared.toolchainEnvironment,
          buildConfiguration: nativeBuildConfiguration,
          workingDirectory: directory,
          generatedSourcePath,
          runtimeDirectory: directory,
          runtimeSourcePaths: prepared.assets
            .filter(({ kind }) => kind === "source")
            .map(({ name }) => join(directory, name)),
        });
        for (const request of plan.requests) {
          // eslint-disable-next-line no-await-in-loop -- Ordered build steps.
          const result = await host.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
        }
        const image = await readFile(plan.executablePath);
        assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
        assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
        const table = Number(image.readBigUInt64LE(32));
        for (let i = 0; i < image.readUInt16LE(56); i++) {
          const type = image.readUInt32LE(table + i * image.readUInt16LE(54));
          assert.notEqual(type, 2, "no PT_DYNAMIC");
          assert.notEqual(type, 3, "no PT_INTERP");
        }
        const symbols = elfSymbols(image);
        assert.ok(symbols.has(entrySymbol));
        assert.ok(symbols.has("oseo_private_bigint_publish"));
      },
    );
  },
);

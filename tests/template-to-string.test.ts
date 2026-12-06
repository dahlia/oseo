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
import process from "node:process";
import test from "node:test";

import { cBackend } from "../packages/backend-c/src/index.ts";
import {
  compileSource,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { babelFrontend } from "../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { withNativeFixture } from "../packages/testkit/src/index.ts";
import { nativeToolchain } from "./native-toolchain.ts";

const host = "Deno" in globalThis ? createDenoHost() : createNodeHost();
const nativeTarget = targetForExecutionHost(
  host.executionHost ?? {
    architecture: "unknown",
    operatingSystem: "unknown",
  },
);

test("a template with one substitution and empty text uses ToString", () => {
  for (const template of ["${value}", "\\\n${value}\\\n"]) {
    const compiled = compileSource(babelFrontend, {
      source: "const value = 42; console.log(`" + template + "`);",
      sourceId: "template-to-string.js",
    });
    assert.deepEqual(compiled.diagnostics, []);
    assert.ok(compiled.mir != null);
    const operations = compiled.mir.script.blocks.flatMap(
      (block) => block.operations,
    );
    const conversions = operations.filter(
      (operation) =>
        operation.kind === "unary" && operation.operator === "to-string",
    );
    assert.equal(conversions.length, 1);
    assert.ok(
      operations.some(
        (operation) =>
          operation.kind === "check-status" &&
          operation.arguments[0] === conversions[0]?.id,
      ),
    );
    assert.ok(
      operations.every(
        (operation) =>
          operation.constant?.kind !== "string" && operation.operator !== "+",
      ),
    );
    const emitted = cBackend.emit(compiled.mir).source;
    assert.equal(emitted.match(/\boseo_to_string\(/gu)?.length, 1);
    assert.doesNotMatch(emitted, /\boseo_add\(/u);
  }
});

test(
  "template coercion agrees with Node.js and Deno under forced collection",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    assert.ok(nativeTarget != null);
    const source = `
function render(value) { return \`\${value}\`; }
const text = "a" + "\\ud800";
console.log(render("").length, render(text).charCodeAt(1), render("𝄞"));
console.log(render(42), render(2.5), render(-0), render(9007199254740993n));

const calls = [];
const preferred = {
  toString() { calls.push("toString"); return "preferred"; },
  valueOf() { calls.push("valueOf"); return "default"; },
};
const fallback = {
  toString() { calls.push("toString"); return {}; },
  valueOf() { calls.push("valueOf"); return 17; },
};
function read(value) { calls.push("read"); return value; }
console.log(\`\${read(preferred)}\`, calls.join(","));
calls.length = 0;
console.log(render(fallback), calls.join(","));

const exotic = {
  [Symbol.toPrimitive](hint) { return hint; },
};
console.log(render(exotic));
try {
  render(Symbol("symbol"));
} catch (error) {
  console.log(error instanceof TypeError);
}
const thrown = {};
try {
  render({ toString() { throw thrown; }, valueOf() { return "wrong"; } });
} catch (error) {
  console.log(error === thrown);
}

function tag(parts, value) {
  console.log(parts.length, parts[0].length, parts.raw[1].length);
  return value;
}
calls.length = 0;
console.log(tag\`\${preferred}\` === preferred, calls.length);
console.log(\`plain\`, \`\`.length, \`left\${42}\`, \`\${42}right\`);
console.log(\`\${read(preferred)}\${read(fallback)}\`, calls.join(","));
`;
    const references = await Promise.all([
      host.run({ args: ["-e", source], command: "node", cwd: process.cwd() }),
      host.run({ args: ["eval", source], command: "deno", cwd: process.cwd() }),
    ]);
    for (const reference of references) {
      assert.equal(reference.exitStatus, 0, reference.stderr);
      assert.equal(reference.stderr, "");
    }
    assert.equal(references[0].stdout, references[1].stdout);

    for (const specialization of ["enabled", "disabled"] as const) {
      const compiled = compileSource(
        babelFrontend,
        { source, sourceId: "template-coercion.js" },
        { observeSpecialization: true, specialization },
      );
      assert.deepEqual(compiled.diagnostics, []);
      assert.ok(compiled.mir != null);
      // eslint-disable-next-line no-await-in-loop -- Serialize native builds.
      await withNativeFixture(
        {
          backend: cBackend,
          execution: {
            environment: {
              variables: { ...process.env, OSEO_GC_EVERY_SAFEPOINT: "1" },
            },
          },
          host,
          input: compiled.mir,
          operation: "execute",
          runtime: cRuntimeProvider,
          target: nativeTarget,
          toolchain: nativeToolchain,
        },
        (native) => {
          assert.equal(native.exitStatus, 0, native.stderr);
          assert.equal(native.stderr, "");
          assert.equal(native.stdout, references[0].stdout);
          assert.ok(native.counters != null);
          assert.ok(native.counters.collections > 0);
        },
      );
    }
  },
);

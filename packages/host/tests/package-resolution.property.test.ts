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

/* eslint-disable no-await-in-loop -- Requests share one build in order. */
import assert from "node:assert/strict";
import test from "node:test";

import fc from "fast-check";

import {
  exportsCase,
  importsCase,
  installCase,
  treeUrl,
  type ResolutionCase,
} from "../../../tests/fixtures/package-resolution/generators.ts";
import {
  hostOutcome,
  installedFormat,
  openResolver,
  refusals,
  resolveSpecifier,
} from "../../../tests/fixtures/package-resolution/host-resolver.ts";
import {
  adrConditions,
  oracleOutcome,
  withNodeOracle,
  type NodeOracle,
} from "../../../tests/fixtures/package-resolution/node-oracle.ts";
import { withTree } from "../../../tests/fixtures/package-resolution/trees.ts";
import {
  assertAsyncProperty,
  type PropertySuiteOptions,
} from "../../testkit/tests/property-support.ts";

type Limits = Pick<PropertySuiteOptions, "profile" | "timeLimitMilliseconds">;
const limits: Limits = {
  profile: "ADR 0033 installed package lookup against Node.js 24.22.3",
  timeLimitMilliseconds: 60_000,
};

/** Compare every request of a case with the pinned resolver. */
async function agreesWithNode(
  oracle: NodeOracle,
  { extraConditions, requests, tree }: ResolutionCase,
): Promise<void> {
  await withTree(tree, async (root) => {
    const resolution = openResolver(extraConditions);
    const conditions = adrConditions(extraConditions);
    assert.deepEqual(resolution.resolver.activeConditions, conditions);
    const answers = await oracle.resolve(
      requests.map(({ importer, specifier }) => ({
        conditions,
        importer: treeUrl(root, importer),
        specifier,
      })),
    );
    for (const [index, value] of requests.entries()) {
      const { hasInvalidSegment, importer, specifier } = value;
      const answer = answers[index]!;
      const result = await resolveSpecifier(
        resolution,
        treeUrl(root, importer),
        specifier,
      );
      const request = `${specifier} from ${importer}`;
      const outcome = await hostOutcome(result);
      const expected = oracleOutcome(answer);
      if (hasInvalidSegment === true && "failure" in expected) {
        assert.ok("failure" in outcome, request);
        continue;
      }
      assert.deepEqual(outcome, expected, request);
      if (answer.kind === "url") {
        const format = installedFormat(answer);
        assert.equal(result.observation?.format, format, request);
        const reasons = result.diagnostics.map(
          (finding) => finding.packageProvenance?.classification.reason ?? "",
        );
        const refusal = refusals[format];
        if (refusal == null) {
          assert.deepEqual(reasons, [], request);
          assert.notEqual(result.canonicalId, undefined, request);
        } else {
          assert.equal(reasons.length, 1, request);
          assert.ok(refusal.includes(reasons[0]!), request);
          assert.equal(result.canonicalId, undefined, request);
        }
      }
    }
  });
}

test("generated exports maps select what Node.js selects", async () => {
  await withNodeOracle((oracle) =>
    assertAsyncProperty(
      "exports maps select what Node.js selects",
      fc.asyncProperty(exportsCase, (value) => agreesWithNode(oracle, value)),
      {
        ...limits,
        domain: "exports maps with patterns, conditions, and target arrays",
        numRuns: 300,
        seed: 0x6000_a300,
        sizeLimit: "6 keys, 4 entries a level, 4 levels, 13 requests",
      },
    ),
  );
});

test("generated imports maps select what Node.js selects", async () => {
  await withNodeOracle((oracle) =>
    assertAsyncProperty(
      "imports maps select what Node.js selects",
      fc.asyncProperty(importsCase, (value) => agreesWithNode(oracle, value)),
      {
        ...limits,
        domain: "imports maps with local, external, and own-package targets",
        numRuns: 300,
        seed: 0x6000_a301,
        sizeLimit: "6 keys, 4 entries a level, 4 levels, 15 requests",
      },
    ),
  );
});

test("generated installs resolve as they do in Node.js", async () => {
  await withNodeOracle((oracle) =>
    assertAsyncProperty(
      "installs resolve as they do in Node.js",
      fc.asyncProperty(installCase, (value) => agreesWithNode(oracle, value)),
      {
        ...limits,
        domain: "nested and linked copies, legacy entries, and self-reference",
        numRuns: 150,
        seed: 0x6000_a302,
        sizeLimit: "3 names, 2 nested copies a level, 3 levels",
      },
    ),
  );
});

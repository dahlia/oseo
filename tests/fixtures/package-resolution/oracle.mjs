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

/**
 * Answers resolution requests with the running Node.js resolver.
 *
 * It reads one JSON array of requests per input line and writes one array of
 * answers per output line. `node-oracle.ts` is the client.
 */

import { registerHooks } from "node:module";
import { stdin, stdout, version } from "node:process";
import { createInterface } from "node:readline";

const pinned = "v24.22.3";
if (version !== pinned) {
  throw new Error(
    `The resolution oracle is Node.js ${pinned}, not ${version}.`,
  );
}

const scheme = "oseo-oracle:";
let question;
let answer;
let count = 0;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith(scheme)) return nextResolve(specifier, context);
    try {
      const { format, url } = nextResolve(question.specifier, {
        // Node.js uses its own defaults when a request names no conditions.
        ...(question.conditions == null
          ? null
          : { conditions: question.conditions }),
        // The default resolver caches by specifier, parent, and attributes,
        // but not by conditions. A unique attribute keeps every answer fresh.
        importAttributes: { [scheme]: String(count) },
        parentURL: question.importer,
      });
      answer = { format: format ?? null, kind: "url", url };
    } catch (error) {
      answer = {
        code: error.code ?? null,
        kind: "error",
        message: String(error.message),
        // Set only when a file, and not a package, was not found.
        ...(error.url == null ? null : { url: String(error.url) }),
      };
    }
    return { shortCircuit: true, url: "node:module" };
  },
});

for await (const line of createInterface({ input: stdin })) {
  const answers = JSON.parse(line).map((request) => {
    question = request;
    answer = undefined;
    count += 1;
    // A new specifier each time, so that no cache skips the hook.
    import.meta.resolve(`${scheme}${count}`);
    return answer;
  });
  stdout.write(`${JSON.stringify(answers)}\n`);
}

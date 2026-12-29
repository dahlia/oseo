// Stage two copies of the built packages that differ in the Math unit only:
//
//   node docs/evidence/scalar-math/adoption/stage.ts DIRECTORY
//
// DIRECTORY/ts holds the packages as built. DIRECTORY/c gets the C control,
// without the generated header. Each copy runs the public CLI with its own
// default runtime. Run `mise run build` first.
import assert from "node:assert/strict";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  controlDigest,
  controlSource,
  generatedHeader,
  sha256,
} from "../../../../tests/scalar-entry/math/control.ts";

const [, , directory] = process.argv;
assert.ok(directory);
const root = fileURLToPath(new URL("../../../../", import.meta.url));
for (const side of ["c", "ts"]) {
  const copy = join(directory, side);
  // eslint-disable-next-line no-await-in-loop -- One copy at a time.
  await mkdir(copy, { recursive: true });
  // eslint-disable-next-line no-await-in-loop -- One copy at a time.
  await cp(join(root, "packages"), join(copy, "packages"), {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => !/\/packages\/[^/]+\/tests$/u.test(path),
  });
  // eslint-disable-next-line no-await-in-loop -- One copy at a time.
  await symlink(join(root, "node_modules"), join(copy, "node_modules"));
}

const runtime = join(directory, "c/packages/runtime-c");
const control = await controlSource();
assert.equal(sha256(control), controlDigest);
await writeFile(join(runtime, "native/runtime_math.c"), control);
// Drop the generated header and its row in the bundled asset list.
const index = join(runtime, "dist/index.js");
const text = await readFile(index, "utf8");
const row = new RegExp(
  String.raw`\{\s*kind: "header",\s*name: "${generatedHeader}",` +
    String.raw`\s*url: new URL\("\.\./native/${generatedHeader}",` +
    String.raw` import\.meta\.url\)\s*\},?`,
  "gu",
);
const rows = text.match(row)?.length ?? 0;
const original = await readFile(
  join(directory, "ts/packages/runtime-c/native/runtime_math.c"),
  "utf8",
);
assert.equal(rows, original === control ? 0 : 1);
await writeFile(index, text.replace(row, ""));
await rm(join(runtime, "native", generatedHeader), { force: rows === 0 });

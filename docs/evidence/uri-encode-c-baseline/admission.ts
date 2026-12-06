// Replays the private-entry admission probe for the Encode body. Run from
// the repository root after `mise run build`:
//
//   mise exec -- node docs/evidence/uri-encode-c-baseline/admission.ts
//
// It compiles nothing natively and runs no generated code. As evidence
// tooling, it calls the CLI's internal generator directly, because the
// package exposes private-entry generation only through a composed runtime.

import { readFileSync } from "node:fs";

import { defaultComponents } from "../../../packages/cli/src/index.ts";
import * as privateRuntime from "../../../packages/cli/src/private-runtime.ts";

const fixtures = new URL(
  "../../../tests/fixtures/uri-encode-baseline/",
  import.meta.url,
);
const entryUrl = new URL("encode-entry.js", fixtures);
const admitted = readFileSync(entryUrl, "utf8");
const variants = {
  admitted,
  balanced: readFileSync(new URL("encode-entry-balanced.js", fixtures), "utf8"),
  "global URIError": admitted.replace(
    "return null;",
    'throw new URIError("unpaired surrogate");',
  ),
  "global String": admitted.replace("`${input}`", "String(input)"),
};

for (const [name, source] of Object.entries(variants)) {
  let c: string;
  try {
    c = privateRuntime.generatePrivateRuntimeEntry(
      defaultComponents.frontend,
      {
        exportName: "oseoPrivateUriEncode",
        kind: "private-entry",
        name: "uri_encode_entry.c",
        symbol: "oseo_private_entry_uri_encode",
        url: entryUrl,
      },
      source,
      "0".repeat(64),
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`${name}: refused: ${reason}`);
    continue;
  }
  // "charCodeAt" as the UTF-16 units of a generated property key.
  const key = "99, 104, 97, 114, 67, 111, 100, 101, 65, 116";
  const frame =
    /oseo_frame_enter\(context, OSEO_CALLABLE_FRAME_COST\((\d+)u\)\)/u;
  console.log(
    `${name}: admitted`,
    `bytes=${new TextEncoder().encode(c).length}`,
    `charCodeAt-keys=${c.split(key).length - 1}`,
    `dynamic-calls=${c.split("oseo_call_function(").length - 1}`,
    `to-string=${c.split("oseo_to_string(").length - 1}`,
    `frame-slots=${frame.exec(c)?.[1] ?? "none"}`,
  );
}

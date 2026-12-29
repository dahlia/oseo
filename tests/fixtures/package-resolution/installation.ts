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

import type { Installation, PackageCopy } from "./trees.ts";

/** An ESM package with one root export and exact dependency versions. */
function esmPackage(
  name: string,
  version: string,
  source: string,
  copy: Pick<PackageCopy, "dependencies"> & {
    readonly manifest?: PackageCopy["manifest"] | object;
  } = {},
): PackageCopy {
  return {
    ...(copy.dependencies == null ? null : { dependencies: copy.dependencies }),
    files: { "index.js": source },
    manifest: {
      name,
      version,
      type: "module",
      exports: "./index.js",
      ...copy.manifest,
    },
  };
}

const plugin = (host: string): PackageCopy =>
  esmPackage(
    "plugin",
    "1.0.0",
    'import { version } from "host";\nexport const host = version;\n',
    {
      dependencies: { host },
      manifest: { peerDependencies: { host: "*" } },
    },
  );

const side = (name: string, major: 1 | 2): PackageCopy =>
  esmPackage(
    name,
    "1.0.0",
    'import { version } from "host";\n' +
      'import { host } from "plugin";\n' +
      'import { version as shared } from "shared-fixture";\n' +
      `export const ${name} = [version, host, shared];\n`,
    {
      dependencies: {
        host: `host@${major}.0.0`,
        plugin: `plugin@1.0.0_host@${major}.0.0`,
        "shared-fixture": `shared-fixture@${major}.0.0`,
      },
      manifest: {
        dependencies: {
          host: `${major}.0.0`,
          plugin: "1.0.0",
          "shared-fixture": `${major}.0.0`,
        },
      },
    },
  );

const versioned = (name: string, version: string): PackageCopy =>
  esmPackage(name, version, `export const version = "${version}";\n`);

/**
 * Two versions of `shared-fixture` and `host`, and two copies of `plugin` 1.0.0
 * that differ only in the `host` they see. The keys are pnpm's directory
 * names, and the manifests declare what a real installer needs to reproduce
 * the layouts. A test needs `shared-fixture` to be absent from some places,
 * so no directory above the temporary one may be likely to hold it.
 */
export const diamond: Installation = {
  packages: {
    "@scope/util@1.0.0": esmPackage(
      "@scope/util",
      "1.0.0",
      'export { version } from "renamed";\n',
      {
        dependencies: { renamed: "shared-fixture@1.0.0" },
        manifest: { dependencies: { renamed: "npm:shared-fixture@1.0.0" } },
      },
    ),
    "host@1.0.0": versioned("host", "1.0.0"),
    "host@2.0.0": versioned("host", "2.0.0"),
    "left@1.0.0": side("left", 1),
    "plugin@1.0.0_host@1.0.0": plugin("host@1.0.0"),
    "plugin@1.0.0_host@2.0.0": plugin("host@2.0.0"),
    "right@1.0.0": side("right", 2),
    "shared-fixture@1.0.0": versioned("shared-fixture", "1.0.0"),
    "shared-fixture@2.0.0": versioned("shared-fixture", "2.0.0"),
  },
  project: {
    dependencies: {
      "@scope/util": "@scope/util@1.0.0",
      alias: "shared-fixture@2.0.0",
      left: "left@1.0.0",
      right: "right@1.0.0",
    },
    files: {
      "main.js":
        'import { version as util } from "@scope/util";\n' +
        'import { version as alias } from "alias";\n' +
        'import { left } from "left";\n' +
        'import { right } from "right";\n' +
        "console.log(util, alias, left, right);\n",
    },
    manifest: {
      name: "app",
      version: "1.0.0",
      private: true,
      type: "module",
      dependencies: {
        "@scope/util": "1.0.0",
        alias: "npm:shared-fixture@2.0.0",
        left: "1.0.0",
        right: "1.0.0",
      },
    },
  },
};

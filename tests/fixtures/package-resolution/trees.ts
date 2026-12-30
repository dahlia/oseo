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

/* eslint-disable no-await-in-loop -- Links follow the files they name. */
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize, posix } from "node:path";

/** A JSON value in a *package.json*. */
export type Json =
  | boolean
  | null
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/** Manifest fields. Key order is the order that resolvers visit. */
export interface Manifest {
  readonly [field: string]: Json;
}

/**
 * Files, links, and empty directories below one root. Paths use `/`, and a
 * link's target is relative to the directory that holds the link.
 */
export interface FileTree {
  readonly directories?: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
}

/** Write a tree below an existing directory. */
export async function writeTree(root: string, tree: FileTree): Promise<void> {
  const directories = new Set(tree.directories);
  for (const path of Object.keys({ ...tree.files, ...tree.links })) {
    directories.add(posix.dirname(path));
  }
  for (const path of directories) {
    await mkdir(join(root, path), { recursive: true });
  }
  await Promise.all(
    Object.entries(tree.files).map(([path, text]) =>
      writeFile(join(root, path), text),
    ),
  );
  for (const [path, target] of Object.entries(tree.links ?? {})) {
    // Windows needs the type. A link to a file has an extension here, and a
    // link to a package directory has none.
    const type = posix.extname(target) === "" ? "dir" : "file";
    // Deno writes the target as it is given, and Windows follows only "\\".
    await symlink(normalize(target), join(root, path), type);
  }
}

/** Write a tree below a real private directory, and remove it afterwards. */
export async function withTree<T>(
  tree: FileTree,
  use: (root: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-package-"));
  try {
    const root = await realpath(directory);
    await writeTree(root, tree);
    return await use(root);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

/** One package copy of an installation. */
export interface PackageCopy {
  /** Dependency aliases and the copies they lead to, peers included. */
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  /** `name` and `version` are required to install a package. */
  readonly manifest: Manifest & {
    readonly name: string;
    readonly peerDependencies?: Readonly<Record<string, string>>;
    readonly version: string;
  };
}

/**
 * What an installer was asked for, before it chose a layout. Each key in
 * `packages` names one copy. Equal versions with different peers have
 * different keys, as they have different directories in every layout.
 */
export interface Installation {
  readonly packages: Readonly<Record<string, PackageCopy>>;
  readonly project: Omit<PackageCopy, "manifest"> & {
    readonly manifest: Manifest;
  };
}

/** The layouts of npm's two install strategies and of pnpm. */
export type LayoutName = "npm-hoisted" | "npm-nested" | "pnpm";

function packageFiles(
  directory: string,
  { files, manifest }: Pick<Installation["project"], "files" | "manifest">,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries({
      ...files,
      "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
    }).map(([path, text]) => [posix.join(directory, path), text]),
  );
}

function copy(installation: Installation, key: string): PackageCopy {
  const found = installation.packages[key];
  if (found == null) throw new Error(`The installation lacks ${key}.`);
  return found;
}

/** A directory that can hold a *node_modules* directory. */
interface Placement {
  readonly children: Map<string, Placement>;
  readonly directory: string;
  readonly key: string | undefined;
  readonly parent: Placement | undefined;
}

/** Find the copy that a placed package sees under an alias. */
function visible(from: Placement, alias: string): Placement | undefined {
  let holder: Placement | undefined = from;
  while (holder != null) {
    const found = holder.children.get(alias);
    if (found != null) return found;
    holder = holder.parent;
  }
  return undefined;
}

/**
 * Place packages as npm does. Hoisting puts a copy in the highest directory
 * that another version does not block. Nesting keeps each copy below its
 * dependent and reuses only an ancestor's. npm compares names and versions,
 * so a hoisted package can find another peer than its key says.
 */
function npmTree(installation: Installation, hoist: boolean): FileTree {
  const root: Placement = {
    children: new Map(),
    directory: "",
    key: undefined,
    parent: undefined,
  };
  const placed = [root];
  const satisfies = (found: Placement | undefined, key: string): boolean => {
    if (found?.key == null) return false;
    const { manifest: actual } = copy(installation, found.key);
    const { manifest: wanted } = copy(installation, key);
    return actual.name === wanted.name && actual.version === wanted.version;
  };
  // The list grows while it is walked, which places packages breadth first.
  for (const dependent of placed) {
    const { dependencies = {} } =
      dependent.key == null
        ? installation.project
        : copy(installation, dependent.key);
    for (const [alias, key] of Object.entries(dependencies)) {
      if (satisfies(visible(dependent, alias), key)) continue;
      let holder = dependent;
      while (
        hoist &&
        holder.parent != null &&
        !holder.parent.children.has(alias)
      ) {
        holder = holder.parent;
      }
      const placement: Placement = {
        children: new Map(),
        directory: posix.join(holder.directory, "node_modules", alias),
        key,
        parent: holder,
      };
      holder.children.set(alias, placement);
      placed.push(placement);
    }
  }
  const files = packageFiles("", installation.project);
  for (const placement of placed) {
    if (placement.key == null) continue;
    const { dependencies = {}, ...contents } = copy(
      installation,
      placement.key,
    );
    const peers = contents.manifest.peerDependencies;
    for (const [alias, key] of Object.entries(dependencies)) {
      const found = visible(placement, alias);
      const isPeer = peers != null && Object.hasOwn(peers, alias);
      if (isPeer ? found == null : !satisfies(found, key)) {
        throw new Error(`${placement.directory} does not see ${key}.`);
      }
    }
    Object.assign(files, packageFiles(placement.directory, contents));
  }
  return { files };
}

/**
 * Place packages as pnpm does. Each copy has one real directory in the
 * virtual store, with links to its dependencies beside it. The project sees
 * only its own dependencies. pnpm also links one copy under every other alias
 * into *.pnpm/node_modules*, where any stored package can find it.
 */
function pnpmTree(installation: Installation): FileTree {
  const store = "node_modules/.pnpm";
  const files = packageFiles("", installation.project);
  const links: Record<string, string> = {};
  const realDirectory = (key: string): string =>
    posix.join(
      store,
      key.replaceAll("/", "+"),
      "node_modules",
      copy(installation, key).manifest.name,
    );
  const link = (path: string, key: string): void => {
    links[path] ??= posix.relative(posix.dirname(path), realDirectory(key));
  };
  const { dependencies: direct = {} } = installation.project;
  for (const [alias, key] of Object.entries(direct)) {
    link(posix.join("node_modules", alias), key);
  }
  for (const [key, { dependencies = {}, ...contents }] of Object.entries(
    installation.packages,
  )) {
    const directory = realDirectory(key);
    Object.assign(files, packageFiles(directory, contents));
    const siblings = directory.slice(0, -contents.manifest.name.length);
    for (const [alias, dependency] of Object.entries(dependencies)) {
      link(posix.join(siblings, alias), dependency);
      if (!Object.hasOwn(direct, alias)) {
        link(posix.join(store, "node_modules", alias), dependency);
      }
    }
  }
  return { files, links };
}

/** Lay out an installation as one of the supported tools does. */
export function layOut(
  installation: Installation,
  layout: LayoutName,
): FileTree {
  return layout === "pnpm"
    ? pnpmTree(installation)
    : npmTree(installation, layout === "npm-hoisted");
}

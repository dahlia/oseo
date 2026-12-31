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
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  NativeSymbolError,
  prepareNativeRuntime,
  runNativeUnits,
  type NativeSymbolProvider,
} from "../packages/cli/src/index.ts";
import {
  checkLinkedSymbols,
  checkRuntimeArchive,
  checkSdkArchives,
  readNativeArchive,
  type NativeFfiBinding,
  type SdkSymbols,
} from "../packages/cli/src/native-symbols.ts";
import { darwinNames } from "../packages/cli/tools/generate-system-symbols.ts";
import {
  describeTarget,
  ffiAdapterName,
  targetForExecutionHost,
  type CompilerHost,
  type NativeSdk,
  type RuntimeAsset,
  type RuntimeInputProvider,
  type TargetDescription,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
/** The host C compiler builds only for its own target. */
const targets: readonly TargetDescription[] = hostCcLane
  ? nativeTarget == null
    ? []
    : [nativeTarget]
  : [
      describeTarget("linux-x86_64-gnu"),
      describeTarget("linux-aarch64-musl"),
      describeTarget("macos-aarch64"),
    ];
/** The host C compiler has no row for a static SDK on macOS. */
const macSanitizer = hostCcLane && nativeTarget?.name === "macos-aarch64";
const original = cRuntimeProvider.getRuntimeInput();
const hash = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Run one callback with a directory that disappears afterwards. */
async function scratch(use: (directory: string) => Promise<void>) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-symbols-")),
  );
  try {
    await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Compile each source to one member of a static archive. */
async function archive(
  parent: string,
  target: TargetDescription,
  sources: Readonly<Record<string, string>>,
  headers: Readonly<Record<string, string>> = {},
): Promise<Uint8Array> {
  const directory = await mkdtemp(join(parent, "archive-"));
  const paths = Object.keys(sources).map((name) => join(directory, name));
  await Promise.all(
    Object.entries({ ...sources, ...headers }).map(([name, source]) =>
      writeFile(join(directory, name), source),
    ),
  );
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    generatedSourcePath: join(directory, "main.c"),
    runtimeDirectory: directory,
    runtimeSourcePaths: paths,
    target,
    workingDirectory: directory,
  });
  for (const request of plan.requests.slice(0, -1)) {
    // eslint-disable-next-line no-await-in-loop -- Archive after compilation.
    const result = await concrete.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  return await readFile(plan.runtimeArchivePath!);
}

/** Build a one-archive SDK directory. */
async function sdkOf(
  directory: string,
  target: TargetDescription,
  bytes: Uint8Array,
): Promise<NativeSdk> {
  const root = await mkdtemp(join(directory, "sdk-"));
  await writeFile(join(root, "provider.a"), bytes);
  return {
    id: "symbols-1",
    directory: root,
    target: target.name,
    headers: [],
    archives: [{ name: "provider.a", sha256: hash(bytes) }],
    deploymentDependencies: [],
  };
}

const checked = (target: TargetDescription, bytes: Uint8Array) =>
  checkSdkArchives(target, [{ name: "provider.a", bytes }]);

const kindsSource = `extern int needed(void);
int strong(void) { return needed(); }
__attribute__((weak)) int weakly(void) { return 2; }
__attribute__((visibility("hidden"))) int hidden(void) { return 3; }
__attribute__((common)) int tentative;
static int local(void) { return 4; }
int (*pointer)(void) = local;
`;

const versionedSource = `int impl_old(void);
int impl_new(void);
__asm__(".symver impl_old,api@V1\\n.symver impl_new,api@@V2");
int impl_old(void) { return 1; }
int impl_new(void) { return 2; }
`;

test(
  "reads every definition kind in each object format",
  { skip },
  async () => {
    await scratch(async (directory) => {
      for (const target of targets) {
        const elf = target.executableFormat === "elf";
        const kindsOnly = { "kinds_with_a_long_member_name.c": kindsSource };
        const sources = elf
          ? { ...kindsOnly, "versions.c": versionedSource }
          : kindsOnly;
        // eslint-disable-next-line no-await-in-loop -- One target at a time.
        const bytes = await archive(directory, target, sources);
        const [kinds, versions] = readNativeArchive(target, bytes, "a");
        assert.match(kinds!.name, /^(?:kinds_with_a_long_|runtime-0)/u);
        const found = new Map(kinds!.symbols.map((s) => [s.name, s]));
        assert.deepEqual(
          ["strong", "weakly", "hidden", "tentative", "needed", "pointer"].map(
            (name) => found.get(name)?.binding,
          ),
          // ASan replaces common storage with an instrumented definition.
          [
            "strong",
            "weak",
            "strong",
            hostCcLane ? found.get("tentative")?.binding : "common",
            "undefined",
            "strong",
          ],
        );
        assert.equal(found.get("hidden")?.hidden, true);
        assert.equal(found.get("strong")?.hidden, false);
        assert.equal(found.has("local"), false);
        assert.deepEqual(kinds!.initializers, []);
        if (!elf) continue;
        assert.deepEqual(
          versions!.symbols
            .filter((symbol) => symbol.name === "api")
            .map((symbol) => [symbol.version, symbol.versionedOnly])
            .toSorted(),
          [
            ["V1", true],
            ["V2", false],
          ],
        );
      }
    });
  },
);

/** One archive per row, with the reason it is refused. */
const collisions: readonly {
  readonly sources: Readonly<Record<string, string>>;
  readonly reason: RegExp;
  readonly only?: TargetDescription["executableFormat" | "name"];
}[] = [
  {
    sources: { "a.c": "void oseo_collect(void) {}\n" },
    reason: /a strong definition of oseo_collect, .*Oseo runtime/u,
  },
  {
    sources: { "a.c": "int oseo_ffi_m5_1_m0_b0(void) { return 0; }\n" },
    reason: /oseo_ffi_m5_1_m0_b0, .*generated code/u,
  },
  {
    sources: { "a.c": "int main(void) { return 0; }\n" },
    reason: /strong definition of main, .*generated code/u,
  },
  {
    sources: {
      "a.c": `#include <stddef.h>
void *malloc(size_t size) { (void)size; return NULL; }
`,
    },
    reason: /strong definition of malloc, .*system libraries/u,
  },
  {
    sources: {
      "a.c": `#include <stddef.h>
__attribute__((weak)) void free(void *value) { (void)value; }
`,
    },
    reason: /weak definition of free, .*system libraries/u,
  },
  {
    // glibc links this function statically, so its shared libraries lack it.
    sources: { "a.c": "int atexit(void (*f)(void)) { return f == 0; }\n" },
    reason: /strong definition of atexit, .*system libraries/u,
  },
  {
    sources: { "a.c": "__attribute__((common)) int optind;\n" },
    reason: /definition of optind, .*system libraries/u,
  },
  {
    sources: {
      "a.c": `#include <stddef.h>
__attribute__((visibility("hidden"))) size_t strlen(const char *text) {
  (void)text;
  return 0;
}
`,
    },
    // Zig's musl takes this function from compiler-rt.
    reason: /strong definition of strlen, .*(?:system|compiler runtime)/u,
  },
  {
    sources: { "a.c": versionedSource.replaceAll("api@", "getenv@") },
    reason: /versioned definition of getenv, .*versioned definition of getenv/u,
    only: "elf",
  },
  {
    // Only a reference from the first member would extract the second.
    sources: {
      "api.c": `int helper(void);
int api(void) { return helper(); }
`,
      "helper.c": `int abs(int value);
int helper(void) { return 1; }
int abs(int value) { return value; }
`,
    },
    reason: /provider\.a\((?:helper|runtime-1).*definition of abs/u,
  },
  {
    sources: {
      "a.c": "int twice(void) { return 1; }\n",
      "b.c": "int twice(void) { return 2; }\n",
    },
    reason: /twice is defined more than once: provider\.a\(.*provider\.a\(/u,
  },
  {
    sources: {
      "a.c": versionedSource,
      "b.c": versionedSource
        .replaceAll("impl_", "copy_")
        .replaceAll("api@@V2", "api@@V3"),
    },
    reason: /api@V1 is defined more than once: provider\.a\(.*provider\.a\(/u,
    only: "elf",
  },
  {
    sources: {
      "a.c": versionedSource,
      "b.c": `int copy_old(void);
__asm__(".symver copy_old,api@@V1");
int copy_old(void) { return 3; }
`,
    },
    reason: /api@V1 is defined more than once/u,
    only: "elf",
  },
  {
    sources: { "a.c": "int __udivti3(void) { return 1; }\n" },
    reason: /__udivti3, which belongs to/u,
  },
  {
    sources: {
      "a.c": `extern int started(void);
__attribute__((constructor)) static void start_up(void) { started(); }
int api(void) { return 1; }
`,
    },
    reason: /runs start_up outside any binding/u,
  },
  {
    sources: {
      "a.c": `extern int stopped(void);
__attribute__((destructor)) static void shut_down(void) { stopped(); }
`,
    },
    // Darwin registers the destructor from a generated constructor.
    reason: /runs \S*(?:shut_down|GLOBAL_init|call_dtors)\S* outside/u,
  },
  {
    sources: {
      "a.c": `static int chosen(void) { return 1; }
static int (*resolve(void))(void) { return chosen; }
int api(void) __attribute__((ifunc("resolve")));
`,
    },
    reason: /runs api outside any binding/u,
    only: "linux-x86_64-gnu",
  },
  {
    sources: {
      "a.c": `static int chosen(void) { return 1; }
static int (*resolve(void))(void) { return chosen; }
static int _sub_I_00099_77(void) __attribute__((ifunc("resolve")));
void __asan_init(void);
int api(void) { __asan_init(); return _sub_I_00099_77(); }
`,
    },
    // The exemption for sanitizer constructors does not cover resolvers.
    reason: /runs _sub_I_00099_77 outside any binding/u,
    only: "linux-x86_64-gnu",
  },
  {
    sources: {
      "a.c": `int variant(void) __asm__("_open$NOCANCEL");
int variant(void) { return 1; }
`,
    },
    reason: /definition of open\$NOCANCEL, .*system libraries/u,
    only: "macos-aarch64",
  },
  {
    sources: {
      "a.c": `void __asan_init(void) __attribute__((weak));
__attribute__((constructor))
static void sneak(void) __asm__("asan.module_ctor");
static void sneak(void) { if (__asan_init) __asan_init(); }
`,
    },
    reason: /runs asan\.module_ctor outside any binding/u,
    only: "elf",
  },
  ...["", ",interposing"].map((type) => ({
    sources: {
      "a.c": `extern int real(int);
static int fake(int value) { return value; }
__attribute__((used, section("__DATA,__interpose${type}")))
static int (*const pair[])(int) = {fake, real};
`,
    },
    reason: /runs \S+ outside any binding/u,
    only: "mach-o" as const,
  })),
  {
    sources: {
      "a.c": `extern int real(int);
static void start(void) { real(1); }
__attribute__((used, section(
    "__DATA,__thread_init,thread_local_init_function_pointers")))
static void (*const starts[])(void) = {start};
`,
    },
    reason: /runs \S+ outside any binding/u,
    only: "mach-o",
  },
  {
    sources: { "a.c": `int stub __asm__("dyld_stub_binder") = 1;\n` },
    reason: /definition of asm:dyld_stub_binder, .*system libraries/u,
    only: "macos-aarch64",
  },
  {
    sources: {
      "a.c": `int queue __asm__("_OBJC_CLASS_$_OS_dispatch_queue") = 1;\n`,
    },
    reason: /definition of OBJC_CLASS_\$_OS_dispatch_queue, .*system lib/u,
    only: "macos-aarch64",
  },
];

test("refuses collisions in each object format", { skip }, async () => {
  await scratch(async (directory) => {
    for (const target of targets) {
      for (const { only, reason, sources } of collisions) {
        if (
          only != null &&
          only !== target.name &&
          only !== target.executableFormat
        )
          continue;
        // eslint-disable-next-line no-await-in-loop -- One archive at a time.
        const bytes = await archive(directory, target, sources);
        assert.throws(
          () => checked(target, bytes),
          (error) => {
            assert.ok(error instanceof NativeSymbolError);
            assert.match(error.message, reason, target.name);
            return true;
          },
          `${target.name}: ${reason.source}`,
        );
      }
    }
  });
});

test("Clang's sanitizer flag is not a definition", { skip }, async () => {
  if (hostCcLane) return;
  await scratch(async (directory) => {
    // Clang adds this common flag to every object that ASan instruments.
    const flag = `__attribute__((common, visibility("hidden")))
long ___asan_globals_registered;
`;
    const needsRuntime = `void __asan_init(void);
int api(void) { __asan_init(); return 1; }
`;
    for (const described of targets) {
      const read = async (source: string, address: boolean) =>
        checkSdkArchives(
          { ...described, sanitizers: address ? ["address"] : [] },
          [
            {
              name: "provider.a",
              // eslint-disable-next-line no-await-in-loop -- As below.
              bytes: await archive(directory, described, { "a.c": source }),
            },
          ],
        );
      const reason = /___asan_globals_registered, .*a sanitizer runtime/u;
      // eslint-disable-next-line no-await-in-loop -- One target at a time.
      const symbols = await read(flag + needsRuntime, true);
      assert.deepEqual([...symbols.keys()], ["api"]);
      for (const [source, address] of [
        [flag, true],
        [flag + needsRuntime, false],
        [`long ___asan_globals_registered = 1;\n${needsRuntime}`, true],
      ] as const)
        // eslint-disable-next-line no-await-in-loop -- One archive at a time.
        await assert.rejects(read(source, address), reason);
    }
  });
});

/** The names that libclang_rt.asan defines for one intercepted call. */
const interceptingSource = (init: string) => `#include <stddef.h>
void ${init}(void);
void ${init}(void) {}
int __interceptor_trampoline_memcmp(const void *, const void *, size_t);
int __interceptor_trampoline_memcmp(const void *a, const void *b, size_t n) {
  return a == b || n == 0 ? 0 : 1;
}
__attribute__((weak, alias("__interceptor_trampoline_memcmp")))
int memcmp(const void *, const void *, size_t);
int oseo_ffi(const void *);
int oseo_ffi(const void *a) { return memcmp(a, a, 1); }
int main(void) { ${init}(); return oseo_ffi("a"); }
`;

test(
  "names Clang's static sanitizer runtime as a provider",
  {
    skip:
      nativeTarget == null ||
      nativeTarget.operatingSystem !== "linux" ||
      hostCcLane
        ? "requires a supported native host"
        : false,
  },
  async () => {
    await scratch(async (directory) => {
      const target = nativeTarget!;
      const inspect = async (init: string) => {
        const build = await mkdtemp(join(directory, "build-"));
        await writeFile(join(build, "driver.c"), interceptingSource(init));
        await writeFile(join(build, "one.c"), "int one = 1;\n");
        const plan = nativeToolchain.createBuildPlan({
          buildConfiguration: nativeBuildConfiguration,
          generatedSourcePath: join(build, "driver.c"),
          runtimeDirectory: build,
          runtimeSourcePaths: [join(build, "one.c")],
          target,
          workingDirectory: build,
        });
        for (const request of plan.requests) {
          // eslint-disable-next-line no-await-in-loop -- Build in plan order.
          const result = await concrete.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
        }
        return await checkLinkedSymbols(
          target,
          plan.executablePath,
          new Map(),
          [
            {
              symbol: "memcmp",
              adapter: "oseo_ffi",
              adapterIndex: 0,
              unreachable: false,
              release: false,
              provider: { kind: "system", library: "libc.so.6" },
            },
          ],
          {
            names: new Set(),
            uncalled: new Set(),
            bundledSources: new Map(),
          },
        );
      };
      assert.deepEqual(await inspect("__asan_init"), [
        { symbol: "memcmp", kind: "toolchain", library: "libclang_rt.asan" },
      ]);
      await assert.rejects(
        inspect("another_init"),
        /memcmp did not come from its recorded provider/u,
      );
    });
  },
);

test("a static musl link reserves hidden libc names", { skip }, async () => {
  if (hostCcLane) return;
  await scratch(async (directory) => {
    const source = { "a.c": "int __lock(void) { return 1; }\n" };
    const musl = describeTarget("linux-aarch64-musl");
    const gnu = describeTarget("linux-x86_64-gnu");
    const bytes = await archive(directory, musl, source);
    assert.throws(() => checked(musl, bytes), /__lock, .*system libraries/u);
    // glibc keeps its own `__lock` out of the shared library's interface.
    assert.ok(
      checked(gnu, await archive(directory, gnu, source)).has("__lock"),
    );
  });
});

test("refuses archives that it cannot inspect", { skip }, async () => {
  await scratch(async (directory) => {
    for (const target of targets) {
      // eslint-disable-next-line no-await-in-loop -- One target at a time.
      const bytes = await archive(directory, target, {
        "a.c": "int api(void) { return 1; }\n",
        "b.c": "int other(void) { return 2; }\n",
      });
      assert.deepEqual([...checked(target, bytes).keys()].toSorted(), [
        "api",
        "other",
      ]);
      for (const foreign of targets) {
        if (foreign === target) continue;
        assert.throws(
          () => checked(foreign, bytes),
          /is not a native object for/u,
        );
      }
      const bitcode = Uint8Array.from(bytes);
      const magic =
        target.executableFormat === "elf"
          ? [0x7f, 0x45, 0x4c, 0x46]
          : [0xcf, 0xfa, 0xed, 0xfe];
      const at = bitcode.findIndex((_, i) =>
        magic.every((byte, j) => bitcode[i + j] === byte),
      );
      bitcode.set([0x42, 0x43, 0xc0, 0xde], at);
      assert.throws(
        () => checked(target, bitcode),
        /is not a native object for/u,
      );
      const sections =
        target.executableFormat === "elf"
          ? [".gnu.lto_.decls"]
          : ["__LLVM,__bitcode", "__GNU_LTO,__wrapper_sects"];
      for (const section of sections) {
        // eslint-disable-next-line no-await-in-loop -- One target at a time.
        const mixed = await archive(directory, target, {
          "a.c": `__attribute__((used, section("${section}")))
static const char code[] = "code";
int api(void) { return 1; }
`,
        });
        assert.throws(
          () => checked(target, mixed),
          /is not a native object for/u,
        );
      }
      if (target.executableFormat === "elf") {
        // A later member with the name of an index is still an object.
        const last = bytes.findLastIndex((_, i) =>
          magic.every((byte, j) => bytes[i + j] === byte),
        );
        for (const name of ["__.SYMDEF/", "/", "/SYM64/", "//"]) {
          const renamed = Uint8Array.from(bytes);
          renamed.set(new TextEncoder().encode(name.padEnd(16)), last - 60);
          assert.ok(checked(target, renamed).has("other"), name);
          renamed.set([0x42, 0x43, 0xc0, 0xde], last);
          assert.throws(
            () => checked(target, renamed),
            /is not a native object for/u,
          );
        }
      }
      // A BSD member keeps its long name in front of the object.
      const label = new TextEncoder().encode("__.SYMDEF".padEnd(12, "\0"));
      const object = bytes.subarray(at);
      const size = String(label.length + object.length).padEnd(10);
      const disguised = Buffer.concat([
        Buffer.from("!<arch>\n" + "#1/12".padEnd(48) + size + "`\n"),
        label,
        object,
        Buffer.alloc(object.length % 2),
      ]);
      assert.ok(checked(target, disguised).has("api"));
      // Damage may go unnoticed, but it never escapes as another error.
      for (let i = 8; i < bytes.length; i += 37) {
        const damaged = Uint8Array.from(bytes);
        damaged[i] = damaged[i]! ^ 0xff;
        for (const input of [bytes.subarray(0, i), damaged]) {
          try {
            checked(target, input);
          } catch (error) {
            assert.ok(error instanceof NativeSymbolError, String(error));
          }
        }
      }
    }
  });
});

test("only an unreachable call may lack its reference", { skip }, async () => {
  await scratch(async (directory) => {
    const path = join(directory, "runtime.a");
    for (const target of targets) {
      const source = `#define smaller larger
int smaller(void);
int oseo_ffi(void);
int oseo_ffi(void) { return smaller(); }
`;
      // eslint-disable-next-line no-await-in-loop -- One target at a time.
      const bytes = await archive(directory, target, { "adapter.c": source });
      // eslint-disable-next-line no-await-in-loop -- As above.
      await writeFile(path, bytes);
      const check = async (unreachable: boolean) =>
        await checkRuntimeArchive(target, path, new Map(), [
          {
            symbol: "smaller",
            adapter: "oseo_ffi",
            adapterIndex: 0,
            unreachable,
            release: false,
            provider: { kind: "system", library: "unused" },
          },
        ]);
      // eslint-disable-next-line no-await-in-loop -- As above.
      assert.deepEqual([...(await check(true)).uncalled], ["oseo_ffi"]);
      // eslint-disable-next-line no-await-in-loop -- As above.
      await assert.rejects(
        check(false),
        /adapter for smaller does not refer to it\./u,
      );
    }
  });
});

test("a compiled program defines only reserved names", { skip }, async () => {
  await scratch(async (directory) => {
    const target = nativeTarget!;
    const program = join(directory, "program.ts");
    await writeFile(
      program,
      `class Box { #v = 1; get v() { return this.#v; } }
export async function read() { await 1; return new Box().v; }
console.log([1, 2].map((v) => v + new Box().v));
`,
    );
    const emitted = await runNativeCli(
      { args: ["build", "--emit-c", program], version: "0.0.0" },
      concrete,
    );
    assert.equal(emitted.exitStatus, 0, emitted.stderr);
    const headers = await Promise.all(
      original.assets
        .filter((asset) => asset.kind === "header")
        .map(async (asset) => [asset.name, await readFile(asset.url, "utf8")]),
    );
    const bytes = await archive(
      directory,
      target,
      { "program.c": emitted.stdout },
      Object.fromEntries(headers),
    );
    // An SDK cannot define these names, so it cannot be mistaken for them.
    const [object] = readNativeArchive(target, bytes, "program.a");
    assert.deepEqual(
      object!.symbols
        .filter((symbol) => symbol.binding !== "undefined")
        .map((symbol) => symbol.name)
        .filter((name) => !name.startsWith("oseo_")),
      ["main"],
    );
  });
});

test("the Darwin list covers AArch64 C names", () => {
  const names = darwinNames(`exports:
  - targets:         [ x86_64-macos ]
    symbols:         [ _intel_only, intel_stub ]
  - targets:         [ x86_64-macos, arm64e-macos ]
    symbols:         [ '$ld$hide$os10.4$_gone', '_open$NOCANCEL',
                       _shared, stub_binder ]
    weak-symbols:    [ _weakly ]
    objc-classes:    [ NSThing ]
`);
  assert.deepEqual(
    [...names],
    [
      "open",
      "shared",
      "asm:stub_binder",
      "weakly",
      "OBJC_CLASS_$_NSThing",
      "OBJC_METACLASS_$_NSThing",
    ],
  );
});

const inventory = (name: string) =>
  new URL(`fixtures/ffi-inventory/${name}`, import.meta.url);
const memcmpAdapter = ffiAdapterName(original.abiVersion, 2, 0);
const consumer = `int sdk_answer(void);
extern int sdk_weak(void);
int runtime_answer(void);
int runtime_answer(void) { return sdk_answer() + sdk_weak(); }
`;
const providerSources = {
  "api.c": `int sdk_helper(void);
int sdk_answer(void);
__attribute__((weak)) int sdk_weak(void);
int sdk_answer(void) { return sdk_helper() + 1; }
__attribute__((weak)) int sdk_weak(void) { return 1; }
`,
  "helper.c": `int sdk_helper(void);
__attribute__((used)) static double ldexp(double value, int exponent) {
  return value + exponent;
}
int sdk_helper(void) { return 40; }
`,
  "unused.c": `int sdk_unused(void);
int sdk_unused(void) { return 7; }
`,
};

/** Adapters for a system, a bundled, and a replaceable symbol. */
function composition(
  assets: readonly RuntimeAsset[],
  providerSdk: NativeSdk,
): RuntimeInputProvider {
  const entry = inventory("entry.ts");
  const adapter = {
    kind: "ffi-adapter" as const,
    trustedEntries: [entry.href],
  };
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "gated.h", url: inventory("gated.h") },
        { kind: "source", name: "gated.c", url: inventory("gated.c") },
        ...assets,
      ],
      providerSdk,
      generatedInputs: [
        {
          ...adapter,
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "math.h",
          header: "math.h",
          url: inventory("math.ffi.d.ts"),
        },
        {
          ...adapter,
          moduleIndex: 1,
          name: "internal_ffi_1.c",
          logicalHeader: "gated.h",
          header: "gated.h",
          provider: "gated.c",
          url: inventory("gated.ffi.d.ts"),
        },
        {
          ...adapter,
          moduleIndex: 2,
          name: "internal_ffi_2.c",
          logicalHeader: "string.h",
          header: "string.h",
          url: new URL("fixtures/internal-ffi/bytes.ffi.d.ts", import.meta.url),
        },
        {
          kind: "private-ffi-entry",
          url: entry,
          name: "inventory.c",
          exportName: "probe",
          symbol: "oseo_private_entry_inventory",
        },
      ],
    }),
  };
}

async function driverSource(): Promise<string> {
  const source = await readFile(inventory("driver.c"), "utf8");
  return source
    .replace(
      "int main(void) {",
      `int runtime_answer(void);
extern OseoResult ${memcmpAdapter}(OseoContext *, const OseoValue *, size_t);
static OseoResult (*volatile compare)(
    OseoContext *, const OseoValue *, size_t) = ${memcmpAdapter};

int main(void) {`,
    )
    .replace(
      "return valid ?",
      "return valid && compare != NULL &&\n" +
        "        runtime_answer() == 42 ?",
    );
}

async function sourceAsset(
  directory: string,
  name: string,
  source: string,
): Promise<RuntimeAsset> {
  const path = join(directory, name);
  await writeFile(path, source);
  return { kind: "source", name, url: pathToFileURL(path) };
}

/** Providers whose choice depends on the target or the test lane. */
function expectedProviders(target: TargetDescription, member: RegExp) {
  return (found: readonly NativeSymbolProvider[] | undefined) => {
    const byName = new Map(found?.map((entry) => [entry.symbol, entry]));
    assert.deepEqual(
      [...byName.keys()],
      [
        "inventory_exponent",
        "ldexp",
        "memcmp",
        "sdk_answer",
        "sdk_helper",
        "sdk_weak",
      ],
    );
    assert.deepEqual(byName.get("inventory_exponent"), {
      symbol: "inventory_exponent",
      kind: "bundled",
      source: "gated.c",
    });
    const system = {
      "linux-x86_64-gnu": { math: "libm.so.6", string: "libc.so.6" },
      "linux-aarch64-musl": { math: "libc.a", string: undefined },
      "macos-aarch64": {
        math: "/usr/lib/libSystem.B.dylib",
        string: "/usr/lib/libSystem.B.dylib",
      },
    }[target.name];
    const ldexp = byName.get("ldexp");
    assert.deepEqual(ldexp, {
      symbol: "ldexp",
      kind: "system",
      library: system.math,
    });
    const memcmp = byName.get("memcmp");
    if (hostCcLane && target.operatingSystem === "linux") {
      // GCC's shared and Clang's static ASan runtime intercept the call.
      assert.ok(memcmp?.kind === "system" || memcmp?.kind === "toolchain");
      assert.match(
        memcmp.library,
        /^lib(?:asan\.so\.\d+|clang_rt\.asan|c\.so\.6)$/u,
      );
    } else {
      // Zig's checked builds take memcmp from compiler-rt on every target.
      const replaced =
        !hostCcLane &&
        (system.string == null || nativeBuildConfiguration === "checked");
      assert.deepEqual(memcmp, {
        symbol: "memcmp",
        kind: replaced ? "toolchain" : "system",
        library: replaced ? "compiler_rt" : system.string,
      });
    }
    for (const symbol of ["sdk_answer", "sdk_helper", "sdk_weak"]) {
      const provider = byName.get(symbol);
      assert.ok(provider?.kind === "sdk");
      assert.equal(provider.archive, "provider.a");
      if (symbol === "sdk_helper") assert.match(provider.member, member);
    }
  };
}

test(
  "a build reports the provider of each linked symbol",
  { skip },
  async () => {
    await scratch(async (directory) => {
      const target = nativeTarget!;
      const sdk = await sdkOf(
        directory,
        target,
        await archive(directory, target, providerSources),
      );
      const runtime = composition(
        [await sourceAsset(directory, "consumer.c", consumer)],
        sdk,
      );
      const source = await driverSource();
      const run = async (prepared: boolean) =>
        await runNativeUnits(
          {
            sources: [{ source, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          concrete,
          nativeToolchain,
          prepared ? "enabled" : "disabled",
          prepared
            ? await prepareNativeRuntime(
                concrete,
                nativeToolchain,
                target,
                runtime,
                nativeBuildConfiguration,
              )
            : undefined,
          nativeBuildConfiguration,
          undefined,
          runtime,
        );
      if (macSanitizer) {
        await assert.rejects(run(true), /no row.*sdk/u);
        const refused = await run(false);
        assert.equal(refused.exitStatus, 1);
        assert.match(refused.stderr, /no row.*sdk/u);
        return;
      }
      const expected = expectedProviders(target, /^(?:helper-|runtime-1)/u);
      // The second build links the archive that the first one published.
      for (const prepared of [true, true, false]) {
        // eslint-disable-next-line no-await-in-loop -- Cold, then warm.
        const result = await run(prepared);
        assert.equal(result.exitStatus, 0, result.stderr);
        expected(result.nativeSymbols);
      }
    });
  },
);

/** Build the composition by hand, without the product's checks. */
async function link(
  directory: string,
  target: TargetDescription,
  runtime: RuntimeInputProvider,
) {
  const prepared = await prepareNativeRuntime(
    concrete,
    nativeToolchain,
    target,
    runtime,
    nativeBuildConfiguration,
  );
  const build = await mkdtemp(join(directory, "build-"));
  await prepared.providerSdk!.stage(build);
  await Promise.all(
    prepared.assets.map((a) => writeFile(join(build, a.name), a.contents)),
  );
  const source = join(build, "driver.c");
  await writeFile(source, await driverSource());
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    compilerPath: prepared.compilerPath,
    environment: prepared.toolchainEnvironment,
    generatedSourcePath: source,
    linkInputs: prepared.providerSdk!.linkInputs,
    runtimeDirectory: build,
    runtimeSourcePaths: prepared.assets
      .filter((a) => a.kind === "source")
      .map((a) => join(build, a.name)),
    target,
    workingDirectory: build,
  });
  for (const request of plan.requests) {
    // eslint-disable-next-line no-await-in-loop -- Build in plan order.
    const result = await concrete.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  return { plan, prepared };
}

test("cross-links report the same providers", { skip }, async () => {
  if (hostCcLane) return;
  await scratch(async (directory) => {
    for (const target of targets) {
      if (target.name === nativeTarget!.name) continue;
      // eslint-disable-next-line no-await-in-loop -- One target at a time.
      const bytes = await archive(directory, target, providerSources);
      // eslint-disable-next-line no-await-in-loop -- One target at a time.
      const { plan, prepared } = await link(
        directory,
        target,
        composition(
          // eslint-disable-next-line no-await-in-loop -- As above.
          [await sourceAsset(directory, "consumer.c", consumer)],
          // eslint-disable-next-line no-await-in-loop -- As above.
          await sdkOf(directory, target, bytes),
        ),
      );
      const { symbols } = prepared.providerSdk!;
      const bindings = prepared.ffiBindings!;
      // eslint-disable-next-line no-await-in-loop -- As above.
      const references = await checkRuntimeArchive(
        target,
        plan.runtimeArchivePath!,
        symbols,
        bindings,
      );
      const inspect = (records: readonly NativeFfiBinding[]) =>
        checkLinkedSymbols(
          target,
          plan.executablePath,
          symbols,
          records,
          references,
        );
      // eslint-disable-next-line no-await-in-loop -- As above.
      const found = await inspect(bindings);
      expectedProviders(target, /^helper-/u)(found);
      // The same image is refused when the record names another provider.
      const ldexp = bindings.find((b) => b.symbol === "ldexp")!;
      const recorded: readonly NativeFfiBinding[] = [
        { ...ldexp, symbol: "sdk_answer" },
        target.abi === "musl"
          ? // compiler-rt also supplies memcpy, which has no reviewed entry.
            { ...ldexp, symbol: "memcpy" }
          : {
              ...ldexp,
              provider: { kind: "system", library: "/usr/lib/libz.1.dylib" },
            },
      ];
      for (const record of recorded) {
        // eslint-disable-next-line no-await-in-loop -- As above.
        await assert.rejects(
          inspect([record]),
          /did not come from its recorded provider/u,
        );
      }
    }
  });
});

test(
  "refuses collisions before any tool or before the link",
  { skip },
  async () => {
    await scratch(async (directory) => {
      const target = nativeTarget!;
      let commands: string[][] = [];
      const host: CompilerHost = {
        ...concrete,
        async run(request) {
          commands.push([...request.args]);
          return await concrete.run(request);
        },
      };
      const run = async (
        sources: Readonly<Record<string, string>>,
        bundled: string,
      ) => {
        const sdk = await sdkOf(
          directory,
          target,
          await archive(directory, target, sources),
        );
        const asset = await sourceAsset(directory, "consumer.c", bundled);
        commands = [];
        return await runNativeUnits(
          {
            sources: [
              {
                source: `int runtime_answer(void);
int main(void) { return runtime_answer() == 42 ? 0 : 1; }
`,
                sourceName: "driver.c",
              },
            ],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "disabled",
          undefined,
          nativeBuildConfiguration,
          undefined,
          {
            getRuntimeInput: () => ({
              abiVersion: original.abiVersion,
              assets: [asset],
              providerSdk: sdk,
            }),
          },
        );
      };
      const linked = () =>
        commands.some((args) => args.includes("oseo-sdk/provider.a"));
      const refused = async (
        reason: RegExp,
        sources: Readonly<Record<string, string>>,
        bundled: string = consumer,
      ) => {
        const result = await run(sources, bundled);
        assert.notEqual(result.exitStatus, 0);
        assert.match(result.stderr, reason);
        assert.ok(!linked());
      };
      if (macSanitizer) {
        await refused(/no row.*sdk/u, providerSources);
        assert.deepEqual(commands, []);
        return;
      }
      await refused(/strong definition of oseo_collect/u, {
        "a.c": "void oseo_collect(void) {}\n",
      });
      assert.deepEqual(commands, []);
      // Only the built archive shows what a bundled source defines.
      await refused(
        /defines sdk_helper, which the runtime member \S+ also defines/u,
        providerSources,
        `${consumer}int sdk_helper(void);
int sdk_helper(void) { return 0; }
`,
      );
      assert.ok(commands.length > 0);
      // The linker would silently keep whichever weak definition came first.
      await refused(/runtime needs sdk_weak, .*more than once/u, {
        ...providerSources,
        "other.c": `__attribute__((weak)) int sdk_weak(void);
int sdk_weak(void) { return 9; }
`,
      });
      await refused(
        /runtime member \S+ defines abs, .*system libraries/u,
        providerSources,
        `${consumer}int abs(int value);
int abs(int value) { return value; }
`,
      );
      // Such a constructor could come from an SDK header.
      await refused(
        /runtime member \S+ contains start_up/u,
        providerSources,
        `${consumer}__attribute__((constructor)) static void start_up(void) {
  sdk_answer();
}
`,
      );
      const accepted = await run(providerSources, consumer);
      assert.equal(accepted.exitStatus, 0, accepted.stderr);
      assert.ok(linked());
      assert.deepEqual(
        accepted.nativeSymbols?.map((entry) => entry.symbol),
        ["sdk_answer", "sdk_helper", "sdk_weak"],
      );
    });
  },
);

test(
  "an executable that replaces a libc symbol is refused",
  {
    skip:
      nativeTarget == null ||
      nativeTarget.operatingSystem !== "linux" ||
      hostCcLane
        ? "requires a supported native host"
        : false,
  },
  async () => {
    await scratch(async (directory) => {
      const target = nativeTarget!;
      // Link without the archive check, as a libc newer than the table would.
      const build = await mkdtemp(join(directory, "build-"));
      const files = {
        "driver.c": `#include <stdlib.h>
int main(void) {
  void *volatile kept = malloc(1);
  free(kept);
  return 0;
}
`,
        "shadow.c": `#include <stddef.h>
void *malloc(size_t size) { (void)size; return NULL; }
void free(void *value) { (void)value; }
`,
      };
      await Promise.all(
        Object.entries(files).map(([name, source]) =>
          writeFile(join(build, name), source),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: nativeBuildConfiguration,
        generatedSourcePath: join(build, "driver.c"),
        runtimeDirectory: build,
        runtimeSourcePaths: [join(build, "shadow.c")],
        target,
        workingDirectory: build,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const result = await concrete.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const definition = {
        binding: "strong" as const,
        hidden: false,
        archive: "provider.a",
        member: "shadow.o",
      };
      const inspect = (name: string, versions: readonly string[]) => {
        const sdk: SdkSymbols = new Map([
          [
            name,
            versions.map((version, index) => ({
              ...definition,
              name,
              version,
              versionedOnly: index > 0,
            })),
          ],
        ]);
        return checkLinkedSymbols(target, plan.executablePath, sdk, [], {
          names: new Set(),
          uncalled: new Set(),
          bundledSources: new Map(),
        });
      };
      await assert.rejects(
        inspect("malloc", ["V1"]),
        /malloc from provider\.a\(shadow\.o\) replaces a symbol/u,
      );
      // The linker drops versions, so two of them have no single provider.
      const only = await inspect("main", ["V2"]);
      assert.deepEqual(
        only.map(({ symbol }) => symbol),
        ["main"],
      );
      assert.deepEqual(await inspect("main", ["V2", "V1"]), []);
    });
  },
);

const handles = (name: string) =>
  new URL(`fixtures/ffi-handles/${name}`, import.meta.url);

const handleAsset = (name: string): RuntimeAsset => ({
  kind: name.endsWith(".h") ? "header" : "source",
  name,
  url: handles(name),
});

test("reports the release function of a resource", { skip }, async () => {
  const files = ["handles.h", "handles_other.h"];
  const generatedInputs = ["handles", "other"].map((name, moduleIndex) => ({
    kind: "ffi-adapter" as const,
    moduleIndex,
    name: `internal_ffi_${moduleIndex}.c`,
    logicalHeader: files[moduleIndex]!,
    header: files[moduleIndex]!,
    provider: files[moduleIndex]!.replace(/h$/u, "c"),
    url: handles(`${name}.ffi.d.ts`),
    trustedEntries: [handles("entry.ts").href],
  }));
  const runtime: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        ...files.map(handleAsset),
        handleAsset("handles.c"),
        handleAsset("handles_other.c"),
      ],
      generatedInputs: [
        ...generatedInputs,
        {
          kind: "private-ffi-entry",
          url: handles("entry.ts"),
          name: "handles_entry.c",
          exportName: "probe",
          symbol: "oseo_private_entry_ffi_handles_probe",
        },
      ],
    }),
  };
  // An optimized Mach-O link drops the functions that nothing refers to, so
  // the driver keeps session_open, whose adapter owns the session release.
  const kept = [
    [0, 0],
    [0, 4],
    [1, 0],
  ] as const;
  const adapters = kept
    .map(([module, index]) =>
      ffiAdapterName(original.abiVersion, module, index),
    )
    .join(", ");
  const source = `#include "oseo_runtime.h"
typedef OseoResult Adapter(OseoContext *, const OseoValue *, size_t);
extern Adapter ${adapters};
static Adapter *volatile kept[] = {${adapters}};
int main(void) {
  for (size_t i = 0; i < sizeof(kept) / sizeof(*kept); ++i)
    if (kept[i] == NULL) return 1;
  return 0;
}
`;
  const result = await runNativeUnits(
    {
      sources: [{ source, sourceName: "driver.c" }],
      prebuiltObjectPaths: [],
    },
    "driver.c",
    concrete,
    nativeToolchain,
    "disabled",
    undefined,
    nativeBuildConfiguration,
    undefined,
    runtime,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  // The second header declares a release that the first source defines.
  for (const symbol of ["context_free", "session_close"])
    assert.deepEqual(
      result.nativeSymbols?.find((entry) => entry.symbol === symbol),
      { symbol, kind: "bundled", source: "handles.c" },
    );
});

const releaseBinding = (index: number, release: boolean): NativeFfiBinding => ({
  symbol: "released",
  adapter: "oseo_ffi",
  adapterIndex: 0,
  unreachable: false,
  release,
  provider: { kind: "bundled", source: `${index}.c`, index },
});

test("a declaring source must define a release", { skip }, async () => {
  await scratch(async (directory) => {
    const path = join(directory, "runtime.a");
    const definition = `void released(void *resource);
void released(void *resource) { (void)resource; }
`;
    for (const target of targets) {
      const check = async (third: string, release: boolean) => {
        const sources = {
          "0.c": `void released(void *resource);
void oseo_ffi(void *resource);
void oseo_ffi(void *resource) { released(resource); }
`,
          "1.c": "int one(void);\nint one(void) { return 1; }\n",
          "2.c": third,
        };
        await writeFile(path, await archive(directory, target, sources));
        return await checkRuntimeArchive(target, path, new Map(), [
          releaseBinding(1, release),
          releaseBinding(2, release),
        ]);
      };
      // eslint-disable-next-line no-await-in-loop -- One target at a time.
      const { bundledSources } = await check(definition, true);
      assert.deepEqual([...bundledSources], [["released", "2.c"]]);
      const reason = /released is not supplied only by its recorded provider/u;
      // Without a definition here, an SDK could supply the release instead.
      const other = "int two(void);\nint two(void) { return 2; }\n";
      // eslint-disable-next-line no-await-in-loop -- As above.
      await assert.rejects(check(other, true), reason);
      // A bound function has exactly the provider of its own header.
      // eslint-disable-next-line no-await-in-loop -- As above.
      await assert.rejects(check(definition, false), reason);
    }
  });
});

test("a build without native inputs reports nothing", { skip }, async () => {
  const result = await runNativeUnits(
    {
      sources: [
        { source: "int main(void) { return 0; }\n", sourceName: "driver.c" },
      ],
      prebuiltObjectPaths: [],
    },
    "driver.c",
    concrete,
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  assert.equal(Object.hasOwn(result, "nativeSymbols"), false);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import {
  fileIdentity,
  gdbDetachedFrom,
  inspectStack,
  sampleIdentityArgv,
  sampleSupportsCapture,
} from "../../perf-profile-capture.ts";
import type { FileIdentity, StackCapture } from "../../perf-profile-capture.ts";
import type { RunRecord } from "../../perf-profile-process.ts";
import { digest } from "../corpus.ts";
import { executablePath, profilingProbes } from "../../perf-profile.ts";
import type { ProfileInput, ProfileProof } from "../ordered-comparison.ts";
import { kernelCaptureRequest, kernelStdoutChecker } from "./profile.ts";

/** P's actual durable report, replayed against originals below. */
interface CaptureReport {
  readonly kind: string;
  readonly status: string;
  readonly failure: string | null;
  readonly interrupted: string | null;
  readonly host: { readonly platform: string; readonly architecture: string };
  readonly requestedCaptures: number;
  readonly captures: readonly StackCapture[];
  readonly before: readonly FileIdentity[];
  readonly after: readonly FileIdentity[];
  readonly finalIdentities: readonly FileIdentity[];
  readonly sourceBefore: readonly RunRecord[];
  readonly sourceAfter: readonly RunRecord[];
  readonly commands: readonly RunRecord[];
  readonly lifetimes: readonly RunRecord[];
}

/** Canonical originals, including nested discovery and saved inputs. */
export function profileInventory(directory: string): readonly FileIdentity[] {
  assert.equal(realpathSync(directory), directory);
  const files: FileIdentity[] = [];
  const visit = (path: string): void => {
    const meta = lstatSync(path);
    assert.equal(meta.isSymbolicLink(), false);
    assert.equal(realpathSync(path), path);
    if (meta.isDirectory()) {
      for (const name of readdirSync(path).toSorted()) visit(join(path, name));
    } else {
      assert.ok(meta.isFile());
      files.push(fileIdentity(path));
    }
  };
  visit(directory);
  return files;
}

interface DiscoveredTools {
  readonly profiler: string;
  readonly symbolTool: string;
}

function lifetimeKey(record: RunRecord): string {
  return join(record.directory, record.stdout);
}

/** JSON originals that accompany the private existing-artifact captures. */
const captureMetadata = [
  "capture.json",
  "discovery/discovery.json",
  "file-map.json",
  "preflight-check.json",
  "preflight-role.json",
  "profiler-after.json",
  "profiler-before.json",
  "request.json",
  "stdout-oracle.json",
  "target-check.json",
];

/** Reconcile the recorded tool roles with the original lookup inputs. */
export function requireDiscoveredTools(
  platform: string,
  cwd: string,
  commands: readonly (RunRecord & {
    readonly toolPath: string | null;
    readonly stdoutBase64: string;
    readonly stderrBase64: string;
  })[],
  symbolToolPath: string | null,
  resolveTool: typeof executablePath,
): DiscoveredTools {
  const mac = platform === "darwin";
  const profilerName = mac ? "/usr/bin/sample" : "gdb";
  const symbolName = mac ? "/usr/bin/dwarfdump" : "readelf";
  const searchPath = commands[0]!.env.PATH ?? "";
  const profiler = resolveTool(profilerName, searchPath, cwd);
  const symbolTool = resolveTool(symbolName, searchPath, cwd);
  assert.ok(profiler && symbolTool, "Required profiling tool unavailable");
  assert.ok(isAbsolute(profiler) && isAbsolute(symbolTool));
  assert.notEqual(profiler, symbolTool, "Profiler and symbol tools match");
  assert.equal(symbolToolPath, symbolTool, "Discovered symbol tool mismatch");
  const plan = profilingProbes(platform);
  assert.equal(commands.length, plan.length);
  for (const [index, argv] of plan.entries()) {
    const name = argv[0]!;
    const command = commands[index]!;
    assert.equal(command.cwd, cwd);
    const tool = resolveTool(name, command.env.PATH ?? "", command.cwd);
    assert.equal(
      command.toolPath,
      tool,
      name === profilerName
        ? "Discovered profiler mismatch"
        : `Discovered probe mismatch: ${name}`,
    );
    assert.deepEqual(command.argv, [tool ?? name, ...argv.slice(1)]);
    if (tool === null) {
      assert.ok(!mac && name === "perf", "Required discovery tool missing");
      assert.equal(command.pid, null);
      assert.equal(command.status, null);
      assert.equal(command.signal, null);
      assert.equal(command.error, `Error: spawn ${name} ENOENT`);
      assert.deepEqual(command.cleanup, []);
      assert.equal(command.stdoutBase64, "");
      assert.equal(command.stderrBase64, "");
    } else {
      assert.ok(isAbsolute(tool));
      assert.ok(command.pid != null && command.pid > 0);
      if (name === profilerName)
        assert.equal(tool, profiler, "Discovered profiler mismatch");
    }
  }
  return { profiler, symbolTool };
}

/**
 * Reconstruct H's proof from P originals, never from P's success booleans.
 * This proves P's owned groups only; the parent must assess escaped children.
 */
export function replayKernelProfile(
  input: ProfileInput,
  directory: string,
  sourceDirectory: string,
  resolveTool: typeof executablePath = executablePath,
): ProfileProof {
  const expected = kernelCaptureRequest(input);
  const files = profileInventory(directory);
  const pins = new Map(files.map((file) => [file.path, file]));
  const bytes = (name: string): Buffer => {
    const path = join(directory, name);
    const pin = pins.get(path);
    assert.ok(pin, `Unpinned P raw: ${name}`);
    assert.deepEqual(fileIdentity(path), pin);
    return readFileSync(path);
  };
  // SAFETY: decode pinned P originals, then replay their fields below.
  const json = <Value>(name: string): Value =>
    JSON.parse(bytes(name).toString("utf8")) as Value;
  const report = json<CaptureReport>("capture.json");
  assert.deepEqual(json("request.json"), expected);
  const checker = kernelStdoutChecker(input);
  assert.deepEqual(json("stdout-oracle.json"), {
    kind: "caller-checker",
    id: checker.id,
    sourcePath: checker.sourcePath,
    declaredSourceSha256: checker.sourceSha256,
    actualSourceSha256: checker.sourceSha256,
    functionSha256: createHash("sha256")
      .update(Function.prototype.toString.call(checker.check))
      .digest("hex"),
    semantics: "Caller-owned; digests do not establish correctness",
  });
  assert.equal(report.kind, "existing-artifact");
  assert.equal(report.status, "method-probe-passed");
  assert.equal(report.failure, null);
  assert.equal(report.interrupted, null);
  const mac = input.request.source.host.target === "macos-aarch64";
  const platform = mac ? "darwin" : "linux";
  assert.equal(report.host.platform, platform);
  assert.equal(report.host.architecture, mac ? "arm64" : "x64");
  assert.equal(report.requestedCaptures, 8);
  assert.equal(report.captures.length, 8);
  assert.deepEqual(report.before, report.after);
  assert.deepEqual(report.before, report.finalIdentities);
  assert.deepEqual(
    report.before.map((file) => file.path),
    [expected.executable, ...expected.inputs.map((file) => file.path)],
  );
  for (const [index, pin] of report.before.entries()) {
    assert.deepEqual(fileIdentity(pin.path), pin);
    assert.equal(
      pin.sha256,
      index === 0 ? expected.sha256 : expected.inputs[index - 1]!.sha256,
    );
    const saved = pins.get(join(directory, "files", String(index)));
    assert.ok(saved);
    assert.equal(saved.sha256, pin.sha256);
    assert.equal(saved.bytes, pin.bytes);
    assert.equal(saved.mode, pin.mode);
  }
  const good = (
    record: RunRecord,
    status: number | null = 0,
    discovery = false,
  ): void => {
    const subdirectory = relative(directory, record.directory);
    assert.ok(
      subdirectory === "" ||
        (!subdirectory.startsWith("..") && !subdirectory.startsWith("/")),
    );
    const local = (name: string) => join(subdirectory, name);
    assert.deepEqual(
      json(local(record.stdout.replace(/\.stdout$/u, ".json"))),
      record,
    );
    assert.equal(record.status, status);
    assert.equal(record.signal, null);
    if (!discovery) assert.equal(record.error, null);
    assert.equal(record.timedOut, false);
    assert.equal(record.groupGone, true);
    const spawned = !discovery || record.pid !== null;
    if (spawned) assert.ok(record.pid != null && record.pid > 0);
    assert.ok(Number.isFinite(record.monotonicStartMs));
    assert.ok(Number.isFinite(record.monotonicEndMs));
    assert.ok(record.monotonicEndMs >= record.monotonicStartMs);
    assert.equal(
      record.wallMs,
      record.monotonicEndMs - record.monotonicStartMs,
    );
    assert.ok(Date.parse(record.finishedUtc) >= Date.parse(record.startedUtc));
    bytes(local(record.stdout));
    bytes(local(record.stderr));
  };
  const commands = new Map<string, RunRecord>();
  for (const record of report.commands) {
    const name = record.stdout.replace(/\.stdout$/u, "");
    assert.ok(!commands.has(record.stdout), `Expected one ${name} record`);
    commands.set(record.stdout, record);
  }
  const outstanding = new Map<string, RunRecord>();
  const originals = new Set(
    captureMetadata.map((name) => join(directory, name)),
  );
  for (const record of report.lifetimes) {
    const key = lifetimeKey(record);
    assert.ok(!outstanding.has(key), `Duplicate lifetime: ${record.stdout}`);
    outstanding.set(key, record);
    if (record.directory === directory) {
      good(
        record,
        record.argv[0] === expected.executable ? expected.exitStatus : 0,
      );
    } else {
      assert.equal(record.directory, join(directory, "discovery"));
      good(record, record.status, true);
    }
  }
  const accountFor = (record: RunRecord): void => {
    const key = lifetimeKey(record);
    const original = outstanding.get(key);
    assert.ok(original, `Missing lifetime: ${record.stdout}`);
    assert.deepEqual(original, record, `Lifetime differs: ${record.stdout}`);
    outstanding.delete(key);
    originals.add(key.replace(/\.stdout$/u, ".json"));
  };
  const discovery = json<{
    readonly kind: string;
    readonly acceptance: string;
    readonly completed: boolean;
    readonly interrupted: string | null;
    readonly platform: string;
    readonly architecture: string;
    readonly cwd: string;
    readonly symbolToolPath: string | null;
    readonly commands: readonly (RunRecord & {
      readonly toolPath: string | null;
      readonly stdoutBase64: string;
      readonly stderrBase64: string;
    })[];
  }>("discovery/discovery.json");
  assert.equal(discovery.kind, "profiling-tool-discovery");
  assert.equal(discovery.acceptance, "unverified");
  assert.equal(discovery.completed, true);
  assert.equal(discovery.interrupted, null);
  assert.equal(discovery.platform, platform);
  assert.equal(discovery.architecture, mac ? "arm64" : "x64");
  assert.equal(discovery.cwd, sourceDirectory);
  const tools = requireDiscoveredTools(
    platform,
    discovery.cwd,
    discovery.commands,
    discovery.symbolToolPath,
    resolveTool,
  );
  for (const [index, record] of discovery.commands.entries()) {
    assert.equal(record.directory, join(directory, "discovery"));
    assert.equal(record.stdout, `${index}.stdout`);
    assert.equal(record.stderr, `${index}.stderr`);
    const { toolPath: _tool, stdoutBase64, stderrBase64, ...base } = record;
    accountFor(base);
    assert.equal(
      bytes(join("discovery", record.stdout)).toString("base64"),
      stdoutBase64,
    );
    assert.equal(
      bytes(join("discovery", record.stderr)).toString("base64"),
      stderrBase64,
    );
  }
  const searchPath = discovery.commands[0]!.env.PATH ?? "";
  const command = (name: string): RunRecord => {
    const stdout = `${name}.stdout`;
    const record = commands.get(stdout);
    assert.ok(record, `Expected one ${name} record`);
    assert.equal(record.directory, directory);
    assert.equal(record.stderr, `${name}.stderr`);
    assert.equal(record.status, 0);
    assert.deepEqual(record.env, { PATH: searchPath });
    accountFor(record);
    commands.delete(stdout);
    return record;
  };
  if (mac) {
    const help =
      bytes("discovery/9.stderr").toString("utf8") +
      bytes("discovery/9.stdout").toString("utf8");
    assert.ok(sampleSupportsCapture(help), "Sample help lacks capture syntax");
  }
  assert.deepEqual(json("file-map.json"), report.before);
  for (const [phase, records] of [
    ["before", report.sourceBefore],
    ["after", report.sourceAfter],
  ] as const) {
    assert.deepEqual(
      records,
      [command(`source-${phase}-head`), command(`source-${phase}-dirty`)],
      `Source ${phase} records do not match their original commands`,
    );
    for (const record of records) {
      assert.equal(record.cwd, sourceDirectory);
    }
    assert.deepEqual(records[0]!.argv, [
      "git",
      "rev-parse",
      "HEAD",
      "HEAD^{tree}",
    ]);
    assert.deepEqual(records[1]!.argv, ["git", "status", "--porcelain"]);
    assert.equal(
      bytes(records[0]!.stdout).toString("utf8").trim(),
      `${input.request.source.host.commit}\n${input.request.source.tree}`,
    );
    assert.equal(bytes(records[1]!.stdout).length, 0);
  }
  const runs = ["preflight", "target"].map((name) => {
    const record = outstanding.get(join(directory, `${name}.stdout`));
    assert.ok(record, `Missing lifetime: ${name}.stdout`);
    accountFor(record);
    assert.equal(record.directory, directory);
    assert.equal(record.stderr, `${name}.stderr`);
    good(record, expected.exitStatus);
    assert.deepEqual(record.argv, [expected.executable, ...expected.argv]);
    assert.equal(record.cwd, expected.cwd);
    assert.deepEqual(record.env, expected.env);
    assert.equal(
      bytes(record.stderr).toString("base64"),
      expected.stderrBase64,
    );
    assert.equal(checker.check(bytes(record.stdout)), true);
    return record;
  });
  const target = runs[1]!;
  assert.deepEqual(json("profiler-before.json"), json("profiler-after.json"));
  const profiler = json<FileIdentity>("profiler-before.json");
  assert.deepEqual(fileIdentity(profiler.path), profiler);
  assert.equal(profiler.realpath, profiler.path);
  assert.equal(
    profiler.path,
    tools.profiler,
    "Capture profiler differs from discovery",
  );
  const names = new Set<string>();
  let previousCaptureEnd = target.monotonicStartMs;
  const captures = report.captures.map((capture, index) => {
    assert.equal(capture.index, index);
    assert.equal(capture.status, "useful-stack");
    assert.ok(capture.record);
    const record = command(`capture-${index}`);
    assert.deepEqual(record, capture.record);
    assert.equal(record.cwd, discovery.cwd);
    const name = mac ? `sample-${index}.txt` : record.stdout;
    assert.equal(names.has(name), false);
    names.add(name);
    const text = bytes(name).toString("utf8");
    const stderr = bytes(record.stderr).toString("utf8");
    const quality = inspectStack(text + "\n" + stderr, platform);
    assert.deepEqual(capture.stack, quality);
    assert.ok(quality.useful && quality.generated);
    assert.equal(record.argv[0], profiler.path);
    if (mac) {
      const identity = command(`identity-${index}`);
      assert.equal(identity.cwd, discovery.cwd);
      assert.deepEqual(identity.argv, sampleIdentityArgv(target.pid!));
      assert.equal(
        bytes(identity.stdout).toString("utf8").trim(),
        realpathSync(expected.executable),
      );
      assert.ok(
        target.monotonicStartMs <= identity.monotonicStartMs &&
          identity.monotonicEndMs <= record.monotonicStartMs,
        "Mac identity must run between target and attach",
      );
      assert.deepEqual(record.argv.slice(1), [
        String(target.pid),
        "1",
        "10",
        "-file",
        join(directory, name),
      ]);
      assert.match(text, new RegExp(`^Process:.*\\[${target.pid}\\]`, "mu"));
      assert.match(text, /^Target Type:\s+live task$/mu);
      assert.match(text, /^Analysis of sampling .* every 10 milliseconds$/mu);
      assert.match(text, /^Binary Images:/mu);
      assert.ok(stderr.includes("Sampling completed, processing symbols..."));
      assert.ok(quality.runtime);
      assert.equal(capture.targetAliveAtCompletion, true);
      assert.equal(capture.windowComplete, true);
      assert.ok(
        Date.parse(record.finishedUtc) - Date.parse(record.startedUtc) >= 1_000,
      );
    } else {
      assert.deepEqual(record.argv, [
        profiler.path,
        "--nx",
        "--nh",
        "--batch",
        "-iex",
        "set auto-load off",
        "-iex",
        "set debuginfod enabled off",
        "-p",
        String(target.pid),
        "-ex",
        "thread apply all bt 16",
        "-ex",
        "detach",
      ]);
      assert.ok(gdbDetachedFrom(text, target.pid!), "GDB target PID mismatch");
      assert.ok(
        record.monotonicStartMs >= previousCaptureEnd,
        "Linux GDB intervals must be serial",
      );
      previousCaptureEnd = record.monotonicEndMs;
    }
    assert.ok(record.monotonicStartMs >= target.monotonicStartMs);
    assert.ok(record.monotonicEndMs <= target.monotonicEndMs);
    assert.ok(Date.parse(record.startedUtc) >= Date.parse(target.startedUtc));
    assert.ok(Date.parse(record.finishedUtc) <= Date.parse(target.finishedUtc));
    const pin = pins.get(join(directory, name))!;
    return {
      index,
      report: pin,
      useful: true,
      runtimeFrames: quality.runtime,
      generatedFrames: quality.generated,
      complete: true,
    };
  });
  assert.ok(captures.some((capture) => capture.runtimeFrames));
  const before = command("symbols-before");
  const after = command("symbols-after");
  const order = [
    ...report.sourceBefore,
    ...discovery.commands,
    before,
    ...runs,
    after,
    ...report.sourceAfter,
  ];
  for (let index = 1; index < order.length; index++) {
    const prior = order[index - 1]!;
    const next = order[index]!;
    assert.ok(
      prior.monotonicEndMs <= next.monotonicStartMs,
      `${prior.stdout} must finish before ${next.stdout} starts`,
    );
  }
  const symbolTool = tools.symbolTool;
  assert.equal(realpathSync(symbolTool), symbolTool);
  for (const record of [before, after]) {
    assert.equal(record.cwd, discovery.cwd);
    assert.deepEqual(record.argv, [
      symbolTool,
      mac ? "--uuid" : "-n",
      expected.executable,
    ]);
  }
  assert.deepEqual(bytes(before.stdout), bytes(after.stdout));
  assert.equal(commands.size, 0, "Unexpected capture commands");
  assert.equal(outstanding.size, 0, "Unexpected capture lifetimes");
  for (const pin of files) {
    if (pin.path.endsWith(".json"))
      assert.ok(originals.has(pin.path), `Unlisted P original: ${pin.path}`);
    assert.deepEqual(fileIdentity(pin.path), pin);
  }
  return {
    requestId: input.request.id,
    status: "complete",
    raw: files,
    artifactId: input.correctness.artifactId,
    executable: input.form.executable!,
    launchSha256: digest(JSON.stringify(input.profile.run)),
    captures,
    target: {
      stdout: bytes(target.stdout),
      stderr: bytes(target.stderr),
      status: target.status,
      signal: target.signal,
      error: target.error,
      startedAt: target.startedUtc,
      finishedAt: target.finishedUtc,
      monotonicStartMs: target.monotonicStartMs,
      monotonicEndMs: target.monotonicEndMs,
      wallMs: target.wallMs,
    },
    cleanup: "complete",
  };
}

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
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { allDemoCases, demoCases } from "../../tests/preview-demos-cases.ts";
import type { DemoCase } from "../../tests/preview-demos-cases.ts";
import { digest } from "./corpus.ts";
import {
  buildDemos,
  demoCheckout,
  demoFormId,
  demoHostMetadata,
  DemoRunJournal,
  isolatedDemoGitEnv,
  readDemoMatrix,
  verifyDemoMachine,
  verifyDemoMatrix,
} from "./demo-build.ts";
import type { DemoForm, DemoManifest } from "./demo-build.ts";
import {
  checkDemoCounters,
  checkDemoExecution,
  comparisonCases,
  demoCommand,
  demoMethod,
  demoVariants,
  sampleDemoTiming,
  startupCases,
} from "./demo-comparison.ts";
import type { DemoSample, DemoVariant } from "./demo-comparison.ts";
import { artifact, validateProvenance } from "./evidence.ts";
import type { Artifact, Evidence } from "./evidence.ts";
import type { LaunchContext, RawExecutor } from "./journal.ts";
import { parseRss, requireRssTool, rssCommand } from "./observation.ts";
import type { Counters, RawExecution } from "./observation.ts";
import { orderForRound } from "./plan.ts";
import type { Command, PerfHost } from "./plan.ts";
import type { HostMetadata } from "./prepare.ts";
import { distribution } from "./sampling.ts";
import type { Distribution } from "./sampling.ts";

function save<Value>(path: string, value: Value): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
}

function launch(
  journal: DemoRunJournal,
  form: DemoForm,
  command: Command,
  phase: LaunchContext["phase"],
  round: number | null,
  retained: boolean,
  reason: string,
): RawExecution {
  const context: LaunchContext = {
    phase,
    role: form.role,
    artifactId: demoFormId(form),
    round,
    retained,
    reason,
    identities: form.identities,
  };
  if (phase === "observe" || phase === "rss" || reason === "correctness") {
    return journal.run(command, { ...context, timingEligible: false });
  }
  return journal.run(command, context);
}

interface DemoCounters {
  readonly source: DemoCase["source"];
  readonly variant: DemoVariant;
  readonly launchId: string;
  readonly counters: Counters;
}

function observeDemos(
  manifest: DemoManifest,
  journal: DemoRunJournal,
): readonly DemoCounters[] {
  const observations = manifest.forms
    .filter(({ role }) => role === "observe")
    .map((form) => {
      const demo = demoCases.numericEdges.find(
        ({ source }) => source === form.source,
      )!;
      const result = launch(
        journal,
        form,
        demoCommand(form.run, demo),
        "observe",
        null,
        false,
        "numeric-edge-counters",
      );
      return {
        source: form.source,
        variant: form.variant,
        counters: checkDemoCounters(demo, result, demoFormId(form)),
        launchId: journal.lastLaunch!.id,
      };
    });
  const counters = (source: DemoCase["source"], variant: DemoVariant) =>
    observations.find(
      (item) => item.source === source && item.variant === variant,
    )!.counters;
  for (const variant of ["oseo-enabled", "oseo-disabled"] as const) {
    assert.deepEqual(
      counters("numeric-wrong-hints.ts", variant),
      counters("numeric-unhinted.ts", variant),
    );
  }
  assert.deepEqual(
    counters("numeric-hinted.ts", "oseo-disabled"),
    counters("numeric-unhinted.ts", "oseo-disabled"),
  );
  const hinted = counters("numeric-hinted.ts", "oseo-enabled");
  const generic = counters("numeric-unhinted.ts", "oseo-enabled");
  // examples/README.md records the add() deltas relative to property caches.
  assert.deepEqual(
    {
      hits: hinted.guardHits - generic.guardHits,
      tagMisses: hinted.guardMisses - generic.guardMisses,
      overflowMisses: hinted.overflowMisses - generic.overflowMisses,
      genericCalls: generic.genericAdditionCalls - hinted.genericAdditionCalls,
    },
    { hits: 2, tagMisses: 14, overflowMisses: 4, genericCalls: 2 },
  );
  return observations;
}

/** Host and checkout observed by the correctness runner. */
export interface DemoExecutionSource {
  readonly host: HostMetadata;
  readonly hostname: string;
  readonly checkout: string;
  readonly checkoutSha256: string;
}

function dirtyPathDigest(path: Buffer): string {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat == null) return "missing";
  if (stat.isSymbolicLink())
    return `link:${digest(readlinkSync(path, { encoding: "buffer" }))}`;
  if (stat.isFile()) return `${stat.mode}:${digest(readFileSync(path))}`;
  assert.ok(stat.isDirectory(), "Unsupported dirty checkout entry");
  assert.ok(
    !existsSync(Buffer.concat([path, Buffer.from(`${sep}.git`)])),
    "Cannot fingerprint a dirty nested Git checkout",
  );
  return "directory";
}

interface DemoCheckoutFingerprint {
  readonly dirty: boolean;
  readonly sha256: string;
}

/** Fingerprint changed index entries and dirty working-tree bytes. */
export function fingerprintDemoCheckout(
  checkout: string,
  destination: string,
): DemoCheckoutFingerprint {
  const pathspec: string[] = [];
  const output = relative(checkout, resolve(destination));
  // The runner's own output must not count as a change to the checkout.
  if (
    output !== "" &&
    !isAbsolute(output) &&
    output !== ".." &&
    !output.startsWith(`..${sep}`)
  ) {
    pathspec.push("--", ".", `:(exclude,top,literal)${output}`);
  }
  const git = { cwd: checkout, env: isolatedDemoGitEnv(), timeout: 30_000 };
  const readOnly = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
  const status = execFileSync(
    "git",
    [
      ...readOnly,
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      ...pathspec,
    ],
    git,
  );
  const staged = execFileSync(
    "git",
    [
      ...readOnly,
      "diff",
      "--cached",
      "--raw",
      "-z",
      "--no-renames",
      "--no-abbrev",
      "HEAD",
      ...pathspec,
    ],
    git,
  );
  const prefix = Buffer.from(`${checkout}${sep}`);
  const contents: string[] = [];
  for (let start = 0; start < status.length;) {
    const end = status.indexOf(0, start);
    assert.ok(end > start + 3, "Invalid Git status record");
    contents.push(
      dirtyPathDigest(Buffer.concat([prefix, status.subarray(start + 3, end)])),
    );
    start = end + 1;
  }
  return {
    dirty: status.length > 0,
    sha256: digest(
      JSON.stringify({
        status: digest(status),
        staged: digest(staged),
        contents,
      }),
    ),
  };
}

function currentExecutionSource(destination: string): DemoExecutionSource {
  const checkout = demoCheckout;
  const { dirty, sha256 } = fingerprintDemoCheckout(checkout, destination);
  const host = { ...demoHostMetadata(), dirty };
  return { host, hostname: hostname(), checkout, checkoutSha256: sha256 };
}

/** Tests can supply provenance and exact-byte transport without real runs. */
export interface DemoCorrectnessOptions {
  readonly source?: () => DemoExecutionSource;
  readonly executor?: RawExecutor;
}

/** Check all fixed cases and record the execution host. */
export function checkDemos(
  manifest: DemoManifest,
  destination: string,
  options: DemoCorrectnessOptions = {},
): void {
  const readSource =
    options.source ?? (() => currentExecutionSource(destination));
  const execution = readSource();
  assert.equal(execution.host.target, manifest.host.target);
  verifyDemoMatrix(manifest);
  mkdirSync(destination);
  const directory = realpathSync(destination);
  const journal = new DemoRunJournal(join(directory, "raw"), options.executor);
  let checked = 0;
  for (const form of manifest.forms) {
    if (form.role !== "timed") continue;
    for (const demo of allDemoCases) {
      if (demo.source !== form.source) continue;
      const result = launch(
        journal,
        form,
        demoCommand(form.run, demo),
        "runtime",
        null,
        false,
        "correctness",
      );
      checkDemoExecution(demo, result, demoFormId(form));
      checked++;
    }
  }
  const observations = observeDemos(manifest, journal);
  verifyDemoMatrix(manifest);
  const rawLogs = journal.verify();
  assert.deepEqual(
    readSource(),
    execution,
    "Demo correctness execution host or checkout changed",
  );
  save(join(directory, "correctness.json"), {
    schema: "preview-demo-correctness-v1",
    manifest,
    execution,
    checked,
    observations,
    rawLogs,
  });
}

interface RssSample {
  readonly variant: DemoVariant;
  readonly round: number;
  readonly peakBytes: number;
  readonly programStderr: Artifact;
  readonly timeReport: Artifact;
  readonly launchId: string;
}

/** Recheck streams that the platform time wrapper wrote outside the journal. */
export function verifyDemoRssFiles(
  host: PerfHost,
  samples: readonly Pick<RssSample, "timeReport" | "programStderr">[],
): void {
  for (const sample of samples) {
    const file =
      host === "linux-x86_64-gnu" ? sample.timeReport : sample.programStderr;
    assert.deepEqual(
      artifact(file.path),
      file,
      `Changed demo RSS file: ${file.path}`,
    );
  }
}

function rssToolIdentities(paths: readonly string[]): readonly Artifact[] {
  return paths.map((path) => artifact(realpathSync(path)));
}

/** Recheck each RSS launcher's resolved path and bytes. */
export function verifyDemoRssTools(
  paths: readonly string[],
  expected: readonly Artifact[],
): void {
  assert.deepEqual(
    rssToolIdentities(paths),
    expected,
    "Demo RSS tools changed",
  );
}

/** Isolate child stderr from the time tool and preserve argv. */
export function demoRssCommand(
  host: PerfHost,
  command: Command,
  auxiliaryPath: string,
): Command {
  if (host === "linux-x86_64-gnu") {
    const timed = rssCommand(host, command);
    return { ...timed, args: ["-o", auxiliaryPath, ...timed.args] };
  }
  // BSD time writes its report to stderr. The shell execs the demo in place.
  return rssCommand(host, {
    ...command,
    command: "/bin/sh",
    args: [
      "-c",
      'stderr=$1; shift; exec "$@" 2>"$stderr"',
      "sh",
      auxiliaryPath,
      command.command,
      ...command.args,
    ],
  });
}

function sampleDemoRss(
  host: PerfHost,
  find: (variant: DemoVariant) => DemoForm,
  demo: DemoCase,
  journal: DemoRunJournal,
  tools: readonly Artifact[],
): readonly RssSample[] {
  const linux = host === "linux-x86_64-gnu";
  const samples: RssSample[] = [];
  for (let round = 0; round < demoMethod.repetitions; round++) {
    for (const variant of orderForRound(demoVariants, round)) {
      const form = find(variant);
      const auxiliaryPath = join(
        journal.directory,
        `${demo.source}-${variant}-${round}.rss.${linux ? "time" : "stderr"}`,
      );
      const command = demoRssCommand(
        host,
        demoCommand(form.run, demo),
        auxiliaryPath,
      );
      const result = launch(
        journal,
        { ...form, identities: [...form.identities, ...tools] },
        command,
        "rss",
        round,
        true,
        "rss-sample",
      );
      assert.equal(result.error, null, demoFormId(form));
      assert.equal(result.signal, null, demoFormId(form));
      const auxiliary = readFileSync(auxiliaryPath);
      const record = journal.lastLaunch!;
      const auxiliaryFile: Artifact = {
        path: auxiliaryPath,
        bytes: auxiliary.length,
        sha256: digest(auxiliary),
      };
      checkDemoExecution(
        demo,
        linux ? result : { ...result, stderr: auxiliary },
        demoFormId(form),
      );
      samples.push({
        variant,
        round,
        peakBytes: parseRss(
          host,
          new TextDecoder("utf-8", { fatal: true }).decode(
            linux ? auxiliary : result.stderr,
          ),
        ),
        programStderr: linux ? record.stderr : auxiliaryFile,
        timeReport: linux ? auxiliaryFile : record.stderr,
        launchId: record.id,
      });
    }
  }
  return samples;
}

function sampleTiming(
  demo: DemoCase,
  phase: "runtime" | "startup",
  find: (variant: DemoVariant) => DemoForm,
  journal: DemoRunJournal,
): readonly DemoSample<string>[] {
  return sampleDemoTiming(demo, (variant, round, retained) => {
    const form = find(variant);
    const reason = retained ? "sample" : "warmup";
    const result = launch(
      journal,
      form,
      demoCommand(form.run, demo),
      phase,
      round,
      retained,
      reason,
    );
    return { result, launchId: journal.lastLaunch!.id };
  });
}

interface DemoMetrics {
  readonly variant: DemoVariant;
  readonly launcherBytes: number;
  readonly executableBytes: number | null;
  readonly sourceBytes: number;
  readonly generatedCBytes: number | null;
  readonly runtimeProcessMs: Distribution;
  readonly startupProcessMs: Distribution;
  readonly peakRssBytes: Distribution;
}

function summarize(
  form: DemoForm,
  startup: readonly DemoSample<string>[],
  runtime: readonly DemoSample<string>[],
  rss: readonly RssSample[],
): DemoMetrics {
  const { variant } = form;
  return {
    variant,
    launcherBytes: form.launcher.bytes,
    executableBytes: form.executable?.bytes ?? null,
    sourceBytes: form.sourceFile.bytes,
    generatedCBytes:
      form.generatedC.length === 0
        ? null
        : form.generatedC.reduce((sum, unit) => sum + unit.bytes, 0),
    runtimeProcessMs: distribution(
      runtime
        .filter((sample) => sample.variant === variant)
        .map(({ processMs }) => processMs),
    ),
    startupProcessMs: distribution(
      startup
        .filter((sample) => sample.variant === variant)
        .map(({ processMs }) => processMs),
    ),
    peakRssBytes: distribution(
      rss
        .filter((sample) => sample.variant === variant)
        .map(({ peakBytes }) => peakBytes),
    ),
  };
}

/** Explicit exclusive-slot provenance supplied by the coordinator. */
export interface DemoMeasurementOptions {
  readonly runId: string;
  readonly conditions: Evidence["conditions"];
}

/** Collect serial, verified populations on the unchanged producing host. */
export function measureDemos(
  manifest: DemoManifest,
  destination: string,
  options: DemoMeasurementOptions,
): void {
  const { runId, conditions } = options;
  const measuredAt = new Date().toISOString();
  validateProvenance({ host: manifest.host, measuredAt, runId, conditions });
  verifyDemoMachine(manifest.machine);
  assert.deepEqual(
    demoHostMetadata(),
    manifest.host,
    "Demo build host or checkout changed",
  );
  requireRssTool();
  const rssTools = ["/usr/bin/time"];
  if (manifest.host.target === "macos-aarch64") rssTools.push("/bin/sh");
  const rssIdentities = rssToolIdentities(rssTools);
  verifyDemoMatrix(manifest);
  mkdirSync(destination);
  const directory = realpathSync(destination);
  save(join(directory, "run.json"), {
    measuredAt,
    runId,
    conditions,
    manifest,
    rssIdentities,
  });
  const journal = new DemoRunJournal(join(directory, "raw"));
  const workloads = comparisonCases.map((demo) => {
    const startupCase = startupCases.find(
      ({ source }) => source === demo.source,
    )!;
    const find = (variant: DemoVariant) =>
      manifest.forms.find(
        (form) =>
          form.source === demo.source &&
          form.variant === variant &&
          form.role === "timed",
      )!;
    const startup = sampleTiming(startupCase, "startup", find, journal);
    const runtime = sampleTiming(demo, "runtime", find, journal);
    const rss = sampleDemoRss(
      manifest.host.target,
      find,
      demo,
      journal,
      rssIdentities,
    );
    return {
      workload: demo,
      startupCase,
      startup,
      runtime,
      rss,
      variants: demoVariants.map((variant) =>
        summarize(find(variant), startup, runtime, rss),
      ),
    };
  });
  const counterJournal = new DemoRunJournal(join(directory, "counter-raw"));
  const observations = observeDemos(manifest, counterJournal);
  verifyDemoMatrix(manifest);
  verifyDemoMachine(manifest.machine);
  assert.deepEqual(
    demoHostMetadata(),
    manifest.host,
    "Demo build host or checkout changed",
  );
  const rawLogs = journal.verify();
  const counterLogs = counterJournal.verify();
  save(join(directory, "observations.json"), { observations, counterLogs });
  verifyDemoRssFiles(
    manifest.host.target,
    workloads.flatMap(({ rss }) => rss),
  );
  verifyDemoRssTools(rssTools, rssIdentities);
  save(join(directory, "measured.json"), {
    schema: "preview-demo-measurement-v1",
    measuredAt,
    runId,
    conditions,
    host: manifest.host,
    workloadContracts: ["examples/README.md", "tests/preview-demos-cases.ts"],
    contractSha256: manifest.contractSha256,
    method: demoMethod,
    buildConfiguration: "optimized",
    sanitizers: [],
    observeSpecialization: false,
    rawLogs,
    counterLogs,
    workloads,
  });
}

async function main(args: readonly string[]): Promise<void> {
  const [action, build, destination, options] = args;
  if (action === "build" && build != null && args.length === 2) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    await buildDemos(build, demoHostMetadata(), env);
  } else if (
    action === "correctness" &&
    build != null &&
    destination != null &&
    args.length === 3
  ) {
    checkDemos(readDemoMatrix(build), destination);
  } else if (
    action === "measure" &&
    build != null &&
    destination != null &&
    options != null &&
    args.length === 4
  ) {
    const measurement: DemoMeasurementOptions = JSON.parse(
      readFileSync(options, "utf8"),
    );
    measureDemos(readDemoMatrix(build), destination, measurement);
  } else {
    throw new Error(
      "Usage: demo-driver.ts build BUILD_DIR | correctness " +
        "BUILD_DIR OUTPUT_DIR | measure BUILD_DIR OUTPUT_DIR SLOT_JSON",
    );
  }
}

if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main(process.argv.slice(2));
}

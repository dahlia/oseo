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

import type { ErrorIntrinsicName, HirExpression } from "./hir.ts";
import type { PrivateIntrinsicName } from "./private-intrinsics.ts";
import type { RegExpMatcherProgram } from "./regexp-matcher.ts";
import type { SourceRange } from "./source.ts";
import type {
  BinaryOperator,
  FunctionKind,
  HintName,
  HintProvenance,
  LocatedSyntax,
  UnaryOperator,
} from "./syntax.ts";
/** A primitive constant retained without lossy textual serialization. */
export type MirConstant =
  | {
      readonly digits: string;
      readonly kind: "bigint";
      readonly radix: 2 | 8 | 10 | 16;
    }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "null" }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "undefined" };

/** A direct call target independent of HIR and source syntax. */
export type MirCallTarget =
  | { readonly kind: "internal-ffi"; readonly adapter: string }
  | { readonly kind: "private-intrinsic"; readonly name: PrivateIntrinsicName }
  | { readonly kind: "builtin-export" }
  | { readonly kind: "console-log" }
  | { readonly kind: "dynamic" }
  | { readonly kind: "super" }
  | {
      readonly kind: "promise-intrinsic";
      readonly method: "all" | "asyncCall" | "awaitThen" | "resolve" | "then";
    }
  | {
      readonly kind: "timer-intrinsic";
      readonly method: "clearTimeout" | "setTimeout";
    }
  | { readonly kind: "module-evaluate" }
  | { readonly kind: "module-import" }
  | { readonly functionId: number; readonly kind: "function" };

/** Hint data copied into MIR without retaining a HIR or syntax object. */
export interface MirHint {
  readonly name: HintName;
  readonly provenance: HintProvenance;
  readonly range: SourceRange;
}

/** Compiler-owned policy for removable guarded specialization. */
export type SpecializationMode = "disabled" | "enabled";

/**
 * The host decision at a rejection checkpoint that finds an unhandled
 * rejection. `"fatal"` ends the program with the first reason, the M4
 * event-loop profile every ordinary executable keeps. `"observe"` records
 * the report and continues, the tolerant test262 host contract that only
 * a test262 harness run selects (ADR 0030).
 */
export type UnhandledRejectionPolicy = "fatal" | "observe";

/** Explicit compiler orchestration options, independent of process globals. */
export interface CompilerOptions {
  /** Main test262 agent's [[CanBlock]]; omitted means true. */
  readonly mainAgentCanBlock?: boolean;
  readonly observeSpecialization?: boolean;
  readonly specialization?: SpecializationMode;
  /**
   * Rejection checkpoint policy of the generated program; omitted means
   * `"fatal"`. It is independent of `test262Host`, so a Script, a module
   * graph, and a split fragment build can select it without host bindings.
   */
  readonly unhandledRejectionPolicy?: UnhandledRejectionPolicy;
  /**
   * Compile the Script for the test262 host: `$262` reads the host object
   * the runtime installs, and every `$262.agent.start` source template the
   * Script contains becomes an agent program compiled beside it. Literal
   * evalScript sources join its dispatcher as ahead-of-time evaluators.
   */
  readonly test262Host?: boolean;
}

/**
 * One `$262.agent.start` source template: the cooked literal text around
 * each numeric hole, and the source identity its agent program reports.
 */
export interface MirAgentTemplate {
  readonly segments: readonly string[];
  readonly sourceId: string;
}

/** One source in the closed set of ahead-of-time host Scripts. */
export interface MirHostScript {
  readonly source: string;
  readonly functionId?: number;
  readonly error?: "syntax" | "unsupported";
  readonly message?: string;
}

/** The test262 host a main program installs before its Script runs. */
export interface MirTest262Host {
  /** Agent policy shared by every realm of the main context. */
  readonly mainAgentCanBlock?: boolean;
  readonly scripts?: readonly MirHostScript[];
  /** Agent program templates, indexed as each agent program's entry. */
  readonly agents: readonly MirAgentTemplate[];
}

/** One MIR-owned function parameter and its specialization hints. */
export interface MirParameter {
  readonly bindingId: number;
  readonly hints: readonly MirHint[];
  readonly name: string;
  readonly range: SourceRange;
  /** Collect every remaining call argument into a fresh array. */
  readonly rest?: true;
}

/** One script-owned lexical binding shared by declared functions. */
export interface MirGlobalBinding {
  readonly id: number;
  readonly name: string;
  /**
   * The source name whose unresolvable reference this hidden binding
   * reports, carried from HIR so the backend can emit the cell that
   * throws that exact ReferenceError.
   */
  readonly unresolvableName?: string;
}

/** One source-located Script lexical name checked against the global object. */
export interface MirGlobalLexicalName {
  readonly id?: number;
  readonly mutable?: boolean;
  readonly name: string;
  readonly range: SourceRange;
}

/**
 * One global-object property and the declaration that creates it. A
 * backend passes the declaration kind through so the runtime can apply
 * CreateGlobalVarBinding or CreateGlobalFunctionBinding when the name
 * already names an intrinsic global property.
 */
export interface MirGlobalObjectBinding extends MirGlobalBinding {
  readonly declaration: "annexb" | "function" | "var";
  readonly range: SourceRange;
}

/** One control destination and the cleanup nesting active at that point. */
export interface MirControlTarget {
  readonly blockId: number;
  readonly cleanupDepth: number;
}

/** One inspectable backend-neutral MIR operation. */
export interface MirOperation {
  /**
   * Selects the accessor slot for `property-define-accessor` and
   * `class-private-method-define`,
   * `class-static-private-method-define`, and the `SetFunctionName`
   * prefix for the accessor closure created by `function-create`.
   */
  readonly accessorKind?: "get" | "set";
  /**
   * A default derived super construction forwards the running function's
   * incoming argument list directly, without reading an iterator.
   */
  readonly forwardArguments?: true;
  readonly argumentListId?: number;
  readonly arguments: readonly number[];
  /** The hole an `agent-hole` operation reads. */
  readonly agentHole?: number;
  readonly arrayLength?: number;
  /**
   * Binding accessed by the operation. A private-name-create replaces this
   * binding with a fresh cell initialized to its new private identity.
   */
  readonly bindingId?: number;
  readonly cacheId?: number;
  readonly constant?: MirConstant;
  readonly detail: string;
  /**
   * Enumerability of the property a `property-define-accessor` defines.
   * A class body's accessor is non-enumerable, unlike an object literal's
   * accessor clause; absent means the enumerable object literal default.
   */
  readonly enumerable?: boolean;
  readonly id: number;
  readonly kind:
    | "add-smi-checked"
    | "argument-list-append"
    | "argument-list-create"
    | "array-append"
    | "array-append-hole"
    | "array-create"
    | "binary"
    | "binding-reset"
    | "box-smi"
    | "branch"
    | "call"
    | "check-status"
    | "class-field-define"
    | "class-heritage"
    | "class-private-field-define"
    | "class-private-method-define"
    | "class-prototype"
    | "class-static-field-define"
    | "class-static-private-field-define"
    | "class-static-private-method-define"
    | "constant"
    | "caught"
    | "completion-set"
    | "construct"
    | "construct-receiver"
    | "derived-return"
    | "delete-object-coercible"
    | "dispose-scope-add"
    | "dispose-scope-await-value"
    | "dispose-scope-awaiting"
    | "dispose-scope-begin"
    | "dispose-scope-continue"
    | "dispose-scope-create"
    | "dispose-scope-dispose"
    | "dispose-scope-result"
    | "error-intrinsic"
    | "symbol-intrinsic"
    | "function-intrinsic"
    | "iterator-intrinsic"
    | "agent-hole"
    | "template-object"
    | "regexp-literal"
    | "count-guard-hit"
    | "count-guard-miss"
    | "count-overflow-miss"
    | "enumerate-get"
    | "enumerate-next"
    | "function-create"
    | "global-environment"
    | "global-this"
    | "guard-object"
    | "guard-shape"
    | "guard-smi"
    | "home-object-bind"
    | "initialize"
    | "instance-elements-init"
    | "is-object"
    | "iterator-close"
    | "iterator-close-result"
    | "iterator-close-start"
    | "iterator-await-result"
    | "iterator-await-start"
    | "iterator-delegate-next"
    | "iterator-delegate-return"
    | "iterator-delegate-throw"
    | "iterator-get"
    | "iterator-next"
    | "join"
    | "load-fixed-slot"
    | "module-namespace-create"
    | "new-target"
    | "to-object"
    | "object-coercible"
    | "object-create"
    | "object-rest"
    | "object-set-prototype"
    | "object-spread"
    | "private-get"
    | "private-in"
    | "private-name-create"
    | "private-set"
    | "property-key"
    | "property-define-accessor"
    | "property-define-data"
    | "property-define-method"
    | "property-delete"
    | "property-get"
    | "property-set"
    | "read"
    | "receiver"
    | "root-store"
    | "super-base"
    | "super-constructor"
    | "super-property-delete"
    | "safepoint"
    | "this-bind"
    | "unbox-smi"
    | "unary"
    | "update-property-cache"
    | "write";
  readonly mutable?: boolean;
  readonly namespaceBindingIds?: readonly number[];
  readonly namespaceNames?: readonly string[];
  /**
   * Marks a `call` in tail position (ECMA-262 15.10). Its block returns
   * its value directly, with only `check-status` and `root-store`
   * metadata between, so the backend may discard the frame before the
   * call runs. Dynamic, console, and timer targets carry it; host targets
   * use the host tail-call ABI without a first-class callable value.
   */
  readonly tail?: true;
  /**
   * The `this` binding of the derived class constructor a tail `call`
   * leaves. The constructor's result rules then apply to the value the
   * whole tail call chain returns, in place of the `derived-return` the
   * frame can no longer run.
   */
  readonly tailThisBindingId?: number;
  /** Cooked strings for one cached tagged-template object. */
  readonly templateCooked?: readonly (string | undefined)[];
  /** Raw strings paired with `templateCooked`. */
  readonly templateRaw?: readonly string[];
  /**
   * The immutable matcher artifact one regular expression literal
   * compiled to during the build. A backend emits it as generated data;
   * evaluating the operation allocates a fresh object over it rather than
   * compiling a pattern.
   */
  readonly regexpProgram?: RegExpMatcherProgram;
  readonly checkedResult?: number;
  readonly abruptTarget?: MirControlTarget;
  readonly completionKind?: "jump" | "normal" | "return" | "throw";
  readonly completionSlot?: number;
  readonly completionTarget?: MirControlTarget;
  readonly errorName?: ErrorIntrinsicName;
  readonly functionId?: number;
  readonly functionKind?: FunctionKind;
  readonly functionLength?: number;
  readonly functionName?: string;
  readonly functionSource?: string;
  /**
   * An agent program's `functionSource` split at its numeric holes: the
   * literal runs around each hole and the hole each gap reads. The source
   * a started agent reflects holds the literal text its start source had
   * at each hole, not the placeholder the compiler resolved.
   */
  readonly functionSourceHoles?: {
    readonly holes: readonly number[];
    readonly runs: readonly string[];
  };
  readonly functionNameBinding?: boolean;
  readonly importedBinding?: boolean;
  readonly hint?: MirHint;
  /**
   * Marks one iterator operation as an asynchronous iteration step,
   * which reads `Symbol.asyncIterator` before falling back to a wrapped
   * synchronous iterator and awaits every result. A `for await` head and
   * a `yield*` inside an asynchronous generator produce these operations,
   * so the synchronous protocol keeps its unconditional lowering.
   */
  readonly iteratorAsync?: true;
  /**
   * A `dispose-scope-create` or `dispose-scope-add` of an `await using`
   * declaration, whose capability or resource carries the async-dispose
   * hint; the synchronous hint leaves it absent.
   */
  readonly disposalAsync?: true;
  /** A `dispose-scope-continue` after its Await rejected. */
  readonly disposalRejected?: true;
  readonly iteratorNextMethodResult?: number;
  readonly iteratorDoneState?: number;
  /** Skip outer AsyncIteratorClose result validation owned by a wrapper. */
  readonly iteratorCloseResultMode?: number;
  /**
   * The asynchronous iterator action started before a traced-frame await.
   * Its promise settles to an iterator result object, except that a
   * delegation return with no asynchronous `return` method settles to the
   * directly awaited return value and records that mode separately.
   */
  readonly iteratorStepKind?:
    | "delegate-next"
    | "delegate-return"
    | "delegate-throw"
    | "next";
  /** Root slot retaining the direct-value result mode across suspension. */
  readonly iteratorValueOnlyResult?: number;
  /** Read `IteratorValue` even when the settled result reports done. */
  readonly iteratorValueWhenDone?: true;
  /**
   * The slot receiving the stepped value. `iterator-next` leaves it
   * `undefined` once the iterator reports exhaustion, while the two
   * delegation operations always store `IteratorValue`, because `yield*`
   * reports the final value as the delegating expression's result.
   */
  readonly iteratorValueResult?: number;
  /**
   * The slot receiving the for-in enumeration record `enumerate-get`
   * creates. The operation's own result is the boolean the head branches
   * on, because ForIn/OfHeadEvaluation reports a break completion for a
   * nullish subject instead of an iterator, so the record slot stays
   * `undefined` in that case and the loop never steps.
   */
  readonly enumerateRecordResult?: number;
  /**
   * The slot receiving the enumerated property key string. Like
   * `iteratorValueResult` it is left `undefined` once the enumeration
   * reports exhaustion.
   */
  readonly enumerateKeyResult?: number;
  readonly operator?: BinaryOperator | UnaryOperator;
  readonly range: SourceRange;
  /**
   * Forces strict-mode property assignment and deletion for one
   * operation lowered inline into a possibly non-strict function. A
   * class body's computed element keys are the only such region: they
   * are strict code even when the enclosing script is not.
   */
  readonly strict?: true;
  /**
   * Marks one `property-get` or `property-set` as a `super` reference,
   * which starts its lookup at the object the operation's first argument
   * names and passes a distinct receiver as its last argument. A getter
   * or setter therefore runs against the enclosing element's `this`, and
   * an assignment that reaches no setter creates its own property on
   * that receiver instead of on the object it looked through.
   */
  readonly superReference?: true;
  readonly target?: MirCallTarget;
}

/** A MIR block terminator. */
export type MirTerminator =
  | {
      readonly kind: "branch";
      readonly test: number;
      readonly whenFalse: number;
      readonly whenTrue: number;
    }
  | {
      readonly kind: "jump";
      readonly target: number;
      readonly values?: readonly number[];
    }
  | {
      readonly kind: "return";
      readonly value: number;
    }
  | {
      /**
       * Suspends the enclosing generator: the saved state records `resume`
       * as the block that continues execution, `value` leaves the generator
       * as the yielded value, and the next resumption stores the sent value
       * in `sent` before running `resume`.
       *
       * A resumption that delivers a return completion, as
       * `%GeneratorPrototype%.return` and an implicit `IteratorClose` do,
       * continues at `returnResume` instead. That block leaves the body the
       * way a `return` statement written at the suspension point would, so
       * every enclosing `finally` and iterator close still runs. A
       * resumption that delivers a throw completion continues at
       * `throwResume`, which raises the sent value at the suspension point.
       *
       * Every yield suspension names both blocks: the synchronous and
       * asynchronous prototype methods deliver either resumption to
       * their body kind. An `awaited` suspension names no
       * `returnResume`, because a rejection is the only abrupt
       * resumption an awaited operand delivers.
       */
      readonly kind: "generator-yield";
      /**
       * True when the suspension is an Await rather than a Yield: `value`
       * is the operand the driver resolves, and the resumption delivers
       * the fulfilled value to `resume` or the rejection to `throwResume`.
       * The suspension leaves no iteration step, so no consumer observes
       * it. Only an asynchronous generator body suspends this way.
       */
      readonly awaited?: true;
      readonly resume: number;
      /**
       * True when `value` already is a complete iterator result object
       * that the resumption reports unchanged. `yield*` suspends this
       * way, because `GeneratorYield` receives the inner iterator's own
       * result object rather than a freshly created one.
       */
      readonly resultObject?: true;
      readonly returnResume?: number;
      readonly sent: number;
      readonly throwResume?: number;
      readonly value: number;
    }
  | {
      readonly completionSlot: number;
      readonly kind: "resume-completion";
      readonly outerAbrupt?: MirControlTarget;
      readonly outerFinalizer?: MirControlTarget;
    }
  | {
      readonly kind: "unreachable";
    };

/** One deterministic control-flow block. */
export interface MirBlock {
  readonly id: number;
  readonly operations: readonly MirOperation[];
  readonly parameters?: readonly number[];
  readonly terminator: MirTerminator;
}

/** Inspectable identity and control-flow anchors for one specialization. */
export interface MirSpecialization {
  readonly genericBlock: number;
  readonly hints: readonly MirHint[];
  readonly joinBlock: number;
  readonly kind: "smi-add";
  readonly range: SourceRange;
}

/** MIR for one declared function or script. */
export interface MirFunction extends LocatedSyntax {
  /** Declaration set for a host Script evaluator with a fresh environment. */
  readonly hostScript?: {
    readonly lexical: readonly MirGlobalLexicalName[];
    readonly objects: readonly MirGlobalObjectBinding[];
  };
  /**
   * The implicit `arguments` binding initialized by the backend from the
   * generic call ABI, present for every function form except an arrow.
   */
  readonly argumentsBindingId?: number;
  /**
   * True when `argumentsBindingId`'s object is the mapped arguments
   * exotic object rather than the ordinary unmapped snapshot, mirroring
   * `HirFunction.argumentsMapped`. The backend uses it to select which
   * runtime constructor the prologue calls.
   */
  readonly argumentsMapped?: true;
  /**
   * An ordinary asynchronous body backed by a traced suspension frame.
   * Calling it still returns one capability promise rather than exposing
   * the frame.
   */
  readonly asyncFunction?: true;
  readonly blocks: readonly MirBlock[];
  /**
   * The `this` binding of a derived class constructor. Every `return`
   * leaves through a `derived-return` operation against this binding, so
   * the constructor cannot produce a receiver that `super()` never bound.
   */
  readonly derivedThisBindingId?: number;
  /** JavaScript `length`, independent from the call ABI parameter count. */
  readonly functionLength: number;
  /**
   * An asynchronous generator body, which is also a `generator` body.
   * Its `await` operands suspend through `generator-yield` as well, so
   * the driver owns every step the body takes and reports each one
   * through a promise.
   */
  readonly asyncGenerator?: true;
  /**
   * A generator body. Calling the function runs only the parameter and
   * environment prologue and returns a suspended generator; the blocks
   * run on resumption and may leave through `generator-yield`.
   */
  readonly generator?: true;
  /**
   * First block executed when a newly created generator is resumed. Blocks
   * reachable before this one initialize non-simple parameters at call time.
   */
  readonly generatorBodyStart?: number;
  readonly id: number;
  readonly kind: "mir-function";
  readonly localBindingIds?: readonly number[];
  readonly name: string;
  /** Number of positional parameters consumed by the generated function. */
  readonly parameterCount: number;
  readonly parameters: readonly MirParameter[];
  /**
   * Logical root identity capacity, including reserved slots above the
   * value and operation identity range. A backend may compact annotation
   * identities that store no value while preserving reserved capacity.
   */
  readonly rootSlotCount: number;
  readonly selfBindingId?: number;
  readonly specialization?: MirSpecialization;
  readonly strict?: boolean;
}

/** Backend-neutral MIR for one source script. */
export interface MirProgram {
  /** Other host Script global binding identities for shared emission. */
  readonly hostObjectBindings?: readonly MirGlobalObjectBinding[];
  readonly functions: readonly MirFunction[];
  readonly globalBindings: readonly MirGlobalBinding[];
  /** Script lexical names checked against restricted global properties. */
  readonly globalLexicalNames?: readonly MirGlobalLexicalName[];
  /**
   * The script bindings the global object also binds as properties, in
   * GlobalDeclarationInstantiation order. A backend installs them once,
   * before the script body runs, so that the property and the binding
   * share one storage location for the whole execution. The list is
   * empty for module code, which adds nothing to the global object.
   */
  readonly globalObjectBindings: readonly MirGlobalObjectBinding[];
  readonly kind: "mir-program";
  readonly script: MirFunction;
  readonly sourceId: string;
  readonly specialization: SpecializationMode;
  readonly observeSpecialization: boolean;
  /** Present on a main program compiled for the test262 host. */
  readonly test262Host?: MirTest262Host;
  /**
   * Present only when the program observes unhandled rejections; absent
   * means the fatal policy, so ordinary programs emit no policy setup.
   */
  readonly unhandledRejectionPolicy?: "observe";
  /**
   * Present on an agent program: its index in the main program's agent
   * table, which names its generated entry.
   */
  readonly agentProgram?: number;
}

export interface MutableMirBlock {
  readonly id: number;
  readonly operations: MirOperation[];
  parameters?: number[];
  terminator: MirTerminator | undefined;
}

export interface MirBuilder {
  readonly abruptTargets: MirControlTarget[];
  /**
   * True while lowering an ordinary asynchronous body. Its `await`
   * operands suspend through the traced frame, while `return` resolves
   * the function capability without AsyncGeneratorAwaitReturn.
   */
  readonly asyncFunction: boolean;
  readonly blocks: MutableMirBlock[];
  readonly loops: {
    readonly breakTarget: MirControlTarget;
    readonly continueTarget: MirControlTarget;
  }[];
  readonly labels: {
    readonly breakTarget: MirControlTarget;
    readonly continueTarget?: MirControlTarget;
    readonly name: string;
  }[];
  /** Labels waiting for the next loop lowering to claim their targets. */
  readonly pendingLabels: string[];
  readonly finalizers: MirControlTarget[];
  /**
   * The capability values of the `using` scopes being lowered, innermost
   * last. A `using` or `await using` declaration adds its value to the
   * innermost one.
   */
  readonly disposalScopes: number[];
  /**
   * True while lowering an asynchronous generator body, whose `await`
   * operands and `yield` operands both suspend rather than drain the
   * scheduler in place. Such a body is always a `generator` body too.
   */
  readonly asyncGenerator: boolean;
  /**
   * The binding holding the key that names the anonymous definition a
   * class field initializer body returns. Set only while lowering such
   * an initializer.
   */
  readonly fieldKeyBindingId?: number;
  /**
   * True while lowering a generator body. Only such a body may end a
   * block with `generator-yield`, because only its root slots survive
   * suspension.
   */
  readonly generator: boolean;
  /**
   * True while lowering a class constructor whose class declares
   * instance fields, so `super()` initializes them where it returns.
   */
  readonly initializesInstanceElements: boolean;
  current: MutableMirBlock;
  nextValue: number;
  readonly specialization: SpecializationMode;
  /**
   * True while lowering code that is strict regardless of the enclosing
   * function's own strictness, so property assignment and deletion report
   * their failures instead of ignoring them.
   */
  strictCode: boolean;
  /** True while lowering a body whose HIR function admits tail calls. */
  readonly tailCalls: boolean;
  /**
   * The derived class constructor `this` binding a tail call carries,
   * set only while lowering such a constructor.
   */
  readonly derivedThisBindingId?: number;
  /**
   * The HIR call and optional-chain expressions the current `return`
   * lowers in tail position. Lowering one of those exact nodes marks its
   * `call` as `tail`.
   */
  readonly pendingTailCalls: Set<HirExpression>;
}

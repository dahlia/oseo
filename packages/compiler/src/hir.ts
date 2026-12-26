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

import type { PrivateIntrinsicName } from "./private-intrinsics.ts";

import type { AgentSourceTemplate } from "./agent-templates.ts";
import type { RegExpMatcherProgram } from "./regexp-matcher.ts";
import type { ByteRange, Diagnostic, SourceRange } from "./source.ts";
import type {
  AssignmentOperator,
  BinaryOperator,
  BindingPatternMode,
  FunctionKind,
  Hint,
  LocatedSyntax,
  LogicalOperator,
  SyntaxFunction,
  SyntaxParameter,
  SyntaxThisMode,
  UnaryOperator,
} from "./syntax.ts";
/** One resolved identifier leaf with explicit binding identity. */
export interface HirBindingIdentifier extends LocatedSyntax {
  readonly bindingId: number;
  readonly functionNameBinding?: true;
  readonly hints: readonly Hint[];
  readonly importedBinding?: true;
  readonly kind: "binding-identifier";
  readonly mutable: boolean;
  readonly name: string;
  /**
   * Ordered innermost-first object environments consulted before this
   * lexical fallback when the target occurs inside `with`.
   */
  readonly withObjectBindingIds?: readonly number[];
  /**
   * The realm global-object property an all-miss write leaf reaches
   * instead of the lexical cell, as for a host Script's `var` or
   * function name whose binding is that property.
   */
  readonly withGlobalFallback?: HirWithGlobalObjectFallback;
  /** Strict SetMutableBinding for a selected with object on a write leaf. */
  readonly globalReference?: HirGlobalReference;
}

/** One lexical assignment fallback behind an ordered `with` object chain. */
export interface HirWithBindingReference {
  readonly bindingId: number;
  readonly functionNameBinding?: boolean;
  readonly importedBinding?: boolean;
  readonly mutable: boolean;
  readonly name: string;
}

/**
 * The hidden binding name of the realm global-object capture. It cannot
 * collide with a source name, and both HIR construction and MIR lowering
 * spell the same identity through it.
 */
export const intrinsicGlobalObjectName = "*intrinsic global object*";

/**
 * The hidden binding name of one module's `import.meta` object. Like
 * the global-object capture it cannot collide with a source name.
 */
export const importMetaName = "*import.meta*";

/**
 * One realm global-object property fallback behind an ordered `with`
 * object chain. An all-miss sloppy or strict write uses this fallback.
 * Sloppy PutValue creates or updates the property. Strict PutValue
 * retains the initial resolution and throws for an unresolved reference
 * or a property lost before the write. The capture and key retain the
 * global property identity instead of storing a value in a hidden cell
 * no later reference would observe.
 */
export interface HirWithGlobalObjectFallback {
  readonly object?: HirExpression;
  readonly name: string;
  readonly objectBindingId: number;
  /**
   * The GetValue a compound, logical, or update write performs first:
   * the global object's property when it exists, and otherwise the
   * hidden cell that throws the unresolvable reference's ReferenceError.
   * A simple assignment never reads, so it carries none.
   */
  readonly read?: HirExpression;
}

/**
 * The uninitialized cell used when a strict global identifier write loses
 * its object property before PutValue.
 */
export interface HirStrictGlobalFallback {
  readonly bindingId: number;
  readonly name: string;
}

/**
 * Marks a property reference as an identifier reference that the global
 * Environment Record resolves through the realm global object. Each
 * record operation tests the property with its own HasProperty, which a
 * Proxy on the global object's prototype chain can observe and answer
 * differently every time: ResolveBinding before the right-hand side,
 * GetBindingValue before a compound or update read, and
 * SetMutableBinding before the write. Only strict code turns a missing
 * property into the ReferenceError that `strictFallback` throws; a
 * non-strict GetBindingValue reads `undefined` and a non-strict PutValue
 * still writes.
 */
export interface HirGlobalReference {
  /** The base is the persistent host Global Environment Record. */
  readonly hostGlobal?: true;
  readonly strictFallback?: HirStrictGlobalFallback;
}

/**
 * GetValue of an identifier reference that the global Environment Record
 * resolves through the realm global object: ResolveBinding's HasProperty,
 * then GetBindingValue's own HasProperty and Get. The three steps share
 * one evaluation of `object` and of the `name` key, because neither can
 * change between them; only the property can, so each test still runs.
 * An absent property at the first test is an unresolvable reference,
 * whose `unresolvable` read throws its ReferenceError.
 */
export interface HirGlobalRead extends LocatedSyntax {
  readonly globalReference: HirGlobalReference;
  readonly kind: "global-read";
  readonly name: string;
  readonly object: HirExpression;
  readonly unresolvable: HirExpression;
}

/** One resolved identifier read through active `with` environments. */
export interface HirWithReference extends LocatedSyntax {
  readonly fallback: HirExpression;
  /** Object Environment Record checks for the selected object. */
  readonly globalReference: HirGlobalReference;
  readonly name: string;
  readonly objectBindingIds: readonly number[];
}

/** One identifier deletion resolved through active object environments. */
export interface HirWithDeleteReference extends LocatedSyntax {
  /** Delete operation used when no active object environment supplies name. */
  readonly fallback: HirExpression;
  readonly kind: "with-delete";
  readonly name: string;
  readonly objectBindingIds: readonly number[];
}

/** One resolved member reference used as an assignment-pattern leaf. */
export interface HirAssignmentMemberTarget extends LocatedSyntax {
  readonly key: HirExpression;
  readonly kind: "assignment-member";
  readonly object: HirExpression;
  /** Name used by named evaluation for a synthetic global target. */
  readonly inferredName?: string;
  /** Present when the leaf is an identifier on the global object. */
  readonly globalReference?: HirGlobalReference;
}

/** One resolved private reference used as an assignment-pattern leaf. */
export interface HirAssignmentPrivateTarget extends LocatedSyntax {
  readonly kind: "assignment-private";
  readonly object: HirExpression;
  readonly privateName: HirPrivateName;
}

/** One resolved initialized element in an array binding pattern. */
export interface HirBindingElement extends LocatedSyntax {
  readonly initializer?: HirExpression;
  readonly pattern: HirBindingPattern;
}

/** One resolved array binding pattern. */
export interface HirArrayBindingPattern extends LocatedSyntax {
  readonly elements: readonly (HirBindingElement | undefined)[];
  readonly kind: "array-binding-pattern";
  readonly rest?: HirBindingPattern;
}

/** One resolved property in an object binding pattern. */
export interface HirObjectBindingProperty extends LocatedSyntax {
  readonly initializer?: HirExpression;
  readonly key: HirExpression;
  readonly pattern: HirBindingPattern;
}

/** One resolved object binding pattern. */
export interface HirObjectBindingPattern extends LocatedSyntax {
  readonly kind: "object-binding-pattern";
  readonly properties: readonly HirObjectBindingProperty[];
  readonly rest?: HirBindingTarget;
}

/** One resolved leaf admitted by a declaration or assignment pattern. */
export type HirBindingTarget =
  | HirAssignmentMemberTarget
  | HirAssignmentPrivateTarget
  | HirBindingIdentifier;

/** One recursively resolved binding or assignment pattern. */
export type HirBindingPattern =
  | HirArrayBindingPattern
  | HirBindingTarget
  | HirObjectBindingPattern;

/** One resolved switch clause sharing the case-block scope. */
export interface HirSwitchCase {
  readonly body: readonly HirStatement[];
  readonly range: SourceRange;
  readonly test?: HirExpression;
}
/** One resolved identifier binding in a classic for statement head. */
export interface HirForBindingDeclaration {
  readonly bindingId: number;
  readonly declarationKind: "const" | "let" | "var";
  /** Present on a `using` or `await using` head; see the const statement. */
  readonly disposal?: "async" | "sync";
  readonly hint: Hint | undefined;
  readonly initializer: HirExpression;
  readonly kind: "binding";
  readonly name: string;
  readonly range: SourceRange;
}

/** One resolved recursive pattern in a classic for statement head. */
export interface HirForPatternDeclaration {
  readonly declarationKind: "const" | "let" | "var";
  readonly initializer: HirExpression;
  readonly kind: "pattern";
  readonly pattern: HirBindingPattern;
  readonly range: SourceRange;
}

/** One resolved declaration in a classic for statement head. */
export type HirForDeclaration =
  | HirForBindingDeclaration
  | HirForPatternDeclaration;
/** One resolved for-of target with explicit binding identity. */
export type HirForOfTarget =
  | {
      readonly bindingId: number;
      readonly declarationKind: "const" | "let" | "var";
      /** Present on a `using` or `await using` head. */
      readonly disposal?: "async" | "sync";
      readonly hint: Hint | undefined;
      readonly kind: "declaration";
      readonly mutable: boolean;
      readonly name: string;
      readonly range: SourceRange;
    }
  | {
      readonly declarationKind: "const" | "let" | "var";
      readonly kind: "pattern-declaration";
      readonly pattern: HirBindingPattern;
      readonly range: SourceRange;
    }
  | {
      readonly kind: "assignment-pattern";
      readonly pattern: HirBindingPattern;
      readonly range: SourceRange;
    }
  | {
      readonly bindingId: number;
      readonly functionNameBinding?: true;
      readonly importedBinding?: true;
      readonly kind: "binding";
      readonly mutable: boolean;
      readonly name: string;
      readonly range: SourceRange;
      readonly withObjectBindingIds?: readonly number[];
      /** The global-object property an all-miss write reaches instead. */
      readonly withGlobalFallback?: HirWithGlobalObjectFallback;
      /** Strict SetMutableBinding for a selected with object. */
      readonly globalReference?: HirGlobalReference;
    }
  | {
      readonly key: HirExpression;
      readonly kind: "property";
      readonly object: HirExpression;
      readonly range: SourceRange;
      readonly globalReference?: HirGlobalReference;
    }
  | {
      readonly kind: "private";
      readonly object: HirExpression;
      readonly privateName: HirPrivateName;
      readonly range: SourceRange;
    };

/**
 * One resolved for-in head target with explicit binding identity.
 *
 * The enumerate head stores through the same references an iterate head
 * does, so it shares that resolved shape. Array patterns consume the String
 * key through the realm's String iterator before storing their leaves.
 */
export type HirForInTarget = HirForOfTarget;

/**
 * The named error constructors the profile admits as intrinsic values.
 * An unshadowed reference to one of these names resolves to the
 * runtime-owned constructor instead of an unknown-binding diagnostic.
 */
export type ErrorIntrinsicName =
  | "AggregateError"
  | "Error"
  | "EvalError"
  | "RangeError"
  | "ReferenceError"
  | "SyntaxError"
  | "TypeError"
  | "URIError";

const errorIntrinsicNames: readonly ErrorIntrinsicName[] = [
  "AggregateError",
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
];

export function errorIntrinsicName(
  name: string,
): ErrorIntrinsicName | undefined {
  return errorIntrinsicNames.find((candidate) => candidate === name);
}

/**
 * Global names ECMA-262 clause 19 requires of every realm in ECMAScript
 * 2025, the candidate edition ADR 0013 pins, plus the Annex B `escape`
 * and `unescape` that ADR 0032 brings into the claim and the three
 * explicit resource management constructors. A conforming realm
 * always resolves these names, so a `typeof` of one can never take the
 * unresolvable reference's `"undefined"` answer; a name this profile has
 * not admitted as a value must be rejected instead of misreported.
 */
const standardGlobalNames: ReadonlySet<string> = new Set([
  "AggregateError",
  "Array",
  "ArrayBuffer",
  "AsyncDisposableStack",
  "Atomics",
  "BigInt",
  "BigInt64Array",
  "BigUint64Array",
  "Boolean",
  "DataView",
  "Date",
  "DisposableStack",
  "Error",
  "EvalError",
  "FinalizationRegistry",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "Function",
  "Infinity",
  "Int16Array",
  "Int32Array",
  "Int8Array",
  "Iterator",
  "JSON",
  "Map",
  "Math",
  "NaN",
  "Number",
  "Object",
  "Promise",
  "Proxy",
  "RangeError",
  "ReferenceError",
  "Reflect",
  "RegExp",
  "Set",
  "SharedArrayBuffer",
  "String",
  "SuppressedError",
  "Symbol",
  "SyntaxError",
  "TypeError",
  "URIError",
  "Uint16Array",
  "Uint32Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "WeakMap",
  "WeakRef",
  "WeakSet",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "escape",
  "eval",
  "globalThis",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
  "undefined",
  "unescape",
]);

/**
 * Whether ECMA-262 requires every realm of the pinned edition to bind
 * `name` as a global, ignoring what this profile has admitted so far.
 */
export function isStandardGlobalName(name: string): boolean {
  return standardGlobalNames.has(name);
}

const typedArrayIntrinsicNames: ReadonlySet<string> = new Set([
  "BigInt64Array",
  "BigUint64Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "Int16Array",
  "Int32Array",
  "Int8Array",
  "Uint16Array",
  "Uint32Array",
  "Uint8Array",
  "Uint8ClampedArray",
]);

/** Whether `name` identifies one concrete TypedArray constructor. */
export function isTypedArrayIntrinsicName(name: string): boolean {
  return typedArrayIntrinsicNames.has(name);
}

/**
 * How ECMA-262's global object already binds one intrinsic global name,
 * which is what decides whether a Script's own top-level declaration of
 * that name creates an ordinary global-object property.
 *
 * `restricted` names the three value properties ECMA-262 defines as
 * non-writable, non-enumerable, and non-configurable, which is what
 * makes HasRestrictedGlobalProperty true for them. `replaceable` names
 * the intrinsic objects, which are writable and configurable, so a
 * function declaration may legally replace them.
 *
 * Only names this profile admits as values belong here. A name it
 * recognizes solely as a call target, such as `Object` or `console`,
 * is not a value in this realm; referring to one by name is already a
 * source-located diagnostic, so no declaration of it can collide with
 * an intrinsic property.
 */
export type IntrinsicGlobalKind = "replaceable" | "restricted";

/**
 * How the global object binds `name`, or `undefined` when it is an
 * ordinary name this realm gives no intrinsic value.
 */
export function intrinsicGlobalKind(
  name: string,
): IntrinsicGlobalKind | undefined {
  if (name === "undefined" || name === "NaN" || name === "Infinity") {
    return "restricted";
  }
  if (
    name === "Array" ||
    name === "ArrayBuffer" ||
    name === "Atomics" ||
    name === "BigInt" ||
    name === "Boolean" ||
    name === "AsyncDisposableStack" ||
    name === "DataView" ||
    name === "Date" ||
    name === "DisposableStack" ||
    name === "Function" ||
    name === "Iterator" ||
    name === "JSON" ||
    name === "Map" ||
    name === "Math" ||
    name === "Number" ||
    name === "Object" ||
    name === "process" ||
    name === "Promise" ||
    name === "Proxy" ||
    name === "Reflect" ||
    name === "RegExp" ||
    name === "String" ||
    name === "Set" ||
    name === "SharedArrayBuffer" ||
    name === "SuppressedError" ||
    name === "Symbol" ||
    name === "FinalizationRegistry" ||
    name === "WeakMap" ||
    name === "WeakRef" ||
    name === "WeakSet" ||
    name === "decodeURI" ||
    name === "decodeURIComponent" ||
    name === "encodeURI" ||
    name === "encodeURIComponent" ||
    name === "escape" ||
    name === "eval" ||
    name === "globalThis" ||
    name === "isFinite" ||
    name === "isNaN" ||
    name === "parseFloat" ||
    name === "parseInt" ||
    name === "unescape" ||
    isTypedArrayIntrinsicName(name) ||
    errorIntrinsicName(name) != null
  ) {
    return "replaceable";
  }
  return undefined;
}

/**
 * True for an anonymous function or class definition, which
 * NamedEvaluation names from the key or binding that stores it. A static
 * key is already resolved during HIR name inference; this decides
 * whether a key must also reach the closure at run time.
 */
export function anonymousDefinition(expression: HirExpression): boolean {
  if (expression.kind === "function") return expression.name === "";
  return (
    expression.kind === "class" &&
    expression.constructorFunction.kind === "function" &&
    expression.constructorFunction.name === ""
  );
}

/** A resolved call target in HIR. */
export type HirCallTarget =
  | { readonly kind: "internal-ffi"; readonly adapter: string }
  | { readonly kind: "private-intrinsic"; readonly name: PrivateIntrinsicName }
  | { readonly kind: "builtin-export" }
  | {
      /** A host Script binding can shadow an otherwise private call target. */
      readonly kind: "host-runtime-intrinsic";
      readonly name: "console" | "setTimeout" | "clearTimeout";
      readonly objectBindingIds: readonly number[];
      readonly reference: HirGlobalRead;
    }
  | {
      readonly kind: "console-log";
    }
  | {
      readonly kind: "promise-intrinsic";
      readonly method: "all" | "asyncCall" | "awaitThen" | "resolve" | "then";
    }
  | {
      readonly kind: "timer-intrinsic";
      readonly method: "clearTimeout" | "setTimeout";
    }
  | {
      /**
       * Installs the module table and evaluates the entry through the
       * runtime module evaluation driver. Only a module graph's top-level
       * script calls it.
       */
      readonly kind: "module-evaluate";
    }
  | {
      /**
       * EvaluateImportCall for one static-specifier `import()`. The only
       * argument is the constant module table index of the build-time
       * target; the call returns a new promise and evaluates nothing
       * before a later job.
       */
      readonly kind: "module-import";
    }
  | {
      readonly callee: HirExpression;
      readonly kind: "dynamic";
    }
  | {
      /**
       * A `super()` call. It constructs the enclosing constructor's
       * [[Prototype]] and binds the result to the derived constructor's
       * `this` binding, which the target names so lowering can reach it
       * without re-resolving the class.
       */
      readonly kind: "super";
      /** Forward the incoming list without evaluating a source spread. */
      readonly forwardArguments?: true;
      readonly thisBinding: HirClassThisBinding;
    }
  | {
      readonly key: HirExpression;
      readonly kind: "method";
      readonly object: HirExpression;
    }
  | {
      /**
       * A private member call. The callee is the private element the
       * object carries, and the object stays the receiver, so no
       * property lookup and no separate receiver expression exist.
       */
      readonly kind: "private-method";
      readonly object: HirExpression;
      readonly privateName: HirPrivateName;
    };

/** One resolved spread entry retained inside an HIR array literal. */
export interface HirArraySpreadElement extends LocatedSyntax {
  readonly argument: HirExpression;
  readonly kind: "spread";
}

/** One ordinary, spread, or elided HIR array literal entry. */
export type HirArrayElement = HirArraySpreadElement | HirExpression | undefined;

/**
 * One resolved regular expression literal. The matcher artifact the
 * frontend compiled contains no binding, so resolution preserves the
 * owned frontend data unchanged.
 */
export interface HirRegExpLiteral extends LocatedSyntax {
  readonly kind: "regexp";
  readonly matcher: RegExpMatcherProgram;
}

/**
 * One resolved template object argument. Its strings contain no bindings,
 * so resolution preserves the owned frontend data unchanged.
 */
export interface HirTemplateObject extends LocatedSyntax {
  readonly cooked: readonly (string | undefined)[];
  readonly kind: "template-object";
  readonly raw: readonly string[];
}

/** One resolved spread entry retained inside an HIR call argument list. */
export interface HirSpreadArgument extends LocatedSyntax {
  readonly argument: HirExpression;
  readonly kind: "spread";
}

/** One ordinary or spread HIR call argument. */
export type HirCallArgument = HirExpression | HirSpreadArgument;

/** One resolved property or call step in an optional chain. */
export type HirOptionalChainLink =
  | (LocatedSyntax & {
      readonly key: HirExpression;
      readonly kind: "member";
      readonly optional: boolean;
    })
  | (LocatedSyntax & {
      readonly kind: "private-member";
      readonly optional: boolean;
      readonly privateName: HirPrivateName;
    })
  | (LocatedSyntax & {
      readonly arguments: readonly HirCallArgument[];
      readonly chainBoundary?: true;
      readonly kind: "call";
      readonly optional: boolean;
    });

/** One data, shorthand, method, or accessor HIR object literal entry. */
export interface HirObjectDefinition {
  /** A get or set accessor; absent for a data, shorthand, or method
   * property. */
  readonly accessorKind?: "get" | "set";
  readonly key: HirExpression;
  readonly kind: "definition";
  /**
   * Whether this colon-form definition sets [[Prototype]] instead of an
   * own property. At most one may appear in each object literal.
   */
  readonly prototypeSetter?: true;
  readonly value: HirExpression;
}

/** One resolved spread entry retained inside an HIR object literal. */
export interface HirObjectSpreadProperty extends LocatedSyntax {
  readonly argument: HirExpression;
  readonly kind: "spread";
}

/** One defined or spread HIR object literal property. */
export type HirObjectProperty = HirObjectDefinition | HirObjectSpreadProperty;

/**
 * One resolved private name. The binding holds the private name value
 * the class evaluation created, so every element and reference in the
 * class body reaches the same identity, and a second evaluation of the
 * same class creates a distinct one.
 */
export interface HirPrivateName {
  readonly bindingId: number;
  /** The declared name, including its leading `#`. */
  readonly name: string;
}

/**
 * A private element name standing where a class element key stands. It
 * is not an expression: it names an element the object carries outside
 * its properties, so lowering never converts it to a property key.
 */
export interface HirPrivateNameKey extends LocatedSyntax {
  readonly kind: "private-name";
  readonly privateName: HirPrivateName;
}

/** One resolved method or accessor definition in an HIR class body. */
export interface HirClassMethod extends LocatedSyntax {
  /** A get or set accessor; absent for an ordinary method definition. */
  readonly accessorKind?: "get" | "set";
  readonly key: HirExpression | HirPrivateNameKey;
  readonly kind: "method";
  /**
   * True for a `static` element, which is defined on the constructor
   * itself instead of on its prototype object.
   */
  readonly staticPlacement?: true;
  readonly value: HirExpression;
}

/**
 * One resolved field definition in an HIR class body. The initializer
 * is resolved as its own function, so it reads the class scope instead
 * of the constructor's parameters and takes the object the field is
 * defined on as its receiver: the instance under construction for an
 * instance field and the constructor itself for a `static` one.
 */
export interface HirClassField extends LocatedSyntax {
  /**
   * The closure that produces the field's value, absent for a field
   * declared without an initializer, whose value is `undefined`.
   */
  readonly initializer?: HirExpression;
  readonly key: HirExpression | HirPrivateNameKey;
  /**
   * Where the evaluated key is stored for the initializer to read,
   * present only when the initializer is an anonymous definition whose
   * key is not a static string. The cell is created and filled where
   * the element appears, so the closure that captures it observes the
   * one key evaluation the class body performs.
   */
  readonly keyNameBindingId?: number;
  readonly kind: "field";
  /**
   * True for a `static` field, which the class definition defines on the
   * constructor after every element is in place, rather than recording
   * for each instance the constructor builds.
   */
  readonly staticPlacement?: true;
}

/**
 * One resolved `static { ... }` initialization block. The block body is
 * resolved as its own function, so it reads the class scope and takes
 * the constructor as its receiver, and the class definition calls that
 * closure once and discards whatever it produces.
 */
export interface HirClassStaticBlock extends LocatedSyntax {
  /** The closure holding the block's statements. */
  readonly body: HirExpression;
  readonly kind: "static-block";
}

/** One element admitted by an HIR class body. */
export type HirClassElement =
  | HirClassField
  | HirClassMethod
  | HirClassStaticBlock;

/**
 * The immutable binding a named class holds in its own lexical
 * environment. Only the class body reaches it.
 */
export interface HirClassNameBinding {
  readonly bindingId: number;
  readonly name: string;
}

/**
 * The `this` binding a derived class constructor owns. It starts
 * uninitialized, so reading `this` before `super()` throws a
 * `ReferenceError`, and `super()` initializes it with whatever the parent
 * constructor produced. A base class constructor has no such binding and
 * reads its receiver directly.
 */
export interface HirClassThisBinding {
  readonly bindingId: number;
}

/** A resolved, normalized HIR expression. */
export type HirExpression =
  | (LocatedSyntax & {
      readonly kind: "global-environment";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly argument: HirExpression;
      readonly kind: "await";
    })
  | (LocatedSyntax & {
      /** Absent for a bare `yield`, which sends `undefined` out. */
      readonly argument?: HirExpression;
      /**
       * True for `yield*`, which delegates every resumption to the
       * operand's iterator. The grammar requires an operand, so a
       * delegating expression always carries an `argument`.
       */
      readonly delegate?: true;
      readonly kind: "yield";
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly functionNameBinding?: boolean;
      readonly importedBinding?: boolean;
      readonly kind: "binding-set";
      readonly mutable: boolean;
      readonly name: string;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly functionNameBinding?: boolean;
      readonly importedBinding?: boolean;
      readonly kind: "binding-update";
      readonly mutable: boolean;
      readonly name: string;
      readonly operator: AssignmentOperator;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly functionNameBinding?: boolean;
      readonly importedBinding?: boolean;
      readonly kind: "binding-step";
      readonly mutable: boolean;
      readonly name: string;
      readonly operator: "++" | "--";
      readonly prefix: boolean;
    })
  | (LocatedSyntax & {
      readonly fallback: HirWithBindingReference | HirWithGlobalObjectFallback;
      /** Object Environment Record checks for the retained reference. */
      readonly globalReference: HirGlobalReference;
      readonly kind: "with-set";
      readonly name: string;
      readonly objectBindingIds: readonly number[];
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly fallback: HirWithBindingReference | HirWithGlobalObjectFallback;
      /** Object Environment Record checks for the retained reference. */
      readonly globalReference: HirGlobalReference;
      readonly kind: "with-update";
      readonly name: string;
      readonly objectBindingIds: readonly number[];
      readonly operator: AssignmentOperator;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly fallback: HirWithBindingReference | HirWithGlobalObjectFallback;
      /** Object Environment Record checks for the retained reference. */
      readonly globalReference: HirGlobalReference;
      readonly kind: "with-step";
      readonly name: string;
      readonly objectBindingIds: readonly number[];
      readonly operator: "++" | "--";
      readonly prefix: boolean;
    })
  | (LocatedSyntax & {
      readonly kind: "destructuring-set";
      readonly pattern: HirBindingPattern;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly elements: readonly HirArrayElement[];
      readonly kind: "array";
    })
  | HirTemplateObject
  | (LocatedSyntax & {
      readonly kind: "binary";
      readonly left: HirExpression;
      readonly operator: BinaryOperator;
      readonly right: HirExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "boolean";
      readonly value: boolean;
    })
  | (LocatedSyntax & {
      readonly arguments: readonly HirCallArgument[];
      readonly kind: "call";
      readonly target: HirCallTarget;
    })
  | (LocatedSyntax & {
      readonly alternate: HirExpression;
      readonly consequent: HirExpression;
      readonly kind: "conditional";
      readonly test: HirExpression;
    })
  | HirGlobalRead
  | (LocatedSyntax & {
      readonly kind: "logical";
      readonly left: HirExpression;
      readonly operator: LogicalOperator;
      readonly right: HirExpression;
    })
  | (LocatedSyntax & {
      readonly expressions: readonly HirExpression[];
      readonly kind: "sequence";
    })
  | (LocatedSyntax & {
      readonly functionId: number;
      readonly functionKind: FunctionKind;
      readonly kind: "function";
      readonly name: string;
      readonly functionLength: number;
      readonly sourceText?: string;
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly kind: "binding";
      readonly name: string;
    })
  | (HirWithReference & {
      readonly kind: "with-get";
    })
  | (LocatedSyntax & {
      readonly errorName: ErrorIntrinsicName;
      readonly kind: "error-intrinsic";
    })
  | (LocatedSyntax & {
      /** The call whose result cannot be assigned, evaluated first. */
      readonly call: HirExpression;
      /** The ReferenceError constructed and thrown after the call. */
      readonly error: HirExpression;
      readonly kind: "invalid-assignment-target";
    })
  | (LocatedSyntax & {
      readonly kind: "function-intrinsic";
    })
  | (LocatedSyntax & {
      readonly kind: "iterator-intrinsic";
    })
  | (LocatedSyntax & {
      /**
       * One numeric hole of an agent program compiled from a
       * `$262.agent.start` source template: the Number the started
       * agent's source text carried at this position.
       */
      readonly index: number;
      readonly kind: "agent-hole";
    })
  | (LocatedSyntax & {
      readonly kind: "symbol-intrinsic";
    })
  | (LocatedSyntax & {
      readonly kind: "null";
    })
  | (LocatedSyntax & {
      readonly entries: readonly {
        readonly bindingId: number;
        readonly name: string;
      }[];
      readonly kind: "module-namespace";
    })
  | (LocatedSyntax & {
      readonly arguments: readonly HirCallArgument[];
      readonly callee: HirExpression;
      readonly kind: "new";
    })
  | (LocatedSyntax & {
      /**
       * The class constructor closure, whose `name` is the class name and
       * whose value is the class itself.
       */
      readonly constructorFunction: HirExpression;
      readonly elements: readonly HirClassElement[];
      /**
       * The evaluated `extends` operand, present exactly for a derived
       * class. It is evaluated in the class's own lexical environment,
       * before the constructor closure exists.
       */
      readonly heritage?: HirExpression;
      readonly kind: "class";
      /**
       * Present only for a named class. It is initialized after every
       * element is defined, so a computed key that reads it observes the
       * temporal dead zone.
       */
      readonly nameBinding?: HirClassNameBinding;
      /**
       * The private names this class body declares, in declaration
       * order. The class evaluation creates one value per entry before
       * any element is defined, so every element and every reference in
       * the body shares that identity and a second evaluation of the
       * same class produces names no earlier instance carries.
       */
      readonly privateNames?: readonly HirPrivateName[];
    })
  | (LocatedSyntax & {
      readonly kind: "object";
      readonly properties: readonly HirObjectProperty[];
    })
  | (LocatedSyntax & {
      readonly base: HirExpression;
      /** Delete the final live reference, or return true on a short path. */
      readonly delete?: true;
      readonly kind: "optional-chain";
      readonly links: readonly HirOptionalChainLink[];
    })
  | (LocatedSyntax & {
      /** The evaluated non-reference value is discarded after abrupt checks. */
      readonly argument: HirExpression;
      readonly kind: "delete-value";
    })
  | HirWithDeleteReference
  | (LocatedSyntax & {
      readonly key: HirExpression;
      readonly kind: "property-delete";
      readonly object: HirExpression;
    })
  | (LocatedSyntax & {
      readonly key: HirExpression;
      readonly kind: "property-get";
      readonly object: HirExpression;
    })
  | (LocatedSyntax & {
      readonly key: HirExpression;
      readonly kind: "property-set";
      readonly object: HirExpression;
      readonly globalReference?: HirGlobalReference;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly key: HirExpression;
      readonly kind: "property-update";
      readonly object: HirExpression;
      readonly operator: AssignmentOperator;
      readonly globalReference?: HirGlobalReference;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly key: HirExpression;
      readonly kind: "property-step";
      readonly object: HirExpression;
      readonly operator: "++" | "--";
      readonly prefix: boolean;
      readonly globalReference?: HirGlobalReference;
    })
  | (LocatedSyntax & {
      /**
       * A private member reference. The name is already resolved to the
       * class body that declared it, so lowering reads the private name
       * value from its binding and asks the object for that element
       * instead of looking a property key up along a prototype chain.
       */
      readonly kind: "private-get";
      readonly object: HirExpression;
      readonly privateName: HirPrivateName;
    })
  | (LocatedSyntax & {
      /**
       * A private brand check. The name is resolved lexically, so
       * lowering only evaluates the selected object and asks whether it
       * carries the corresponding private element.
       */
      readonly kind: "private-in";
      readonly object: HirExpression;
      readonly privateName: HirPrivateName;
    })
  | (LocatedSyntax & {
      readonly kind: "private-set";
      readonly object: HirExpression;
      readonly privateName: HirPrivateName;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "private-update";
      readonly object: HirExpression;
      readonly operator: AssignmentOperator;
      readonly privateName: HirPrivateName;
      readonly value: HirExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "private-step";
      readonly object: HirExpression;
      readonly operator: "++" | "--";
      readonly prefix: boolean;
      readonly privateName: HirPrivateName;
    })
  | (LocatedSyntax & {
      /** Separator-free source digits, without the radix prefix or `n`. */
      readonly digits: string;
      readonly kind: "bigint";
      readonly radix: 2 | 8 | 10 | 16;
    })
  | HirRegExpLiteral
  | (LocatedSyntax & {
      readonly kind: "number";
      readonly value: number;
    })
  | (LocatedSyntax & {
      readonly kind: "string";
      readonly value: string;
    })
  | (LocatedSyntax & {
      readonly kind: "this";
      readonly thisMode: SyntaxThisMode;
    })
  | (LocatedSyntax & {
      /**
       * The `super` operand of a property reference. It stands only as
       * the `object` of a property get, delete, set, update, or step
       * expression, of a `method` call target, of an
       * `assignment-member` destructuring leaf, or of a `property`
       * for-of or for-in head target. Lowering starts the
       * lookup at the running function's home object prototype and keeps
       * `receiver` as the value a getter, setter, or method call
       * receives as `this`, which is the resolved `this` of the
       * enclosing class element and therefore the derived constructor's
       * binding where one exists. A target position lowers that pair
       * once per stored value and holds it until the value exists,
       * because PutValue runs after the iterator step or property read
       * that produces it. A delete operand reads `receiver` for
       * its temporal dead zone alone: ECMA-262 rejects the evaluated
       * `super` reference before any lookup starts, so no home object
       * prototype is read and no receiver is carried further.
       */
      readonly kind: "super-base";
      readonly receiver: HirExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "new-target";
    })
  | (LocatedSyntax & {
      readonly argument: HirExpression;
      readonly kind: "unary";
      readonly operator: UnaryOperator;
    })
  | (LocatedSyntax & {
      readonly kind: "undefined";
    });

/** A resolved HIR statement with explicit binding identity. */
export type HirStatement =
  | (LocatedSyntax & {
      readonly body: readonly HirStatement[];
      readonly kind: "block";
    })
  | (LocatedSyntax & {
      readonly kind: "break";
      readonly label?: string;
    })
  | (LocatedSyntax & {
      readonly kind: "continue";
      readonly label?: string;
    })
  | (LocatedSyntax & {
      readonly body: HirStatement;
      readonly kind: "do-while";
      readonly test: HirExpression;
    })
  | (LocatedSyntax & {
      readonly body: HirStatement;
      readonly kind: "labeled";
      readonly label: string;
    })
  | (LocatedSyntax & {
      readonly body: HirStatement;
      readonly declarations?: readonly HirForDeclaration[];
      readonly init?: HirExpression;
      readonly kind: "for";
      readonly test?: HirExpression;
      readonly update?: HirExpression;
    })
  | (LocatedSyntax & {
      /**
       * The enumerate head. A nullish subject skips the whole statement
       * and no completion ever closes the enumeration, so it lowers
       * separately from the iterate head it shares targets with.
       */
      readonly body: HirStatement;
      readonly kind: "for-in";
      readonly subject: HirExpression;
      readonly target: HirForInTarget;
    })
  | (LocatedSyntax & {
      /** `for await`, which awaits each asynchronous iteration step. */
      readonly awaited?: true;
      readonly body: HirStatement;
      readonly iterable: HirExpression;
      readonly kind: "for-of";
      readonly target: HirForOfTarget;
    })
  | (LocatedSyntax & {
      readonly cases: readonly HirSwitchCase[];
      readonly discriminant: HirExpression;
      /**
       * Every clause's function declaration, instantiated once at
       * CaseBlock entry regardless of which clause runs, which is
       * ECMA-262's BlockDeclarationInstantiation for a CaseBlock. Absent
       * when no clause declares a function.
       */
      readonly functionInits?: readonly HirStatement[];
      readonly kind: "switch";
    })
  | (LocatedSyntax & {
      readonly declarationKind: "const" | "let" | "var";
      readonly initializer: HirExpression;
      readonly kind: "binding-pattern";
      readonly mode: BindingPatternMode;
      readonly pattern: HirBindingPattern;
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly hint: Hint | undefined;
      readonly initializer: HirExpression;
      readonly kind: "binding-init";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly hint: Hint | undefined;
      readonly initializer: HirExpression;
      /**
       * Present on a `using` (`"sync"`) or `await using` (`"async"`)
       * declaration, which binds like `const` and also adds its value to
       * the enclosing scope's DisposeCapability.
       */
      readonly disposal?: "async" | "sync";
      readonly kind: "const";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly bindingId: number;
      readonly hint: Hint | undefined;
      readonly initializer: HirExpression;
      readonly kind: "let";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly expression: HirExpression;
      /** A lowered var initializer has an empty Statement completion. */
      readonly emptyCompletion?: true;
      readonly kind: "expression";
    })
  | (LocatedSyntax & {
      /**
       * True when `bindingId` names a parameter or the implicit
       * `arguments` binding that FunctionDeclarationInstantiation already
       * initialized, so this statement writes through that existing
       * binding instead of initializing a fresh one.
       */
      readonly alreadyInitialized?: true;
      readonly bindingId: number;
      readonly functionId: number;
      readonly functionKind: FunctionKind;
      readonly functionName: string;
      readonly kind: "function-init";
      readonly name: string;
      readonly functionLength: number;
      readonly sourceText?: string;
    })
  | (LocatedSyntax & {
      readonly alternate: HirStatement | undefined;
      readonly consequent: HirStatement;
      readonly kind: "if";
      readonly test: HirExpression;
    })
  | (LocatedSyntax & {
      readonly expression: HirExpression | undefined;
      readonly kind: "return";
    })
  | (LocatedSyntax & {
      readonly expression: HirExpression;
      readonly kind: "throw";
    })
  | (LocatedSyntax & {
      readonly block: HirStatement;
      readonly handler:
        | {
            readonly body: HirStatement;
            /**
             * Resolved CatchParameter, or `undefined` for the optional
             * catch binding form, which binds nothing and resolves its
             * body without a catch-parameter scope.
             */
            readonly pattern: HirBindingPattern | undefined;
            readonly range: SourceRange;
          }
        | undefined;
      readonly finalizer: HirStatement | undefined;
      readonly kind: "try";
    })
  | (LocatedSyntax & {
      readonly body: HirStatement;
      readonly kind: "while";
      readonly test: HirExpression;
    })
  | (LocatedSyntax & {
      readonly body: HirStatement;
      /**
       * Hidden uninitialized fallbacks used only when an object property
       * may supply a name that has no statically owned lexical binding.
       */
      readonly fallbackBindings: readonly {
        readonly bindingId: number;
        readonly name: string;
      }[];
      readonly kind: "with";
      /** Hidden cell containing the evaluated object for this execution. */
      readonly objectBindingId: number;
      readonly object: HirExpression;
    });

/** A resolved function parameter. */
export interface HirParameter extends SyntaxParameter {
  readonly bindingId: number;
}

/** One statically resolved HIR function. */
export interface HirFunction extends LocatedSyntax {
  /**
   * The implicit `arguments` binding initialized from the call arguments
   * before parameter initialization. Every function form except an arrow
   * declares one, so an arrow's own `arguments` reference resolves to the
   * nearest enclosing form's binding instead.
   */
  readonly argumentsBindingId?: number;
  /**
   * True when `argumentsBindingId`'s object is the mapped arguments
   * exotic object rather than the ordinary unmapped snapshot. ECMA-262
   * admits the mapped form only for a non-strict function whose
   * parameter list is simple; a present `argumentsBindingId` with this
   * absent keeps the existing unmapped object.
   */
  readonly argumentsMapped?: true;
  readonly body: readonly HirStatement[];
  /**
   * Present exactly on a derived class constructor. Every `return` leaves
   * through this binding, so a constructor that never reached `super()`
   * throws a `ReferenceError` instead of producing an unbound receiver.
   */
  readonly derivedThisBindingId?: number;
  /**
   * The binding holding the field key that names this class field
   * initializer's anonymous result, which is ECMA-262's
   * [[ClassFieldInitializerName]]. Present only on such an initializer.
   */
  readonly fieldKeyBindingId?: number;
  /** JavaScript `length`, independent from the call ABI parameter count. */
  readonly functionLength: number;
  readonly functionKind: FunctionKind;
  /**
   * Number of leading HIR statements that a generator call executes before
   * returning its suspended generator object.
   */
  readonly generatorCallStatementCount?: number;
  readonly id: number;
  /**
   * True on a class constructor whose class declares instance fields.
   * The constructor runs them against the instance under construction:
   * a base constructor before its body, and a derived one where
   * `super()` returns.
   */
  readonly initializesInstanceElements?: true;
  readonly kind: "hir-function";
  readonly localBindingIds: readonly number[];
  readonly name: string;
  readonly parameters: readonly HirParameter[];
  readonly returnHints: readonly Hint[];
  /** Original ECMAScript source text retained for callable reflection. */
  readonly sourceText?: string;
  readonly selfBindingId?: number;
  readonly strict?: boolean;
  /**
   * True when the body is an ECMA-262 FunctionBody or ConciseBody whose
   * tail position calls are proper tail calls (15.10.1): strict source
   * code of an ordinary, arrow, method, accessor, or class constructor
   * function. Generator and async bodies never set it, and neither does
   * any function the compiler synthesizes, such as a class field
   * initializer, whose `return` stands for no source ReturnStatement.
   */
  readonly tailCalls?: true;
}

/** One script environment cell required outside the script statement list. */
export interface HirGlobalBinding {
  readonly id: number;
  readonly name: string;
  /**
   * The source name whose unresolvable reference this hidden binding
   * reports. Present only on a fallback cell no code ever writes, so a
   * read of it throws the ReferenceError GetValue owes an unresolvable
   * Reference instead of returning the absent property's `undefined`.
   */
  readonly unresolvableName?: string;
}

/** One source-located Script lexical name checked against the global object. */
export interface HirGlobalLexicalName {
  readonly id?: number;
  readonly mutable?: boolean;
  readonly name: string;
  readonly range: SourceRange;
}

/**
 * One resolved global-object property and the declaration that creates
 * it. The declaration kind selects between CreateGlobalVarBinding and
 * CreateGlobalFunctionBinding when the name already has a property.
 */
export interface HirGlobalObjectBinding extends HirGlobalBinding {
  readonly declaration: "annexb" | "function" | "var";
  readonly range: SourceRange;
}

/** A normalized script and its statically callable functions. */
export interface HirProgram {
  readonly hostScriptSources?: readonly string[];
  /**
   * The distinct `$262.agent.start` source templates of a Script resolved
   * for the test262 host, in the order resolution met them.
   */
  readonly agentTemplates?: readonly AgentSourceTemplate[];
  readonly body: readonly HirStatement[];
  readonly functions: readonly HirFunction[];
  readonly globalBindings?: readonly HirGlobalBinding[];
  /** Script lexical names checked against restricted global properties. */
  readonly globalLexicalNames?: readonly HirGlobalLexicalName[];
  /**
   * The hidden global-object capture initialized before any module function
   * initializer can expose a closure that reads it.
   */
  readonly intrinsicGlobalObjectBindingId?: number;
  /**
   * The hidden cell holding this module's `import.meta` object, present
   * only when the module body reads `import.meta`. The module compiler
   * initializes it before any module function initializer can expose a
   * closure that reads it, so every read, including one from a hoisted
   * function another module calls first, observes the same object.
   */
  readonly importMetaBindingId?: number;
  /**
   * The resolved var-scoped top-level bindings a Script's global object
   * binds as properties, in GlobalDeclarationInstantiation order. Each
   * entry names the same binding the script statement list writes, so a
   * property read and a binding read observe one storage location.
   */
  readonly globalObjectBindings?: readonly HirGlobalObjectBinding[];
  readonly kind: "hir-program";
  readonly range: SourceRange;
  readonly sourceId: string;
  readonly strict?: boolean;
}

/** Result of profile validation and HIR name resolution. */
export interface HirResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly program?: HirProgram;
}

export interface Binding {
  /**
   * True once this name's id names a parameter or the implicit
   * `arguments` binding that FunctionDeclarationInstantiation already
   * initialized before a same-name top-level function declaration's own
   * instantiation step. Set the first time such a declaration reuses the
   * outer binding, and carried forward by every later redeclaration of
   * the same name in that scope, since `buildFunctionInits` keeps only
   * the last one and it still targets that same already-initialized id.
   */
  readonly alreadyInitialized?: true;
  readonly functionId?: number;
  readonly functionNameBinding?: boolean;
  readonly id: number;
  readonly importedBinding?: boolean;
  readonly mutable: boolean;
  readonly name: string;
  readonly pendingDeclaration?: boolean;
  /**
   * True for an ordinary, non-async, non-generator function declaration
   * in non-strict code. Annex B.3.2.4 and B.3.2.5 admit a duplicate name
   * in one Block or CaseBlock only when every declaration of it is one.
   */
  readonly webLegacyFunction?: true;
}

/** The synchronous call targets an entry may use through static imports. */
export type PrivateImportedCallTarget = Extract<
  HirCallTarget,
  { kind: "internal-ffi" | "private-intrinsic" }
>;

/** Linked import identities and the original plain call sites of one entry. */
export interface PrivateImportedCalls {
  readonly targets: ReadonlyMap<number, PrivateImportedCallTarget>;
  readonly sites: ReadonlyMap<string, string>;
  location: LocatedSyntax;
}

export interface ResolveState {
  readonly privateImports?: PrivateImportedCalls | undefined;
  readonly hostScriptSources?: Set<string> | undefined;
  /** Immutable lexical aliases initialized from an evalScript property read. */
  readonly hostScriptAliases?: Set<number> | undefined;
  readonly hostScriptBindings?: boolean | undefined;
  /** Optional fragment analysis; absent on the whole-Script path. */
  readonly globalReferences?: Set<string> | undefined;
  readonly scriptScope?: ReadonlyMap<string, Binding> | undefined;
  nextBindingId: number;
  readonly diagnostics: Diagnostic[];
  /** Script bindings whose storage is the realm global object's property. */
  readonly globalObjectBindingIds: Set<number>;
  readonly functionInfo: Map<
    SyntaxFunction,
    {
      /**
       * True when `bindingId` names a parameter or the implicit
       * `arguments` binding that FunctionDeclarationInstantiation already
       * initialized before this declaration's own instantiation step, so
       * the function-init statement must write through the existing
       * binding rather than initialize a fresh one.
       */
      readonly alreadyInitialized?: true;
      readonly bindingId?: number;
      readonly id: number;
    }
  >;
  readonly hirFunctions: HirFunction[];
  /**
   * The placeholder names an agent program's numeric holes use, mapped to
   * each hole's index, the byte span of its inserted token, and the number
   * of identifier reads resolved to it.
   */
  readonly agentHoles?:
    | Map<string, { index: number; reads: number; readonly span: ByteRange }>
    | undefined;
  /**
   * The `$262.agent.start` templates found so far, keyed by their runs,
   * when this resolution collects them for the test262 host.
   */
  readonly agentTemplates?: Map<string, AgentSourceTemplate> | undefined;
  /** The hidden realm global-object cell used by mutable intrinsic reads. */
  intrinsicGlobalObjectBinding?: Binding | undefined;
  /**
   * The hidden cell of this module's `import.meta` object, allocated by
   * the first read. It stays undefined outside Module code.
   */
  importMetaBinding?: Binding | undefined;
  /**
   * Uninitialized cells used only when a mutable intrinsic global no longer
   * exists. Reading one preserves the ReferenceError of an unresolvable name.
   */
  readonly intrinsicReadFallbacks: Map<string, Binding>;
  /**
   * The module table index of each admitted `import()` site in this
   * source, keyed by the call's start byte. A site absent here keeps the
   * profile diagnostic.
   */
  readonly importCallTargets?: ReadonlyMap<number, number> | undefined;
  /** Active labels of the function being resolved; loops accept continue. */
  readonly labels: { readonly loop: boolean; readonly name: string }[];
  /** True while resolving one module's body rather than a Script. */
  readonly moduleCode: boolean;
  nextFunctionId: number;
  readonly sourceId: string;
  /**
   * The effective strictness of the code currently being resolved. A
   * strict all-miss PutValue throws ReferenceError instead of creating
   * a sloppy global, so with-fallback write classification depends on
   * it.
   */
  strict: boolean;
  /**
   * Names any non-strict `with` region of this program uses as an
   * unresolved assignment target whose all-miss path reaches PutValue
   * without a prior read and still writes a hidden fallback cell: a
   * simple assignment or a destructuring or loop assignment target
   * naming a runtime-owned intrinsic or a standard global this profile
   * has not admitted as a value. Every other such write reaches the
   * realm global object's property instead. ECMA-262 models the write as
   * creating a real global binding, which a separately compiled Script
   * fragment would not observe through the hidden cell, so a fragment
   * that initializes one falls back to whole-Script compilation. A
   * compound or logical assignment and an update expression read first
   * and throw before any write, so they never enter this set.
   */
  readonly withInitializingFallbackNames: Set<string>;
  /**
   * Every binding a name reference has resolved to so far, read or
   * written. A function whose implicit `arguments` binding never appears
   * here, and that declares no `arguments` of its own, skips creating the
   * object: the profile rejects direct eval, so no other path reaches it.
   */
  readonly referencedBindingIds: Set<number>;
  /**
   * Hidden fallback bindings owned by each currently resolved `with`
   * statement, ordered outermost first.
   */
  readonly withFallbacks: Map<string, Binding>[];
  /** Empty scope markers mapped to their hidden object binding identity. */
  readonly withScopes: Map<Map<string, Binding>, number>;
  /**
   * The scope that holds the var-scoped bindings of the function body or
   * Script being resolved: the body's top-level scope, the synthetic
   * Block of a body with a parameter environment, or the Script scope.
   * An Annex B.3.2 copy writes its binding there directly.
   */
  varScope?: ReadonlyMap<string, Binding> | undefined;
  /**
   * The derived constructor `this` binding in scope, if any. It reaches
   * every arrow function nested in that constructor and stops at the next
   * function that provides its own receiver.
   */
  thisBinding?: HirClassThisBinding | undefined;
}

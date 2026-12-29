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

import type {
  ModuleFileObservation,
  ModuleResolutionTrace,
  ModuleRootObservation,
} from "./module-resolution-trace.ts";
import type { RegisteredPrivateIntrinsicModule } from "./private-intrinsics.ts";
import type { RegExpMatcherProgram } from "./regexp-matcher.ts";
import type {
  ByteRange,
  Diagnostic,
  ModulePackageObservation,
  SourceInput,
  SourceRange,
} from "./source.ts";
/** Provenance retained for an optimization hint. */
export type HintProvenance = "jsdoc" | "typescript";

/** Primitive hint names accepted during M1. */
export type HintName =
  | "any"
  | "bigint"
  | "boolean"
  | "null"
  | "number"
  | "string"
  | "undefined"
  | "unknown";

/** An owned hint that cannot expose a bootstrap-parser node. */
export interface Hint {
  readonly name: HintName;
  readonly provenance: HintProvenance;
  readonly range: SourceRange;
}

export interface LocatedSyntax {
  readonly range: SourceRange;
  readonly byteRange?: ByteRange;
}

/**
 * How one `this` expression reaches its value.
 *
 * ECMA-262 resolves `this` through the nearest environment record that
 * has a this binding, so an arrow function carries the mode of the
 * enclosing non-arrow function rather than a mode of its own. `strict`
 * is a function whose [[ThisMode]] is strict: the call-site receiver
 * stands unchanged, including when it is `undefined`. `global` covers
 * both a non-strict function, whose [[ThisMode]] is global, and Script
 * top level, whose Global Environment Record this binding is the realm's
 * global this value; both resolve a nullish receiver to that one value.
 * `module` is a Module Environment Record this binding, which ECMA-262
 * defines as `undefined`.
 */
export type SyntaxThisMode = "global" | "module" | "strict";

/** A call target admitted by the M1 language profile. */
export type SyntaxCallTarget =
  | (LocatedSyntax & {
      readonly kind: "internal-ffi";
      readonly adapter: string;
    })
  | (LocatedSyntax & {
      readonly kind: "console-log";
    })
  | (LocatedSyntax & {
      readonly kind: "object-intrinsic";
      readonly method:
        | "create"
        | "defineProperty"
        | "getOwnPropertyDescriptor"
        | "keys";
    })
  | (LocatedSyntax & {
      readonly kind: "promise-intrinsic";
      readonly method: "all" | "race" | "reject" | "resolve";
    })
  | (LocatedSyntax & {
      readonly kind: "promise-intrinsic-direct";
      readonly method: "asyncCall" | "awaitThen" | "resolve" | "then";
    })
  | (LocatedSyntax & {
      readonly kind: "timer-intrinsic";
      readonly method: "clearTimeout" | "setTimeout";
    })
  | (LocatedSyntax & {
      readonly kind: "name";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly callee: SyntaxExpression;
      readonly kind: "dynamic";
    })
  | (LocatedSyntax & {
      /**
       * A `super()` call, admitted only directly inside a derived class
       * constructor. The parent constructor is the constructor's own
       * [[Prototype]], so the target carries no callee expression.
       */
      readonly kind: "super";
      /** Only synthesized default constructors forward the incoming list. */
      readonly forwardArguments?: true;
    })
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "property";
      readonly object: SyntaxExpression;
    })
  | (LocatedSyntax & {
      /**
       * A private member call, `object.#m()`. The callee is the private
       * element the object carries, and the object stays the receiver,
       * so the base expression is evaluated once.
       */
      readonly kind: "private-method";
      readonly name: string;
      readonly object: SyntaxExpression;
    });

/** Binary operations selected before native backend lowering. */
export type BinaryOperator =
  | "!="
  | "!=="
  | "%"
  | "&"
  | "*"
  | "**"
  | "+"
  | "-"
  | "/"
  | "<"
  | "<<"
  | "<="
  | "=="
  | "==="
  | ">"
  | ">="
  | ">>"
  | ">>>"
  | "^"
  | "in"
  | "instanceof"
  | "|";

/** Unary operations selected before native backend lowering. */
/**
 * `to-string` is a frontend-synthesized conversion with ToString's
 * string preference; it has no source spelling and normalized template
 * substitutions are its only producer.
 */
export type UnaryOperator =
  | "!"
  | "+"
  | "-"
  | "numeric-one"
  | "to-numeric"
  | "to-string"
  | "typeof"
  | "void"
  | "~";

/** Short-circuit operators lowered through explicit control flow. */
export type LogicalOperator = "&&" | "??" | "||";

/** Operators admitted by compound assignment expressions. */
export type AssignmentOperator =
  | "%"
  | "&"
  | "&&"
  | "*"
  | "**"
  | "+"
  | "-"
  | "/"
  | "<<"
  | ">>"
  | ">>>"
  | "??"
  | "^"
  | "|"
  | "||";

/** Prefix and postfix operators that update one assignment target. */
export type UpdateOperator = "++" | "--";

/** One spread entry retained inside an owned array literal. */
export interface SyntaxArraySpreadElement extends LocatedSyntax {
  readonly argument: SyntaxExpression;
  readonly kind: "spread";
}

/** One ordinary, spread, or elided owned array literal entry. */
export type SyntaxArrayElement =
  | SyntaxArraySpreadElement
  | SyntaxExpression
  | undefined;

/**
 * One regular expression literal retained at the frontend boundary.
 *
 * The frontend records the written pattern text, flag text, and source
 * range instead of retaining a bootstrap-parser node, so the owned parser
 * is the only reader of regular expression syntax.
 */
export interface RegExpLiteralSyntax extends LocatedSyntax {
  readonly flags: string;
  readonly kind: "regexp-literal";
  readonly pattern: string;
}

/**
 * One regular expression literal the frontend already compiled.
 *
 * The literal's pattern is parsed and lowered to an immutable matcher
 * artifact during the build, so no owned pattern tree and no
 * bootstrap-parser node survives here. `matcher` retains the written
 * pattern and flag text, so `source`, `flags`, and `toString` never
 * reconstruct them from the artifact's instructions.
 */
export interface SyntaxRegExpLiteralExpression extends LocatedSyntax {
  readonly kind: "regexp";
  readonly matcher: RegExpMatcherProgram;
}

/**
 * One template object argument synthesized for a tagged template call.
 * A missing cooked entry represents an invalid escape sequence, which
 * tagged templates admit while retaining its raw source text. A frontend
 * produces it only as the first argument of that call. Even when the
 * tag is %eval%, this object is returned unchanged without source parsing.
 */
export interface SyntaxTemplateObject extends LocatedSyntax {
  readonly cooked: readonly (string | undefined)[];
  readonly kind: "template-object";
  readonly raw: readonly string[];
}

/** One spread entry retained inside an owned call argument list. */
export interface SyntaxSpreadArgument extends LocatedSyntax {
  readonly argument: SyntaxExpression;
  readonly kind: "spread";
}

/** One ordinary or spread owned call argument. */
export type SyntaxCallArgument = SyntaxExpression | SyntaxSpreadArgument;

/** One property or call step in an optional chain. */
export type SyntaxOptionalChainLink =
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "member";
      /** Whether this step performs the chain's nullish guard. */
      readonly optional: boolean;
    })
  | (LocatedSyntax & {
      /**
       * A private member step. Its name resolves in the declaring class
       * rather than becoming a property key.
       */
      readonly kind: "private-member";
      readonly name: string;
      /** Whether this step performs the chain's nullish guard. */
      readonly optional: boolean;
    })
  | (LocatedSyntax & {
      readonly arguments: readonly SyntaxCallArgument[];
      /**
       * True when parentheses ended the optional chain before this ordinary
       * call. The call retains the member receiver, but a short-circuited
       * chain calls `undefined` instead of skipping it.
       */
      readonly chainBoundary?: true;
      readonly kind: "call";
      /** Whether this step performs the chain's nullish guard. */
      readonly optional: boolean;
    });

/** One data, shorthand, method, or accessor owned object literal entry. */
export interface SyntaxObjectDefinition {
  /** A get or set accessor; absent for a data, shorthand, or method
   * property. */
  readonly accessorKind?: "get" | "set";
  readonly key: SyntaxExpression;
  readonly kind: "definition";
  /**
   * Whether this colon-form definition sets [[Prototype]] instead of an
   * own property. A frontend must report a syntax error if one object
   * literal contains more than one such definition.
   */
  readonly prototypeSetter?: true;
  readonly value: SyntaxExpression;
}

/** One spread entry retained inside an owned object literal. */
export interface SyntaxObjectSpreadProperty extends LocatedSyntax {
  readonly argument: SyntaxExpression;
  readonly kind: "spread";
}

/** One defined or spread owned object literal property. */
export type SyntaxObjectProperty =
  | SyntaxObjectDefinition
  | SyntaxObjectSpreadProperty;

/**
 * One private element name in a class body, such as `#count`. A private
 * name is not a property key: a fresh one exists per class evaluation,
 * only the declaring class body reaches it, and it never becomes a
 * string or symbol an own-property observation can report.
 */
export interface SyntaxPrivateName extends LocatedSyntax {
  readonly kind: "private-name";
  /** The declared name, including its leading `#`. */
  readonly name: string;
}

/** One method or accessor definition in an owned class body. */
export interface SyntaxClassMethod extends LocatedSyntax {
  /** A get or set accessor; absent for an ordinary method definition. */
  readonly accessorKind?: "get" | "set";
  readonly key: SyntaxExpression | SyntaxPrivateName;
  readonly kind: "method";
  /**
   * True for a `static` element, which is defined on the constructor
   * itself instead of on its prototype object.
   */
  readonly staticPlacement?: true;
  readonly value: SyntaxFunction;
}

/**
 * One field definition in an owned class body. The key is evaluated
 * once, where the element appears, while the initializer runs once per
 * instance, so the two live in different execution contexts.
 */
export interface SyntaxClassField extends LocatedSyntax {
  /**
   * The initializer expression, absent for a field declared without one,
   * whose value is `undefined`. It is a separate function body: it takes
   * the instance under construction as its receiver and reaches the
   * class scope rather than the constructor's parameters.
   */
  readonly initializer?: SyntaxExpression;
  readonly key: SyntaxExpression | SyntaxPrivateName;
  readonly kind: "field";
  /**
   * True for a `static` field, which the class definition itself defines
   * on the constructor once rather than on each instance. Its
   * initializer takes the constructor as its receiver.
   */
  readonly staticPlacement?: true;
}

/**
 * One `static { ... }` initialization block in an owned class body. A
 * block declares no element and evaluates no key: it is a statement list
 * the class definition runs once, in source order among the other static
 * elements.
 */
export interface SyntaxClassStaticBlock extends LocatedSyntax {
  /**
   * The block's statements as their own parameterless function body. It
   * takes the constructor as its receiver and carries it as the home
   * object, so `this` is the class and `super.x` starts at the parent
   * constructor.
   */
  readonly body: SyntaxFunction;
  readonly kind: "static-block";
}

/** One element admitted by an owned class body. */
export type SyntaxClassElement =
  | SyntaxClassField
  | SyntaxClassMethod
  | SyntaxClassStaticBlock;

/** An expression in the parser-independent M1 syntax tree. */
export type SyntaxExpression =
  | (LocatedSyntax & {
      readonly argument: SyntaxExpression;
      readonly kind: "await";
    })
  | (LocatedSyntax & {
      /** Absent for a bare `yield`, which sends `undefined` out. */
      readonly argument?: SyntaxExpression;
      /**
       * True for `yield*`, which delegates every resumption to the
       * operand's iterator. The grammar requires an operand, so a
       * delegating expression always carries an `argument`.
       */
      readonly delegate?: true;
      readonly kind: "yield";
    })
  | (LocatedSyntax & {
      /**
       * A function call used as the target of `=`, a compound
       * assignment, `++`, `--`, or a `for-in` or `for-of` head in
       * non-strict code. Annex B replaces the early error with a
       * ReferenceError that is thrown after the call returns and before
       * the right operand or any conversion runs.
       */
      readonly call: SyntaxExpression;
      readonly kind: "invalid-assignment-target";
    })
  | (LocatedSyntax & {
      readonly kind: "binding-set";
      readonly name: string;
      /**
       * True when the source wrapped the target in parentheses, as in
       * `(f) = function () {}`. IsIdentifierRef is false for a
       * ParenthesizedExpression, so the assignment does not apply
       * NamedEvaluation to an anonymous function or class value.
       */
      readonly parenthesizedTarget?: true;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "binding-update";
      readonly name: string;
      readonly operator: AssignmentOperator;
      /**
       * True when the source wrapped the target in parentheses, as in
       * `(f) = function () {}`. IsIdentifierRef is false for a
       * ParenthesizedExpression, so the assignment does not apply
       * NamedEvaluation to an anonymous function or class value.
       */
      readonly parenthesizedTarget?: true;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "binding-step";
      readonly name: string;
      readonly operator: UpdateOperator;
      readonly prefix: boolean;
    })
  | (LocatedSyntax & {
      readonly kind: "destructuring-set";
      readonly pattern: SyntaxAssignmentPattern;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly elements: readonly SyntaxArrayElement[];
      readonly kind: "array";
    })
  | SyntaxTemplateObject
  | SyntaxImportCall
  | (LocatedSyntax & {
      readonly kind: "binary";
      readonly left: SyntaxExpression;
      readonly operator: BinaryOperator;
      readonly right: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "boolean";
      readonly value: boolean;
    })
  | (LocatedSyntax & {
      readonly arguments: readonly SyntaxCallArgument[];
      readonly kind: "call";
      readonly target: SyntaxCallTarget;
    })
  | (LocatedSyntax & {
      readonly alternate: SyntaxExpression;
      readonly consequent: SyntaxExpression;
      readonly kind: "conditional";
      readonly test: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "logical";
      readonly left: SyntaxExpression;
      readonly operator: LogicalOperator;
      readonly right: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly expressions: readonly SyntaxExpression[];
      readonly kind: "sequence";
    })
  | (LocatedSyntax & {
      readonly functionValue: SyntaxFunction;
      /** Function name inferred independently from a storage binding. */
      readonly inferredName?: string;
      readonly kind: "function";
    })
  | (LocatedSyntax & {
      readonly kind: "identifier";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly kind: "null";
    })
  | (LocatedSyntax & {
      readonly arguments: readonly SyntaxCallArgument[];
      readonly callee: SyntaxExpression;
      readonly kind: "new";
    })
  | (LocatedSyntax & {
      /**
       * The class constructor, synthesized with an empty body when the
       * class body omits one. Its function value carries the class name
       * and becomes the class itself.
       */
      readonly constructorFunction: SyntaxFunction;
      readonly elements: readonly SyntaxClassElement[];
      /**
       * The `extends` operand. Its presence makes the class derived, so
       * the constructor must reach `this` through `super()`, even when
       * the operand evaluates to `null`.
       */
      readonly heritage?: SyntaxExpression;
      /**
       * NamedEvaluation name supplied by an enclosing default export.
       * It names the constructor without creating a class-scope binding.
       */
      readonly inferredName?: string;
      readonly kind: "class";
      /**
       * The ClassName bound in the class's own lexical environment. Only
       * the class body reaches it, and it stays immutable there even when
       * an outer declaration binding of the same name is assignable.
       */
      readonly nameBinding?: string;
    })
  | (LocatedSyntax & {
      readonly kind: "object";
      readonly properties: readonly SyntaxObjectProperty[];
    })
  | (LocatedSyntax & {
      /**
       * The base and left-to-right property or call steps of one optional
       * chain. Keeping the chain intact lets one guarded step skip every
       * following unguarded step without evaluating the base twice.
       */
      readonly base: SyntaxExpression;
      readonly kind: "optional-chain";
      readonly links: readonly SyntaxOptionalChainLink[];
    })
  | (LocatedSyntax & {
      /**
       * An operand whose reference category must survive name resolution.
       * Property references keep their existing dedicated representation.
       */
      readonly argument: SyntaxExpression;
      readonly kind: "delete";
    })
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "property-delete";
      readonly object: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "property-get";
      readonly object: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "property-set";
      readonly object: SyntaxExpression;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "property-update";
      readonly object: SyntaxExpression;
      readonly operator: AssignmentOperator;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly key: SyntaxExpression;
      readonly kind: "property-step";
      readonly object: SyntaxExpression;
      readonly operator: UpdateOperator;
      readonly prefix: boolean;
    })
  | (LocatedSyntax & {
      /**
       * A private member reference, `object.#x`. The name resolves in
       * the class body that declares it rather than against the object,
       * so it carries the declared name instead of a key expression,
       * and the selected object is checked for the element at run time.
       */
      readonly kind: "private-get";
      readonly name: string;
      readonly object: SyntaxExpression;
    })
  | (LocatedSyntax & {
      /**
       * A private brand check, `#x in object`. The name resolves in the
       * class body that declares it, while the object is evaluated once
       * and checked for the corresponding private element at run time.
       */
      readonly kind: "private-in";
      readonly name: string;
      readonly object: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "private-set";
      readonly name: string;
      readonly object: SyntaxExpression;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "private-update";
      readonly name: string;
      readonly object: SyntaxExpression;
      readonly operator: AssignmentOperator;
      readonly value: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly kind: "private-step";
      readonly name: string;
      readonly object: SyntaxExpression;
      readonly operator: UpdateOperator;
      readonly prefix: boolean;
    })
  | (LocatedSyntax & {
      /** Separator-free source digits, without the radix prefix or `n`. */
      readonly digits: string;
      readonly kind: "bigint";
      readonly radix: 2 | 8 | 10 | 16;
    })
  | SyntaxRegExpLiteralExpression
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
       * expression, of a `property` call target, of an
       * `assignment-member` destructuring leaf, or of a `property`
       * for-of or for-in head target: the reference reads or writes
       * through the running function's home object while keeping `this`
       * as its receiver, so an operand that escaped those positions
       * would have no receiver to carry. The two target positions hold
       * the evaluated reference until PutValue stores through it, which
       * is why they carry the operand rather than an already-read
       * object; the for-in head reuses the same target shape. The delete
       * position carries no
       * receiver anywhere, because ECMA-262 rejects a `super` reference
       * after evaluating it; the operand is still admitted so that
       * receiver read and key evaluation happen.
       */
      readonly kind: "super-base";
      /** The lexical receiver mode, including sloppy object methods. */
      readonly thisMode: SyntaxThisMode;
    })
  | (LocatedSyntax & {
      readonly kind: "new-target";
    })
  | (LocatedSyntax & {
      /**
       * The `import.meta` meta property. A frontend produces it only in
       * Module code, where the module compiler gives each module one
       * object that every evaluation in that module observes.
       */
      readonly kind: "import-meta";
    })
  | (LocatedSyntax & {
      readonly argument: SyntaxExpression;
      readonly kind: "unary";
      readonly operator: UnaryOperator;
      /** A `to-string` conversion that represents a whole template. */
      readonly wholeTemplate?: true;
    })
  | (LocatedSyntax & {
      readonly kind: "undefined";
    });

/** One plain function parameter and its retained hints. */
export interface SyntaxParameter extends LocatedSyntax {
  readonly hints: readonly Hint[];
  readonly name: string;
  /** Collect every remaining call argument into a fresh array. */
  readonly rest?: true;
}

/** One identifier leaf in an owned binding pattern. */
export interface SyntaxBindingIdentifier extends LocatedSyntax {
  readonly hints: readonly Hint[];
  readonly kind: "binding-identifier";
  readonly name: string;
}

/** One member reference used as a destructuring assignment target. */
export interface SyntaxAssignmentMemberTarget extends LocatedSyntax {
  readonly key: SyntaxExpression;
  readonly kind: "assignment-member";
  readonly object: SyntaxExpression;
}

/** One private reference used as a destructuring assignment target. */
export interface SyntaxAssignmentPrivateTarget extends LocatedSyntax {
  readonly kind: "assignment-private";
  readonly name: string;
  readonly object: SyntaxExpression;
}

/** One initialized element in an owned recursive pattern. */
export interface SyntaxBindingElement<
  Pattern = SyntaxBindingPattern,
> extends LocatedSyntax {
  readonly initializer?: SyntaxExpression;
  /**
   * True when a destructuring assignment target is parenthesized, as in
   * `[(f) = function () {}] = []`. IsIdentifierRef is false for a
   * ParenthesizedExpression, so the initializer is not named after it.
   */
  readonly parenthesizedTarget?: true;
  readonly pattern: Pattern;
}

/** One parser-independent array binding pattern. */
export interface SyntaxArrayBindingPattern<
  Pattern = SyntaxBindingPattern,
> extends LocatedSyntax {
  readonly elements: readonly (SyntaxBindingElement<Pattern> | undefined)[];
  readonly kind: "array-binding-pattern";
  readonly rest?: Pattern;
}

/** One named or computed property in an owned recursive pattern. */
export interface SyntaxObjectBindingProperty<
  Pattern = SyntaxBindingPattern,
> extends LocatedSyntax {
  /** Preserve whether the source property name used computed syntax. */
  readonly computed?: true;
  readonly initializer?: SyntaxExpression;
  readonly key: SyntaxExpression;
  /**
   * True when a destructuring assignment target is parenthesized, as in
   * `[(f) = function () {}] = []`. IsIdentifierRef is false for a
   * ParenthesizedExpression, so the initializer is not named after it.
   */
  readonly parenthesizedTarget?: true;
  readonly pattern: Pattern;
}

/** One parser-independent object binding pattern. */
export interface SyntaxObjectBindingPattern<
  Pattern = SyntaxBindingPattern,
  Rest = SyntaxBindingIdentifier,
> extends LocatedSyntax {
  readonly kind: "object-binding-pattern";
  readonly properties: readonly SyntaxObjectBindingProperty<Pattern>[];
  readonly rest?: Rest;
}

/** One identifier leaf admitted by a declaration binding pattern. */
export type SyntaxBindingTarget = SyntaxBindingIdentifier;

/** One leaf admitted by a destructuring assignment pattern. */
export type SyntaxAssignmentTarget =
  | SyntaxAssignmentMemberTarget
  | SyntaxAssignmentPrivateTarget
  | SyntaxBindingIdentifier;

/** One recursively owned declaration binding pattern. */
export type SyntaxBindingPattern =
  | SyntaxArrayBindingPattern<SyntaxBindingPattern>
  | SyntaxBindingTarget
  | SyntaxObjectBindingPattern<SyntaxBindingPattern, SyntaxBindingTarget>;

/** One recursively owned destructuring assignment pattern. */
export type SyntaxAssignmentPattern =
  | SyntaxArrayBindingPattern<SyntaxAssignmentPattern>
  | SyntaxAssignmentTarget
  | SyntaxObjectBindingPattern<SyntaxAssignmentPattern, SyntaxAssignmentTarget>;

/** How a resolved binding pattern stores each identifier leaf. */
export type BindingPatternMode = "declare" | "initialize" | "write";

/**
 * One switch clause; a missing test marks the default clause.
 *
 * A function declaration is admitted in `body` alongside ordinary
 * statements, matching a block's own body shape. HIR construction hoists
 * every clause's function declarations into one CaseBlock-wide
 * instantiation shared by the whole switch, the same way it already
 * shares one lexical scope for `let`, `const`, and class declarations
 * across clauses.
 */
export interface SyntaxSwitchCase {
  readonly body: readonly (SyntaxFunction | SyntaxStatement)[];
  readonly range: SourceRange;
  readonly test?: SyntaxExpression;
}

/** One identifier binding declared by a classic for statement head. */
export interface SyntaxForBindingDeclaration {
  readonly declarationKind: "const" | "let" | "var";
  /** Present on a `using` or `await using` head; see the const statement. */
  readonly disposal?: "async" | "sync";
  readonly hint: Hint | undefined;
  readonly initializer: SyntaxExpression;
  readonly kind: "binding";
  readonly name: string;
  readonly range: SourceRange;
}

/** One recursive binding pattern declared by a classic for statement head. */
export interface SyntaxForPatternDeclaration {
  readonly declarationKind: "const" | "let" | "var";
  readonly initializer: SyntaxExpression;
  readonly kind: "pattern";
  readonly pattern: SyntaxBindingPattern;
  readonly range: SourceRange;
}

/** One binding declaration in a classic for statement head. */
export type SyntaxForDeclaration =
  | SyntaxForBindingDeclaration
  | SyntaxForPatternDeclaration;

/** One source-level assignment or declaration target in a for-of head. */
export type SyntaxForOfTarget =
  | {
      readonly declarationKind: "const" | "let" | "var";
      /** Present on a `using` or `await using` head. */
      readonly disposal?: "async" | "sync";
      readonly hint: Hint | undefined;
      readonly kind: "declaration";
      readonly name: string;
      readonly range: SourceRange;
    }
  | {
      readonly declarationKind: "const" | "let" | "var";
      readonly kind: "pattern-declaration";
      readonly pattern: SyntaxBindingPattern;
      readonly range: SourceRange;
    }
  | {
      readonly kind: "assignment-pattern";
      readonly pattern: SyntaxAssignmentPattern;
      readonly range: SourceRange;
    }
  | {
      readonly kind: "binding";
      readonly name: string;
      readonly range: SourceRange;
    }
  | {
      readonly key: SyntaxExpression;
      readonly kind: "property";
      readonly object: SyntaxExpression;
      readonly range: SourceRange;
    }
  | {
      readonly kind: "private";
      readonly name: string;
      readonly object: SyntaxExpression;
      readonly range: SourceRange;
    };

/**
 * One source-level assignment or declaration target in a for-in head.
 *
 * ForIn/OfBodyEvaluation gives an enumerate head the same target shapes
 * an iterate head has, so the two heads share one representation rather
 * than describing the store twice. The enumerated key is always a String,
 * and the realm's String iterator lets an array pattern consume its code
 * points through the same recursive binding machinery a for-of head uses.
 */
export type SyntaxForInTarget = SyntaxForOfTarget;

/** Runtime call and construction identity retained for every function. */
export type FunctionKind =
  | "arrow"
  | "async"
  | "async-arrow"
  | "async-generator"
  | "class"
  | "generator"
  | "method"
  | "ordinary";

/** One non-strict `with` statement in the owned syntax tree. */
export interface SyntaxWithStatement extends LocatedSyntax {
  readonly body: SyntaxStatement;
  readonly kind: "with";
  readonly object: SyntaxExpression;
}

/**
 * One declarator of a `const` or `let` declaration, either a single
 * identifier binding or a recursive binding pattern.
 *
 * The shapes repeat the corresponding `SyntaxStatement` members rather
 * than being extracted from them, because a declarator is also a
 * statement in its own right when a declaration list holds exactly one.
 * A statement-list consumer may therefore lower a declarator with the
 * same code path either way.
 */
export type SyntaxLexicalDeclarator =
  | (LocatedSyntax & {
      readonly declarationKind: "const" | "let";
      readonly initializer: SyntaxExpression;
      readonly kind: "binding-pattern";
      readonly mode: "declare";
      readonly pattern: SyntaxBindingPattern;
    })
  | (LocatedSyntax & {
      readonly hint: Hint | undefined;
      readonly initializer: SyntaxExpression;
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
      readonly hint: Hint | undefined;
      readonly initializer: SyntaxExpression;
      readonly kind: "let";
      readonly name: string;
    });

/** A statement in the parser-independent M1 syntax tree. */
export type SyntaxStatement =
  | (LocatedSyntax & {
      readonly body: readonly (SyntaxFunction | SyntaxStatement)[];
      readonly kind: "block";
      /**
       * True only for the synthetic block a parameter-environment
       * function's own FunctionBody is wrapped in to give it a scope
       * distinct from its separate parameter scope. It carries no source
       * block of its own, so its FunctionDeclarations stay the
       * FunctionBody's own var-like top-level declarations rather than
       * becoming a genuine nested Block's LexicallyDeclaredNames.
       */
      readonly parameterEnvironmentBody?: true;
    })
  | (LocatedSyntax & {
      /**
       * One `const` or `let` declaration that binds more than one
       * declarator, kept as one declaration rather than as separate
       * statements so that its source shape survives into owned syntax.
       *
       * ECMAScript admits a lexical declaration only where a
       * StatementList is admitted, so a consumer expands the declarators
       * into the enclosing list. Wrapping them in a block instead would
       * create a lexical scope the source does not have and would reset
       * the declared cells a second time.
       *
       * The tuple shape keeps a list of fewer than two declarators
       * unrepresentable, because a one-declarator declaration stays the
       * declarator statement it has always been. One LetOrConst covers
       * the whole BindingList, so every declarator declares the same
       * kind; HIR construction rejects a mixed list rather than choosing
       * a mutability for it.
       */
      readonly declarations: readonly [
        SyntaxLexicalDeclarator,
        SyntaxLexicalDeclarator,
        ...SyntaxLexicalDeclarator[],
      ];
      readonly kind: "declaration-list";
    })
  | (LocatedSyntax & {
      /**
       * The Annex B.3.2 evaluation of a block-level function declaration
       * that qualifies for web legacy semantics: the value of the
       * enclosing Block's binding of `name` is written to the var-scoped
       * binding of the same name, bypassing every scope in between. It
       * follows the declaration in its statement list and has an empty
       * completion.
       */
      readonly kind: "annexb-function-copy";
      readonly name: string;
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
      readonly body: SyntaxStatement;
      readonly kind: "do-while";
      readonly test: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly body: SyntaxStatement;
      readonly kind: "labeled";
      readonly label: string;
    })
  | (LocatedSyntax & {
      readonly body: SyntaxStatement;
      readonly declarations?: readonly SyntaxForDeclaration[];
      readonly init?: SyntaxExpression;
      readonly kind: "for";
      readonly test?: SyntaxExpression;
      readonly update?: SyntaxExpression;
    })
  | (LocatedSyntax & {
      /**
       * `for (... in ...)`, whose head enumerates the subject's own and
       * inherited enumerable string keys. It is a separate statement
       * from the iterate head because ForIn/OfHeadEvaluation skips the
       * whole loop for a nullish subject and ForIn/OfBodyEvaluation
       * never closes an enumerate iterator.
       */
      readonly body: SyntaxStatement;
      readonly kind: "for-in";
      readonly subject: SyntaxExpression;
      readonly target: SyntaxForInTarget;
    })
  | (LocatedSyntax & {
      /**
       * `for await (... of ...)`, which acquires the iterator through
       * `Symbol.asyncIterator` and awaits every step. The flag is absent
       * on a synchronous head rather than `false`, so the two heads stay
       * distinguishable by presence in printed and structural evidence.
       */
      readonly awaited?: true;
      readonly body: SyntaxStatement;
      readonly iterable: SyntaxExpression;
      readonly kind: "for-of";
      readonly target: SyntaxForOfTarget;
    })
  | (LocatedSyntax & {
      readonly cases: readonly SyntaxSwitchCase[];
      readonly discriminant: SyntaxExpression;
      readonly kind: "switch";
    })
  | (LocatedSyntax & {
      readonly declarationKind: "const" | "let" | "var";
      readonly initializer: SyntaxExpression;
      readonly kind: "binding-pattern";
      readonly mode: BindingPatternMode;
      readonly pattern: SyntaxBindingPattern;
    })
  | (LocatedSyntax & {
      readonly hint: Hint | undefined;
      readonly initializer: SyntaxExpression;
      readonly kind: "binding-init";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly hint: Hint | undefined;
      readonly initializer: SyntaxExpression;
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
      readonly hint: Hint | undefined;
      readonly initializer: SyntaxExpression;
      readonly kind: "let";
      readonly name: string;
    })
  | (LocatedSyntax & {
      readonly expression: SyntaxExpression;
      /** A lowered var initializer has an empty Statement completion. */
      readonly emptyCompletion?: true;
      readonly kind: "expression";
    })
  | (LocatedSyntax & {
      readonly alternate: SyntaxStatement | undefined;
      readonly consequent: SyntaxStatement;
      readonly kind: "if";
      readonly test: SyntaxExpression;
    })
  | (LocatedSyntax & {
      readonly expression: SyntaxExpression | undefined;
      readonly kind: "return";
    })
  | (LocatedSyntax & {
      readonly expression: SyntaxExpression;
      readonly kind: "throw";
    })
  | (LocatedSyntax & {
      readonly block: SyntaxStatement;
      readonly handler:
        | {
            readonly body: SyntaxStatement;
            /**
             * The CatchParameter binding, or explicitly `undefined` for
             * the optional catch binding form `catch Block`, which
             * discards the thrown value and creates no catch-parameter
             * environment. When the pattern is absent, `range` covers
             * the catch clause instead of a parameter.
             */
            readonly pattern: SyntaxBindingPattern | undefined;
            readonly range: SourceRange;
          }
        | undefined;
      readonly finalizer: SyntaxStatement | undefined;
      readonly kind: "try";
    })
  | (LocatedSyntax & {
      readonly body: SyntaxStatement;
      readonly kind: "while";
      readonly test: SyntaxExpression;
    })
  | SyntaxWithStatement;

/** A top-level function declaration in owned syntax. */
export interface SyntaxFunction extends LocatedSyntax {
  /**
   * True when BoundNames of the formal parameters contains `arguments`,
   * which is what FunctionDeclarationInstantiation tests before creating
   * the implicit object. It is recorded here rather than recovered from
   * `parameters`, because a defaulted or destructured formal is lowered
   * to a synthetic parameter name and its own binding is created by a
   * parameter initializer instead.
   */
  readonly argumentsFormal?: true;
  /** Internal declaration binding when it differs from the function name. */
  readonly bindingName?: string;
  readonly body: readonly (SyntaxFunction | SyntaxStatement)[];
  /**
   * Number of leading body statements that initialize a generator's
   * non-simple parameters at call time, before its body is suspended.
   */
  readonly generatorCallStatementCount?: number;
  /** JavaScript `length`, which can differ from the ABI parameter count. */
  readonly functionLength?: number;
  readonly functionKind?: FunctionKind;
  /**
   * True on a class constructor whose class body declares at least one
   * instance field. Such a constructor runs the field initializers its
   * class recorded: a base constructor before its body, and a derived
   * one where `super()` returns.
   */
  readonly initializesInstanceElements?: true;
  readonly kind: "function";
  readonly name: string | undefined;
  readonly parameters: readonly SyntaxParameter[];
  readonly returnHints: readonly Hint[];
  /**
   * Original source text returned by `Function.prototype.toString`.
   */
  readonly sourceText?: string;
  /**
   * ECMA-262's IsSimpleParameterList: every parameter is a single
   * `BindingIdentifier` with no initializer, and no parameter is a rest
   * parameter. A mapped arguments object is admitted only when this is
   * true and the function is non-strict, so it is computed once at the
   * frontend boundary rather than reconstructed later from the parameter
   * list's shape.
   */
  readonly simpleParameterList?: true;
  readonly strict?: boolean;
}

/**
 * One var-scoped top-level name a Script's global object binds as a
 * property. The declaration kind decides what happens when the global
 * object already has a property of that name: ECMA-262's
 * CreateGlobalVarBinding keeps the existing property untouched, while
 * CreateGlobalFunctionBinding redefines a configurable one.
 *
 * An `annexb` entry is a block-level function name that Annex B.3.2.2
 * binds as a var: CreateGlobalVarBinding applies only when no lexical
 * declaration holds the name and CanDeclareGlobalVar allows it, and
 * otherwise the name is skipped without an error.
 *
 * The range locates the declaration that creates the property, so a
 * later stage can name it in a diagnostic without searching the body
 * for a statement that happens to share the name.
 */
export interface SyntaxGlobalObjectName extends LocatedSyntax {
  readonly declaration: "annexb" | "function" | "var";
  readonly name: string;
}

/** One Script top-level lexical name checked against the global object. */
export interface SyntaxGlobalLexicalName extends LocatedSyntax {
  readonly name: string;
}

/**
 * One `import()` call in the static-specifier subset of the ADR 0016
 * amendment: its only argument is one string literal, with no options
 * argument and no phase. The range locates the whole call; `specifier`
 * keeps the decoded literal with its own location, as a static import's
 * specifier does.
 *
 * A frontend produces this node only when the caller enables
 * static-specifier imports. Every other ImportCall form stays a profile
 * diagnostic in the frontend.
 */
export interface SyntaxImportCall extends LocatedSyntax {
  readonly kind: "import-call";
  readonly specifier: SyntaxModuleSpecifier;
}

/** One owned M1 script, with no parser-specific values. */
export interface SyntaxProgram extends LocatedSyntax {
  readonly body: readonly (SyntaxFunction | SyntaxStatement)[];
  /** Last directive's cooked value, retained for host Script completion. */
  readonly directiveCompletion?: Extract<SyntaxExpression, { kind: "string" }>;
  /**
   * Script lexical names that HasRestrictedGlobalProperty checks before
   * creating any binding. A module frontend leaves this absent.
   */
  readonly globalLexicalNames?: readonly SyntaxGlobalLexicalName[];
  /**
   * The var-scoped top-level names a Script's Global Environment Record
   * must also bind as properties of its global object, in the order
   * ECMA-262's GlobalDeclarationInstantiation creates them: every
   * top-level function declaration in source order, then every hoisted
   * `var` name that no function declaration already owns.
   *
   * Lexical top-level names are absent, because a Script's `let`,
   * `const`, and `class` declarations live in the global declarative
   * record and are never global-object properties. A module frontend
   * leaves this absent: module code adds nothing to the global object.
   */
  readonly globalObjectNames?: readonly SyntaxGlobalObjectName[];
  /**
   * Every `import-call` node in the program, in source order. A frontend
   * that does not produce `import-call` nodes leaves this absent.
   */
  readonly importCalls?: readonly SyntaxImportCall[];
  readonly kind: "program";
  readonly sourceId: string;
  readonly strict?: boolean;
}

/** Production frontend output for owned M1 syntax. */
export interface FrontendResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly parsed: boolean;
  readonly program?: SyntaxProgram;
  readonly sourceId: string;
}

/** Replaceable source frontend boundary owned by compiler core. */
export interface SourceFrontend {
  parse(input: SourceInput): FrontendResult;
}

/** One source-located module specifier retained outside a bootstrap AST. */
export interface SyntaxModuleSpecifier extends LocatedSyntax {
  /** Static request metadata, absent when no with clause was written. */
  readonly attributes?: readonly SyntaxImportAttribute[];
  readonly byteRange: ByteRange;
  readonly value: string;
}

/** One static attribute with its original diagnostic location. */
export interface SyntaxImportAttribute extends LocatedSyntax {
  readonly byteRange: ByteRange;
  readonly key: string;
  readonly value: string;
}

/** One imported binding or side-effect-only dependency. */
export interface SyntaxImportEntry extends LocatedSyntax {
  readonly byteRange: ByteRange;
  /**
   * The requested export name, or `"*"` for a namespace import. A string
   * ModuleExportName may itself be `"*"`, so only `namespace` decides
   * whether the entry imports the module namespace object.
   */
  readonly importedName: string | undefined;
  readonly localName: string | undefined;
  /** Present only on an `import * as name` entry. */
  readonly namespace?: true;
  readonly specifier: SyntaxModuleSpecifier;
}

/** One exported name before graph linking. */
export type SyntaxExportEntry =
  | (LocatedSyntax & {
      readonly exportedName: string;
      readonly kind: "local";
      readonly localName: string;
    })
  | (LocatedSyntax & {
      readonly exportedName: string;
      readonly importedName: string;
      readonly kind: "indirect";
      readonly specifier: SyntaxModuleSpecifier;
    })
  | (LocatedSyntax & {
      /**
       * `export * as name from "m"`, which exports the namespace object of
       * the requested module under one explicit name.
       */
      readonly exportedName: string;
      readonly kind: "namespace";
      readonly specifier: SyntaxModuleSpecifier;
    })
  | (LocatedSyntax & {
      readonly kind: "star";
      readonly specifier: SyntaxModuleSpecifier;
    })
  | (LocatedSyntax & {
      readonly declaration: SyntaxExpression | SyntaxFunction;
      readonly exportedName: "default";
      readonly kind: "default";
    });

/** Parser-independent syntax for one M4 ECMAScript module. */
export interface SyntaxModule extends LocatedSyntax {
  readonly body: readonly (SyntaxFunction | SyntaxStatement)[];
  readonly exports: readonly SyntaxExportEntry[];
  /**
   * Every `import-call` node in the module, in source order. A frontend
   * that does not produce `import-call` nodes leaves this absent.
   */
  readonly importCalls?: readonly SyntaxImportCall[];
  readonly imports: readonly SyntaxImportEntry[];
  readonly kind: "module";
  readonly sourceId: string;
  /**
   * VarDeclaredNames of the module body that are not also function
   * declarations. The frontend hoists each to a top-level `let` initialized
   * to `undefined`; module compilation runs those initializers while
   * linking, so a cyclic importer or a hoisted function reads `undefined`
   * rather than a temporal dead zone before the module evaluates.
   */
  readonly varNames: readonly string[];
}

/** Production frontend output for owned module syntax. */
export interface ModuleFrontendResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly module?: SyntaxModule;
  readonly parsed: boolean;
  readonly sourceId: string;
}

/** Raw source facts alongside the corresponding converted syntax. */
export interface ModuleSourceReceipt {
  readonly source: string;
  readonly module: SyntaxModule;
  /** First item outside the imports plus directly exported function form. */
  readonly privateEntryIssue: LocatedSyntax | undefined;
}

/**
 * Report syntax synchronously during a fresh conversion, before returning
 * it to the caller. A cached parse result cannot issue an observation.
 */
export type ModuleSourceObserver = (receipt: ModuleSourceReceipt) => void;

/** Replaceable module frontend boundary owned by compiler core. */
export interface ModuleSourceFrontend {
  parseModule(
    input: SourceInput,
    observeSource?: ModuleSourceObserver,
  ): ModuleFrontendResult;
}

/** Source and stable content identity supplied by a compiler host. */
export interface LoadedModuleSource extends SourceInput {
  /** Omitted by older source-only loaders; omission means JavaScript. */
  readonly kind?: "javascript";
  readonly sourceHash: string;
}

/** Original JSON bytes, validated by the compiler during graph discovery. */
export interface LoadedJsonModule extends SourceInput {
  readonly kind: "json";
  readonly sourceHash: string;
}

/** Canonical identities of the preview's two source-free modules. */
export type BuiltinModuleSpecifier = "node:process" | "node:fs";

/** Export-table and runtime-ABI digest supplied by the loader. */
export interface LoadedBuiltinModule {
  readonly kind: "builtin";
  readonly specifier: BuiltinModuleSpecifier;
  readonly sourceHash: string;
}

/** Owned result of loading one canonical module identifier. */
export interface ModuleLoadResult {
  readonly internalFfi?: import("./internal-ffi.ts").RegisteredFfiModule;
  readonly privateIntrinsicModule?: RegisteredPrivateIntrinsicModule;
  readonly diagnostics: readonly Diagnostic[];
  /** File facts known from this load, on success and on failure. */
  readonly observation?: ModuleFileObservation;
  readonly source?: LoadedModuleSource | LoadedJsonModule;
  readonly builtin?: LoadedBuiltinModule;
}

/** Import site that caused a dependency module to be loaded. */
export interface ModuleLoadReferrer {
  readonly importerId: string;
  readonly specifier: SyntaxModuleSpecifier;
}

/** Host-neutral source loader used during graph discovery. */
export interface ModuleLoader {
  load(
    canonicalId: string,
    referrer?: ModuleLoadReferrer,
  ): Promise<ModuleLoadResult>;
}

/**
 * Owned result of resolving one source specifier. An expected lookup
 * failure leaves `canonicalId` absent and returns diagnostics along with
 * whatever the host observed first.
 */
export interface ModuleResolutionResult {
  readonly canonicalId?: string;
  readonly diagnostics: readonly Diagnostic[];
  readonly observation?: ModuleFileObservation;
}

/**
 * Host-neutral module resolution policy. Graph discovery awaits each
 * request before it asks for the next, in source order.
 */
export interface ModuleResolver {
  /**
   * Package map conditions this policy matches. `default` always matches
   * and is not a member.
   */
  readonly activeConditions?: readonly string[];
  resolve(
    importerId: string,
    specifier: SyntaxModuleSpecifier,
  ): Promise<ModuleResolutionResult>;
}

/** One resolved dependency edge in source order. */
export interface ModuleDependency {
  readonly canonicalId: string;
  readonly specifier: SyntaxModuleSpecifier;
}

/** One resolved source occurrence before dependency deduplication. */
export interface ModuleResolution extends ModuleDependency {}

/** One uniquely identified node in a closed module graph. */
interface ModuleGraphNodeBase {
  readonly canonicalId: string;
  /**
   * The index in {@link ModuleGraph.requests} of the request that first
   * brought this module into the build. The entry has none.
   */
  readonly discoveredBy?: number;
  readonly dependencies: readonly ModuleDependency[];
  /** Host facts about this module, absent when no host reported any. */
  readonly observation?: ModuleFileObservation;
  readonly resolutions: readonly ModuleResolution[];
  readonly sourceHash: string;
}

/** Source syntax and source-free builtin records remain distinct. */
export type ModuleGraphNode = ModuleGraphNodeBase &
  (
    | {
        readonly moduleKind?: "javascript" | "json";
        readonly syntax: SyntaxModule;
      }
    | {
        readonly moduleKind: "builtin";
        readonly builtin: BuiltinModuleSpecifier;
      }
  );

/**
 * The source that contains a module request. A Script referrer is not a
 * module record: a module whose canonical identity equals a Script's
 * identity is a separate record with its own evaluation.
 */
export interface ModuleRequestReferrer {
  readonly id: string;
  readonly kind: "module" | "script";
}

/**
 * One resolved request retained by the build, under the static-specifier
 * import design. An `evaluation` edge is a static `import` or
 * `export ... from` request; a `discovery` edge is an `import-call` site,
 * which loads its target's closure into the build but never makes the
 * target a startup dependency.
 *
 * `index` is the record's position in {@link ModuleGraph.requests}, the
 * constant a compiled site names instead of looking up a specifier at
 * run time. `location` covers the static specifier or the whole
 * `import()` call; `specifier` keeps the decoded literal and its own
 * location.
 */
export interface ModuleRequestRecord extends LocatedSyntax {
  readonly byteRange: ByteRange;
  readonly edgeKind: "discovery" | "evaluation";
  /** A Script referrer's package. A module referrer's node has its own. */
  readonly importerPackage?: ModulePackageObservation;
  readonly index: number;
  /** Host facts from resolving this request. */
  readonly observation?: ModuleFileObservation;
  readonly referrer: ModuleRequestReferrer;
  readonly specifier: SyntaxModuleSpecifier;
  readonly targetId: string;
}

/**
 * A Script that may contain `import-call` sites, with the canonical
 * identity its requests resolve against. The identity is explicit
 * because a Script has no module record to supply one.
 */
export interface ScriptRequestReferrer {
  readonly canonicalId: string;
  readonly program: SyntaxProgram;
  /** How the caller reached the Script, for the trace. */
  readonly root?: ModuleRootObservation;
}

/** Optional referrers that graph discovery reads besides the entry. */
export interface ModuleGraphOptions {
  /** How the caller reached the entry module, for the trace. */
  readonly root?: ModuleRootObservation;
  /**
   * Scripts whose `import-call` sites join the build. Their requests are
   * discovered after the entry's static closure and before any request
   * that a module makes with `import()`.
   */
  readonly scripts?: readonly ScriptRequestReferrer[];
}

/** Deterministic closed graph rooted at one canonical entry. */
export interface ModuleGraph {
  readonly entryId: string;
  readonly kind: "module-graph";
  /**
   * Every discovered module. The entry's static closure comes first, in
   * the order it has always had; modules that only `import()` reaches
   * follow in discovery order.
   */
  readonly modules: readonly ModuleGraphNode[];
  /**
   * Every resolved request in a deterministic order: Script referrers in
   * the order given, then modules in {@link modules} order, each in
   * source order. Graphs built by hand may omit it; graph discovery
   * always supplies it.
   */
  readonly requests?: readonly ModuleRequestRecord[];
}

/** Result of host-neutral module graph discovery. */
export interface ModuleGraphResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly graph?: ModuleGraph;
  /** What discovery observed, whether or not it produced a graph. */
  readonly trace: ModuleResolutionTrace;
}

/** The modules and requests that Script referrers alone reach. */
export interface ScriptRequestClosure {
  readonly kind: "script-request-closure";
  readonly modules: readonly ModuleGraphNode[];
  readonly requests: readonly ModuleRequestRecord[];
}

/** Result of discovering the requests of Script referrers. */
export interface ScriptRequestResult {
  readonly closure?: ScriptRequestClosure;
  readonly diagnostics: readonly Diagnostic[];
  /** What discovery observed, whether or not it produced a closure. */
  readonly trace: ModuleResolutionTrace;
}

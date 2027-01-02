/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * The fixed C templates incorporated into compiled programs are under
 * the MIT license. The GPL notice covers the surrounding code. See
 * docs/runtime-support-surface.md for the licensing boundary.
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

// Fixed C output templates in this file are MIT (../MIT-LICENSE.txt).
// Compiler logic is GPL-3.0-or-later (../LICENSE).

export { emitPrivateUriScan } from "./private-uri-scan.ts";

import type {
  BinaryOperator,
  HarnessFragment,
  ScriptFragment,
  EmittedNativeSource,
  MirBlock,
  MirConstant,
  MirFunction,
  MirGlobalLexicalName,
  MirHostScript,
  MirAgentTemplate,
  MirGlobalObjectBinding,
  MirOperation,
  MirProgram,
  MirTerminator,
  NativeBackend,
  PrivateIntrinsic,
  PrivateIntrinsicActivation,
  SourceRange,
} from "@oseo/compiler";

import {
  findPrivateIntrinsic,
  lowerFragmentPhases,
  scriptFragmentAbi,
} from "@oseo/compiler";

import {
  emittedC as emittedCSource,
  emittedCNotice,
  type CFragment,
} from "./emitted-c.ts";
import { encodeRegExpProgram } from "./regexp-program.ts";
import {
  boundBody,
  BodyUnits,
  bodyUnit,
  replaceSyntax,
} from "./bounded-body.ts";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

type CInterpolation = boolean | number | string;

type NormalizedCFragment<Fragment extends CFragment> = {
  readonly [Index in keyof Fragment]: string;
};

type CFragmentGroup = Readonly<Record<string, CFragment>>;
type CFragmentCatalog = Readonly<Record<string, CFragmentGroup>>;

type NormalizeCFragment<Value> = Value extends CFragment
  ? NormalizedCFragment<Value>
  : never;

type NormalizedCCatalog<Catalog extends CFragmentCatalog> = {
  readonly [Group in keyof Catalog]: {
    readonly [Name in keyof Catalog[Group]]: NormalizeCFragment<
      Catalog[Group][Name]
    >;
  };
};

function normalizeCCatalog<const Catalog extends CFragmentCatalog>(
  catalog: Catalog,
): NormalizedCCatalog<Catalog>;
function normalizeCCatalog(catalog: CFragmentCatalog) {
  const normalized: Record<string, Record<string, readonly string[]>> = {};
  for (const [groupName, group] of Object.entries(catalog)) {
    const normalizedGroup: Record<string, readonly string[]> = {};
    for (const [fragmentName, fragment] of Object.entries(group)) {
      normalizedGroup[fragmentName] = fragment.map((segment) =>
        segment.join(""),
      );
    }
    normalized[groupName] = normalizedGroup;
  }
  return normalized;
}

const emittedC = normalizeCCatalog(emittedCSource);

type RenderedCFragment = readonly [string, ...string[]];

type CInterpolationValues<Fragment extends RenderedCFragment> =
  Fragment extends readonly [string, ...infer Rest]
    ? { [Index in keyof Rest]: CInterpolation }
    : never;

function renderC<const Fragment extends RenderedCFragment>(
  segments: Fragment,
  ...values: CInterpolationValues<Fragment>
): string {
  if (segments.length !== values.length + 1) {
    throw new Error(
      `C fragment needs ${segments.length - 1} values, got ` +
        `${values.length}.`,
    );
  }
  if (values.length === 0) return segments[0] ?? "";
  let result = "";
  for (let index = 0; index < values.length; index += 1) {
    result += segments[index] ?? "";
    result += String(values[index]);
  }
  result += segments.at(-1) ?? "";
  return result;
}

interface EmitState {
  readonly fragmentUnit?: "harness" | "case";
  readonly argumentSlotStart: number;
  readonly completionSlotStart: number;
  readonly derivedThisBindingId?: number;
  readonly functionId: number;
  readonly functionFrameCosts: ReadonlyMap<number, number>;
  /**
   * Code ids of the functions whose code is non-strict. Creating one goes
   * through `oseo_function_create_non_strict`, which ADR 0034's legacy
   * `caller` and `arguments` properties depend on.
   */
  readonly nonStrictFunctionIds: ReadonlySet<number>;
  readonly lines: string[];
  readonly environmentSlot: number;
  /**
   * Bindings the global object also exposes as properties. Their
   * assignment path is the one ECMA-262 gives an object environment
   * record binding, so it can fail on a non-writable property where an
   * ordinary declarative binding never can.
   */
  readonly globalObjectBindingIds: ReadonlySet<number>;
  /** Global bindings initialized from function declaration objects. */
  readonly globalFunctionBindingIds: ReadonlySet<number>;
  readonly blockParameters: ReadonlyMap<number, readonly number[]>;
  /**
   * Blocks some `completion-set` of the function saves as its jump
   * destination. A completion record's target is zero-initialized and only
   * ever holds such a block, or block 0, so these are the only cases a
   * `resume-completion` dispatch can take.
   */
  readonly completionTargets: ReadonlySet<number>;
  readonly scalarKinds: Map<number, "boolean" | "smi">;
  readonly strict: boolean;
  readonly observeSpecialization: boolean;
  /** Native state of private intrinsics, released on every exit. */
  readonly activations: readonly PrivateIntrinsicActivation[];
  /**
   * True while emitting a generator body. Its root slots belong to the
   * generator record rather than a native frame, so leaving the function
   * must not release a frame that the suspended state still owns.
   */
  readonly generator: boolean;
  /** Call-time generator blocks return before entering this body block. */
  readonly generatorBodyStart?: number;
  nextRecursiveTarget: number;
  usesAbrupt: boolean;
  usesCompletion: boolean;
}

/** Leave a generated function with a normal completion. */
function emitNormalReturn(state: EmitState, value: string, indent = ""): void {
  line(
    state,
    renderC(
      emittedC.normalReturn.resultAssignOseoResultOseoStatusNormal,
      indent,
      value,
    ),
  );
  if (state.activations.length > 0) {
    // A return can leave native state that the entry never finished using.
    state.usesAbrupt = true;
    line(state, `${indent}goto abrupt;`);
    return;
  }
  if (!state.generator) {
    line(state, renderC(emittedC.normalReturn.releaseRoots, indent));
  }
  line(state, renderC(emittedC.normalReturn.returnResult, indent));
}

function escapeCString(value: string): string {
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (character === "\\") result += renderC(emittedC.cString.backslashEscape);
    else if (character === '"') result += renderC(emittedC.cString.quoteEscape);
    else if (character === "?")
      result += renderC(emittedC.cString.questionMarkEscape);
    else if (character === "\n")
      result += renderC(emittedC.cString.newlineEscape);
    else if (codePoint != null && codePoint >= 0x20 && codePoint <= 0x7e) {
      result += character;
    } else if (codePoint != null) {
      const bytes = new TextEncoder().encode(character);
      for (const byte of bytes) {
        result += renderC(
          emittedC.cString.octalEscape,
          byte.toString(8).padStart(3, renderC(emittedC.cString.octalPadding)),
        );
      }
    }
  }
  return result;
}

function line(state: Pick<EmitState, "lines">, source: string): void {
  state.lines.push(renderC(emittedC.line.indentLine, source));
}

function location(state: EmitState, range: SourceRange): void {
  if (state.fragmentUnit != null) {
    line(
      state,
      `oseo_fragment_location(context, ` +
        `${state.fragmentUnit === "harness" ? 0 : 1}u, ` +
        `${range.start.line}u, ${range.start.column}u);`,
    );
    return;
  }
  if (range.sourceId != null) {
    const sourceId = escapeCString(range.sourceId);
    const length = new TextEncoder().encode(range.sourceId).length;
    line(
      state,
      renderC(emittedC.location.sourceLocationPrefix, sourceId, length) +
        renderC(
          emittedC.common.sourcePositionSuffix,
          range.start.line,
          range.start.column,
        ),
    );
    return;
  }
  line(
    state,
    renderC(emittedC.location.locationPrefix, range.start.line) +
      renderC(emittedC.common.positionSuffix, range.start.column),
  );
}

function operationArgument(operation: MirOperation, index: number): number {
  const value = operation.arguments[index];
  if (value == null) {
    throw new Error(
      `MIR ${operation.kind} operation %${operation.id} is missing ` +
        `argument ${index}.`,
    );
  }
  return value;
}

function operatorHelper(operator: BinaryOperator): string {
  const helpers = {
    "!=": renderC(emittedC.operatorHelper.oseoNotLooseEqual),
    "!==": renderC(emittedC.operatorHelper.oseoNotStrictEqual),
    "%": renderC(emittedC.operatorHelper.oseoRemainder),
    "&": renderC(emittedC.operatorHelper.oseoBitwiseAnd),
    "*": renderC(emittedC.operatorHelper.oseoMultiply),
    "**": renderC(emittedC.operatorHelper.oseoExponentiate),
    "+": renderC(emittedC.operatorHelper.oseoAdd),
    "-": renderC(emittedC.operatorHelper.oseoSubtract),
    "/": renderC(emittedC.operatorHelper.oseoDivide),
    "<": renderC(emittedC.operatorHelper.oseoLessThan),
    "<<": renderC(emittedC.operatorHelper.oseoShiftLeft),
    "<=": renderC(emittedC.operatorHelper.oseoLessEqual),
    "==": renderC(emittedC.operatorHelper.oseoLooseEqual),
    "===": renderC(emittedC.operatorHelper.oseoStrictEqual),
    ">": renderC(emittedC.operatorHelper.oseoGreaterThan),
    ">=": renderC(emittedC.operatorHelper.oseoGreaterEqual),
    ">>": renderC(emittedC.operatorHelper.oseoShiftRight),
    ">>>": renderC(emittedC.operatorHelper.oseoShiftRightUnsigned),
    "^": renderC(emittedC.operatorHelper.oseoBitwiseXor),
    in: renderC(emittedC.operatorHelper.oseoHasProperty),
    instanceof: renderC(emittedC.operatorHelper.oseoInstanceof),
    "|": renderC(emittedC.operatorHelper.oseoBitwiseOr),
  } satisfies Readonly<Record<BinaryOperator, string>>;
  return helpers[operator];
}

function numberLiteral(value: number): string {
  if (Number.isNaN(value)) return renderC(emittedC.numberLiteral.nan);
  if (value === Infinity)
    return renderC(emittedC.numberLiteral.positiveInfinity);
  if (value === -Infinity)
    return renderC(emittedC.numberLiteral.negativeInfinity);
  if (Object.is(value, -0)) return renderC(emittedC.numberLiteral.negativeZero);
  const text = value.toString();
  if (Number.isInteger(value) && !text.includes("e"))
    return renderC(emittedC.numberLiteral.integerAsDouble, text);
  return text;
}

function utf16Units(value: string): readonly number[] {
  const units: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    units.push(value.charCodeAt(index));
  }
  return units;
}

function emitStringConstant(
  state: EmitState,
  operation: MirOperation,
  value: string,
): void {
  const units = utf16Units(value);
  let input = renderC(emittedC.stringConstant.nullU);
  if (units.length > 0) {
    const name = renderC(emittedC.stringConstant.stringUnits, operation.id);
    line(
      state,
      renderC(
        emittedC.common.staticConstUint16TAssignStatement,
        name,
        units.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    input = renderC(
      emittedC.stringConstant.unitsWithLength,
      name,
      units.length,
    );
  }
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.stringConstant.resultAssignOseoStringFromUnitsContext,
      input,
    ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitConstant(
  state: EmitState,
  operation: MirOperation,
  constant: MirConstant,
): void {
  if (constant.kind === "string") {
    emitStringConstant(state, operation, constant.value);
  } else if (constant.kind === "bigint") {
    const digitPatterns = {
      2: /^[01]+$/u,
      8: /^[0-7]+$/u,
      10: /^[0-9]+$/u,
      16: /^[0-9a-f]+$/u,
    } as const;
    if (!digitPatterns[constant.radix].test(constant.digits)) {
      throw new Error(
        `MIR constant %${operation.id} has invalid BigInt digits.`,
      );
    }
    location(state, operation.range);
    state.usesAbrupt = true;
    line(
      state,
      renderC(
        emittedC.constant.resultAssignBigIntLiteral,
        constant.digits,
        constant.radix,
      ),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (constant.kind === "undefined") {
    line(
      state,
      renderC(emittedC.common.rootsAssignOseoUndefinedStatement, operation.id),
    );
  } else if (constant.kind === "null") {
    line(
      state,
      renderC(emittedC.constant.rootsAssignOseoNullStatement, operation.id),
    );
  } else if (constant.kind === "boolean") {
    const value = constant.value
      ? renderC(emittedC.common.trueValue)
      : renderC(emittedC.common.falseValue);
    line(
      state,
      renderC(
        emittedC.common.rootsAssignOseoBooleanStatement,
        operation.id,
        value,
      ),
    );
  } else {
    const value = numberLiteral(constant.value);
    line(
      state,
      renderC(
        emittedC.constant.rootsAssignOseoNumberStatement,
        operation.id,
        value,
      ),
    );
  }
}

/**
 * Emit one ahead-of-time compiled regular expression literal.
 *
 * Every array here is generated data the build already produced, so
 * evaluating the operation parses no pattern and compiles no program: it
 * allocates a fresh object over the realm's one immutable artifact for
 * this descriptor, which is what keeps repeated evaluation from sharing
 * `lastIndex`.
 */
function emitRegExpLiteral(state: EmitState, operation: MirOperation): void {
  const program = operation.regexpProgram;
  if (program == null) {
    throw new Error(`MIR regexp-literal %${operation.id} has no artifact.`);
  }
  const encoded = encodeRegExpProgram(program);
  const suffix = String(operation.id);
  const comma = renderC(emittedC.common.commaSpace);
  const nothing = renderC(emittedC.common.nullPointer);
  const count = (value: number): string =>
    renderC(emittedC.regexpLiteral.unsignedValue, value);
  const declare = (
    fragment: readonly [string, string, string],
    name: string,
    values: readonly string[],
  ): string => {
    if (values.length === 0) return nothing;
    line(state, renderC(fragment, name, values.join(comma)));
    return name;
  };
  const sourceUnits = declare(
    emittedC.regexpLiteral.uint16ArrayDeclaration,
    `regexp_source_units_${suffix}`,
    encoded.sourceUnits.map(count),
  );
  const flagUnits = declare(
    emittedC.regexpLiteral.uint16ArrayDeclaration,
    `regexp_flag_units_${suffix}`,
    encoded.flagUnits.map(count),
  );
  const instructions = declare(
    emittedC.regexpLiteral.instructionArrayDeclaration,
    `regexp_instructions_${suffix}`,
    encoded.instructions.map((instruction) =>
      renderC(
        emittedC.regexpLiteral.instructionValue,
        instruction.opcode,
        instruction.modifiers,
        instruction.operands[0],
        instruction.operands[1],
        instruction.operands[2],
        instruction.operands[3],
      ),
    ),
  );
  // A set the pattern can never match, such as `[^\s\S]`, contributes no
  // boundary, so a program whose every set is empty would otherwise point
  // at nothing. The matcher still indexes the array to answer that the set
  // holds nothing, and forming even a zero offset from a null pointer is
  // undefined, so an array that names any set keeps one element.
  const boundaries =
    encoded.setBoundaries.length === 0 && encoded.setOffsets.length > 1
      ? [0]
      : encoded.setBoundaries;
  const setBoundaries = declare(
    emittedC.regexpLiteral.uint32ArrayDeclaration,
    `regexp_set_boundaries_${suffix}`,
    boundaries.map(count),
  );
  const setOffsets = declare(
    emittedC.regexpLiteral.uint32ArrayDeclaration,
    `regexp_set_offsets_${suffix}`,
    encoded.setOffsets.map(count),
  );
  const repeats = declare(
    emittedC.regexpLiteral.repeatArrayDeclaration,
    `regexp_repeats_${suffix}`,
    encoded.repeats.map((repeat) =>
      renderC(
        emittedC.regexpLiteral.repeatValue,
        renderC(emittedC.regexpLiteral.unsignedLongValue, repeat.minimum),
        repeat.maximum == null
          ? renderC(emittedC.regexpLiteral.unboundedValue)
          : renderC(emittedC.regexpLiteral.unsignedLongValue, repeat.maximum),
        repeat.clearFrom,
        repeat.clearTo,
      ),
    ),
  );
  const nameUnits = declare(
    emittedC.regexpLiteral.uint16ArrayDeclaration,
    `regexp_name_units_${suffix}`,
    encoded.nameUnits.map(count),
  );
  const captures = declare(
    emittedC.regexpLiteral.captureArrayDeclaration,
    `regexp_captures_${suffix}`,
    encoded.captures.map((capture) =>
      renderC(
        emittedC.regexpLiteral.captureValue,
        capture.nameOffset,
        capture.nameLength,
        renderC(
          capture.named
            ? emittedC.common.trueValue
            : emittedC.common.falseValue,
        ),
      ),
    ),
  );
  const canonicalCharacters = declare(
    emittedC.regexpLiteral.uint32ArrayDeclaration,
    `regexp_canonical_characters_${suffix}`,
    encoded.canonicalCharacters.map(count),
  );
  const canonicalValues = declare(
    emittedC.regexpLiteral.uint32ArrayDeclaration,
    `regexp_canonical_values_${suffix}`,
    encoded.canonicalValues.map(count),
  );
  const flag = (value: boolean): string =>
    renderC(value ? emittedC.common.trueValue : emittedC.common.falseValue);
  const programName = `regexp_program_${suffix}`;
  line(
    state,
    renderC(
      emittedC.regexpLiteral.programDeclaration,
      programName,
      [
        instructions,
        count(encoded.instructions.length),
        setBoundaries,
        setOffsets,
        count(Math.max(encoded.setOffsets.length - 1, 0)),
        repeats,
        count(encoded.repeats.length),
        nameUnits,
        count(encoded.nameUnits.length),
        captures,
        count(encoded.captures.length),
        count(encoded.registers),
        canonicalCharacters,
        canonicalValues,
        count(encoded.canonicalCharacters.length),
        flag(encoded.unicodeMode),
        flag(encoded.ignoreCase),
        flag(encoded.hasGroupNames),
      ].join(comma),
    ),
  );
  const literalName = `regexp_literal_${suffix}`;
  line(
    state,
    renderC(
      emittedC.regexpLiteral.literalDeclaration,
      literalName,
      [
        sourceUnits,
        count(encoded.sourceUnits.length),
        flagUnits,
        count(encoded.flagUnits.length),
        renderC(emittedC.regexpLiteral.programAddress, programName),
        count(encoded.flagMask),
      ].join(comma),
    ),
  );
  location(state, operation.range);
  state.usesAbrupt = true;
  line(state, renderC(emittedC.regexpLiteral.resultAssign, literalName));
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitTemplateObject(state: EmitState, operation: MirOperation): void {
  const cooked = operation.templateCooked;
  const raw = operation.templateRaw;
  if (
    cooked == null ||
    raw == null ||
    cooked.length === 0 ||
    cooked.length !== raw.length
  ) {
    throw new Error(
      `MIR template-object %${operation.id} has invalid strings.`,
    );
  }
  const suffix = String(operation.id);
  const site = `template_site_${suffix}`;
  const cookedPointers = `template_cooked_${suffix}`;
  const cookedLengths = `template_cooked_lengths_${suffix}`;
  const cookedDefined = `template_cooked_defined_${suffix}`;
  const rawPointers = `template_raw_${suffix}`;
  const rawLengths = `template_raw_lengths_${suffix}`;
  const cookedInputs: string[] = [];
  const rawInputs: string[] = [];
  const emitUnits = (
    kind: "cooked" | "raw",
    value: string,
    index: number,
  ): string => {
    const units = utf16Units(value);
    if (units.length === 0) return renderC(emittedC.common.nullPointer);
    const name = `template_${kind}_units_${suffix}_${index}`;
    line(
      state,
      renderC(
        emittedC.common.staticConstUint16TAssignStatement,
        name,
        units.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    return name;
  };
  for (let index = 0; index < cooked.length; index += 1) {
    const cookedPiece = cooked[index];
    cookedInputs.push(
      cookedPiece == null
        ? renderC(emittedC.common.nullPointer)
        : emitUnits("cooked", cookedPiece, index),
    );
    rawInputs.push(emitUnits("raw", raw[index]!, index));
  }
  const comma = renderC(emittedC.common.commaSpace);
  line(state, renderC(emittedC.templateObject.siteDeclaration, site));
  line(
    state,
    renderC(
      emittedC.templateObject.pointerArrayDeclaration,
      cookedPointers,
      cookedInputs.join(comma),
    ),
  );
  line(
    state,
    renderC(
      emittedC.templateObject.sizeArrayDeclaration,
      cookedLengths,
      cooked.map((piece) => `${piece?.length ?? 0}u`).join(comma),
    ),
  );
  line(
    state,
    renderC(
      emittedC.templateObject.boolArrayDeclaration,
      cookedDefined,
      cooked
        .map((piece) =>
          piece == null
            ? renderC(emittedC.common.falseValue)
            : renderC(emittedC.common.trueValue),
        )
        .join(comma),
    ),
  );
  line(
    state,
    renderC(
      emittedC.templateObject.pointerArrayDeclaration,
      rawPointers,
      rawInputs.join(comma),
    ),
  );
  line(
    state,
    renderC(
      emittedC.templateObject.sizeArrayDeclaration,
      rawLengths,
      raw.map((piece) => `${piece.length}u`).join(comma),
    ),
  );
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.templateObject.resultAssign,
      site,
      cooked.length,
      cookedPointers,
      cookedLengths,
      cookedDefined,
      rawPointers,
      rawLengths,
    ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitArguments(state: EmitState, operation: MirOperation) {
  if (operation.forwardArguments === true) {
    return {
      count: renderC(emittedC.arguments.incomingCount),
      name: renderC(emittedC.arguments.incomingValues),
    };
  }
  if (operation.argumentListId != null) {
    const count = renderC(emittedC.arguments.argumentCount, operation.id);
    const name = renderC(emittedC.arguments.argumentValues, operation.id);
    line(state, renderC(emittedC.arguments.sizeTAssignUStatement, count));
    line(
      state,
      renderC(
        emittedC.arguments.constOseoValuePointerAssignNullStatement,
        name,
      ),
    );
    line(
      state,
      renderC(emittedC.arguments.resultAssignOseoArgumentListViewContext) +
        renderC(
          emittedC.arguments.rootsAddressAddressStatement,
          operation.argumentListId,
          count,
          name,
        ),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    return { count, name };
  }
  if (operation.arguments.length === 0) {
    return {
      count: renderC(emittedC.arguments.zeroUnsigned),
      name: renderC(emittedC.common.nullPointer),
    };
  }
  for (let index = 0; index < operation.arguments.length; index += 1) {
    const value = operationArgument(operation, index);
    line(
      state,
      renderC(
        emittedC.common.rootAssignRoot,
        state.argumentSlotStart + index,
        value,
      ),
    );
  }
  return {
    count: renderC(
      emittedC.arguments.unsignedCount,
      operation.arguments.length,
    ),
    name: renderC(emittedC.arguments.addressOfRoot, state.argumentSlotStart),
  };
}

function emittedArgument(
  operation: MirOperation,
  emitted: { readonly count: string; readonly name: string },
  index: number,
): string {
  if (operation.argumentListId != null) {
    return (
      renderC(emittedC.argument.boundedArgumentCount, emitted.count, index) +
      renderC(emittedC.argument.oseoUndefined, emitted.name, index)
    );
  }
  const value = operation.arguments[index];
  return value == null
    ? renderC(emittedC.common.undefinedValue)
    : renderC(emittedC.common.root, value);
}

/** Pass one static call-site record to the reusable native composition. */
function generatedOperation(
  state: EmitState,
  operation: MirOperation,
  first: number,
  second: number,
): string {
  const name = `generated_operation_${operation.id}`;
  const range = operation.range;
  const source =
    range.sourceId == null ? "NULL" : `"${escapeCString(range.sourceId)}"`;
  const length =
    range.sourceId == null
      ? 0
      : new TextEncoder().encode(range.sourceId).length;
  line(
    state,
    `static const OseoGeneratedOperation ${name} = {` +
      `${operation.id}u, ${first}u, ${second}u, ${source}, ${length}u, ` +
      `${range.start.line}u, ${range.start.column}u};`,
  );
  return name;
}

function emitRead(state: EmitState, operation: MirOperation): void {
  const bindingId = operation.bindingId;
  if (bindingId == null) {
    throw new Error(`MIR read %${operation.id} has no bound value.`);
  }
  if (state.fragmentUnit == null) {
    state.usesAbrupt = true;
    const name = generatedOperation(
      state,
      operation,
      state.environmentSlot,
      bindingId,
    );
    line(
      state,
      `if (!oseo_generated_binding_read_at(context, roots, ` +
        `&${name}, &result)) goto abrupt;`,
    );
    return;
  }
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    `if (!oseo_generated_binding_read(context, ` +
      `roots[${state.environmentSlot}], ${bindingId}u, ` +
      `&result, &roots[${operation.id}])) goto abrupt;`,
  );
}

function emitWrite(state: EmitState, operation: MirOperation): void {
  const bindingId = operation.bindingId;
  if (bindingId == null) {
    throw new Error(`MIR write %${operation.id} has no binding identity.`);
  }
  const value = operationArgument(operation, 0);
  line(state, renderC(emittedC.common.rootAssignRoot, operation.id, value));
  location(state, operation.range);
  state.usesAbrupt = true;
  if (operation.mutable === false) {
    if (operation.functionNameBinding === true && !state.strict) {
      line(
        state,
        renderC(emittedC.write.resultAssignOseoResultOseoStatusNormal, value),
      );
      return;
    }
    if (operation.importedBinding === true) {
      line(
        state,
        renderC(emittedC.write.resultAssignOseoWriteImmutableBinding),
      );
      return;
    }
    line(
      state,
      renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
        renderC(
          emittedC.common.rootsUStatement,
          state.environmentSlot,
          bindingId,
        ),
    );
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(
      state,
      renderC(emittedC.write.resultAssignOseoCellGetContextResultValue),
    );
    line(state, renderC(emittedC.common.closeBlock));
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(state, renderC(emittedC.write.indentedWriteImmutableBinding));
    line(state, renderC(emittedC.common.closeBlock));
    return;
  }
  line(
    state,
    renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
      renderC(
        emittedC.common.rootsUStatement,
        state.environmentSlot,
        bindingId,
      ),
  );
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  if (state.globalObjectBindingIds.has(bindingId)) {
    // The global object exposes this binding as a property, so the
    // runtime owns the [[Writable]] check the property carries and the
    // assignment strictness ECMA-262 takes from this code.
    line(
      state,
      renderC(
        emittedC.write.resultAssignOseoGlobalBindingSet,
        value,
        state.strict
          ? renderC(emittedC.common.trueValue)
          : renderC(emittedC.common.falseValue),
      ),
    );
    return;
  }
  line(
    state,
    renderC(emittedC.write.resultAssignOseoCellSetContextResultValue, value),
  );
}

function emitInitialize(state: EmitState, operation: MirOperation): void {
  const bindingId = operation.bindingId;
  if (bindingId == null) {
    throw new Error(`MIR initialize %${operation.id} has no binding identity.`);
  }
  const value = operationArgument(operation, 0);
  line(state, renderC(emittedC.common.rootAssignRoot, operation.id, value));
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
      renderC(
        emittedC.common.rootsUStatement,
        state.environmentSlot,
        bindingId,
      ),
  );
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  if (state.globalObjectBindingIds.has(bindingId)) {
    const initializer = state.globalFunctionBindingIds.has(bindingId)
      ? "oseo_global_function_initialize"
      : "oseo_global_binding_initialize";
    line(
      state,
      `result = ${initializer}(context, result.value, roots[${value}]);`,
    );
  } else {
    line(
      state,
      renderC(emittedC.initialize.resultAssignOseoCellInitializeContext, value),
    );
  }
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
}

function emitBindingReset(state: EmitState, operation: MirOperation): void {
  const bindingId = operation.bindingId;
  if (bindingId == null) {
    throw new Error(`MIR binding-reset %${operation.id} has no identity.`);
  }
  location(state, operation.range);
  state.usesAbrupt = true;
  line(state, renderC(emittedC.common.resultAssignOseoCellCreateContextOseo));
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  line(state, renderC(emittedC.common.statusNormalOpen));
  line(
    state,
    renderC(emittedC.bindingReset.resultAssignOseoEnvironmentSetContext) +
      renderC(emittedC.common.rootsU, state.environmentSlot, bindingId) +
      renderC(emittedC.common.rootCallSuffix, operation.id),
  );
  line(state, renderC(emittedC.common.closeBlock));
}

function emitUnary(state: EmitState, operation: MirOperation): void {
  const argument = operationArgument(operation, 0);
  if (operation.operator === "!") {
    line(
      state,
      renderC(emittedC.common.rootsAssign, operation.id) +
        renderC(
          emittedC.unary.oseoBooleanOseoToBooleanRootsStatement,
          argument,
        ),
    );
    return;
  }
  if (operation.operator === "void") {
    line(
      state,
      renderC(emittedC.common.rootsAssignOseoUndefinedStatement, operation.id),
    );
    return;
  }
  const helpers = {
    "+": renderC(emittedC.common.unaryToNumber),
    "-": renderC(emittedC.common.unaryNegate),
    "numeric-one": renderC(emittedC.common.unaryNumericOne),
    "to-numeric": renderC(emittedC.common.unaryToNumeric),
    "to-string": renderC(emittedC.common.unaryToString),
    typeof: renderC(emittedC.common.unaryTypeof),
    "~": renderC(emittedC.common.unaryBitwiseNot),
  } as const;
  const operator = operation.operator;
  if (operator == null || !(operator in helpers)) {
    throw new Error(`MIR unary %${operation.id} has no valid operator.`);
  }
  // SAFETY: Membership in helpers above establishes its exact key domain.
  const helper = helpers[operator as keyof typeof helpers];
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.unary.resultAssignContextRootsStatement, helper, argument),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitBinary(state: EmitState, operation: MirOperation): void {
  const operator = operation.operator;
  if (
    operator == null ||
    operator === "!" ||
    operator === "numeric-one" ||
    operator === "to-numeric" ||
    operator === "to-string" ||
    operator === "typeof" ||
    operator === "void" ||
    operator === "~" ||
    ((operator === "-" || operator === "+") && operation.arguments.length !== 2)
  ) {
    throw new Error(`MIR binary %${operation.id} has no valid operator.`);
  }
  const left = operationArgument(operation, 0);
  const right = operationArgument(operation, 1);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.binary.resultAssign, operatorHelper(operator)) +
      renderC(emittedC.binary.contextRootsRootsStatement, left, right),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitGuardSmi(state: EmitState, operation: MirOperation): void {
  const argument = operationArgument(operation, 0);
  state.scalarKinds.set(operation.id, "boolean");
  line(
    state,
    renderC(
      emittedC.guardSmi.boolFastAssignOseoValueIsSmiRootsStatement,
      operation.id,
      argument,
    ),
  );
}

function emitUnboxSmi(state: EmitState, operation: MirOperation): void {
  const argument = operationArgument(operation, 0);
  state.scalarKinds.set(operation.id, "smi");
  line(
    state,
    renderC(emittedC.unboxSmi.int64TFastAssign, operation.id) +
      renderC(emittedC.unboxSmi.oseoValueUnboxSmiRootsStatement, argument),
  );
}

function emitCheckedAdd(state: EmitState, operation: MirOperation): void {
  const left = operationArgument(operation, 0);
  const right = operationArgument(operation, 1);
  const result = operation.checkedResult;
  if (
    result == null ||
    state.scalarKinds.get(left) !== "smi" ||
    state.scalarKinds.get(right) !== "smi"
  ) {
    throw new Error(`MIR checked add %${operation.id} has invalid inputs.`);
  }
  state.scalarKinds.set(operation.id, "boolean");
  state.scalarKinds.set(result, "smi");
  line(state, renderC(emittedC.checkedAdd.int64TFastStatement, result));
  line(
    state,
    renderC(emittedC.checkedAdd.boolFastAssignOseoSmiTryAdd, operation.id) +
      renderC(
        emittedC.checkedAdd.fastFastAddressFastStatement,
        left,
        right,
        result,
      ),
  );
}

function emitBoxSmi(state: EmitState, operation: MirOperation): void {
  const argument = operationArgument(operation, 0);
  if (state.scalarKinds.get(argument) !== "smi") {
    throw new Error(`MIR box %${operation.id} has no small integer input.`);
  }
  line(
    state,
    renderC(
      emittedC.boxSmi.rootsAssignOseoValueBoxSmiFastStatement,
      operation.id,
      argument,
    ),
  );
}

/**
 * The C expression reading one iterator's done flag.
 *
 * A generator body may suspend while an iterator operation is still in
 * progress, and every resumption runs in a fresh C invocation, so an
 * automatic local would read indeterminate state. Such a body keeps the
 * flag in the root slot the MIR reserved for it instead.
 */
function iteratorDoneRead(state: EmitState, doneState: number): string {
  return state.generator
    ? renderC(emittedC.common.oseoToBooleanRoots, doneState)
    : renderC(emittedC.common.iteratorDone, doneState);
}

/**
 * Emit one for-in enumeration operation.
 *
 * `EnumerateObjectProperties` is not the iterator protocol: neither
 * entry point runs user code, reads a `next` method, or is ever closed,
 * so both report exhaustion through a local flag and leave the produced
 * record or key in a root slot that survives collection and suspension.
 */
function emitEnumerateOperation(
  state: EmitState,
  operation: MirOperation,
): void {
  const get = operation.kind === "enumerate-get";
  const slot = get
    ? operation.enumerateRecordResult
    : operation.enumerateKeyResult;
  if (slot == null) {
    throw new Error(`MIR ${operation.kind} %${operation.id} has no result.`);
  }
  state.scalarKinds.set(operation.id, "boolean");
  line(
    state,
    renderC(
      emittedC.enumerateOperation.boolEnumerateDoneAssignTrueStatement,
      operation.id,
    ),
  );
  line(
    state,
    renderC(
      get
        ? emittedC.enumerateOperation.resultAssignOseoEnumerateGetContext
        : emittedC.enumerateOperation.resultAssignOseoEnumerateNextContext,
      operationArgument(operation, 0),
      slot,
      operation.id,
    ),
  );
  line(
    state,
    renderC(
      emittedC.enumerateOperation.boolFastAssignEnumerateDoneStatement,
      operation.id,
      operation.id,
    ),
  );
  line(state, renderC(emittedC.common.voidFastStatement, operation.id));
}

function emitIteratorOperation(
  state: EmitState,
  operation: MirOperation,
): void {
  location(state, operation.range);
  state.usesAbrupt = true;
  // An asynchronous step reaches a distinct runtime entry point that
  // awaits its own result; the emitted control flow is otherwise the
  // synchronous protocol's, so only the called name changes.
  const asynchronous =
    operation.iteratorAsync === true
      ? renderC(emittedC.iteratorOperation.asyncPrefix)
      : renderC(emittedC.common.empty);
  if (operation.kind === "iterator-close-start") {
    const promise = operation.iteratorValueResult;
    const ignoreResult = operation.iteratorValueOnlyResult;
    const skipValidation = operation.iteratorCloseResultMode;
    const slot = operation.completionSlot;
    if (
      promise == null ||
      ignoreResult == null ||
      skipValidation == null ||
      slot == null
    ) {
      throw new Error(
        `MIR iterator close start %${operation.id} is incomplete.`,
      );
    }
    state.usesCompletion = true;
    state.scalarKinds.set(operation.id, "boolean");
    line(
      state,
      renderC(
        emittedC.iteratorOperation.rootsAssignCompletionKindThrowStatement,
        ignoreResult,
        slot,
      ),
    );
    line(
      state,
      renderC(
        emittedC.iteratorOperation.boolIteratorCloseAwaitAssignFalseStatement,
        operation.id,
      ),
    );
    line(
      state,
      renderC(
        emittedC.iteratorOperation
          .resultAssignOseoAsyncIteratorCloseStartContext,
        operationArgument(operation, 0),
        slot,
        skipValidation,
        operation.id,
      ),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, promise));
    line(
      state,
      renderC(
        emittedC.iteratorOperation.boolFastAssignIteratorCloseAwaitStatement,
        operation.id,
        operation.id,
      ),
    );
    line(state, renderC(emittedC.common.voidFastStatement, operation.id));
    return;
  }
  if (operation.kind === "iterator-close-result") {
    line(
      state,
      renderC(
        emittedC.iteratorOperation
          .resultAssignOseoAsyncIteratorCloseResultContext,
        operationArgument(operation, 0),
        operationArgument(operation, 1),
        operationArgument(operation, 2),
      ),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
    return;
  }
  if (operation.kind === "iterator-await-start") {
    const stepKind = operation.iteratorStepKind;
    const valueOnly = operation.iteratorValueOnlyResult;
    if (stepKind == null || valueOnly == null) {
      throw new Error(
        `MIR iterator await start %${operation.id} is incomplete.`,
      );
    }
    line(
      state,
      renderC(
        emittedC.iteratorOperation.rootsAssignOseoBooleanFalseStatement,
        valueOnly,
      ),
    );
    if (stepKind === "next") {
      line(
        state,
        renderC(
          emittedC.iteratorOperation
            .resultAssignOseoAsyncIteratorNextStartContext,
          operationArgument(operation, 0),
          operationArgument(operation, 1),
        ),
      );
    } else {
      const step =
        stepKind === "delegate-next"
          ? renderC(emittedC.common.iteratorDelegateNext)
          : stepKind === "delegate-return"
            ? renderC(emittedC.common.iteratorDelegateReturn)
            : renderC(emittedC.common.iteratorDelegateThrow);
      const iterator = operationArgument(operation, 0);
      const trailing =
        stepKind === "delegate-next"
          ? renderC(
              emittedC.iteratorOperation.rootsRootsAddressRootsStatementSuffix,
              operationArgument(operation, 1),
              operationArgument(operation, 2),
              valueOnly,
            )
          : renderC(
              emittedC.iteratorOperation.rootsAddressRootsStatementSuffix,
              operationArgument(operation, 1),
              valueOnly,
            );
      line(
        state,
        renderC(
          emittedC.iteratorOperation
            .resultAssignOseoAsyncIteratorDelegateStartContext,
          step,
          iterator,
        ) + trailing,
      );
    }
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
    return;
  }
  if (operation.kind === "iterator-await-result") {
    const value = operation.iteratorValueResult;
    if (value == null) {
      throw new Error(
        `MIR iterator await result %${operation.id} has no value.`,
      );
    }
    state.scalarKinds.set(operation.id, "boolean");
    line(
      state,
      renderC(
        emittedC.iteratorOperation.boolIteratorDoneAssignTrueStatement,
        operation.id,
      ),
    );
    line(
      state,
      renderC(
        emittedC.iteratorOperation.resultAssignOseoAsyncIteratorResultContext,
        operationArgument(operation, 0),
        operationArgument(operation, 1),
        operation.iteratorValueWhenDone === true,
        operationArgument(operation, 2),
        operation.iteratorStepKind === "delegate-throw",
        value,
        operation.id,
      ),
    );
    line(
      state,
      renderC(
        emittedC.iteratorOperation.boolFastAssignIteratorDoneStatement,
        operation.id,
        operation.id,
      ),
    );
    line(state, renderC(emittedC.common.voidFastStatement, operation.id));
    return;
  }
  if (operation.kind === "iterator-get") {
    const iterable = operationArgument(operation, 0);
    const nextMethod = operation.iteratorNextMethodResult;
    if (nextMethod == null) {
      throw new Error(`MIR iterator get %${operation.id} has no next method.`);
    }
    line(
      state,
      renderC(
        emittedC.iteratorOperation.resultAssignOseoIteratorGetContext,
        asynchronous,
      ) +
        renderC(
          emittedC.iteratorOperation.rootsAddressRootsStatement,
          iterable,
          nextMethod,
        ),
    );
    if (operation.iteratorDoneState != null) {
      const doneState = operation.iteratorDoneState;
      line(
        state,
        state.generator
          ? renderC(
              emittedC.iteratorOperation.rootsAssignOseoBooleanFalseStatement,
              doneState,
            )
          : renderC(
              emittedC.iteratorOperation.boolIteratorDoneAssignFalseStatement,
              doneState,
            ),
      );
    }
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
    return;
  }
  if (
    operation.kind === "iterator-delegate-next" ||
    operation.kind === "iterator-delegate-return" ||
    operation.kind === "iterator-delegate-throw"
  ) {
    // A delegating step reports the inner iterator's value even when the
    // result is done, because `yield*` reports that value as its own.
    const delegatingNext = operation.kind === "iterator-delegate-next";
    const step = delegatingNext
      ? renderC(emittedC.common.iteratorDelegateNext)
      : operation.kind === "iterator-delegate-return"
        ? renderC(emittedC.common.iteratorDelegateReturn)
        : renderC(emittedC.common.iteratorDelegateThrow);
    const value = operation.iteratorValueResult;
    if (value == null) {
      throw new Error(`MIR iterator delegation %${operation.id} has no value.`);
    }
    state.scalarKinds.set(operation.id, "boolean");
    const done = renderC(emittedC.common.iteratorDone, operation.id);
    const inner = delegatingNext
      ? renderC(
          emittedC.common.rootWithComma,
          operationArgument(operation, 1),
        ) + renderC(emittedC.common.root, operationArgument(operation, 2))
      : renderC(emittedC.common.root, operationArgument(operation, 1));
    line(
      state,
      renderC(emittedC.iteratorOperation.boolAssignTrueStatement, done),
    );
    line(
      state,
      renderC(
        emittedC.iteratorOperation.resultAssignOseoIteratorDelegateContext,
        asynchronous,
        step,
      ) +
        renderC(
          emittedC.common.twoRootsWithComma,
          operationArgument(operation, 0),
          inner,
        ) +
        renderC(
          emittedC.iteratorOperation.addressRootsAddressStatement,
          value,
          done,
        ),
    );
    line(
      state,
      renderC(emittedC.common.boolFastAssignStatement, operation.id, done),
    );
    line(state, renderC(emittedC.common.voidFastStatement, operation.id));
    return;
  }
  if (operation.kind === "iterator-next") {
    const iterator = operationArgument(operation, 0);
    const nextMethod = operationArgument(operation, 1);
    const value = operation.iteratorValueResult;
    if (value == null) {
      throw new Error(`MIR iterator next %${operation.id} has no value.`);
    }
    state.scalarKinds.set(operation.id, "boolean");
    const doneState = operation.iteratorDoneState;
    if (doneState == null) {
      // A step with no tracked done state owns the flag for this operation
      // alone, so it never has to outlive the call that writes it.
      line(
        state,
        renderC(
          emittedC.iteratorOperation.boolIteratorDoneAssignTrueStatement,
          operation.id,
        ),
      );
      line(
        state,
        renderC(
          emittedC.iteratorOperation.resultAssignOseoIteratorNextContext,
          asynchronous,
        ) +
          renderC(
            emittedC.common.rootsRootsAddressRoots,
            iterator,
            nextMethod,
            value,
          ) +
          renderC(
            emittedC.iteratorOperation.addressIteratorDoneStatement,
            operation.id,
          ),
      );
      line(
        state,
        renderC(
          emittedC.iteratorOperation.boolFastAssignIteratorDoneStatement,
          operation.id,
          operation.id,
        ),
      );
      line(state, renderC(emittedC.common.voidFastStatement, operation.id));
      return;
    }
    // `oseo_iterator_next` writes the flag through a pointer, so a body that
    // keeps the state in a root slot steps a local copy and stores it back.
    const step = state.generator
      ? renderC(emittedC.iteratorOperation.iteratorStepDone, operation.id)
      : renderC(emittedC.common.iteratorDone, doneState);
    if (state.generator) {
      line(
        state,
        renderC(
          emittedC.iteratorOperation.boolAssignStatement,
          step,
          iteratorDoneRead(state, doneState),
        ),
      );
    }
    line(state, renderC(emittedC.common.ifOpen, step));
    line(
      state,
      renderC(emittedC.common.resultAssignOseoResultOseoStatusNormalOseo),
    );
    line(
      state,
      renderC(
        emittedC.iteratorOperation.rootsAssignOseoUndefinedStatement,
        value,
      ),
    );
    line(state, renderC(emittedC.common.elseOpen));
    line(
      state,
      renderC(emittedC.iteratorOperation.indentedIteratorNext, asynchronous) +
        renderC(
          emittedC.common.rootsRootsAddressRoots,
          iterator,
          nextMethod,
          value,
        ) +
        renderC(emittedC.common.addressStatement, step),
    );
    line(state, renderC(emittedC.common.closeBlock));
    if (state.generator) {
      line(
        state,
        renderC(
          emittedC.common.rootsAssignOseoBooleanStatement,
          doneState,
          step,
        ),
      );
    }
    line(
      state,
      renderC(emittedC.common.boolFastAssignStatement, operation.id, step),
    );
    line(state, renderC(emittedC.common.voidFastStatement, operation.id));
    return;
  }
  const iterator = operationArgument(operation, 0);
  const slot = operation.completionSlot;
  if (slot == null) {
    throw new Error(`MIR iterator close %${operation.id} has no completion.`);
  }
  state.usesCompletion = true;
  if (operation.iteratorDoneState == null) {
    line(
      state,
      renderC(
        emittedC.iteratorOperation.resultAssignOseoIteratorCloseContext,
        asynchronous,
      ) +
        renderC(
          emittedC.common.rootsCompletionUKindEqualStatement,
          iterator,
          slot,
        ),
    );
  } else {
    const done = iteratorDoneRead(state, operation.iteratorDoneState);
    line(state, renderC(emittedC.common.ifOpen, done));
    line(
      state,
      renderC(emittedC.common.resultAssignOseoResultOseoStatusNormalOseo),
    );
    line(state, renderC(emittedC.common.elseOpen));
    line(
      state,
      renderC(emittedC.iteratorOperation.indentedIteratorClose, asynchronous) +
        renderC(
          emittedC.common.rootsCompletionUKindEqualStatement,
          iterator,
          slot,
        ),
    );
    line(state, renderC(emittedC.common.closeBlock));
  }
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/*
 * The runtime calls of one `using` scope. The completion-reading forms
 * pass whether the cleanup's saved completion is a throw and its value.
 */
function emitDisposalOperation(
  state: EmitState,
  operation: MirOperation,
): void {
  location(state, operation.range);
  state.usesAbrupt = true;
  const flag = (value: boolean): string =>
    renderC(value ? emittedC.common.trueValue : emittedC.common.falseValue);
  const scope = (): number => operationArgument(operation, 0);
  if (operation.kind === "dispose-scope-create") {
    line(
      state,
      renderC(
        emittedC.disposalOperation.resultAssignScopeCreate,
        flag(operation.disposalAsync === true),
      ),
    );
  } else if (operation.kind === "dispose-scope-add") {
    line(
      state,
      renderC(
        emittedC.disposalOperation.resultAssignScopeAdd,
        scope(),
        operationArgument(operation, 1),
        flag(operation.disposalAsync === true),
      ),
    );
  } else if (
    operation.kind === "dispose-scope-dispose" ||
    operation.kind === "dispose-scope-begin"
  ) {
    const slot = operation.completionSlot;
    if (slot == null) {
      throw new Error(`MIR ${operation.kind} %${operation.id} has no slot.`);
    }
    state.usesCompletion = true;
    line(
      state,
      renderC(
        emittedC.disposalOperation.resultAssignScopeCompletion,
        operation.kind === "dispose-scope-dispose" ? "dispose" : "begin",
        scope(),
        slot,
        state.completionSlotStart + slot,
      ),
    );
  } else if (operation.kind === "dispose-scope-continue") {
    line(
      state,
      renderC(
        emittedC.disposalOperation.resultAssignScopeContinue,
        scope(),
        flag(operation.disposalRejected !== true),
        operationArgument(operation, 1),
      ),
    );
  } else {
    const names = {
      "dispose-scope-await-value": "await_value",
      "dispose-scope-awaiting": "awaiting",
      "dispose-scope-result": "result",
    } as const;
    if (
      operation.kind !== "dispose-scope-await-value" &&
      operation.kind !== "dispose-scope-awaiting" &&
      operation.kind !== "dispose-scope-result"
    ) {
      throw new Error(`MIR ${operation.kind} is not a using scope call.`);
    }
    line(
      state,
      renderC(
        emittedC.disposalOperation.resultAssignScopeQuery,
        names[operation.kind],
        scope(),
      ),
    );
  }
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/** Private intrinsics that some blocks call, in order of first use. */
function usedPrivateIntrinsics(
  blocks: readonly MirBlock[],
): readonly PrivateIntrinsic[] {
  const used = new Set<PrivateIntrinsic>();
  for (const { operations } of blocks) {
    for (const { target } of operations) {
      if (target?.kind !== "private-intrinsic") continue;
      const intrinsic = findPrivateIntrinsic(target.name);
      if (intrinsic == null) {
        throw new Error("Invalid private intrinsic call target.");
      }
      used.add(intrinsic);
    }
  }
  return [...used];
}

function emitCall(state: EmitState, operation: MirOperation): void {
  const target = operation.target;
  if (target == null) {
    throw new Error(`MIR call %${operation.id} has no target.`);
  }
  const dynamic = target.kind === "dynamic";
  const constructing = operation.kind === "construct";
  const callArguments = dynamic
    ? { ...operation, arguments: operation.arguments.slice(2) }
    : target.kind === "super"
      ? { ...operation, arguments: operation.arguments.slice(1) }
      : operation;
  location(state, operation.range);
  state.usesAbrupt = true;
  if (target.kind === "private-intrinsic") {
    const intrinsic = findPrivateIntrinsic(target.name);
    if (
      intrinsic == null ||
      operation.arguments.length !== intrinsic.arity ||
      operation.argumentListId != null ||
      operation.tail === true ||
      constructing
    ) {
      throw new Error("Invalid private intrinsic call target.");
    }
    const args = ["context"];
    if (intrinsic.activation != null) {
      args.push(`&${intrinsic.activation.variable}`);
    }
    args.push(...operation.arguments.map((id) => `roots[${id}]`));
    line(state, `result = ${intrinsic.helper}(${args.join(", ")});`);
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
    return;
  }
  const argumentsValue = emitArguments(state, callArguments);
  if (operation.tail === true) {
    emitTailCall(state, operation, argumentsValue);
  } else if (target.kind === "console-log") {
    line(
      state,
      renderC(
        emittedC.call.resultAssignOseoConsoleLogContext,
        argumentsValue.count,
      ) + renderC(emittedC.common.callSuffix, argumentsValue.name),
    );
  } else if (target.kind === "internal-ffi") {
    const name = target.adapter;
    if (!/^oseo_ffi_[a-z0-9_]+_m[0-9]+_b[0-9]+$/u.test(name)) {
      throw new Error("Invalid internal FFI call target.");
    }
    // One entry keeps boundBody() from cutting between the declaration and
    // the call, which would leave the call without a declaration in scope.
    line(
      state,
      `extern OseoResult ${name}(` +
        "OseoContext *, const OseoValue *, size_t);\n" +
        `    result = ${name}(context, ${argumentsValue.name}, ` +
        `${argumentsValue.count});`,
    );
  } else if (target.kind === "builtin-export") {
    line(
      state,
      `result = oseo_builtin_export(context, ${argumentsValue.count}, ` +
        `${argumentsValue.name});`,
    );
  } else if (target.kind === "module-evaluate") {
    line(
      state,
      renderC(
        emittedC.call.resultAssignOseoModuleGraphEvaluateContext,
        argumentsValue.count,
      ) + renderC(emittedC.common.callSuffix, argumentsValue.name),
    );
  } else if (target.kind === "module-import") {
    line(
      state,
      renderC(
        emittedC.call.resultAssignOseoModuleImportContext,
        argumentsValue.count,
      ) + renderC(emittedC.common.callSuffix, argumentsValue.name),
    );
  } else if (target.kind === "promise-intrinsic") {
    if (target.method === "asyncCall") {
      const execution = emittedArgument(callArguments, argumentsValue, 0);
      line(
        state,
        renderC(
          emittedC.call.resultAssignOseoPromiseAsyncCallContext,
          execution,
        ),
      );
    } else if (target.method === "awaitThen") {
      const promise = emittedArgument(callArguments, argumentsValue, 0);
      const onFulfilled = emittedArgument(callArguments, argumentsValue, 1);
      line(
        state,
        renderC(emittedC.call.resultAssignOseoPromiseAwaitThenContext) +
          renderC(emittedC.common.twoValuesCallSuffix, promise, onFulfilled),
      );
    } else if (target.method === "then") {
      const promise = emittedArgument(callArguments, argumentsValue, 0);
      const onFulfilled = emittedArgument(callArguments, argumentsValue, 1);
      const onRejected = emittedArgument(callArguments, argumentsValue, 2);
      line(
        state,
        renderC(emittedC.call.resultAssignOseoPromiseThenContext) +
          renderC(
            emittedC.call.threeValuesCallSuffix,
            promise,
            onFulfilled,
            onRejected,
          ),
      );
    } else {
      const names = {
        all: renderC(emittedC.call.oseoPromiseAll),
        resolve: renderC(emittedC.call.oseoPromiseResolve),
      } as const;
      const value = emittedArgument(callArguments, argumentsValue, 0);
      line(
        state,
        renderC(
          emittedC.call.resultAssignContextStatement,
          names[target.method],
          value,
        ),
      );
    }
  } else if (target.kind === "timer-intrinsic") {
    if (target.method === "setTimeout") {
      line(
        state,
        renderC(
          emittedC.call.resultAssignOseoSetTimeoutContext,
          argumentsValue.count,
        ) + renderC(emittedC.common.callSuffix, argumentsValue.name),
      );
    } else {
      const handle = emittedArgument(callArguments, argumentsValue, 0);
      line(
        state,
        renderC(emittedC.call.resultAssignOseoClearTimeoutContext, handle),
      );
    }
  } else if (target.kind === "dynamic") {
    const callee = operationArgument(operation, 0);
    const receiver = operationArgument(operation, 1);
    line(
      state,
      renderC(emittedC.call.callFunctionWithDynamicReceiverPrefix, callee) +
        renderC(
          emittedC.common.twoRootsWithComma,
          receiver,
          argumentsValue.count,
        ) +
        renderC(emittedC.common.valueWithComma, argumentsValue.name) +
        (constructing
          ? renderC(emittedC.common.rootCallSuffix, callee)
          : renderC(emittedC.common.undefinedFinalArgumentCallSuffix)),
    );
    if (constructing) {
      line(state, renderC(emittedC.common.statusNormalOpen));
      line(
        state,
        renderC(emittedC.call.resultAssignOseoConstructorResult) +
          renderC(emittedC.call.contextResultValueRootsStatement, receiver),
      );
      line(state, renderC(emittedC.common.closeBlock));
    }
  } else if (target.kind === "super") {
    // The super constructor was read before the arguments; SuperCall
    // step 5 checks that it is a constructor only now, after they are
    // evaluated. Each super() call then performs the super
    // constructor's OrdinaryCreateFromConstructor over new.target and
    // invokes it with that receiver, which stays undefined when the
    // super constructor is itself derived and creates its own.
    const parent = operationArgument(operation, 0);
    const newTarget = renderC(emittedC.functionCreate.newTarget);
    line(
      state,
      renderC(
        emittedC.superConstructor
          .resultAssignOseoSuperConstructorCheckContextRoots,
        parent,
      ),
    );
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(
      state,
      renderC(
        emittedC.superConstructor
          .resultAssignOseoSuperConstructorReceiverContextRoots,
        parent,
        newTarget,
      ),
    );
    line(
      state,
      renderC(
        emittedC.common.rootsAssignResultValueIfStatusNormal,
        operation.id,
      ),
    );
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(
      state,
      renderC(
        emittedC.call.callFunctionWithRootReceiverPrefix,
        parent,
        operation.id,
      ) +
        renderC(
          emittedC.call.newTargetStatement,
          argumentsValue.count,
          argumentsValue.name,
        ),
    );
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(
      state,
      renderC(
        emittedC.call.resultAssignOseoConstructorResultContextValueRoot,
        operation.id,
      ),
    );
    line(state, renderC(emittedC.common.closeBlock));
    line(state, renderC(emittedC.common.closeBlock));
    line(state, renderC(emittedC.common.closeBlock));
  } else {
    const targetRootCount = state.functionFrameCosts.get(target.functionId);
    if (targetRootCount == null) {
      throw new Error(
        `MIR call %${operation.id} targets unknown function ` +
          `'${target.functionId}'.`,
      );
    }
    let functionName = renderC(emittedC.call.oseoFunction, target.functionId);
    if (target.functionId === state.functionId) {
      functionName = renderC(
        emittedC.call.recursiveTarget,
        state.nextRecursiveTarget,
      );
      state.nextRecursiveTarget += 1;
      line(
        state,
        renderC(emittedC.call.oseoFunctionEntryVolatileAssign, functionName) +
          renderC(emittedC.call.oseoFunctionStatement, target.functionId),
      );
    }
    line(
      state,
      renderC(emittedC.call.resultAssignOseoCallEnterContextStatement),
    );
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(
      state,
      renderC(
        emittedC.call.resultAssignOseoFrameEnterContextU,
        targetRootCount,
      ),
    );
    line(state, renderC(emittedC.call.ifResultStatusEqualOseoStatusNormalOpen));
    line(
      state,
      renderC(emittedC.call.resultAssign, functionName) +
        renderC(emittedC.call.contextOseoUndefinedOseoUndefined) +
        renderC(
          emittedC.common.twoValuesWithComma,
          argumentsValue.count,
          argumentsValue.name,
        ) +
        renderC(emittedC.common.undefinedFinalArgumentCallSuffix),
    );
    line(
      state,
      renderC(emittedC.call.oseoFrameLeaveContextUStatement, targetRootCount),
    );
    line(state, renderC(emittedC.common.indentedCloseBlock));
    line(state, renderC(emittedC.call.oseoCallLeaveContextStatement));
    // A direct call bypasses `oseo_call_function`, so it completes any
    // tail call chain the callee's body ended in here.
    line(state, renderC(emittedC.call.callCompleteStatement));
    line(state, renderC(emittedC.common.closeBlock));
  }
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Emits a call MIR marks as being in tail position. The runtime records
 * it and returns OSEO_STATUS_TAIL_CALL, so the following status check
 * leaves through the body's ordinary abrupt exit, which releases the
 * frame's roots and returns that result to the trampoline. A tail call
 * never has a handler in its own body, so that exit is the body's
 * return. A derived class constructor passes its `this` binding cell
 * along for the result rules the frame can no longer apply.
 */
function emitTailCall(
  state: EmitState,
  operation: MirOperation,
  argumentsValue: { readonly count: number | string; readonly name: string },
): void {
  const target = operation.target;
  const thisBindingId = operation.tailThisBindingId;
  if (thisBindingId != null) {
    line(
      state,
      renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
        renderC(
          emittedC.common.rootsUStatement,
          state.environmentSlot,
          thisBindingId,
        ),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  }
  const derived = thisBindingId != null;
  if (target?.kind === "dynamic") {
    const callee = operationArgument(operation, 0);
    const receiver = operationArgument(operation, 1);
    const prefix = derived
      ? emittedC.call.tailCallDerivedPrefix
      : emittedC.call.tailCallPrefix;
    line(
      state,
      renderC(prefix, callee) +
        renderC(
          emittedC.common.twoRootsWithComma,
          receiver,
          argumentsValue.count,
        ) +
        (derived
          ? renderC(emittedC.common.valueWithComma, argumentsValue.name) +
            renderC(emittedC.derivedReturn.resultValueStatement)
          : renderC(emittedC.common.callSuffix, argumentsValue.name)),
    );
    return;
  }
  let host: string;
  if (target?.kind === "console-log") {
    host = renderC(emittedC.call.tailHostConsoleLog);
  } else if (target?.kind === "timer-intrinsic") {
    host = renderC(
      target.method === "setTimeout"
        ? emittedC.call.tailHostSetTimeout
        : emittedC.call.tailHostClearTimeout,
    );
  } else {
    throw new Error(
      `MIR tail call %${operation.id} has a target with no tail call ABI.`,
    );
  }
  const prefix = derived
    ? emittedC.call.tailHostCallDerivedPrefix
    : emittedC.call.tailHostCallPrefix;
  line(
    state,
    renderC(prefix, host, argumentsValue.count) +
      (derived
        ? renderC(emittedC.common.valueWithComma, argumentsValue.name) +
          renderC(emittedC.derivedReturn.resultValueStatement)
        : renderC(emittedC.common.callSuffix, argumentsValue.name)),
  );
}

function emitObjectOperation(state: EmitState, operation: MirOperation): void {
  if (
    state.fragmentUnit == null &&
    (operation.kind === "property-key" ||
      (operation.kind === "property-get" && operation.superReference !== true))
  ) {
    state.usesAbrupt = true;
    const name = generatedOperation(
      state,
      operation,
      operationArgument(operation, 0),
      operation.kind === "property-get" ? operationArgument(operation, 1) : 0,
    );
    const helper = operation.kind === "property-key" ? "key" : "get";
    line(
      state,
      `oseo_generated_property_${helper}_at(context, roots, ` +
        `&${name}, &result);`,
    );
    return;
  }
  location(state, operation.range);
  state.usesAbrupt = true;
  if (operation.kind === "array-create") {
    if (operation.arrayLength == null) {
      throw new Error(`MIR array-create %${operation.id} has no length.`);
    }
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoArrayCreateContextU,
        operation.arrayLength,
      ),
    );
  } else if (operation.kind === "array-append") {
    const array = operationArgument(operation, 0);
    const value = operationArgument(operation, 1);
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoArrayAppendContextRoots,
        array,
      ) + renderC(emittedC.common.rootCallSuffix, value),
    );
  } else if (operation.kind === "array-append-hole") {
    const array = operationArgument(operation, 0);
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoArrayAppendHoleContext,
        array,
      ),
    );
  } else if (operation.kind === "object-create") {
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoObjectLiteralCreateContext,
      ),
    );
  } else if (
    operation.kind === "to-object" ||
    operation.kind === "object-coercible" ||
    operation.kind === "delete-object-coercible"
  ) {
    const input = operationArgument(operation, 0);
    line(
      state,
      renderC(
        operation.kind === "to-object"
          ? emittedC.objectOperation.resultAssignOseoToObject
          : operation.kind === "delete-object-coercible"
            ? emittedC.objectOperation
                .resultAssignOseoRequireDeleteObjectCoercible
            : emittedC.objectOperation.resultAssignOseoRequireObjectCoercible,
        input,
      ),
    );
  } else if (operation.kind === "object-rest") {
    line(state, "{");
    const object = operationArgument(operation, 0);
    const excluded = operation.arguments.slice(1);
    const excludedName = renderC(
      emittedC.objectOperation.objectRestExcluded,
      operation.id,
    );
    if (excluded.length > 0) {
      line(
        state,
        renderC(
          emittedC.objectOperation.oseoValueUAssignOpen,
          excludedName,
          excluded.length,
        ) +
          excluded
            .map((id) => renderC(emittedC.common.root, id))
            .join(renderC(emittedC.common.commaSpace)) +
          renderC(emittedC.objectOperation.initializerSuffix),
      );
    }
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoObjectRestContextRoots,
        object,
      ) +
        renderC(emittedC.common.unsignedWithComma, excluded.length) +
        (excluded.length === 0
          ? renderC(emittedC.objectOperation.nullStatement)
          : renderC(emittedC.common.callSuffix, excludedName)),
    );
    line(state, "}");
  } else if (operation.kind === "object-spread") {
    const object = operationArgument(operation, 0);
    const source = operationArgument(operation, 1);
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoObjectSpreadContextRoots,
        object,
      ) + renderC(emittedC.common.rootCallSuffix, source),
    );
  } else if (operation.kind === "object-set-prototype") {
    const object = operationArgument(operation, 0);
    const prototypeValue = operationArgument(operation, 1);
    line(
      state,
      renderC(
        emittedC.objectOperation
          .resultAssignOseoObjectLiteralSetPrototypeContextRoots,
        object,
      ) + renderC(emittedC.common.rootCallSuffix, prototypeValue),
    );
  } else if (operation.kind === "property-key") {
    const input = operationArgument(operation, 0);
    line(
      state,
      `oseo_generated_property_key(context, roots[${input}], ` +
        `&result, &roots[${operation.id}]);`,
    );
    return;
  } else if (operation.kind === "property-define-data") {
    const object = operationArgument(operation, 0);
    const key = operationArgument(operation, 1);
    const value = operationArgument(operation, 2);
    line(
      state,
      renderC(
        emittedC.common.resultAssignOseoObjectDefineContextRoots,
        object,
      ) +
        renderC(emittedC.common.rootsRoots, key, value) +
        renderC(
          emittedC.objectOperation.oseoPropertyAttributesTrueTrueTrueFalse,
        ),
    );
  } else if (operation.kind === "property-define-method") {
    const object = operationArgument(operation, 0);
    const key = operationArgument(operation, 1);
    const value = operationArgument(operation, 2);
    // A class prototype method is writable and configurable but not
    // enumerable, unlike an object literal's method definition.
    line(
      state,
      renderC(
        emittedC.common.resultAssignOseoObjectDefineContextRoots,
        object,
      ) +
        renderC(emittedC.common.rootsRoots, key, value) +
        renderC(
          emittedC.objectOperation.oseoPropertyAttributesTrueFalseTrueFalse,
        ),
    );
  } else if (operation.kind === "property-define-accessor") {
    const object = operationArgument(operation, 0);
    const key = operationArgument(operation, 1);
    const value = operationArgument(operation, 2);
    const isSetter = operation.accessorKind === "set";
    // A class body's accessor is non-enumerable, unlike an object
    // literal's accessor clause; both stay configurable.
    const enumerable = operation.enumerable !== false;
    line(
      state,
      renderC(
        emittedC.objectOperation.resultAssignOseoObjectDefineAccessor,
        object,
      ) +
        renderC(emittedC.common.rootWithComma, key) +
        renderC(
          emittedC.common.valueWithComma,
          isSetter
            ? renderC(emittedC.common.undefinedValue)
            : renderC(emittedC.common.root, value),
        ) +
        renderC(
          emittedC.common.valueWithComma,
          isSetter
            ? renderC(emittedC.common.root, value)
            : renderC(emittedC.common.undefinedValue),
        ) +
        renderC(
          emittedC.common.twoValuesWithComma,
          isSetter
            ? renderC(emittedC.common.falseValue)
            : renderC(emittedC.common.trueValue),
          isSetter
            ? renderC(emittedC.common.trueValue)
            : renderC(emittedC.common.falseValue),
        ) +
        renderC(
          emittedC.objectOperation.oseoPropertyAttributesTrueFalseTrue,
          enumerable,
        ),
    );
  } else {
    const object = operationArgument(operation, 0);
    const key = operationArgument(operation, 1);
    // A class body's computed keys are strict even inside a non-strict
    // function, so the operation may raise the function's strictness.
    const strict = state.strict || operation.strict === true;
    // A `super` reference looks the key up through `object` while a
    // getter, setter, or receiver-side assignment observes the separate
    // receiver the operation carries as its last argument.
    const superReference = operation.superReference === true;
    if (operation.kind === "property-get") {
      if (superReference) {
        const receiver = operationArgument(operation, 2);
        line(
          state,
          renderC(
            emittedC.objectOperation.resultAssignOseoSuperGetContextRoots,
            object,
          ) + renderC(emittedC.common.rootsRootsStatement, key, receiver),
        );
      } else {
        line(
          state,
          `oseo_generated_property_get(context, ` +
            `roots[${object}], roots[${key}], ` +
            `&result, &roots[${operation.id}]);`,
        );
        return;
      }
    } else if (operation.kind === "property-delete") {
      line(
        state,
        renderC(
          emittedC.objectOperation.resultAssignOseoObjectDeleteContextRoots,
          object,
        ) +
          renderC(
            emittedC.common.rootsStatement,
            key,
            strict
              ? renderC(emittedC.common.trueValue)
              : renderC(emittedC.common.falseValue),
          ),
      );
    } else {
      const value = operationArgument(operation, 2);
      if (superReference) {
        const receiver = operationArgument(operation, 3);
        line(
          state,
          renderC(
            emittedC.objectOperation.resultAssignOseoSuperSetContextRoots,
            object,
          ) +
            renderC(
              emittedC.objectOperation.rootsRootsRoots,
              key,
              value,
              receiver,
            ) +
            renderC(
              emittedC.common.callSuffix,
              strict
                ? renderC(emittedC.common.trueValue)
                : renderC(emittedC.common.falseValue),
            ),
        );
      } else {
        line(
          state,
          renderC(
            emittedC.objectOperation.resultAssignOseoObjectSetContextRoots,
            object,
          ) +
            renderC(emittedC.common.rootsRoots, key, value) +
            renderC(
              emittedC.common.callSuffix,
              strict
                ? renderC(emittedC.common.trueValue)
                : renderC(emittedC.common.falseValue),
            ),
        );
      }
    }
  }
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitArgumentListOperation(
  state: EmitState,
  operation: MirOperation,
): void {
  location(state, operation.range);
  state.usesAbrupt = true;
  if (operation.kind === "argument-list-create") {
    line(
      state,
      renderC(
        emittedC.argumentListOperation
          .resultAssignOseoArgumentListCreateContext,
      ),
    );
  } else {
    const list = operationArgument(operation, 0);
    const value = operationArgument(operation, 1);
    line(
      state,
      renderC(
        emittedC.argumentListOperation
          .resultAssignOseoArgumentListAppendContext,
        list,
      ) + renderC(emittedC.common.rootCallSuffix, value),
    );
  }
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function propertyCacheName(operation: MirOperation): string {
  if (operation.cacheId == null) {
    throw new Error(`MIR ${operation.kind} %${operation.id} has no cache.`);
  }
  return renderC(emittedC.propertyCacheName.propertyCache, operation.cacheId);
}

function emitObjectTest(state: EmitState, operation: MirOperation): void {
  const object = operationArgument(operation, 0);
  state.scalarKinds.set(operation.id, "boolean");
  line(
    state,
    renderC(
      emittedC.guardObject.boolFastAssignOseoValueIsObjectRoots,
      operation.id,
      object,
    ),
  );
}

function emitPropertyCacheGuard(
  state: EmitState,
  operation: MirOperation,
): void {
  const object = operationArgument(operation, 0);
  const cache = propertyCacheName(operation);
  state.scalarKinds.set(operation.id, "boolean");
  line(
    state,
    renderC(
      emittedC.propertyCacheGuard.staticOseoPropertyCacheAssignUUStatement,
      cache,
    ),
  );
  line(
    state,
    renderC(
      emittedC.propertyCacheGuard.boolFastAssignOseoPropertyCacheMatches,
      operation.id,
    ) +
      renderC(emittedC.propertyCacheGuard.rootsAddressStatement, object, cache),
  );
}

function emitLoadFixedSlot(state: EmitState, operation: MirOperation): void {
  const object = operationArgument(operation, 0);
  const cache = propertyCacheName(operation);
  line(
    state,
    renderC(emittedC.common.rootsAssign, operation.id) +
      renderC(
        emittedC.loadFixedSlot.oseoPropertyCacheLoadRootsAddressStatement,
        object,
        cache,
      ),
  );
}

function emitUpdatePropertyCache(
  state: EmitState,
  operation: MirOperation,
): void {
  const object = operationArgument(operation, 0);
  const key = operationArgument(operation, 1);
  const cache = propertyCacheName(operation);
  line(
    state,
    renderC(
      emittedC.updatePropertyCache.oseoPropertyCacheUpdateRootsRoots,
      object,
      key,
    ) + renderC(emittedC.common.addressStatement, cache),
  );
}

/*
 * An agent program's function source with holes: the runtime joins the
 * literal runs with the text the started agent's source held at each hole.
 */
function emitAgentFunctionSource(
  state: EmitState,
  id: number,
  split: NonNullable<MirOperation["functionSourceHoles"]>,
): void {
  const entries: string[] = [];
  for (const [index, run] of split.runs.entries()) {
    const units = utf16Units(run);
    line(
      state,
      renderC(
        emittedC.agent.sourceRunUnits,
        id,
        index,
        units.length === 0
          ? "0"
          : units.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    entries.push(
      renderC(emittedC.agent.sourceRunEntry, id, index, units.length),
    );
  }
  line(
    state,
    renderC(
      emittedC.agent.sourceRuns,
      id,
      entries.join(renderC(emittedC.common.commaSpace)),
    ),
  );
  line(
    state,
    renderC(
      emittedC.agent.sourceHoles,
      id,
      split.holes
        .map((hole) => renderC(emittedC.agent.holeIndex, hole))
        .join(renderC(emittedC.common.commaSpace)),
    ),
  );
  line(state, renderC(emittedC.common.statusNormalOpen));
  line(state, renderC(emittedC.agent.setSource, id, id, split.runs.length, id));
  line(state, renderC(emittedC.common.rootAssignResultValue, id));
  line(state, renderC(emittedC.common.closeBlock));
}

function emitFunctionCreate(state: EmitState, operation: MirOperation): void {
  if (operation.functionId == null) {
    throw new Error(`MIR function-create %${operation.id} has no code id.`);
  }
  if (operation.functionName == null || operation.functionLength == null) {
    throw new Error(
      `MIR function-create %${operation.id} has no function metadata.`,
    );
  }
  if (operation.functionKind == null) {
    throw new Error(
      `MIR function-create %${operation.id} has no callable kind.`,
    );
  }
  const functionKinds = {
    arrow: renderC(emittedC.functionCreate.oseoFunctionArrow),
    async: renderC(emittedC.functionCreate.oseoFunctionAsync),
    "async-arrow": renderC(emittedC.functionCreate.oseoFunctionAsyncArrow),
    "async-generator": renderC(
      emittedC.functionCreate.oseoFunctionAsyncGenerator,
    ),
    class: renderC(emittedC.functionCreate.oseoFunctionClass),
    generator: renderC(emittedC.functionCreate.oseoFunctionGenerator),
    method: renderC(emittedC.functionCreate.oseoFunctionMethod),
    ordinary: renderC(emittedC.functionCreate.oseoFunctionOrdinary),
  } as const;
  const units = utf16Units(operation.functionName);
  let nameInput = renderC(emittedC.common.nullPointer);
  if (units.length > 0) {
    const name = renderC(
      emittedC.functionCreate.functionNameUnits,
      operation.id,
    );
    line(
      state,
      renderC(
        emittedC.common.staticConstUint16TAssignStatement,
        name,
        units.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    nameInput = name;
  }
  const inferredName =
    operation.arguments[0] == null
      ? renderC(emittedC.common.undefinedValue)
      : renderC(emittedC.common.root, operation.arguments[0]);
  const namePrefixes = {
    get: renderC(emittedC.functionCreate.oseoFunctionNamePrefixGet),
    set: renderC(emittedC.functionCreate.oseoFunctionNamePrefixSet),
  } as const;
  const namePrefix =
    operation.accessorKind == null
      ? renderC(emittedC.functionCreate.oseoFunctionNamePrefixNone)
      : namePrefixes[operation.accessorKind];
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      state.nonStrictFunctionIds.has(operation.functionId)
        ? emittedC.functionCreate
            .resultAssignOseoFunctionCreateNonStrictContextU
        : emittedC.functionCreate.resultAssignOseoFunctionCreateContextU,
      operation.functionId,
    ) +
      renderC(
        emittedC.functionCreate.rootsU,
        state.environmentSlot,
        nameInput,
        units.length,
      ) +
      renderC(emittedC.common.unsignedWithComma, operation.functionLength) +
      renderC(
        emittedC.functionCreate.receiver,
        functionKinds[operation.functionKind],
        inferredName,
      ) +
      renderC(emittedC.common.callSuffix, namePrefix),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  if (operation.functionSourceHoles != null) {
    emitAgentFunctionSource(state, operation.id, operation.functionSourceHoles);
  } else if (operation.functionSource != null) {
    const sourceUnits = utf16Units(operation.functionSource);
    const sourceName = renderC(
      emittedC.functionCreate.functionSourceUnits,
      operation.id,
    );
    line(
      state,
      renderC(
        emittedC.common.staticConstUint16TAssignStatement,
        sourceName,
        sourceUnits.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    line(state, renderC(emittedC.common.statusNormalOpen));
    line(
      state,
      renderC(
        emittedC.functionCreate.resultAssignOseoFunctionSetSource,
        operation.id,
        sourceName,
        sourceUnits.length,
      ),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
    line(state, renderC(emittedC.common.closeBlock));
  }
  if (
    operation.functionKind === "arrow" ||
    operation.functionKind === "async-arrow"
  ) {
    const newTarget = state.generator
      ? renderC(emittedC.common.undefinedValue)
      : renderC(emittedC.functionCreate.newTarget);
    line(
      state,
      renderC(
        emittedC.functionCreate.bindArrowContext,
        operation.id,
        newTarget,
      ),
    );
  }
}

function emitErrorIntrinsic(state: EmitState, operation: MirOperation): void {
  const errorKinds = {
    AggregateError: renderC(emittedC.errorIntrinsic.oseoErrorAggregate),
    Error: renderC(emittedC.errorIntrinsic.oseoErrorError),
    EvalError: renderC(emittedC.errorIntrinsic.oseoErrorEval),
    RangeError: renderC(emittedC.errorIntrinsic.oseoErrorRange),
    ReferenceError: renderC(emittedC.errorIntrinsic.oseoErrorReference),
    SyntaxError: renderC(emittedC.errorIntrinsic.oseoErrorSyntax),
    TypeError: renderC(emittedC.errorIntrinsic.oseoErrorType),
    URIError: renderC(emittedC.errorIntrinsic.oseoErrorUri),
  } as const;
  if (operation.errorName == null) {
    throw new Error(`MIR error-intrinsic %${operation.id} has no name.`);
  }
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.errorIntrinsic.resultAssignOseoErrorIntrinsicContext) +
      renderC(emittedC.common.callSuffix, errorKinds[operation.errorName]),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitConstructReceiver(
  state: EmitState,
  operation: MirOperation,
): void {
  const callee = operationArgument(operation, 0);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.common.resultAssignOseoFunctionPrototypeContext, callee),
  );
  line(state, renderC(emittedC.common.statusNormalOpen));
  line(
    state,
    renderC(
      emittedC.constructReceiver.resultAssignOseoConstructorReceiverContext,
    ),
  );
  line(state, renderC(emittedC.common.closeBlock));
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Links a derived class to its heritage: the constructor inherits from
 * the parent constructor and the class prototype object from the
 * parent's `prototype`, so both static and instance lookups walk into
 * the parent.
 */
function emitClassHeritage(state: EmitState, operation: MirOperation): void {
  const constructorValue = operationArgument(operation, 0);
  const heritage = operationArgument(operation, 1);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.classHeritage.resultAssignOseoClassHeritageContextRoots,
      constructorValue,
    ) + renderC(emittedC.common.rootCallSuffix, heritage),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Records one instance field on the constructor: the key evaluated by
 * the class body and the closure that produces the value, or
 * `undefined` for a field declared without an initializer.
 */
function emitClassFieldDefine(state: EmitState, operation: MirOperation): void {
  const constructorValue = operationArgument(operation, 0);
  const key = operationArgument(operation, 1);
  const initializer = operationArgument(operation, 2);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.classFieldDefine.resultAssignOseoClassFieldDefineContext) +
      renderC(
        emittedC.common.rootsRootsRootsStatement,
        constructorValue,
        key,
        initializer,
      ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Runs one `static` field initializer against the constructor and
 * defines the result on it. The public form creates an own writable,
 * enumerable, configurable data property, and the private form adds a
 * private element the constructor carries.
 */
function emitClassStaticFieldDefine(
  state: EmitState,
  operation: MirOperation,
  privateElement: boolean,
): void {
  const constructorValue = operationArgument(operation, 0);
  const key = operationArgument(operation, 1);
  const initializer = operationArgument(operation, 2);
  const entryPoint = privateElement
    ? renderC(emittedC.classStaticFieldDefine.oseoClassStaticPrivateFieldDefine)
    : renderC(emittedC.classStaticFieldDefine.oseoClassStaticFieldDefine);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.common.resultAssignContext, entryPoint) +
      renderC(
        emittedC.common.rootsRootsRootsStatement,
        constructorValue,
        key,
        initializer,
      ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Creates one private name: the identity a class evaluation gives one
 * declared `#name`, and initializes its fresh lexical cell in one runtime
 * call. The runtime owns intermediate roots and C temporaries, so they do
 * not accumulate in the enclosing script's frame across private names.
 */
function emitPrivateNameCreate(
  state: EmitState,
  operation: MirOperation,
): void {
  if (operation.bindingId == null) {
    throw new Error(`MIR private name %${operation.id} has no binding.`);
  }
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    "result = oseo_private_name_bind(context, " +
      `roots[${state.environmentSlot}], ${operation.bindingId}u);`,
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Records one private field on the constructor: the private name the
 * class evaluation created and the closure that produces the value, or
 * `undefined` for a field declared without an initializer.
 */
function emitClassPrivateFieldDefine(
  state: EmitState,
  operation: MirOperation,
): void {
  const constructorValue = operationArgument(operation, 0);
  const privateName = operationArgument(operation, 1);
  const initializer = operationArgument(operation, 2);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.classPrivateFieldDefine.resultAssignOseoClassPrivateFieldDefine,
    ) +
      renderC(emittedC.common.rootsRoots, constructorValue, privateName) +
      renderC(emittedC.common.rootCallSuffix, initializer),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Records one instance private method or accessor half, or installs one
 * static half directly on the constructor. A getter and a setter under
 * one private name merge into the single accessor element that name
 * reaches.
 */
function emitClassPrivateMethodDefine(
  state: EmitState,
  operation: MirOperation,
): void {
  const constructorValue = operationArgument(operation, 0);
  const privateName = operationArgument(operation, 1);
  const value = operationArgument(operation, 2);
  const kind =
    operation.accessorKind === "get"
      ? renderC(emittedC.common.privateGetterKind)
      : operation.accessorKind === "set"
        ? renderC(emittedC.common.privateSetterKind)
        : renderC(emittedC.common.privateMethodKind);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      operation.kind === "class-static-private-method-define"
        ? emittedC.classPrivateMethodDefine
            .resultAssignOseoClassStaticPrivateMethodDefine
        : emittedC.classPrivateMethodDefine
            .resultAssignOseoClassPrivateMethodDefine,
    ) +
      renderC(emittedC.common.rootsRoots, constructorValue, privateName) +
      renderC(emittedC.common.rootsStatement, value, kind),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/** PrivateGet: the element the object carries under one private name. */
function emitPrivateGet(state: EmitState, operation: MirOperation): void {
  const object = operationArgument(operation, 0);
  const privateName = operationArgument(operation, 1);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.privateGet.resultAssignOseoPrivateGetContextRoots,
      object,
    ) + renderC(emittedC.common.rootCallSuffix, privateName),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/** PrivateBrandCheck: whether one object carries one private name. */
function emitPrivateIn(state: EmitState, operation: MirOperation): void {
  const object = operationArgument(operation, 0);
  const privateName = operationArgument(operation, 1);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.privateIn.resultAssignOseoPrivateInContextRoots, object) +
      renderC(emittedC.common.rootCallSuffix, privateName),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/** PrivateSet: replaces the value one private field element holds. */
function emitPrivateSet(state: EmitState, operation: MirOperation): void {
  const object = operationArgument(operation, 0);
  const privateName = operationArgument(operation, 1);
  const value = operationArgument(operation, 2);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.privateSet.resultAssignOseoPrivateSetContextRoots,
      object,
    ) + renderC(emittedC.common.rootsRootsStatement, privateName, value),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Runs the running constructor's instance element records against one
 * instance: it installs the private methods and accessors, then runs
 * the field initializers. The constructor is the callee, so a base
 * constructor reaches its own class's records and a derived one reaches
 * only the records its own class declared.
 */
function emitInstanceElementsInit(
  state: EmitState,
  operation: MirOperation,
): void {
  const instance = operationArgument(operation, 0);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.instanceElementsInit.resultAssignOseoInitializeInstanceElements,
    ) + renderC(emittedC.common.rootCallSuffix, instance),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Records the object a class element's `super.x` references look
 * through. The binding is the only way the element's function object
 * reaches its class again, because a method value can be called through
 * any receiver.
 */
function emitHomeObjectBind(state: EmitState, operation: MirOperation): void {
  const functionValue = operationArgument(operation, 0);
  const home = operationArgument(operation, 1);
  location(state, operation.range);
  line(
    state,
    renderC(
      emittedC.homeObjectBind.oseoBindHomeObjectRootsRootsStatement,
      functionValue,
      home,
    ),
  );
}

/**
 * Reads the [[Prototype]] of the running function's home object, which
 * is where a `super` property reference starts its lookup. It reads
 * runtime state that a class definition already established, so it runs
 * no user code and reports no abrupt completion; a home object whose
 * chain ends leaves the nullish value for the reference itself to
 * reject.
 */
function emitSuperBase(state: EmitState, operation: MirOperation): void {
  location(state, operation.range);
  line(
    state,
    renderC(
      emittedC.superBase.rootsAssignOseoSuperBaseCalleeStatement,
      operation.id,
    ),
  );
}

/**
 * Rejects an evaluated `super` property reference used as a `delete`
 * operand. The receiver and the key have already been evaluated, so the
 * only remaining step is the ReferenceError the delete evaluation
 * raises for a super reference.
 */
function emitSuperPropertyDelete(
  state: EmitState,
  operation: MirOperation,
): void {
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.superPropertyDelete.resultAssignOseoSuperPropertyDeleteContext,
    ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Reads the running constructor's own [[Prototype]], which is the
 * constructor `super()` invokes.
 */
function emitSuperConstructor(state: EmitState, operation: MirOperation): void {
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.superConstructor.resultAssignOseoSuperConstructorContext),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/** Binds what `super()` produced to the derived constructor's `this`. */
function emitThisBind(state: EmitState, operation: MirOperation): void {
  const bindingId = operation.bindingId;
  if (bindingId == null) {
    throw new Error(`MIR this-bind %${operation.id} has no binding identity.`);
  }
  const value = operationArgument(operation, 0);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
      renderC(
        emittedC.common.rootsUStatement,
        state.environmentSlot,
        bindingId,
      ),
  );
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  line(
    state,
    renderC(
      emittedC.thisBind.resultAssignOseoBindThisContextResultValue,
      value,
    ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

/**
 * Resolves a derived constructor's completion value: an object stands as
 * written, `undefined` becomes the bound `this`, and any other value is
 * a `TypeError`.
 */
function emitDerivedReturn(state: EmitState, operation: MirOperation): void {
  const bindingId = operation.bindingId;
  if (bindingId == null) {
    throw new Error(
      `MIR derived-return %${operation.id} has no binding identity.`,
    );
  }
  const value = operationArgument(operation, 0);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
      renderC(
        emittedC.common.rootsUStatement,
        state.environmentSlot,
        bindingId,
      ),
  );
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  line(
    state,
    renderC(
      emittedC.derivedReturn.resultAssignOseoDerivedConstructorResult,
      value,
    ) + renderC(emittedC.derivedReturn.resultValueStatement),
  );
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitClassPrototype(state: EmitState, operation: MirOperation): void {
  const constructorValue = operationArgument(operation, 0);
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(
      emittedC.common.resultAssignOseoFunctionPrototypeContext,
      constructorValue,
    ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitModuleNamespace(state: EmitState, operation: MirOperation): void {
  const names = operation.namespaceNames;
  const namespaceBindingIds = operation.namespaceBindingIds;
  if (
    names == null ||
    namespaceBindingIds == null ||
    names.length !== namespaceBindingIds.length
  ) {
    throw new Error(`MIR namespace %${operation.id} has invalid entries.`);
  }
  if (names.length === 0) {
    location(state, operation.range);
    state.usesAbrupt = true;
    line(
      state,
      renderC(emittedC.common.resultAssignOseoModuleNamespaceCreate) +
        renderC(
          emittedC.moduleNamespace.rootsUNullNullNullStatement,
          state.environmentSlot,
        ),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
    return;
  }
  const pointers: string[] = [];
  const lengths: number[] = [];
  for (const [index, name] of names.entries()) {
    const units = utf16Units(name);
    lengths.push(units.length);
    if (units.length === 0) {
      pointers.push(renderC(emittedC.common.nullPointer));
      continue;
    }
    const constantName = renderC(
      emittedC.moduleNamespace.namespaceUnits,
      operation.id,
      index,
    );
    line(
      state,
      renderC(
        emittedC.common.staticConstUint16TAssignStatement,
        constantName,
        units.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    pointers.push(constantName);
  }
  const prefix = renderC(emittedC.moduleNamespace.namespace, operation.id);
  line(
    state,
    renderC(
      emittedC.moduleNamespace.staticConstUint16TPointerConstNamesAssign,
      prefix,
    ) +
      renderC(
        emittedC.common.bracedInitializer,
        pointers.join(renderC(emittedC.common.commaSpace)),
      ),
  );
  line(
    state,
    renderC(
      emittedC.moduleNamespace.staticConstSizeTLengthsAssignStatement,
      prefix,
      lengths.join(renderC(emittedC.common.commaSpace)),
    ),
  );
  line(
    state,
    renderC(emittedC.moduleNamespace.staticConstSizeTBindingsAssign, prefix) +
      renderC(
        emittedC.common.bracedInitializer,
        namespaceBindingIds.join(renderC(emittedC.common.commaSpace)),
      ),
  );
  location(state, operation.range);
  state.usesAbrupt = true;
  line(
    state,
    renderC(emittedC.common.resultAssignOseoModuleNamespaceCreate) +
      renderC(emittedC.common.rootsU, state.environmentSlot, names.length) +
      renderC(
        emittedC.moduleNamespace.namesLengthsBindingsStatement,
        prefix,
        prefix,
        prefix,
      ),
  );
  line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
}

function emitOperation(state: EmitState, operation: MirOperation): void {
  if (operation.kind === "constant") {
    if (operation.constant == null) {
      throw new Error(`MIR constant %${operation.id} has no value.`);
    }
    emitConstant(state, operation, operation.constant);
  } else if (operation.kind === "read") {
    emitRead(state, operation);
  } else if (operation.kind === "write") {
    emitWrite(state, operation);
  } else if (operation.kind === "initialize") {
    emitInitialize(state, operation);
  } else if (operation.kind === "binding-reset") {
    emitBindingReset(state, operation);
  } else if (operation.kind === "function-create") {
    emitFunctionCreate(state, operation);
  } else if (operation.kind === "construct-receiver") {
    emitConstructReceiver(state, operation);
  } else if (operation.kind === "class-prototype") {
    emitClassPrototype(state, operation);
  } else if (operation.kind === "class-heritage") {
    emitClassHeritage(state, operation);
  } else if (operation.kind === "class-field-define") {
    emitClassFieldDefine(state, operation);
  } else if (operation.kind === "private-name-create") {
    emitPrivateNameCreate(state, operation);
  } else if (operation.kind === "class-private-field-define") {
    emitClassPrivateFieldDefine(state, operation);
  } else if (operation.kind === "class-private-method-define") {
    emitClassPrivateMethodDefine(state, operation);
  } else if (operation.kind === "class-static-private-method-define") {
    emitClassPrivateMethodDefine(state, operation);
  } else if (operation.kind === "class-static-field-define") {
    emitClassStaticFieldDefine(state, operation, false);
  } else if (operation.kind === "class-static-private-field-define") {
    emitClassStaticFieldDefine(state, operation, true);
  } else if (operation.kind === "private-get") {
    emitPrivateGet(state, operation);
  } else if (operation.kind === "private-in") {
    emitPrivateIn(state, operation);
  } else if (operation.kind === "private-set") {
    emitPrivateSet(state, operation);
  } else if (operation.kind === "instance-elements-init") {
    emitInstanceElementsInit(state, operation);
  } else if (operation.kind === "home-object-bind") {
    emitHomeObjectBind(state, operation);
  } else if (operation.kind === "super-base") {
    emitSuperBase(state, operation);
  } else if (operation.kind === "super-property-delete") {
    emitSuperPropertyDelete(state, operation);
  } else if (operation.kind === "super-constructor") {
    emitSuperConstructor(state, operation);
  } else if (operation.kind === "this-bind") {
    emitThisBind(state, operation);
  } else if (operation.kind === "derived-return") {
    emitDerivedReturn(state, operation);
  } else if (operation.kind === "error-intrinsic") {
    emitErrorIntrinsic(state, operation);
  } else if (operation.kind === "symbol-intrinsic") {
    location(state, operation.range);
    state.usesAbrupt = true;
    line(
      state,
      renderC(emittedC.operation.resultAssignOseoSymbolIntrinsicContext),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (operation.kind === "function-intrinsic") {
    location(state, operation.range);
    state.usesAbrupt = true;
    line(state, renderC(emittedC.functionIntrinsic.resultAssign));
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (operation.kind === "agent-hole") {
    const hole = operation.agentHole;
    if (hole == null) {
      throw new Error(`MIR agent-hole %${operation.id} has no hole index.`);
    }
    location(state, operation.range);
    state.usesAbrupt = true;
    line(state, renderC(emittedC.agent.holeStatement, hole));
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (operation.kind === "iterator-intrinsic") {
    location(state, operation.range);
    state.usesAbrupt = true;
    line(state, renderC(emittedC.iteratorIntrinsic.resultAssign));
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (operation.kind === "module-namespace-create") {
    emitModuleNamespace(state, operation);
  } else if (operation.kind === "receiver") {
    line(
      state,
      renderC(emittedC.operation.rootsAssignReceiverStatement, operation.id),
    );
  } else if (operation.kind === "global-environment") {
    location(state, operation.range);
    state.usesAbrupt = true;
    line(
      state,
      `result = oseo_global_environment(context, ` +
        `roots[${operation.arguments[0]}]);`,
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (operation.kind === "global-this") {
    // The runtime owns the nullish-receiver substitution and the one
    // global this object it resolves to, so generated C never decides
    // which receiver a non-strict function or Script top level observes.
    location(state, operation.range);
    state.usesAbrupt = true;
    line(
      state,
      renderC(emittedC.operation.resultAssignOseoThisValueContextReceiver),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, operation.id));
  } else if (operation.kind === "new-target") {
    // A generator body resumes outside any construction, and a generator
    // function is not a constructor, so its new.target is undefined.
    line(
      state,
      renderC(emittedC.common.rootsAssign, operation.id) +
        (state.generator
          ? renderC(emittedC.operation.undefinedExpressionStatement)
          : renderC(emittedC.operation.newTargetStatement)),
    );
  } else if (operation.kind === "caught") {
    state.usesCompletion = true;
    const slot = operation.completionSlot;
    if (slot == null) {
      throw new Error(`MIR caught %${operation.id} has no completion slot.`);
    }
    line(state, renderC(emittedC.common.oseoContextClearLanguageErrorContext));
    line(
      state,
      renderC(
        emittedC.operation.rootsAssignRootsUStatement,
        operation.id,
        state.completionSlotStart + slot,
      ),
    );
    line(
      state,
      renderC(emittedC.common.resultAssignOseoResultOseoStatusNormal) +
        renderC(
          emittedC.common.rootUnsignedInitializerSuffix,
          state.completionSlotStart + slot,
        ),
    );
  } else if (operation.kind === "completion-set") {
    state.usesCompletion = true;
    const kinds = { jump: 3, normal: 0, return: 1, throw: 2 } as const;
    const kind = operation.completionKind;
    if (kind == null) {
      throw new Error(`MIR completion-set %${operation.id} has no kind.`);
    }
    const slot = operation.completionSlot;
    if (slot == null) {
      throw new Error(
        `MIR completion-set %${operation.id} has no completion slot.`,
      );
    }
    line(
      state,
      renderC(
        emittedC.operation.completionUKindAssignStatement,
        slot,
        kinds[kind],
      ),
    );
    if (kind === "throw") {
      location(state, operation.range);
      line(
        state,
        renderC(emittedC.common.oseoContextClearLanguageErrorContext),
      );
      line(
        state,
        renderC(
          emittedC.operation.completionULineAssignContextMemberLine,
          slot,
        ),
      );
      line(
        state,
        renderC(
          emittedC.operation.completionUColumnAssignContextMemberColumn,
          slot,
        ),
      );
      line(
        state,
        renderC(
          emittedC.operation.completionUSourceIdAssignContextMember,
          slot,
        ),
      );
      line(
        state,
        renderC(emittedC.operation.completionUSourceIdLengthAssign, slot) +
          renderC(emittedC.common.contextMemberSourceIdLengthStatement),
      );
      line(
        state,
        renderC(
          emittedC.operation.completionUErrorCodeAssignContextMember,
          slot,
        ),
      );
      line(
        state,
        renderC(
          emittedC.operation.completionUErrorMessageAssignContextMember,
          slot,
        ),
      );
    }
    if (operation.arguments[0] != null) {
      line(
        state,
        renderC(
          emittedC.operation.rootsUAssign,
          state.completionSlotStart + slot,
        ) + renderC(emittedC.operation.rootsStatement, operation.arguments[0]),
      );
    }
    if (operation.completionTarget != null) {
      line(
        state,
        renderC(emittedC.operation.completionUTargetAssign, slot) +
          renderC(
            emittedC.common.uStatement,
            operation.completionTarget.blockId,
          ),
      );
      line(
        state,
        renderC(emittedC.operation.completionUDepthAssign, slot) +
          renderC(
            emittedC.common.uStatement,
            operation.completionTarget.cleanupDepth,
          ),
      );
    }
  } else if (operation.kind === "unary") {
    emitUnary(state, operation);
  } else if (operation.kind === "binary") {
    emitBinary(state, operation);
  } else if (
    operation.kind === "guard-object" ||
    operation.kind === "is-object"
  ) {
    emitObjectTest(state, operation);
  } else if (operation.kind === "guard-shape") {
    emitPropertyCacheGuard(state, operation);
  } else if (operation.kind === "guard-smi") {
    emitGuardSmi(state, operation);
  } else if (operation.kind === "unbox-smi") {
    emitUnboxSmi(state, operation);
  } else if (operation.kind === "add-smi-checked") {
    emitCheckedAdd(state, operation);
  } else if (operation.kind === "box-smi") {
    emitBoxSmi(state, operation);
  } else if (
    operation.kind === "enumerate-get" ||
    operation.kind === "enumerate-next"
  ) {
    emitEnumerateOperation(state, operation);
  } else if (
    operation.kind === "iterator-await-result" ||
    operation.kind === "iterator-await-start" ||
    operation.kind === "iterator-get" ||
    operation.kind === "iterator-next" ||
    operation.kind === "iterator-delegate-next" ||
    operation.kind === "iterator-delegate-return" ||
    operation.kind === "iterator-delegate-throw" ||
    operation.kind === "iterator-close" ||
    operation.kind === "iterator-close-result" ||
    operation.kind === "iterator-close-start"
  ) {
    emitIteratorOperation(state, operation);
  } else if (operation.kind.startsWith("dispose-scope-")) {
    emitDisposalOperation(state, operation);
  } else if (operation.kind === "load-fixed-slot") {
    emitLoadFixedSlot(state, operation);
  } else if (operation.kind === "update-property-cache") {
    emitUpdatePropertyCache(state, operation);
  } else if (operation.kind === "count-guard-hit") {
    if (state.observeSpecialization) {
      line(
        state,
        renderC(emittedC.operation.contextMemberGuardHitsPlusAssignUStatement),
      );
    }
  } else if (operation.kind === "count-guard-miss") {
    if (state.observeSpecialization) {
      line(
        state,
        renderC(emittedC.operation.contextMemberGuardMissesPlusAssignU),
      );
    }
  } else if (operation.kind === "count-overflow-miss") {
    if (state.observeSpecialization) {
      line(
        state,
        renderC(emittedC.operation.contextMemberOverflowMissesPlusAssignU),
      );
    }
  } else if (operation.kind === "call" || operation.kind === "construct") {
    emitCall(state, operation);
  } else if (
    operation.kind === "argument-list-append" ||
    operation.kind === "argument-list-create"
  ) {
    emitArgumentListOperation(state, operation);
  } else if (operation.kind === "template-object") {
    emitTemplateObject(state, operation);
  } else if (operation.kind === "regexp-literal") {
    emitRegExpLiteral(state, operation);
  } else if (
    operation.kind === "array-append" ||
    operation.kind === "array-append-hole" ||
    operation.kind === "array-create" ||
    operation.kind === "delete-object-coercible" ||
    operation.kind === "to-object" ||
    operation.kind === "object-coercible" ||
    operation.kind === "object-create" ||
    operation.kind === "object-rest" ||
    operation.kind === "object-set-prototype" ||
    operation.kind === "object-spread" ||
    operation.kind === "property-key" ||
    operation.kind === "property-define-accessor" ||
    operation.kind === "property-define-data" ||
    operation.kind === "property-define-method" ||
    operation.kind === "property-delete" ||
    operation.kind === "property-get" ||
    operation.kind === "property-set"
  ) {
    emitObjectOperation(state, operation);
  } else if (operation.kind === "check-status") {
    if (operation.abruptTarget == null) {
      line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    } else {
      const target = operation.abruptTarget.blockId;
      state.usesCompletion = true;
      line(
        state,
        renderC(emittedC.operation.ifResultStatusNotEqualOseoStatusNormalOpen),
      );
      line(
        state,
        renderC(emittedC.operation.ifContextMemberHasDiagnosticGotoAbrupt),
      );
      line(state, renderC(emittedC.operation.setThrowKind, target));
      line(
        state,
        renderC(
          emittedC.common.rootsUAssign,
          state.completionSlotStart + target,
        ) + renderC(emittedC.operation.resultValueStatement),
      );
      line(state, renderC(emittedC.operation.setThrowLine, target));
      line(state, renderC(emittedC.operation.setThrowColumn, target));
      line(state, renderC(emittedC.operation.setThrowSourceId, target));
      line(
        state,
        renderC(emittedC.operation.setThrowSourceIdLength, target) +
          renderC(emittedC.common.contextMemberSourceIdLengthStatement),
      );
      line(state, renderC(emittedC.operation.setThrowErrorCode, target));
      line(
        state,
        renderC(emittedC.operation.completionUErrorMessageAssign, target) +
          renderC(emittedC.operation.contextMemberErrorMessageStatement),
      );
      line(state, renderC(emittedC.common.gotoBbStatement, target));
      line(state, renderC(emittedC.common.closeBlock));
    }
  }
}

function emitCompletionCopy(
  state: EmitState,
  source: number,
  target: number,
): void {
  line(
    state,
    renderC(
      emittedC.completionCopy.completionUAssignCompletionUStatement,
      target,
      source,
    ),
  );
  line(
    state,
    renderC(emittedC.common.rootsUAssign, state.completionSlotStart + target) +
      renderC(
        emittedC.completionCopy.rootsUStatement,
        state.completionSlotStart + source,
      ),
  );
}

function emitTerminator(state: EmitState, terminator: MirTerminator): void {
  if (terminator.kind === "return") {
    emitNormalReturn(state, renderC(emittedC.common.root, terminator.value));
  } else if (terminator.kind === "generator-yield") {
    // `yield*` suspends with the inner iterator's own result object, so
    // the resumption reports it instead of creating a fresh one. An
    // awaited suspension leaves no iteration step at all, so the driver
    // settles the value instead of reporting it.
    const resultObject =
      terminator.resultObject === true
        ? renderC(emittedC.common.trueValue)
        : renderC(emittedC.common.falseValue);
    const reason =
      terminator.awaited === true
        ? renderC(emittedC.terminator.oseoGeneratorSuspendAwait)
        : renderC(emittedC.terminator.oseoGeneratorSuspendYield);
    line(
      state,
      renderC(
        emittedC.terminator.oseoGeneratorSuspendContextGeneratorU,
        terminator.resume,
      ) + renderC(emittedC.common.twoValuesCallSuffix, resultObject, reason),
    );
    line(
      state,
      renderC(emittedC.common.resultAssignOseoResultOseoStatusNormal) +
        renderC(emittedC.terminator.rootsStatement, terminator.value),
    );
    line(state, renderC(emittedC.common.returnResult));
  } else if (terminator.kind === "jump") {
    if (!state.generator && state.generatorBodyStart === terminator.target) {
      emitNormalReturn(state, renderC(emittedC.function.frameSlotsZero));
      return;
    }
    const parameters = state.blockParameters.get(terminator.target) ?? [];
    const values = terminator.values ?? [];
    if (parameters.length !== values.length) {
      throw new Error(
        `MIR jump to bb${terminator.target} has ${values.length} values ` +
          `for ${parameters.length} parameters.`,
      );
    }
    for (let index = 0; index < parameters.length; index += 1) {
      line(
        state,
        renderC(
          emittedC.common.rootAssignRoot,
          parameters[index]!,
          values[index]!,
        ),
      );
    }
    line(state, renderC(emittedC.common.gotoBlock, terminator.target));
  } else if (terminator.kind === "branch") {
    const test =
      state.scalarKinds.get(terminator.test) === "boolean"
        ? renderC(emittedC.terminator.fast, terminator.test)
        : renderC(emittedC.common.oseoToBooleanRoots, terminator.test);
    line(
      state,
      renderC(emittedC.terminator.ifGotoBbStatement, test, terminator.whenTrue),
    );
    line(state, renderC(emittedC.common.gotoBlock, terminator.whenFalse));
  } else if (terminator.kind === "resume-completion") {
    state.usesCompletion = true;
    // The saved-throw branch below always emits `goto abrupt`, so the label
    // must exist even when no other operation in the body can be abrupt.
    state.usesAbrupt = true;
    const slot = terminator.completionSlot;
    if (terminator.outerAbrupt != null) {
      const target = terminator.outerAbrupt.blockId;
      line(state, renderC(emittedC.common.ifCompletionKindThrowOpen, slot));
      emitCompletionCopy(state, slot, target);
      line(state, renderC(emittedC.common.gotoBbStatement, target));
      line(state, renderC(emittedC.common.closeBlock));
    }
    if (terminator.outerFinalizer != null) {
      const target = terminator.outerFinalizer;
      line(
        state,
        renderC(
          emittedC.terminator.ifCompletionUKindNotEqualAddressAddress,
          slot,
        ) +
          renderC(
            emittedC.terminator.completionUDepthAssignUOpen,
            slot,
            target.cleanupDepth,
          ),
      );
      emitCompletionCopy(state, slot, target.blockId);
      line(state, renderC(emittedC.common.gotoBbStatement, target.blockId));
      line(state, renderC(emittedC.common.closeBlock));
    }
    line(state, renderC(emittedC.terminator.ifCompletionKindReturnOpen, slot));
    if (state.derivedThisBindingId != null) {
      line(
        state,
        renderC(emittedC.common.resultAssignOseoEnvironmentGetContext) +
          renderC(
            emittedC.common.rootsUStatement,
            state.environmentSlot,
            state.derivedThisBindingId,
          ),
      );
      line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
      line(
        state,
        renderC(
          emittedC.derivedReturn.resultAssignOseoDerivedConstructorResult,
          state.completionSlotStart + slot,
        ) + renderC(emittedC.derivedReturn.resultValueStatement),
      );
      line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
      emitNormalReturn(state, "result.value", renderC(emittedC.common.indent));
    } else {
      emitNormalReturn(
        state,
        renderC(emittedC.common.rootUnsigned, state.completionSlotStart + slot),
        renderC(emittedC.common.indent),
      );
    }
    line(state, renderC(emittedC.common.closeBlock));
    line(state, renderC(emittedC.common.ifCompletionKindThrowOpen, slot));
    line(
      state,
      renderC(emittedC.terminator.contextMemberLineAssignCompletionULine, slot),
    );
    line(
      state,
      renderC(
        emittedC.terminator.contextMemberColumnAssignCompletionUColumn,
        slot,
      ),
    );
    line(
      state,
      renderC(emittedC.terminator.contextMemberSourceIdAssignCompletionU, slot),
    );
    line(
      state,
      renderC(emittedC.terminator.contextMemberSourceIdLengthAssign) +
        renderC(emittedC.terminator.completionUSourceIdLengthStatement, slot),
    );
    line(
      state,
      renderC(
        emittedC.terminator.contextMemberErrorCodeAssignCompletionU,
        slot,
      ),
    );
    line(
      state,
      renderC(
        emittedC.terminator.contextMemberErrorMessageAssignCompletionU,
        slot,
      ),
    );
    line(
      state,
      renderC(emittedC.terminator.contextMemberHasDiagnosticAssignFalse),
    );
    line(
      state,
      renderC(emittedC.terminator.resultAssignOseoResultOseoStatusThrow) +
        renderC(
          emittedC.common.rootUnsignedInitializerSuffix,
          state.completionSlotStart + slot,
        ),
    );
    line(state, renderC(emittedC.terminator.gotoAbruptStatement));
    line(state, renderC(emittedC.common.closeBlock));
    line(state, renderC(emittedC.terminator.switchCompletionUTargetOpen, slot));
    for (const target of state.blockParameters.keys()) {
      if (target === 0 || !state.completionTargets.has(target)) continue;
      line(
        state,
        renderC(emittedC.common.caseUGotoBbStatement, target, target),
      );
    }
    line(state, renderC(emittedC.common.defaultAbortStatement));
    line(state, renderC(emittedC.common.closeBlock));
  } else {
    line(state, renderC(emittedC.terminator.abortStatement));
  }
}

/** MIR annotations describe roots and checks but do not produce values. */
function producesRootValue(operation: MirOperation): boolean {
  return (
    operation.kind !== "safepoint" &&
    operation.kind !== "root-store" &&
    operation.kind !== "check-status"
  );
}

const auxiliaryValueFields = [
  "argumentListId",
  "checkedResult",
  "iteratorNextMethodResult",
  "iteratorDoneState",
  "iteratorCloseResultMode",
  "iteratorValueResult",
  "iteratorValueOnlyResult",
  "enumerateRecordResult",
  "enumerateKeyResult",
] as const;

/** Values requiring storage, including hidden iterator and suspension state. */
function rootValues(block: MirBlock): readonly number[] {
  const values = [...(block.parameters ?? [])];
  for (const operation of block.operations) {
    if (producesRootValue(operation)) values.push(operation.id);
    for (const argument of operation.arguments) values.push(argument);
    for (const field of auxiliaryValueFields) {
      const value = operation[field];
      if (value != null) values.push(value);
    }
  }
  const terminator = block.terminator;
  if (terminator.kind === "return") values.push(terminator.value);
  if (terminator.kind === "branch") values.push(terminator.test);
  if (terminator.kind === "jump") {
    for (const value of terminator.values ?? []) values.push(value);
  }
  if (terminator.kind === "generator-yield") {
    values.push(terminator.sent, terminator.value);
  }
  return values;
}

/**
 * Assign dense C storage identities without changing the public SSA MIR.
 * Each value still owns a distinct slot for the entire frame lifetime;
 * only annotation IDs cease to consume storage. In particular, this does
 * not reuse live roots or change iterator state across a suspension.
 */
function compactRootIds(functionValue: MirFunction): MirFunction {
  const blocks = reachableBlocks(functionValue);
  const values = [...new Set(blocks.flatMap(rootValues))].toSorted(
    (left, right) => left - right,
  );
  const slots = new Map(values.map((value, slot) => [value, slot]));
  const slot = (value: number): number => {
    const result = slots.get(value);
    if (result == null)
      throw new Error(`MIR value %${value} has no root slot.`);
    return result;
  };
  // Preserve explicitly reserved capacity above the original identity range.
  let originalMaximum = values.at(-1) ?? -1;
  for (const block of blocks) {
    for (const operation of block.operations) {
      originalMaximum = Math.max(originalMaximum, operation.id);
    }
  }
  const originalCount = originalMaximum + 1;
  const reserved = Math.max(0, functionValue.rootSlotCount - originalCount);
  return {
    ...functionValue,
    rootSlotCount: values.length + reserved,
    // eslint-disable-next-line oxc/no-map-spread -- Copy immutable SSA nodes.
    blocks: blocks.map((block) => {
      const terminator = block.terminator;
      let mappedTerminator = terminator;
      if (terminator.kind === "return") {
        mappedTerminator = { ...terminator, value: slot(terminator.value) };
      } else if (terminator.kind === "branch") {
        mappedTerminator = { ...terminator, test: slot(terminator.test) };
      } else if (terminator.kind === "jump" && terminator.values != null) {
        mappedTerminator = {
          ...terminator,
          values: terminator.values.map(slot),
        };
      } else if (terminator.kind === "generator-yield") {
        mappedTerminator = {
          ...terminator,
          sent: slot(terminator.sent),
          value: slot(terminator.value),
        };
      }
      return {
        ...block,
        ...includePropertiesWhen(() =>
          block.parameters == null
            ? undefined
            : { parameters: block.parameters.map(slot) },
        ),
        terminator: mappedTerminator,
        operations: block.operations.map((operation) => {
          const auxiliary: Partial<
            Record<(typeof auxiliaryValueFields)[number], number>
          > = {};
          for (const field of auxiliaryValueFields) {
            const value = operation[field];
            if (value != null) auxiliary[field] = slot(value);
          }
          return {
            ...operation,
            ...auxiliary,
            id: producesRootValue(operation)
              ? slot(operation.id)
              : operation.id,
            arguments: operation.arguments.map(slot),
          };
        }),
      };
    }),
  };
}

function maximumValueId(blocks: readonly MirBlock[]): number {
  let maximum = -1;
  for (const block of blocks) {
    for (const value of rootValues(block)) maximum = Math.max(maximum, value);
  }
  return maximum;
}

function bindingIds(
  functionValue: MirFunction,
  blocks: readonly MirBlock[],
  globalBindings: ReadonlyMap<number, number>,
): readonly number[] {
  const ids = new Set(
    functionValue.parameters.map((parameter) => parameter.bindingId),
  );
  for (const block of blocks) {
    for (const operation of block.operations) {
      if (operation.bindingId != null) ids.add(operation.bindingId);
    }
  }
  return [...ids]
    .filter((id) => !globalBindings.has(id))
    .toSorted((left, right) => left - right);
}

function maximumArgumentCount(blocks: readonly MirBlock[]): number {
  let maximum = 0;
  for (const block of blocks) {
    for (const operation of block.operations) {
      if (operation.kind === "call" || operation.kind === "construct") {
        if (operation.argumentListId != null) continue;
        maximum = Math.max(maximum, operation.arguments.length);
      }
    }
  }
  return maximum;
}

function completionSlotCount(blocks: readonly MirBlock[]): number {
  const usesCompletion = blocks.some(
    (block) =>
      block.terminator.kind === "resume-completion" ||
      block.operations.some(
        (operation) =>
          operation.kind === "caught" ||
          operation.kind === "completion-set" ||
          (operation.kind === "iterator-close" &&
            operation.completionSlot != null) ||
          (operation.kind === "iterator-close-start" &&
            operation.completionSlot != null) ||
          ((operation.kind === "dispose-scope-dispose" ||
            operation.kind === "dispose-scope-begin") &&
            operation.completionSlot != null) ||
          (operation.kind === "check-status" && operation.abruptTarget != null),
      ),
  );
  if (!usesCompletion) return 0;
  let count = 1;
  for (const block of blocks) count = Math.max(count, block.id + 1);
  return count;
}

function rootCount(functionValue: MirFunction): number {
  const blocks = reachableBlocks(functionValue);
  const valueSlotCount = maximumValueId(blocks) + 1;
  const baseRootCount = Math.max(
    functionValue.rootSlotCount,
    valueSlotCount + 2,
    32,
  );
  return (
    baseRootCount +
    maximumArgumentCount(blocks) +
    completionSlotCount(blocks) +
    (needsThisBinding(functionValue) && !functionValue.generator ? 1 : 0)
  );
}

/** Script this is separate; lexical receivers arrive captured by [[Call]]. */
function needsThisBinding(functionValue: MirFunction): boolean {
  return functionValue.id >= 0 && functionValue.strict !== true;
}

/**
 * Keep a script's native-stack charge separate from its heap root layout.
 * Binding operations emit two result-returning calls, for cell lookup or
 * creation and the binding access. Retain two extra units per access for their
 * C expression temporaries, restoring the logical declaration charge without
 * charging array-literal annotations or sparse SSA gaps as native storage.
 */
function scriptFrameCost(functionValue: MirFunction): number {
  const compact = compactRootIds(functionValue);
  let bindingAccesses = 0;
  for (const block of reachableBlocks(functionValue)) {
    for (const operation of block.operations) {
      if (
        operation.kind === "initialize" ||
        operation.kind === "read" ||
        operation.kind === "write" ||
        operation.kind === "binding-reset"
      ) {
        bindingAccesses += 1;
      }
    }
  }
  return rootCount(compact) + 2 * bindingAccesses;
}

/**
 * Blocks of `functionValue` that C control can enter from `start`,
 * without crossing `excluded`.
 *
 * A completion target is entered only through a `resume-completion`
 * terminator, whose switch names every completion target emitted for the
 * same body.
 * Targets are therefore deferred until such a terminator is reachable;
 * targets found before or after it join the fixed point together. When
 * every `finally` in the body leaves abruptly, no dispatch exists, and
 * emitting the targets would leave labels that no `goto` names.
 *
 * Block 0 as a target is the sentinel that a `return`, `throw`, or normal
 * completion without a jump destination saves (`enterFinalizer`); the
 * dispatch switch never names it. It is not deferred, so a generator body
 * that starts after the call-time parameter prologue does not take in the
 * prologue's entry block.
 */
function reachableBlocksFrom(
  functionValue: MirFunction,
  start: number,
  excluded: ReadonlySet<number> = new Set<number>(),
): readonly MirBlock[] {
  const blocks = new Map(
    functionValue.blocks.map((block) => [block.id, block]),
  );
  const pending = [start];
  const reachable = new Set<number>();
  const completionTargets: number[] = [];
  let resumesCompletion = false;
  while (
    pending.length > 0 ||
    (resumesCompletion && completionTargets.length > 0)
  ) {
    if (pending.length === 0) pending.push(...completionTargets.splice(0));
    const id = pending.pop();
    if (id == null || reachable.has(id) || excluded.has(id)) continue;
    const block = blocks.get(id);
    if (block == null) {
      throw new Error(
        `MIR function '${functionValue.name}' has no block bb${id}.`,
      );
    }
    reachable.add(id);
    if (block.terminator.kind === "jump") {
      pending.push(block.terminator.target);
    } else if (block.terminator.kind === "generator-yield") {
      pending.push(block.terminator.resume);
      if (block.terminator.returnResume != null) {
        pending.push(block.terminator.returnResume);
      }
      if (block.terminator.throwResume != null) {
        pending.push(block.terminator.throwResume);
      }
    } else if (block.terminator.kind === "branch") {
      pending.push(block.terminator.whenFalse, block.terminator.whenTrue);
    } else if (block.terminator.kind === "resume-completion") {
      resumesCompletion = true;
      if (block.terminator.outerAbrupt != null) {
        pending.push(block.terminator.outerAbrupt.blockId);
      }
      if (block.terminator.outerFinalizer != null) {
        pending.push(block.terminator.outerFinalizer.blockId);
      }
    }
    for (const operation of block.operations) {
      if (operation.abruptTarget != null) {
        pending.push(operation.abruptTarget.blockId);
      }
      if (
        operation.completionTarget != null &&
        operation.completionTarget.blockId !== 0
      ) {
        completionTargets.push(operation.completionTarget.blockId);
      }
    }
  }
  return functionValue.blocks.filter((block) => reachable.has(block.id));
}

/** Every block a `completion-set` of `functionValue` names as its target. */
function savedCompletionTargets(
  functionValue: MirFunction,
): ReadonlySet<number> {
  const targets = new Set<number>();
  for (const block of functionValue.blocks) {
    for (const operation of block.operations) {
      if (operation.completionTarget != null) {
        targets.add(operation.completionTarget.blockId);
      }
    }
  }
  return targets;
}

function reachableBlocks(functionValue: MirFunction): readonly MirBlock[] {
  return reachableBlocksFrom(functionValue, 0);
}

function calledFunctionIds(functionValue: MirFunction): readonly number[] {
  return reachableBlocks(functionValue).flatMap((block) =>
    block.operations.flatMap((operation) =>
      operation.kind === "function-create" && operation.functionId != null
        ? [operation.functionId]
        : operation.kind === "call" && operation.target?.kind === "function"
          ? [operation.target.functionId]
          : [],
    ),
  );
}

function reachableFunctions(input: MirProgram): readonly MirFunction[] {
  const functions = new Map(
    input.functions.map((functionValue) => [functionValue.id, functionValue]),
  );
  const pending = [
    ...calledFunctionIds(input.script),
    ...(input.test262Host?.scripts ?? []).flatMap((entry) =>
      entry.functionId == null ? [] : [entry.functionId],
    ),
  ];
  const reachable = new Set<number>();
  while (pending.length > 0) {
    const id = pending.pop();
    if (id == null || reachable.has(id)) continue;
    const functionValue = functions.get(id);
    if (functionValue == null) {
      throw new Error(`MIR has no declared function @f${id}.`);
    }
    reachable.add(id);
    pending.push(...calledFunctionIds(functionValue));
  }
  return input.functions.filter((functionValue) =>
    reachable.has(functionValue.id),
  );
}

function hasSelfCall(functionValue: MirFunction): boolean {
  return calledFunctionIds(functionValue).includes(functionValue.id);
}

/** Where one suspension continues, by the kind of resumption it receives. */
interface ResumePoint {
  /** The block a return completion continues at instead of the resume block. */
  readonly returnResume?: number;
  /** The slot receiving the value the resumption delivers. */
  readonly sent: number;
  /** The block a throw completion continues at instead of the resume block. */
  readonly throwResume?: number;
}

/** Resume block identifiers paired with their resumption continuations. */
function yieldResumePoints(
  blocks: readonly MirBlock[],
): ReadonlyMap<number, ResumePoint> {
  const points = new Map<number, ResumePoint>();
  for (const block of blocks) {
    if (block.terminator.kind !== "generator-yield") continue;
    const terminator = block.terminator;
    points.set(terminator.resume, {
      ...includePropertiesWhen(() => {
        if (terminator.returnResume == null) return undefined;
        return {
          returnResume: terminator.returnResume,
        };
      }),
      sent: terminator.sent,
      ...includePropertiesWhen(() => {
        if (terminator.throwResume == null) return undefined;
        return {
          throwResume: terminator.throwResume,
        };
      }),
    });
  }
  return points;
}

interface GlobalNameTable {
  readonly columns: string;
  readonly lengths: string;
  readonly lines: string;
  readonly names: string;
}

/** Emit one static UTF-16 name table used by the global record prologue. */
function emitGlobalNameTable(
  state: Pick<EmitState, "lines">,
  prefix: string,
  entries: readonly {
    readonly name: string;
    readonly range: SourceRange;
  }[],
): GlobalNameTable {
  if (entries.length === 0) {
    const nullPointer = renderC(emittedC.common.nullPointer);
    return {
      columns: nullPointer,
      lengths: nullPointer,
      lines: nullPointer,
      names: nullPointer,
    };
  }
  const pointers: string[] = [];
  const lengths: number[] = [];
  for (const [index, entry] of entries.entries()) {
    const name = entry.name;
    const units = utf16Units(name);
    lengths.push(units.length);
    if (units.length === 0) {
      pointers.push(renderC(emittedC.common.nullPointer));
      continue;
    }
    const constantName = `${prefix}_units_${index}`;
    line(
      state,
      renderC(
        emittedC.common.staticConstUint16TAssignStatement,
        constantName,
        units.join(renderC(emittedC.common.commaSpace)),
      ),
    );
    pointers.push(constantName);
  }
  line(
    state,
    renderC(
      emittedC.moduleNamespace.staticConstUint16TPointerConstNamesAssign,
      prefix,
    ) +
      renderC(
        emittedC.common.bracedInitializer,
        pointers.join(renderC(emittedC.common.commaSpace)),
      ),
  );
  line(
    state,
    renderC(
      emittedC.moduleNamespace.staticConstSizeTLengthsAssignStatement,
      prefix,
      lengths.join(renderC(emittedC.common.commaSpace)),
    ),
  );
  line(
    state,
    `static const size_t ${prefix}_lines[] = ` +
      `{${entries.map((entry) => entry.range.start.line).join(", ")}};`,
  );
  line(
    state,
    `static const size_t ${prefix}_columns[] = ` +
      `{${entries.map((entry) => entry.range.start.column).join(", ")}};`,
  );
  return {
    columns: `${prefix}_columns`,
    lengths: `${prefix}_lengths`,
    lines: `${prefix}_lines`,
    names: `${prefix}_names`,
  };
}

/**
 * Validate and instantiate one Script's global lexical and var-scoped names.
 */
function emitGlobalObject(
  state: Pick<EmitState, "lines" | "environmentSlot">,
  lexicalNames: readonly MirGlobalLexicalName[],
  bindings: readonly MirGlobalObjectBinding[],
  hostScript = false,
): void {
  if (lexicalNames.length === 0 && bindings.length === 0) return;
  const lexical = emitGlobalNameTable(state, "global_lexical", lexicalNames);
  const bindingNames = emitGlobalNameTable(
    state,
    renderC(emittedC.globalObject.prefix),
    bindings,
  );
  const nullPointer = renderC(emittedC.common.nullPointer);
  let globalBindingIds = nullPointer;
  let functionDeclarations = nullPointer;
  let webLegacyFunctions = nullPointer;
  if (bindings.length > 0) {
    const prefix = renderC(emittedC.globalObject.prefix);
    globalBindingIds = `${prefix}_bindings`;
    functionDeclarations = `${prefix}_functions`;
    line(
      state,
      renderC(emittedC.moduleNamespace.staticConstSizeTBindingsAssign, prefix) +
        renderC(
          emittedC.common.bracedInitializer,
          bindings
            .map((binding) => binding.id)
            .join(renderC(emittedC.common.commaSpace)),
        ),
    );
    line(
      state,
      `static const bool ${functionDeclarations}[] = ` +
        renderC(
          emittedC.common.bracedInitializer,
          bindings
            .map((binding) =>
              binding.declaration === "function" ? "true" : "false",
            )
            .join(renderC(emittedC.common.commaSpace)),
        ),
    );
    // Annex B.3.2.2 names are skipped, not rejected, when a lexical
    // declaration or CanDeclareGlobalVar forbids their var binding.
    if (bindings.some((binding) => binding.declaration === "annexb")) {
      webLegacyFunctions = `${prefix}_web_legacy`;
      line(
        state,
        `static const bool ${webLegacyFunctions}[] = ` +
          renderC(
            emittedC.common.bracedInitializer,
            bindings
              .map((binding) =>
                binding.declaration === "annexb" ? "true" : "false",
              )
              .join(renderC(emittedC.common.commaSpace)),
          ),
      );
    }
  }
  line(
    state,
    "result = oseo_global_object_create(context, " +
      `roots[${state.environmentSlot}], ${lexicalNames.length}u, ` +
      `${lexical.names}, ${lexical.lengths}, ${lexical.lines}, ` +
      `${lexical.columns}, ${bindings.length}u, ${bindingNames.names}, ` +
      `${bindingNames.lengths}, ${bindingNames.lines}, ` +
      `${bindingNames.columns}, ${globalBindingIds}, ` +
      `${functionDeclarations}, ${webLegacyFunctions});`,
  );
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  if (hostScript && lexicalNames.length > 0) {
    line(
      state,
      "static const size_t lexical_ids[] = {" +
        lexicalNames.map((entry) => `${entry.id}u`).join(", ") +
        "};",
    );
    line(
      state,
      "static const bool lexical_mutable[] = {" +
        lexicalNames.map((entry) => String(entry.mutable)).join(", ") +
        "};",
    );
    line(
      state,
      "result = oseo_script_lexicals_install(context, " +
        `roots[${state.environmentSlot}], ${lexicalNames.length}u, ` +
        `${lexical.names}, ${lexical.lengths}, lexical_ids, lexical_mutable);`,
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  }
}

/**
 * The mapped arguments exotic object aliases each supplied index that is
 * the rightmost formal parameter of its name to that parameter's own
 * binding cell, so a later mutation through either the index or the
 * parameter observes the other. A duplicate name's earlier occurrence,
 * having no index of its own left to alias, keeps the ordinary snapshot
 * value the runtime otherwise gives every unmapped or excess index.
 */
function emitMappedArgumentsCreate(
  state: EmitState,
  functionValue: MirFunction,
  environmentSlot: number,
): void {
  const parameters = functionValue.parameters;
  const mapped = parameters
    .map((parameter, index) => ({ bindingId: parameter.bindingId, index }))
    .filter(
      ({ bindingId }, position) =>
        parameters.findLastIndex((p) => p.bindingId === bindingId) === position,
    );
  let indicesExpression = renderC(emittedC.common.nullPointer);
  let bindingIdsExpression = renderC(emittedC.common.nullPointer);
  if (mapped.length > 0) {
    indicesExpression = renderC(
      emittedC.mappedArguments.indicesName,
      functionValue.id,
    );
    bindingIdsExpression = renderC(
      emittedC.mappedArguments.bindingIdsName,
      functionValue.id,
    );
    line(
      state,
      renderC(
        emittedC.common.staticConstSizeTArrayAssignStatement,
        indicesExpression,
        mapped
          .map(({ index }) => `${index}u`)
          .join(renderC(emittedC.common.commaSpace)),
      ),
    );
    line(
      state,
      renderC(
        emittedC.common.staticConstSizeTArrayAssignStatement,
        bindingIdsExpression,
        mapped
          .map(({ bindingId }) => `${bindingId}u`)
          .join(renderC(emittedC.common.commaSpace)),
      ),
    );
  }
  line(
    state,
    renderC(
      emittedC.prologue.resultAssignOseoMappedArgumentsCreate,
      environmentSlot,
      indicesExpression,
      bindingIdsExpression,
      mapped.length,
    ),
  );
}

/**
 * The ReferenceError message one unresolvable global reference reports.
 * The runtime renders a diagnostic message through an ASCII string, so a
 * name outside that range keeps the general wording rather than a
 * mis-decoded identifier.
 */
function unresolvableReferenceMessage(name: string): string {
  return /^[\u0020-\u007e]+$/u.test(name)
    ? `${name} is not defined.`
    : "Reference is not defined.";
}

function emitPrologue(
  state: EmitState,
  functionValue: MirFunction,
  bindingIdValues: readonly number[],
  totalBindingCount: number,
  temporarySlot: number,
  unresolvableGlobals: ReadonlyMap<number, string>,
  globalLexicalNames: readonly MirGlobalLexicalName[],
  globalObjectBindings: readonly MirGlobalObjectBinding[],
): void {
  const environmentSlot = state.environmentSlot;
  if (functionValue.id < 0 && state.fragmentUnit != null) {
    line(state, `roots[${environmentSlot}] = callee;`);
    return;
  }
  if (functionValue.id < 0 || functionValue.hostScript != null) {
    line(
      state,
      renderC(
        emittedC.prologue.resultAssignOseoEnvironmentCreateContextU,
        totalBindingCount,
      ),
    );
  } else {
    line(
      state,
      renderC(emittedC.prologue.resultAssignOseoFunctionEnvironmentContext),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(
      state,
      renderC(emittedC.prologue.resultAssignOseoEnvironmentCloneContext),
    );
  }
  line(state, renderC(emittedC.common.rootAssignResultValue, environmentSlot));
  line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  for (const bindingId of bindingIdValues) {
    const unresolvable = unresolvableGlobals.get(bindingId);
    line(
      state,
      unresolvable == null
        ? renderC(emittedC.common.resultAssignOseoCellCreateContextOseo)
        : renderC(
            emittedC.prologue.resultAssignOseoUnresolvableCellCreate,
            escapeCString(unresolvableReferenceMessage(unresolvable)),
          ),
    );
    line(state, renderC(emittedC.common.rootAssignResultValue, temporarySlot));
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(
      state,
      renderC(
        emittedC.prologue.resultAssignOseoEnvironmentSetContextRoots,
        environmentSlot,
      ) + renderC(emittedC.prologue.uRootsStatement, bindingId, temporarySlot),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  }
  if (functionValue.id < 0 || functionValue.hostScript != null) {
    emitGlobalObject(
      state,
      functionValue.hostScript?.lexical ?? globalLexicalNames,
      functionValue.hostScript?.objects ?? globalObjectBindings,
      functionValue.hostScript != null,
    );
  }
  if (functionValue.selfBindingId != null) {
    line(
      state,
      renderC(
        emittedC.common.resultAssignOseoEnvironmentGetContextRoots,
        environmentSlot,
      ) + renderC(emittedC.common.positionSuffix, functionValue.selfBindingId),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(
      state,
      renderC(emittedC.prologue.resultAssignOseoCellInitializeContext),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  }
  if (functionValue.argumentsBindingId != null) {
    line(
      state,
      renderC(
        emittedC.common.resultAssignOseoEnvironmentGetContextRoots,
        environmentSlot,
      ) +
        renderC(
          emittedC.common.positionSuffix,
          functionValue.argumentsBindingId,
        ),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(state, renderC(emittedC.common.rootAssignResultValue, temporarySlot));
    if (functionValue.argumentsMapped === true) {
      emitMappedArgumentsCreate(state, functionValue, environmentSlot);
    } else {
      line(state, renderC(emittedC.prologue.resultAssignOseoArgumentsCreate));
    }
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(
      state,
      renderC(
        emittedC.prologue.resultAssignContextRootsResultValue,
        renderC(emittedC.prologue.oseoCellInitialize),
        temporarySlot,
      ),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
  }
  const parameters = functionValue.parameters;
  const initializedParameters = new Set<number>();
  for (let index = 0; index < parameters.length; index += 1) {
    const parameter = parameters[index];
    if (parameter == null) continue;
    line(
      state,
      renderC(
        emittedC.common.resultAssignOseoEnvironmentGetContextRoots,
        environmentSlot,
      ) + renderC(emittedC.common.positionSuffix, parameter.bindingId),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    const setter = initializedParameters.has(parameter.bindingId)
      ? renderC(emittedC.prologue.oseoCellSet)
      : renderC(emittedC.prologue.oseoCellInitialize);
    if (parameter.rest === true) {
      line(
        state,
        renderC(emittedC.common.rootAssignResultValue, temporarySlot),
      );
      line(
        state,
        renderC(emittedC.prologue.resultAssignOseoArrayCreateContextU),
      );
      line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
      line(
        state,
        renderC(
          emittedC.prologue.resultAssignContextRootsResultValue,
          setter,
          temporarySlot,
        ),
      );
      line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
      line(
        state,
        renderC(emittedC.prologue.forSizeTRestIndexAssignU, index, index) +
          renderC(
            emittedC.prologue.restIndexArgumentCountRestIndexPlusAssignU,
            index,
            index,
          ),
      );
      line(
        state,
        renderC(emittedC.prologue.resultAssignOseoArrayAppendContextResult) +
          renderC(emittedC.prologue.argumentsRestIndexStatement, index),
      );
      line(
        state,
        renderC(emittedC.prologue.ifResultStatusNotEqualOseoStatusNormalGoto),
      );
      line(state, renderC(emittedC.common.closeBlock));
      initializedParameters.add(parameter.bindingId);
      continue;
    }
    line(
      state,
      renderC(emittedC.prologue.resultAssignContextResultValue, setter) +
        renderC(emittedC.prologue.argumentCountUArguments, index, index) +
        renderC(emittedC.prologue.undefinedDefaultArgumentCallSuffix),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    initializedParameters.add(parameter.bindingId);
  }
}

function emitBlocks(
  state: EmitState,
  blocks: readonly MirBlock[],
  resumePoints: ReadonlyMap<number, ResumePoint>,
): void {
  for (const block of blocks) {
    if (block.id !== 0 || state.generator)
      line(state, renderC(emittedC.blocks.bbStatement, block.id));
    const resume = resumePoints.get(block.id);
    if (resume != null) {
      line(
        state,
        renderC(
          emittedC.blocks.rootsAssignOseoGeneratorSentGenerator,
          resume.sent,
        ),
      );
      // A return completion leaves the body from this suspension point, so
      // it runs every enclosing `finally` and iterator close on the way out,
      // and a throw completion raises the sent value there. Only a driver
      // that can deliver a resumption emits its branch: a synchronous body
      // receives no throw completion, and an awaited suspension receives no
      // return completion.
      if (resume.returnResume != null) {
        line(
          state,
          renderC(emittedC.common.ifOseoGeneratorResumeKindGeneratorEqual) +
            renderC(
              emittedC.blocks.oseoGeneratorResumeReturnGotoBbStatement,
              resume.returnResume,
            ),
        );
      }
      if (resume.throwResume != null) {
        line(
          state,
          renderC(emittedC.common.ifOseoGeneratorResumeKindGeneratorEqual) +
            renderC(
              emittedC.blocks.oseoGeneratorResumeThrowGotoBbStatement,
              resume.throwResume,
            ),
        );
      }
    }
    for (const operation of block.operations) {
      emitOperation(state, operation);
    }
    emitTerminator(state, block.terminator);
  }
}

function completionDeclaration(
  state: EmitState,
  completionSlots: number,
): string {
  if (!state.usesCompletion) return renderC(emittedC.common.empty);
  if (state.generator) {
    return (
      renderC(
        emittedC.completionDeclaration.oseoCompletionRecordPointerCompletion,
      ) +
      renderC(
        emittedC.completionDeclaration.oseoGeneratorCompletionsGeneratorLine,
      ) +
      renderC(emittedC.common.voidCompletionLine)
    );
  }
  return (
    renderC(
      emittedC.completionDeclaration.oseoCompletionRecordCompletionUAssign,
      completionSlots,
    ) +
    renderC(emittedC.completionDeclaration.uUUUNullUNullNullLine) +
    renderC(emittedC.common.voidCompletionLine)
  );
}

/** The C identifier holding one MIR function's generated body code. */
function generatorBodyName(functionValue: MirFunction): string {
  return renderC(
    emittedC.generatorBodyName.oseoGeneratorBody,
    functionValue.id,
  );
}

/** Discard impossible bodies before unoptimized sanitizer IR construction. */
function nativeFrameGuard(
  frameCost: string,
  unusedParameters: readonly string[],
): string {
  const unused = unusedParameters
    .map((name) => `    (void)${name};`)
    .join("\n");
  return `#if ${frameCost} > OSEO_MAX_ACTIVE_FRAME_SLOTS
${unused}
    return oseo_frame_enter(context, OSEO_MAX_ACTIVE_FRAME_SLOTS + 1u);
#else
`;
}

function emitGeneratorBody(
  functionValue: MirFunction,
  blocks: readonly MirBlock[],
  completionSlots: number,
  base: Omit<EmitState, "generator" | "lines">,
  frameCost: string,
  units?: BodyUnits,
): string {
  const state: EmitState = {
    ...base,
    blockParameters: new Map(
      blocks.map((block) => [block.id, block.parameters ?? []]),
    ),
    generator: true,
    lines: [],
    scalarKinds: new Map(),
  };
  const resumePoints = yieldResumePoints(blocks);
  line(
    state,
    renderC(emittedC.generatorBody.switchOseoGeneratorResumePointGenerator),
  );
  const bodyStart = functionValue.generatorBodyStart ?? 0;
  line(state, renderC(emittedC.common.caseUGotoBbStatement, 0, bodyStart));
  for (const resume of resumePoints.keys()) {
    line(state, renderC(emittedC.common.caseUGotoBbStatement, resume, resume));
  }
  line(state, renderC(emittedC.common.defaultAbortStatement));
  line(state, renderC(emittedC.common.closeBlock));
  emitBlocks(state, blocks, resumePoints);
  if (state.usesAbrupt) {
    line(state, renderC(emittedC.common.abruptLabel));
    line(state, renderC(emittedC.common.returnResult));
  }
  const ownerUnit = units?.assign(4096) ?? 0;
  const bounded = boundBody(
    state.lines,
    generatorBodyName(functionValue),
    frameCost,
    true,
    state.usesCompletion,
    units,
    ownerUnit,
  );
  const body =
    renderC(
      emittedC.generatorBody.staticOseoResultLine,
      generatorBodyName(functionValue),
    ) +
    renderC(emittedC.common.oseoContextPointerContextLine) +
    renderC(emittedC.generatorBody.oseoValueGeneratorLine) +
    renderC(emittedC.common.functionBodyOpenLine) +
    nativeFrameGuard(frameCost, ["generator"]) +
    renderC(emittedC.generatorBody.oseoValuePointerRootsAssignOseoGenerator) +
    renderC(emittedC.generatorBody.oseoValueCalleeAssignOseoGeneratorCallee) +
    renderC(emittedC.generatorBody.oseoValueReceiverAssignOseoGenerator) +
    renderC(emittedC.generatorBody.oseoResultResultAssignOseoStatusNormalOseo) +
    completionDeclaration(state, completionSlots) +
    renderC(emittedC.generatorBody.voidContextLine) +
    renderC(emittedC.common.voidCalleeLine) +
    renderC(emittedC.common.voidReceiverLine) +
    renderC(
      emittedC.common.valueThenNewline,
      bounded?.execution ?? state.lines.join(renderC(emittedC.common.newline)),
    ) +
    "#endif\n" +
    renderC(emittedC.common.closeBlockLine);
  return (
    (bounded?.declarations ?? "") +
    (units == null ? body : bodyUnit(body, ownerUnit))
  );
}

function emitFunction(
  functionValue: MirFunction,
  functionFrameCosts: ReadonlyMap<number, number>,
  totalBindingCount: number,
  observeSpecialization: boolean,
  unresolvableGlobals: ReadonlyMap<number, string>,
  globalLexicalNames: readonly MirGlobalLexicalName[],
  globalObjectBindings: readonly MirGlobalObjectBinding[],
  fragmentUnit?: "harness" | "case",
  scriptName = "script",
  units?: BodyUnits,
  nonStrictIds: ReadonlySet<number> = new Set(),
): string {
  if (functionValue.blocks.length === 0) {
    throw new Error(`MIR function '${functionValue.name}' has no blocks.`);
  }
  const blocks = reachableBlocks(functionValue);
  const activations = [
    ...new Set(
      usedPrivateIntrinsics(blocks).flatMap(({ activation }) =>
        activation == null ? [] : [activation],
      ),
    ),
  ];
  const completionSlots = completionSlotCount(blocks);
  const valueSlotCount = maximumValueId(blocks) + 1;
  const bindingIdValues =
    functionValue.localBindingIds ??
    bindingIds(functionValue, blocks, new Map<number, number>());
  const environmentSlot = valueSlotCount;
  const temporarySlot = valueSlotCount + 1;
  const baseRootCount = Math.max(
    functionValue.rootSlotCount,
    valueSlotCount + 2,
    32,
  );
  const argumentSlots = maximumArgumentCount(blocks);
  const functionRootCount = rootCount(functionValue);
  if (!functionFrameCosts.has(functionValue.id)) {
    throw new Error(
      `MIR function '${functionValue.name}' has no root frame layout.`,
    );
  }
  const generator = functionValue.generator === true;
  const generatorBodyStart = functionValue.generatorBodyStart;
  const entryBlocks =
    generatorBodyStart == null
      ? blocks
      : reachableBlocksFrom(functionValue, 0, new Set([generatorBodyStart]));
  const bodyBlocks =
    generatorBodyStart == null
      ? blocks
      : reachableBlocksFrom(functionValue, generatorBodyStart);
  const base: Omit<EmitState, "generator" | "lines"> = {
    ...includePropertiesWhen(() =>
      fragmentUnit == null ? undefined : { fragmentUnit },
    ),
    argumentSlotStart: baseRootCount,
    blockParameters: new Map(
      blocks.map((block) => [block.id, block.parameters ?? []]),
    ),
    completionSlotStart: baseRootCount + argumentSlots,
    completionTargets: savedCompletionTargets(functionValue),
    ...includePropertiesWhen(() => {
      if (functionValue.derivedThisBindingId == null) return undefined;
      return { derivedThisBindingId: functionValue.derivedThisBindingId };
    }),
    functionFrameCosts,
    nonStrictFunctionIds: nonStrictIds,
    environmentSlot,
    globalObjectBindingIds: new Set(
      globalObjectBindings.map((binding) => binding.id),
    ),
    globalFunctionBindingIds: new Set(
      globalObjectBindings
        .filter((binding) => binding.declaration === "function")
        .map((binding) => binding.id),
    ),
    activations,
    nextRecursiveTarget: 0,
    observeSpecialization,
    scalarKinds: new Map(),
    strict: functionValue.strict === true,
    usesAbrupt: false,
    usesCompletion: false,
    functionId: functionValue.id,
  };
  const state: EmitState = {
    ...base,
    blockParameters: new Map(
      (generatorBodyStart == null ? blocks : entryBlocks).map((block) => [
        block.id,
        block.parameters ?? [],
      ]),
    ),
    generator: false,
    ...includePropertiesWhen(() => {
      if (generatorBodyStart == null) return undefined;
      return {
        generatorBodyStart,
      };
    }),
    lines: [],
  };
  state.usesAbrupt = fragmentUnit == null || functionValue.id >= 0;
  if (needsThisBinding(functionValue)) {
    // OrdinaryCallBindThis precedes parameter evaluation. Keep its one
    // result rooted even when no MIR this read is live. An arrow receives
    // its already-bound lexical receiver, which ToObject preserves.
    // The initial generator frame has one slot; generator_create transfers
    // this value into the traced suspension record before that slot changes.
    location(state, functionValue.range);
    line(state, "result = oseo_this_value(context, receiver);");
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(
      state,
      `roots[${generator ? 0 : functionRootCount - 1}] = result.value;`,
    );
    line(state, "receiver = result.value;");
  }
  if (generator) {
    line(
      state,
      renderC(emittedC.function.resultAssignOseoGeneratorCreateContext) +
        renderC(
          emittedC.common.sourcePositionSuffix,
          functionRootCount,
          completionSlots,
        ),
    );
    line(
      state,
      renderC(emittedC.function.frameSlotsAssignResultValueStatement),
    );
    line(state, renderC(emittedC.common.gotoAbruptUnlessNormal));
    line(
      state,
      renderC(emittedC.function.rootsAssignOseoGeneratorSlotsFrameSlots),
    );
  }
  emitPrologue(
    state,
    functionValue,
    bindingIdValues,
    totalBindingCount,
    temporarySlot,
    unresolvableGlobals,
    globalLexicalNames,
    globalObjectBindings,
  );
  if (generator) {
    if (generatorBodyStart == null) {
      line(
        state,
        renderC(emittedC.function.resultAssignOseoResultOseoStatusNormal),
      );
    } else {
      emitBlocks(state, entryBlocks, new Map<number, ResumePoint>());
    }
  } else {
    emitBlocks(state, blocks, new Map<number, ResumePoint>());
  }
  if (state.usesAbrupt) {
    line(state, renderC(emittedC.common.abruptLabel));
    for (const { release, variable } of activations) {
      line(state, `${release}(&${variable});`);
    }
    line(state, renderC(emittedC.function.oseoRootsReleaseContextAddressFrame));
    line(state, renderC(emittedC.common.returnResult));
  }
  const id = functionValue.id < 0 ? scriptName : String(functionValue.id);
  const charge = functionFrameCosts.get(functionValue.id)!;
  const frameCost =
    functionValue.id < 0
      ? `${charge}u`
      : `OSEO_CALLABLE_FRAME_COST(${charge}u)`;
  const frameGuard = nativeFrameGuard(frameCost, [
    "callee",
    "receiver",
    "argument_count",
    "arguments",
    "new_target",
  ]);
  const ownerUnit = units?.assign(4096) ?? 0;
  const bounded = boundBody(
    state.lines,
    `oseo_body_${id}`,
    frameCost,
    false,
    state.usesCompletion,
    units,
    ownerUnit,
    activations,
  );
  const entrySource =
    renderC(emittedC.function.staticOseoResultOseoFunctionLine, id) +
    renderC(emittedC.common.oseoContextPointerContextLine) +
    renderC(emittedC.function.oseoValueCalleeLine) +
    renderC(emittedC.function.oseoValueReceiverLine) +
    renderC(emittedC.function.sizeTArgumentCountLine) +
    renderC(emittedC.function.constOseoValuePointerArgumentsLine) +
    renderC(emittedC.function.oseoValueNewTargetLine) +
    renderC(emittedC.common.functionBodyOpenLine) +
    frameGuard +
    renderC(emittedC.function.oseoRootFrameFrameAssignNullNullULine) +
    renderC(emittedC.function.oseoValuePointerRootsLine) +
    renderC(emittedC.common.oseoResultResultLine) +
    completionDeclaration(state, completionSlots) +
    renderC(emittedC.common.voidCalleeLine) +
    renderC(emittedC.common.voidReceiverLine) +
    renderC(emittedC.function.voidArgumentCountLine) +
    renderC(emittedC.function.voidArgumentsLine) +
    renderC(emittedC.function.voidNewTargetLine) +
    renderC(emittedC.function.resultAssignOseoRootsAllocate) +
    renderC(
      emittedC.function.contextAddressFrameULine,
      generator ? 1 : functionRootCount,
    ) +
    renderC(emittedC.function.ifResultStatusNotEqualOseoStatusNormal) +
    renderC(emittedC.function.rootsAssignFrameSlotsLine) +
    (bounded == null
      ? activations
          .map(({ type, variable }) => `    ${type} ${variable} = {0};\n`)
          .join("")
      : "") +
    renderC(
      emittedC.common.valueThenNewline,
      bounded?.execution ?? state.lines.join(renderC(emittedC.common.newline)),
    ) +
    "#endif\n" +
    renderC(emittedC.common.closeBlockLine);
  const entry =
    (bounded?.declarations ?? "") +
    (units == null ? entrySource : bodyUnit(entrySource, ownerUnit));
  if (!generator) return entry;
  return renderC(
    emittedC.function.newline,
    entry,
    emitGeneratorBody(
      functionValue,
      bodyBlocks,
      completionSlots,
      base,
      frameCost,
      units,
    ),
  );
}

function nonStrictFunctionIds(
  functions: readonly MirFunction[],
): ReadonlySet<number> {
  return new Set(
    functions.filter((fn) => fn.strict !== true).map((fn) => fn.id),
  );
}

function prototype(functionValue: MirFunction): string {
  const id =
    functionValue.id < 0
      ? renderC(emittedC.common.script)
      : String(functionValue.id);
  const entry =
    renderC(emittedC.prototype.staticOseoResultOseoFunction, id) +
    renderC(emittedC.prototype.oseoContextPointerOseoValueOseoValueSizeT) +
    renderC(emittedC.prototype.constOseoValuePointerOseoValueStatement);
  return functionValue.generator === true
    ? renderC(
        emittedC.prototype.staticOseoResult,
        entry,
        generatorBodyName(functionValue),
      ) + renderC(emittedC.prototype.oseoContextPointerOseoValueStatement)
    : entry;
}

/** Charge active continuation bodies, independently of their heap roots. */
function generatorDispatchCases(
  functions: readonly MirFunction[],
  functionFrameCosts: ReadonlyMap<number, number>,
): string {
  return functions
    .filter((fn) => fn.generator === true)
    .map((fn) => {
      const count = functionFrameCosts.get(fn.id);
      if (count == null) {
        throw new Error(`MIR function '${fn.name}' has no root frame layout.`);
      }
      return renderC(
        emittedC.generatorDispatcher.caseClause,
        fn.id,
        count,
        generatorBodyName(fn),
        count,
      );
    })
    .join(renderC(emittedC.common.newline));
}

/** Route a resumed generator to the body code its function identity owns. */
function emitGeneratorDispatcher(
  functions: readonly MirFunction[],
  functionFrameCosts: ReadonlyMap<number, number>,
): string | undefined {
  const cases = generatorDispatchCases(functions, functionFrameCosts);
  if (cases === "") return undefined;
  return renderC(emittedC.generatorDispatcher.source, cases);
}

function emitFunctionDispatcher(
  functions: readonly MirFunction[],
  functionFrameCosts: ReadonlyMap<number, number>,
): string {
  const cases: string[] = [];
  for (const functionValue of functions) {
    const count = functionFrameCosts.get(functionValue.id);
    if (count == null) {
      throw new Error(
        `MIR function '${functionValue.name}' has no root frame layout.`,
      );
    }
    cases.push(
      renderC(
        emittedC.functionDispatcher.caseClause,
        functionValue.id,
        count,
        functionValue.id,
        count,
      ),
    );
  }
  const casesSection =
    cases.length === 0
      ? renderC(emittedC.common.empty)
      : renderC(
          emittedC.common.valueThenNewline,
          cases.join(renderC(emittedC.common.newline)),
        );
  return renderC(emittedC.functionDispatcher.source, casesSection);
}

/** Deterministic C11 lowering whose only semantic input is MIR. */
/*
 * The static agent program table of a main program compiled for the
 * test262 host: each template's UTF-16 literal runs, and the entry each
 * agent unit defines. C has no empty array, so an empty run is one unit
 * with a recorded length of zero.
 */
function emitAgentTables(agents: readonly MirAgentTemplate[]): string {
  const newline = renderC(emittedC.common.newline);
  let text = newline;
  const entries: string[] = [];
  for (const [index, agent] of agents.entries()) {
    text += renderC(emittedC.agent.entryPrototype, index);
    const segments: string[] = [];
    for (const [position, segment] of agent.segments.entries()) {
      const units: number[] = [];
      for (let unit = 0; unit < segment.length; unit += 1) {
        units.push(segment.charCodeAt(unit));
      }
      text += renderC(
        emittedC.agent.segmentUnits,
        index,
        position,
        units.length === 0 ? "0" : units.join(", "),
      );
      segments.push(
        renderC(emittedC.agent.segmentEntry, index, position, units.length),
      );
    }
    text += renderC(emittedC.agent.segmentTable, index, segments.join(", "));
    entries.push(
      renderC(
        emittedC.agent.programEntry,
        index,
        agent.segments.length,
        index,
        escapeCString(agent.sourceId),
        new TextEncoder().encode(agent.sourceId).length,
      ),
    );
  }
  if (entries.length > 0) {
    text += renderC(emittedC.agent.programTable, entries.join(", "));
  }
  return text;
}

/** Keep standalone C emission while selecting bounded native build units. */
function nativeSource(
  source: string,
  sourceName: string,
  units?: BodyUnits,
): EmittedNativeSource {
  source = emittedCNotice + source;
  if (units == null) return { source, sourceName };
  source = replaceSyntax(
    source,
    /\bstatic\s+(?=OseoResult\s+oseo_(?:function|generator_body)_)/gu,
    () => "",
  );
  const prefix = sourceName.replace(/[^a-zA-Z0-9]/gu, "_");
  source = replaceSyntax(
    source,
    new RegExp(
      "\\b(oseo_(?:function_(?:\\d+|script|instantiate|evaluate)|" +
        "generator_body_\\d+[a-zA-Z0-9_]*|body_[a-zA-Z0-9_]+))\\b",
      "gu",
    ),
    (identifier) => `${prefix}_${identifier}`,
  );
  source =
    source.replace(
      new RegExp(
        String.raw`\n(int main\(int argc, char \*\*argv\)|` +
          String.raw`OseoResult oseo_agent_program_\d+\()`,
        "u",
      ),
      "\n#if !defined(OSEO_C_BODY_UNIT) || OSEO_C_BODY_UNIT == 0\n$1",
    ) + "\n#endif\n";
  const compilationUnits = Array.from(
    { length: units.count + 1 },
    (_, unit) => ({
      source:
        emittedCNotice +
        `#define OSEO_C_BODY_UNIT ${unit}\n#include "${sourceName}"\n`,
      sourceName: `${sourceName.slice(0, -2)}-unit-${unit}.c`,
    }),
  );
  return { source, sourceName, compilationUnits };
}

/** Immutable source table; callbacks share the complete function dispatcher. */
function emitHostScriptTables(
  scripts: readonly MirHostScript[],
  costs: ReadonlyMap<number, number>,
): string {
  if (scripts.length === 0) return "";
  const lines: string[] = [];
  const entries = scripts.map((script, index) => {
    const units = utf16Units(script.source);
    lines.push(
      `static const uint16_t host_source_${index}[] = {` +
        (units.length === 0 ? "0" : units.join(", ")) +
        "};",
    );
    return (
      `{host_source_${index}, ${units.length}u, ` +
      (script.functionId == null
        ? "NULL, 0u, "
        : `oseo_function_${script.functionId}, ` +
          `OSEO_CALLABLE_FRAME_COST(${costs.get(script.functionId)}u), `) +
      `${script.error === "syntax" ? "true" : "false"}, ` +
      `${
        script.message == null ? "NULL" : `"${escapeCString(script.message)}"`
      }}`
    );
  });
  lines.push(
    "static const OseoHostScript oseo_host_scripts[] = {" +
      entries.join(",\n") +
      "};\n",
  );
  return lines.join("\n");
}

/**
 * The generated setup line that selects the observe rejection policy, or
 * nothing. Ordinary programs carry no policy field, so their emitted C is
 * unchanged and their context keeps the runtime's fatal default.
 */
function unhandledRejectionPolicySetup(program: MirProgram): string {
  return program.unhandledRejectionPolicy === "observe"
    ? "    context.unhandled_rejection_policy =\n" +
        "        OSEO_UNHANDLED_REJECTION_OBSERVE;\n"
    : "";
}

export const cBackend: NativeBackend = {
  emit(input) {
    const originalFunctions = reachableFunctions(input);
    const declaredFunctions = originalFunctions.map(compactRootIds);
    const script = compactRootIds(
      input.test262Host == null
        ? input.script
        : {
            ...input.script,
            hostScript: {
              lexical: input.globalLexicalNames ?? [],
              objects: input.globalObjectBindings,
            },
          },
    );
    const functions = [...declaredFunctions, script];
    const operationCount = functions.reduce(
      (count, fn) =>
        count +
        fn.blocks.reduce((sum, block) => sum + block.operations.length, 0),
      0,
    );
    const units = operationCount > 2048 ? new BodyUnits() : undefined;
    const globalLexicalNames = input.globalLexicalNames ?? [];
    const globalObjectBindings = [
      ...input.globalObjectBindings,
      ...(input.hostObjectBindings ?? []),
    ];
    // Native-stack charges remain separate from dense heap root layouts.
    // Non-recursive scripts also retain expression temporaries on the stack.
    const functionFrameCosts = new Map([
      ...originalFunctions.map((fn) => [fn.id, rootCount(fn)] as const),
      [input.script.id, scriptFrameCost(input.script)],
    ]);
    const scriptRootCount = functionFrameCosts.get(input.script.id);
    if (scriptRootCount == null) {
      throw new Error("MIR script has no root frame layout.");
    }
    let totalBindingCount = 0;
    for (const functionValue of functions) {
      for (const bindingId of functionValue.localBindingIds ?? []) {
        totalBindingCount = Math.max(totalBindingCount, bindingId + 1);
      }
      for (const parameter of functionValue.parameters) {
        totalBindingCount = Math.max(
          totalBindingCount,
          parameter.bindingId + 1,
        );
      }
      // A class-scope name binding creates its cell where the class
      // expression evaluates rather than in a declaration prologue, so
      // the environment must still reserve its slot.
      for (const block of functionValue.blocks) {
        for (const operation of block.operations) {
          if (operation.bindingId == null) continue;
          totalBindingCount = Math.max(
            totalBindingCount,
            operation.bindingId + 1,
          );
        }
      }
    }
    for (const binding of input.globalBindings) {
      totalBindingCount = Math.max(totalBindingCount, binding.id + 1);
    }
    for (const binding of globalObjectBindings) {
      totalBindingCount = Math.max(totalBindingCount, binding.id + 1);
    }
    // A hidden fallback binding stands for one unresolvable global
    // reference, so its cell reports that ReferenceError instead of
    // holding a value the program could ever read.
    const unresolvableGlobals = new Map(
      input.globalBindings
        .filter((binding) => binding.unresolvableName != null)
        .map((binding) => [binding.id, binding.unresolvableName ?? ""]),
    );
    const declarations = functions
      .map(prototype)
      .join(renderC(emittedC.common.newline));
    const dispatcherSource = emitFunctionDispatcher(
      declaredFunctions,
      functionFrameCosts,
    );
    const dispatcher =
      units == null ? dispatcherSource : bodyUnit(dispatcherSource, 0);
    const generatorDispatcher = emitGeneratorDispatcher(
      declaredFunctions,
      functionFrameCosts,
    );
    const functionReferences = declaredFunctions
      .map((functionValue) =>
        renderC(emittedC.program.voidOseoFunctionStatement, functionValue.id),
      )
      .join(renderC(emittedC.common.newline));
    const definitions = functions
      .map((functionValue) =>
        emitFunction(
          functionValue,
          functionFrameCosts,
          totalBindingCount,
          input.observeSpecialization === true,
          unresolvableGlobals,
          globalLexicalNames,
          globalObjectBindings,
          undefined,
          "script",
          units,
          nonStrictFunctionIds(originalFunctions),
        ),
      )
      .join(renderC(emittedC.common.newline));
    const sourceId = escapeCString(input.sourceId);
    const sourceIdByteLength = new TextEncoder().encode(input.sourceId).length;
    const empty = renderC(emittedC.common.empty);
    const functionEntryType = declaredFunctions.some(hasSelfCall)
      ? renderC(emittedC.program.typedefOseoResultPointerOseoFunctionEntry) +
        renderC(emittedC.program.oseoContextPointerOseoValueOseoValueSizeT) +
        renderC(emittedC.program.constOseoValuePointerOseoValueLine)
      : empty;
    const generatorDispatcherSection =
      generatorDispatcher == null
        ? empty
        : renderC(
            emittedC.common.valueThenBlankLine,
            units == null
              ? generatorDispatcher
              : bodyUnit(generatorDispatcher, 0),
          );
    const generatorRegistration =
      generatorDispatcher == null
        ? empty
        : renderC(emittedC.program.oseoContextSetGeneratorDispatcherLine) +
          renderC(emittedC.program.addressContextOseoDispatchGeneratorLine);
    const specializationObservation =
      input.observeSpecialization === true
        ? renderC(emittedC.program.contextObserveSpecializationAssignTrueLine)
        : empty;
    const observations =
      input.observeSpecialization === true
        ? renderC(emittedC.program.oseoContextPrintObservationsAddressContext)
        : empty;
    if (input.agentProgram != null) {
      const agentGeneratorRegistration =
        generatorDispatcher == null
          ? empty
          : renderC(emittedC.agent.generatorRegistrationLine);
      return nativeSource(
        renderC(
          emittedC.agent.source,
          functionEntryType,
          declarations,
          dispatcher,
          generatorDispatcherSection,
          definitions,
          input.agentProgram,
          functionReferences,
          functionReferences === empty
            ? empty
            : renderC(emittedC.common.newline),
          agentGeneratorRegistration,
          scriptRootCount,
          scriptRootCount,
        ),
        `agent-${input.agentProgram}.c`,
        units,
      );
    }
    const host = input.test262Host;
    const scriptTables =
      host == null
        ? empty
        : emitHostScriptTables(host.scripts ?? [], functionFrameCosts);
    const hostTables =
      host == null ? empty : emitAgentTables(host.agents) + scriptTables;
    const scriptInstall =
      host == null
        ? empty
        : `    context.host_scripts = ${
            host.scripts?.length ? "oseo_host_scripts" : "NULL"
          };\n` +
          `    context.host_script_count = ${host.scripts?.length ?? 0}u;\n`;
    // Set before the host installs, which copies it to the agent cluster.
    const rejectionPolicy = unhandledRejectionPolicySetup(input);
    const hostInstall =
      host == null
        ? empty
        : `    context.agent_can_block = ${
            host.mainAgentCanBlock !== false
          };\n` +
          renderC(
            emittedC.agent.installLine,
            host.agents.length === 0
              ? renderC(emittedC.agent.noProgramsValue)
              : renderC(emittedC.agent.programsValue),
            host.agents.length,
          );
    return nativeSource(
      renderC(
        emittedC.program.source,
        functionEntryType,
        declarations,
        dispatcher,
        generatorDispatcherSection,
        definitions + (units == null ? hostTables : bodyUnit(hostTables, 0)),
        functionReferences,
        functionReferences === empty ? empty : renderC(emittedC.common.newline),
        sourceId,
        sourceIdByteLength,
        generatorRegistration,
        specializationObservation +
          rejectionPolicy +
          scriptInstall +
          hostInstall,
        scriptRootCount,
        scriptRootCount,
        observations,
      ),
      "generated.c",
      units,
    );
  },
};

/**
 * What a private runtime entry unit exports. The composer admits the
 * program first; `emitPrivateRuntimeEntry` only rechecks the invariants its
 * C depends on and raises when one does not hold.
 */
export interface PrivateRuntimeEntryEmission {
  /** File-scope comment placed before the includes, without delimiters. */
  readonly provenance: string;
  /** External C symbol of the entry's call wrapper. */
  readonly symbol: string;
}

/**
 * Emit one runtime translation unit for a private entry: a strict Script
 * that declares exactly one ordinary function and nothing else. The
 * function body is the ordinary generated body, kept `static`, so it cannot
 * collide with a user translation unit's functions. The only external
 * symbol is the wrapper
 *
 *     OseoResult SYMBOL(OseoContext *, OseoValue receiver,
 *         size_t argument_count, const OseoValue *arguments);
 *
 * which a runtime caller invokes directly. It completes any call the body
 * leaves in tail position, so the caller always receives a finished result.
 * The wrapper gives the body a
 * fresh environment and a private function object that carries it. That
 * object never reaches user code: its code ID is `SIZE_MAX`, so a call
 * through the user program's dispatcher would report an unknown function
 * rather than run unrelated code.
 *
 * The body must not create functions or touch a binding outside its own
 * parameters and locals, because a private unit has neither the user
 * program's dispatcher nor its Script environment.
 */
export function emitPrivateRuntimeEntry(
  program: MirProgram,
  emission: PrivateRuntimeEntryEmission,
): string {
  if (!/^oseo_private_entry_[a-z0-9_]+$/u.test(emission.symbol)) {
    throw new Error(
      "A private runtime entry needs an oseo_private_entry_ symbol.",
    );
  }
  if (emission.provenance.includes("*/")) {
    throw new Error("Private runtime provenance cannot close its comment.");
  }
  const [entry, ...rest] = program.functions;
  if (
    entry == null ||
    rest.length > 0 ||
    entry.strict !== true ||
    entry.generator === true ||
    entry.asyncFunction === true ||
    entry.asyncGenerator === true ||
    entry.argumentsBindingId != null ||
    entry.derivedThisBindingId != null
  ) {
    throw new Error(
      "A private runtime entry must be exactly one strict ordinary function.",
    );
  }
  const owned = new Set([
    ...entry.parameters.map((parameter) => parameter.bindingId),
    ...(entry.localBindingIds ?? []),
  ]);
  let totalBindingCount = 0;
  for (const id of owned)
    totalBindingCount = Math.max(totalBindingCount, id + 1);
  for (const block of entry.blocks) {
    for (const operation of block.operations) {
      if (operation.bindingId == null) continue;
      if (!owned.has(operation.bindingId)) {
        throw new Error(
          "A private runtime entry may use only its own bindings.",
        );
      }
    }
  }
  const compact = compactRootIds(entry);
  const count = rootCount(entry);
  const counts = new Map([[entry.id, count]]);
  const definition = emitFunction(
    compact,
    counts,
    totalBindingCount,
    program.observeSpecialization,
    new Map(),
    [],
    [],
    undefined,
    undefined,
    undefined,
    new Set(),
  );
  const nameUnits = [...entry.name].flatMap((character) => {
    const point = character.codePointAt(0) ?? 0;
    if (point <= 0xffff) return [point];
    const offset = point - 0x10000;
    return [0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff)];
  });
  const cost = `OSEO_CALLABLE_FRAME_COST(${count + 2}u)`;
  const privateHeaders = new Set(
    usedPrivateIntrinsics(entry.blocks).map(({ module }) => module.header),
  );
  const privateIncludes = [...privateHeaders]
    .map((header) => `#include "${header}"\n`)
    .join("");
  return `${emittedCNotice}/* ${emission.provenance} */
#include "oseo_runtime.h"
${privateIncludes}
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

${prototype(compact)}
OseoResult ${emission.symbol}(OseoContext *context, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments);

${definition}
OseoResult ${emission.symbol}(OseoContext *context, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments) {
    static const uint16_t name_units[] = {${nameUnits.join(", ")}};
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_frame_enter(context, ${cost});
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_roots_allocate(context, &frame, 2u);
    if (result.status != OSEO_STATUS_NORMAL) goto leave;
    result = oseo_environment_create(context, ${totalBindingCount}u);
    frame.slots[0] = result.value;
    if (result.status != OSEO_STATUS_NORMAL) goto release;
    result = oseo_function_create(context, SIZE_MAX, frame.slots[0],
        name_units, ${nameUnits.length}u, ${entry.parameterCount}u,
        OSEO_FUNCTION_ORDINARY, oseo_undefined(), oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE);
    frame.slots[1] = result.value;
    if (result.status != OSEO_STATUS_NORMAL) goto release;
    result = oseo_function_${compact.id}(context, frame.slots[1], receiver,
        argument_count, arguments, oseo_undefined());
    release:
    oseo_roots_release(context, &frame);
    leave:
    oseo_frame_leave(context, ${cost});
    /* The entry's frame is gone, so a call it left in tail position runs
     * here, as the enclosing trampoline would run it. */
    return oseo_call_complete(context, result);
}
`;
}

/** Logical assembled-source coordinates supplied by the composing caller. */
export interface FragmentSourceMap {
  readonly sourceId: string;
  /** Added to each fragment-local line, including any strict directive. */
  readonly harnessLineOffset: number;
  readonly bodyLineOffset: number;
}

/** Three translation units linked with one runtime and no cross-unit LTO. */
export interface EmittedScriptFragments {
  readonly harness: EmittedNativeSource;
  readonly body: EmittedNativeSource;
  readonly launcher: EmittedNativeSource;
}

const fragmentIncludes = `#include "oseo_runtime.h"
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
void oseo_fragment_location(OseoContext *, unsigned, size_t, size_t);
`;
const fragmentCallParameters = `OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t argument_count,
    const OseoValue *arguments, OseoValue new_target`;
const fragmentCallArguments = `context, callee, receiver, argument_count,
            arguments, new_target`;

function emitFragmentUnit(
  fragment: ScriptFragment,
  unit: "harness" | "case",
  globalObjects: readonly MirGlobalObjectBinding[],
): string {
  const phases = lowerFragmentPhases(fragment);
  const functions = fragment.mir.functions.map(compactRootIds);
  const counts = new Map(
    fragment.mir.functions.map((fn) => [fn.id, rootCount(fn)]),
  );
  const nonStrict = nonStrictFunctionIds(fragment.mir.functions);
  const definitions = functions.map((fn) =>
    emitFunction(
      fn,
      counts,
      fragment.nextBindingId,
      fragment.mir.observeSpecialization,
      new Map(),
      [],
      globalObjects,
      unit,
      undefined,
      undefined,
      nonStrict,
    ),
  );
  const entries = phases.map((phase, index) => {
    const name = index === 0 ? "instantiate" : "evaluate";
    const script = compactRootIds(phase.script);
    const count = scriptFrameCost(phase.script);
    const phaseCounts = new Map([...counts, [-1, count]]);
    return (
      emitFunction(
        script,
        phaseCounts,
        fragment.nextBindingId,
        fragment.mir.observeSpecialization,
        new Map(),
        [],
        globalObjects,
        unit,
        name,
        undefined,
        nonStrict,
      ) +
      `
OseoResult oseo_${unit}_${name}(OseoContext *context,
    OseoValue environment) {
    OseoResult result = oseo_frame_enter(context, ${count}u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_function_${name}(context, environment,
        oseo_undefined(), 0u, NULL, oseo_undefined());
    oseo_frame_leave(context, ${count}u);
    return result;
}
`
    );
  });
  const cases = functions
    .map((fn) =>
      renderC(
        emittedC.functionDispatcher.caseClause,
        fn.id,
        counts.get(fn.id)!,
        fn.id,
        counts.get(fn.id)!,
      ),
    )
    .join("\n");
  const generatorCases = generatorDispatchCases(functions, counts);
  return (
    emittedCNotice +
    fragmentIncludes +
    `
typedef OseoResult (*OseoFunctionEntry)(OseoContext *, OseoValue,
    OseoValue, size_t, const OseoValue *, OseoValue);
${functions.map(prototype).join("\n")}
${definitions.join("\n")}
${entries.join("\n")}
OseoResult oseo_${unit}_dispatch(size_t code_id,
    ${fragmentCallParameters}) {
    OseoResult result;
    (void)result; (void)callee; (void)receiver;
    (void)argument_count; (void)arguments; (void)new_target;
    switch (code_id) {
${cases}
    default: return oseo_unknown_function(context, code_id);
    }
}
OseoResult oseo_${unit}_resume(size_t code_id,
    OseoContext *context, OseoValue generator) {
    OseoResult result;
    (void)result; (void)generator;
    switch (code_id) {
${generatorCases}
    default: return oseo_unknown_function(context, code_id);
    }
}
`
  );
}

/**
 * Emit the opt-in fragment ABI. The caller must retain whole-Script fallback
 * and provide offsets for the exact source assembly it admitted.
 */
export function emitScriptFragments(
  harness: HarnessFragment,
  body: ScriptFragment,
  mapping: FragmentSourceMap,
): EmittedScriptFragments {
  if (
    harness.abi !== scriptFragmentAbi ||
    ![
      harness.nextBindingId,
      body.nextBindingId,
      harness.nextFunctionId,
      body.nextFunctionId,
    ].every(
      (value) =>
        Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    ) ||
    body.nextBindingId < harness.nextBindingId ||
    body.nextFunctionId < harness.nextFunctionId ||
    body.mir.functions.some((fn) => fn.id < harness.nextFunctionId) ||
    ![mapping.harnessLineOffset, mapping.bodyLineOffset].every(
      Number.isSafeInteger,
    )
  ) {
    throw new Error("Invalid fragment ABI limits or source mapping.");
  }
  const functions = [...harness.mir.functions, ...body.mir.functions];
  const globals = [
    ...harness.mir.globalObjectBindings,
    ...body.mir.globalObjectBindings,
  ];
  const remap = (range: SourceRange, offset: number): SourceRange => ({
    ...range,
    sourceId: mapping.sourceId,
    start: { ...range.start, line: range.start.line + offset },
    end: { ...range.end, line: range.end.line + offset },
  });
  const fragments = [harness, body];
  const offsets = [mapping.harnessLineOffset, mapping.bodyLineOffset];
  const lexical = fragments.flatMap((fragment, index) =>
    (fragment.mir.globalLexicalNames ?? []).map((entry) => ({
      name: entry.name,
      range: remap(entry.range, offsets[index]!),
    })),
  );
  // Whole-Script instantiation binds the Annex B.3.2.2 names first, then
  // every function property, then the vars. Concatenating the already
  // partitioned tables would interleave these kinds.
  const objectBindings = (["annexb", "function", "var"] as const).flatMap(
    (kind) =>
      fragments.flatMap((fragment, index) =>
        fragment.mir.globalObjectBindings
          .filter((entry) => entry.declaration === kind)
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            declaration: entry.declaration,
            range: remap(entry.range, offsets[index]!),
          })),
      ),
  );
  const lines: string[] = [];
  emitGlobalObject({ lines, environmentSlot: 0 }, lexical, objectBindings);
  const cells = [
    ...new Set(
      fragments.flatMap(
        (fragment) => fragment.mir.script.localBindingIds ?? [],
      ),
    ),
  ];
  // The launcher owns every Script cell, so it also creates the hidden
  // cells that report an unresolvable reference, exactly as the
  // whole-Script prologue does.
  const unresolvableGlobals = new Map(
    fragments.flatMap((fragment) =>
      fragment.mir.globalBindings.flatMap((binding) =>
        binding.unresolvableName == null
          ? []
          : [[binding.id, binding.unresolvableName] as const],
      ),
    ),
  );
  const declarations = ["harness", "case"]
    .map(
      (unit) => `
OseoResult oseo_${unit}_instantiate(OseoContext *, OseoValue);
OseoResult oseo_${unit}_evaluate(OseoContext *, OseoValue);
OseoResult oseo_${unit}_dispatch(size_t, ${fragmentCallParameters});
OseoResult oseo_${unit}_resume(size_t, OseoContext *, OseoValue);
`,
    )
    .join("\n");
  const dispatcher = `
static OseoResult oseo_dispatch_function(${fragmentCallParameters}) {
    size_t code_id = 0u;
    OseoResult result = oseo_function_code_id(context, callee, &code_id);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    ${
      harness.nextFunctionId === 0
        ? `return oseo_case_dispatch(code_id, ${fragmentCallArguments});`
        : `return code_id < ${harness.nextFunctionId}u
        ? oseo_harness_dispatch(code_id, ${fragmentCallArguments})
        : oseo_case_dispatch(code_id, ${fragmentCallArguments});`
    }
}
static OseoResult oseo_dispatch_generator(OseoContext *context,
    OseoValue generator) {
    size_t code_id = 0u;
    OseoResult result = oseo_function_code_id(context,
        oseo_generator_callee(generator), &code_id);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    ${
      harness.nextFunctionId === 0
        ? "return oseo_case_resume(code_id, context, generator);"
        : `return code_id < ${harness.nextFunctionId}u
        ? oseo_harness_resume(code_id, context, generator)
        : oseo_case_resume(code_id, context, generator);`
    }
}
`;
  const sourceId = escapeCString(mapping.sourceId);
  const sourceLength = new TextEncoder().encode(mapping.sourceId).length;
  const script = `
const size_t oseo_fragment_binding_count = ${body.nextBindingId}u;
void oseo_fragment_location(OseoContext *context, unsigned unit,
    size_t line, size_t column) {
    ptrdiff_t offset = unit == 0u ? ${mapping.harnessLineOffset}
        : ${mapping.bodyLineOffset};
    oseo_context_source_location(context, "${sourceId}", ${sourceLength}u,
        (size_t)((ptrdiff_t)line + offset), column);
}
static OseoResult oseo_function_script(${fragmentCallParameters}) {
    OseoRootFrame frame = {NULL, NULL, 0u};
    OseoResult result = oseo_roots_allocate(context, &frame, 2u);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OseoValue *roots = frame.slots;
    (void)callee; (void)receiver; (void)argument_count;
    (void)arguments; (void)new_target;
    result = oseo_environment_create(context, oseo_fragment_binding_count);
    roots[0] = result.value;
    if (result.status != OSEO_STATUS_NORMAL) goto abrupt;
${cells
  .map((id) => {
    const unresolvable = unresolvableGlobals.get(id);
    return `    ${
      unresolvable == null
        ? renderC(emittedC.common.resultAssignOseoCellCreateContextOseo)
        : renderC(
            emittedC.prologue.resultAssignOseoUnresolvableCellCreate,
            escapeCString(unresolvableReferenceMessage(unresolvable)),
          )
    }
    roots[1] = result.value;
    if (result.status != OSEO_STATUS_NORMAL) goto abrupt;
    result = oseo_environment_set(context, roots[0], ${id}u, roots[1]);
    if (result.status != OSEO_STATUS_NORMAL) goto abrupt;`;
  })
  .join("\n")}
${lines.join("\n")}
${[
  "harness_instantiate",
  "case_instantiate",
  "harness_evaluate",
  "case_evaluate",
]
  .map(
    (entry) =>
      `    result = oseo_${entry}(context, roots[0]);
    if (result.status != OSEO_STATUS_NORMAL) goto abrupt;`,
  )
  .join("\n")}
    abrupt:
    oseo_roots_release(context, &frame);
    return result;
}
`;
  // Retain the existing entry task/event loop and observation contract.
  const launcher = renderC(
    emittedC.program.source,
    "",
    declarations,
    dispatcher,
    "",
    script,
    "",
    "",
    sourceId,
    sourceLength,
    "    oseo_context_set_generator_dispatcher(\n" +
      "        &context, oseo_dispatch_generator);\n",
    (harness.mir.observeSpecialization
      ? "    context.observe_specialization = true;\n"
      : "") + unhandledRejectionPolicySetup(harness.mir),
    2,
    2,
    harness.mir.observeSpecialization
      ? "    oseo_context_print_observations(&context);\n"
      : "",
  );
  // IDs are compiler-owned, so reject mismatched independently prepared inputs.
  if (
    functions.some((fn, index) =>
      functions.some(
        (other, otherIndex) => index !== otherIndex && fn.id === other.id,
      ),
    )
  ) {
    throw new Error("Fragment function IDs overlap.");
  }
  return {
    harness: {
      source: emitFragmentUnit(
        harness,
        "harness",
        harness.mir.globalObjectBindings,
      ),
      sourceName: "harness.c",
    },
    body: {
      source: emitFragmentUnit(body, "case", globals),
      sourceName: "case.c",
    },
    launcher: { source: emittedCNotice + launcher, sourceName: "launcher.c" },
  };
}

export { emitFfiAdapter, type FfiAdapterSource } from "./internal-ffi.ts";
export { emitFfiArena } from "./ffi/arena.ts";
export { emitFfiTables } from "./ffi/static-table.ts";
export { emitFfiHooks, ffiHookName, type FfiHookedEntry } from "./ffi/hook.ts";
export { emitFfiRecords } from "./ffi/record.ts";

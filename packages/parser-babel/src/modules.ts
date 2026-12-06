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
  ModuleFrontendResult,
  ModuleSourceObserver,
  SourceInput,
  SyntaxExportEntry,
  SyntaxImportEntry,
  SyntaxImportAttribute,
  SyntaxModuleSpecifier,
  SyntaxModule,
  SyntaxFunction,
  SyntaxProgram,
  SyntaxStatement,
} from "@oseo/compiler";
import {
  node,
  nodes,
  isString,
  type BabelNode,
  type ConvertContext,
  type ConvertOptions,
  type ParserError,
} from "./babel.ts";
import { classStaticKeywordDiagnostics } from "./class-static-keyword.ts";
import {
  classExpression,
  expression,
  functionDeclaration,
  hoistedVarDeclarations,
  identifierName,
  moduleName,
  moduleSpecifier,
  patternNames,
  rawPatternNames,
  statement,
  varScopedFunctionNames,
} from "./convert.ts";
import {
  newImportCallDiagnostics,
  unhandledParserDiagnostics,
} from "./import-call-early-errors.ts";
import { collectImportCalls } from "./import-calls.ts";
import { eraseTypeSyntax } from "./erasable.ts";
import {
  createSourceIndex,
  errorOffset,
  location,
  unsupported,
} from "./locations.ts";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

export function exportForDeclaration(
  declaration: SyntaxFunction | SyntaxStatement,
): readonly SyntaxExportEntry[] | undefined {
  // A lexical declaration list exports every name it binds, in
  // declarator order, because ExportedNames of an ExportDeclaration is
  // the BoundNames of its whole declaration.
  if (declaration.kind === "declaration-list") {
    const entries: SyntaxExportEntry[] = [];
    for (const declarator of declaration.declarations) {
      const declaratorEntries = exportForDeclaration(declarator);
      if (declaratorEntries == null) return undefined;
      entries.push(...declaratorEntries);
    }
    return entries;
  }
  if (
    declaration.kind === "binding-pattern" &&
    declaration.declarationKind !== "var"
  ) {
    return patternNames(declaration.pattern).map((name) => ({
      exportedName: name,
      kind: "local",
      localName: name,
      range: declaration.range,
    }));
  }
  if (
    declaration.kind !== "const" &&
    declaration.kind !== "let" &&
    declaration.kind !== "function"
  ) {
    return undefined;
  }
  if (declaration.name == null) return undefined;
  return [
    {
      exportedName: declaration.name,
      kind: "local",
      localName: declaration.name,
      range: declaration.range,
    },
  ];
}

/**
 * Export every name a module `var` statement binds. ExportedNames of an
 * ExportDeclaration is the BoundNames of its VariableStatement, which
 * includes declarators without an initializer; the converted statement
 * keeps only the assignments, so the names come from the Babel node.
 */
function exportForVarDeclaration(
  context: ConvertContext,
  declaration: BabelNode,
): readonly SyntaxExportEntry[] {
  const entries: SyntaxExportEntry[] = [];
  for (const declarator of nodes(declaration.declarations)) {
    const target = node(declarator.id);
    if (target == null) continue;
    for (const name of rawPatternNames(target)) {
      entries.push({
        ...location(context, declarator),
        exportedName: name,
        kind: "local",
        localName: name,
      });
    }
  }
  return entries;
}

/** Convert static request metadata before it leaves the parser boundary. */
function attributedSpecifier(
  context: ConvertContext,
  value: BabelNode,
): SyntaxModuleSpecifier | undefined {
  const specifier = moduleSpecifier(context, node(value.source));
  if (specifier == null) return undefined;
  const source = node(value.source);
  const suffix = context.input.source
    .slice(source?.end ?? 0, value.end ?? 0)
    .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\r\n\u2028\u2029]*/gu, "");
  if (nodes(value.attributes).length === 0 && !/\bwith\s*\{/u.test(suffix))
    return specifier;
  const attributes: SyntaxImportAttribute[] = [];
  for (const attribute of nodes(value.attributes)) {
    const keyNode = node(attribute.key);
    const key = keyNode == null ? undefined : moduleName(keyNode);
    const attributeValue = node(attribute.value)?.value;
    if (key == null || !isString(attributeValue)) {
      return unsupported(
        context,
        attribute,
        "Invalid static import attribute.",
      );
    }
    attributes.push({
      ...location(context, attribute),
      key,
      value: attributeValue,
    });
  }
  return { ...specifier, attributes };
}

export function moduleProgram(
  context: ConvertContext,
  file: BabelNode,
): SyntaxModule | undefined {
  const programNode = node(file.program) ?? file;
  const body: (SyntaxFunction | SyntaxStatement)[] = [];
  const exports: SyntaxExportEntry[] = [];
  const imports: SyntaxImportEntry[] = [];
  context.strictStack.push(true);
  const moduleItems = nodes(programNode.body);
  const hoisted = hoistedVarDeclarations(
    context,
    moduleItems,
    varScopedFunctionNames(moduleItems),
  );
  if (hoisted == null) {
    context.strictStack.pop();
    return undefined;
  }
  body.push(...hoisted);
  for (const item of nodes(programNode.body)) {
    if (item.type === "ImportDeclaration") {
      if (item.importKind === "type") {
        unsupported(context, item, "Type-only imports are outside M4.");
        break;
      }
      const specifier = attributedSpecifier(context, item);
      if (specifier == null) break;
      const rawSpecifiers = nodes(item.specifiers);
      if (rawSpecifiers.length === 0) {
        imports.push({
          ...location(context, item),
          importedName: undefined,
          localName: undefined,
          specifier,
        });
        continue;
      }
      for (const rawSpecifier of rawSpecifiers) {
        if (rawSpecifier.importKind === "type") {
          unsupported(
            context,
            rawSpecifier,
            "Type-only imports are outside M4.",
          );
          break;
        }
        const local = node(rawSpecifier.local);
        const localName = local == null ? undefined : identifierName(local);
        let importedName: string | undefined;
        let namespace = false;
        if (rawSpecifier.type === "ImportDefaultSpecifier") {
          importedName = "default";
        } else if (rawSpecifier.type === "ImportNamespaceSpecifier") {
          importedName = "*";
          namespace = true;
        } else if (rawSpecifier.type === "ImportSpecifier") {
          const imported = node(rawSpecifier.imported);
          importedName = imported == null ? undefined : moduleName(imported);
        }
        if (localName == null || importedName == null) {
          unsupported(context, rawSpecifier, "This import is unsupported.");
          break;
        }
        imports.push({
          ...location(context, rawSpecifier),
          importedName,
          localName,
          ...includePropertiesWhen(() =>
            namespace ? { namespace: true as const } : undefined,
          ),
          specifier,
        });
      }
      if (context.diagnostics.length > 0) break;
      continue;
    }
    if (item.type === "ExportAllDeclaration") {
      if (item.exportKind === "type") {
        unsupported(context, item, "Type-only exports are outside M4.");
        break;
      }
      const specifier = attributedSpecifier(context, item);
      if (specifier == null) break;
      const exported = node(item.exported);
      if (exported != null) {
        const exportedName = moduleName(exported);
        if (exportedName == null) {
          unsupported(context, item, "This export is unsupported.");
          break;
        }
        exports.push({
          ...location(context, item),
          exportedName,
          kind: "namespace",
          specifier,
        });
        continue;
      }
      exports.push({ ...location(context, item), kind: "star", specifier });
      continue;
    }
    if (item.type === "ExportNamedDeclaration") {
      if (item.exportKind === "type") {
        unsupported(context, item, "Type-only exports are outside M4.");
        break;
      }
      const sourceNode = node(item.source);
      const specifier =
        sourceNode == null ? undefined : attributedSpecifier(context, item);
      if (sourceNode != null && specifier == null) break;
      const declarationNode = node(item.declaration);
      if (declarationNode != null) {
        const converted =
          declarationNode.type === "FunctionDeclaration"
            ? functionDeclaration(context, declarationNode)
            : statement(context, declarationNode, false);
        if (converted == null) break;
        const exportEntries =
          declarationNode.type === "VariableDeclaration" &&
          declarationNode.kind === "var"
            ? exportForVarDeclaration(context, declarationNode)
            : exportForDeclaration(converted);
        if (exportEntries == null) {
          unsupported(context, declarationNode, "This export is unsupported.");
          break;
        }
        body.push(converted);
        exports.push(...exportEntries);
      }
      if (
        declarationNode == null &&
        specifier != null &&
        nodes(item.specifiers).length === 0
      ) {
        // An empty indirect export list contributes no export entry, but
        // its FromClause still joins the module's requested dependencies.
        imports.push({
          ...location(context, item),
          importedName: undefined,
          localName: undefined,
          specifier,
        });
        continue;
      }
      for (const rawSpecifier of nodes(item.specifiers)) {
        if (rawSpecifier.exportKind === "type") {
          unsupported(
            context,
            rawSpecifier,
            "Type-only exports are outside M4.",
          );
          break;
        }
        if (
          rawSpecifier.type === "ExportNamespaceSpecifier" &&
          specifier != null
        ) {
          const exported = node(rawSpecifier.exported);
          const exportedName =
            exported == null ? undefined : moduleName(exported);
          if (exportedName == null) {
            unsupported(context, rawSpecifier, "This export is unsupported.");
            break;
          }
          exports.push({
            ...location(context, item),
            exportedName,
            kind: "namespace",
            specifier,
          });
          continue;
        }
        if (rawSpecifier.type !== "ExportSpecifier") {
          unsupported(context, rawSpecifier, "This export is unsupported.");
          break;
        }
        const local = node(rawSpecifier.local);
        const exported = node(rawSpecifier.exported);
        const localName = local == null ? undefined : moduleName(local);
        const exportedName =
          exported == null ? undefined : moduleName(exported);
        if (localName == null || exportedName == null) {
          unsupported(context, rawSpecifier, "This export is unsupported.");
          break;
        }
        exports.push(
          specifier == null
            ? {
                ...location(context, rawSpecifier),
                exportedName,
                kind: "local",
                localName,
              }
            : {
                ...location(context, rawSpecifier),
                exportedName,
                importedName: localName,
                kind: "indirect",
                specifier,
              },
        );
      }
      if (context.diagnostics.length > 0) break;
      continue;
    }
    if (item.type === "ExportDefaultDeclaration") {
      const declarationNode = node(item.declaration);
      if (declarationNode == null) {
        unsupported(context, item);
        break;
      }
      if (declarationNode.type === "FunctionDeclaration") {
        const declaration = functionDeclaration(
          context,
          declarationNode,
          false,
        );
        if (declaration == null) break;
        if (declaration.name == null) {
          exports.push({
            ...location(context, item),
            declaration: { ...declaration, name: "default" },
            exportedName: "default",
            kind: "default",
          });
          continue;
        }
        body.push(declaration);
        exports.push({
          exportedName: "default",
          kind: "local",
          localName: declaration.name,
          range: declaration.range,
        });
        continue;
      }
      if (declarationNode.type === "ClassDeclaration") {
        const declaration = classExpression(context, declarationNode);
        if (declaration == null) break;
        if (declaration.kind !== "class") {
          unsupported(context, declarationNode, "This export is unsupported.");
          break;
        }
        if (declaration.nameBinding == null) {
          exports.push({
            ...location(context, item),
            declaration,
            exportedName: "default",
            kind: "default",
          });
          continue;
        }
        body.push({
          ...location(context, declarationNode),
          hint: undefined,
          initializer: declaration,
          kind: "let",
          name: declaration.nameBinding,
        });
        exports.push({
          exportedName: "default",
          kind: "local",
          localName: declaration.nameBinding,
          range: declaration.range,
        });
        continue;
      }
      const declaration = expression(context, declarationNode);
      if (declaration == null) break;
      exports.push({
        ...location(context, item),
        declaration,
        exportedName: "default",
        kind: "default",
      });
      continue;
    }
    const converted =
      item.type === "FunctionDeclaration"
        ? functionDeclaration(context, item)
        : statement(context, item, false);
    if (converted == null) break;
    body.push(converted);
  }
  context.strictStack.pop();
  if (context.diagnostics.length > 0) return undefined;
  // Duplicate exported names are an ECMAScript early error, so they are
  // reported as an entry parse failure rather than a link failure.
  const seenExports = new Set<string>();
  for (const entry of exports) {
    if (entry.kind === "star") continue;
    if (seenExports.has(entry.exportedName)) {
      context.diagnostics.push({
        byteRange: entry.byteRange ?? { end: 0, start: 0 },
        code: "OSEO0001",
        message: `Duplicate export '${entry.exportedName}'.`,
        range: entry.range,
        sourceId: context.input.sourceId,
      });
      return undefined;
    }
    seenExports.add(entry.exportedName);
  }
  return {
    ...location(context, programNode),
    body,
    exports,
    imports,
    kind: "module",
    sourceId: context.input.sourceId,
    varNames: hoisted.flatMap((declaration) =>
      declaration.kind === "let" ? [declaration.name] : [],
    ),
  };
}

/** Refuse statement forms that could disappear before HIR validation. */
function privateEntryStatementIssue(
  item: BabelNode | undefined,
): BabelNode | undefined {
  switch (item?.type) {
    case undefined:
    case "ExpressionStatement":
    case "ReturnStatement":
      return undefined;
    case "BlockStatement":
      for (const child of nodes(item.body)) {
        const issue = privateEntryStatementIssue(child);
        if (issue != null) return issue;
      }
      return undefined;
    case "IfStatement":
      return (
        privateEntryStatementIssue(node(item.consequent)) ??
        privateEntryStatementIssue(node(item.alternate))
      );
    case "WhileStatement":
      return privateEntryStatementIssue(node(item.body));
    case "VariableDeclaration":
      return item.declare !== true &&
        (item.kind === "const" || item.kind === "let")
        ? undefined
        : item;
    default:
      return item;
  }
}

/** Find module items that must survive the private entry's source check. */
function privateEntryIssue(file: BabelNode): BabelNode | undefined {
  const program = node(file.program) ?? file;
  const directive = nodes(program.directives)[0] ?? node(program.interpreter);
  if (directive != null) return directive;
  let found = false;
  for (const item of nodes(program.body)) {
    if (item.type === "ImportDeclaration") {
      if (item.importKind === "type") return item;
      const erasedSpecifier = nodes(item.specifiers).find(
        (specifier) => specifier.importKind === "type",
      );
      if (erasedSpecifier != null) return erasedSpecifier;
      continue;
    }
    const fn =
      item.type === "ExportNamedDeclaration"
        ? node(item.declaration)
        : undefined;
    if (found || fn?.type !== "FunctionDeclaration") return item;
    found = true;
    const body = node(fn.body);
    const issue =
      nodes(body?.directives)[0] ?? privateEntryStatementIssue(body);
    if (issue != null) return issue;
  }
  return undefined;
}

export function convertModule(
  input: SourceInput,
  file: BabelNode,
  options: ConvertOptions = {},
  observeSource?: ModuleSourceObserver,
): ModuleFrontendResult {
  const locations = createSourceIndex(input.source);
  const originalIssue =
    observeSource == null ? undefined : privateEntryIssue(file);
  const erased = eraseTypeSyntax(input, locations, file);
  let parserErrors: readonly ParserError[] = [];
  if (Array.isArray(file.errors)) {
    // SAFETY: Array.isArray establishes Babel's parser-error sequence.
    parserErrors = file.errors as readonly ParserError[];
  }
  // Type-only bindings may collide or be absent before erasure. The
  // stripped reparse still rejects surviving runtime binding errors.
  if (erased.source !== input.source) {
    parserErrors = parserErrors.filter(
      (error) =>
        error.reasonCode !== "VarRedeclaration" &&
        error.reasonCode !== "ModuleExportUndefined" &&
        !(
          error.reasonCode === "PatternIsOptional" &&
          erased.diagnostics.length === 0 &&
          erased.optionalPatternStarts.has(errorOffset(error))
        ) &&
        !(
          ["ImportInTSNamespace", "ExportInTSNamespace"].includes(
            error.reasonCode ?? "",
          ) && erased.ambientModuleStarts.has(errorOffset(error))
        ),
    );
  }
  const parserDiagnostics = unhandledParserDiagnostics(
    input,
    locations,
    file,
    parserErrors,
  );
  if (parserDiagnostics.length > 0) {
    return {
      diagnostics: parserDiagnostics,
      parsed: false,
      sourceId: input.sourceId,
    };
  }
  file = erased.file;
  if (erased.diagnostics.length > 0) {
    return {
      diagnostics: erased.diagnostics,
      parsed: false,
      sourceId: input.sourceId,
    };
  }
  const staticKeywordErrors = classStaticKeywordDiagnostics(
    input,
    locations,
    file,
  );
  if (staticKeywordErrors.length > 0) {
    return {
      diagnostics: staticKeywordErrors,
      parsed: false,
      sourceId: input.sourceId,
    };
  }
  const importCallErrors = newImportCallDiagnostics(input, locations, file);
  if (importCallErrors.length > 0) {
    return {
      diagnostics: importCallErrors,
      parsed: false,
      sourceId: input.sourceId,
    };
  }
  const context: ConvertContext = {
    diagnostics: [],
    input: { ...input, source: erased.source },
    sourceText: erased.sourceText,
    locations,
    receiverStack: [],
    regexpExtensions: options.regexpExtensions,
    regexpUnicodeData: options.regexpUnicodeData,
    staticSpecifierImports: options.staticSpecifierImports === true,
    strictStack: [],
    syntheticIndex: 0,
    thisModeStack: ["module"],
  };
  const converted = moduleProgram(context, file);
  if (converted == null || context.diagnostics.length > 0) {
    return {
      diagnostics: context.diagnostics,
      parsed: false,
      sourceId: input.sourceId,
    };
  }
  const module = withImportCalls(context, converted);
  if (observeSource != null) {
    const issue = originalIssue ?? privateEntryIssue(file);
    observeSource({
      source: input.source,
      module,
      privateEntryIssue: issue == null ? undefined : location(context, issue),
    });
  }
  return { diagnostics: [], module, parsed: true, sourceId: input.sourceId };
}

/** Attach the converted `import-call` sites, when there are any. */
export function withImportCalls<Syntax extends SyntaxModule | SyntaxProgram>(
  context: ConvertContext,
  syntax: Syntax,
): Syntax {
  if (!context.staticSpecifierImports) return syntax;
  const importCalls = collectImportCalls(syntax);
  return importCalls.length === 0 ? syntax : { ...syntax, importCalls };
}

/** Babel implementation of the owned Oseo source-frontend boundary. */

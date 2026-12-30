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

import {
  renderDiagnostic as renderSourceDiagnostic,
  type Diagnostic,
} from "./source.ts";

export type {
  FfiBinding,
  FfiHandle,
  FfiInteger,
  FfiOutput,
  FfiByteRange,
  FfiLeaseRange,
  FfiDeclaration,
  FfiParameter,
  FfiRangeAccess,
  RegisteredFfiModule,
} from "./internal-ffi.ts";
export { createFfiModuleLoader, ffiAdapterName } from "./internal-ffi.ts";
export {
  checkFfiApprovalGraph,
  ffiApprovalEdges,
} from "./ffi-approval-graph.ts";
export type {
  FfiApprovalDecision,
  FfiApprovalEdge,
  FfiApprovalEdges,
} from "./ffi-approval-graph.ts";
export type {
  PrivateIntrinsic,
  PrivateIntrinsicActivation,
  PrivateIntrinsicExport,
  PrivateIntrinsicModuleDefinition,
  PrivateIntrinsicModuleId,
  PrivateIntrinsicName,
  PrivateIntrinsicRegistration,
  RegisteredPrivateIntrinsicModule,
} from "./private-intrinsics.ts";
export {
  findPrivateIntrinsic,
  findPrivateIntrinsicModule,
  isPrivateIntrinsicModuleId,
  privateIntrinsicModuleLabel,
  privateIntrinsicModules,
  privateIntrinsicRegistrations,
  privateStringModuleId,
  trustsPrivateIntrinsicImporter,
} from "./private-intrinsics.ts";
export { admitsLeaseIntrinsic } from "./private-modules/lease.ts";
export type { DiagnosticCode } from "./source.ts";
export type { ByteRange } from "./source.ts";
export type { Position } from "./source.ts";
export type { SourceRange } from "./source.ts";
export type { Diagnostic } from "./source.ts";
export type { SourceInput } from "./source.ts";
export type {
  ModulePackageObservation,
  ModuleRequestSite,
  ModuleSelectionStep,
  PackageFindingCategory,
  PackageFindingClassification,
  PackageProvenance,
} from "./source.ts";
export type { HintProvenance } from "./syntax.ts";
export type { HintName } from "./syntax.ts";
export type { Hint } from "./syntax.ts";
export type { SyntaxCallTarget } from "./syntax.ts";
export type { BinaryOperator } from "./syntax.ts";
export type { UnaryOperator } from "./syntax.ts";
export type { LogicalOperator } from "./syntax.ts";
export type { AssignmentOperator } from "./syntax.ts";
export type { UpdateOperator } from "./syntax.ts";
export type { SyntaxArraySpreadElement } from "./syntax.ts";
export type { SyntaxArrayElement } from "./syntax.ts";
export type { SyntaxSpreadArgument } from "./syntax.ts";
export type { SyntaxCallArgument } from "./syntax.ts";
export type { SyntaxOptionalChainLink } from "./syntax.ts";
export type { SyntaxObjectDefinition } from "./syntax.ts";
export type { SyntaxObjectSpreadProperty } from "./syntax.ts";
export type { SyntaxObjectProperty } from "./syntax.ts";
export type { SyntaxPrivateName } from "./syntax.ts";
export type { SyntaxClassMethod } from "./syntax.ts";
export type { SyntaxClassField } from "./syntax.ts";
export type { SyntaxClassStaticBlock } from "./syntax.ts";
export type { SyntaxClassElement } from "./syntax.ts";
export type { SyntaxRegExpLiteralExpression } from "./syntax.ts";
export type { SyntaxExpression } from "./syntax.ts";
export type { SyntaxThisMode } from "./syntax.ts";
export type { SyntaxParameter } from "./syntax.ts";
export type { SyntaxBindingIdentifier } from "./syntax.ts";
export type { SyntaxAssignmentMemberTarget } from "./syntax.ts";
export type { SyntaxBindingElement } from "./syntax.ts";
export type { SyntaxArrayBindingPattern } from "./syntax.ts";
export type { SyntaxObjectBindingProperty } from "./syntax.ts";
export type { SyntaxObjectBindingPattern } from "./syntax.ts";
export type { SyntaxBindingTarget } from "./syntax.ts";
export type { SyntaxAssignmentTarget } from "./syntax.ts";
export type { SyntaxBindingPattern } from "./syntax.ts";
export type { SyntaxAssignmentPattern } from "./syntax.ts";
export type { HirBindingIdentifier } from "./hir.ts";
export type { HirAssignmentMemberTarget } from "./hir.ts";
export type { HirBindingElement } from "./hir.ts";
export type { HirArrayBindingPattern } from "./hir.ts";
export type { HirObjectBindingProperty } from "./hir.ts";
export type { HirObjectBindingPattern } from "./hir.ts";
export type { HirBindingTarget } from "./hir.ts";
export type { HirBindingPattern } from "./hir.ts";
export type { BindingPatternMode } from "./syntax.ts";
export type { SyntaxSwitchCase } from "./syntax.ts";
export type { HirSwitchCase } from "./hir.ts";
export type { SyntaxForDeclaration } from "./syntax.ts";
export type { HirForDeclaration } from "./hir.ts";
export type { SyntaxForOfTarget } from "./syntax.ts";
export type { HirForOfTarget } from "./hir.ts";
export type { SyntaxForInTarget } from "./syntax.ts";
export type { HirForInTarget } from "./hir.ts";
export type { FunctionKind } from "./syntax.ts";
export type { SyntaxLexicalDeclarator } from "./syntax.ts";
export type { SyntaxStatement } from "./syntax.ts";
export type { SyntaxFunction } from "./syntax.ts";
export type { SyntaxGlobalObjectName } from "./syntax.ts";
export type { SyntaxGlobalLexicalName } from "./syntax.ts";
export type { SyntaxProgram } from "./syntax.ts";
export type { FrontendResult } from "./syntax.ts";
export type { SourceFrontend } from "./syntax.ts";
export type { SyntaxModuleSpecifier } from "./syntax.ts";
export type { SyntaxImportAttribute } from "./syntax.ts";
export type { SyntaxImportEntry } from "./syntax.ts";
export type { SyntaxExportEntry } from "./syntax.ts";
export type { SyntaxModule } from "./syntax.ts";
export type { ModuleFrontendResult } from "./syntax.ts";
export type { ModuleSourceFrontend } from "./syntax.ts";
export type { ModuleSourceObserver } from "./syntax.ts";
export type { LoadedModuleSource } from "./syntax.ts";
export type { LoadedJsonModule } from "./syntax.ts";
export type { ModuleLoadResult } from "./syntax.ts";
export type { ModuleLoadReferrer } from "./syntax.ts";
export type { ModuleLoader } from "./syntax.ts";
export type { ModuleResolutionResult } from "./syntax.ts";
export type { ModuleResolver } from "./syntax.ts";
export type { ModuleDependency } from "./syntax.ts";
export type { ModuleResolution } from "./syntax.ts";
export type { ModuleGraphNode } from "./syntax.ts";
export type { ModuleGraph } from "./syntax.ts";
export type { ModuleGraphResult } from "./syntax.ts";
export type { ModuleGraphOptions } from "./syntax.ts";
export type { ModuleRequestRecord } from "./syntax.ts";
export type { ModuleRequestReferrer } from "./syntax.ts";
export type { ScriptRequestClosure } from "./syntax.ts";
export type { ScriptRequestReferrer } from "./syntax.ts";
export type { ScriptRequestResult } from "./syntax.ts";
export type { SyntaxImportCall } from "./syntax.ts";
export { buildModuleGraph } from "./modules.ts";
export { buildScriptRequests } from "./modules.ts";
export type {
  ModuleFileFormat,
  ModuleFileObservation,
  ModuleManifestObservation,
  ModuleResolutionTrace,
  ModuleRootObservation,
  ModuleTraceFacts,
  ModuleTraceFailure,
  ModuleTraceManifest,
  ModuleTraceManifestReference,
  ModuleTracePackage,
  ModuleTraceRequest,
  ModuleTraceRoot,
  ModuleTraceVisit,
} from "./module-resolution-trace.ts";
export { printModuleResolutionTrace } from "./module-resolution-trace.ts";
export { importCallProfileMessage } from "./hir-build.ts";
export type { LinkedModuleCell } from "./modules.ts";
export type { LinkedModuleImport } from "./modules.ts";
export type { LinkedModuleExport } from "./modules.ts";
export type { LinkedModule } from "./modules.ts";
export type { ModuleComponent } from "./modules.ts";
export type { LinkedModuleGraph } from "./modules.ts";
export type { ModuleLinkResult } from "./modules.ts";
export { linkModuleGraph } from "./modules.ts";
export type { ErrorIntrinsicName } from "./hir.ts";
export type { HirCallTarget } from "./hir.ts";
export type { HirArraySpreadElement } from "./hir.ts";
export type { HirArrayElement } from "./hir.ts";
export type { HirSpreadArgument } from "./hir.ts";
export type { HirCallArgument } from "./hir.ts";
export type { HirOptionalChainLink } from "./hir.ts";
export type { HirObjectDefinition } from "./hir.ts";
export type { HirObjectSpreadProperty } from "./hir.ts";
export type { HirObjectProperty } from "./hir.ts";
export type { HirClassMethod } from "./hir.ts";
export type { HirClassStaticBlock } from "./hir.ts";
export type { HirClassElement } from "./hir.ts";
export type { HirClassNameBinding } from "./hir.ts";
export type { HirExpression } from "./hir.ts";
export type { HirStatement } from "./hir.ts";
export type { HirParameter } from "./hir.ts";
export type { HirFunction } from "./hir.ts";
export type { HirGlobalBinding } from "./hir.ts";
export type { HirGlobalLexicalName } from "./hir.ts";
export type { HirProgram } from "./hir.ts";
export type { HirResult } from "./hir.ts";
export { buildHir } from "./hir-build.ts";
export { printHir } from "./hir-print.ts";
export type { MirConstant } from "./mir.ts";
export type { MirCallTarget } from "./mir.ts";
export type { MirHint } from "./mir.ts";
export type { SpecializationMode } from "./mir.ts";
export type { UnhandledRejectionPolicy } from "./mir.ts";
export type { CompilerOptions } from "./mir.ts";
export type { MirParameter } from "./mir.ts";
export type { MirGlobalBinding } from "./mir.ts";
export type { MirGlobalLexicalName } from "./mir.ts";
export type { MirGlobalObjectBinding } from "./mir.ts";
export type { MirControlTarget } from "./mir.ts";
export type { MirOperation } from "./mir.ts";
export type { MirTerminator } from "./mir.ts";
export type { MirBlock } from "./mir.ts";
export type { MirSpecialization } from "./mir.ts";
export type { MirFunction } from "./mir.ts";
export type { MirProgram } from "./mir.ts";
export type { MirAgentTemplate } from "./mir.ts";
export type { MirHostScript } from "./mir.ts";
export type { MirTest262Host } from "./mir.ts";
export { buildMir } from "./mir-build.ts";
export { printMir } from "./mir-print.ts";
export type { CompilationResult } from "./module-compile.ts";
export type { ModuleCompilationResult } from "./module-compile.ts";
export {
  compileModuleGraph,
  compilePrivateFfiEntry,
} from "./module-compile.ts";
export type { ScriptModuleRequests } from "./module-compile.ts";
export { compileSource } from "./compile.ts";
export type { NativeArchitecture } from "./native.ts";
export type { NativeOperatingSystem } from "./native.ts";
export type { NativeAbi } from "./native.ts";
export type { TargetName } from "./native.ts";
export type { ExecutionHostDescription } from "./native.ts";
export type { TargetDescription } from "./native.ts";
export type { EmittedNativeSource } from "./native.ts";
export type { NativeSourceFile } from "./native.ts";
export type { NativeBackend } from "./native.ts";
export type { RuntimeAsset } from "./native.ts";
export type { GeneratedRuntimeInput } from "./native.ts";
export {
  admitsFfiBinding,
  resolveFfiHeader,
  type FfiFeatureMacro,
  type FfiHeaderEntry,
} from "./ffi-inventory.ts";
export type {
  FfiCapability,
  FfiCapabilityContext,
  FfiCapabilityRecord,
  FfiCapabilityRefusal,
  FfiHookContract,
  FfiHookLease,
  FfiHookResult,
  FfiHookSite,
  FfiRecordField,
  FfiRecordLayout,
  FfiScalarBits,
  FfiScalarLayout,
  FfiTableElement,
  FfiTableLayout,
  FfiValueSlot,
  RegisteredFfiCapability,
} from "./ffi-capabilities.ts";
export {
  checkFfiCapabilities,
  ffiCapabilitiesFor,
  ffiCapabilityLimits,
  ffiCapabilityNativeInputs,
  ffiCapabilityRecord,
  sameFfiCapabilities,
  snapshotFfiCapabilities,
} from "./ffi-capabilities.ts";
export type { PrivateUriScan } from "./private-uri-scan.ts";
export { isProvedPrivateUriScan } from "./private-uri-scan.ts";
export { createPrivateUriScanRegistry } from "./private-uri-scan-registry.ts";
export type {
  PrivateFfiAdapter,
  PrivateFfiEntry,
  PrivateRuntimeEntry,
} from "./native.ts";
export type { RuntimeArchiveAsset } from "./native.ts";
export type { RuntimeArchiveKeyInput } from "./native.ts";
export type { FileFingerprint } from "./native.ts";
export type { HarnessObjectPin } from "./native-fragments.ts";
export type { PinnedToolchain } from "./native.ts";
export type { RuntimeArchiveReuse } from "./native.ts";
export type { RuntimeInput } from "./native.ts";
export type { RuntimeInputProvider } from "./native.ts";
export type { CompilerCache } from "./native.ts";
export type { CompilerCacheLock } from "./native.ts";
export type { ProcessEnvironment } from "./native.ts";
export type { ProcessEnvironmentPolicy } from "./native.ts";
export type { ProcessRequest } from "./native.ts";
export type { ProcessObservation } from "./native.ts";
export type { NativeBuildPlan } from "./native.ts";
export type { NativeBuildConfiguration } from "./native.ts";
export { nativeArchivePaths } from "./native.ts";
export type { NativeLinkInputs, NativeSdk, NativeSdkFile } from "./native.ts";
export type { NativeBuildInput } from "./native.ts";
export type { NativeToolchain } from "./native.ts";
export type { CompilerHost } from "./native.ts";
export type { RegExpSpan } from "./regexp.ts";
export type { RegExpFlag } from "./regexp.ts";
export type { RegExpFlags } from "./regexp.ts";
export { regExpUnicodeMode } from "./regexp.ts";
export type { RegExpAssertionKind } from "./regexp.ts";
export type { RegExpEdgeAssertion } from "./regexp.ts";
export type { RegExpLookaroundDirection } from "./regexp.ts";
export type { RegExpLookaround } from "./regexp.ts";
export type { RegExpQuantifier } from "./regexp.ts";
export type { RegExpQuantified } from "./regexp.ts";
export type { RegExpCharacter } from "./regexp.ts";
export type { RegExpDot } from "./regexp.ts";
export type { RegExpClassEscapeSet } from "./regexp.ts";
export type { RegExpClassEscape } from "./regexp.ts";
export type { RegExpUnicodePropertyEscape } from "./regexp.ts";
export type { RegExpCharacterRange } from "./regexp.ts";
export type { RegExpClassItem } from "./regexp.ts";
export type { RegExpCharacterClass } from "./regexp.ts";
export type { RegExpClassStringDisjunction } from "./regexp.ts";
export type { RegExpClassSetOperand } from "./regexp.ts";
export type { RegExpClassSetOperation } from "./regexp.ts";
export type { RegExpUnicodeClassSet } from "./regexp.ts";
export type { RegExpCapturingGroup } from "./regexp.ts";
export type { RegExpGroup } from "./regexp.ts";
export type { RegExpModifierFlag } from "./regexp.ts";
export type { RegExpModifierGroup } from "./regexp.ts";
export type { RegExpBackreference } from "./regexp.ts";
export type { RegExpNamedBackreference } from "./regexp.ts";
export type { RegExpAtom } from "./regexp.ts";
export type { RegExpTerm } from "./regexp.ts";
export type { RegExpAlternative } from "./regexp.ts";
export type { RegExpDisjunction } from "./regexp.ts";
export type { RegExpCapture } from "./regexp.ts";
export type { RegExpPattern } from "./regexp.ts";
export type { RegExpErrorKind } from "./regexp.ts";
export type { RegExpErrorSection } from "./regexp.ts";
export type { RegExpPatternError } from "./regexp.ts";
export type { RegExpExtensionPoint } from "./regexp.ts";
export type { RegExpPatternExtensions } from "./regexp.ts";
export type { RegExpPatternLimits } from "./regexp.ts";
export { defaultRegExpPatternLimits } from "./regexp.ts";
export type { RegExpPatternOptions } from "./regexp.ts";
export type { RegExpPatternInput } from "./regexp.ts";
export type { RegExpPatternResult } from "./regexp.ts";
export type { RegExpLiteralSyntax } from "./syntax.ts";
export { parseRegExpPattern } from "./regexp-parse.ts";
export { parseRegExpLiteral } from "./regexp-parse.ts";
export type { RegExpMatcherSet } from "./regexp-matcher.ts";
export type { RegExpMatcherCanonicalization } from "./regexp-matcher.ts";
export type { RegExpMatcherConsume } from "./regexp-matcher.ts";
export type { RegExpMatcherEdge } from "./regexp-matcher.ts";
export type { RegExpMatcherBoundary } from "./regexp-matcher.ts";
export type { RegExpMatcherSave } from "./regexp-matcher.ts";
export type { RegExpMatcherClear } from "./regexp-matcher.ts";
export type { RegExpMatcherFork } from "./regexp-matcher.ts";
export type { RegExpMatcherJump } from "./regexp-matcher.ts";
export type { RegExpMatcherRepeat } from "./regexp-matcher.ts";
export type { RegExpMatcherRepeatEnter } from "./regexp-matcher.ts";
export type { RegExpMatcherRepeatInit } from "./regexp-matcher.ts";
export type { RegExpMatcherRepeatEnd } from "./regexp-matcher.ts";
export type { RegExpMatcherLookStart } from "./regexp-matcher.ts";
export type { RegExpMatcherLookEnd } from "./regexp-matcher.ts";
export type { RegExpMatcherBackreference } from "./regexp-matcher.ts";
export type { RegExpMatcherAccept } from "./regexp-matcher.ts";
export type { RegExpMatcherFail } from "./regexp-matcher.ts";
export type { RegExpMatcherInstruction } from "./regexp-matcher.ts";
export type { RegExpMatcherProgram } from "./regexp-matcher.ts";
export type { RegExpMatcherUnicodeData } from "./regexp-matcher.ts";
export type { RegExpMatcherLimits } from "./regexp-matcher.ts";
export { defaultRegExpMatcherLimits } from "./regexp-matcher.ts";
export type { RegExpMatcherOptions } from "./regexp-matcher.ts";
export type { RegExpMatcherResult } from "./regexp-matcher.ts";
export { buildRegExpMatcher } from "./regexp-matcher.ts";
export type { RegExpExecutionLimit } from "./regexp-execute.ts";
export type { RegExpExecutionLimits } from "./regexp-execute.ts";
export { defaultRegExpExecutionLimits } from "./regexp-execute.ts";
export type { RegExpExecutionInput } from "./regexp-execute.ts";
export type { RegExpMatchedExecution } from "./regexp-execute.ts";
export type { RegExpUnmatchedExecution } from "./regexp-execute.ts";
export type { RegExpLimitedExecution } from "./regexp-execute.ts";
export type { RegExpExecution } from "./regexp-execute.ts";
export { matchRegExpMatcher } from "./regexp-execute.ts";
export { searchRegExpMatcher } from "./regexp-execute.ts";
export { printRegExpPattern } from "./regexp-print.ts";
export { printRegExpMatcher } from "./regexp-print.ts";
/** Render the stable first line of an Oseo diagnostic. */
export function renderDiagnostic(diagnostic: Diagnostic): string {
  return renderSourceDiagnostic(diagnostic);
}
export { describeTarget } from "./native.ts";
export { canExecuteTarget } from "./native.ts";
export { targetForExecutionHost } from "./native.ts";
export { scriptFragmentAbi } from "./fragments.ts";
export { compileHarnessFragment } from "./fragments.ts";
export { compileBodyFragment } from "./fragments.ts";
export type { FragmentBinding } from "./fragments.ts";
export type { ScriptFragment } from "./fragments.ts";
export type { HarnessFragment } from "./fragments.ts";
export type { HarnessFragmentResult } from "./fragments.ts";
export type { BodyFragmentResult } from "./fragments.ts";

export type {
  HarnessObjectBuildInput,
  HarnessObjectKeyInput,
  HarnessObjectReuse,
} from "./native.ts";
export { prepareHarnessObject } from "./native-fragments.ts";
export type { PreparedHarnessObject } from "./native-fragments.ts";

export { lowerFragmentPhases } from "./fragments.ts";

export { createHarnessObjectKey } from "./native-fragments.ts";
export type { HarnessToolchainPolicy } from "./native-fragments.ts";

export {
  builtinModuleExports,
  isBuiltinModuleSpecifier,
} from "./module-builtin.ts";
export type { BuiltinModuleSpecifier, LoadedBuiltinModule } from "./syntax.ts";

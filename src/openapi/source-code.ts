import { SourceMap, type SourceMapPayload } from "node:module";
import { dirname, join, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";

import type { CodePosition } from "./loaded-code";

/** A top-level variable, named in the JavaScript file that holds it at run time. */
export interface ModuleVariable {
  file: string;
  name: string;
}

/** A function with a body to read. */
export type FunctionNode = ts.FunctionLikeDeclaration & {
  readonly body: ts.ConciseBody;
};

const API_PACKAGE = "@antelopejs/interface-api";

const DECLARATION_FILE = /\.d\.ts$/;

function isSourceMap(value: unknown): value is SourceMapPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "number" &&
    "mappings" in value &&
    typeof value.mappings === "string" &&
    "sources" in value &&
    Array.isArray(value.sources) &&
    "names" in value &&
    Array.isArray(value.names)
  );
}

function sourceMapOf(file: string): SourceMap | undefined {
  const path = `${file}.map`;
  if (!existsSync(path)) {
    return undefined;
  }
  const payload: unknown = JSON.parse(readFileSync(path, "utf8"));
  return isSourceMap(payload) ? new SourceMap(payload) : undefined;
}

export function isFunctionNode(node: ts.Node): node is FunctionNode {
  return ts.isFunctionLike(node) && "body" in node && node.body !== undefined;
}

/** The expression without what changes nothing at run time: parentheses, assertions, `await`, and the `(0, x.y)` TypeScript emits. */
export function bareExpression(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAwaitExpression(expression)
  ) {
    return bareExpression(expression.expression);
  }
  const isComma =
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.CommaToken;
  return isComma ? bareExpression(expression.right) : expression;
}

function packageDirectoryOf(file: string): string | undefined {
  let directory = dirname(file);
  while (directory !== dirname(directory)) {
    if (existsSync(join(directory, "package.json"))) {
      return directory;
    }
    directory = dirname(directory);
  }
  return undefined;
}

/** Whether the package can build an `HTTPResult` or read a request: the API interface itself, or a package that depends on it. */
function usesApi(directory: string): boolean {
  const text = readFileSync(join(directory, "package.json"), "utf8");
  return text.includes(`"${API_PACKAGE}"`);
}

/** The loaded files to read besides the module's own source: those of the packages that use the API. */
function libraryFiles(files: string[], moduleDirectory: string): string[] {
  const known = new Map<string, boolean>();
  return files.filter((file) => {
    const directory = packageDirectoryOf(file);
    if (!directory || directory === moduleDirectory || !file.endsWith(".js")) {
      return false;
    }
    const isUseful = known.get(directory) ?? usesApi(directory);
    known.set(directory, isUseful);
    return isUseful;
  });
}

export function isInFunction(node: ts.Node): boolean {
  return ts.findAncestor(node.parent, ts.isFunctionLike) !== undefined;
}

export function isWithin(node: ts.Node, outer: ts.Node): boolean {
  return ts.findAncestor(node, (ancestor) => ancestor === outer) !== undefined;
}

/** The name a property has at run time: `x-locale` for `{ "x-locale": value }`. */
export function textOfName(name: ts.PropertyName | ts.BindingName): string {
  return ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? name.text
    : name.getText();
}

/** The property a pattern element reads: `name` in `{ name: other }`. */
export function propertyOf(element: ts.BindingElement): string {
  return textOfName(element.propertyName ?? element.name);
}

/** The parameters a call fills, without the `this` that TypeScript erases. */
export function parametersOf({
  parameters,
}: FunctionNode): ts.ParameterDeclaration[] {
  return parameters.filter(({ name }) => name.getText() !== "this");
}

export function isAccess(
  node: ts.Node,
): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return (
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
  );
}

/** Whether the `catch` clause throws again what it caught. */
export function rethrows(clause: ts.CatchClause): boolean {
  const caught = clause.variableDeclaration?.name.getText();
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      return;
    }
    found ||= ts.isThrowStatement(node) && node.expression.getText() === caught;
    ts.forEachChild(node, visit);
  };
  visit(clause.block);
  return found;
}

/** Whether the code can give the variable or the field another value later. */
export function isReassignable(symbol: ts.Symbol): boolean {
  const declaration = symbol.valueDeclaration;
  if (!declaration) {
    return false;
  }
  return ts.isVariableDeclaration(declaration)
    ? !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
    : ts.isPropertyDeclaration(declaration) &&
        !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly);
}

/** What a CommonJS file TypeScript emitted defines, by `name`, `Class.member` and `namespace.name`. */
function definitionsOf(file: ts.SourceFile): Map<string, ts.Node> {
  const definitions = new Map<string, ts.Node>();
  const addClass = (name: string, node: ts.ClassLikeDeclaration): void => {
    for (const member of node.members) {
      if (member.name) {
        definitions.set(`${name}.${member.name.getText(file)}`, member);
      }
    }
  };
  const addAssignment = (node: ts.BinaryExpression): void => {
    const value = ts.isBinaryExpression(node.right)
      ? lastAssigned(node.right)
      : node.right;
    let target: ts.Expression = node;
    while (ts.isBinaryExpression(target)) {
      if (
        ts.isPropertyAccessExpression(target.left) &&
        !ts.isVoidExpression(value)
      ) {
        const owner = target.left.expression.getText(file);
        const { text } = target.left.name;
        const key = owner === "exports" ? text : `${owner}.${text}`;
        if (!definitions.has(key) || owner !== "exports") {
          definitions.set(key, value);
        }
      }
      target = target.right;
    }
  };
  const visit = (statement: ts.Statement): void => {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      definitions.set(statement.name.text, statement);
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      definitions.set(statement.name.text, statement);
      addClass(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList
        .declarations) {
        if (initializer) {
          definitions.set(name.getText(file), initializer);
        }
        if (initializer && ts.isClassExpression(initializer)) {
          addClass(name.getText(file), initializer);
        }
      }
    } else if (ts.isExpressionStatement(statement)) {
      const { expression } = statement;
      if (ts.isBinaryExpression(expression)) {
        addAssignment(expression);
      } else if (ts.isCallExpression(expression)) {
        const callee = bareExpression(expression.expression);
        if (isFunctionNode(callee) && ts.isBlock(callee.body)) {
          callee.body.statements.forEach(visit);
        }
      }
    }
  };
  file.statements.forEach(visit);
  return definitions;
}

function lastAssigned(node: ts.BinaryExpression): ts.Expression {
  return ts.isBinaryExpression(node.right) &&
    node.right.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? lastAssigned(node.right)
    : node.right;
}

/** The names from the outermost namespace or class down to the declaration. */
function qualifiedName(declaration: ts.Node): string {
  const names: string[] = [];
  for (
    let node: ts.Node = declaration;
    !ts.isSourceFile(node);
    node = node.parent
  ) {
    const name = ts.getNameOfDeclaration(
      ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isModuleDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isPropertyDeclaration(node)
        ? node
        : undefined,
    );
    if (name) {
      names.unshift(name.getText());
    }
  }
  return names.join(".");
}

function programOf(tsconfigPath: string, libraries: string[]): ts.Program {
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
      throw new Error(ts.flattenDiagnosticMessageText(messageText, "\n"));
    },
  });
  if (!parsed) {
    throw new Error(`No TypeScript project at ${tsconfigPath}`);
  }
  return ts.createProgram([...parsed.fileNames, ...libraries], {
    ...parsed.options,
    allowJs: true,
    checkJs: false,
    noEmit: true,
  });
}

/**
 * The TypeScript source of a module, and the JavaScript of the packages it
 * loaded that use the API: a package ships no source, and its `.d.ts` files
 * hold no function body.
 */
export class SourceCode {
  readonly checker: ts.TypeChecker;
  private readonly program: ts.Program;
  private readonly maps = new Map<string, SourceMap | undefined>();
  private readonly loadedFiles: string[];
  private emittedFiles: Map<string, string> | undefined;
  private readonly definitions = new Map<ts.SourceFile, Map<string, ts.Node>>();

  constructor(tsconfigPath: string, loadedFiles: string[]) {
    const directory = dirname(resolve(tsconfigPath));
    this.loadedFiles = loadedFiles.filter((file) =>
      file.startsWith(join(directory, "/")),
    );
    this.program = programOf(
      tsconfigPath,
      libraryFiles(loadedFiles, directory),
    );
    this.checker = this.program.getTypeChecker();
  }

  /** The function V8 loaded from the position: in the TypeScript source when a source map leads there, else in the loaded JavaScript. */
  functionAt(position: CodePosition): FunctionNode | undefined {
    return (
      this.functionIn(this.originalOf(position)) ?? this.functionIn(position)
    );
  }

  /** What a name stands for: a function, an initial value, or the parameter or pattern element that binds it. */
  definitionOf(name: ts.Node): ts.Node | undefined {
    const symbol = this.checker.getSymbolAtLocation(name);
    return symbol && this.definitionOfSymbol(symbol);
  }

  definitionOfSymbol(symbol: ts.Symbol): ts.Node | undefined {
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? this.checker.getAliasedSymbol(symbol)
        : symbol;
    const declarations = target.declarations ?? [];
    const declaration =
      declarations.find((candidate) => isFunctionNode(candidate)) ??
      target.valueDeclaration ??
      declarations[0];
    if (!declaration) {
      return undefined;
    }
    return declaration.getSourceFile().isDeclarationFile
      ? this.emittedDefinition(declaration)
      : this.valueOf(declaration);
  }

  /** Whether JavaScript or Node.js declares the function, which then knows nothing of a request context. */
  isRuntimeLibrary(callee: ts.Expression): boolean {
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    const file = this.checker
      .getSymbolAtLocation(name)
      ?.declarations?.[0]?.getSourceFile().fileName;
    return (
      file !== undefined &&
      (/\/typescript\/lib\/lib\./.test(file) || file.includes("/@types/node/"))
    );
  }

  /** Where the value of a top-level variable is at run time. */
  moduleVariableOf(symbol: ts.Symbol): ModuleVariable | undefined {
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? this.checker.getAliasedSymbol(symbol)
        : symbol;
    const declaration = target.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !ts.isSourceFile(declaration.parent.parent.parent)
    ) {
      return undefined;
    }
    const { fileName, isDeclarationFile } = declaration.getSourceFile();
    const file = isDeclarationFile
      ? fileName.replace(DECLARATION_FILE, ".js")
      : (this.emittedFileOf(fileName) ?? fileName);
    return { file, name: target.name };
  }

  /** The loaded JavaScript file whose source map names the source file. */
  private emittedFileOf(source: string): string | undefined {
    this.emittedFiles ??= new Map(
      this.loadedFiles.flatMap((file) =>
        (this.mapOf(file)?.payload.sources ?? []).map(
          (original): [string, string] => [
            resolve(dirname(file), original ?? ""),
            file,
          ],
        ),
      ),
    );
    return this.emittedFiles.get(source);
  }

  private mapOf(file: string): SourceMap | undefined {
    if (!this.maps.has(file)) {
      this.maps.set(file, sourceMapOf(file));
    }
    return this.maps.get(file);
  }

  private valueOf(declaration: ts.Node): ts.Node | undefined {
    if (ts.isShorthandPropertyAssignment(declaration)) {
      const value = this.checker.getShorthandAssignmentValueSymbol(declaration);
      return value && this.definitionOfSymbol(value);
    }
    if (
      ts.isVariableDeclaration(declaration) &&
      !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
    ) {
      return undefined;
    }
    if (
      ts.isVariableDeclaration(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertyAssignment(declaration)
    ) {
      return declaration.initializer;
    }
    const assignment = ts.isBinaryExpression(declaration)
      ? declaration
      : declaration.parent;
    return assignment && ts.isBinaryExpression(assignment)
      ? lastAssigned(assignment)
      : declaration;
  }

  /** What the JavaScript file beside a `.d.ts` file defines for one of its declarations. */
  private emittedDefinition(declaration: ts.Node): ts.Node | undefined {
    const { fileName } = declaration.getSourceFile();
    const file = this.program.getSourceFile(
      fileName.replace(DECLARATION_FILE, ".js"),
    );
    if (!file) {
      return undefined;
    }
    const known = this.definitions.get(file) ?? definitionsOf(file);
    this.definitions.set(file, known);
    const found = known.get(qualifiedName(declaration));
    return found && ts.isIdentifier(found)
      ? (known.get(found.text) ?? found)
      : found;
  }

  private originalOf({ file, line, column }: CodePosition): CodePosition {
    const entry = this.mapOf(file)?.findEntry(line, column);
    return entry && "originalSource" in entry
      ? {
          file: resolve(dirname(file), entry.originalSource),
          line: entry.originalLine,
          column: entry.originalColumn,
        }
      : { file, line, column };
  }

  /** The innermost function whose text before its body holds the position. */
  private functionIn(position: CodePosition): FunctionNode | undefined {
    const file = this.program.getSourceFile(position.file);
    if (!file || position.line >= file.getLineStarts().length) {
      return undefined;
    }
    const offset = file.getPositionOfLineAndCharacter(
      position.line,
      position.column,
    );
    let found: FunctionNode | undefined;
    const visit = (node: ts.Node): void => {
      if (offset < node.pos || offset > node.end) {
        return;
      }
      if (
        isFunctionNode(node) &&
        offset >= node.getStart(file) &&
        offset <= node.body.getStart(file)
      ) {
        found = node;
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }
}

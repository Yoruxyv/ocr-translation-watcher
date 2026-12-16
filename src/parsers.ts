import ts from 'typescript';
import { lines } from './model.js';
import type { Entry, Format } from './model.js';

export function parseTypeScript(path: string, text: string): ts.SourceFile {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const diagnostics = (file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (diagnostics?.length) throw new Error('Invalid TypeScript syntax: ' + path);
  return file;
}

export function nameOf(node: ts.Node | undefined): string | undefined {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node))) return node.text;
}

export function initializer(file: ts.SourceFile, name: string): ts.Expression | undefined {
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const match = statement.declarationList.declarations.find(d => ts.isIdentifier(d.name) && d.name.text === name);
    if (match) return match.initializer;
  }
}

export function objectEntries(node: ts.Expression | undefined, path: string): Map<string, ts.Expression> {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))) {
    node = node.expression;
  }
  if (!node || !ts.isObjectLiteralExpression(node)) throw new Error('Expected literal object: ' + path);
  const result = new Map<string, ts.Expression>();
  for (const property of node.properties) {
    const key = 'name' in property && property.name ? nameOf(property.name) : undefined;
    if (key === undefined) throw new Error('Unsupported object key: ' + path);
    if (result.has(key)) throw new Error('Duplicate translation key: ' + path);
    if (ts.isPropertyAssignment(property)) result.set(key, property.initializer);
    else if (ts.isShorthandPropertyAssignment(property)) result.set(key, property.name);
    else throw new Error('Unsupported object member: ' + path);
  }
  return result;
}

export const lineOf = (file: ts.SourceFile, node: ts.Node): number =>
  file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

function add(map: Map<string, Entry>, path: string, key: string, value: string, line: number): void {
  if (map.has(key)) throw new Error('Duplicate translation key in ' + path + ':' + line);
  map.set(key, { path, value, line });
}

function properties(path: string, text: string): Map<string, Entry> {
  const result = new Map<string, Entry>();
  const input = lines(text);
  const decode = (value: string): string => value.replace(/\\(?:u([0-9a-fA-F]{4})|([^u])|(u))/g, (_, hex, char) => {
    if (hex) return String.fromCharCode(Number.parseInt(hex, 16));
    if (!char) throw new Error('Invalid Unicode escape in ' + path);
    const escapes: Record<string, string> = { t: '\t', n: '\n', r: '\r', f: '\f' };
    return escapes[char] ?? char;
  });
  for (let index = 0; index < input.length; index++) {
    const line = index + 1;
    let body = input[index]!.replace(/^[ \t\f]+/, '');
    if (!body || /^[#!]/.test(body)) continue;
    while ((body.match(/\\+$/)?.[0].length ?? 0) % 2 === 1) {
      body = body.slice(0, -1);
      if (index + 1 === input.length) break;
      body += input[++index]!.replace(/^[ \t\f]+/, '');
    }
    const match = /^((?:\\.|[^\\=: \t\f])*)(?:[ \t\f]*[=:]?[ \t\f]*)?([\s\S]*)$/.exec(body);
    if (!match) throw new Error('Invalid properties line: ' + path + ':' + line);
    add(result, path, decode(match[1]!), decode(match[2]!), line);
  }
  return result;
}

function kotlin(path: string, text: string, selector: string, optional: boolean): Map<string, Entry> {
  const result = new Map<string, Entry>();
  const declaration = /^[ \t]*(?:private\s+)?val\s+([A-Z][A-Z0-9_]*)\s*:\s*Map<String,\s*String>\s*=\s*mapOf\s*\(/gm;
  const start = [...text.matchAll(declaration)].find(match => match[1] === selector);
  if (!start) {
    if (optional && !new RegExp('\\bval\\s+' + selector + '\\b').test(text)) return result;
    throw new Error('Expected Kotlin string map ' + selector + ': ' + path);
  }
  const token = /(?:"(?:[^"\\\r\n]|\\.)*"|to\b|\+|,|\))/y;
  const trivia = /(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/y;
  let cursor = start.index + start[0].length;
  function next(): { text: string; position: number } {
    trivia.lastIndex = cursor;
    trivia.exec(text);
    token.lastIndex = trivia.lastIndex;
    const found = token.exec(text);
    if (!found) throw new Error('Unsupported Kotlin map syntax: ' + path);
    cursor = token.lastIndex;
    return { text: found[0], position: found.index };
  }
  function literal(value: string): string {
    if (!value.startsWith('"') || /(^|[^\\])\$(?:[A-Za-z_]|\{)/.test(value)) {
      throw new Error('Expected static Kotlin string: ' + path);
    }
    try { return JSON.parse(value.replace(/\\'|\\\$/g, match => match.slice(1))); }
    catch { throw new Error('Unsupported Kotlin string escape: ' + path); }
  }
  while (true) {
    const key = next();
    if (key.text === ')') return result;
    if (next().text !== 'to') throw new Error('Expected Kotlin map entry: ' + path);
    let value = literal(next().text);
    let end = next().text;
    while (end === '+') {
      value += literal(next().text);
      end = next().text;
    }
    add(result, path, literal(key.text), value, lines(text.slice(0, key.position)).length);
    if (end === ')') return result;
    if (end !== ',') throw new Error('Expected Kotlin map separator: ' + path);
  }
}

export function parseDictionary(
  format: Format, path: string, input: string, selector?: string, optional = false,
): Map<string, Entry> {
  const text = input.replace(/^\uFEFF/, '');
  if (format === 'properties') return properties(path, text);
  if (format === 'kotlin') return kotlin(path, text, selector!, optional);

  let file: ts.SourceFile;
  let node: ts.Expression | undefined;
  if (format === 'json') {
    try { JSON.parse(text); } catch { throw new Error('Invalid JSON dictionary: ' + path); }
    file = ts.parseJsonText(path, text);
    const root = file.statements[0];
    node = root && ts.isExpressionStatement(root) ? root.expression : undefined;
  } else {
    file = parseTypeScript(path, text);
    const [container, property] = selector!.split('/');
    node = initializer(file, container!);
    if (node && property) node = objectEntries(node, path).get(property);
    if (!node && optional) return new Map();
  }
  const result = new Map<string, Entry>();
  for (const [key, value] of objectEntries(node, path)) {
    if (!ts.isStringLiteral(value) && !ts.isNoSubstitutionTemplateLiteral(value)) {
      throw new Error('Unsupported nonliteral translation in ' + path + ':' + lineOf(file, value));
    }
    add(result, path, key, value.text, lineOf(file, value));
  }
  return result;
}

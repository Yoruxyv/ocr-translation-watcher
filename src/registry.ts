import { posix } from 'node:path';
import ts from 'typescript';
import { initializer, lineOf, nameOf, objectEntries, parseTypeScript } from './parsers.js';
import { required } from './model.js';
import type { Documents, Site, Snapshot } from './model.js';

type Registration = Site & { document: string };

function registrations(snapshot: Snapshot, path: string, selector: string, optional: boolean): Map<string, Registration> {
  const raw = snapshot.files.get(path);
  if (raw === undefined && optional) return new Map();
  const file = parseTypeScript(path, required(snapshot, path));
  const node = initializer(file, selector);
  if (!node && optional) return new Map();
  const imports = new Map<string, string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const imported = statement.importClause?.name?.text;
    const target = statement.moduleSpecifier.text;
    if (imported && target.startsWith('./') && /\.mdx?$/i.test(target)) {
      imports.set(imported, posix.join(posix.dirname(path), target));
    }
  }
  const result = new Map<string, Registration>();
  for (const [slug, value] of objectEntries(node, path)) {
    const document = imports.get(nameOf(value) ?? '');
    if (!document) throw new Error('Unsupported Markdown registration: ' + path + ':' + lineOf(file, value));
    result.set(slug, { document, path, line: lineOf(file, value) });
  }
  return result;
}

function navigationSlugs(snapshot: Snapshot, path: string): Set<string> {
  const file = parseTypeScript(path, required(snapshot, path));
  // Read the data behind OCR's docOrder without running upstream TypeScript.
  const order = initializer(file, 'docOrder')?.getText(file).replace(/\s/g, '');
  if (order !== 'docGroups.flatMap(pagesIn).map(page=>page.slug)') {
    throw new Error('Unsupported documentation navigation: ' + path);
  }
  function elements(node: ts.Expression | undefined) {
    if (!node || !ts.isArrayLiteralExpression(node)) throw new Error('Expected navigation array: ' + path);
    return node.elements;
  }
  const slugs = new Set<string>();
  function addPage(node: ts.Expression, child = false) {
    const page = objectEntries(ts.isIdentifier(node) ? initializer(file, node.text) : node, path);
    const slug = page.get('slug');
    if (!slug || !ts.isStringLiteral(slug) || slugs.has(slug.text)) {
      throw new Error('Invalid or duplicate navigation slug: ' + path);
    }
    slugs.add(slug.text);
    if (page.has('children')) {
      if (child) throw new Error('Unsupported nested navigation: ' + path);
      for (const subpage of elements(page.get('children'))) addPage(subpage, true);
    }
  }
  for (const group of elements(initializer(file, 'docGroups'))) {
    for (const page of elements(objectEntries(group, path).get('items'))) addPage(page);
  }
  return slugs;
}

export function readRegistries(snapshot: Snapshot, spec: Documents) {
  const registry = spec.registry!;
  const source = registrations(snapshot, registry.source, registry.sourceSelector, false);
  const target = registrations(snapshot, registry.target, registry.targetSelector, true);
  if (!source.size) throw new Error('Empty source article registry: ' + registry.source);
  if (!registry.directory) return { source, target, available: (_slug: string) => true };

  const path = registry.directory;
  const file = parseTypeScript(path, required(snapshot, path));
  if (registry.source === registry.target) {
    const map = objectEntries(initializer(file, 'blogMap'), path);
    const active = map.get(registry.locale);
    if (nameOf(map.get('en')) !== registry.sourceSelector) throw new Error('Invalid English blog registry: ' + path);
    return { source, target, available: (_slug: string) => active !== undefined && nameOf(active) === registry.targetSelector };
  }

  const availability = objectEntries(initializer(file, 'availableTranslations'), path);
  const loaders = objectEntries(initializer(file, 'languageLoaders'), path);
  const english = availability.get('en');
  const orderName = english && ts.isIdentifier(english) && english.text === 'docOrder' ? 'docOrder' : 'DOC_SLUG_ORDER';
  const navigation = registry.navigation;
  const importsOrder = file.statements.some(statement => {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly
      || nameOf(statement.moduleSpecifier) !== './navigation') return false;
    const bindings = statement.importClause?.namedBindings;
    return bindings && ts.isNamedImports(bindings) && bindings.elements.some(binding =>
      !binding.isTypeOnly && !binding.propertyName && binding.name.text === 'docOrder');
  });
  function slugSet(node: ts.Expression | undefined): Set<string> {
    if (!node || !ts.isArrayLiteralExpression(node)) throw new Error('Expected literal article slug list: ' + path);
    return new Set(node.elements.map(element => {
      if (!ts.isStringLiteral(element)) throw new Error('Expected literal article slug: ' + path);
      return element.text;
    }));
  }
  let canonicalSlugs: Set<string>;
  if (orderName === 'docOrder') {
    if (!navigation || !importsOrder) throw new Error('Unsupported documentation order: ' + path);
    canonicalSlugs = navigationSlugs(snapshot, navigation);
  } else {
    canonicalSlugs = slugSet(initializer(file, orderName));
  }
  if (source.size !== canonicalSlugs.size || [...source.keys()].some(slug => !canonicalSlugs.has(slug))) {
    throw new Error('English article listings disagree: ' + path);
  }
  const active = availability.get(registry.locale);
  const slugs = !active ? new Set<string>()
    : ts.isIdentifier(active) && active.text === orderName ? canonicalSlugs : slugSet(active);
  const loader = loaders.get(registry.locale);
  const expectedImport = './' + registry.locale;
  const registered = loader !== undefined && ts.isArrowFunction(loader) && ts.isCallExpression(loader.body)
    && loader.body.expression.kind === ts.SyntaxKind.ImportKeyword
    && loader.body.arguments.length === 1
    && ts.isStringLiteral(loader.body.arguments[0]!) && loader.body.arguments[0]!.text === expectedImport;
  return { source, target, available: (slug: string) => registered && slugs.has(slug) };
}

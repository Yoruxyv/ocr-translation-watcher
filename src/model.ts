import { createHash } from 'node:crypto';

export type Snapshot = { commit: string; files: ReadonlyMap<string, string> };
export type Site = { path: string; line: number };
export type Entry = Site & { value: string };
export type Pair = { surface: string; source: string; target: string };
export type Format = 'ts' | 'json' | 'properties' | 'kotlin';
export type Dictionary = Pair & {
  format: Format;
  sourceSelector?: string;
  targetSelector?: string;
};
export type Documents = Pair & {
  tree?: boolean;
  relatedHeading?: string;
  registry?: {
    source: string;
    target: string;
    sourceSelector: string;
    targetSelector: string;
    directory?: string;
    navigation?: string;
    locale: string;
  };
};
export type Surface = { kind: 'dictionary'; spec: Dictionary } | { kind: 'documents'; spec: Documents };

export type FindingKind =
  | 'missing-key' | 'obsolete-key' | 'placeholder-mismatch' | 'source-string-changed'
  | 'missing-document' | 'new-document' | 'obsolete-document' | 'document-section-changed'
  | 'markdown-structure' | 'missing-registration' | 'obsolete-registration';

export type Finding = {
  kind: FindingKind;
  certainty: 'confirmed' | 'review';
  surface: string;
  subject: string;
  source: Site;
  target: Site;
  before?: Entry;
  after?: Entry;
  detail?: string;
  sourceDocument?: string;
  sourceWords?: number;
  fingerprint: string;
};

export const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function finding(data: Omit<Finding, 'fingerprint'>): Finding {
  const { kind, surface, subject, source, target, before, after, detail } = data;
  return {
    ...data,
    fingerprint: digest([kind, surface, subject, source.path, target.path, before?.value, after?.value, detail]),
  };
}

export function required(snapshot: Snapshot, path: string): string {
  const file = snapshot.files.get(path);
  if (file === undefined) throw new Error('Required upstream file missing: ' + path);
  return file;
}

export const lines = (s: string): string[] => s.replace(/\r\n?/g, '\n').split('\n');
export const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)(?!.*\.git$)[A-Za-z0-9_.-]+$/i;
export const localePattern = /^(?=.{2,25}$)[a-z]{2,8}(?:-[a-z0-9]{2,8})*$/;
export const commitPattern = /^[a-f0-9]{40}$/;

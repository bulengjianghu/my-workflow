import { createHash } from 'node:crypto';

const DOMAIN_PREFIX = 'my-workflow:canonical-json:v1\n';

class CanonicalizationError extends TypeError {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CanonicalizationError';
    this.code = code;
  }
}

function compareUnicodeCodePoints(left: string, right: string): number {
  const leftPoints = [...left].map((character) => character.codePointAt(0)!);
  const rightPoints = [...right].map((character) => character.codePointAt(0)!);
  const sharedLength = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = leftPoints[index]! - rightPoints[index]!;
    if (difference !== 0) {
      return difference;
    }
  }
  return leftPoints.length - rightPoints.length;
}

function normalizeCanonicalValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return value.normalize('NFC');
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('canonical JSON only supports finite numbers');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeCanonicalValue);
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).map(([key, entry]) => [
      key.normalize('NFC'),
      normalizeCanonicalValue(entry),
    ] as const);
    const normalizedKeys = entries.map(([key]) => key);
    if (new Set(normalizedKeys).size !== normalizedKeys.length) {
      throw new CanonicalizationError(
        'CANONICAL_KEY_COLLISION',
        'object contains keys that collide after NFC normalization',
      );
    }
    return Object.fromEntries(
      entries.sort(([left], [right]) => compareUnicodeCodePoints(left, right)),
    );
  }
  throw new TypeError('value is outside canonical JSON');
}

export function canonicalJson(value: unknown, version: string): string {
  if (version !== '1') {
    throw new Error(`unsupported canonical version: ${version}`);
  }
  return JSON.stringify(normalizeCanonicalValue(value));
}

export function canonicalHash(value: unknown, version: string): string {
  const canonical = canonicalJson(value, version);
  return `sha256:${createHash('sha256').update(`${DOMAIN_PREFIX}${canonical}`).digest('hex')}`;
}

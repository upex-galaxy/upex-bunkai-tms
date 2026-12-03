// Postgres text and jsonb cannot store U+0000 or a lone UTF-16 surrogate (BK-1171, BK-2913).
const UNSTORABLE = /\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function hasUnstorableCharacter(value: string): boolean {
  return UNSTORABLE.test(value);
}

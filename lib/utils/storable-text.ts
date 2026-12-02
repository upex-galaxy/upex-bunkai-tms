// Postgres text and jsonb cannot store U+0000 or a lone UTF-16 surrogate, so a
// value carrying one fails the write as a 500 unless it is refused first as a 422.
export function hasUnstorableCharacter(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code === 0 || (code >= 0xD800 && code <= 0xDFFF);
  });
}

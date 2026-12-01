// Normalizes an open() argument: the launching element, or the click Event it came from.
export function normalizeOpener(opener) {
  if (!opener) return null;
  if (typeof opener.preventDefault === 'function' && 'target' in opener)
    return opener.currentTarget || opener.target?.closest?.('button') || opener.target || null;
  return opener;
}

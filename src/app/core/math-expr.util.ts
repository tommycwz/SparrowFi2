/**
 * Evaluates a simple arithmetic expression typed into an amount field,
 * e.g. "5.4+6.3" -> 11.7, "(12.5 - 2) * 3" -> 31.5, "1,234.50" -> 1234.5.
 *
 * Supports + - * / (also x, X and ÷ as aliases), parentheses, unary minus,
 * decimals and thousands separators. Hand-written recursive-descent parser:
 * never uses eval/Function. Returns NaN for anything it can't parse.
 * The result is rounded to 2 decimals so 0.1+0.2 gives 0.3.
 */
export function evaluateAmount(input: string | number | null | undefined): number {
  if (input === null || input === undefined) return NaN;
  if (typeof input === 'number') return input;
  const src = input.replace(/,/g, '').replace(/[xX×]/g, '*').replace(/÷/g, '/').replace(/\s+/g, '');
  if (!src) return NaN;

  let pos = 0;
  const peek = () => src[pos];

  function parseExpr(): number {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = src[pos++];
      const rhs = parseTerm();
      value = op === '+' ? value + rhs : value - rhs;
    }
    return value;
  }

  function parseTerm(): number {
    let value = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const op = src[pos++];
      const rhs = parseFactor();
      value = op === '*' ? value * rhs : value / rhs;
    }
    return value;
  }

  function parseFactor(): number {
    const c = peek();
    if (c === '+') {
      pos++;
      return parseFactor();
    }
    if (c === '-') {
      pos++;
      return -parseFactor();
    }
    if (c === '(') {
      pos++;
      const value = parseExpr();
      if (peek() !== ')') throw new Error('missing )');
      pos++;
      return value;
    }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(src.slice(pos));
    if (!m) throw new Error('number expected');
    pos += m[0].length;
    return parseFloat(m[0]);
  }

  try {
    const value = parseExpr();
    if (pos !== src.length || !isFinite(value)) return NaN;
    return Math.round(value * 100) / 100;
  } catch {
    return NaN;
  }
}

/** True when the text contains an operator, i.e. it is a formula rather than a plain number. */
export function isAmountExpression(input: string | null | undefined): boolean {
  return !!input && /\d\s*[-+*/xX×÷]\s*[\d(.]/.test(input.replace(/,/g, ''));
}

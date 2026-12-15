import { evaluateAmount, isAmountExpression } from './math-expr.util';

describe('evaluateAmount', () => {
  it('evaluates arithmetic formulas', () => {
    expect(evaluateAmount('5.4+6.3')).toBe(11.7);
    expect(evaluateAmount('5.4 + 6.3 - 1')).toBe(10.7);
    expect(evaluateAmount('(12.5-2)*3')).toBe(31.5);
    expect(evaluateAmount('10/4')).toBe(2.5);
    expect(evaluateAmount('2x3')).toBe(6);
    expect(evaluateAmount('-5+10')).toBe(5);
  });

  it('rounds to cents', () => {
    expect(evaluateAmount('0.1+0.2')).toBe(0.3);
    expect(evaluateAmount('10/3')).toBe(3.33);
  });

  it('accepts plain numbers and thousands separators', () => {
    expect(evaluateAmount('12')).toBe(12);
    expect(evaluateAmount('1,234.50')).toBe(1234.5);
    expect(evaluateAmount(42)).toBe(42);
  });

  it('returns NaN for invalid input', () => {
    expect(evaluateAmount('5+')).toBeNaN();
    expect(evaluateAmount('abc')).toBeNaN();
    expect(evaluateAmount('(1+2')).toBeNaN();
    expect(evaluateAmount('1/0')).toBeNaN();
    expect(evaluateAmount('')).toBeNaN();
  });
});

describe('isAmountExpression', () => {
  it('detects formulas', () => {
    expect(isAmountExpression('5.4+6.3')).toBe(true);
    expect(isAmountExpression('12.50')).toBe(false);
    expect(isAmountExpression('1,234')).toBe(false);
  });
});

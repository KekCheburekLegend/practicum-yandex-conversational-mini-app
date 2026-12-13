import { describe, expect, it } from 'vitest';
import {
  FormulaError,
  formulaVariables,
  parseFormula,
  parseFormulaForUi,
} from './formula';

const EXISTING = ['price', 'qty'];

describe('data explorer formulas', () => {
  it('parses "name = expression" and evaluates arithmetic', () => {
    const plan = parseFormula('revenue = price * qty', EXISTING);
    expect(plan.name).toBe('revenue');
    expect(plan.variables).toEqual(['price', 'qty']);
    expect(plan.evaluate({ price: 10, qty: 3 })).toBe(30);
    expect(plan.evaluate({ price: 2 })).toBe(0);
  });

  it('respects operator precedence, parentheses and a leading minus', () => {
    expect(parseFormula('x = 2 + 3 * 4').evaluate({})).toBe(14);
    expect(parseFormula('x = (2 + 3) * 4').evaluate({})).toBe(20);
    expect(parseFormula('x = -2 ^ 2').evaluate({})).toBe(4);
    expect(parseFormula('x = 8 / 0').evaluate({})).toBe(0);
  });

  it('treats aggregation words as identity wrappers', () => {
    const plan = parseFormula('margin = avg(price) - qty');
    expect(plan.variables).toEqual(['price', 'qty']);
    expect(plan.evaluate({ price: 10, qty: 4 })).toBe(6);
    expect(formulaVariables('sum(price) + qty + price')).toEqual(['price', 'qty']);
  });

  it('rejects malformed formulas with readable Russian messages', () => {
    expect(() => parseFormula('price * qty')).toThrow(FormulaError);
    expect(() => parseFormula('price * qty')).toThrow(/новая_колонка/);
    expect(() => parseFormula('price = 1 +')).toThrow(/обрывается/);
    expect(() => parseFormula('price = (1 + 2')).toThrow(/закрывающей скобки/);
    expect(() => parseFormula('revenue = 1', ['revenue'])).toThrow(/уже существует/);
    expect(() => parseFormula('1x = 1')).toThrow(/новая_колонка/);
  });

  it('returns a result object for the schema field', () => {
    expect(parseFormulaForUi('total = price * qty')).toEqual({
      ok: true,
      name: 'total',
      variables: ['price', 'qty'],
    });
    const failure = parseFormulaForUi('broken');
    expect(failure.ok).toBe(false);
    if (!failure.ok) expect(failure.error.length).toBeGreaterThan(0);
  });
});

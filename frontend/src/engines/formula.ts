/**
 * Simple "new column" formulas for the Data Explorer.
 *
 * A formula looks like `revenue = price * qty` or `avg(margin) = margin`.
 * Aggregation words are identity wrappers, so the parser accepts
 * `sum(revenue)` as well; unknown column names evaluate to 0. Everything here
 * is pure and has no React or network dependency.
 */

/** Column/variable names: a letter or underscore, then word characters. */
const IDENTIFIER = /^[^\W\d]\w*$/u;

/** Words accepted as an aggregation prefix: `sum(revenue)` behaves as `revenue`. */
const AGGREGATION_WORDS = new Set([
  'sum', 'avg', 'mean', 'min', 'max', 'count', 'total', 'сумма', 'среднее', 'средняя',
]);
/* -------------------------------------------------------------------------- */
/* Simple formulas: `revenue = price * qty`, `avg(margin)`                    */
/* -------------------------------------------------------------------------- */

type FormulaNode =
  | { kind: 'number'; value: number; text: string }
  | { kind: 'variable'; name: string }
  | { kind: 'negate'; operand: FormulaNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: FormulaNode; right: FormulaNode }
  | { kind: 'aggregate'; name: string; source: string };

export class FormulaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormulaError';
  }
}

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    const space = rest.match(/^\s+/);
    if (space) {
      rest = rest.slice(space[0].length);
      continue;
    }
    const match = rest.match(/^(?:\d+(?:[.,]\d+)?|[A-Za-zА-Яа-я_][\w]*|[+\-*/^(),])/u);
    if (!match) {
      throw new FormulaError(`Непонятный символ «${rest.slice(0, 6)}»`);
    }
    tokens.push(match[0].replace(',', '.'));
    rest = rest.slice(match[0].length);
  }
  return tokens;
}

function parseSum(tokens: string[], pos: { index: number }): FormulaNode {
  let node = parseProduct(tokens, pos);
  while (pos.index < tokens.length && (tokens[pos.index] === '+' || tokens[pos.index] === '-')) {
    const op = tokens[pos.index] === '+' ? '+' : '-';
    pos.index += 1;
    node = { kind: 'binary', op, left: node, right: parseProduct(tokens, pos) };
  }
  return node;
}

function parseProduct(tokens: string[], pos: { index: number }): FormulaNode {
  let node = parsePower(tokens, pos);
  while (pos.index < tokens.length && (tokens[pos.index] === '*' || tokens[pos.index] === '/')) {
    const op = tokens[pos.index] === '*' ? '*' : '/';
    pos.index += 1;
    node = { kind: 'binary', op, left: node, right: parsePower(tokens, pos) };
  }
  return node;
}

function parsePower(tokens: string[], pos: { index: number }): FormulaNode {
  const node = parseUnary(tokens, pos);
  if (tokens[pos.index] === '^') {
    pos.index += 1;
    return { kind: 'binary', op: '^', left: node, right: parsePower(tokens, pos) };
  }
  return node;
}

function parseUnary(tokens: string[], pos: { index: number }): FormulaNode {
  const token = tokens[pos.index];
  if (token === '-') {
    pos.index += 1;
    return { kind: 'negate', operand: parseUnary(tokens, pos) };
  }
  if (token === '+') {
    pos.index += 1;
    return parseUnary(tokens, pos);
  }
  return parseAtom(tokens, pos);
}

function parseAtom(tokens: string[], pos: { index: number }): FormulaNode {
  const token = tokens[pos.index];
  if (token === undefined) throw new FormulaError('Формула обрывается');
  if (token === '(') {
    pos.index += 1;
    const node = parseSum(tokens, pos);
    if (tokens[pos.index] !== ')') throw new FormulaError('Не хватает закрывающей скобки');
    pos.index += 1;
    return node;
  }
  if (/^\d/.test(token)) {
    pos.index += 1;
    const raw = Number(token);
    if (!Number.isFinite(raw)) throw new FormulaError(`Непонятное число «${token}»`);
    return { kind: 'number', value: raw, text: token };
  }
  if (IDENTIFIER.test(token)) {
    pos.index += 1;
    if (AGGREGATION_WORDS.has(token.toLowerCase()) && tokens[pos.index] === '(') {
      pos.index += 1;
      const inner = parseSum(tokens, pos);
      if (tokens[pos.index] !== ')') throw new FormulaError('Не хватает закрывающей скобки');
      pos.index += 1;
      if (inner.kind !== 'variable') {
        throw new FormulaError(`Внутри ${token}() ожидается имя колонки`);
      }
      return { kind: 'aggregate', name: token.toLowerCase(), source: inner.name };
    }
    return { kind: 'variable', name: token };
  }
  throw new FormulaError(`Непонятный символ «${token}»`);
}

/**
 * Variables referenced by a `name = expression` formula, in first-appearance
 * order. The left-hand name is not a variable; without an assignment the whole
 * text is treated as an expression.
 */
export function formulaVariables(text: string): string[] {
  const assignment = text.trim().match(/^([^\W\d][\w]*)\s*=\s*(.+)$/u);
  const expression = assignment ? assignment[2] : text;
  const variables: string[] = [];
  for (const token of tokenize(expression)) {
    if (IDENTIFIER.test(token) && !(AGGREGATION_WORDS.has(token.toLowerCase()))) {
      if (!variables.includes(token)) variables.push(token);
    }
  }
  return variables;
}

type FormulaPlan = {
  name: string;
  text: string;
  variables: string[];
  evaluate: (values: Record<string, number>) => number;
};

function evaluateNode(node: FormulaNode, values: Record<string, number>): number {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'variable': {
      const value = values[node.name];
      return Number.isFinite(value) ? value : 0;
    }
    case 'negate':
      return -evaluateNode(node.operand, values);
    case 'aggregate': {
      const value = values[node.source];
      return Number.isFinite(value) ? value : 0;
    }
    case 'binary': {
      const left = evaluateNode(node.left, values);
      const right = evaluateNode(node.right, values);
      switch (node.op) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        case '/': return right === 0 ? 0 : left / right;
        case '^': return Math.pow(left, right);
      }
    }
  }
}

/**
 * Parses a task-style formula such as `revenue = price * quantity …`.
 *
 * The left side is the new column name; the right side is an arithmetic
 * expression. Aggregation words act as identity wrappers (`avg(margin)` = `margin`),
 * so sunner-style names do not break the computation.
 */
export function parseFormula(text: string, existing: readonly string[] = []): FormulaPlan {
  if (text.length > 240) throw new FormulaError('Формула длиннее 240 символов');
  const trimmed = text.trim();
  const assignment = trimmed.match(/^([^\W\d][\w]*)\s*=\s*(.+)$/u);
  if (!assignment) {
    throw new FormulaError('Формула должна выглядеть как «новая_колонка = выражение»');
  }
  const [, rawName, rawExpression] = assignment;
  if (!IDENTIFIER.test(rawName)) {
    throw new FormulaError('Имя колонки: латиница/цифры/_, начинается с буквы');
  }
  if (existing.includes(rawName)) {
    throw new FormulaError(`Колонка «${rawName}» уже существует`);
  }
  const ast = parseExpressionText(rawExpression);
  return {
    name: rawName,
    text: rawExpression,
    variables: collectVariables(ast),
    evaluate: (values) => evaluateNode(ast, values),
  };
}

/**
 * Evaluates a `name = expression` formula against one row. Malformed formulas
 * and non-numeric cells return `NaN`; the engine then omits the cell.
 */
export function evaluateFormulaText(text: string, values: Record<string, number>): number {
  try {
    return parseFormula(text).evaluate(values);
  } catch {
    return Number.NaN;
  }
}

function parseExpressionText(text: string): FormulaNode {
  const tokens = tokenize(text);
  if (tokens.length === 0) throw new FormulaError('Пустое выражение');
  const pos = { index: 0 };
  const ast = parseSum(tokens, pos);
  if (pos.index !== tokens.length) {
    throw new FormulaError(`Лишний фрагмент «${tokens[pos.index]}»`);
  }
  return ast;
}

function collectVariables(node: FormulaNode): string[] {
  const variables: string[] = [];
  const walk = (current: FormulaNode) => {
    if (current.kind === 'variable') {
      if (!variables.includes(current.name)) variables.push(current.name);
    } else if (current.kind === 'aggregate') {
      if (!variables.includes(current.source)) variables.push(current.source);
    } else if (current.kind === 'negate') {
      walk(current.operand);
    } else if (current.kind === 'binary') {
      walk(current.left);
      walk(current.right);
    }
  };
  walk(node);
  return variables;
}

/** Plain-label parser used by the "column = expression" schema field. */
export function parseFormulaForUi(
  text: string,
  existing: readonly string[] = [],
): { ok: true; name: string; variables: string[] } | { ok: false; error: string } {
  try {
    const plan = parseFormula(text, existing);
    return { ok: true, name: plan.name, variables: plan.variables };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Формула не разобрана' };
  }
}

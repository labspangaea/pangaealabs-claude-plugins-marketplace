// tree-web/no-literal-for-constant: `x === 'done'` / `case 'done':` where x's type is a string-literal
// union whose members all belong to one UPPER_CASE `as const` set (RUN_STATE, ASK_STATE, …).
// Type-aware, so a CLI verb (`case 'run':` on a string) or an unrelated 'high' is not flagged.
import ts from 'typescript';
import { ESLintUtils } from '@typescript-eslint/utils';

/** UPPER_CASE `as const` sets of the program: name -> its string values (cached per program). */
const cache = new WeakMap();
function setsOf(program, checker) {
  if (cache.has(program)) return cache.get(program);
  const sets = new Map();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes('/node_modules/')) continue;
    ts.forEachChild(sf, function visit(n) {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        /^[A-Z][A-Z0-9_]*$/.test(n.name.text) &&
        n.initializer &&
        ts.isAsExpression(n.initializer) &&
        n.initializer.type.getText(sf) === 'const'
      ) {
        const t = checker.getTypeAtLocation(n.name);
        const vals = new Set();
        const add = (x) => {
          if (x.isStringLiteral()) vals.add(x.value);
        };
        if (checker.isTupleType(t) || checker.isArrayType(t))
          checker.getTypeArguments(t).forEach(add);
        else for (const p of t.getProperties()) add(checker.getTypeOfSymbolAtLocation(p, n.name));
        if (vals.size) sets.set(n.name.text, vals);
      }
      ts.forEachChild(n, visit);
    });
  }
  cache.set(program, sets);
  return sets;
}
const literalsOf = (t) => {
  const out = [];
  for (const x of t.isUnion() ? t.types : [t]) {
    if (x.isStringLiteral()) out.push(x.value);
    else if (!(x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))) return null;
  }
  return out.length ? out : null;
};

export default ESLintUtils.RuleCreator.withoutDocs({
  meta: {
    type: 'suggestion',
    schema: [],
    messages: { useConstant: "Compare through {{sets}}, not the raw string '{{value}}'." },
  },
  defaultOptions: [],
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    const sets = setsOf(services.program, checker);
    const check = (lit, other) => {
      if (lit?.type !== 'Literal' || typeof lit.value !== 'string') return;
      const lits = literalsOf(services.getTypeAtLocation(other));
      if (!lits) return;
      const owners = [...sets].filter(([, v]) => lits.every((l) => v.has(l))).map(([k]) => k);
      if (owners.length)
        context.report({
          node: lit,
          messageId: 'useConstant',
          data: { sets: owners.join(' | '), value: lit.value },
        });
    };
    return {
      BinaryExpression(node) {
        if (node.operator !== '===' && node.operator !== '!==') return;
        check(node.right, node.left);
        check(node.left, node.right);
      },
      SwitchCase(node) {
        if (node.test) check(node.test, node.parent.discriminant);
      },
    };
  },
});

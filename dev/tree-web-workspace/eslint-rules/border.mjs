// tree-web/border: the app (scripts/app) and the agent part (scripts/agent) are two programs, and
// scripts/shared is a copy in each. So a module takes only its own folder and shared/, and shared/ only
// itself: by an import (of a type too), `import()`, `require`, and any path made from `import.meta`
// (`join(import.meta.dir, …)`, `new URL('…', import.meta.url)`), also through a `const` of the file.
import { posix } from 'node:path';
import { ESLintUtils } from '@typescript-eslint/utils';

const MAY = { app: ['app', 'shared'], agent: ['agent', 'shared'], shared: ['shared'] };
/** The command itself, beside scripts/: the agent part's, and only named (never read) by `file`. */
const LAUNCHER = { file: 'agent/launcher.ts', to: '../tw' };
/** A file of a part, named in a string that no path of this file explains. */
const NAMED = /(?:^|\/)(app|agent|shared)\/[\w./-]*\.(?:ts|js|py|html|json)$/;

const isMeta = (n) => n?.type === 'MetaProperty';
const nameOf = (callee) =>
  callee.type === 'MemberExpression' ? callee.property.name : callee.name;

export default ESLintUtils.RuleCreator.withoutDocs({
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      agent:
        "The agent part takes nothing of the app's ({{to}}): ask the app over HTTP (askApp in appclient.ts), or start its program (program.ts). What both need goes in shared/.",
      app: "The app takes nothing of the agent part's ({{to}}): what both need goes in shared/, and what only the app needs in app/.",
      shared:
        'shared/ is a copy in each part, so it takes nothing of either ({{to}}), no type either: move what it needs into shared/, or this code to the part that uses it.',
      outside:
        '{{to}} is outside this part and shared/, and does not go with them to another repository: keep the file in {{part}}/.',
    },
  },
  defaultOptions: [],
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    const [, root, part] = /^(.*\/tree-web\/scripts)\/(app|agent|shared)\//.exec(file) ?? [];
    if (!part) return {};
    const here = posix.dirname(file);

    /** Reports `path` when it leaves what this part may take; `named`: a path, no import. */
    const check = (node, path, named) => {
      const to = posix.relative(root, path);
      const at = to.split('/')[0];
      if (MAY[part].includes(at)) return;
      const is = (one) => named && file === `${root}/${one.file}` && to === one.to;
      if (is(LAUNCHER)) return;
      const messageId = at in MAY ? part : 'outside';
      context.report({ node, messageId, data: { to: to || 'scripts', part } });
    };

    /** The `const` an identifier is, else undefined. */
    const constOf = (node) => {
      for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
        const found = scope.set.get(node.name);
        if (!found) continue;
        const { type, node: made, parent } = found.defs[0] ?? {};
        return type === 'Variable' && parent.kind === 'const' && made.id.type === 'Identifier'
          ? made.init
          : undefined;
      }
    };
    /** What `node` says as far as it is known: `text`, `whole`, and `meta` when it is a path from here. */
    const valueOf = (node) => {
      if (node?.type === 'Literal' && typeof node.value === 'string')
        return { text: node.value, whole: true };
      if (node?.type === 'TSAsExpression' || node?.type === 'TSNonNullExpression')
        return valueOf(node.expression);
      if (node?.type === 'Identifier') return valueOf(constOf(node));
      if (node?.type === 'MemberExpression') {
        const key = node.computed ? node.property.value : node.property.name;
        if (!isMeta(node.object))
          return key === 'pathname' || key === 'href' ? valueOf(node.object) : undefined;
        if (key === 'dir' || key === 'dirname') return { text: here, whole: true, meta: true };
        if (['path', 'filename', 'url'].includes(key))
          return { text: file, whole: true, meta: true };
        return undefined;
      }
      if (node?.type === 'TemplateLiteral')
        return joined(
          node.quasis.flatMap((q, i) => [
            { text: q.value.cooked, whole: true },
            ...(i < node.expressions.length ? [valueOf(node.expressions[i])] : []),
          ]),
          '',
        );
      if (node?.type === 'BinaryExpression' && node.operator === '+')
        return joined([valueOf(node.left), valueOf(node.right)], '');
      if (node?.type === 'NewExpression' && node.callee.name === 'URL') {
        const [to, from] = node.arguments.map(valueOf);
        if (!from?.meta) return to?.meta ? to : undefined;
        return to && { ...to, text: posix.resolve(posix.dirname(from.text), to.text), meta: true };
      }
      if (node?.type !== 'CallExpression') return undefined;
      const name = nameOf(node.callee);
      if (name === 'join' || name === 'resolve') {
        if (isMeta(node.callee.object) || node.callee.object?.name === 'require') return undefined;
        return joined(node.arguments.map(valueOf), '/');
      }
      if (name === 'dirname' || name === 'fileURLToPath' || name === 'String') {
        const of = valueOf(node.arguments[0]);
        return of && name === 'dirname' ? { ...of, text: posix.dirname(of.text) } : of;
      }
      return undefined;
    };
    /** `parts` as one text, up to the first that isn't known. */
    const joined = (parts, by) => {
      const stop = parts.findIndex((p) => !p?.whole);
      const known = stop < 0 ? parts : parts.slice(0, stop + (parts[stop] ? 1 : 0));
      const from = known.findLastIndex((p) => p.meta);
      if (!known.length) return undefined;
      return {
        text: known
          .slice(Math.max(from, 0))
          .map((p) => p.text)
          .join(by),
        whole: stop < 0,
        meta: from >= 0,
      };
    };

    /** Whether `node` is part of a longer path, which is then the one to check. */
    const inPath = (node) => {
      for (let up = node.parent; up; up = up.parent) {
        if (valueOf(up)?.meta) return true;
        if (up.type.endsWith('Statement') || up.type === 'VariableDeclarator') return false;
      }
      return false;
    };
    const path = (node) => {
      const value = valueOf(node);
      if (value?.meta && !inPath(node)) check(node, posix.resolve(value.text), true);
    };
    const source = (node) => {
      const value = valueOf(node);
      if (value?.text.startsWith('.')) check(node, posix.resolve(here, value.text), false);
      else if (value?.meta) check(node, posix.resolve(value.text), false);
    };
    const sources = new Set();
    const imported = (node) => {
      if (!node) return;
      sources.add(node);
      source(node);
    };
    const text = (node, value) => {
      const named = NAMED.exec(value)?.[1];
      if (!named || MAY[part].includes(named) || sources.has(node)) return;
      const of = node.type === 'TemplateElement' ? node.parent : node;
      if (!valueOf(of)?.meta && !inPath(of))
        context.report({ node, messageId: part, data: { to: value } });
    };

    return {
      ImportDeclaration: (node) => imported(node.source),
      ExportNamedDeclaration: (node) => imported(node.source),
      ExportAllDeclaration: (node) => imported(node.source),
      ImportExpression: (node) => imported(node.source),
      TSImportType: (node) => imported(node.source),
      TSExternalModuleReference: (node) => imported(node.expression),
      CallExpression(node) {
        const { callee } = node;
        const on = callee.object;
        if (
          callee.name === 'require' ||
          (on?.name === 'require' && nameOf(callee) === 'resolve') ||
          (isMeta(on) && ['resolve', 'resolveSync', 'require'].includes(nameOf(callee)))
        )
          imported(node.arguments[0]);
        else path(node);
      },
      NewExpression: path,
      TemplateLiteral: path,
      BinaryExpression: path,
      Literal: (node) => typeof node.value === 'string' && text(node, node.value),
      TemplateElement: (node) => text(node, node.value.cooked),
    };
  },
});

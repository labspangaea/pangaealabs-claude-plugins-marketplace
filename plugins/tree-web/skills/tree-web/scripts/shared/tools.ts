/** The programs tree-web starts, and what to say when one is not there. */
import { basename } from 'node:path';
import { field } from './narrow';

/** The programs tw needs beside git, and where each comes from. */
export const TOOLS = {
  gitleaks: 'brew install gitleaks, or https://github.com/gitleaks/gitleaks/releases',
  uv: 'brew install uv, or https://docs.astral.sh/uv/getting-started/installation/',
  claude: 'https://code.claude.com/docs/en/setup',
  glab: 'brew install glab, or https://gitlab.com/gitlab-org/cli#installation; then glab auth login',
  gh: 'brew install gh, or https://cli.github.com; then gh auth login',
} as const;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `err` from starting `bin`, saying how to get it when the program is not there. */
export function startError(bin: string, err: unknown): Error {
  const how = field(TOOLS, basename(bin));
  return field(err, 'code') === 'ENOENT' && typeof how === 'string'
    ? new Error(`${bin} is not installed (${how})`)
    : new Error(message(err));
}

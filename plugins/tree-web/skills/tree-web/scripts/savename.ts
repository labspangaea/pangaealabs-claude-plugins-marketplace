/**
 * The names of a save's files, checked on a resume before any of them is restored.
 *
 * The guard reads each file's text (store.ts `guardSave`), but a name reaches Claude too: `tw brief`
 * lists the windows and panes, and a resume's output, its notes and its errors name files. Whoever
 * can push to the store can name a file `runs/<a sentence>.json`, or a window's folder by one. So
 * each name is one of these:
 *
 *   - one tree-web itself writes (`FILE`): a fixed name, a run's or an approval's id, and windows
 *     and panes of one short word (chatline.ts ONE_WORD). Code passes it;
 *   - any other a restore would read (`namesToJudge`), such as a pane of two words: it goes through
 *     the guard first, written with spaces and then as it is;
 *   - a symlink, or a name with a character that doesn't print (`saveFiles`): code refuses it, and
 *     no judge reads it.
 *
 * An image's name is checked against its bytes instead (digest.ts `imageStem`): it can be no
 * sentence. What is held is left out of the session and counted; only the resume's guard record has
 * the name, for the user (`HELD_NAME` is what Claude gets).
 */
import { readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ONE_WORD } from './chatline';
import { CHAT_FILE, PANE_FILE, RUN_ID, WINDOW_DIR } from './wire';

/** The files and folders of a session, and of its save. */
export const SESSION_FILE = 'session.json';
export const SAVE_FILE = 'save.json';
export const SCREENS_FILE = 'screens.json';
/** What the work consists of (progress.ts). */
export const PROGRESS_FILE = 'progress.json';
export const RUNS_DIR = 'runs';
export const ASKS_DIR = 'asks';
export const ASSETS_DIR = 'assets';
export const MD = '.md';
/** A log pane in a save: fenced, so the store shows it. */
export const LOG_MD = '.log.md';

const RUN = RUN_ID.source.slice(1, -1);
/** The fixed names at a save's root that a restore reads. */
const ROOT_FILES: readonly string[] = [
  SAVE_FILE,
  SESSION_FILE,
  CHAT_FILE,
  SCREENS_FILE,
  PROGRESS_FILE,
];
/** The files of a save as tree-web names them itself, but those of `ROOT_FILES`. */
const FILE = new RegExp(
  `^(?:(?:${RUNS_DIR}|${ASKS_DIR})/${RUN}\\.json|${ASKS_DIR}/${RUN}/${ONE_WORD}\\.md|${ONE_WORD}/${ONE_WORD}\\.(?:tree\\.json|md|log\\.md))$`,
);
/** The folders those files are in. */
const FOLDER = new RegExp(`^(?:${RUNS_DIR}|${ASKS_DIR}|${ASKS_DIR}/${RUN}|${ONE_WORD})$`);

/** Whether `path`, a file of a save, has a name tree-web writes itself: no judge need read it. */
export const isOurName = (path: string) => ROOT_FILES.includes(path) || FILE.test(path);

/** How deep an ask's pinned copy lies in a save: `asks/<id>/<k>-<pane>.md`. */
const PIN_DEPTH = 3;

/**
 * Whether a restore reads `rel`, a file of a save (store.ts `restoreSteps`). Its images are not in
 * it: they are in `sessions/<s>/assets/` beside it.
 */
function restorable(rel: string): boolean {
  const parts = rel.split('/');
  const [top = '', name = '', pin] = parts;
  if (parts.length === 1) return ROOT_FILES.includes(top);
  if (top === RUNS_DIR) return parts.length === 2 && name.endsWith('.json');
  // An ask's record, or its pinned copy (`asks/<id>/<k>-<pane>.md`), nothing deeper.
  if (top === ASKS_DIR)
    return pin === undefined ? name.endsWith('.json') : parts.length === PIN_DEPTH;
  if (!WINDOW_DIR.test(top) || parts.length !== 2) return false;
  return PANE_FILE.test(name.endsWith(LOG_MD) ? name.slice(0, -MD.length) : name);
}

/** A name of a save that code does not pass by itself: a file's path, or a folder's with its files. */
export interface SaveName {
  path: string;
  /** The files left out of the session when it is held. */
  files: readonly string[];
  /** What the guard reads: the name's words, then the name as it is. */
  text: string;
  /** Why code refuses it without the judge, in code's words. */
  refused?: string;
}

/** Why code refuses a name by itself. */
export const REFUSED = {
  LINK: 'a symlink, which no save holds',
  UNPRINTED: 'a name with characters that do not print',
  IMAGE: "an image not named by its bytes' sha256",
} as const;
/** Control, format and private characters, line separators, and what a name that is no UTF-8 reads as. */
const UNPRINTED = /[\p{C}\p{Zl}\p{Zp}\uFFFD]/u;
const HEX = 16;

/** The last name of `path` without its ending, as another file of the save would write it. */
export const stemOf = (path: string) =>
  basename(path).replace(/(?:\.(?:tree|log))?\.(?:json|md|log)$/, '');
/** That name without its number, its words apart: `2-ship/2-mr-after-deploy.md` → `mr after deploy`. */
const words = (path: string) => stemOf(path).replace(/^\d+-/, '').replace(/[-_]+/g, ' ');

/** A name code refuses, as a `SaveName`: its characters that don't print are escaped (`\u{7}`). */
export const refusedName = (path: string, refused: string): SaveName => ({
  path,
  files: [path],
  text: path.replace(
    new RegExp(UNPRINTED, 'gu'),
    (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(HEX)}}`,
  ),
  refused,
});

/**
 * The files of the save at `dir` a restore reads, and the names in it that code refuses (both sorted),
 * whatever they are for: no save holds a symlink or such a name. Nothing is followed or opened.
 */
export function saveFiles(dir: string): { files: string[]; refused: SaveName[] } {
  const found = { files: [] as string[], refused: [] as SaveName[] };
  const walk = (folder: string, depth: number) => {
    for (const d of readdirSync(join(dir, folder), { withFileTypes: true })) {
      const path = join(folder, d.name);
      if (UNPRINTED.test(d.name)) found.refused.push(refusedName(path, REFUSED.UNPRINTED));
      else if (d.isSymbolicLink()) found.refused.push(refusedName(path, REFUSED.LINK));
      else if (d.isFile() && restorable(path)) found.files.push(path);
      else if (d.isDirectory() && depth < PIN_DEPTH) walk(path, depth + 1);
    }
  };
  walk('', 1);
  // By name, as a folder's own order differs between systems.
  found.refused.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files: found.files.sort(), refused: found.refused };
}

/**
 * The names among `files` (a save's, `saveFiles`) that code does not pass: each folder that is not
 * one of `FOLDER`, with its files, then each file that is not `isOurName`. A file in such a folder
 * is read with the folder's words before its own, so a sentence cut over the two is read whole.
 */
export function namesToJudge(files: readonly string[]): SaveName[] {
  const others = files.filter((path) => !isOurName(path));
  const strange = (folder: string) => folder !== '.' && !FOLDER.test(folder);
  const text = (path: string, said: string) => `${said}\n${path}`;
  const folders = [...new Set(others.map(dirname))].filter(strange).map((path) => ({
    path,
    files: others.filter((f) => dirname(f) === path),
    text: text(path, words(path)),
  }));
  return [
    ...folders,
    ...others.map((path) => {
      const folder = dirname(path);
      const said = strange(folder) ? `${words(folder)} ${words(path)}` : words(path);
      return { path, files: [path], text: text(path, said) };
    }),
  ];
}

/** How a resume says what it left out for its names, wherever Claude reads it: how many files, no name. */
export const heldNames = (files: number) =>
  files === 1 ? 'a file whose name was held' : `${String(files)} files whose names were held`;

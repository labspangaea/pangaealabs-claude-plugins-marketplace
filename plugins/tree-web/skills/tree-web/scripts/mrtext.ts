/**
 * The links in an MR's or PR's text (`tw mr`): the session's images, which the final swaps for
 * their uploads on the host and changes nothing else, and those that work only on this machine.
 */
import { redactFast } from './guard';

/** A link to a session image, up to its closing bracket; an image's alt text stands before it. */
const SESSION_IMAGE = /\]\(\/api\/s\/[a-z0-9-]+\/asset\/([a-z2-7]{52}\.(?:png|jpg|gif|webp))\)/g;
/** What GitLab returns for an uploaded image, whole: its name, its link, maybe its size. */
const UPLOADED =
  /^!\[[^\]\n]*\]\((\/uploads\/[0-9a-f]+\/([\w.+-]+))\)(?:\{(?:width|height)=\d+(?: (?:width|height)=\d+)*\})?$/;
/** What GitHub writes for an image put in a comment box: markdown or its tag, whole. */
const ATTACHED =
  /^(?:!\[[^\]\n]*\]\(|<img(?: (?:width|height|alt)="[^"\n]*")* src=")(https:\/\/[\w.-]+\/user-attachments\/assets\/([0-9a-f-]{36}))(?:\)|" ?\/?>)$/;
/** Where a link leads nowhere for a colleague: this machine, its files, tw's own page. */
const LOCAL = String.raw`(?:https?:\/\/(?:localhost|127\.[\d.]+|0\.0\.0\.0|\[::1\])(?![\w.-])|file:)`;
const LOCAL_LINK = new RegExp(
  String.raw`^(?:${LOCAL}|\/(?:Users|home|tmp)\/)|\/api\/s\/[^/]+\/asset\/`,
  'i',
);
/** In a page's HTML: a link's address, or a bare local one, which GitLab makes a link of. */
const ADDRESS = new RegExp(String.raw` (?:href|src)="([^"]*)"|${LOCAL}[^\s<"]*`, 'gi');

/** The session images `text` shows, each once. */
export const imagesIn = (text: string): string[] => [
  ...new Set([...text.matchAll(SESSION_IMAGE)].map((m) => m[1] ?? '')),
];

/** An upload's link in its markdown; undefined when the markdown is anything but one upload. */
function uploadLink(value: string): string | undefined {
  const [, link, file = ''] = UPLOADED.exec(value.trim()) ?? ATTACHED.exec(value.trim()) ?? [];
  return redactFast(file) === file ? link : undefined;
}

/**
 * What is wrong with `uploads` (uploads.json: image → the markdown its host returned) for `text`: a
 * name the text shows no image of, or a value that is more than an upload; null when nothing is.
 */
export function wrongUpload(text: string, uploads: Record<string, string>): string | null {
  const images = imagesIn(text);
  for (const [name, value] of Object.entries(uploads)) {
    if (!images.includes(name)) return `uploads.json, ${name}: the text shows no such image`;
    if (uploadLink(value) === undefined)
      return `uploads.json, ${name}: expected only the markdown GitLab returned for the image, ![name](/uploads/<hex>/<file>), or GitHub's, ![name](https://github.com/user-attachments/assets/<id>)`;
  }
  return null;
}

/** `text` with each session image's link swapped for its upload's; the alt text stays. */
export const swapImages = (text: string, uploads: Record<string, string>): string =>
  text.replace(SESSION_IMAGE, (all, name: string) => {
    const link = uploadLink(uploads[name] ?? '');
    return link === undefined ? all : `](${link})`;
  });

/**
 * The links in `text`, code left out, that work only on this machine, each as `line <n>: <link>`.
 * A session image is none: the final swaps it.
 */
export function localLinks(text: string): string[] {
  const swapped = text.replace(SESSION_IMAGE, '](/uploads/)');
  const html = Bun.markdown.html(swapped).replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, '');
  const lines = swapped.split('\n');
  const links = [...html.matchAll(ADDRESS)].map((m) => (m[1] ?? m[0]).replaceAll('&amp;', '&'));
  return [...new Set(links.filter((x) => LOCAL_LINK.test(x)))].map(
    (link) => `line ${String(lines.findIndex((l) => l.includes(link)) + 1)}: ${link}`,
  );
}

/** The first line in which `now` differs from `was`, as it is now; null when none does. */
export function firstChange(was: string, now: string): { line: number; now: string } | null {
  if (was === now) return null;
  const [before, after] = [was.split('\n'), now.split('\n')];
  const i = after.findIndex((l, k) => l !== before[k]);
  const at = i < 0 ? after.length : i;
  return { line: at + 1, now: after[at] ?? '' };
}

/** A name as an image's alt text: a bracket in it would end it. */
export const altText = (name: string) => name.replace(/[\\[\]]/g, '\\$&');

/**
 * What `tw new-session` reads from the issues' host, with the user's own gh or glab: each issue, its
 * comments, and the images the app asks for once it guarded the texts. This is the agent part's: the
 * app checks the call, pins the repos, guards every text and writes the session. An image is fetched
 * only when the app wants it, and only from the issue's own texts, so none of a held text is.
 */
import { MAX_FAILED_CHARS, MAX_JSON, MAX_JSON_MIB, type CollectEnd } from '../shared/contract';
import { hostOf, type Host } from '../shared/host';
import { HOSTS, type OnHost } from '../shared/links';
import { arrayOf, field, isNumber, isOneOf, isShape, isString, opt } from '../shared/narrow';
import { isBegun, message, notBegun, persist, reporter, type Work } from './runner';
import { KIB } from '../shared/wire';

interface Wanted extends OnHost {
  iid: number;
}
const isPinned = isShape<{ issues: Wanted[] }>({
  issues: arrayOf(
    isShape<Wanted>({
      web: isString,
      host: opt((x): x is (typeof HOSTS)[number] => isOneOf(HOSTS, x)),
      iid: isNumber,
    }),
  ),
});
const isWants = isShape<{ wants: { issue: number; url: string }[]; seq: number }>({
  wants: arrayOf(isShape<{ issue: number; url: string }>({ issue: isNumber, url: isString })),
  seq: isNumber,
});

const failure = (err: unknown) => message(err).slice(0, MAX_FAILED_CHARS);

/** Reads `wanted`, and gives each issue's host, which knows where its images are. */
async function readIssues(wanted: readonly Wanted[]): Promise<{ end: CollectEnd; hosts: Host[] }> {
  const start = performance.now();
  const took = () => Math.round(performance.now() - start);
  const hosts: Host[] = [];
  const issues = [];
  try {
    for (const { iid, ...repo } of wanted) {
      const host = hostOf(repo);
      hosts.push(host);
      const issue = await host.issue(iid);
      issues.push({ issue, notes: await host.comments({ kind: 'issue', n: iid }) });
    }
    const end = { ms: took(), issues };
    // The rest of its report is a few bytes.
    if (Buffer.byteLength(JSON.stringify(end)) > MAX_JSON - KIB)
      throw new Error(
        `the texts of the issues are over ${String(MAX_JSON_MIB)} MB together: give fewer issues`,
      );
    return { end, hosts };
  } catch (err) {
    return { end: { ms: took(), failed: failure(err) }, hosts };
  }
}

/** `tw new-session`: its run's record. */
export async function runCollect(
  { ask, at }: Work,
  fields: {
    issue: string[];
    repos: { name: string; path: string; ref: string }[];
    steps: string[];
    template?: string | undefined;
  },
): Promise<unknown> {
  const begun = await ask(`${at}/runs`, { chain: 'collect', ...fields, pid: process.pid });
  if (!isBegun(begun)) throw notBegun();
  const run = `${at}/runs/${begun.run}` as const;
  // A repo could not be pinned: the record says why.
  if (!isPinned(begun)) return persist((start) => ask(run, undefined, start));
  const report = reporter(ask, `${run}/report`);
  const { end, hosts } = await readIssues(begun.issues);
  const said = await report.end(end);
  if (!isWants(said) || 'failed' in end) return said;
  // It says that it is alive while the images come: up to 20, a minute each.
  const alive = reporter(ask, `${run}/report`, said.seq);
  const images = [];
  for (const [want, { issue, url }] of said.wants.entries()) {
    try {
      const { issue: read, notes = [] } = end.issues[issue] ?? {};
      const image = [read, ...notes]
        .flatMap((x) => hosts[issue]?.images(x?.body ?? '') ?? [])
        .find((x) => x.url === url);
      if (!image) throw new Error('the issue shows no such image');
      const bytes = await image.bytes();
      const to = `${at}/assets?run=${begun.run}&want=${String(want)}` as const;
      const asset = field(await persist((start) => ask(to, bytes, start)), 'asset');
      images.push({ asset: String(asset) });
    } catch (err) {
      images.push({ failed: failure(err) });
    }
  }
  return alive.end({ images });
}

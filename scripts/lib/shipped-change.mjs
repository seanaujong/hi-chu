// Does the work past the last release change what a release would SHIP?
//
// A commit count can't answer that. Dependabot lands a dev-tool bump every week — vitest,
// oxlint, puppeteer, a pinned action — and each is a real commit on main that nobody would
// cut a release for, because the zip it would produce is byte-for-byte the one already in
// the Chrome Web Store. Counting those as unreleased work made the weekly drift alarm go red
// on a release with nothing in it, and an alarm that is red for no reason is one people learn
// to read past — which disarms it for the forgotten release it exists to catch.
//
// Why the BUILT OUTPUT, not a filter over which paths a commit touched: the shipped bytes
// depend on files that look like tooling. esbuild is a devDependency and it writes
// content.js; build.mjs is not under src/; package-lock.json pins both. A path rule would
// have to guess which of those matter, and guess again whenever the build changes. Building
// at both ends and comparing is the answer to the question actually being asked.
//
// Two pure judgements live here, so a test can hand them any case directly; the building and
// hashing that feed them is `release-status.mjs`'s job, the way `publish-verdict.mjs` takes
// its evidence as data.

/**
 * Which files differ between two built artifacts, each a `{path: sha256}` map of dist/.
 * Sorted by path, so the same two builds always describe themselves the same way.
 */
export function artifactDiff(before, after) {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return paths.flatMap((path) => {
    if (!(path in before)) return [{path, change: 'added'}];
    if (!(path in after)) return [{path, change: 'removed'}];
    return before[path] === after[path] ? [] : [{path, change: 'changed'}];
  });
}

/**
 * Should unreleased work fail the build?
 *
 * `shipped` is what comparing the two builds found: `{state: 'identical'}`,
 * `{state: 'differs', files}`, `{state: 'unknown'}` when either build could not be made, or
 * `null` when nobody asked. Only a PROVEN no-op silences the alarm — an unknown or unmeasured
 * comparison falls back to the commit count, because "I couldn't tell" must never read as
 * "nothing to ship".
 */
export function driftIsStale({state, daysStale, failAfter, shipped}) {
  if (state !== 'unreleased' || !Number.isFinite(failAfter)) return false;
  if (shipped?.state === 'identical') return false;
  return (daysStale ?? 0) >= failAfter;
}

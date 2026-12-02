import {describe, it, expect} from 'vitest';
import {artifactDiff, driftIsStale} from './shipped-change.mjs';

describe('artifactDiff', () => {
  it('is empty for byte-identical builds', () => {
    const build = {'content.js': 'aa', 'manifest.json': 'bb'};
    expect(artifactDiff(build, {...build})).toEqual([]);
  });

  it('names every added, removed and changed file, sorted by path', () => {
    expect(artifactDiff(
      {'content.js': 'aa', 'icons/16.png': 'cc', 'manifest.json': 'bb'},
      {'content.js': 'a2', 'icons/32.png': 'dd', 'manifest.json': 'bb'},
    )).toEqual([
      {path: 'content.js', change: 'changed'},
      {path: 'icons/16.png', change: 'removed'},
      {path: 'icons/32.png', change: 'added'},
    ]);
  });
});

describe('driftIsStale', () => {
  const overdue = {state: 'unreleased', daysStale: 65, failAfter: 14};

  it('fires on overdue work that changes the build', () => {
    expect(driftIsStale({...overdue, shipped: {state: 'differs', files: []}})).toBe(true);
  });

  // The case that kept the weekly run red for two months: nine dev-tool bumps, dist/ identical.
  it('stays quiet when the build is proven identical, however old the drift', () => {
    expect(driftIsStale({...overdue, shipped: {state: 'identical'}})).toBe(false);
  });

  it('still fires when the comparison could not be made — unknown is not a no-op', () => {
    expect(driftIsStale({...overdue, shipped: {state: 'unknown'}})).toBe(true);
  });

  it('falls back to the commit count when nobody compared builds', () => {
    expect(driftIsStale({...overdue, shipped: null})).toBe(true);
  });

  it('respects the threshold and the other states', () => {
    expect(driftIsStale({...overdue, daysStale: 13, shipped: null})).toBe(false);
    expect(driftIsStale({...overdue, failAfter: NaN, shipped: null})).toBe(false);
    expect(driftIsStale({...overdue, state: 'pending', shipped: null})).toBe(false);
    expect(driftIsStale({...overdue, state: 'in-sync', shipped: null})).toBe(false);
  });
});

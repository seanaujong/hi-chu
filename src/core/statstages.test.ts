import {describe, it, expect} from 'vitest';
import {describeStageChange, stageChangeOf, stagesAfter, touchesSpeed} from './statstages.js';
import type {ResolvedMon} from './types.js';

function mon(over: Partial<ResolvedMon> = {}): ResolvedMon {
  return {
    speciesForme: 'Corviknight',
    level: 80,
    nature: 'Serious',
    evs: {hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85},
    ivs: {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31},
    ability: undefined,
    item: undefined,
    status: undefined,
    boosts: {},
    hpPercent: 1,
    teraType: undefined,
    terastallized: false,
    possibleMoves: [],
    timesAttacked: 0,
    ...over,
  };
}

describe('stageChangeOf: which moves change a range-bearing stage', () => {
  it('reads the measured table by move id, from the display name', () => {
    expect(stageChangeOf('Iron Defense')).toEqual({user: {def: 2}});
    expect(stageChangeOf('Growl')).toEqual({target: {atk: -1}});
  });

  it('carries the moves that change a stage in code, not in their boosts field', () => {
    expect(stageChangeOf('Strength Sap')).toEqual({target: {atk: -1}});
    expect(stageChangeOf('Belly Drum')).toEqual({user: {atk: 12}});
  });

  it('doubles Growth under the sun, as its own onModifyMove does', () => {
    expect(stageChangeOf('Growth')).toEqual({user: {atk: 1, spa: 1}});
    expect(stageChangeOf('Growth', 'Sun')).toEqual({user: {atk: 2, spa: 2}});
    expect(stageChangeOf('Growth', 'Harsh Sunshine')).toEqual({user: {atk: 2, spa: 2}});
  });

  it('knows nothing about a move that changes no range — accuracy/evasion, or no stages at all', () => {
    expect(stageChangeOf('Sand Attack')).toBeUndefined();
    expect(stageChangeOf('Minimize')).toBeUndefined();
    expect(stageChangeOf('Thunder Wave')).toBeUndefined();
    expect(stageChangeOf('Earthquake')).toBeUndefined();
  });
});

describe('stagesAfter: what the change actually lands as, per holder', () => {
  it('adds to the stages already standing and clamps at ±6', () => {
    expect(stagesAfter(mon({boosts: {def: 5}}), {def: 2}, false)).toEqual({def: 6});
    expect(stagesAfter(mon({boosts: {atk: -6}}), {atk: -1}, true)).toEqual({atk: -6});
    expect(stagesAfter(mon({boosts: {atk: -1}}), {atk: 12}, false)).toEqual({atk: 6}); // Belly Drum
  });

  it('inverts under Contrary and doubles under Simple', () => {
    expect(stagesAfter(mon({ability: 'Contrary'}), {def: -1, spd: -1, atk: 2}, false)).toEqual({def: 1, spd: 1, atk: -2});
    expect(stagesAfter(mon({ability: 'Simple'}), {def: 2}, false)).toEqual({def: 4});
  });

  it('lets an opponent-caused drop be refused — and only an opponent-caused one', () => {
    expect(stagesAfter(mon({ability: 'Clear Body'}), {atk: -1}, true)).toEqual({});
    expect(stagesAfter(mon({item: 'Clear Amulet'}), {atk: -1}, true)).toEqual({});
    expect(stagesAfter(mon({ability: 'Hyper Cutter'}), {atk: -1, def: -1}, true)).toEqual({def: -1});
    // Shell Smash's drop is the user's own doing, so Clear Body does nothing for it.
    expect(stagesAfter(mon({ability: 'Clear Body'}), {def: -1, atk: 2}, false)).toEqual({def: -1, atk: 2});
  });

  it('lets Good as Gold refuse the whole status move, raises included', () => {
    expect(stagesAfter(mon({ability: 'Good as Gold'}), {atk: 2, def: -2}, true)).toEqual({});
  });

  it('answers a drop under Defiant/Competitive, but not a refused one', () => {
    expect(stagesAfter(mon({ability: 'Defiant'}), {atk: -1}, true)).toEqual({atk: 1});
    expect(stagesAfter(mon({ability: 'Competitive'}), {atk: -2}, true)).toEqual({atk: -2, spa: 2});
    expect(stagesAfter(mon({ability: 'Defiant'}), {spa: 1}, true)).toEqual({spa: 1});
  });

  it('undoes a surviving drop under White Herb', () => {
    expect(stagesAfter(mon({item: 'White Herb'}), {def: -1, spd: -1, atk: 2, spa: 2, spe: 2}, false)).toEqual({def: 0, spd: 0, atk: 2, spa: 2, spe: 2});
  });
});

describe('describing a change', () => {
  it('states the nominal change, the target marked as the foe’s', () => {
    expect(describeStageChange({user: {def: 2}})).toBe('+2 Def');
    expect(describeStageChange({target: {atk: -1}})).toBe('foe −1 Atk');
    expect(describeStageChange({user: {atk: 12}})).toBe('+6 Atk');
    expect(describeStageChange({user: {def: -1, spd: -1, atk: 2, spa: 2, spe: 2}})).toBe('+2 Atk, −1 Def, +2 SpA, −1 SpD, +2 Spe');
  });

  it('flags only a Speed change as able to move the ⚡ verdict', () => {
    expect(touchesSpeed({user: {atk: 1, spe: 1}})).toBe(true);
    expect(touchesSpeed({target: {spe: -2}})).toBe(true);
    expect(touchesSpeed({user: {def: 2}})).toBe(false);
  });
});

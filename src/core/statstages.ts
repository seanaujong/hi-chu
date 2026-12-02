// The stat-stage law: what a stat-changing status move leaves the board looking like.
//
// A move like Iron Defense or Strength Sap deals no damage, so the move tooltip's ordinary
// question ("what does this do to them?") has no number to answer it with. The question a
// player is really asking is "what do the ranges look like AFTER?" — and every range already
// has a law of its own (damage.ts, speed.ts). What this module owns is the one step those
// laws cannot take for themselves: turning a move into the stage change it actually LANDS,
// on the Pokémon it actually lands on. The ranges are then the existing calc run twice, once
// on the board as it is and once on the board this returns.
//
// @smogon/calc's move data has no stat-stage field at all (`'Iron Defense': {bp: 0,
// category: 'Status'}` and nothing more), so the table here is MEASURED from Showdown's own
// dex — `npm run status-move-data` re-derives it and fails on disagreement, the same
// discipline `movetargets.ts` and `movefails.ts` hold. Its scope is deliberate: Status moves
// only, gen 9, and only the five stats a range reads. Accuracy and evasion change no range,
// and a damaging move's own drop (Draco Meteor) belongs to the turn after, not this hover.
//
// What happens between the move and the stage is where the honesty lives, and it is per
// HOLDER: Contrary inverts, Simple doubles, White Herb undoes a drop. A drop the OPPONENT
// causes can also be refused (Clear Body and kin, Clear Amulet, Good as Gold refusing the
// status move outright) or answered (Defiant, Competitive). Every one of those is a fact about
// one still-possible set, so the change is applied per variant and the existing bucketing
// shows what survives — a Corviknight that might be Pressure or Mirror Armor gets a span,
// never a guess.
//
// Two reflections are deliberate gaps: Magic Bounce and Mirror Armor send the change back at
// the user, which would make OUR after-state depend on which foe set is real. Both are
// treated as refusals — true about the foe, silent about us — which errs toward missing a
// change rather than claiming one. Curse (its effect depends on the user's type), Parting
// Shot (the user leaves the field) and the ally-only moves (Coaching, Aromatic Mist) are out
// of scope for the same reason a damaging move's drop is: the after-state they make is not
// one this hover's matchup is about.
//
// Pure: no DOM, no network, no @smogon/calc.

import {toId} from './facts.js';
import type {BoostableStat, ResolvedMon, WeatherName} from './types.js';

/** A change in stat stages, before any ability or item has had its say. */
export type StageDelta = Readonly<Partial<Record<BoostableStat, number>>>;

/** Who a move's stage change lands on. A move may touch both (Spicy Extract touches only the
 *  target, Shell Smash only the user), but the table is written per move, not per side. */
export interface StageChange {
  readonly user?: StageDelta;
  readonly target?: StageDelta;
}

/**
 * Every gen 9 Status move whose `boosts` field changes one of the five range-bearing stats,
 * measured from Showdown's dex (`npm run status-move-data`). Keyed by move id. A move whose
 * `boosts` touch only accuracy/evasion (Sand Attack, Minimize) is absent on purpose.
 */
export const STAGE_MOVES: ReadonlyMap<string, StageChange> = new Map<string, StageChange>([
  ['acidarmor', {user: {def: 2}}],
  ['agility', {user: {spe: 2}}],
  ['amnesia', {user: {spd: 2}}],
  ['babydolleyes', {target: {atk: -1}}],
  ['bulkup', {user: {atk: 1, def: 1}}],
  ['calmmind', {user: {spa: 1, spd: 1}}],
  ['charge', {user: {spd: 1}}],
  ['charm', {target: {atk: -2}}],
  ['clangoroussoul', {user: {atk: 1, def: 1, spa: 1, spd: 1, spe: 1}}],
  ['coil', {user: {atk: 1, def: 1}}],
  ['confide', {target: {spa: -1}}],
  ['cosmicpower', {user: {def: 1, spd: 1}}],
  ['cottonguard', {user: {def: 3}}],
  ['cottonspore', {target: {spe: -2}}],
  ['decorate', {target: {atk: 2, spa: 2}}],
  ['defendorder', {user: {def: 1, spd: 1}}],
  ['defensecurl', {user: {def: 1}}],
  ['dragondance', {user: {atk: 1, spe: 1}}],
  ['eerieimpulse', {target: {spa: -2}}],
  ['faketears', {target: {spd: -2}}],
  ['featherdance', {target: {atk: -2}}],
  ['filletaway', {user: {atk: 2, spa: 2, spe: 2}}],
  ['flatter', {target: {spa: 1}}],
  ['growl', {target: {atk: -1}}],
  ['growth', {user: {atk: 1, spa: 1}}],
  ['harden', {user: {def: 1}}],
  ['honeclaws', {user: {atk: 1}}],
  ['howl', {user: {atk: 1}}],
  ['irondefense', {user: {def: 2}}],
  ['leer', {target: {def: -1}}],
  ['memento', {target: {atk: -2, spa: -2}}],
  ['metalsound', {target: {spd: -2}}],
  ['nastyplot', {user: {spa: 2}}],
  ['nobleroar', {target: {atk: -1, spa: -1}}],
  ['noretreat', {user: {atk: 1, def: 1, spa: 1, spd: 1, spe: 1}}],
  ['playnice', {target: {atk: -1}}],
  ['quiverdance', {user: {spa: 1, spd: 1, spe: 1}}],
  ['rockpolish', {user: {spe: 2}}],
  ['scaryface', {target: {spe: -2}}],
  ['screech', {target: {def: -2}}],
  ['shellsmash', {user: {def: -1, spd: -1, atk: 2, spa: 2, spe: 2}}],
  ['shelter', {user: {def: 2}}],
  ['shiftgear', {user: {spe: 2, atk: 1}}],
  ['spicyextract', {target: {atk: 2, def: -2}}],
  ['stringshot', {target: {spe: -2}}],
  ['swagger', {target: {atk: 2}}],
  ['swordsdance', {user: {atk: 2}}],
  ['tailglow', {user: {spa: 3}}],
  ['tailwhip', {target: {def: -1}}],
  ['tarshot', {target: {spe: -1}}],
  ['tearfullook', {target: {atk: -1, spa: -1}}],
  ['tickle', {target: {atk: -1, def: -1}}],
  ['toxicthread', {target: {spe: -1}}],
  ['victorydance', {user: {atk: 1, def: 1, spe: 1}}],
  ['withdraw', {user: {def: 1}}],
  ['workup', {user: {atk: 1, spa: 1}}],
]);

/**
 * The moves that change a stage in code rather than in their `boosts` field, so no
 * measurement of that field can find them. Each is read from its own `onHit` in Showdown's
 * `data/moves.ts`; the measuring script asserts they still carry no `boosts` field, so a
 * move that grows one moves into `STAGE_MOVES` rather than living in both.
 *
 * - Strength Sap lowers the target's Attack by one AFTER reading it for the heal.
 * - Belly Drum maximises Attack: +12 clamps to +6 from any starting stage, which is exactly
 *   what `this.boost({atk: 12})` does in the sim.
 */
export const STAGE_MOVES_BY_CODE: ReadonlyMap<string, StageChange> = new Map<string, StageChange>([
  ['strengthsap', {target: {atk: -1}}],
  ['bellydrum', {user: {atk: 12}}],
]);

/** Growth's `onModifyMove`: +2/+2 instead of +1/+1 under the sun. */
const GROWTH_IN_SUN: StageChange = {user: {atk: 2, spa: 2}};
const SUNNY: ReadonlySet<WeatherName> = new Set(['Sun', 'Harsh Sunshine']);

/** The stage change `moveName` makes, or undefined for a move that makes none. */
export function stageChangeOf(moveName: string, weather?: WeatherName): StageChange | undefined {
  const id = toId(moveName);
  if (id === 'growth' && weather && SUNNY.has(weather)) return GROWTH_IN_SUN;
  return STAGE_MOVES.get(id) ?? STAGE_MOVES_BY_CODE.get(id);
}

/** Abilities that refuse every drop an opponent causes. Mirror Armor reflects rather than
 *  refuses — see the module header for why it is treated as a refusal here. */
const REFUSES_ALL_DROPS: ReadonlySet<string> = new Set(['clearbody', 'whitesmoke', 'fullmetalbody', 'mirrorarmor']);
/** Abilities that refuse a drop to ONE stat. */
const REFUSES_ONE_DROP: ReadonlyMap<string, BoostableStat> = new Map([['hypercutter', 'atk'], ['bigpecks', 'def']]);
/** Abilities that refuse an opponent's status move outright — the move never arrives. */
const REFUSES_STATUS_MOVES: ReadonlySet<string> = new Set(['goodasgold', 'magicbounce']);
/** Abilities that answer an opponent-caused drop with a +2 of their own. */
const ANSWERS_DROPS: ReadonlyMap<string, BoostableStat> = new Map([['defiant', 'atk'], ['competitive', 'spa']]);

const STATS: readonly BoostableStat[] = ['atk', 'def', 'spa', 'spd', 'spe'];

/**
 * The stages `mon` ends up on after `delta` reaches it. `byOpponent` is whether the change
 * comes from the other side — only then can it be refused or answered. Contrary and Simple
 * act first (they change the delta itself), the refusals next, then the clamp to [-6, 6],
 * then White Herb, which undoes whatever drop survived.
 */
export function stagesAfter(mon: ResolvedMon, delta: StageDelta, byOpponent: boolean): ResolvedMon['boosts'] {
  const ability = toId(mon.ability ?? '');
  const item = toId(mon.item ?? '');
  if (byOpponent && REFUSES_STATUS_MOVES.has(ability)) return mon.boosts;

  const scale = ability === 'contrary' ? -1 : ability === 'simple' ? 2 : 1;
  const refusesDrop = (stat: BoostableStat): boolean =>
    byOpponent && (REFUSES_ALL_DROPS.has(ability) || REFUSES_ONE_DROP.get(ability) === stat || item === 'clearamulet');

  const out: Partial<Record<BoostableStat, number>> = {...mon.boosts};
  let dropped = false;
  for (const stat of STATS) {
    const raw = delta[stat];
    if (raw === undefined) continue;
    const change = raw * scale;
    if (change < 0 && refusesDrop(stat)) continue;
    const before = out[stat] ?? 0;
    const after = Math.max(-6, Math.min(6, before + change));
    if (after < before) dropped = true;
    out[stat] = after;
  }
  const answer = ANSWERS_DROPS.get(ability);
  if (byOpponent && dropped && answer) out[answer] = Math.min(6, (out[answer] ?? 0) + 2);
  if (item === 'whiteherb') for (const stat of STATS) if ((out[stat] ?? 0) < 0) out[stat] = 0;
  return out;
}

/** `mon` standing on its after-stages. */
export function withStagesAfter(mon: ResolvedMon, delta: StageDelta | undefined, byOpponent: boolean): ResolvedMon {
  return delta ? {...mon, boosts: stagesAfter(mon, delta, byOpponent)} : mon;
}

/** Whether a change touches Speed on either side — the only case the ⚡ verdict can move. */
export function touchesSpeed(change: StageChange): boolean {
  return change.user?.spe !== undefined || change.target?.spe !== undefined;
}

const STAT_LABEL: Readonly<Record<BoostableStat, string>> = {atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe'};

function deltaText(delta: StageDelta): string {
  return STATS.filter((s) => delta[s] !== undefined)
    .map((s) => {
      const n = delta[s]!;
      // Belly Drum's +12 is the sim's way of saying "maximise"; a reader knows it as +6.
      return `${n > 0 ? '+' : '−'}${Math.min(Math.abs(n), 6)} ${STAT_LABEL[s]}`;
    })
    .join(', ');
}

/** "+2 Def" for a self-buff, "foe −1 Atk" for a drop on the target — the NOMINAL change, the
 *  one the move's own text states; the per-holder outcome is what the ranges below it show. */
export function describeStageChange(change: StageChange): string {
  const parts = [
    ...(change.user ? [deltaText(change.user)] : []),
    ...(change.target ? [`foe ${deltaText(change.target)}`] : []),
  ];
  return parts.join('; ');
}

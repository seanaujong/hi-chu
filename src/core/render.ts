// Turn calc results and set knowledge into the HTML we splice into Showdown's
// tooltips. The layout deliberately mirrors the original Randbats Tooltip — the
// point of this extension is that familiar look with better numbers underneath:
//
//   renderMoveSection — a "Damage:" line for one move vs the current target
//     (move-button hover), plus KO chance and the true multi-hit breakdown.
//   renderSetsSection — per-set blocks (Pokémon hover): each candidate set kept
//     whole with its Abilities/Items/Tera Types/Moves lines, reveals marked ✓,
//     and damage ranges beside the opponent's possible moves.
//
// Pure: a model in, a string out. That is deliberate — rendering is the part most
// tempting to "just eyeball in the browser", so we make the frame a value and
// snapshot it. No DOM, no @smogon/calc here.

import type {DamageReport, PainSplitReport} from './damage.js';
import type {DamageBucket} from './variants.js';
import type {FailReason} from './movefails.js';
import type {SpeedOrder, SpeedOutcome} from './speed.js';
import type {StrengthSapReport} from './strengthsap.js';
import type {Gimmick, KnownOption, StatusName} from './types.js';

/** Escape the few characters that matter when injecting into innerHTML. */
function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]!);
}

/** A 0..1 fraction as a tidy percentage string ("100%", "62.5%"). */
function pct1(fraction: number): string {
  return `${Math.round(fraction * 1000) / 10}%`;
}

/** A raw HP amount as a percentage of the defender's max HP. */
function asPercent(raw: number, maxHP: number): number {
  return Math.round((raw / maxHP) * 1000) / 10;
}

/** Human-readable single-use KO chance. */
export function koText(chance: number): string {
  if (chance >= 0.9995) return 'guaranteed KO';
  if (chance <= 0) return '';
  if (chance < 0.005) return '<1% to KO';
  return `${Math.round(chance * 100)}% to KO`;
}

/** The "2–5 hits" / per-hit detail for a multi-hit move. A single use always lands a
 *  whole number of hits, so this states the range those hits can fall in rather than
 *  an average across it — a move can land 3 hits or 4, never 3.1. */
function multiHitDetail(r: DamageReport): string {
  if (!r.multiHit) return '';
  const counts = r.multiHit.hits.distribution.map(([count]) => count);
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  const hits = min === max ? `${min} hit${min === 1 ? '' : 's'}` : `${min}–${max} hits`;
  const perHit = `${asPercent(r.multiHit.perHit.min, r.defenderMaxHP)}–${asPercent(r.multiHit.perHit.max, r.defenderMaxHP)}% per hit`;
  return `${hits} · ${perHit}`;
}

/** "14.5% - 17.2%" — the native move tooltip's exact "Damage:" number format. */
function moveDamageText(r: DamageReport): string {
  return `${r.percent.min}% - ${r.percent.max}%`;
}

const STYLE_ID = 'hichu-style';

/**
 * A one-time <style> block; the content script injects it once into the page.
 *
 * Near-minimal by design. The original Randbats Tooltip looks crisp because it
 * reuses Showdown's native tooltip markup (`<p>` at 12px black, `<small>` grey
 * labels) and inherits every font/size/colour; we do the same. `.hichu-block` is
 * the one structural rule: it reproduces the native `.tooltip-section` divider
 * (`border-top:1px solid #888; padding:2px 4px`) AND adds the slight grey panel
 * behind our content, so each block is visually separated the way the original's
 * per-set blocks are. Everything else here is our "better calc" surface with no
 * native equivalent — the red KO figure and the orange caveat line. Don't add
 * custom font-size/opacity/colour beyond that pair — it clashes with the native
 * chrome around it.
 *
 * The two colours mean specific things, and the meanings are load-bearing:
 *
 *   `.hichu-ko` RED — a KO is on the table. Either direction: we KO them on the move
 *     tooltip and the outgoing matchup lines; they KO us in `Incoming:` and the sets view.
 *     Direction is carried by the block a line sits in, never by the colour.
 *   `.hichu-note` AMBER — mind this. Caveats, assumptions, a lost speed race, and any cost
 *     the move charges US (recoil, a drain inverted by Liquid Ooze).
 *
 * The rule exists because red was drifting onto things nobody dies of — a self-inflicted
 * recoil figure read as a threat to the FOE, which is the exact opposite of what it is.
 * Anything non-lethal that wants emphasis takes amber; red stays scarce enough to mean
 * something. Before painting something red, ask whether a Pokémon actually faints.
 */
export const TOOLTIP_STYLE = `
<style id="${STYLE_ID}">
.hichu-block { border-top: 1px solid #888; padding: 2px 4px; background: rgba(0,0,0,.045); }
.hichu-block p { margin: 0; }
.hichu-ko { color: #c0392b; font-weight: bold; }
.hichu-note { color: #b9770e; }
</style>`;

/**
 * One visually-separated block: the native `.tooltip-section` divider + slight grey
 * panel, holding plain native `<p>`s (empty lines dropped, so an absent KO/Hits line
 * leaves no gap). Each candidate set is its own block; the move tooltip is one block.
 */
function block(lines: readonly string[]): string {
  const ps = lines
    .filter((l) => l !== '')
    .map((l) => `<p>${l}</p>`)
    .join('');
  return ps ? `<div class="hichu-block">${ps}</div>` : '';
}

/** A trailing caveat block (form change, data drift), or '' when there are none.
 *  Exported as `renderNotes` for the shell's tooltip-wide notes — the open-format
 *  "foe EVs/item assumed" line attaches ONCE per tooltip, after the per-foe sections,
 *  so a doubles hover doesn't repeat it. */
function notesBlock(notes: readonly string[]): string {
  if (notes.length === 0) return '';
  return block(notes.map((n) => `<span class="hichu-note">⚠ ${esc(n)}</span>`));
}

export const renderNotes = notesBlock;

// --- Move-button hover: one move vs the current target ----------------------

export interface MoveRenderModel {
  /** Defender current HP as a fraction in [0,1] — KO chance is relative to it. */
  readonly defenderHpPercent: number;
  /** Active Tera types, if terastallized — shown so a surprising number explains itself. */
  readonly attackerTera?: string;
  readonly defenderTera?: string;
  /**
   * The distinct damage outcomes vs the target. Empty for status/unmodellable moves
   * (→ no section). One bucket (item known, or every possible item deals the same) →
   * the plain "Damage:" line. Two or more (an Assault Vest that changes the number) →
   * one labelled line each.
   */
  readonly buckets: readonly DamageBucket[];
  /** Set only when `buckets` is empty AND the move is guaranteed to have no effect on the
   *  target — a status move behind a Substitute, a type-immune target, or one already
   *  statused. Undefined means either an ordinary damaging move (buckets non-empty) or a
   *  status/unmodellable move this codebase has no data on, which still renders nothing. */
  readonly failReason?: FailReason;
  /** Whether the foe's Leftovers is 'certain' (revealed) or 'possible' (a still-open item),
   *  which decides how the nHKO ladder reflects between-turn recovery. Undefined = neither. */
  readonly leftovers?: 'certain' | 'possible';
  /** Whether the foe's Focus Sash is 'certain' (revealed, unconsumed) or 'possible'. From
   *  full HP it turns a single-hit KO into surviving at 1 HP, so the KO line carries a
   *  caveat — for single-hit moves only (a multi-hit move breaks the Sash mid-sequence
   *  and usually KOes anyway). Undefined = neither. */
  readonly focusSash?: 'certain' | 'possible';
  /** The target's name — shown as a header only in doubles, where "which foe" is ambiguous;
   *  singles omits it (native tooltips already name the sole target). */
  readonly targetLabel?: string;
  readonly extraNotes: readonly string[];
}

/** A "vs Corviknight" header, or '' — used to tell doubles' two targets apart. */
function targetHeader(label: string | undefined): string {
  return label ? `<small>vs</small> <b>${esc(label)}</b>` : '';
}

/** "2HKO 96% · 3HKO 100%" from a cumulative KO-by-turn ladder, stopping at the first
 *  guaranteed turn. Starts at 2HKO — the OHKO chance is already on the KO line. */
function nhkoLadderText(ladder: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 1; i < ladder.length; i++) {
    const p = ladder[i] ?? 0;
    if (p < 0.005) continue; // skip turns with no real KO chance — only relevant lines
    parts.push(`${i + 1}HKO ${Math.round(p * 100)}%`);
    if (p >= 0.995) break; // guaranteed by this turn — nothing more to say
  }
  return parts.join(' · ');
}

/** The nHKO line — shown only when there's a relevant multi-turn KO (not a guaranteed OHKO,
 *  not a can't-even-3HKO). `certain` Leftovers bakes recovery into the figure; `possible`
 *  shows it as an "if Leftovers" aside. */
function nhkoLine(nhko: DamageReport['nhko'], leftovers: MoveRenderModel['leftovers']): string {
  if (!nhko || (nhko.base[0] ?? 0) >= 0.995) return '';
  const body = nhkoLadderText(leftovers === 'certain' ? nhko.withLeftovers : nhko.base);
  if (!body) return '';
  const asideBody = leftovers === 'possible' ? nhkoLadderText(nhko.withLeftovers) : '';
  const aside = asideBody ? ` <small>(${asideBody} w/ Leftovers)</small>` : '';
  return `${body}${aside}`; // no label — "2HKO 91% · 3HKO 100%" reads for itself
}

/** The Focus Sash caveat on a KO claim, or ''. Only an honest case shows it: a single-hit
 *  move (a multi-hit move pops the Sash mid-sequence and the remaining hits still land)
 *  into a full-HP foe (the Sash does nothing once damaged) with a real KO chance to deny. */
function sashAside(r: DamageReport, model: MoveRenderModel): string {
  if (!model.focusSash || r.multiHit || r.koChance <= 0) return '';
  if (model.defenderHpPercent < 0.995) return '';
  const prefix = model.focusSash === 'possible' ? 'if ' : '';
  return ` <small>(${prefix}Focus Sash: survives at 1 HP)</small>`;
}

/** Why the Damage range is unusually wide for a move whose own power is a coin flip
 *  (Fickle Beam) — the KO%/nHKO ladder already integrate over it; this just says why the
 *  bracket spans two clusters instead of one roll's worth of variance. */
function randomPowerAside(r: DamageReport): string {
  if (!r.randomPower) return '';
  const boosted = r.randomPower.outcomes.reduce((a, b) => (b.basePower > a.basePower ? b : a));
  return ` <small>(${Math.round(boosted.probability * 100)}% chance: ${boosted.basePower} BP)</small>`;
}

/**
 * The attacker's own HP swing, one part per cause: "Drains: 7.2% - 8.7%", "Recoil: 4.3% -
 * 5%". A fixed figure collapses to a single number rather than an X - X range.
 *
 * Losses use `.hichu-note`'s amber, NOT `.hichu-ko`'s red — the colours already mean
 * something here, and red means "this KOes THEM". Wearing it on a cost to YOURSELF inverts
 * the reading at a glance: a Flare Blitz's recoil looked like good news. Amber is the
 * codebase's existing "mind this" colour and carries no such claim. Gains stay plain;
 * healing never needs a warning colour. Empty when nothing applies, the common move.
 */
function selfHpText(r: DamageReport): string {
  const parts = (r.selfHp ?? []).map((e) => {
    const range = e.min === e.max ? `${e.min}%` : `${e.min}% - ${e.max}%`;
    const body = `<small>${esc(e.label)}:</small> ${range}`;
    return e.direction === 'loss' ? `<span class="hichu-note">${body}</span>` : body;
  });
  return parts.join(' · ');
}

function teraTag(attackerTera: string | undefined, defenderTera: string | undefined): string {
  const bits: string[] = [];
  if (attackerTera) bits.push(`Tera ${esc(attackerTera)}`);
  if (defenderTera) bits.push(`vs Tera ${esc(defenderTera)}`);
  return bits.length ? ` <small>[${bits.join(' ')}]</small>` : '';
}

/** One labelled outcome when the target's item is uncertain: "Damage (Assault Vest):
 *  53% - 63% · no KO", compact on one line so several buckets stay in one block. */
function variantLine(bucket: DamageBucket, model: MoveRenderModel, tera: string): string {
  const r = bucket.report;
  const ko = blockedBySubstitute(r) ? '' : koText(r.koChance);
  const koCtx = ko && model.defenderHpPercent < 0.995 ? ` at ${pct1(model.defenderHpPercent)} HP` : '';
  const koPart = ko ? ` · <span class="hichu-ko">${ko}</span>${koCtx}` : ''; // omit entirely when there's no KO
  const multi = multiHitDetail(r);
  // The swing belongs on the line even here — a hidden Liquid Ooze splits the buckets
  // WITHOUT moving the damage numbers, so without it two lines would read identically.
  const self = selfHpText(r);
  return `<small>Damage (${esc(bucket.label)}):</small> ${moveDamageText(r)}${tera}${randomPowerAside(r)}${koPart}${multi ? ` · ${esc(multi)}` : ''}${self ? ` · ${self}` : ''}`;
}

/**
 * The Substitute line: how many hits it takes to break the doll, and nothing else.
 *
 * One count is the whole of what this surface says about a mechanic we model in far more
 * detail than that, and the restraint is the design. It is the question a player actually
 * asks mid-turn ("do I get through this turn, or am I feeding it?"), it arrives in a shape
 * the tooltip already speaks — a small range, exactly like the damage line above it — and it
 * reads identically for a one-hit move and a five-hit one, because the move's own hit count
 * is already on the "Hits:" line. Splitting the display by move kind, or spending it on the
 * exact distribution of hits that get through, buys precision at a price nobody reading a
 * tooltip mid-turn can pay.
 *
 * A bypassing move says so instead and stops: for a sound move or an Infiltrator holder the
 * doll is simply not part of the story, and the damage line above is already the whole truth.
 *
 * Amber, not red — see `TOOLTIP_STYLE`. Red is reserved for a Pokémon actually fainting, and
 * a shield in the way is the opposite of that.
 */
/**
 * One Substitute standing behind SEVERAL still-possible defending sets, folded into a single
 * reading — the widest hit count any of them could need.
 *
 * The buckets can genuinely disagree: an Assault Vest that halves the hit halves the damage
 * reaching the doll too, so it takes longer to knock down. A range spanning them is the same
 * honest answer the damage line above already gives ("it is somewhere in here"), and it keeps
 * the sub to one line instead of repeating a count on every variant. Bypassing needs no fold
 * — it turns on the move and the attacker, which no defending set can vary.
 */
function substituteAcross(buckets: readonly DamageBucket[]): DamageReport['substitute'] {
  const standings = buckets.map((b) => b.report.substitute).filter((s) => s !== undefined);
  if (standings.length === 0) return undefined;
  if (standings.some((s) => s.kind === 'bypassed')) return {kind: 'bypassed'};
  const absorbing = standings.filter((s) => s.kind === 'absorbs');
  return {
    kind: 'absorbs',
    hits: {
      min: Math.min(...absorbing.map((s) => s.hits.min)),
      max: Math.max(...absorbing.map((s) => s.hits.max)),
    },
    dented: absorbing.some((s) => s.dented),
  };
}

function hitsToBreakText(sub: {hits: {min: number; max: number}; dented: boolean}): string {
  const {min, max} = sub.hits;
  const count = min === max ? `${min}` : `${min}-${max}`;
  // A dented doll can only break SOONER, so the fresh figure is an upper bound and says so
  // in one word rather than a second range to reason about — the client tracks that a sub
  // exists but never how much of it is left.
  return `${sub.dented ? 'at most ' : ''}${count} hit${max === 1 ? '' : 's'} to break`;
}

function substituteLine(sub: DamageReport['substitute']): string {
  if (!sub) return '';
  if (sub.kind === 'bypassed') return '<small>Sub:</small> ignored';
  return `<span class="hichu-note"><small>Sub:</small> ${hitsToBreakText(sub)}</span>`;
}

/** The same fact on a compact one-line surface (the matchup view's move rows), where a line
 *  of its own would cost more than it says. A bypassing move gets nothing here rather than
 *  an "ignored" that adds no number: its damage line is already the plain truth. */
function substituteAside(sub: DamageReport['substitute']): string {
  if (sub?.kind !== 'absorbs') return '';
  return ` · <span class="hichu-note"><small>sub:</small> ${hitsToBreakText(sub)}</span>`;
}

/**
 * Does a Substitute stand between this move and the Pokémon? Then no KO claim may be made
 * about it. The tooltip's red is defined as "a Pokémon faints" (`TOOLTIP_STYLE`), and behind
 * a doll none does however far the damage figure exceeds the HP bar: a foe on 40% HP takes
 * nothing at all from a 45% Waterfall it is hiding behind. The KO text, the nHKO ladder and
 * the Focus Sash aside all rest on the hit landing, so all three go together.
 *
 * The damage RANGE itself stays, and stays exactly as computed. It is a true statement about
 * what the move does to that Pokémon; the Sub line beside it is what says when.
 */
function blockedBySubstitute(r: DamageReport): boolean {
  return r.substitute?.kind === 'absorbs';
}

const STATUS_LABEL: Readonly<Record<StatusName, string>> = {
  par: 'paralyzed',
  brn: 'burned',
  psn: 'poisoned',
  tox: 'badly poisoned',
  slp: 'asleep',
  frz: 'frozen',
};

/** The one line a guaranteed-no-effect status move gets, in place of the "Damage:" line it
 *  has none of — same amber caveat colour as the Substitute/Sash lines beside it. */
function failReasonLine(reason: FailReason): string {
  const why =
    reason.kind === 'substitute'
      ? 'blocked by Substitute'
      : reason.kind === 'type-immune'
        ? `${reason.immuneType}-type target`
        : `already ${STATUS_LABEL[reason.existing]}`;
  return `<span class="hichu-note">⚠ No effect — ${esc(why)}</span>`;
}

/**
 * The move-tooltip section, at parity with the native "Damage: X% - Y%" line — no
 * "vs <target>" preamble (the native tooltip already names the target and typing).
 * A non-damaging move gets NO section at all (returns ''), matching the original,
 * which inserts nothing when there's no damage to show. Our better-calc value — the
 * true KO chance and the real multi-hit breakdown — rides along only when it applies.
 *
 * When the target's item is unknown and it changes the number (an Assault Vest that
 * might or might not be there), each distinct outcome gets its own labelled line;
 * when it's known — or every possible item deals the same — it's the plain line.
 */
export function renderMoveSection(model: MoveRenderModel): string {
  if (model.buckets.length === 0) {
    if (!model.failReason) return ''; // status / unmodellable move → insert nothing
    return block([targetHeader(model.targetLabel), failReasonLine(model.failReason)]);
  }

  const tera = teraTag(model.attackerTera, model.defenderTera);

  if (model.buckets.length === 1) {
    const r = model.buckets[0]!.report;
    const blocked = blockedBySubstitute(r);
    const ko = blocked ? '' : koText(r.koChance);
    const koCtx = model.defenderHpPercent < 0.995 ? ` at ${pct1(model.defenderHpPercent)} HP` : '';
    const multi = multiHitDetail(r);
    return (
      block([
        targetHeader(model.targetLabel),
        `<small>Damage:</small> ${moveDamageText(r)}${tera}${randomPowerAside(r)}`,
        ko ? `<span class="hichu-ko">${ko}</span>${koCtx}${sashAside(r, model)}` : '', // "12% to KO" reads for itself
        blocked ? '' : nhkoLine(r.nhko, model.leftovers),
        substituteLine(r.substitute),
        multi ? `<small>Hits:</small> ${esc(multi)}` : '',
        selfHpText(r),
      ]) + notesBlock(model.extraNotes)
    );
  }

  const lines = model.buckets.map((b, i) => variantLine(b, model, i === 0 ? tera : ''));
  return (
    block([targetHeader(model.targetLabel), ...lines, substituteLine(substituteAcross(model.buckets))]) +
    notesBlock(model.extraNotes)
  );
}

/** One side's HP swing: "28% → 61% (+33%)", the delta signed (negative when it loses). */
function hpSwing(side: {before: number; after: number}): string {
  const delta = Math.round((side.after - side.before) * 10) / 10;
  return `${side.before}% → ${side.after}% (${delta >= 0 ? '+' : ''}${delta}%)`;
}

/**
 * Pain Split's HP redistribution as its own block — the move deals no damage, so the
 * normal move section shows nothing; this replaces the blank with the swing on both sides.
 */
export function renderPainSplit(r: PainSplitReport, targetLabel?: string): string {
  return block([targetHeader(targetLabel), `<small>Pain Split:</small> you ${hpSwing(r.user)} · foe ${hpSwing(r.foe)}`]);
}

/**
 * Strength Sap's siphon, in the shape this surface already speaks. It deals no damage
 * either, so it reuses Pain Split's swing rather than the "Drains:" row a healing move
 * might suggest: the swing is what shows the CAP, and the cap is most of the answer for a
 * move that can be worth more than the HP there is room to gain. One line per distinct
 * outcome when the target's surviving sets disagree about its Attack.
 *
 * Amber marks a swing that goes the wrong way — the Liquid Ooze inversion, where the
 * siphon comes out of us. Nothing here claims a KO even when it empties the bar, for the
 * same reason `koTier` won't: a claim that strong belongs to the damage path, which has
 * the rolls to support it.
 */
export function renderStrengthSap(r: StrengthSapReport, targetLabel?: string): string {
  if (r.outcomes.length === 0) return ''; // a user we can't size — not even a header
  const lines = r.outcomes.map((o) => {
    const label = o.label ? ` (${esc(o.label)})` : '';
    const body = `<small>Strength Sap${label}:</small> you ${hpSwing({before: r.before, after: o.after})}`;
    return o.after < r.before ? `<span class="hichu-note">${body}</span>` : body;
  });
  return block([targetHeader(targetLabel), ...lines]);
}

// --- Pokémon hover: the speed-order line -------------------------------------

/** One our-active × hovered-foe speed verdict; `ourName` names our side of the pair,
 *  shown only in doubles (singles has one active — naming it would be noise). */
export interface SpeedLineModel {
  readonly order: SpeedOrder;
  readonly ourName?: string;
}

/**
 * The verdict, marked when the foe acts first — in `.hichu-note` amber, NOT the KO red.
 * The one rule the colours follow here: **red means a KO is on the table**, in either
 * direction (we KO them on the move tooltip; they KO us in `Incoming:` and the sets view).
 * Losing the speed race is a threat, but nobody dies of it, so red overstated it — and
 * spending the strongest colour on a non-lethal fact is what made the genuinely lethal
 * lines harder to pick out. Amber is the codebase's "mind this" mark.
 */
function verdictText(first: SpeedOutcome['first'], long: boolean): string {
  if (first === 'tie') return 'speed tie';
  if (first === 'ours') return long ? 'you move first' : 'you do';
  const text = long ? 'they move first' : 'they do';
  return `<span class="hichu-note">${text}</span>`;
}

/**
 * "⚡ you move first — 231 vs 213 · if Choice Scarf: they do (319)". The lead outcome
 * is the one most surviving sets share (speedBuckets orders it first). Numbers are
 * always OURS vs THEIRS. Trick Room already flipped the verdicts in core/speed.ts —
 * the prefix here just says why the slower number is winning.
 *
 * An "if …" aside exists to CONTRADICT the lead, so only a differing verdict earns
 * one. The speed question is binary, and a foe set that is merely slower still than
 * the one we lead with reaches the same answer — "you move first, unless Iron Ball,
 * in which case you move first" spends a clause to restate the verdict it just gave.
 * Dropping it isn't hiding uncertainty: what survives the filter is exactly the set of
 * ways the answer could differ, so no asides means the verdict holds under EVERY
 * still-possible set — a stronger claim than the hedged line made, and a true one. A
 * tie is a genuinely different answer (a 50/50, not a win), never a restatement, so it
 * survives. The speeds themselves stay in `SpeedOrder`: core enumerates every possible
 * outcome, and this layer decides which are worth a reader's attention.
 */
function speedLine(model: SpeedLineModel): string {
  const {order, ourName} = model;
  const [lead, ...rest] = order.outcomes;
  if (!lead) return '';
  const asides = rest.filter((o) => o.first !== lead.first);
  const name = ourName ? `<small>your ${esc(ourName)}:</small> ` : '';
  const room = order.trickRoom ? '<small>Trick Room:</small> ' : '';
  const head = `⚡ ${name}${room}${verdictText(lead.first, true)} — ${order.ourSpeed} vs ${lead.speed}`;
  const tail = asides.map((a) => `<small>if ${esc(a.label)}:</small> ${verdictText(a.first, false)} (${a.speed})`);
  return [head, ...tail].join(' · ');
}

/** The speed-order block: one line per our active (one in singles, two in doubles).
 *  Rendered above the candidate-set blocks — it's the at-a-glance answer. */
export function renderSpeedSection(lines: readonly SpeedLineModel[]): string {
  return block(lines.map(speedLine));
}

// --- Pokémon hover (own side): your moves' damage vs the foe active ---------

/** One of OUR moves vs the foe (or, for an incoming line, one of THEIRS vs us): its
 *  distinct damage outcomes. Usually one bucket; a hidden item on the uncertain side
 *  splits it, labelled like the move tooltip's variant lines. */
export interface OwnMoveLineModel {
  readonly name: string;
  readonly buckets: readonly DamageBucket[];
  /** Set only on an INCOMING line: true when the foe has actually used this move,
   *  the same ✓ the sets view marks a confirmed move with. Undefined on an outgoing
   *  line — our own moves are always fully known, never inferred. */
  readonly known?: boolean;
}

/** One foe active's worth of matchup damage (one in singles, two in doubles). */
export interface OwnMovesModel {
  readonly foeName: string;
  /** Foe current HP as a fraction in [0,1] — the OUTGOING lines' KO chances are
   *  relative to it. */
  readonly defenderHpPercent: number;
  readonly moves: readonly OwnMoveLineModel[];
  /** Who moves first between OUR Pokémon and this foe. Present only where a pool of
   *  foe sets exists to read a speed from (randbats); an assumed spread has no
   *  honest speed, so an open format leaves it unset and no ⚡ line renders. */
  readonly speed?: SpeedOrder;
  /**
   * The defensive half of the matchup: what the foe's own moves would do INTO the
   * mon this tooltip is about, the mirror of `moves`. Present only where a move pool
   * exists to enumerate (randbats) and at least one move produced a modellable
   * outcome. `attackerHpPercent` is OUR mon's own HP — the INCOMING lines' KO
   * context, the opposite of `defenderHpPercent` above, which is the foe's.
   */
  readonly incoming?: {
    readonly attackerHpPercent: number;
    readonly moves: readonly OwnMoveLineModel[];
    /** True when entry hazards on switch-in (Stealth Rock/Spikes) would faint this mon
     *  before it can even face the foe's hit — `moves` is empty in that case, and this
     *  says why, rather than silently showing no Incoming group at all. See
     *  `core/hazards.ts`. */
    readonly hazardFaints?: boolean;
  };
}

/** "Draco Meteor: 62.5% - 74.1% · 43% to KO" — one line per damaging move, each
 *  distinct outcome labelled by what sets it apart when the uncertain side's item
 *  splits it. `hpPercent` is the DEFENDER's — the foe's for an outgoing line, ours
 *  for an incoming one — since that's whose HP the KO chance is relative to. A known
 *  incoming move (the foe has actually used it) gets the sets view's own ✓ mark. */
function ownMoveLine(row: OwnMoveLineModel, hpPercent: number): string {
  const outcomes = row.buckets.map((b) => {
    const r = b.report;
    const ko = blockedBySubstitute(r) ? '' : koText(r.koChance);
    const koCtx = ko && hpPercent < 0.995 ? ` at ${pct1(hpPercent)} HP` : '';
    const koPart = ko ? ` · <span class="hichu-ko">${ko}</span>${koCtx}` : '';
    const label = b.label ? `<small>(${esc(b.label)})</small> ` : '';
    return `${label}${moveDamageText(r)}${randomPowerAside(r)}${koPart}${substituteAside(r.substitute)}`;
  });
  const name = row.known ? `<b>✓ ${esc(row.name)}</b>` : esc(row.name);
  return `${name}: ${outcomes.join(' · ')}`;
}

/**
 * The own-hover matchup block: OUR Pokémon's real moves, each with its damage into
 * the current foe active — the switch-decision view (a benched Pokémon's move
 * buttons aren't hoverable, so this is where its numbers live, mirroring how the
 * foe view attaches threat numbers to their unhoverable moves) — followed by an
 * "Incoming:" group for the defensive half, what the foe's own moves would do INTO
 * this mon. Headed "vs <name>" — the tooltip is about OUR Pokémon, so the target
 * needs naming even in singles. The ⚡ verdict rides directly under that header:
 * speed order is a fact about the PAIR, so it belongs beside the damage rather than
 * only on the foe's own tooltip — and it is the only way a benched Pokémon's speed
 * matchup can be read at all. Status moves never reach the model; a foe with no
 * modellable move on EITHER side yields no block. The incoming half gets its own
 * `.hichu-block` — the same divider the sets view uses to separate candidates —
 * rather than sharing the outgoing half's block with only a `<small>` label between
 * them, so the two directions (can it threaten? does it survive?) read as visually
 * distinct groups instead of one growing list.
 */
export function renderOwnMovesSection(sections: readonly OwnMovesModel[]): string {
  return sections
    // A block earns its place from ANY of its three parts — outgoing damage, the ⚡
    // verdict, or the incoming group. Speed alone is enough because our ACTIVE mon's
    // outgoing lines are deliberately withheld (its move buttons already carry those
    // numbers), leaving the verdict as the block's only content.
    .filter((s) => s.moves.length > 0 || s.speed || (s.incoming?.moves.length ?? 0) > 0 || s.incoming?.hazardFaints)
    .map((s) => {
      const outgoing = block([
        targetHeader(s.foeName),
        ...(s.speed ? [speedLine({order: s.speed})] : []),
        ...s.moves.map((row) => ownMoveLine(row, s.defenderHpPercent)),
      ]);
      const incoming = s.incoming?.hazardFaints
        ? block(['<small>Incoming:</small> faints to Stealth Rock/Spikes before it can act'])
        : s.incoming && s.incoming.moves.length > 0
          ? block([
              '<small>Incoming:</small>',
              ...s.incoming.moves.map((row) => ownMoveLine(row, s.incoming!.attackerHpPercent)),
            ])
          : '';
      return outgoing + incoming;
    })
    .join('');
}

// --- Pokémon hover: per-set blocks, the original's layout -------------------

/** One move in a set block; `buckets` carries its distinct damage outcomes vs our active
 *  (foe view) — one per still-possible item/ability the role could be running, exactly
 *  like the Incoming section's own attacker-side fan-out. Absent for a status move or one
 *  the calc can't model. */
export interface MoveKnowledgeRow {
  readonly name: string;
  readonly known: boolean;
  readonly buckets?: readonly DamageBucket[];
}

/** One candidate set rendered as its own block, exactly like the original. */
export interface CandidateBlock {
  readonly name: string;
  /** Set only for an Illusion candidate: the species the mon might SECRETLY be (Zoroark),
   *  which differs from the hovered species. Rendered as a "possible Illusion" header. */
  readonly species?: string;
  readonly abilities: readonly KnownOption[];
  readonly items: readonly KnownOption[];
  readonly moves: readonly MoveKnowledgeRow[];
  readonly gimmicks: readonly Gimmick[];
}

export interface SetsRenderModel {
  readonly candidates: readonly CandidateBlock[];
  readonly extraNotes: readonly string[];
}

/** "✓ Leftovers" in bold once confirmed; plain names while still open. */
function optionText(o: KnownOption): string {
  return o.known ? `<b>✓ ${esc(o.name)}</b>` : esc(o.name);
}

/** A labelled line ("Abilities: …"), or '' when the dimension has no options. */
function optionLine(label: string, options: readonly KnownOption[]): string {
  if (options.length === 0) return '';
  return `<small>${label}:</small> ${options.map(optionText).join(', ')}`;
}

/** A quick-scan severity tier for one damage outcome, coarser than the exact KO%: `'ohko'`
 *  when this single use has any real chance of KOing outright (the same threshold the red
 *  "to KO" figure already uses everywhere else — `koChance > 0`), `'2hko'` when it doesn't
 *  but a second use would have a real chance to (the nHKO ladder's turn-2 figure, at the
 *  same "worth mentioning" cutoff `nhkoLadderText` already uses — 0.5%), else `null` (a
 *  3HKO+ move earns no color; the sets view is meant to flag danger, not grade every move). */
type KoTier = 'ohko' | '2hko' | null;

function koTier(r: DamageReport): KoTier {
  // A doll in the way makes both tiers unclaimable at once, and this is the single place
  // the sets view decides either — see `blockedBySubstitute`.
  if (blockedBySubstitute(r)) return null;
  if (r.koChance > 0) return 'ohko';
  if ((r.nhko?.base[1] ?? 0) >= 0.005) return '2hko';
  return null;
}

/** Colors a whole outcome's text by its tier — reusing the two colors this stylesheet
 *  already ships (`.hichu-ko` red+bold for the move tooltip's KO figure, `.hichu-note`
 *  amber for caveat lines) rather than adding a third. A 3HKO+ outcome (`null`) is
 *  deliberately left unstyled: the point is a fast scan for what's dangerous, not a
 *  color for every move. */
function tierWrap(tier: KoTier, text: string): string {
  if (tier === 'ohko') return `<b class="hichu-ko">${text}</b>`;
  if (tier === '2hko') return `<span class="hichu-note">${text}</span>`;
  return text;
}

/**
 * The widest reading across a move's still-possible outcomes — lowest low to highest high,
 * "53.3–106.2%" — so a move says its damage in ONE entry however many items and abilities
 * the role could still be running.
 *
 * The same fold `substituteAcross` performs a few sections up, for the same reason and on
 * the same terms: a span is the answer the tooltip already gives everywhere ("it is
 * somewhere in here"), and it is honest, because every outcome it covers really is
 * possible. What it deliberately drops is which item produces which end — a Pokémon with
 * three items and two abilities can multiply out to six different numbers on each of four
 * moves, and spelling all of those out ran a single hover past the height of the screen.
 * `koCondition` buys back the one piece of that worth its line.
 */
function spanText(buckets: readonly DamageBucket[]): string {
  const lo = Math.min(...buckets.map((b) => b.report.percent.min));
  const hi = Math.max(...buckets.map((b) => b.report.percent.max));
  return `${lo}–${hi}%`;
}

/** The most dangerous tier any still-possible outcome reaches. A move that KOes under one
 *  of six possible items is a move that can KO, so the span wears red — `TOOLTIP_STYLE`'s
 *  test is whether a Pokémon actually faints, and under that item one does. `koCondition`
 *  is what keeps the colour from overstating: it names the item the red rests on. */
function worstTier(buckets: readonly DamageBucket[]): KoTier {
  const tiers = buckets.map((b) => koTier(b.report));
  return tiers.includes('ohko') ? 'ohko' : tiers.includes('2hko') ? '2hko' : null;
}

/** A move entry inside the comma-joined "Moves:" line: "✓ Giga Drain (63.9–75.3%)" —
 *  damage in the original's parens spot, colored by KO tier instead of spelling out a "to
 *  KO" clause (see `tierWrap`). One certain outcome and a six-way item/ability split render
 *  identically here; the span is what unifies them (`spanText`). A status move, or one the
 *  calc can't model, has no buckets and stays a bare name. */
function moveText(row: MoveKnowledgeRow): string {
  const name = row.known ? `<b>✓ ${esc(row.name)}</b>` : esc(row.name);
  if (!row.buckets || row.buckets.length === 0) return name;
  return tierWrap(worstTier(row.buckets), `${name} (${spanText(row.buckets)})`);
}

/**
 * The one line a split move earns for itself: "Tri Attack: 62% to KO if Choice Specs ·
 * Download" — under WHICH still-possible set the move actually kills, and how often.
 *
 * This is the half of the fan-out worth a line. The span above already says how hard the
 * move hits; what it cannot say is that the top of that span is a KO and the bottom is not,
 * so the reader is left unable to act on the one distinction that changes a decision. The
 * KO chance rides along because the span genuinely doesn't carry it — a 106% maximum roll
 * says nothing about how much of the distribution clears the HP bar.
 *
 * Nothing renders when no outcome KOes (there is no danger to condition), nor when EVERY
 * outcome does (the move kills whatever the set turns out to be — an "if" would invent a
 * doubt that isn't there). So the line appears exactly when the item is what decides
 * whether a Pokémon faints. A 2HKO/3HKO split earns no line: the sets view grades danger
 * for a fast scan, not every move (see `koTier`), and the span already brackets it.
 */
function koCondition(row: MoveKnowledgeRow): string[] {
  const buckets = row.buckets ?? [];
  const lethal = buckets.filter((b) => koTier(b.report) === 'ohko');
  if (lethal.length === 0 || lethal.length === buckets.length) return [];
  const clauses = lethal.map(
    (b) => `<span class="hichu-ko">${koText(b.report.koChance)}</span> <small>if</small> ${esc(b.label)}`,
  );
  return [`<small>${esc(row.name)}:</small> ${clauses.join(' · ')}`];
}

/** One gimmick's labelled line. The exhaustive switch is the whole point of the
 *  variant: a new gimmick (a `zmove` case) won't compile until it's rendered. */
function gimmickLine(g: Gimmick): string {
  switch (g.kind) {
    case 'tera':
      return optionLine('Tera Types', g.types);
    case 'mega':
      return `<small>Mega:</small> ${optionText(g.stone)} → ${esc(g.forme)}`;
    case 'zmove':
      return `<small>Z-Move:</small> ${optionText(g.crystal)}`;
    default:
      return ((_g: never) => '')(g); // exhaustiveness guard — unreachable
  }
}

/** One candidate set's lines: underlined name (native weight), then labelled lines. An
 *  Illusion candidate leads with the species it might secretly be, flagged as a maybe. */
function setLines(c: CandidateBlock): string[] {
  const underline = (t: string): string => `<span style="text-decoration: underline;">${esc(t)}</span>`;
  const name = c.species
    ? `⚠ ${underline(c.species)} <small>(if Illusion${c.name ? ` · ${esc(c.name)}` : ''})</small>`
    : c.name ? underline(c.name) : '';
  return [
    name,
    optionLine('Abilities', c.abilities),
    optionLine('Items', c.items),
    ...c.gimmicks.map(gimmickLine),
    `<small>Moves:</small> ${c.moves.map(moveText).join(', ')}`,
    ...c.moves.flatMap(koCondition),
  ];
}

/**
 * The Pokémon-tooltip section: one underlined-named, grey-panelled block per
 * still-possible set — the original Randbats Tooltip's layout, native markup
 * throughout, each set divided from the next. No summary header (the blocks speak
 * for themselves); confirmed facts are bold with a ✓. The foe view's move lists
 * carry damage vs our active in parens (their move buttons aren't hoverable for us,
 * so threat numbers live here), colored by KO tier for a fast scan (`moveText`).
 * A role's hidden item/ability is never guessed at and never fully enumerated: every
 * still-possible outcome folds into one span (`spanText`), and only the outcome that
 * decides whether a Pokémon faints is spelled out (`koCondition`). The own-side mirror
 * simply omits the numbers.
 */
export function renderSetsSection(model: SetsRenderModel): string {
  const blocks = model.candidates.map((c) => block(setLines(c))).join('');
  return blocks + notesBlock(model.extraNotes);
}

// --- Move-button hover: the ranges a stat-stage move leaves behind -----------

/** One move's distinct outcomes on the board as it stands, and on the board the stage
 *  change leaves. `known` marks a foe move it has actually used, as `Incoming:` does. */
export interface StageRowModel {
  readonly name: string;
  readonly before: readonly DamageBucket[];
  readonly after: readonly DamageBucket[];
  readonly known?: boolean;
}

export interface StageChangeModel {
  /** The nominal change, as `statstages.describeStageChange` words it ("+2 Def"). */
  readonly change: string;
  /** OUR moves into the target. */
  readonly outgoing: readonly StageRowModel[];
  /** The target's moves into US. Empty where no pool exists to enumerate (open formats). */
  readonly incoming: readonly StageRowModel[];
  /** The ⚡ verdict either side of the change — present only where the change touched Speed
   *  and a pool exists to read the foe's speed from. */
  readonly speed?: {readonly before: SpeedOrder; readonly after: SpeedOrder};
  readonly targetLabel?: string;
}

/** How many rows each direction keeps. The hover is read mid-turn, and the moves that
 *  decide a set-up turn are the one or two hardest-hitting ones, not the whole list. */
const STAGE_ROWS_SHOWN = 2;

/** The rows a change actually MOVED, hardest-hitting first, cut to `STAGE_ROWS_SHOWN`. A row
 *  the change doesn't touch (a special move under Iron Defense) says nothing new, and a
 *  move's weight is its worst reading on either board, so a drop that defuses a big hit
 *  still ranks by how big the hit was. */
function stageRowsWorthShowing(rows: readonly StageRowModel[]): StageRowModel[] {
  const hi = (bs: readonly DamageBucket[]): number => Math.max(...bs.map((b) => b.report.percent.max));
  const weight = (r: StageRowModel): number => Math.max(hi(r.before), hi(r.after));
  return [...rows]
    .filter((r) => r.before.length > 0 && r.after.length > 0 && spanText(r.before) !== spanText(r.after))
    .sort((a, b) => weight(b) - weight(a))
    .slice(0, STAGE_ROWS_SHOWN);
}

/** "Earthquake: 41.2–48.5% → 20.6–24.3%" — the after span wears its KO tier, because that is
 *  the board the reader is deciding whether to create. */
function stageRowLine(row: StageRowModel): string {
  const name = row.known ? `<b>✓ ${esc(row.name)}</b>` : esc(row.name);
  return `${name}: ${spanText(row.before)} → ${tierWrap(worstTier(row.after), spanText(row.after))}`;
}

/** Every answer the ⚡ line could give, lead first — two orders giving the same answers read
 *  the same to a player, whatever the numbers behind them. */
function verdictKey(order: SpeedOrder): string {
  const [lead, ...rest] = order.outcomes;
  if (!lead) return '';
  const others = [...new Set(rest.map((o) => o.first))].filter((f) => f !== lead.first).sort();
  return [lead.first, ...others].join('|');
}

/**
 * The after-board of a stat-stage move: a header naming the change, OUR moves whose range it
 * moved, an `Incoming:` group for THEIR moves whose range it moved, and the ⚡ verdict only
 * when the change FLIPS it — the rule the "if …" asides keep, since a verdict that reads the
 * same afterwards tells the reader nothing new. '' when the change moved nothing at all.
 */
export function renderStageChange(model: StageChangeModel): string {
  const outgoing = stageRowsWorthShowing(model.outgoing);
  const incoming = stageRowsWorthShowing(model.incoming);
  const flipped = model.speed && verdictKey(model.speed.before) !== verdictKey(model.speed.after);
  if (outgoing.length === 0 && incoming.length === 0 && !flipped) return '';
  return block([
    targetHeader(model.targetLabel),
    `<small>After ${esc(model.change)}:</small>`,
    ...outgoing.map(stageRowLine),
    ...(incoming.length > 0 ? ['<small>Incoming:</small>', ...incoming.map(stageRowLine)] : []),
    ...(flipped && model.speed ? [speedLine({order: model.speed.after})] : []),
  ]);
}

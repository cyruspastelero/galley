/** A block of the page, and the hashes of the Markdown blocks it became. None for one that does not show, such as an empty line. */
export interface Remembered {
  prints: string[];
  /** The same for blocks that can stand in for each other. */
  kind: string;
}
export type Part =
  /** `isCopy` when the reader made a second one, which needs ids of its own. */
  | { type: "original"; index: number; isCopy: boolean }
  /** A block that has to be rebuilt from its Markdown. */
  | { type: "block"; index: number };
export interface Alignment {
  parts: Part[];
  /** Originals with a new or changed block where they used to be. One that was only deleted is not here. */
  changed: number[];
  /** Originals that look like a block that is still there, when nothing says which of them it is. */
  unclear: number[];
}

/** Above this, comparing every block with every other takes too long. Blocks that look the same are then unclear. */
const MOST_PAIRS = 4_000_000;

/**
 * Finds which blocks of a doc are still the ones a page had. A block nothing else looks like is recognised wherever it
 * went. For blocks that look the same but are not, only their order can tell, and only when it leaves one answer.
 */
export function align(originals: readonly Remembered[], prints: readonly string[]): Alignment {
  const found = new Map<number, number>();
  const copies = new Map<number, number>();
  const owner: (number | null)[] = prints.map(() => null);
  const claim = (index: number, start: number, isCopy: boolean): void => {
    (isCopy ? copies : found).set(isCopy ? start : index, isCopy ? index : start);
    originals[index]?.prints.forEach((_, offset) => (owner[start + offset] = index));
  };
  const unclear = new Set<number>();
  const alike = new Set<number>();
  let pairs: Map<number, number> | null = null;

  const positions = positionsOf(prints);
  for (const group of groupsOf(originals)) {
    const [first = 0] = group;
    if (group.length > 1) for (const index of group) alike.add(index);
    if (canSwap(originals, group)) {
      const wanted = originals[first]?.prints ?? [];
      const starts = (positions.get(wanted[0] ?? "") ?? []).filter((start) => wanted.every((print, offset) => prints[start + offset] === print));
      starts.forEach((start, count) => claim(group[count] ?? first, start, count >= group.length));
      continue;
    }
    pairs ??= certainPairs(originals, prints);
    for (const index of group) {
      const start = pairs.get(slotOf(originals, index));
      if (start === undefined) continue;
      if (originals[index]?.prints.every((_, offset) => pairs?.get(slotOf(originals, index) + offset) === start + offset)) claim(index, start, false);
    }
    const looks = new Set(group.flatMap((index) => originals[index]?.prints ?? []));
    const hasOpen = [...looks].some((print) => positions.get(print)?.some((position) => owner[position] === null));
    if (hasOpen) for (const index of group) if (!found.has(index)) unclear.add(index);
  }

  const isNew = (position: number): boolean => owner[position] === null;
  const visible = originals.flatMap(({ prints: own }, index) => (own.length ? [index] : []));
  const hasNew = owner.includes(null);
  /** The nearest original on each side that is still in the doc. */
  const before: (number | undefined)[] = [];
  const after: (number | undefined)[] = [];
  visible.forEach((_, place) => {
    const [left, right] = [visible[place - 1], visible[visible.length - place]];
    before[place] = left !== undefined && found.has(left) ? left : before[place - 1];
    after[visible.length - 1 - place] = right !== undefined && found.has(right) ? right : after[visible.length - place];
  });
  const changed = visible.filter((index, place) => {
    if (found.has(index) || unclear.has(index)) return false;
    if (alike.has(index)) return hasNew;
    const [left, right] = [before[place], after[place]];
    const next = left === undefined ? 0 : (found.get(left) ?? 0) + (originals[left]?.prints.length ?? 0);
    const previous = right === undefined ? prints.length - 1 : (found.get(right) ?? 0) - 1;
    return isNew(next) || isNew(previous);
  });
  return { parts: assemble(originals, prints.length, found, copies), changed, unclear: [...unclear] };
}

function positionsOf(prints: readonly string[]): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  prints.forEach((print, index) => {
    const known = positions.get(print);
    if (known) known.push(index);
    else positions.set(print, [index]);
  });
  return positions;
}

/** Originals that share a look, directly or through another one. */
function groupsOf(originals: readonly Remembered[]): number[][] {
  const leaders = originals.map((_, index) => index);
  const leaderOf = (index: number): number => {
    let leader = index;
    while (leaders[leader] !== leader) leader = leaders[leader] = leaders[leaders[leader] ?? leader] ?? leader;
    return leader;
  };
  const known = new Map<string, number>();
  originals.forEach(({ prints }, index) => {
    for (const print of prints) {
      const other = known.get(print);
      if (other === undefined) known.set(print, index);
      else leaders[leaderOf(index)] = leaderOf(other);
    }
  });
  const groups = new Map<number, number[]>();
  originals.forEach(({ prints }, index) => {
    if (prints.length === 0) return;
    const group = groups.get(leaderOf(index));
    if (group) group.push(index);
    else groups.set(leaderOf(index), [index]);
  });
  return [...groups.values()];
}

function canSwap(originals: readonly Remembered[], group: readonly number[]): boolean {
  const { prints = [], kind } = originals[group[0] ?? 0] ?? {};
  const look = prints.join();
  return new Set(prints).size === prints.length && group.every((index) => originals[index]?.kind === kind && originals[index]?.prints.join() === look);
}

const slots = new WeakMap<readonly Remembered[], number[]>();
/** Where the hashes of an original start when those of all originals are put in one row. */
function slotOf(originals: readonly Remembered[], index: number): number {
  let starts = slots.get(originals);
  if (!starts) {
    let next = 0;
    starts = originals.map(({ prints }) => (next += prints.length) - prints.length);
    slots.set(originals, starts);
  }
  return starts[index] ?? 0;
}

/** Pairs that every best way of lining up the two rows agrees on. */
function certainPairs(originals: readonly Remembered[], after: readonly string[]): Map<number, number> {
  const before = originals.flatMap(({ prints }) => prints);
  if (before.length === after.length && before.every((print, index) => print === after[index])) return new Map(before.map((_, index) => [index, index]));
  if (before.length * after.length > MOST_PAIRS) return new Map();
  const width = after.length + 1;
  const ahead = new Uint32Array((before.length + 1) * width);
  const behind = new Uint32Array((before.length + 1) * width);
  const at = (table: Uint32Array, row: number, column: number): number => table[row * width + column] ?? 0;
  for (let row = 1; row <= before.length; row += 1) {
    for (let column = 1; column <= after.length; column += 1) {
      const isSame = before[row - 1] === after[column - 1];
      behind[row * width + column] = isSame ? at(behind, row - 1, column - 1) + 1 : Math.max(at(behind, row - 1, column), at(behind, row, column - 1));
    }
  }
  for (let row = before.length - 1; row >= 0; row -= 1) {
    for (let column = after.length - 1; column >= 0; column -= 1) {
      ahead[row * width + column] = before[row] === after[column] ? at(ahead, row + 1, column + 1) + 1 : Math.max(at(ahead, row + 1, column), at(ahead, row, column + 1));
    }
  }
  const best = at(ahead, 0, 0);
  // Every best way has one pair for each step along it. A step with a single candidate is the same in all of them.
  const steps = new Map<number, [number, number] | null>();
  for (let row = 0; row < before.length; row += 1) {
    for (let column = 0; column < after.length; column += 1) {
      const step = at(behind, row, column) + 1;
      if (before[row] !== after[column] || step + at(ahead, row + 1, column + 1) !== best) continue;
      steps.set(step, steps.has(step) ? null : [row, column]);
    }
  }
  return new Map([...steps.values()].filter((pair) => pair !== null));
}

/** Blocks that do not show stay beside the block they followed, or else the one they came before. */
function assemble(originals: readonly Remembered[], count: number, found: ReadonlyMap<number, number>, copies: ReadonlyMap<number, number>): Part[] {
  const starting = new Map([...found].map(([index, start]) => [start, index]));
  const parts: Part[] = [];
  const placed = new Set<number>();
  const addHidden = (from: number, step: 1 | -1): void => {
    const run: number[] = [];
    for (let index = from + step; originals[index]?.prints.length === 0; index += step) if (!placed.has(index)) run.push(index);
    for (const index of step === 1 ? run : run.reverse()) {
      placed.add(index);
      parts.push({ type: "original", index, isCopy: false });
    }
  };
  const isFollowed = (index: number): boolean => {
    for (let before = index - 1; before >= 0; before -= 1) if (originals[before]?.prints.length) return found.has(before);
    return false;
  };
  for (let position = 0; position < count; ) {
    const index = starting.get(position) ?? copies.get(position);
    if (index === undefined) {
      parts.push({ type: "block", index: position });
      position += 1;
      continue;
    }
    const isCopy = !starting.has(position);
    if (!isCopy && !isFollowed(index)) addHidden(index, -1);
    parts.push({ type: "original", index, isCopy });
    if (!isCopy) addHidden(index, 1);
    position += originals[index]?.prints.length ?? 1;
  }
  return parts;
}

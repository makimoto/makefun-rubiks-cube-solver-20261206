import { axisSymmetries, MOVE_COUNT, moves } from './cube.ts';

export const TWISTS = 2187;
export const FLIPS = 2048;
const SLICES = 495;
const PERMUTATIONS = 40320;
export const SLICE_PERMUTATIONS = 24;
const SOLVED_SLICE_MASK = 0xf00;
const SYMMETRIES = 16;
const DISTANCE_CAP = 10;
export const PHASE1_REVERSE_DEPTH = 8;
const WORDS_PER_CLASS = Math.ceil(TWISTS / 32);

export const phase2Moves = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
export const PHASE2_MOVE_COUNT = phase2Moves.length;

const inverseMoves = moves.map((_, move) => move - move % 3 + 2 - move % 3);

function transformMove(move, symmetry, faces) {
  const power = symmetry.handedness === 1 ? move % 3 : 2 - move % 3;
  return 3 * faces[(move / 3) | 0] + power;
}

const movesToRepresentative = axisSymmetries.map(symmetry =>
  moves.map((_, move) => transformMove(move, symmetry, symmetry.faces)),
);
const representativeToRealMask = axisSymmetries.map(symmetry => {
  const back = moves.map((_, move) => 1 << transformMove(move, symmetry, symmetry.back));
  const table = new Uint32Array(1024);
  for (let mask = 1; mask < 512; mask++) {
    const bit = mask & -mask;
    const move = 31 - Math.clz32(bit);
    table[mask] = table[mask ^ bit] | back[move];
    table[512 + mask] = table[512 + (mask ^ bit)] | back[9 + move];
  }
  return table;
});

const popcount = new Uint8Array(1 << 12);
for (let mask = 1; mask < popcount.length; mask++) {
  popcount[mask] = popcount[mask >>> 1] + (mask & 1);
}

const sliceMasks = new Uint16Array(SLICES);
const sliceIndex = new Int16Array(1 << 12).fill(-1);
let slices = 0;
for (let mask = SOLVED_SLICE_MASK; mask >= 0; mask--) {
  if (popcount[mask] !== 4) continue;
  sliceMasks[slices] = mask;
  sliceIndex[mask] = slices++;
}

export function twistIndex(orientation) {
  let twist = 0;
  for (let position = 6; position >= 0; position--) twist = twist * 3 + orientation[position];
  return twist;
}

export function flipIndex(orientation) {
  let flip = 0;
  for (let position = 0; position < 11; position++) flip |= orientation[position] << position;
  return flip;
}

export function sliceCoordinate(permutation) {
  let mask = 0;
  for (let position = 0; position < 12; position++) {
    if (permutation[position] >= 8) mask |= 1 << position;
  }
  return sliceIndex[mask];
}

function decodeTwist(index, orientation) {
  let sum = 0;
  for (let position = 0; position < 7; position++) {
    const twist = index % 3;
    index = (index / 3) | 0;
    orientation[position] = twist;
    sum += twist;
  }
  orientation[7] = (3 - sum % 3) % 3;
}

function pullMask(mask, source) {
  let result = 0;
  for (let to = 0; to < 12; to++) result |= ((mask >>> source[to]) & 1) << to;
  return result;
}

function pushMask(mask, destination) {
  let result = 0;
  while (mask) {
    const bit = mask & -mask;
    result |= 1 << destination[31 - Math.clz32(bit)];
    mask ^= bit;
  }
  return result;
}

function orientationMoves() {
  const twistMove = new Uint16Array(TWISTS * MOVE_COUNT);
  const flipMove = new Uint16Array(FLIPS * MOVE_COUNT);
  const sliceMove = new Uint16Array(SLICES * MOVE_COUNT);
  const cornerTwists = new Uint8Array(8);
  const moveFlips = moves.map(move => flipIndex(move.eo));
  for (let twist = 0; twist < TWISTS; twist++) {
    decodeTwist(twist, cornerTwists);
    for (let m = 0; m < MOVE_COUNT; m++) {
      const { cp, co } = moves[m];
      let next = 0;
      for (let to = 6; to >= 0; to--) next = next * 3 + (cornerTwists[cp[to]] + co[to]) % 3;
      twistMove[twist * MOVE_COUNT + m] = next;
    }
  }
  for (let flip = 0; flip < FLIPS; flip++) {
    const flipMask = flip | ((popcount[flip] & 1) << 11);
    for (let m = 0; m < MOVE_COUNT; m++) {
      flipMove[flip * MOVE_COUNT + m] = (pullMask(flipMask, moves[m].ep) & (FLIPS - 1)) ^ moveFlips[m];
    }
  }
  for (let slice = 0; slice < SLICES; slice++) {
    for (let m = 0; m < MOVE_COUNT; m++) {
      sliceMove[slice * MOVE_COUNT + m] = sliceIndex[pullMask(sliceMasks[slice], moves[m].ep)];
    }
  }
  return { twistMove, flipMove, sliceMove };
}

function twistSymmetryTable() {
  const table = new Uint16Array(TWISTS * SYMMETRIES);
  const orientation = new Uint8Array(8);
  const rotated = new Uint8Array(8);
  for (let twist = 0; twist < TWISTS; twist++) {
    decodeTwist(twist, orientation);
    for (let s = 0; s < SYMMETRIES; s++) {
      const { corners, handedness } = axisSymmetries[s];
      for (let from = 0; from < 8; from++) {
        rotated[corners.position[from]] = (3 + handedness * orientation[from]) % 3;
      }
      table[twist * SYMMETRIES + s] = twistIndex(rotated);
    }
  }
  return table;
}

function flipSliceClasses() {
  const classMap = new Uint32Array(SLICES * FLIPS).fill(0xffffffff);
  const flipSymmetry = new Uint16Array(SYMMETRIES * FLIPS);
  const sliceSymmetry = new Uint32Array(SYMMETRIES * SLICES);
  for (let s = 0; s < SYMMETRIES; s++) {
    const { position, shift } = axisSymmetries[s].edges;
    for (let flip = 0; flip < FLIPS; flip++) {
      const mask = flip | ((popcount[flip] & 1) << 11);
      flipSymmetry[flip * SYMMETRIES + s] = pushMask(mask, position) & (FLIPS - 1);
    }
    for (let slice = 0; slice < SLICES; slice++) {
      const mask = sliceMasks[slice];
      const target = sliceIndex[pushMask(mask, position)];
      // A symmetry may exchange the first and second stickers of every slice
      // edge frame. A flip changes when exactly one of the slot and piece is
      // in the slice set.
      const frameChanges = shift[8] ? pushMask(mask ^ SOLVED_SLICE_MASK, position) : 0;
      sliceSymmetry[slice * SYMMETRIES + s] = target * FLIPS + (frameChanges & (FLIPS - 1));
    }
  }
  const inverse = axisSymmetries.map(({ back }) => axisSymmetries.findIndex(
    ({ faces }) => faces.every((face, i) => face === back[i]),
  ));
  const representatives = [];
  const stabilizers = [];
  for (let raw = 0; raw < classMap.length; raw++) {
    if (classMap[raw] !== 0xffffffff) continue;
    const base = representatives.length * SYMMETRIES;
    const slice = (raw >>> 11) * SYMMETRIES;
    const flip = (raw & (FLIPS - 1)) * SYMMETRIES;
    let stabilizer = 0;
    for (let s = 0; s < SYMMETRIES; s++) {
      const target = sliceSymmetry[slice + s] ^ flipSymmetry[flip + s];
      if (classMap[target] === 0xffffffff) classMap[target] = base + inverse[s];
      if (target === raw) stabilizer |= 1 << s;
    }
    representatives.push(raw);
    stabilizers.push(stabilizer & ~1);
  }
  return { classMap, representatives, stabilizers: Uint16Array.from(stabilizers) };
}

function classMoveTable(classMap, representatives, flipMove, sliceMove) {
  const table = new Uint32Array(representatives.length * MOVE_COUNT);
  for (let group = 0; group < representatives.length; group++) {
    const raw = representatives[group];
    const slice = (raw >>> 11) * MOVE_COUNT;
    const flip = (raw & (FLIPS - 1)) * MOVE_COUNT;
    for (let m = 0; m < MOVE_COUNT; m++) {
      table[group * MOVE_COUNT + m] = classMap[sliceMove[slice + m] * FLIPS + flipMove[flip + m]];
    }
  }
  return table;
}

function twistMoveSymmetryTable(twistMove, twistSymmetry) {
  const table = new Uint16Array(twistMove.length * SYMMETRIES);
  for (let m = 0; m < MOVE_COUNT; m++) {
    for (let s = 0; s < SYMMETRIES; s++) {
      const start = (m * SYMMETRIES + s) * TWISTS;
      for (let twist = 0; twist < TWISTS; twist++) {
        table[start + twist] = twistSymmetry[twistMove[twist * MOVE_COUNT + m] * SYMMETRIES + s];
      }
    }
  }
  return table;
}

function markOrbit(distances, row, twist, distance, fixing, twistSymmetry) {
  distances[row + twist] = distance;
  while (fixing) {
    const bit = fixing & -fixing;
    distances[row + twistSymmetry[twist * SYMMETRIES + 31 - Math.clz32(bit)]] = distance;
    fixing ^= bit;
  }
}

function phase1Distances(classMove, twistAfterMove, twistSymmetry, stabilizers) {
  const distances = new Uint8Array(stabilizers.length * TWISTS).fill(DISTANCE_CAP);
  distances[0] = 0;

  // Keep a queue for the sparse layers. Each packed item represents a class
  // and a twist, including equivalent twists under the class stabilizer.
  const lastQueuedDepth = 7;
  const pageSize = 1 << 18;
  let frontier = [Uint32Array.of(0)];
  let frontierSize = 1;
  for (let distance = 1; distance <= lastQueuedDepth; distance++) {
    const nextFrontier = [];
    let nextSize = 0;
    let nextPage;
    const enqueue = distance < lastQueuedDepth;
    for (let page = 0; page < frontier.length; page++) {
      const current = frontier[page];
      const count = Math.min(pageSize, frontierSize - page * pageSize);
      for (let i = 0; i < count; i++) {
        const packed = current[i];
        const groupOffset = (packed >>> 12) * MOVE_COUNT;
        const currentTwist = packed & 0xfff;
        for (let m = 0; m < MOVE_COUNT; m++) {
          const edge = classMove[groupOffset + m];
          const group = edge >>> 4;
          const twist = twistAfterMove[(m * SYMMETRIES + (edge & 15)) * TWISTS + currentTwist];
          const row = group * TWISTS;
          if (distances[row + twist] !== DISTANCE_CAP) continue;
          markOrbit(distances, row, twist, distance, stabilizers[group], twistSymmetry);
          if (enqueue) {
            const offset = nextSize % pageSize;
            if (offset === 0) {
              nextPage = new Uint32Array(pageSize);
              nextFrontier.push(nextPage);
            }
            nextPage[offset] = (group << 12) | twist;
            nextSize++;
          }
        }
      }
    }
    frontier = nextFrontier;
    frontierSize = nextSize;
  }

  // Sweep the dense layers in class order. One move sends the entire row
  // to the same destination class, so its distance writes reuse that row.
  const active = new Uint16Array(TWISTS);
  for (let depth = lastQueuedDepth; depth < DISTANCE_CAP - 1; depth++) {
    const distance = depth + 1;
    for (let group = 0; group < stabilizers.length; group++) {
      const row = group * TWISTS;
      let activeCount = 0;
      for (let twist = 0; twist < TWISTS; twist++) {
        if (distances[row + twist] === depth) active[activeCount++] = twist;
      }
      if (activeCount === 0) continue;
      for (let m = 0; m < MOVE_COUNT; m++) {
        const edge = classMove[group * MOVE_COUNT + m];
        const destination = edge >>> 4;
        const nextRow = destination * TWISTS;
        const twistOffset = (m * SYMMETRIES + (edge & 15)) * TWISTS;
        const fixing = stabilizers[destination];
        for (let i = 0; i < activeCount; i++) {
          const twist = twistAfterMove[twistOffset + active[i]];
          if (distances[nextRow + twist] === DISTANCE_CAP) {
            markOrbit(distances, nextRow, twist, distance, fixing, twistSymmetry);
          }
        }
      }
    }
  }
  return distances;
}

function rawCoordinate(twist, flip, slice) {
  return (slice * FLIPS + flip) * TWISTS + twist + 1;
}

class TailMoves {
  constructor(capacity) {
    this.keys = new Uint32Array(capacity);
    this.masks = new Uint32Array(capacity);
    this.indexMask = capacity - 1;
  }

  slot(key) {
    const mixed = Math.imul(key ^ (key >>> 16), 0x7feb352d);
    let slot = (mixed ^ (mixed >>> 15)) & this.indexMask;
    while (this.keys[slot] !== 0 && this.keys[slot] !== key) slot = (slot + 1) & this.indexMask;
    return slot;
  }

  add(key, moves) {
    const slot = this.slot(key);
    this.keys[slot] = key;
    this.masks[slot] |= moves;
  }

  options(twist, flip, slice) {
    return this.masks[this.slot(rawCoordinate(twist, flip, slice))];
  }
}

function phase1TailMoves({ twistMove, flipMove, sliceMove }) {
  // All phase-one coordinates within each radius fit below 60% load.
  const capacities = [16, 128, 2048, 16384, 262144, 2097152];
  const tails = [null];
  let previous = Uint32Array.of(rawCoordinate(0, 0, 0));
  for (const capacity of capacities) {
    const tail = new TailMoves(capacity);
    for (let i = 0; i < previous.length; i++) {
      const key = previous[i];
      if (key === 0) continue;
      const edge = ((key - 1) / TWISTS) | 0;
      const twist = ((key - 1) % TWISTS) * MOVE_COUNT;
      const flip = (edge & (FLIPS - 1)) * MOVE_COUNT;
      const slice = (edge >>> 11) * MOVE_COUNT;
      for (let m = 0; m < MOVE_COUNT; m++) {
        const child = rawCoordinate(twistMove[twist + m], flipMove[flip + m], sliceMove[slice + m]);
        tail.add(child, 1 << inverseMoves[m]);
      }
    }
    tails.push(tail);
    previous = tail.keys;
  }
  return tails;
}

function wordPopcount(word) {
  word -= (word >>> 1) & 0x55555555;
  word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function reverseSlots(distances, classes) {
  const words = new Uint32Array(classes * WORDS_PER_CLASS);
  const prior = new Uint16Array(words.length);
  const offsets = new Uint32Array(classes + 1);
  for (let group = 0; group < classes; group++) {
    const row = group * TWISTS;
    let count = 0;
    for (let twist = 0; twist < TWISTS; twist += 32) {
      const word = group * WORDS_PER_CLASS + (twist >>> 5);
      prior[word] = count;
      let present = 0;
      const limit = Math.min(32, TWISTS - twist);
      for (let bit = 0; bit < limit; bit++) {
        if (distances[row + twist + bit] <= PHASE1_REVERSE_DEPTH) present |= 1 << bit;
      }
      words[word] = present;
      count += wordPopcount(present);
    }
    offsets[group + 1] = offsets[group] + count;
  }
  return { words, prior, offsets };
}

function reverseIndex(slots, group, twist) {
  const word = group * WORDS_PER_CLASS + (twist >>> 5);
  const bit = 1 << (twist & 31);
  const present = slots.words[word];
  if ((present & bit) === 0) return -1;
  return slots.offsets[group] + slots.prior[word] + wordPopcount(present & (bit - 1));
}

function phase1ReverseMoves(distances, classMove, twistAfterMove, twistSymmetry, stabilizers) {
  // Each class stores masks only for twists in the depth-eight ball. Bit
  // counts within the class give their indices without a second hash table.
  const slots = reverseSlots(distances, stabilizers.length);
  const count = slots.offsets[stabilizers.length];
  const depth7 = new Uint32Array(count);
  const depth8 = new Uint32Array(count);
  for (let group = 0; group < stabilizers.length; group++) {
    const row = group * TWISTS;
    for (let twist = 0; twist < TWISTS; twist++) {
      const distance = distances[row + twist];
      if (distance >= PHASE1_REVERSE_DEPTH) continue;
      for (let m = 0; m < MOVE_COUNT; m++) {
        const edge = classMove[group * MOVE_COUNT + m];
        const target = edge >>> 4;
        const symmetry = edge & 15;
        const turned = twistAfterMove[(m * SYMMETRIES + symmetry) * TWISTS + twist];
        const back = movesToRepresentative[symmetry][inverseMoves[m]];
        const index = reverseIndex(slots, target, turned);
        depth8[index] |= 1 << back;
        if (distance < PHASE1_REVERSE_DEPTH - 1) depth7[index] |= 1 << back;

        let fixing = stabilizers[target];
        while (fixing) {
          const bit = fixing & -fixing;
          const s = 31 - Math.clz32(bit);
          const alternate = twistSymmetry[turned * SYMMETRIES + s];
          const index = reverseIndex(slots, target, alternate);
          const move = 1 << movesToRepresentative[s][back];
          depth8[index] |= move;
          if (distance < PHASE1_REVERSE_DEPTH - 1) depth7[index] |= move;
          fixing ^= bit;
        }
      }
    }
  }
  return { slots, depth7, depth8 };
}

export function shortPhase1Moves(tables, twist, flip, slice, depth) {
  if (depth < tables.tailMoves.length) return tables.tailMoves[depth].options(twist, flip, slice);
  const edge = tables.classMap[slice * FLIPS + flip];
  const symmetry = edge & 15;
  const transformed = tables.twistSymmetry[twist * SYMMETRIES + symmetry];
  const { slots, depth7, depth8 } = tables.reverseMoves;
  const index = reverseIndex(slots, edge >>> 4, transformed);
  if (index < 0) return 0;
  const mask = (depth === PHASE1_REVERSE_DEPTH ? depth8 : depth7)[index];
  const real = representativeToRealMask[symmetry];
  return real[mask & 511] | real[512 + (mask >>> 9)];
}

export function rankPermutation(permutation, start, size, offset = 0) {
  let used = 0;
  let rank = 0;
  for (let i = 0; i < size; i++) {
    const bit = 1 << (permutation[offset + start + i] - start);
    rank = rank * (size - i) + popcount[(bit - 1) & ~used];
    used |= bit;
  }
  return rank;
}

const factorial = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function decodePermutation(rank, permutation) {
  const size = permutation.length;
  let available = (1 << size) - 1;
  for (let i = 0; i < size; i++) {
    const block = factorial[size - 1 - i];
    let digit = (rank / block) | 0;
    rank %= block;
    let options = available;
    while (digit-- > 0) options &= options - 1;
    const bit = options & -options;
    permutation[i] = 31 - Math.clz32(bit);
    available ^= bit;
  }
}

function permutationMoves(corners, start, size) {
  const count = factorial[size];
  const table = new Uint16Array(count * PHASE2_MOVE_COUNT);
  const perm = new Uint8Array(size);
  const moved = new Uint8Array(size);
  const sources = phase2Moves.map(m => {
    const move = corners ? moves[m].cp : moves[m].ep;
    return move.slice(start, start + size).map(index => index - start);
  });
  for (let rank = 0; rank < count; rank++) {
    decodePermutation(rank, perm);
    for (let m = 0; m < PHASE2_MOVE_COUNT; m++) {
      const source = sources[m];
      for (let to = 0; to < size; to++) moved[to] = perm[source[to]];
      table[rank * PHASE2_MOVE_COUNT + m] = rankPermutation(moved, 0, size);
    }
  }
  return table;
}

function phase2Distances(permutationMove, sliceMove) {
  const count = PERMUTATIONS * SLICE_PERMUTATIONS;
  const distance = new Uint8Array(count).fill(255);
  const queue = new Uint32Array(count);
  distance[0] = 0;
  let end = 1;
  for (let i = 0; i < end; i++) {
    const state = queue[i];
    const permutation = ((state / SLICE_PERMUTATIONS) | 0) * PHASE2_MOVE_COUNT;
    const slice = (state % SLICE_PERMUTATIONS) * PHASE2_MOVE_COUNT;
    const nextDistance = distance[state] + 1;
    for (let m = 0; m < PHASE2_MOVE_COUNT; m++) {
      const next = permutationMove[permutation + m] * SLICE_PERMUTATIONS + sliceMove[slice + m];
      if (distance[next] !== 255) continue;
      distance[next] = nextDistance;
      queue[end++] = next;
    }
  }
  if (end !== count) throw new Error('Incomplete phase-two distances');
  return distance;
}

export function buildTables(report = () => {}) {
  report('tables start');
  const phase1 = orientationMoves();
  const twistSymmetry = twistSymmetryTable();
  const { classMap, representatives, stabilizers } = flipSliceClasses();
  if (representatives.length !== 64430) throw new Error('Unexpected number of flip-slice symmetry classes');
  const classMove = classMoveTable(classMap, representatives, phase1.flipMove, phase1.sliceMove);
  const twistAfterMove = twistMoveSymmetryTable(phase1.twistMove, twistSymmetry);
  report('phase-one BFS start');
  const distance = phase1Distances(classMove, twistAfterMove, twistSymmetry, stabilizers);
  report('phase-one BFS ready');
  const tailMoves = phase1TailMoves(phase1);
  const reverseMoves = phase1ReverseMoves(distance, classMove, twistAfterMove, twistSymmetry, stabilizers);

  const cornerMove = permutationMoves(true, 0, 8);
  const edgeMove = permutationMoves(false, 0, 8);
  const slicePermMove = permutationMoves(false, 8, 4);
  const cornerDistance = phase2Distances(cornerMove, slicePermMove);
  const edgeDistance = phase2Distances(edgeMove, slicePermMove);
  report('tables ready');
  return { ...phase1, classMap, twistSymmetry, distance, tailMoves, reverseMoves, cornerMove, edgeMove,
    slicePermMove, cornerDistance, edgeDistance };
}

export function phase1Distance(tables, twist, flip, slice) {
  const group = tables.classMap[slice * FLIPS + flip];
  return tables.distance[(group >>> 4) * TWISTS + tables.twistSymmetry[twist * SYMMETRIES + (group & 15)]];
}

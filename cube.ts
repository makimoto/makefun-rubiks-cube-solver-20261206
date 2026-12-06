export const FACES = 'URFDLB';
export const MOVE_COUNT = 18;

const normals = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1],
  [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]];
}

function faceOf(vector) {
  return normals.findIndex(normal => dot(normal, vector) === 1);
}

function quarterRotation(face) {
  const axis = normals[face];
  return normals.map(normal => {
    const along = dot(axis, normal);
    const perpendicular = cross(axis, normal);
    return faceOf(axis.map((component, i) => along * component - perpendicular[i]));
  });
}

const identityFaces = normals.map((_, face) => face);
const verticalTurn = quarterRotation(0);

// Each frame lists a slot's stickers in orientation order. All corners have
// the same handedness. Edge frames start on U/D when possible, otherwise F/B.
const cornerFrames = [];
const edgeFrames = [];
for (const pole of [0, 3]) {
  for (const side of [1, 2, 4, 5]) edgeFrames.push([pole, side]);
  for (const side of [1, 4]) {
    for (const end of [2, 5]) {
      const handedness = dot(cross(normals[pole], normals[side]), normals[end]);
      cornerFrames.push(handedness < 0 ? [pole, side, end] : [pole, end, side]);
    }
  }
}
for (const end of [2, 5]) {
  for (const side of [1, 4]) edgeFrames.push([end, side]);
}

function faceMask(faces) {
  return faces.reduce((mask, face) => mask | (1 << face), 0);
}

function geometry(frames) {
  const indices = new Int8Array(64).fill(-1);
  const stickers = frames.map((frame, piece) => {
    indices[faceMask(frame)] = piece;
    const position = [0, 0, 0];
    for (const face of frame) {
      for (let i = 0; i < 3; i++) position[i] += normals[face][i];
    }
    return frame.map(face => {
      const up = face === 0 ? normals[5] : face === 3 ? normals[2] : normals[0];
      const right = cross(up, normals[face]);
      return 9 * face + 3 * (1 - dot(position, up)) + (1 + dot(position, right));
    });
  });
  return { frames, indices, stickers };
}

const corners = geometry(cornerFrames);
const edges = geometry(edgeFrames);

function transformSlots({ frames, indices }, faces, layer = -1) {
  const position = new Uint8Array(frames.length);
  const shift = new Uint8Array(frames.length);
  for (let from = 0; from < frames.length; from++) {
    const frame = frames[from];
    const mapped = layer < 0 || frame.includes(layer) ? frame.map(face => faces[face]) : frame;
    const to = indices[faceMask(mapped)];
    position[from] = to;
    shift[from] = frames[to].indexOf(mapped[0]);
  }
  return { position, shift };
}

function turnSlots(slots, faces, layer) {
  const { position, shift } = transformSlots(slots, faces, layer);
  const permutation = new Uint8Array(position.length);
  const orientation = new Uint8Array(position.length);
  for (let from = 0; from < position.length; from++) {
    const to = position[from];
    permutation[to] = from;
    orientation[to] = shift[from];
  }
  return [permutation, orientation];
}

export const moves = [];
for (let face = 0; face < FACES.length; face++) {
  const quarter = quarterRotation(face);
  let faces = quarter;
  for (let power = 0; power < 3; power++) {
    const [cp, co] = turnSlots(corners, faces, face);
    const [ep, eo] = turnSlots(edges, faces, face);
    moves.push({ cp, co, ep, eo });
    faces = faces.map(mapped => quarter[mapped]);
  }
}

function invertPermutation(permutation) {
  return permutation.map((_, target) => permutation.indexOf(target));
}

function frameChange(faces, handedness) {
  return {
    faces,
    back: invertPermutation(faces),
    corners: transformSlots(corners, faces),
    edges: transformSlots(edges, faces),
    handedness,
  };
}

export const views = [identityFaces, quarterRotation(1), quarterRotation(2)]
  .map(faces => frameChange(faces, 1));

// The four U-axis rotations combined with reflections of X and Y generate
// all sixteen symmetries preserving the U/D axis, including its reversal.
export const axisSymmetries = [];
let spin = identityFaces;
for (let turn = 0; turn < 4; turn++) {
  for (const flipX of [0, 1]) {
    for (const flipY of [0, 1]) {
      const faces = spin.map(face => {
        if (flipX && (face === 1 || face === 4)) return (face + 3) % 6;
        if (flipY && (face === 0 || face === 3)) return (face + 3) % 6;
        return face;
      });
      axisSymmetries.push(frameChange(faces, flipX === flipY ? 1 : -1));
    }
  }
  spin = spin.map(face => verticalTurn[face]);
}

function readPieces(facelets, { frames, indices, stickers }) {
  const permutation = new Uint8Array(frames.length);
  const orientation = new Uint8Array(frames.length);
  const radix = frames[0].length;
  let used = 0;
  let orientationSum = 0;
  for (let slot = 0; slot < frames.length; slot++) {
    const colors = stickers[slot].map(index => FACES.indexOf(facelets[index]));
    const piece = indices[faceMask(colors)];
    if (piece < 0 || (used & (1 << piece))) throw new Error('Invalid cubie colors');
    const frame = frames[piece];
    const shift = colors.indexOf(frame[0]);
    for (let i = 0; i < radix; i++) {
      if (colors[(i + shift) % radix] !== frame[i]) throw new Error('Invalid cubie orientation');
    }
    permutation[slot] = piece;
    orientation[slot] = shift;
    used |= 1 << piece;
    orientationSum += shift;
  }
  if (orientationSum % radix) throw new Error('Invalid total orientation');
  return [permutation, orientation];
}

function parity(permutation) {
  let odd = 0;
  for (let i = 0; i < permutation.length; i++) {
    for (let j = 0; j < i; j++) odd ^= Number(permutation[j] > permutation[i]);
  }
  return odd;
}

export function parseCube(facelets) {
  if (!/^[URFDLB]{54}$/.test(facelets)) throw new Error('Expected 54 URFDLB facelets');
  for (let face = 0; face < 6; face++) {
    if (facelets[face * 9 + 4] !== FACES[face]) throw new Error('Invalid center color');
  }
  const [cp, co] = readPieces(facelets, corners);
  const [ep, eo] = readPieces(facelets, edges);
  if (parity(cp) !== parity(ep)) throw new Error('Corner and edge parities differ');
  return { cp, co, ep, eo };
}

function remapPieces(permutation, orientation, { position, shift }, handedness, radix) {
  const pieces = new Uint8Array(permutation.length);
  const orientations = new Uint8Array(permutation.length);
  for (let slot = 0; slot < permutation.length; slot++) {
    const piece = permutation[slot];
    const to = position[slot];
    pieces[to] = position[piece];
    // Relabel the sticker frames at both the slot and the cubie's home.
    orientations[to] = (radix * 2 + handedness * orientation[slot] + shift[slot] - shift[piece]) % radix;
  }
  return [pieces, orientations];
}

export function rotateCube(cube, view) {
  const [cp, co] = remapPieces(cube.cp, cube.co, view.corners, view.handedness, 3);
  const [ep, eo] = remapPieces(cube.ep, cube.eo, view.edges, view.handedness, 2);
  return { cp, co, ep, eo };
}

export function invertCube(cube) {
  const cp = invertPermutation(cube.cp);
  const ep = invertPermutation(cube.ep);
  const co = cp.map(slot => (3 - cube.co[slot]) % 3);
  const eo = ep.map(slot => cube.eo[slot]);
  return { cp, co, ep, eo };
}

export function prefixMove(cube, move) {
  const before = moves[move];
  const cp = cube.cp.map(piece => before.cp[piece]);
  const co = cube.co.map((orientation, slot) => (before.co[cube.cp[slot]] + orientation) % 3);
  const ep = cube.ep.map(piece => before.ep[piece]);
  const eo = cube.eo.map((orientation, slot) => before.eo[cube.ep[slot]] ^ orientation);
  return { cp, co, ep, eo };
}

export function restoreMoves(path, view, inverse) {
  if (inverse) path.reverse();
  return path.map(move => {
    const power = inverse ? 2 - move % 3 : move % 3;
    return 3 * view.back[(move / 3) | 0] + power;
  });
}

export function formatMoves(path) {
  return path.map(move => FACES[(move / 3) | 0] + ['', '2', "'"][move % 3]).join(' ');
}

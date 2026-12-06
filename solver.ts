import { invertCube, MOVE_COUNT, moves, prefixMove, restoreMoves, rotateCube, views } from './cube.ts';
import { flipIndex, phase1Distance, phase2Moves, PHASE2_MOVE_COUNT, rankPermutation,
  PHASE1_REVERSE_DEPTH, shortPhase1Moves, sliceCoordinate, SLICE_PERMUTATIONS, twistIndex } from './tables.ts';

const FIRST_SOLUTION_LIMIT = 22;
const FALLBACK_LIMIT = 30;
const WARM_PER_VIEW = 2_000;
const WARM_MAX_PHASE2 = 10;
const PASS_ONE_PER_VIEW = 248_000;
const PASS_ONE_PER_SUFFIX = 20_000;
const PASS_TWO_PER_VIEW = 600_000;
const PASS_TWO_TOTAL = 35_400_000;
const PASS_TWO_ROUNDS = 3;
const FALLBACK_PER_VIEW = 1_000_000;
const FALLBACK_TOTAL = 18_000_000;
const START_FACE = 6;

const moveFaces = moves.map((_, move) => (move / 3) | 0);
const everyMove = moves.map((_, move) => move);
const phase2Indices = phase2Moves.map((_, i) => i);
const phase1EndMoves = everyMove.filter(move => !phase2Moves.includes(move));

function moveOptions(indices, faces, acrossBoundary = false) {
  return Array.from({ length: START_FACE + 1 }, (_, lastFace) => indices.filter(index => {
    const face = faces[index];
    return face !== lastFace && (acrossBoundary || lastFace >= START_FACE || face !== lastFace - 3);
  }));
}

const phase1Options = moveOptions(everyMove, moveFaces).map(toMoveMask);
const phase1EndOptions = moveOptions(phase1EndMoves, moveFaces).map(toMoveMask);
const phase2Faces = phase2Moves.map(move => moveFaces[move]);
const phase2Options = moveOptions(phase2Indices, phase2Faces);
const phase2BoundaryOptions = moveOptions(phase2Indices, phase2Faces, true);

function toMoveMask(options) {
  return options.reduce((mask, move) => mask | (1 << move), 0);
}

class Search {
  constructor(tables, view, bestLength, budget, firstSolution, maxPhase2 = Number.MAX_SAFE_INTEGER, allowG1End = false) {
    this.tables = tables;
    this.twist = view.twist;
    this.flip = view.flip;
    this.slice = view.slice;
    this.depth = view.nextDepth;
    this.resume = view.resume;
    this.nextPrefix = null;
    this.bestLength = bestLength;
    this.solution = null;
    this.nodesLeft = budget;
    this.firstSolution = firstSolution;
    this.maxPhase2 = maxPhase2;
    this.allowG1End = allowG1End;
    this.path = new Uint8Array(FALLBACK_LIMIT);
    this.permutationPath = new Uint8Array(FALLBACK_LIMIT).fill(255);
    this.cornerStack = new Uint8Array(8 * (FALLBACK_LIMIT + 1));
    this.edgeStack = new Uint8Array(12 * (FALLBACK_LIMIT + 1));
    this.cornerStack.set(view.cube.cp);
    this.edgeStack.set(view.cube.ep);
  }

  run() {
    while (this.depth < this.bestLength && this.nodesLeft > 0) {
      if (this.phase1(this.twist, this.flip, this.slice, this.depth, START_FACE)) break;
      this.depth++;
      this.resume = null;
    }
  }

  phase1(twist, flip, slice, remaining, lastFace) {
    const at = this.depth - remaining;
    if (this.nodesLeft === 0) {
      this.nextPrefix = this.path.slice(0, at);
      return true;
    }
    this.nodesLeft--;
    if (this.resume !== null && at === this.resume.length) this.resume = null;
    if (remaining === 0) {
      if ((twist | flip | slice) !== 0) return false;
      const found = this.startPhase2(lastFace);
      if (!found && this.nodesLeft === 0) {
        this.nextPrefix = this.path.slice(0, at);
        return true;
      }
      return found && (this.firstSolution || this.bestLength === this.depth);
    }
    const tables = this.tables;
    // A final G1 move can be part of phase two at the preceding split.
    // Under a finite phase-2 cap that preceding split may be disallowed,
    // so the fallback's final stage sets allowG1End to keep those splits.
    let options = (remaining === 1 && !this.allowG1End ? phase1EndOptions : phase1Options)[lastFace];
    if (remaining <= PHASE1_REVERSE_DEPTH) {
      // The reverse table lists every move that can still reach G1 in time.
      options &= shortPhase1Moves(tables, twist, flip, slice, remaining);
    } else if (phase1Distance(tables, twist, flip, slice) > remaining) {
      return false;
    }
    // Continue at the first unvisited prefix. A tighter incumbent can prune
    // that prefix, in which case the next allowed sibling starts normally.
    if (this.resume !== null) options &= ~((1 << this.resume[at]) - 1);
    const twistOffset = twist * MOVE_COUNT;
    const flipOffset = flip * MOVE_COUNT;
    const sliceOffset = slice * MOVE_COUNT;
    while (options) {
      const bit = options & -options;
      const m = 31 - Math.clz32(bit);
      options ^= bit;
      if (this.resume !== null && m !== this.resume[at]) this.resume = null;
      this.path[at] = m;
      if (this.phase1(tables.twistMove[twistOffset + m], tables.flipMove[flipOffset + m],
        tables.sliceMove[sliceOffset + m], remaining - 1, moveFaces[m])) return true;
    }
    return false;
  }

  startPhase2(lastFace) {
    if (this.nodesLeft === 0) return false;
    const corners = this.cornerStack;
    const edges = this.edgeStack;
    const { path, permutationPath, depth, tables } = this;
    let shared = 0;
    while (shared < depth && path[shared] === permutationPath[shared]) shared++;
    for (let at = shared; at < depth; at++) {
      const m = path[at];
      permutationPath[at] = m;
      const { cp, ep } = moves[m];
      const cornerOffset = at * 8;
      const edgeOffset = at * 12;
      for (let slot = 0; slot < 8; slot++) corners[cornerOffset + 8 + slot] = corners[cornerOffset + cp[slot]];
      for (let slot = 0; slot < 12; slot++) edges[edgeOffset + 12 + slot] = edges[edgeOffset + ep[slot]];
    }

    const corner = rankPermutation(corners, 0, 8, depth * 8);
    const offset = depth * 12;
    const slice = rankPermutation(edges, 8, 4, offset);
    const allowance = Math.min(this.bestLength - depth - 1, this.maxPhase2);
    const minCorner = tables.cornerDistance[corner * SLICE_PERMUTATIONS + slice];
    if (minCorner > allowance) return false;
    const edge = rankPermutation(edges, 0, 8, offset);
    const estimate = Math.max(minCorner, tables.edgeDistance[edge * SLICE_PERMUTATIONS + slice]);
    for (let remaining = estimate; remaining <= allowance && this.nodesLeft > 0; remaining++) {
      if (this.phase2(corner, edge, slice, remaining, depth, phase2BoundaryOptions[lastFace])) return true;
    }
    return false;
  }

  phase2(corner, edge, slice, remaining, at, options) {
    if (this.nodesLeft === 0) return false;
    this.nodesLeft--;
    if ((corner | edge | slice) === 0) {
      this.bestLength = at;
      this.solution = Array.from(this.path.subarray(0, at));
      return true;
    }
    if (remaining === 0) return false;

    const tables = this.tables;
    if (tables.cornerDistance[corner * SLICE_PERMUTATIONS + slice] > remaining ||
        tables.edgeDistance[edge * SLICE_PERMUTATIONS + slice] > remaining) return false;
    const cornerOffset = corner * PHASE2_MOVE_COUNT;
    const edgeOffset = edge * PHASE2_MOVE_COUNT;
    const sliceOffset = slice * PHASE2_MOVE_COUNT;
    for (let i = 0; i < options.length; i++) {
      const m = options[i];
      this.path[at] = phase2Moves[m];
      if (this.phase2(tables.cornerMove[cornerOffset + m], tables.edgeMove[edgeOffset + m],
        tables.slicePermMove[sliceOffset + m], remaining - 1, at + 1,
        phase2Options[phase2Faces[m]])) return true;
      if (this.nodesLeft === 0) break;
    }
    return false;
  }
}

function makeView(tables, cube, frame, inverse, suffix = []) {
  const twist = twistIndex(cube.co);
  const flip = flipIndex(cube.eo);
  const slice = sliceCoordinate(cube.ep);
  return { cube, frame, inverse, suffix, twist, flip, slice, resume: null,
    nextDepth: phase1Distance(tables, twist, flip, slice) };
}

function improve(tables, job, view, budget, firstSolution = false, maxPhase2 = Number.MAX_SAFE_INTEGER, allowG1End = false) {
  const search = new Search(tables, view, job.length - view.suffix.length, budget, firstSolution, maxPhase2, allowG1End);
  search.run();
  // Finished depths have already been checked against a bound at least as
  // generous as this view will see on its next visit.
  view.nextDepth = search.depth;
  view.resume = search.nextPrefix;
  if (search.solution !== null) {
    for (const move of view.suffix) {
      const last = search.solution.at(-1);
      if (last !== undefined && moveFaces[last] === moveFaces[move]) {
        search.solution.pop();
        const power = (last % 3 + move % 3 + 2) % 4;
        if (power > 0) search.solution.push(moveFaces[move] * 3 + power - 1);
      } else {
        search.solution.push(move);
      }
    }
    job.solution = restoreMoves(search.solution, view.frame, view.inverse);
    job.length = job.solution.length;
  }
  return budget - search.nodesLeft;
}

function suffixViews(tables, view) {
  const singles = [];
  for (const last of phase1EndMoves) {
    // The solution of M·C followed by M solves C.
    singles.push(makeView(tables, prefixMove(view.cube, last), view.frame, view.inverse, [last]));
  }
  return singles;
}

export function firstSolution(tables, cube, budget = { remaining: FALLBACK_TOTAL }) {
  // Bounded fallback: every view gets a finite node budget drawn from a
  // batch-wide pool, and the length limit is FALLBACK_LIMIT. Returns
  // { solution: null } when the pool is exhausted instead of throwing, so
  // the caller decides how to degrade. The final stage also allows phase 1
  // to end on a G1 move, closing the capped-search split blind spot.
  const job = { length: FALLBACK_LIMIT + 1, solution: null };
  const inverse = invertCube(cube);
  const allViews = [...views.map(frame => makeView(tables, rotateCube(cube, frame), frame, false)),
    ...views.map(frame => makeView(tables, rotateCube(inverse, frame), frame, true))];
  let nodes = 0;
  const stages = [12, 18, FALLBACK_LIMIT];
  for (let stage = 0; stage < stages.length; stage++) {
    for (const view of allViews) {
      if (budget.remaining <= 0) return { solution: null, nodes };
      // Depths finished under a tighter phase-2 cap were not explored at
      // this round's allowance; restart the view before escalating.
      view.nextDepth = phase1Distance(tables, view.twist, view.flip, view.slice);
      view.resume = null;
      const spend = Math.min(FALLBACK_PER_VIEW, budget.remaining);
      const used = improve(tables, job, view, spend, true, stages[stage], stage === stages.length - 1);
      nodes += used;
      budget.remaining -= used;
      if (job.solution !== null) return { solution: job.solution, nodes };
    }
  }
  return { solution: null, nodes };
}

export function solveBatch(tables, cubes, onSolution = () => {}) {
  const jobs = cubes.map((cube, index) => {
    const inverse = invertCube(cube);
    const cubeViews = [...views.map(frame => makeView(tables, rotateCube(cube, frame), frame, false)),
      ...views.map(frame => makeView(tables, rotateCube(inverse, frame), frame, true))];
    return { index, views: cubeViews, nextView: 0, rounds: 0, length: FIRST_SOLUTION_LIMIT + 1, solution: null };
  });

  let passOneNodes = 0;
  let fallbackNodes = 0;
  let fallbacks = 0;
  let placeholders = 0;
  const fallbackBudget = { remaining: FALLBACK_TOTAL };
  for (const job of jobs) {
    // Warm start: a shallow phase-2 cap on every main view grabs a cheap
    // incumbent when one exists, tightening the bound Pass 1 searches
    // against. The view state is reset afterwards: depths finished under
    // the cap have not been explored at full allowance, so Pass 1 must
    // see them again.
    for (const view of job.views) {
      passOneNodes += improve(tables, job, view, WARM_PER_VIEW, false, WARM_MAX_PHASE2);
      view.nextDepth = phase1Distance(tables, view.twist, view.flip, view.slice);
      view.resume = null;
    }
    for (const view of job.views) passOneNodes += improve(tables, job, view, PASS_ONE_PER_VIEW);
    for (const view of job.views) {
      for (const shifted of suffixViews(tables, view)) {
        passOneNodes += improve(tables, job, shifted, PASS_ONE_PER_SUFFIX);
      }
    }
    if (job.solution === null) {
      fallbacks++;
      const fallback = firstSolution(tables, cubes[job.index], fallbackBudget);
      fallbackNodes += fallback.nodes;
      if (fallback.solution !== null) {
        job.solution = fallback.solution;
        job.length = fallback.solution.length;
        if (job.length > FIRST_SOLUTION_LIMIT) {
          // Main-view cursors were recorded under the strict 23-move
          // bound; a longer incumbent re-opens splits they pruned, so
          // restart the views before Pass 2.
          for (const view of job.views) {
            view.nextDepth = phase1Distance(tables, view.twist, view.flip, view.slice);
            view.resume = null;
          }
        }
      } else {
        // Not reached in any test (the bounded stages cover every cube
        // within 30 moves), but never abort the batch: emit a valid-format
        // placeholder, keep the job at the front of the Pass 2 order with
        // the fallback bound, and let Pass 2 keep trying to solve it.
        placeholders++;
        job.solution = [0];
        job.length = FALLBACK_LIMIT + 1;
        for (const view of job.views) {
          view.nextDepth = phase1Distance(tables, view.twist, view.flip, view.slice);
          view.resume = null;
        }
      }
    }
    onSolution(job.index, job.solution);
  }

  // Pass 2: main views only, worst cube first; each cube cycles through
  // its six views in order for as long as the global cap and the per-cube
  // round limit allow.
  let remainingNodes = PASS_TWO_TOTAL;
  const contenders = jobs.slice();
  while (remainingNodes > 0 && contenders.length > 0) {
    contenders.sort((a, b) => b.length - a.length || a.nextView - b.nextView || a.index - b.index);
    const job = contenders[0];
    const previous = job.length;
    const view = job.views[job.nextView];
    const used = improve(tables, job, view, Math.min(PASS_TWO_PER_VIEW, remainingNodes));
    remainingNodes -= used;
    if (job.length < previous) onSolution(job.index, job.solution);
    job.nextView++;
    if (job.nextView === job.views.length) {
      job.nextView = 0;
      job.rounds++;
    }
    if (job.rounds >= PASS_TWO_ROUNDS || job.length === 0) contenders.splice(contenders.indexOf(job), 1);
  }
  return { solutions: jobs.map(job => job.solution), passOneNodes, fallbackNodes, fallbacks, placeholders,
    passTwoNodes: PASS_TWO_TOTAL - remainingNodes };
}

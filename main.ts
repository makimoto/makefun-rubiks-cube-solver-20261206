import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatMoves, parseCube } from './cube.ts';
import { solveBatch } from './solver.ts';
import { buildTables } from './tables.ts';

const input = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(input, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();

if (ids.length > 0) {
  const cubes = ids.map(id => parseCube(readFileSync(join(input, id, 'cube.txt'), 'utf8').trim()));
  const tables = buildTables();
  solveBatch(tables, cubes, (index, solution) => {
    const directory = join(output, ids[index]);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'solution.txt'), `${formatMoves(solution)}\n`);
  });
}

// Torchhold — hand-in program.
//
// Torchhold is a small 3D voxel sandbox with one twist: at night the dark melts
// anything outside a torch's glow, so you mine and build by day, plant torches
// before dusk, and keep the Heartstone lit until dawn. The game is game/, plain
// static files a desktop browser loads offline (three.js is vendored under
// game/vendor/, everything else is our own scripts, no network needed).
//
// This program stages that game for the judge: it copies game/ and screenshots/
// beside this file into the output directory, then writes dossier.json, the
// summary the judge reads. The dossier's text carries Torchhold's name and its
// twist the honest way, because they are written in game/index.html and the
// game's own sources; the four staged captures are listed in name order, which
// puts the night scene first as the cover. After building, the dossier is
// checked against that expectation before the run is called good.
//
//   node main.ts                             # writes to /output
//   MAKEFUN_OUTPUT_DIR=out node main.ts      # ...or beside the checkout
//   node serve.ts                            # play at http://localhost:8080

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

/** The game this entry hands in, as the dossier should describe it. */
const TORCHHOLD = {
  name: 'Torchhold',
  twist: 'at night, the dark melts anything outside a torch\u2019s glow; keep the Heartstone lit until dawn',
  /** What game/index.html must say for the dossier to carry the twist and the thing it protects. */
  pagePhrases: ['Torchhold', 'melts anything outside a torch', 'Heartstone'],
  /** The staged scenes in capture order; the first by name is the cover. */
  shots: ['1-night.jpg', '2-start.jpg', '3-play.jpg', '4-end.jpg'],
} as const;

/** The scorer's caps (reference/gate.json): only text_max_bytes shapes the bytes, the rest only refuse an entry the scorer would refuse. */
const SCORER_CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** Copy the game and its captures next to the dossier, leaving the checkout untouched. */
function stage(outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  cpSync(join(here, 'game'), join(outDir, 'game'), { recursive: true });
  mkdirSync(join(outDir, 'screenshots'), { recursive: true });
  const shots = join(here, 'screenshots');
  if (existsSync(shots)) cpSync(shots, join(outDir, 'screenshots'), { recursive: true });
}

/** The dossier bytes for the staged entry. */
function build(outDir: string): Uint8Array {
  return buildDossier(outDir, SCORER_CAPS);
}

/**
 * Read the written dossier back and list what about it fails to describe Torchhold:
 * the four staged captures in order with the night scene as the cover, and the
 * game's name and twist in its text (which come from game/index.html). An empty
 * list means the dossier is ready to hand in.
 */
function inspectDossier(dossierPath: string): string[] {
  const dossier = JSON.parse(readFileSync(dossierPath, 'utf8')) as {
    cover?: number;
    images?: { name?: string; media_type?: string }[];
    text?: string;
  };
  const problems: string[] = [];
  const names = (dossier.images ?? []).map((image) => image.name);
  if (names.length !== TORCHHOLD.shots.length) {
    problems.push(`expected ${TORCHHOLD.shots.length} screenshots, the dossier lists ${names.length}`);
  }
  TORCHHOLD.shots.forEach((wanted, index) => {
    if (names[index] !== wanted) {
      problems.push(`screenshot ${index + 1} is ${names[index] ?? '(missing)'}, expected ${wanted}`);
    }
  });
  if (dossier.cover !== 0) problems.push(`cover is ${String(dossier.cover)}, expected 0 (the night scene)`);
  if (!(dossier.images ?? []).every((image) => image.media_type === 'image/jpeg')) {
    problems.push('a screenshot is not a JPEG');
  }
  const text = dossier.text ?? '';
  for (const phrase of TORCHHOLD.pagePhrases) {
    if (!text.includes(phrase)) problems.push(`the dossier text does not carry \u201c${phrase}\u201d`);
  }
  return problems;
}

stage(out);
const dossierPath = join(out, 'dossier.json');
writeFileSync(dossierPath, build(out));

const problems = inspectDossier(dossierPath);
if (problems.length > 0) {
  for (const problem of problems) console.error(`dossier: ${problem}`);
  process.exit(1);
}

console.log(TORCHHOLD.name);
console.log(`  ${TORCHHOLD.twist}`);
console.log(
  `  ${TORCHHOLD.shots.length} staged screenshots, ${TORCHHOLD.shots[0]} first; dossier at ${dossierPath}`
);

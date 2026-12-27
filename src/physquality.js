// Settings → Walk → Physics quality: one slider from Performance (0) to Realistic (1) that sets how much work walk
// mode's physics does at its busiest — how many pieces a break makes and how many may fly at once, whether pieces
// collide with each other, how often the simulation steps and how carefully, how often your body is checked against
// Detachable things, and how detailed the shapes of loose things are. 0.5 is the usual balance.
import { settings } from './settings.js';

/** The slider's value, 0 (performance) … 1 (realistic). */
export const quality = () => Math.min(1, Math.max(0, Number.isFinite(+settings.physQuality) ? +settings.physQuality : 0.5));

/** Pieces one break makes at most (more faces go in clumps): 8 … 60. */
export const piecesPerBreak = () => Math.round(8 + quality() * 52);

/** Pieces flying at once at most (the oldest go): 60 … 600. */
export const piecesAtOnce = () => Math.round(60 + quality() * 540);

/** Whether broken-off pieces collide with each other (a heap of them: many pairs) — only near Realistic. */
export const piecesTouch = () => quality() >= 0.85;

/** Whether broken-off pieces get the fast-motion check (CCD) — only at the very top. */
export const piecesCcd = () => quality() >= 0.95;

/** Simulation steps per second: 30 · 60 · 120. */
export const stepHz = () => (quality() < 0.3 ? 30 : quality() < 0.9 ? 60 : 120);

/** Rapier's solver passes per step (stacks and joints hold better with more): 2 · 4 · 8. */
export const solverPasses = () => (quality() < 0.3 ? 2 : quality() < 0.9 ? 4 : 8);

/** Your body against Detachable things: every this many frames (5 · 3 · 1). */
export const touchEvery = () => (quality() < 0.3 ? 5 : quality() < 0.9 ? 3 : 1);

/** Points per convex hull of a loose thing: 300 … 3000. */
export const hullPoints = () => Math.round(300 + quality() * 2700);

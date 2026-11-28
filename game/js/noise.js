/* Torchhold — deterministic noise and random helpers.
 * Integer hashing keeps world generation identical across reloads for a seed.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  /** 32-bit integer hash of three coordinates plus a seed. */
  function hash3(x, y, z, seed) {
    let h = seed | 0;
    h = Math.imul(h ^ (x | 0), 0x27d4eb2d);
    h = Math.imul(h ^ (y | 0), 0x165667b1);
    h = Math.imul(h ^ (z | 0), 0x9e3779b1);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  /** Hash of two coordinates, used for tree placement. */
  function hash2(x, z, seed) {
    return hash3(x, 0, z, seed);
  }

  /** Deterministic float in [0, 1) from a pair of block coordinates. */
  function rand2(x, z, seed) {
    return hash2(x, z, seed) / 4294967296;
  }

  function smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  /** Classic 2D value noise with smooth interpolation, range [0, 1). */
  function value2(x, z, seed) {
    const xi = Math.floor(x);
    const zi = Math.floor(z);
    const xf = x - xi;
    const zf = z - zi;

    const v00 = hash3(xi, 0, zi, seed) / 4294967296;
    const v10 = hash3(xi + 1, 0, zi, seed) / 4294967296;
    const v01 = hash3(xi, 0, zi + 1, seed) / 4294967296;
    const v11 = hash3(xi + 1, 0, zi + 1, seed) / 4294967296;

    const u = smoothstep(xf);
    const v = smoothstep(zf);

    const top = v00 + (v10 - v00) * u;
    const bottom = v01 + (v11 - v01) * u;
    return top + (bottom - top) * v;
  }

  /** Fractal brownian motion over value2, normalised to [0, 1). */
  function fbm2(x, z, seed, octaves, lacunarity, gain) {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let fx = x;
    let fz = z;
    for (let i = 0; i < octaves; i++) {
      sum += value2(fx, fz, seed + i * 1013) * amp;
      norm += amp;
      amp *= gain;
      fx *= lacunarity;
      fz *= lacunarity;
    }
    return sum / norm;
  }

  /** Small seeded PRNG (mulberry32) for one-off decoration decisions. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  TH.Noise = { hash3, hash2, rand2, value2, fbm2, mulberry32, clamp, lerp };
})(window);

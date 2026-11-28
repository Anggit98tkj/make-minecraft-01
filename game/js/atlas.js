/* Torchhold — procedural texture atlas.
 * All block textures are painted into a 4x4 grid of 16px tiles on a canvas,
 * so the game ships no image files and makes no network requests.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});
  const TILE_SIZE = 16;
  const GRID = 5; // 5 x 5 tiles: blocks, ores, torch and heartstone
  const ATLAS_SIZE = TILE_SIZE * GRID;

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /** Multiply a colour by a brightness factor and return a css rgb() string. */
  function shade(hex, factor) {
    const [r, g, b] = hexToRgb(hex);
    const c = (v) => Math.max(0, Math.min(255, Math.round(v * factor)));
    return "rgb(" + c(r) + "," + c(g) + "," + c(b) + ")";
  }

  function makeTilePainter(ctx, tx, ty, rng) {
    const ox = tx * TILE_SIZE;
    const oy = ty * TILE_SIZE;
    return {
      clear() {
        ctx.clearRect(ox, oy, TILE_SIZE, TILE_SIZE);
      },
      fill(hex) {
        ctx.fillStyle = hex;
        ctx.fillRect(ox, oy, TILE_SIZE, TILE_SIZE);
      },
      dot(x, y, hex) {
        ctx.fillStyle = hex;
        ctx.fillRect(ox + x, oy + y, 1, 1);
      },
      rect(x, y, w, h, hex) {
        ctx.fillStyle = hex;
        ctx.fillRect(ox + x, oy + y, w, h);
      },
      /** Sprinkle per-pixel grain over the whole tile. */
      grain(hex, strength, darkChance) {
        for (let y = 0; y < TILE_SIZE; y++) {
          for (let x = 0; x < TILE_SIZE; x++) {
            if (rng() > strength) continue;
            const f = rng() < (darkChance === undefined ? 0.5 : darkChance) ? 0.88 : 1.12;
            this.dot(x, y, shade(hex, f * (0.94 + rng() * 0.12)));
          }
        }
      },
    };
  }

  function paintGrassTop(p, rng) {
    p.fill("#6aa84f");
    p.grain("#6aa84f", 0.85, 0.45);
    for (let i = 0; i < 14; i++) {
      const x = Math.floor(rng() * TILE_SIZE);
      const y = Math.floor(rng() * TILE_SIZE);
      p.dot(x, y, rng() < 0.5 ? "#5c9443" : "#84bd5f");
    }
  }

  function paintGrassSide(p, rng) {
    p.fill("#8a5a37");
    p.grain("#8a5a37", 0.8, 0.5);
    for (let x = 0; x < TILE_SIZE; x++) {
      const h = 3 + Math.floor(rng() * 3);
      p.rect(x, 0, 1, h, x % 3 === 0 ? "#5c9443" : "#6aa84f");
      p.dot(x, h, "#5c9443");
    }
    // a few dirt pebbles poking through
    for (let i = 0; i < 6; i++) {
      p.dot(Math.floor(rng() * TILE_SIZE), 5 + Math.floor(rng() * 10), "#6f4629");
    }
  }

  function paintDirt(p, rng) {
    p.fill("#8a5a37");
    p.grain("#8a5a37", 0.9, 0.5);
    for (let i = 0; i < 10; i++) {
      p.dot(Math.floor(rng() * TILE_SIZE), Math.floor(rng() * TILE_SIZE), "#6f4629");
    }
  }

  function paintStone(p, rng) {
    p.fill("#8c8e91");
    p.grain("#8c8e91", 0.9, 0.55);
    for (let i = 0; i < 7; i++) {
      const x = Math.floor(rng() * (TILE_SIZE - 3));
      const y = Math.floor(rng() * TILE_SIZE);
      p.rect(x, y, 2 + Math.floor(rng() * 3), 1, "#75777a");
    }
    for (let i = 0; i < 5; i++) {
      p.dot(Math.floor(rng() * TILE_SIZE), Math.floor(rng() * TILE_SIZE), "#a3a5a8");
    }
  }

  function paintSand(p, rng) {
    p.fill("#e2d097");
    p.grain("#e2d097", 0.75, 0.4);
    for (let i = 0; i < 8; i++) {
      p.dot(Math.floor(rng() * TILE_SIZE), Math.floor(rng() * TILE_SIZE), "#cdb87c");
    }
  }

  function paintLogSide(p, rng) {
    p.fill("#7d5a34");
    for (let x = 0; x < TILE_SIZE; x++) {
      const tone = rng() < 0.2 ? "#6a4a2a" : rng() < 0.16 ? "#946b3f" : "#7d5a34";
      p.rect(x, 0, 1, TILE_SIZE, tone);
    }
    for (let i = 0; i < 12; i++) {
      p.dot(Math.floor(rng() * TILE_SIZE), Math.floor(rng() * TILE_SIZE), "#5d3f24");
    }
  }

  function paintLogTop(p, rng) {
    p.fill("#b58a52");
    const cx = 7.5;
    const cy = 7.5;
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const d = Math.max(Math.abs(x - cx), Math.abs(y - cy));
        if (d > 6.5) p.dot(x, y, "#7d5a34");
        else if (Math.floor(d) % 2 === 0) p.dot(x, y, "#a5793f");
      }
    }
    p.dot(8, 8, "#5d3f24");
    p.dot(7, 8, "#5d3f24");
  }

  function paintLeaves(p, rng) {
    p.fill("#3f7a34");
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const r = rng();
        if (r < 0.18) p.dot(x, y, "#2c5a24");
        else if (r < 0.34) p.dot(x, y, "#4d8f3f");
        else if (r < 0.4) p.dot(x, y, "#5fa04a");
      }
    }
  }

  function paintWater(p, rng) {
    p.fill("#3f7fd0");
    p.grain("#3f7fd0", 0.5, 0.55);
    for (let i = 0; i < 6; i++) {
      const y = Math.floor(rng() * TILE_SIZE);
      const x = Math.floor(rng() * (TILE_SIZE - 5));
      p.rect(x, y, 3 + Math.floor(rng() * 3), 1, "#6aa1e4");
    }
  }

  function paintPlanks(p, rng) {
    p.fill("#c19a62");
    p.grain("#c19a62", 0.6, 0.5);
    for (let y = 0; y < TILE_SIZE; y += 5) {
      p.rect(0, y, TILE_SIZE, 1, "#9c7748");
      const seam = Math.floor(rng() * TILE_SIZE);
      p.rect(seam, y, 1, 5, "#a8814f");
    }
    for (let i = 0; i < 5; i++) {
      p.rect(Math.floor(rng() * 12), Math.floor(rng() * TILE_SIZE), 3, 1, "#ab8550");
    }
  }

  function paintCobble(p, rng) {
    p.fill("#7c7f83");
    p.grain("#7c7f83", 0.7, 0.5);
    for (let i = 0; i < 9; i++) {
      const x = Math.floor(rng() * (TILE_SIZE - 4));
      const y = Math.floor(rng() * (TILE_SIZE - 3));
      const w = 2 + Math.floor(rng() * 3);
      const h = 2 + Math.floor(rng() * 2);
      p.rect(x, y, w, h, rng() < 0.5 ? "#94979b" : "#67696d");
    }
  }

  /** Ore tiles: stone with a handful of coloured mineral clusters. */
  function orePainter(light, mid, dark) {
    return function (p, rng) {
      p.fill("#8c8e91");
      p.grain("#8c8e91", 0.85, 0.55);
      for (let i = 0; i < 6; i++) {
        const x = 1 + Math.floor(rng() * (TILE_SIZE - 4));
        const y = 1 + Math.floor(rng() * (TILE_SIZE - 4));
        const w = 2 + Math.floor(rng() * 2);
        const h = 2 + Math.floor(rng() * 2);
        p.rect(x, y, w, h, mid);
        p.rect(x, y, Math.max(1, w - 1), 1, light);
        p.dot(x + w - 1, y + h - 1, dark);
      }
    };
  }

  /** Torch sprite: a short wooden handle under a small flame, cut out of
   *  the tile so the crossed quads read as a torch and not a cube. */
  function paintTorch(p, rng) {
    p.clear();
    // Handle: four pixels wide so the thin sprite still reads at a distance.
    for (let y = 5; y < TILE_SIZE; y++) {
      p.dot(6, y, "#5d3f24");
      p.dot(7, y, "#7d5a34");
      p.dot(8, y, "#8d6437");
      p.dot(9, y, "#6a4a2a");
    }
    p.rect(5, 8, 6, 1, "#4a321b");
    p.dot(5, 9, "#4a321b");
    p.dot(10, 9, "#4a321b");
    // Flame: pale core, orange body, a couple of drifting sparks.
    p.rect(6, 2, 4, 4, "#f7962a");
    p.rect(7, 1, 2, 1, "#ffd977");
    p.dot(7, 0, "#fff0b8");
    p.dot(8, 0, "#ffcf6a");
    p.dot(5, 3, "#e8761f");
    p.dot(10, 3, "#e8761f");
    p.dot(6, 6, "#c65a15");
    p.dot(9, 6, "#e0701c");
    p.dot(7, 3, "#ffe9a8");
    p.dot(8, 3, "#ffd977");
    if (rng() < 0.5) p.dot(10, 1, "#ffd977");
  }

  /** Heartstone: dark basalt shot through with glowing rose crystal. */
  function paintHeartstoneSide(p, rng) {
    p.fill("#2c2333");
    p.grain("#2c2333", 0.85, 0.6);
    for (let x = 1; x < TILE_SIZE; x += 3) {
      for (let y = 0; y < TILE_SIZE; y++) {
        if (rng() < 0.32) continue;
        p.dot(x + (y % 3 === 0 ? 1 : 0), y, y > 5 && y < 13 ? "#e0577f" : "#8d3352");
      }
    }
    // A diamond of crystal in the middle of the face.
    const cx = 7;
    const cy = 7;
    for (let y = -3; y <= 3; y++) {
      const w = 3 - Math.abs(y);
      for (let x = -w; x <= w; x++) {
        const edge = Math.abs(x) === w || Math.abs(y) === 3;
        p.dot(cx + x, cy + y, edge ? "#ff9ab8" : "#ffd0de");
      }
    }
    p.dot(cx, cy, "#fff2f6");
  }

  function paintHeartstoneTop(p, rng) {
    p.fill("#2c2333");
    p.grain("#2c2333", 0.85, 0.6);
    const cx = 7.5;
    const cy = 7.5;
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const d = Math.max(Math.abs(x - cx), Math.abs(y - cy));
        if (d > 6.4) {
          if (rng() < 0.5) p.dot(x, y, "#7d2c48");
        } else if (Math.floor(d) % 2 === 0) {
          p.dot(x, y, d > 4 ? "#c44569" : "#f0749a");
        } else if (d < 2.5) {
          p.dot(x, y, "#ffe1ea");
        }
      }
    }
    p.dot(7, 7, "#ffffff");
    p.dot(8, 8, "#ffd0de");
  }

  const PAINTERS = {
    0: paintGrassTop,
    1: paintGrassSide,
    2: paintDirt,
    3: paintStone,
    4: paintSand,
    5: paintLogSide,
    6: paintLogTop,
    7: paintLeaves,
    8: paintWater,
    9: paintPlanks,
    10: paintCobble,
    11: orePainter("#55555c", "#2f2f35", "#1b1b20"),
    12: orePainter("#e6b184", "#c07c4a", "#8a5227"),
    13: orePainter("#ffe98a", "#e0b12c", "#a97c12"),
    14: paintTorch,
    15: paintHeartstoneSide,
    16: paintHeartstoneTop,
  };

  function build() {
    const canvas = document.createElement("canvas");
    canvas.width = ATLAS_SIZE;
    canvas.height = ATLAS_SIZE;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;

    for (let index = 0; index < GRID * GRID; index++) {
      const tx = index % GRID;
      const ty = Math.floor(index / GRID);
      const painter = PAINTERS[index];
      if (!painter) {
        ctx.fillStyle = "#ff00ff";
        ctx.fillRect(tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
        continue;
      }
      // One seeded stream per tile keeps textures stable across reloads.
      const rng = TH.Noise.mulberry32(1337 + index * 7919);
      painter(makeTilePainter(ctx, tx, ty, rng), rng);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.name = "torchhold-atlas";

    return {
      texture,
      canvas,
      tileSize: TILE_SIZE,
      grid: GRID,
      /** UV origin and span for an atlas tile, inset by half a texel. */
      uv(index) {
        const tx = index % GRID;
        const ty = Math.floor(index / GRID);
        const inset = 0.5 / ATLAS_SIZE;
        const u0 = tx / GRID + inset;
        const v0 = ty / GRID + inset;
        const span = 1 / GRID - inset * 2;
        return { u0, v0, span };
      },
    };
  }

  TH.Atlas = { build, TILE_SIZE, GRID };
})(window);

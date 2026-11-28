/* Torchhold — block registry.
 * Blocks are stored as one byte per voxel, so ids must stay below 256.
 * Each block maps its faces to tiles in the procedural texture atlas.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  // Tile indices into the atlas (see atlas.js). Atlas is 4 x 4 tiles.
  const TILE = {
    GRASS_TOP: 0,
    GRASS_SIDE: 1,
    DIRT: 2,
    STONE: 3,
    SAND: 4,
    LOG_SIDE: 5,
    LOG_TOP: 6,
    LEAVES: 7,
    WATER: 8,
    PLANKS: 9,
    COBBLE: 10,
    COAL_ORE: 11,
    IRON_ORE: 12,
    GOLD_ORE: 13,
    TORCH: 14,
    HEARTSTONE_SIDE: 15,
    HEARTSTONE_TOP: 16,
  };

  const AIR = 0;

  // face order used everywhere: +X, -X, +Y, -Y, +Z, -Z
  const BLOCKS = {
    1: {
      name: "grass",
      swatch: "#6aa84f",
      solid: true,
      tiles: { side: TILE.GRASS_SIDE, top: TILE.GRASS_TOP, bottom: TILE.DIRT },
    },
    2: {
      name: "dirt",
      swatch: "#8b5e3c",
      solid: true,
      tiles: { side: TILE.DIRT, top: TILE.DIRT, bottom: TILE.DIRT },
    },
    3: {
      name: "stone",
      swatch: "#8d8f92",
      solid: true,
      tiles: { side: TILE.STONE, top: TILE.STONE, bottom: TILE.STONE },
    },
    4: {
      name: "sand",
      swatch: "#e3d29a",
      solid: true,
      tiles: { side: TILE.SAND, top: TILE.SAND, bottom: TILE.SAND },
    },
    5: {
      name: "log",
      swatch: "#9a6b3f",
      solid: true,
      tiles: { side: TILE.LOG_SIDE, top: TILE.LOG_TOP, bottom: TILE.LOG_TOP },
    },
    6: {
      name: "leaves",
      swatch: "#3f7a34",
      solid: true,
      tiles: { side: TILE.LEAVES, top: TILE.LEAVES, bottom: TILE.LEAVES },
    },
    7: {
      name: "water",
      swatch: "#3f7fd0",
      solid: false,
      transparent: true,
      tiles: { side: TILE.WATER, top: TILE.WATER, bottom: TILE.WATER },
    },
    8: {
      name: "planks",
      swatch: "#c19a62",
      solid: true,
      tiles: { side: TILE.PLANKS, top: TILE.PLANKS, bottom: TILE.PLANKS },
    },
    9: {
      name: "cobble",
      swatch: "#7c7f83",
      solid: true,
      tiles: { side: TILE.COBBLE, top: TILE.COBBLE, bottom: TILE.COBBLE },
    },
    10: {
      name: "coal ore",
      swatch: "#4a4a50",
      solid: true,
      ore: true,
      tiles: { side: TILE.COAL_ORE, top: TILE.COAL_ORE, bottom: TILE.COAL_ORE },
    },
    11: {
      name: "iron ore",
      swatch: "#c98a5b",
      solid: true,
      ore: true,
      tiles: { side: TILE.IRON_ORE, top: TILE.IRON_ORE, bottom: TILE.IRON_ORE },
    },
    12: {
      name: "gold ore",
      swatch: "#f2d24b",
      solid: true,
      ore: true,
      tiles: { side: TILE.GOLD_ORE, top: TILE.GOLD_ORE, bottom: TILE.GOLD_ORE },
    },
    // A torch is a thin crossed sprite rather than a cube, so it neither
    // blocks the player nor hides the faces of its neighbours.
    13: {
      name: "torch",
      swatch: "#f2a63c",
      solid: false,
      transparent: true,
      torch: true,
      tiles: { side: TILE.TORCH, top: TILE.TORCH, bottom: TILE.TORCH },
    },
    // The Heartstone is the one block that ends the run when it melts.
    14: {
      name: "heartstone",
      swatch: "#e0577f",
      solid: true,
      heartstone: true,
      tiles: { side: TILE.HEARTSTONE_SIDE, top: TILE.HEARTSTONE_TOP, bottom: TILE.HEARTSTONE_TOP },
    },
  };

  const TORCH = 13;
  const HEARTSTONE = 14;

  const PLACEABLE = [1, 2, 3, 4, 5, 6, 8, 9, TORCH];

  const FACE_TILES = ["side", "side", "top", "bottom", "side", "side"];

  // Precompute per-block lookup tables so the mesher never walks object keys.
  for (const id of Object.keys(BLOCKS)) {
    const b = BLOCKS[id];
    b.id = Number(id);
    b.opaque = b.solid && !b.transparent;
    b.faceTiles = FACE_TILES.map((face) => b.tiles[face]);
  }

  function get(id) {
    return BLOCKS[id] || null;
  }

  function isSolid(id) {
    const b = BLOCKS[id];
    return !!(b && b.solid);
  }

  function isTransparent(id) {
    if (id === AIR) return true;
    const b = BLOCKS[id];
    return !!(b && b.transparent);
  }

  /** True when the block fully hides the neighbouring face. */
  function isOpaque(id) {
    const b = BLOCKS[id];
    return !!(b && b.opaque);
  }

  function nameOf(id) {
    const b = BLOCKS[id];
    return b ? b.name : "air";
  }

  /** Tile index for a given block id and face index (0..5). */
  function tileFor(id, face) {
    const b = BLOCKS[id];
    return b ? b.faceTiles[face] : -1;
  }

  /** Things the crosshair can target: solid blocks plus the slim torch. */
  function isTargetable(id) {
    const b = BLOCKS[id];
    return !!(b && (b.solid || b.torch));
  }

  function isTorch(id) {
    const b = BLOCKS[id];
    return !!(b && b.torch);
  }

  function isHeartstone(id) {
    const b = BLOCKS[id];
    return !!(b && b.heartstone);
  }

  TH.Blocks = {
    AIR,
    TILE,
    TORCH,
    HEARTSTONE,
    DEFS: BLOCKS,
    PLACEABLE,
    get,
    nameOf,
    isSolid,
    isTransparent,
    isOpaque,
    isTargetable,
    isTorch,
    isHeartstone,
    tileFor,
  };
})(window);

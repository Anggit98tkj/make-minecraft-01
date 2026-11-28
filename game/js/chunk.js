/* Torchhold — voxel chunk data and meshing.
 * A chunk is a 16 x 64 x 16 column of bytes. Meshing walks every voxel,
 * emits only faces that touch non-opaque neighbours, bakes face shading and
 * vertex ambient occlusion into vertex colours, then hands back BufferGeometry.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  const SIZE = 16;
  const HEIGHT = 64;
  const AREA = SIZE * SIZE;

  // Faces in +X, -X, +Y, -Y, +Z, -Z order. Corners are counter-clockwise
  // when viewed from outside the block, so backface culling keeps them.
  const FACES = [
    {
      normal: [1, 0, 0],
      shade: 0.74,
      corners: [
        { pos: [1, 0, 1], uv: [0, 1] },
        { pos: [1, 0, 0], uv: [1, 1] },
        { pos: [1, 1, 0], uv: [1, 0] },
        { pos: [1, 1, 1], uv: [0, 0] },
      ],
    },
    {
      normal: [-1, 0, 0],
      shade: 0.74,
      corners: [
        { pos: [0, 0, 0], uv: [0, 1] },
        { pos: [0, 0, 1], uv: [1, 1] },
        { pos: [0, 1, 1], uv: [1, 0] },
        { pos: [0, 1, 0], uv: [0, 0] },
      ],
    },
    {
      normal: [0, 1, 0],
      shade: 1.0,
      corners: [
        { pos: [0, 1, 1], uv: [0, 0] },
        { pos: [1, 1, 1], uv: [1, 0] },
        { pos: [1, 1, 0], uv: [1, 1] },
        { pos: [0, 1, 0], uv: [0, 1] },
      ],
    },
    {
      normal: [0, -1, 0],
      shade: 0.5,
      corners: [
        { pos: [0, 0, 0], uv: [0, 0] },
        { pos: [1, 0, 0], uv: [1, 0] },
        { pos: [1, 0, 1], uv: [1, 1] },
        { pos: [0, 0, 1], uv: [0, 1] },
      ],
    },
    {
      normal: [0, 0, 1],
      shade: 0.88,
      corners: [
        { pos: [0, 0, 1], uv: [0, 1] },
        { pos: [1, 0, 1], uv: [1, 1] },
        { pos: [1, 1, 1], uv: [1, 0] },
        { pos: [0, 1, 1], uv: [0, 0] },
      ],
    },
    {
      normal: [0, 0, -1],
      shade: 0.66,
      corners: [
        { pos: [1, 0, 0], uv: [0, 1] },
        { pos: [0, 0, 0], uv: [1, 1] },
        { pos: [0, 1, 0], uv: [1, 0] },
        { pos: [1, 1, 0], uv: [0, 0] },
      ],
    },
  ];

  const AO_LEVELS = [0.55, 0.7, 0.85, 1.0];

  class Chunk {
    constructor(cx, cz) {
      this.cx = cx;
      this.cz = cz;
      this.blocks = new Uint8Array(SIZE * HEIGHT * SIZE);
      this.dirty = true;
      this.opaqueMesh = null;
      this.waterMesh = null;
    }

    static index(x, y, z) {
      return (y * SIZE + z) * SIZE + x;
    }

    inBounds(x, y, z) {
      return x >= 0 && x < SIZE && y >= 0 && y < HEIGHT && z >= 0 && z < SIZE;
    }

    get(x, y, z) {
      if (!this.inBounds(x, y, z)) return 0;
      return this.blocks[Chunk.index(x, y, z)];
    }

    set(x, y, z, id) {
      if (!this.inBounds(x, y, z)) return false;
      this.blocks[Chunk.index(x, y, z)] = id;
      return true;
    }

    /** World-space origin of the chunk (x, z in blocks). */
    originX() {
      return this.cx * SIZE;
    }

    originZ() {
      return this.cz * SIZE;
    }
  }

  /** Ambient occlusion for one face vertex. */
  function vertexAO(world, bx, by, bz, normal, corner) {
    // Tangent axes for this face.
    let ax1, s1, ax2, s2;
    if (normal[0] !== 0) {
      ax1 = 1; s1 = corner.pos[1] ? 1 : -1;
      ax2 = 2; s2 = corner.pos[2] ? 1 : -1;
    } else if (normal[1] !== 0) {
      ax1 = 0; s1 = corner.pos[0] ? 1 : -1;
      ax2 = 2; s2 = corner.pos[2] ? 1 : -1;
    } else {
      ax1 = 0; s1 = corner.pos[0] ? 1 : -1;
      ax2 = 1; s2 = corner.pos[1] ? 1 : -1;
    }

    const base = [bx + normal[0], by + normal[1], bz + normal[2]];
    const off1 = [0, 0, 0];
    const off2 = [0, 0, 0];
    off1[ax1] = s1;
    off2[ax2] = s2;

    const side1 = TH.Blocks.isOpaque(world.getBlock(base[0] + off1[0], base[1] + off1[1], base[2] + off1[2])) ? 1 : 0;
    const side2 = TH.Blocks.isOpaque(world.getBlock(base[0] + off2[0], base[1] + off2[1], base[2] + off2[2])) ? 1 : 0;
    if (side1 && side2) return 0;
    const cornerSolid = TH.Blocks.isOpaque(
      world.getBlock(base[0] + off1[0] + off2[0], base[1] + off1[1] + off2[1], base[2] + off1[2] + off2[2])
    )
      ? 1
      : 0;
    return 3 - (side1 + side2 + cornerSolid);
  }

  function pushFace(geo, world, bx, by, bz, face, tileIndex, atlas, isWater) {
    const { u0, v0, span } = atlas.uv(tileIndex);
    const normal = face.normal;

    for (let i = 0; i < 4; i++) {
      const corner = face.corners[i];
      // Exposed water sits slightly below a full block so shorelines read as a surface.
      const topDrop = isWater && corner.pos[1] === 1 ? -0.12 : 0;
      geo.pos.push(bx + corner.pos[0], by + corner.pos[1] + topDrop, bz + corner.pos[2]);
      geo.normal.push(normal[0], normal[1], normal[2]);
      geo.uv.push(u0 + corner.uv[0] * span, v0 + corner.uv[1] * span);
      const ao = isWater ? 3 : vertexAO(world, bx, by, bz, normal, corner);
      const light = AO_LEVELS[ao] * face.shade;
      geo.color.push(light, light, light);
    }

    const base = geo.vertexCount;
    geo.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    geo.vertexCount += 4;
  }

  /** Two crossed, alpha-tested quads standing in the middle of a voxel. */
  function pushTorch(geo, bx, by, bz, atlas) {
    const { u0, v0, span } = atlas.uv(TH.Blocks.TILE.TORCH);
    const x = bx + 0.5;
    const z = bz + 0.5;
    const w = 0.16;
    const bottom = by + 0.02;
    const top = by + 0.98;
    const warm = [1, 0.97, 0.9];

    const quad = (ax, az, nx, nz) => {
      const base = geo.vertexCount;
      const corners = [
        [x - ax, bottom, z - az, u0, v0 + span],
        [x + ax, bottom, z + az, u0 + span, v0 + span],
        [x + ax, top, z + az, u0 + span, v0],
        [x - ax, top, z - az, u0, v0],
      ];
      for (const [px, py, pz, pu, pv] of corners) {
        geo.pos.push(px, py, pz);
        geo.normal.push(nx, 0, nz);
        geo.uv.push(pu, pv);
        geo.color.push(warm[0], warm[1], warm[2]);
      }
      geo.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      geo.vertexCount += 4;
    };

    quad(w, 0, 0, 1);
    quad(0, w, 1, 0);
  }

  function finalize(geo) {
    if (geo.vertexCount === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(geo.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(geo.normal, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(geo.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(geo.color, 3));
    g.setIndex(geo.index);
    g.computeBoundingSphere();
    return g;
  }

  /**
   * Build geometry for a chunk, split into opaque and water surfaces.
   * Face culling and AO read from the world so chunk borders look seamless.
   */
  function buildGeometry(chunk, world, atlas) {
    const opaque = { pos: [], normal: [], uv: [], color: [], index: [], vertexCount: 0 };
    const water = { pos: [], normal: [], uv: [], color: [], index: [], vertexCount: 0 };
    const torches = { pos: [], normal: [], uv: [], color: [], index: [], vertexCount: 0 };
    const ox = chunk.originX();
    const oz = chunk.originZ();

    for (let y = 0; y < HEIGHT; y++) {
      for (let z = 0; z < SIZE; z++) {
        for (let x = 0; x < SIZE; x++) {
          const id = chunk.blocks[Chunk.index(x, y, z)];
          if (id === TH.Blocks.AIR) continue;

          const bx = ox + x;
          const bz = oz + z;
          // Torches are thin sprites, never cube faces.
          if (TH.Blocks.isTorch(id)) {
            pushTorch(torches, bx, y, bz, atlas);
            continue;
          }
          const isWater = id === 7;
          const above = world.getBlock(bx, y + 1, bz);
          const waterSurface = isWater && above !== 7;

          for (let f = 0; f < 6; f++) {
            const face = FACES[f];
            const nx = bx + face.normal[0];
            const ny = y + face.normal[1];
            const nz = bz + face.normal[2];
            const neighbor = world.getBlock(nx, ny, nz);

            // Opaque neighbours hide the face entirely; matching fluids do too.
            if (TH.Blocks.isOpaque(neighbor)) continue;
            if (neighbor === id) continue;
            // Water only draws against open air, so shoreline faces stay visible.
            if (isWater && neighbor !== 0) continue;

            pushFace(
              isWater ? water : opaque,
              world,
              bx,
              y,
              bz,
              face,
              TH.Blocks.tileFor(id, f),
              atlas,
              waterSurface
            );
          }
        }
      }
    }

    return {
      opaque: finalize(opaque),
      water: finalize(water),
      torches: finalize(torches),
    };
  }

  TH.Chunk = Chunk;
  TH.Chunks = { SIZE, HEIGHT, AREA, buildGeometry, FACES };
})(window);

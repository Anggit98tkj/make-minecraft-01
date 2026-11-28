/* Torchhold — chunked voxel world.
 * Chunks stream in around the player from deterministic noise, build their
 * meshes, and unload when far away. Nothing is fetched: the whole world is
 * generated locally from the seed.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});
  const SIZE = TH.Chunks.SIZE;
  const HEIGHT = TH.Chunks.HEIGHT;
  const WATER_LEVEL = 14;
  const ROCK_LINE = 33; // grass gives way to bare stone at this height
  const LIGHT_RADIUS = 7; // a torch keeps this many blocks safe
  const LIGHT_RADIUS_SQ = LIGHT_RADIUS * LIGHT_RADIUS;

  const now = () => (global.performance ? performance.now() : Date.now());

  class World {
    constructor(scene, atlas, seed) {
      this.scene = scene;
      this.atlas = atlas;
      this.seed = seed | 0;
      this.chunks = new Map();
      this.group = new THREE.Group();
      this.group.name = "chunks";
      scene.add(this.group);

      this.renderDistance = 4; // in chunks
      this.unloadDistance = 6;
      this.generationBudget = 2;
      this.remeshBudget = 3;
      // Milliseconds per frame allowed for streaming, so a chunk build never
      // swallows a whole frame.
      this.frameBudgetMs = 6;
      this.dirty = new Set();
      this.lastPlayerChunk = null;

      // Player-built structures. `placed` is the live set of blocks the night
      // can attack; `edits` keeps every change per chunk so unloading and
      // reloading a chunk does not erase what was built.
      this.placed = new Map();
      this.edits = new Map();
      this.torches = [];
      this.torchKeys = new Set();
      this.torchVersion = 0;
      this.heartstone = null;
      this.placedVersion = 0;
      // One-entry cache: meshing hammers getBlock with neighbour lookups.
      this._cacheKey = "";
      this._cacheChunk = null;

      this.materials = {
        opaque: new THREE.MeshBasicMaterial({
          map: atlas.texture,
          vertexColors: true,
          fog: true,
        }),
        water: new THREE.MeshBasicMaterial({
          map: atlas.texture,
          vertexColors: true,
          transparent: true,
          opacity: 0.76,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: true,
        }),
        // Torches use the atlas too, but their tile has cut-out pixels. The
        // material is never tinted by the day cycle, so a torch stays bright
        // at midnight.
        torch: new THREE.MeshBasicMaterial({
          map: atlas.texture,
          vertexColors: true,
          transparent: true,
          alphaTest: 0.35,
          side: THREE.DoubleSide,
          fog: true,
        }),
      };
    }

    key(cx, cz) {
      return cx + "," + cz;
    }

    /** Deterministic terrain surface height for a world column. */
    heightAt(wx, wz) {
      const N = TH.Noise;
      const rolling = N.fbm2(wx * 0.012, wz * 0.012, this.seed, 4, 2.0, 0.5);
      const detail = N.fbm2(wx * 0.055, wz * 0.055, this.seed + 977, 2, 2.0, 0.5);
      // Ridged noise only lifts already-high ground, so plains stay gentle and
      // the highlands grow the occasional mountain.
      const ridge = 1 - Math.abs(N.fbm2(wx * 0.009, wz * 0.009, this.seed + 5501, 3, 2.0, 0.5) * 2 - 1);
      const upland = N.clamp((rolling - 0.54) / 0.22, 0, 1);
      const mountain = ridge * ridge * ridge * upland;
      const h = 5 + rolling * 24 + detail * 3.5 + mountain * 22;
      return N.clamp(Math.floor(h), 3, HEIGHT - 12);
    }

    treeAt(wx, wz, groundHeight) {
      // Woods grow on grass above the shore and below the bare rock line.
      if (groundHeight <= WATER_LEVEL + 1 || groundHeight >= ROCK_LINE) return null;
      const N = TH.Noise;
      const roll = N.rand2(wx, wz, this.seed ^ 0x5bd1e995);
      if (roll > 0.022) return null;
      // Keep a little spacing between trunks.
      if (N.rand2(wx + 1, wz, this.seed ^ 0x2545f491) < 0.5) return null;
      const trunk = 3 + Math.floor(N.rand2(wx, wz, this.seed ^ 0x27d4eb2d) * 4);
      return { trunk, top: groundHeight + trunk };
    }

    /** Deterministic ore for a buried stone voxel (0 = plain stone). */
    oreAt(wx, wy, wz) {
      const N = TH.Noise;
      // Veins are seeded per 2x2x2 cell so finds come out in small clusters.
      const cx = wx >> 1;
      const cy = wy >> 1;
      const cz = wz >> 1;
      if (wy <= 10 && N.hash3(cx, cy, cz, this.seed ^ 0x1b3f57) / 4294967296 < 0.03) return 12;
      if (wy <= 22 && N.hash3(cx, cy, cz, this.seed ^ 0x51a7c3) / 4294967296 < 0.05) return 11;
      if (N.hash3(cx, cy, cz, this.seed ^ 0x7c21d9) / 4294967296 < 0.07) return 10;
      return 0;
    }

    generateChunk(cx, cz) {
      const chunk = new TH.Chunk(cx, cz);
      const ox = cx * SIZE;
      const oz = cz * SIZE;
      const N = TH.Noise;

      for (let z = 0; z < SIZE; z++) {
        for (let x = 0; x < SIZE; x++) {
          const wx = ox + x;
          const wz = oz + z;
          const h = this.heightAt(wx, wz);
          const beach = h <= WATER_LEVEL + 1;

          const rocky = h >= ROCK_LINE;
          for (let y = 0; y <= h; y++) {
            let id;
            if (y === 0) id = 3; // stone floor
            else if (y === h) id = beach ? 4 : rocky ? 3 : 1; // sand shore, rock or grass cap
            else if (y >= h - 2) id = beach ? 4 : rocky ? 3 : 2; // sand / dirt / bare rock layer
            else id = 3; // stone

            // Ores replace stone that stays buried.
            if (id === 3 && y >= 2 && y <= h - 3) {
              const ore = this.oreAt(wx, y, wz);
              if (ore) id = ore;
            }
            chunk.set(x, y, z, id);
          }

          for (let y = h + 1; y <= WATER_LEVEL; y++) {
            chunk.set(x, y, z, 7);
          }
        }
      }

      // Trees: scan a margin so canopies cross chunk borders seamlessly.
      for (let z = -2; z < SIZE + 2; z++) {
        for (let x = -2; x < SIZE + 2; x++) {
          const wx = ox + x;
          const wz = oz + z;
          const h = this.heightAt(wx, wz);
          const tree = this.treeAt(wx, wz, h);
          if (!tree) continue;

          const place = (lx, y, lz, id, overwrite) => {
            if (lx < 0 || lx >= SIZE || lz < 0 || lz >= SIZE || y < 0 || y >= HEIGHT) return;
            const current = chunk.get(lx, y, lz);
            if (!overwrite && current !== 0) return;
            chunk.set(lx, y, lz, id);
          };

          for (let t = 1; t <= tree.trunk; t++) {
            place(x, h + t, z, 5, true);
          }
          // Leaf blob around the crown.
          for (let dy = -2; dy <= 1; dy++) {
            const radius = dy >= 1 ? 1 : dy === 0 ? 2 : 2;
            for (let dz = -radius; dz <= radius; dz++) {
              for (let dx = -radius; dx <= radius; dx++) {
                if (Math.abs(dx) === radius && Math.abs(dz) === radius && N.rand2(wx + dx, wz + dz, this.seed + dy) < 0.55) {
                  continue;
                }
                if (dx === 0 && dz === 0 && dy < 1) continue; // leave room for trunk
                place(x + dx, tree.top + dy, z + dz, 6, false);
              }
            }
          }
          place(x, tree.top + 1, z, 6, false);
        }
      }

      // Replay anything the player built or broke in this chunk before it
      // is meshed, so structures survive streaming out and back in.
      const saved = this.edits.get(this.key(cx, cz));
      if (saved) {
        for (const e of saved) chunk.set(e.x, e.y, e.z, e.id);
      }

      this.chunks.set(this.key(cx, cz), chunk);
      this.invalidateCache();
      this.buildChunkMesh(chunk);
      this.markNeighborsDirty(cx, cz);
      return chunk;
    }

    buildChunkMesh(chunk) {
      const geoms = TH.Chunks.buildGeometry(chunk, this, this.atlas);

      if (chunk.opaqueMesh) {
        chunk.opaqueMesh.geometry.dispose();
        this.group.remove(chunk.opaqueMesh);
        chunk.opaqueMesh = null;
      }
      if (chunk.waterMesh) {
        chunk.waterMesh.geometry.dispose();
        this.group.remove(chunk.waterMesh);
        chunk.waterMesh = null;
      }
      if (chunk.torchMesh) {
        chunk.torchMesh.geometry.dispose();
        this.group.remove(chunk.torchMesh);
        chunk.torchMesh = null;
      }

      if (geoms.opaque) {
        const mesh = new THREE.Mesh(geoms.opaque, this.materials.opaque);
        mesh.name = "chunk:" + chunk.cx + "," + chunk.cz;
        mesh.frustumCulled = true;
        chunk.opaqueMesh = mesh;
        this.group.add(mesh);
      }
      if (geoms.water) {
        const mesh = new THREE.Mesh(geoms.water, this.materials.water);
        mesh.name = "water:" + chunk.cx + "," + chunk.cz;
        chunk.waterMesh = mesh;
        this.group.add(mesh);
      }
      if (geoms.torches) {
        const mesh = new THREE.Mesh(geoms.torches, this.materials.torch);
        mesh.name = "torches:" + chunk.cx + "," + chunk.cz;
        chunk.torchMesh = mesh;
        this.group.add(mesh);
      }
      chunk.dirty = false;
      this.dirty.delete(chunk);
    }

    markNeighborsDirty(cx, cz) {
      const keys = [this.key(cx + 1, cz), this.key(cx - 1, cz), this.key(cx, cz + 1), this.key(cx, cz - 1)];
      for (const k of keys) {
        const c = this.chunks.get(k);
        if (c) this.dirty.add(c);
      }
    }

    getChunk(cx, cz) {
      return this.chunks.get(this.key(cx, cz)) || null;
    }

    /** True when the chunk holding this world column is currently loaded. */
    hasChunkAt(wx, wz) {
      return !!this.getChunk(Math.floor(wx / SIZE), Math.floor(wz / SIZE));
    }

    /** Drop the getBlock lookup cache (chunks added or removed). */
    invalidateCache() {
      this._cacheKey = "";
      this._cacheChunk = null;
    }

    getBlock(wx, wy, wz) {
      if (wy < 0) return 3; // solid bedrock below the world
      if (wy >= HEIGHT) return 0;
      const cx = Math.floor(wx / SIZE);
      const cz = Math.floor(wz / SIZE);
      const k = cx + "," + cz;
      let chunk = this._cacheChunk;
      if (this._cacheKey !== k) {
        chunk = this.chunks.get(k) || null;
        this._cacheKey = k;
        this._cacheChunk = chunk;
      }
      if (!chunk) return 0;
      return chunk.get(wx - cx * SIZE, wy, wz - cz * SIZE);
    }

    /** Set a block, mark the affected chunk(s) dirty and remesh them now. */
    setBlock(wx, wy, wz, id) {
      if (wy < 1 || wy >= HEIGHT) return false;
      const cx = Math.floor(wx / SIZE);
      const cz = Math.floor(wz / SIZE);
      const chunk = this.getChunk(cx, cz);
      if (!chunk) return false;
      const lx = wx - cx * SIZE;
      const lz = wz - cz * SIZE;
      if (chunk.get(lx, wy, lz) === id) return false;
      chunk.set(lx, wy, lz, id);

      // Remember the edit so the chunk regenerates with it later.
      const k = this.key(cx, cz);
      let list = this.edits.get(k);
      if (!list) {
        list = [];
        this.edits.set(k, list);
      }
      list.push({ x: lx, y: wy, z: lz, id });

      if (id === TH.Blocks.AIR) this.unregisterPlacement(wx, wy, wz);

      // The touched chunk plus any neighbour sharing the modified border.
      const touched = [chunk];
      if (lx === 0) touched.push(this.getChunk(cx - 1, cz));
      if (lx === SIZE - 1) touched.push(this.getChunk(cx + 1, cz));
      if (lz === 0) touched.push(this.getChunk(cx, cz - 1));
      if (lz === SIZE - 1) touched.push(this.getChunk(cx, cz + 1));

      for (const c of touched) {
        if (c) this.buildChunkMesh(c);
      }
      return true;
    }

    /* ---------------- player placement and torch light ---------------- */

    placementKey(x, y, z) {
      return x + "," + y + "," + z;
    }

    /** Place a block and remember it as the player's own. */
    placeBlock(wx, wy, wz, id) {
      if (!this.setBlock(wx, wy, wz, id)) return false;
      this.registerPlacement(wx, wy, wz, id);
      return true;
    }

    registerPlacement(wx, wy, wz, id) {
      if (id === TH.Blocks.AIR) return;
      const entry = { x: wx, y: wy, z: wz, id, decay: 0, stage: 0 };
      this.placed.set(this.placementKey(wx, wy, wz), entry);
      if (TH.Blocks.isTorch(id)) {
        const k = this.placementKey(wx, wy, wz);
        if (!this.torchKeys.has(k)) {
          this.torchKeys.add(k);
          this.torches.push(entry);
          this.torchVersion++;
        }
      }
      if (TH.Blocks.isHeartstone(id)) {
        this.heartstone = entry;
      }
      this.placedVersion++;
    }

    unregisterPlacement(wx, wy, wz) {
      const k = this.placementKey(wx, wy, wz);
      const entry = this.placed.get(k);
      if (!entry) return;
      this.placed.delete(k);
      if (this.torchKeys.has(k)) {
        this.torchKeys.delete(k);
        this.torches = this.torches.filter((t) => t !== entry);
        this.torchVersion++;
      }
      if (this.heartstone === entry) this.heartstone = null;
      this.placedVersion++;
    }

    /** True when a block at these integer coordinates sits in some torch light. */
    isLit(wx, wy, wz) {
      for (let i = 0; i < this.torches.length; i++) {
        const t = this.torches[i];
        const dx = t.x - wx;
        const dy = t.y - wy;
        const dz = t.z - wz;
        if (dx * dx + dy * dy + dz * dz <= LIGHT_RADIUS_SQ) return true;
      }
      return false;
    }

    /** Drop a single Heartstone on the surface near spawn. */
    spawnHeartstone(spawn) {
      if (this.heartstone) return this.heartstone;
      const px = Math.floor(spawn.x);
      const pz = Math.floor(spawn.z);
      // A ring search outward so a spawn on a tiny island or in a wood still
      // finds a patch of bare, dry ground for home.
      for (let r = 3; r <= 14; r++) {
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
            const wx = px + dx;
            const wz = pz + dz;
            const h = this.heightAt(wx, wz);
            if (h <= WATER_LEVEL + 1) continue;
            const ground = this.getBlock(wx, h, wz);
            // grass, dirt, stone or sand only: never on top of a tree.
            if (ground !== 1 && ground !== 2 && ground !== 3 && ground !== 4) continue;
            if (this.getBlock(wx, h + 1, wz) !== TH.Blocks.AIR) continue;
            if (this.getBlock(wx, h + 2, wz) !== TH.Blocks.AIR) continue;
            if (this.placeBlock(wx, h + 1, wz, TH.Blocks.HEARTSTONE)) return this.heartstone;
          }
        }
      }
      return null;
    }

    isSolidAt(wx, wy, wz) {
      return TH.Blocks.isSolid(this.getBlock(wx, wy, wz));
    }

    /** True when the world position is inside a water voxel. */
    isWaterAt(x, y, z) {
      return this.getBlock(Math.floor(x), Math.floor(y), Math.floor(z)) === 7;
    }

    /** Find a safe standing spot near a column, above water. */
    findSpawn(wx, wz) {
      for (let r = 0; r < 40; r++) {
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (r > 0 && Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
            const x = Math.floor(wx) + dx;
            const z = Math.floor(wz) + dz;
            const h = this.heightAt(x, z);
            if (h > WATER_LEVEL + 1) {
              return new THREE.Vector3(x + 0.5, h + 1.2, z + 0.5);
            }
          }
        }
      }
      return new THREE.Vector3(0.5, WATER_LEVEL + 4, 0.5);
    }

    /** Load/generate the chunks around a position, then rebuild dirty meshes. */
    update(playerPos) {
      const pcx = Math.floor(playerPos.x / SIZE);
      const pcz = Math.floor(playerPos.z / SIZE);

      const wanted = this.wantedChunks(pcx, pcz);
      const startTime = now();
      let budget = this.generationBudget;

      for (const [cx, cz] of wanted) {
        if (budget <= 0) break;
        if (this.chunks.has(this.key(cx, cz))) continue;
        this.generateChunk(cx, cz);
        budget--;
        if (now() - startTime > this.frameBudgetMs) break;
      }

      let remeshes = this.remeshBudget;
      for (const chunk of Array.from(this.dirty)) {
        if (!chunk) {
          this.dirty.delete(chunk);
          continue;
        }
        if (remeshes <= 0 || now() - startTime > this.frameBudgetMs * 2) break;
        if (!this.chunks.has(this.key(chunk.cx, chunk.cz))) {
          this.dirty.delete(chunk);
          continue;
        }
        this.buildChunkMesh(chunk);
        remeshes--;
      }

      // Unload distant chunks.
      for (const [k, chunk] of this.chunks) {
        const d = Math.max(Math.abs(chunk.cx - pcx), Math.abs(chunk.cz - pcz));
        if (d <= this.unloadDistance) continue;
        if (chunk.opaqueMesh) {
          chunk.opaqueMesh.geometry.dispose();
          this.group.remove(chunk.opaqueMesh);
        }
        if (chunk.waterMesh) {
          chunk.waterMesh.geometry.dispose();
          this.group.remove(chunk.waterMesh);
        }
        if (chunk.torchMesh) {
          chunk.torchMesh.geometry.dispose();
          this.group.remove(chunk.torchMesh);
        }
        this.dirty.delete(chunk);
        this.chunks.delete(k);
        this.invalidateCache();
      }

      this.lastPlayerChunk = [pcx, pcz];
    }

    /** Chunk coordinates inside the render circle, nearest first. */
    wantedChunks(pcx, pcz) {
      const out = [];
      const r2 = this.renderDistance * this.renderDistance + 1;
      for (let dz = -this.renderDistance; dz <= this.renderDistance; dz++) {
        for (let dx = -this.renderDistance; dx <= this.renderDistance; dx++) {
          if (dx * dx + dz * dz > r2) continue;
          out.push([pcx + dx, pcz + dz, dx * dx + dz * dz]);
        }
      }
      out.sort((a, b) => a[2] - b[2]);
      return out;
    }

    /** Generate a full render circle synchronously (used while the title shows). */
    prewarm(playerPos) {
      const pcx = Math.floor(playerPos.x / SIZE);
      const pcz = Math.floor(playerPos.z / SIZE);
      for (const [cx, cz] of this.wantedChunks(pcx, pcz)) {
        if (!this.chunks.has(this.key(cx, cz))) this.generateChunk(cx, cz);
      }
      for (const chunk of Array.from(this.dirty)) {
        if (chunk) this.buildChunkMesh(chunk);
      }
      this.dirty.clear();
      this.update(playerPos);
    }

    /** Voxel DDA raycast. Returns { x, y, z, normal, id } or null. */
    raycast(origin, direction, maxDistance) {
      const len = Math.hypot(direction.x, direction.y, direction.z) || 1;
      const dx = direction.x / len;
      const dy = direction.y / len;
      const dz = direction.z / len;

      let x = Math.floor(origin.x);
      let y = Math.floor(origin.y);
      let z = Math.floor(origin.z);

      const stepX = Math.sign(dx);
      const stepY = Math.sign(dy);
      const stepZ = Math.sign(dz);

      const tDeltaX = stepX === 0 ? Infinity : Math.abs(1 / dx);
      const tDeltaY = stepY === 0 ? Infinity : Math.abs(1 / dy);
      const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(1 / dz);

      let tMaxX = stepX === 0 ? Infinity : (stepX > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX;
      let tMaxY = stepY === 0 ? Infinity : (stepY > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY;
      let tMaxZ = stepZ === 0 ? Infinity : (stepZ > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ;

      let normal = [0, 0, 0];
      let distance = 0;

      for (let i = 0; i < 128 && distance <= maxDistance; i++) {
        const id = this.getBlock(x, y, z);
        // Skip the starting voxel: an eye buried in leaves should target the
        // first block in front of it, not the one the camera sits inside.
        if (i > 0 && TH.Blocks.isTargetable(id)) {
          return { x, y, z, normal, id, distance };
        }
        if (tMaxX < tMaxY && tMaxX < tMaxZ) {
          x += stepX;
          distance = tMaxX;
          tMaxX += tDeltaX;
          normal = [-stepX, 0, 0];
        } else if (tMaxY < tMaxZ) {
          y += stepY;
          distance = tMaxY;
          tMaxY += tDeltaY;
          normal = [0, -stepY, 0];
        } else {
          z += stepZ;
          distance = tMaxZ;
          tMaxZ += tDeltaZ;
          normal = [0, 0, -stepZ];
        }
      }
      return null;
    }
  }

  TH.World = World;
  TH.WORLD = { SIZE, HEIGHT, WATER_LEVEL };
})(window);

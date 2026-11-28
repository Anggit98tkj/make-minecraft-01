/* Torchhold — torch light and the night's decay.
 * Torch light is drawn as a warm additive disc on the ground plus a soft halo
 * on the torch itself; torches darken nothing else, because the chunk material
 * is unlit, so the pool of light is the clearest possible signal.
 *
 * Decay is pure bookkeeping: at night every player-placed block outside every
 * torch's radius gains damage, shows cracks in stages, then melts. Natural
 * terrain is never touched because it was never registered.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  // The light pool is a little wider than a thrown torch's reach, so one torch
  // comfortably shelters the Heartstone and a small hut while leaving the
  // edge of the yard visibly exposed.
  const LIGHT_RADIUS = 8; // must match World.LIGHT_RADIUS
  const DISC_SIZE = LIGHT_RADIUS * 2 + 1;
  // One night runs about 95 seconds: a plank wall takes a third of that to
  // melt, the Heartstone needs almost half, so there is time to react to the
  // warning but not to ignore it.
  const BLOCK_MELT_SECONDS = 20;
  const HEARTSTONE_MELT_SECONDS = 40;
  const CRACK_STAGES = 3;

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /** Soft radial falloff texture used by every light in the game. */
  function radialTexture(stops, size) {
    const canvas = document.createElement("canvas");
    canvas.width = size || 64;
    canvas.height = size || 64;
    const ctx = canvas.getContext("2d");
    const half = canvas.width / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    for (const [at, colour] of stops) gradient.addColorStop(at, colour);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    return texture;
  }

  const WARM_DISC = [
    [0, "rgba(255,214,150,0.95)"],
    [0.34, "rgba(255,168,84,0.62)"],
    [0.66, "rgba(244,124,40,0.22)"],
    [1, "rgba(244,124,40,0)"],
  ];

  const WARM_HALO = [
    [0, "rgba(255,236,190,1)"],
    [0.22, "rgba(255,186,96,0.75)"],
    [0.55, "rgba(240,116,36,0.22)"],
    [1, "rgba(240,116,36,0)"],
  ];

  /* ---------------- torch light ---------------- */

  class TorchLights {
    constructor(scene, world) {
      this.scene = scene;
      this.world = world;
      this.group = new THREE.Group();
      this.group.name = "torchlight";
      scene.add(this.group);

      this.discTexture = radialTexture(WARM_DISC, 128);
      this.haloTexture = radialTexture(WARM_HALO, 64);
      this.heartTexture = radialTexture(
        [
          [0, "rgba(255,214,232,0.95)"],
          [0.3, "rgba(255,120,166,0.55)"],
          [0.7, "rgba(214,72,124,0.16)"],
          [1, "rgba(214,72,124,0)"],
        ],
        64
      );

      this.discGeometry = new THREE.PlaneGeometry(1, 1);
      this.discMaterial = new THREE.MeshBasicMaterial({
        map: this.discTexture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });
      this.haloMaterial = new THREE.SpriteMaterial({
        map: this.haloTexture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });
      this.heartMaterial = new THREE.SpriteMaterial({
        map: this.heartTexture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });

      this.items = []; // { key, disc, halo }
      this.version = -1;
      this.time = 0;
      this.heartHalo = null;
      this.heartMesh = null;
    }

    /** Rebuild one disc and halo per torch when the torch list changes. */
    sync() {
      if (this.world.torchVersion === this.version) return;
      this.version = this.world.torchVersion;

      const seen = new Set();
      for (const torch of this.world.torches) {
        const key = torch.x + "," + torch.y + "," + torch.z;
        seen.add(key);
        let item = this.items.find((i) => i.key === key);
        if (!item) {
          const disc = new THREE.Mesh(this.discGeometry, this.discMaterial);
          disc.scale.set(DISC_SIZE, DISC_SIZE, 1);
          disc.rotation.x = -Math.PI / 2;
          disc.position.set(torch.x + 0.5, torch.y + 0.04, torch.z + 0.5);
          disc.renderOrder = 2;
          this.group.add(disc);

          const halo = new THREE.Sprite(this.haloMaterial);
          halo.scale.set(2.8, 2.8, 1);
          halo.position.set(torch.x + 0.5, torch.y + 0.62, torch.z + 0.5);
          halo.renderOrder = 4;
          this.group.add(halo);

          item = { key, disc, halo, baseY: torch.y + 0.62, phase: (torch.x * 7 + torch.z * 13) % 6.283 };
          this.items.push(item);
        }
      }

      // A torch was broken or melted: drop its visuals.
      this.items = this.items.filter((item) => {
        if (seen.has(item.key)) return true;
        this.group.remove(item.disc);
        this.group.remove(item.halo);
        return false;
      });
    }

    syncHeartstone() {
      const heart = this.world.heartstone;
      if (!heart) {
        if (this.heartHalo) {
          this.group.remove(this.heartHalo);
          this.heartHalo = null;
        }
        return;
      }
      if (!this.heartHalo) {
        this.heartHalo = new THREE.Sprite(this.heartMaterial);
        // Wider than a torch halo: the Heartstone should be findable in the
        // dark even when its own voxel is tinted almost black.
        this.heartHalo.scale.set(4.8, 4.8, 1);
        this.group.add(this.heartHalo);
      }
      this.heartHalo.position.set(heart.x + 0.5, heart.y + 0.55, heart.z + 0.5);
    }

    /** `light` is the day cycle's 0..1 daylight value. */
    update(dt, light) {
      this.time += dt;
      this.sync();
      this.syncHeartstone();

      // 0 in full day, 1 deep at night.
      const darkness = clamp01((0.92 - light) / 0.6);
      const pulse = 0.92 + Math.sin(this.time * 6.1) * 0.05 + Math.sin(this.time * 2.7) * 0.03;

      this.discMaterial.opacity = (0.16 + 0.84 * darkness) * pulse;
      this.haloMaterial.opacity = (0.18 + 0.72 * darkness) * pulse;
      this.heartMaterial.opacity = 0.46 + 0.34 * darkness + Math.sin(this.time * 2.2) * 0.08;

      // Hover the halo a touch so the flame feels alive (absolute, never drifting).
      for (const item of this.items) {
        item.halo.position.y = item.baseY + Math.sin(this.time * 3.3 + item.phase) * 0.035;
      }
    }
  }

  /* ---------------- cracking ---------------- */

  function crackTexture(stage) {
    const size = 16;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);
    const rng = TH.Noise.mulberry32(0x9e37 + stage * 7919);
    const branches = 2 + stage * 2;

    const pixel = (x, y, colour) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      ctx.fillStyle = colour;
      ctx.fillRect(x, y, 1, 1);
    };

    for (let b = 0; b < branches; b++) {
      let x = 2 + Math.floor(rng() * (size - 4));
      let y = 2 + Math.floor(rng() * (size - 4));
      const steps = 4 + stage * 3;
      for (let s = 0; s < steps; s++) {
        // Warm, glowing fissure with a dark shadow edge: visible at midnight.
        pixel(x, y, "rgba(255,148,58,0.9)");
        pixel(x + 1, y, "rgba(24,12,6,0.85)");
        pixel(x, y + 1, "rgba(20,10,5,0.7)");
        pixel(x + 1, y + 1, "rgba(255,206,120,0.35)");
        if (rng() < 0.5) x += rng() < 0.5 ? 1 : -1;
        else y += rng() < 0.5 ? 1 : -1;
        if (rng() < 0.22) {
          x = Math.max(1, Math.min(size - 2, x));
          y = Math.max(1, Math.min(size - 2, y));
        }
      }
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    return texture;
  }

  class Decay {
    constructor(world, scene, callbacks) {
      this.world = world;
      this.callbacks = callbacks || {};
      this.box = new THREE.BoxGeometry(1.008, 1.008, 1.008);
      this.materials = [];
      for (let stage = 1; stage <= CRACK_STAGES; stage++) {
        this.materials.push(
          new THREE.MeshBasicMaterial({
            map: crackTexture(stage),
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
            fog: true,
          })
        );
      }
      this.group = new THREE.Group();
      this.group.name = "cracks";
      scene.add(this.group);
      this.overlays = new Map(); // key -> { mesh, stage }
      this.syncTimer = 0;
      this.meltQueue = [];
    }

    meltTimeFor(id) {
      return id === TH.Blocks.HEARTSTONE ? HEARTSTONE_MELT_SECONDS : BLOCK_MELT_SECONDS;
    }

    /** Advance damage, melt finished blocks, refresh the crack overlays. */
    update(dt, isNight) {
      const world = this.world;
      const Blocks = TH.Blocks;
      this.meltQueue.length = 0;

      for (const entry of world.placed.values()) {
        if (Blocks.isTorch(entry.id)) continue;
        // Chunks far away are unloaded; keep their damage on hold.
        if (!world.hasChunkAt(entry.x, entry.z)) continue;

        const meltTime = this.meltTimeFor(entry.id);
        const lit = world.isLit(entry.x, entry.y, entry.z);

        if (isNight && !lit) {
          entry.decay += dt;
        } else {
          // A lit block cools down overnight; daylight only slowly repairs
          // cracks, so a wall that went through a night stays scarred.
          entry.decay = Math.max(0, entry.decay - dt * (lit ? 0.8 : 0.18));
        }

        const stage = entry.decay <= 0 ? 0 : Math.min(CRACK_STAGES, Math.floor((entry.decay / meltTime) * 4));
        if (stage > entry.stage) {
          entry.stage = stage;
          if (this.callbacks.onCrack) this.callbacks.onCrack(entry);
        } else if (stage !== entry.stage) {
          entry.stage = stage;
        }

        if (entry.decay >= meltTime) {
          this.meltQueue.push(entry);
        }
      }

      for (const entry of this.meltQueue) {
        world.setBlock(entry.x, entry.y, entry.z, Blocks.AIR);
        if (this.callbacks.onMelt) this.callbacks.onMelt(entry);
        if (Blocks.isHeartstone(entry.id) && this.callbacks.onHeartstoneMelted) {
          this.callbacks.onHeartstoneMelted(entry);
        }
      }
      this.meltQueue.length = 0;

      this.syncTimer += dt;
      if (this.syncTimer >= 0.15) {
        this.syncTimer = 0;
        this.syncOverlays();
      }
    }

    syncOverlays() {
      const seen = new Set();
      let meshIndex = 0;
      for (const entry of this.world.placed.values()) {
        if (entry.stage <= 0 || TH.Blocks.isTorch(entry.id)) continue;
        if (!this.world.hasChunkAt(entry.x, entry.z)) continue;
        if (meshIndex++ > 96) continue; // keep the draw cost bounded

        const key = this.world.placementKey(entry.x, entry.y, entry.z);
        seen.add(key);
        let item = this.overlays.get(key);
        if (!item) {
          const mesh = new THREE.Mesh(this.box, this.materials[entry.stage - 1]);
          mesh.renderOrder = 1;
          this.group.add(mesh);
          item = { mesh, stage: 0 };
          this.overlays.set(key, item);
        }
        if (item.stage !== entry.stage) {
          item.stage = entry.stage;
          item.mesh.material = this.materials[entry.stage - 1];
        }
        item.mesh.position.set(entry.x + 0.5, entry.y + 0.5, entry.z + 0.5);
      }

      for (const [key, item] of this.overlays) {
        if (seen.has(key)) continue;
        this.group.remove(item.mesh);
        this.overlays.delete(key);
      }
    }
  }

  TH.TorchLights = TorchLights;
  TH.Decay = Decay;
  TH.LIGHT_RADIUS = LIGHT_RADIUS;
})(window);

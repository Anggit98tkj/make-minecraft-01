/* Torchhold — bootstrap.
 * Builds the renderer, atlas, world, player and UI, then runs the loop:
 * stream chunks, step physics, resolve block edits and draw.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  const SKY = 0x9ecdf4;
  const FOG_NEAR = 30;
  const FOG_FAR = 88;
  const MAX_DT = 0.05; // never step more than 50 ms of physics at once
  const SEED_KEY = "torchhold.seed";
  // Screenshot scenes: ?shot=start|play|night|end stages a scene and freezes
  // it, then sets window.__shotReady once a frame has actually been drawn.
  const SHOT_SCENES = ["start", "play", "night", "end"];

  function readShot() {
    try {
      const shot = new URLSearchParams(global.location.search).get("shot");
      return shot && SHOT_SCENES.indexOf(shot) !== -1 ? shot : null;
    } catch (err) {
      return null;
    }
  }

  const state = {
    mode: "title", // title | playing | paused | dead
    fps: 0,
    frames: 0,
    statTimer: 0,
  };

  const score = { nights: 0, blocks: 0 };

  function readSeed() {
    let raw = null;
    try {
      const params = new URLSearchParams(global.location.search);
      raw = params.get("seed");
      if (raw === null || raw === "") raw = global.localStorage.getItem(SEED_KEY);
    } catch (err) {
      raw = null;
    }
    if (raw !== null && raw !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return parsed | 0;
    }
    const seed = (Math.random() * 0x7fffffff) | 0;
    try {
      global.localStorage.setItem(SEED_KEY, String(seed));
    } catch (err) {
      /* private mode: the world just won't persist across reloads */
    }
    return seed;
  }

  function fail(message) {
    const box = document.createElement("div");
    box.className = "fatal";
    box.textContent = message;
    document.getElementById("app").appendChild(box);
    const title = document.getElementById("title-screen");
    if (title) title.classList.add("hidden");
  }

  function boot() {
    const canvas = document.getElementById("game-canvas");
    if (!global.THREE) {
      fail("Three.js failed to load. Serve the game over HTTP and reload.");
      return;
    }

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch (err) {
      fail("Torchhold needs WebGL, but the browser refused a 3D context.");
      return;
    }

    renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
    renderer.setSize(global.innerWidth, global.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(SKY);
    scene.fog = new THREE.Fog(SKY, FOG_NEAR, FOG_FAR);

    const camera = new THREE.PerspectiveCamera(
      72,
      global.innerWidth / Math.max(1, global.innerHeight),
      0.08,
      260
    );

    const atlas = TH.Atlas.build();
    const seed = readSeed();
    const world = new TH.World(scene, atlas, seed);

    const ui = new TH.UI({ atlas });
    ui.setSeed(seed);

    const spawn = world.findSpawn(0, 0);
    // Fill the render circle before the loop starts so the title screen has a
    // finished-looking world behind it instead of empty sky.
    world.prewarm(spawn);

    // The run's one and only Heartstone, dropped on the surface near spawn.
    world.spawnHeartstone(spawn);

    const player = new TH.Player(camera, world, spawn);
    player.yaw = 0.6;
    // Spawning inside a trunk or canopy is rare but possible; lift out of it.
    for (let i = 0; i < 40 && player.collidesAt(player.position.x, player.position.y, player.position.z); i++) {
      player.position.y += 1;
    }
    player.syncCamera();

    // Day/night clock. It repaints the sky and tints the chunk materials with
    // the current light level.
    const cycle = new TH.DayCycle(scene, camera, {
      materials: [world.materials.opaque, world.materials.water],
    });
    ui.setClock(cycle.clockState());

    const audio = new TH.AudioFX();
    const torches = new TH.TorchLights(scene, world);

    /* ---------------- score and the night's decay ---------------- */

    function countKeptBlocks() {
      let kept = 0;
      for (const entry of world.placed.values()) {
        if (!TH.Blocks.isHeartstone(entry.id)) kept++;
      }
      return kept;
    }

    function updateScore() {
      score.blocks = countKeptBlocks();
      ui.setScore(score.nights, score.blocks);
    }

    function endGame() {
      if (state.mode === "dead") return;
      state.mode = "dead";
      player.enabled = false;
      player.keys.clear();
      highlight.visible = false;
      updateScore();
      ui.showGameOver(score);
      if (document.exitPointerLock) {
        try {
          document.exitPointerLock();
        } catch (err) {
          /* already unlocked */
        }
      }
    }

    const decay = new TH.Decay(world, scene, {
      onCrack(entry) {
        audio.play("crack");
        if (TH.Blocks.isHeartstone(entry.id)) audio.play("heart");
      },
      onMelt(entry) {
        audio.play("melt");
        updateScore();
      },
      onHeartstoneMelted() {
        endGame();
      },
    });

    updateScore();

    // The Heartstone warning reads straight from its damage, so it appears as
    // soon as the stone is half gone and counts down the remaining seconds.
    function updateHeartWarning() {
      const heart = world.heartstone;
      if (!heart || state.mode !== "playing") {
        ui.setHeartWarning(null);
        return;
      }
      const meltTime = decay.meltTimeFor(TH.Blocks.HEARTSTONE);
      ui.setHeartWarning({
        fraction: heart.decay / meltTime,
        secondsLeft: meltTime - heart.decay,
      });
    }

    // Wireframe box around the block under the crosshair.
    const boxGeometry = new THREE.BoxGeometry(1.002, 1.002, 1.002);
    const highlight = new THREE.LineSegments(
      new THREE.EdgesGeometry(boxGeometry),
      new THREE.LineBasicMaterial({ color: 0x0e1116, transparent: true, opacity: 0.6 })
    );
    boxGeometry.dispose();
    highlight.visible = false;
    scene.add(highlight);

    ui.showTitle();

    /* ---------------- staged screenshot scenes ---------------- */

    // A small camp around the Heartstone: a levelled cobble yard, three
    // torches and a plank wall just outside the light. It gives every staged
    // scene the same readable silhouette (glowing heart, warm pools, cracking
    // wall) and is touched only when ?shot= is present.
    function buildCamp() {
      const heart = world.heartstone;
      if (!heart) return null;
      const cx = heart.x;
      const cz = heart.z;
      const baseY = heart.y - 1;
      const touched = new Set();

      // Edit chunk bytes directly and remesh once, instead of one full
      // remesh per block.
      const rawSet = (wx, wy, wz, id) => {
        if (wy < 1 || wy >= TH.WORLD.HEIGHT) return;
        const chunk = world.getChunk(Math.floor(wx / TH.WORLD.SIZE), Math.floor(wz / TH.WORLD.SIZE));
        if (!chunk) return;
        const lx = wx - chunk.cx * TH.WORLD.SIZE;
        const lz = wz - chunk.cz * TH.WORLD.SIZE;
        chunk.set(lx, wy, lz, id);
        touched.add(chunk);
      };

      // Level a yard, keeping the Heartstone itself.
      for (let z = cz - 7; z <= cz + 7; z++) {
        for (let x = cx - 9; x <= cx + 10; x++) {
          for (let y = baseY + 1; y <= baseY + 6; y++) {
            if (x === heart.x && z === heart.z) continue;
            rawSet(x, y, z, TH.Blocks.AIR);
          }
          // Support the yard where the ground falls away, then lay the floor.
          for (let y = world.heightAt(x, z) + 1; y < baseY; y++) rawSet(x, y, z, 9);
          rawSet(x, baseY, z, 9); // cobble floor
        }
      }
      for (const chunk of touched) world.buildChunkMesh(chunk);
      for (const chunk of touched) world.markNeighborsDirty(chunk.cx, chunk.cz);
      for (const chunk of Array.from(world.dirty)) {
        if (chunk) world.buildChunkMesh(chunk);
      }
      world.invalidateCache();

      // Three torches pool light around the Heartstone.
      for (const [dx, dz] of [[-2, -2], [-2, 2], [1, 1]]) {
        world.placeBlock(cx + dx, baseY + 1, cz + dz, TH.Blocks.TORCH);
      }

      // A plank wall at the edge of the glow, some of it already cracking.
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = 1; dy <= 3; dy++) {
          world.placeBlock(cx + 9, baseY + dy, cz + dz, 8);
        }
      }

      // Damage the exposed wall so the night scene shows every crack stage.
      for (const entry of world.placed.values()) {
        if (entry.x !== cx + 9) continue;
        const melt = decay.meltTimeFor(entry.id);
        entry.decay = melt * (entry.y === baseY + 1 ? 0.86 : entry.y === baseY + 2 ? 0.62 : 0.34);
      }
      decay.update(0.001, true);
      decay.syncOverlays();

      return { cx, cz, baseY };
    }

    /** Stand the camera on the yard and aim it at a point. */
    function frameCamera(fx, fy, fz, tx, ty, tz) {
      player.position.set(fx, fy, fz);
      player.velocity.set(0, 0, 0);
      const eyeY = fy + TH.PLAYER.eyeHeight;
      const dx = tx - fx;
      const dy = ty - eyeY;
      const dz = tz - fz;
      player.yaw = Math.atan2(-dx, -dz);
      player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      player.syncCamera();
    }

    function stageShot(shot) {
      const camp = buildCamp();
      const view = camp || { cx: 0, cz: 0, baseY: 10 };
      const { cx, cz, baseY } = view;
      const feetY = baseY + 1;

      if (shot === "start") {
        cycle.setHours(9.5);
        frameCamera(cx - 8, feetY, cz + 6, cx + 1, feetY + 1.2, cz);
        ui.showTitle();
      } else if (shot === "play") {
        cycle.setHours(10.5);
        frameCamera(cx - 7, feetY, cz + 7, cx + 2, feetY + 1.1, cz);
        state.mode = "playing";
        player.enabled = true;
        // Two nights survived means this is the morning of the third day: keep
        // the staged score and the clock's day counter telling the same story.
        cycle.day = 3;
        score.nights = 2;
        updateScore();
        ui.showPlaying();
      } else if (shot === "night" || shot === "end") {
        cycle.setHours(22.5);
        frameCamera(cx - 7, feetY, cz + 6, cx + 3, feetY + 1.4, cz);
        state.mode = "playing";
        player.enabled = true;
        cycle.day = shot === "end" ? 4 : 3;
        score.nights = shot === "end" ? 3 : 2;
        updateScore();
        ui.showPlaying();
        ui.setClock(cycle.clockState());
        ui.setHeartWarning(null);
        if (shot === "end") endGame();
      }

      // The debug readout would only show a software renderer's frame rate.
      if (ui.statsEl) ui.statsEl.style.display = "none";
      global.__shotScene = shot;
      global.__shotReady = false;
    }

    const shot = readShot();
    if (shot) stageShot(shot);

    /* ---------------- pointer lock and mode switching ---------------- */

    function requestLock() {
      if (!canvas.requestPointerLock) {
        fail("This browser has no pointer lock, so mouse look is unavailable.");
        return;
      }
      try {
        const pending = canvas.requestPointerLock();
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      } catch (err) {
        /* rejected (e.g. too soon after unlock); the user can click again */
      }
    }

    function enterPlaying() {
      state.mode = "playing";
      player.enabled = true;
      ui.showPlaying();
    }

    function enterPaused() {
      if (state.mode === "title" || state.mode === "dead") return;
      state.mode = "paused";
      player.enabled = false;
      player.keys.clear();
      player.jumpQueued = false;
      highlight.visible = false;
      ui.showPause();
    }

    document.addEventListener("pointerlockchange", () => {
      if (document.pointerLockElement === canvas) {
        enterPlaying();
      } else {
        enterPaused();
      }
    });

    document.addEventListener("pointerlockerror", () => {
      if (state.mode === "playing") enterPaused();
    });

    ui.playButton.addEventListener("click", () => {
      audio.unlock();
      requestLock();
    });
    ui.resumeButton.addEventListener("click", () => {
      audio.unlock();
      requestLock();
    });
    if (ui.restartButton) {
      ui.restartButton.addEventListener("click", () => {
        global.location.reload();
      });
    }
    canvas.addEventListener("click", () => {
      if (state.mode === "paused") requestLock();
    });

    /* ---------------- input ---------------- */

    document.addEventListener("keydown", (event) => {
      if (state.mode !== "playing") return;
      if (event.code === "Space") event.preventDefault();
      if (event.repeat) return;

      if (event.code.indexOf("Digit") === 0) {
        const n = Number(event.code.slice(5));
        if (n >= 1 && n <= TH.Blocks.PLACEABLE.length) {
          ui.select(n - 1);
          event.preventDefault();
          return;
        }
      }
      player.onKeyDown(event.code);
    });

    document.addEventListener("keyup", (event) => {
      player.onKeyUp(event.code);
    });

    global.addEventListener("blur", () => {
      player.keys.clear();
    });

    document.addEventListener("mousemove", (event) => {
      if (document.pointerLockElement !== canvas) return;
      player.addMouseLook(event.movementX || 0, event.movementY || 0);
    });

    canvas.addEventListener("contextmenu", (event) => event.preventDefault());

    canvas.addEventListener("mousedown", (event) => {
      if (state.mode !== "playing") return;
      if (event.button === 0) interact(0);
      else if (event.button === 2) interact(2);
    });

    /* ---------------- block editing ---------------- */

    function interact(button) {
      const hit = world.raycast(player.eyePosition(), player.lookDirection(), TH.PLAYER.reach);
      if (!hit) return;

      if (button === 0) {
        if (hit.y <= 1) return; // the bottom stone layer stays put
        // Home can only be lost to the night, never to a stray pick swing.
        if (TH.Blocks.isHeartstone(hit.id)) return;
        world.setBlock(hit.x, hit.y, hit.z, TH.Blocks.AIR);
        updateScore();
      } else {
        const x = hit.x + hit.normal[0];
        const y = hit.y + hit.normal[1];
        const z = hit.z + hit.normal[2];
        if (y < 1 || y >= TH.WORLD.HEIGHT) return;
        const existing = world.getBlock(x, y, z);
        if (existing !== TH.Blocks.AIR && existing !== TH.Blocks.DEFS[7].id) return;
        if (player.overlapsBlock(x, y, z)) return;
        const id = ui.selectedBlock;
        if (!world.placeBlock(x, y, z, id)) return;
        if (id === TH.Blocks.TORCH) audio.play("torch");
        updateScore();
      }
    }

    let highlightNight = null;

    function updateHighlight(hit) {
      // Flip the outline between near-black and near-white with the light level
      // so it stays readable at noon and at midnight.
      const night = cycle.light < 0.45;
      if (night !== highlightNight) {
        highlightNight = night;
        highlight.material.color.setHex(night ? 0xf2f6ff : 0x0e1116);
      }
      if (!hit) {
        highlight.visible = false;
        return;
      }
      highlight.visible = true;
      highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    }

    /* ---------------- HUD ---------------- */

    function updateStats(hit) {
      const p = player.position;
      const lines = [
        "fps " + Math.round(state.fps) + "  ·  chunks " + world.chunks.size,
        "xyz " + p.x.toFixed(1) + " " + p.y.toFixed(1) + " " + p.z.toFixed(1),
        "torches " + world.torches.length + "  ·  placed " + countKeptBlocks(),
      ];
      if (hit) {
        lines.push("block " + TH.Blocks.nameOf(hit.id) + " @ " + hit.x + " " + hit.y + " " + hit.z);
      } else {
        lines.push("block —");
      }
      ui.setStats(lines.join("\n"));
    }

    /* ---------------- resize ---------------- */

    global.addEventListener("resize", () => {
      const w = global.innerWidth;
      const h = Math.max(1, global.innerHeight);
      renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });

    /* ---------------- main loop ---------------- */

    let lastTime = global.performance ? performance.now() : 0;
    let hit = null;

    function frame() {
      global.requestAnimationFrame(frame);
      const now = global.performance ? performance.now() : lastTime;
      const elapsed = Math.max(now - lastTime, 0) / 1000;
      const dt = Math.min(elapsed, MAX_DT);
      lastTime = now;

      const wasNight = cycle.isNight;

      if (!shot) {
        if (state.mode !== "paused") cycle.update(dt);

        if (state.mode === "playing") {
          // Score milestones ride on the clock: a night starts, a night ends.
          if (!wasNight && cycle.isNight) audio.play("night");
          if (wasNight && !cycle.isNight) {
            score.nights++;
            updateScore();
          }

          player.update(dt);
          world.update(player.position);
          decay.update(dt, cycle.isNight);
          updateHeartWarning();
          hit = world.raycast(player.eyePosition(), player.lookDirection(), TH.PLAYER.reach);
          updateHighlight(hit);
        }
      } else if (state.mode === "playing") {
        // A staged scene holds still: only the aiming outline is refreshed.
        hit = world.raycast(player.eyePosition(), player.lookDirection(), TH.PLAYER.reach);
        updateHighlight(hit);
        updateHeartWarning();
      }

      torches.update(dt, cycle.light);

      state.frames++;
      // Use real elapsed time so the counter reports true frame rate even
      // when physics steps are clamped.
      state.statTimer += elapsed;
      if (state.statTimer >= 0.25) {
        state.fps = state.frames / state.statTimer;
        state.frames = 0;
        state.statTimer = 0;
        if (state.mode === "playing") {
          updateStats(hit);
          ui.setClock(cycle.clockState());
        }
      }

      renderer.render(scene, camera);

      // Two drawn frames are enough for canvases and CSS to settle; the
      // screenshot harness polls this flag.
      if (shot && ++shotFrames >= 2) global.__shotReady = true;
    }

    let shotFrames = 0;
    global.requestAnimationFrame(frame);

    TH.game = {
      state,
      scene,
      camera,
      renderer,
      world,
      player,
      cycle,
      ui,
      atlas,
      audio,
      torches,
      decay,
      score,
      interact,
      requestLock,
      endGame,
      updateScore,
      updateHeartWarning,
      getHit: () => hit,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);

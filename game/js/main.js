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
        hit = world.raycast(player.eyePosition(), player.lookDirection(), TH.PLAYER.reach);
        updateHighlight(hit);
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
    }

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
      getHit: () => hit,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);

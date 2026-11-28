/* Torchhold — screen furniture.
 * Owns the title screen, pause screen, hotbar and the debug readout, so the
 * game loop only has to say "playing / paused / title" and pass a status line.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  function capitalize(text) {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  class UI {
    constructor(options) {
      const opts = options || {};
      this.atlas = opts.atlas || null;

      this.titleScreen = document.getElementById("title-screen");
      this.pauseScreen = document.getElementById("pause-screen");
      this.gameoverScreen = document.getElementById("gameover-screen");
      this.scoreNightsEl = document.getElementById("score-nights");
      this.scoreBlocksEl = document.getElementById("score-blocks");
      this.finalNightsEl = document.getElementById("final-nights");
      this.finalBlocksEl = document.getElementById("final-blocks");
      this.restartButton = document.getElementById("restart-button");
      this.hud = document.getElementById("hud");
      this.hotbar = document.getElementById("hotbar");
      this.statsEl = document.getElementById("debug-stats");
      this.clockEl = document.getElementById("hud-clock");
      this.clockIconEl = document.getElementById("clock-icon");
      this.clockTimeEl = document.getElementById("clock-time");
      this.clockDayEl = document.getElementById("clock-day");
      this.seedEl = document.getElementById("title-seed");
      this.heartWarningEl = document.getElementById("heart-warning");
      this.heartWarningTimeEl = document.getElementById("heart-warning-time");
      this.heartWarningFillEl = document.getElementById("heart-warning-fill");
      this.dangerVignetteEl = document.getElementById("danger-vignette");
      this.playButton = document.getElementById("play-button");
      this.resumeButton = document.getElementById("resume-button");

      this.slots = [];
      this.selected = 0;
      this.buildHotbar();
      this.updateSelection();
    }

    /** One slot per placeable block, tinted with its atlas tile. */
    buildHotbar() {
      if (!this.hotbar) return;
      this.hotbar.textContent = "";
      this.slots = [];

      TH.Blocks.PLACEABLE.forEach((id, index) => {
        const def = TH.Blocks.get(id);
        if (!def) return;

        const slot = document.createElement("div");
        slot.className = "hotbar-slot";
        slot.dataset.block = String(id);
        slot.setAttribute("aria-label", capitalize(def.name));
        slot.title = capitalize(def.name) + " (" + (index + 1) + ")";

        const swatch = document.createElement("span");
        swatch.className = "hotbar-swatch";
        swatch.style.background = def.swatch;
        this.paintSwatch(swatch, def);
        slot.appendChild(swatch);

        const key = document.createElement("span");
        key.className = "hotbar-key";
        key.textContent = String(index + 1);
        slot.appendChild(key);

        this.hotbar.appendChild(slot);
        this.slots.push(slot);
      });
    }

    /** Show the real block top texture on the swatch when the atlas exists. */
    paintSwatch(el, def) {
      const atlas = this.atlas;
      if (!atlas || !atlas.canvas) return;
      const tile = def.tiles.top;
      const tx = tile % atlas.grid;
      const ty = Math.floor(tile / atlas.grid);
      if (!this._atlasURL) this._atlasURL = atlas.canvas.toDataURL();
      const size = 24 * atlas.grid;
      el.style.backgroundImage = "url(" + this._atlasURL + ")";
      el.style.backgroundSize = size + "px " + size + "px";
      el.style.backgroundPosition = -tx * 24 + "px " + -ty * 24 + "px";
      el.style.imageRendering = "pixelated";
    }

    select(index) {
      const count = this.slots.length;
      if (count === 0) return;
      this.selected = ((index % count) + count) % count;
      this.updateSelection();
    }

    updateSelection() {
      this.slots.forEach((slot, i) => {
        slot.classList.toggle("active", i === this.selected);
      });
    }

    /** Block id currently highlighted in the hotbar. */
    get selectedBlock() {
      return TH.Blocks.PLACEABLE[this.selected];
    }

    setSeed(seed) {
      if (!this.seedEl) return;
      const hex = (seed >>> 0).toString(16).padStart(8, "0");
      this.seedEl.textContent = "world seed 0x" + hex;
    }

    setStats(text) {
      if (this.statsEl) this.statsEl.textContent = text;
    }

    /** Headline score: nights survived and how much is still standing. */
    setScore(nights, blocks) {
      if (this.scoreNightsEl) this.scoreNightsEl.textContent = String(nights);
      if (this.scoreBlocksEl) this.scoreBlocksEl.textContent = String(blocks);
    }

    /**
     * Show the melting warning once the Heartstone is halfway gone.
     * `info` is { fraction, secondsLeft } (fraction 0..1) or null to clear it.
     * The warning is the loudest thing on screen, but it never blocks play.
     */
    setHeartWarning(info) {
      if (!this.heartWarningEl) return;
      const fraction = info ? Math.max(0, Math.min(1, info.fraction)) : 0;
      const show = fraction >= 0.5;
      this.heartWarningEl.classList.toggle("hidden", !show);
      if (this.dangerVignetteEl) {
        this.dangerVignetteEl.style.opacity = show ? String(0.25 + fraction * 0.6) : "0";
      }
      if (!show) {
        if (this.heartWarningFillEl) this.heartWarningFillEl.style.width = "0%";
        return;
      }
      if (this.heartWarningFillEl) this.heartWarningFillEl.style.width = Math.round(fraction * 100) + "%";
      if (this.heartWarningTimeEl) {
        const seconds = info.secondsLeft !== undefined ? Math.ceil(info.secondsLeft) : null;
        this.heartWarningTimeEl.textContent =
          seconds === null || seconds <= 0
            ? "Place a torch beside it now"
            : "Melts in " + seconds + "s — place a torch beside it";
      }
    }

    /** World clock: time of day plus the day counter. */
    setClock(state) {
      if (!state || !this.clockTimeEl) return;
      this.clockTimeEl.textContent = state.time;
      this.clockDayEl.textContent = "Day " + state.day;
      if (this.clockIconEl) this.clockIconEl.textContent = state.isNight ? "☾" : "☀";
      if (this.clockEl) this.clockEl.classList.toggle("night", !!state.isNight);
    }

    showTitle() {
      this.titleScreen.classList.remove("hidden");
      this.pauseScreen.classList.add("hidden");
      this.gameoverScreen.classList.add("hidden");
      this.hud.classList.add("hidden");
      this.hud.setAttribute("aria-hidden", "true");
    }

    showPause() {
      this.titleScreen.classList.add("hidden");
      this.pauseScreen.classList.remove("hidden");
      this.hud.classList.add("hidden");
      this.hud.setAttribute("aria-hidden", "true");
    }

    showPlaying() {
      this.titleScreen.classList.add("hidden");
      this.pauseScreen.classList.add("hidden");
      this.gameoverScreen.classList.add("hidden");
      this.hud.classList.remove("hidden");
      this.hud.setAttribute("aria-hidden", "false");
    }

    /** Final screen after the Heartstone melts. */
    showGameOver(score) {
      const s = score || { nights: 0, blocks: 0 };
      if (this.finalNightsEl) this.finalNightsEl.textContent = String(s.nights);
      if (this.finalBlocksEl) this.finalBlocksEl.textContent = String(s.blocks);
      this.pauseScreen.classList.add("hidden");
      this.titleScreen.classList.add("hidden");
      this.hud.classList.add("hidden");
      this.hud.setAttribute("aria-hidden", "true");
      this.gameoverScreen.classList.remove("hidden");
    }
  }

  TH.UI = UI;
})(window);

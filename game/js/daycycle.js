/* Torchhold — day and night.
 * Owns the clock: one full cycle rotates a sun and moon around the sky,
 * repaints the sky and fog, and drives a global light level that tints every
 * chunk material. A full day takes CYCLE_SECONDS of real time.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  const CYCLE_SECONDS = 200; // one full day and night
  const START_HOURS = 7; // t = 0 is sunrise (06:00)
  const SKY_RADIUS = 200;
  const MIN_LIGHT = 0.3;

  const SKY_NIGHT = 0x090d1a;
  const SKY_DAY = 0x9ecdf4;
  const GLOW_DAWN = 0xf7b07a;
  const GLOW_DUSK = 0xe86a3c;

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  function glowTexture(inner, mid, outer) {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const half = size / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(0.42, mid);
    gradient.addColorStop(0.62, outer);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  function moonTexture() {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const half = size / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, "rgba(244,247,255,1)");
    gradient.addColorStop(0.4, "rgba(222,231,255,1)");
    gradient.addColorStop(0.52, "rgba(176,196,244,0.45)");
    gradient.addColorStop(1, "rgba(140,165,230,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);

    // A few soft craters so the moon reads as a moon, not a lamp.
    ctx.fillStyle = "rgba(168,182,214,0.55)";
    const craters = [
      [27, 27, 3.4],
      [35, 33, 2.6],
      [31, 38, 2.1],
      [24, 35, 1.8],
      [38, 26, 1.6],
    ];
    for (const [x, y, r] of craters) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  class DayCycle {
    constructor(scene, camera, options) {
      const opts = options || {};
      this.scene = scene;
      this.camera = camera;
      this.cycleSeconds = opts.cycleSeconds || CYCLE_SECONDS;
      this.materials = opts.materials || [];
      this.day = 1;
      // t: 0 = sunrise, 0.25 = noon, 0.5 = sunset, 0.75 = midnight.
      this.t = ((START_HOURS - 6) / 24 + 1) % 1;
      this.light = 1;
      this.elevation = 1;
      this.isNight = false;

      this.skyColor = new THREE.Color(SKY_DAY);
      this.nightColor = new THREE.Color(SKY_NIGHT);
      this.dayColor = new THREE.Color(SKY_DAY);
      this.glowColor = new THREE.Color(GLOW_DAWN);
      this.tmpColor = new THREE.Color();

      const sunMaterial = new THREE.MeshBasicMaterial({
        map: glowTexture("rgba(255,251,224,1)", "rgba(255,214,112,0.95)", "rgba(255,158,52,0.45)"),
        transparent: true,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });
      const moonMaterial = new THREE.MeshBasicMaterial({
        map: moonTexture(),
        transparent: true,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });

      this.sun = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), sunMaterial);
      this.sun.name = "sun";
      this.sun.renderOrder = -1;
      this.sun.frustumCulled = false;
      scene.add(this.sun);

      this.moon = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), moonMaterial);
      this.moon.name = "moon";
      this.moon.renderOrder = -1;
      this.moon.frustumCulled = false;
      scene.add(this.moon);

      this.sunDir = new THREE.Vector3(1, 0, 0);
      this.apply();
    }

    /** Advance the clock and repaint the sky. Returns this.clockState(). */
    update(dt) {
      const step = Math.max(dt, 0) / this.cycleSeconds;
      const next = this.t + step;
      if (next >= 1) this.day += Math.floor(next);
      this.t = next % 1;
      this.apply();
      return this.clockState();
    }

    /** Recompute light, sky colours, sun and moon placement. */
    apply() {
      const angle = this.t * Math.PI * 2;
      const elevation = Math.sin(angle);
      this.elevation = elevation;

      // Perceptual light level (0 = midnight, 1 = noon). The material tint is
      // converted to linear below, because three multiplies material colour in
      // linear space; without that, "30% light" still renders near 60% bright.
      const daylight = smoothstep(Math.max(0, Math.min(1, (elevation + 0.14) / 0.4)));
      this.light = MIN_LIGHT + (1 - MIN_LIGHT) * daylight;
      this.isNight = this.light < 0.45;

      // Sky: night -> day, with a strong warm band right at the horizon during
      // sunrise and sunset (stronger before the sun sets than after).
      const sky = this.tmpColor.copy(this.nightColor).lerp(this.dayColor, daylight);
      const horizon = Math.max(0, 1 - Math.abs(elevation) / 0.32);
      const setting = Math.cos(angle) < 0;
      this.glowColor.setHex(setting ? GLOW_DUSK : GLOW_DAWN);
      const glow = horizon * (elevation >= 0 ? 0.85 : 0.42) * (setting ? 1 : 0.8);
      sky.lerp(this.glowColor, glow);

      if (this.scene.background && this.scene.background.isColor) {
        this.scene.background.copy(sky);
      } else {
        this.scene.background = sky.clone();
      }
      if (this.scene.fog) this.scene.fog.color.copy(sky);

      // Night keeps a faint blue cast so the world reads as moonlight.
      const shade = Math.pow(this.light, 2.2);
      const nightAmount = 1 - daylight;
      const blue = Math.min(1, shade * (1 + 0.16 * nightAmount));
      for (const material of this.materials) {
        if (material && material.color) material.color.setRGB(shade, shade, blue);
      }

      // Sun and moon ride opposite points of the sky, always facing the camera.
      const camera = this.camera;
      this.sunDir.set(Math.cos(angle), elevation, 0.32).normalize();
      this.sun.position.set(
        camera.position.x + this.sunDir.x * SKY_RADIUS,
        camera.position.y + this.sunDir.y * SKY_RADIUS,
        camera.position.z + this.sunDir.z * SKY_RADIUS
      );
      this.moon.position.set(
        camera.position.x - this.sunDir.x * SKY_RADIUS,
        camera.position.y - this.sunDir.y * SKY_RADIUS,
        camera.position.z - this.sunDir.z * SKY_RADIUS
      );
      this.sun.lookAt(camera.position);
      this.moon.lookAt(camera.position);

      this.sun.visible = elevation > -0.08;
      this.moon.visible = elevation < 0.08;
      this.sun.material.opacity = Math.max(0, Math.min(1, (elevation + 0.08) / 0.2));
      this.moon.material.opacity = Math.max(0, Math.min(1, (-elevation + 0.08) / 0.2));
    }

    /** Jump to a time of day (24h float). Used by the staged screenshot scenes. */
    setHours(hours) {
      this.t = ((((hours - 6) / 24) % 1) + 1) % 1;
      this.apply();
      return this.clockState();
    }

    /** Hours since midnight, as a float. */
    get hours() {
      return (6 + this.t * 24) % 24;
    }

    /** "HH:MM" clock face. */
    get timeLabel() {
      const minutes = Math.floor(this.hours * 60) % (24 * 60);
      return pad2(Math.floor(minutes / 60)) + ":" + pad2(minutes % 60);
    }

    clockState() {
      return {
        day: this.day,
        time: this.timeLabel,
        hours: this.hours,
        light: this.light,
        isNight: this.isNight,
      };
    }
  }

  TH.DayCycle = DayCycle;
  TH.DAY = { CYCLE_SECONDS, START_HOURS, MIN_LIGHT };
})(window);

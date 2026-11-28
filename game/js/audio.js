/* Torchhold — WebAudio sound effects.
 * Every sound is synthesized at runtime from oscillators and one white-noise
 * buffer, so the game ships no audio files and never touches the network.
 * The context is created on the first click (browser autoplay rules).
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  // Small per-sound throttle so a wall of melting blocks cannot machine-gun
  // the speakers or exhaust oscillator nodes.
  const MIN_GAP = {
    torch: 0.06,
    crack: 0.09,
    melt: 0.07,
    night: 6,
    heart: 1.2,
  };

  class AudioFX {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuffer = null;
      this.last = {};
      this.muted = false;
    }

    /** Create or resume the audio context. Call from a user gesture. */
    unlock() {
      if (this.ctx) {
        if (this.ctx.state === "suspended") {
          const p = this.ctx.resume();
          if (p && typeof p.catch === "function") p.catch(() => {});
        }
        return this.ctx;
      }
      const Ctor = global.AudioContext || global.webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch (err) {
        return null;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.32;
      this.master.connect(this.ctx.destination);

      const rate = this.ctx.sampleRate;
      const buffer = this.ctx.createBuffer(1, Math.floor(rate * 1.2), rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buffer;
      return this.ctx;
    }

    /** One enveloped oscillator sweep. */
    tone(opts) {
      const ctx = this.ctx;
      const t = ctx.currentTime + (opts.delay || 0);
      const osc = ctx.createOscillator();
      osc.type = opts.type || "sine";
      osc.frequency.setValueAtTime(opts.freq, t);
      if (opts.freqEnd && opts.freqEnd !== opts.freq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.freqEnd), t + opts.duration);
      }
      const gain = ctx.createGain();
      const peak = opts.gain || 0.1;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + Math.min(0.03, opts.duration * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, t + opts.duration);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(t);
      osc.stop(t + opts.duration + 0.02);
    }

    /** Filtered noise envelope, optionally sweeping its cutoff. */
    burst(opts) {
      const ctx = this.ctx;
      const t = ctx.currentTime + (opts.delay || 0);
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.playbackRate.value = opts.rate || 1;

      const filter = ctx.createBiquadFilter();
      filter.type = opts.filter || "bandpass";
      filter.frequency.setValueAtTime(opts.freq || 1200, t);
      if (opts.freqEnd) filter.frequency.exponentialRampToValueAtTime(Math.max(40, opts.freqEnd), t + opts.duration);
      filter.Q.value = opts.q === undefined ? 1 : opts.q;

      const gain = ctx.createGain();
      const peak = opts.gain || 0.1;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(peak, t + (opts.attack || 0.008));
      gain.gain.exponentialRampToValueAtTime(0.0001, t + opts.duration);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start(t, Math.random() * 0.8);
      src.stop(t + opts.duration + 0.02);
    }

    play(name, options) {
      if (!this.ctx || this.muted || this.ctx.state !== "running") return null;
      const now = this.ctx.currentTime;
      const gap = MIN_GAP[name] === undefined ? 0.05 : MIN_GAP[name];
      if (this.last[name] !== undefined && now - this.last[name] < gap) return null;
      this.last[name] = now;

      switch (name) {
        case "torch":
          // A soft wooden thud, then the little flare of a fresh flame.
          this.tone({ freq: 190, freqEnd: 74, duration: 0.18, gain: 0.16, type: "sine" });
          this.burst({ duration: 0.26, gain: 0.1, freq: 900, freqEnd: 2600, q: 0.8, filter: "bandpass" });
          this.burst({ duration: 0.5, gain: 0.035, freq: 3200, q: 0.6, delay: 0.06 });
          break;
        case "crack":
          // Dry snap: a short broadband tick under a wooden pop.
          this.burst({ duration: 0.07, gain: 0.12, freq: 2400, freqEnd: 1500, q: 1.4 });
          this.tone({ freq: 420, freqEnd: 210, duration: 0.1, gain: 0.09, type: "triangle" });
          break;
        case "melt":
          // A block giving way: a sinking wet hiss.
          this.burst({ duration: 0.6, gain: 0.09, freq: 1500, freqEnd: 180, q: 0.7, filter: "lowpass" });
          this.tone({ freq: 240, freqEnd: 52, duration: 0.55, gain: 0.12, type: "sine" });
          break;
        case "night":
          // A slow, cold swell as the sun drops behind the hills.
          this.tone({ freq: 110, freqEnd: 96, duration: 2.6, gain: 0.1, type: "sine", delay: 0.02 });
          this.tone({ freq: 164.8, freqEnd: 146, duration: 2.4, gain: 0.06, type: "triangle" });
          this.burst({ duration: 2.2, gain: 0.045, freq: 420, freqEnd: 120, q: 0.9, filter: "lowpass", attack: 0.5 });
          break;
        case "heart":
          // A worried heartbeat under the decay of the Heartstone.
          this.tone({ freq: 92, freqEnd: 48, duration: 0.22, gain: 0.2, type: "sine" });
          this.tone({ freq: 84, freqEnd: 44, duration: 0.24, gain: 0.16, type: "sine", delay: 0.24 });
          break;
        default:
          break;
      }
      return true;
    }
  }

  TH.AudioFX = AudioFX;
})(window);

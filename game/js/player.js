/* Torchhold — first-person player.
 * Handles pointer-lock mouse look, WASD movement, jumping, swimming and
 * swept axis-by-axis collision against the voxel world.
 */
(function (global) {
  "use strict";

  const TH = (global.Torchhold = global.Torchhold || {});

  const PLAYER = {
    radius: 0.3,
    height: 1.8,
    eyeHeight: 1.62,
    walkSpeed: 4.6,
    sprintSpeed: 7.2,
    swimSpeed: 3.1,
    jumpSpeed: 8.2,
    gravity: 26,
    maxFallSpeed: 46,
    mouseSensitivity: 0.0024,
    reach: 5.5,
  };

  class Player {
    constructor(camera, world, spawn) {
      this.camera = camera;
      this.world = world;
      this.position = spawn.clone();
      this.velocity = new THREE.Vector3();
      this.yaw = 0;
      this.pitch = 0;
      this.onGround = false;
      this.inWater = false;
      this.eyeBob = 0;
      this.bobPhase = 0;
      this.keys = new Set();
      this.jumpQueued = false;
      this.enabled = false;
      this.camera.rotation.order = "YXZ";
      this.syncCamera();
    }

    /** Movement vector in local space from the currently held keys. */
    inputVector() {
      const k = this.keys;
      let forward = 0;
      let strafe = 0;
      if (k.has("KeyW") || k.has("ArrowUp")) forward += 1;
      if (k.has("KeyS") || k.has("ArrowDown")) forward -= 1;
      if (k.has("KeyD") || k.has("ArrowRight")) strafe += 1;
      if (k.has("KeyA") || k.has("ArrowLeft")) strafe -= 1;
      const len = Math.hypot(forward, strafe);
      return len > 1 ? { forward: forward / len, strafe: strafe / len } : { forward, strafe };
    }

    onKeyDown(code) {
      this.keys.add(code);
      if (!this.enabled) return;
      if (code === "Space") this.jumpQueued = true;
    }

    onKeyUp(code) {
      this.keys.delete(code);
    }

    addMouseLook(dx, dy) {
      if (!this.enabled) return;
      const s = PLAYER.mouseSensitivity;
      this.yaw -= dx * s;
      this.pitch -= dy * s;
      const limit = Math.PI / 2 - 0.01;
      this.pitch = Math.max(-limit, Math.min(limit, this.pitch));
      // Keep yaw in a sane range for the debug readout.
      if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
      if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
      this.syncCamera();
    }

    syncCamera() {
      this.camera.position.set(
        this.position.x,
        this.position.y + PLAYER.eyeHeight + this.eyeBob,
        this.position.z
      );
      this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
    }

    /** True when the player's AABB overlaps any solid voxel. */
    collidesAt(x, y, z) {
      const r = PLAYER.radius;
      const minX = Math.floor(x - r);
      const maxX = Math.floor(x + r);
      const minY = Math.floor(y);
      const maxY = Math.floor(y + PLAYER.height - 0.001);
      const minZ = Math.floor(z - r);
      const maxZ = Math.floor(z + r);
      for (let vy = minY; vy <= maxY; vy++) {
        for (let vz = minZ; vz <= maxZ; vz++) {
          for (let vx = minX; vx <= maxX; vx++) {
            if (this.world.isSolidAt(vx, vy, vz)) return true;
          }
        }
      }
      return false;
    }

    update(dt) {
      const world = this.world;
      const input = this.inputVector();
      const sprinting = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");

      this.inWater = world.isWaterAt(this.position.x, this.position.y + 0.4, this.position.z);

      // Desired horizontal velocity, aligned to yaw.
      const sin = Math.sin(this.yaw);
      const cos = Math.cos(this.yaw);
      const speed = this.inWater ? PLAYER.swimSpeed : sprinting ? PLAYER.sprintSpeed : PLAYER.walkSpeed;
      const wishX = (-sin * input.forward + cos * input.strafe) * speed;
      const wishZ = (-cos * input.forward - sin * input.strafe) * speed;

      const accel = this.onGround ? 14 : 5;
      const blend = 1 - Math.exp(-accel * dt);
      this.velocity.x += (wishX - this.velocity.x) * blend;
      this.velocity.z += (wishZ - this.velocity.z) * blend;

      if (this.inWater) {
        // Buoyant, slow falling; space paddles upward.
        this.velocity.y -= PLAYER.gravity * 0.28 * dt;
        if (input.forward !== 0 || input.strafe !== 0) this.velocity.y += 0.5 * dt;
        if (this.keys.has("Space")) this.velocity.y = 3.6;
        this.velocity.y = Math.max(this.velocity.y, -4.5);
      } else {
        this.velocity.y -= PLAYER.gravity * dt;
        if (this.velocity.y < -PLAYER.maxFallSpeed) this.velocity.y = -PLAYER.maxFallSpeed;
        if (this.jumpQueued && this.onGround) {
          this.velocity.y = PLAYER.jumpSpeed;
          this.onGround = false;
        }
      }
      this.jumpQueued = false;

      this.moveAxis("x", this.velocity.x * dt);
      this.moveAxis("z", this.velocity.z * dt);

      // Ground state is re-probed every frame, so walking off a ledge falls.
      this.onGround = false;
      this.moveAxis("y", this.velocity.y * dt);
      if (!this.onGround && this.velocity.y <= 0 && this.collidesAt(this.position.x, this.position.y - 0.02, this.position.z)) {
        this.onGround = true;
      }

      // Head bob while walking on the ground.
      const planarSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      if (this.onGround && planarSpeed > 0.6) {
        this.bobPhase += dt * planarSpeed * 1.9;
        this.eyeBob = Math.sin(this.bobPhase) * 0.045;
      } else {
        this.eyeBob *= Math.max(0, 1 - dt * 6);
      }

      // Safety net: fall out of the world and we come back near the surface.
      if (this.position.y < -24) {
        const spawn = this.world.findSpawn(this.position.x, this.position.z);
        this.position.copy(spawn);
        this.velocity.set(0, 0, 0);
      }

      this.syncCamera();
    }

    /**
     * Move along one axis in small slices, stopping flush with the first
     * obstruction. Slicing keeps fast falls from tunnelling through floors.
     */
    moveAxis(axis, amount) {
      if (amount === 0) return;
      const MAX_STEP = 0.2;
      let remaining = amount;

      while (Math.abs(remaining) > 1e-6) {
        const slice = Math.max(-MAX_STEP, Math.min(MAX_STEP, remaining));
        const next = { x: this.position.x, y: this.position.y, z: this.position.z };
        next[axis] += slice;

        if (this.collidesAt(next.x, next.y, next.z)) {
          // Close the gap to the surface so we don't hover a slice away from it.
          let sub = slice;
          for (let i = 0; i < 6; i++) {
            sub *= 0.5;
            const fine = { x: this.position.x, y: this.position.y, z: this.position.z };
            fine[axis] += sub;
            if (!this.collidesAt(fine.x, fine.y, fine.z)) {
              this.position[axis] = fine[axis];
              break;
            }
          }
          if (axis === "y") {
            if (slice < 0) this.onGround = true;
            this.velocity.y = 0;
          } else {
            this.velocity[axis] = 0;
          }
          return;
        }

        this.position[axis] = next[axis];
        remaining -= slice;
      }
    }

    /** True when a voxel would overlap the player's body (used for placing). */
    overlapsBlock(bx, by, bz) {
      const r = PLAYER.radius;
      return (
        this.position.x + r > bx &&
        this.position.x - r < bx + 1 &&
        this.position.y + PLAYER.height > by &&
        this.position.y < by + 1 &&
        this.position.z + r > bz &&
        this.position.z - r < bz + 1
      );
    }

    /** Unit vector the camera is looking along. */
    lookDirection() {
      const cosPitch = Math.cos(this.pitch);
      return new THREE.Vector3(
        -Math.sin(this.yaw) * cosPitch,
        Math.sin(this.pitch),
        -Math.cos(this.yaw) * cosPitch
      );
    }

    /** Slightly above the feet; matches the camera, bob included, so the
     *  crosshair and the raycast agree on where you are aiming. */
    eyePosition() {
      return new THREE.Vector3(
        this.position.x,
        this.position.y + PLAYER.eyeHeight - this.eyeBob,
        this.position.z
      );
    }

    get positionLabel() {
      return (
        this.position.x.toFixed(1) + ", " + this.position.y.toFixed(1) + ", " + this.position.z.toFixed(1)
      );
    }
  }

  TH.Player = Player;
  TH.PLAYER = PLAYER;
})(window);

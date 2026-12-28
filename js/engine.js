(function (global) {
  'use strict';

  /* =========================================================================
     1. CORE CONFIG & MODEL REGISTRY
     - Single remote config (`game-config.json`) + optional external props &
       ambient traffic manifest (`game_assets.json`).
     - Only 2 base 3D models live in JS registry: `character.glb` & `map.glb`.
     ========================================================================= */
  const CONFIG = {
    TOTAL_PARTS: 5,
    GITHUB_OWNER: "adityabihartoppet-ux",
    GITHUB_REPO: "unsolved-mystery-assets",
    GITHUB_BRANCH: "main",
    ASSET_CDN_BASE_URL: "https://cdn.jsdelivr.net/gh/adityabihartoppet-ux/unsolved-mystery-assets@main",
    RAW_FALLBACK_BASE_URL: "https://raw.githubusercontent.com/adityabihartoppet-ux/unsolved-mystery-assets/main",
    CONFIG_FILENAME: "game-config.json",
    ASSETS_FILENAME: "game_assets.json",
    CACHE_BASE_NAME: "tum-base-assets-v7",
    STORAGE_KEY: "tum_detective_save_v7",
    MODEL_REGISTRY: {
      character: { key: "character", file: "base/v1.0.0/character.glb" },
      map:       { key: "map",       file: "base/v1.0.0/map.glb" }
    },
    // Blender mesh naming conventions for auto-discovery inside map.glb
    INTERACTABLE_PREFIXES: {
      "DOOR_":     "door",
      "DRAWER_":   "drawer",
      "SWITCH_":   "switch",
      "PICKUP_":   "pickup",
      "CLUE_":     "inspect",
      "DIARY_":    "diary",
      "CHAIR_":    "sit",
      "SEAT_":     "sit",
      "COL_":      "collider",
      "COLLIDER_": "collider"
    }
  };

  /* =========================================================================
     2. MODULAR ANIMATION REGISTRY (1 BLOCK = 1 ANIMATION)
     - Canonical keys match Blender exports directly:
       `idle`, `move` (WASD), `run` (R), `crouch` (C), `jump` (SPACE), `sit`.
     - Legacy aliases (`walk` -> `move`, `sprint` -> `run`) are normalized
       automatically so existing JSON configs continue working seamlessly.
     ========================================================================= */
  const DEFAULT_ANIMATION_BLOCKS = {
    idle:           { aliases: ["idle", "stand"],          loop: true,  fade: 0.16, speed: 1.0, duration: 0,    lockMovement: false },
    move:           { aliases: ["move", "walk"],           loop: true,  fade: 0.15, speed: 1.0, duration: 0,    lockMovement: false },
    run:            { aliases: ["run", "sprint"],          loop: true,  fade: 0.14, speed: 1.0, duration: 0,    lockMovement: false },
    crouch:         { aliases: ["crouch", "sneak"],        loop: true,  fade: 0.16, speed: 1.0, duration: 0,    lockMovement: false },
    jump:           { aliases: ["jump"],                   loop: false, fade: 0.10, speed: 1.0, duration: 0.55, lockMovement: false },
    sit:            { aliases: ["sit", "chair", "seated"], loop: true,  fade: 0.18, speed: 1.0, duration: 0,    lockMovement: true  },
    pickup:         { aliases: ["pick", "grab"],           loop: false, fade: 0.14, speed: 1.0, duration: 0.65, lockMovement: false },
    interact:       { aliases: ["open", "use", "push"],    loop: false, fade: 0.14, speed: 1.0, duration: 0.55, lockMovement: false },
    read_letter:    { aliases: ["read", "letter"],         loop: false, fade: 0.16, speed: 1.0, duration: 1.20, lockMovement: false },
    phone_talk:     { aliases: ["phone", "call", "talk"],  loop: true,  fade: 0.18, speed: 1.0, duration: 0,    lockMovement: true  },
    mission_failed: { aliases: ["fail", "defeat", "lose"], loop: false, fade: 0.20, speed: 1.0, duration: 2.00, lockMovement: true  },
    mission_passed: { aliases: ["pass", "win", "victory"], loop: false, fade: 0.20, speed: 1.0, duration: 2.20, lockMovement: true  }
  };

  const ANIMATION_KEY_REDIRECTS = {
    walk: "move",
    sprint: "run"
  };

  /* =========================================================================
     3. POINTER LOCK & FULLSCREEN MANAGER
     - Hides the OS cursor and locks mouse/trackpad movement directly to the
       3D camera (`movementX` / `movementY`) when playing or entering fullscreen.
     - Safely releases pointer lock whenever menus, modals, or lobby are open.
     ========================================================================= */
  const PointerLockManager = {
    canvas: null,
    isLocked: false,
    onChangeCallback: null,

    init(canvas, onChangeCallback = null) {
      this.canvas = canvas;
      this.onChangeCallback = onChangeCallback;

      const handleLockChange = () => {
        const lockEl = document.pointerLockElement || document.mozPointerLockElement || document.webkitPointerLockElement;
        this.isLocked = Boolean(this.canvas && lockEl === this.canvas);

        if (this.canvas) {
          this.canvas.classList.toggle('pointer-locked', this.isLocked);
        }
        if (typeof this.onChangeCallback === 'function') {
          this.onChangeCallback(this.isLocked);
        }
      };

      document.addEventListener('pointerlockchange', handleLockChange);
      document.addEventListener('mozpointerlockchange', handleLockChange);
      document.addEventListener('webkitpointerlockchange', handleLockChange);
      document.addEventListener('pointerlockerror', () => {
        this.isLocked = false;
        if (this.canvas) this.canvas.classList.remove('pointer-locked');
      });
    },

    isFullscreen() {
      return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    },

    requestLock() {
      if (!this.canvas || this.isLocked) return;
      try {
        const req = this.canvas.requestPointerLock || this.canvas.mozRequestPointerLock || this.canvas.webkitRequestPointerLock;
        if (!req) return;
        const result = req.call(this.canvas);
        if (result && typeof result.catch === 'function') {
          result.catch(() => {});
        }
      } catch (_) {}
    },

    exitLock() {
      if (!this.isLocked) return;
      try {
        const exit = document.exitPointerLock || document.mozExitPointerLock || document.webkitExitPointerLock;
        if (exit) exit.call(document);
      } catch (_) {}
    },

    async toggleFullscreen(autoLockAfterEnter = false) {
      try {
        const docEl = document.documentElement;
        if (!this.isFullscreen()) {
          if (docEl.requestFullscreen) await docEl.requestFullscreen();
          else if (docEl.webkitRequestFullscreen) await docEl.webkitRequestFullscreen();
          if (autoLockAfterEnter) {
            setTimeout(() => this.requestLock(), 60);
          }
        } else {
          this.exitLock();
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
        }
        return true;
      } catch (_) {
        return false;
      }
    }
  };

  /* =========================================================================
     4. WEBASSEMBLY BRIDGE (WasmBridge)
     - Ships with a compiled inline WASM binary (`clamp`, `dist2d`, `lerp`).
     - Supports loading a custom Rust/C++ `.wasm` module declared in
       `game-config.json` (`wasmModule`) for heavy physics & spatial queries.
     ========================================================================= */
  const WasmBridge = {
    ready: false,
    source: "JS",
    exports: null,
    memory: null,

    // Verified minimal WASM binary exporting:
    //   clamp(val: f32, min: f32, max: f32) -> f32
    //   dist2d(x1: f32, z1: f32, x2: f32, z2: f32) -> f32
    //   lerp(a: f32, b: f32, t: f32) -> f32
    INLINE_KERNEL_BYTES: new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x10, 0x02,
      0x60, 0x03, 0x7d, 0x7d, 0x7d, 0x01, 0x7d,
      0x60, 0x04, 0x7d, 0x7d, 0x7d, 0x7d, 0x01, 0x7d,
      0x03, 0x04, 0x03, 0x00, 0x01, 0x00,
      0x07, 0x19, 0x03,
      0x05, 0x63, 0x6c, 0x61, 0x6d, 0x70, 0x00, 0x00,
      0x06, 0x64, 0x69, 0x73, 0x74, 0x32, 0x64, 0x00, 0x01,
      0x04, 0x6c, 0x65, 0x72, 0x70, 0x00, 0x02,
      0x0a, 0x35, 0x03,
      0x0a, 0x00, 0x20, 0x00, 0x20, 0x01, 0x97, 0x20, 0x02, 0x96, 0x0b,
      0x1a, 0x01, 0x02, 0x7d,
      0x20, 0x00, 0x20, 0x02, 0x93, 0x22, 0x04, 0x20, 0x04, 0x94,
      0x20, 0x01, 0x20, 0x03, 0x93, 0x22, 0x05, 0x20, 0x05, 0x94,
      0x92, 0x91, 0x0b,
      0x0d, 0x00, 0x20, 0x00, 0x20, 0x01, 0x20, 0x00, 0x93, 0x20, 0x02, 0x94, 0x92, 0x0b
    ]),

    async init(externalWasmRelPath = null) {
      const statusEl = document.getElementById('hud-wasm-status');
      this.ready = false;
      this.exports = null;
      this.memory = null;

      try {
        if (typeof WebAssembly !== 'object') throw new Error("WebAssembly unsupported");

        // 1. Try loading custom Rust/C++ .wasm binary from game-config.json
        if (externalWasmRelPath) {
          const url = externalWasmRelPath.startsWith('http')
            ? externalWasmRelPath
            : AssetManager.buildRemoteUrl(externalWasmRelPath, true);
          try {
            const resp = await fetch(url, { cache: 'no-store' });
            if (resp.ok) {
              const buf = await resp.arrayBuffer();
              const inst = await WebAssembly.instantiate(buf, { env: {} });
              this.exports = inst.instance.exports;
              this.memory = this.exports.memory || null;
              this.ready = true;
              this.source = "EXTERNAL";
            }
          } catch (extErr) {
            console.warn("External WASM skipped, using inline kernel:", extErr);
          }
        }

        // 2. Fallback to compiled inline WASM kernel
        if (!this.ready) {
          const inst = await WebAssembly.instantiate(this.INLINE_KERNEL_BYTES, {});
          this.exports = inst.instance.exports;
          this.ready = true;
          this.source = "KERNEL";
        }

        if (statusEl) statusEl.textContent = `WASM: ${this.source}`;
      } catch (err) {
        console.warn("WASM init failed, using JS math:", err);
        this.ready = false;
        this.source = "JS";
        if (statusEl) statusEl.textContent = "WASM: JS";
      }
    },

    clamp(val, min, max) {
      if (this.ready && this.exports && typeof this.exports.clamp === 'function') {
        return this.exports.clamp(val, min, max);
      }
      return Math.max(min, Math.min(max, val));
    },

    dist2d(x1, z1, x2, z2) {
      if (this.ready && this.exports && typeof this.exports.dist2d === 'function') {
        return this.exports.dist2d(x1, z1, x2, z2);
      }
      return Math.hypot(x1 - x2, z1 - z2);
    },

    lerp(a, b, t) {
      if (this.ready && this.exports && typeof this.exports.lerp === 'function') {
        return this.exports.lerp(a, b, t);
      }
      return a + (b - a) * t;
    },

    _groundRaycaster: new THREE.Raycaster(),
    _rayOrigin: new THREE.Vector3(),
    _rayDown: new THREE.Vector3(0, -1, 0),

    /**
     * 3D Height-Aware Player Circle vs AABB Collider Resolver (2-pass smooth
     * corner sliding). Supports both legacy 4-arg (px, pz, radius, boxes) and
     * 3D 6-arg (px, py, pz, radius, playerHeight, boxes) calls.
     * - Automatically lets player walk UNDER DoorHead/Roof/Ceiling colliders
     *   and SEPARATES Ground Floor walls from 2nd Floor walls cleanly.
     */
    resolvePlayerColliders(px, pyOrPz, pzOrRadius, radiusOrBoxes, heightOrUndef, boxesOrUndef) {
      let x, y, z, radius, playerHeight, colliderBoxes;
      if (Array.isArray(radiusOrBoxes)) {
        // Backward-compatible 4-arg call: (px, pz, radius, colliderBoxes)
        x = px;
        y = 0;
        z = pyOrPz;
        radius = pzOrRadius;
        playerHeight = 1.75;
        colliderBoxes = radiusOrBoxes;
      } else {
        // Full 3D 6-arg call: (px, py, pz, radius, playerHeight, colliderBoxes)
        x = px;
        y = Number(pyOrPz) || 0;
        z = pzOrRadius;
        radius = radiusOrBoxes;
        playerHeight = Number(heightOrUndef) || 1.75;
        colliderBoxes = boxesOrUndef || [];
      }

      const rSq = radius * radius;
      const stepClearance = 0.28; // Allows stepping cleanly onto 0.10m-0.20m porch/floor slabs
      const headY = y + playerHeight;

      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < colliderBoxes.length; i++) {
          const box = colliderBoxes[i];
          if (!box || box.disabled) continue;

          // Vertical overlap filter: skip walls/overheads above head or below feet
          if (typeof box.minY === 'number' && typeof box.maxY === 'number') {
            if (y + stepClearance >= box.maxY) continue;
            if (headY <= box.minY + 0.06) continue;
          }

          const closestX = this.clamp(x, box.minX, box.maxX);
          const closestZ = this.clamp(z, box.minZ, box.maxZ);
          const dx = x - closestX;
          const dz = z - closestZ;
          const distSq = dx * dx + dz * dz;

          if (distSq < rSq) {
            if (distSq > 0.000001) {
              const dist = Math.sqrt(distSq);
              const push = radius - dist;
              x += (dx / dist) * push;
              z += (dz / dist) * push;
            } else {
              const overlapL = Math.abs(x - box.minX);
              const overlapR = Math.abs(box.maxX - x);
              const overlapT = Math.abs(z - box.minZ);
              const overlapB = Math.abs(box.maxZ - z);
              const minOverlap = Math.min(overlapL, overlapR, overlapT, overlapB);
              if (minOverlap === overlapL) x = box.minX - radius;
              else if (minOverlap === overlapR) x = box.maxX + radius;
              else if (minOverlap === overlapT) z = box.minZ - radius;
              else z = box.maxZ + radius;
            }
          }
        }
      }
      return { x, z };
    },

    /**
     * Resolves exact walkable ground elevation at (px, pz) across flat city
     * roads (0.0m), house porch steps (0.10m/0.20m), 2nd-floor slabs (3.44m),
     * and sloped staircase ramps (`COL_RAMP_*`).
     */
    resolveGroundHeight(px, currentY, pz, floorBoxes = [], rampEntries = []) {
      let bestY = 0.0;
      const maxStepUp = 0.55;
      const pad = 0.14;

      // 1. Check flat walkable floor slabs within step-up reach
      for (let i = 0; i < floorBoxes.length; i++) {
        const f = floorBoxes[i];
        if (!f || f.disabled) continue;
        if (px >= f.minX - pad && px <= f.maxX + pad && pz >= f.minZ - pad && pz <= f.maxZ + pad) {
          if (f.topY <= currentY + maxStepUp && f.topY > bestY) {
            bestY = f.topY;
          }
        }
      }

      // 2. Raycast downward onto sloped staircase ramps (only when inside ramp AABB)
      if (rampEntries && rampEntries.length > 0) {
        const rayStartY = currentY + 0.85;
        for (let i = 0; i < rampEntries.length; i++) {
          const r = rampEntries[i];
          if (!r || r.disabled || !r.mesh) continue;
          if (px < r.minX - 0.35 || px > r.maxX + 0.35 || pz < r.minZ - 0.35 || pz > r.maxZ + 0.35) continue;

          this._rayOrigin.set(px, rayStartY, pz);
          this._groundRaycaster.set(this._rayOrigin, this._rayDown);
          this._groundRaycaster.far = 2.6;
          const hits = this._groundRaycaster.intersectObject(r.mesh, true);
          for (let h = 0; h < hits.length; h++) {
            const hy = hits[h].point.y;
            if (hy <= currentY + 0.72 && hy > bestY) {
              bestY = hy;
            }
          }
        }
      }

      return bestY;
    }
  };

  /* =========================================================================
     5. MODULAR ANIMATION CONTROLLER (1 Block = 1 Blender Animation)
     - Auto-discovers every clip exported in `character.glb` by exact name.
     - Maps `move` (WASD), `run` (R), `crouch` (C), `jump` (SPACE), `sit`
       distinctly with deduplicated crossfades.
     ========================================================================= */
  class AnimationController {
    constructor(modelRoot, gltfAnimations = [], customBlocks = {}) {
      this.root = modelRoot;
      this.registry = {};
      this.actions = {};
      this.clips = Array.isArray(gltfAnimations) ? gltfAnimations : [];
      this.mixer = this.clips.length > 0 ? new THREE.AnimationMixer(modelRoot) : null;
      this.currentName = 'idle';
      this.activeAction = null;
      this.oneShotTimer = 0;
      this.oneShotName = null;

      // 1. Auto-register EVERY animation clip exported from Blender by its exact lowercase name
      if (this.mixer && this.clips.length > 0) {
        this.clips.forEach((clip) => {
          const cleanKey = clip.name.toLowerCase().trim();
          if (!cleanKey) return;
          this.registry[cleanKey] = {
            aliases: [cleanKey],
            loop: true,
            fade: 0.16,
            speed: 1.0,
            duration: 0,
            lockMovement: false
          };
          this.actions[cleanKey] = this.mixer.clipAction(clip);
        });
      }

      // 2. Bind standard gameplay blocks (`idle`, `move`, `run`, `crouch`, `jump`, `sit`...) + JSON overrides
      Object.entries(DEFAULT_ANIMATION_BLOCKS).forEach(([k, cfg]) => this.registerBlock(k, cfg));
      Object.entries(customBlocks || {}).forEach(([k, cfg]) => this.registerBlock(k, cfg));

      console.info(
        "[AnimationController] GLB clips:",
        this.clips.map((c) => c.name),
        "| Bound actions:",
        Object.keys(this.actions)
      );

      this.play('idle', true);
      if (this.mixer) this.mixer.update(0);
    }

    normalizeKey(name) {
      const lower = String(name || 'idle').toLowerCase().trim();
      return ANIMATION_KEY_REDIRECTS[lower] || lower;
    }

    registerBlock(rawName, blockConfig) {
      const name = this.normalizeKey(rawName);
      const prev = this.registry[name] || {};
      const cfg = {
        aliases: [name],
        loop: true,
        fade: 0.16,
        speed: 1.0,
        duration: 0,
        lockMovement: false,
        ...prev,
        ...blockConfig
      };
      this.registry[name] = cfg;

      if (this.mixer && this.clips.length > 0) {
        // 1. Exact case-insensitive clip name match first (`move`, `run`, `idle`, `crouch`, `jump`)
        let matchedClip = this.clips.find((clip) => {
          const lower = clip.name.toLowerCase().trim();
          return cfg.aliases.some((alias) => lower === alias.toLowerCase());
        });
        // 2. Fallback to substring match (`Armature|Move_Loop`, `Armature|Run`)
        if (!matchedClip) {
          matchedClip = this.clips.find((clip) => {
            const lower = clip.name.toLowerCase();
            return cfg.aliases.some((alias) => lower.includes(alias.toLowerCase()));
          });
        }
        if (matchedClip) {
          const action = this.mixer.clipAction(matchedClip);
          action.timeScale = cfg.speed || 1.0;
          this.actions[name] = action;
        }
      }
    }

    isMovementLocked() {
      const cfg = this.registry[this.currentName];
      return Boolean(cfg && cfg.lockMovement);
    }

    play(rawName, force = false) {
      const name = this.normalizeKey(rawName);
      const cfg = this.registry[name] || this.registry.idle;
      if (!cfg) return;

      if (cfg.duration > 0) {
        this.oneShotName = name;
        this.oneShotTimer = cfg.duration;
      }

      if (!force && this.currentName === name) return;
      this.currentName = name;

      const hudAnim = document.getElementById('hud-anim');
      if (hudAnim) hudAnim.textContent = name.toUpperCase();

      if (!this.mixer) return;
      const nextAction = this.actions[name] || this.actions.idle || Object.values(this.actions)[0];
      if (!nextAction) return;

      // Avoid restarting the exact same looping clip when an alias resolves to it
      if (!force && this.activeAction === nextAction && cfg.loop) {
        nextAction.timeScale = cfg.speed || 1.0;
        return;
      }

      // Fade out every unique active AnimationAction except the incoming one
      const uniqueActions = new Set(Object.values(this.actions));
      uniqueActions.forEach((act) => {
        if (act !== nextAction && act.isRunning()) {
          act.fadeOut(cfg.fade);
        }
      });

      nextAction.enabled = true;
      nextAction.reset();
      nextAction.timeScale = cfg.speed || 1.0;
      nextAction.setEffectiveWeight(1);
      nextAction.fadeIn(cfg.fade);

      if (cfg.loop) {
        nextAction.setLoop(THREE.LoopRepeat, Infinity);
        nextAction.clampWhenFinished = false;
      } else {
        nextAction.setLoop(THREE.LoopOnce, 1);
        nextAction.clampWhenFinished = true;
      }

      nextAction.play();
      this.activeAction = nextAction;
    }

    update(dt) {
      if (this.mixer) this.mixer.update(dt);
      if (this.oneShotTimer > 0) {
        this.oneShotTimer -= dt;
        if (this.oneShotTimer <= 0) this.oneShotName = null;
      }
    }
  }

  /* =========================================================================
     6. SAVE STORE (Profile + Auto-Save Session) & UI UTILITIES
     ========================================================================= */
  const DEFAULT_METADATA = {
    playerName: "",
    completedStory: 0,
    selectedStory: 1,
    installedBaseVersion: null,
    activeSession: null, // { chapterId, missionIdx, stepIdx, playerPos, inventory, collectedIds, inspectedClues, diaryPages, linkedLeads, doorStates, updatedAt }
    settings: {
      graphics: "high",
      fpsCap: 60,
      volume: 75,
      sensitivity: 100,
      touchMode: "auto",
      crowdMode: "auto"
    }
  };

  const SaveStore = {
    meta: JSON.parse(JSON.stringify(DEFAULT_METADATA)),

    load() {
      try {
        const raw = window.localStorage.getItem(CONFIG.STORAGE_KEY);
        if (!raw) return this.meta;
        const parsed = JSON.parse(raw);
        this.meta = {
          ...DEFAULT_METADATA,
          ...parsed,
          settings: { ...DEFAULT_METADATA.settings, ...(parsed.settings || {}) }
        };
      } catch (_) {}
      return this.meta;
    },

    save() {
      try {
        window.localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(this.meta));
      } catch (_) {}
    },

    getDisplayName() {
      const clean = String(this.meta.playerName || '').trim();
      return clean || "DETECTIVE";
    },

    setPlayerName(name) {
      const clean = String(name || '').trim().slice(0, 18);
      this.meta.playerName = clean;
      this.save();
      const el = document.getElementById('hud-player-name');
      if (el) el.textContent = this.getDisplayName().toUpperCase();
    },

    /** Replaces `{{PLAYER_NAME}}` placeholders inside story dialogues/briefings. */
    formatTemplate(text) {
      if (typeof text !== 'string' || !text) return text || '';
      return text.replace(/\{\{PLAYER_NAME\}\}/gi, this.getDisplayName());
    },

    saveSession(sessionData) {
      if (!sessionData || typeof sessionData.chapterId !== 'number') return;
      this.meta.activeSession = {
        ...sessionData,
        updatedAt: Date.now()
      };
      this.save();
      UIUtils.flashAutoSave("PROGRESS SAVED");
    },

    clearSession() {
      this.meta.activeSession = null;
      this.save();
    },

    getSessionForChapter(chapterId) {
      const s = this.meta.activeSession;
      if (!s || s.chapterId !== chapterId) return null;
      return s;
    },

    hasSavedSessionForChapter(chapterId) {
      return Boolean(this.getSessionForChapter(chapterId));
    }
  };

  const UIUtils = {
    toastTimer: null,
    autoSaveTimer: null,

    openModal(id) {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.remove('hidden');
      el.classList.add('flex');
    },

    closeModal(id) {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.add('hidden');
      el.classList.remove('flex');
    },

    openNotice(title, msg) {
      const t = document.getElementById('notice-title');
      const m = document.getElementById('notice-message');
      if (t) t.textContent = title;
      if (m) m.textContent = msg;
      this.openModal('modal-notice');
    },

    showToast(msg) {
      const box = document.getElementById('toast-box');
      const txt = document.getElementById('toast-message');
      if (!box || !txt) return;
      txt.textContent = msg;
      box.classList.remove('opacity-0');
      box.classList.add('opacity-100');
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        box.classList.remove('opacity-100');
        box.classList.add('opacity-0');
      }, 2600);
    },

    flashAutoSave(label = "PROGRESS SAVED") {
      const badge = document.getElementById('hud-autosave-badge');
      const txt = document.getElementById('hud-autosave-text');
      if (!badge) return;
      if (txt) txt.textContent = label;
      badge.classList.remove('hidden');
      badge.classList.add('flex');
      if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = setTimeout(() => {
        badge.classList.add('hidden');
        badge.classList.remove('flex');
      }, 2200);
    },

    sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
  };

  /* =========================================================================
     7. UNIFIED ASSET MANAGER (`game-config.json` + `game_assets.json` + Cache)
     Resolves the latest GitHub commit SHA so jsDelivr NEVER serves stale
     `@main` cached files after pushing new `character.glb`, `map.glb`, or props.
     ========================================================================= */
  const AssetManager = {
    config: null,
    assetsManifest: null, // Loaded from optional `game_assets.json` (props + NPCs + cars)
    status: "OFFLINE",
    isDownloading: false,
    resolvedCommit: null,
    activeBaseUrl: null,

    async safeCacheOpen(name) {
      try { if ('caches' in window) return await window.caches.open(name); } catch (_) {}
      return null;
    },

    async safeCacheDelete(name) {
      try { if ('caches' in window) await window.caches.delete(name); } catch (_) {}
    },

    getCacheKey(relPath) {
      return `https://tum-cache.local/${relPath.replace(/^\/+/, '')}`;
    },

    getBaseModelFiles() {
      if (this.config && this.config.baseModels && Array.isArray(this.config.baseModels.files)) {
        return this.config.baseModels.files;
      }
      return Object.values(CONFIG.MODEL_REGISTRY).map((m) => m.file);
    },

    async resolveLatestBaseUrl() {
      try {
        const apiUrl = `https://api.github.com/repos/${CONFIG.GITHUB_OWNER}/${CONFIG.GITHUB_REPO}/commits/${CONFIG.GITHUB_BRANCH}?t=${Date.now()}`;
        const res = await fetch(apiUrl, { cache: 'no-store' });
        if (res.ok) {
          const commit = await res.json();
          if (commit && commit.sha) {
            this.resolvedCommit = commit.sha;
            this.activeBaseUrl = `https://cdn.jsdelivr.net/gh/${CONFIG.GITHUB_OWNER}/${CONFIG.GITHUB_REPO}@${commit.sha}`;
            return this.activeBaseUrl;
          }
        }
      } catch (err) {
        console.warn("Commit SHA lookup skipped, using raw.githubusercontent.com:", err);
      }
      this.resolvedCommit = null;
      this.activeBaseUrl = CONFIG.RAW_FALLBACK_BASE_URL;
      return this.activeBaseUrl;
    },

    buildRemoteUrl(relPath, bustBrowserCache = false) {
      if (!relPath) return '';
      if (/^https?:\/\//i.test(relPath)) return bustBrowserCache ? `${relPath}${relPath.includes('?') ? '&' : '?'}t=${Date.now()}` : relPath;
      const cleanRel = relPath.replace(/^\/+/, '');
      const base = this.activeBaseUrl || CONFIG.RAW_FALLBACK_BASE_URL;
      const url = `${base}/${cleanRel}`;
      return bustBrowserCache ? `${url}?t=${Date.now()}` : url;
    },

    getCandidateUrls(relPath) {
      if (/^https?:\/\//i.test(relPath)) return [relPath];
      const cleanRel = relPath.replace(/^\/+/, '');
      const candidates = [];
      if (this.activeBaseUrl) candidates.push(this.buildRemoteUrl(cleanRel, !this.resolvedCommit));
      const rawUrl = `${CONFIG.RAW_FALLBACK_BASE_URL}/${cleanRel}?t=${Date.now()}`;
      if (!candidates.includes(rawUrl)) candidates.push(rawUrl);
      const cdnUrl = `${CONFIG.ASSET_CDN_BASE_URL}/${cleanRel}`;
      if (!candidates.includes(cdnUrl)) candidates.push(cdnUrl);
      return candidates;
    },

    async fetchFreshWithFallback(relPath, timeoutMs = 15000) {
      const candidates = this.getCandidateUrls(relPath);
      let lastErr = null;

      for (let i = 0; i < candidates.length; i++) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
          const resp = await fetch(candidates[i], {
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
          });
          if (timer) clearTimeout(timer);
          if (resp.ok) return resp;
          lastErr = new Error(`HTTP ${resp.status} for ${relPath}`);
        } catch (err) {
          if (timer) clearTimeout(timer);
          lastErr = err;
        }
      }
      throw lastErr || new Error(`Failed to fetch ${relPath}`);
    },

    /**
     * Streams a binary asset (GLB/WASM) cleanly into a Blob with live byte
     * progress and an inactivity watchdog. Prevents `resp.clone()` stream
     * deadlocks on large GLB files in Chromium.
     */
    async downloadBlobWithProgress(relPath, onProgress) {
      const candidates = this.getCandidateUrls(relPath);
      let lastErr = null;

      for (let i = 0; i < candidates.length; i++) {
        const url = candidates[i];
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let watchdog = null;

        const armWatchdog = (ms) => {
          if (watchdog) clearTimeout(watchdog);
          if (controller) watchdog = setTimeout(() => controller.abort(), ms);
        };

        try {
          armWatchdog(20000);
          const resp = await fetch(url, {
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
          });

          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status} (${url.includes('jsdelivr') ? 'jsDelivr' : 'GitHub Raw'})`);
          }

          const contentType = resp.headers.get('content-type') || 'application/octet-stream';
          const totalBytes = Number(resp.headers.get('content-length')) || 0;

          let blob;
          if (resp.body && typeof resp.body.getReader === 'function') {
            const reader = resp.body.getReader();
            const chunks = [];
            let received = 0;

            while (true) {
              armWatchdog(20000);
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                chunks.push(value);
                received += value.byteLength;
                if (onProgress) onProgress(received, totalBytes);
              }
            }
            blob = new Blob(chunks, { type: contentType });
          } else {
            blob = await resp.blob();
            if (onProgress) onProgress(blob.size, blob.size);
          }

          if (watchdog) clearTimeout(watchdog);
          if (!blob || blob.size === 0) throw new Error(`Empty file received for ${relPath}`);

          if (relPath.endsWith('.glb') && blob.size < 512) {
            const headerTxt = await blob.text();
            if (headerTxt.includes('git-lfs.github.com')) {
              throw new Error(`${relPath} is a Git LFS pointer — upload the real .glb binary.`);
            }
          }

          console.info(`[AssetManager] Downloaded ${relPath} (${(blob.size / 1e6).toFixed(2)} MB) via ${url}`);
          return { blob, contentType };
        } catch (err) {
          if (watchdog) clearTimeout(watchdog);
          console.warn(`[AssetManager] Mirror ${i + 1}/${candidates.length} failed for ${relPath}:`, err);
          lastErr = err;
        }
      }

      throw lastErr || new Error(`Could not download ${relPath} from any mirror.`);
    },

    /** Loads optional `game_assets.json` defining external pickup/clue GLBs, NPCs & traffic cars. */
    async loadAssetsManifest() {
      const propsEl = document.getElementById('cache-props-status');
      const ambEl = document.getElementById('cache-ambient-status');
      try {
        const res = await this.fetchFreshWithFallback(CONFIG.ASSETS_FILENAME, 9000);
        const data = await res.json();
        this.assetsManifest = {
          version: data.version || "1.0.0",
          props: Array.isArray(data.props) ? data.props : [],
          ambient: data.ambient || { npcs: [], cars: [] }
        };
        const pCount = this.assetsManifest.props.length;
        const nCount = (this.assetsManifest.ambient.npcs || []).length;
        const cCount = (this.assetsManifest.ambient.cars || []).length;
        if (propsEl) propsEl.textContent = `${pCount} Prop${pCount === 1 ? '' : 's'} (v${this.assetsManifest.version})`;
        if (ambEl) ambEl.textContent = (nCount || cCount) ? `${nCount} NPC / ${cCount} Car Models` : "Not Configured";
      } catch (_) {
        // Fallback to inline props/ambient declared inside game-config.json if game_assets.json isn't uploaded yet
        const cfgProps = (this.config && Array.isArray(this.config.props)) ? this.config.props : [];
        const cfgAmb = (this.config && this.config.ambient) || { npcs: [], cars: [] };
        this.assetsManifest = {
          version: (this.config && this.config.version) || "1.0.0",
          props: cfgProps,
          ambient: cfgAmb
        };
        if (propsEl) propsEl.textContent = cfgProps.length ? `${cfgProps.length} Inline Props` : "Not Uploaded Yet";
        const nCount = (cfgAmb.npcs || []).length;
        const cCount = (cfgAmb.cars || []).length;
        if (ambEl) ambEl.textContent = (nCount || cCount) ? `${nCount} NPC / ${cCount} Car Models` : "Not Uploaded Yet";
      }
      return this.assetsManifest;
    },

    async loadGameConfig() {
      const cdnEl = document.getElementById('hud-cdn-status');
      const assetEl = document.getElementById('asset-manifest-state');
      if (cdnEl) cdnEl.textContent = "CDN: SYNCING";
      if (assetEl) assetEl.textContent = "Syncing...";

      try {
        await this.resolveLatestBaseUrl();
        const res = await this.fetchFreshWithFallback(CONFIG.CONFIG_FILENAME);
        const data = await res.json();
        if (!data || !Array.isArray(data.chapters)) {
          throw new Error("Invalid game-config.json format (missing chapters array)");
        }

        const chapters = data.chapters
          .filter((c) => c && typeof c.id === 'number' && c.id >= 1 && c.id <= CONFIG.TOTAL_PARTS)
          .sort((a, b) => a.id - b.id);

        this.config = {
          version: data.version || "1.0.0",
          latestReleased: Math.min(CONFIG.TOTAL_PARTS, Number(data.latestReleased) || chapters.length),
          wasmModule: data.wasmModule || null,
          baseModels: {
            version: (data.baseModels && data.baseModels.version) || data.version || "1.0.0",
            sizeMB: Number(data.baseModels && data.baseModels.sizeMB) || 0,
            files: (data.baseModels && Array.isArray(data.baseModels.files) && data.baseModels.files.length)
              ? data.baseModels.files
              : Object.values(CONFIG.MODEL_REGISTRY).map((m) => m.file)
          },
          models: data.models || {},
          animations: data.animations || {},
          interactables: Array.isArray(data.interactables) ? data.interactables : [],
          props: Array.isArray(data.props) ? data.props : [],
          ambient: data.ambient || null,
          deductions: Array.isArray(data.deductions) ? data.deductions : [],
          chapters
        };

        this.status = "LIVE";
        const shortSha = this.resolvedCommit ? ` @${this.resolvedCommit.slice(0, 7)}` : " RAW";
        if (cdnEl) cdnEl.textContent = `CDN: LIVE${shortSha}`;
        if (assetEl) assetEl.textContent = `Live (v${this.config.version}${shortSha})`;

        await this.loadAssetsManifest();
      } catch (err) {
        console.warn("game-config.json sync failed:", err);
        this.config = null;
        this.assetsManifest = null;
        this.status = "OFFLINE";
        if (cdnEl) cdnEl.textContent = "CDN: OFFLINE";
        if (assetEl) assetEl.textContent = "Offline / Not Found";
      }

      this.updateStorageEstimate();
      return this.config;
    },

    getChapter(id) {
      if (!this.config || !Array.isArray(this.config.chapters)) return null;
      return this.config.chapters.find((c) => c.id === id) || this.config.chapters[0] || null;
    },

    needsBaseDownload() {
      if (!this.config) return true;
      return SaveStore.meta.installedBaseVersion !== this.config.baseModels.version;
    },

    /** Collects unique optional GLB paths (NPCs, Cars, Props) for pre-caching. */
    getOptionalAssetFiles() {
      const files = [];
      const pushUnique = (f) => {
        if (typeof f === 'string' && f.trim() && !files.includes(f.trim())) {
          files.push(f.trim());
        }
      };

      const manAmb = (this.assetsManifest && this.assetsManifest.ambient) || {};
      const cfgAmb = (this.config && this.config.ambient) || {};
      const npcs = (Array.isArray(manAmb.npcs) && manAmb.npcs.length) ? manAmb.npcs : (cfgAmb.npcs || []);
      const cars = (Array.isArray(manAmb.cars) && manAmb.cars.length) ? manAmb.cars : (cfgAmb.cars || []);
      npcs.forEach(pushUnique);
      cars.forEach(pushUnique);

      const manProps = (this.assetsManifest && Array.isArray(this.assetsManifest.props)) ? this.assetsManifest.props : [];
      const cfgProps = (this.config && Array.isArray(this.config.props)) ? this.config.props : [];
      [...cfgProps, ...manProps].forEach((p) => {
        if (p && p.file) pushUnique(p.file);
      });

      return files;
    },

    async downloadBaseAssets(onStateChange) {
      if (this.isDownloading || !this.config) return;
      this.isDownloading = true;
      if (onStateChange) onStateChange();

      const pBox = document.getElementById('download-progress-box');
      const stepLabel = document.getElementById('download-step-label');
      const pctLabel = document.getElementById('download-percent-label');
      const barFill = document.getElementById('download-bar-fill');

      if (pBox) { pBox.classList.remove('hidden'); pBox.classList.add('flex'); }

      const setProgress = (pct, msg) => {
        const clamped = Math.min(100, Math.max(0, Math.round(pct)));
        if (barFill) barFill.style.width = `${clamped}%`;
        if (pctLabel) pctLabel.textContent = `${clamped}%`;
        if (stepLabel) stepLabel.textContent = msg;
      };

      try {
        setProgress(5, "Resolving latest GitHub assets...");
        await this.resolveLatestBaseUrl();
        await this.safeCacheDelete(CONFIG.CACHE_BASE_NAME);
        const cache = await this.safeCacheOpen(CONFIG.CACHE_BASE_NAME);

        const requiredFiles = [...this.getBaseModelFiles()];
        if (this.config.wasmModule) requiredFiles.push(this.config.wasmModule);
        const optionalFiles = this.getOptionalAssetFiles().filter((f) => !requiredFiles.includes(f));

        const downloadQueue = [
          ...requiredFiles.map((rel) => ({ rel, required: true })),
          ...optionalFiles.map((rel) => ({ rel, required: false }))
        ];

        const totalFiles = Math.max(1, downloadQueue.length);
        const spanPerFile = 85 / totalFiles;

        for (let i = 0; i < downloadQueue.length; i++) {
          const { rel, required } = downloadQueue[i];
          const filename = rel.split('/').pop();
          const basePct = 10 + i * spanPerFile;
          setProgress(basePct, `Connecting ${filename}...`);

          try {
            const { blob, contentType } = await this.downloadBlobWithProgress(rel, (loaded, total) => {
              const loadedMB = (loaded / 1e6).toFixed(1);
              if (total > 0) {
                const frac = Math.min(1, loaded / total);
                const totalMB = (total / 1e6).toFixed(1);
                setProgress(basePct + frac * spanPerFile, `${filename} (${loadedMB} / ${totalMB} MB)`);
              } else {
                setProgress(basePct + spanPerFile * 0.5, `${filename} (${loadedMB} MB)...`);
              }
            });

            if (cache) {
              try {
                const cacheResp = new Response(blob, {
                  status: 200,
                  headers: { 'Content-Type': contentType }
                });
                const cacheKey = this.getCacheKey(rel.replace(/^https?:\/\/[^/]+\//i, ''));
                await cache.put(cacheKey, cacheResp);
              } catch (cacheErr) {
                console.warn(`[AssetManager] Cache store skipped for ${filename}:`, cacheErr);
              }
            }
          } catch (fileErr) {
            if (required) throw fileErr;
            console.warn(`[AssetManager] Optional asset skipped (${rel}):`, fileErr.message || fileErr);
          }
        }

        SaveStore.meta.installedBaseVersion = this.config.baseModels.version;
        SaveStore.save();

        setProgress(100, "All assets ready");
        await UIUtils.sleep(160);
        await LobbyStage.loadLobbyCharacter();
        UIUtils.showToast("3D models, NPCs & Cars cached");
        this.updateStorageEstimate();
      } catch (err) {
        UIUtils.openNotice("DOWNLOAD FAILED", err.message);
      } finally {
        this.isDownloading = false;
        if (pBox) { pBox.classList.add('hidden'); pBox.classList.remove('flex'); }
        if (onStateChange) onStateChange();
      }
    },

    async clearAllCaches() {
      await this.safeCacheDelete(CONFIG.CACHE_BASE_NAME);
      await this.safeCacheDelete("tum-base-assets-v6");
      await this.safeCacheDelete("tum-base-assets-v5");
      SaveStore.meta.installedBaseVersion = null;
      SaveStore.save();
      LobbyStage.clearCharacter();
      this.updateStorageEstimate();
      UIUtils.showToast("Asset cache cleared");
    },

    /** Returns a cached blob URL for ANY relative/CDN asset path (and caches on first fetch). */
    async getCachedAssetUrl(relOrUrl, autoCache = true) {
      if (!relOrUrl) return { url: null, revoke: false };
      const cacheKey = this.getCacheKey(relOrUrl.replace(/^https?:\/\/[^/]+\//i, ''));

      try {
        const cache = await this.safeCacheOpen(CONFIG.CACHE_BASE_NAME);
        if (cache) {
          const cachedResp = await cache.match(cacheKey);
          if (cachedResp) {
            return { url: URL.createObjectURL(await cachedResp.blob()), revoke: true };
          }
          if (autoCache) {
            const { blob, contentType } = await this.downloadBlobWithProgress(relOrUrl);
            try {
              await cache.put(cacheKey, new Response(blob, { status: 200, headers: { 'Content-Type': contentType } }));
            } catch (_) {}
            return { url: URL.createObjectURL(blob), revoke: true };
          }
        }
      } catch (_) {}

      return { url: this.buildRemoteUrl(relOrUrl, true), revoke: false };
    },

    async getModelBlobUrl(modelKey) {
      const entry = CONFIG.MODEL_REGISTRY[modelKey];
      if (!entry) return { url: null, revoke: false };

      let relPath = entry.file;
      const configuredFiles = this.getBaseModelFiles();
      const matched = configuredFiles.find((f) => f.endsWith(`/${modelKey}.glb`) || f === `${modelKey}.glb`);
      if (matched) relPath = matched;

      return this.getCachedAssetUrl(relPath, false);
    },

    async updateStorageEstimate() {
      const el = document.getElementById('asset-storage-used');
      if (!el) return;
      try {
        if (navigator.storage && navigator.storage.estimate) {
          const { usage = 0, quota = 0 } = await navigator.storage.estimate();
          el.textContent = `${(usage / 1e6).toFixed(1)} MB / ${(quota / 1e9).toFixed(1)} GB`;
          return;
        }
      } catch (_) {}
      el.textContent = "Unavailable";
    }
  };

  /* =========================================================================
     8. 3D MODEL MANAGER
     Handles GLB loading, SkinnedMesh normalization (r128 bindMatrix-safe),
     JSON transforms, embedded light capping, and 3D multi-floor/ramp collider
     extraction (`COL_*`, `COL_FLOOR_*`, `COL_RAMP_*`, `COL_ROOF_*`).
     ========================================================================= */
  const ModelManager = {
    gltfLoader: null,

    initLoader() {
      if (this.gltfLoader) return this.gltfLoader;
      this.gltfLoader = new THREE.GLTFLoader();
      if (THREE.DRACOLoader) {
        const draco = new THREE.DRACOLoader();
        draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.4.3/');
        this.gltfLoader.setDRACOLoader(draco);
      }
      return this.gltfLoader;
    },

    async loadModel(modelKey, jsonProps = {}, isCharacter = false) {
      const loader = this.initLoader();
      const asset = await AssetManager.getModelBlobUrl(modelKey);
      if (!asset.url) throw new Error(`Unknown model key: ${modelKey}`);

      try {
        const gltf = await new Promise((resolve, reject) => loader.load(asset.url, resolve, undefined, reject));
        const rawScene = gltf.scene;
        const animations = gltf.animations || [];

        if (isCharacter) {
          const wrapper = this.normalizeCharacterRig(rawScene, animations, jsonProps);
          return { root: wrapper, animTarget: rawScene, animations };
        }

        this.applyTransformFromJSON(rawScene, jsonProps, false);
        this.optimizeMapLights(rawScene, jsonProps.maxEmbeddedLights);
        return { root: rawScene, animTarget: rawScene, animations };
      } finally {
        if (asset.revoke) URL.revokeObjectURL(asset.url);
      }
    },

    /** Loads any external prop/NPC/car GLB from `game_assets.json` with Cache API reuse. */
    async loadExternalModel(relOrUrl, jsonProps = {}, isCharacter = false) {
      const loader = this.initLoader();
      const asset = await AssetManager.getCachedAssetUrl(relOrUrl, true);
      if (!asset.url) throw new Error(`Invalid external model path: ${relOrUrl}`);

      try {
        const gltf = await new Promise((resolve, reject) => loader.load(asset.url, resolve, undefined, reject));
        const rawScene = gltf.scene;
        const animations = gltf.animations || [];

        if (isCharacter) {
          const wrapper = this.normalizeCharacterRig(rawScene, animations, jsonProps);
          return { root: wrapper, animTarget: rawScene, animations };
        }

        this.applyTransformFromJSON(rawScene, jsonProps, false);
        return { root: rawScene, animTarget: rawScene, animations };
      } finally {
        if (asset.revoke) URL.revokeObjectURL(asset.url);
      }
    },

    /**
     * Accurately computes the rendered world-space bounding box of SkinnedMesh
     * rigs in Three.js r128 without overwriting GLTFLoader bindMatrix.
     */
    computeSkinnedBox3(root) {
      root.updateMatrixWorld(true);
      const box = new THREE.Box3();
      const vertex = new THREE.Vector3();
      const skinned = new THREE.Vector3();

      root.traverse((obj) => {
        if (!obj.isMesh || !obj.geometry || !obj.geometry.attributes || !obj.geometry.attributes.position) return;

        const posAttr = obj.geometry.attributes.position;
        const count = posAttr.count;
        if (count === 0) return;

        const canSkin = Boolean(
          obj.isSkinnedMesh &&
          obj.skeleton &&
          typeof obj.boneTransform === 'function' &&
          obj.geometry.attributes.skinIndex &&
          obj.geometry.attributes.skinWeight
        );

        if (canSkin) {
          obj.skeleton.update();
        }

        const stride = Math.max(1, Math.floor(count / 2500));
        for (let i = 0; i < count; i += stride) {
          try {
            if (canSkin) {
              obj.boneTransform(i, skinned);
              skinned.applyMatrix4(obj.matrixWorld);
              if (Number.isFinite(skinned.x) && Number.isFinite(skinned.y) && Number.isFinite(skinned.z)) {
                box.expandByPoint(skinned);
              }
            } else {
              vertex.fromBufferAttribute(posAttr, i);
              vertex.applyMatrix4(obj.matrixWorld);
              if (Number.isFinite(vertex.x) && Number.isFinite(vertex.y) && Number.isFinite(vertex.z)) {
                box.expandByPoint(vertex);
              }
            }
          } catch (_) {
            vertex.fromBufferAttribute(posAttr, i);
            vertex.applyMatrix4(obj.matrixWorld);
            if (Number.isFinite(vertex.x) && Number.isFinite(vertex.y) && Number.isFinite(vertex.z)) {
              box.expandByPoint(vertex);
            }
          }
        }
      });

      if (box.isEmpty()) box.setFromObject(root);
      return box;
    },

    /**
     * Converts recorded character position tracks into clean in-place animations:
     *  - Anchors every clip to the `idle` clip's frame-0 position (or rest pose)
     *    so switching idle -> move -> run -> crouch -> jump never teleports.
     *  - Locks Armature / top-level Object3D tracks on ALL axes (X, Y, Z).
     *  - Locks Root / Hips / Pelvis bone tracks on World X & Z only (preserving
     *    vertical bob, crouch depth, and jump height).
     */
    stripRootMotion(rawScene, animations = []) {
      if (!rawScene || !Array.isArray(animations) || animations.length === 0) return;
      rawScene.updateMatrixWorld(true);

      const idleClip = animations.find((c) => {
        const n = (c && c.name ? c.name : '').toLowerCase();
        return n === 'idle' || n.includes('idle') || n.includes('stand');
      }) || animations[0];

      const getTrackLayout = (track) => {
        const keyCount = track && track.times ? track.times.length : 0;
        if (keyCount === 0 || !track.values) return null;
        if (track.values.length === keyCount * 9) return { stride: 9, valOffset: 3, isCubic: true };
        if (track.values.length === keyCount * 3) return { stride: 3, valOffset: 0, isCubic: false };
        return null;
      };

      const classifyPositionTrack = (track) => {
        if (!track || !track.name || !track.name.endsWith('.position')) return null;
        const layout = getTrackLayout(track);
        if (!layout) return null;

        let parsed;
        try {
          parsed = THREE.PropertyBinding.parseTrackName(track.name);
        } catch (_) {
          return null;
        }

        const node = parsed.nodeName
          ? THREE.PropertyBinding.findNode(rawScene, parsed.nodeName)
          : rawScene;
        if (!node) return null;

        const parentIsBone = Boolean(node.parent && node.parent.isBone);
        const lowerName = (node.name || '').toLowerCase();

        if (!node.isBone && !parentIsBone) {
          const isRigAncestor =
            node === rawScene ||
            node.parent === rawScene ||
            lowerName.includes('armature') ||
            lowerName.includes('rig') ||
            lowerName.includes('root');
          if (!isRigAncestor) return null;
          return { node, lockMode: 'full', layout };
        }

        const isTopBone = Boolean(node.isBone && !parentIsBone);
        const isNamedHips = Boolean(
          node.isBone &&
          (
            lowerName.includes('hips') ||
            lowerName.includes('pelvis') ||
            lowerName === 'root' ||
            lowerName.endsWith(':root') ||
            lowerName.endsWith('_root') ||
            lowerName.includes('bip001') ||
            lowerName.includes('bip01')
          ) &&
          (!node.parent || !node.parent.parent || !node.parent.parent.isBone)
        );

        if (isTopBone || isNamedHips) {
          return { node, lockMode: 'horizontal', layout };
        }
        return null;
      };

      const baselineMap = new Map();
      if (idleClip && Array.isArray(idleClip.tracks)) {
        idleClip.tracks.forEach((track) => {
          const info = classifyPositionTrack(track);
          if (!info || baselineMap.has(info.node.uuid)) return;
          const v = track.values;
          const o = info.layout.valOffset;
          baselineMap.set(info.node.uuid, new THREE.Vector3(v[o], v[o + 1], v[o + 2]));
        });
      }

      const parentWorldQuat = new THREE.Quaternion();
      const invParentQuat = new THREE.Quaternion();
      const localUp = new THREE.Vector3();
      const delta = new THREE.Vector3();
      const tan = new THREE.Vector3();
      const lockedNames = new Set();

      animations.forEach((clip) => {
        if (!clip || !Array.isArray(clip.tracks)) return;

        clip.tracks.forEach((track) => {
          const info = classifyPositionTrack(track);
          if (!info) return;

          const { node, lockMode, layout } = info;
          let base = baselineMap.get(node.uuid);
          if (!base) {
            base = node.position.clone();
            baselineMap.set(node.uuid, base);
          }

          if (node.parent) node.parent.getWorldQuaternion(parentWorldQuat);
          else parentWorldQuat.identity();
          invParentQuat.copy(parentWorldQuat).invert();
          localUp.set(0, 1, 0).applyQuaternion(invParentQuat).normalize();

          const vals = track.values;
          const { stride, valOffset, isCubic } = layout;

          for (let i = 0; i + stride - 1 < vals.length; i += stride) {
            const vi = i + valOffset;

            if (lockMode === 'full') {
              vals[vi] = base.x;
              vals[vi + 1] = base.y;
              vals[vi + 2] = base.z;
              if (isCubic) {
                vals[i] = 0; vals[i + 1] = 0; vals[i + 2] = 0;
                vals[i + 6] = 0; vals[i + 7] = 0; vals[i + 8] = 0;
              }
            } else {
              delta.set(vals[vi] - base.x, vals[vi + 1] - base.y, vals[vi + 2] - base.z);
              const upComp = delta.dot(localUp);
              vals[vi] = base.x + localUp.x * upComp;
              vals[vi + 1] = base.y + localUp.y * upComp;
              vals[vi + 2] = base.z + localUp.z * upComp;

              if (isCubic) {
                tan.set(vals[i], vals[i + 1], vals[i + 2]);
                const tIn = tan.dot(localUp);
                vals[i] = localUp.x * tIn;
                vals[i + 1] = localUp.y * tIn;
                vals[i + 2] = localUp.z * tIn;

                tan.set(vals[i + 6], vals[i + 7], vals[i + 8]);
                const tOut = tan.dot(localUp);
                vals[i + 6] = localUp.x * tOut;
                vals[i + 7] = localUp.y * tOut;
                vals[i + 8] = localUp.z * tOut;
              }
            }
          }

          lockedNames.add(`${node.name || 'root'}(${lockMode})`);
        });
      });

      if (lockedNames.size > 0) {
        console.info("[ModelManager] Locked animation position tracks in-place:", Array.from(lockedNames));
      }
    },

    /**
     * Wraps a rigged character in a protected parent Group, evaluates idle
     * frame 0 before measuring true skinned height, scales cleanly to exact
     * targetHeight (default 1.82m), and grounds feet at Y = 0.0.
     */
    normalizeCharacterRig(rawScene, animations = [], props = {}) {
      const wrapper = new THREE.Group();
      wrapper.name = "NormalizedCharacterRoot";
      wrapper.add(rawScene);

      if (props.stripRootMotion !== false) {
        this.stripRootMotion(rawScene, animations);
      }

      const cast = props.castShadow !== undefined ? props.castShadow : true;
      const recv = props.receiveShadow !== undefined ? props.receiveShadow : true;
      rawScene.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = cast;
          obj.receiveShadow = recv;
          if (obj.isSkinnedMesh) obj.frustumCulled = false;
        }
      });

      let tempMixer = null;
      if (animations && animations.length > 0) {
        tempMixer = new THREE.AnimationMixer(rawScene);
        const idleClip = animations.find((c) => {
          const n = c.name.toLowerCase();
          return n === 'idle' || n.includes('idle') || n.includes('stand');
        }) || animations[0];
        const act = tempMixer.clipAction(idleClip);
        act.play();
        tempMixer.update(0);
      }

      const rawBox = this.computeSkinnedBox3(wrapper);
      const rawSize = new THREE.Vector3();
      const rawCenter = new THREE.Vector3();
      rawBox.getSize(rawSize);
      rawBox.getCenter(rawCenter);

      if (props.autoFit !== false) {
        const targetH = Number(props.targetHeight) || 1.82;
        if (rawSize.y > 0.0001) {
          const scaleFactor = targetH / rawSize.y;
          wrapper.scale.setScalar(scaleFactor);
          console.info(`[ModelManager] Character raw skinned height: ${rawSize.y.toFixed(3)}m -> normalized to ${targetH}m (scale x${scaleFactor.toFixed(4)})`);
        }
      } else if (typeof props.scale === 'number') {
        wrapper.scale.setScalar(props.scale);
      } else if (props.scale && typeof props.scale === 'object') {
        wrapper.scale.set(props.scale.x || 1, props.scale.y || 1, props.scale.z || 1);
      }

      if (props.autoGround !== false) {
        if (props.centerXZ !== false) {
          wrapper.position.x -= rawCenter.x * wrapper.scale.x;
          wrapper.position.z -= rawCenter.z * wrapper.scale.z;
        }
        wrapper.position.y -= rawBox.min.y * wrapper.scale.y;
      }

      if (props.spawn) {
        wrapper.position.x += props.spawn.x || 0;
        wrapper.position.y += props.spawn.y || 0;
        wrapper.position.z += props.spawn.z || 0;
      }
      if (props.rotation) {
        wrapper.rotation.set(props.rotation.x || 0, props.rotation.y || 0, props.rotation.z || 0);
      }

      if (tempMixer) {
        tempMixer.stopAllAction();
        tempMixer.uncacheRoot(rawScene);
      }

      return wrapper;
    },

    applyTransformFromJSON(model, props = {}, isCharacter = false) {
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      box.getSize(size);

      if (props.autoFit) {
        const target = isCharacter ? (props.targetHeight || 1.82) : (props.targetSize || 220);
        const current = isCharacter ? size.y : Math.max(size.x, size.z, size.y);
        if (current > 0.0001) model.scale.multiplyScalar(target / current);
      } else if (typeof props.scale === 'number') {
        model.scale.setScalar(props.scale);
      } else if (props.scale && typeof props.scale === 'object') {
        model.scale.set(props.scale.x || 1, props.scale.y || 1, props.scale.z || 1);
      }

      const shouldAutoGround = props.autoGround !== undefined ? Boolean(props.autoGround) : isCharacter;
      if (shouldAutoGround) {
        model.updateMatrixWorld(true);
        const nb = new THREE.Box3().setFromObject(model);
        const nc = new THREE.Vector3();
        nb.getCenter(nc);
        const shouldCenterXZ = props.centerXZ !== undefined ? Boolean(props.centerXZ) : isCharacter;
        if (shouldCenterXZ) {
          model.position.x -= nc.x;
          model.position.z -= nc.z;
        }
        model.position.y -= nb.min.y;
      }

      if (props.spawn) {
        model.position.x += props.spawn.x || 0;
        model.position.y += props.spawn.y || 0;
        model.position.z += props.spawn.z || 0;
      }
      if (props.rotation) {
        model.rotation.set(props.rotation.x || 0, props.rotation.y || 0, props.rotation.z || 0);
      }

      const cast = props.castShadow !== undefined ? props.castShadow : isCharacter;
      const recv = props.receiveShadow !== undefined ? props.receiveShadow : true;
      model.traverse((obj) => {
        if (obj.isMesh) { obj.castShadow = cast; obj.receiveShadow = recv; }
      });
    },

    optimizeMapLights(mapRoot, maxLightsOverride) {
      if (!mapRoot) return;
      const gfx = SaveStore.meta.settings.graphics || 'high';
      const defaultMax = gfx === 'low' ? 0 : (gfx === 'medium' ? 4 : 8);
      const maxLights = typeof maxLightsOverride === 'number' ? maxLightsOverride : defaultMax;

      let activePointLights = 0;
      mapRoot.traverse((node) => {
        if (!node.isLight) return;
        if (node.isPointLight || node.isSpotLight) {
          node.castShadow = false;
          if (activePointLights < maxLights) {
            activePointLights++;
            if (node.intensity > 10) node.intensity = Math.min(2.2, node.intensity / 250);
            if (!node.distance || node.distance === 0) node.distance = 22;
            node.decay = 2;
          } else {
            node.visible = false;
            node.intensity = 0;
          }
        }
      });
    },

    /**
     * Extracts 3D colliders cleanly categorized into:
     *  - `walls`:  3D AABBs (`minX/maxX/minY/maxY/minZ/maxZ`) for walls, doors,
     *              furniture, pillars, guardrails, and overhead headers/ceilings
     *              (automatically height-filtered so player walks under door heads
     *              and switches floors without conflict).
     *  - `floors`: Flat walkable floor slabs (`COL_FLOOR*`, `COL_House_Floor*`,
     *              `COL_Porch_Slab*`, `COL_Porch_Step*`, 2nd-floor & balcony slabs).
     *  - `ramps`:  Walkable staircase ramp meshes (`COL_RAMP*`, `COL_Staircase*`,
     *              or `userData.collider_type === 'ramp'`).
     */
    extractColliders(mapRoot) {
      const walls = [];
      const floors = [];
      const ramps = [];
      const cameraColliders = [];
      const visited = new Set();
      mapRoot.updateMatrixWorld(true);

      const isColliderNode = (node) => {
        if (!node) return false;
        if (node.userData && node.userData.is_collider) return true;
        if (node.name) {
          const upper = node.name.toUpperCase();
          if (upper.startsWith("COL_") || upper.startsWith("COLLIDER_")) return true;
        }
        if (node.isMesh && node.material) {
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          if (mats.some((m) => m && m.name && m.name.toLowerCase().includes("collider"))) return true;
        }
        return false;
      };

      mapRoot.traverse((node) => {
        if (!isColliderNode(node) || visited.has(node)) return;

        node.visible = false;
        node.traverse((child) => {
          child.visible = false;
          visited.add(child);
        });

        const upper = (node.name || "").toUpperCase();
        const ud = node.userData || {};
        const role = String(ud.collider_role || '').toLowerCase();
        const colType = String(ud.collider_type || '').toLowerCase();

        const b = new THREE.Box3().setFromObject(node);
        if (b.isEmpty()) return;

        const id = node.name || `col_${walls.length + floors.length + ramps.length}`;

        // 1. Sloped Staircase Ramps
        const isRamp = (
          colType === 'ramp' ||
          role === 'ramp' ||
          upper.includes('RAMP') ||
          upper.includes('STAIRCASE')
        );
        if (isRamp) {
          ramps.push({
            id,
            mesh: node,
            minX: b.min.x,
            maxX: b.max.x,
            minY: b.min.y,
            maxY: b.max.y,
            minZ: b.min.z,
            maxZ: b.max.z,
            disabled: false
          });
          return;
        }

        // 2. Walkable Horizontal Floor Slabs & Steps (also act as ceilings for lower floors!)
        const isFloor = (
          role === 'floor' ||
          upper.startsWith("COL_FLOOR") ||
          upper.startsWith("COLLIDER_FLOOR") ||
          upper.includes("_FLOOR_") ||
          upper.includes("PORCH_SLAB") ||
          upper.includes("PORCH_STEP") ||
          (upper.includes("PORCH_") && !upper.includes("PILLAR")) ||
          upper.includes("SLAB_SCH_F2") ||
          upper.includes("MIDLANDING") ||
          upper.includes("FLOORDECK") ||
          upper.includes("STAGEDECK") ||
          upper.includes("PRAYERSTAGE") ||
          b.max.y <= 0.26
        );
        if (isFloor) {
          if (b.max.y > 0.02) {
            const floorEntry = {
              id,
              minX: b.min.x,
              maxX: b.max.x,
              minY: b.min.y,
              maxY: b.max.y,
              topY: b.max.y,
              minZ: b.min.z,
              maxZ: b.max.z,
              role: 'floor',
              disabled: false
            };
            floors.push(floorEntry);
            cameraColliders.push(floorEntry);
          }
          return;
        }

        // 3. 3D Wall / Furniture / Door / Ceiling / Overhead Colliders
        const isCeiling = (
          role === 'ceiling' ||
          upper.includes('ROOF') ||
          upper.includes('CEILING')
        );
        const isOverhead = (
          role === 'overhead' ||
          upper.includes('DOORHEAD') ||
          upper.includes('_HEADER_')
        );

        const wallEntry = {
          id,
          mesh: node,
          linkedMesh: ud.linked_mesh ? String(ud.linked_mesh) : '',
          minX: b.min.x,
          maxX: b.max.x,
          minY: b.min.y,
          maxY: b.max.y,
          minZ: b.min.z,
          maxZ: b.max.z,
          role: isCeiling ? 'ceiling' : (isOverhead ? 'overhead' : (role || 'wall')),
          disabled: false
        };
        walls.push(wallEntry);
        // Include ALL walls, closed doors, doorheads & roof ceilings in 3D camera collision
        cameraColliders.push(wallEntry);
      });

      // 4. Also index solid visual overhead Roof / Canopy / Skylight slabs that
      //    may not have a dedicated COL_ box so the camera NEVER clips through any roof!
      let extraRoofCount = 0;
      mapRoot.traverse((node) => {
        if (!node.isMesh || !node.visible || visited.has(node)) return;
        const upper = (node.name || '').toUpperCase();
        const isVisualRoof = (
          upper.startsWith('ROOF_') ||
          upper.includes('_ROOF_') ||
          upper.includes('CANOPY') ||
          upper.includes('SKYLIGHT')
        );
        if (!isVisualRoof) return;

        const b = new THREE.Box3().setFromObject(node);
        if (b.isEmpty()) return;
        const height = b.max.y - b.min.y;
        // Pure overhead horizontal roof/canopy/skylight slab only (never tall pillars/towers)
        if (b.min.y >= 2.1 && height > 0.01 && height <= 2.6) {
          cameraColliders.push({
            id: `CAM_${node.name}`,
            minX: b.min.x,
            maxX: b.max.x,
            minY: b.min.y,
            maxY: b.max.y,
            minZ: b.min.z,
            maxZ: b.max.z,
            role: 'ceiling',
            disabled: false
          });
          extraRoofCount++;
        }
      });

      console.info(
        `[ModelManager] Colliders indexed -> Walls: ${walls.length}, Floors: ${floors.length}, Ramps: ${ramps.length}, CameraBlockers: ${cameraColliders.length} (+${extraRoofCount} visual roofs)`
      );
      return { walls, floors, ramps, cameraColliders };
    }
  };

  /* =========================================================================
     9. MODULAR INTERACTABLE MANAGER (Doors, Drawers, Switches, Pickups, Clues,
        Diary Pages, and Sittable Chairs)
     ========================================================================= */
  const INTERACTION_BEHAVIORS = {
    door: {
      prompt(entry) {
        if (entry.locked) return `[F] Unlock ${entry.label}`;
        return `[F] ${entry.isOpen ? 'Close' : 'Open'} ${entry.label}`;
      },
      onInteract(entry, ctx) {
        if (entry.locked) {
          if (ctx.mainHand && ctx.mainHand.id === entry.requiredKeyId) {
            entry.locked = false;
            entry.isOpen = true;
            entry.targetProgress = 1;
            HorrorAudio.playDoorSFX(true);
            return { ok: true, consumeMainHand: Boolean(entry.consumeKey), event: 'unlock', id: entry.id, message: `Unlocked ${entry.label}` };
          }
          HorrorAudio.playLockSFX();
          return { ok: false, event: 'locked', id: entry.id, message: entry.lockedMessage || `${entry.label} is locked` };
        }
        entry.isOpen = !entry.isOpen;
        entry.targetProgress = entry.isOpen ? 1 : 0;
        HorrorAudio.playDoorSFX(entry.isOpen);
        return { ok: true, event: entry.isOpen ? 'door_open' : 'door_close', id: entry.id, message: `${entry.isOpen ? 'Opened' : 'Closed'} ${entry.label}` };
      },
      onAnimate(entry) {
        const axis = entry.axis || 'y';
        const angleRad = ((entry.openAngle !== undefined ? entry.openAngle : 95) * Math.PI) / 180;
        entry.node.rotation[axis] = entry.baseRot[axis] + angleRad * entry.progress;
        const shouldDisable = entry.progress > 0.35;
        if (Array.isArray(entry.colliderRefs) && entry.colliderRefs.length > 0) {
          for (let i = 0; i < entry.colliderRefs.length; i++) {
            entry.colliderRefs[i].disabled = shouldDisable;
          }
        } else if (entry.colliderRef) {
          entry.colliderRef.disabled = shouldDisable;
        }
      }
    },

    drawer: {
      prompt(entry) {
        if (entry.locked) return `[F] Unlock ${entry.label}`;
        return `[F] ${entry.isOpen ? 'Close' : 'Open'} ${entry.label}`;
      },
      onInteract(entry, ctx) {
        if (entry.locked) {
          if (ctx.mainHand && ctx.mainHand.id === entry.requiredKeyId) {
            entry.locked = false;
            entry.isOpen = true;
            entry.targetProgress = 1;
            HorrorAudio.playDoorSFX(true);
            return { ok: true, consumeMainHand: Boolean(entry.consumeKey), event: 'unlock', id: entry.id, message: `Unlocked ${entry.label}` };
          }
          HorrorAudio.playLockSFX();
          return { ok: false, event: 'locked', id: entry.id, message: entry.lockedMessage || `${entry.label} is locked` };
        }
        entry.isOpen = !entry.isOpen;
        entry.targetProgress = entry.isOpen ? 1 : 0;
        HorrorAudio.playDoorSFX(entry.isOpen);
        return { ok: true, event: entry.isOpen ? 'drawer_open' : 'drawer_close', id: entry.id, message: `${entry.isOpen ? 'Opened' : 'Closed'} ${entry.label}` };
      },
      onAnimate(entry) {
        const axis = entry.axis || 'z';
        const dist = entry.slideDistance !== undefined ? entry.slideDistance : 0.45;
        entry.node.position[axis] = entry.basePos[axis] + dist * entry.progress;
      }
    },

    switch: {
      prompt(entry) {
        return `[F] ${entry.isOpen ? 'Turn Off' : 'Activate'} ${entry.label}`;
      },
      onInteract(entry) {
        entry.isOpen = !entry.isOpen;
        entry.targetProgress = entry.isOpen ? 1 : 0;
        HorrorAudio.playClickSFX();
        return {
          ok: true,
          event: 'switch_toggle',
          id: entry.id,
          linkedId: entry.linkedTargetId || null,
          state: entry.isOpen,
          message: `${entry.label} ${entry.isOpen ? 'ON' : 'OFF'}`
        };
      },
      onAnimate(entry) {
        const axis = entry.axis || 'x';
        const angleRad = ((entry.toggleAngle !== undefined ? entry.toggleAngle : 35) * Math.PI) / 180;
        entry.node.rotation[axis] = entry.baseRot[axis] + angleRad * entry.progress;
      }
    },

    pickup: {
      prompt(entry) {
        return `[Q] Pick Up ${entry.label}`;
      },
      onInteract(entry) {
        if (entry.collected) return { ok: false };
        entry.collected = true;
        entry.node.visible = false;
        HorrorAudio.playPickupBeep();
        return {
          ok: true,
          event: 'pickup',
          id: entry.id,
          itemData: entry.itemData || {
            id: entry.id,
            name: entry.label,
            type: entry.itemType || 'item',
            description: entry.description || '',
            content: entry.content || ''
          }
        };
      },
      onAnimate() {}
    },

    inspect: {
      prompt(entry) {
        return `[Z] Inspect ${entry.label}`;
      },
      onInteract(entry) {
        HorrorAudio.playClickSFX();
        return {
          ok: true,
          event: 'inspect',
          id: entry.id,
          title: entry.label,
          content: SaveStore.formatTemplate(entry.content || entry.description || '')
        };
      },
      onAnimate() {}
    },

    diary: {
      prompt(entry) {
        return `[Z] Read Diary Page: ${entry.label}`;
      },
      onInteract(entry) {
        HorrorAudio.playPickupBeep();
        if (entry.consumeOnRead && !entry.collected) {
          entry.collected = true;
          entry.node.visible = false;
        }
        return {
          ok: true,
          event: 'diary_page',
          id: entry.id,
          pageNumber: entry.pageNumber || 1,
          title: entry.label,
          content: SaveStore.formatTemplate(entry.content || entry.description || '')
        };
      },
      onAnimate() {}
    },

    sit: {
      prompt(entry) {
        return `[F] Sit on ${entry.label}`;
      },
      onInteract(entry) {
        HorrorAudio.playClickSFX();
        const seatWorld = new THREE.Vector3();
        entry.node.getWorldPosition(seatWorld);
        return {
          ok: true,
          event: 'sit_toggle',
          id: entry.id,
          seatPos: { x: seatWorld.x, y: seatWorld.y, z: seatWorld.z },
          seatYaw: entry.seatYaw !== undefined ? entry.seatYaw : entry.node.rotation.y
        };
      },
      onAnimate() {}
    }
  };

  class InteractableManager {
    constructor() {
      this.entries = new Map();
      this.raycastMeshes = [];
      this.raycaster = new THREE.Raycaster();
      this.tempPos = new THREE.Vector3();
    }

    static registerBehavior(typeName, behaviorDef) {
      INTERACTION_BEHAVIORS[typeName] = behaviorDef;
    }

    clear() {
      this.entries.clear();
      this.raycastMeshes = [];
    }

    bindFromMapAndJSON(mapRoot, jsonList = [], colliderData = []) {
      this.clear();
      if (!mapRoot) return;

      const wallColliders = Array.isArray(colliderData) ? colliderData : (colliderData && colliderData.walls) || [];
      const jsonByMesh = new Map();
      (jsonList || []).forEach((cfg) => {
        if (cfg && cfg.meshName) jsonByMesh.set(cfg.meshName, cfg);
      });

      const prefixEntries = Object.entries(CONFIG.INTERACTABLE_PREFIXES);
      const registeredNodes = new Set();
      let doorCount = 0;
      let linkedDoorCount = 0;

      const hasRegisteredAncestor = (node) => {
        let cur = node.parent;
        while (cur && cur !== mapRoot) {
          if (registeredNodes.has(cur)) return true;
          cur = cur.parent;
        }
        return false;
      };

      const isDescendantOf = (candidate, ancestor) => {
        let cur = candidate ? candidate.parent : null;
        while (cur && cur !== mapRoot) {
          if (cur === ancestor) return true;
          cur = cur.parent;
        }
        return false;
      };

      mapRoot.traverse((node) => {
        if (!node.name) return;

        // GLTFLoader splits multi-material Blender doors into a parent Group
        // (`Door_PS_01`) + child Meshes (`Door_PS_01_1`, `_2`, `_3`). Skip any
        // descendant of an already-registered node so child primitives never
        // overwrite `interactableId` with a colliderRef=null duplicate entry!
        if (hasRegisteredAncestor(node)) return;

        const jsonCfg = jsonByMesh.get(node.name) || null;
        let detectedType = jsonCfg ? jsonCfg.type : null;

        if (!detectedType) {
          const upper = node.name.toUpperCase();
          for (let i = 0; i < prefixEntries.length; i++) {
            const [prefix, type] = prefixEntries[i];
            if (type !== "collider" && upper.startsWith(prefix)) {
              detectedType = type;
              break;
            }
          }
        }

        if (!detectedType || !INTERACTION_BEHAVIORS[detectedType]) return;

        const cleanLabel = (jsonCfg && jsonCfg.label) ||
          node.name.replace(/^(DOOR|DRAWER|SWITCH|PICKUP|CLUE|DIARY|CHAIR|SEAT)_/i, '').replace(/^H2_/i, '').replace(/_/g, ' ');

        // Auto-read Blender hinge metadata (`recommended_open_deg`) from house1.py & house2.py
        const udOpenDeg = (node.userData && typeof node.userData.recommended_open_deg === 'number')
          ? node.userData.recommended_open_deg
          : undefined;

        const entry = {
          id: (jsonCfg && jsonCfg.id) || node.name,
          meshName: node.name,
          type: detectedType,
          label: cleanLabel,
          node,
          basePos: node.position.clone(),
          baseRot: node.rotation.clone(),
          progress: 0,
          targetProgress: 0,
          isOpen: false,
          collected: false,
          speed: (jsonCfg && jsonCfg.speed) || 6.5,
          axis: jsonCfg && jsonCfg.axis,
          openAngle: (jsonCfg && jsonCfg.openAngle !== undefined) ? jsonCfg.openAngle : udOpenDeg,
          slideDistance: jsonCfg && jsonCfg.slideDistance,
          toggleAngle: jsonCfg && jsonCfg.toggleAngle,
          seatYaw: jsonCfg && jsonCfg.seatYaw,
          pageNumber: jsonCfg && jsonCfg.pageNumber,
          consumeOnRead: Boolean(jsonCfg && jsonCfg.consumeOnRead),
          locked: Boolean(jsonCfg && jsonCfg.locked),
          requiredKeyId: (jsonCfg && jsonCfg.requiredKeyId) || null,
          consumeKey: Boolean(jsonCfg && jsonCfg.consumeKey),
          lockedMessage: (jsonCfg && jsonCfg.lockedMessage) || null,
          linkedTargetId: (jsonCfg && jsonCfg.linkedTargetId) || null,
          itemType: (jsonCfg && jsonCfg.itemType) || 'item',
          itemData: (jsonCfg && jsonCfg.itemData) || null,
          description: (jsonCfg && jsonCfg.description) || '',
          content: (jsonCfg && jsonCfg.content) || '',
          maxDistance: Number(jsonCfg && jsonCfg.maxDistance) || 3.4,
          colliderRef: null,
          colliderRefs: []
        };

        if (detectedType === 'door' && wallColliders.length) {
          doorCount++;
          const upperMesh = node.name.toUpperCase();
          const matchedCols = wallColliders.filter((c) => {
            const cUp = c.id.toUpperCase();
            if (cUp === `COL_${upperMesh}` || cUp === `COLLIDER_${upperMesh}`) return true;
            if (c.linkedMesh && c.linkedMesh.toUpperCase() === upperMesh) return true;
            if (c.mesh && isDescendantOf(c.mesh, node)) return true;
            return false;
          });
          entry.colliderRefs = matchedCols;
          entry.colliderRef = matchedCols[0] || null;
          if (matchedCols.length > 0) linkedDoorCount++;
        }

        registeredNodes.add(node);
        this.registerEntry(entry);
      });

      console.info(
        `[InteractableManager] Bound ${this.entries.size} interactables | Doors: ${doorCount} (${linkedDoorCount} with colliders linked)`
      );
    }

    registerEntry(entry) {
      this.entries.set(entry.id, entry);
      entry.node.traverse((child) => {
        if (!child.isMesh) return;
        // Skip hidden child collider boxes (`COL_Door_*`) so raycast targets only visible door geometry
        const upper = (child.name || '').toUpperCase();
        if (!child.visible || upper.startsWith('COL_') || upper.startsWith('COLLIDER_') || (child.userData && child.userData.is_collider)) {
          return;
        }
        child.userData.interactableId = entry.id;
        if (!this.raycastMeshes.includes(child)) {
          this.raycastMeshes.push(child);
        }
      });
    }

    /** Registers a dynamically spawned external prop from `game_assets.json`. */
    registerDynamicProp(node, propCfg) {
      const type = propCfg.type || 'pickup';
      if (!INTERACTION_BEHAVIORS[type]) return null;
      const entry = {
        id: propCfg.id,
        meshName: propCfg.id,
        type,
        label: propCfg.label || propCfg.id,
        node,
        basePos: node.position.clone(),
        baseRot: node.rotation.clone(),
        progress: 0,
        targetProgress: 0,
        isOpen: false,
        collected: false,
        speed: propCfg.speed || 6.5,
        axis: propCfg.axis,
        openAngle: propCfg.openAngle,
        slideDistance: propCfg.slideDistance,
        pageNumber: propCfg.pageNumber,
        consumeOnRead: Boolean(propCfg.consumeOnRead),
        locked: Boolean(propCfg.locked),
        requiredKeyId: propCfg.requiredKeyId || null,
        consumeKey: Boolean(propCfg.consumeKey),
        lockedMessage: propCfg.lockedMessage || null,
        itemType: propCfg.itemType || (type === 'diary' ? 'letter' : 'item'),
        itemData: propCfg.itemData || {
          id: propCfg.id,
          name: propCfg.label || propCfg.id,
          type: propCfg.itemType || 'item',
          description: propCfg.description || '',
          content: propCfg.inspectText || propCfg.content || ''
        },
        description: propCfg.description || '',
        content: propCfg.inspectText || propCfg.content || '',
        maxDistance: Number(propCfg.maxDistance) || 3.6,
        colliderRef: null,
        colliderRefs: []
      };
      this.registerEntry(entry);
      return entry;
    }

    /** Serializes open/locked/collected states for Auto-Save & Continue. */
    getStates() {
      const states = {};
      this.entries.forEach((e, id) => {
        if (e.isOpen || e.collected || e.progress > 0.01) {
          states[id] = { isOpen: e.isOpen, locked: e.locked, collected: e.collected };
        }
      });
      return states;
    }

    /** Restores saved door/drawer/pickup states when resuming a saved session. */
    applyStates(savedStates = {}) {
      if (!savedStates || typeof savedStates !== 'object') return;
      Object.entries(savedStates).forEach(([id, st]) => {
        const entry = this.entries.get(id);
        if (!entry || !st) return;
        if (typeof st.locked === 'boolean') entry.locked = st.locked;
        if (st.collected) {
          entry.collected = true;
          entry.node.visible = false;
        }
        if (typeof st.isOpen === 'boolean') {
          entry.isOpen = st.isOpen;
          entry.targetProgress = st.isOpen ? 1 : 0;
          entry.progress = entry.targetProgress;
          const b = INTERACTION_BEHAVIORS[entry.type];
          if (b && b.onAnimate) b.onAnimate(entry);
        }
      });
    }

    get(id) {
      return this.entries.get(id) || null;
    }

    getPrompt(entry) {
      if (!entry) return "";
      const behavior = INTERACTION_BEHAVIORS[entry.type];
      return behavior && behavior.prompt ? behavior.prompt(entry) : `[F] ${entry.label}`;
    }

    findTarget(camera, playerPos) {
      if (!camera || !playerPos || this.raycastMeshes.length === 0) return null;

      this.raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
      const hits = this.raycaster.intersectObjects(this.raycastMeshes, false);

      for (let i = 0; i < hits.length; i++) {
        const id = hits[i].object.userData.interactableId;
        const entry = this.entries.get(id);
        if (!entry || entry.collected || !entry.node.visible) continue;

        entry.node.getWorldPosition(this.tempPos);
        const horizDist = WasmBridge.dist2d(playerPos.x, playerPos.z, this.tempPos.x, this.tempPos.z);
        const vertDist = Math.abs((playerPos.y + 1.2) - this.tempPos.y);
        if (horizDist <= entry.maxDistance && vertDist <= 2.3) return entry;
      }

      return null;
    }

    interact(entry, context = {}) {
      if (!entry) return { ok: false };
      const behavior = INTERACTION_BEHAVIORS[entry.type];
      if (!behavior || !behavior.onInteract) return { ok: false };

      const result = behavior.onInteract(entry, context);

      if (result && result.ok && result.linkedId) {
        const linked = this.entries.get(result.linkedId);
        if (linked && (linked.type === 'door' || linked.type === 'drawer')) {
          linked.locked = false;
          linked.isOpen = Boolean(result.state);
          linked.targetProgress = linked.isOpen ? 1 : 0;
        }
      }

      return result;
    }

    update(dt) {
      this.entries.forEach((entry) => {
        if (Math.abs(entry.targetProgress - entry.progress) < 0.0005) {
          if (entry.progress !== entry.targetProgress) {
            entry.progress = entry.targetProgress;
            const b = INTERACTION_BEHAVIORS[entry.type];
            if (b && b.onAnimate) b.onAnimate(entry);
          }
          return;
        }

        const step = WasmBridge.clamp(dt * entry.speed, 0, 1);
        entry.progress = WasmBridge.lerp(entry.progress, entry.targetProgress, step);
        const behavior = INTERACTION_BEHAVIORS[entry.type];
        if (behavior && behavior.onAnimate) behavior.onAnimate(entry);
      });
    }
  }

  /* =========================================================================
     9B. DYNAMIC PROP MANAGER (`game_assets.json` + `game-config.json` Props)
     - Loads ONLY active-chapter props so RAM & mobile FPS stay clean.
     - Supports built-in procedural 3D props (`warrant`, `document`, `key`,
       `gear`) if no `.glb` file is set or uploaded yet.
     ========================================================================= */
  const PropManager = {
    spawnedNodes: [],

    clear(scene) {
      this.spawnedNodes.forEach((node) => {
        if (scene && node.parent === scene) scene.remove(node);
        node.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material.dispose();
          }
        });
      });
      this.spawnedNodes = [];
    },

    createProceduralProp(kind = 'document') {
      const group = new THREE.Group();
      const k = String(kind || 'document').toLowerCase();

      if (k === 'warrant' || k === 'document' || k === 'folder' || k === 'diary') {
        const folderColor = k === 'diary' ? 0x3b2314 : (k === 'warrant' ? 0x1e3a5f : 0xc29b61);
        const folder = new THREE.Mesh(
          new THREE.BoxGeometry(0.30, 0.024, 0.22),
          new THREE.MeshStandardMaterial({ color: folderColor, roughness: 0.55 })
        );
        folder.position.y = 0.012;
        group.add(folder);

        const sheet = new THREE.Mesh(
          new THREE.BoxGeometry(0.26, 0.008, 0.18),
          new THREE.MeshStandardMaterial({
            color: 0xf8fafc,
            emissive: 0xe6a82e,
            emissiveIntensity: 0.18,
            roughness: 0.4
          })
        );
        sheet.position.set(0, 0.026, 0);
        group.add(sheet);

        const seal = new THREE.Mesh(
          new THREE.CylinderGeometry(0.024, 0.024, 0.01, 16),
          new THREE.MeshStandardMaterial({
            color: 0xe6a82e,
            emissive: 0xe6a82e,
            emissiveIntensity: 0.45,
            metalness: 0.7,
            roughness: 0.25
          })
        );
        seal.position.set(0.08, 0.032, 0.05);
        group.add(seal);
      } else if (k === 'gear') {
        const gear = new THREE.Mesh(
          new THREE.CylinderGeometry(0.09, 0.09, 0.028, 12),
          new THREE.MeshStandardMaterial({
            color: 0xd97706,
            emissive: 0xe6a82e,
            emissiveIntensity: 0.25,
            metalness: 0.5,
            roughness: 0.35
          })
        );
        gear.position.y = 0.016;
        group.add(gear);
      } else {
        const key = new THREE.Mesh(
          new THREE.BoxGeometry(0.16, 0.025, 0.06),
          new THREE.MeshStandardMaterial({
            color: 0xe6a82e,
            emissive: 0xe6a82e,
            emissiveIntensity: 0.3,
            metalness: 0.85,
            roughness: 0.22
          })
        );
        key.position.y = 0.015;
        group.add(key);
      }

      return group;
    },

    async spawnForChapter(scene, chapterId, interactables, collectedIds = []) {
      this.clear(scene);
      if (!scene) return 0;

      const manProps = (AssetManager.assetsManifest && Array.isArray(AssetManager.assetsManifest.props))
        ? AssetManager.assetsManifest.props
        : [];
      const cfgProps = (AssetManager.config && Array.isArray(AssetManager.config.props))
        ? AssetManager.config.props
        : [];

      // Merge props from game_assets.json + game-config.json (deduplicated by id)
      const byId = new Map();
      cfgProps.forEach((p) => { if (p && p.id) byId.set(p.id, p); });
      manProps.forEach((p) => { if (p && p.id) byId.set(p.id, p); });
      const allProps = Array.from(byId.values());
      if (allProps.length === 0) return 0;

      const collectedSet = new Set(collectedIds || []);
      const activeProps = allProps.filter((p) => {
        if (!p || !p.id || (!p.file && !p.procedural)) return false;
        if (p.chapter !== undefined && p.chapter !== null && Number(p.chapter) !== Number(chapterId)) return false;
        if (Array.isArray(p.chapters) && !p.chapters.includes(Number(chapterId))) return false;
        return true;
      });

      let loadedCount = 0;
      for (let i = 0; i < activeProps.length; i++) {
        const p = activeProps[i];
        let root = null;

        if (p.file) {
          try {
            const loaded = await ModelManager.loadExternalModel(p.file, {
              scale: p.scale !== undefined ? p.scale : 1.0,
              autoGround: p.autoGround !== undefined ? Boolean(p.autoGround) : true,
              centerXZ: p.centerXZ !== undefined ? Boolean(p.centerXZ) : true,
              spawn: p.pos || p.spawn || { x: 0, y: 0, z: 0 },
              rotation: p.rot || p.rotation || { x: 0, y: Number(p.rotY) || 0, z: 0 },
              castShadow: SaveStore.meta.settings.graphics === 'high',
              receiveShadow: true
            }, false);
            root = loaded.root;
          } catch (err) {
            console.warn(`[PropManager] External GLB unavailable for ${p.id} (${p.file}), checking procedural fallback:`, err);
          }
        }

        if (!root && p.procedural) {
          root = this.createProceduralProp(p.procedural);
          const pos = p.pos || p.spawn || { x: 0, y: 0, z: 0 };
          root.position.set(Number(pos.x) || 0, Number(pos.y) || 0, Number(pos.z) || 0);
          root.rotation.set(
            Number(p.rot && p.rot.x) || 0,
            Number(p.rotY !== undefined ? p.rotY : (p.rot && p.rot.y)) || 0,
            Number(p.rot && p.rot.z) || 0
          );
          if (typeof p.scale === 'number') root.scale.setScalar(p.scale);
        }

        if (!root) continue;

        root.name = `PROP_${p.id}`;
        scene.add(root);
        this.spawnedNodes.push(root);

        const entry = interactables.registerDynamicProp(root, p);
        if (entry && collectedSet.has(p.id) && (p.type === 'pickup' || p.consumeOnRead)) {
          entry.collected = true;
          root.visible = false;
        }
        loadedCount++;
      }

      if (loadedCount > 0) {
        console.info(`[PropManager] Spawned ${loadedCount} chapter-${chapterId} props.`);
      }
      return loadedCount;
    }
  };

  /* =========================================================================
     9C. MOBILE-FRIENDLY POOLED NPC & TRAFFIC MANAGER
     - Fixed object pool: ZERO runtime create/destroy lag spikes on mobile.
     - Teleports entities >68m away back onto road/sidewalk lanes 44-56m away.
     - Pauses NPC AnimationMixers beyond 35m and brakes cars before the player.
     ========================================================================= */
  const AmbientTrafficManager = {
    npcs: [],
    cars: [],
    active: false,

    // Exact map.py road/sidewalk lanes in Three.js coordinates (X = X, Z = -BlenderY)
    CAR_LANES: [
      { axis: 'x', fixed:  2.5, dir:  1, min: -94, max: 94 },
      { axis: 'x', fixed: -2.5, dir: -1, min: -94, max: 94 },
      { axis: 'z', fixed:  2.5, dir: -1, min: -94, max: 94 },
      { axis: 'z', fixed: -2.5, dir:  1, min: -94, max: 94 },
      { axis: 'x', fixed:  93.0, dir:  1, min: -94, max: 94 },
      { axis: 'x', fixed: -93.0, dir: -1, min: -94, max: 94 },
      { axis: 'z', fixed:  93.0, dir: -1, min: -94, max: 94 },
      { axis: 'z', fixed: -93.0, dir:  1, min: -94, max: 94 }
    ],

    NPC_LANES: [
      { axis: 'x', fixed:  6.0, dir:  1, min: -86, max: 86 },
      { axis: 'x', fixed: -6.0, dir: -1, min: -86, max: 86 },
      { axis: 'z', fixed:  6.0, dir:  1, min: -86, max: 86 },
      { axis: 'z', fixed: -6.0, dir: -1, min: -86, max: 86 },
      { axis: 'x', fixed:  87.0, dir: -1, min: -86, max: 86 },
      { axis: 'x', fixed: -87.0, dir:  1, min: -86, max: 86 }
    ],

    getPoolLimits() {
      const crowd = SaveStore.meta.settings.crowdMode || 'auto';
      const gfx = SaveStore.meta.settings.graphics || 'high';
      const isMobile = ('ontouchstart' in window) || window.innerWidth <= 900;

      if (crowd === 'off') return { maxNpcs: 0, maxCars: 0 };
      if (crowd === 'low' || gfx === 'low') return { maxNpcs: 2, maxCars: 1 };
      if (gfx === 'medium' || isMobile) return { maxNpcs: 3, maxCars: 2 };
      return { maxNpcs: 6, maxCars: 3 };
    },

    pickNearbyLane(lanes, playerPos) {
      if (!playerPos || !lanes || lanes.length === 0) return lanes[0];
      // Prefer lanes whose perpendicular distance from player is within visible street radius
      const nearby = lanes.filter((l) => {
        const perp = l.axis === 'x' ? Math.abs(playerPos.z - l.fixed) : Math.abs(playerPos.x - l.fixed);
        return perp <= 54.0;
      });
      const pool = nearby.length > 0 ? nearby : lanes;
      return pool[Math.floor(Math.random() * pool.length)];
    },

    placeOnLane(entity, lane, playerPos, preferRingRadius = true) {
      entity.lane = lane;
      let along;
      if (preferRingRadius && playerPos) {
        const playerAlong = lane.axis === 'x' ? playerPos.x : playerPos.z;
        const offset = (22 + Math.random() * 24) * (Math.random() > 0.5 ? 1 : -1);
        along = WasmBridge.clamp(playerAlong + offset, lane.min, lane.max);
      } else {
        along = lane.min + Math.random() * (lane.max - lane.min);
      }

      if (lane.axis === 'x') {
        entity.root.position.set(along, entity.baseY, lane.fixed);
        entity.root.rotation.y = lane.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      } else {
        entity.root.position.set(lane.fixed, entity.baseY, along);
        entity.root.rotation.y = lane.dir > 0 ? 0 : Math.PI;
      }
    },

    async initForScene(scene, playerPos) {
      this.clear(scene);
      const { maxNpcs, maxCars } = this.getPoolLimits();
      if (!scene || (maxNpcs === 0 && maxCars === 0)) return;

      const manAmb = (AssetManager.assetsManifest && AssetManager.assetsManifest.ambient) || {};
      const cfgAmb = (AssetManager.config && AssetManager.config.ambient) || {};
      const npcFiles = (Array.isArray(manAmb.npcs) && manAmb.npcs.length)
        ? manAmb.npcs
        : (Array.isArray(cfgAmb.npcs) ? cfgAmb.npcs : []);
      const carFiles = (Array.isArray(manAmb.cars) && manAmb.cars.length)
        ? manAmb.cars
        : (Array.isArray(cfgAmb.cars) ? cfgAmb.cars : []);
      if (npcFiles.length === 0 && carFiles.length === 0) return;

      // Warm up Cache API once per unique GLB so spawning multiple pool instances never re-downloads
      const uniqueFiles = Array.from(new Set([...npcFiles, ...carFiles]));
      for (let i = 0; i < uniqueFiles.length; i++) {
        try {
          const warmed = await AssetManager.getCachedAssetUrl(uniqueFiles[i], true);
          if (warmed && warmed.revoke && warmed.url) URL.revokeObjectURL(warmed.url);
        } catch (warmErr) {
          console.warn(`[AmbientTraffic] Could not fetch ${uniqueFiles[i]}:`, warmErr);
        }
      }

      // Load pooled street NPCs
      for (let i = 0; i < maxNpcs && npcFiles.length > 0; i++) {
        const file = npcFiles[i % npcFiles.length];
        try {
          const { root, animTarget, animations } = await ModelManager.loadExternalModel(file, {
            autoFit: true,
            targetHeight: 1.78,
            castShadow: false,
            receiveShadow: true
          }, true);

          let mixer = null;
          if (animations && animations.length > 0) {
            mixer = new THREE.AnimationMixer(animTarget || root);
            const walkClip = animations.find((c) => {
              const n = c.name.toLowerCase();
              return n.includes('walk') || n.includes('move');
            }) || animations[0];
            mixer.clipAction(walkClip).play();
          }

          const entity = {
            root,
            mixer,
            baseY: 0.05,
            speed: 1.35 + Math.random() * 0.45,
            lane: null
          };
          this.placeOnLane(entity, this.pickNearbyLane(this.NPC_LANES, playerPos), playerPos, true);
          scene.add(root);
          this.npcs.push(entity);
        } catch (err) {
          console.warn(`[AmbientTraffic] Skipped NPC ${file}:`, err);
        }
      }

      // Load pooled street cars
      for (let i = 0; i < maxCars && carFiles.length > 0; i++) {
        const file = carFiles[i % carFiles.length];
        try {
          const { root } = await ModelManager.loadExternalModel(file, {
            autoFit: true,
            targetSize: 4.4,
            autoGround: true,
            centerXZ: true,
            castShadow: false,
            receiveShadow: true
          }, false);

          const entity = {
            root,
            baseY: 0.0,
            maxSpeed: 8.5 + Math.random() * 3.0,
            currentSpeed: 6.0,
            lane: null
          };
          this.placeOnLane(entity, this.pickNearbyLane(this.CAR_LANES, playerPos), playerPos, true);
          scene.add(root);
          this.cars.push(entity);
        } catch (err) {
          console.warn(`[AmbientTraffic] Skipped Car ${file}:`, err);
        }
      }

      this.active = this.npcs.length > 0 || this.cars.length > 0;
      if (this.active) {
        console.info(`[AmbientTraffic] Active pool -> NPCs: ${this.npcs.length}, Cars: ${this.cars.length}`);
      }
    },

    update(dt, playerPos) {
      if (!this.active || !playerPos) return;
      const recycleDist = 78.0;
      const animLodDist = 38.0;

      for (let i = 0; i < this.npcs.length; i++) {
        const npc = this.npcs[i];
        const lane = npc.lane;
        if (!lane) continue;

        if (lane.axis === 'x') npc.root.position.x += lane.dir * npc.speed * dt;
        else npc.root.position.z += lane.dir * npc.speed * dt;

        const dist = WasmBridge.dist2d(npc.root.position.x, npc.root.position.z, playerPos.x, playerPos.z);
        const along = lane.axis === 'x' ? npc.root.position.x : npc.root.position.z;

        if (dist > recycleDist || along < lane.min || along > lane.max) {
          const nextLane = this.pickNearbyLane(this.NPC_LANES, playerPos);
          this.placeOnLane(npc, nextLane, playerPos, true);
        } else if (npc.mixer && dist <= animLodDist) {
          npc.mixer.update(dt);
        }
      }

      for (let i = 0; i < this.cars.length; i++) {
        const car = this.cars[i];
        const lane = car.lane;
        if (!lane) continue;

        const dx = playerPos.x - car.root.position.x;
        const dz = playerPos.z - car.root.position.z;
        const fwdDot = lane.axis === 'x' ? dx * lane.dir : dz * lane.dir;
        const sideDist = lane.axis === 'x' ? Math.abs(dz) : Math.abs(dx);
        const playerBlocking = fwdDot > 0 && fwdDot < 5.5 && sideDist < 2.2;

        const targetSpd = playerBlocking ? 0 : car.maxSpeed;
        car.currentSpeed = WasmBridge.lerp(car.currentSpeed, targetSpd, WasmBridge.clamp(dt * 6.0, 0, 1));

        if (lane.axis === 'x') car.root.position.x += lane.dir * car.currentSpeed * dt;
        else car.root.position.z += lane.dir * car.currentSpeed * dt;

        const dist = WasmBridge.dist2d(car.root.position.x, car.root.position.z, playerPos.x, playerPos.z);
        const along = lane.axis === 'x' ? car.root.position.x : car.root.position.z;

        if (dist > recycleDist || along < lane.min || along > lane.max) {
          const nextLane = this.pickNearbyLane(this.CAR_LANES, playerPos);
          this.placeOnLane(car, nextLane, playerPos, true);
          car.currentSpeed = car.maxSpeed * 0.7;
        }
      }
    }
  };

  /* =========================================================================
     10. AUDIO ENGINE (Tone.js — Soft, Clean, Zero Harsh Wind/Sawtooth Buzz)
     - Replaced harsh wind noise & sawtooth drone with a subtle warm sine pad
       (-40 dB) plus crisp low-fatigue UI, door, phone, and mission SFX.
     ========================================================================= */
  const HorrorAudio = {
    enabled: false,
    initialized: false,
    masterGain: null,
    padOsc1: null,
    padOsc2: null,
    uiSynth: null,
    doorSynth: null,
    ringSynth: null,
    fxSynth: null,
    ringInterval: null,

    async ensureReady(autoEnable = false) {
      try {
        if (!this.initialized) {
          await Tone.start();
          this.setupNodes();
          this.initialized = true;
        }
        if (Tone.context.state !== 'running') await Tone.start();
        if (autoEnable && !this.enabled) {
          this.enabled = true;
          this.updateVolume();
          this.updateToggleUI();
          this.padOsc1.start();
          this.padOsc2.start();
        }
      } catch (_) {}
    },

    async toggle() {
      try {
        await this.ensureReady(false);
        this.enabled = !this.enabled;
        this.updateVolume();
        this.updateToggleUI();

        if (this.enabled) {
          this.padOsc1.start();
          this.padOsc2.start();
          this.playClickSFX();
        } else {
          this.padOsc1.stop();
          this.padOsc2.stop();
          this.stopPhoneRing();
        }
      } catch (_) {}
    },

    setupNodes() {
      this.masterGain = new Tone.Gain((SaveStore.meta.settings.volume / 100) * 0.75).toDestination();
      const rev = new Tone.Reverb({ decay: 3.5, wet: 0.28 }).connect(this.masterGain);
      const warmFilter = new Tone.Filter(120, "lowpass").connect(rev);

      // Ultra-soft warm sine atmosphere (no harsh wind static or sawtooth buzz)
      this.padOsc1 = new Tone.Oscillator({ frequency: 55, type: "sine", volume: -40 }).connect(warmFilter);
      this.padOsc2 = new Tone.Oscillator({ frequency: 82.4, type: "sine", volume: -44 }).connect(warmFilter);

      this.fxSynth = new Tone.Synth({
        oscillator: { type: "sine" },
        envelope: { attack: 0.04, decay: 0.8, sustain: 0.08, release: 1.2 },
        volume: -22
      }).connect(rev);

      this.uiSynth = new Tone.Synth({
        oscillator: { type: "sine" },
        envelope: { attack: 0.004, decay: 0.06, sustain: 0, release: 0.05 },
        volume: -20
      }).connect(this.masterGain);

      this.doorSynth = new Tone.Synth({
        oscillator: { type: "triangle" },
        envelope: { attack: 0.015, decay: 0.14, sustain: 0, release: 0.10 },
        volume: -18
      }).connect(rev);

      this.ringSynth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "sine" },
        envelope: { attack: 0.015, decay: 0.12, sustain: 0.2, release: 0.12 },
        volume: -16
      }).connect(this.masterGain);
    },

    updateVolume() {
      if (this.masterGain) {
        const target = this.enabled ? (SaveStore.meta.settings.volume / 100) * 0.75 : 0;
        this.masterGain.gain.rampTo(target, 0.15);
      }
    },

    startPhoneRing() {
      this.stopPhoneRing();
      if (!this.enabled || !this.ringSynth) return;
      const burst = () => {
        if (!this.enabled || !this.ringSynth) return;
        try {
          const t = Tone.now();
          this.ringSynth.triggerAttackRelease(["E5", "G#5"], "16n", t);
          this.ringSynth.triggerAttackRelease(["E5", "G#5"], "16n", t + 0.18);
        } catch (_) {}
      };
      burst();
      this.ringInterval = setInterval(burst, 2400);
    },

    stopPhoneRing() {
      if (this.ringInterval) {
        clearInterval(this.ringInterval);
        this.ringInterval = null;
      }
    },

    playClickSFX() {
      if (this.enabled && this.uiSynth) try { this.uiSynth.triggerAttackRelease("D4", "32n"); } catch (_) {}
    },
    playDoorSFX(isOpen = true) {
      if (this.enabled && this.doorSynth) try {
        const t = Tone.now();
        this.doorSynth.triggerAttackRelease(isOpen ? "A2" : "G2", "16n", t);
        this.doorSynth.triggerAttackRelease(isOpen ? "C3" : "E2", "16n", t + 0.07);
      } catch (_) {}
    },
    playPickupBeep() {
      if (this.enabled && this.uiSynth) try {
        const t = Tone.now();
        this.uiSynth.triggerAttackRelease("G5", "32n", t);
        this.uiSynth.triggerAttackRelease("C6", "16n", t + 0.08);
      } catch (_) {}
    },
    playLockSFX() {
      if (this.enabled && this.uiSynth) try {
        const t = Tone.now();
        this.uiSynth.triggerAttackRelease("A2", "16n", t);
        this.uiSynth.triggerAttackRelease("G#2", "16n", t + 0.08);
      } catch (_) {}
    },
    playStartBoomSFX() {
      if (this.enabled && this.fxSynth) try { this.fxSynth.triggerAttackRelease("C2", "2n"); } catch (_) {}
    },
    playMissionFailedSFX() {
      this.stopPhoneRing();
      if (this.enabled && this.fxSynth) try {
        const t = Tone.now();
        this.fxSynth.triggerAttackRelease("Eb2", "4n", t);
        this.fxSynth.triggerAttackRelease("C2", "2n", t + 0.24);
      } catch (_) {}
    },
    playMissionPassedSFX() {
      if (this.enabled && this.ringSynth) try {
        const t = Tone.now();
        this.ringSynth.triggerAttackRelease(["C4", "E4", "G4"], "4n", t);
        this.ringSynth.triggerAttackRelease(["C5", "E5", "G5"], "2n", t + 0.22);
      } catch (_) {}
    },

    updateToggleUI() {
      const btn = document.getElementById('btn-audio-toggle');
      const iconOff = document.getElementById('icon-sound-off');
      const iconOn = document.getElementById('icon-sound-on');
      if (btn) btn.classList.toggle('active', this.enabled);
      if (iconOff) iconOff.classList.toggle('hidden', this.enabled);
      if (iconOn) iconOn.classList.toggle('hidden', !this.enabled);
    }
  };

  /* =========================================================================
     11. CLEAN TACTICAL LOBBY STAGE (360-Degree Character Showcase)
     ========================================================================= */
  const LobbyStage = {
    renderer: null,
    scene: null,
    camera: null,
    keyLight: null,
    charRoot: null,
    charAnim: null,
    characterLoaded: false,
    targetYaw: 0,
    currentYaw: 0,
    targetPitch: 0.06,
    currentPitch: 0.06,

    getEffectiveDPR() {
      const g = SaveStore.meta.settings.graphics;
      if (g === 'low') return Math.min(window.devicePixelRatio || 1, 1.0) * 0.75;
      if (g === 'medium') return Math.min(window.devicePixelRatio || 1, 1.35);
      return Math.min(window.devicePixelRatio || 1, 2.0);
    },

    init() {
      const canvas = document.getElementById('three-3d-canvas');
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance'
      });
      this.renderer.setPixelRatio(this.getEffectiveDPR());
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.1;

      ModelManager.initLoader();

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(0x090b0f, 0.045);

      this.camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 80);
      this.camera.position.set(0, 1.55, 4.8);

      this.scene.add(new THREE.HemisphereLight(0xdbeafe, 0x0f172a, 0.85));

      this.keyLight = new THREE.DirectionalLight(0xfff3dc, 1.35);
      this.keyLight.position.set(3.5, 6.5, 4.5);
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(1024, 1024);
      this.scene.add(this.keyLight);

      const rimLight = new THREE.DirectionalLight(0xe6a82e, 0.85);
      rimLight.position.set(-4, 4, -4);
      this.scene.add(rimLight);

      const podium = new THREE.Mesh(
        new THREE.CylinderGeometry(1.15, 1.32, 0.1, 48),
        new THREE.MeshStandardMaterial({ color: 0x11151e, roughness: 0.78, metalness: 0.25 })
      );
      podium.position.y = -0.05;
      podium.receiveShadow = true;
      this.scene.add(podium);

      const podiumRing = new THREE.Mesh(
        new THREE.RingGeometry(1.16, 1.2, 64),
        new THREE.MeshBasicMaterial({ color: 0xe6a82e, transparent: true, opacity: 0.45, side: THREE.DoubleSide })
      );
      podiumRing.rotation.x = -Math.PI / 2;
      podiumRing.position.y = 0.004;
      this.scene.add(podiumRing);

      this.charRoot = new THREE.Group();
      this.scene.add(this.charRoot);
    },

    clearCharacter() {
      this.characterLoaded = false;
      this.charAnim = null;
      if (this.charRoot) {
        while (this.charRoot.children.length) this.charRoot.remove(this.charRoot.children[0]);
      }
      const hintEl = document.getElementById('hud-char-hint');
      if (hintEl) hintEl.textContent = "DOWNLOAD ASSETS TO LOAD CHARACTER";
    },

    async loadLobbyCharacter() {
      const hintEl = document.getElementById('hud-char-hint');
      try {
        const customAnims = (AssetManager.config && AssetManager.config.animations) || {};
        const { root, animTarget, animations } = await ModelManager.loadModel('character', {
          autoFit: true,
          targetHeight: 1.85,
          castShadow: true,
          receiveShadow: true
        }, true);

        while (this.charRoot.children.length) this.charRoot.remove(this.charRoot.children[0]);
        this.charRoot.add(root);
        this.charAnim = new AnimationController(animTarget || root, animations, customAnims);
        this.characterLoaded = true;
        if (hintEl) hintEl.textContent = "DRAG TO ROTATE 360°";
      } catch (err) {
        console.warn("Lobby character.glb not loaded:", err);
        this.characterLoaded = false;
        this.charAnim = null;
        while (this.charRoot.children.length) this.charRoot.remove(this.charRoot.children[0]);
        if (hintEl) hintEl.textContent = "CHARACTER.GLB NOT LOADED";
      }
    },

    applyGraphics() {
      const gfx = SaveStore.meta.settings.graphics;
      if (this.renderer) {
        this.renderer.setPixelRatio(this.getEffectiveDPR());
        this.renderer.shadowMap.enabled = gfx !== 'low';
      }
      if (this.keyLight) this.keyLight.castShadow = gfx !== 'low';
    },

    resize() {
      if (this.renderer) this.renderer.setSize(window.innerWidth, window.innerHeight);
      if (this.camera) {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
      }
    },

    update(dt) {
      if (!this.renderer || !this.scene || !this.camera) return;
      if (this.charAnim) this.charAnim.update(dt);

      const step = WasmBridge.clamp(dt * 8, 0, 1);
      this.currentYaw = WasmBridge.lerp(this.currentYaw, this.targetYaw, step);
      this.currentPitch = WasmBridge.lerp(this.currentPitch, this.targetPitch, step);

      const dist = window.innerWidth < 768 ? 5.2 : 4.5;
      this.camera.position.set(
        Math.sin(this.currentYaw) * dist,
        1.25 + this.currentPitch * 1.8,
        Math.cos(this.currentYaw) * dist
      );
      this.camera.lookAt(0, 1.0, 0);
      this.renderer.render(this.scene, this.camera);
    }
  };

  // Export clean modular API for File 2 (`js/gameplay.js`)
  global.EngineCore = {
    CONFIG,
    DEFAULT_ANIMATION_BLOCKS,
    INTERACTION_BEHAVIORS,
    PointerLockManager,
    WasmBridge,
    AnimationController,
    SaveStore,
    UIUtils,
    AssetManager,
    ModelManager,
    InteractableManager,
    PropManager,
    AmbientTrafficManager,
    HorrorAudio,
    LobbyStage
  };
})(window);

(function (global) {
  'use strict';

  /* =========================================================================
     1. CORE CONFIG & MODEL REGISTRY
     - Single remote config (`game-config.json`) replaces manifest.json +
       separate per-chapter script.json files.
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
    CACHE_BASE_NAME: "tum-base-assets-v6",
    STORAGE_KEY: "tum_cid_aditya_save_v6",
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
      "COL_":      "collider",
      "COLLIDER_": "collider"
    }
  };

  /* =========================================================================
     2. MODULAR ANIMATION REGISTRY (1 BLOCK = 1 ANIMATION)
     - Canonical keys match Blender exports directly:
       `idle`, `move` (WASD), `run` (R), `crouch` (C), `jump` (SPACE).
     - Legacy aliases (`walk` -> `move`, `sprint` -> `run`) are also normalized
       automatically so existing JSON configs continue working seamlessly.
     ========================================================================= */
  const DEFAULT_ANIMATION_BLOCKS = {
    idle:           { aliases: ["idle", "stand"],          loop: true,  fade: 0.16, speed: 1.0, duration: 0,    lockMovement: false },
    move:           { aliases: ["move", "walk"],           loop: true,  fade: 0.15, speed: 1.0, duration: 0,    lockMovement: false },
    run:            { aliases: ["run", "sprint"],          loop: true,  fade: 0.14, speed: 1.0, duration: 0,    lockMovement: false },
    crouch:         { aliases: ["crouch", "sneak"],        loop: true,  fade: 0.16, speed: 1.0, duration: 0,    lockMovement: false },
    jump:           { aliases: ["jump"],                   loop: false, fade: 0.10, speed: 1.0, duration: 0.55, lockMovement: false },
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

    /**
     * Resolves player circle vs AABB colliders (2-pass smooth wall sliding).
     * Running 2 passes ensures the character never clips into 90-degree corners
     * where two hedges or walls meet.
     */
    resolvePlayerColliders(px, pz, radius, colliderBoxes = []) {
      let x = px;
      let z = pz;
      const rSq = radius * radius;

      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < colliderBoxes.length; i++) {
          const box = colliderBoxes[i];
          if (!box || box.disabled) continue;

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
    }
  };

  /* =========================================================================
     5. MODULAR ANIMATION CONTROLLER (1 Block = 1 Blender Animation)
     - Auto-discovers every clip exported in `character.glb` by exact name.
     - Maps `move` (WASD) and `run` (R) distinctly with deduplicated crossfades.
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

      // 2. Bind standard gameplay blocks (`idle`, `move`, `run`, `crouch`, `jump`...) + JSON overrides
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
     6. SAVE STORE & UI UTILITIES
     ========================================================================= */
  const DEFAULT_METADATA = {
    completedStory: 0,
    selectedStory: 1,
    installedBaseVersion: null,
    settings: {
      graphics: "high",
      fpsCap: 60,
      volume: 75,
      touchMode: "auto"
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
    }
  };

  const UIUtils = {
    toastTimer: null,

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

    sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
  };

  /* =========================================================================
     7. UNIFIED ASSET MANAGER (Single `game-config.json` + 2-Model Cache)
     Resolves the latest GitHub commit SHA so jsDelivr NEVER serves stale
     `@main` cached files after pushing new `character.glb` or `map.glb`.
     ========================================================================= */
  const AssetManager = {
    config: null,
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
      const cleanRel = relPath.replace(/^\/+/, '');
      const base = this.activeBaseUrl || CONFIG.RAW_FALLBACK_BASE_URL;
      const url = `${base}/${cleanRel}`;
      return bustBrowserCache ? `${url}?t=${Date.now()}` : url;
    },

    getCandidateUrls(relPath) {
      const cleanRel = relPath.replace(/^\/+/, '');
      const candidates = [];
      if (this.localConfigLoaded) {
        try {
          const localUrl = new URL(`../${cleanRel}`, window.location.href).href;
          candidates.push(localUrl);
        } catch (_) {}
      }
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

    async loadGameConfig() {
      const cdnEl = document.getElementById('hud-cdn-status');
      const assetEl = document.getElementById('asset-manifest-state');
      if (cdnEl) cdnEl.textContent = "CDN: SYNCING";
      if (assetEl) assetEl.textContent = "Syncing...";

      this.localConfigLoaded = false;
      try {
        let data = null;
        let localLoaded = false;
        const isLocalHost = window.location.protocol === 'file:' ||
          ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
        if (isLocalHost) {
          const localCandidates = ['./game-config.json', '../game-config.json'];
          for (const rel of localCandidates) {
            try {
              const lr = await fetch(`${rel}?t=${Date.now()}`, { cache: 'no-store' });
              if (lr.ok) {
                const lj = await lr.json();
                if (lj && Array.isArray(lj.chapters)) {
                  data = lj;
                  localLoaded = true;
                  break;
                }
              }
            } catch (_) {}
          }
        }
        if (!data) {
          await this.resolveLatestBaseUrl();
          const res = await this.fetchFreshWithFallback(CONFIG.CONFIG_FILENAME);
          data = await res.json();
        }
        if (!data || !Array.isArray(data.chapters)) {
          throw new Error("Invalid game-config.json format (missing chapters array)");
        }
        this.localConfigLoaded = localLoaded;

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
          ignoreMapColliders: Array.isArray(data.ignoreMapColliders) ? data.ignoreMapColliders : [],
          hiddenMapNodes: Array.isArray(data.hiddenMapNodes) ? data.hiddenMapNodes : [],
          groundZones: Array.isArray(data.groundZones) ? data.groundZones : [],
          interactables: Array.isArray(data.interactables) ? data.interactables : [],
          chapters
        };

        this.status = "LIVE";
        const shortSha = localLoaded ? " LOCAL" : (this.resolvedCommit ? ` @${this.resolvedCommit.slice(0, 7)}` : " RAW");
        if (cdnEl) cdnEl.textContent = localLoaded ? `CDN: LOCAL (v${this.config.version})` : `CDN: LIVE${shortSha}`;
        if (assetEl) assetEl.textContent = `Live (v${this.config.version}${shortSha})`;
      } catch (err) {
        console.warn("game-config.json sync failed:", err);
        this.config = null;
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

        const files = [...this.getBaseModelFiles()];
        if (this.config.wasmModule) files.push(this.config.wasmModule);

        const totalFiles = Math.max(1, files.length);
        const spanPerFile = 85 / totalFiles;

        for (let i = 0; i < files.length; i++) {
          const rel = files[i];
          const filename = rel.split('/').pop();
          const basePct = 10 + i * spanPerFile;
          setProgress(basePct, `Connecting ${filename}...`);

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
              await cache.put(this.getCacheKey(rel), cacheResp);
            } catch (cacheErr) {
              console.warn(`[AssetManager] Cache store skipped for ${filename}:`, cacheErr);
            }
          }
        }

        SaveStore.meta.installedBaseVersion = this.config.baseModels.version;
        SaveStore.save();

        setProgress(100, "Assets ready");
        await UIUtils.sleep(160);
        await LobbyStage.loadLobbyCharacter();
        UIUtils.showToast("Fresh 3D assets cached");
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
      await this.safeCacheDelete("tum-base-assets-v5");
      SaveStore.meta.installedBaseVersion = null;
      SaveStore.save();
      LobbyStage.clearCharacter();
      this.updateStorageEstimate();
      UIUtils.showToast("Asset cache cleared");
    },

    async getModelBlobUrl(modelKey) {
      const entry = CONFIG.MODEL_REGISTRY[modelKey];
      if (!entry) return { url: null, revoke: false };

      let relPath = entry.file;
      const configuredFiles = this.getBaseModelFiles();
      const matched = configuredFiles.find((f) => f.endsWith(`/${modelKey}.glb`) || f === `${modelKey}.glb`);
      if (matched) relPath = matched;

      try {
        const cache = await this.safeCacheOpen(CONFIG.CACHE_BASE_NAME);
        if (cache) {
          const cachedResp = await cache.match(this.getCacheKey(relPath));
          if (cachedResp) return { url: URL.createObjectURL(await cachedResp.blob()), revoke: true };
        }
      } catch (_) {}

      return { url: this.buildRemoteUrl(relPath, true), revoke: false };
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
     JSON transforms, embedded light capping, and `COL_`/`COLLIDER_` extraction.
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

    /**
     * Accurately computes the rendered world-space bounding box of SkinnedMesh
     * rigs in Three.js r128 (explicitly refreshes attached bindMatrixInverse so
     * re-measuring after wrapper scaling is 100% exact).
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
          // NEVER overwrite obj.bindMatrix — GLTFLoader preserves the rig's true bind pose.
          // root.updateMatrixWorld(true) already updates bindMatrixInverse safely.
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
     * Wraps a rigged character in a protected parent Group, evaluates idle
     * frame 0 before measuring true skinned height, scales cleanly to exact
     * targetHeight (default 1.82m), and grounds feet at Y = 0.0.
     */
    normalizeCharacterRig(rawScene, animations = [], props = {}) {
      const wrapper = new THREE.Group();
      wrapper.name = "NormalizedCharacterRoot";
      wrapper.add(rawScene);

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

    extractColliders(mapRoot) {
      const colliders = [];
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
        const b = new THREE.Box3().setFromObject(node);
        if (b.isEmpty()) return;

        const isFloor = upper.startsWith("COL_FLOOR") || upper.startsWith("COLLIDER_FLOOR") || b.max.y <= 0.25;
        if (isFloor) return;

        // Overhead geometry (roof slabs, door heads/lintels) sits well above the
        // player's head and must not block the 2D ground collision grid — otherwise
        // house interiors (e.g. Dr. Meera's clinic) become unreachable.
        const isOverhead = b.min.y >= 2.2;
        if (isOverhead) return;

        colliders.push({
          id: node.name || `col_${colliders.length}`,
          minX: b.min.x,
          maxX: b.max.x,
          minZ: b.min.z,
          maxZ: b.max.z,
          disabled: false
        });
      });

      console.info(`[ModelManager] Indexed ${colliders.length} active wall colliders (all hidden).`);
      return colliders;
    }
  };

  /* =========================================================================
     9. MODULAR INTERACTABLE MANAGER (Doors, Drawers, Switches, Pickups, Clues)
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
            HorrorAudio.playPickupBeep();
            return { ok: true, consumeMainHand: Boolean(entry.consumeKey), event: 'unlock', id: entry.id, message: `Unlocked ${entry.label}` };
          }
          HorrorAudio.playLockSFX();
          return { ok: false, event: 'locked', id: entry.id, message: entry.lockedMessage || `${entry.label} is locked` };
        }
        entry.isOpen = !entry.isOpen;
        entry.targetProgress = entry.isOpen ? 1 : 0;
        HorrorAudio.playClickSFX();
        return { ok: true, event: entry.isOpen ? 'door_open' : 'door_close', id: entry.id, message: `${entry.isOpen ? 'Opened' : 'Closed'} ${entry.label}` };
      },
      onAnimate(entry) {
        const axis = entry.axis || 'y';
        const angleRad = ((entry.openAngle !== undefined ? entry.openAngle : 95) * Math.PI) / 180;
        const openSign = entry.openSign !== undefined ? entry.openSign : 1;
        entry.node.rotation[axis] = entry.baseRot[axis] + openSign * angleRad * entry.progress;
        if (Array.isArray(entry.extraNodes)) {
          entry.extraNodes.forEach((ex) => {
            const exAxis = ex.axis || axis;
            const exSign = ex.openSign !== undefined ? ex.openSign : 1;
            ex.node.rotation[exAxis] = ex.baseRot[exAxis] + exSign * angleRad * entry.progress;
          });
        }
        if (entry.colliderRef) entry.colliderRef.disabled = entry.progress > 0.6;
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
            HorrorAudio.playPickupBeep();
            return { ok: true, consumeMainHand: Boolean(entry.consumeKey), event: 'unlock', id: entry.id, message: `Unlocked ${entry.label}` };
          }
          HorrorAudio.playLockSFX();
          return { ok: false, event: 'locked', id: entry.id, message: entry.lockedMessage || `${entry.label} is locked` };
        }
        entry.isOpen = !entry.isOpen;
        entry.targetProgress = entry.isOpen ? 1 : 0;
        HorrorAudio.playClickSFX();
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
          itemData: entry.itemData || { id: entry.id, name: entry.label, type: entry.itemType || 'item', description: entry.description || '' }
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
          content: entry.content || entry.description || ''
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

    bindFromMapAndJSON(mapRoot, jsonList = [], colliders = []) {
      this.clear();
      if (!mapRoot) return;

      const jsonByMesh = new Map();
      (jsonList || []).forEach((cfg) => {
        if (cfg && cfg.meshName) jsonByMesh.set(cfg.meshName, cfg);
      });

      const prefixEntries = Object.entries(CONFIG.INTERACTABLE_PREFIXES);

      mapRoot.traverse((node) => {
        if (!node.name) return;

        const jsonCfg = jsonByMesh.get(node.name) || null;
        let detectedType = jsonCfg ? jsonCfg.type : null;

        if (!detectedType) {
          const upper = node.name.toUpperCase();
          // Skip mesh children of an already bound interactable assembly
          // (e.g. `Door_Main_Front_Mesh004` inside `Door_Main_Front`).
          let ancestor = node.parent;
          let nestedInBound = false;
          while (ancestor) {
            const ancestorName = ancestor.name || '';
            if (ancestorName) {
              const aUpper = ancestorName.toUpperCase();
              if (jsonByMesh.has(ancestorName)) { nestedInBound = true; break; }
              if (prefixEntries.some(([p]) => aUpper.startsWith(p)) && upper.startsWith(aUpper + '_')) { nestedInBound = true; break; }
            }
            ancestor = ancestor.parent;
          }
          if (nestedInBound) return;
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
          node.name.replace(/^(DOOR|DRAWER|SWITCH|PICKUP|CLUE)_/i, '').replace(/_/g, ' ');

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
          openAngle: jsonCfg && jsonCfg.openAngle,
          slideDistance: jsonCfg && jsonCfg.slideDistance,
          toggleAngle: jsonCfg && jsonCfg.toggleAngle,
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
          colliderRef: null
        };

        if (detectedType === 'door' && colliders.length) {
          const upperMesh = node.name.toUpperCase();
          const col = colliders.find((c) => {
            const cUp = c.id.toUpperCase();
            return cUp === `COL_${upperMesh}` || cUp === `COLLIDER_${upperMesh}`;
          });
          if (col) entry.colliderRef = col;
        }

        this.registerEntry(entry);
      });
    }

    /* --- Virtual config-spawned props (story scenes without map meshes) --- */
    _labelSprite(text, opts = {}) {
      if (!text || typeof document === 'undefined') return null;
      const lines = String(text).split('\n');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const fontSize = 44;
      const padX = 30, padY = 18, lineH = 56;
      const font = `700 ${fontSize}px Rajdhani, "Segoe UI", Arial, sans-serif`;
      ctx.font = font;
      let maxW = 0;
      lines.forEach((l) => { maxW = Math.max(maxW, ctx.measureText(l).width); });
      canvas.width = Math.max(64, Math.ceil(maxW + padX * 2));
      canvas.height = Math.ceil(lines.length * lineH + padY * 2);

      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const r = 16;
      const w = canvas.width, h = canvas.height;
      ctx.beginPath();
      ctx.moveTo(r, 2);
      ctx.lineTo(w - r, 2);
      ctx.quadraticCurveTo(w - 2, 2, w - 2, r);
      ctx.lineTo(w - 2, h - r);
      ctx.quadraticCurveTo(w - 2, h - 2, w - r, h - 2);
      ctx.lineTo(r, h - 2);
      ctx.quadraticCurveTo(2, h - 2, 2, h - r);
      ctx.lineTo(2, r);
      ctx.quadraticCurveTo(2, 2, r, 2);
      ctx.closePath();
      ctx.fillStyle = opts.bg || 'rgba(8, 12, 20, 0.84)';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = opts.border || '#e6a82e';
      ctx.stroke();

      ctx.fillStyle = opts.color || '#ffe0a3';
      lines.forEach((l, i) => {
        ctx.fillText(l, w / 2, padY + i * lineH + lineH / 2 + 2);
      });

      const tex = new THREE.CanvasTexture(canvas);
      tex.minFilter = THREE.LinearFilter;
      if (THREE.sRGBEncoding !== undefined) tex.encoding = THREE.sRGBEncoding;
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: opts.depthTest !== undefined ? opts.depthTest : false,
        depthWrite: false
      });
      const sprite = new THREE.Sprite(mat);
      const scale = (Number(opts.scale) || 1) * 0.0112;
      sprite.scale.set(canvas.width * scale, canvas.height * scale, 1);
      sprite.renderOrder = 30;
      sprite.userData.noRaycast = true;
      return sprite;
    }

    _buildPart(part, defaultColor) {
      if (!part) return null;
      const shape = part.shape || 'box';
      const color = part.color || defaultColor || '#8a8f98';
      const pos = Array.isArray(part.pos) ? part.pos : [part.x || 0, part.y || 0, part.z || 0];

      if (shape === 'label') {
        const sprite = this._labelSprite(part.text || part.label || '', {
          color: part.textColor || part.labelColor || '#ffe0a3',
          border: part.border || '#e6a82e',
          scale: part.scale || 1,
          depthTest: part.depthTest,
          bg: part.bg
        });
        if (!sprite) return null;
        sprite.position.set(pos[0], pos[1], pos[2]);
        return sprite;
      }

      if (shape === 'ring') {
        const inner = part.inner !== undefined ? part.inner : (part.radius || 1) * 0.8;
        const outer = part.outer !== undefined ? part.outer : (part.radius || 1);
        const geo = new THREE.RingGeometry(inner, outer, 36);
        const mat = new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: part.opacity !== undefined ? part.opacity : 0.82,
          depthWrite: false
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -Math.PI / 2;
        if (part.scaleXY) mesh.scale.set(part.scaleXY[0], part.scaleXY[1], 1);
        mesh.position.set(pos[0], pos[1], pos[2]);
        mesh.userData.noRaycast = true;
        mesh.renderOrder = 2;
        return mesh;
      }

      const matOpts = {
        color,
        roughness: part.roughness !== undefined ? part.roughness : 0.82,
        metalness: part.metalness !== undefined ? part.metalness : 0.08
      };
      if (part.emissive) {
        matOpts.emissive = part.emissive;
        matOpts.emissiveIntensity = part.emissiveIntensity !== undefined ? part.emissiveIntensity : 0.75;
      }
      if (part.opacity !== undefined && part.opacity < 1) {
        matOpts.transparent = true;
        matOpts.opacity = part.opacity;
      }
      const mat = new THREE.MeshStandardMaterial(matOpts);
      const rot = Array.isArray(part.rot) ? part.rot.map((d) => (Number(d) * Math.PI) / 180) : [0, 0, 0];
      let mesh;

      if (shape === 'cyl' || shape === 'cone') {
        const radius = part.radius || 0.5;
        const rt = part.radiusTop !== undefined ? part.radiusTop : (shape === 'cone' ? 0.02 : radius);
        const rb = part.radiusBottom !== undefined ? part.radiusBottom : radius;
        const h = part.height || 1;
        const geo = new THREE.CylinderGeometry(rt, part.radiusBottom !== undefined ? part.radiusBottom : rb, h, part.seg || 14);
        mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(pos[0], pos[1], pos[2]);
      } else if (shape === 'sphere' || shape === 'orb') {
        const geo = new THREE.SphereGeometry(part.radius || 0.3, part.seg || 14, part.seg2 || 10);
        mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(pos[0], pos[1], pos[2]);
      } else if (shape === 'octa') {
        const geo = new THREE.OctahedronGeometry(part.radius || 0.24, 0);
        mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(pos[0], pos[1], pos[2]);
      } else {
        const size = part.size || [1, 1, 1];
        const geo = new THREE.BoxGeometry(size[0], size[1], size[2]);
        mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(pos[0], pos[1], pos[2]);
      }
      mesh.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
      if (part.noRaycast) mesh.userData.noRaycast = true;
      return mesh;
    }

    _buildSpawnVisual(cfg, parent) {
      const sp = cfg.spawn || {};
      const type = cfg.type || 'prop';
      const isEntry = type !== 'prop';
      const node = new THREE.Group();
      node.name = `VPROP_${cfg.id || type}`;
      node.position.set(Number(sp.x) || 0, Number(sp.y) || 0, Number(sp.z) || 0);
      node.rotation.y = ((Number(sp.rotY) || 0) * Math.PI) / 180;
      parent.add(node);

      const partList = Array.isArray(sp.parts) ? sp.parts : (sp.shape ? [sp] : []);
      partList.forEach((p) => {
        const child = this._buildPart(p, sp.color);
        if (child) node.add(child);
      });

      // Optional invisible aim-assist box: raycastable but never rendered.
      if (sp.hitbox) {
        const hb = Array.isArray(sp.hitbox) ? { size: sp.hitbox } : sp.hitbox;
        const hsize = Array.isArray(hb.size) ? hb.size : [hb.size, hb.size, hb.size];
        const hpos = Array.isArray(hb.pos) ? hb.pos : [0, 0, 0];
        const hmesh = new THREE.Mesh(
          new THREE.BoxGeometry(Number(hsize[0]) || 1, Number(hsize[1]) || 1, Number(hsize[2]) || 1),
          new THREE.MeshBasicMaterial({ visible: false })
        );
        hmesh.position.set(Number(hpos[0]) || 0, Number(hpos[1]) || 0, Number(hpos[2]) || 0);
        hmesh.userData.hitbox = true;
        hmesh.userData.hitWhenClosed = Boolean(hb.whenClosed);
        node.add(hmesh);
      }

      const hasLabelPart = partList.some((p) => p && p.shape === 'label');
      const labelText = sp.label === false
        ? null
        : (typeof sp.label === 'string' ? sp.label : (isEntry ? cfg.label : null));
      if (labelText && !hasLabelPart) {
        const sprite = this._labelSprite(labelText, {
          color: sp.labelColor || '#ffe0a3',
          border: sp.labelBorder || '#e6a82e',
          scale: sp.labelScale || (type === 'inspect' || type === 'pickup' ? 0.78 : 0.95)
        });
        if (sprite) {
          sprite.position.set(0, sp.labelY !== undefined ? sp.labelY : 2.2, 0);
          node.add(sprite);
        }
      }
      return node;
    }

    bindVirtualProps(parent, jsonList = [], colliders = []) {
      if (!parent) return;
      const virtualList = (jsonList || []).filter((cfg) => cfg && cfg.spawn && typeof cfg.spawn === 'object');

      virtualList.forEach((cfg) => {
        const sp = cfg.spawn;
        const type = cfg.type || 'prop';
        const x = Number(sp.x) || 0, y = Number(sp.y) || 0, z = Number(sp.z) || 0;

        // Collider (shared by doors and solid props)
        let collider = null;
        if (sp.collider) {
          const cs = Array.isArray(sp.collider) ? { offset: [0, 0], size: sp.collider } : sp.collider;
          const ox = (cs.offset && Number(cs.offset[0])) || 0;
          const oz = (cs.offset && Number(cs.offset[1])) || 0;
          const cw = (cs.size && Number(cs.size[0])) || 1;
          const cd = (cs.size && Number(cs.size[1])) || 1;
          const cx = x + ox, cz = z + oz;
          collider = {
            id: `COL_VIRT_${cfg.id || 'prop'}`,
            minX: cx - cw / 2,
            maxX: cx + cw / 2,
            minZ: cz - cd / 2,
            maxZ: cz + cd / 2,
            disabled: false
          };
          colliders.push(collider);
        }

        // Non-interactive decorative / solid prop
        if (!INTERACTION_BEHAVIORS[type]) {
          this._buildSpawnVisual(cfg, parent);
          return;
        }

        let node;
        let extraNodes = [];
        let extraRaycast = [];
        let openSign = 1;
        let axis = cfg.axis;

        if (type === 'door' && Array.isArray(sp.panels) && sp.panels.length) {
          const makePanel = (p) => {
            const pivot = new THREE.Group();
            pivot.position.set(Number(p.hinge[0]), p.hinge[1] !== undefined ? Number(p.hinge[1]) : y, Number(p.hinge[2]));
            pivot.rotation.y = ((Number(p.rotY) || 0) * Math.PI) / 180;
            parent.add(pivot);
            const w = Number(p.width) || 1.5, h = Number(p.height) || 2.4, th = Number(p.thickness) || 0.16;
            const panelMesh = this._buildPart({
              shape: 'box', pos: [w / 2, h / 2, 0], size: [w, h, th],
              color: p.color || sp.color || '#5a3418', roughness: 0.78, metalness: 0.15
            });
            if (panelMesh) pivot.add(panelMesh);
            [0.22, 0.78].forEach((fy) => {
              const band = this._buildPart({
                shape: 'box', pos: [w / 2, h * fy, 0], size: [Math.max(0.2, w * 0.94), 0.12, th + 0.07],
                color: p.accent || '#2c2620', metalness: 0.45, roughness: 0.5
              });
              if (band) pivot.add(band);
            });
            const knob = this._buildPart({
              shape: 'box', pos: [w - 0.32, h * 0.5, 0], size: [0.28, 0.42, th + 0.14],
              color: '#e6a82e', emissive: '#8a5a10', emissiveIntensity: 0.45, metalness: 0.7, roughness: 0.3
            });
            if (knob) pivot.add(knob);
            return pivot;
          };
          const first = sp.panels[0];
          node = makePanel(first);
          openSign = first.openSign !== undefined ? Number(first.openSign) : 1;
          axis = first.axis || axis || 'y';
          sp.panels.slice(1).forEach((p) => {
            const pv = makePanel(p);
            extraNodes.push({
              node: pv,
              baseRot: pv.rotation.clone(),
              openSign: p.openSign !== undefined ? Number(p.openSign) : 1,
              axis: p.axis || 'y'
            });
          });
          // Optional invisible aim-assist box covering panel doors (e.g. the seam of double gates).
          if (sp.hitbox) {
            const hb = Array.isArray(sp.hitbox) ? { size: sp.hitbox } : sp.hitbox;
            const hsize = Array.isArray(hb.size) ? hb.size : [hb.size, hb.size, hb.size];
            const hpos = Array.isArray(hb.pos) ? hb.pos : [0, 0, 0];
            const hmesh = new THREE.Mesh(
              new THREE.BoxGeometry(Number(hsize[0]) || 1, Number(hsize[1]) || 1, Number(hsize[2]) || 1),
              new THREE.MeshBasicMaterial({ visible: false })
            );
            hmesh.position.set(x + (Number(hpos[0]) || 0), y + (Number(hpos[1]) || 0), z + (Number(hpos[2]) || 0));
            hmesh.userData.hitbox = true;
            hmesh.userData.hitWhenClosed = Boolean(hb.whenClosed);
            parent.add(hmesh);
            extraRaycast.push(hmesh);
          }
        } else {
          node = this._buildSpawnVisual(cfg, parent);
        }

        const entry = {
          id: cfg.id,
          meshName: cfg.meshName || null,
          type,
          label: cfg.label || cfg.id,
          node,
          basePos: node.position.clone(),
          baseRot: node.rotation.clone(),
          extraNodes,
          extraRaycast,
          openSign,
          progress: 0,
          targetProgress: 0,
          isOpen: false,
          collected: false,
          speed: Number(cfg.speed) || 6.5,
          axis,
          openAngle: cfg.openAngle,
          slideDistance: cfg.slideDistance,
          toggleAngle: cfg.toggleAngle,
          locked: Boolean(cfg.locked),
          requiredKeyId: cfg.requiredKeyId || null,
          consumeKey: Boolean(cfg.consumeKey),
          lockedMessage: cfg.lockedMessage || null,
          linkedTargetId: cfg.linkedTargetId || null,
          itemType: cfg.itemType || 'item',
          itemData: cfg.itemData || null,
          description: cfg.description || '',
          content: cfg.content || '',
          maxDistance: Number(cfg.maxDistance) || 3.4,
          colliderRef: type === 'door' ? collider : null,
          distanceAnchor: Array.isArray(sp.center)
            ? new THREE.Vector3(Number(sp.center[0]) || x, y, Number(sp.center[1]) || z)
            : new THREE.Vector3(x, y, z),
          revealOn: cfg.revealOn || sp.revealOn || null,
          virtual: true
        };

        if (sp.hidden) node.visible = false;
        this.registerEntry(entry);
      });
    }

    registerEntry(entry) {
      this.entries.set(entry.id, entry);
      const registerTree = (rootObj) => {
        if (!rootObj) return;
        rootObj.traverse((child) => {
          if (child.isMesh && !child.userData.noRaycast) {
            child.userData.interactableId = entry.id;
            this.raycastMeshes.push(child);
          }
        });
      };
      registerTree(entry.node);
      if (Array.isArray(entry.extraNodes)) entry.extraNodes.forEach((ex) => registerTree(ex.node));
      if (Array.isArray(entry.extraRaycast)) {
        entry.extraRaycast.forEach((m) => {
          if (m && m.isMesh && !m.userData.noRaycast) {
            m.userData.interactableId = entry.id;
            this.raycastMeshes.push(m);
          }
        });
      }
    }

    get(id) {
      return this.entries.get(id) || null;
    }

    setOpenImmediately(id) {
      const entry = this.entries.get(id);
      if (!entry) return;
      entry.locked = false;
      entry.isOpen = true;
      entry.targetProgress = 1;
      entry.progress = 1;
      const behavior = INTERACTION_BEHAVIORS[entry.type];
      if (behavior && behavior.onAnimate) behavior.onAnimate(entry);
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
        const hitObj = hits[i].object;
        const id = hitObj.userData.interactableId;
        const entry = this.entries.get(id);
        if (!entry || entry.collected || !entry.node.visible) continue;
        if (hitObj.userData.hitWhenClosed && (entry.isOpen || entry.progress > 0.6)) continue;

        if (entry.distanceAnchor) {
          this.tempPos.copy(entry.distanceAnchor);
        } else {
          entry.node.getWorldPosition(this.tempPos);
        }
        const dist = WasmBridge.dist2d(playerPos.x, playerPos.z, this.tempPos.x, this.tempPos.z);
        if (dist <= entry.maxDistance) return entry;
      }

      return null;
    }

    interact(entry, context = {}) {
      if (!entry) return { ok: false };
      const behavior = INTERACTION_BEHAVIORS[entry.type];
      if (!behavior || !behavior.onInteract) return { ok: false };

      const result = behavior.onInteract(entry, context);

      // Reveal pickups/clues hidden inside drawers or cabinets once that container is opened.
      if (result && result.ok) {
        this.entries.forEach((other) => {
          if (other && other.revealOn === entry.id && other.node) other.node.visible = true;
        });
      }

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
     10. AUDIO ENGINE (Tone.js)
     ========================================================================= */
  const HorrorAudio = {
    enabled: false,
    initialized: false,
    masterGain: null,
    droneOsc1: null,
    droneOsc2: null,
    uiSynth: null,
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
          this.droneOsc1.start();
          this.droneOsc2.start();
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
          this.droneOsc1.start();
          this.droneOsc2.start();
          this.playClickSFX();
        } else {
          this.droneOsc1.stop();
          this.droneOsc2.stop();
          this.stopPhoneRing();
        }
      } catch (_) {}
    },

    setupNodes() {
      this.masterGain = new Tone.Gain(SaveStore.meta.settings.volume / 100).toDestination();
      const rev = new Tone.Reverb({ decay: 4.5, wet: 0.4 }).connect(this.masterGain);
      const lp = new Tone.Filter(150, "lowpass").connect(rev);

      this.droneOsc1 = new Tone.Oscillator({ frequency: 48, type: "sawtooth", volume: -28 }).connect(lp);
      this.droneOsc2 = new Tone.Oscillator({ frequency: 51.2, type: "triangle", volume: -26 }).connect(lp);

      this.fxSynth = new Tone.FMSynth({
        harmonicity: 3.2,
        modulationIndex: 12,
        envelope: { attack: 0.05, decay: 1.6, sustain: 0.1, release: 2.2 },
        volume: -18
      }).connect(rev);

      this.uiSynth = new Tone.Synth({
        oscillator: { type: "triangle" },
        envelope: { attack: 0.004, decay: 0.08, sustain: 0, release: 0.06 },
        volume: -15
      }).connect(this.masterGain);

      this.ringSynth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "sine" },
        envelope: { attack: 0.01, decay: 0.12, sustain: 0.25, release: 0.1 },
        volume: -10
      }).connect(this.masterGain);
    },

    updateVolume() {
      if (this.masterGain) {
        this.masterGain.gain.rampTo(this.enabled ? SaveStore.meta.settings.volume / 100 : 0, 0.15);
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
          this.ringSynth.triggerAttackRelease(["E5", "G#5"], "16n", t + 0.16);
          this.ringSynth.triggerAttackRelease(["E5", "G#5"], "16n", t + 0.32);
        } catch (_) {}
      };
      burst();
      this.ringInterval = setInterval(burst, 2200);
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
      if (this.enabled && this.fxSynth) try { this.fxSynth.triggerAttackRelease("C1", "1n"); } catch (_) {}
    },
    playMissionFailedSFX() {
      this.stopPhoneRing();
      if (this.enabled && this.fxSynth) try {
        const t = Tone.now();
        this.fxSynth.triggerAttackRelease("Eb2", "2n", t);
        this.fxSynth.triggerAttackRelease("C1", "1n", t + 0.28);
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
    HorrorAudio,
    LobbyStage
  };
})(window);

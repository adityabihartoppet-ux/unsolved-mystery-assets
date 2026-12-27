(function (global) {
  'use strict';

  /* =========================================================================
     DEPENDENCY CHECK (Connects cleanly to File 1: js/engine.js)
     ========================================================================= */
  const Engine = global.EngineCore;
  if (!Engine) {
    console.error("EngineCore not found. Ensure js/engine.js loads before js/gameplay.js.");
    return;
  }

  const {
    CONFIG,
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
  } = Engine;

  /* =========================================================================
     1. INVENTORY SYSTEM (8 Bag Slots + 1 Main Hand)
     - Handles picking up GLB `PICKUP_*` meshes, swapping slots (1-8),
       dropping Main Hand back into 3D world, and reading clues/letters.
     ========================================================================= */
  const InventorySystem = {
    slots: new Array(8).fill(null),
    mainHand: null,
    isOpen: false,

    reset() {
      this.slots = new Array(8).fill(null);
      this.mainHand = null;
      this.isOpen = false;
      UIUtils.closeModal('modal-inventory');
      this.syncHUD();
    },

    addItem(itemData) {
      if (!itemData) return false;
      if (!this.mainHand) {
        this.mainHand = itemData;
        this.syncHUD();
        if (this.isOpen) this.renderModal();
        return true;
      }
      const emptyIdx = this.slots.findIndex((s) => s === null);
      if (emptyIdx === -1) return false;
      this.slots[emptyIdx] = itemData;
      this.syncHUD();
      if (this.isOpen) this.renderModal();
      return true;
    },

    consumeMainHand() {
      if (!this.mainHand) return null;
      const item = this.mainHand;
      this.mainHand = null;
      this.syncHUD();
      if (this.isOpen) this.renderModal();
      return item;
    },

    equipSlot(idx) {
      if (idx < 0 || idx >= this.slots.length) return;
      const prev = this.mainHand;
      this.mainHand = this.slots[idx];
      this.slots[idx] = prev;
      HorrorAudio.playClickSFX();
      this.syncHUD();
      if (this.isOpen) this.renderModal();
      if (this.mainHand) UIUtils.showToast(`Equipped: ${this.mainHand.name}`);
    },

    hasItem(itemId) {
      if (this.mainHand && this.mainHand.id === itemId) return true;
      return this.slots.some((s) => s && s.id === itemId);
    },

    toggle() {
      this.isOpen = !this.isOpen;
      if (this.isOpen) {
        PointerLockManager.exitLock();
        this.renderModal();
        UIUtils.openModal('modal-inventory');
      } else {
        UIUtils.closeModal('modal-inventory');
      }
      GameWorld.syncPointerLockHint();
      HorrorAudio.playClickSFX();
    },

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      UIUtils.closeModal('modal-inventory');
      GameWorld.syncPointerLockHint();
    },

    syncHUD() {
      const el = document.getElementById('hud-mainhand-name');
      if (el) el.textContent = this.mainHand ? this.mainHand.name : "Empty";
    },

    renderModal() {
      const titleEl = document.getElementById('inv-mh-title');
      const descEl = document.getElementById('inv-mh-desc');
      const btnRead = document.getElementById('btn-inv-read-mh');
      const btnDrop = document.getElementById('btn-inv-drop-mh');

      if (this.mainHand) {
        if (titleEl) titleEl.textContent = this.mainHand.name;
        if (descEl) descEl.textContent = this.mainHand.description || this.mainHand.type || '';
        if (btnDrop) btnDrop.classList.remove('hidden');
        if (btnRead) btnRead.classList.toggle('hidden', !this.mainHand.content && this.mainHand.type !== 'letter');
      } else {
        if (titleEl) titleEl.textContent = "Empty";
        if (descEl) descEl.textContent = "Select a bag slot below to equip.";
        if (btnDrop) btnDrop.classList.add('hidden');
        if (btnRead) btnRead.classList.add('hidden');
      }

      const grid = document.getElementById('inv-grid');
      if (!grid) return;
      grid.innerHTML = '';

      this.slots.forEach((item, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = "inv-slot p-2.5 text-left min-h-[68px] flex flex-col justify-between cursor-pointer";
        btn.innerHTML = `
          <div class="flex justify-between items-center text-[9px] font-mono-ui text-slate-500">
            <span>SLOT ${idx + 1}</span>
            <span>${item ? String(item.type || 'ITEM').toUpperCase() : ''}</span>
          </div>
          <div class="text-xs font-semibold ${item ? 'text-white' : 'text-slate-600'} truncate">${item ? item.name : 'Empty'}</div>
        `;
        btn.addEventListener('click', () => this.equipSlot(idx));
        grid.appendChild(btn);
      });
    }
  };

  /* =========================================================================
     2. GTA-STYLE MISSION MANAGER
     Driven 100% by `chapter.missions` inside `game-config.json`.
     Supported step types:
       - delay          : Timed intro beat before next step
       - phone_call     : Ringing phone -> dialogues -> optional Accept/Reject
       - goto_zone      : 3D waypoint ring + live WASM distance until reached
       - interact_target: Open door/drawer, toggle switch, or unlock targetId
       - collect_item   : Pick up item matching itemId
       - inspect_clue   : Read/inspect clue matching clueId
       - complete_chapter: Solve chapter & unlock next part
     ========================================================================= */
  const MissionManager = {
    chapter: null,
    missions: [],
    missionIdx: 0,
    stepIdx: 0,
    activeStep: null,

    // Runtime step state
    delayRemaining: 0,
    bannerTimeout: null,
    phoneState: 'idle', // idle | ringing | talking | choice
    dialogueIdx: 0,
    dialogueTimer: 0,
    callElapsed: 0,
    callTimerInterval: null,
    branchDialogues: null,

    startChapter(chapter) {
      this.reset();
      this.chapter = chapter;
      this.missions = Array.isArray(chapter && chapter.missions) ? chapter.missions : [];
      this.missionIdx = 0;
      this.stepIdx = 0;

      if (this.missions.length === 0) {
        GameWorld.setPhase('playing');
        this.updateObjectiveHUD("FREE ROAM", "", "Explore the area.");
        return;
      }

      this.beginMission(0);
    },

    reset() {
      this.clearTimers();
      this.hidePhoneAndChoiceUI();
      this.activeStep = null;
      this.phoneState = 'idle';
      this.dialogueIdx = 0;
      this.dialogueTimer = 0;
      this.callElapsed = 0;
      this.branchDialogues = null;
      GameWorld.setWaypoint(null);
    },

    clearTimers() {
      HorrorAudio.stopPhoneRing();
      if (this.callTimerInterval) { clearInterval(this.callTimerInterval); this.callTimerInterval = null; }
      if (this.bannerTimeout) { clearTimeout(this.bannerTimeout); this.bannerTimeout = null; }
    },

    hidePhoneAndChoiceUI() {
      const ids = ['gta-phone-box', 'gta-subtitle-wrap', 'case-choice-box'];
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
      });
    },

    showBanner(tag, title, durationMs = 2600) {
      const box = document.getElementById('mission-banner');
      const tagEl = document.getElementById('mission-banner-tag');
      const titleEl = document.getElementById('mission-banner-title');
      if (!box || !tagEl || !titleEl) return;

      tagEl.textContent = tag || '';
      titleEl.textContent = title || '';
      box.classList.remove('hidden');

      if (this.bannerTimeout) clearTimeout(this.bannerTimeout);
      this.bannerTimeout = setTimeout(() => box.classList.add('hidden'), durationMs);
    },

    updateObjectiveHUD(missionTitle, stepCounter, objectiveText) {
      const mEl = document.getElementById('hud-mission-name');
      const sEl = document.getElementById('hud-step-counter');
      const oEl = document.getElementById('game-objective-text');
      if (mEl) mEl.textContent = missionTitle || '';
      if (sEl) sEl.textContent = stepCounter || '';
      if (oEl) oEl.textContent = objectiveText || '';
    },

    beginMission(index) {
      if (index >= this.missions.length) {
        GameWorld.triggerMissionPassed();
        return;
      }

      this.missionIdx = index;
      this.stepIdx = 0;
      const mission = this.missions[index];
      this.showBanner(`MISSION ${String(index + 1).padStart(2, '0')}`, mission.title || "OBJECTIVE");
      this.beginStep(0);
    },

    beginStep(index) {
      const mission = this.missions[this.missionIdx];
      if (!mission || !Array.isArray(mission.steps) || index >= mission.steps.length) {
        this.beginMission(this.missionIdx + 1);
        return;
      }

      this.clearTimers();
      this.hidePhoneAndChoiceUI();
      GameWorld.setWaypoint(null);

      this.stepIdx = index;
      const step = mission.steps[index];
      this.activeStep = step;
      const counter = `STEP ${index + 1}/${mission.steps.length}`;
      this.updateObjectiveHUD(mission.title || `MISSION ${this.missionIdx + 1}`, counter, step.objective || '');

      const distEl = document.getElementById('game-distance-readout');
      if (distEl) distEl.classList.add('hidden');

      switch (step.type) {
        case 'delay':
          GameWorld.setPhase('cutscene');
          this.delayRemaining = Number(step.seconds) || 1.5;
          break;

        case 'phone_call':
          this.startPhoneCallStep(step);
          break;

        case 'goto_zone':
          GameWorld.setPhase('playing');
          if (step.target) {
            GameWorld.setWaypoint(step.target, step.radius || 3.5, step.label || "Waypoint");
          }
          break;

        case 'interact_target':
          GameWorld.setPhase('playing');
          if (step.waypoint) GameWorld.setWaypoint(step.waypoint, 2.5, step.label || "Target");
          break;

        case 'collect_item':
          GameWorld.setPhase('playing');
          if (step.itemId && InventorySystem.hasItem(step.itemId)) {
            this.completeCurrentStep();
            return;
          }
          if (step.waypoint) GameWorld.setWaypoint(step.waypoint, 2.5, step.label || "Item");
          break;

        case 'inspect_clue':
          GameWorld.setPhase('playing');
          if (step.waypoint) GameWorld.setWaypoint(step.waypoint, 2.5, step.label || "Clue");
          break;

        case 'complete_chapter':
          GameWorld.triggerMissionPassed(step.summary);
          break;

        default:
          GameWorld.setPhase('playing');
          break;
      }
    },

    completeCurrentStep() {
      if (!this.activeStep) return;
      const completed = this.activeStep;
      this.activeStep = null;
      if (completed.toast) UIUtils.showToast(completed.toast);
      this.beginStep(this.stepIdx + 1);
    },

    /* --- Phone Call / In-Person Conversation Step Logic --- */
    startPhoneCallStep(step) {
      GameWorld.setPhase('phone');
      this.phoneState = 'ringing';
      this.dialogueIdx = 0;
      this.branchDialogues = null;
      this.callElapsed = 0;

      const nameEl = document.getElementById('phone-caller-name');
      const subEl = document.getElementById('phone-caller-sub');
      const badgeEl = document.getElementById('phone-state-badge');
      const actionsEl = document.getElementById('phone-ring-actions');
      const liveEl = document.getElementById('phone-live-status');
      const shellEl = document.getElementById('gta-phone-shell');
      const boxEl = document.getElementById('gta-phone-box');

      if (nameEl) nameEl.textContent = step.callerName || "CID Dispatch";
      if (subEl) subEl.textContent = step.callerSubtitle || (step.autoAnswer ? "In Person" : "Incoming Call");
      if (badgeEl) badgeEl.textContent = step.badge || "INCOMING CALL";
      if (actionsEl) actionsEl.classList.toggle('hidden', Boolean(step.autoAnswer));
      if (liveEl) { liveEl.classList.add('hidden'); liveEl.classList.remove('flex'); }
      if (shellEl) shellEl.classList.toggle('phone-ring-anim', !step.autoAnswer);
      if (boxEl) boxEl.classList.remove('hidden');

      if (step.autoAnswer) {
        this.acceptPhoneCall();
      } else {
        HorrorAudio.startPhoneRing();
      }
    },

    acceptPhoneCall() {
      if (this.phoneState !== 'ringing' || !this.activeStep) return;
      HorrorAudio.ensureReady(true);
      HorrorAudio.stopPhoneRing();
      HorrorAudio.playPickupBeep();

      this.phoneState = 'talking';
      this.dialogueIdx = 0;
      this.callElapsed = 0;
      this.branchDialogues = null;

      if (GameWorld.playerAnim) {
        if (this.activeStep.autoAnswer) GameWorld.playerAnim.play('idle', true);
        else GameWorld.playerAnim.play('phone_talk');
      }

      const shellEl = document.getElementById('gta-phone-shell');
      const badgeEl = document.getElementById('phone-state-badge');
      const actionsEl = document.getElementById('phone-ring-actions');
      const liveEl = document.getElementById('phone-live-status');
      const timerEl = document.getElementById('phone-call-timer');
      const liveLabelEl = document.getElementById('phone-live-label');

      if (shellEl) shellEl.classList.remove('phone-ring-anim');
      if (badgeEl) badgeEl.textContent = this.activeStep.connectedBadge || (this.activeStep.autoAnswer ? (this.activeStep.badge || "IN PERSON") : "CONNECTED");
      if (actionsEl) actionsEl.classList.add('hidden');
      if (liveEl) { liveEl.classList.remove('hidden'); liveEl.classList.add('flex'); }
      if (liveLabelEl) liveLabelEl.textContent = this.activeStep.liveLabel || (this.activeStep.autoAnswer ? "IN PERSON" : "CONNECTED");
      if (timerEl) timerEl.textContent = "00:00";

      this.callTimerInterval = setInterval(() => {
        this.callElapsed++;
        if (timerEl) {
          timerEl.textContent =
            `${String(Math.floor(this.callElapsed / 60)).padStart(2, '0')}:${String(this.callElapsed % 60).padStart(2, '0')}`;
        }
      }, 1000);

      this.showCurrentDialogue();
    },

    declinePhoneCall() {
      if (this.phoneState !== 'ringing' || !this.activeStep) return;
      const fail = this.activeStep.declineFailure;
      if (fail) {
        GameWorld.triggerMissionFailed(fail.title, fail.letterHeader, fail.letterBody);
      } else {
        this.finishPhoneCall();
      }
    },

    showCurrentDialogue() {
      const lines = this.branchDialogues || ((this.activeStep && Array.isArray(this.activeStep.dialogues)) ? this.activeStep.dialogues : []);
      if (this.dialogueIdx >= lines.length) {
        if (this.branchDialogues) {
          this.branchDialogues = null;
          this.finishPhoneCall();
        } else if (this.activeStep && this.activeStep.choice) {
          this.showChoicePrompt(this.activeStep.choice);
        } else {
          this.finishPhoneCall();
        }
        return;
      }

      const line = lines[this.dialogueIdx];
      this.dialogueTimer = Number(line.duration) || 4.2;

      const spkEl = document.getElementById('gta-sub-speaker');
      const txtEl = document.getElementById('gta-sub-text');
      const wrapEl = document.getElementById('gta-subtitle-wrap');

      if (spkEl) {
        spkEl.textContent = line.speaker ? `${line.speaker}:` : '';
        spkEl.style.color = (line.speaker && line.speaker.toLowerCase().includes('aditya')) ? '#93c5fd' : '#e6a82e';
      }
      if (txtEl) txtEl.textContent = line.text || '';
      if (wrapEl) wrapEl.classList.remove('hidden');
      HorrorAudio.playClickSFX();
    },

    advanceDialogue() {
      if (this.phoneState !== 'talking') return;
      this.dialogueIdx++;
      this.showCurrentDialogue();
    },

    showChoicePrompt(choice) {
      this.phoneState = 'choice';
      const subWrap = document.getElementById('gta-subtitle-wrap');
      if (subWrap) subWrap.classList.add('hidden');

      const promptEl = document.getElementById('case-choice-prompt');
      const acceptBtn = document.getElementById('btn-case-accept');
      const rejectBtn = document.getElementById('btn-case-reject');
      const boxEl = document.getElementById('case-choice-box');

      if (promptEl) promptEl.textContent = choice.prompt || "Accept Mission?";
      if (acceptBtn) acceptBtn.textContent = `${choice.acceptLabel || 'ACCEPT'} [1]`;
      if (rejectBtn) rejectBtn.textContent = `${choice.rejectLabel || 'REJECT'} [2]`;
      if (boxEl) boxEl.classList.remove('hidden');
    },

    acceptChoice() {
      if (this.phoneState !== 'choice' || !this.activeStep) return;
      HorrorAudio.playPickupBeep();
      const choice = this.activeStep.choice || {};
      if (Array.isArray(choice.acceptDialogues) && choice.acceptDialogues.length) {
        const boxEl = document.getElementById('case-choice-box');
        if (boxEl) boxEl.classList.add('hidden');
        this.branchDialogues = choice.acceptDialogues;
        this.dialogueIdx = 0;
        this.phoneState = 'talking';
        this.showCurrentDialogue();
      } else {
        this.finishPhoneCall();
      }
    },

    rejectChoice() {
      if (this.phoneState !== 'choice' || !this.activeStep || !this.activeStep.choice) return;
      const choice = this.activeStep.choice;
      const fail = choice.rejectFailure;
      if (fail) {
        GameWorld.triggerMissionFailed(fail.title, fail.letterHeader, fail.letterBody);
        return;
      }
      if (Array.isArray(choice.rejectDialogues) && choice.rejectDialogues.length) {
        const boxEl = document.getElementById('case-choice-box');
        if (boxEl) boxEl.classList.add('hidden');
        this.branchDialogues = choice.rejectDialogues;
        this.dialogueIdx = 0;
        this.phoneState = 'talking';
        this.showCurrentDialogue();
      } else {
        this.finishPhoneCall();
      }
    },

    finishPhoneCall() {
      this.phoneState = 'idle';
      this.branchDialogues = null;
      this.clearTimers();
      this.hidePhoneAndChoiceUI();
      if (GameWorld.playerAnim) GameWorld.playerAnim.play('idle', true);
      this.completeCurrentStep();
    },

    /* --- Event Hooks from InteractableManager & Inventory --- */
    onInteractEvent(result) {
      if (!this.activeStep || !result || !result.ok) return;
      if (this.activeStep.type === 'interact_target') {
        const matchesId = !this.activeStep.targetId || result.id === this.activeStep.targetId;
        const matchesEvent = !this.activeStep.requiredEvent || result.event === this.activeStep.requiredEvent;
        if (matchesId && matchesEvent) {
          this.completeCurrentStep();
        }
      }
    },

    onItemCollected(itemData) {
      if (!this.activeStep || !itemData) return;
      if (this.activeStep.type === 'collect_item' && itemData.id === this.activeStep.itemId) {
        this.completeCurrentStep();
      }
    },

    onClueInspected(clueId) {
      if (!this.activeStep || !clueId) return;
      if (this.activeStep.type === 'inspect_clue' && clueId === this.activeStep.clueId) {
        this.completeCurrentStep();
      }
    },

    update(dt, playerPos) {
      if (!this.activeStep) return;

      if (this.activeStep.type === 'delay') {
        this.delayRemaining -= dt;
        if (this.delayRemaining <= 0) this.completeCurrentStep();
        return;
      }

      if (this.activeStep.type === 'phone_call' && this.phoneState === 'talking') {
        this.dialogueTimer -= dt;
        if (this.dialogueTimer <= 0) this.advanceDialogue();
        return;
      }

      if (this.activeStep.type === 'goto_zone' && this.activeStep.target && playerPos) {
        const dist = WasmBridge.dist2d(
          playerPos.x,
          playerPos.z,
          this.activeStep.target.x || 0,
          this.activeStep.target.z || 0
        );
        const radius = Number(this.activeStep.radius) || 3.5;
        if (dist <= radius) {
          HorrorAudio.playPickupBeep();
          this.completeCurrentStep();
        }
      }
    }
  };

  /* =========================================================================
     3. GAME WORLD CONTROLLER
     - Loads ONLY 2 base models (`map.glb` & `character.glb`) via ModelManager.
     - Resolves AABB wall colliders via WasmBridge.
     - Drives doors, drawers, switches, pickups, and clues via InteractableManager.
     ========================================================================= */
  const GameWorld = {
    active: false,
    phase: 'idle', // idle | loading | cutscene | phone | playing | failed | passed
    chapter: null,
    scene: null,
    camera: null,

    // World settings from JSON
    worldHalfSize: 110,
    playerRadius: 0.45,
    speeds: { move: 3.2, run: 6.4, crouch: 1.8, jump: 6.8, gravity: 18.5 },
    camConfig: { distance: 4.6, standHeight: 1.95, crouchHeight: 1.35 },

    // Loaded entities
    mapRoot: null,
    propsGroup: null,
    colliders: [],
    groundZones: [],
    interactables: new InteractableManager(),
    playerRoot: null,
    playerAnim: null,
    playerFlashlight: null,
    flashlightOn: true,
    waypointMesh: null,
    waypointData: null,

    // Player runtime state
    hp: 100,
    maxHp: 100,
    isCrouching: false,
    velocityY: 0,
    isGrounded: true,
    aimedTarget: null,
    letterOpen: false,
    activeClueId: null,

    // Camera & input state
    camYaw: Math.PI,
    camPitch: 0.18,
    currentCamDist: 4.6,
    camCollisionMargin: 0.28,
    camMinDist: 0.22,
    camFocusPos: new THREE.Vector3(),
    camInitialized: false,
    velX: 0,
    velZ: 0,
    isDraggingLook: false,
    lookTouchId: null,
    lastLookX: 0,
    lastLookY: 0,
    keys: {},
    joyVec: { x: 0, y: 0 },
    touchSprint: false,
    elapsedTime: 0,

    /**
     * Neutralizes baked horizontal root-motion drift (X/Z) on root/hips bone
     * tracks in Mixamo/Blender exports while keeping vertical (Y) bob intact.
     * Prevents the character from sliding forward and snapping backward on loop.
     */
    stripHorizontalRootMotion(animations = []) {
      if (!Array.isArray(animations)) return;
      animations.forEach((clip) => {
        if (!clip || !Array.isArray(clip.tracks)) return;
        clip.tracks.forEach((track) => {
          if (!track || !track.name || !track.name.endsWith('.position') || !track.values) return;
          const lower = track.name.toLowerCase();
          const isRootBone = lower.includes('hips') || lower.includes('pelvis') || lower.includes('root');
          if (!isRootBone || track.values.length < 6) return;

          let minX = Infinity, maxX = -Infinity;
          let minZ = Infinity, maxZ = -Infinity;
          for (let i = 0; i < track.values.length; i += 3) {
            const vx = track.values[i];
            const vz = track.values[i + 2];
            if (vx < minX) minX = vx;
            if (vx > maxX) maxX = vx;
            if (vz < minZ) minZ = vz;
            if (vz > maxZ) maxZ = vz;
          }

          // Only strip if the clip actually contains horizontal root travel
          if ((maxX - minX) > 0.18 || (maxZ - minZ) > 0.18) {
            const baseX = track.values[0];
            const baseZ = track.values[2];
            for (let i = 0; i < track.values.length; i += 3) {
              track.values[i] = baseX;
              track.values[i + 2] = baseZ;
            }
          }
        });
      });
    },

    hasOpenOverlay() {
      if (InventorySystem.isOpen || this.letterOpen) return true;
      const modalIds = ['modal-settings', 'modal-notice', 'modal-mission-failed', 'modal-mission-passed'];
      return modalIds.some((id) => {
        const el = document.getElementById(id);
        return Boolean(el && !el.classList.contains('hidden'));
      });
    },

    syncPointerLockHint() {
      const hint = document.getElementById('pointer-lock-hint');
      if (!hint) return;
      const isTouchOnly = ('ontouchstart' in window) && window.innerWidth <= 900;
      const shouldShow = (
        this.active &&
        this.phase === 'playing' &&
        !this.hasOpenOverlay() &&
        !PointerLockManager.isLocked &&
        !isTouchOnly
      );
      hint.classList.toggle('hidden', !shouldShow);
    },

    async start(chapter) {
      if (!chapter || !AssetManager.config) return;

      this.chapter = chapter;
      this.phase = 'loading';
      this.hp = 100;
      this.isCrouching = false;
      this.velocityY = 0;
      this.isGrounded = true;
      this.aimedTarget = null;
      this.letterOpen = false;
      this.activeClueId = null;
      this.keys = {};
      this.joyVec = { x: 0, y: 0 };
      this.touchSprint = false;
      this.velX = 0;
      this.velZ = 0;
      this.camInitialized = false;

      InventorySystem.reset();
      MissionManager.reset();
      UIUtils.openModal('modal-world-loading');
      this.setLoadingProgress(12, "Building scene...");

      try {
        const cfg = AssetManager.config;
        const mapCfg = { ...(cfg.models && cfg.models.map), ...(chapter.mapOverride || {}) };
        const charCfg = { ...(cfg.models && cfg.models.character), ...(chapter.characterOverride || {}) };

        this.worldHalfSize = Number(mapCfg.worldHalfSize) || 110;
        this.playerRadius = Number(charCfg.colliderRadius) || 0.45;
        this.groundZones = [
          ...(Array.isArray(cfg.groundZones) ? cfg.groundZones : []),
          ...(Array.isArray(chapter.groundZones) ? chapter.groundZones : [])
        ].filter((g) => g && Number.isFinite(Number(g.y)) && Number(g.y) > 0);
        this.speeds = {
          move: Number(charCfg.moveSpeed || charCfg.walkSpeed) || 3.2,
          run: Number(charCfg.runSpeed || charCfg.sprintSpeed) || 6.4,
          crouch: Number(charCfg.crouchSpeed) || 1.8,
          jump: Number(charCfg.jumpForce) || 6.8,
          gravity: Number(charCfg.gravity) || 18.5
        };
        this.camConfig = {
          distance: Number(charCfg.cameraDistance) || 4.6,
          standHeight: Number(charCfg.cameraStandHeight) || 1.95,
          crouchHeight: Number(charCfg.cameraCrouchHeight) || 1.35
        };
        this.currentCamDist = this.camConfig.distance;
        this.camCollisionMargin = Number(charCfg.cameraMargin) || 0.28;
        this.camMinDist = Number(charCfg.cameraMinDistance) || 0.22;

        this.disposeScene();
        this.scene = new THREE.Scene();
        const skyHex = mapCfg.skyColor || "#070a10";
        this.scene.background = new THREE.Color(skyHex);
        this.scene.fog = new THREE.FogExp2(skyHex, Number(mapCfg.fogDensity) || 0.012);

        this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 380);

        // Balanced Atmospheric Lighting
        this.scene.add(new THREE.HemisphereLight(0x9ec0eb, 0x161b24, Number(mapCfg.ambientIntensity) || 0.85));
        const sun = new THREE.DirectionalLight(0xd6e6ff, Number(mapCfg.sunIntensity) || 1.05);
        sun.position.set(45, 75, 35);
        sun.castShadow = SaveStore.meta.settings.graphics !== 'low';
        sun.shadow.mapSize.set(1024, 1024);
        sun.shadow.camera.near = 5;
        sun.shadow.camera.far = 260;
        sun.shadow.camera.left = -110;
        sun.shadow.camera.right = 110;
        sun.shadow.camera.top = 110;
        sun.shadow.camera.bottom = -110;
        this.scene.add(sun);

        // 1. Load 220x220 Full Map (`map.glb`)
        this.setLoadingProgress(38, "Loading map.glb...");
        const loadedMap = await ModelManager.loadModel('map', {
          autoFit: Boolean(mapCfg.autoFit),
          targetSize: mapCfg.targetSize || 220,
          scale: mapCfg.scale,
          autoGround: Boolean(mapCfg.autoGround),
          centerXZ: Boolean(mapCfg.centerXZ),
          maxEmbeddedLights: mapCfg.maxEmbeddedLights,
          spawn: mapCfg.spawn,
          rotation: mapCfg.rotation,
          castShadow: SaveStore.meta.settings.graphics === 'high',
          receiveShadow: true
        }, false);

        this.mapRoot = loadedMap.root;
        this.scene.add(this.mapRoot);

        // Extract `COLLIDER_*` meshes & auto-bind `DOOR_`, `DRAWER_`, `SWITCH_`, `PICKUP_`, `CLUE_`
        this.setLoadingProgress(62, "Indexing doors, drawers & colliders...");
        this.colliders = ModelManager.extractColliders(this.mapRoot);

        // Optional config-driven map collider tweaks (e.g. a decorative plant blocking a doorway)
        const ignoredColliderIds = new Set([
          ...(Array.isArray(cfg.ignoreMapColliders) ? cfg.ignoreMapColliders : []),
          ...(Array.isArray(chapter.ignoreMapColliders) ? chapter.ignoreMapColliders : [])
        ]);
        if (ignoredColliderIds.size) {
          this.colliders = this.colliders.filter((c) => !c || !ignoredColliderIds.has(c.id));
        }
        const hiddenMapNodeNames = new Set([
          ...(Array.isArray(cfg.hiddenMapNodes) ? cfg.hiddenMapNodes : []),
          ...(Array.isArray(chapter.hiddenMapNodes) ? chapter.hiddenMapNodes : [])
        ]);
        if (hiddenMapNodeNames.size) {
          this.mapRoot.traverse((node) => {
            if (node && node.name && hiddenMapNodeNames.has(node.name)) node.visible = false;
          });
        }

        const chapterInteractables = Array.isArray(chapter.interactables) ? chapter.interactables : [];
        const overriddenIds = new Set(chapterInteractables.map((c) => c && c.id).filter(Boolean));
        const mergedInteractables = [
          ...(cfg.interactables || []).filter((c) => !c || !c.id || !overriddenIds.has(c.id)),
          ...chapterInteractables
        ];
        this.interactables.bindFromMapAndJSON(this.mapRoot, mergedInteractables, this.colliders);

        // Virtual story props spawned from config (haveli courtyard, stalls, NPCs, markers)
        this.propsGroup = new THREE.Group();
        this.propsGroup.name = 'VirtualStoryProps';
        this.scene.add(this.propsGroup);
        this.interactables.bindVirtualProps(this.propsGroup, mergedInteractables, this.colliders);

        // Chapter starts with specific doors already unlocked & open (e.g. Haveli gate after Ch1)
        if (Array.isArray(chapter.initiallyOpen)) {
          chapter.initiallyOpen.forEach((id) => this.interactables.setOpenImmediately(id));
        }

        // 2. Load Player Character (`character.glb`)
        this.setLoadingProgress(80, "Loading character.glb...");
        await this.loadPlayer(charCfg, { ...(cfg.animations || {}), ...(chapter.animations || {}) });

        this.setLoadingProgress(100, "Ready");
        await UIUtils.sleep(160);
        UIUtils.closeModal('modal-world-loading');

        this.active = true;
        LobbyStage.renderer.setClearColor(new THREE.Color(skyHex), 1);
        document.getElementById('lobby-ui').classList.add('hidden');
        document.getElementById('game-hud').classList.remove('hidden');
        document.getElementById('game-hud').classList.add('flex');
        document.getElementById('settings-ingame-actions').classList.remove('hidden');

        this.updatePlayerHUD();
        MissionManager.startChapter(chapter);
      } catch (err) {
        console.error("GameWorld load failed:", err);
        UIUtils.closeModal('modal-world-loading');
        this.disposeScene();
        UIUtils.openNotice("WORLD LOAD ERROR", err.message || "Could not load 3D assets.");
      }
    },

    async loadPlayer(charCfg, customAnimBlocks) {
      const spawn = charCfg.spawn || { x: 0, y: 0, z: 0 };
      const rotY = (charCfg.rotation && typeof charCfg.rotation.y === 'number') ? charCfg.rotation.y : Math.PI;

      this.playerRoot = new THREE.Group();
      this.playerRoot.position.set(spawn.x || 0, spawn.y || 0, spawn.z || 0);
      this.playerRoot.rotation.y = rotY;
      this.camYaw = rotY;
      this.camFocusPos.set(spawn.x || 0, (spawn.y || 0) + 1.4, spawn.z || 0);
      this.camInitialized = false;

      const loadedChar = await ModelManager.loadModel('character', {
        autoFit: charCfg.autoFit !== false,
        targetHeight: charCfg.targetHeight || 1.82,
        scale: charCfg.scale,
        autoGround: true,
        centerXZ: true,
        castShadow: true,
        receiveShadow: true
      }, true);

      // Strip any baked Mixamo/Blender horizontal root drift before binding mixer
      this.stripHorizontalRootMotion(loadedChar.animations);
      this.playerRoot.add(loadedChar.root);
      this.playerAnim = new AnimationController(loadedChar.animTarget || loadedChar.root, loadedChar.animations, customAnimBlocks);

      // Character Flashlight
      this.playerFlashlight = new THREE.SpotLight(0xfff1d0, 3.0, 36, Math.PI / 5.2, 0.55, 1.2);
      this.playerFlashlight.position.set(0.22, 1.45, 0.25);
      const targetObj = new THREE.Object3D();
      targetObj.position.set(0, 1.1, 10);
      this.playerRoot.add(targetObj);
      this.playerFlashlight.target = targetObj;
      this.playerRoot.add(this.playerFlashlight);
      this.flashlightOn = true;

      this.scene.add(this.playerRoot);
    },

    setPhase(newPhase) {
      this.phase = newPhase;
      const ch = document.getElementById('crosshair');
      if (ch) ch.classList.toggle('hidden', newPhase !== 'playing');
      if (newPhase !== 'playing') {
        PointerLockManager.exitLock();
        const pr = document.getElementById('interact-prompt');
        if (pr) pr.classList.add('hidden');
      } else if (PointerLockManager.isFullscreen() && !this.hasOpenOverlay()) {
        PointerLockManager.requestLock();
      }
      this.syncPointerLockHint();
      this.updateMobileControlsVisibility();
    },

    setLoadingProgress(pct, msg) {
      const bar = document.getElementById('world-loading-bar');
      const txt = document.getElementById('world-loading-status');
      if (bar) bar.style.width = `${pct}%`;
      if (txt) txt.textContent = msg || '';
    },

    setWaypoint(pos, radius = 3.5, label = "Waypoint") {
      if (this.waypointMesh && this.scene) {
        this.scene.remove(this.waypointMesh);
        this.waypointMesh = null;
      }
      this.waypointData = null;
      const distEl = document.getElementById('game-distance-readout');

      if (!pos || !this.scene) {
        if (distEl) distEl.classList.add('hidden');
        return;
      }

      this.waypointData = { x: pos.x || 0, y: pos.y || 0.08, z: pos.z || 0, radius, label };

      const group = new THREE.Group();
      group.position.set(this.waypointData.x, this.waypointData.y, this.waypointData.z);

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(0.5, radius * 0.45), Math.max(0.7, radius * 0.55), 32),
        new THREE.MeshBasicMaterial({ color: 0xe6a82e, side: THREE.DoubleSide, transparent: true, opacity: 0.8 })
      );
      ring.rotation.x = -Math.PI / 2;
      group.add(ring);

      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.45, 5.5, 16, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xe6a82e, side: THREE.DoubleSide, transparent: true, opacity: 0.16, depthWrite: false })
      );
      beam.position.y = 2.75;
      group.add(beam);

      this.waypointMesh = group;
      this.scene.add(group);
      if (distEl) distEl.classList.remove('hidden');
    },

    /* --- Player Actions --- */
    toggleCrouch() {
      if (this.phase !== 'playing') return;
      this.isCrouching = !this.isCrouching;
      this.updatePlayerHUD();
      const btn = document.getElementById('touch-btn-crouch');
      if (btn) btn.classList.toggle('active-btn', this.isCrouching);
    },

    triggerJump() {
      if (this.phase !== 'playing' || !this.isGrounded) return;
      this.isCrouching = false;
      this.velocityY = this.speeds.jump;
      this.isGrounded = false;
      if (this.playerAnim) this.playerAnim.play('jump');
      this.updatePlayerHUD();
    },

    toggleFlashlight() {
      if (!this.playerFlashlight) return;
      this.flashlightOn = !this.flashlightOn;
      this.playerFlashlight.intensity = this.flashlightOn ? 3.0 : 0;
      HorrorAudio.playClickSFX();
      const btn = document.getElementById('touch-btn-torch');
      if (btn) btn.classList.toggle('active-btn', this.flashlightOn);
    },

    interactAction(preferredType = null) {
      if (this.phase !== 'playing' || InventorySystem.isOpen || this.letterOpen) return;
      const target = this.aimedTarget;
      if (!target) return;

      // Filter when specific key is pressed (Q = pickup, Z = inspect, F = door/drawer/switch)
      if (preferredType === 'pickup' && target.type !== 'pickup') return;
      if (preferredType === 'use' && (target.type === 'pickup' || target.type === 'inspect')) {
        // Still allow F to work seamlessly if player presses F on any interactable
      }

      const result = this.interactables.interact(target, {
        mainHand: InventorySystem.mainHand
      });

      if (!result || !result.ok) {
        if (result && result.message) UIUtils.showToast(result.message);
        return;
      }

      if (result.consumeMainHand) InventorySystem.consumeMainHand();

      if (result.event === 'pickup' && result.itemData) {
        const added = InventorySystem.addItem({ ...result.itemData, sourceInteractableId: target.id });
        if (!added) {
          // Roll back pickup if inventory is full
          target.collected = false;
          target.node.visible = true;
          HorrorAudio.playLockSFX();
          UIUtils.showToast("Inventory full (8 slots + Main Hand)");
          return;
        }
        if (this.playerAnim) this.playerAnim.play('pickup');
        UIUtils.showToast(`Picked up: ${result.itemData.name}`);
        MissionManager.onItemCollected(result.itemData);
      } else if (result.event === 'inspect') {
        this.openClueModal(result.id, result.title, result.content);
      } else {
        if (this.playerAnim) this.playerAnim.play('interact');
        if (result.message) UIUtils.showToast(result.message);
      }

      MissionManager.onInteractEvent(result);
    },

    readClueAction() {
      if (this.phase !== 'playing') return;
      if (this.letterOpen) {
        this.closeClueModal();
        return;
      }

      // 1. Check Main Hand if holding a readable item
      if (InventorySystem.mainHand && (InventorySystem.mainHand.content || InventorySystem.mainHand.type === 'letter')) {
        this.openClueModal(
          InventorySystem.mainHand.id,
          InventorySystem.mainHand.name,
          InventorySystem.mainHand.content || InventorySystem.mainHand.description
        );
        return;
      }

      // 2. Check aimed `CLUE_*` mesh
      if (this.aimedTarget && this.aimedTarget.type === 'inspect') {
        this.interactAction('inspect');
        return;
      }

      UIUtils.showToast("Aim at a clue or hold a document to read [Z]");
    },

    openClueModal(clueId, title, body) {
      this.letterOpen = true;
      this.activeClueId = clueId;
      PointerLockManager.exitLock();
      if (this.playerAnim) this.playerAnim.play('read_letter');
      HorrorAudio.playClickSFX();

      const tEl = document.getElementById('letter-modal-title');
      const bEl = document.getElementById('letter-modal-body');
      if (tEl) tEl.textContent = title || "Evidence";
      if (bEl) bEl.textContent = body || '';
      UIUtils.openModal('modal-letter');
      this.syncPointerLockHint();
      MissionManager.onClueInspected(clueId);
    },

    closeClueModal() {
      this.letterOpen = false;
      this.activeClueId = null;
      UIUtils.closeModal('modal-letter');
      if (this.active && this.phase === 'playing' && PointerLockManager.isFullscreen()) {
        PointerLockManager.requestLock();
      }
      this.syncPointerLockHint();
    },

    dropMainHandItem() {
      if (this.phase !== 'playing') return;
      if (!InventorySystem.mainHand) {
        UIUtils.showToast("Main Hand is empty");
        return;
      }

      const item = InventorySystem.consumeMainHand();
      const fwdX = Math.sin(this.playerRoot.rotation.y);
      const fwdZ = Math.cos(this.playerRoot.rotation.y);
      const dropWorldPos = new THREE.Vector3(
        this.playerRoot.position.x + fwdX * 1.25,
        this.playerRoot.position.y + 0.15,
        this.playerRoot.position.z + fwdZ * 1.25
      );

      // Re-place the original GLB mesh in front of the player
      if (item.sourceInteractableId) {
        const entry = this.interactables.get(item.sourceInteractableId);
        if (entry && entry.node) {
          if (entry.node.parent) {
            const localPos = dropWorldPos.clone();
            entry.node.parent.worldToLocal(localPos);
            entry.node.position.copy(localPos);
          } else {
            entry.node.position.copy(dropWorldPos);
          }
          entry.collected = false;
          entry.node.visible = true;
        }
      }

      HorrorAudio.playClickSFX();
      UIUtils.showToast(`Dropped: ${item.name}`);
    },

    /* --- Mission Outcomes --- */
    triggerMissionFailed(title, header, body) {
      this.setPhase('failed');
      MissionManager.reset();
      if (this.playerAnim) this.playerAnim.play('mission_failed');
      HorrorAudio.playMissionFailedSFX();

      const tEl = document.getElementById('fail-title');
      const hEl = document.getElementById('fail-letter-header');
      const bEl = document.getElementById('fail-letter-body');
      if (tEl) tEl.textContent = title || "MISSION FAILED";
      if (hEl) hEl.textContent = header || "OFFICIAL NOTICE";
      if (bEl) bEl.textContent = body || "Mission could not be completed.";
      UIUtils.openModal('modal-mission-failed');
    },

    triggerMissionPassed(customSummary) {
      this.setPhase('passed');
      MissionManager.reset();
      if (this.playerAnim) this.playerAnim.play('mission_passed');
      HorrorAudio.playMissionPassedSFX();

      if (this.chapter && this.chapter.id > SaveStore.meta.completedStory) {
        SaveStore.meta.completedStory = this.chapter.id;
        SaveStore.save();
      }

      const titleEl = document.getElementById('pass-title');
      const sumEl = document.getElementById('pass-summary');
      const isFinale = this.chapter && this.chapter.id === CONFIG.TOTAL_PARTS;
      if (titleEl) titleEl.textContent = isFinale ? "MYSTERY SOLVED" : "MISSION PASSED";
      if (sumEl) {
        sumEl.textContent = customSummary || (isFinale
          ? "All 5 chapters completed. Case closed."
          : `${this.chapter ? this.chapter.title : 'Chapter'} completed.`);
      }
      UIUtils.openModal('modal-mission-passed');
    },

    retryChapter() {
      UIUtils.closeModal('modal-mission-failed');
      if (this.chapter) this.start(this.chapter);
    },

    exitToLobby() {
      this.active = false;
      this.phase = 'idle';
      PointerLockManager.exitLock();
      this.syncPointerLockHint();
      MissionManager.reset();
      InventorySystem.reset();
      UIUtils.closeModal('modal-mission-failed');
      UIUtils.closeModal('modal-mission-passed');
      UIUtils.closeModal('modal-letter');
      UIUtils.closeModal('modal-settings');
      this.disposeScene();

      LobbyStage.renderer.setClearColor(0x000000, 0);
      document.getElementById('lobby-ui').classList.remove('hidden');
      document.getElementById('game-hud').classList.add('hidden');
      document.getElementById('game-hud').classList.remove('flex');
      document.getElementById('settings-ingame-actions').classList.add('hidden');
      document.getElementById('mobile-touch-controls').classList.add('hidden');

      LobbyController.refreshUI();
    },

    updatePlayerHUD() {
      const hpTxt = document.getElementById('hud-hp-text');
      const hpBar = document.getElementById('hud-hp-bar');
      const stanceEl = document.getElementById('hud-stance');
      if (hpTxt) hpTxt.textContent = `${this.hp}`;
      if (hpBar) hpBar.style.width = `${WasmBridge.clamp((this.hp / this.maxHp) * 100, 0, 100)}%`;
      if (stanceEl) stanceEl.textContent = this.isCrouching ? "CROUCH" : "STAND";
    },

    updateCrosshairPrompt() {
      const ch = document.getElementById('crosshair');
      const pr = document.getElementById('interact-prompt');
      const pt = document.getElementById('interact-prompt-text');

      if (this.phase !== 'playing' || InventorySystem.isOpen || this.letterOpen) {
        this.aimedTarget = null;
        if (ch) ch.classList.remove('target-active');
        if (pr) pr.classList.add('hidden');
        return;
      }

      const target = this.interactables.findTarget(this.camera, this.playerRoot.position);
      this.aimedTarget = target;

      if (!target) {
        if (ch) ch.classList.remove('target-active');
        if (pr) pr.classList.add('hidden');
        return;
      }

      if (ch) ch.classList.add('target-active');
      if (pr) pr.classList.remove('hidden');
      if (pt) pt.textContent = this.interactables.getPrompt(target);
    },

    updateMobileControlsVisibility() {
      const el = document.getElementById('mobile-touch-controls');
      if (!el) return;
      const mode = SaveStore.meta.settings.touchMode || 'auto';
      const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0) || (window.innerWidth <= 900);
      const show = (this.active && this.phase === 'playing') && (mode === 'on' || (mode === 'auto' && isTouch));
      el.classList.toggle('hidden', !show);
    },

    resize() {
      if (this.camera) {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
      }
      this.updateMobileControlsVisibility();
    },

    /**
     * 2D Slab Ray-vs-AABB camera collision check against all active map/door
     * colliders and outer world bounds. Returns the maximum wall-safe distance
     * from the player along unit direction (dirX, dirZ).
     */
    getGroundHeight(x, z) {
    let height = 0;
    for (let i = 0; i < this.groundZones.length; i++) {
      const g = this.groundZones[i];
      if (x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) {
        const y = Number(g.y);
        if (y > height) height = y;
      }
    }
    return height;
  },

  computeSafeCameraDistance(originX, originZ, dirX, dirZ, maxDist) {
      let bestDist = maxDist;
      const m = this.camCollisionMargin;

      for (let i = 0; i < this.colliders.length; i++) {
        const box = this.colliders[i];
        if (!box || box.disabled) continue;

        const minX = box.minX - m;
        const maxX = box.maxX + m;
        const minZ = box.minZ - m;
        const maxZ = box.maxZ + m;

        let txMin, txMax;
        if (Math.abs(dirX) < 1e-6) {
          if (originX < minX || originX > maxX) continue;
          txMin = -Infinity;
          txMax = Infinity;
        } else {
          const t1 = (minX - originX) / dirX;
          const t2 = (maxX - originX) / dirX;
          txMin = Math.min(t1, t2);
          txMax = Math.max(t1, t2);
        }

        let tzMin, tzMax;
        if (Math.abs(dirZ) < 1e-6) {
          if (originZ < minZ || originZ > maxZ) continue;
          tzMin = -Infinity;
          tzMax = Infinity;
        } else {
          const t3 = (minZ - originZ) / dirZ;
          const t4 = (maxZ - originZ) / dirZ;
          tzMin = Math.min(t3, t4);
          tzMax = Math.max(t3, t4);
        }

        const tEnter = Math.max(txMin, tzMin);
        const tExit = Math.min(txMax, tzMax);

        if (tExit >= Math.max(0, tEnter) && tEnter < bestDist) {
          if (tEnter >= 0) {
            bestDist = tEnter;
          } else {
            // Origin slightly inside expanded margin: only clamp if ray points into box
            const cx = (box.minX + box.maxX) * 0.5;
            const cz = (box.minZ + box.maxZ) * 0.5;
            if ((cx - originX) * dirX + (cz - originZ) * dirZ > 0) {
              bestDist = Math.min(bestDist, this.camMinDist);
            }
          }
        }
      }

      // Also keep camera strictly inside the outer world perimeter
      const bound = this.worldHalfSize - 0.5;
      if (Math.abs(dirX) > 1e-6) {
        const tBoundX = ((dirX > 0 ? bound : -bound) - originX) / dirX;
        if (tBoundX >= 0 && tBoundX < bestDist) bestDist = tBoundX;
      }
      if (Math.abs(dirZ) > 1e-6) {
        const tBoundZ = ((dirZ > 0 ? bound : -bound) - originZ) / dirZ;
        if (tBoundZ >= 0 && tBoundZ < bestDist) bestDist = tBoundZ;
      }

      return WasmBridge.clamp(bestDist, this.camMinDist, maxDist);
    },

    update(dt) {
      if (!this.active || !this.scene || !this.camera || !this.playerRoot) return;
      this.elapsedTime += dt;

      // Animate character, doors, drawers, switches, and missions
      if (this.playerAnim) this.playerAnim.update(dt);
      this.interactables.update(dt);
      MissionManager.update(dt, this.playerRoot.position);

      if (this.waypointMesh) {
        this.waypointMesh.rotation.y += dt * 1.2;
      }

      if (this.phase === 'playing') {
        const locked = InventorySystem.isOpen || this.letterOpen || (this.playerAnim && this.playerAnim.isMovementLocked());
        let mx = 0, mz = 0;

        if (!locked) {
          if (this.keys['KeyW'] || this.keys['ArrowUp']) mz -= 1;
          if (this.keys['KeyS'] || this.keys['ArrowDown']) mz += 1;
          if (this.keys['KeyA'] || this.keys['ArrowLeft']) mx -= 1;
          if (this.keys['KeyD'] || this.keys['ArrowRight']) mx += 1;
          if (Math.abs(this.joyVec.x) > 0.08 || Math.abs(this.joyVec.y) > 0.08) {
            mx += this.joyVec.x;
            mz += this.joyVec.y;
          }
        }

        const mag = Math.hypot(mx, mz);
        // WASD strictly plays `move`; holding `R` (or mobile RUN toggle) plays `run`
        const isRunning = !this.isCrouching && Boolean(this.keys['KeyR'] || this.touchSprint);
        const maxSpeed = this.isCrouching ? this.speeds.crouch : (isRunning ? this.speeds.run : this.speeds.move);

        let targetVelX = 0;
        let targetVelZ = 0;

        if (mag > 0.08) {
          const inputScale = Math.min(1, mag);
          const nx = mx / mag;
          const nz = mz / mag;
          const fx = -Math.sin(this.camYaw), fz = -Math.cos(this.camYaw);
          const rx = Math.cos(this.camYaw), rz = -Math.sin(this.camYaw);
          const dx = fx * (-nz) + rx * nx;
          const dz = fz * (-nz) + rz * nx;

          targetVelX = dx * maxSpeed * inputScale;
          targetVelZ = dz * maxSpeed * inputScale;
        }

        // Framerate-independent acceleration / deceleration for jitter-free motion
        const accelRate = mag > 0.08 ? 14.0 : 18.0;
        const velAlpha = 1 - Math.exp(-accelRate * dt);
        this.velX = WasmBridge.lerp(this.velX, targetVelX, velAlpha);
        this.velZ = WasmBridge.lerp(this.velZ, targetVelZ, velAlpha);
        if (Math.hypot(this.velX, this.velZ) < 0.03 && mag <= 0.08) {
          this.velX = 0;
          this.velZ = 0;
        }

        const prevX = this.playerRoot.position.x;
        const prevZ = this.playerRoot.position.z;
        const nextX = prevX + this.velX * dt;
        const nextZ = prevZ + this.velZ * dt;

        // Resolve map wall & closed door AABB collisions via WasmBridge
        const resolved = WasmBridge.resolvePlayerColliders(nextX, nextZ, this.playerRadius, this.colliders);
        const lim = this.worldHalfSize - 2.0;
        this.playerRoot.position.x = WasmBridge.clamp(resolved.x, -lim, lim);
        this.playerRoot.position.z = WasmBridge.clamp(resolved.z, -lim, lim);

        const movedX = this.playerRoot.position.x - prevX;
        const movedZ = this.playerRoot.position.z - prevZ;
        const actualSpeed = dt > 0.0001 ? Math.hypot(movedX, movedZ) / dt : 0;

        if (mag > 0.08 && Math.hypot(targetVelX, targetVelZ) > 0.05) {
          const targetAngle = Math.atan2(targetVelX, targetVelZ);
          let diff = targetAngle - this.playerRoot.rotation.y;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const turnAlpha = 1 - Math.exp(-12.0 * dt);
          this.playerRoot.rotation.y += diff * turnAlpha;
        }

        // Sync movement animation (`move`, `run`, `crouch`, `idle`) & playback rate with actual ground speed
        if (this.playerAnim && !this.playerAnim.oneShotName && this.isGrounded) {
          if (actualSpeed > 0.14) {
            const animKey = this.isCrouching ? 'crouch' : (isRunning ? 'run' : 'move');
            this.playerAnim.play(animKey);
            if (this.playerAnim.activeAction) {
              const refSpeed = this.isCrouching ? 1.8 : (isRunning ? 6.0 : 3.0);
              const cfgSpeed = (this.playerAnim.registry[animKey] && this.playerAnim.registry[animKey].speed) || 1.0;
              this.playerAnim.activeAction.timeScale = WasmBridge.clamp((actualSpeed / refSpeed) * cfgSpeed, 0.65, 1.55);
            }
          } else {
            const idleKey = this.isCrouching ? 'crouch' : 'idle';
            this.playerAnim.play(idleKey);
            if (this.playerAnim.activeAction) {
              const cfgSpeed = (this.playerAnim.registry[idleKey] && this.playerAnim.registry[idleKey].speed) || 1.0;
              this.playerAnim.activeAction.timeScale = cfgSpeed;
            }
          }
        }

        // Vertical jump & gravity (with optional raised interior floors)
        const groundY = this.getGroundHeight(this.playerRoot.position.x, this.playerRoot.position.z);
        if (!this.isGrounded || this.velocityY !== 0) {
          this.playerRoot.position.y += this.velocityY * dt;
          this.velocityY -= this.speeds.gravity * dt;
          if (this.velocityY <= 0 && this.playerRoot.position.y <= groundY) {
            this.playerRoot.position.y = groundY;
            this.velocityY = 0;
            this.isGrounded = true;
          }
        } else if (Math.abs(this.playerRoot.position.y - groundY) > 0.002) {
          // Smoothly step up/down when crossing onto raised floors (e.g. house interiors)
          const stepAlpha = 1 - Math.exp(-16.0 * dt);
          this.playerRoot.position.y = WasmBridge.lerp(this.playerRoot.position.y, groundY, stepAlpha);
          if (Math.abs(this.playerRoot.position.y - groundY) < 0.004) this.playerRoot.position.y = groundY;
        }

        // Update live WASM waypoint distance readout
        if (this.waypointData) {
          const d = WasmBridge.dist2d(
            this.playerRoot.position.x,
            this.playerRoot.position.z,
            this.waypointData.x,
            this.waypointData.z
          );
          const distEl = document.getElementById('game-distance-readout');
          if (distEl) distEl.textContent = `${this.waypointData.label}: ${Math.max(0, Math.round(d))} m`;
        }

        // Third-Person Follow Camera Synced to Character Speed + Wall Collision
        const runZoomOut = (isRunning && actualSpeed > 1.5) ? 0.42 : 0;
        const maxCamDist = this.camConfig.distance + runZoomOut;
        const eyeH = this.isCrouching ? this.camConfig.crouchHeight : this.camConfig.standHeight;
        const camDirX = Math.sin(this.camYaw);
        const camDirZ = Math.cos(this.camYaw);

        const targetFocusX = this.playerRoot.position.x;
        const targetFocusY = this.playerRoot.position.y + (this.isCrouching ? 0.98 : 1.42);
        const targetFocusZ = this.playerRoot.position.z;

        if (!this.camInitialized) {
          this.camFocusPos.set(targetFocusX, targetFocusY, targetFocusZ);
          this.camInitialized = true;
        } else {
          // Camera follow speed automatically scales with character speed so it never lags or rubber-bands
          const followRate = 14.0 + actualSpeed * 1.6;
          const focusAlpha = 1 - Math.exp(-followRate * dt);
          this.camFocusPos.x = WasmBridge.lerp(this.camFocusPos.x, targetFocusX, focusAlpha);
          this.camFocusPos.y = WasmBridge.lerp(this.camFocusPos.y, targetFocusY, focusAlpha);
          this.camFocusPos.z = WasmBridge.lerp(this.camFocusPos.z, targetFocusZ, focusAlpha);
        }

        const safeDist = this.computeSafeCameraDistance(
          this.camFocusPos.x,
          this.camFocusPos.z,
          camDirX,
          camDirZ,
          maxCamDist
        );

        if (safeDist < this.currentCamDist) {
          // Wall hit: pull in immediately so camera never clips behind walls/hedges
          this.currentCamDist = safeDist;
        } else {
          // Clear space: ease back out smoothly (framerate-independent)
          const pullOutAlpha = 1 - Math.exp(-8.5 * dt);
          this.currentCamDist = WasmBridge.lerp(this.currentCamDist, safeDist, pullOutAlpha);
        }

        const closeLift = this.currentCamDist < 0.9 ? (1 - this.currentCamDist / 0.9) * 0.24 : 0;
        const desiredCamX = this.camFocusPos.x + camDirX * this.currentCamDist;
        const desiredCamZ = this.camFocusPos.z + camDirZ * this.currentCamDist;
        const desiredCamY = Math.max(0.65, this.playerRoot.position.y + eyeH + closeLift + this.camPitch * 2.4);

        const camYAlpha = 1 - Math.exp(-14.0 * dt);
        this.camera.position.x = desiredCamX;
        this.camera.position.y = WasmBridge.lerp(this.camera.position.y, desiredCamY, camYAlpha);
        this.camera.position.z = desiredCamZ;

        this.camera.lookAt(
          this.camFocusPos.x - camDirX * 2.4,
          this.camFocusPos.y - this.camPitch * 1.4,
          this.camFocusPos.z - camDirZ * 2.4
        );

        this.updateCrosshairPrompt();
      } else {
        // Cutscene / Phone Call Framing Camera (Wall-Safe)
        const px = this.playerRoot.position.x;
        const py = this.playerRoot.position.y;
        const pz = this.playerRoot.position.z;
        const angle = this.playerRoot.rotation.y;
        const rawDx = Math.sin(angle) * 2.7 + Math.cos(angle) * 1.1;
        const rawDz = Math.cos(angle) * 2.7 - Math.sin(angle) * 1.1;
        const rawLen = Math.hypot(rawDx, rawDz) || 1;
        const safeCutDist = this.computeSafeCameraDistance(px, pz, rawDx / rawLen, rawDz / rawLen, rawLen);

        this.camera.position.set(
          px + (rawDx / rawLen) * safeCutDist,
          py + 1.65 + Math.sin(this.elapsedTime * 0.6) * 0.04,
          pz + (rawDz / rawLen) * safeCutDist
        );
        this.camera.lookAt(px, py + 1.35, pz);
      }

      LobbyStage.renderer.render(this.scene, this.camera);
    },

    disposeScene() {
      this.interactables.clear();
      this.colliders = [];
      this.groundZones = [];
      this.waypointMesh = null;
      this.waypointData = null;

      if (!this.scene) return;
      this.scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
      this.scene = null;
      this.mapRoot = null;
      this.propsGroup = null;
      this.playerRoot = null;
      this.playerAnim = null;
      this.playerFlashlight = null;
    }
  };

  /* =========================================================================
     4. LOBBY CONTROLLER & INPUT ROUTER
     - Zero hardcoded story text: binds strictly to remote `game-config.json`.
     ========================================================================= */
  const LobbyController = {
    getChapterState(ch) {
      if (!AssetManager.config || !ch) return 'offline';
      if (ch.id > AssetManager.config.latestReleased) return 'unreleased';
      if (ch.id <= SaveStore.meta.completedStory) return 'solved';
      if (ch.id === SaveStore.meta.completedStory + 1) return 'active';
      return 'locked';
    },

    refreshUI() {
      const cfg = AssetManager.config;
      const solved = SaveStore.meta.completedStory;

      // Top-left progress bar
      const progTxt = document.getElementById('hud-progress-text');
      const progBar = document.getElementById('hud-progress-bar');
      if (progTxt) progTxt.textContent = `${solved} / ${CONFIG.TOTAL_PARTS}`;
      if (progBar) progBar.style.width = `${(solved / CONFIG.TOTAL_PARTS) * 100}%`;

      // Assets modal fields
      const baseStat = document.getElementById('cache-base-status');
      const partStat = document.getElementById('cache-part-status');
      if (!cfg) {
        if (baseStat) baseStat.textContent = "Config Offline";
        if (partStat) partStat.textContent = "Config Offline";
      } else {
        const needsBase = AssetManager.needsBaseDownload();
        if (baseStat) {
          baseStat.textContent = needsBase
            ? `Needs Download (${cfg.baseModels.sizeMB || '?'} MB)`
            : `Cached (v${SaveStore.meta.installedBaseVersion})`;
        }
        if (partStat) partStat.textContent = `Unified Config (v${cfg.version})`;
      }

      this.renderChapterList();
      this.renderBottomDock();
    },

    renderChapterList() {
      const listEl = document.getElementById('story-list-container');
      const metaEl = document.getElementById('cases-manifest-meta');
      const summaryEl = document.getElementById('selected-case-summary');
      if (!listEl) return;

      listEl.innerHTML = '';
      const cfg = AssetManager.config;

      if (!cfg || !cfg.chapters.length) {
        if (metaEl) metaEl.textContent = "game-config.json not synced";
        if (summaryEl) summaryEl.classList.add('hidden');
        listEl.innerHTML = `<div class="text-xs font-mono-ui text-slate-400 p-4 border border-white/10 bg-black/30 text-center">No chapters loaded. Upload game-config.json to GitHub and click Sync.</div>`;
        return;
      }

      if (metaEl) metaEl.textContent = `CONFIG v${cfg.version} • RELEASED ${cfg.latestReleased}/${CONFIG.TOTAL_PARTS}`;

      cfg.chapters.forEach((ch) => {
        const st = this.getChapterState(ch);
        const isSelected = SaveStore.meta.selectedStory === ch.id;
        const badgeMap = { solved: 'SOLVED', active: 'ACTIVE', locked: 'LOCKED', unreleased: 'SOON' };

        const row = document.createElement('button');
        row.type = 'button';
        row.className = `case-row ${isSelected ? 'selected' : ''} w-full px-3.5 py-3 text-left flex items-center justify-between gap-3`;
        row.innerHTML = `
          <div class="min-w-0">
            <div class="font-mono-ui text-[10px] ${st === 'locked' || st === 'unreleased' ? 'text-slate-500' : 'text-[#e6a82e]'}">PART 0${ch.id}</div>
            <div class="font-game text-base font-bold uppercase truncate ${st === 'locked' || st === 'unreleased' ? 'text-slate-400' : 'text-white'}">${ch.title}</div>
          </div>
          <span class="font-mono-ui text-[10px] px-2 py-0.5 border border-white/10 bg-black/40 text-slate-300 shrink-0">${badgeMap[st] || ''}</span>
        `;

        row.addEventListener('click', () => {
          if (st === 'locked') {
            HorrorAudio.playLockSFX();
            UIUtils.openNotice(`PART 0${ch.id} LOCKED`, `Complete Part 0${SaveStore.meta.completedStory + 1} first.`);
            return;
          }
          if (st === 'unreleased') {
            HorrorAudio.playLockSFX();
            UIUtils.openNotice("COMING SOON", `Part 0${ch.id} is not released yet.`);
            return;
          }
          HorrorAudio.playClickSFX();
          SaveStore.meta.selectedStory = ch.id;
          SaveStore.save();
          this.refreshUI();
        });

        listEl.appendChild(row);
      });

      const selected = AssetManager.getChapter(SaveStore.meta.selectedStory);
      if (selected && summaryEl) {
        summaryEl.classList.remove('hidden');
        document.getElementById('detail-part-tag').textContent = `PART 0${selected.id} / 0${CONFIG.TOTAL_PARTS}`;
        document.getElementById('detail-version-tag').textContent = `v${cfg.version}`;
        document.getElementById('detail-title').textContent = selected.title;
        document.getElementById('detail-briefing').textContent = selected.briefing || '';
      }
    },

    renderBottomDock() {
      const cfg = AssetManager.config;
      const tagEl = document.getElementById('dock-part-tag');
      const titleEl = document.getElementById('dock-part-title');
      const dotEl = document.getElementById('dock-cache-dot');
      const btn = document.getElementById('btn-main-action');
      const btnTxt = document.getElementById('btn-main-text');
      if (!btn || !btnTxt) return;

      btn.classList.remove('state-download', 'state-disabled');
      btn.disabled = false;

      if (!cfg) {
        if (tagEl) tagEl.textContent = "OFFLINE";
        if (titleEl) titleEl.textContent = "SYNC CONFIG";
        if (dotEl) dotEl.className = "w-1.5 h-1.5 rounded-full bg-red-500";
        btn.classList.add('state-download');
        btnTxt.textContent = "SYNC CONFIG";
        return;
      }

      const chapter = AssetManager.getChapter(SaveStore.meta.selectedStory);
      if (!chapter) {
        if (tagEl) tagEl.textContent = "NO CHAPTERS";
        if (titleEl) titleEl.textContent = "EMPTY CONFIG";
        btn.classList.add('state-disabled');
        btn.disabled = true;
        btnTxt.textContent = "UNAVAILABLE";
        return;
      }

      const state = this.getChapterState(chapter);
      const needsBase = AssetManager.needsBaseDownload();

      if (tagEl) tagEl.textContent = `PART 0${chapter.id} / 0${CONFIG.TOTAL_PARTS}`;
      if (titleEl) titleEl.textContent = chapter.title;
      if (dotEl) dotEl.className = `w-1.5 h-1.5 rounded-full ${needsBase ? 'bg-[#e6a82e]' : 'bg-emerald-400'}`;

      if (AssetManager.isDownloading) {
        btn.classList.add('state-disabled');
        btn.disabled = true;
        btnTxt.textContent = "DOWNLOADING";
      } else if (state === 'locked' || state === 'unreleased') {
        btn.classList.add('state-disabled');
        btn.disabled = true;
        btnTxt.textContent = state === 'locked' ? "LOCKED" : "COMING SOON";
      } else if (needsBase) {
        btn.classList.add('state-download');
        btnTxt.textContent = cfg.baseModels.sizeMB ? `DOWNLOAD (${cfg.baseModels.sizeMB} MB)` : "DOWNLOAD ASSETS";
      } else {
        btnTxt.textContent = state === 'solved' ? `REPLAY PART 0${chapter.id}` : "START";
      }
    },

    async syncAll() {
      const cfg = await AssetManager.loadGameConfig();
      await WasmBridge.init(cfg ? cfg.wasmModule : null);
      if (cfg && !AssetManager.needsBaseDownload()) {
        LobbyStage.loadLobbyCharacter();
      }
      this.refreshUI();
    }
  };

  /* =========================================================================
     5. SETTINGS, INPUT BINDING & MAIN RENDER LOOP
     ========================================================================= */
  let isDraggingLobby = false;
  let lobbyDragX = 0, lobbyDragY = 0;
  let lastFrameTime = 0, fpsCount = 0, fpsTimer = 0;

  function getMouseSensitivity() {
    const raw = Number(SaveStore.meta.settings.sensitivity);
    const pct = Number.isFinite(raw) ? WasmBridge.clamp(raw, 10, 200) : 100;
    return pct / 100;
  }

  async function toggleFullscreen() {
    const autoLock = GameWorld.active && GameWorld.phase === 'playing' && !GameWorld.hasOpenOverlay();
    const ok = await PointerLockManager.toggleFullscreen(autoLock);
    if (!ok) UIUtils.showToast("Press F11 for fullscreen");
    syncFullscreenUI();
  }

  function syncFullscreenUI() {
    const isFs = PointerLockManager.isFullscreen();
    const label = document.getElementById('fullscreen-btn-label');
    const pill = document.getElementById('fullscreen-status-pill');
    const topBtn = document.getElementById('btn-top-fullscreen');
    if (label) label.textContent = isFs ? "Exit Fullscreen" : "Fullscreen";
    if (pill) {
      pill.textContent = isFs ? "ON" : "OFF";
      pill.className = isFs ? "font-mono-ui text-[10px] text-[#e6a82e]" : "font-mono-ui text-[10px] text-slate-400";
    }
    if (topBtn) topBtn.classList.toggle('active', isFs);

    // Automatically lock cursor & sync mouse/trackpad when entering fullscreen in-game
    if (isFs && GameWorld.active && GameWorld.phase === 'playing' && !GameWorld.hasOpenOverlay()) {
      PointerLockManager.requestLock();
    }
    GameWorld.syncPointerLockHint();
  }

  function applySettingsUI() {
    const s = SaveStore.meta.settings;
    if (typeof s.sensitivity !== 'number' || !Number.isFinite(s.sensitivity)) {
      s.sensitivity = 100;
    }
    LobbyStage.applyGraphics();
    GameWorld.updateMobileControlsVisibility();

    document.querySelectorAll('.gfx-opt-btn').forEach((btn) => btn.classList.toggle('selected', btn.dataset.gfx === s.graphics));
    document.querySelectorAll('.fps-opt-btn').forEach((btn) => btn.classList.toggle('selected', Number(btn.dataset.fps) === Number(s.fpsCap)));
    document.querySelectorAll('.touch-opt-btn').forEach((btn) => btn.classList.toggle('selected', btn.dataset.touch === (s.touchMode || 'auto')));

    const sensSlider = document.getElementById('slider-sensitivity');
    const sensVal = document.getElementById('settings-sens-val');
    if (sensSlider) sensSlider.value = String(s.sensitivity);
    if (sensVal) sensVal.textContent = `${(s.sensitivity / 100).toFixed(2)}x`;
  }

  function bindAllEvents() {
    const canvas = document.getElementById('three-3d-canvas');

    // Initialize PointerLockManager so fullscreen/gameplay hides cursor & syncs mouse/trackpad
    PointerLockManager.init(canvas, () => {
      GameWorld.isDraggingLook = false;
      GameWorld.syncPointerLockHint();
    });

    // Mouse Click / Drag (360° Lobby Rotation + Pointer-Lock / Drag In-Game Look)
    canvas.addEventListener('mousedown', (e) => {
      if (!GameWorld.active) {
        isDraggingLobby = true;
        lobbyDragX = e.clientX;
        lobbyDragY = e.clientY;
      } else if (GameWorld.phase === 'playing' && !GameWorld.hasOpenOverlay()) {
        if (!PointerLockManager.isLocked) {
          PointerLockManager.requestLock();
        }
        GameWorld.isDraggingLook = true;
        GameWorld.lastLookX = e.clientX;
        GameWorld.lastLookY = e.clientY;
      }
    });

    window.addEventListener('mouseup', () => {
      isDraggingLobby = false;
      GameWorld.isDraggingLook = false;
    });

    window.addEventListener('mousemove', (e) => {
      if (!GameWorld.active && isDraggingLobby) {
        LobbyStage.targetYaw -= (e.clientX - lobbyDragX) * 0.008;
        LobbyStage.targetPitch = WasmBridge.clamp(LobbyStage.targetPitch + (e.clientY - lobbyDragY) * 0.003, -0.18, 0.32);
        lobbyDragX = e.clientX;
        lobbyDragY = e.clientY;
        return;
      }

      if (!GameWorld.active || GameWorld.phase !== 'playing' || GameWorld.hasOpenOverlay()) return;

      const sens = getMouseSensitivity();

      if (PointerLockManager.isLocked) {
        // Direct hardware/trackpad delta synced to screen (clamped to block browser jump spikes)
        const dx = WasmBridge.clamp(e.movementX || 0, -120, 120);
        const dy = WasmBridge.clamp(e.movementY || 0, -120, 120);
        GameWorld.camYaw -= dx * 0.0024 * sens;
        GameWorld.camPitch = WasmBridge.clamp(GameWorld.camPitch + dy * 0.0018 * sens, -0.35, 0.72);
      } else if (GameWorld.isDraggingLook) {
        GameWorld.camYaw -= (e.clientX - GameWorld.lastLookX) * 0.0055 * sens;
        GameWorld.camPitch = WasmBridge.clamp(GameWorld.camPitch + (e.clientY - GameWorld.lastLookY) * 0.0038 * sens, -0.35, 0.72);
        GameWorld.lastLookX = e.clientX;
        GameWorld.lastLookY = e.clientY;
      }
    });

    // Touch Drag
    canvas.addEventListener('touchstart', (e) => {
      for (const t of e.changedTouches) {
        if (!GameWorld.active && !isDraggingLobby) {
          isDraggingLobby = true;
          lobbyDragX = t.clientX;
          lobbyDragY = t.clientY;
        } else if (GameWorld.active && GameWorld.phase === 'playing' && GameWorld.lookTouchId === null) {
          GameWorld.lookTouchId = t.identifier;
          GameWorld.lastLookX = t.clientX;
          GameWorld.lastLookY = t.clientY;
        }
      }
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (!GameWorld.active && isDraggingLobby) {
          LobbyStage.targetYaw -= (t.clientX - lobbyDragX) * 0.009;
          LobbyStage.targetPitch = WasmBridge.clamp(LobbyStage.targetPitch + (t.clientY - lobbyDragY) * 0.0035, -0.18, 0.32);
          lobbyDragX = t.clientX;
          lobbyDragY = t.clientY;
        } else if (GameWorld.active && t.identifier === GameWorld.lookTouchId) {
          GameWorld.camYaw -= (t.clientX - GameWorld.lastLookX) * 0.0075;
          GameWorld.camPitch = WasmBridge.clamp(GameWorld.camPitch + (t.clientY - GameWorld.lastLookY) * 0.005, -0.35, 0.72);
          GameWorld.lastLookX = t.clientX;
          GameWorld.lastLookY = t.clientY;
        }
      }
    }, { passive: true });

    window.addEventListener('touchend', (e) => {
      isDraggingLobby = false;
      for (const t of e.changedTouches) {
        if (t.identifier === GameWorld.lookTouchId) GameWorld.lookTouchId = null;
      }
    }, { passive: true });

    // Virtual Mobile Joystick
    const joyZone = document.getElementById('joystick-zone');
    const joyKnob = document.getElementById('joystick-knob');
    let joyTouchId = null, joyMouse = false;
    const setJoy = (cx, cy) => {
      const r = joyZone.getBoundingClientRect();
      let dx = cx - (r.left + r.width / 2);
      let dy = cy - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy), maxR = 36;
      if (d > maxR) { dx = (dx / d) * maxR; dy = (dy / d) * maxR; }
      joyKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
      GameWorld.joyVec.x = dx / maxR;
      GameWorld.joyVec.y = dy / maxR;
    };
    const resetJoy = () => {
      joyTouchId = null; joyMouse = false;
      joyKnob.style.transform = 'translate(-50%,-50%)';
      GameWorld.joyVec.x = 0; GameWorld.joyVec.y = 0;
    };
    joyZone.addEventListener('touchstart', (e) => { e.stopPropagation(); if (joyTouchId === null) { joyTouchId = e.changedTouches[0].identifier; setJoy(e.changedTouches[0].clientX, e.changedTouches[0].clientY); } }, { passive: true });
    joyZone.addEventListener('touchmove', (e) => { e.stopPropagation(); for (const t of e.changedTouches) if (t.identifier === joyTouchId) setJoy(t.clientX, t.clientY); }, { passive: true });
    joyZone.addEventListener('touchend', (e) => { for (const t of e.changedTouches) if (t.identifier === joyTouchId) resetJoy(); }, { passive: true });
    joyZone.addEventListener('mousedown', (e) => { e.stopPropagation(); joyMouse = true; setJoy(e.clientX, e.clientY); });
    window.addEventListener('mousemove', (e) => { if (joyMouse) setJoy(e.clientX, e.clientY); });
    window.addEventListener('mouseup', () => { if (joyMouse) resetJoy(); });

    // Keyboard Controls
    window.addEventListener('keydown', (e) => {
      GameWorld.keys[e.code] = true;
      if (!GameWorld.active) return;

      if (GameWorld.phase === 'phone') {
        if (MissionManager.phoneState === 'ringing') {
          if (e.code === 'KeyE' || e.code === 'Enter') MissionManager.acceptPhoneCall();
          else if (e.code === 'KeyX' || e.code === 'Backspace') MissionManager.declinePhoneCall();
        } else if (MissionManager.phoneState === 'talking') {
          if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); MissionManager.advanceDialogue(); }
        } else if (MissionManager.phoneState === 'choice') {
          if (e.code === 'Digit1' || e.code === 'Enter') MissionManager.acceptChoice();
          else if (e.code === 'Digit2') MissionManager.rejectChoice();
        }
        return;
      }

      if (GameWorld.phase === 'playing') {
        if (e.code === 'KeyE') { e.preventDefault(); InventorySystem.toggle(); return; }
        if (e.code === 'KeyZ') { e.preventDefault(); GameWorld.readClueAction(); return; }
        if (e.code === 'Escape') {
          if (GameWorld.letterOpen) GameWorld.closeClueModal();
          else if (InventorySystem.isOpen) InventorySystem.close();
          else if (!PointerLockManager.isLocked) {
            PointerLockManager.exitLock();
            UIUtils.openModal('modal-settings');
            GameWorld.syncPointerLockHint();
          }
          return;
        }
        if (InventorySystem.isOpen || GameWorld.letterOpen) return;

        if (e.code === 'Space') { e.preventDefault(); GameWorld.triggerJump(); }
        else if (e.code === 'KeyC') GameWorld.toggleCrouch();
        else if (e.code === 'KeyQ') GameWorld.interactAction('pickup');
        else if (e.code === 'KeyF') GameWorld.interactAction('use');
        else if (e.code === 'KeyX') GameWorld.dropMainHandItem();
        else if (e.code === 'KeyT') GameWorld.toggleFlashlight();
        else if (e.code.startsWith('Digit')) {
          const num = Number(e.code.replace('Digit', ''));
          if (num >= 1 && num <= 8) InventorySystem.equipSlot(num - 1);
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      GameWorld.keys[e.code] = false;
    });

    // Top Bar Buttons
    document.getElementById('btn-audio-toggle').addEventListener('click', () => HorrorAudio.toggle());
    document.getElementById('btn-top-sync').addEventListener('click', () => LobbyController.syncAll());
    document.getElementById('btn-top-fullscreen').addEventListener('click', toggleFullscreen);

    const openSettings = () => {
      HorrorAudio.playClickSFX();
      PointerLockManager.exitLock();
      syncFullscreenUI();
      UIUtils.openModal('modal-settings');
      GameWorld.syncPointerLockHint();
    };
    document.getElementById('btn-open-settings').addEventListener('click', openSettings);
    document.getElementById('btn-game-settings').addEventListener('click', openSettings);
    document.getElementById('btn-close-settings').addEventListener('click', () => {
      UIUtils.closeModal('modal-settings');
      if (GameWorld.active && GameWorld.phase === 'playing' && PointerLockManager.isFullscreen()) {
        PointerLockManager.requestLock();
      }
      GameWorld.syncPointerLockHint();
    });

    const openCases = () => { HorrorAudio.playClickSFX(); LobbyController.renderChapterList(); UIUtils.openModal('modal-cases'); };
    document.getElementById('rail-btn-cases').addEventListener('click', openCases);
    document.getElementById('btn-open-case-drawer').addEventListener('click', openCases);
    document.getElementById('btn-close-cases').addEventListener('click', () => UIUtils.closeModal('modal-cases'));

    document.getElementById('rail-btn-files').addEventListener('click', () => {
      HorrorAudio.playClickSFX();
      AssetManager.updateStorageEstimate();
      LobbyController.refreshUI();
      UIUtils.openModal('modal-assets');
    });
    document.getElementById('btn-close-assets').addEventListener('click', () => UIUtils.closeModal('modal-assets'));
    document.getElementById('btn-asset-refresh').addEventListener('click', () => LobbyController.syncAll());
    document.getElementById('btn-asset-clear').addEventListener('click', async () => {
      await AssetManager.clearAllCaches();
      LobbyController.refreshUI();
    });

    document.getElementById('rail-btn-controls').addEventListener('click', () => { HorrorAudio.playClickSFX(); UIUtils.openModal('modal-controls'); });
    document.getElementById('btn-close-controls').addEventListener('click', () => UIUtils.closeModal('modal-controls'));

    // Primary START / DOWNLOAD / SYNC CTA
    document.getElementById('btn-main-action').addEventListener('click', async () => {
      if (!AssetManager.config) {
        await LobbyController.syncAll();
        return;
      }
      const chapter = AssetManager.getChapter(SaveStore.meta.selectedStory);
      if (!chapter) return;

      if (AssetManager.needsBaseDownload()) {
        HorrorAudio.playClickSFX();
        await AssetManager.downloadBaseAssets(() => LobbyController.refreshUI());
      } else {
        await HorrorAudio.ensureReady(true);
        HorrorAudio.playStartBoomSFX();
        await GameWorld.start(chapter);
      }
    });

    // Settings Modal Controls
    document.getElementById('btn-toggle-fullscreen').addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', syncFullscreenUI);
    document.addEventListener('webkitfullscreenchange', syncFullscreenUI);
    document.getElementById('btn-exit-to-lobby').addEventListener('click', () => GameWorld.exitToLobby());

    document.querySelectorAll('.gfx-opt-btn').forEach((b) => b.addEventListener('click', () => {
      SaveStore.meta.settings.graphics = b.dataset.gfx;
      SaveStore.save();
      applySettingsUI();
    }));
    document.querySelectorAll('.fps-opt-btn').forEach((b) => b.addEventListener('click', () => {
      SaveStore.meta.settings.fpsCap = Number(b.dataset.fps);
      SaveStore.save();
      applySettingsUI();
    }));
    document.querySelectorAll('.touch-opt-btn').forEach((b) => b.addEventListener('click', () => {
      SaveStore.meta.settings.touchMode = b.dataset.touch;
      SaveStore.save();
      applySettingsUI();
    }));

    const volSlider = document.getElementById('slider-volume');
    volSlider.value = SaveStore.meta.settings.volume;
    document.getElementById('settings-vol-val').textContent = `${SaveStore.meta.settings.volume}%`;
    volSlider.addEventListener('input', (e) => {
      SaveStore.meta.settings.volume = Number(e.target.value);
      document.getElementById('settings-vol-val').textContent = `${SaveStore.meta.settings.volume}%`;
      HorrorAudio.updateVolume();
      SaveStore.save();
    });

    // Mouse Sensitivity Slider (0.10x to 2.00x)
    const sensSlider = document.getElementById('slider-sensitivity');
    const sensVal = document.getElementById('settings-sens-val');
    if (sensSlider) {
      const initSens = Number(SaveStore.meta.settings.sensitivity) || 100;
      sensSlider.value = String(initSens);
      if (sensVal) sensVal.textContent = `${(initSens / 100).toFixed(2)}x`;
      sensSlider.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        SaveStore.meta.settings.sensitivity = val;
        if (sensVal) sensVal.textContent = `${(val / 100).toFixed(2)}x`;
        SaveStore.save();
      });
    }

    // In-Game HUD & Story Buttons
    document.getElementById('btn-close-notice').addEventListener('click', () => UIUtils.closeModal('modal-notice'));
    document.getElementById('btn-call-accept').addEventListener('click', () => MissionManager.acceptPhoneCall());
    document.getElementById('btn-call-decline').addEventListener('click', () => MissionManager.declinePhoneCall());
    document.getElementById('gta-subtitle-wrap').addEventListener('click', () => MissionManager.advanceDialogue());
    document.getElementById('btn-case-accept').addEventListener('click', () => MissionManager.acceptChoice());
    document.getElementById('btn-case-reject').addEventListener('click', () => MissionManager.rejectChoice());
    document.getElementById('btn-mission-retry').addEventListener('click', () => GameWorld.retryChapter());
    document.getElementById('btn-mission-lobby').addEventListener('click', () => GameWorld.exitToLobby());
    document.getElementById('btn-pass-continue').addEventListener('click', () => {
      UIUtils.closeModal('modal-mission-passed');
      GameWorld.setPhase('playing');
    });
    document.getElementById('btn-pass-lobby').addEventListener('click', () => GameWorld.exitToLobby());

    // Inventory & Evidence Modals
    document.getElementById('btn-hud-inv').addEventListener('click', () => InventorySystem.toggle());
    document.getElementById('btn-close-inventory').addEventListener('click', () => InventorySystem.close());
    document.getElementById('btn-inv-read-mh').addEventListener('click', () => {
      InventorySystem.close();
      GameWorld.readClueAction();
    });
    document.getElementById('btn-inv-drop-mh').addEventListener('click', () => GameWorld.dropMainHandItem());
    document.getElementById('btn-close-letter').addEventListener('click', () => GameWorld.closeClueModal());

    // Mobile Touch Buttons
    const bindTouch = (id, fn) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('touchstart', (e) => { e.preventDefault(); fn(); }, { passive: false });
      el.addEventListener('click', fn);
    };
    bindTouch('touch-btn-jump', () => GameWorld.triggerJump());
    bindTouch('touch-btn-crouch', () => GameWorld.toggleCrouch());
    bindTouch('touch-btn-pick', () => GameWorld.interactAction('pickup'));
    bindTouch('touch-btn-use', () => GameWorld.interactAction('use'));
    bindTouch('touch-btn-read', () => GameWorld.readClueAction());
    bindTouch('touch-btn-drop', () => GameWorld.dropMainHandItem());
    bindTouch('touch-btn-inv', () => InventorySystem.toggle());
    bindTouch('touch-btn-torch', () => GameWorld.toggleFlashlight());
    bindTouch('touch-btn-sprint', () => {
      GameWorld.touchSprint = !GameWorld.touchSprint;
      const b = document.getElementById('touch-btn-sprint');
      if (b) b.classList.toggle('active-btn', GameWorld.touchSprint);
    });

    window.addEventListener('resize', () => {
      LobbyStage.resize();
      GameWorld.resize();
    });
  }

  function animate(now) {
    requestAnimationFrame(animate);
    if (!now) now = performance.now();

    const minFrameMs = 1000 / (SaveStore.meta.settings.fpsCap || 60);
    const elapsedMs = now - lastFrameTime;
    if (elapsedMs < minFrameMs * 0.92) return;

    const dt = Math.min(elapsedMs / 1000, 0.05);
    lastFrameTime = now;

    fpsCount++;
    fpsTimer += dt;
    if (fpsTimer >= 0.6) {
      const el = document.getElementById('hud-fps-counter');
      if (el) el.textContent = String(Math.round(fpsCount / fpsTimer));
      fpsCount = 0;
      fpsTimer = 0;
    }

    if (GameWorld.active) {
      GameWorld.update(dt);
    } else {
      LobbyStage.update(dt);
    }
  }

  /* =========================================================================
     6. BOOTSTRAP
     ========================================================================= */
  window.addEventListener('DOMContentLoaded', async () => {
    try {
      SaveStore.load();
      LobbyStage.init();
      applySettingsUI();
      syncFullscreenUI();
      bindAllEvents();

      await LobbyController.syncAll();

      lastFrameTime = performance.now();
      animate(lastFrameTime);
    } catch (err) {
      console.error("Bootstrap error:", err);
    }
  });

  // Expose GameplayCore for console debugging or future plugins
  global.GameplayCore = {
    InventorySystem,
    MissionManager,
    GameWorld,
    LobbyController
  };
})(window);

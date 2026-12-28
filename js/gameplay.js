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
    PropManager,
    AmbientTrafficManager,
    HorrorAudio,
    LobbyStage
  } = Engine;

  /* =========================================================================
     1. INVENTORY SYSTEM (8 Bag Slots + 1 Main Hand)
     - Handles picking up GLB `PICKUP_*` & external `game_assets.json` props,
       swapping slots (1-8), dropping Main Hand, and save/restore serialization.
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

    serialize() {
      return {
        mainHand: this.mainHand ? { ...this.mainHand } : null,
        slots: this.slots.map((s) => (s ? { ...s } : null))
      };
    },

    restore(savedInv) {
      this.reset();
      if (!savedInv || typeof savedInv !== 'object') return;
      this.mainHand = savedInv.mainHand ? { ...savedInv.mainHand } : null;
      if (Array.isArray(savedInv.slots)) {
        for (let i = 0; i < this.slots.length; i++) {
          this.slots[i] = savedInv.slots[i] ? { ...savedInv.slots[i] } : null;
        }
      }
      this.syncHUD();
    },

    toggle() {
      this.isOpen = !this.isOpen;
      if (this.isOpen) {
        CaseNotebook.close();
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
     1B. CASE NOTEBOOK (Evidence Board Clue Linking + Collected Diary Pages)
     - Press [J] or click NOTES [J] to inspect evidence, link 2 related clues
       for deductions, or read Ajay's collected Diary Pages.
     ========================================================================= */
  const CaseNotebook = {
    isOpen: false,
    activeTab: 'clues', // 'clues' | 'diary'
    clues: [],          // [{ id, title, content }]
    diaryPages: [],     // [{ id, pageNumber, title, content }]
    linkedLeads: [],    // [deductionId]
    selectedClueIds: [],
    activeDiaryId: null,

    reset() {
      this.isOpen = false;
      this.activeTab = 'clues';
      this.clues = [];
      this.diaryPages = [];
      this.linkedLeads = [];
      this.selectedClueIds = [];
      this.activeDiaryId = null;
      UIUtils.closeModal('modal-notebook');
    },

    addClue(id, title, content) {
      if (!id) return;
      if (this.clues.some((c) => c.id === id)) return;
      this.clues.push({
        id,
        title: title || id,
        content: SaveStore.formatTemplate(content || '')
      });
      if (this.isOpen) this.render();
    },

    addDiaryPage(id, pageNumber, title, content) {
      if (!id) return;
      if (!this.diaryPages.some((p) => p.id === id)) {
        this.diaryPages.push({
          id,
          pageNumber: Number(pageNumber) || (this.diaryPages.length + 1),
          title: title || `Page ${this.diaryPages.length + 1}`,
          content: SaveStore.formatTemplate(content || '')
        });
        this.diaryPages.sort((a, b) => a.pageNumber - b.pageNumber);
      }
      this.activeDiaryId = id;
      if (this.isOpen) this.render();
    },

    serialize() {
      return {
        clues: this.clues.map((c) => ({ ...c })),
        diaryPages: this.diaryPages.map((p) => ({ ...p })),
        linkedLeads: [...this.linkedLeads]
      };
    },

    restore(saved) {
      this.reset();
      if (!saved || typeof saved !== 'object') return;
      if (Array.isArray(saved.clues)) this.clues = saved.clues.map((c) => ({ ...c }));
      if (Array.isArray(saved.diaryPages)) {
        this.diaryPages = saved.diaryPages.map((p) => ({ ...p })).sort((a, b) => a.pageNumber - b.pageNumber);
      }
      if (Array.isArray(saved.linkedLeads)) this.linkedLeads = [...saved.linkedLeads];
    },

    setTab(tab) {
      this.activeTab = tab === 'diary' ? 'diary' : 'clues';
      const tClues = document.getElementById('tab-notebook-clues');
      const tDiary = document.getElementById('tab-notebook-diary');
      const pClues = document.getElementById('panel-notebook-clues');
      const pDiary = document.getElementById('panel-notebook-diary');

      if (tClues) tClues.classList.toggle('active', this.activeTab === 'clues');
      if (tDiary) tDiary.classList.toggle('active', this.activeTab === 'diary');
      if (pClues) pClues.classList.toggle('hidden', this.activeTab !== 'clues');
      if (pDiary) pDiary.classList.toggle('hidden', this.activeTab !== 'diary');
      this.render();
    },

    toggle(preferredTab = null) {
      if (this.isOpen && (!preferredTab || preferredTab === this.activeTab)) {
        this.close();
        return;
      }
      InventorySystem.close();
      if (GameWorld.letterOpen) GameWorld.closeClueModal();
      PointerLockManager.exitLock();
      this.isOpen = true;
      if (preferredTab) this.activeTab = preferredTab;
      this.setTab(this.activeTab);
      UIUtils.openModal('modal-notebook');
      GameWorld.syncPointerLockHint();
      HorrorAudio.playClickSFX();
    },

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.selectedClueIds = [];
      UIUtils.closeModal('modal-notebook');
      if (GameWorld.active && GameWorld.phase === 'playing' && PointerLockManager.isFullscreen()) {
        PointerLockManager.requestLock();
      }
      GameWorld.syncPointerLockHint();
    },

    toggleClueSelection(clueId) {
      const idx = this.selectedClueIds.indexOf(clueId);
      if (idx !== -1) {
        this.selectedClueIds.splice(idx, 1);
      } else {
        if (this.selectedClueIds.length >= 2) this.selectedClueIds.shift();
        this.selectedClueIds.push(clueId);
      }
      HorrorAudio.playClickSFX();
      this.renderClues();
    },

    getConfiguredDeductions() {
      const globalDeds = (AssetManager.config && Array.isArray(AssetManager.config.deductions)) ? AssetManager.config.deductions : [];
      const chapDeds = (GameWorld.chapter && Array.isArray(GameWorld.chapter.deductions)) ? GameWorld.chapter.deductions : [];
      return [...globalDeds, ...chapDeds];
    },

    attemptLinkSelected() {
      if (this.selectedClueIds.length !== 2) {
        UIUtils.showToast("Select 2 clues to connect a lead");
        return;
      }
      const [a, b] = this.selectedClueIds;
      const deductions = this.getConfiguredDeductions();
      const matched = deductions.find((d) => {
        if (!d || !Array.isArray(d.clueIds) || d.clueIds.length < 2) return false;
        return d.clueIds.includes(a) && d.clueIds.includes(b);
      });

      if (!matched) {
        HorrorAudio.playLockSFX();
        UIUtils.showToast("These two clues do not form a lead");
        this.selectedClueIds = [];
        this.renderClues();
        return;
      }

      if (!this.linkedLeads.includes(matched.id)) {
        this.linkedLeads.push(matched.id);
        this.addClue(
          `lead_${matched.id}`,
          `LEAD: ${matched.title || matched.id}`,
          matched.resultText || "Connection confirmed."
        );
        HorrorAudio.playPickupBeep();
        UIUtils.showToast(matched.toast || `Lead unlocked: ${matched.title || matched.id}`);
        MissionManager.onDeductionSolved(matched.id);
        GameWorld.saveProgressNow();
      } else {
        UIUtils.showToast("Lead already deduced");
      }

      this.selectedClueIds = [];
      this.renderClues();
    },

    render() {
      if (this.activeTab === 'diary') this.renderDiary();
      else this.renderClues();
    },

    renderClues() {
      const grid = document.getElementById('notebook-clues-grid');
      const bar = document.getElementById('notebook-deduce-bar');
      const hint = document.getElementById('notebook-deduce-hint');
      if (!grid) return;

      grid.innerHTML = '';
      if (this.clues.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-xs font-mono-ui text-slate-400 p-4 border border-white/10 bg-black/30 text-center">No clues recorded yet. Inspect evidence [Z] or collect items [Q] in the world.</div>`;
        if (bar) bar.classList.add('hidden');
        return;
      }

      this.clues.forEach((c) => {
        const isSel = this.selectedClueIds.includes(c.id);
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `case-row ${isSel ? 'selected' : ''} p-3 text-left flex flex-col gap-1`;
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="font-game text-sm font-bold text-white uppercase truncate">${c.title}</span>
            <span class="font-mono-ui text-[9px] ${isSel ? 'text-[#e6a82e]' : 'text-slate-500'}">${isSel ? 'SELECTED' : 'CLUE'}</span>
          </div>
          <p class="text-[11px] font-mono-ui text-slate-300 leading-snug line-clamp-3">${c.content}</p>
        `;
        card.addEventListener('click', () => this.toggleClueSelection(c.id));
        grid.appendChild(card);
      });

      const hasDeductions = this.getConfiguredDeductions().length > 0 && this.clues.length >= 2;
      if (bar) bar.classList.toggle('hidden', !hasDeductions);
      if (hint) {
        hint.textContent = this.selectedClueIds.length === 2
          ? "2 clues selected — click LINK CLUES to deduce."
          : `Selected ${this.selectedClueIds.length}/2 clues to connect a lead.`;
      }
    },

    renderDiary() {
      const list = document.getElementById('notebook-diary-list');
      const titleEl = document.getElementById('notebook-diary-title');
      const bodyEl = document.getElementById('notebook-diary-body');
      if (!list) return;

      list.innerHTML = '';
      if (this.diaryPages.length === 0) {
        list.innerHTML = `<div class="text-xs font-mono-ui text-slate-400 p-3 border border-white/10 bg-black/30">No diary pages found yet.</div>`;
        if (titleEl) titleEl.textContent = "NO PAGES COLLECTED";
        if (bodyEl) bodyEl.textContent = "Search drawers, lockers, and rooms to uncover hidden diary entries.";
        return;
      }

      if (!this.activeDiaryId || !this.diaryPages.some((p) => p.id === this.activeDiaryId)) {
        this.activeDiaryId = this.diaryPages[0].id;
      }

      this.diaryPages.forEach((page) => {
        const isSel = page.id === this.activeDiaryId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `case-row ${isSel ? 'selected' : ''} px-3 py-2 text-left`;
        btn.innerHTML = `
          <div class="font-mono-ui text-[9px] text-[#e6a82e]">PAGE ${String(page.pageNumber).padStart(2, '0')}</div>
          <div class="font-game text-sm font-bold text-white uppercase truncate">${page.title}</div>
        `;
        btn.addEventListener('click', () => {
          this.activeDiaryId = page.id;
          HorrorAudio.playClickSFX();
          this.renderDiary();
        });
        list.appendChild(btn);
      });

      const active = this.diaryPages.find((p) => p.id === this.activeDiaryId);
      if (active) {
        if (titleEl) titleEl.textContent = `PAGE ${String(active.pageNumber).padStart(2, '0')} — ${active.title}`;
        if (bodyEl) bodyEl.textContent = active.content;
      }
    }
  };

  /* =========================================================================
     2. GTA-STYLE MISSION MANAGER
     Driven 100% by `chapter.missions` inside `game-config.json`.
     Supported step types:
       - delay            : Timed intro beat before next step
       - phone_call       : Ringing phone -> dialogues -> optional Accept/Reject
       - goto_zone        : 3D waypoint ring + live WASM distance until reached
       - interact_target  : Open door/drawer, toggle switch, sit, or unlock targetId
       - collect_item     : Pick up item matching itemId
       - inspect_clue     : Read/inspect clue or diary page matching clueId
       - deduce_lead      : Link clues inside Case Notebook [J] matching leadId
       - complete_chapter : Solve chapter & unlock next part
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

    startChapter(chapter, resumeSession = null) {
      this.reset();
      this.chapter = chapter;
      this.missions = Array.isArray(chapter && chapter.missions) ? chapter.missions : [];
      this.missionIdx = 0;
      this.stepIdx = 0;

      if (this.missions.length === 0) {
        GameWorld.setPhase('playing');
        this.updateObjectiveHUD("FREE ROAM", "", "Explore the city.");
        return;
      }

      if (resumeSession && typeof resumeSession.missionIdx === 'number' && resumeSession.missionIdx < this.missions.length) {
        const safeMission = Math.max(0, Math.min(this.missions.length - 1, resumeSession.missionIdx));
        const mSteps = (this.missions[safeMission] && this.missions[safeMission].steps) || [];
        const safeStep = Math.max(0, Math.min(Math.max(0, mSteps.length - 1), Number(resumeSession.stepIdx) || 0));
        this.beginMission(safeMission, safeStep, true);
      } else {
        this.beginMission(0, 0, false);
      }
    },

    reset() {
      this.clearTimers();
      this.hidePhoneAndChoiceUI();
      this.activeStep = null;
      this.phoneState = 'idle';
      this.dialogueIdx = 0;
      this.dialogueTimer = 0;
      this.callElapsed = 0;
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

    beginMission(index, startStepIdx = 0, isResume = false) {
      if (index >= this.missions.length) {
        GameWorld.triggerMissionPassed();
        return;
      }

      this.missionIdx = index;
      this.stepIdx = startStepIdx;
      const mission = this.missions[index];
      this.showBanner(
        isResume ? `RESUMED • MISSION ${String(index + 1).padStart(2, '0')}` : `MISSION ${String(index + 1).padStart(2, '0')}`,
        SaveStore.formatTemplate(mission.title || "OBJECTIVE")
      );
      this.beginStep(startStepIdx, isResume);
    },

    beginStep(index, isResume = false) {
      const mission = this.missions[this.missionIdx];
      if (!mission || !Array.isArray(mission.steps) || index >= mission.steps.length) {
        this.beginMission(this.missionIdx + 1, 0, false);
        return;
      }

      this.clearTimers();
      this.hidePhoneAndChoiceUI();
      GameWorld.setWaypoint(null);

      this.stepIdx = index;
      const step = mission.steps[index];
      this.activeStep = step;
      const counter = `STEP ${index + 1}/${mission.steps.length}`;
      this.updateObjectiveHUD(
        SaveStore.formatTemplate(mission.title || `MISSION ${this.missionIdx + 1}`),
        counter,
        SaveStore.formatTemplate(step.objective || '')
      );

      const distEl = document.getElementById('game-distance-readout');
      if (distEl) distEl.classList.add('hidden');

      if (!isResume && step.type !== 'complete_chapter') {
        GameWorld.saveProgressNow();
      }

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
          if (step.clueId && (
            CaseNotebook.clues.some((c) => c.id === step.clueId) ||
            CaseNotebook.diaryPages.some((p) => p.id === step.clueId)
          )) {
            this.completeCurrentStep();
            return;
          }
          if (step.waypoint) GameWorld.setWaypoint(step.waypoint, 2.5, step.label || "Clue");
          break;

        case 'deduce_lead':
          GameWorld.setPhase('playing');
          if (step.leadId && CaseNotebook.linkedLeads.includes(step.leadId)) {
            this.completeCurrentStep();
            return;
          }
          break;

        case 'complete_chapter':
          GameWorld.triggerMissionPassed(SaveStore.formatTemplate(step.summary || ''));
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
      if (completed.toast) UIUtils.showToast(SaveStore.formatTemplate(completed.toast));
      this.beginStep(this.stepIdx + 1, false);
    },

    /* --- Phone Call Step Logic --- */
    startPhoneCallStep(step) {
      GameWorld.setPhase('phone');
      this.phoneState = 'ringing';
      this.dialogueIdx = 0;

      const nameEl = document.getElementById('phone-caller-name');
      const subEl = document.getElementById('phone-caller-sub');
      const badgeEl = document.getElementById('phone-state-badge');
      const actionsEl = document.getElementById('phone-ring-actions');
      const liveEl = document.getElementById('phone-live-status');
      const shellEl = document.getElementById('gta-phone-shell');
      const boxEl = document.getElementById('gta-phone-box');

      if (nameEl) nameEl.textContent = SaveStore.formatTemplate(step.callerName || "CID Dispatch");
      if (subEl) subEl.textContent = SaveStore.formatTemplate(step.callerSubtitle || "Incoming Call");
      if (badgeEl) badgeEl.textContent = "INCOMING CALL";
      if (actionsEl) actionsEl.classList.remove('hidden');
      if (liveEl) { liveEl.classList.add('hidden'); liveEl.classList.remove('flex'); }
      if (shellEl) shellEl.classList.add('phone-ring-anim');
      if (boxEl) boxEl.classList.remove('hidden');

      HorrorAudio.startPhoneRing();
    },

    acceptPhoneCall() {
      if (this.phoneState !== 'ringing' || !this.activeStep) return;
      HorrorAudio.ensureReady(true);
      HorrorAudio.stopPhoneRing();
      HorrorAudio.playPickupBeep();

      this.phoneState = 'talking';
      this.dialogueIdx = 0;
      this.callElapsed = 0;

      if (GameWorld.playerAnim) GameWorld.playerAnim.play('phone_talk');

      const shellEl = document.getElementById('gta-phone-shell');
      const badgeEl = document.getElementById('phone-state-badge');
      const actionsEl = document.getElementById('phone-ring-actions');
      const liveEl = document.getElementById('phone-live-status');
      const timerEl = document.getElementById('phone-call-timer');

      if (shellEl) shellEl.classList.remove('phone-ring-anim');
      if (badgeEl) badgeEl.textContent = "CONNECTED";
      if (actionsEl) actionsEl.classList.add('hidden');
      if (liveEl) { liveEl.classList.remove('hidden'); liveEl.classList.add('flex'); }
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
        GameWorld.triggerMissionFailed(
          SaveStore.formatTemplate(fail.title),
          SaveStore.formatTemplate(fail.letterHeader),
          SaveStore.formatTemplate(fail.letterBody)
        );
      } else {
        this.finishPhoneCall();
      }
    },

    showCurrentDialogue() {
      const lines = (this.activeStep && Array.isArray(this.activeStep.dialogues)) ? this.activeStep.dialogues : [];
      if (this.dialogueIdx >= lines.length) {
        if (this.activeStep && this.activeStep.choice) {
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

      const speakerStr = SaveStore.formatTemplate(line.speaker || '');
      const playerNameLower = SaveStore.getDisplayName().toLowerCase();
      const lowerSpk = speakerStr.toLowerCase();
      const isPlayerSpeaker = lowerSpk.includes('aditya') || lowerSpk.includes('detective') || lowerSpk.includes('you') || (playerNameLower && lowerSpk.includes(playerNameLower));

      if (spkEl) {
        spkEl.textContent = speakerStr ? `${speakerStr}:` : '';
        spkEl.style.color = isPlayerSpeaker ? '#93c5fd' : '#e6a82e';
      }
      if (txtEl) txtEl.textContent = SaveStore.formatTemplate(line.text || '');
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

      if (promptEl) promptEl.textContent = SaveStore.formatTemplate(choice.prompt || "Accept Mission?");
      if (acceptBtn) acceptBtn.textContent = `${choice.acceptLabel || 'ACCEPT'} [1]`;
      if (rejectBtn) rejectBtn.textContent = `${choice.rejectLabel || 'REJECT'} [2]`;
      if (boxEl) boxEl.classList.remove('hidden');
    },

    acceptChoice() {
      if (this.phoneState !== 'choice') return;
      HorrorAudio.playPickupBeep();
      this.finishPhoneCall();
    },

    rejectChoice() {
      if (this.phoneState !== 'choice' || !this.activeStep || !this.activeStep.choice) return;
      const fail = this.activeStep.choice.rejectFailure;
      if (fail) {
        GameWorld.triggerMissionFailed(
          SaveStore.formatTemplate(fail.title),
          SaveStore.formatTemplate(fail.letterHeader),
          SaveStore.formatTemplate(fail.letterBody)
        );
      } else {
        this.finishPhoneCall();
      }
    },

    finishPhoneCall() {
      this.phoneState = 'idle';
      this.clearTimers();
      this.hidePhoneAndChoiceUI();
      if (GameWorld.playerAnim) GameWorld.playerAnim.play(GameWorld.isSitting ? 'sit' : 'idle', true);
      this.completeCurrentStep();
    },

    /* --- Event Hooks from InteractableManager, Inventory & CaseNotebook --- */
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

    onDeductionSolved(leadId) {
      if (!this.activeStep || !leadId) return;
      if (this.activeStep.type === 'deduce_lead' && leadId === this.activeStep.leadId) {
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
     - Loads 2 base models (`map.glb` & `character.glb`) + active-chapter props
       from `game_assets.json` + pooled ambient NPCs/Cars.
     - 3D multi-floor & staircase ramp physics via WasmBridge.
     - Full Auto-Save & Continue resume state.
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
    camConfig: { distance: 3.0, standHeight: 1.56, crouchHeight: 1.08, shoulderOffset: 0.34 },

    // Loaded entities & 3D colliders
    mapRoot: null,
    wallColliders: [],
    floorColliders: [],
    rampColliders: [],
    cameraColliders: [],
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
    isSitting: false,
    seatReturnPos: null,
    velocityY: 0,
    isGrounded: true,
    aimedTarget: null,
    letterOpen: false,
    activeClueId: null,
    collectedIds: new Set(),
    autoSaveTimer: 0,

    // Camera & input state
    camYaw: Math.PI,
    camPitch: 0.14,
    currentCamDist: 3.0,
    camCollisionMargin: 0.22,
    camMinDist: 0.18,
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

    hasOpenOverlay() {
      if (InventorySystem.isOpen || CaseNotebook.isOpen || this.letterOpen) return true;
      const modalIds = ['modal-settings', 'modal-notice', 'modal-mission-failed', 'modal-mission-passed', 'modal-profile'];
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

    async start(chapter, options = {}) {
      if (!chapter || !AssetManager.config) return;

      const forceRestart = Boolean(options && options.forceRestart);
      if (forceRestart) SaveStore.clearSession();
      const savedSession = forceRestart ? null : SaveStore.getSessionForChapter(chapter.id);

      this.chapter = chapter;
      this.phase = 'loading';
      this.hp = 100;
      this.isCrouching = false;
      this.isSitting = false;
      this.seatReturnPos = null;
      this.velocityY = 0;
      this.isGrounded = true;
      this.aimedTarget = null;
      this.letterOpen = false;
      this.activeClueId = null;
      this.collectedIds = new Set(savedSession && Array.isArray(savedSession.collectedIds) ? savedSession.collectedIds : []);
      this.autoSaveTimer = 0;
      this.keys = {};
      this.joyVec = { x: 0, y: 0 };
      this.touchSprint = false;
      this.velX = 0;
      this.velZ = 0;
      this.camInitialized = false;

      InventorySystem.reset();
      CaseNotebook.reset();
      MissionManager.reset();
      UIUtils.openModal('modal-world-loading');
      this.setLoadingProgress(10, savedSession ? "Restoring saved case..." : "Building scene...");

      try {
        const cfg = AssetManager.config;
        const mapCfg = { ...(cfg.models && cfg.models.map), ...(chapter.mapOverride || {}) };
        const charCfg = { ...(cfg.models && cfg.models.character), ...(chapter.characterOverride || {}) };

        this.worldHalfSize = Number(mapCfg.worldHalfSize) || 110;
        this.playerRadius = Number(charCfg.colliderRadius) || 0.45;
        this.speeds = {
          move: Number(charCfg.moveSpeed || charCfg.walkSpeed) || 3.2,
          run: Number(charCfg.runSpeed || charCfg.sprintSpeed) || 6.4,
          crouch: Number(charCfg.crouchSpeed) || 1.8,
          jump: Number(charCfg.jumpForce) || 6.8,
          gravity: Number(charCfg.gravity) || 18.5
        };
        const rawDist = Number(charCfg.cameraDistance);
        const rawStandH = Number(charCfg.cameraStandHeight);
        const rawCrouchH = Number(charCfg.cameraCrouchHeight);
        const rawShoulder = Number(charCfg.cameraShoulderOffset);
        this.camConfig = {
          // Keep framing comfortably close indoors & outdoors (scroll wheel adjusts 1.4m..4.4m)
          distance: WasmBridge.clamp(Number.isFinite(rawDist) ? rawDist : 3.0, 1.5, 3.2),
          standHeight: WasmBridge.clamp(Number.isFinite(rawStandH) ? rawStandH : 1.56, 1.35, 1.66),
          crouchHeight: WasmBridge.clamp(Number.isFinite(rawCrouchH) ? rawCrouchH : 1.08, 0.90, 1.25),
          shoulderOffset: Number.isFinite(rawShoulder) ? rawShoulder : 0.34
        };
        this.currentCamDist = this.camConfig.distance;
        this.camCollisionMargin = Number(charCfg.cameraMargin) || 0.22;
        this.camMinDist = Number(charCfg.cameraMinDistance) || 0.18;

        this.disposeScene();
        this.scene = new THREE.Scene();
        const skyHex = mapCfg.skyColor || "#070a10";
        this.scene.background = new THREE.Color(skyHex);
        this.scene.fog = new THREE.FogExp2(skyHex, Number(mapCfg.fogDensity) || 0.012);

        this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.06, 360);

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
        this.setLoadingProgress(32, "Loading map.glb...");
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

        // Extract 3D Walls, Floors & Staircase Ramps + Bind Doors/Drawers/Chairs
        this.setLoadingProgress(54, "Indexing floors, stairs, doors & colliders...");
        const colData = ModelManager.extractColliders(this.mapRoot);
        this.wallColliders = colData.walls || [];
        this.floorColliders = colData.floors || [];
        this.rampColliders = colData.ramps || [];
        this.cameraColliders = colData.cameraColliders || this.wallColliders;
        const mergedInteractables = [
          ...(cfg.interactables || []),
          ...(Array.isArray(chapter.interactables) ? chapter.interactables : [])
        ];
        this.interactables.bindFromMapAndJSON(this.mapRoot, mergedInteractables, colData);

        // 2. Spawn External Active-Chapter Props from `game_assets.json`
        this.setLoadingProgress(68, "Loading chapter props...");
        await PropManager.spawnForChapter(this.scene, chapter.id, this.interactables, Array.from(this.collectedIds));

        // 3. Load Player Character (`character.glb`) at Saved Pos or Default Spawn
        this.setLoadingProgress(80, "Loading character.glb...");
        const effectiveCharCfg = { ...charCfg };
        if (savedSession && savedSession.playerPos) {
          effectiveCharCfg.spawn = {
            x: Number(savedSession.playerPos.x) || 0,
            y: Number(savedSession.playerPos.y) || 0,
            z: Number(savedSession.playerPos.z) || 0
          };
          effectiveCharCfg.rotation = {
            x: 0,
            y: Number(savedSession.playerPos.rotY) || 0,
            z: 0
          };
        }
        await this.loadPlayer(effectiveCharCfg, { ...(cfg.animations || {}), ...(chapter.animations || {}) });

        // Restore saved Inventory, Notebook, and Door/Drawer/Pickup states
        if (savedSession) {
          InventorySystem.restore(savedSession.inventory);
          CaseNotebook.restore(savedSession.notebook);
          this.interactables.applyStates(savedSession.doorStates);
        } else if (charCfg.startSeated && this.playerAnim) {
          this.isSitting = true;
          this.playerAnim.play('sit', true);
        }

        // 4. Initialize Mobile-Friendly Pooled Street NPCs & Cars
        this.setLoadingProgress(92, "Initializing street traffic pool...");
        await AmbientTrafficManager.initForScene(this.scene, this.playerRoot.position);

        this.setLoadingProgress(100, "Ready");
        await UIUtils.sleep(150);
        UIUtils.closeModal('modal-world-loading');

        this.active = true;
        LobbyStage.renderer.setClearColor(new THREE.Color(skyHex), 1);
        document.getElementById('lobby-ui').classList.add('hidden');
        document.getElementById('game-hud').classList.remove('hidden');
        document.getElementById('game-hud').classList.add('flex');
        document.getElementById('settings-ingame-actions').classList.remove('hidden');

        this.updatePlayerHUD();
        MissionManager.startChapter(chapter, savedSession);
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

      // Root-motion & accidental position keyframes are already locked in-place
      // by ModelManager.stripRootMotion() in world-space inside engine.js.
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
      if (this.isSitting) this.standUpFromSeat();
      this.isCrouching = !this.isCrouching;
      this.updatePlayerHUD();
      const btn = document.getElementById('touch-btn-crouch');
      if (btn) btn.classList.toggle('active-btn', this.isCrouching);
    },

    sitOnSeat(seatPos, seatYaw) {
      if (!this.playerRoot || !seatPos) return;
      this.seatReturnPos = this.playerRoot.position.clone();
      this.isSitting = true;
      this.isCrouching = false;
      this.velX = 0;
      this.velZ = 0;
      this.playerRoot.position.set(seatPos.x, seatPos.y, seatPos.z);
      if (typeof seatYaw === 'number') this.playerRoot.rotation.y = seatYaw;
      if (this.playerAnim) this.playerAnim.play('sit', true);
      this.updatePlayerHUD();
      UIUtils.showToast("Seated • Press WASD or SPACE to stand up");
    },

    standUpFromSeat() {
      if (!this.isSitting) return;
      this.isSitting = false;
      if (this.seatReturnPos && this.playerRoot) {
        this.playerRoot.position.copy(this.seatReturnPos);
      }
      this.seatReturnPos = null;
      if (this.playerAnim) this.playerAnim.play('idle', true);
      this.updatePlayerHUD();
    },

    triggerJump() {
      if (this.phase !== 'playing') return;
      if (this.isSitting) {
        this.standUpFromSeat();
        return;
      }
      if (!this.isGrounded) return;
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
      if (this.phase !== 'playing' || InventorySystem.isOpen || CaseNotebook.isOpen || this.letterOpen) return;
      if (this.isSitting && preferredType === 'use' && !this.aimedTarget) {
        this.standUpFromSeat();
        return;
      }

      const target = this.aimedTarget;
      if (!target) return;

      if (preferredType === 'pickup' && target.type !== 'pickup') return;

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
          target.collected = false;
          target.node.visible = true;
          HorrorAudio.playLockSFX();
          UIUtils.showToast("Inventory full (8 slots + Main Hand)");
          return;
        }
        this.collectedIds.add(target.id);
        if (result.itemData.content || result.itemData.description) {
          CaseNotebook.addClue(result.itemData.id, result.itemData.name, result.itemData.content || result.itemData.description);
        }
        if (this.playerAnim) this.playerAnim.play('pickup');
        UIUtils.showToast(`Picked up: ${result.itemData.name}`);
        MissionManager.onItemCollected(result.itemData);
        this.saveProgressNow();
      } else if (result.event === 'diary_page') {
        if (target.collected) this.collectedIds.add(target.id);
        CaseNotebook.addDiaryPage(result.id, result.pageNumber, result.title, result.content);
        this.openClueModal(result.id, `Diary Page ${result.pageNumber || ''} — ${result.title}`, result.content);
        this.saveProgressNow();
      } else if (result.event === 'inspect') {
        CaseNotebook.addClue(result.id, result.title, result.content);
        this.openClueModal(result.id, result.title, result.content);
        this.saveProgressNow();
      } else if (result.event === 'sit_toggle') {
        if (this.isSitting) this.standUpFromSeat();
        else this.sitOnSeat(result.seatPos, result.seatYaw);
      } else {
        if (this.playerAnim) this.playerAnim.play('interact');
        if (result.message) UIUtils.showToast(result.message);
        this.saveProgressNow();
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
        const txt = SaveStore.formatTemplate(InventorySystem.mainHand.content || InventorySystem.mainHand.description);
        CaseNotebook.addClue(InventorySystem.mainHand.id, InventorySystem.mainHand.name, txt);
        this.openClueModal(InventorySystem.mainHand.id, InventorySystem.mainHand.name, txt);
        return;
      }

      // 2. Check aimed `CLUE_*` or `DIARY_*` mesh
      if (this.aimedTarget && (this.aimedTarget.type === 'inspect' || this.aimedTarget.type === 'diary')) {
        this.interactAction(this.aimedTarget.type);
        return;
      }

      UIUtils.showToast("Aim at a clue/diary or hold a document to read [Z]");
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
        this.collectedIds.delete(item.sourceInteractableId);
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
      this.saveProgressNow();
    },

    /* --- Auto-Save Session Snapshot --- */
    buildSessionSnapshot() {
      if (!this.active || !this.chapter || !this.playerRoot) return null;
      if (this.phase === 'passed' || this.phase === 'failed' || this.phase === 'loading') return null;

      return {
        chapterId: this.chapter.id,
        missionIdx: MissionManager.missionIdx,
        stepIdx: MissionManager.stepIdx,
        playerPos: {
          x: Number(this.playerRoot.position.x.toFixed(2)),
          y: Number(this.playerRoot.position.y.toFixed(2)),
          z: Number(this.playerRoot.position.z.toFixed(2)),
          rotY: Number(this.playerRoot.rotation.y.toFixed(3))
        },
        inventory: InventorySystem.serialize(),
        notebook: CaseNotebook.serialize(),
        collectedIds: Array.from(this.collectedIds),
        doorStates: this.interactables.getStates()
      };
    },

    saveProgressNow() {
      const snap = this.buildSessionSnapshot();
      if (snap) SaveStore.saveSession(snap);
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
      SaveStore.clearSession();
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
      if (this.chapter) this.start(this.chapter, { forceRestart: true });
    },

    exitToLobby() {
      // Save exact position, mission step, inventory, notebook & doors before exiting
      this.saveProgressNow();

      this.active = false;
      this.phase = 'idle';
      this.isSitting = false;
      PointerLockManager.exitLock();
      this.syncPointerLockHint();
      MissionManager.reset();
      InventorySystem.reset();
      CaseNotebook.reset();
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
      if (stanceEl) stanceEl.textContent = this.isSitting ? "SEATED" : (this.isCrouching ? "CROUCH" : "STAND");
    },

    updateCrosshairPrompt() {
      const ch = document.getElementById('crosshair');
      const pr = document.getElementById('interact-prompt');
      const pt = document.getElementById('interact-prompt-text');

      if (this.phase !== 'playing' || InventorySystem.isOpen || CaseNotebook.isOpen || this.letterOpen) {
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
     * Full 3D Slab Ray-vs-AABB camera collision check against ALL walls,
     * closed doors, ceilings, visual roof/canopy/skylight meshes, floor slabs,
     * the ground plane, and outer world bounds.
     * Guarantees the camera NEVER clips through walls, above roofs, or below floors
     * even across the full ~180° vertical look range.
     */
    computeSafeCameraDistance(
      originX, originY, originZ,
      dirX, dirY, dirZ,
      maxDist,
      groundPlaneY = 0.20,
      minDistOverride = null
    ) {
      let bestDist = maxDist;
      const m = this.camCollisionMargin;
      const minClamp = minDistOverride !== null ? minDistOverride : this.camMinDist;
      const blockers = this.cameraColliders.length ? this.cameraColliders : this.wallColliders;

      for (let i = 0; i < blockers.length; i++) {
        const box = blockers[i];
        if (!box || box.disabled) continue;

        const minX = box.minX - m;
        const maxX = box.maxX + m;
        const minY = (typeof box.minY === 'number' ? box.minY : -1.0) - m;
        const maxY = (typeof box.maxY === 'number' ? box.maxY : (typeof box.topY === 'number' ? box.topY : 6.0)) + m;
        const minZ = box.minZ - m;
        const maxZ = box.maxZ + m;

        let tMin = -Infinity;
        let tMax = Infinity;

        // X slab
        if (Math.abs(dirX) < 1e-6) {
          if (originX < minX || originX > maxX) continue;
        } else {
          const invX = 1 / dirX;
          let t1 = (minX - originX) * invX;
          let t2 = (maxX - originX) * invX;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }

        // Y slab (Roofs, Ceilings, Upper Floor Slabs & Door Headers!)
        if (Math.abs(dirY) < 1e-6) {
          if (originY < minY || originY > maxY) continue;
        } else {
          const invY = 1 / dirY;
          let t1 = (minY - originY) * invY;
          let t2 = (maxY - originY) * invY;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }

        // Z slab
        if (Math.abs(dirZ) < 1e-6) {
          if (originZ < minZ || originZ > maxZ) continue;
        } else {
          const invZ = 1 / dirZ;
          let t1 = (minZ - originZ) * invZ;
          let t2 = (maxZ - originZ) * invZ;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }

        if (tMax < 0) continue;

        if (tMin >= 0) {
          if (tMin < bestDist) bestDist = tMin;
        } else {
          // Ray origin inside expanded margin: only clamp if pointing deeper into the box
          const cx = (box.minX + box.maxX) * 0.5;
          const cy = (minY + maxY) * 0.5;
          const cz = (box.minZ + box.maxZ) * 0.5;
          if ((cx - originX) * dirX + (cy - originY) * dirY + (cz - originZ) * dirZ > 0) {
            bestDist = Math.min(bestDist, minClamp);
          }
        }
      }

      // Prevent camera from dipping below the walkable ground/floor plane when looking up
      if (dirY < -1e-6 && originY > groundPlaneY) {
        const tFloor = (groundPlaneY - originY) / dirY;
        if (tFloor >= 0 && tFloor < bestDist) bestDist = tFloor;
      }

      // Keep camera strictly inside the outer world perimeter
      const bound = this.worldHalfSize - 0.5;
      if (Math.abs(dirX) > 1e-6) {
        const tBoundX = ((dirX > 0 ? bound : -bound) - originX) / dirX;
        if (tBoundX >= 0 && tBoundX < bestDist) bestDist = tBoundX;
      }
      if (Math.abs(dirZ) > 1e-6) {
        const tBoundZ = ((dirZ > 0 ? bound : -bound) - originZ) / dirZ;
        if (tBoundZ >= 0 && tBoundZ < bestDist) bestDist = tBoundZ;
      }

      return WasmBridge.clamp(bestDist, minClamp, maxDist);
    },

    update(dt) {
      if (!this.active || !this.scene || !this.camera || !this.playerRoot) return;
      this.elapsedTime += dt;

      // Animate character, doors, drawers, switches, pooled traffic, and missions
      if (this.playerAnim) this.playerAnim.update(dt);
      this.interactables.update(dt);
      AmbientTrafficManager.update(dt, this.playerRoot.position);
      MissionManager.update(dt, this.playerRoot.position);

      if (this.waypointMesh) {
        this.waypointMesh.rotation.y += dt * 1.2;
      }

      if (this.phase === 'playing') {
        // Periodic silent auto-save every 12 seconds while actively exploring
        this.autoSaveTimer += dt;
        if (this.autoSaveTimer >= 12.0) {
          this.autoSaveTimer = 0;
          this.saveProgressNow();
        }

        const overlayLocked = InventorySystem.isOpen || CaseNotebook.isOpen || this.letterOpen;
        let mx = 0, mz = 0;

        if (!overlayLocked) {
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
        if (this.isSitting && mag > 0.15) {
          this.standUpFromSeat();
        }

        const animLocked = this.isSitting || (this.playerAnim && this.playerAnim.isMovementLocked());
        const canMove = !overlayLocked && !animLocked;

        // WASD strictly plays `move`; holding `R` (or mobile RUN toggle) plays `run`
        const isRunning = !this.isCrouching && Boolean(this.keys['KeyR'] || this.touchSprint);
        const maxSpeed = this.isCrouching ? this.speeds.crouch : (isRunning ? this.speeds.run : this.speeds.move);

        let targetVelX = 0;
        let targetVelZ = 0;

        if (canMove && mag > 0.08) {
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
        const accelRate = (canMove && mag > 0.08) ? 14.0 : 18.0;
        const velAlpha = 1 - Math.exp(-accelRate * dt);
        this.velX = WasmBridge.lerp(this.velX, targetVelX, velAlpha);
        this.velZ = WasmBridge.lerp(this.velZ, targetVelZ, velAlpha);
        if (Math.hypot(this.velX, this.velZ) < 0.03 && (!canMove || mag <= 0.08)) {
          this.velX = 0;
          this.velZ = 0;
        }

        const prevX = this.playerRoot.position.x;
        const prevZ = this.playerRoot.position.z;
        let actualSpeed = 0;

        if (!this.isSitting) {
          const nextX = prevX + this.velX * dt;
          const nextZ = prevZ + this.velZ * dt;
          const playerHeight = this.isCrouching ? 1.25 : 1.75;

          // Resolve 3D height-aware wall, furniture & closed door collisions via WasmBridge
          const resolved = WasmBridge.resolvePlayerColliders(
            nextX,
            this.playerRoot.position.y,
            nextZ,
            this.playerRadius,
            playerHeight,
            this.wallColliders
          );
          const lim = this.worldHalfSize - 2.0;
          this.playerRoot.position.x = WasmBridge.clamp(resolved.x, -lim, lim);
          this.playerRoot.position.z = WasmBridge.clamp(resolved.z, -lim, lim);

          const movedX = this.playerRoot.position.x - prevX;
          const movedZ = this.playerRoot.position.z - prevZ;
          actualSpeed = dt > 0.0001 ? Math.hypot(movedX, movedZ) / dt : 0;

          if (canMove && mag > 0.08 && Math.hypot(targetVelX, targetVelZ) > 0.05) {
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

          // 3D Multi-Floor Elevation + Staircase Ramp Walking + Jump Gravity
          const groundY = WasmBridge.resolveGroundHeight(
            this.playerRoot.position.x,
            this.playerRoot.position.y,
            this.playerRoot.position.z,
            this.floorColliders,
            this.rampColliders
          );

          if (!this.isGrounded || this.velocityY !== 0 || this.playerRoot.position.y > groundY + 0.02) {
            this.playerRoot.position.y += this.velocityY * dt;
            this.velocityY -= this.speeds.gravity * dt;
            if (this.playerRoot.position.y <= groundY) {
              this.playerRoot.position.y = groundY;
              this.velocityY = 0;
              this.isGrounded = true;
            } else {
              this.isGrounded = false;
            }
          } else {
            // Smoothly step up stairs, ramps, and porch slabs
            const stepAlpha = 1 - Math.exp(-22.0 * dt);
            this.playerRoot.position.y = WasmBridge.lerp(this.playerRoot.position.y, groundY, stepAlpha);
            if (Math.abs(this.playerRoot.position.y - groundY) < 0.004) {
              this.playerRoot.position.y = groundY;
            }
            this.isGrounded = true;
          }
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

        // True 3D Spherical Follow Camera (Full ~180° Vertical Look + 3D Wall/Roof/Floor Collision)
        const runZoomOut = (isRunning && actualSpeed > 1.5) ? 0.32 : 0;
        const maxCamDist = this.camConfig.distance + runZoomOut;
        const focusHeight = (this.isCrouching || this.isSitting) ? this.camConfig.crouchHeight : this.camConfig.standHeight;

        const cosP = Math.cos(this.camPitch);
        const sinP = Math.sin(this.camPitch);
        const backX = Math.sin(this.camYaw);
        const backZ = Math.cos(this.camYaw);
        const camDirX = backX * cosP;
        const camDirY = sinP;
        const camDirZ = backZ * cosP;

        // Subtle wall-safe right-shoulder offset so player's head never blocks floor clues/crosshair
        const rightX = Math.cos(this.camYaw);
        const rightZ = -Math.sin(this.camYaw);
        const baseFocusX = this.playerRoot.position.x;
        const baseFocusY = this.playerRoot.position.y + focusHeight;
        const baseFocusZ = this.playerRoot.position.z;
        const safeRight = this.computeSafeCameraDistance(
          baseFocusX, baseFocusY, baseFocusZ,
          rightX, 0, rightZ,
          this.camConfig.shoulderOffset,
          this.playerRoot.position.y + 0.15,
          0.0
        );
        const appliedShoulder = Math.max(0, safeRight - 0.04);

        const targetFocusX = baseFocusX + rightX * appliedShoulder;
        const targetFocusY = baseFocusY;
        const targetFocusZ = baseFocusZ + rightZ * appliedShoulder;

        if (!this.camInitialized) {
          this.camFocusPos.set(targetFocusX, targetFocusY, targetFocusZ);
          this.camInitialized = true;
        } else {
          const followRate = 16.0 + actualSpeed * 1.6;
          const focusAlpha = 1 - Math.exp(-followRate * dt);
          this.camFocusPos.x = WasmBridge.lerp(this.camFocusPos.x, targetFocusX, focusAlpha);
          this.camFocusPos.y = WasmBridge.lerp(this.camFocusPos.y, targetFocusY, focusAlpha);
          this.camFocusPos.z = WasmBridge.lerp(this.camFocusPos.z, targetFocusZ, focusAlpha);
        }

        const safeDist = this.computeSafeCameraDistance(
          this.camFocusPos.x,
          this.camFocusPos.y,
          this.camFocusPos.z,
          camDirX,
          camDirY,
          camDirZ,
          maxCamDist,
          this.playerRoot.position.y + 0.20
        );

        if (safeDist < this.currentCamDist) {
          // Instant pull-in when hitting a wall, roof, ceiling, or floor
          this.currentCamDist = safeDist;
        } else {
          // Smooth pull-out once clear
          const pullOutAlpha = 1 - Math.exp(-9.5 * dt);
          this.currentCamDist = WasmBridge.lerp(this.currentCamDist, safeDist, pullOutAlpha);
        }

        // Hide character mesh only if camera pulls ultra-close so head never blocks crosshair
        this.playerRoot.visible = this.currentCamDist > 0.48;

        this.camera.position.set(
          this.camFocusPos.x + camDirX * this.currentCamDist,
          this.camFocusPos.y + camDirY * this.currentCamDist,
          this.camFocusPos.z + camDirZ * this.currentCamDist
        );

        // Look straight along the exact 3D inverse orbit ray (supports full ±85° up/down aiming!)
        this.camera.lookAt(
          this.camera.position.x - camDirX * 10.0,
          this.camera.position.y - camDirY * 10.0,
          this.camera.position.z - camDirZ * 10.0
        );

        this.updateCrosshairPrompt();
      } else {
        // Cutscene / Phone Call Framing Camera (3D Wall & Roof Safe)
        this.playerRoot.visible = true;
        const px = this.playerRoot.position.x;
        const py = this.playerRoot.position.y;
        const pz = this.playerRoot.position.z;
        const angle = this.playerRoot.rotation.y;
        const rawDx = Math.sin(angle) * 2.4 + Math.cos(angle) * 1.0;
        const rawDy = 0.22 + Math.sin(this.elapsedTime * 0.6) * 0.03;
        const rawDz = Math.cos(angle) * 2.4 - Math.sin(angle) * 1.0;
        const rawLen = Math.hypot(rawDx, rawDy, rawDz) || 1;
        const safeCutDist = this.computeSafeCameraDistance(
          px, py + 1.42, pz,
          rawDx / rawLen, rawDy / rawLen, rawDz / rawLen,
          rawLen,
          py + 0.25
        );

        this.camera.position.set(
          px + (rawDx / rawLen) * safeCutDist,
          py + 1.42 + (rawDy / rawLen) * safeCutDist,
          pz + (rawDz / rawLen) * safeCutDist
        );
        this.camera.lookAt(px, py + 1.35, pz);
      }

      LobbyStage.renderer.render(this.scene, this.camera);
    },

    disposeScene() {
      PropManager.clear(this.scene);
      AmbientTrafficManager.clear(this.scene);
      this.interactables.clear();
      this.wallColliders = [];
      this.floorColliders = [];
      this.rampColliders = [];
      this.cameraColliders = [];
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
      this.playerRoot = null;
      this.playerAnim = null;
      this.playerFlashlight = null;
    }
  };

  /* =========================================================================
     4. LOBBY CONTROLLER & INPUT ROUTER
     - Zero hardcoded story text: binds strictly to remote `game-config.json`.
     - Supports Custom Detective Name, `CONTINUE` resume & Restart Checkbox.
     ========================================================================= */
  const LobbyController = {
    getChapterState(ch) {
      if (!AssetManager.config || !ch) return 'offline';
      if (ch.id > AssetManager.config.latestReleased) return 'unreleased';
      if (ch.id <= SaveStore.meta.completedStory) return 'solved';
      if (ch.id === SaveStore.meta.completedStory + 1) return 'active';
      return 'locked';
    },

    openProfileModal() {
      const input = document.getElementById('input-player-name');
      if (input) {
        input.value = SaveStore.meta.playerName || '';
        setTimeout(() => input.focus(), 40);
      }
      UIUtils.openModal('modal-profile');
    },

    saveProfileFromModal() {
      const input = document.getElementById('input-player-name');
      const val = input ? input.value.trim() : '';
      if (!val) {
        UIUtils.showToast("Please enter a detective name");
        return;
      }
      SaveStore.setPlayerName(val);
      UIUtils.closeModal('modal-profile');
      HorrorAudio.playPickupBeep();
      UIUtils.showToast(`Badge registered: ${SaveStore.getDisplayName()}`);
      this.refreshUI();
    },

    refreshUI() {
      const cfg = AssetManager.config;
      const solved = SaveStore.meta.completedStory;

      // Top-left detective badge & progress bar
      const nameEl = document.getElementById('hud-player-name');
      const progTxt = document.getElementById('hud-progress-text');
      const progBar = document.getElementById('hud-progress-bar');
      if (nameEl) nameEl.textContent = SaveStore.getDisplayName().toUpperCase();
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
        document.getElementById('detail-title').textContent = SaveStore.formatTemplate(selected.title);
        document.getElementById('detail-briefing').textContent = SaveStore.formatTemplate(selected.briefing || '');
      }
    },

    renderBottomDock() {
      const cfg = AssetManager.config;
      const tagEl = document.getElementById('dock-part-tag');
      const titleEl = document.getElementById('dock-part-title');
      const dotEl = document.getElementById('dock-cache-dot');
      const saveHintEl = document.getElementById('dock-save-hint');
      const restartWrap = document.getElementById('dock-restart-wrap');
      const restartChk = document.getElementById('chk-restart-mission');
      const savedStepEl = document.getElementById('dock-saved-step');
      const btn = document.getElementById('btn-main-action');
      const btnTxt = document.getElementById('btn-main-text');
      if (!btn || !btnTxt) return;

      btn.classList.remove('state-download', 'state-disabled');
      btn.disabled = false;
      if (saveHintEl) saveHintEl.classList.add('hidden');
      if (restartWrap) restartWrap.classList.add('hidden');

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
      const saved = SaveStore.getSessionForChapter(chapter.id);
      const wantsRestart = Boolean(restartChk && restartChk.checked);

      if (tagEl) tagEl.textContent = `PART 0${chapter.id} / 0${CONFIG.TOTAL_PARTS}`;
      if (titleEl) titleEl.textContent = SaveStore.formatTemplate(chapter.title);
      if (dotEl) dotEl.className = `w-1.5 h-1.5 rounded-full ${needsBase ? 'bg-[#e6a82e]' : 'bg-emerald-400'}`;

      if (saved && !needsBase && state !== 'locked' && state !== 'unreleased') {
        if (saveHintEl) saveHintEl.classList.remove('hidden');
        if (restartWrap) restartWrap.classList.remove('hidden');
        if (savedStepEl) {
          savedStepEl.textContent = `M${String((saved.missionIdx || 0) + 1).padStart(2, '0')} • S${String((saved.stepIdx || 0) + 1).padStart(2, '0')}`;
        }
      }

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
      } else if (saved) {
        btnTxt.textContent = wantsRestart ? `RESTART PART 0${chapter.id}` : "CONTINUE";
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
    if (!s.crowdMode) s.crowdMode = 'auto';
    LobbyStage.applyGraphics();
    GameWorld.updateMobileControlsVisibility();

    document.querySelectorAll('.gfx-opt-btn').forEach((btn) => btn.classList.toggle('selected', btn.dataset.gfx === s.graphics));
    document.querySelectorAll('.fps-opt-btn').forEach((btn) => btn.classList.toggle('selected', Number(btn.dataset.fps) === Number(s.fpsCap)));
    document.querySelectorAll('.touch-opt-btn').forEach((btn) => btn.classList.toggle('selected', btn.dataset.touch === (s.touchMode || 'auto')));
    document.querySelectorAll('.crowd-opt-btn').forEach((btn) => btn.classList.toggle('selected', btn.dataset.crowd === s.crowdMode));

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

    // Mouse Click / Drag (360° Lobby Rotation + Pointer-Lock / Drag Look + Click-to-Interact)
    canvas.addEventListener('mousedown', (e) => {
      if (!GameWorld.active) {
        isDraggingLobby = true;
        lobbyDragX = e.clientX;
        lobbyDragY = e.clientY;
      } else if (GameWorld.phase === 'playing' && !GameWorld.hasOpenOverlay()) {
        if (!PointerLockManager.isLocked) {
          PointerLockManager.requestLock();
          GameWorld.isDraggingLook = true;
          GameWorld.lastLookX = e.clientX;
          GameWorld.lastLookY = e.clientY;
        } else if (e.button === 0 && GameWorld.aimedTarget) {
          // Left-click while pointer-locked directly picks up / reads / opens the aimed object!
          const tType = GameWorld.aimedTarget.type;
          if (tType === 'pickup') GameWorld.interactAction('pickup');
          else if (tType === 'inspect' || tType === 'diary') GameWorld.readClueAction();
          else GameWorld.interactAction('use');
        }
      }
    });

    // Mouse Scroll Wheel: smoothly zoom camera closer/farther (1.4m .. 4.4m)
    canvas.addEventListener('wheel', (e) => {
      if (!GameWorld.active || GameWorld.phase !== 'playing' || GameWorld.hasOpenOverlay()) return;
      GameWorld.camConfig.distance = WasmBridge.clamp(
        GameWorld.camConfig.distance + (e.deltaY > 0 ? 0.25 : -0.25),
        1.4,
        4.4
      );
    }, { passive: true });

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
      // Full ~180° vertical look range (-85° straight up to +85° straight down)
      const MAX_PITCH = 1.48;

      if (PointerLockManager.isLocked) {
        // Direct hardware/trackpad delta synced to screen (clamped to block browser jump spikes)
        const dx = WasmBridge.clamp(e.movementX || 0, -120, 120);
        const dy = WasmBridge.clamp(e.movementY || 0, -120, 120);
        GameWorld.camYaw -= dx * 0.0024 * sens;
        GameWorld.camPitch = WasmBridge.clamp(GameWorld.camPitch + dy * 0.0022 * sens, -MAX_PITCH, MAX_PITCH);
      } else if (GameWorld.isDraggingLook) {
        GameWorld.camYaw -= (e.clientX - GameWorld.lastLookX) * 0.0055 * sens;
        GameWorld.camPitch = WasmBridge.clamp(GameWorld.camPitch + (e.clientY - GameWorld.lastLookY) * 0.0048 * sens, -MAX_PITCH, MAX_PITCH);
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
          GameWorld.camPitch = WasmBridge.clamp(GameWorld.camPitch + (t.clientY - GameWorld.lastLookY) * 0.0065, -1.48, 1.48);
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
        if (e.code === 'KeyJ') { e.preventDefault(); CaseNotebook.toggle(); return; }
        if (e.code === 'KeyZ') { e.preventDefault(); GameWorld.readClueAction(); return; }
        if (e.code === 'Escape') {
          if (GameWorld.letterOpen) GameWorld.closeClueModal();
          else if (CaseNotebook.isOpen) CaseNotebook.close();
          else if (InventorySystem.isOpen) InventorySystem.close();
          else if (!PointerLockManager.isLocked) {
            PointerLockManager.exitLock();
            UIUtils.openModal('modal-settings');
            GameWorld.syncPointerLockHint();
          }
          return;
        }
        if (InventorySystem.isOpen || CaseNotebook.isOpen || GameWorld.letterOpen) return;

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

    // Top Bar Buttons & Detective Profile Modal
    document.getElementById('btn-audio-toggle').addEventListener('click', () => HorrorAudio.toggle());
    document.getElementById('btn-top-sync').addEventListener('click', () => LobbyController.syncAll());
    document.getElementById('btn-top-fullscreen').addEventListener('click', toggleFullscreen);

    const editProfileBtn = document.getElementById('btn-edit-profile');
    if (editProfileBtn) editProfileBtn.addEventListener('click', () => { HorrorAudio.playClickSFX(); LobbyController.openProfileModal(); });
    const closeProfileBtn = document.getElementById('btn-close-profile');
    if (closeProfileBtn) closeProfileBtn.addEventListener('click', () => UIUtils.closeModal('modal-profile'));
    const saveProfileBtn = document.getElementById('btn-save-profile');
    if (saveProfileBtn) saveProfileBtn.addEventListener('click', () => LobbyController.saveProfileFromModal());
    const nameInput = document.getElementById('input-player-name');
    if (nameInput) {
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); LobbyController.saveProfileFromModal(); }
      });
    }

    const restartChk = document.getElementById('chk-restart-mission');
    if (restartChk) {
      restartChk.addEventListener('change', () => {
        HorrorAudio.playClickSFX();
        LobbyController.renderBottomDock();
      });
    }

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

    // Primary CONTINUE / START / DOWNLOAD / SYNC CTA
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
        if (!SaveStore.meta.playerName) {
          LobbyController.openProfileModal();
          return;
        }
        const restartEl = document.getElementById('chk-restart-mission');
        const forceRestart = Boolean(restartEl && restartEl.checked);
        if (restartEl) restartEl.checked = false;

        await HorrorAudio.ensureReady(true);
        HorrorAudio.playStartBoomSFX();
        await GameWorld.start(chapter, { forceRestart });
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
    document.querySelectorAll('.crowd-opt-btn').forEach((b) => b.addEventListener('click', async () => {
      SaveStore.meta.settings.crowdMode = b.dataset.crowd;
      SaveStore.save();
      applySettingsUI();
      if (GameWorld.active && GameWorld.scene && GameWorld.playerRoot) {
        await AmbientTrafficManager.initForScene(GameWorld.scene, GameWorld.playerRoot.position);
      }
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

    // Inventory, Case Notebook & Evidence Modals
    document.getElementById('btn-hud-inv').addEventListener('click', () => InventorySystem.toggle());
    document.getElementById('btn-close-inventory').addEventListener('click', () => InventorySystem.close());
    document.getElementById('btn-inv-read-mh').addEventListener('click', () => {
      InventorySystem.close();
      GameWorld.readClueAction();
    });
    document.getElementById('btn-inv-drop-mh').addEventListener('click', () => GameWorld.dropMainHandItem());
    document.getElementById('btn-close-letter').addEventListener('click', () => GameWorld.closeClueModal());

    const nbBtn = document.getElementById('btn-hud-notebook');
    if (nbBtn) nbBtn.addEventListener('click', () => CaseNotebook.toggle());
    const nbClose = document.getElementById('btn-close-notebook');
    if (nbClose) nbClose.addEventListener('click', () => CaseNotebook.close());
    const nbTabClues = document.getElementById('tab-notebook-clues');
    if (nbTabClues) nbTabClues.addEventListener('click', () => { HorrorAudio.playClickSFX(); CaseNotebook.setTab('clues'); });
    const nbTabDiary = document.getElementById('tab-notebook-diary');
    if (nbTabDiary) nbTabDiary.addEventListener('click', () => { HorrorAudio.playClickSFX(); CaseNotebook.setTab('diary'); });
    const nbDeduce = document.getElementById('btn-deduce-clues');
    if (nbDeduce) nbDeduce.addEventListener('click', () => CaseNotebook.attemptLinkSelected());

    // Auto-save automatically if player closes tab or switches apps on mobile
    window.addEventListener('beforeunload', () => {
      if (GameWorld.active) GameWorld.saveProgressNow();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && GameWorld.active) GameWorld.saveProgressNow();
    });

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

      // Prompt first-time player to register their Detective Name
      if (!SaveStore.meta.playerName) {
        LobbyController.openProfileModal();
      }

      lastFrameTime = performance.now();
      animate(lastFrameTime);
    } catch (err) {
      console.error("Bootstrap error:", err);
    }
  });

  // Expose GameplayCore for console debugging or future plugins
  global.GameplayCore = {
    InventorySystem,
    CaseNotebook,
    MissionManager,
    GameWorld,
    LobbyController
  };
})(window);

/* =========================================================
   Graywolf APRS Tablet Web Client - Core Application Logic
   ========================================================= */

class GraywolfClient {
  constructor() {
    this.state = {
      stationCallsign: 'GRAYWOLF',
      targetUrl: 'http://10.0.0.122:8080',
      daemonVersion: null,
      status: null,
      conversations: [],
      activeThread: null, // { key, kind, alias, participantCount }
      messages: [],
      lastCursor: null,
      beacons: [],
      quickBeaconId: parseInt(localStorage.getItem('gw_quick_beacon_id') || '1', 10),
      cooldownSeconds: parseInt(localStorage.getItem('gw_beacon_cooldown') || '5', 10),
      cooldownRemaining: 0,
      cooldownTimer: null,
      activeFilter: 'all',
      searchQuery: '',
      soundEnabled: localStorage.getItem('gw_pref_sound') !== 'false',
      hapticEnabled: localStorage.getItem('gw_pref_haptic') !== 'false',
      isConnected: false,
      isAuthenticated: false,
      isTransmitting: false,
      
      // APRS OTA Spots & Radar State
      spots: [],
      spotFilter: 'all',
      spotSearchQuery: '',
      otaStatus: null,
      otaError: null,
      botCallsign: 'APRSOTA',
      activeDrawerView: 'chats',
      widescreenRadarOpen: false,
      chasedOps: (() => {
        try {
          return JSON.parse(localStorage.getItem('gw_chased_ops') || '{}');
        } catch {
          return {};
        }
      })(),

      // APRS OTA Host / Activation Assistant State
      host: {
        status: 'off', // 'off' | 'pending' | 'on_air' | 'ended'
        opNumber: null,
        grid: null,
        description: '',
        startedAt: null,
        expiresAt: null,
        qsos: 0,
        points: 0,
        lastBeaconAt: null,
        pendingBeaconExpiresAt: null,
        confirmedOnAirAt: null,
        beaconSentAt: null,
        endedAt: null,
        hostRequestedAt: 0,
        chasers: [],
        clearedChasers: new Map(),
        reconciledFromBot: false
      },
      chaseRequestedAt: 0,
      activeChaseTarget: null
    };

    this.dom = {};
    this.eventSource = null;
    this.audioCtx = null;
  }

  async init() {
    this.cacheDom();
    this.bindEvents();
    this.initAudioContext();
    this.updateCharMeter();

    // 1. Discover client info and target server
    await this.fetchClientInfo();

    // 2. Check basic daemon connectivity & version
    await this.checkDaemon();

    // 3. Initial full data fetch
    await this.refreshAll();

    // 4. Connect SSE stream and start fast message changelog sync if authenticated
    if (this.state.isAuthenticated) {
      this.connectEventStream();
      this.syncMessagesChangelog().catch(() => {});
    }

    // Fast changelog sync every 1.5 seconds (mirrors Graywolf's internal sync for real-time status/responses)
    setInterval(() => this.syncMessagesChangelog(), 1500);

    // Keepalive and station status poll every 15 seconds
    setInterval(() => this.pollStatus(), 15000);

    // 5. Initial APRS OTA spots & status
    this.fetchOtaStatus().catch(() => {});
    this.fetchOtaSpots().catch(() => {});

    // Polite 60-second polling for APRS OTA spots (per APRS OTA API handbook)
    setInterval(() => this.fetchOtaSpots(), 60000);
    // Live countdown and expiration ticker every 10 seconds
    setInterval(() => this.updateSpotCountdowns(), 10000);

    // 6. Host / Activation Assistant watchdog timer & initial status sync
    setInterval(() => this.updateHostWatchdogAndTimer(), 3000);
    setInterval(() => {
      if (this.state.host.status === 'on_air' || this.state.host.status === 'pending') {
        this.fetchHostOpStatus().catch(() => {});
      }
    }, 30000);
    this.fetchHostOpStatus().catch(() => {});
  }

  cacheDom() {
    this.dom = {
      tacticalBar: document.getElementById('tactical-bar'),
      stationBadge: document.getElementById('station-badge'),
      stationCallsign: document.getElementById('station-callsign'),
      connectionDot: document.getElementById('connection-dot'),
      btnLoginPrompt: document.getElementById('btn-login-prompt'),
      
      // Beacon Trigger Elements
      btnTriggerBeacon: document.getElementById('btn-trigger-beacon'),
      quickBeaconName: document.getElementById('quick-beacon-name'),
      beaconCooldownBadge: document.getElementById('beacon-cooldown-badge'),
      btnBeaconConfig: document.getElementById('btn-beacon-config'),

      // Header actions
      btnToggleDrawer: document.getElementById('btn-toggle-drawer'),
      btnAudioToggle: document.getElementById('btn-audio-toggle'),
      audioIcon: document.getElementById('audio-icon'),
      btnFullscreenToggle: document.getElementById('btn-fullscreen-toggle'),
      btnSettingsOpen: document.getElementById('btn-settings-open'),

      // Drawer Elements
      drawer: document.getElementById('conversation-drawer'),
      searchThreads: document.getElementById('search-threads'),
      btnNewChat: document.getElementById('btn-new-chat'),
      filterTabs: document.querySelectorAll('.filter-tabs .tab-btn'),
      countAll: document.getElementById('count-all'),
      countUnread: document.getElementById('count-unread'),
      conversationList: document.getElementById('conversation-list'),

      // Chat Workspace Elements
      chatWorkspace: document.getElementById('chat-workspace'),
      chatEmptyState: document.getElementById('chat-empty-state'),
      threadPanel: document.getElementById('thread-panel'),
      btnEmptyNewChat: document.getElementById('btn-empty-new-chat'),
      btnEmptyTriggerBeacon: document.getElementById('btn-empty-trigger-beacon'),
      summaryStation: document.getElementById('summary-station'),
      summaryRx: document.getElementById('summary-rx'),
      summaryTx: document.getElementById('summary-tx'),
      summaryBeacon: document.getElementById('summary-beacon'),

      // Active Thread Header
      btnBackToDrawer: document.getElementById('btn-back-to-drawer'),
      activeThreadKey: document.getElementById('active-thread-key'),
      activeThreadKind: document.getElementById('active-thread-kind'),
      activeThreadAlias: document.getElementById('active-thread-alias'),
      activeThreadParticipants: document.getElementById('active-thread-participants'),
      btnDeleteThread: document.getElementById('btn-delete-thread'),

      // Feed & Composer
      messageFeed: document.getElementById('message-feed'),
      cannedScrollList: document.getElementById('canned-scroll-list'),
      formCompose: document.getElementById('form-compose'),
      inputMessage: document.getElementById('input-message'),
      charCount: document.getElementById('char-count'),
      charMeter: document.getElementById('char-meter'),
      btnSendMsg: document.getElementById('btn-send-msg'),
      chkPreferIs: document.getElementById('chk-prefer-is'),
      selectPath: document.getElementById('select-path'),

      // Modals
      modalBeacons: document.getElementById('modal-beacons'),
      btnCloseBeaconModal: document.getElementById('btn-close-beacon-modal'),
      btnCancelBeaconModal: document.getElementById('btn-cancel-beacon-modal'),
      btnSaveBeaconPref: document.getElementById('btn-save-beacon-pref'),
      beaconListContainer: document.getElementById('beacon-list-container'),
      selectCooldown: document.getElementById('select-cooldown'),

      modalNewChat: document.getElementById('modal-new-chat'),
      btnCloseNewChat: document.getElementById('btn-close-new-chat'),
      btnCancelNewChat: document.getElementById('btn-cancel-new-chat'),
      formNewChat: document.getElementById('form-new-chat'),
      newRecipient: document.getElementById('new-recipient'),
      newMessageText: document.getElementById('new-message-text'),

      modalSettings: document.getElementById('modal-settings'),
      btnCloseSettings: document.getElementById('btn-close-settings'),
      btnSaveSettings: document.getElementById('btn-save-settings'),
      diagGwStatus: document.getElementById('diag-gw-status'),
      diagGwCallsign: document.getElementById('diag-gw-callsign'),
      diagGwVersion: document.getElementById('diag-gw-version'),
      diagGwUptime: document.getElementById('diag-gw-uptime'),
      diagSseStatus: document.getElementById('diag-sse-status'),
      diagGwTarget: document.getElementById('diag-gw-target'),
      settingGwTarget: document.getElementById('setting-gw-target'),
      btnSaveTarget: document.getElementById('btn-save-target'),
      formAuth: document.getElementById('form-auth'),
      authUsername: document.getElementById('auth-username'),
      authPassword: document.getElementById('auth-password'),
      btnAuthLogout: document.getElementById('btn-auth-logout'),
      prefSound: document.getElementById('pref-sound'),
      prefHaptic: document.getElementById('pref-haptic'),

      // APRS OTA Spots & Radar Elements
      btnSpotsIndicator: document.getElementById('btn-spots-indicator'),
      spotsTopCount: document.getElementById('spots-top-count'),
      tabViewChats: document.getElementById('tab-view-chats'),
      tabViewSpots: document.getElementById('tab-view-spots'),
      chatsTabBadge: document.getElementById('chats-tab-badge'),
      spotsTabBadge: document.getElementById('spots-tab-badge'),
      chatsView: document.getElementById('chats-view'),
      spotsView: document.getElementById('spots-view'),
      searchSpots: document.getElementById('search-spots'),
      btnRefreshSpots: document.getElementById('btn-refresh-spots'),
      spotFilterTabs: document.querySelectorAll('.spots-filter-tabs .tab-btn'),
      countSpotsAll: document.getElementById('count-spots-all'),
      countSpotsNearby: document.getElementById('count-spots-nearby'),
      countSpotsQsos: document.getElementById('count-spots-qsos'),
      countSpotsRef: document.getElementById('count-spots-ref'),
      spotsList: document.getElementById('spots-list'),

      // Widescreen Radar Panel
      widescreenRadarPanel: document.getElementById('widescreen-radar-panel'),
      radarPanelBadge: document.getElementById('radar-panel-badge'),
      radarPanelList: document.getElementById('radar-panel-list'),
      btnCloseRadarPanel: document.getElementById('btn-close-radar-panel'),

      // OTA Settings
      settingOtaToken: document.getElementById('setting-ota-token'),
      btnToggleTokenMask: document.getElementById('btn-toggle-token-mask'),
      settingOtaBot: document.getElementById('setting-ota-bot'),
      otaStatusDot: document.getElementById('ota-status-dot'),
      otaStatusText: document.getElementById('ota-status-text'),
      btnSaveOtaConfig: document.getElementById('btn-save-ota-config'),

      // Login Modal
      modalLogin: document.getElementById('modal-login'),
      formModalLogin: document.getElementById('form-modal-login'),
      modalLoginUsername: document.getElementById('modal-login-username'),
      modalLoginPassword: document.getElementById('modal-login-password'),
      loginModalTarget: document.getElementById('login-modal-target'),
      loginErrorMsg: document.getElementById('login-error-msg'),
      btnCloseLogin: document.getElementById('btn-close-login'),
      btnCancelLogin: document.getElementById('btn-cancel-login'),

      // Toast container
      toastContainer: document.getElementById('toast-container'),

      // APRSOTA Host / Activation Assistant Elements
      btnHostIndicator: document.getElementById('btn-host-indicator'),
      hostTopBadge: document.getElementById('host-top-badge'),
      tabViewHost: document.getElementById('tab-view-host'),
      hostTabBadge: document.getElementById('host-tab-badge'),
      hostView: document.getElementById('host-view'),
      hostStatusPill: document.getElementById('host-status-pill'),
      hostStatusText: document.getElementById('host-status-text'),
      hostHudOpNum: document.getElementById('host-hud-op-num'),
      hostHudDesc: document.getElementById('host-hud-desc'),
      hostHudTimeLeft: document.getElementById('host-hud-time-left'),
      hostHudQsos: document.getElementById('host-hud-qsos'),
      hostHudPoints: document.getElementById('host-hud-points'),
      hostHudGrid: document.getElementById('host-hud-grid'),
      hostWatchdogStatus: document.getElementById('host-watchdog-status'),
      btnHostTxBeacon: document.getElementById('btn-host-tx-beacon'),
      btnHostStartOp: document.getElementById('btn-host-start-op'),
      btnHostStay: document.getElementById('btn-host-stay'),
      btnHostChasers: document.getElementById('btn-host-chasers'),
      btnHostBlast: document.getElementById('btn-host-blast'),
      btnHostTime: document.getElementById('btn-host-time'),
      btnHostEndOp: document.getElementById('btn-host-end-op'),
      chaserQueueCount: document.getElementById('chaser-queue-count'),
      chaserQueueList: document.getElementById('chaser-queue-list'),
      btnClearQslChasers: document.getElementById('btn-clear-qsl-chasers'),
      btnClearAllChasers: document.getElementById('btn-clear-all-chasers'),

      // Chat Host HUD Strip
      chatHostHudStrip: document.getElementById('chat-host-hud-strip'),
      stripStatusPill: document.getElementById('strip-status-pill'),
      stripOpNumber: document.getElementById('strip-op-number'),
      stripTimeLeft: document.getElementById('strip-time-left'),
      stripQsosCount: document.getElementById('strip-qsos-count'),
      stripBeaconTime: document.getElementById('strip-beacon-time'),
      btnStripTxBeacon: document.getElementById('btn-strip-tx-beacon'),
      stripChaserQueue: document.getElementById('strip-chaser-queue'),
      btnStripOpenHost: document.getElementById('btn-strip-open-host'),

      // Host Modals
      modalStartOp: document.getElementById('modal-start-op'),
      btnCloseStartOp: document.getElementById('btn-close-start-op'),
      btnCancelStartOp: document.getElementById('btn-cancel-start-op'),
      formStartOp: document.getElementById('form-start-op'),
      inputOpDesc: document.getElementById('input-op-desc'),
      modalEndOp: document.getElementById('modal-end-op'),
      btnCloseEndOp: document.getElementById('btn-close-end-op'),
      btnCancelEndOp: document.getElementById('btn-cancel-end-op'),
      btnConfirmEndOp: document.getElementById('btn-confirm-end-op'),
      modalEndQsos: document.getElementById('modal-end-qsos'),
      modalEndPoints: document.getElementById('modal-end-points'),
      modalBlastOp: document.getElementById('modal-blast-op'),
      btnCloseBlastOp: document.getElementById('btn-close-blast-op'),
      btnCancelBlastOp: document.getElementById('btn-cancel-blast-op'),
      formBlastOp: document.getElementById('form-blast-op'),
      inputBlastText: document.getElementById('input-blast-text')
    };
  }

  bindEvents() {
    // Top Bar Actions
    this.dom.btnTriggerBeacon.addEventListener('click', () => this.handleTriggerQuickBeacon());
    this.dom.btnBeaconConfig.addEventListener('click', () => this.openBeaconModal());
    this.dom.btnSettingsOpen.addEventListener('click', () => this.openSettingsModal());
    this.dom.btnLoginPrompt.addEventListener('click', () => this.openLoginModal());
    this.dom.stationBadge.addEventListener('click', () => {
      if (!this.state.isAuthenticated) this.openLoginModal();
      else this.openSettingsModal();
    });
    this.dom.btnAudioToggle.addEventListener('click', () => this.toggleAudio());
    this.dom.btnFullscreenToggle.addEventListener('click', () => this.toggleFullscreen());
    this.dom.btnToggleDrawer.addEventListener('click', () => this.toggleDrawer());

    // APRS OTA View Switcher & Top Indicator
    this.dom.tabViewChats.addEventListener('click', () => this.switchDrawerView('chats'));
    this.dom.tabViewSpots.addEventListener('click', () => this.switchDrawerView('spots'));
    if (this.dom.tabViewHost) {
      this.dom.tabViewHost.addEventListener('click', () => this.switchDrawerView('host'));
    }
    this.dom.btnSpotsIndicator.addEventListener('click', () => this.handleSpotsIndicatorClick());
    if (this.dom.btnHostIndicator) {
      this.dom.btnHostIndicator.addEventListener('click', () => this.handleHostIndicatorClick());
    }
    if (this.dom.btnStripOpenHost) {
      this.dom.btnStripOpenHost.addEventListener('click', () => this.handleHostIndicatorClick());
    }

    // Host HUD Watchdog Beacon Triggers
    if (this.dom.btnHostTxBeacon) {
      this.dom.btnHostTxBeacon.addEventListener('click', () => this.handleTriggerQuickBeacon());
    }
    if (this.dom.btnStripTxBeacon) {
      this.dom.btnStripTxBeacon.addEventListener('click', () => this.handleTriggerQuickBeacon());
    }

    // Clear QSLed Chasers
    if (this.dom.btnClearQslChasers) {
      this.dom.btnClearQslChasers.addEventListener('click', () => this.clearQslChasers());
    }
    // Clear All Chasers
    if (this.dom.btnClearAllChasers) {
      this.dom.btnClearAllChasers.addEventListener('click', () => this.clearAllChasers());
    }

    // Delegated 1-Tap QSL & Dismiss on Chaser Queue
    if (this.dom.chaserQueueList) {
      this.dom.chaserQueueList.addEventListener('click', (e) => {
        const dismissBtn = e.target.closest('.btn-dismiss-chaser');
        if (dismissBtn && dismissBtn.dataset.callsign) {
          this.dismissChaser(dismissBtn.dataset.callsign);
          return;
        }
        const btn = e.target.closest('.btn-qsl-chaser');
        if (btn && btn.dataset.callsign) {
          this.qslChaser(btn.dataset.callsign);
          return;
        }
        const confirmBtn = e.target.closest('.btn-confirm-chaser');
        if (confirmBtn && confirmBtn.dataset.callsign) {
          this.confirmChaser(confirmBtn.dataset.callsign);
          return;
        }
      });
    }

    // Delegated 1-Tap QSL on Chat HUD Strip Chips
    if (this.dom.stripChaserQueue) {
      this.dom.stripChaserQueue.addEventListener('click', (e) => {
        const chip = e.target.closest('.chaser-queue-chip');
        if (chip && chip.dataset.callsign) {
          this.qslChaser(chip.dataset.callsign);
        }
      });
    }

    // Tactical Host Action Buttons & Modals
    if (this.dom.btnHostStartOp) {
      this.dom.btnHostStartOp.addEventListener('click', () => this.dom.modalStartOp.showModal());
    }
    if (this.dom.btnCloseStartOp) {
      this.dom.btnCloseStartOp.addEventListener('click', () => this.dom.modalStartOp.close());
    }
    if (this.dom.btnCancelStartOp) {
      this.dom.btnCancelStartOp.addEventListener('click', () => this.dom.modalStartOp.close());
    }
    if (this.dom.formStartOp) {
      this.dom.formStartOp.addEventListener('submit', (e) => {
        e.preventDefault();
        const desc = (this.dom.inputOpDesc.value || '').trim();
        this.dom.modalStartOp.close();
        this.sendBotCommand(desc ? `HOST ${desc}` : 'HOST');
        
        // Reset Host HUD for the fresh activation
        this.state.host.status = 'pending';
        this.state.host.opNumber = null;
        this.state.host.grid = null;
        this.state.host.qsos = 0;
        this.state.host.points = 0;
        this.state.host.chasers = [];
        this.state.host.clearedChasers.clear();
        this.state.host.reconciledFromBot = false;
        this.saveClearedChasers();
        this.state.host.startedAt = null;
        this.state.host.expiresAt = null;
        this.state.host.confirmedOnAirAt = null;
        this.state.host.beaconSentAt = null;
        this.state.host.endedAt = null;
        this.state.host.hostRequestedAt = Date.now();
        this.state.chaseRequestedAt = 0;
        this.state.activeChaseTarget = null;
        this.state.host.description = desc;
        this.state.host.pendingBeaconExpiresAt = Date.now() + 5 * 60 * 1000;
        this.renderHostHud();
      });
    }
    if (this.dom.modalStartOp) {
      this.dom.modalStartOp.querySelectorAll('.pill-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          this.dom.inputOpDesc.value = btn.dataset.preset;
        });
      });
    }

    if (this.dom.btnHostStay) {
      this.dom.btnHostStay.addEventListener('click', () => {
        this.sendBotCommand('STAY');
        this.showToast('Sent STAY (+30m) to bot', 'info');
      });
    }

    if (this.dom.btnHostChasers) {
      this.dom.btnHostChasers.addEventListener('click', () => {
        this.sendBotCommand('CHASERS');
        this.reconcileChasersFromBotThread().catch(() => {});
        this.showToast('Queried un-QSLed chasers from bot', 'info');
      });
    }

    if (this.dom.btnHostBlast) {
      this.dom.btnHostBlast.addEventListener('click', () => this.dom.modalBlastOp.showModal());
    }
    if (this.dom.btnCloseBlastOp) {
      this.dom.btnCloseBlastOp.addEventListener('click', () => this.dom.modalBlastOp.close());
    }
    if (this.dom.btnCancelBlastOp) {
      this.dom.btnCancelBlastOp.addEventListener('click', () => this.dom.modalBlastOp.close());
    }
    if (this.dom.formBlastOp) {
      this.dom.formBlastOp.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = (this.dom.inputBlastText.value || '').trim();
        if (!text) return;
        this.dom.modalBlastOp.close();
        this.dom.inputBlastText.value = '';
        this.sendBotCommand(`BLAST ${text}`);
        this.showToast(`Broadcast sent: BLAST ${text}`, 'info');
      });
    }
    if (this.dom.modalBlastOp) {
      this.dom.modalBlastOp.querySelectorAll('.pill-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          this.dom.inputBlastText.value = btn.dataset.preset;
        });
      });
    }

    if (this.dom.btnHostTime) {
      this.dom.btnHostTime.addEventListener('click', () => {
        this.sendBotCommand('TIME');
        this.showToast('Queried time remaining from bot', 'info');
      });
    }

    if (this.dom.btnHostEndOp) {
      this.dom.btnHostEndOp.addEventListener('click', () => {
        if (this.dom.modalEndQsos) this.dom.modalEndQsos.textContent = this.state.host.qsos;
        if (this.dom.modalEndPoints) this.dom.modalEndPoints.textContent = this.state.host.points;
        this.dom.modalEndOp.showModal();
      });
    }
    if (this.dom.btnCloseEndOp) {
      this.dom.btnCloseEndOp.addEventListener('click', () => this.dom.modalEndOp.close());
    }
    if (this.dom.btnCancelEndOp) {
      this.dom.btnCancelEndOp.addEventListener('click', () => this.dom.modalEndOp.close());
    }
    if (this.dom.btnConfirmEndOp) {
      this.dom.btnConfirmEndOp.addEventListener('click', () => {
        this.dom.modalEndOp.close();
        this.sendBotCommand('DONE');
        this.state.host.status = 'ended';
        this.state.host.endedAt = Date.now();
        this.state.host.chasers = [];
        this.state.host.clearedChasers.clear();
        this.state.host.reconciledFromBot = false;
        this.saveClearedChasers();
        this.renderHostHud();
        this.showToast('Ended activation with DONE', 'info');
      });
    }

    // Spots Filter Tabs
    this.dom.spotFilterTabs.forEach(btn => {
      btn.addEventListener('click', () => {
        this.dom.spotFilterTabs.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.state.spotFilter = btn.dataset.spotFilter;
        this.renderSpots();
      });
    });

    // Spots Search Box
    this.dom.searchSpots.addEventListener('input', (e) => {
      this.state.spotSearchQuery = e.target.value.toLowerCase().trim();
      this.renderSpots();
    });

    // Refresh Spots Button
    this.dom.btnRefreshSpots.addEventListener('click', () => {
      this.fetchOtaSpots(true);
    });

    // Close Widescreen Radar
    if (this.dom.btnCloseRadarPanel) {
      this.dom.btnCloseRadarPanel.addEventListener('click', () => {
        this.toggleWidescreenRadar(false);
      });
    }

    // Delegated 1-Tap Chase click handler
    const handleSpotListClick = (e) => {
      const btn = e.target.closest('.btn-chase');
      if (btn) {
        const call = (btn.dataset.callsign || '').toUpperCase();
        const opNum = btn.dataset.opNumber;
        const opKey = btn.dataset.opKey;
        const spot = this.state.spots.find(s => {
          const sBase = (s.callsign || '').split('-')[0].toUpperCase();
          const matchesCall = sBase === call || (s.callsign && s.callsign.toUpperCase() === call);
          if (!matchesCall) return false;
          if (opNum) return (s.number == opNum || s.op == opNum);
          return true;
        });

        // Shift + Click manual toggle: works both ways (unworked -> worked, worked -> unworked)
        if (e.shiftKey) {
          if (btn.classList.contains('worked')) {
            this.unmarkOpChased(opKey);
            this.showToast(`Reset worked status for ${call}`, 'info');
          } else {
            const rawOpNum = spot ? (spot.number ?? spot.op ?? null) : (opNum || null);
            this.markOpChased(opKey, { baseCall: call, opNumber: rawOpNum });
            this.showToast(`✓ Marked ${call} as worked`, 'success');
          }
          return;
        }

        this.handleChase(call, spot, opKey);
      }
    };
    this.dom.spotsList.addEventListener('click', handleSpotListClick);
    if (this.dom.radarPanelList) {
      this.dom.radarPanelList.addEventListener('click', handleSpotListClick);
    }

    // Settings: APRS OTA Token & Bot
    this.dom.btnToggleTokenMask.addEventListener('click', () => {
      const isPass = this.dom.settingOtaToken.type === 'password';
      this.dom.settingOtaToken.type = isPass ? 'text' : 'password';
      this.dom.btnToggleTokenMask.textContent = isPass ? '🔒' : '👁️';
    });
    this.dom.btnSaveOtaConfig.addEventListener('click', () => this.saveOtaConfig());

    // Drawer Filter & Search
    this.dom.searchThreads.addEventListener('input', (e) => {
      this.state.searchQuery = e.target.value.toLowerCase().trim();
      this.renderConversationList();
    });

    this.dom.filterTabs.forEach(btn => {
      btn.addEventListener('click', () => {
        this.dom.filterTabs.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.state.activeFilter = btn.dataset.filter;
        this.renderConversationList();
      });
    });

    // New Chat
    this.dom.btnNewChat.addEventListener('click', () => this.openNewChatModal());
    this.dom.btnEmptyNewChat.addEventListener('click', () => this.openNewChatModal());
    this.dom.btnEmptyTriggerBeacon.addEventListener('click', () => this.handleTriggerQuickBeacon());

    // Modal close buttons
    this.dom.btnCloseBeaconModal.addEventListener('click', () => this.dom.modalBeacons.close());
    this.dom.btnCancelBeaconModal.addEventListener('click', () => this.dom.modalBeacons.close());
    this.dom.btnSaveBeaconPref.addEventListener('click', () => this.saveBeaconPreferences());

    this.dom.btnCloseNewChat.addEventListener('click', () => this.dom.modalNewChat.close());
    this.dom.btnCancelNewChat.addEventListener('click', () => this.dom.modalNewChat.close());
    this.dom.formNewChat.addEventListener('submit', (e) => this.handleCreateNewChat(e));

    // Preset pills in New Chat modal
    document.querySelectorAll('.preset-pills .pill-btn').forEach(pill => {
      pill.addEventListener('click', () => {
        this.dom.newRecipient.value = pill.dataset.preset;
      });
    });

    this.dom.btnCloseSettings.addEventListener('click', () => this.dom.modalSettings.close());
    this.dom.btnSaveSettings.addEventListener('click', () => this.dom.modalSettings.close());
    this.dom.formAuth.addEventListener('submit', (e) => this.handleAuthLogin(e));
    this.dom.btnAuthLogout.addEventListener('click', () => this.handleAuthLogout());
    this.dom.btnSaveTarget.addEventListener('click', () => this.handleUpdateServerTarget());

    // Dedicated Login Modal
    this.dom.btnCloseLogin.addEventListener('click', () => this.dom.modalLogin.close());
    this.dom.btnCancelLogin.addEventListener('click', () => this.dom.modalLogin.close());
    this.dom.formModalLogin.addEventListener('submit', (e) => this.handleModalLogin(e));

    this.dom.prefSound.addEventListener('change', (e) => {
      this.state.soundEnabled = e.target.checked;
      localStorage.setItem('gw_pref_sound', e.target.checked);
      this.updateAudioIcon();
    });

    this.dom.prefHaptic.addEventListener('change', (e) => {
      this.state.hapticEnabled = e.target.checked;
      localStorage.setItem('gw_pref_haptic', e.target.checked);
    });

    // Thread View Actions
    this.dom.btnBackToDrawer.addEventListener('click', () => {
      this.dom.drawer.classList.remove('closed');
    });

    this.dom.btnDeleteThread.addEventListener('click', () => this.handleDeleteCurrentThread());

    // Callsign Chip Click inside Message Feed (auto-populate @CALLSIGN into composer)
    this.dom.messageFeed.addEventListener('click', (e) => {
      const chip = e.target.closest('.callsign-chip');
      if (chip && chip.dataset.callsign) {
        this.handleCallsignClick(chip.dataset.callsign);
      }
    });

    // Composer Input Events
    this.dom.inputMessage.addEventListener('input', () => this.updateCharMeter());
    this.dom.inputMessage.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.handleSendMessage();
      }
    });

    this.dom.formCompose.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleSendMessage();
    });

    // Canned message chip click - accumulates into the chat prompt to build full sentences
    this.dom.cannedScrollList.addEventListener('click', (e) => {
      const chip = e.target.closest('.canned-chip');
      if (!chip) return;
      const text = chip.dataset.text;
      const current = this.dom.inputMessage.value;

      if (!current || current.trim().length === 0) {
        this.dom.inputMessage.value = text;
      } else if (current.endsWith(' ') || current.endsWith('\n')) {
        this.dom.inputMessage.value = current + text;
      } else {
        this.dom.inputMessage.value = current + ' ' + text;
      }

      this.updateCharMeter();
      this.dom.inputMessage.focus();
      const len = this.dom.inputMessage.value.length;
      if (typeof this.dom.inputMessage.setSelectionRange === 'function') {
        this.dom.inputMessage.setSelectionRange(len, len);
      }
    });
  }

  // --- Audio & Haptic Feedback ---
  initAudioContext() {
    this.updateAudioIcon();
    this.dom.prefSound.checked = this.state.soundEnabled;
    this.dom.prefHaptic.checked = this.state.hapticEnabled;
  }

  playChirp(type = 'rx') {
    if (!this.state.soundEnabled) return;

    try {
      if (!this.audioCtx) {
        const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
        if (AudioCtxClass) this.audioCtx = new AudioCtxClass();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }

      const ctx = this.audioCtx;
      if (!ctx) return;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      const now = ctx.currentTime;

      if (type === 'beacon') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.exponentialRampToValueAtTime(1760, now + 0.15);
        gain.gain.setValueAtTime(0.3, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
        osc.start(now);
        osc.stop(now + 0.2);
      } else if (type === 'tx') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1200, now);
        osc.frequency.exponentialRampToValueAtTime(2200, now + 0.1);
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
        osc.start(now);
        osc.stop(now + 0.12);
      } else if (type === 'ack') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1400, now);
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.start(now);
        osc.stop(now + 0.08);

        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.connect(gain2);
        gain2.connect(ctx.destination);
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(2100, now + 0.1);
        gain2.gain.setValueAtTime(0.25, now + 0.1);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc2.start(now + 0.1);
        osc2.stop(now + 0.22);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1760, now);
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.2);
        gain.gain.setValueAtTime(0.35, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
        osc.start(now);
        osc.stop(now + 0.25);
      }
    } catch (err) {
      console.warn('Audio play error:', err);
    }

    if (this.state.hapticEnabled && navigator.vibrate) {
      if (type === 'beacon') navigator.vibrate([100, 50, 100]);
      else if (type === 'tx') navigator.vibrate(60);
      else if (type === 'ack') navigator.vibrate([40, 40, 80]);
      else navigator.vibrate([80, 50, 120]);
    }
  }

  toggleAudio() {
    this.state.soundEnabled = !this.state.soundEnabled;
    localStorage.setItem('gw_pref_sound', this.state.soundEnabled);
    this.dom.prefSound.checked = this.state.soundEnabled;
    this.updateAudioIcon();
    this.showToast(this.state.soundEnabled ? 'Audio Alerts Enabled' : 'Audio Alerts Muted', 'info');
  }

  updateAudioIcon() {
    this.dom.audioIcon.textContent = this.state.soundEnabled ? '🔊' : '🔇';
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  toggleDrawer() {
    this.dom.drawer.classList.toggle('closed');
  }

  // --- Client Discovery & Health Checks ---
  async fetchClientInfo() {
    try {
      const res = await fetch('/client/info');
      if (res.ok) {
        const data = await res.json();
        this.state.targetUrl = data.graywolf_url || 'http://127.0.0.1:8080';
        if (this.dom.diagGwTarget) this.dom.diagGwTarget.textContent = this.state.targetUrl;
        if (this.dom.settingGwTarget) this.dom.settingGwTarget.value = this.state.targetUrl;
        if (this.dom.loginModalTarget) this.dom.loginModalTarget.textContent = this.state.targetUrl;
      }
    } catch (err) {
      console.warn('Failed to fetch client info:', err);
    }
  }

  async checkDaemon() {
    try {
      const res = await fetch('/api/version');
      if (res.ok) {
        const data = await res.json();
        this.state.daemonVersion = data;
        const verStr = `v${data.version || 'unknown'} (${data.platform || 'linux'})`;
        if (this.dom.diagGwVersion) this.dom.diagGwVersion.textContent = verStr;
        this.setConnected(true);
      }
    } catch {
      // Version call failed, server may be unreachable
    }
  }

  // --- API & State Synchronization ---
  async refreshAll() {
    const results = await Promise.allSettled([
      this.fetchStationConfig(),
      this.fetchStatus(),
      this.fetchBeacons(),
      this.fetchConversations()
    ]);

    // Check if any endpoint failed with 401 Unauthorized
    const isUnauthorized = results.some(r => r.status === 'rejected' && r.reason === 401);
    if (isUnauthorized) {
      this.setAuthRequired(true);
    }
  }

  async fetchStationConfig() {
    try {
      const res = await fetch('/api/station/config');
      if (res.status === 401) throw 401;
      if (res.ok) {
        const data = await res.json();
        if (data.callsign) {
          this.state.stationCallsign = data.callsign;
          this.dom.stationCallsign.textContent = data.callsign;
          this.dom.diagGwCallsign.textContent = data.callsign;
          this.dom.summaryStation.textContent = data.callsign;
          this.setAuthRequired(false);
          this.syncHostFromSpots();
          this.fetchHostOpStatus().catch(() => {});
        }
      }
    } catch (err) {
      if (err === 401) throw 401;
      console.warn('Failed to fetch station config:', err);
    }
  }

  async fetchStatus() {
    try {
      const res = await fetch('/api/status');
      if (res.status === 401) {
        this.setAuthRequired(true);
        throw 401;
      }
      if (res.ok) {
        const data = await res.json();
        this.state.status = data;
        this.setConnected(true);
        this.setAuthRequired(false);

        if (this.dom.summaryRx) this.dom.summaryRx.textContent = data.rx_packets ?? 0;
        if (this.dom.summaryTx) this.dom.summaryTx.textContent = data.tx_packets ?? 0;
        if (this.dom.diagGwStatus) this.dom.diagGwStatus.textContent = 'ONLINE (' + (data.status || 'OK') + ')';
        if (this.dom.diagGwUptime) {
          const up = data.uptime_seconds || 0;
          const h = Math.floor(up / 3600);
          const m = Math.floor((up % 3600) / 60);
          this.dom.diagGwUptime.textContent = `${h}h ${m}m`;
        }
      } else {
        this.setConnected(false);
      }
    } catch (err) {
      if (err === 401) throw 401;
      this.setConnected(false);
    }
  }

  async pollStatus() {
    if (this.state.isAuthenticated) {
      await this.fetchStatus().catch(() => {});
      await this.fetchConversations(false).catch(() => {});
    } else {
      await this.checkDaemon();
    }
  }

  setConnected(connected) {
    this.state.isConnected = connected;
    if (!connected) {
      this.dom.connectionDot.className = 'station-dot';
      this.dom.connectionDot.title = 'Disconnected / Daemon Offline';
      if (this.dom.diagGwStatus) this.dom.diagGwStatus.textContent = 'OFFLINE / UNREACHABLE';
    }
  }

  setAuthRequired(required) {
    this.state.isAuthenticated = !required;
    if (required) {
      this.dom.connectionDot.className = 'station-dot auth-required';
      this.dom.connectionDot.title = 'Connected - Authentication Required (Logged Out)';
      this.dom.stationCallsign.textContent = 'LOCKED';
      this.dom.btnLoginPrompt.classList.remove('hidden');
      if (this.dom.diagGwStatus) this.dom.diagGwStatus.textContent = 'CONNECTED (AUTH REQUIRED)';
    } else {
      this.dom.connectionDot.className = 'station-dot online';
      this.dom.connectionDot.title = 'Connected & Authenticated';
      this.dom.btnLoginPrompt.classList.add('hidden');
    }
  }

  // --- Beacons Management & Manual Triggering ---
  async fetchBeacons() {
    try {
      const res = await fetch('/api/beacons');
      if (res.status === 401) throw 401;
      if (res.ok) {
        this.state.beacons = await res.json();
        this.updateQuickBeaconDisplay();
        this.renderBeaconListModal();
      }
    } catch (err) {
      if (err === 401) throw 401;
      console.warn('Failed to fetch beacons:', err);
    }
  }

  updateQuickBeaconDisplay() {
    let activeBeacon = this.state.beacons.find(b => b.id === this.state.quickBeaconId);
    if (!activeBeacon && this.state.beacons.length > 0) {
      activeBeacon = this.state.beacons[0];
      this.state.quickBeaconId = activeBeacon.id;
      localStorage.setItem('gw_quick_beacon_id', activeBeacon.id);
    }

    if (activeBeacon) {
      const label = activeBeacon.comment ? activeBeacon.comment.split(' ')[0] : activeBeacon.callsign;
      this.dom.quickBeaconName.textContent = `${activeBeacon.callsign} (${label})`;
      this.dom.summaryBeacon.textContent = `${activeBeacon.callsign} - ${activeBeacon.interval}s`;
    } else {
      this.dom.quickBeaconName.textContent = 'None';
      this.dom.summaryBeacon.textContent = 'No Beacons Configured';
    }
  }

  renderBeaconListModal() {
    if (!this.dom.beaconListContainer) return;

    if (this.state.beacons.length === 0) {
      this.dom.beaconListContainer.innerHTML = '<div class="empty-state">No beacons configured in Graywolf daemon.</div>';
      return;
    }

    this.dom.beaconListContainer.innerHTML = '';
    this.state.beacons.forEach(beacon => {
      const card = document.createElement('div');
      card.className = `beacon-card ${beacon.id === this.state.quickBeaconId ? 'selected' : ''}`;
      card.dataset.id = beacon.id;

      card.innerHTML = `
        <div class="beacon-card-info">
          <div class="beacon-card-title">
            <span class="beacon-card-call">${this.escapeHtml(beacon.callsign)}</span>
            <span class="beacon-card-desc">Ch: ${beacon.channel || 1} | Every ${beacon.interval}s ${beacon.enabled ? '● Active' : '○ Off'}</span>
          </div>
          <div class="beacon-card-desc">"${this.escapeHtml(beacon.comment || 'No comment')}"</div>
        </div>
        <div class="beacon-card-actions">
          <button class="btn-send-beacon-row" data-id="${beacon.id}">TX NOW</button>
        </div>
      `;

      card.addEventListener('click', (e) => {
        if (e.target.classList.contains('btn-send-beacon-row')) return;
        this.selectQuickBeacon(beacon.id);
      });

      card.querySelector('.btn-send-beacon-row').addEventListener('click', (e) => {
        e.stopPropagation();
        this.triggerBeacon(beacon.id);
      });

      this.dom.beaconListContainer.appendChild(card);
    });

    this.dom.selectCooldown.value = this.state.cooldownSeconds;
  }

  selectQuickBeacon(beaconId) {
    this.state.quickBeaconId = beaconId;
    this.renderBeaconListModal();
  }

  saveBeaconPreferences() {
    this.state.cooldownSeconds = parseInt(this.dom.selectCooldown.value, 10) || 5;
    localStorage.setItem('gw_beacon_cooldown', this.state.cooldownSeconds);
    localStorage.setItem('gw_quick_beacon_id', this.state.quickBeaconId);
    this.updateQuickBeaconDisplay();
    this.dom.modalBeacons.close();
    this.showToast('Beacon preferences updated', 'success');
  }

  openBeaconModal() {
    if (!this.state.isAuthenticated) {
      this.openLoginModal();
      return;
    }
    this.fetchBeacons();
    this.dom.modalBeacons.showModal();
  }

  // --- Manual Beacon Trigger Action (POST /api/beacons/{id}/send) ---
  async handleTriggerQuickBeacon() {
    if (!this.state.isAuthenticated) {
      this.openLoginModal();
      return;
    }

    if (this.state.cooldownRemaining > 0) {
      this.showToast(`Cooldown active: wait ${this.state.cooldownRemaining}s before re-beaconing`, 'warning');
      return;
    }

    if (!this.state.quickBeaconId) {
      this.openBeaconModal();
      return;
    }

    await this.triggerBeacon(this.state.quickBeaconId);
  }

  async triggerBeacon(beaconId) {
    const beacon = this.state.beacons.find(b => b.id === beaconId);
    const beaconName = beacon ? `${beacon.callsign}` : `Beacon #${beaconId}`;

    // Visual TX feedback
    this.dom.btnTriggerBeacon.classList.add('transmitting');
    setTimeout(() => this.dom.btnTriggerBeacon.classList.remove('transmitting'), 500);
    this.playChirp('beacon');

    try {
      const res = await fetch(`/api/beacons/${beaconId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });

      if (res.ok) {
        this.showToast(`📡 Beacon "${beaconName}" transmitted successfully!`, 'success');
        this.startBeaconCooldown();
        this.state.host.lastBeaconAt = Date.now();
        if (this.state.host.status === 'pending') {
          this.state.host.beaconSentAt = Date.now();
        }
        this.renderHostHud();
        this.fetchStatus().catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        this.showToast(`Beacon failed: ${err.error || 'HTTP ' + res.status}`, 'error');
      }
    } catch (err) {
      this.showToast(`Failed to trigger beacon: ${err.message}`, 'error');
    }
  }

  startBeaconCooldown() {
    this.state.cooldownRemaining = this.state.cooldownSeconds;
    this.dom.btnTriggerBeacon.classList.add('cooldown');
    this.dom.beaconCooldownBadge.classList.remove('hidden');
    this.dom.beaconCooldownBadge.textContent = `${this.state.cooldownRemaining}s`;

    clearInterval(this.state.cooldownTimer);
    this.state.cooldownTimer = setInterval(() => {
      this.state.cooldownRemaining -= 1;
      if (this.state.cooldownRemaining <= 0) {
        clearInterval(this.state.cooldownTimer);
        this.dom.btnTriggerBeacon.classList.remove('cooldown');
        this.dom.beaconCooldownBadge.classList.add('hidden');
      } else {
        this.dom.beaconCooldownBadge.textContent = `${this.state.cooldownRemaining}s`;
      }
    }, 1000);
  }

  // --- Unified Message Reconciliation & State Store ---
  applyMessageChange(change, isLive = true, shouldRender = true) {
    if (!change) return;

    if (change.kind === 'deleted' || change.kind === 'message.deleted') {
      const delId = change.id || (change.message && change.message.id);
      if (delId) {
        this.state.messages = this.state.messages.filter(m => String(m.id) !== String(delId));
        if (shouldRender) this.renderMessages();
      }
      this.fetchConversations(false).catch(() => {});
      return;
    }

    const msg = change.message || (change.thread_key ? change : null);
    if (!msg) return;

    this.processHostMessage(msg, isLive);

    // Reconcile against existing state.messages by server ID, client_id, or msg_id
    const existingIdx = this.state.messages.findIndex(m => {
      if (m.id && msg.id && String(m.id) === String(msg.id)) return true;
      const mClient = m.client_id || m.msg_id;
      const sClient = msg.msg_id || msg.client_id;
      return mClient && sClient && String(mClient) === String(sClient);
    });

    if (existingIdx >= 0) {
      const old = this.state.messages[existingIdx];
      const oldStatus = (old.status || '').toLowerCase();
      const newStatus = (msg.status || '').toLowerCase();

      // Preserve origin created_at to avoid temporal jumps when sent_at / RF timestamp arrives
      this.state.messages[existingIdx] = {
        ...old,
        ...msg,
        created_at: old.created_at || msg.created_at,
        client_id: old.client_id || msg.msg_id || msg.client_id
      };
      if (shouldRender) this.renderMessages();

      // Audio & toast feedback when transition to acked is confirmed (live events only)
      if (isLive && oldStatus !== 'acked' && (newStatus === 'acked' || change.kind === 'message.acked')) {
        this.playChirp('ack');
        this.showToast(`✓ Message ACK received from ${msg.to_call || (this.state.activeThread && this.state.activeThread.key) || 'Station'}`, 'success');
      }
    } else {
      // Determine if incoming message belongs to the active thread
      const activeKey = this.state.activeThread ? this.state.activeThread.key.toUpperCase() : null;
      const msgKey = (msg.thread_key || '').toUpperCase();
      const peerKey = (msg.peer_call || '').toUpperCase();
      const toKey = (msg.to_call || '').toUpperCase();
      const fromKey = (msg.from_call || '').toUpperCase();

      const belongsToActive = activeKey && (
        activeKey === msgKey ||
        activeKey === peerKey ||
        activeKey === toKey ||
        activeKey === fromKey
      );

      if (belongsToActive) {
        this.state.messages.push(msg);
        this.sortMessages();
        if (shouldRender) this.renderMessages();

        if (isLive && msg.direction === 'in') {
          this.playChirp('rx');
          this.markMessageRead(msg.id);
          this.showToast(`💬 Message from ${msg.from_call}: ${msg.text}`, 'info');
        }
      } else {
        if (isLive && msg.direction === 'in') {
          this.playChirp('rx');
          this.showToast(`💬 APRS from ${msg.from_call}: ${msg.text}`, 'info');
        }
      }
    }

    // Refresh conversation list for updated snippets & unread counts
    this.fetchConversations(false).catch(() => {});
  }

  // --- Real-time SSE Event Stream (/api/messages/events) ---
  connectEventStream() {
    if (!this.state.isAuthenticated) return;

    if (this.eventSource) {
      try { this.eventSource.close(); } catch {}
      this.eventSource = null;
    }

    this.dom.diagSseStatus.textContent = 'Connecting...';

    try {
      this.eventSource = new EventSource('/api/messages/events');

      const handleEvent = (event, evName) => {
        try {
          const data = JSON.parse(event.data);
          this.handleIncomingEvent(data, evName);
        } catch (err) {
          console.warn(`[SSE ${evName}] Parse error:`, err, event.data);
        }
      };

      this.eventSource.onmessage = (e) => handleEvent(e, 'message');

      // Graywolf dispatches named SSE events
      const graywolfEvents = [
        'message.received',
        'message.updated',
        'message.acked',
        'message.deleted',
        'beacon_sent'
      ];
      for (const ev of graywolfEvents) {
        this.eventSource.addEventListener(ev, (e) => handleEvent(e, ev));
      }

      this.eventSource.onopen = () => {
        this.dom.diagSseStatus.textContent = 'CONNECTED (Streaming Live)';
        this.setConnected(true);
      };

      this.eventSource.onerror = () => {
        this.dom.diagSseStatus.textContent = 'Reconnecting...';
      };
    } catch (err) {
      console.warn('SSE connection error:', err);
      this.dom.diagSseStatus.textContent = 'SSE Unavailable';
    }
  }

  handleIncomingEvent(data, eventType) {
    if (data.type === 'beacon_sent' || eventType === 'beacon_sent') {
      this.state.host.lastBeaconAt = Date.now();
      if (this.state.host.status === 'pending') {
        this.state.host.beaconSentAt = Date.now();
      }
      this.renderHostHud();
      this.showToast(`📡 External RF Beacon transmitted (${data.callsign || 'Station'})`, 'info');
      this.fetchStatus().catch(() => {});
      return;
    }

    this.applyMessageChange({
      id: data.id || (data.message && data.message.id),
      kind: data.kind || eventType,
      message: data.message || data
    }, true);
  }

  // --- Graywolf Fast Changelog Polling (mirrors Graywolf's internal sync) ---
  async syncMessagesChangelog() {
    if (!this.state.isAuthenticated) return;

    const isFirstSync = this.state.lastCursor === null;

    try {
      const cursorParam = this.state.lastCursor ? `?cursor=${encodeURIComponent(this.state.lastCursor)}` : '';
      const res = await fetch(`/api/messages${cursorParam}`);
      if (res.status === 401) throw 401;
      if (res.ok) {
        const data = await res.json();
        if (data.cursor) {
          this.state.lastCursor = data.cursor;
        }

        if (Array.isArray(data.changes) && data.changes.length > 0) {
          // Historical messages received during initial cursor establishment do not trigger alerts
          const isLive = !isFirstSync;
          const count = data.changes.length;
          data.changes.forEach((change, idx) => {
            const isLast = idx === count - 1;
            this.applyMessageChange(change, isLive, isLast);
          });
        }
      }
    } catch (err) {
      if (err === 401) {
        this.setAuthRequired(true);
      }
    }
  }

  // --- Conversations Management ---
  async fetchConversations(showLoading = true) {
    try {
      const res = await fetch('/api/messages/conversations?limit=200');
      if (res.status === 401) throw 401;
      if (res.ok) {
        this.state.conversations = await res.json();
        this.renderConversationList();
        this.updateUnreadCounts();
      }
    } catch (err) {
      if (err === 401) throw 401;
      console.warn('Failed to fetch conversations:', err);
      if (showLoading) {
        this.dom.conversationList.innerHTML = '<div class="empty-state">Failed to load conversations.</div>';
      }
    }
  }

  updateUnreadCounts() {
    const total = this.state.conversations.length;
    const unread = this.state.conversations.reduce((sum, c) => sum + (c.unread_count || 0), 0);

    this.dom.countAll.textContent = total;
    this.dom.countUnread.textContent = unread;
  }

  renderConversationList() {
    const query = this.state.searchQuery;
    const filter = this.state.activeFilter;

    let filtered = this.state.conversations.filter(c => {
      if (filter === 'dm' && c.thread_kind !== 'dm') return false;
      if (filter === 'tactical' && c.thread_kind !== 'tactical') return false;
      if (filter === 'unread' && (!c.unread_count || c.unread_count === 0)) return false;

      if (query) {
        const key = (c.thread_key || '').toLowerCase();
        const alias = (c.alias || '').toLowerCase();
        const snippet = (c.last_snippet || '').toLowerCase();
        return key.includes(query) || alias.includes(query) || snippet.includes(query);
      }
      return true;
    });

    if (filtered.length === 0) {
      this.dom.conversationList.innerHTML = `
        <div class="empty-state">
          ${query ? 'No matching stations.' : (this.state.isAuthenticated ? 'No conversations yet.' : 'Please log in to view conversations.')}
        </div>
      `;
      return;
    }

    this.dom.conversationList.innerHTML = '';
    filtered.forEach(c => {
      const item = document.createElement('div');
      const isActive = this.state.activeThread && this.state.activeThread.key.toUpperCase() === c.thread_key.toUpperCase();
      item.className = `conversation-item ${isActive ? 'active' : ''}`;
      
      const timeStr = c.last_at ? this.formatTime(c.last_at) : '';

      item.innerHTML = `
        <div class="conv-main">
          <div class="conv-top-row">
            <span class="conv-key">${this.escapeHtml(c.thread_key)}</span>
            <span class="conv-kind-badge ${c.thread_kind}">${c.thread_kind}</span>
            ${c.alias ? `<span class="conv-alias">${this.escapeHtml(c.alias)}</span>` : ''}
          </div>
          <div class="conv-snippet">${this.escapeHtml(c.last_snippet || 'No messages')}</div>
        </div>
        <div class="conv-meta">
          <span class="conv-time">${timeStr}</span>
          ${c.unread_count > 0 ? `<span class="conv-badge">${c.unread_count}</span>` : ''}
        </div>
      `;

      item.addEventListener('click', () => {
        this.selectConversation(c);
      });

      this.dom.conversationList.appendChild(item);
    });
  }

  selectConversation(conv) {
    this.state.activeThread = {
      key: conv.thread_key,
      kind: conv.thread_kind || 'dm',
      alias: conv.alias || '',
      participantCount: conv.participant_count || 1
    };

    this.dom.activeThreadKey.textContent = conv.thread_key;
    this.dom.activeThreadKind.textContent = conv.thread_kind.toUpperCase();
    this.dom.activeThreadAlias.textContent = conv.alias || 'Station Peer';
    this.dom.activeThreadParticipants.textContent = conv.thread_kind === 'tactical' 
      ? `${conv.participant_count || 1} stations` 
      : 'Direct Link';

    this.dom.chatEmptyState.classList.add('hidden');
    this.dom.threadPanel.classList.remove('hidden');

    if (window.innerWidth <= 768) {
      this.dom.drawer.classList.add('closed');
    }

    this.state.messages = [];
    this.renderMessages(true);
    this.renderConversationList();
    this.fetchMessages(conv.thread_kind, conv.thread_key);
    this.dom.inputMessage.focus();
  }

  // --- Messages Feed & Actions ---
  getMessageTimestamp(msg) {
    if (!msg) return 0;
    // Canonical origin time: prioritize when message was created/received over subsequent RF transmit timestamps
    const rawTs = msg.created_at || msg.received_at || msg.sent_at;
    if (rawTs) {
      const parsed = Date.parse(rawTs);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    // Optimistic fallback: if id is numeric Date.now() timestamp
    if (typeof msg.id === 'number' && msg.id > 1000000000000) {
      return msg.id;
    }
    return 0;
  }

  compareMessages(a, b) {
    const ta = this.getMessageTimestamp(a);
    const tb = this.getMessageTimestamp(b);
    if (ta !== tb) return ta - tb;

    // Tie-breaker 1: Compare IDs if available
    const idA = a.id !== undefined && a.id !== null ? a.id : '';
    const idB = b.id !== undefined && b.id !== null ? b.id : '';
    if (idA !== '' && idB !== '' && idA !== idB) {
      const numA = Number(idA);
      const numB = Number(idB);
      if (!isNaN(numA) && !isNaN(numB)) {
        return numA - numB;
      }
      return String(idA).localeCompare(String(idB));
    }

    // Tie-breaker 2: Inbound message before outbound reply if timestamps match
    if (a.direction === 'in' && b.direction === 'out') return -1;
    if (a.direction === 'out' && b.direction === 'in') return 1;

    return 0;
  }

  sortMessages() {
    this.state.messages.sort((a, b) => this.compareMessages(a, b));
  }

  getMessageKey(msg) {
    if (!msg) return '';
    return String(msg.id || msg.client_id || msg.msg_id || (msg.sent_at + '_' + (msg.text || '')));
  }

  renderStatusBadge(msg) {
    if (msg.direction !== 'out') return '';
    const status = (msg.status || 'sent').toLowerCase();
    let label = status.toUpperCase();
    if (status === 'acked') label = '✓✓ ACKED';
    else if (status === 'sent') label = '✓ SENT';
    else if (status === 'queued') label = '⏱ QUEUED';
    else if (status === 'pending') label = '⏱ PENDING';
    else if (status === 'failed') label = '⚠ FAILED';

    return `<span class="badge-status ${status}">${label}</span>`;
  }

  createMessageBubble(msg, key) {
    const bubble = document.createElement('div');
    const isOut = msg.direction === 'out';
    bubble.className = `message-bubble ${isOut ? 'out' : 'in'}`;
    bubble.dataset.msgKey = key;
    bubble.dataset.status = (msg.status || '').toLowerCase();

    const sender = isOut ? (msg.our_call || this.state.stationCallsign) : (msg.from_call || (this.state.activeThread && this.state.activeThread.key));
    const timeStr = this.formatTime(msg.sent_at || msg.received_at || msg.created_at);
    const statusBadge = this.renderStatusBadge(msg);
    const extendedBadge = (msg.extended || (msg.text && msg.text.length > 67))
      ? '<span class="badge-extended" title="Message exceeds standard APRS 67 char limit">>67 EXT</span>'
      : '';

    bubble.innerHTML = `
      <span class="bubble-sender">${this.escapeHtml(sender)}</span>
      <span class="bubble-text">${this.formatMessageText(msg.text || '')}</span>
      <div class="bubble-footer">
        ${extendedBadge}
        <span class="bubble-time">${timeStr}</span>
        ${statusBadge}
      </div>
    `;

    return bubble;
  }

  async fetchMessages(kind, key) {
    try {
      const res = await fetch(`/api/messages?thread_kind=${encodeURIComponent(kind)}&thread_key=${encodeURIComponent(key)}&limit=200`);
      if (res.status === 401) throw 401;
      if (res.ok) {
        const data = await res.json();
        const serverMessages = (data.changes || []).map(c => c.message).filter(Boolean);
        this.state.messages = serverMessages;
        this.renderMessages(true);

        this.state.messages.forEach(m => {
          if (m.unread) this.markMessageRead(m.id);
        });
      }
    } catch (err) {
      if (err === 401) throw 401;
      console.warn('Failed to fetch messages:', err);
    }
  }

  renderMessages(forceScrollBottom = false) {
    const feed = this.dom.messageFeed;
    if (!feed) return;

    this.sortMessages();

    // Check if user is near bottom before DOM mutations
    const threshold = 80;
    const isAtBottom = (feed.scrollHeight - feed.scrollTop - feed.clientHeight) <= threshold;

    if (this.state.messages.length === 0) {
      feed.innerHTML = '<div class="empty-state">No messages in this thread yet. Send a message below.</div>';
      return;
    }

    const empty = feed.querySelector('.empty-state');
    if (empty) empty.remove();

    // Keyed DOM reconciliation: reuse existing elements to eliminate layout jumps & flickering
    const existingElements = new Map();
    for (const child of Array.from(feed.children)) {
      if (child.dataset && child.dataset.msgKey) {
        existingElements.set(child.dataset.msgKey, child);
      }
    }

    const retainedKeys = new Set();

    this.state.messages.forEach((msg, index) => {
      const key = this.getMessageKey(msg);
      retainedKeys.add(key);

      let bubble = existingElements.get(key);

      // Check for optimistic message that transitioned to server id
      if (!bubble && msg.client_id && existingElements.has(String(msg.client_id))) {
        bubble = existingElements.get(String(msg.client_id));
        bubble.dataset.msgKey = key;
        retainedKeys.add(String(msg.client_id));
      }

      if (bubble) {
        // Update in-place if status or content changed
        const currentStatus = (msg.status || '').toLowerCase();
        if (bubble.dataset.status !== currentStatus) {
          bubble.dataset.status = currentStatus;
          const statusSpan = bubble.querySelector('.badge-status');
          if (statusSpan) {
            statusSpan.outerHTML = this.renderStatusBadge(msg);
          } else if (msg.direction === 'out') {
            const footer = bubble.querySelector('.bubble-footer');
            if (footer) footer.insertAdjacentHTML('beforeend', this.renderStatusBadge(msg));
          }
        }
      } else {
        bubble = this.createMessageBubble(msg, key);
      }

      // Ensure bubble is at the correct sorted child position
      const currentChildAtIndex = feed.children[index];
      if (currentChildAtIndex !== bubble) {
        feed.insertBefore(bubble, currentChildAtIndex || null);
      }
    });

    // Remove any stale DOM nodes no longer in state
    for (const [key, el] of existingElements) {
      if (!retainedKeys.has(key)) {
        el.remove();
      }
    }

    // Smart scroll management: only scroll to bottom if explicitly requested or user is already at bottom
    if (forceScrollBottom || isAtBottom) {
      feed.scrollTop = feed.scrollHeight;
    }
  }

  formatMessageText(rawText) {
    if (!rawText) return '';
    const escaped = this.escapeHtml(rawText);

    // Matches standard amateur radio callsigns with optional leading @ and optional -SSID:
    // 1-2 prefix alphanumeric chars, 1 digit (call area), 1-4 suffix letters, and optional -SSID
    const callsignRegex = /(?:@)?\b([A-Za-z0-9]{1,2}\d[A-Za-z]{1,4}(?:-[A-Za-z0-9]{1,4})?)\b/g;

    return escaped.replace(callsignRegex, (match, fullCall) => {
      const baseCall = fullCall.split('-')[0].toUpperCase();
      return `<button type="button" class="callsign-chip" data-callsign="${baseCall}" title="Tap to populate @${baseCall}">${match}</button>`;
    });
  }

  handleCallsignClick(callsign) {
    if (!callsign) return;
    const baseCall = callsign.split('-')[0].toUpperCase();
    const prefix = `@${baseCall} `;

    let current = this.dom.inputMessage.value.trim();

    if (!current) {
      this.dom.inputMessage.value = prefix;
    } else {
      // If the input already begins with an @CALLSIGN prefix, swap it out
      if (/^@[A-Za-z0-9/-]+\s*/.test(current)) {
        current = current.replace(/^@[A-Za-z0-9/-]+\s*/, '');
      }
      this.dom.inputMessage.value = current.length > 0 ? `${prefix}${current} ` : prefix;
    }

    this.updateCharMeter();
    this.dom.inputMessage.focus();
    const len = this.dom.inputMessage.value.length;
    if (typeof this.dom.inputMessage.setSelectionRange === 'function') {
      this.dom.inputMessage.setSelectionRange(len, len);
    }

    this.playChirp('tx');
    this.showToast(`Set recipient to @${baseCall}`, 'info');
  }

  updateCharMeter() {
    const text = this.dom.inputMessage.value;
    const len = text.length;
    this.dom.charCount.textContent = len;

    this.dom.charMeter.classList.remove('warning', 'danger');
    if (len > 67 && len <= 200) {
      this.dom.charMeter.classList.add('warning');
    } else if (len > 200) {
      this.dom.charMeter.classList.add('danger');
    }
  }

  async handleSendMessage() {
    if (!this.state.isAuthenticated) {
      this.openLoginModal();
      return;
    }

    const text = this.dom.inputMessage.value.trim();
    if (!text || !this.state.activeThread) return;

    const to = this.state.activeThread.key.trim().toUpperCase();
    const preferIs = this.dom.chkPreferIs.checked;
    const path = this.dom.selectPath.value;
    const clientId = `tab-${Date.now()}`;

    const payload = {
      to,
      text,
      path: path || '',
      prefer_is: preferIs,
      kind: 'text',
      client_id: clientId
    };

    this.dom.inputMessage.value = '';
    this.updateCharMeter();
    this.playChirp('tx');

    const nowIso = new Date().toISOString();
    const optimisticMsg = {
      id: Date.now(),
      client_id: clientId,
      msg_id: clientId,
      thread_key: to,
      thread_kind: this.state.activeThread.kind,
      from_call: this.state.stationCallsign,
      to_call: to,
      direction: 'out',
      text,
      created_at: nowIso,
      sent_at: nowIso,
      status: 'queued',
      attempts: 1,
      extended: text.length > 67
    };
    this.state.messages.push(optimisticMsg);
    this.processHostMessage(optimisticMsg, true);

    this.renderMessages(true);

    try {
      const res = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const savedMsg = await res.json();
        const idx = this.state.messages.findIndex(m =>
          String(m.id) === String(optimisticMsg.id) ||
          (m.client_id && String(savedMsg.msg_id || savedMsg.client_id) === String(m.client_id))
        );
        if (idx >= 0) {
          this.state.messages[idx] = {
            ...this.state.messages[idx],
            ...savedMsg,
            created_at: this.state.messages[idx].created_at || savedMsg.created_at || nowIso,
            client_id: clientId,
            msg_id: savedMsg.msg_id || clientId
          };
          this.renderMessages(false);
        }
        this.fetchConversations(false).catch(() => {});
        // Trigger immediate changelog sync to catch server progression
        this.syncMessagesChangelog().catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        optimisticMsg.status = 'failed';
        this.renderMessages(false);
        this.showToast(`Send failed: ${err.error || 'Server error'}`, 'error');
      }
    } catch (err) {
      optimisticMsg.status = 'failed';
      this.renderMessages(false);
      this.showToast(`Network error: ${err.message}`, 'error');
    }
  }

  async markMessageRead(id) {
    try {
      await fetch(`/api/messages/${id}/read`, { method: 'POST' });
    } catch {}
  }

  async handleDeleteCurrentThread() {
    if (!this.state.activeThread) return;
    const key = this.state.activeThread.key;
    const kind = this.state.activeThread.kind;

    if (!confirm(`Delete entire conversation history for ${key}?`)) return;

    try {
      const res = await fetch(`/api/messages/threads/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        this.showToast(`Conversation with ${key} deleted`, 'info');
        this.state.activeThread = null;
        this.state.messages = [];
        this.dom.threadPanel.classList.add('hidden');
        this.dom.chatEmptyState.classList.remove('hidden');
        this.fetchConversations();
      }
    } catch (err) {
      this.showToast(`Failed to delete thread: ${err.message}`, 'error');
    }
  }

  // --- New Chat Modal ---
  openNewChatModal() {
    if (!this.state.isAuthenticated) {
      this.openLoginModal();
      return;
    }
    this.dom.newRecipient.value = '';
    this.dom.newMessageText.value = '';
    this.dom.modalNewChat.showModal();
    this.dom.newRecipient.focus();
  }

  handleCreateNewChat(e) {
    e.preventDefault();
    const recipient = this.dom.newRecipient.value.trim().toUpperCase();
    if (!recipient) return;

    const isTactical = recipient.includes('SAR') || recipient.includes('NET') || recipient.includes('ARES');
    const kind = isTactical ? 'tactical' : 'dm';
    const initText = this.dom.newMessageText.value.trim();

    this.dom.modalNewChat.close();

    this.selectConversation({
      thread_key: recipient,
      thread_kind: kind,
      alias: '',
      participant_count: 1
    });

    if (initText) {
      this.dom.inputMessage.value = initText;
      this.handleSendMessage();
    }
  }

  // --- Dedicated Login Modal ---
  openLoginModal() {
    this.dom.loginErrorMsg.classList.add('hidden');
    this.dom.modalLoginPassword.value = '';
    if (this.dom.loginModalTarget) {
      this.dom.loginModalTarget.textContent = this.state.targetUrl;
    }
    this.dom.modalLogin.showModal();
    this.dom.modalLoginUsername.focus();
  }

  async handleModalLogin(e) {
    e.preventDefault();
    const username = this.dom.modalLoginUsername.value.trim();
    const password = this.dom.modalLoginPassword.value;

    this.dom.loginErrorMsg.classList.add('hidden');

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      if (res.ok) {
        this.dom.modalLogin.close();
        this.setAuthRequired(false);
        this.playChirp('ack');
        this.showToast('✓ Logged in to Graywolf Station!', 'success');
        
        // Refresh all station data, connect SSE stream & run fast changelog sync
        await this.refreshAll();
        this.connectEventStream();
        this.syncMessagesChangelog().catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        this.dom.loginErrorMsg.textContent = err.error || 'Invalid username or password';
        this.dom.loginErrorMsg.classList.remove('hidden');
      }
    } catch (err) {
      this.dom.loginErrorMsg.textContent = `Connection error: ${err.message}`;
      this.dom.loginErrorMsg.classList.remove('hidden');
    }
  }

  // --- Settings & Server Switching ---
  openSettingsModal() {
    this.fetchStatus().catch(() => {});
    this.fetchOtaStatus().catch(() => {});
    this.dom.modalSettings.showModal();
  }

  async handleUpdateServerTarget() {
    const target = this.dom.settingGwTarget.value.trim();
    if (!target) return;

    try {
      const res = await fetch('/client/target', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target })
      });

      if (res.ok) {
        const data = await res.json();
        this.state.targetUrl = data.graywolf_url;
        this.showToast(`Switched target to ${this.state.targetUrl}`, 'info');
        this.dom.modalSettings.close();
        await this.checkDaemon();
        await this.refreshAll();
      } else {
        this.showToast('Failed to update target URL', 'error');
      }
    } catch (err) {
      this.showToast(`Error updating target: ${err.message}`, 'error');
    }
  }

  async handleAuthLogin(e) {
    e.preventDefault();
    const username = this.dom.authUsername.value.trim();
    const password = this.dom.authPassword.value;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      if (res.ok) {
        this.showToast('Logged in successfully', 'success');
        this.dom.authPassword.value = '';
        this.setAuthRequired(false);
        await this.refreshAll();
        this.connectEventStream();
        this.syncMessagesChangelog().catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        this.showToast(`Login failed: ${err.error || 'Invalid credentials'}`, 'error');
      }
    } catch (err) {
      this.showToast(`Login request error: ${err.message}`, 'error');
    }
  }

  async handleAuthLogout() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      this.showToast('Logged out', 'info');
      this.setAuthRequired(true);
      if (this.eventSource) this.eventSource.close();
    } catch {}
  }

  // --- Utility Helpers ---
  showToast(message, type = 'info') {
    if (!this.dom.toastContainer || !message) return;

    // Deduplicate if identical toast is already active on screen
    const existingToasts = Array.from(this.dom.toastContainer.querySelectorAll('.toast'));
    if (existingToasts.some(t => t.textContent === message)) {
      return;
    }

    // Limit maximum concurrent toasts to 3 on 7" tablet to avoid clutter
    if (existingToasts.length >= 3) {
      existingToasts[0].remove();
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;

    const dismiss = () => {
      toast.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-10px)';
      setTimeout(() => toast.remove(), 250);
    };

    toast.addEventListener('click', dismiss);
    this.dom.toastContainer.appendChild(toast);

    setTimeout(dismiss, 3500);
  }

  formatTime(isoString) {
    if (!isoString) return '';
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return '';
      const now = new Date();
      const isToday = d.toDateString() === now.toDateString();

      const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      if (isToday) return time;
      return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
    } catch {
      return '';
    }
  }

  escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // --- APRS OTA & Spots Radar Logic ---

  switchDrawerView(view) {
    this.state.activeDrawerView = view;
    this.dom.tabViewChats.classList.remove('active');
    this.dom.tabViewSpots.classList.remove('active');
    if (this.dom.tabViewHost) this.dom.tabViewHost.classList.remove('active');

    this.dom.chatsView.classList.add('hidden');
    this.dom.spotsView.classList.add('hidden');
    if (this.dom.hostView) this.dom.hostView.classList.add('hidden');

    if (view === 'spots') {
      this.dom.tabViewSpots.classList.add('active');
      this.dom.spotsView.classList.remove('hidden');
      this.renderSpots();
    } else if (view === 'host') {
      if (this.dom.tabViewHost) this.dom.tabViewHost.classList.add('active');
      if (this.dom.hostView) this.dom.hostView.classList.remove('hidden');
      this.renderHostHud();
    } else {
      this.dom.tabViewChats.classList.add('active');
      this.dom.chatsView.classList.remove('hidden');
    }
  }

  handleHostIndicatorClick() {
    this.dom.drawer.classList.remove('closed');
    this.switchDrawerView('host');
  }

  handleSpotsIndicatorClick() {
    if (window.innerWidth >= 1200) {
      this.toggleWidescreenRadar();
    } else {
      this.dom.drawer.classList.remove('closed');
      this.switchDrawerView('spots');
    }
  }

  toggleWidescreenRadar(forceState) {
    if (!this.dom.widescreenRadarPanel) return;
    const isHidden = this.dom.widescreenRadarPanel.classList.contains('hidden');
    const shouldOpen = forceState !== undefined ? forceState : isHidden;
    if (shouldOpen) {
      this.dom.widescreenRadarPanel.classList.remove('hidden');
    } else {
      this.dom.widescreenRadarPanel.classList.add('hidden');
    }
    this.state.widescreenRadarOpen = shouldOpen;
    if (shouldOpen) {
      this.renderSpots();
    }
  }

  getActiveBeaconCoords() {
    // Look for selected quick beacon first, or any beacon with valid lat/lon
    const qid = this.state.quickBeaconId;
    const b = this.state.beacons.find(b => b.id === qid && typeof b.latitude === 'number' && typeof b.longitude === 'number' && (b.latitude !== 0 || b.longitude !== 0))
      || this.state.beacons.find(b => typeof b.latitude === 'number' && typeof b.longitude === 'number' && (b.latitude !== 0 || b.longitude !== 0));
    
    if (b) {
      return { lat: b.latitude, lon: b.longitude, name: b.comment || `Beacon ${b.id}` };
    }
    return null;
  }

  calculateDistanceAndBearing(lat1, lon1, lat2, lon2) {
    if (typeof lat1 !== 'number' || typeof lon1 !== 'number' || typeof lat2 !== 'number' || typeof lon2 !== 'number') {
      return null;
    }
    const toRad = d => (d * Math.PI) / 180;
    const toDeg = r => (r * 180) / Math.PI;

    const R_mi = 3958.8; // Earth radius in miles
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const distMi = Math.round(R_mi * c);

    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
              Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    const brng = (toDeg(Math.atan2(y, x)) + 360) % 360;
    const roundedBrng = Math.round(brng);

    const cardinals = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    const cardIdx = Math.round(brng / 22.5) % 16;
    const cardinal = cardinals[cardIdx];

    return { distanceMi: distMi, bearingDeg: roundedBrng, cardinal };
  }

  async fetchOtaStatus() {
    try {
      const res = await fetch('/client/ota-status');
      if (res.ok) {
        const data = await res.json();
        this.state.otaStatus = data;
        if (data.bot_callsign) {
          this.state.botCallsign = data.bot_callsign;
        }

        // Update settings modal display
        if (this.dom.settingOtaBot) {
          this.dom.settingOtaBot.value = this.state.botCallsign;
        }
        if (this.dom.otaStatusDot && this.dom.otaStatusText) {
          if (data.configured) {
            const count = data.ops_count ?? data.spots_count ?? 0;
            if (data.mode === 'live-aprsota' && data.verified === false) {
              this.dom.otaStatusDot.className = 'station-dot offline';
              const reason = data.last_error ? ` · ${data.last_error}` : ' · Verification failed';
              this.dom.otaStatusText.textContent = `APRSOTA Error (${data.token_preview})${reason}`;
            } else {
              this.dom.otaStatusDot.className = 'station-dot online';
              const clientName = data.client_name ? ` · ${data.client_name}` : '';
              const warnSuffix = data.last_error ? ` · ⚠️ ${data.last_error}` : '';
              this.dom.otaStatusText.textContent = `APRSOTA Active (${data.token_preview}${clientName}) · ${count} live ops${warnSuffix}`;
            }
          } else {
            this.dom.otaStatusDot.className = 'station-dot';
            this.dom.otaStatusText.textContent = 'Token Not Set (Using Simulated Mock Ops)';
          }
        }
      }
    } catch (err) {
      console.warn('[OTA STATUS ERROR]', err);
    }
  }

  async saveOtaConfig() {
    const token = this.dom.settingOtaToken ? this.dom.settingOtaToken.value.trim() : '';
    const botCall = this.dom.settingOtaBot ? (this.dom.settingOtaBot.value.trim().toUpperCase() || 'APRSOTA') : 'APRSOTA';

    try {
      const payload = { bot_callsign: botCall };
      if (token) {
        payload.aprsota_token = token;
      }

      const res = await fetch('/client/ota-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        this.showToast('APRS OTA settings saved', 'success');
        if (this.dom.settingOtaToken) this.dom.settingOtaToken.value = '';
        await this.fetchOtaStatus();
        await this.fetchOtaSpots(true);
      } else {
        this.showToast('Failed to save OTA settings', 'error');
      }
    } catch (err) {
      this.showToast(`Error saving settings: ${err.message}`, 'error');
    }
  }

  async fetchOtaSpots(manual = false) {
    try {
      if (manual && this.dom.btnRefreshSpots) {
        this.dom.btnRefreshSpots.classList.add('rotating');
      }

      const url = manual ? '/api/ota/now?refresh=1' : '/api/ota/now';
      const res = await fetch(url, manual ? { cache: 'no-cache' } : {});
      if (res.ok) {
        const data = await res.json();
        // Support both real schema { generated_at, on_air: [...] } and flat array
        const ops = data.on_air || (Array.isArray(data) ? data : []);
        this.state.spots = ops;
        this.state.otaError = null;
        this.updateSpotsCounters();
        this.renderSpots();
        this.syncHostFromSpots();
        if (manual) {
          const cacheHeader = res.headers.get('X-Cache') || '';
          const infoMsg = cacheHeader.includes('304')
            ? `Live APRSOTA ops up to date (${ops.length} active)`
            : `Updated ${ops.length} live APRSOTA ops`;
          this.showToast(infoMsg, 'info');
        }
      } else {
        let errMsg = `HTTP ${res.status}`;
        try {
          const errData = await res.json();
          if (typeof errData?.error === 'string') {
            errMsg = errData.error;
          } else if (errData?.error?.message) {
            errMsg = errData.error.code ? `[${errData.error.code}] ${errData.error.message}` : errData.error.message;
          }
        } catch {
          // ignore JSON parse failure
        }
        this.state.otaError = errMsg;
        console.warn('[FETCH SPOTS HTTP ERROR]', res.status, errMsg);
        this.renderSpots();
        if (manual) {
          this.showToast(`APRS OTA error: ${errMsg}`, 'error');
        }
      }
    } catch (err) {
      this.state.otaError = err.message || 'Network error';
      console.warn('[FETCH SPOTS ERROR]', err);
      this.renderSpots();
      if (manual) {
        this.showToast(`Failed to fetch live ops: ${this.state.otaError}`, 'error');
      }
    } finally {
      if (manual && this.dom.btnRefreshSpots) {
        setTimeout(() => this.dom.btnRefreshSpots.classList.remove('rotating'), 500);
      }
    }
  }

  isMyOp(op) {
    if (!op) return false;
    const myStation = (this.state.stationCallsign || '').toUpperCase();
    const myBaseCall = myStation.split('-')[0];
    if (!myStation && !myBaseCall) return false;

    const opBase = (op.callsign || '').split('-')[0].toUpperCase();
    const opStation = (op.station || op.callsign || '').toUpperCase();
    const opStationBase = opStation.split('-')[0];

    return (myBaseCall && (opBase === myBaseCall || opStationBase === myBaseCall)) ||
           (myStation && (opStation === myStation || (op.callsign && op.callsign.toUpperCase() === myStation)));
  }

  syncHostFromSpots() {
    if (!this.state.spots || !Array.isArray(this.state.spots)) return;

    // Find any active op in the spots feed belonging to this station
    const myOp = this.state.spots.find(op => this.isMyOp(op));

    const now = Date.now();

    if (myOp && (myOp.state === 'on_air' || !myOp.ended_at)) {
      // Check if op has expired
      if (myOp.expires_at && Date.parse(myOp.expires_at) <= now) {
        if (this.state.host.status === 'on_air') {
          this.state.host.status = 'off';
          this.state.host.confirmedOnAirAt = null;
          this.renderHostHud();
        }
        return;
      }

      const rawOpNum = (myOp.number !== undefined && myOp.number !== null)
        ? myOp.number
        : (myOp.op !== undefined && myOp.op !== null ? myOp.op : null);

      // If user had explicitly ended the op, do not revert unless it's a new op number
      if (this.state.host.status === 'ended' && rawOpNum === this.state.host.opNumber) {
        return;
      }

      // Detect if activation switched to a new OP number
      if (rawOpNum && this.state.host.opNumber && this.state.host.opNumber !== rawOpNum) {
        console.log(`[HOST] Switched to new activation: Op #${this.state.host.opNumber} -> Op #${rawOpNum}`);
        this.state.host.chasers = [];
        this.state.host.clearedChasers.clear();
        this.state.host.reconciledFromBot = false;
        this.state.host.opNumber = rawOpNum;
        this.loadClearedChasers();
      }

      this.state.host.status = 'on_air';
      this.state.host.confirmedOnAirAt = now;
      this.state.host.pendingBeaconExpiresAt = null;
      this.state.host.beaconSentAt = null;
      this.state.host.endedAt = null;
      this.state.host.opNumber = rawOpNum;
      if (myOp.grid) this.state.host.grid = myOp.grid;
      if (myOp.description || myOp.name || myOp.comment) {
        this.state.host.description = myOp.description || myOp.name || myOp.comment;
      }
      if (typeof myOp.qsos === 'number') {
        this.state.host.qsos = myOp.qsos;
      }
      if (typeof myOp.points === 'number') {
        this.state.host.points = myOp.points;
      }
      if (myOp.expires_at) {
        this.state.host.expiresAt = Date.parse(myOp.expires_at);
      }
      if (myOp.started_at || myOp.on_air_at) {
        this.state.host.startedAt = Date.parse(myOp.started_at || myOp.on_air_at);
      }
      this.renderHostHud();
    } else {
      // Station is NOT currently in the live APRSOTA spots feed
      // If we are currently pending, do not touch pending status
      if (this.state.host.status === 'pending') {
        return;
      }

      // If we are marked on_air:
      if (this.state.host.status === 'on_air') {
        // 3-minute grace period: if confirmed on air within the last 180s,
        // spots feed might have ingestion or cache lag - DO NOT REVERT TO OFF!
        const confirmedRecently = this.state.host.confirmedOnAirAt && (now - this.state.host.confirmedOnAirAt < 180000);
        const expiresFuture = this.state.host.expiresAt && (this.state.host.expiresAt > now);

        if (confirmedRecently) {
          return;
        }

        // If expiresAt is in the future and confirmed on air within 5 minutes, keep grace
        if (expiresFuture && this.state.host.confirmedOnAirAt && (now - this.state.host.confirmedOnAirAt < 300000)) {
          return;
        }

        this.state.host.status = 'off';
        this.state.host.confirmedOnAirAt = null;
        this.renderHostHud();
      } else if (this.state.host.status === 'ended') {
        // If op ended and station is no longer in spots, transition to 'off' after 2 minutes
        if (!this.state.host.endedAt || (now - this.state.host.endedAt > 120000)) {
          this.state.host.status = 'off';
          this.state.host.endedAt = null;
          this.renderHostHud();
        }
      }
    }
  }

  formatOtaReference(reference) {
    if (!reference) return '';
    if (typeof reference === 'string') return reference.trim();
    if (typeof reference === 'object') {
      const kind = reference.kind ? String(reference.kind).trim().toUpperCase() : '';
      const code = reference.code ? String(reference.code).trim() : '';
      if (kind && code) return `${kind} ${code}`;
      return code || kind;
    }
    return '';
  }

  updateSpotsCounters() {
    const myCoords = this.getActiveBeaconCoords();
    let total = 0;
    let nearbyCount = 0;
    let qsosCount = 0;
    let refCount = 0;

    this.state.spots.forEach(op => {
      // Ignore ended and expired ops
      if (op.state === 'ended' || op.ended_at) return;
      if (op.expires_at && (Date.now() - Date.parse(op.expires_at) > 120000)) return;

      // Do not count own op in chaseable spots counters
      if (this.isMyOp(op)) return;

      total++;
      if (op.qsos && op.qsos > 0) qsosCount++;
      if (this.formatOtaReference(op.reference)) refCount++;

      const lat = op.position?.lat ?? op.latitude;
      const lon = op.position?.lon ?? op.longitude;
      if (myCoords && typeof lat === 'number' && typeof lon === 'number') {
        const dist = this.calculateDistanceAndBearing(myCoords.lat, myCoords.lon, lat, lon);
        if (dist && dist.distanceMi <= 100) {
          nearbyCount++;
        }
      }
    });

    if (this.dom.spotsTopCount) this.dom.spotsTopCount.textContent = total;
    if (this.dom.spotsTabBadge) this.dom.spotsTabBadge.textContent = total;
    if (this.dom.radarPanelBadge) this.dom.radarPanelBadge.textContent = total;
    if (this.dom.countSpotsAll) this.dom.countSpotsAll.textContent = total;
    if (this.dom.countSpotsNearby) this.dom.countSpotsNearby.textContent = nearbyCount;
    if (this.dom.countSpotsQsos) this.dom.countSpotsQsos.textContent = qsosCount;
    if (this.dom.countSpotsRef) this.dom.countSpotsRef.textContent = refCount;
  }

  updateSpotCountdowns() {
    if (!this.state.spots || this.state.spots.length === 0) return;
    const now = Date.now();
    let hasExpiredToPrune = false;

    for (const op of this.state.spots) {
      if (op.expires_at) {
        const msSinceExpiry = now - Date.parse(op.expires_at);
        if (msSinceExpiry > 120000 && !op._pruned) {
          hasExpiredToPrune = true;
          op._pruned = true;
        }
      }
    }

    if (hasExpiredToPrune) {
      this.updateSpotsCounters();
      this.renderSpots();
      return;
    }

    // In-place text update for rendered spot countdowns
    document.querySelectorAll('.spot-card').forEach(card => {
      const call = card.dataset.callsign;
      const spot = this.state.spots.find(s => (s.callsign || '').split('-')[0].toUpperCase() === call);
      if (spot && spot.expires_at) {
        const cdSpan = card.querySelector('.spot-countdown');
        if (cdSpan) {
          const msLeft = Date.parse(spot.expires_at) - now;
          if (msLeft > 0) {
            const minsLeft = Math.round(msLeft / 60000);
            cdSpan.textContent = `⏱ ${minsLeft}m left`;
            cdSpan.style.color = '';
          } else {
            cdSpan.textContent = '⏱ Expired';
            cdSpan.style.color = 'var(--text-dim)';
          }
        }
      }
    });
  }

  renderSpots() {
    const myCoords = this.getActiveBeaconCoords();
    const filter = this.state.spotFilter;
    const query = this.state.spotSearchQuery;

    // Filter ops
    const filtered = this.state.spots.filter(op => {
      // Prune ended and expired ops
      if (op.state === 'ended' || op.ended_at) return false;
      if (op.expires_at && (Date.now() - Date.parse(op.expires_at) > 120000)) return false;

      // Filter out own station activation (managed via dedicated Host HUD)
      if (this.isMyOp(op)) return false;

      const lat = op.position?.lat ?? op.latitude;
      const lon = op.position?.lon ?? op.longitude;

      // Distance calculation from active Graywolf beacon
      let distObj = null;
      if (myCoords && typeof lat === 'number' && typeof lon === 'number') {
        distObj = this.calculateDistanceAndBearing(myCoords.lat, myCoords.lon, lat, lon);
      }
      op._distObj = distObj;

      if (filter === 'nearby') {
        if (!distObj || distObj.distanceMi > 100) return false;
      } else if (filter === 'qsos') {
        if (!op.qsos || op.qsos <= 0) return false;
      } else if (filter === 'ref') {
        if (!this.formatOtaReference(op.reference)) return false;
      }

      // Search query across callsign, station, op number, description, reference, grid, country
      if (query) {
        const countryName = op.country?.name || '';
        const countryCode = op.country?.code || '';
        const waterName = op.water?.name || '';
        const desc = op.description || op.name || op.comment || '';
        const refText = this.formatOtaReference(op.reference);
        const text = `${op.callsign || ''} ${op.station || ''} ${op.number || ''} ${desc} ${refText} ${op.grid || ''} ${countryName} ${countryCode} ${waterName}`.toLowerCase();
        if (!text.includes(query)) return false;
      }

      return true;
    });

    // Sort: if distance available, sort nearest first; otherwise by most recent on-air / activity
    filtered.sort((a, b) => {
      if (a._distObj && b._distObj) {
        return a._distObj.distanceMi - b._distObj.distanceMi;
      }
      if (a._distObj) return -1;
      if (b._distObj) return 1;
      const ta = Date.parse(a.on_air_at || a.started_at || a.last_qso_at || 0) || 0;
      const tb = Date.parse(b.on_air_at || b.started_at || b.last_qso_at || 0) || 0;
      return tb - ta;
    });

    const html = filtered.length === 0
      ? (this.state.otaError && this.state.spots.length === 0
        ? `<div class="empty-state-card" style="padding: 24px 16px; text-align: center; color: var(--text-dim);">
             <div style="font-size: 28px; margin-bottom: 8px;">⚠️</div>
             <p style="font-size: 14px; font-weight: 700; color: var(--danger, #f87171);">APRS OTA Sync Error</p>
             <p style="font-size: 12px; margin-top: 4px; word-break: break-word;">${this.escapeHtml(this.state.otaError)}</p>
           </div>`
        : `<div class="empty-state-card" style="padding: 24px 16px; text-align: center; color: var(--text-dim);">
             <div style="font-size: 28px; margin-bottom: 8px;">🛰️</div>
             <p style="font-size: 14px; font-weight: 700; color: var(--text-muted);">No Active Ops Found</p>
             <p style="font-size: 12px; margin-top: 4px;">${this.state.spots.length === 0 ? 'Waiting for live activations...' : 'Try selecting another filter tab.'}</p>
           </div>`)
      : filtered.map(op => this.createSpotCardHtml(op, op._distObj)).join('');

    if (this.dom.spotsList) {
      this.dom.spotsList.innerHTML = html;
    }
    if (this.dom.radarPanelList) {
      this.dom.radarPanelList.innerHTML = html;
    }
  }

  isOpChased(opKey) {
    if (!opKey || !this.state.chasedOps) return false;
    const baseKey = opKey.split(':')[0].split('-')[0].toUpperCase() + ':' + (opKey.split(':')[1] || 'current');
    return Boolean(this.state.chasedOps[opKey] || this.state.chasedOps[baseKey]);
  }

  markOpChased(opKey, details = {}) {
    if (!opKey) return;
    if (!this.state.chasedOps) this.state.chasedOps = {};
    const baseKey = opKey.split(':')[0].split('-')[0].toUpperCase() + ':' + (opKey.split(':')[1] || 'current');
    this.state.chasedOps[opKey] = {
      chasedAt: new Date().toISOString(),
      ...details
    };
    if (baseKey !== opKey) {
      this.state.chasedOps[baseKey] = this.state.chasedOps[opKey];
    }
    try {
      localStorage.setItem('gw_chased_ops', JSON.stringify(this.state.chasedOps));
    } catch (err) {
      console.warn('[STORAGE] Failed to persist chased ops:', err);
    }
    this.renderSpots();
  }

  unmarkOpChased(opKey) {
    if (!opKey || !this.state.chasedOps) return;
    const baseKey = opKey.split(':')[0].split('-')[0].toUpperCase() + ':' + (opKey.split(':')[1] || 'current');
    delete this.state.chasedOps[opKey];
    delete this.state.chasedOps[baseKey];
    try {
      localStorage.setItem('gw_chased_ops', JSON.stringify(this.state.chasedOps));
    } catch (err) {
      console.warn('[STORAGE] Failed to persist chased ops:', err);
    }
    this.renderSpots();
  }

  createSpotCardHtml(op, distObj) {
    const rawCall = (op.callsign || 'N0CALL').toUpperCase();
    const baseCall = this.escapeHtml(rawCall.split('-')[0]);
    const station = this.escapeHtml((op.station || op.callsign || baseCall).toUpperCase());
    const rawOpNum = (op.number !== undefined && op.number !== null) ? op.number : (op.op !== undefined && op.op !== null ? op.op : null);
    const opNumber = rawOpNum !== null ? `Op #${rawOpNum}` : '';
    const opKey = rawOpNum !== null ? `${baseCall}:${rawOpNum}` : (op.on_air_at || op.started_at ? `${baseCall}:${op.on_air_at || op.started_at}` : `${baseCall}:current`);
    const isWorked = this.isOpChased(opKey);
    const ref = this.escapeHtml(this.formatOtaReference(op.reference));
    const description = this.escapeHtml(op.description || op.name || op.comment || (op.country?.name ? `${op.country.name}${op.water ? ` · ${op.water.name}` : ''}` : 'APRSOTA Activation'));
    const grid = this.escapeHtml(op.grid || '');
    const qsos = op.qsos ?? 0;
    const points = op.points ?? 0;

    // Time remaining countdown or start time
    let timerBadgeHtml = '';
    if (op.expires_at) {
      const msLeft = new Date(op.expires_at).getTime() - Date.now();
      if (msLeft > 0) {
        const minsLeft = Math.round(msLeft / 60000);
        timerBadgeHtml = `<span class="spot-countdown" title="Expires at ${op.expires_at}">⏱ ${minsLeft}m left</span>`;
      } else {
        timerBadgeHtml = `<span class="spot-countdown" style="color: var(--text-dim);">⏱ Expired</span>`;
      }
    } else if (op.last_qso_at || op.started_at || op.on_air_at) {
      const ts = op.last_qso_at || op.started_at || op.on_air_at;
      const mins = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
      timerBadgeHtml = `<span class="spot-time">${mins < 1 ? 'just now' : `${mins}m ago`}</span>`;
    }

    // Radar distance & bearing
    let radarBadgeHtml = '';
    if (distObj) {
      radarBadgeHtml = `
        <span class="spot-radar-tag" title="Distance & Compass Bearing from active beacon">
          <span>📡</span> ${distObj.distanceMi} mi · ${distObj.cardinal} (${distObj.bearingDeg}°)
        </span>
      `;
    } else if (grid) {
      radarBadgeHtml = `<span class="spot-radar-tag">📍 Grid ${grid}</span>`;
    }

    // Place / Region Tag
    const placeParts = [];
    if (op.country?.name) placeParts.push(op.country.name);
    if (op.water?.name) placeParts.push(op.water.name);
    const placeHtml = placeParts.length > 0
      ? `<span class="spot-country-tag">🌍 ${this.escapeHtml(placeParts.join(' · '))}</span>`
      : '';

    return `
      <div class="spot-card ${isWorked ? 'worked' : ''}" data-callsign="${baseCall}">
        <div class="spot-card-header">
          <div class="spot-call-group">
            <span class="spot-callsign">${baseCall}</span>
            ${station !== baseCall ? `<span class="spot-station-tag">(${station})</span>` : ''}
            ${opNumber ? `<span class="spot-op-num">${opNumber}</span>` : ''}
            ${isWorked ? `<span class="spot-badge worked" title="Op worked/chased in this activation">✓ WORKED</span>` : ''}
            ${ref ? `<span class="spot-badge ref">${ref}</span>` : ''}
          </div>
          ${timerBadgeHtml}
        </div>
        <div class="spot-desc" title="${description}">${description}</div>
        <div class="spot-meta-row">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            ${radarBadgeHtml}
            ${placeHtml}
          </div>
          <span class="spot-stats">${qsos} QSOs · ${points} pts</span>
        </div>
        <div class="spot-actions-row">
          <button type="button" class="btn-chase ${isWorked ? 'worked' : ''}" data-callsign="${baseCall}" data-station="${station}" data-op-number="${rawOpNum ?? ''}" data-op-key="${opKey}">
            <span>${isWorked ? '✓' : '⚡'}</span> <span>${isWorked ? `WORKED (${opNumber || 'Op Worked'})` : `1-TAP CHASE @${baseCall}`}</span>
          </button>
        </div>
      </div>
    `;
  }

  handleChase(rawCallsign, spot, directOpKey) {
    const baseCall = (rawCallsign || '').split('-')[0].toUpperCase();
    const botCall = (this.state.botCallsign || 'APRSOTA').toUpperCase();

    this.state.chaseRequestedAt = Date.now();
    this.state.activeChaseTarget = baseCall;
    this.state.host.hostRequestedAt = 0;
    if (this.state.host.status === 'pending' && !this.state.host.confirmedOnAirAt) {
      this.state.host.status = 'off';
      this.state.host.pendingBeaconExpiresAt = null;
      this.renderHostHud();
    }

    // Mark OP as chased/worked immediately on tap (turns button green)
    const rawOpNum = spot ? (spot.number ?? spot.op ?? null) : null;
    const opKey = directOpKey || (rawOpNum !== null ? `${baseCall}:${rawOpNum}` : `${baseCall}:current`);
    this.state.activeChaseOpNumber = rawOpNum;
    this.markOpChased(opKey, { baseCall, opNumber: rawOpNum });

    // 1. Locate or create thread with the OTA bot
    let botConv = this.state.conversations.find(c =>
      c.thread_key.toUpperCase() === botCall ||
      c.thread_key.toUpperCase() === 'APRSOTA' ||
      c.thread_key.toUpperCase() === 'OTA'
    );

    if (!botConv) {
      botConv = {
        thread_key: botCall,
        thread_kind: 'dm',
        alias: 'APRS OTA Bot',
        participant_count: 1
      };
      this.state.conversations.unshift(botConv);
    }

    // 2. Select the conversation thread
    this.selectConversation(botConv);

    // 3. Prepopulate message input with @BASECALL
    const prefix = `@${baseCall} `;
    let currentVal = this.dom.inputMessage.value.trim();
    if (!currentVal) {
      this.dom.inputMessage.value = prefix;
    } else {
      // If already starts with @SOME_CALL, cleanly swap it
      if (/^@[A-Za-z0-9/-]+\s*/.test(currentVal)) {
        currentVal = currentVal.replace(/^@[A-Za-z0-9/-]+\s*/, '');
      }
      this.dom.inputMessage.value = currentVal.length > 0 ? `${prefix}${currentVal} ` : prefix;
    }

    this.updateCharMeter();

    // 4. Close drawer on small screens / tablets so message feed & composer are visible
    if (window.innerWidth <= 768) {
      this.dom.drawer.classList.add('closed');
    }

    // 5. Focus input and place cursor at end
    this.dom.inputMessage.focus();
    const len = this.dom.inputMessage.value.length;
    if (typeof this.dom.inputMessage.setSelectionRange === 'function') {
      this.dom.inputMessage.setSelectionRange(len, len);
    }

    this.showToast(`Chasing ${baseCall} via ${botCall}`, 'info');
  }

  // --- APRS OTA Host / Activation Assistant Logic ---

  processHostMessage(msg, isLive = true) {
    if (!msg || !msg.text) return;
    const text = msg.text.trim();
    const fromCall = (msg.from_call || '').toUpperCase();
    const toCall = (msg.to_call || '').toUpperCase();
    const botCall = (this.state.botCallsign || 'APRSOTA').toUpperCase();
    const isFromBot = fromCall === 'APRSOTA' || fromCall === 'OTA' || fromCall === botCall;
    const isToBot = toCall === 'APRSOTA' || toCall === 'OTA' || toCall === botCall;

    // Auto-mark OP as chased across all connected devices when outgoing @CALLSIGN or direct DM is broadcast live
    if (isLive && msg.direction === 'out') {
      const atMatch = text.match(/(?:^|\s)@([A-Za-z0-9/-]+)/i);
      const chasedTarget = atMatch
        ? atMatch[1].split('-')[0].toUpperCase()
        : (!isToBot && toCall ? toCall.split('-')[0].toUpperCase() : null);

      if (chasedTarget) {
        const msgTime = Date.parse(msg.sent_at || msg.created_at || 0) || Date.now();

        // Host Activation Guard:
        // When running an OP (on_air), do NOT mark this station's OP as chased if:
        // 1. This station is in our chaser pileup queue (they contacted us; we are replying to them)
        // 2. We did not explicitly initiate a chase for this specific target
        const isHostOnAir = this.state.host && this.state.host.status === 'on_air';
        const isMyChaser = isHostOnAir && Boolean(
          this.state.host.chasers?.some(c => c.callsign === chasedTarget || c.baseCall === chasedTarget)
        );
        const isExplicitChase = Boolean(
          this.state.activeChaseTarget === chasedTarget &&
          this.state.chaseRequestedAt &&
          (Date.now() - this.state.chaseRequestedAt < 300000)
        );
        const hasReportOrQsl = /\b(?:599|5NN|[45][0-9]{1,2}|QSL|73)\b/i.test(text);

        if (isHostOnAir && (isMyChaser || !isExplicitChase)) {
          // Host is replying to or working a chaser on their own OP - do NOT mark the chaser's OP as worked!
        } else if (!isHostOnAir && !isToBot && !isExplicitChase && !hasReportOrQsl) {
          // Off-air casual chat: do not mark as chased unless sent to bot, explicit chase, or has report/QSL
        } else {
          const matchingSpot = this.state.spots?.find(s => {
            const sBase = (s.callsign || '').split('-')[0].toUpperCase();
            if (sBase !== chasedTarget) return false;

            // Message must be transmitted after or during this activation
            const spotStart = Date.parse(s.on_air_at || s.started_at || 0);
            if (spotStart && msgTime < spotStart - 60000) return false;

            // Spot must not have ended long before message was sent
            const spotEnd = Date.parse(s.ended_at || s.expires_at || 0);
            if (spotEnd && msgTime > spotEnd + 300000) return false;

            return true;
          });

          if (matchingSpot) {
            const rawOpNum = matchingSpot.number ?? matchingSpot.op ?? null;
            const opKey = rawOpNum !== null ? `${chasedTarget}:${rawOpNum}` : `${chasedTarget}:current`;
            this.markOpChased(opKey, { baseCall: chasedTarget, opNumber: rawOpNum });
          }
        }
      }
    }

    // 1. Operator outgoing messages (to bot or direct to chaser)
    if (msg.direction === 'out') {
      if (isToBot && /^(HOST|QRV)\b/i.test(text)) {
        if (isLive) {
          this.state.host.status = 'pending';
          this.state.host.opNumber = null;
          this.state.host.grid = null;
          this.state.host.qsos = 0;
          this.state.host.points = 0;
          this.state.host.chasers = [];
          this.state.host.clearedChasers.clear();
          this.state.host.reconciledFromBot = false;
          this.saveClearedChasers();
          this.state.host.startedAt = null;
          this.state.host.expiresAt = null;
          this.state.host.confirmedOnAirAt = null;
          this.state.host.beaconSentAt = null;
          this.state.host.endedAt = null;
          this.state.host.hostRequestedAt = Date.now();
          this.state.chaseRequestedAt = 0;
          this.state.activeChaseTarget = null;
          this.state.host.description = text.replace(/^(HOST|QRV)\s*/i, '');
          this.state.host.pendingBeaconExpiresAt = Date.now() + 5 * 60 * 1000;
          this.renderHostHud();
        }
        return;
      }

      if (isToBot && /^(DONE|QRT)\b/i.test(text)) {
        if (isLive) {
          this.state.host.status = 'ended';
          this.state.host.endedAt = Date.now();
          this.state.host.hostRequestedAt = 0;
          this.state.activeChaseTarget = null;
          this.state.host.chasers = [];
          this.state.host.clearedChasers.clear();
          this.state.host.reconciledFromBot = false;
          this.saveClearedChasers();
          this.renderHostHud();
        }
        return;
      }

      // Check if this outgoing message is addressing a chaser or confirming QSL!
      // Patterns: "@CALLSIGN QSL ...", "@CALLSIGN 599", "TU @CALLSIGN 599", "QSL @CALLSIGN", "QSL CALLSIGN", or direct DM to CALLSIGN
      const atMatch = text.match(/(?:^|\s)@([A-Za-z0-9/-]+)/i) || text.match(/(?:^|\s)QSL\s+@?([A-Za-z0-9/-]+)/i);
      const targetCall = atMatch ? (atMatch[1] || atMatch[2]).toUpperCase() : (!isToBot ? toCall : null);
      const baseTarget = targetCall ? targetCall.split('-')[0] : null;

      let qslConfirmed = false;
      if (targetCall) {
        // If this station is in our pileup queue, mark them confirmed
        for (const c of this.state.host.chasers) {
          if (c.callsign === targetCall || c.baseCall === baseTarget) {
            if (c.status !== 'confirmed') {
              c.status = 'confirmed';
              this.state.host.qsos += 1;
              this.state.host.points += 3;
              if (isLive) {
                this.showToast(`✓ QSL confirmed with ${c.callsign}! (+3 pts)`, 'success');
              }
            }
            qslConfirmed = true;
          }
        }

        // If not in pileup queue yet, but host is on_air and message contains report or QSL:
        const hasReportOrQsl = /\b(?:QSL|599|5NN|[45][0-9]{1,2}|73)\b/i.test(text);
        if (!qslConfirmed && this.state.host.status === 'on_air' && hasReportOrQsl) {
          this.state.host.chasers.push({
            callsign: targetCall,
            baseCall: baseTarget,
            grid: '----',
            message: '',
            receivedAt: msg.sent_at || new Date().toISOString(),
            status: 'confirmed'
          });
          this.state.host.qsos += 1;
          this.state.host.points += 3;
          if (isLive) {
            this.showToast(`✓ Logged QSO with ${targetCall}! (+3 pts)`, 'success');
          }
          qslConfirmed = true;
        }

        if (qslConfirmed) {
          this.renderHostHud();
          return;
        }
      }

      // If not a host QSL, check if this is an explicit CHASE command or chasing while OFF/PENDING
      if (isToBot && (/^CHASE\b/i.test(text) || (/^@[A-Za-z0-9/-]+\b/.test(text) && this.state.host.status !== 'on_air'))) {
        const chaseMatch = text.match(/^CHASE\s+([A-Za-z0-9/-]+)/i);
        const chasedCall = chaseMatch ? chaseMatch[1].split('-')[0].toUpperCase() : null;
        this.state.chaseRequestedAt = Date.now();
        if (chasedCall) this.state.activeChaseTarget = chasedCall;
        this.state.host.hostRequestedAt = 0;
        if (this.state.host.status === 'pending' && !this.state.host.confirmedOnAirAt) {
          this.state.host.status = 'off';
          this.state.host.pendingBeaconExpiresAt = null;
          this.renderHostHud();
        }
        if (chasedCall) {
          const matchingSpot = this.state.spots?.find(s => {
            const sBase = (s.callsign || '').split('-')[0].toUpperCase();
            return sBase === chasedCall;
          });
          if (matchingSpot) {
            const rawOpNum = matchingSpot.number ?? matchingSpot.op ?? null;
            const opKey = rawOpNum !== null ? `${chasedCall}:${rawOpNum}` : `${chasedCall}:current`;
            this.markOpChased(opKey, { baseCall: chasedCall, opNumber: rawOpNum });
          }
        }
        return;
      }

      if (isToBot) return;
    }

    // 2. Incoming messages from bot
    if (isFromBot && msg.direction === 'in') {
      // (a) Bot prompt to beacon within 5 mins
      if (/Send a position report within 5 mins/i.test(text)) {
        const isChasePrompt = /to chase\b/i.test(text) ||
          (this.state.chaseRequestedAt && (Date.now() - this.state.chaseRequestedAt < 300000) &&
           (!this.state.host.hostRequestedAt || this.state.chaseRequestedAt > this.state.host.hostRequestedAt));

        const isHostPrompt = /to go on the air\b/i.test(text) ||
          (this.state.host.hostRequestedAt && (Date.now() - this.state.host.hostRequestedAt < 300000) &&
           (!this.state.chaseRequestedAt || this.state.host.hostRequestedAt >= this.state.chaseRequestedAt));

        if (isChasePrompt) {
          if (isLive) {
            this.showToast('📡 Position report requested by bot to complete your chase. Transmit RF beacon to complete.', 'info');
          }
          if (this.state.host.status === 'pending' && !this.state.host.confirmedOnAirAt) {
            this.state.host.status = 'off';
            this.state.host.pendingBeaconExpiresAt = null;
            this.renderHostHud();
          }
        } else if (isHostPrompt) {
          if (isLive) {
            this.state.host.status = 'pending';
            this.state.host.confirmedOnAirAt = null;
            this.state.host.beaconSentAt = null;
            this.state.host.endedAt = null;
            this.state.host.pendingBeaconExpiresAt = Date.now() + 5 * 60 * 1000;
            this.showToast('⏱️ Transmit RF beacon within 5 mins to go on air!', 'warning');
            this.renderHostHud();
          }
        }
      }
      // (b) Bot on-air announcement
      else if (/is on the air from\s+([A-Za-z0-9]{4,6})/i.test(text)) {
        const onAirMatch = text.match(/(?:^|\b)([A-Za-z0-9/-]+)\s+is on the air from\s+([A-Za-z0-9]{4,6})/i);
        const announcedCall = onAirMatch ? onAirMatch[1].toUpperCase() : '';
        const announcedBase = announcedCall.split('-')[0];
        const myStation = (this.state.stationCallsign || '').toUpperCase();
        const myBaseCall = myStation.split('-')[0];

        const isMyStation = (myBaseCall && (announcedBase === myBaseCall || announcedCall === myBaseCall)) ||
                            (myStation && announcedCall === myStation);

        if (!isMyStation) {
          // This on-air announcement is for ANOTHER operator, not us!
          if (isLive) {
            const grid = onAirMatch ? onAirMatch[2].toUpperCase() : '';
            this.showToast(`🛰️ Live Spot: ${announcedCall} on the air from ${grid}`, 'info');
            this.fetchOtaSpots().catch(() => {});
          }
          return;
        }

        if (isLive) {
          this.state.host.status = 'on_air';
          this.state.host.confirmedOnAirAt = Date.now();
          this.state.host.pendingBeaconExpiresAt = null;
          this.state.host.beaconSentAt = null;
          this.state.host.endedAt = null;
          if (onAirMatch) this.state.host.grid = onAirMatch[2].toUpperCase();

          const opNumMatch = text.match(/(?:(?:ops?|activations?)\/|Op\s*#?\s*)(\d+)/i) ||
                             text.match(/aprsota\.org\/[^\s/]+\/[^\s/]+\/(\d+)/i);
          if (opNumMatch) {
            this.state.host.opNumber = parseInt(opNumMatch[1], 10);
          }

          if (!this.state.host.startedAt) this.state.host.startedAt = Date.now();
          if (!this.state.host.expiresAt || this.state.host.expiresAt <= Date.now()) {
            this.state.host.expiresAt = Date.now() + 60 * 60 * 1000;
          }

          // Immediately trigger fresh sync from spots feed & operator status endpoint
          this.fetchOtaSpots(true).catch(() => {});
          this.fetchHostOpStatus().catch(() => {});

          const opLabel = this.state.host.opNumber ? `Op #${this.state.host.opNumber}` : 'Active Op';
          this.showToast(`🚀 On the air as ${opLabel} from ${this.state.host.grid || 'field'}!`, 'success');
          this.renderHostHud();
        }
      }
      // (c) Bot relay from a chaser: "DE <CALLSIGN-SSID> <GRID> <optional message>" or "DE <CALLSIGN-SSID> QSL ..."
      else if (/^DE\s+([A-Za-z0-9/-]+):?(?:\s+([A-Za-z0-9]{4,6}))?(?:\s+(.*))?$/i.test(text)) {
        if (this.state.host.status !== 'on_air') return;
        const match = text.match(/^DE\s+([A-Za-z0-9/-]+):?(?:\s+([A-Za-z0-9]{4,6}))?(?:\s+(.*))?$/i);
        const chaserCall = match[1].toUpperCase();
        const grid = (match[2] || '').toUpperCase();
        const extra = (match[3] || '').trim();
        const baseCall = chaserCall.split('-')[0];
        const msgTime = Date.parse(msg.sent_at || msg.created_at || 0) || Date.now();

        // Check if message belongs to a previous activation
        if (this.state.host.startedAt && msgTime < this.state.host.startedAt - 60000) {
          return;
        }

        // If this chaser was cleared by user at or after this message timestamp, do not add
        if (!isLive && this.isChaserCleared(chaserCall, msgTime)) {
          return;
        }

        // Check if this is a QSL confirmation relay: "DE <CHASER> QSL ..." or "DE <CHASER> <GRID> QSL ..."
        if (/\bQSL\b/i.test(grid) || /\bQSL\b/i.test(extra)) {
          const chaser = this.state.host.chasers.find(c => c.callsign === chaserCall || c.baseCall === baseCall);
          if (chaser) {
            if (chaser.status !== 'confirmed') {
              chaser.status = 'confirmed';
              this.state.host.qsos += 1;
              this.state.host.points += 3;
              if (isLive) this.showToast(`✓ Chaser ${chaserCall} confirmed QSL! (+3 pts)`, 'success');
            }
          } else {
            this.state.host.chasers.unshift({
              callsign: chaserCall,
              baseCall,
              grid: grid || '----',
              message: extra,
              receivedAt: msg.sent_at || msg.created_at || new Date().toISOString(),
              status: 'confirmed'
            });
            this.state.host.qsos += 1;
            this.state.host.points += 3;
            if (isLive) this.showToast(`✓ Chaser ${chaserCall} confirmed QSL! (+3 pts)`, 'success');
          }
          this.renderHostHud();
          return;
        }

        // New chaser check-in
        let existing = this.state.host.chasers.find(c => c.callsign === chaserCall || c.baseCall === baseCall);
        if (existing) {
          if (grid) existing.grid = grid;
          if (extra) existing.message = extra;
          existing.receivedAt = msg.sent_at || msg.created_at || new Date().toISOString();
        } else {
          this.state.host.chasers.unshift({
            callsign: chaserCall,
            baseCall: baseCall,
            grid: grid || '----',
            message: extra,
            receivedAt: msg.sent_at || msg.created_at || new Date().toISOString(),
            status: 'waiting'
          });
          if (isLive) {
            this.playChirp('rx');
            this.showToast(`🎙️ Chaser check-in: ${chaserCall}${grid ? ` (${grid})` : ''}`, 'info');
          }
        }
        this.renderHostHud();
      }
      // (d) Bot time / stay notice: "Off the air in <X> minutes, max <Y> minutes"
      else if (/Off the air in\s+(\d+)\s+minutes/i.test(text)) {
        const match = text.match(/Off the air in\s+(\d+)\s+minutes/i);
        const mins = parseInt(match[1], 10);
        this.state.host.expiresAt = Date.now() + mins * 60 * 1000;
        this.renderHostHud();
      }
      // (e) Bot op complete notice: "Op complete: <X> QSOs, <Y> pts. aprsota.org/..."
      else if (/Op complete:\s*(\d+)\s*QSOs,\s*(\d+)\s*pts/i.test(text)) {
        const match = text.match(/Op complete:\s*(\d+)\s*QSOs,\s*(\d+)\s*pts/i);
        this.state.host.status = 'ended';
        this.state.host.endedAt = Date.now();
        this.state.host.qsos = parseInt(match[1], 10);
        this.state.host.points = parseInt(match[2], 10);
        this.state.host.chasers = [];
        this.state.host.clearedChasers.clear();
        this.state.host.reconciledFromBot = false;
        this.saveClearedChasers();
        if (isLive) this.showToast(`🏁 Activation complete: ${this.state.host.qsos} QSOs, ${this.state.host.points} pts`, 'info');
        this.renderHostHud();
      }
    }
  }

  updateHostWatchdogAndTimer() {
    const now = Date.now();

    // 1. iGate Beacon elapsed timer
    if (this.dom.hostWatchdogStatus || this.dom.stripBeaconTime) {
      if (!this.state.host.lastBeaconAt) {
        if (this.dom.hostWatchdogStatus) this.dom.hostWatchdogStatus.textContent = 'Last beacon: Never';
        if (this.dom.stripBeaconTime) this.dom.stripBeaconTime.textContent = '📡 Beacon: --';
      } else {
        const elapsedSec = Math.floor((now - this.state.host.lastBeaconAt) / 1000);
        const elapsedStr = elapsedSec < 60 ? `${elapsedSec}s ago` : `${Math.floor(elapsedSec / 60)}m ago`;
        if (this.dom.hostWatchdogStatus) this.dom.hostWatchdogStatus.textContent = `Last beacon: ${elapsedStr}`;
        if (this.dom.stripBeaconTime) this.dom.stripBeaconTime.textContent = `📡 Beacon: ${elapsedStr}`;
      }
    }

    // 2. Op Countdown / Window timer & Expiration check
    let timeStr = '--';
    let stripTimeStr = '⏱ --m';

    if (this.state.host.status === 'on_air') {
      if (this.state.host.expiresAt) {
        if (now >= this.state.host.expiresAt) {
          // Activation time window expired
          this.state.host.status = 'off';
          this.state.host.confirmedOnAirAt = null;
          this.renderHostHud();
          this.showToast('⏱️ Activation time window expired.', 'warning');
          return;
        }
        const remainingSec = Math.max(0, Math.floor((this.state.host.expiresAt - now) / 1000));
        const mins = Math.floor(remainingSec / 60);
        timeStr = `${mins}m`;
        stripTimeStr = `⏱ ${mins}m`;
      }
    } else if (this.state.host.status === 'pending') {
      if (this.state.host.pendingBeaconExpiresAt) {
        if (now >= this.state.host.pendingBeaconExpiresAt) {
          // 5-minute beacon window expired! Auto-reset to off so Start Op is re-enabled
          this.state.host.status = 'off';
          this.state.host.pendingBeaconExpiresAt = null;
          this.state.host.beaconSentAt = null;
          this.renderHostHud();
          this.showToast('⚠️ Position beacon window expired (5 min). Op cancelled.', 'warning');
          return;
        }
        const remainingSec = Math.max(0, Math.floor((this.state.host.pendingBeaconExpiresAt - now) / 1000));
        const mins = Math.floor(remainingSec / 60);
        const secs = remainingSec % 60;
        timeStr = `${mins}:${secs < 10 ? '0' : ''}${secs}`;
        stripTimeStr = `⏱ ${mins}:${secs < 10 ? '0' : ''}${secs}`;
      }
    } else if (this.state.host.status === 'ended') {
      if (this.state.host.endedAt && (now - this.state.host.endedAt > 120000)) {
        this.state.host.status = 'off';
        this.state.host.endedAt = null;
        this.renderHostHud();
        return;
      }
    }

    if (this.dom.hostHudTimeLeft) this.dom.hostHudTimeLeft.textContent = timeStr;
    if (this.dom.stripTimeLeft) this.dom.stripTimeLeft.textContent = stripTimeStr;
  }

  renderHostHud() {
    const host = this.state.host;

    // Status pill
    if (this.dom.hostStatusPill) {
      this.dom.hostStatusPill.className = `host-status-pill ${host.status}`;
    }
    if (this.dom.hostStatusText) {
      let label = 'OFF AIR';
      if (host.status === 'on_air') {
        label = 'ON AIR';
      } else if (host.status === 'pending') {
        label = host.beaconSentAt ? 'BEACON SENT' : 'BEACON PENDING';
      } else if (host.status === 'ended') {
        label = 'ENDED';
      }
      this.dom.hostStatusText.textContent = label;
    }

    // Top Bar indicator
    if (this.dom.hostTopBadge) {
      const topBadges = {
        off: 'OFF',
        pending: host.beaconSentAt ? 'WAIT' : 'PEND',
        on_air: 'ON AIR',
        ended: 'END'
      };
      this.dom.hostTopBadge.textContent = topBadges[host.status] || 'OFF';
      this.dom.hostTopBadge.className = `spots-indicator-badge ${host.status === 'on_air' ? 'spots-pulse' : ''}`;
    }

    // Op # & Description
    if (this.dom.hostHudOpNum) {
      this.dom.hostHudOpNum.textContent = host.opNumber ? `Op #${host.opNumber}` : 'Op --';
    }
    if (this.dom.hostHudDesc) {
      if (host.status === 'off') {
        this.dom.hostHudDesc.textContent = "Ready to go on the air. Tap 'Start Op' below to begin an activation.";
      } else if (host.status === 'pending') {
        if (host.beaconSentAt) {
          this.dom.hostHudDesc.textContent = 'Beacon transmitted · Awaiting APRSOTA bot confirmation...';
        } else {
          this.dom.hostHudDesc.textContent = host.description
            ? `${host.description} · Waiting for initial position beacon on RF to go on the air...`
            : 'Waiting for initial position beacon on RF to go on the air...';
        }
      } else {
        this.dom.hostHudDesc.textContent = host.description || 'APRSOTA Activation in progress';
      }
    }

    // Meta grid
    if (this.dom.hostHudQsos) this.dom.hostHudQsos.textContent = host.qsos;
    if (this.dom.hostHudPoints) this.dom.hostHudPoints.textContent = host.points;
    if (this.dom.hostHudGrid) this.dom.hostHudGrid.textContent = host.grid || '--';

    // Button states
    const isOperating = host.status === 'on_air';
    const isPending = host.status === 'pending';
    const isEnded = host.status === 'ended';
    const isOff = host.status === 'off';

    if (this.dom.btnHostStartOp) this.dom.btnHostStartOp.disabled = isOperating || isPending;
    if (this.dom.btnHostStay) this.dom.btnHostStay.disabled = !isOperating;
    if (this.dom.btnHostChasers) this.dom.btnHostChasers.disabled = !isOperating;
    if (this.dom.btnHostBlast) this.dom.btnHostBlast.disabled = !isOperating;
    if (this.dom.btnHostTime) this.dom.btnHostTime.disabled = !isOperating;
    if (this.dom.btnHostEndOp) this.dom.btnHostEndOp.disabled = isOff || isEnded;

    // Badges & Counters
    const waitingChasers = host.chasers.filter(c => c.status === 'waiting');
    if (this.dom.hostTabBadge) {
      this.dom.hostTabBadge.textContent = host.status === 'on_air' ? (waitingChasers.length || 'ON') : host.status.toUpperCase();
    }
    if (this.dom.chaserQueueCount) {
      this.dom.chaserQueueCount.textContent = waitingChasers.length;
    }

    // Update timers
    this.updateHostWatchdogAndTimer();

    // Render Chaser Queue and Strip
    this.renderChaserQueue();
    this.renderChatHudStrip();
  }

  renderChaserQueue() {
    if (!this.dom.chaserQueueList) return;

    if (this.state.host.chasers.length === 0) {
      this.dom.chaserQueueList.innerHTML = `
        <div class="empty-state-card" style="padding: 16px 12px; text-align: center; color: var(--text-dim); font-size: 13px;">
          No chasers waiting. Chasers contacting you via APRSOTA will appear here automatically.
        </div>
      `;
      return;
    }

    this.dom.chaserQueueList.innerHTML = this.state.host.chasers.map(chaser => {
      const isConfirmed = chaser.status === 'confirmed';
      return `
        <div class="chaser-queue-card ${isConfirmed ? 'qsl-confirmed' : ''}">
          <div class="chaser-card-header">
            <span class="chaser-callsign">${this.escapeHtml(chaser.callsign)}</span>
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="chaser-badge ${isConfirmed ? 'confirmed' : 'waiting'}">
                ${isConfirmed ? '✓ QSL CONFIRMED' : 'WAITING'}
              </span>
              <button type="button" class="btn-dismiss-chaser" data-callsign="${this.escapeHtml(chaser.callsign)}" title="Dismiss ${this.escapeHtml(chaser.callsign)} from queue">✕</button>
            </div>
          </div>
          <div class="chaser-meta-row">
            <span class="chaser-grid-tag">📍 ${this.escapeHtml(chaser.grid || '----')}</span>
            <span class="chaser-time">${this.formatTime(chaser.receivedAt)}</span>
          </div>
          ${chaser.message ? `<div class="chaser-msg">${this.escapeHtml(chaser.message)}</div>` : ''}
          ${!isConfirmed ? `
            <div style="display: flex; gap: 8px; margin-top: 6px;">
              <button type="button" class="btn-qsl-chaser ${chaser.qslDrafted ? 'worked' : ''}" data-callsign="${this.escapeHtml(chaser.callsign)}" style="flex: 1;" title="Draft @${this.escapeHtml(chaser.baseCall)} QSL in chat">
                <span>${chaser.qslDrafted ? '✓' : '⚡'}</span> ${chaser.qslDrafted ? `DRAFTED (@${this.escapeHtml(chaser.baseCall)})` : `1-TAP QSL (@${this.escapeHtml(chaser.baseCall)})`}
              </button>
              <button type="button" class="btn-confirm-chaser" data-callsign="${this.escapeHtml(chaser.callsign)}" title="Directly confirm QSO with ${this.escapeHtml(chaser.callsign)}">
                <span>✓</span> LOG
              </button>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  renderChatHudStrip() {
    if (!this.dom.chatHostHudStrip) return;
    const host = this.state.host;

    // Strip is visible when ON AIR or PENDING
    const showStrip = host.status === 'on_air' || host.status === 'pending';
    if (!showStrip) {
      this.dom.chatHostHudStrip.classList.add('hidden');
      return;
    }

    this.dom.chatHostHudStrip.classList.remove('hidden');

    if (this.dom.stripStatusPill) {
      this.dom.stripStatusPill.className = `hud-strip-pill ${host.status}`;
      this.dom.stripStatusPill.textContent = host.status === 'pending' ? 'BEACON PENDING' : 'ON AIR';
    }
    if (this.dom.stripOpNumber) {
      this.dom.stripOpNumber.textContent = host.opNumber ? `Op #${host.opNumber}` : 'Op --';
    }
    if (this.dom.stripQsosCount) {
      this.dom.stripQsosCount.textContent = `🏆 ${host.qsos} QSOs`;
    }

    // Render waiting chips
    if (this.dom.stripChaserQueue) {
      const waiting = host.chasers.filter(c => c.status === 'waiting');
      if (waiting.length === 0) {
        this.dom.stripChaserQueue.innerHTML = '<span style="font-size: 11px; color: var(--text-dim); margin-left: 6px;">No waiting chasers</span>';
      } else {
        this.dom.stripChaserQueue.innerHTML = waiting.map(c => `
          <button type="button" class="chaser-queue-chip" data-callsign="${this.escapeHtml(c.callsign)}" title="1-Tap QSL with @${this.escapeHtml(c.baseCall)}">
            <span>⚡</span> @${this.escapeHtml(c.baseCall)} QSL
          </button>
        `).join('');
      }
    }
  }

  qslChaser(callsign) {
    if (!callsign) return;
    const baseCall = callsign.split('-')[0].toUpperCase();
    const botCall = (this.state.botCallsign || 'APRSOTA').toUpperCase();

    // 1. Locate or create thread with the OTA bot
    let botConv = this.state.conversations.find(c =>
      c.thread_key.toUpperCase() === botCall ||
      c.thread_key.toUpperCase() === 'APRSOTA' ||
      c.thread_key.toUpperCase() === 'OTA'
    );

    if (!botConv) {
      botConv = {
        thread_key: botCall,
        thread_kind: 'dm',
        alias: 'APRS OTA Bot',
        participant_count: 1
      };
      this.state.conversations.unshift(botConv);
    }

    // 2. Select the conversation thread
    this.selectConversation(botConv);

    // 3. Prepopulate message input with "@<CHASER> QSL "
    const qslPrefix = `@${baseCall} QSL `;
    this.dom.inputMessage.value = qslPrefix;
    this.updateCharMeter();

    // 4. Close drawer on small screens / tablets so message feed & composer are visible
    if (window.innerWidth <= 768) {
      this.dom.drawer.classList.add('closed');
    }

    // 5. Focus input and place cursor at end
    this.dom.inputMessage.focus();
    const len = this.dom.inputMessage.value.length;
    if (typeof this.dom.inputMessage.setSelectionRange === 'function') {
      this.dom.inputMessage.setSelectionRange(len, len);
    }

    // 6. Mark chaser card in HUD queue as drafted
    const chaser = this.state.host.chasers.find(c => c.callsign === callsign || c.baseCall === baseCall);
    if (chaser && chaser.status !== 'confirmed') {
      chaser.qslDrafted = true;
      this.renderHostHud();
    }

    this.showToast(`Ready to QSL @${baseCall}. Add comments or tap TX.`, 'info');
  }

  confirmChaser(callsign) {
    if (!callsign) return;
    const baseCall = callsign.split('-')[0].toUpperCase();
    const target = this.state.host.chasers.find(c => c.callsign === callsign || c.baseCall === baseCall);
    if (target && target.status !== 'confirmed') {
      target.status = 'confirmed';
      this.state.host.qsos += 1;
      this.state.host.points += 3;
      this.renderHostHud();
      this.playChirp('tx');
      this.showToast(`✓ QSO with ${callsign} confirmed! (+3 pts)`, 'success');
    }
  }

  getClearedChasersStorageKey() {
    const station = (this.state.stationCallsign || 'station').toUpperCase();
    const op = this.state.host.opNumber || 'active';
    return `gw_cleared_chasers_${station}_${op}`;
  }

  loadClearedChasers() {
    try {
      const key = this.getClearedChasersStorageKey();
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.state.host.clearedChasers = new Map(Object.entries(parsed));
      }
    } catch {}
  }

  saveClearedChasers() {
    try {
      const key = this.getClearedChasersStorageKey();
      if (!this.state.host.clearedChasers || this.state.host.clearedChasers.size === 0) {
        localStorage.removeItem(key);
      } else {
        const obj = Object.fromEntries(this.state.host.clearedChasers.entries());
        localStorage.setItem(key, JSON.stringify(obj));
      }
    } catch {}
  }

  isChaserCleared(callsign, msgTime = null) {
    if (!callsign || !this.state.host.clearedChasers) return false;
    const full = callsign.toUpperCase();
    const base = full.split('-')[0];
    const clearedAt = this.state.host.clearedChasers.get(full) || this.state.host.clearedChasers.get(base);
    if (!clearedAt) return false;
    if (msgTime) {
      return msgTime <= clearedAt;
    }
    return true;
  }

  dismissChaser(callsign) {
    if (!callsign) return;
    const now = Date.now();
    const full = callsign.toUpperCase();
    const base = full.split('-')[0];
    this.state.host.clearedChasers.set(full, now);
    this.state.host.clearedChasers.set(base, now);
    this.state.host.chasers = this.state.host.chasers.filter(c => {
      const cFull = (c.callsign || '').toUpperCase();
      const cBase = (c.baseCall || cFull).split('-')[0];
      return cFull !== full && cBase !== base;
    });
    this.saveClearedChasers();
    this.renderHostHud();
    this.showToast(`Dismissed ${callsign} from pileup queue`, 'info');
  }

  clearQslChasers() {
    const now = Date.now();
    const toClear = this.state.host.chasers.filter(c => c.status === 'confirmed');
    if (toClear.length === 0) {
      this.showToast('No confirmed QSL chasers to clear', 'info');
      return;
    }
    toClear.forEach(c => {
      const full = (c.callsign || '').toUpperCase();
      const base = (c.baseCall || full).split('-')[0];
      this.state.host.clearedChasers.set(full, now);
      this.state.host.clearedChasers.set(base, now);
    });
    this.state.host.chasers = this.state.host.chasers.filter(c => c.status !== 'confirmed');
    this.saveClearedChasers();
    this.renderHostHud();
    this.showToast(`Cleared ${toClear.length} confirmed QSL chaser(s)`, 'info');
  }

  clearAllChasers() {
    const count = this.state.host.chasers.length;
    if (count === 0) {
      this.showToast('Chaser pileup queue is already empty', 'info');
      return;
    }
    const now = Date.now();
    this.state.host.chasers.forEach(c => {
      const full = (c.callsign || '').toUpperCase();
      const base = (c.baseCall || full).split('-')[0];
      this.state.host.clearedChasers.set(full, now);
      this.state.host.clearedChasers.set(base, now);
    });
    this.state.host.chasers = [];
    this.saveClearedChasers();
    this.renderHostHud();
    this.showToast(`Cleared all ${count} chasers from pileup queue`, 'info');
  }

  async sendBotCommand(text) {
    if (!this.state.isAuthenticated) {
      this.openLoginModal();
      return;
    }
    const botCall = (this.state.botCallsign || 'APRSOTA').toUpperCase();

    let botConv = this.state.conversations.find(c =>
      c.thread_key.toUpperCase() === botCall ||
      c.thread_key.toUpperCase() === 'APRSOTA' ||
      c.thread_key.toUpperCase() === 'OTA'
    );
    if (!botConv) {
      botConv = {
        thread_key: botCall,
        thread_kind: 'dm',
        alias: 'APRS OTA Bot',
        participant_count: 1
      };
      this.state.conversations.unshift(botConv);
    }
    this.selectConversation(botConv);

    this.dom.inputMessage.value = text;
    this.updateCharMeter();
    await this.handleSendMessage();
  }

  async fetchHostOpStatus() {
    if (!this.state.stationCallsign) return;
    try {
      const baseCall = this.state.stationCallsign.split('-')[0].toUpperCase();
      const res = await fetch(`/api/ota/operators/${encodeURIComponent(baseCall)}`);
      if (res.ok) {
        const data = await res.json();
        const now = Date.now();
        if (data && data.on_air) {
          const onAir = data.on_air;
          const isEnded = onAir.state === 'ended' || Boolean(onAir.ended_at);
          const isExpired = onAir.expires_at ? (Date.parse(onAir.expires_at) <= now) : false;

          if (isEnded || isExpired) {
            // Operator's on_air record is ended or expired!
            if (this.state.host.status === 'on_air') {
              const confirmedRecently = this.state.host.confirmedOnAirAt && (now - this.state.host.confirmedOnAirAt < 180000);
              if (!confirmedRecently) {
                this.state.host.status = 'off';
                this.state.host.confirmedOnAirAt = null;
                this.renderHostHud();
              }
            }
            return;
          }

          // Active on-air op
          const rawOpNum = onAir.number ?? onAir.op ?? null;

          if (this.state.host.status === 'ended' && rawOpNum === this.state.host.opNumber) {
            return;
          }

          if (rawOpNum && this.state.host.opNumber && this.state.host.opNumber !== rawOpNum) {
            this.state.host.chasers = [];
            this.state.host.clearedChasers.clear();
            this.state.host.reconciledFromBot = false;
            this.loadClearedChasers();
          }

          this.state.host.status = 'on_air';
          this.state.host.confirmedOnAirAt = now;
          this.state.host.pendingBeaconExpiresAt = null;
          this.state.host.beaconSentAt = null;
          this.state.host.endedAt = null;
          this.state.host.opNumber = rawOpNum;
          if (onAir.grid) this.state.host.grid = onAir.grid;
          if (onAir.description) this.state.host.description = onAir.description;
          this.state.host.qsos = onAir.qsos ?? this.state.host.qsos ?? 0;
          this.state.host.points = onAir.points ?? this.state.host.points ?? 0;
          if (onAir.on_air_at) this.state.host.startedAt = Date.parse(onAir.on_air_at);
          if (onAir.expires_at) this.state.host.expiresAt = Date.parse(onAir.expires_at);
          this.renderHostHud();
          if (!this.state.host.reconciledFromBot) {
            this.state.host.reconciledFromBot = true;
            this.loadClearedChasers();
            this.reconcileChasersFromBotThread().catch(() => {});
          }
        } else {
          // data.on_air is null or absent
          if (this.state.host.status === 'on_air') {
            const confirmedRecently = this.state.host.confirmedOnAirAt && (now - this.state.host.confirmedOnAirAt < 180000);
            if (!confirmedRecently) {
              this.state.host.status = 'off';
              this.state.host.confirmedOnAirAt = null;
              this.state.host.reconciledFromBot = false;
              this.renderHostHud();
            }
          }
        }
      }
    } catch {
      // Non-critical background status sync
    }
  }

  async reconcileChasersFromBotThread() {
    if (this.state.host.status !== 'on_air') return;
    const botCall = (this.state.botCallsign || 'APRSOTA').toUpperCase();

    try {
      const res = await fetch(`/api/messages?thread_kind=dm&thread_key=${encodeURIComponent(botCall)}&limit=100`);
      if (!res.ok) return;
      const data = await res.json();
      const msgs = (data.changes || []).map(c => c.message).filter(Boolean);
      msgs.sort((a, b) => (Date.parse(a.sent_at || a.created_at || 0) || 0) - (Date.parse(b.sent_at || b.created_at || 0) || 0));

      const startedAt = this.state.host.startedAt || (Date.now() - 3600000);
      let changed = false;

      for (const m of msgs) {
        const mTime = Date.parse(m.sent_at || m.created_at || 0) || 0;
        if (mTime && mTime < startedAt - 60000) continue;
        const text = (m.text || '').trim();

        if (m.direction === 'in') {
          const match = text.match(/^DE\s+([A-Za-z0-9/-]+):?(?:\s+([A-Za-z0-9]{4,6}))?(?:\s+(.*))?$/i);
          if (match) {
            const chaserCall = match[1].toUpperCase();
            const grid = (match[2] || '').toUpperCase();
            const extra = (match[3] || '').trim();
            const baseCall = chaserCall.split('-')[0];
            const isQsl = /\bQSL\b/i.test(grid) || /\bQSL\b/i.test(extra);

            // Skip chasers that were cleared by the operator for this message timestamp
            if (this.isChaserCleared(chaserCall, mTime)) {
              continue;
            }

            let existing = this.state.host.chasers.find(c => c.callsign === chaserCall || c.baseCall === baseCall);
            if (existing) {
              if (isQsl && existing.status !== 'confirmed') {
                existing.status = 'confirmed';
                changed = true;
              }
            } else {
              this.state.host.chasers.push({
                callsign: chaserCall,
                baseCall,
                grid: grid && grid.length >= 4 ? grid : '----',
                message: extra,
                receivedAt: m.sent_at || m.created_at || new Date().toISOString(),
                status: isQsl ? 'confirmed' : 'waiting'
              });
              changed = true;
            }
          }
        } else if (m.direction === 'out') {
          const atMatch = text.match(/(?:^|\s)@([A-Za-z0-9/-]+)/i) || text.match(/(?:^|\s)QSL\s+@?([A-Za-z0-9/-]+)/i);
          if (atMatch) {
            const targetCall = (atMatch[1] || atMatch[2]).toUpperCase();
            const baseTarget = targetCall.split('-')[0];
            const existing = this.state.host.chasers.find(c => c.callsign === targetCall || c.baseCall === baseTarget);
            if (existing && existing.status !== 'confirmed') {
              existing.status = 'confirmed';
              changed = true;
            }
          }
        }
      }

      if (changed) {
        this.renderHostHud();
      }
    } catch {
      // background reconciliation error ignored
    }
  }
}

// Instantiate and launch client once DOM is ready
window.addEventListener('DOMContentLoaded', () => {
  window.app = new GraywolfClient();
  window.app.init();
});

// The voice cards' badge: play, and a sound wave while the preview plays
// (the same stroke language as the mic and send icons).
const VOICE_CARD_ICONS =
    '<svg class="voice-card-icon-play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>' +
    '<svg class="voice-card-icon-wave" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg>';

class VoiceChatBot {
    constructor() {
        this.apiKey = '';
        this.pc = null; // RTCPeerConnection
        this.dataChannel = null;
        this.isConnected = false;
        this.isRecording = false;
        this.isCallAudioEnabled = false; // default: audio off until call mode
        this.isSelfMuted = false; // call-mode mic mute (without ending the call)
        this.localStream = null;
        this.remoteAudio = null;
        this.sessionId = null;
        this.audioContext = null;
        this.analyser = null;
        this.audioLevelInterval = null;
        this.remoteAnalyser = null;
        this.remoteLevelInterval = null;
        this.remoteAudioSource = null;
        this.remoteAudioGain = null;
        this.lastRemoteLevelAt = 0;
        this._previewClearTimer = null;
        this.audioCheckInterval = null;
        this.audioPacketsSent = 0;
        this.currentUserMessageElement = null; // Track current partial user message
        this.currentUserTranscript = ''; // Accumulate transcript text
        this.currentUserItemId = null; // Track current user message item ID
        this.lastFinalizedUserMessage = null; // Track the last finalized user message DOM element
        this.currentBotMessageElement = null; // Track current partial bot message
        this.currentBotTranscript = ''; // Accumulate bot transcript text
        this.currentBotItemId = null; // Track current bot message item ID
        this.selectedVoice = 'marin'; // Default voice (Erica)
        this.selectedCompanionId = null; // Distinguish coaches even if they share the same openaiVoice
        this._userExplicitlySelectedCoach = false; // True only when user clicks a coach or valid ?aic= is used
        // In-chat Navigator: first read after this many user messages, at most this many reads.
        this._NAV_FIRST_TURN = 2;
        this._NAV_MAX_CALLS = 3;
        this.currentVoiceThumbUrl = null; // Keep the resolved thumb even if DOM avatar is removed
        this._activeResponseId = null; // track server-side active response id (Realtime allows 1 at a time)
        this._suppressedResponseIds = new Set(); // response ids that should not appear in chat/history
        this._oneShot = null; // one-shot speak request (preview/opening line)
        this.currentPreviewCompanionId = null; // active preview companion id (if any)
        this.previewSession = null; // isolated preview connection (no main-session side effects)
        this.previewTtsAudio = null;
        this.previewTtsAbort = null;
        this.previewTtsObjectUrl = null;
        this.previewTtsPlaying = false;
        this.previewTtsCurrentKey = null;
        this.previewTtsRequestId = 0;
        this.previewTtsCache = new Map(); // key -> { url, ts }
        this.previewTtsCacheTtlMs = 24 * 60 * 60 * 1000; // 24h
        this.pendingResponses = new Set(); // Track response IDs that were created while recording
        this.pendingBotMessages = []; // Queue bot messages until a user message exists
        this.messages = []; // Canonical ordered message store
        this.messageElements = new Map(); // Map message ID to DOM element
        this.seqCounter = 0; // Sequence to keep stable ordering when timestamps tie
        this.inputStartTimestamp = null; // Track when user started speaking
        this.botStartTimestamp = null; // Track when bot started responding
        this.pendingFunctionCalls = new Set(); // Track function calls waiting for response completion
        this.customInstructions = null; // Store custom instructions from API
        this.activeAudioResponses = new Set(); // Track responses that have active audio
        this.conversationHistoryToSend = null; // Store history to send after session is configured
        this.isRestoringHistory = false; // Flag to avoid saving while restoring history
        this.iframeMessaging = null; // postMessage helper for host <-> iframe
        this.iframeMessageLog = []; // keep recent postMessage exchanges for diagnostics
        this.reportContextCache = null;
        this.reportContextLastAt = 0;
        this._reportContextWaiters = [];
        this._reportContextListenerAttached = false;
        this.reportContextTimeoutMs = 1500;

        // Voice Inactivity Timeout State
        this.voiceInactivityTimeout = null; // Timer for 30-second inactivity timeout
        this.lastAudioActivityTimestamp = null; // Track last detected audio activity
        this.lastAudioResetTimestamp = 0; // Track last time we reset timer due to audio
        this.isVoiceMutedByInactivity = false; // Flag to track if muted due to inactivity
        this.inactivityMuteTimestamp = null; // Track when inactivity mute occurred
        this.VOICE_INACTIVITY_TIMEOUT_MS = 30000; // 30 seconds
        this.VOICE_ACTIVITY_THRESHOLD = 0.02; // Minimum RMS level to consider as activity

        // Session Inactivity Timeout State (30 minutes → on hold)
        this.sessionInactivityTimeout = null;
        this.SESSION_INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
        this.isOnHold = false;
        this._serverVoiceUsageCount = 0;

        // Analytics State
        this.analyticsSession = {
            voiceQuestionCount: 0,
            textQuestionCount: 0,
            responseCount: 0
        };

        // Audio Output Gating (prevent hearing tail of old messages on reconnect)
        this.audioOutputGate = false;
        // Removed minNewMessageTimestamp - using absolute timestamps (Date.now()) instead

        // URL question: sent once after first successful connection, never again
        this._urlQuestionSent = false;
        // The course context of the latest question from Courses (link or
        // message): { block, mode, from, at } (_setCoursesContext).
        this._coursesContext = null;
        // The link's own context, for the link's question (setupCoursesMessaging).
        this._linkCoursesContext = null;
        // The context a session got last: { pc, ctx } (_injectCoursesContext).
        this._coursesContextGiven = null;
        this._coursesContextTtlMs = 30 * 60 * 1000;
        // Queue for messages sent before connection is ready
        this._pendingTextMessages = [];
        // The open user turn (lib/turnWatch.js): the reply slot's dots and
        // labels, and what a dead session means for it. Each model session
        // gets a number, so a re-send knows what that session has seen.
        this._turnWatch = null;
        this._sessionSeq = 0;
        // A GPT-Live content close (safety filter) keeps what was in the
        // window out of every later session.input; the safety card shows
        // once per conversation. Both are saved with the conversation.
        this._contentClosed = null;
        this._safetyCard = null;
        // Attachments are prepared in the browser and sent as supported
        // Realtime input content; file bytes/content are never logged.
        this.pendingAttachments = [];

        // Debug logging toggle:
        // - URL param: ?ericaDebug=1
        // - localStorage: ERICA_DEBUG=1
        this.debugEnabled = this.getDebugEnabled();

        // Conversation history fetch controls:
        // - Single-flight: dedupe concurrent history fetches
        // - Cache: avoid refetching during reconnect/voice changes/iframe reload storms
        this._historyFetchInFlight = null; // Promise|null
        this._historyCache = new Map(); // userId -> { ts, history }

        // Erica preparation fetch controls (to avoid Wix 429 storms):
        // - Single-flight: dedupe concurrent prep fetches
        // - Cache: avoid refetching during reconnects/autoConnect/iframe reloads
        this._prepFetchInFlight = null; // Promise|null
        this._prepCache = new Map(); // key -> { ts, data }

        // Connect single-flight (prevents multiple overlapping connect() attempts)
        this.isConnecting = false;

        // Conversation history save throttling (reduces Wix load -> fewer 429s)
        this._saveHistoryTimer = null;
        this._lastHistorySaveAt = 0;
        this._historySaveInFlight = false;
        this._historySaveDirty = false;
        this._historySavePreferSoon = false;
        this._historySaveDebounceMs = 800;
        this._historySaveMinIntervalMs = 15000;

        // Message QC (bot responses)
        this.qcCheckedMessageIds = new Set();
        this.qcInFlight = new Set();
        this.qcRetryCount = new Map(); // messageId -> number
        this.MAX_QC_RETRIES = 2;

        // Opening line behavior:
        // - We trigger the opening line explicitly after connect/reconnect.
        // - It is not auto-sent from configureSession.

        // Temporarily disable separate history fetch while investigating Wix 429s.
        // Re-enable later when history is bundled into preparation or when Wix limits are resolved.
        // Toggle via:
        // - URL param: ?disableHistoryFetch=1
        // - localStorage: DISABLE_HISTORY_FETCH=1
        this.disableHistoryFetch = this.getDisableHistoryFetch();

        // --- Behavior tuning mode (test harness only) ---
        // Enabled only when the iframe URL contains ?tune=1.
        // Allows the test harness (apps.talenttransformation.com / talenttransformation.com / localhost) to
        // request current tunable fields and apply overrides live via session.update.
        this.tuningEnabled = this.getTuningEnabled();
        this.tuningToken = this.getTuningToken(); // optional shared token for demos
        this.behaviorOverrides = null; // coach-specific override patch
        this.preparationOverrides = null; // global/preparation override patch

        // Detect base path for subfolder deployment
        this.basePath = this.detectBasePath();

        // Initialize state manager for session persistence
        this.stateManager = typeof window.StateManager !== 'undefined' ? new window.StateManager() : null;
        if (this.stateManager) {
            this.stateManager.setupNativeBridge();
        }

        if (typeof window.initLayout === 'function') {
            window.initLayout(this);
        } else {
            console.warn('[Erica] initLayout helper not found; UI may not initialize correctly.');
        }
        this.setupIframeMessaging();
        this.setupReportContextMessaging();
        this.setupTuningMessaging();
        this.setupCoursesMessaging();
        this.setupBridgeMessaging();

        // Companions cache (fast first paint for coach list)
        this._companionsCacheKey = 'ERICA_COMPANIONS_CACHE_V1';
        this._companionsCacheTtlMs = 24 * 60 * 60 * 1000; // 24h
        this.renderCachedCompanions();

        // IMPORTANT: The coach list should come from the preparation API (companions array).
        // `voiceProfiles.json` is only a fallback when preparation is unavailable.
        this.restoreModeIfNeeded();
        this.autoConnect();
    }

    restoreModeIfNeeded() {
        // console.log('[Erica] ----------------------------------------');
        // console.log('[Erica] Checking if mode restoration is needed...');
        const savedState = this.loadSavedState();
        // console.log('[Erica] Loaded saved state:', savedState);

        if (savedState && savedState.mode === 'call') {
            // The voice rule (voiceRefusal), as V2 production: a guest gets
            // the sign-up prompt instead of the call, a member past today's
            // allowance the limit message.
            if (this._refuseVoiceStart('restore')) return;

            // 1. Open Call Panel
            if (window.uiLayout && typeof window.uiLayout.setCallModePanelOpen === 'function') {
                // console.log('[Erica] Opening call panel UI...');
                window.uiLayout.setCallModePanelOpen(this, true, true); // true, true = open, skipSave (prevent overwrite)
            }

            // 2. Connect
            // console.log('[Erica] Triggering connect()...');
            this._connectForCall = true;
            this.connect().catch(e => console.error('[Erica] Connection failed during restore:', e))
                .finally(() => { this._connectForCall = false; });

            // 3. Start recording
            // console.log('[Erica] Triggering startRecording()...');
            this.startRecording().then(() => {
                // console.log('[Erica] startRecording() promise resolved.');
            }).catch(error => {
                console.error('[Erica] ❌ Failed to restore call mode recording:', error);
                console.warn('[Erica] Browser blocked auto-start. Waiting for user interaction.');
            });
        } else if (this.getUrlVoiceMode()) {
            // URL param ?voiceMode=true — auto-open call panel and start
            // recording, under the same voice rule.
            if (this._refuseVoiceStart('voiceMode')) return;
            if (window.uiLayout && typeof window.uiLayout.setCallModePanelOpen === 'function') {
                window.uiLayout.setCallModePanelOpen(this, true, true);
            }
            this._connectForCall = true;
            this.connect().catch(e => console.error('[Erica] Connection failed during voiceMode init:', e))
                .finally(() => { this._connectForCall = false; });
            this.startRecording().catch(err => {
                console.warn('[Erica] Auto-start voice blocked by browser, waiting for user interaction.', err);
            });
        } else {
            // console.log('[Erica] Mode is not "call" (found:', savedState?.mode, '), skipping restoration.');
        }
    }

    isPreviewActive() {
        return !!(this.previewTtsPlaying || this.previewTtsAbort);
    }

    async stopActivePreview({ clearPreview = true } = {}) {
        let stopped = false;
        this.previewTtsRequestId += 1;
        if (this.previewTtsAbort) {
            try {
                this.previewTtsAbort.abort();
            } catch (_) { }
            this.previewTtsAbort = null;
            stopped = true;
        }
        if (this.previewTtsAudio) {
            try {
                this.previewTtsAudio.pause();
                this.previewTtsAudio.currentTime = 0;
                this.previewTtsAudio.removeAttribute('src');
                this.previewTtsAudio.load();
            } catch (_) { }
            stopped = true;
        }
        const cacheKey = this.previewTtsCurrentKey || this._findPreviewCacheKeyByUrl(this.previewTtsObjectUrl);
        const hasCache = !!(cacheKey && this.previewTtsCache && this.previewTtsCache.has(cacheKey));
        if (this.previewTtsObjectUrl && !hasCache) {
            try {
                URL.revokeObjectURL(this.previewTtsObjectUrl);
            } catch (_) { }
            this.previewTtsObjectUrl = null;
        }
        this.previewTtsPlaying = false;
        this.previewTtsCurrentKey = hasCache ? cacheKey : null;
        if (clearPreview) {
            this.currentPreviewCompanionId = null;
        }
        return stopped;
    }

    async playCoachPreview({ companionId, openaiVoice, coachName, text }) {
        try {
            const previewText = (text || '').trim();
            if (!previewText) return false;

            const nextCompanionId = companionId ? String(companionId) : null;
            const isSamePreview =
                this.isPreviewActive() &&
                nextCompanionId &&
                String(this.currentPreviewCompanionId || '').toLowerCase() === nextCompanionId.toLowerCase();

            if (isSamePreview) {
                await this.stopActivePreview({ clearPreview: true });
                return false;
            }

            if (this.isPreviewActive()) {
                await this.stopActivePreview({ clearPreview: false });
            }

            if (nextCompanionId) {
                this.currentPreviewCompanionId = nextCompanionId;
            }

            const persona = this.resolvePreviewPersona({ companionId, openaiVoice });
            const styleInstructions = persona ? this.buildVoiceStyleInstructions(persona) : '';
            const personaVoice =
                (persona && persona.openaiVoice) ||
                (persona && persona.voice) ||
                null;
            const prompt =
                `Say exactly this phrase: ${previewText}`;
            console.log('[Erica Preview] prompt', prompt);

            const voiceToUse = personaVoice || openaiVoice || this.selectedVoice || 'marin';
            console.log('[Erica Preview] resolved voice', {
                companionId: companionId || null,
                personaId: persona?.id || persona?.companionId || persona?.character || null,
                personaVoice: personaVoice || null,
                passedVoice: openaiVoice || null,
                selectedVoice: this.selectedVoice || null,
                finalVoice: voiceToUse
            });

            if (!this.previewTtsAudio) {
                this.previewTtsAudio = document.createElement('audio');
                this.previewTtsAudio.autoplay = true;
                this.previewTtsAudio.volume = 1.0;
                this.previewTtsAudio.style.display = 'none';
                document.body.appendChild(this.previewTtsAudio);
            }

            await this.stopActivePreview({ clearPreview: false });
            const requestId = ++this.previewTtsRequestId;

            const cacheKey = this._buildPreviewCacheKey({
                text: previewText,
                voice: voiceToUse,
                instructions: styleInstructions
            });
            const cached = this._getPreviewCacheEntry(cacheKey);
            if (cached && cached.url) {
                this.previewTtsObjectUrl = cached.url;
                this.previewTtsCurrentKey = cacheKey;
                this.previewTtsAudio.src = cached.url;
                this.previewTtsPlaying = true;
                this.previewTtsAudio.onended = () => {
                    this.previewTtsPlaying = false;
                };
                await this.previewTtsAudio.play().catch(() => { });
                return true;
            }

            const controller = new AbortController();
            this.previewTtsAbort = controller;
            this.previewTtsPlaying = true;

            const ttsResponse = await fetch(this.apiUrl('/api/preview-tts'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text: previewText,
                    voice: voiceToUse,
                    instructions: styleInstructions || ''
                }),
                signal: controller.signal
            });
            this.previewTtsAbort = null;

            if (requestId !== this.previewTtsRequestId) {
                this.previewTtsPlaying = false;
                return false;
            }

            if (!ttsResponse.ok) {
                const errText = await ttsResponse.text();
                console.warn('[Erica Preview] TTS failed', errText);
                this.previewTtsPlaying = false;
                return false;
            }

            const audioBlob = await ttsResponse.blob();
            if (requestId !== this.previewTtsRequestId) {
                this.previewTtsPlaying = false;
                return false;
            }
            if (this.previewTtsObjectUrl && !this._isPreviewCacheKeyActive(this.previewTtsCurrentKey)) {
                try {
                    URL.revokeObjectURL(this.previewTtsObjectUrl);
                } catch (_) { }
            }
            this.previewTtsObjectUrl = URL.createObjectURL(audioBlob);
            this.previewTtsCurrentKey = cacheKey;
            this.previewTtsCache.set(cacheKey, { url: this.previewTtsObjectUrl, ts: Date.now() });
            this.previewTtsAudio.src = this.previewTtsObjectUrl;
            this.previewTtsAudio.onended = () => {
                this.previewTtsPlaying = false;
            };
            await this.previewTtsAudio.play().catch(() => {
                this.previewTtsPlaying = false;
            });
            return true;
        } catch (e) {
            console.warn('[Erica] playCoachPreview failed:', e);
            await this.stopActivePreview({ clearPreview: false });
            return false;
        }
    }

    async speakOneShot({ promptText, suppressFromUI = false, ensureSpeaker = false, leaveSpeakerOn = false, restoreDelayMs = 0 }) {
        const text = (promptText || '').trim();
        if (!text) return false;
        // Live speaks only while audio flows in: the speech gate carries her (#40).
        { const coach = this._gateCoach(); if (coach) coach.expectSpeech(Date.now()); }

        if (this._oneShot && this._oneShot.active) {
            await this.cancelIfActiveResponse();
            this._endOneShot({ force: true });
        }

        const restoreAudio = (ensureSpeaker && !leaveSpeakerOn) ? {
            isCallAudioEnabled: !!this.isCallAudioEnabled,
            isSoundEnabled: !!this.isSoundEnabled
        } : null;

        if (ensureSpeaker) {
            this.isSoundEnabled = true;
            this.setCallAudioEnabled(true);
        }

        if (!this.isConnected) {
            await this.connect({ skipOpeningLine: true });
        }
        await this._waitForDataChannelOpen(12_000);

        await this.cancelIfActiveResponse();

        let resolveStarted = null;
        const startedPromise = new Promise((resolve) => { resolveStarted = resolve; });

        this._oneShot = {
            active: true,
            suppressFromUI,
            responseId: null,
            restoreAudio,
            _resolveStarted: resolveStarted,
            _startedResolved: false,
            startedAt: Date.now(),
            restoreDelayMs: Number.isFinite(restoreDelayMs) ? Math.max(0, restoreDelayMs) : 0
        };

        this._sendUserItem({
            type: this.voiceApiMode === 'live' ? 'response.item.create' : 'conversation.item.create',
            item: {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text }]
            }
        });
        this._requestResponse('one-shot');

        // Resolve when response.created arrives (used for UI loader)
        const started = await Promise.race([
            startedPromise,
            this.sleep(15_000).then(() => false)
        ]);

        // Safety timeout: clean up if response.done never arrives
        setTimeout(() => {
            if (this._oneShot && this._oneShot.active && Date.now() - this._oneShot.startedAt > 20_000) {
                this._endOneShot({ force: true });
            }
        }, 21_000);

        return !!started;
    }

    resolvePreviewPersona({ companionId, openaiVoice }) {
        const idKey = companionId ? String(companionId).toLowerCase() : null;
        if (idKey) {
            const cached = this.resolveCompanionConfigFromCache(idKey);
            if (cached) return cached;
            if (this.voiceProfilesById && this.voiceProfilesById[idKey]) {
                return this.voiceProfilesById[idKey];
            }
        }
        const voiceKey = openaiVoice ? String(openaiVoice).toLowerCase() : null;
        if (voiceKey && this.voiceProfilesByVoice && Array.isArray(this.voiceProfilesByVoice[voiceKey])) {
            return this.voiceProfilesByVoice[voiceKey][0] || null;
        }
        return this.getEffectiveVoiceProfile() || this.currentVoiceProfile || null;
    }

    resolveCompanionConfigFromCache(idKey) {
        const getCfg = (entry) => {
            if (!entry || typeof entry !== 'object') return null;
            const cfg = entry.configuration && typeof entry.configuration === 'object' ? entry.configuration : null;
            return cfg || null;
        };

        const matchEntry = (entry) => {
            if (!entry) return false;
            const cfg = entry.configuration || {};
            const keys = [
                entry.companionId,
                cfg.companionId,
                cfg.id,
                cfg.character
            ].filter(Boolean).map((v) => String(v).toLowerCase());
            return keys.includes(idKey);
        };

        const last = Array.isArray(this.lastCompanions) ? this.lastCompanions : null;
        if (last) {
            const found = last.find(matchEntry);
            const cfg = getCfg(found);
            if (cfg) return cfg;
        }

        const cached = this.loadCompanionsCache();
        const cachedList = cached && Array.isArray(cached.companions) ? cached.companions : null;
        if (cachedList) {
            const found = cachedList.find(matchEntry);
            const cfg = getCfg(found);
            if (cfg) return cfg;
        }

        return null;
    }

    _buildPreviewCacheKey({ text, voice, instructions }) {
        const normText = String(text || '').trim();
        const normVoice = String(voice || '').trim().toLowerCase();
        const normInstr = String(instructions || '').trim();
        return `${normVoice}::${this._hashPreview(normText)}::${this._hashPreview(normInstr)}`;
    }

    _hashPreview(value) {
        const str = String(value || '');
        let hash = 5381;
        for (let i = 0; i < str.length; i++) {
            hash = ((hash << 5) + hash) + str.charCodeAt(i);
            hash = hash & 0xffffffff;
        }
        return Math.abs(hash).toString(36);
    }

    _getPreviewCacheEntry(key) {
        if (!key || !this.previewTtsCache) return null;
        const entry = this.previewTtsCache.get(key);
        if (!entry) return null;
        if (Date.now() - entry.ts > this.previewTtsCacheTtlMs) {
            try {
                URL.revokeObjectURL(entry.url);
            } catch (_) { }
            this.previewTtsCache.delete(key);
            return null;
        }
        return entry;
    }

    _isPreviewCacheKeyActive(key) {
        if (!key || !this.previewTtsCache) return false;
        return this.previewTtsCache.has(key);
    }

    _findPreviewCacheKeyByUrl(url) {
        if (!url || !this.previewTtsCache) return null;
        for (const [key, entry] of this.previewTtsCache.entries()) {
            if (entry && entry.url === url) return key;
        }
        return null;
    }

    estimateSpeechDurationMs(text) {
        const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
        if (!words) return 2000;
        const wordsPerSecond = 2.2; // ~132 wpm
        const baseMs = 900; // small buffer for TTS start/finish
        const ms = Math.round((words / wordsPerSecond) * 1000 + baseMs);
        const withSafety = ms + 5000; // extra 5s safety to avoid cutting the tail
        return Math.min(Math.max(withSafety, 2000), 30000);
    }

    async cancelIfActiveResponse() {
        if (!this._activeResponseId && (!this.pendingResponses || this.pendingResponses.size === 0)) return;
        await this.cancelActiveResponses().catch(() => { });
        await this.waitForAudioToFinish().catch(() => { });
        await this.sleep(150);
    }

    _endOneShot({ responseId = null, force = false } = {}) {
        if (!this._oneShot) return;
        if (!force && responseId && this._oneShot.responseId && responseId !== this._oneShot.responseId) return;
        const restore = this._oneShot.restoreAudio;
        const wasPreview = !!this._oneShot.suppressFromUI;
        const startedAt = this._oneShot.startedAt || Date.now();
        const restoreDelayMs = this._oneShot.restoreDelayMs || 0;
        try {
            if (this._oneShot._resolveStarted && !this._oneShot._startedResolved) {
                this._oneShot._startedResolved = true;
                this._oneShot._resolveStarted(false);
            }
        } catch (_) { }
        this._oneShot = null;
        if (wasPreview) {
            // Don't clear immediately; let the animation follow actual audio levels.
            this.schedulePreviewClear();
        }
        if (restore) {
            const applyRestore = () => {
                this.isSoundEnabled = !!restore.isSoundEnabled;
                this.setCallAudioEnabled(!!restore.isCallAudioEnabled);
            };

            // If preview temporarily enabled audio outside call mode, wait for local audio queue to drain.
            if (!restore.isCallAudioEnabled) {
                const waitUntilIdle = () => {
                    const queueEmpty = !this.audioQueue || this.audioQueue.length === 0;
                    if (!this.isPlaying && queueEmpty) {
                        const remaining = Math.max(0, restoreDelayMs - (Date.now() - startedAt));
                        setTimeout(applyRestore, Math.max(200, remaining));
                    } else {
                        setTimeout(waitUntilIdle, 120);
                    }
                };
                waitUntilIdle();
            } else {
                applyRestore();
            }
        }
    }

    schedulePreviewClear() {
        if (this._previewClearTimer) {
            clearTimeout(this._previewClearTimer);
        }
        const check = () => {
            const now = Date.now();
            const last = this.lastRemoteLevelAt || 0;
            const quietFor = now - last;
            // Only clear after a quiet period so the animation matches audio tail.
            if (quietFor > 1200) {
                this.currentPreviewCompanionId = null;
                if (window.uiLayout && typeof window.uiLayout.updateSpeakerLevel === 'function') {
                    window.uiLayout.updateSpeakerLevel(this, 0);
                }
                this._previewClearTimer = null;
                return;
            }
            this._previewClearTimer = setTimeout(check, 300);
        };
        this._previewClearTimer = setTimeout(check, 300);
    }

    async _maybeSendOpeningLine({ skipIfSent = true } = {}) {
        if (!this.openingLinePrompt) return false;
        if (skipIfSent && this.openingLineSent) return false;
        const ok = await this.speakOneShot({
            promptText: this.openingLinePrompt,
            suppressFromUI: false,
            ensureSpeaker: false
        });
        if (ok) this.openingLineSent = true;
        return ok;
    }

    _waitForDataChannelOpen(timeoutMs = 10_000) {
        const start = Date.now();
        return new Promise((resolve, reject) => {
            const tick = () => {
                if (this.dataChannel && this.dataChannel.readyState === 'open') return resolve();
                if (!this.isConnected && !this.isConnecting) return reject(new Error('Not connected'));
                if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for data channel'));
                setTimeout(tick, 100);
            };
            tick();
        });
    }

    // ---- Companions cache + normalization (API schema can vary) ----
    loadCompanionsCache() {
        try {
            const raw = window.localStorage?.getItem(this._companionsCacheKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.companions)) return null;
            if (typeof parsed.ts !== 'number') return null;
            if (Date.now() - parsed.ts > this._companionsCacheTtlMs) return null;
            return parsed;
        } catch (_) {
            return null;
        }
    }

    saveCompanionsCache(companions) {
        try {
            window.localStorage?.setItem(
                this._companionsCacheKey,
                JSON.stringify({ ts: Date.now(), companions })
            );
        } catch (_) { }
    }

    renderCachedCompanions() {
        const cached = this.loadCompanionsCache();
        if (!cached || !Array.isArray(cached.companions) || cached.companions.length === 0) return;
        if (typeof this.renderCoachList === 'function') {
            this.renderCoachList(cached.companions);
        }
    }

    normalizeCompanions(rawList) {
        if (!Array.isArray(rawList)) return [];
        const out = [];
        for (const entry of rawList) {
            if (!entry || typeof entry !== 'object') continue;

            // API sometimes nests the config as entry.configuration.configuration
            let cfg = entry.configuration;
            if (cfg && typeof cfg === 'object' && cfg.configuration && typeof cfg.configuration === 'object') {
                cfg = cfg.configuration;
            }
            cfg = (cfg && typeof cfg === 'object') ? cfg : {};

            const companionId =
                entry.companionId ||
                cfg.companionId ||
                cfg.id ||
                cfg.character ||
                entry._id ||
                'Coach';

            const normalizedCfg = {
                ...cfg,
                companionId: cfg.companionId || entry.companionId || cfg.id || cfg.character || companionId,
                id: cfg.id || cfg.companionId || entry.companionId || cfg.character || companionId,
                character: cfg.character || cfg.id || cfg.companionId || companionId,
                label: cfg.label || cfg.role || '',
                openaiVoice: cfg.openaiVoice || '',
                thumb: cfg.thumb || null,
                // Normalize voice speed buckets (API may send Slow/Medium/Fast)
                voiceSpeed: this.normalizeSpeedValue(cfg.voiceSpeed || 'normal')
            };

            // Keep only companions that can actually be selected
            if (!normalizedCfg.openaiVoice) continue;

            out.push({
                ...entry,
                companionId,
                configuration: normalizedCfg
            });
        }
        // Keep API order, but ensure the "primary" coach (Erica / Supportive) is first.
        // Do a stable sort using the original index.
        const withIdx = out.map((c, idx) => ({ c, idx }));
        const isPrimary = (comp) => {
            const cfg = comp?.configuration || {};
            const cid = String(comp?.companionId || '').toLowerCase();
            const id = String(cfg.id || cfg.companionId || '').toLowerCase();
            const character = String(cfg.character || '').toLowerCase();
            // common representations for the default coach
            return cid === 'supportive' || id === 'supportive' || character === 'erica';
        };
        withIdx.sort((a, b) => {
            const ap = isPrimary(a.c) ? 0 : 1;
            const bp = isPrimary(b.c) ? 0 : 1;
            if (ap !== bp) return ap - bp;
            return a.idx - b.idx;
        });
        return withIdx.map(x => x.c);
    }

    promptCoachNameChange() {
        try {
            const current =
                (this.currentVoiceProfile && this.currentVoiceProfile.character) ||
                (this.statusText && this.statusText.textContent) ||
                '';
            if (typeof this.openCoachNameModal === 'function') {
                this.openCoachNameModal(current || '');
                return;
            }
            const next = window.prompt('Coach name:', current || '');
            if (next === null) return; // cancelled
            const trimmed = String(next).trim();
            if (!trimmed) return;
            this.setCoachDisplayName(trimmed);
        } catch (e) {
            console.warn('[Erica] promptCoachNameChange failed:', e);
        }
    }

    getVoiceSpeedStorageKey() {
        const id =
            (this.selectedCompanionId) ||
            (this.currentVoiceProfile && (this.currentVoiceProfile.id || this.currentVoiceProfile.character)) ||
            this.selectedVoice ||
            'coach';
        return `ERICA_VOICE_SPEED_${String(id).toLowerCase()}`;
    }

    setVoiceSpeed(speedValue) {
        // Expected values: 'slow' | 'normal' | 'fast'
        if (!speedValue) return;
        const normalized = this.normalizeSpeedValue(String(speedValue));
        if (this.currentVoiceProfile) {
            this.currentVoiceProfile.voiceSpeed = normalized;
        }
        // Save to localStorage for persistence across sessions
        try {
            const key = this.getVoiceSpeedStorageKey();
            window.localStorage?.setItem(key, normalized);
        } catch (_) { }
        // Push updated instructions to OpenAI
        this.configureSession();
    }

    getDebugEnabled() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            if (params.get('ericaDebug') === '1') return true;
        } catch (_) { }
        try {
            return String(window.localStorage?.getItem('ERICA_DEBUG') || '') === '1';
        } catch (_) { }
        return false;
    }

    getDisableHistoryFetch() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            if (params.get('disableHistoryFetch') === '1') return true;
        } catch (_) { }
        try {
            return String(window.localStorage?.getItem('DISABLE_HISTORY_FETCH') || '') === '1';
        } catch (_) { }
        return true; // default: disabled for now
    }

    getTuningEnabled() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            return params.get('tune') === '1';
        } catch (_) { }
        return false;
    }

    getTuningToken() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            const t = params.get('tuneToken');
            return t ? String(t) : null;
        } catch (_) { }
        return null;
    }

    getUrlVoiceMode() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            const vm = params.get('voiceMode') || params.get('talk_mode') || params.get('voice');
            return vm === 'true' || vm === '1' || vm === 'yes' || vm === 'y';
        } catch (_) { }
        return false;
    }

    getUrlCoach() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            const val = params.get('coach') || params.get('aic');
            return val ? String(val).toLowerCase() : null;
        } catch (_) { }
        return null;
    }

    getUrlAutoSubmit() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            const val = params.get('autosubmit');
            // Default is true (auto-send). Only false when explicitly set to 'n' or 'false' or '0'
            if (val === 'n' || val === 'no' || val === 'false' || val === '0') return false;
            return true;
        } catch (_) { }
        return true;
    }

    getUrlQuestion() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            const params = new URLSearchParams(raw);
            const val = params.get('question') || params.get('q');
            if (!val) return null;
            const trimmed = String(val).trim();
            return trimmed.length > 500 ? trimmed.substring(0, 500) : trimmed;
        } catch (_) { }
        return null;
    }

    applyUrlCoachSelection() {
        const urlCoach = this.getUrlCoach();
        if (!urlCoach) return false;

        const profile = this.voiceProfilesById && (
            this.voiceProfilesById[urlCoach] ||
            // also try original casing by scanning keys
            Object.values(this.voiceProfilesById).find(p =>
                (p.companionId || '').toLowerCase() === urlCoach ||
                (p.id || '').toLowerCase() === urlCoach
            )
        );

        if (!profile) {
            console.warn(`[Erica] URL coach "${urlCoach}" not found in profiles — will show coach selection.`);
            // Mark as invalid so shouldShowCoachSelection() doesn't skip the screen
            this._urlCoachInvalid = true;
            return false;
        }

        const thumb = profile.thumb
            ? (typeof this.apiUrl === 'function' ? this.apiUrl('/' + profile.thumb.replace(/^\//, '')) : profile.thumb)
            : null;

        this._userExplicitlySelectedCoach = true; // Valid URL coach counts as explicit choice
        this.setSelectedVoice(
            profile.openaiVoice || 'marin',
            thumb,
            profile.character || profile.id || 'Coach',
            profile.companionId || null
        );
        console.log(`[Erica] URL coach applied: "${profile.character || profile.companionId}"`);
        return true;
    }

    // The tuning channel WRITES to the prompt (guardrails, custom instructions,
    // opening line). It must be at least as strict as the bridge listener that
    // only reads. Reuse the bridge allowlist so drift can't reintroduce the
    // wildcard hosting a wide-open write endpoint on shared platforms.
    isAllowedTuningOrigin(origin) {
        if (!origin || typeof origin !== 'string' || origin === 'null') return false;
        try {
            const u = new URL(origin);
            const host = u.hostname.toLowerCase();
            // Local dev: exact hostname match (guards against
            // http://localhost.attacker.com under a startsWith check).
            if ((host === 'localhost' || host === '127.0.0.1') && u.protocol === 'http:') return true;
            // Everything else falls through to the strict bridge allowlist.
            return this._isTrustedBridgeOrigin(origin);
        } catch (_) { return false; }
    }

    // Courses talks to the coach tab it opened (4 Dec 2026). A course's coach
    // button, when this tab is already the coach that course opened
    // ("tt-ai-coach"), sends its question here instead of reloading the tab
    // with it in the URL: the chat, its session and any call carry on, and
    // the answer starts at once. Only from the Courses sites
    // (coachUiRules.isCoursesOrigin); a message can only ask what the learner
    // could type, in their own chat. The ack tells Courses not to fall back
    // to the link. Its course context, like a link's (?context=), goes to the
    // model before the question, unseen (_setCoursesContext).
    setupCoursesMessaging() {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        const rules = window.coachUiRules || {};
        // A link from Courses: its context goes with the link's question,
        // whichever path sends it (connect, standby, the app, or the composer
        // with autosubmit=n). A link proves nothing, so only its structure is
        // kept (parseCoursesContext, trusted: false). It is then taken off
        // the address, so a reload doesn't bring back an old step's context
        // over a newer one.
        const urlContext = this.getUrlCoursesContext();
        if (urlContext) {
            this._linkCoursesContext = this._setCoursesContext(urlContext, 'link');
            this._dropUrlCoursesContext();
        }
        if (typeof rules.isCoursesOrigin !== 'function' || typeof rules.coursesAsk !== 'function') return;
        window.addEventListener('message', (event) => {
            try {
                if (!event || !rules.isCoursesOrigin(event.origin, window.location.origin)) return;
                const ask = rules.coursesAsk(event.data);
                if (!ask) return;
                try {
                    if (event.source && typeof event.source.postMessage === 'function') {
                        event.source.postMessage({ type: 'tt-coach:ack', id: ask.id }, event.origin);
                    }
                } catch (_) { }
                // A new question's context replaces the last one's (none:
                // cleared, so an old section's context can't linger). From a
                // Courses page (the origin above), so its text is kept.
                const coursesContext = this._setCoursesContext(ask.context, 'message');
                // A question that starts the conversation replaces the opening
                // line, as a URL question does; a URL question already handled
                // is not sent again.
                this._urlQuestionSent = true;
                this.openingLineSent = true;
                console.log('[Erica] Question from Courses:', ask.question);
                this.sendTextMessage(ask.question, null, { coursesContext });
            } catch (e) {
                console.warn('[Erica] Courses message failed:', e);
            }
        });
    }

    // The raw ?context= of a Courses link, or null.
    getUrlCoursesContext() {
        try {
            const raw = window.location && window.location.search ? window.location.search : '';
            return new URLSearchParams(raw).get('context') || null;
        } catch (_) { }
        return null;
    }

    // ?context= off the address once read; the rest of it stays as it was.
    _dropUrlCoursesContext() {
        try {
            if (!window.history || typeof window.history.replaceState !== 'function' || typeof URL !== 'function') return;
            const url = new URL(window.location.href);
            if (!url.searchParams.has('context')) return;
            url.searchParams.delete('context');
            window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        } catch (_) { }
    }

    // Course context, from a link or a message: checked and framed by
    // coachUiRules (parseCoursesContext, coursesContextBlock), then held
    // until a session can take it (_injectCoursesContext). Invalid or absent
    // clears it: the question still goes, without context. Returns what it
    // holds now (null when nothing).
    _setCoursesContext(raw, from) {
        const rules = (typeof window !== 'undefined' && window.coachUiRules) || {};
        let parsed = null;
        let block = null;
        try {
            if (raw && typeof rules.parseCoursesContext === 'function' && typeof rules.coursesContextBlock === 'function') {
                parsed = rules.parseCoursesContext(raw, window.location && window.location.origin, { trusted: from === 'message' });
                block = parsed ? rules.coursesContextBlock(parsed) : null;
            }
        } catch (_) { block = null; }
        if (raw && !block) console.warn(`[Erica] Course context from the ${from} ignored: not a valid Courses context`);
        this._coursesContext = block ? { block, mode: parsed.mode, from, at: Date.now() } : null;
        if (block) console.log(`[Erica] Course context from the ${from} (${parsed.mode}, ${block.length} chars) held for the model`);
        return this._coursesContext;
    }

    // The context a message the learner sends now goes with: the latest one,
    // for _coursesContextTtlMs (30 min). After that, or a cleared
    // conversation, the tab is a plain coach again.
    _currentCoursesContext() {
        const ctx = this._coursesContext;
        const ttl = this._coursesContextTtlMs || 30 * 60 * 1000;
        if (ctx && Date.now() - ctx.at > ttl) {
            console.log(`[Erica] Course context (${ctx.mode}) retired after ${Math.round(ttl / 60000)} min`);
            this._coursesContext = null;
            return null;
        }
        return ctx;
    }

    // A course context goes into a model session as a system item, just
    // before the question it came with (sendTextMessage), or after the
    // history replay of a new session (_flushHostEvents), so a reconnect
    // keeps it. Each question carries its own (a queued one keeps the one it
    // was asked with), and a session gets it again only when it changes.
    // While a Live tool call holds the question, the context is held with it,
    // so the reply still being written is not shaped by it. Never
    // this.messages, never saved history, never a bubble.
    _injectCoursesContext(ctx = this._currentCoursesContext()) {
        if (!ctx || !ctx.block || !this.pc) return;
        const given = this._coursesContextGiven;
        if (given && given.pc === this.pc && given.ctx === ctx) return;
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
        const type = this.voiceApiMode === 'live' ? 'response.item.create' : 'conversation.item.create';
        const message = { type, item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: ctx.block }] } };
        let ok;
        if (this.voiceApiMode === 'live' && this._liveBusy()) {
            if (!this._liveHeldItems) this._liveHeldItems = [];
            this._liveHeldItems.push(message);
            ok = true;
        } else {
            ok = this.sendMessage(message);
        }
        if (ok) this._coursesContextGiven = { pc: this.pc, ctx };
        (ok ? console.log : console.warn)(`[Erica] 🎓 Course context (${ctx.mode}) ${ok ? 'given to' : 'NOT sent to'} the ${this.voiceApiMode} session`);
    }

    setupTuningMessaging() {
        if (!this.tuningEnabled) return;
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

        window.addEventListener('message', (event) => {
            try {
                if (!this.isAllowedTuningOrigin(event.origin)) return;
                const data = event.data;
                if (!data || typeof data !== 'object') return;

                // Token gate: same-origin (simulator/admin embedding its own
                // iframe on Railway or awav) can skip, since anyone with a page
                // on that origin already controls the coach. Every other
                // trusted origin MUST present the shared token — a forwarded
                // demo link becomes usable only if the receiver has the token.
                const sameOrigin = event.origin === window.location.origin;
                if (!sameOrigin) {
                    if (!this.tuningToken || data.token !== this.tuningToken) {
                        return;
                    }
                }

                if (data.type === 'erica-request-tuning-state') {
                    const persona = this.getEffectiveVoiceProfile() || this.currentVoiceProfile || null;
                    const payload = {
                        companionId: persona ? (persona.companionId || persona.id || null) : null,
                        openaiVoice: persona ? (persona.openaiVoice || null) : (this.selectedVoice || null),
                        character: persona ? (persona.character || '') : '',
                        label: persona ? (persona.label || '') : '',
                        userFacingContext: persona ? (persona.userFacingContext || '') : '',
                        coachingStyle: persona && typeof persona.coachingStyle === 'object' && persona.coachingStyle ? persona.coachingStyle : {},
                        voiceProfile: persona && typeof persona.voiceProfile === 'object' && persona.voiceProfile ? persona.voiceProfile : {},
                        agentGuidance: persona ? (persona.agentGuidance || '') : '',
                        behavioralGuardrails: persona && Array.isArray(persona.behavioralGuardrails) ? persona.behavioralGuardrails : [],
                        conversationStyle: persona && Array.isArray(persona.conversationStyle) ? persona.conversationStyle : [],
                        customInstructions: (this.preparationOverrides && typeof this.preparationOverrides.customInstructions === 'string')
                            ? this.preparationOverrides.customInstructions
                            : (this.customInstructions || ''),
                        openingLinePrompt: (this.preparationOverrides && typeof this.preparationOverrides.openingLinePrompt === 'string')
                            ? this.preparationOverrides.openingLinePrompt
                            : (this.openingLinePrompt || '')
                    };
                    event.source?.postMessage({ type: 'erica-tuning-state', payload }, event.origin);
                    return;
                }

                if (data.type === 'erica-apply-overrides') {
                    console.log('[Erica][TUNE] Received erica-apply-overrides', {
                        origin: event.origin,
                        hasToken: !!data.token,
                        hasPayload: !!data.payload
                    });
                    const payload = data.payload || {};
                    const companionPatch = payload.companionPatch || {};
                    const prepPatch = payload.preparationPatch || {};

                    // Validate minimal shapes
                    const nextBehaviorOverrides = {};
                    if (typeof companionPatch.agentGuidance === 'string') nextBehaviorOverrides.agentGuidance = companionPatch.agentGuidance;
                    if (typeof companionPatch.character === 'string') nextBehaviorOverrides.character = companionPatch.character;
                    if (typeof companionPatch.label === 'string') nextBehaviorOverrides.label = companionPatch.label;
                    if (typeof companionPatch.userFacingContext === 'string') nextBehaviorOverrides.userFacingContext = companionPatch.userFacingContext;
                    if (companionPatch.coachingStyle && typeof companionPatch.coachingStyle === 'object' && !Array.isArray(companionPatch.coachingStyle)) {
                        nextBehaviorOverrides.coachingStyle = companionPatch.coachingStyle;
                    }
                    if (companionPatch.voiceProfile && typeof companionPatch.voiceProfile === 'object' && !Array.isArray(companionPatch.voiceProfile)) {
                        nextBehaviorOverrides.voiceProfile = companionPatch.voiceProfile;
                    }
                    if (Array.isArray(companionPatch.behavioralGuardrails)) nextBehaviorOverrides.behavioralGuardrails = companionPatch.behavioralGuardrails;
                    if (Array.isArray(companionPatch.conversationStyle)) nextBehaviorOverrides.conversationStyle = companionPatch.conversationStyle;
                    this.behaviorOverrides = nextBehaviorOverrides;

                    const nextPrepOverrides = {};
                    if (typeof prepPatch.customInstructions === 'string') nextPrepOverrides.customInstructions = prepPatch.customInstructions;
                    if (typeof prepPatch.openingLinePrompt === 'string') nextPrepOverrides.openingLinePrompt = prepPatch.openingLinePrompt;
                    this.preparationOverrides = nextPrepOverrides;

                    // Apply immediately to current in-memory fields too (so UI + next rebuild uses them)
                    if (typeof nextPrepOverrides.customInstructions === 'string') {
                        this.customInstructions = nextPrepOverrides.customInstructions;
                    }
                    if (typeof nextPrepOverrides.openingLinePrompt === 'string') {
                        this.openingLinePrompt = nextPrepOverrides.openingLinePrompt;
                        // Allow the tuned opening line to fire again if desired (only if no history)
                        this.openingLineSent = false;
                    }

                    // Push a new session.update right away (if connected)
                    this.configureSession();

                    const sentOk = !!this.lastSessionConfig?.sentOk;
                    const readyState = this.dataChannel?.readyState;
                    const err =
                        sentOk ? null :
                            (!this.dataChannel ? 'DataChannel not created yet' :
                                (readyState !== 'open' ? `DataChannel not open (state=${readyState})` : 'Unknown send failure'));

                    console.log('[Erica][TUNE] Overrides applied', {
                        sentOk,
                        readyState,
                        agentGuidanceLen: typeof nextBehaviorOverrides.agentGuidance === 'string' ? nextBehaviorOverrides.agentGuidance.length : 0,
                        guardrailsCount: Array.isArray(nextBehaviorOverrides.behavioralGuardrails) ? nextBehaviorOverrides.behavioralGuardrails.length : 0,
                        conversationStyleCount: Array.isArray(nextBehaviorOverrides.conversationStyle) ? nextBehaviorOverrides.conversationStyle.length : 0,
                        customInstructionsLen: typeof this.customInstructions === 'string' ? this.customInstructions.length : 0,
                        openingLinePromptLen: typeof this.openingLinePrompt === 'string' ? this.openingLinePrompt.length : 0
                    });

                    event.source?.postMessage(
                        { type: 'erica-overrides-applied', ok: sentOk, error: err },
                        event.origin
                    );
                    return;
                }
            } catch (err) {
                try {
                    event.source?.postMessage({ type: 'erica-overrides-applied', ok: false, error: err?.message || String(err) }, event.origin);
                } catch (_) { }
            }
        });
    }

    getEffectiveVoiceProfile() {
        if (!this.currentVoiceProfile) return null;
        if (!this.behaviorOverrides && !this.styleOverride) return this.currentVoiceProfile;
        // The in-chat Navigator's style (see _applyInferredStyle) replaces the
        // coaching fields only; who the coach is stays.
        const style = this.styleOverride ? Object.fromEntries(Object.entries(this.styleOverride).filter(([k, v]) => k !== 'styleId' && v !== undefined && v !== null)) : {};
        return {
            ...this.currentVoiceProfile,
            ...(this.behaviorOverrides || {}),
            ...style
        };
    }

    dlog(...args) {
        if (this.debugEnabled) {
            console.log(...args);
        }
    }

    sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    // NEW-3 (QA retest, 10 Nov 2026). The server remembers which ids were
    // prepared from which address in memory (#64, #74). Every deploy or
    // restart forgets that, and so does a new address (a phone moving from
    // Wi-Fi to mobile data). Until the page was reloaded, the open coach then
    // got 403 on history, settings, notes, activity and its own search. Now
    // such a refusal makes one quiet bind-only preparation, and the refused
    // call is sent again, once.
    async _notPreparedRefusal(res, inBody = false) {
        if (!res || typeof res.clone !== 'function') return false;
        if (res.status !== 403 && !(inBody && res.ok)) return false;
        const body = await res.clone().json().catch(() => null);
        if (!body) return false;
        return res.status === 403 ? body.reason === 'not_prepared_from_this_address' : body.userDataRefused === 'not_prepared_from_this_address';
    }

    /** One bind-only preparation shared by every refused call; true when the address is bound again. */
    _rebindPreparation(sentAt) {
        // Refused because it was sent before the last re-preparation landed: just repeat it.
        if (this._rebindOk && this._rebindDoneAt && sentAt < this._rebindDoneAt) return Promise.resolve(true);
        if (this._rebindInFlight) return this._rebindInFlight;
        // Prepared again less than a minute ago and refused anyway: the server
        // does not see the address it bound (another replica, an address that
        // keeps changing). Do not loop; say so.
        if (this._rebindDoneAt && Date.now() - this._rebindDoneAt < 60000) {
            console.warn('[Erica] 🔗 Still refused right after preparing again — this call stays refused');
            return Promise.resolve(false);
        }
        // The same identity the refused calls send (settings, notes), so the
        // binding is made for exactly the ids that were refused.
        const ident = this._coachIdentity();
        if (!ident.userId && !ident.objectId) return Promise.resolve(false);
        this._rebindInFlight = fetch(this.apiUrl('/api/erica-preparation'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                caller: new URLSearchParams(window.location.search).get('caller') || 'app',
                bindOnly: true,
                ...ident
            })
        })
            .then((r) => {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                console.log('[Erica] 🔗 Prepared again after a "not prepared from this address" refusal (server restart or new address); repeating the call');
                return true;
            })
            .catch((e) => {
                console.warn('[Erica] 🔗 Could NOT prepare again — the refused call stays refused:', e?.message || e);
                return false;
            })
            .then((ok) => {
                this._rebindOk = ok;
                this._rebindDoneAt = Date.now();
                this._rebindInFlight = null;
                return ok;
            });
        return this._rebindInFlight;
    }

    /** send() once; on a "not prepared from this address" refusal, prepare again and send() once more. */
    async _withRebind(send, { inBody = false } = {}) {
        const sentAt = Date.now();
        const res = await send();
        if (!(await this._notPreparedRefusal(res, inBody))) return res;
        if (!(await this._rebindPreparation(sentAt))) return res;
        return send();
    }

    /** fetch() for the person's own data (settings, notes, activity): repairs a lost binding once. */
    memberFetch(url, options) {
        return this._withRebind(() => fetch(url, options));
    }

    /**
     * Fetch helper that retries on HTTP 429 using exponential backoff + jitter.
     * This is important for Wix Functions which may throttle bursty traffic.
     * A "not prepared from this address" refusal is repaired once (_withRebind).
     */
    async fetchWithBackoff(url, options, { label = 'request', retries = 4 } = {}) {
        let attempt = 0;
        while (true) {
            attempt++;
            const res = await this._withRebind(() => fetch(url, options));

            if (res.status !== 429 || attempt > retries) {
                return res;
            }

            const ra = res.headers?.get ? res.headers.get('retry-after') : null;
            const retryAfterMs =
                ra && !Number.isNaN(Number(ra)) ? Math.max(500, Number(ra) * 1000) : 0;

            const backoffMs =
                retryAfterMs ||
                Math.min(12000, 800 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 400);

            console.warn(`[Erica] ${label} got 429, retrying`, { attempt, backoffMs });
            await this.sleep(backoffMs);
        }
    }

    detectBasePath() {
        // Get the pathname (e.g., "/erica/" or "/" or "/erica/index.html")
        const pathname = window.location.pathname;

        // Remove filename if present (e.g., "index.html")
        let basePath = pathname.replace(/\/[^/]*\.(html|htm)$/, '');

        // If pathname ends with just "/", keep it
        // Otherwise, ensure it ends with "/"
        if (!basePath.endsWith('/')) {
            basePath = basePath + '/';
        }

        // If we're at root, basePath should be "/"
        if (basePath === '//') {
            basePath = '/';
        }

        return basePath;
    }

    apiUrl(path) {
        // Prevent double-prefixing if path already contains basePath
        if (path.startsWith(this.basePath)) {
            return path;
        }
        // Also check if basePath is just "/" to avoid issues, though logic below handles it.
        // If basePath is "/agentErica/" and path is "/agentErica/companions/...", return path.

        // Remove leading slash from path if present, then combine with basePath
        const cleanPath = path.startsWith('/') ? path.substring(1) : path;
        const fullUrl = `${this.basePath}${cleanPath}`;

        // Log for debugging route issues
        if (path.includes('search')) {
            console.log('[Erica] 🔍 apiUrl constructed:', {
                inputPath: path,
                cleanPath: cleanPath,
                basePath: this.basePath,
                fullUrl: fullUrl,
                absoluteUrl: window.location.origin + fullUrl
            });
        }
        return fullUrl;
    }

    async loadVoiceProfiles() {
        try {
            const response = await fetch(this.apiUrl('voiceProfiles.json'));
            if (response.ok) {
                const data = await response.json();
                console.log('[Erica] Voice profiles loaded successfully');

                // Normalize array structure (new schema)
                const profilesArray = Array.isArray(data) ? data : [];
                this.voiceProfilesArray = profilesArray;
                this.voiceProfilesByVoice = {}; // voice -> [profiles]
                this.voiceProfilesById = {};    // id/companionId/character -> profile

                profilesArray.forEach((entry) => {
                    if (!entry || !entry.configuration) return;
                    const cfg = entry.configuration;
                    const companionId = (entry.companionId || cfg.id || cfg.character || '').toLowerCase();
                    const openaiVoice = (cfg.openaiVoice || '').toLowerCase();

                    // store original configuration augmented with companionId
                    const normalized = { ...cfg, companionId: entry.companionId || cfg.id || cfg.character };
                    if (openaiVoice) {
                        if (!this.voiceProfilesByVoice[openaiVoice]) this.voiceProfilesByVoice[openaiVoice] = [];
                        this.voiceProfilesByVoice[openaiVoice].push(normalized);
                    }
                    if (companionId) this.voiceProfilesById[companionId] = normalized;
                    const idKey = (cfg.id || '').toLowerCase();
                    if (idKey) this.voiceProfilesById[idKey] = normalized;
                    const charKey = (cfg.character || '').toLowerCase();
                    if (charKey) this.voiceProfilesById[charKey] = normalized;
                });

                // Set default profile (Erica - marin voice)
                this.currentVoiceProfile = (this.voiceProfilesByVoice['marin'] && this.voiceProfilesByVoice['marin'][0]) || null;
                // Backward compatibility reference
                this.voiceProfiles = this.voiceProfilesByVoice;
                this.updateVoiceProfile('marin');
                // Ensure UI (status, panel) reflect default profile once data is loaded
                if (!this.applyUrlCoachSelection() && !this._urlCoachInvalid) {
                    // No URL coach — use default (marin)
                    if (this.voiceMenuItems && this.voiceMenuItems.length > 0) {
                        const defaultItem = this.voiceMenuItems.find(item => item.getAttribute('data-voice') === 'marin');
                        this.setSelectedVoice(
                            'marin',
                            defaultItem ? defaultItem.getAttribute('data-thumb') : null,
                            defaultItem ? defaultItem.getAttribute('data-character') : null
                        );
                    } else {
                        this.populateAgentDetailsPanel();
                    }
                }
                // Play idle video for selected voice
                if (this.currentVoiceProfile) {
                    this.updateCurrentVoiceVideo('idle');
                }
            } else {
                console.warn('[Erica] Failed to load voice profiles:', response.status);
            }
        } catch (error) {
            console.error('[Erica] Error loading voice profiles:', error);
        }
    }

    updateVoiceProfile(openaiVoice) {
        // Normalize maps if needed
        if (!this.voiceProfilesByVoice && this.voiceProfilesArray) {
            this.voiceProfilesByVoice = {}; // voice -> [profiles]
            this.voiceProfilesById = {};    // id/companionId/character -> profile
            this.voiceProfilesArray.forEach((entry) => {
                const cfg = entry?.configuration;
                if (!cfg) return;
                const voiceKey = (cfg.openaiVoice || '').toLowerCase();
                const companionId = (entry.companionId || cfg.id || cfg.character || '').toLowerCase();
                const normalized = { ...cfg, companionId: entry.companionId || cfg.id || cfg.character };
                if (voiceKey) {
                    if (!this.voiceProfilesByVoice[voiceKey]) this.voiceProfilesByVoice[voiceKey] = [];
                    this.voiceProfilesByVoice[voiceKey].push(normalized);
                }
                if (companionId) this.voiceProfilesById[companionId] = normalized;
                const idKey = (cfg.id || '').toLowerCase();
                if (idKey) this.voiceProfilesById[idKey] = normalized;
                const charKey = (cfg.character || '').toLowerCase();
                if (charKey) this.voiceProfilesById[charKey] = normalized;
            });
        }

        const key = openaiVoice ? openaiVoice.toLowerCase() : null;
        // Prefer explicit companion selection (prevents merging coaches that share the same voice)
        const selectedIdKey = this.selectedCompanionId ? String(this.selectedCompanionId).toLowerCase() : null;
        const bySelectedId =
            selectedIdKey && this.voiceProfilesById && this.voiceProfilesById[selectedIdKey]
                ? this.voiceProfilesById[selectedIdKey]
                : null;

        const byId =
            (key && this.voiceProfilesById && this.voiceProfilesById[key]) || null;

        const byVoiceArr =
            (key && this.voiceProfilesByVoice && Array.isArray(this.voiceProfilesByVoice[key]))
                ? this.voiceProfilesByVoice[key]
                : null;

        const profile = bySelectedId || byId || (byVoiceArr ? byVoiceArr[0] : null);

        if (!profile) {
            console.warn('[Erica] Voice profile not found for voice:', openaiVoice);
            return;
        }

        this.currentVoiceProfile = profile;
        // console.log('[Erica] Updated voice profile:', profile.character || profile.companionId || 'unknown');

        // The name this person gave this coach (their settings, on the server).
        // Profiles are rebuilt from every preparation (each connect), so the
        // name is put back here, not only when it was set.
        const storedName = this._customNameFor ? this._customNameFor(this._currentCompanionId()) : null;
        if (storedName) {
            if (!this.currentVoiceProfile._baseName) this.currentVoiceProfile._baseName = this.currentVoiceProfile.character;
            this.currentVoiceProfile.character = String(storedName);
        }

        // Load saved voice speed from localStorage if available
        /* try {
            const key = this.getVoiceSpeedStorageKey();
            const savedSpeed = window.localStorage?.getItem(key);
            if (savedSpeed) {
                this.currentVoiceProfile.voiceSpeed = this.normalizeSpeedValue(savedSpeed);
            }
        } catch (_) { } */

        // Ensure we keep a thumb URL even if the header avatar DOM is removed in the new UI
        const resolvedThumb = this.resolveCompanionThumb(profile);
        if (resolvedThumb) {
            this.currentVoiceThumbUrl = resolvedThumb;
            if (this.currentVoiceThumb) {
                this.currentVoiceThumb.src = resolvedThumb;
                this.currentVoiceThumb.alt =
                    profile.character || profile.label || profile.id || openaiVoice || 'Coach';
            }
        }
        this._announcePersonaToHost();

        // Update voice style instructions
        this.voiceStyleInstructions = this.buildVoiceStyleInstructions();

        // Update persona context
        this.personaContext = this.currentVoiceProfile.userFacingContext || '';

        // Update session configuration
        this.configureSession();

        // Update UI elements (including coach type text)
        this.populateAgentDetailsPanel();
    }

    buildVoiceStyleInstructions(personaOverride = null) {
        const persona = personaOverride || this.getEffectiveVoiceProfile() || this.currentVoiceProfile;
        if (!persona) {
            return '';
        }

        let instructions = '';

        // Persona label / role
        if (persona.label) {
            instructions += `\n\nPersona Label: ${persona.label}`;
        }

        // Add coaching style information
        if (persona.coachingStyle) {
            const cs = persona.coachingStyle;
            const primary = cs.primaryObjective || cs.type || '';
            const desc = cs.description || '';
            const strengths = cs.strengths || '';
            const limits = cs.limits || '';
            instructions += `\n\nCoaching Style: ${primary}${desc ? `\n${desc}` : ''}${strengths ? `\nStrengths: ${strengths}` : ''}${limits ? `\nLimits: ${limits}` : ''}`;
        }

        // Add agent guidance (most important for behavior)
        if (persona.agentGuidance) {
            instructions += `\n\n${persona.agentGuidance}`;
        }

        // Add behavioral guardrails
        if (Array.isArray(persona.behavioralGuardrails) && persona.behavioralGuardrails.length > 0) {
            instructions += `\n\nBehavioral Guardrails (follow strictly):`;
            persona.behavioralGuardrails.forEach((g) => {
                const parts = [];
                if (g.priority) parts.push(`priority: ${g.priority}`);
                if (g.type) parts.push(`type: ${g.type}`);
                if (g.condition) parts.push(`condition: ${g.condition}`);
                if (g.trigger) parts.push(`trigger: ${g.trigger}`);
                const meta = parts.length ? ` [${parts.join(', ')}]` : '';
                instructions += `\n- ${g.directive || g.id || ''}${meta}`;
            });
        }

        // Add conversation style examples
        if (persona.conversationStyle && Array.isArray(persona.conversationStyle) && persona.conversationStyle.length > 0) {
            instructions += `\n\nExample conversation approaches:`;
            persona.conversationStyle.forEach((style) => {
                instructions += `\n- ${style}`;
            });
        }

        // Determine pacing instruction from UI selection
        let pacingOverride = null;
        let pausesOverride = null;
        if (persona.voiceSpeed) {
            const s = String(persona.voiceSpeed).toLowerCase().trim();
            if (s === 'slow') {
                pacingOverride = "Very Slow. Speak deliberately and slowly, like a thoughtful teacher.";
                pausesOverride = "Long, distinct pauses between every sentence.";
            } else if (s === 'fast') {
                pacingOverride = "Very Fast. Speak rapidly and energetically.";
                pausesOverride = "Minimal to no pauses. Keep the flow continuous.";
            } else {
                pacingOverride = "Normal conversational pace.";
            }
        }

        // Add voice profile (affect, tone, pacing, etc.)
        if (persona.voiceProfile) {
            const vp = persona.voiceProfile;
            // Use explicit speed setting if available, otherwise fallback to profile default
            const effectivePacing = pacingOverride || vp.pacing;
            const effectivePauses = pausesOverride || vp.pauses;

            // Fix 4: Strip any XML/SSML-like tags that may leak into voice profile values
            // (e.g., Emma's config had raw <voice tone="..."> tags that appeared in user-visible output)
            const sanitize = (s) => typeof s === 'string' ? s.replace(/<[^>]+>/g, '').trim() : (s || '');

            instructions += `\n\nVoice Style Guidelines:
- Voice Affect: ${sanitize(vp.affect)}
- Tone: ${sanitize(vp.tone)}
- Pacing: ${sanitize(effectivePacing)}
- Emotion: ${sanitize(vp.emotion)}
- Pronunciation: ${sanitize(vp.pronunciation)}
- Pauses: ${sanitize(effectivePauses)}`;
        } else if (pacingOverride) {
            instructions += `\n\nPacing Guidelines: ${pacingOverride}\nPauses: ${pausesOverride || 'Natural'}`;
        }

        instructions += `\n\nEmbody this coaching style and voice in all your responses.`;

        return instructions;
    }

    /**
     * Load saved session state from localStorage
     */
    loadSavedState() {
        if (!this.stateManager) {
            return null;
        }

        const state = this.stateManager.loadSessionState();
        if (!state) {
            return null;
        }

        // console.log('[Erica] Restoring saved session state');

        // Restore selected coach and update UI (signed-in only: a guest's state keeps none)
        if (state.selectedCoach && (state.selectedCoach.companionId || state.selectedCoach.voice)) {
            // Restore the explicit choice flag from saved state
            // Legacy states (before flag was added) have companionId but no userChoseCoach —
            // if they have a companionId, they DID choose (it was just saved in the old format)
            this._userExplicitlySelectedCoach = !!state.userChoseCoach || !!state.selectedCoach.companionId;
            // Call setSelectedVoice to properly update all UI elements
            this.setSelectedVoice(
                state.selectedCoach.voice || 'marin',
                state.selectedCoach.thumb || null,
                state.selectedCoach.name || 'Coach',
                state.selectedCoach.companionId || null,
                true // skipSave: prevent overwriting mode during restoration
            );
        }

        // Restore conversation history if available
        if (state.conversationHistory && Array.isArray(state.conversationHistory)) {
            this.restoreConversationHistory(state.conversationHistory);
        }

        // A content close and the safety card belong to this conversation:
        // a reload keeps the blocked messages out of session.input and puts
        // the card back where it was (once).
        this._contentClosed = state.contentClosed && Array.isArray(state.contentClosed.keys) ? state.contentClosed : null;
        this._safetyCard = state.safetyCard && typeof state.safetyCard === 'object' ? state.safetyCard : null;
        this._restoreSafetyCard();

        return state;
    }

    /**
     * Save current session state to localStorage
     */
    saveCurrentState(mode = 'chat') {
        if (!this.stateManager) {
            return;
        }

        // A guest's coach choice is never kept on the device (Eric,
        // 2026-09-29): it lives on the server for the visit instead.
        const signedIn = !!(this.getUserIdFromURL && this.getUserIdFromURL());
        const state = {
            mode: mode,
            userChoseCoach: signedIn ? (this._userExplicitlySelectedCoach || false) : false,
            selectedCoach: signedIn ? {
                companionId: this.selectedCompanionId,
                voice: this.selectedVoice,
                name: this.currentVoiceProfile?.character || this.currentVoiceProfile?.id || 'Coach',
                thumb: this.currentVoiceThumbUrl
            } : {},
            conversationHistory: this.getConversationHistory(),
            userId: this.getUserIdFromURL(),
            contentClosed: this._contentClosed || null,
            safetyCard: this._safetyCard || null
        };

        if (signedIn && this.currentVoiceThumbUrl && !this.currentVoiceThumbUrl.startsWith('http')) {
            // Ensure absolute URL for live server persistence
            // This handles relative paths like /companions/foo.png or companions/foo.png
            try {
                if (typeof this.apiUrl === 'function') {
                    // apiUrl returns path-absolute (e.g. /agenterica/companions/...), so we prepend origin
                    const path = this.apiUrl(this.currentVoiceThumbUrl);
                    state.selectedCoach.thumb = new URL(path, window.location.origin).href;
                } else {
                    state.selectedCoach.thumb = new URL(this.currentVoiceThumbUrl, window.location.origin).href;
                }
            } catch (_) {
                // validation fallback
                state.selectedCoach.thumb = this.currentVoiceThumbUrl;
            }
        }

        this.stateManager.saveSessionState(state);
    }

    /**
     * Determine if coach selection should be shown
     */
    shouldShowCoachSelection() {
        // v3 UX default: open directly on chat with Erica ("Supportive" / marin)
        // as the default coach. The coach picker is NOT shown at boot anymore;
        // users open it via the "Switch Coaching Style" menu item or the
        // back-to-list button whenever they want to change coach.
        //
        // Two escape hatches keep the old flow reachable:
        //  1. Invalid URL coach — fall back to picker so user can choose manually
        //  2. Explicit URL flag ?picker=1 (or ?showPicker=1) — opt back in

        if (this._urlCoachInvalid) return true;

        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get('picker') === '1' || params.get('showPicker') === '1') return true;
        } catch (_) { /* URL parsing failure is non-fatal */ }

        return false;
    }

    /**
     * Determine if the AI Navigator quiz should be shown.
     * v3 UX default: skip the multi-question quiz. Chat with Erica opens
     * directly. The quiz is still available via ?nav=1 URL flag for anyone
     * who wants the guided coach discovery.
     */
    shouldShowNavigator() {
        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get('nav') === '1' || params.get('navigator') === '1') return true;
        } catch (_) { /* URL parsing failure is non-fatal */ }
        return false;
    }

    /**
     * Show the AI Navigator quiz, then render coach list with results.
     */
    _showNavigator(companionsList) {
        const voiceMenuScroll = document.getElementById('voiceMenuScroll');
        if (!voiceMenuScroll) {
            // Fallback: no scroll container, just render coach list
            this.renderCoachList(companionsList);
            return;
        }

        // Hide the default header, coach list, and input bar while navigator is showing
        const header = document.getElementById('coachListHeader');
        if (header) header.style.display = 'none';
        const coachList = document.getElementById('coachList');
        if (coachList) coachList.style.display = 'none';
        const inputWrapper = document.getElementById('inputWrapper');
        if (inputWrapper) inputWrapper.style.display = 'none';

        const nav = new EricaNavigator(voiceMenuScroll, {
            onComplete: (result) => {
                this.navigatorTags = result.tags || null;
                console.log('[Erica] Navigator completed:', result);
                if (coachList) coachList.style.display = '';
                if (inputWrapper) inputWrapper.style.display = '';
                this.renderCoachList(companionsList, result);
            },
            onSkip: () => {
                console.log('[Erica] Navigator skipped');
                if (header) header.style.display = '';
                if (coachList) coachList.style.display = '';
                if (inputWrapper) inputWrapper.style.display = '';
                this.renderCoachList(companionsList);
            },
            trackEvent: (name, props) => {
                if (typeof this.trackCoachEvent === 'function') {
                    this.trackCoachEvent(name, props);
                }
            }
        });

        nav.load().then(() => {
            nav.show();
        }).catch(err => {
            console.warn('[Erica] Navigator failed to load, showing coach list:', err);
            if (header) header.style.display = '';
            this.renderCoachList(companionsList);
        });
    }

    async _resolveVoiceApiMode() {
        if (this.voiceApiMode) return this.voiceApiMode;
        if (!this._voiceApiModePromise) {
            this._voiceApiModePromise = (async () => {
                try {
                    const modeRes = await fetch(this.apiUrl('/api/voice-mode'));
                    const modeJson = modeRes.ok ? await modeRes.json() : {};
                    this.voiceApiMode = modeJson.mode === 'live' ? 'live' : 'realtime';
                    // #40: when a Live connection ends (the server backs these up).
                    this._liveLimits = {
                        maxMin: Number(modeJson.liveMaxSessionMin) > 0 ? Number(modeJson.liveMaxSessionMin) : 30,
                        idleMin: Number(modeJson.liveIdleCutMin) > 0 ? Number(modeJson.liveIdleCutMin) : 10,
                    };
                    // #40 step 2: the on-device speech gate for GPT-Live calls.
                    this._speechGateCfg = modeJson.speechGate && typeof modeJson.speechGate === 'object' ? modeJson.speechGate : null;
                } catch (_) {
                    this.voiceApiMode = 'realtime';
                }
                console.log('[Erica] Voice API mode:', this.voiceApiMode);
                return this.voiceApiMode;
            })();
        }
        return this._voiceApiModePromise;
    }

    async autoConnect() {
        // SECURITY: Never fetch or store long-lived OpenAI API keys in the browser.
        // The server-side proxy holds the OpenAI key and negotiates Realtime.
        try {
            setTimeout(async () => {
                // Avoid storms if multiple instances exist or connect is already running.
                if (this.isConnected || this.isConnecting) return;
                // When a URL coach is specified, fire the opening line; otherwise preload silently.
                const skipOpeningLine = !this.getUrlCoach();
                // GPT-Live bills 15 s for every session it opens, and an idle open tab
                // gets its session dropped and re-opened every ~4.5 min: a silent
                // preload costs ~$0.17/h per open tab for nothing. It connects on the
                // first call click (toggleMicTrack) or typed message (sendTextMessage)
                // instead. Realtime bills nothing while idle, so it still preloads.
                if (skipOpeningLine && await this._resolveVoiceApiMode() === 'live') {
                    if (this.isConnected || this.isConnecting) return;
                    this._liveStandby = true;
                    console.log('[Erica] Live: no session on page load — connects on the first call or message');
                    this._postConnectionState();
                    // What costs nothing still happens now: the preparation (persona,
                    // starter pills, bundled history) — and it warms the caches the
                    // first connect() reads.
                    const prepIdentifier = this.getUserIdFromURL() || this.getEmailFromURL() || null;
                    const standbyReady = this.fetchEricaPreparation(prepIdentifier)
                        // The card, name and style this person has: shown in the
                        // header now, not only once a session opens.
                        .then(() => this._loadVoiceCards()).then(() => this._applyStoredCoachSettings())
                        .catch((e) => console.warn('[Erica] Live standby: preparation prefetch failed —', e?.message || e));
                    this._askUrlQuestionOnStandby(standbyReady);
                    // Same for the host's report cache: ask once now, so the first
                    // connect doesn't wait out the timeout on pages that never answer.
                    this.requestReportContextFromParent().then((ctx) => {
                        if (!ctx) this._reportContextUnanswered = true;
                    }).catch(() => { });
                    // TT-2239: the app sends a question from its Quizzes, Report and
                    // Well-being screens only after the coach says 'ericaConnected'.
                    // Standby takes a message (it opens the session itself), so the
                    // app hears 'ready' once the preparation is in, or after 3 s.
                    Promise.race([standbyReady, new Promise((resolve) => setTimeout(resolve, 3000))])
                        .then(() => { if (this._liveStandby || this.isConnected) this._reportBridgeReady(true); });
                    return;
                }
                this.connect({ skipOpeningLine }).catch(() => { });
            }, 500);
        } catch (_) {
            // Silently fail
        }
    }

    // A question in the URL (?question=...: the site's and marketing's Ask links)
    // was read only by connect(), and a Live page in standby never calls it
    // before the first message: nothing was sent, nothing was answered. In
    // standby the question goes the way a typed one does (it opens the
    // session), once the preparation is in, or sits in the composer when the
    // link says autosubmit=n. The mobile app does not use this path: it waits
    // for 'ericaConnected' and then sends the text by script (_reportBridgeReady).
    _askUrlQuestionOnStandby(ready) {
        const question = !this._urlQuestionSent ? this.getUrlQuestion() : null;
        if (!question) return;
        this._urlQuestionSent = true;
        this.openingLineSent = true; // the question starts the conversation, as in connect()
        Promise.resolve(ready).then(() => {
            if (this.getUrlAutoSubmit()) {
                console.log('[Erica] Live standby: sending the URL question:', question);
                this.sendTextMessage(question, null, { coursesContext: this._linkCoursesContext });
            } else {
                console.log('[Erica] Live standby: placing the URL question in the input (autosubmit=n):', question);
                if (this.textInput) {
                    this.textInput.value = question;
                    this.updateTextButtonVisibility();
                }
            }
        });
    }

    flushPendingBotMessages(insertAfterMessage) {
        if (!insertAfterMessage || this.pendingBotMessages.length === 0) {
            return;
        }

        // Temporarily set the last finalized user message for insertion ordering
        this.lastFinalizedUserMessage = insertAfterMessage;

        // Drain the queue in order
        const pending = [...this.pendingBotMessages];
        this.pendingBotMessages = [];

        pending.forEach(msg => {
            this.updateBotMessage(msg.id, msg.text, msg.isFinal, msg.timestamp);
        });
    }

    getConversationHistory() {
        // Get all messages sorted by timestamp and sequence
        const sorted = [...this.messages].sort((a, b) => {
            if (a.timestamp !== b.timestamp) {
                return a.timestamp - b.timestamp;
            }
            return a.seq - b.seq;
        });

        // Format for database storage
        return sorted.map(msg => ({
            id: msg.id,
            role: msg.role === 'bot' ? 'assistant' : (msg.role === 'system' ? 'system' : 'user'),
            content: msg.text || '',
            timestamp: msg.timestamp,
            isFinal: msg.final || false,
            companionId: msg.companionId || null,
            companionThumb: msg.companionThumb || null,
            inputType: msg.inputType || null,   // 'voice' | 'text' | null
            // Name and kind only: a photo's image is never stored (history
            // syncs on every final message; data URLs would bloat it). On
            // restore the bubble shows an explicit "not kept" placeholder.
            ...(Array.isArray(msg.attachments) && msg.attachments.length
                ? { attachments: msg.attachments.map(({ kind, name }) => ({ kind, name })) }
                : {})
        }));
    }

    logConversationHistory() {
        const history = this.getConversationHistory();
        this.dlog('[Conversation History]', JSON.stringify(history, null, 2));
        // Check for summarization if enabled
        this._checkHistorySummarization();
    }

    async _checkHistorySummarization() {
        // Thresholds
        const TRIGGER_COUNT = 200;
        const KEEP_RECENT = 150;

        if (this.isSummarizing) return;

        // Use this.messages as source of truth
        if (!this.messages || this.messages.length < TRIGGER_COUNT) return;

        console.log('[Erica] 🧹 History summarization triggered. Count:', this.messages.length);
        this.isSummarizing = true;

        try {
            // Sort to ensure we slice correctly
            const sortedMessages = [...this.messages].sort((a, b) => {
                if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
                return a.seq - b.seq;
            });

            // Identify chunks
            const splitIndex = sortedMessages.length - KEEP_RECENT;
            if (splitIndex <= 0) {
                this.isSummarizing = false;
                return;
            }

            const messagesToSummarize = sortedMessages.slice(0, splitIndex); // Oldest
            const recentMessages = sortedMessages.slice(splitIndex); // Newest

            console.log(`[Erica] Summarizing first ${messagesToSummarize.length} messages, keeping last ${recentMessages.length}.`);

            // Format for API
            const apiMessages = messagesToSummarize.map(m => ({
                role: m.role === 'bot' ? 'assistant' : (m.role === 'system' ? 'system' : 'user'),
                content: m.text || ''
            }));

            const summary = await this._fetchSummary(apiMessages);

            if (summary) {
                // Create summary message object
                const summaryMessage = {
                    id: `summary_${Date.now()}`,
                    role: 'system',
                    text: `[Previous Conversation Summary]: ${summary}`,
                    final: true,
                    timestamp: messagesToSummarize[0].timestamp || Date.now() - 100000,
                    seq: messagesToSummarize[0].seq || 0,
                    type: 'summary'
                };

                // Replace 'messagesToSummarize' with 'summaryMessage' in the main array
                // We do this by filtering out the old ones and adding the summary, then re-sorting implicitly or just setting.
                // Since this.messages is not sorted by default (upsert pushes), we'll rebuild it properly.

                // To be safe, we keep recentMessages and prepend summary.
                this.messages = [summaryMessage, ...recentMessages];

                console.log('[Erica] ✅ History compacted. New size:', this.messages.length);

                // Persist new state
                this.saveConversationHistory();

                // Update UI if needed (though UI handles individual messages, a reload might be cleaner or we just leave it)
                // Ideally we should remove old DOM elements, but for now we rely on the state update.
                if (window.uiLayout && typeof window.uiLayout.clearMessages === 'function') {
                    // window.uiLayout.clearMessages(); // Optional: clear and re-render
                    // window.uiLayout.renderMessages(this.messages);
                }
            }

        } catch (error) {
            console.error('[Erica] Summarization failed:', error);
        } finally {
            this.isSummarizing = false;
        }
    }

    async _fetchSummary(messages) {
        try {
            const response = await this.fetchWithBackoff(
                this.apiUrl('/api/summarize'),
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ messages })
                },
                { label: 'summarize', retries: 2 }
            );

            if (!response.ok) throw new Error(`Status ${response.status}`);
            const data = await response.json();
            return data.summary;
        } catch (e) {
            console.error('[Erica] Error fetching summary:', e);
            return null;
        }
    }

    async fetchConversationHistory() {
        const userId = this.getUserIdFromURL();
        if (!userId) {
            this.dlog('[Erica] History fetch skipped (no userId in URL)');
            return null;
        }

        // Cache (60s TTL): avoid refetching on reconnect storms / agent changes.
        const cached = this._historyCache.get(userId);
        const now = Date.now();
        if (cached && now - cached.ts < 60_000) {
            this.dlog('[Erica] Using cached conversation history', { userId, messages: Array.isArray(cached.history) ? cached.history.length : null });
            return cached.history;
        }

        // Single-flight: if a fetch is already running, reuse it.
        if (this._historyFetchInFlight) {
            return this._historyFetchInFlight;
        }

        const startMs = Date.now();
        const reqId = `histfetch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        console.info('[Erica] History fetch -> /api/conversation-history-fetch', { reqId, userId });

        this._historyFetchInFlight = (async () => {
            try {
                const response = await this.fetchWithBackoff(
                    this.apiUrl('/api/conversation-history-fetch'),
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ userId, hostPage: this._hostPage() })
                    },
                    { label: 'history fetch', retries: 4 }
                );

                if (!response.ok) {
                    const durationMs = Date.now() - startMs;
                    const retryAfter = response.headers?.get ? response.headers.get('retry-after') : null;
                    let bodyPreview = '';
                    try {
                        const txt = await response.text();
                        bodyPreview = (txt || '').replace(/\s+/g, ' ').trim().slice(0, 260);
                    } catch (_) { }
                    console.error('[Erica] History fetch failed', {
                        reqId,
                        status: response.status,
                        statusText: response.statusText,
                        durationMs,
                        retryAfter,
                        bodyPreview
                    });
                    return null;
                }

                const data = await response.json();
                if (data.ok && data.text) {
                    const history = JSON.parse(data.text);
                    const durationMs = Date.now() - startMs;
                    console.info('[Erica] History fetch ok', {
                        reqId,
                        durationMs,
                        messages: Array.isArray(history) ? history.length : null
                    });
                    this._historyCache.set(userId, { ts: Date.now(), history });

                    // Count today's voice messages from server history to enforce limit across login/logout
                    const today = this._getTodayString();
                    const serverVoiceCount = Array.isArray(history)
                        ? history.filter(m =>
                            m.role === 'user' &&
                            m.inputType === 'voice' &&
                            m.timestamp &&
                            new Date(m.timestamp).toISOString().split('T')[0] === today
                        ).length
                        : 0;
                    this._serverVoiceUsageCount = serverVoiceCount;
                    console.log(`[Erica] Server voice usage today: ${serverVoiceCount}`);
                    return history;
                }

                const durationMs = Date.now() - startMs;
                console.info('[Erica] History fetch returned no usable history', { reqId, durationMs, ok: !!data?.ok });
                return null;
            } catch (error) {
                console.error('[Erica] History fetch error:', error);
                return null;
            } finally {
                this._historyFetchInFlight = null;
            }
        })();

        return this._historyFetchInFlight;
    }

    mergeConversationHistory(history, { source = 'server' } = {}) {
        if (!history || !Array.isArray(history) || history.length === 0) {
            return 0;
        }

        const existingById = new Set();
        const existingFallback = new Set();
        this.messages.forEach((msg) => {
            if (msg.id) existingById.add(msg.id);
            const key = `${msg.role}|${msg.timestamp}|${(msg.text || '').trim()}`;
            existingFallback.add(key);
        });

        const toAdd = [];
        const existingTimestamps = this.messages
            .map(m => m.timestamp)
            .filter(ts => typeof ts === 'number' && ts > 0);
        const minExistingTs = existingTimestamps.length > 0 ? Math.min(...existingTimestamps) : null;
        const fallbackBase = (minExistingTs && Number.isFinite(minExistingTs))
            ? Math.max(0, minExistingTs - 1000)
            : Date.now() - (history.length * 1000);

        history.forEach((msg, idx) => {
            if (!msg) return;
            const id = msg.id || null;
            if (id && existingById.has(id)) return;
            const role = msg.role === 'assistant' ? 'bot' : 'user';
            const text = msg.content || msg.text || '';
            let timestamp = msg.timestamp;
            if (!timestamp || typeof timestamp !== 'number' || timestamp < 1000000000000) {
                timestamp = fallbackBase + idx;
            }
            const key = `${role}|${timestamp}|${(text || '').trim()}`;
            if (existingFallback.has(key)) return;
            toAdd.push({ ...msg, role: msg.role === 'assistant' ? 'bot' : 'user', content: text, timestamp });
        });

        if (toAdd.length === 0) return 0;

        // TT-2243: the merge renders without following each message; the chat
        // goes back to the latest message at the end if the user was there.
        const wasNearBottom = typeof this.isChatNearBottom === 'function' ? this.isChatNearBottom() : true;
        this.isRestoringHistory = true;
        try {
            const tsUsage = new Map();
            toAdd.forEach((msg) => {
                const ts = Number.isFinite(msg.timestamp) ? msg.timestamp : Date.now();
                const count = tsUsage.get(ts) || 0;
                tsUsage.set(ts, count + 1);
                if (count > 0) {
                    msg.timestamp = ts + count; // ensure stable order for same-timestamp history
                }
            });

            toAdd
                .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
                .forEach((msg) => {
                    const role = msg.role === 'assistant' ? 'bot' : msg.role;
                    this.upsertMessage(msg.id || `hist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, role, msg.content || '', true, msg.timestamp, {
                        companionId: msg.companionId || null,
                        companionThumb: msg.companionThumb || null,
                        // inputType was missing here — caused inputType to be null after history merge
                        inputType: msg.inputType || null,
                        attachments: Array.isArray(msg.attachments) ? msg.attachments.map(({ kind, name }) => ({ kind, name })) : undefined
                    });
                });
        } finally {
            this.isRestoringHistory = false;
        }
        if (wasNearBottom && typeof this.openChatAtLatest === 'function') this.openChatAtLatest();

        return toAdd.length;
    }

    async queueBotMessageQC(messageId, text) {
        if (!messageId || !text || !String(text).trim()) return;
        if (this.isRestoringHistory) return;
        if (this.qcCheckedMessageIds.has(messageId)) return;
        if (this.qcInFlight.has(messageId)) return;

        this.qcInFlight.add(messageId);
        try {
            let result = null;
            try {
                result = await this.runMessageQC(text);
                console.log('[Erica] QC result', {
                    messageId,
                    ok: result?.ok,
                    issues: result?.issues || null
                });
            } catch (err) {
                console.warn('[Erica] QC server call failed, running local fallback:', err?.message || err);
            }

            this.qcCheckedMessageIds.add(messageId);
            const cleaned = this.extractCleanedBotText(text, result);

            if (cleaned === null) {
                // Garbage detected - check if we should retry
                const retries = this.qcRetryCount.get(messageId) || 0;
                if (retries < this.MAX_QC_RETRIES) {
                    this.qcRetryCount.set(messageId, retries + 1);
                    console.warn('[Erica] QC detected garbage, triggering auto-retry', { messageId, retry: retries + 1 });
                    this.regenerateResponse(messageId);
                    return; // Don't finalize/hide yet, we're retrying
                }

                // extractCleanedBotText returned null → message is pure metadata/garbage, hide it
                console.log('[Erica] QC hiding garbage message (max retries hit or no retry possible)', {
                    messageId,
                    originalPreview: String(text).slice(0, 120)
                });
                this.updateBotMessage(messageId, '', true, null, { qcChecked: true });
            } else if (cleaned && cleaned !== text) {
                console.log('[Erica] QC applied replacement', {
                    messageId,
                    originalPreview: String(text).slice(0, 120),
                    cleanedPreview: String(cleaned).slice(0, 120)
                });
                this.updateBotMessage(messageId, cleaned, true, null, { qcChecked: true });
            } else {
                console.log('[Erica] QC kept original', { messageId });
            }
        } catch (err) {
            console.warn('[Erica] Message QC failed entirely:', err);
        } finally {
            this.qcInFlight.delete(messageId);
        }
    }

    /**
     * Triggers a new response from the OpenAI Realtime API when garbage is detected.
     */
    regenerateResponse(originalMessageId) {
        if (!this.isActive()) return;
        console.log('[Erica] Requesting regenerated response for:', originalMessageId);

        // Trigger a new response creation via the data channel
        this._requestResponse('regenerate');
    }

    /**
     * Extracts clean bot text from a QC result or applies local heuristics.
     * Returns:
     *   string  – the cleaned text (may equal original if nothing to fix)
     *   null    – the message is pure metadata/garbage and should be hidden
     */
    extractCleanedBotText(originalText, qcResult) {
        const original = String(originalText || '');

        // 1. If server QC returned a cleaned version, use it
        if (qcResult && qcResult.ok === false && qcResult.cleanedText) {
            const cleaned = String(qcResult.cleanedText || '').trim();
            if (cleaned) return cleaned;
        }

        // 2. Local fallback heuristics (runs even when server QC fails)
        const trimmed = original.trim();

        // 2a. Detect JSON-wrapped messages
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object') {
                    // Extract real content from known wrapper keys
                    const voiceResponse = parsed.voice_response || parsed.response || parsed.message || parsed.text || null;
                    if (typeof voiceResponse === 'string' && voiceResponse.trim()) {
                        return voiceResponse.trim();
                    }
                    // Pure metadata with no usable content (e.g. {"name":"Erica"}, {"coach":"erica"})
                    // → signal to caller this message should be hidden
                    console.log('[Erica] QC local: detected pure JSON metadata', { preview: trimmed.slice(0, 120) });
                    return null;
                }
            } catch (_) { }
        }

        // 2b. Detect markdown code fences wrapping the entire message
        if (trimmed.startsWith('```') && trimmed.endsWith('```')) {
            const inner = trimmed.replace(/^```[\w]*\n?/, '').replace(/\n?```$/, '').trim();
            if (inner) return inner;
        }

        // 2c. Detect template/placeholder artifacts like {coach: erica} (not valid JSON but looks like garbage)
        if (/^\{[a-zA-Z_]+\s*:\s*[^}]+\}$/.test(trimmed) && trimmed.length < 80) {
            console.log('[Erica] QC local: detected placeholder artifact', { preview: trimmed });
            return null;
        }

        return original;
    }

    async runMessageQC(text) {
        const payloadText = String(text || '');
        if (!payloadText.trim()) {
            return { ok: true, cleanedText: payloadText, issues: ['qc_empty'] };
        }
        const payload = {
            text: payloadText
        };
        console.log('[Erica] QC request payload', { length: payloadText.length, preview: payloadText.slice(0, 120) });
        const response = await this.fetchWithBackoff(
            this.apiUrl('/api/message-qc'),
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            },
            { label: 'message qc', retries: 2 }
        );
        if (!response.ok) {
            let errBody = '';
            try {
                errBody = await response.text();
            } catch (_) { }
            console.warn('[Erica] QC request failed', {
                status: response.status,
                statusText: response.statusText,
                body: errBody
            });
            throw new Error(`QC request failed: ${response.status}`);
        }
        return await response.json();
    }

    restoreConversationHistory(history) {
        if (!history || !Array.isArray(history) || history.length === 0) {
            return;
        }

        // Clear existing messages
        this.messages = [];
        this.messageElements.clear();
        if (this.chatMessages) {
            // #quickActions lives in the composer now (index.html), not
            // inside #chatMessages, so wiping the transcript can't delete it.
            this.chatMessages.innerHTML = '';
        }

        // console.info('[Erica] Restoring conversation history:', history.length, 'messages');

        // Restore messages from history using their original timestamps (absolute Unix timestamps)
        // No normalization needed - timestamps are already in universal time (milliseconds since epoch)
        this.isRestoringHistory = true;
        try {
            history.forEach((msg) => {
                const role = msg.role === 'assistant' ? 'bot' : 'user';

                // Use the timestamp as-is if it exists, otherwise generate a new one
                // If timestamp is from performance.now() (small number), convert to Date.now() format
                let timestamp = msg.timestamp;
                if (!timestamp || timestamp < 1000000000000) {
                    // Timestamp is too small to be a Unix timestamp (before 2001)
                    // This means it's likely from performance.now() - generate a new absolute timestamp
                    // Use current time minus a small offset to ensure it appears before new messages
                    timestamp = Date.now() - (history.length * 1000);
                }

                this.upsertMessage(
                    msg.id,
                    role,
                    msg.content,
                    msg.isFinal,
                    timestamp,
                    {
                        companionId: msg.companionId,
                        companionThumb: msg.companionThumb,
                        attachments: Array.isArray(msg.attachments) ? msg.attachments.map(({ kind, name }) => ({ kind, name })) : undefined
                    }
                );
            });
        } finally {
            this.isRestoringHistory = false;
        }

        // TT-2243: open at the latest message, not the oldest.
        if (typeof this.openChatAtLatest === 'function') this.openChatAtLatest();

        // Log restoration complete (without full history dump to reduce console spam)
        // console.info('[Erica] History restoration complete:', this.messages.length, 'messages restored');
        // Uncomment the line below if you need to see the full history after restoration
        // this.logConversationHistory();
    }

    // A new model session starts empty while the UI restores the old
    // bubbles, so after every reload or reconnect Erica started from zero
    // ("I don't have that earlier context"). The recent conversation — what
    // the user sees — goes into each new session as prior conversation
    // messages, never with a response.create. Messages rather than a
    // "conversation so far" block in the instructions: they are the API's
    // own representation of past turns, and the user's words stay user-role
    // text instead of gaining system authority.
    //   Realtime: conversation.item.create right after session.update.
    //   GPT-Live: session.input at creation (establishConnection) reaches the
    //   voice layer; items added later (response.item.create) reach only the
    //   delegated backend. User-role text in session.input is what the
    //   content filter closed sessions on (2026-10-14, staging probe
    //   2026-10-28), so a chat session's session.input carries the coach's
    //   messages only and the backend gets the window as items right after
    //   session.update (_liveHistoryPlan, _injectHistoryIntoSession).
    // The open turn's unanswered messages are not history yet: they are
    // re-sent after it (_resendOpenTurns), and a queued message (its bubble
    // shows from the tap) is sent by the queue.
    _historyWindow({ includeOpen = false } = {}) {
        const onScreen = Array.isArray(this.messages) ? this.messages : [];
        // Server/preparation history is already merged into this.messages;
        // the queued copy is only a fallback for a session configured first.
        const source = onScreen.length ? onScreen : (this.conversationHistoryToSend || []);
        const queued = (this._pendingTextMessages || []).map((p) => p && p.id).filter(Boolean);
        const open = includeOpen ? [] : [...this._turns().openIds(), ...queued];
        const rest = open.length ? source.filter((m) => !open.includes(m.id)) : source;
        return window.coachUiRules?.recentHistory ? window.coachUiRules.recentHistory(rest) : [];
    }

    _historyItems(turns = this._historyWindow()) {
        return turns.map((turn) => ({
            type: 'message',
            role: turn.role,
            content: [{ type: turn.role === 'assistant' ? 'output_text' : 'input_text', text: turn.text }]
        }));
    }

    // GPT-Live: what a new session's voice layer gets at creation
    // (session.input) and what its backend gets as items once it starts.
    // A call keeps the user's words in session.input, minus anything a
    // content close blocked (lib/turnWatch.js liveHistoryPlan).
    _liveHistoryPlan() {
        const turns = this._historyWindow();
        const callMode = !!(this.isRecording || this._connectForCall);
        const lib = window.turnWatch;
        if (!lib) return { input: this._historyItems(turns), backend: [], callMode };
        const plan = lib.liveHistoryPlan(turns, { callMode, blocked: (this._contentClosed && this._contentClosed.keys) || [] });
        return { input: this._historyItems(plan.input), backend: this._historyItems(plan.backend), callMode };
    }

    // A CleverTap event from the host page (bridge.js HOST_EVENT): where the
    // user is and what they just did, as one line of context. It goes into
    // the model session only — never this.messages, never saved history —
    // and never with a response.create: Erica knows, she doesn't speak up.
    _onHostEvent(event) {
        const sentence = window.coachUiRules?.hostEventSentence?.(event);
        if (!sentence) return;
        if (!this._hostEventQueue) this._hostEventQueue = [];
        this._hostEventQueue.push(sentence);
        if (this._hostEventQueue.length > 5) this._hostEventQueue.shift();
        this._flushHostEvents();
    }

    // Held until the session is configured (after the history replay), so a
    // page-view ping from a coach that is still booting isn't lost.
    _flushHostEvents() {
        this._injectClipboardIntoSession();
        // After the history replay, before any queued or re-sent turn: the
        // context of the first queued message, or the latest one.
        if (this.pc && this._historyInjectedFor === this.pc) {
            const first = (this._pendingTextMessages || [])[0];
            this._injectCoursesContext(first && typeof first === 'object' && first.coursesContext !== undefined ? first.coursesContext : this._currentCoursesContext());
        }
        const queue = this._hostEventQueue || [];
        if (!queue.length || !this.pc || this._historyInjectedFor !== this.pc) return;
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
        const type = this.voiceApiMode === 'live' ? 'response.item.create' : 'conversation.item.create';
        for (const text of queue.splice(0)) {
            const ok = this.sendMessage({ type, item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
            (ok ? console.log : console.warn)(`[Erica] 📍 Host event ${ok ? 'injected into' : 'NOT sent to'} the ${this.voiceApiMode} session: ${text}`);
        }
    }

    // Once per session: configure can run more than once (preparation
    // arriving late re-pushes the config; rename and speed changes too).
    _injectHistoryIntoSession(reason) {
        if (this._historyInjectedFor && this._historyInjectedFor === this.pc) return 0;
        this._historyInjectedFor = this.pc;
        this.conversationHistoryToSend = null;
        // GPT-Live: the voice layer got what it may see at creation
        // (session.input); the backend gets the window now when session.input
        // lacked part of it (_liveHistoryPlan).
        if (this.voiceApiMode === 'live') {
            const backend = this._liveBackendHistory || [];
            this._liveBackendHistory = [];
            if (!backend.length) return 0;
            let given = 0;
            for (const item of backend) {
                if (this.sendMessage({ type: 'response.item.create', item })) given++;
            }
            (given === backend.length ? console.log : console.warn)(`[Erica] History: ${given}/${backend.length} messages given to the live backend as items (${reason})`);
            return given;
        }
        const items = this._historyItems();
        if (!items.length) {
            console.log(`[Erica] History: nothing to replay into the ${this.voiceApiMode} session (${reason})`);
            return 0;
        }
        let sent = 0;
        let chars = 0;
        for (const item of items) {
            if (this.sendMessage({ type: 'conversation.item.create', item })) {
                sent++;
                chars += item.content[0].text.length;
            }
        }
        const log = sent === items.length ? console.log : console.warn;
        log(`[Erica] History: replayed ${sent}/${items.length} messages (${chars} chars) into the ${this.voiceApiMode} session (${reason})`);
        return sent;
    }

    /**
     * Queue a save of the current conversation history.
     * We mark the history "dirty" on any final message (user or bot), but we only
     * POST at a controlled cadence to avoid Wix rate limits.
     *
     * - preferSoon: when true (typically bot final), uses a shorter debounce so we
     *   are more likely to persist the assistant reply as the last stored message.
     */
    saveConversationHistory({ preferSoon = false } = {}) {
        this._clipboardNoteActivity();
        const userId = this.getUserIdFromURL();
        if (!userId) {
            // Silently fail if no userId - don't spam console
            return;
        }

        // Optional kill switch for testing
        try {
            if (String(window.localStorage?.getItem('DISABLE_HISTORY_SAVE') || '') === '1') {
                return;
            }
        } catch (_) { }

        this._historySaveDirty = true;
        if (preferSoon) this._historySavePreferSoon = true;

        // If a save is currently in-flight, let it finish; the dirty flag will trigger a follow-up save.
        if (this._historySaveInFlight) {
            return;
        }

        // Debounce: collapse bursts into one save.
        if (this._saveHistoryTimer) {
            clearTimeout(this._saveHistoryTimer);
        }

        const debounceMs = this._historySavePreferSoon ? Math.min(300, this._historySaveDebounceMs) : this._historySaveDebounceMs;
        this._saveHistoryTimer = setTimeout(() => {
            this._flushConversationHistorySave().catch((err) => {
                console.error('[Erica] Error flushing conversation history save:', err);
            });
        }, debounceMs);
    }

    async _flushConversationHistorySave() {
        const userId = this.getUserIdFromURL();
        if (!userId) return;
        if (this._historySaveInFlight) return;
        if (!this._historySaveDirty) return;

        // Enforce minimum interval between saves
        const now = Date.now();
        const sinceLast = now - (this._lastHistorySaveAt || 0);
        const waitMs = Math.max(0, (this._historySaveMinIntervalMs || 0) - sinceLast);
        if (waitMs > 0) {
            // Re-schedule flush for later; keep dirty flag set.
            if (this._saveHistoryTimer) clearTimeout(this._saveHistoryTimer);
            this._saveHistoryTimer = setTimeout(() => {
                this._flushConversationHistorySave().catch((err) => {
                    console.error('[Erica] Error flushing conversation history save:', err);
                });
            }, waitMs);
            return;
        }

        this._historySaveInFlight = true;
        try {
            const history = this.getConversationHistory();
            // Store compact JSON to reduce payload size
            const historyText = JSON.stringify(history);

            const response = await this.fetchWithBackoff(
                this.apiUrl('/api/conversation-history-save'),
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ userId, text: historyText, hostPage: this._hostPage() })
                },
                // Keep retries low to avoid amplifying throttling storms
                { label: 'history save', retries: 2 }
            );

            this._lastHistorySaveAt = Date.now();

            if (!response.ok) {
                console.error('[Erica] Failed to save conversation history:', response.status, response.statusText);
                // Keep dirty so we retry on the next trigger / next window.
                this._historySaveDirty = true;
            } else {
                this._historySaveDirty = false;
                this._historySavePreferSoon = false;
            }
        } catch (error) {
            console.error('[Erica] Error saving conversation history:', error);
            this._historySaveDirty = true;
        } finally {
            this._historySaveInFlight = false;

            // If more changes came in while saving, schedule another flush.
            if (this._historySaveDirty) {
                if (this._saveHistoryTimer) clearTimeout(this._saveHistoryTimer);
                this._saveHistoryTimer = setTimeout(() => {
                    this._flushConversationHistorySave().catch((err) => {
                        console.error('[Erica] Error flushing conversation history save:', err);
                    });
                }, this._historySaveDebounceMs || 800);
            }
        }
    }

    upsertMessage(id, role, text, isFinal, timestamp, meta = {}) {
        if (!id) {
            console.warn('[Erica] upsertMessage called with no ID');
            return;
        }

        const wasChatNearBottom = typeof this.isChatNearBottom === 'function'
            ? this.isChatNearBottom()
            : true;

        // Suggestion pills lifecycle:
        //   - User message arriving -> hide (they've committed, don't distract)
        //   - Bot FINAL message arriving -> re-render as "continuation" set
        //     (short follow-ups that keep the conversation moving)
        //   - Bot streaming (not final) -> leave state as-is
        //
        // Live bot messages arrive via updateBotMessage() -> upsertMessage(id, 'bot', ...).
        // History restore also uses role='bot'. Guard with !isRestoringHistory so
        // replaying old messages doesn't stack pills mid-restore. Wrapped in
        // try/catch because this is UX-only and must never break core message
        // rendering if the DOM isn't ready yet.
        try {
            if (role === 'user') {
                if (typeof this.hideQuickActions === 'function') this.hideQuickActions();
            } else if ((role === 'assistant' || role === 'bot') && isFinal && !this.isRestoringHistory) {
                if (typeof this.renderQuickActions === 'function') {
                    // Small delay lets the message bubble render first so
                    // the pills don't briefly overlap the finalisation.
                    setTimeout(() => this.renderQuickActions('continuation', wasChatNearBottom), 150);
                }
                // Scroll so the START of Erica's response is at the top of
                // the viewport — user starts reading immediately without
                // hunting up. Skip if the user has scrolled up to read old
                // messages (same convention as ChatGPT/Claude).
                setTimeout(() => {
                    try {
                        if (!wasChatNearBottom) return;
                        const el = this.messageElements?.get?.(id);
                        if (el && typeof this.scrollMessageTopIntoView === 'function') {
                            this.scrollMessageTopIntoView(el);
                        }
                    } catch (_) { /* non-fatal */ }
                }, 180);
            }
        } catch (_) { /* non-fatal */ }

        // Ensure text is a string (not null/undefined)
        const messageText = (text || '').trim();

        // Reduce console noise: log only final messages or when restoring history debugging
        if (!this.isRestoringHistory && isFinal) {
            /* console.log('[Erica] upsertMessage (final):', {
                id,
                role,
                textLength: messageText.length,
                textPreview: messageText.substring(0, 120),
                isFinal,
                timestamp,
                messagesCount: this.messages.length
            }); */
        }

        const existing = this.messages.find(m => m.id === id);
        const wasFinal = existing ? existing.final : false;
        let message = existing;

        // Reset inactivity timer when messages are received (active conversation)
        // User messages = user speaking, Bot messages = bot responding
        // Note: Audio track events fire once at connection, not per-message
        if ((role === 'user' || role === 'bot') && messageText.length > 0) {
            this.resetVoiceInactivityTimer();
            if (!this.isRestoringHistory) this._silentCallSawLife(role, id);
        }

        if (existing) {
            // Update existing message
            // When qcChecked, respect empty text (QC wants to hide garbage).
            // Otherwise fall back to existing text to avoid blanking partial streams.
            existing.text = (meta.qcChecked && messageText === '') ? '' : (messageText || existing.text || '');
            if (isFinal) existing.final = true;
            if (timestamp) existing.timestamp = existing.timestamp || timestamp;
            if (meta.companionId) existing.companionId = meta.companionId;
            if (meta.companionThumb) existing.companionThumb = meta.companionThumb;
            if (meta.qcChecked) existing.qcChecked = true;
            // if (meta.inputType) existing.inputType = meta.inputType; // old: inputType not preserved on update
            if (meta.inputType) existing.inputType = meta.inputType;
            if (Array.isArray(meta.attachments) && meta.attachments.length) existing.attachments = meta.attachments;
            message = existing;
            // Removed verbose log - was crowding console
        } else {
            // Use absolute timestamp (Date.now()) - universal time, not relative to page load
            let finalTimestamp = timestamp || Date.now();

            if (role === 'bot') {
                // Find the most recent user message
                const userMessages = this.messages.filter(m => m.role === 'user');
                if (userMessages.length > 0) {
                    const lastUserMessage = userMessages.sort((a, b) => b.timestamp - a.timestamp)[0];
                    // Bot message must come after the user message it's responding to
                    // Add small offset (100ms) to ensure proper ordering
                    // If the bot message timestamp is earlier or same as the last user message, adjust it.
                    if (finalTimestamp <= lastUserMessage.timestamp) {
                        finalTimestamp = lastUserMessage.timestamp + 100;
                    }
                }
            }

            // Create new message
            message = {
                id,
                role,
                text: messageText,
                final: !!isFinal,
                timestamp: finalTimestamp,
                seq: this.seqCounter++,
                companionId: meta.companionId,
                companionThumb: meta.companionThumb,
                qcChecked: !!meta.qcChecked,
                inputType: meta.inputType || null,   // 'voice' | 'text' | null (for bot/system)
                // [{ kind, name, src? }] — src (a photo's image) lives in memory only
                attachments: Array.isArray(meta.attachments) && meta.attachments.length ? meta.attachments : undefined
            };
            this.messages.push(message);
            // Removed verbose log - was crowding console
        }

        // Update or create DOM element for this specific message
        if (window.uiLayout && typeof window.uiLayout.updateMessageElement === 'function') {
            window.uiLayout.updateMessageElement(this, message);
        }

        // Don't log conversation history on every message update - too verbose
        // Only log when explicitly needed (e.g., after restoration)

        // Sync conversation to parent (Wix) for satisfaction survey and host-side features
        // Fires for all users (including guests) on every final message
        if (isFinal && !this.isRestoringHistory) {
            if (this.iframeMessaging && typeof this.iframeMessaging.sendToHost === 'function') {
                try {
                    const historyText = JSON.stringify(this.getConversationHistory());
                    this.iframeMessaging.sendToHost({ action: 'syncHistoryText', historyText });
                } catch (_) {}
            }
        }

        // Save conversation history to API only when message is finalized
        // and we're NOT in the middle of restoring from history.
        if (isFinal && !this.isRestoringHistory) {
            // Prefer saving shortly after bot final so the stored transcript typically ends with the assistant reply.
            this.saveConversationHistory({ preferSoon: role === 'bot' });
            // Studio transcript (#30): one session-log turn per final message.
            this._logTurnFor(message);

            // Trigger summarization check
            if (this.messages.length >= 70) { // Slight optimization: check early
                this._checkHistorySummarization();
            }

            // VOICE USAGE COUNTING
            // Increment ONLY if this is a BOT response AND we are in active Call Mode (Voice).
            // This ensures text-only chats don't count towards the voice limit.
            // also ensures we don't count same message multiple times (check !wasFinal)
            // On GPT-Live a chat runs over a Live session too, but it is not a
            // call (isRecording is set by startRecording only): never counted.
            if (role === 'bot' && this.isRecording && !wasFinal) {
                this.incrementVoiceUsage();
            }

            // Also save state to localStorage for session persistence
            // Use current mode (call vs chat) to avoid overwriting call state when new messages arrive
            this.saveCurrentState(this.isRecording ? 'call' : 'chat');
        }
    }

    setupIframeMessaging() {
        if (typeof window.createIframeMessaging !== 'function') {
            console.warn('[Erica] iframeMessaging helper not available; skipping postMessage wiring.');
            return;
        }
        this.iframeMessaging = window.createIframeMessaging({
            windowObj: window,
            // For iframe diagnostics: return ONLY the actual OpenAI Realtime session.update payload.
            // This avoids duplicate/derived debug fields (instructions/customInstructions/currentVoiceProfile, etc.)
            // and shows exactly what we send over the dataChannel.
            getPayload: () => this.lastSessionConfig?.sessionConfig || { message: 'No session config yet' },
            logger: console,
            onLog: (entry) => this.logIframeMessage(entry)
        });
        this.iframeMessaging.start();
        // After iframeMessaging has stored it (window.__ttCleverTapId).
        window.addEventListener('message', (event) => {
            if (event.data && event.data.type === 'CLEVERTAP_ID_RESPONSE') setTimeout(() => this._bindLateCleverTapId(), 0);
        });
    }

    // A guest's CleverTap id can arrive after the preparation went out
    // without it (the host answers once its SDK has loaded). Since #74 the
    // server opens a guest's own data (settings, activity, notes, own search)
    // only for an objectId bound at preparation, so without this the whole
    // visit gets 403s. One quiet preparation call binds it; then what was
    // refused is fetched again. Members are bound by their userId.
    _bindLateCleverTapId() {
        const objectId = window.__ttCleverTapId ? String(window.__ttCleverTapId) : null;
        if (!objectId || (this.getUserIdFromURL && this.getUserIdFromURL())) return;
        if (!this._prepAsked || this._prepBoundObjectId === objectId) return; // the next preparation carries it
        this._prepBoundObjectId = objectId;
        fetch(this.apiUrl('/api/erica-preparation'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                caller: new URLSearchParams(window.location.search).get('caller') || 'app',
                objectId,
                ...(this.sessionId && /^s-v/.test(this.sessionId) ? { sessionId: this.sessionId } : {}),
                context: { hostPage: this._hostPage() }
            })
        })
            .then((r) => {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                console.log('[Erica] 🔗 Guest id bound after the preparation (CleverTap id arrived late)');
                // Settings: only reads and saves from now on; the card is not re-applied mid-visit.
                if (!this._coachSettings || this._coachSettings.scope === 'none') {
                    this._coachSettingsLoad = null;
                    this._loadCoachSettings().then((s) => { if (s && s.scope !== 'none' && (!this._coachSettings || this._coachSettings.scope === 'none')) this._coachSettings = s; });
                }
                // Notes refused with 403 on this connection: fetch them again.
                if (this._clipboardRefused) {
                    this._clipboardRefused = false;
                    this._clipboardInjectedFor = null;
                    this._injectClipboardIntoSession();
                }
            })
            .catch((e) => {
                this._prepBoundObjectId = null;
                console.warn('[Erica] 🔗 Guest id NOT bound after the preparation — settings, notes and activity stay refused this visit:', e?.message || e);
            });
    }

    async _requestPageContextFromBridge(timeoutMs = 2500) {
        // Post to parent when framed (real flow); post to own window when
        // top-level (test/dev harness with a mocked listener). Either way a
        // PAGE_CONTEXT_RESPONSE message resolves the waiter.
        const target = (window.parent && window.parent !== window) ? window.parent : window;
        return new Promise((resolve) => {
            if (!Array.isArray(this._pageContextWaiters)) this._pageContextWaiters = [];
            let done = false;
            const finish = (v) => { if (done) return; done = true; resolve(v || null); };
            this._pageContextWaiters.push(finish);
            try { target.postMessage({ type: 'REQUEST_PAGE_CONTEXT' }, '*'); } catch (_) { /* non-fatal */ }
            setTimeout(() => finish(null), timeoutMs);
        });
    }

    // Bridge (parent page corner-icon) protocol:
    //   - Bridge sends GET_PILL_LABELS on icon hover → we respond with the
    //     current pill labels so it can render a Bing-style hover glimpse.
    //   - Bridge sends SEND_PILL_INDEX when the user clicks one of those
    //     hover pills → we treat it exactly as if the user clicked the
    //     inline pill (send that text as a message).
    // Only trusted parent origins may steer the coach (send messages as if
    // the user typed them, or feed context that will end up in the prompt).
    // Anything else on the page — a Wix third-party embed, an ad tag — can
    // reach into parent.frames but should NOT be able to walk our iframe.
    // Read-only handshake messages (GET_PILL_LABELS, PAGE_CONTEXT_RESPONSE)
    // stay open — those come from our own bridge and are idempotent probes.
    _isTrustedBridgeOrigin(origin) {
        if (!origin || origin === 'null') return false;
        try {
            const u = new URL(origin);
            // Same origin as the coach — always safe.
            if (u.origin === window.location.origin) return true;
            const host = u.hostname.toLowerCase();
            // The real Wix production + the awav.com preview + admin/simulator.
            const allowed = [
                'talenttransformation.com',
                'www.talenttransformation.com',
                'apps.talenttransformation.com',
                'awav.com',
                'www.awav.com',
                'web-staging-2c7ff.up.railway.app'
            ];
            if (allowed.includes(host)) return true;
            // Wix editor sub-hosts (a.wix.com, editor.wix.com, etc). Keep
            // scoped to Wix domain family so a random `wix-something.com`
            // can't spoof.
            if (host.endsWith('.wixsite.com') || host.endsWith('.wix.com') || host.endsWith('.editorx.io')) return true;
            return false;
        } catch (_) { return false; }
    }

    setupBridgeMessaging() {
        if (this._bridgeListenerAttached) return;
        this._bridgeListenerAttached = true;
        // The bridge holds CleverTap pings until the coach listens.
        setTimeout(() => {
            try {
                if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'HOST_EVENTS_READY' }, '*');
            } catch (_) { /* non-fatal */ }
        }, 0);
        window.addEventListener('message', (event) => {
            const data = event?.data || {};
            if (data.type === 'GET_PILL_LABELS') {
                const labels = this._pillLabels();
                try {
                    (event.source || window.parent).postMessage({ type: 'PILL_LABELS', labels }, event.origin || '*');
                } catch (_) { /* non-fatal */ }
                return;
            }
            if (data.type === 'CT_BRIDGE_EXPANDED') {
                // The corner-icon bridge opened the panel, so it can fold it
                // back: the header gets its minimise button (Varsha's review,
                // point 8). A standalone page or the app web view never gets
                // this message and never shows a button that would do nothing.
                if (this._isTrustedBridgeOrigin(event.origin)) {
                    this._showMinimizeButton(event.source || window.parent, event.origin);
                }
                return;
            }
            if (data.type === 'PAGE_CONTEXT_RESPONSE' && data.context) {
                try { if (data.context.url) this._noteVisitPage(data.context.url); } catch (_) { /* observability only */ }
                // Bridge just replied with a page snapshot. Resolve any
                // waiter created by _requestPageContextFromBridge.
                const waiters = Array.isArray(this._pageContextWaiters) ? this._pageContextWaiters.splice(0) : [];
                waiters.forEach((fn) => { try { fn(data.context); } catch (_) {} });
                return;
            }
            if (data.type === 'PAGE_ELEMENT_FOCUS' && data && (data.hint || data.text)) {
                // State-changing message: enforce trusted-origin allowlist so
                // a co-hosted iframe (ad, third-party embed) can't feed
                // arbitrary prompt-injection text into Erica's next turn.
                if (!this._isTrustedBridgeOrigin(event.origin)) {
                    console.warn('[Erica] Rejected PAGE_ELEMENT_FOCUS from untrusted origin:', event.origin);
                    return;
                }
                // Bridge announces that the user is looking at / interacted
                // with a specific element on the parent page. Stash it so the
                // next user turn is enriched with this context — Erica can
                // then cite that specific row / paragraph / choice.
                this._lastElementFocus = {
                    kind: data.kind || 'unknown',
                    hint: (data.hint || '').slice(0, 200),
                    text: (data.text || '').slice(0, 500),
                    tag: data.tag || null,
                    role: data.role || null,
                    at: Date.now()
                };
                try {
                    console.log('[Erica] page element focus:', this._lastElementFocus.kind, '·',
                        (this._lastElementFocus.hint || this._lastElementFocus.text).slice(0, 80));
                } catch (_) {}
                return;
            }
            if (data.type === 'HOST_EVENT' && typeof data.name === 'string') {
                // State-changing (it reaches the model): trusted bridge origins only.
                if (!this._isTrustedBridgeOrigin(event.origin)) {
                    console.warn('[Erica] Rejected HOST_EVENT from untrusted origin:', event.origin);
                    return;
                }
                this._onHostEvent({ name: data.name, props: data.props, ts: data.ts });
                return;
            }
            if (data.type === 'SEND_PILL_INDEX' && typeof data.label === 'string' && data.label.trim()) {
                // State-changing message: enforce trusted-origin allowlist —
                // any co-hosted iframe could otherwise post SEND_PILL_INDEX
                // and inject text as if the user typed it.
                if (!this._isTrustedBridgeOrigin(event.origin)) {
                    console.warn('[Erica] Rejected SEND_PILL_INDEX from untrusted origin:', event.origin);
                    return;
                }
                // Route through the exact same code path as clicking an
                // inline pill (see _paintQuickActionButtons onclick):
                // sendTextMessage handles composing + dispatching to the
                // realtime channel. No DOM keydown fallback needed.
                try {
                    if (typeof this.sendTextMessage === 'function') {
                        this._nextTurnInputType = { type: 'pill', until: Date.now() + 2000 };
                        this.sendTextMessage(data.label);
                    } else {
                        console.warn('[Erica] SEND_PILL_INDEX: sendTextMessage not available');
                    }
                } catch (e) {
                    console.warn('[Erica] SEND_PILL_INDEX failed:', e);
                }
                return;
            }
        });
    }

    setupReportContextMessaging() {
        if (this._reportContextListenerAttached) return;
        this._reportContextListenerAttached = true;
        window.addEventListener('message', (event) => {
            const data = event?.data || {};
            if (data.type === 'REPORT_VISIBLE_TEXT_CACHE' && data.cache) {
                console.log('[Erica] 📥 Report cache received from parent', {
                    url: data.cache?.url || null,
                    title: data.cache?.title || null,
                    chars: data.cache?.text ? String(data.cache.text).length : 0
                });
                this.reportContextCache = data.cache;
                this.reportContextLastAt = Date.now();
                const waiters = Array.isArray(this._reportContextWaiters) ? this._reportContextWaiters.splice(0) : [];
                waiters.forEach((resolveFn) => {
                    try {
                        resolveFn(this.reportContextCache);
                    } catch (_) { }
                });
            }
        });
    }

    async requestReportContextFromParent({ timeoutMs, force = false } = {}) {
        if (this.reportContextCache && !force) {
            console.log('[Erica] 📤 Report cache already available (skip request)', {
                url: this.reportContextCache?.url || null,
                chars: this.reportContextCache?.text ? String(this.reportContextCache.text).length : 0
            });
            return this.reportContextCache;
        }
        if (!window.parent || window.parent === window) {
            console.log('[Erica] 📤 Report cache request skipped (no parent)');
            return null;
        }
        // Already asked (GPT-Live standby probe) and the host didn't answer:
        // don't make the first connect wait the timeout again. A late answer
        // still lands in reportContextCache, which wins above.
        if (this._reportContextUnanswered && !force) return null;

        const waitMs = Number.isFinite(timeoutMs) ? timeoutMs : this.reportContextTimeoutMs;
        return new Promise((resolve) => {
            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                resolve(val || null);
            };

            const timer = setTimeout(() => {
                console.warn('[Erica] ⏱️ Report cache request timed out', { waitMs });
                finish(this.reportContextCache || null);
            }, waitMs);

            this._reportContextWaiters.push((cache) => {
                clearTimeout(timer);
                finish(cache);
            });

            try {
                console.log('[Erica] 📤 Requesting report cache from parent');
                window.parent.postMessage({ type: 'REQUEST_REPORT_CACHE' }, '*');
            } catch (err) {
                console.warn('[Erica] 📤 Report cache postMessage failed', err);
                clearTimeout(timer);
                finish(null);
            }
        });
    }

    logIframeMessage(entry) {
        try {
            const normalized = {
                timestamp: Date.now(),
                direction: entry?.direction || 'unknown',
                type: entry?.type || 'unknown',
                origin: entry?.origin || null,
                note: entry?.note || null,
                payloadPreview: entry?.payloadPreview || null
            };
            this.iframeMessageLog.push(normalized);
            if (this.iframeMessageLog.length > 100) {
                this.iframeMessageLog.shift();
            }
        } catch (err) {
            console.warn('[Erica] Failed to log iframe message:', err);
        }
    }

    emitAskedEricaEvent(text) {
        if (!text || this.isRestoringHistory) return;

        // Analytics: Asked AI Coach Voice
        // Use persistent usage count (plus current one) for accurate tracking across sessions
        const usage = this._loadVoiceUsage ? this._loadVoiceUsage() : { count: 0 };
        const currentCount = (usage.count || 0) + 1;

        // Update memory session for legacy reference (optional)
        this.analyticsSession.voiceQuestionCount = currentCount;

        this.trackCoachEvent('Asked AI Coach Voice', {
            Question: text,
            VoiceQuestionCount: currentCount
        });
    }


    toggleSound() {
        this.isSoundEnabled = !this.isSoundEnabled;

        if (this.remoteAudio) {
            // Only unmute during active call; otherwise stay muted
            const shouldMute = !this.isSoundEnabled || !this.isCallAudioEnabled;
            this.remoteAudio.muted = shouldMute;
            if (!shouldMute) {
                this.remoteAudio.volume = 1.0;
            }
        }

        // Analytics: Muted AI Voice Speaker (only when muting?)
        // Requirement says "When user mutes".
        if (!this.isSoundEnabled) {
            this.trackCoachEvent('Muted AI Voice Speaker', {});
        }

        // Update icon visibility via UI helper
        if (window.uiLayout && typeof window.uiLayout.setCallAudioIcon === 'function') {
            window.uiLayout.setCallAudioIcon(this, this.isSoundEnabled);
        }

        // Ensure playback state respects call mode after toggling sound
        this.setCallAudioEnabled(this.isCallAudioEnabled);
    }

    toggleSelfMute() {
        // Toggle local microphone track without ending the call.
        if (!this.localStream) return;
        const tracks = typeof this.localStream.getAudioTracks === 'function' ? this.localStream.getAudioTracks() : [];
        if (!tracks || tracks.length === 0) return;
        const track = tracks[0];

        // Mute = disable the track. Unmute = enable.
        const nextMuted = !!track.enabled; // enabled -> muting; disabled -> unmuting
        track.enabled = !track.enabled;
        this.isSelfMuted = nextMuted;

        // Analytics: Muted AI Voice Mic
        if (this.isSelfMuted) {
            this.trackCoachEvent('Muted AI Voice Mic', {});
        }
    }

    updateTextButtonVisibility() {
        if (window.uiLayout && typeof window.uiLayout.updateTextButtonVisibility === 'function') {
            window.uiLayout.updateTextButtonVisibility(this);
        }
    }

    updateMicToggleVisibility() {
        if (window.uiLayout && typeof window.uiLayout.updateMicToggleVisibility === 'function') {
            window.uiLayout.updateMicToggleVisibility(this);
        }
    }

    toggleMicTrack() {
        // A call may start only under the voice rule (voiceRefusal, V2
        // production's): a guest gets the sign-up prompt, a member past
        // today's allowance the upgrade prompt, and nothing starts. First,
        // so nobody picks a voice for a call they cannot make.
        if (!this.isRecording && this._refuseVoiceStart('tap')) return;
        // First voice-mode entry: the person picks how the coach sounds
        // (image cards). Checked once per page; skipping costs one tap.
        if (!this.isRecording && !this._voiceStepChecked) { this._voiceStepChecked = true; this._voiceStepGate(); return; }
        // A call is on: this tap is the hang-up, whatever the connection is
        // doing. Checked before "not connected": during a call's reconnect
        // (the wait before an attempt, a create in flight) the tap used to
        // start a reconnect of its own, which brought the mic back after the
        // person had hung up, or it was swallowed. The reconnect sees the call is
        // over and goes to standby (_autoReconnectCall, _afterAutoReconnect).
        if (this.isRecording) {
            this.stopRecording();
            return;
        }
        // A call is starting (cold or warm): from here, 20 s without a word
        // is a silent call (#32). A hang-up click disarms in stopRecording.
        this._silentCallArm('click');
        // Detect dead connection (same as sendTextMessage)
        const channelDead = !this.dataChannel || this.dataChannel.readyState !== 'open';
        if (channelDead && this.isConnected) {
            console.log('[Erica] DataChannel dead while isConnected=true — forcing reconnect (voice)...');
            this.isConnected = false;
        }

        if (!this.isConnected) {
            // Auto-reconnect then start recording (mirrors sendTextMessage pattern)
            if (!this.isConnecting) {
                console.log('[Erica] Not connected — reconnecting before starting voice...');
                this.isOnHold = false;
                // The session about to open is for a call: its voice layer gets
                // the user's words too (_liveHistoryPlan).
                this._connectForCall = true;
                this.connect()
                    .then(() => new Promise(resolve => setTimeout(resolve, 800)))
                    .then(() => {
                        this._connectForCall = false;
                        if (this.isConnected) {
                            this.startRecording().catch(err => {
                                console.error('[Erica] startRecording after reconnect failed:', err);
                            });
                        } else {
                            console.warn('[Erica] Reconnect did not complete — voice not started');
                        }
                    })
                    .catch(err => {
                        this._connectForCall = false;
                        console.error('[Erica] Manual connect failed:', err);
                    });
            }
            return;
        }

        // Connected: start. (The voice rule ran at the top, connected or not.)
        this.startRecording().catch(err => console.error('[Erica] startRecording failed:', err));
    }

    setMicToggleUI(isEnabled) {
        if (window.uiLayout && typeof window.uiLayout.setMicToggleUI === 'function') {
            window.uiLayout.setMicToggleUI(this, isEnabled);
        }
    }

    updateCallPanelMicUI() {
        if (window.uiLayout && typeof window.uiLayout.updateCallPanelMicUI === 'function') {
            window.uiLayout.updateCallPanelMicUI(this);
        }
    }

    toggleAgentDetailsPanel(forceState) {
        if (!this.agentDetailsPanel) return;
        const isOpen = this.agentDetailsPanel.classList.contains('open');
        const nextState = typeof forceState === 'boolean' ? forceState : !isOpen;
        if (nextState) {
            this.populateAgentDetailsPanel();
            this.agentDetailsPanel.classList.add('open');
            if (this.statusText) this.statusText.style.display = 'none';
            // Analytics: Clicked Change Persona Name
            // (Requirement says "When user clicks on the option to change the persona name". 
            // Opening the panel gives them that option)
            this.trackCoachEvent('Clicked Change Persona Name', {});
        } else {
            this.agentDetailsPanel.classList.remove('open');
            if (this.statusText) this.statusText.style.display = '';
        }
    }

    populateAgentDetailsPanel() {
        if (!this.currentVoiceProfile) return;
        if (this.agentNameInput) {
            this.agentNameInput.value = this.currentVoiceProfile.character || '';
        }
        const speed = this.normalizeSpeedValue(this.currentVoiceProfile.voiceSpeed);
        this.setSpeedPillSelection(speed);
        if (this.agentContext) {
            this.agentContext.textContent = this.currentVoiceProfile.userFacingContext || '';
        }

        // Update coach type text (e.g., "Supportive", "Directive", etc.)
        if (this.coachTypeText) {
            const coachType = this.currentVoiceProfile.id ||
                this.currentVoiceProfile.companionId ||
                this.currentVoiceProfile.role ||
                'Coach';
            this.coachTypeText.textContent = coachType;
        }
    }

    applyAgentDetailsChanges() {
        if (!this.currentVoiceProfile) return;
        const newName = this.agentNameInput ? this.agentNameInput.value.trim() : '';
        const newSpeed = this.getSelectedSpeedValue();

        const oldName = this.currentVoiceProfile.character;
        const oldSpeed = this.currentVoiceProfile.voiceSpeed;

        if (newName && newName !== oldName) {
            this.currentVoiceProfile.character = newName;
            // Analytics: Changed Persona Name
            this.trackCoachEvent('Changed Persona Name', {
                PersonaBefore: oldName,
                PersonaAfter: newName
            });

            // Update status label
            if (this.statusText) {
                this.statusText.textContent = newName;
            }
            // Update active voice menu item name
            if (this.voiceMenuItems && this.voiceMenuItems.length > 0) {
                this.voiceMenuItems.forEach((item) => {
                    if (item.classList.contains('active')) {
                        const nameEl = item.querySelector('.voice-name');
                        if (nameEl) nameEl.textContent = newName;
                    }
                });
            }
        }

        if (newSpeed && newSpeed !== oldSpeed) {
            this.currentVoiceProfile.voiceSpeed = newSpeed;
            // Analytics: Changed Persona Voice Speed
            this.trackCoachEvent('Changed Persona Voice Speed', {
                VoiceSpeedBefore: oldSpeed,
                VoiceSpeedAfter: newSpeed
            });
        }

        this.toggleAgentDetailsPanel(false);
    }

    // What the person said or typed last (the turn the model is answering).
    _lastUserText() {
        const list = Array.isArray(this.messages) ? this.messages : [];
        for (let i = list.length - 1; i >= 0; i--) {
            const m = list[i];
            if (m && m.role === 'user' && typeof m.text === 'string' && m.text.trim()) return m.text;
        }
        return '';
    }

    setCoachDisplayName(newName, via = 'menu') {
        if (!this.currentVoiceProfile) return;

        const oldName = this.currentVoiceProfile.character;
        if (newName && newName !== oldName) {
            this.currentVoiceProfile.character = newName;

            // Analytics: Changed Persona Name
            this.trackCoachEvent('Changed Persona Name', {
                PersonaBefore: oldName,
                PersonaAfter: newName
            });

            // The name is kept with this person's settings (server only):
            // every device when signed in, this visit when a guest.
            const cid = this._currentCompanionId();
            if (!this.currentVoiceProfile._baseName) this.currentVoiceProfile._baseName = oldName;
            const base = this.currentVoiceProfile._baseName;
            const reset = String(newName).toLowerCase() === 'coach' || String(newName) === String(base);
            if (reset && String(newName).toLowerCase() === 'coach') this.currentVoiceProfile.character = base;
            if (cid) this._saveCoachSettings({ customNames: { [cid]: reset ? null : String(newName) } }, via);
            this._logSessionEvent('coach_renamed', { from: oldName, to: this.currentVoiceProfile.character, companionId: cid, via, reset });
            this._updateCoachChip();
            // Live has two layers: tell the voice layer now; after this reply,
            // outside a call, reopen the session quietly so the name is part of
            // it from creation (the voice layer's own instructions). While a
            // session is still opening (isConnected is then the string
            // 'connecting'), there is no channel yet: the reopen checks whether
            // it was created with the old name.
            if (this.voiceApiMode === 'live' && (this.isConnected || this.isConnecting)) {
                const who = this.currentVoiceProfile.character;
                if (this.isConnected === true) {
                    const ok = this.sendMessage({ type: 'session.instructions.append', delegation_id: null,
                        content: `Your name is now ${who} — the person chose it. Use ${who} from now on, including when you introduce yourself.` });
                    if (!ok) console.warn('[Erica] 🏷️ New name NOT sent to the Live voice layer');
                } else {
                    console.log('[Erica] 🏷️ Session still opening — the new name goes in when it is reopened after the next reply');
                }
                this._renameReconnectPending = true;
            }

            // Update lastCompanions in-memory so renderCoachList shows the new name
            if (Array.isArray(this.lastCompanions)) {
                const matchId = (
                    this.selectedCompanionId ||
                    (this.currentVoiceProfile && (this.currentVoiceProfile.id || this.currentVoiceProfile.companionId)) ||
                    ''
                ).toLowerCase();
                if (matchId) {
                    const entry = this.lastCompanions.find(c => {
                        const cfg = c.configuration || {};
                        return String(c.companionId || '').toLowerCase() === matchId ||
                               String(cfg.id || '').toLowerCase() === matchId ||
                               String(cfg.companionId || '').toLowerCase() === matchId;
                    });
                    if (entry && entry.configuration) {
                        entry.configuration.character = String(newName);
                    }
                }
            }

            // Update status labels
            if (this.statusText) {
                this.statusText.textContent = newName;
            }
            if (this.agentNameDisplay) {
                this.agentNameDisplay.textContent = newName;
            }

            // Update active voice menu item name
            if (this.voiceMenuItems && this.voiceMenuItems.length > 0) {
                this.voiceMenuItems.forEach((item) => {
                    const voiceId = item.getAttribute('data-voice');
                    if (voiceId === this.selectedVoice) {
                        const nameEl = item.querySelector('.voice-name');
                        if (nameEl) nameEl.textContent = newName;
                        // Update data attribute for consistency
                        item.setAttribute('data-character', newName);
                    }
                });
            }

            // Refresh coach list to reflect the updated name
            if (typeof this.renderCoachList === 'function' && Array.isArray(this.lastCompanions)) {
                this.renderCoachList(this.lastCompanions);
            }

            // Update session instructions so the AI knows its new name immediately
            if (this.isConnected) {
                console.log('[Erica] Updating session instructions with new name...');
                try { this.configureSession(); } catch (err) { console.error('[Erica] Failed to update session instructions:', err); }
            }
        }
    }

    setVoiceSpeed(newSpeed) {
        if (!this.currentVoiceProfile) return;

        const oldSpeed = this.currentVoiceProfile.voiceSpeed;
        if (newSpeed && newSpeed !== oldSpeed) {
            this.currentVoiceProfile.voiceSpeed = newSpeed;

            // Analytics: Changed Persona Voice Speed
            this.trackCoachEvent('Changed Persona Voice Speed', {
                VoiceSpeedBefore: oldSpeed,
                VoiceSpeedAfter: newSpeed
            });

            // Update session if connected
            if (this.isConnected) {
                console.log('[Erica] Updating session instructions with new speed...');
                try { this.configureSession(); } catch (err) { console.error('[Erica] Failed to update session instructions:', err); }
            }
        }
    }

    selectSpeedPill(pill) {
        if (!pill || !this.agentSpeedPills) return;
        this.agentSpeedPills.forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.updateSpeedLabelFromPill(pill.dataset.speed);
    }

    setSpeedPillSelection(speedValue) {
        if (!this.agentSpeedPills) return;
        let matched = false;
        this.agentSpeedPills.forEach((p) => {
            if (p.dataset.speed === speedValue) {
                p.classList.add('active');
                matched = true;
                this.updateSpeedLabelFromPill(speedValue);
            } else {
                p.classList.remove('active');
            }
        });
        if (!matched && this.agentSpeedPills.length > 0) {
            this.agentSpeedPills[0].classList.add('active');
            this.updateSpeedLabelFromPill(this.agentSpeedPills[0].dataset.speed);
        }
    }

    getSelectedSpeedValue() {
        if (!this.agentSpeedPills) return null;
        const active = this.agentSpeedPills.find((p) => p.classList.contains('active'));
        return active ? active.dataset.speed : null;
    }

    updateSpeedLabelFromPill(val) {
        // No extra label needed; pills show current selection
    }

    normalizeSpeedValue(raw) {
        if (!raw) return 'normal';
        const v = String(raw).toLowerCase().trim();
        if (v.includes('slow')) return 'slow';
        if (v.includes('fast')) return 'fast';
        return 'normal';
    }

    playAgentContextVoice() {
        if (!this.agentContext || !this.agentContext.textContent) {
            return;
        }
        const text = this.agentContext.textContent.trim();
        if (!text) return;

        // If already speaking, cancel
        if (window.speechSynthesis && window.speechSynthesis.speaking) {
            window.speechSynthesis.cancel();
            this.setSpeakButtonState(false);
            return;
        }

        if (!window.speechSynthesis) {
            console.warn('SpeechSynthesis not supported in this browser.');
            return;
        }

        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = this.getVoiceRateFromSpeed();
        utterance.onend = () => this.setSpeakButtonState(false);
        utterance.onerror = () => this.setSpeakButtonState(false);

        this.setSpeakButtonState(true);
        window.speechSynthesis.speak(utterance);
    }

    getVoiceRateFromSpeed() {
        // Only used for browser SpeechSynthesis preview (not OpenAI).
        // Map our fuzzy speed buckets to a reasonable rate range.
        const raw = (this.currentVoiceProfile && this.currentVoiceProfile.voiceSpeed) || 'normal';
        const speed = this.normalizeSpeedValue(raw);
        if (speed === 'slow') return 0.9;
        if (speed === 'fast') return 1.15;
        return 1.0;
    }

    setSpeakButtonState(active) {
        if (window.uiLayout && typeof window.uiLayout.setSpeakButtonState === 'function') {
            window.uiLayout.setSpeakButtonState(this, active);
        }
    }

    setCallAudioEnabled(isEnabled) {
        this.isCallAudioEnabled = !!isEnabled;

        if (!this.remoteAudio) {
            return;
        }

        const shouldMute = !this.isSoundEnabled || !this.isCallAudioEnabled || this.audioOutputGate;

        console.log('[Erica Gate] setCallAudioEnabled:', {
            isEnabled,
            isSoundEnabled: this.isSoundEnabled,
            isCallAudioEnabled: this.isCallAudioEnabled,
            audioOutputGate: this.audioOutputGate,
            RESULT_shouldMute: shouldMute
        });

        this.remoteAudio.muted = shouldMute;

        if (!shouldMute) {
            this.remoteAudio.volume = 1.0;
            this.remoteAudio.play().catch(() => { });
        } else {
            try {
                this.remoteAudio.pause();
            } catch (_) {
                // Ignore pause errors
            }
        }
    }

    // --- Analytics Helper ---
    trackCoachEvent(eventName, props = {}) {
        // SIMULATOR MODE: when the coach is embedded in the admin simulator
        // (?simulator=1), suppress all outbound analytics so testing does
        // NOT pollute CleverTap → v2 dashboards. Log locally so devs can
        // still verify the event WOULD have fired.
        if (typeof window !== 'undefined') {
            try {
                if (!this.__simulatorMode) {
                    this.__simulatorMode = new URLSearchParams(window.location.search).get('simulator') === '1';
                }
            } catch (_) { /* URL parse issues fall through as false */ }
            if (this.__simulatorMode) {
                console.log('[SIMULATOR] suppressed CleverTap event:', eventName, props);
                return;
            }
        }
        console.log('[Erica Debug] trackCoachEvent called:', eventName, props);

        const currentPersona =
            (this.currentVoiceProfile && this.currentVoiceProfile.character) ||
            (this.currentVoiceProfile && this.currentVoiceProfile.id) ||
            this._selectedCharacterName ||
            this.selectedVoice ||
            'Unknown';

        const resolveAbsoluteUrl = (url) => {
            if (!url) return null;
            if (url.startsWith('http://') || url.startsWith('https://')) return url;
            try {
                return new URL(url, window.location.origin).href;
            } catch (_) { return url; }
        };

        const baseProps = {
            Persona: currentPersona,
            PersonaImage: resolveAbsoluteUrl(this.currentVoiceThumbUrl),
            SourcePage: window.location.href,
            WixUserId: this.getUserIdFromURL ? (this.getUserIdFromURL() || '') : ''
        };

        const finalProps = { ...baseProps, ...props };

        // Console log for verification
        console.log(`[Erica Analytics] ${eventName}`, finalProps);

        // Channel 1: iframe postMessage (Wix / web parent)
        if (this.iframeMessaging && typeof this.iframeMessaging.sendCleverTapEvent === 'function') {
            this.iframeMessaging.sendCleverTapEvent(eventName, finalProps);
        }

        // Channel 2: native bridge (iOS / Android WebView)
        if (typeof messageToApp === 'function') {
            messageToApp({ clevertapEvent: eventName, clevertapProperties: finalProps });
        }
    }

    // queued: a message queued while no session was open, now sent by
    // _sendPendingTextMessage; its bubble already shows, under its id.
    sendTextMessage(textPayload = null, attachmentsPayload = null, { queued = null, coursesContext } = {}) {
        const fromComposer = textPayload === null && attachmentsPayload === null;
        const text = typeof textPayload === 'string'
            ? textPayload.trim()
            : (this.textInput?.value || '').trim();
        const attachments = Array.isArray(attachmentsPayload)
            ? attachmentsPayload
            : (typeof this.getReadyAttachments === 'function' ? this.getReadyAttachments() : []);
        if (!text && !attachments.length) return;
        // The course context this message goes with (_injectCoursesContext):
        // given by the caller (a Courses ask, a link's question), kept from
        // when it was queued, or else the latest one.
        const ctxForMessage = coursesContext !== undefined ? coursesContext
            : (queued && queued.coursesContext !== undefined ? queued.coursesContext : this._currentCoursesContext());
        // A text from outside the composer (the app's ericaSendText or
        // _erica.sendTextMessage, a pill, a URL question) that repeats the
        // previous one within 5 s is the same send twice: an app that sends
        // again on every 'ericaConnected' must not post the question twice.
        if (!fromComposer && !queued && typeof textPayload === 'string' && attachmentsPayload === null) {
            const now = Date.now();
            if (text === this._lastExternalText && now - (this._lastExternalTextAt || 0) < 5000) {
                console.log('[Erica] Ignoring the same message sent again within 5 s:', text);
                return;
            }
            this._lastExternalText = text;
            this._lastExternalTextAt = now;
        }
        const attachmentNames = attachments.map((attachment) => attachment.name).filter(Boolean);
        const displayText = [text, attachmentNames.length ? `[Attached: ${attachmentNames.join(', ')}]` : '']
            .filter(Boolean).join('\n\n');

        // Dismiss the empty-state suggestion pills the moment the user commits
        // to sending anything. They only serve to reduce cold-start friction;
        // once the conversation is underway they'd just clutter the view.
        this.hideQuickActions();
        // A new message moves on from a turn that could not be answered.
        if (window.uiLayout && typeof window.uiLayout.clearTurnFailed === 'function') window.uiLayout.clearTurnFailed(this);

        // A message that can't fit the data channel must be refused BEFORE the
        // composer clears — dataChannel.send() throws past the cap, and the
        // message used to appear "sent" while the coach never received it.
        if (!this._userMessageFits(this._buildUserItemMessage(text, attachments, { consumeFocus: false }))) {
            this._refuseSend(fromComposer, 'That’s too much for one message. Remove a photo or file and try again.');
            return;
        }

        // A text-mode Live session lives ~29 s (it expires without inbound
        // audio) and a turn with tools can take ~25 s, so a message never goes
        // into a session already part-way through its life: that session
        // closes and the message takes the standby path to a fresh one.
        if (this._staleTextSession()) this._onSessionEnd('stale');

        // Detect dead connection: isConnected may be true but dataChannel degraded
        // (common after on-hold period where WebRTC silently drops)
        const channelDead = !this.dataChannel || this.dataChannel.readyState !== 'open';
        // A Live session connected but not configured yet (session.started and
        // its session.update still to come): the message waits in the queue,
        // which session.started flushes, and no other session opens (REG-16).
        const awaitingLiveConfig = !channelDead && this.isConnected && !this._sessionReadyForTurns();
        if (!this.isConnected || channelDead || awaitingLiveConfig) {
            if (channelDead && this.isConnected) {
                console.log('[Erica] DataChannel dead while isConnected=true — forcing reconnect...');
                this.isConnected = false;
            }

            // Queue the message — it will be sent when connection is ready.
            // Standby is a chat's usual state, so this is the usual path: the
            // person's bubble shows now, from the tap, and the send reuses its
            // id (no second bubble, no second Studio turn).
            console.log('[Erica] Not connected — queuing message with text/attachments');
            const queuedAt = Date.now();
            const pending = { text, attachments, id: this._newUserTextId(queuedAt), timestamp: queuedAt, coursesContext: ctxForMessage };
            this._pendingTextMessages.push(pending);
            this._showUserTextBubble(pending.id, displayText, attachments, queuedAt);
            // The reply slot shows the dots from the tap, not from the
            // connect; the queued message is not history (the queue sends it).
            this._turns().queue({ id: pending.id });
            if (fromComposer && this.textInput) {
                this.textInput.value = '';
                if (attachments.length && typeof this.markAttachmentsSending === 'function') {
                    this.markAttachmentsSending(true);
                    this._composerAttachmentsQueued = true;
                } else if (typeof this.clearAttachments === 'function') {
                    this.clearAttachments();
                }
                this.updateTextButtonVisibility();
            }
            this.isOnHold = false;

            // Only trigger connect if not already connecting. While a call
            // reconnects on its own the message waits for that session: a
            // connect of its own would reset the call's reconnect budget,
            // and offline its failures count toward maintenance.html.
            if (!awaitingLiveConfig && !this.isConnecting && !this._autoReconnecting) {
                this.connect({ skipOpeningLine: true })
                    .then(() => {
                        this._sendPendingTextMessage();
                    })
                    .catch(err => console.error('[Erica] Reconnect error:', err));
            }
            // If already connecting, _sendPendingTextMessage will be called from
            // the dataChannel.onopen handler (see below)
            return;
        }

        // Clear on-hold flag if still connected
        if (this.isOnHold) {
            this.isOnHold = false;
        }

        // Send first; the composer clears and the bubble appears only once
        // the message has actually left. A message held behind a pending
        // tool reaches the model later (_flushLiveHeldTurns).
        // Its course context, when this session has not just had it, goes
        // first, on the same channel: the model reads it before the question
        // it is about.
        this._injectCoursesContext(ctxForMessage);
        const itemMessage = this._buildUserItemMessage(text, attachments);
        const held = this._liveBusy();
        if (!this._sendUserItem(itemMessage)) {
            // A queued message's bubble already shows: back in the queue for
            // the next session.
            if (queued) { this._pendingTextMessages.push(queued); return; }
            this._refuseSend(fromComposer, 'Couldn’t send that. Check your connection and try again.');
            return;
        }

        // Track input type for bot reply attribution
        this._lastUserInputType = 'text';

        // Analytics: Asked AI Coach text
        this.analyticsSession.textQuestionCount++;
        this.trackCoachEvent('Asked AI Coach text', {
            Question: text || '[attachment]',
            TextQuestionCount: this.analyticsSession.textQuestionCount
        });

        // Reset 30-minute session inactivity timer
        this.startSessionInactivityTimer();

        // Clear the input only if using DOM input (not payload)
        if (fromComposer) {
            this.textInput.value = '';
            if (typeof this.clearAttachments === 'function') this.clearAttachments();
            this.updateTextButtonVisibility();
        } else if (this._composerAttachmentsQueued && attachments.length) {
            this._composerAttachmentsQueued = false;
            if (typeof this.clearAttachments === 'function') this.clearAttachments();
        }

        // Add user message to chat with absolute timestamp (a queued one is
        // there already, from the tap: same id, updated in place)
        const userTimestamp = queued ? queued.timestamp : Date.now();
        const userMessageId = queued ? queued.id : this._newUserTextId(userTimestamp);
        this._showUserTextBubble(userMessageId, displayText, attachments, userTimestamp);
        // The coach's reply slot shows the dots from here until the first
        // words of the answer; a session that dies first re-sends it
        // (lib/turnWatch.js).
        this._turns().send({ id: userMessageId, message: itemMessage, session: this._sessionSeq, held });
        // A held one reaches the model later (_flushLiveHeldTurns).
        if (!held) this._liveSplitUtteranceTurn();

        // Fire analytics for asked question (text path)
        // this.emitAskedEricaEvent(text); // REMOVED: This was causing duplicate "Voice" events for text chat

        // Set bot timestamp to come after user message
        if (!this.botStartTimestamp) {
            this.botStartTimestamp = userTimestamp + 100; // 100ms after user message
        }

        // Create a response to get the model's reply. The mic stays enabled
        // while it is generated.
        setTimeout(() => {
            if (this.isConnected) {
                this._requestResponse('user message');
            }
        }, 100);
    }

    // A typed message's bubble (and its Studio turn, once per id).
    _showUserTextBubble(id, displayText, attachments, timestamp) {
        this.upsertMessage(id, 'user', displayText, true, timestamp, {
            inputType: 'text',
            attachments: attachments.map((attachment) => ({
                kind: attachment.kind,
                name: attachment.name,
                src: attachment.kind === 'image' ? (attachment.dataUrl || null) : null
            }))
        });
    }

    // Two sends in the same millisecond (a double tap) must not share a bubble.
    _newUserTextId(timestamp) {
        let id = `user-text-${timestamp}`;
        for (let n = 1; (this.messages || []).some((m) => m.id === id) || (this._pendingTextMessages || []).some((p) => p && p.id === id); n++) id = `user-text-${timestamp}-${n}`;
        return id;
    }

    // The single data-channel message a user turn becomes. consumeFocus:false
    // is for size checks before queueing — the element-focus hint is
    // single-use and must survive until the real send.
    _buildUserItemMessage(text, attachments, { consumeFocus = true } = {}) {
        // If the bridge told us the user just clicked / focused / selected
        // something on the host page, prepend that as a silent context line
        // so Erica can cite the specific element without the user having to
        // describe it. Consume it (single-use) so a stale focus doesn't leak
        // into unrelated later turns.
        let sendText = text || 'Please review the attached file(s).';
        try {
            const focus = this._lastElementFocus;
            if (focus && (Date.now() - focus.at) < 60000) {
                const kindLabel = focus.kind === 'selection' ? 'selected' :
                    focus.kind === 'click' ? 'clicked on' : 'focused on';
                const desc = focus.hint || focus.text;
                if (desc) {
                    sendText = '[Context — user just ' + kindLabel + ' on the page: '
                        + desc.slice(0, 300) + ']\n\n' + sendText;
                }
                if (consumeFocus) this._lastElementFocus = null;
            }
        } catch (_) { /* non-fatal */ }

        // Realtime accepts text/image content for a user message. Text-like
        // files are included as bounded input_text; images use data URLs.
        const textAttachments = attachments.filter((attachment) => attachment.kind === 'text');
        if (textAttachments.length) {
            sendText += textAttachments.map((attachment) => {
                const suffix = attachment.truncated ? '\n[File content truncated for safety]' : '';
                return `\n\n[Attached text file: ${attachment.name}]\n${attachment.text || ''}${suffix}`;
            }).join('');
        }
        const realtimeContent = [{
            type: 'input_text',
            text: sendText
        }];
        attachments.filter((attachment) => attachment.kind === 'image' && attachment.dataUrl)
            .forEach((attachment) => {
                realtimeContent.push({
                    type: 'input_image',
                    image_url: attachment.dataUrl,
                    detail: 'auto'
                });
            });

        return {
            type: this.voiceApiMode === 'live' ? 'response.item.create' : 'conversation.item.create',
            item: {
                type: 'message',
                role: 'user',
                content: realtimeContent
            }
        };
    }

    _userMessageFits(itemMessage) {
        const rules = window.attachmentRules;
        if (!rules || typeof rules.messageFits !== 'function') return true;
        return rules.messageFits(JSON.stringify(itemMessage), this.pc?.sctp?.maxMessageSize);
    }

    // Keep what the user composed and say why it didn't go.
    _refuseSend(fromComposer, reason) {
        console.warn('[Erica] Send refused:', reason);
        if (!fromComposer && this._composerAttachmentsQueued && typeof this.markAttachmentsSending === 'function') {
            this._composerAttachmentsQueued = false;
            this.markAttachmentsSending(false);
        }
        if (typeof this.showAttachmentError === 'function') this.showAttachmentError(reason);
        this.updateTextButtonVisibility();
    }

    // ------------------------------------------------------------------
    // Quick-action suggestion pills (empty-chat cold-start UX)
    // ------------------------------------------------------------------
    // Three static suggestions per coaching persona, tuned to what that
    // coach is actually good at (see knowledge-base/frameworks/*.md).
    // Rendered when the chat is empty and dismissed on first user message.
    // ------------------------------------------------------------------
    _getQuickActionsForPersona(companionId, mode = 'starter') {
        // Starter set — shown on empty chat. Opens the conversation with a
        // recognisable coaching frame that plays to that persona's strengths.
        const starter = {
            Supportive: [
                "Find one small first step",
                "What's beneath this feeling?"
            ],
            Directive: [
                "What's my next best step?",
                "Help me decide, fast"
            ],
            Discovery: [
                "What am I not seeing?",
                "Ask me a hard question"
            ],
            Empowering: [
                "What are my real options?",
                "Remind me what I can do"
            ],
            Exploratory: [
                "What patterns do you see?",
                "Explore this with me"
            ],
            Guidance: [
                "What have others tried?",
                "Give me the lay of the land"
            ],
            Nurturing: [
                "Just let me process",
                "Help me name this feeling"
            ],
            Strengths: [
                "Remind me what I do well",
                "What's actually working here?"
            ]
        };

        // Continuation set — shown after each assistant reply. Meant to keep
        // the conversation moving forward with beats natural to that persona.
        const continuation = {
            Supportive: [
                "What's a small next step?",
                "What's underneath what I said?"
            ],
            Directive: [
                "What do I do next?",
                "Am I overthinking this?"
            ],
            Discovery: [
                "Ask me a harder question",
                "What am I still missing?"
            ],
            Empowering: [
                "Show me my options again",
                "Help me commit to a choice"
            ],
            Exploratory: [
                "Go deeper on that",
                "What pattern is this part of?"
            ],
            Guidance: [
                "Show me an example",
                "What would you try first?"
            ],
            Nurturing: [
                "Say more about that",
                "Help me name this feeling"
            ],
            Strengths: [
                "What strength can I use here?",
                "Point out what's working"
            ]
        };

        const universalStarter = [
            "Help me clarify my focus",
            "I have a decision to make"
        ];
        const universalContinuation = [
            "Tell me more",
            "What's a good next step?"
        ];

        const fallback = mode === 'continuation'
            ? (continuation[companionId] || universalContinuation)
            : (starter[companionId] || universalStarter);
        if (mode === 'starter' && typeof window.coachUiRules?.contextualStarterSuggestions === 'function') {
            return window.coachUiRules.contextualStarterSuggestions(this.userActivityMarkdown, fallback);
        }
        return fallback;
    }

    _paintQuickActionButtons(suggestions) {
        const container = document.getElementById('quickActions');
        if (!container) return;
        const buttons = container.querySelectorAll('.quickActionBtn');
        buttons.forEach((btn, i) => {
            const suggestion = suggestions[i] || '';
            btn.textContent = suggestion;
            // Remove any loading-state classes when painting real content.
            // bg-gray-50 is the chip's own resting color (index.html) —
            // deliberately NOT the user bubble's color; these are chips
            // docked above the composer, not previews of a sent message.
            btn.classList.remove('animate-pulse', 'text-transparent', 'select-none', 'pointer-events-none', 'bg-gray-100');
            btn.classList.add('bg-gray-50');
            if (!suggestion) {
                btn.classList.add('hidden');
                btn.onclick = null;
                return;
            }
            btn.classList.remove('hidden');
            btn.onclick = () => {
                if (typeof this.sendTextMessage === 'function') {
                    this._nextTurnInputType = { type: 'pill', until: Date.now() + 2000 };
                    this.sendTextMessage(suggestion);
                }
            };
        });
    }

    /**
     * Paint the pills in a "loading" (skeleton) state — grey pulsing bars,
     * non-clickable. Used while we wait for dynamic suggestions to arrive.
     * Placeholder widths vary so it doesn't look like 3 identical rectangles.
     */
    _paintQuickActionSkeleton() {
        const container = document.getElementById('quickActions');
        if (!container) return;
        const placeholders = ['                      ', // ~22 nbsps
                              '                 ',                                             // ~17
                              '                   '];                              // ~19
        const buttons = container.querySelectorAll('.quickActionBtn');
        buttons.forEach((btn, i) => {
            btn.textContent = placeholders[i] || '         ';
            btn.classList.remove('hidden', 'bg-gray-50');
            btn.classList.add('animate-pulse', 'bg-gray-100', 'text-transparent', 'select-none', 'pointer-events-none');
            btn.onclick = null;
        });
    }

    async _syncUserActivityIntoPrompt() {
        console.log('[Erica.activitySync] 🔵 START');
        // Wait for an identifier we can hand to /api/user-activity. Signed-in
        // users have userId in the URL; guests get an objectId bridged from
        // the parent page via postMessage (window.__ttCleverTapId) — that
        // arrives shortly after boot, so poll for up to ~5s.
        const activityUserId = this.getUserIdFromURL();
        // Allow ?objectId=... in the URL as a testing/debug override so we can
        // exercise the flow without needing the parent-page CleverTap bridge.
        let activityObjectId = null;
        try {
            const urlObj = new URLSearchParams(window.location.search).get('objectId');
            if (urlObj) activityObjectId = String(urlObj);
        } catch (_) { /* non-fatal */ }
        if (!activityObjectId && typeof window !== 'undefined' && window.__ttCleverTapId) {
            activityObjectId = String(window.__ttCleverTapId);
        }
        console.log('[Erica.activitySync] identity check', { activityUserId, activityObjectId });
        if (!activityUserId && !activityObjectId) {
            console.log('[Erica.activitySync] polling for window.__ttCleverTapId (up to 5s)…');
            for (let i = 0; i < 25 && !activityObjectId; i++) {
                await new Promise((r) => setTimeout(r, 200));
                activityObjectId = (typeof window !== 'undefined' && window.__ttCleverTapId) ? String(window.__ttCleverTapId) : null;
            }
            if (!activityObjectId) {
                console.warn('[Erica.activitySync] ❌ no identifier available after 5s polling — bailing');
                return;
            }
            console.log('[Erica.activitySync] ✓ got objectId after polling:', activityObjectId);
        }

        try {
            const body = activityUserId
                ? { userId: activityUserId }
                : { objectId: activityObjectId };
            console.log('[Erica.activitySync] 📡 POST /api/user-activity', body);
            const resp = await this.memberFetch(this.apiUrl('/api/user-activity'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            console.log('[Erica.activitySync] response status:', resp.status);
            if (!resp.ok) {
                const txt = await resp.text().catch(() => '');
                console.warn('[Erica.activitySync] ❌ non-OK, body:', txt.slice(0, 300));
                return;
            }
            const data = await resp.json();
            const events = Array.isArray(data.events) ? data.events : [];
            console.log('[Erica.activitySync] events returned:', events.length, events.map(e => e.name));
            if (events.length === 0) {
                console.log('[Erica.activitySync] ⚠️ 0 events, nothing to inject');
                return;
            }

            const now = Date.now();
            const DAY = 24 * 60 * 60 * 1000;
            const daysAgo = (ts) => Math.max(0, Math.floor((now - (ts || now)) / DAY));
            const isoDate = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : 'unknown');
            const humanRec = (d) => d === 0 ? 'today'
                : d === 1 ? 'yesterday'
                : d < 7 ? `${d} days ago`
                : d < 30 ? `${d} days ago`
                : `${Math.floor(d / 30)} months ago`;

            const sorted = [...events].sort((a, b) => (b.ts || 0) - (a.ts || 0));

            // Split by RECENCY. What matters most for a coach is "what did you
            // just do RIGHT NOW", not lifetime totals. Framing must make that
            // obvious to the model — earlier version used raw counts which
            // read as "you did this 92x today" and confused both the model
            // and the user reading her responses.
            const today = sorted.filter((e) => daysAgo(e.ts) === 0);
            const thisWeek = sorted.filter((e) => { const d = daysAgo(e.ts); return d > 0 && d < 7; });
            const older = sorted.filter((e) => daysAgo(e.ts) >= 7).slice(0, 8);

            const fmtLine = (e) => {
                const total = e.count > 1 ? ` (${e.count}x lifetime on this device, first: ${isoDate(e.firstSeenTs)})` : '';
                return `- ${e.name}${total}`;
            };
            const fmtOlder = (e) => {
                const rec = humanRec(daysAgo(e.ts));
                return `- ${e.name} — last ${rec}${e.count > 1 ? ` (${e.count}x lifetime)` : ''}`;
            };

            const sections = [];
            if (today.length) {
                sections.push('TODAY (this current session — most important):');
                sections.push(today.map(fmtLine).join('\n'));
            }
            if (thisWeek.length) {
                sections.push('');
                sections.push('EARLIER THIS WEEK:');
                sections.push(thisWeek.map(fmtOlder).join('\n'));
            }
            if (older.length) {
                sections.push('');
                sections.push('OVER TIME (historical, use only if the user asks about long-term patterns):');
                sections.push(older.map(fmtOlder).join('\n'));
            }
            if (sections.length === 0) {
                sections.push('(no activity available for this user)');
            }

            const activityBlock = [
                '',
                '=== USER ACTIVITY TIMELINE (live, from platform telemetry) ===',
                'THIS IS CRITICAL CONTEXT. Below is what THIS user has done on our platform.',
                'Counts labelled "lifetime" are TOTAL ever done on this device — not "did today". Do not confuse the two.',
                '',
                'MANDATORY BEHAVIOUR:',
                '- In your VERY FIRST turn with this user, reference at least one specific thing from the TODAY section (naturally, e.g. "I noticed you were exploring X — how are you feeling about it?" — NOT "your telemetry shows...").',
                '- Whenever the user is vague ("I want to talk", "help me think"), anchor on something concrete from TODAY.',
                '- NEVER read counts aloud, never mention "telemetry" or "your history" or "the system". Just talk like a coach who paid attention.',
                '- If TODAY is empty but EARLIER THIS WEEK has entries, use those instead.',
                '- If suggestions or next-steps come up, prefer options that build on TODAY\'s activity.',
                '',
                sections.join('\n'),
                '=== END USER ACTIVITY TIMELINE ==='
            ].join('\n');

            // PREPEND (not append) so the model sees this block up front rather
            // than buried after ~120k characters of grounding + reasoning
            // directives, which was silently ignoring it in practice.
            //
            // Idempotent: strip any previous activity block BEFORE prepending
            // the fresh one — periodic re-sync (every 90s) would otherwise
            // stack duplicates.
            let baseInstructions = this.customInstructions || '';
            baseInstructions = baseInstructions.replace(
                /\n?=== USER ACTIVITY TIMELINE \(live[\s\S]*?=== END USER ACTIVITY TIMELINE ===\n?/g,
                ''
            );
            const beforeLen = baseInstructions.length;
            this.customInstructions = activityBlock + '\n\n' + baseInstructions;
            this.userActivityMarkdown = activityBlock;
            console.log('[Erica.activitySync] 📊 injected — customInstructions', beforeLen, '→', this.customInstructions.length, 'chars');
            console.log('[Erica.activitySync] block preview:\n' + activityBlock);
            const activityChanged = activityBlock !== this._lastActivityBlock;
            this._lastActivityBlock = activityBlock;
            if (this.isConnected) {
                console.log(`[Erica.activitySync] 🔁 re-configuring the ${this.voiceApiMode} session with activity in prompt${activityChanged ? '' : ' (unchanged)'}`);
                this._refreshSessionInstructions('activity timeline', { changed: activityChanged });
            } else {
                console.warn('[Erica.activitySync] ⚠️ NOT connected yet — activity is stored, will be picked up on first configureSession call');
            }
            try {
                if (typeof this.renderQuickActions === 'function') {
                    this.renderQuickActions();
                }
            } catch (_) { /* non-fatal */ }
        } catch (e) {
            console.warn('[Erica] user activity injection failed:', e?.message || e);
        }
    }

    // Silent parent-page snapshot at boot (and on periodic refresh). Same
    // pattern as _syncUserActivityIntoPrompt: fetch → build block → strip
    // any previous block → prepend → reconfigure session. This is what
    // grounds Erica's FIRST turn in the page the user is actually reading
    // instead of forcing them to say "look at my page first".
    async _syncPageContextIntoPrompt() {
        try {
            const snap = await this._requestPageContextFromBridge(1500);
            if (!snap || !snap.text) return;

            const headingsStr = Array.isArray(snap.headings) && snap.headings.length
                ? snap.headings.slice(0, 12).map((h) => `- ${h}`).join('\n')
                : '(none extracted)';

            // Cap text at 4 KB — enough to ground, small enough that it
            // doesn't dominate the ~18 KB instructions budget. A report page
            // is longer: the block says it is only the start, so Erica fetches
            // the whole page (get_page_context) before comparing areas instead
            // of answering from the first part (production QA, GUEST-01).
            const bodyText = (snap.text || '').slice(0, 4000);
            const pageChars = Math.max(Number(snap.totalChars) || 0, (snap.text || '').length);
            const visibleLabel = pageChars > bodyText.length
                ? `Visible text (only the first ${bodyText.length} of ${pageChars} characters of this page: before comparing areas or answering about anything not shown here, call get_page_context for the whole page; never guess the rest):`
                : 'Visible text:';

            const pageBlock = [
                '',
                '=== CURRENT PAGE CONTEXT (live — what the user is looking at) ===',
                'This is the page the user is on right now (it may have changed since:',
                'call get_page_context again when they refer to it).',
                '',
                'RULES (STRICT):',
                '- When the user refers to this page, this report or what they are',
                '  looking at, name its specifics (their own results: which areas stand',
                '  out most and least, what the page says) so it is obvious you looked.',
                '  Say result or pattern, never score. Summarise; do not read it aloud.',
                '- The page is a distillation shown TO the user, not your source of',
                '  depth. For SUBSTANCE (what a trait means, how a competency develops,',
                '  why a result matters, what to do about it) call search_knowledge: the',
                '  semantic store — competency frameworks, courses, quizzes, company',
                '  information — carries what the page does not.',
                '- Connect the two: "your report shows X, and the reason that matters',
                '  is [answer grounded in search_knowledge]".',
                '',
                'Title: ' + (snap.title || '(untitled)'),
                'URL: ' + (snap.url || '(unknown)'),
                '',
                'Section outline:',
                headingsStr,
                '',
                visibleLabel,
                bodyText,
                '=== END CURRENT PAGE CONTEXT ==='
            ].join('\n');

            let base = this.customInstructions || '';
            base = base.replace(
                /\n?=== CURRENT PAGE CONTEXT \(live[\s\S]*?=== END CURRENT PAGE CONTEXT ===\n?/g,
                ''
            );
            this.customInstructions = pageBlock + '\n\n' + base;
            const pageChanged = pageBlock !== this._lastPageBlock;
            this._lastPageBlock = pageBlock;

            if (this.isConnected) {
                console.log('[Erica] 🌐 Page context injected into prompt:', {
                    title: snap.title,
                    headings: (snap.headings || []).length,
                    textChars: bodyText.length,
                    changed: pageChanged
                });
                this._refreshSessionInstructions('page context', { changed: pageChanged });
            }
        } catch (e) {
            console.warn('[Erica] page context injection failed:', e?.message || e);
        }
    }

    async _fetchDynamicFollowUps() {
        // Grab the tail of the conversation. Use this.messages (the canonical
        // in-memory store) so we get the exact final text after streaming.
        // Cap at 8 recent turns to keep the request small and the model
        // focused on what just happened.
        const src = Array.isArray(this.messages) ? this.messages.slice(-8) : [];
        const messages = src
            .filter((m) => m && typeof m.text === 'string' && m.text.trim())
            .map((m) => ({
                role: (m.role === 'user') ? 'user' : 'coach',
                content: m.text.trim()
            }));

        const activity = (typeof this.userActivityMarkdown === 'string' && this.userActivityMarkdown.trim())
            ? this.userActivityMarkdown
            : null;

        // Need EITHER a conversation to react to OR live activity to ground
        // starter suggestions; without either the server can't produce
        // anything meaningful.
        if (messages.length === 0 && !activity) return null;

        const personaLabel =
            (this.currentVoiceProfile && (this.currentVoiceProfile.label || this.currentVoiceProfile.companionId)) ||
            this.selectedCompanionId || '';

        try {
            const url = this.apiUrl('/api/suggest-followups');
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ messages, persona: personaLabel, activity })
            });
            if (!resp.ok) return null;
            const data = await resp.json();
            if (Array.isArray(data.suggestions) && data.suggestions.length > 0) {
                const fallback = this._getQuickActionsForPersona(this.selectedCompanionId, 'continuation');
                return typeof window.coachUiRules?.filterSuggestions === 'function'
                    ? window.coachUiRules.filterSuggestions(data.suggestions, fallback)
                    : data.suggestions.slice(0, 2);
            }
        } catch (e) {
            console.warn('[Erica] suggest-followups fetch failed:', e?.message || e);
        }
        return null;
    }

    renderQuickActions(mode, wasChatNearBottom) {
        // wasChatNearBottom: an optional snapshot of isChatNearBottom() taken
        // BEFORE this reply started rendering. When provided, it — not a
        // fresh isChatNearBottom() call — decides whether to follow-scroll to
        // reveal the pills. Re-checking fresh here is wrong: by the time this
        // runs, upsertMessage has already jumped the scroll position to put
        // the message's TOP in view (scrollMessageTopIntoView), which is
        // rarely "near bottom" for any non-trivial reply. Checking against a
        // position we ourselves just created (instead of one the user chose)
        // produced false negatives that silently skipped the pill reveal,
        // leaving the view stuck with the message's tail hidden behind the
        // fixed composer bar.
        const followScroll = typeof wasChatNearBottom === 'boolean'
            ? () => wasChatNearBottom
            : () => (typeof this.isChatNearBottom !== 'function' || this.isChatNearBottom());
        if (!this._suggestionPillsEnabled()) { this.hideQuickActions(); return; }
        const container = document.getElementById('quickActions');
        if (!container) return;

        const chatMsgs = document.getElementById('chatMessages');
        if (!chatMsgs) return;

        // Auto-detect mode: empty chat -> starter, otherwise continuation.
        // Exclude the pill container itself from the "chat is empty" check.
        const messageChildren = Array.from(chatMsgs.children).filter((el) => el.id !== 'quickActions');
        const chatEmpty = messageChildren.length === 0;
        const resolvedMode = mode || (chatEmpty ? 'starter' : 'continuation');

        // NOTE: previously we hid pills entirely during voice-recording. That
        // caused "sometimes no pills after starting a call" — the guard was
        // too aggressive. Pills work fine alongside call mode (user can still
        // tap one to inject a text turn), so we render regardless of isRecording.

        // #quickActions lives permanently docked above the composer (see
        // index.html) — no re-parenting into #chatMessages. It used to be
        // moved into the chat flow after the latest bubble, which was
        // exactly why it could be mistaken for a sent message: it WAS,
        // structurally, the newest thing in the transcript.
        container.classList.remove('hidden');

        // Paint decision. Guiding principle: ONE visible pill transition per
        // turn. No skeleton flash, no morph. Pills reveal once with their
        // final content.
        //
        //   - starter mode WITH activity  -> paint persona defaults instantly
        //     (they're a reasonable fallback), then fetch activity-grounded
        //     suggestions in the background and swap them in when they arrive.
        //   - starter mode WITHOUT activity -> persona defaults (instant,
        //     no fetch — server can't ground without messages or activity).
        //   - continuation mode with real conversation -> KEEP HIDDEN. Fire
        //     fetch in the background. Reveal pills ONCE when the fetch
        //     resolves. If it times out (>3s), reveal persona defaults then.
        //     This is what eliminates the "skeleton flash then swap" flicker
        //     that the user called out.
        const hasActivity = !!(typeof this.userActivityMarkdown === 'string' && this.userActivityMarkdown.trim());
        const wantDynamic = (resolvedMode === 'continuation' && messageChildren.length >= 1)
            || (resolvedMode === 'starter' && hasActivity);
        const isContinuation = resolvedMode === 'continuation';

        if (!wantDynamic) {
            // Nothing to fetch — reveal defaults immediately.
            container.classList.remove('hidden');
            const staticSuggestions = this._getQuickActionsForPersona(this.selectedCompanionId, resolvedMode);
            this._paintQuickActionButtons(staticSuggestions);
        } else if (isContinuation) {
            // Keep hidden until fetch resolves; reveal is deferred to the
            // .then/.catch branch below.
            container.classList.add('hidden');
        } else {
            // starter + activity: reveal defaults NOW, upgrade in place on
            // resolve. This is the only mid-turn morph we allow, and it's
            // pre-send (user hasn't done anything yet), so it feels calm.
            container.classList.remove('hidden');
            const staticSuggestions = this._getQuickActionsForPersona(this.selectedCompanionId, resolvedMode);
            this._paintQuickActionButtons(staticSuggestions);
        }

        // Scroll into view so the user sees the pills (only if visible AND
        // user is still following the latest — respect scroll-away).
        const scrollContainer = document.getElementById('chatContainer');
        if (scrollContainer && !container.classList.contains('hidden')) {
            requestAnimationFrame(() => {
                if (!followScroll()) return;
                scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' });
            });
        }

        if (!wantDynamic) return;

        // Bump a token so stale responses (from earlier turns) can't overwrite
        // a newer set of suggestions.
        this._quickActionsFetchToken = (this._quickActionsFetchToken || 0) + 1;
        const myToken = this._quickActionsFetchToken;

        const revealWithDefaults = () => {
            const staticSuggestions = this._getQuickActionsForPersona(this.selectedCompanionId, resolvedMode);
            this._paintQuickActionButtons(staticSuggestions);
            container.classList.remove('hidden');
            if (scrollContainer) {
                requestAnimationFrame(() => {
                    if (!followScroll()) return;
                    scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' });
                });
            }
        };

        // Timeout guard: after 3s, reveal persona defaults so the user isn't
        // waiting silently for pills that may never come.
        const timeoutId = setTimeout(() => {
            if (myToken !== this._quickActionsFetchToken) return;
            if (!container.classList.contains('hidden')) return; // already revealed by fetch
            console.warn('[Erica] suggest-followups slow, revealing persona defaults');
            revealWithDefaults();
        }, 3000);

        this._fetchDynamicFollowUps().then((dynamic) => {
            clearTimeout(timeoutId);
            if (myToken !== this._quickActionsFetchToken) return;

            if (dynamic && dynamic.length > 0) {
                console.log('[Erica] 🎯 dynamic follow-ups:', dynamic);
                this._paintQuickActionButtons(dynamic);
                container.classList.remove('hidden');
                if (scrollContainer) {
                    requestAnimationFrame(() => {
                    if (!followScroll()) return;
                    scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' });
                });
                }
            } else {
                revealWithDefaults();
            }
        }).catch(() => {
            clearTimeout(timeoutId);
            if (myToken !== this._quickActionsFetchToken) return;
            revealWithDefaults();
        });
    }

    hideQuickActions() {
        const container = document.getElementById('quickActions');
        if (container) container.classList.add('hidden');
    }

    // Suggestion pills are off: Varsha's review (14 Oct 2026) found them "a
    // distraction and a visual hurdle", and Willian removed them (29 Oct).
    // Off means no bar, no /api/suggest-followups call and no labels for the
    // icon's hover hints. ?pills=1 on the coach page brings them back for
    // staff testing.
    _suggestionPillsEnabled() {
        try { return new URLSearchParams(window.location.search || '').get('pills') === '1'; } catch (_) { return false; }
    }

    // The header's minimise button asks the bridge that opened the panel
    // (CT_BRIDGE_EXPANDED) to fold it back to the corner icon.
    _showMinimizeButton(bridge, origin) {
        const btn = document.getElementById('minimizeChatBtn');
        if (!btn) return;
        this._bridgeWindow = bridge;
        this._bridgeOrigin = origin;
        btn.classList.remove('hidden');
        if (btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.addEventListener('click', () => {
            try { this._bridgeWindow.postMessage({ type: 'MINIMIZE_TO_ICON' }, this._bridgeOrigin); } catch (_) { /* non-fatal */ }
        });
    }

    // What the icon's hover hints show (GET_PILL_LABELS from the bridge).
    _pillLabels() {
        if (!this._suggestionPillsEnabled()) return [];
        const container = document.getElementById('quickActions');
        const btns = container ? Array.from(container.querySelectorAll('.quickActionBtn')) : [];
        return btns
            .map((b) => (b.textContent || '').trim())
            .filter((t) => t && !/^\s*$/.test(t));
    }

    setSelectedVoice(voice, thumb, character, companionId = null, skipSave = false) {
        if (!voice) return;
        this.selectedVoice = voice;
        if (companionId) {
            this.selectedCompanionId = String(companionId);
        }
        // Store character name as fallback for analytics when voiceProfiles aren't loaded yet
        if (character && character !== 'Coach') {
            this._selectedCharacterName = String(character);
        }

        // Update voice profile based on OpenAI voice
        this.updateVoiceProfile(voice);

        // Update status label to reflect current voice
        // The name this person gave this coach (their settings, on the server).
        const storedName = this._customNameFor ? this._customNameFor(this._currentCompanionId()) : null;
        if (this.currentVoiceProfile) {
            if (!this.currentVoiceProfile._baseName) this.currentVoiceProfile._baseName = this.currentVoiceProfile.character;
            this.currentVoiceProfile.character = storedName ? String(storedName) : this.currentVoiceProfile._baseName;
        }
        if (this.statusText) {
            const label =
                (storedName) ||
                (this.currentVoiceProfile && this.currentVoiceProfile.character) ||
                (this.currentVoiceProfile && this.currentVoiceProfile.label) ||
                character ||
                voice;
            this.statusText.textContent = label || '';
        }

        // Update thumbnail in selector button
        const resolvedThumb = thumb || this.resolveCompanionThumb(this.currentVoiceProfile);
        if (resolvedThumb) {
            this.currentVoiceThumbUrl = resolvedThumb;
        }
        if (resolvedThumb && this.currentVoiceThumb) {
            this.currentVoiceThumb.src = resolvedThumb;
            this.currentVoiceThumb.alt = character || voice;
        }

        // Reset speaking state and show idle video
        this.isBotSpeaking = false;
        this.botAudioReady = false;
        this.currentVideoState = 'idle';
        this.lastAudioTime = 0;
        this.silentIntervals = 0;
        this.progressIntervals = 0;
        this.updateCurrentVoiceVideo('idle');

        // Update UI active state
        // New Logic: dynamic coach list items
        const coachItems = document.querySelectorAll('.coachListItem');
        if (coachItems && coachItems.length > 0) {
            coachItems.forEach((item) => {
                const itemId = item.getAttribute('data-companion-id');
                const itemVoice = item.getAttribute('data-voice');

                // Match by ID preferred, fallback to voice
                let isActive = false;
                if (this.selectedCompanionId && itemId && String(itemId) === String(this.selectedCompanionId)) {
                    isActive = true;
                } else if (!this.selectedCompanionId && itemVoice === voice) {
                    isActive = true;
                }

                // Update Class
                if (isActive) {
                    item.classList.add('active-coach');
                } else {
                    item.classList.remove('active-coach');
                }

                // Update "Active" badge and Button Text
                const badgeContainer = item.querySelector('h3')?.parentElement;
                const existingBadge = badgeContainer?.querySelector('span.text-primary');
                const btn = item.querySelector('.connect-action-btn');

                if (isActive) {
                    // Add badge if missing
                    if (badgeContainer && !existingBadge) {
                        const badge = document.createElement('span');
                        badge.className = 'text-xs text-primary font-medium';
                        badge.textContent = '● Active';
                        badgeContainer.appendChild(badge);
                    }
                    // Update button
                    if (btn) {
                        // btn.textContent wipes out the icon, so we carefuly update text node only
                        // But simpler: just HTML replacement is robust enough here
                        btn.innerHTML = `Resume <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="text-iconColor group-hover:text-gray-600"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
                    }
                } else {
                    // Remove badge if present
                    if (existingBadge) {
                        existingBadge.remove();
                    }
                    // Update button
                    if (btn) {
                        btn.innerHTML = `Connect <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="text-iconColor group-hover:text-gray-600"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
                    }
                }
            });
        }

        // Legacy sidebar items support
        if (this.voiceItems && this.voiceItems.length > 0) {
            this.voiceItems.forEach((item) => {
                if (item.getAttribute('data-voice') === voice) {
                    item.classList.add('active');
                } else {
                    item.classList.remove('active');
                }
            });
        }

        // Update voice menu items
        if (this.voiceMenuItems && this.voiceMenuItems.length > 0) {
            this.voiceMenuItems.forEach((item) => {
                if (item.getAttribute('data-voice') === voice) {
                    item.classList.add('active');
                } else {
                    item.classList.remove('active');
                }
            });
        }

        // Refresh agent details panel fields
        this.populateAgentDetailsPanel();

        // Save state when coach is selected
        // Save state when coach is selected (unless skipped during restore)
        if (!skipSave) {
            this.saveCurrentState(this.isRecording ? 'call' : 'chat');
        }

        // Analytics: Selected Persona (sends to both iframe + native bridge)
        if (this.analyticsSession) {
            this.trackCoachEvent('Selected Persona', {});
        }

        // Refresh the empty-state quick-action pills with suggestions matching
        // the newly-selected coach. Renders only if the chat is still empty;
        // becomes a no-op once the conversation has started.
        try { this.renderQuickActions(); } catch (_) { /* non-fatal */ }

        this._announcePersonaToHost();
        if (typeof this._updateCoachChip === 'function') this._updateCoachChip();
    }

    // Tells the host page (bridge.js) which persona is active, so the corner
    // icon shows that persona instead of always Erica.
    _announcePersonaToHost() {
        const keyOf = window.coachUiRules?.personaAssetKey;
        if (typeof keyOf !== 'function') return;
        const key = keyOf(this.currentVoiceProfile) || keyOf({ thumb: this.currentVoiceThumbUrl });
        if (!key || key === this._announcedPersonaKey) return;
        this._announcedPersonaKey = key;
        // The still's exact file name: thumbs are not all TitleCase (omar-thumb.png).
        const thumbFile = (String(this.currentVoiceThumbUrl || '').match(/([A-Za-z]+-thumb\.png)(?:[?#].*)?$/) || [])[1];
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ type: 'CT_ICON_PERSONA', key, thumb: thumbFile || null }, '*');
            }
        } catch (_) { /* non-fatal */ }
    }

    resolveCompanionThumb(profile) {
        if (!profile) return null;
        let t = profile.thumb;
        if (t) {
            // Already absolute?
            if (t.startsWith('http://') || t.startsWith('https://')) return t;
            // Otherwise resolve via apiUrl
            return this.apiUrl(t);
        }
        return null;
    }

    // Video playback methods - supports both idle and speaking animations
    setCoachSpeakingState(isSpeaking) {
        const nextState = !!isSpeaking;
        if (this.isBotSpeaking === nextState) return;
        this.isBotSpeaking = nextState;
        this.updateCurrentVoiceVideo(nextState ? 'speaking' : 'idle');
    }

    updateCurrentVoiceVideo(state) {
        // Broadcast avatar animation state to the parent-page bridge so
        // the persistent corner-icon can animate in sync with the coach's
        // in-iframe avatar. Fires on every state transition (idle/speaking).
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ type: 'CT_ICON_ANIMATION', name: state }, '*');
            }
        } catch (_) { /* non-fatal */ }

        if (!this.currentVoiceProfile || !this.currentVoiceVideo || !this.currentVoiceThumb) return;

        // Speaking uses the dedicated loop; idle uses the high-resolution
        // resting clip. Both fall back safely to the profile thumbnail/path.
        let videoPath = state === 'speaking'
            ? (this.currentVoiceProfile.speakingVideo || this.currentVoiceProfile.idleVideo)
            : this.currentVoiceProfile.idleVideo;
        if (state !== 'speaking' && videoPath && videoPath.includes('/idle/')) {
            const largeCandidate = videoPath.replace('/idle/', '/idle/84p/');
            videoPath = largeCandidate || videoPath;
        }

        if (!videoPath) {
            // No video available, ensure image is shown
            this.currentVoiceVideo.style.display = 'none';
            this.currentVoiceThumb.style.display = 'block';
            this.currentVideoState = state;
            return;
        }

        // Don't update if we're already showing the correct video
        if (this.currentVideoState === state && this.currentVoiceVideo.classList.contains('playing')) {
            return;
        }

        this.currentVideoState = state;
        const video = this.currentVoiceVideo;
        const sources = video.querySelectorAll('source');

        // Check if we need to change the video source
        const webmPath = videoPath.replace(/\.mp4$/, '.webm');
        const currentWebmSrc = sources[0].getAttribute('src');
        const currentMp4Src = sources[1].getAttribute('src');

        // Only reload if the source has changed
        if (currentWebmSrc !== webmPath || currentMp4Src !== videoPath) {
            sources[0].src = webmPath; // WebM source
            sources[1].src = videoPath; // MP4 fallback

            // Keep thumbnail visible by default until video loads
            this.currentVoiceThumb.style.display = 'block';
            video.style.display = 'none';

            // Handle video load errors (only if ALL sources fail)
            const handleVideoError = () => {
                video.style.display = 'none';
                this.currentVoiceThumb.style.display = 'block';
                video.removeEventListener('error', handleVideoError);
                video.removeEventListener('canplay', handleVideoSuccess);
            };

            // Handle successful video load
            const handleVideoSuccess = () => {
                // Video is ready, show it and hide thumbnail
                video.style.display = 'block';
                this.currentVoiceThumb.style.display = 'none';
                video.removeEventListener('canplay', handleVideoSuccess);
                // Try to play
                video.play().then(() => {
                    video.classList.add('playing');
                }).catch(() => {
                    // If play fails, show thumbnail
                    video.style.display = 'none';
                    this.currentVoiceThumb.style.display = 'block';
                });
            };

            video.addEventListener('error', handleVideoError, { once: true });
            video.addEventListener('canplay', handleVideoSuccess, { once: true });
            video.load();
        } else {
            // Source hasn't changed, check if video is ready
            if (video.readyState >= 2 && !video.paused) {
                video.style.display = 'block';
                this.currentVoiceThumb.style.display = 'none';
            } else if (video.readyState >= 2) {
                // Video is loaded but paused, try to play
                video.play().then(() => {
                    video.classList.add('playing');
                    video.style.display = 'block';
                    this.currentVoiceThumb.style.display = 'none';
                }).catch(() => {
                    video.style.display = 'none';
                    this.currentVoiceThumb.style.display = 'block';
                });
            } else {
                // Video not ready, show thumbnail
                video.style.display = 'none';
                this.currentVoiceThumb.style.display = 'block';
            }
        }
    }

    playVideoForMenuItem(item, state) {
        if (!this.voiceProfiles) return;

        const character = item.getAttribute('data-character');
        const voiceKey = item.getAttribute('data-voice');
        const companionId = item.getAttribute('data-companion-id');

        const profile =
            (voiceKey && this.voiceProfilesByVoice && this.voiceProfilesByVoice[voiceKey]) ||
            (companionId && this.voiceProfilesById && this.voiceProfilesById[companionId]) ||
            (voiceKey && this.voiceProfiles && this.voiceProfiles[voiceKey]) ||
            (character && this.voiceProfiles && this.voiceProfiles[character.toLowerCase()]) ||
            null;

        if (!profile) return;

        // For the menu list, prefer the smaller idle video to avoid blur at 52px
        const videoPath = state === 'speaking'
            ? profile.speakingVideo
            : (profile.idleVideoSmall || profile.idleVideo);

        if (!videoPath) return;

        const video = item.querySelector('video');
        const img = item.querySelector('img');
        if (!video || !img) return;

        const sources = video.querySelectorAll('source');
        const webmPath = videoPath.replace(/\.mp4$/, '.webm');
        sources[0].src = webmPath; // WebM source
        sources[1].src = videoPath; // MP4 fallback

        // Handle video load errors
        const handleVideoError = () => {
            video.style.display = 'none';
            img.style.display = 'block';
            video.removeEventListener('error', handleVideoError);
        };

        video.addEventListener('error', handleVideoError, { once: true });

        video.load();
        video.style.display = 'block';
        img.style.display = 'none';

        video.play().then(() => {
            video.classList.add('playing');
        }).catch(() => {
            video.style.display = 'none';
            img.style.display = 'block';
        });
    }

    stopVideoForMenuItem(item) {
        const video = item.querySelector('video');
        const img = item.querySelector('img');
        if (video && img) {
            video.pause();
            video.currentTime = 0;
            video.classList.remove('playing');
            video.style.display = 'none';
            img.style.display = 'block';
        }
    }

    // Inline widgets (charts/tables) rendered from render_chart/render_table
    // tool calls. The widget is appended as a message-bubble-shaped block to
    // #chatMessages so it flows with the conversation and lives in the same
    // scroll/reveal system as regular bubbles.
    _renderInlineWidget({ kind, spec }) {
        const chat = document.getElementById('chatMessages');
        if (!chat) return;

        const wrapper = document.createElement('div');
        wrapper.className = 'w-full flex justify-end animate-fade-in-up';

        const bubble = document.createElement('div');
        bubble.className = 'max-w-[92%] bg-white/95 border border-primary/25 rounded-2xl rounded-br-md px-3 py-3 text-[13px] leading-relaxed text-gray-800 shadow-sm';

        if (spec.title) {
            const h = document.createElement('div');
            h.className = 'text-xs font-semibold text-primary mb-2 uppercase tracking-wide';
            h.textContent = spec.title;
            bubble.appendChild(h);
        }

        if (kind === 'chart') {
            bubble.appendChild(this._buildChartSvg(spec));
        } else if (kind === 'table') {
            bubble.appendChild(this._buildTable(spec));
        }

        wrapper.appendChild(bubble);
        // Ensure widget sits at the natural end of the chat (respects the
        // pill container detach logic in renderQuickActions).
        chat.appendChild(wrapper);

        // Follow-scroll if user is near bottom (respects the same convention
        // as regular assistant final messages).
        try {
            if (typeof this.scrollMessageTopIntoView === 'function' &&
                (typeof this.isChatNearBottom !== 'function' || this.isChatNearBottom())) {
                this.scrollMessageTopIntoView(wrapper);
            }
        } catch (_) { /* non-fatal */ }
    }

    _buildChartSvg({ type, labels, values, valueLabel }) {
        const svgNS = 'http://www.w3.org/2000/svg';

        // Radar / windmill uses a square viewport centred; different padding
        // shape from bar/line. Handled early so we don't apply bar-axis
        // metrics to a radial chart.
        if (type === 'radar') {
            const S = 260;                 // square canvas
            const cx = S / 2, cy = S / 2;
            const r = S * 0.34;            // outer ring radius
            const svg = document.createElementNS(svgNS, 'svg');
            svg.setAttribute('viewBox', `0 0 ${S} ${S}`);
            svg.setAttribute('width', '100%');
            svg.setAttribute('height', String(S));
            svg.setAttribute('role', 'img');

            const n = values.length;
            const max = Math.max(1, ...values.map((v) => Number(v) || 0));
            // Angle: start at top, go clockwise. -90° so the first axis is up.
            const angleFor = (i) => (Math.PI * 2 * i) / n - Math.PI / 2;

            // Concentric guide rings + spokes.
            [0.33, 0.66, 1].forEach((f) => {
                const ring = document.createElementNS(svgNS, 'polygon');
                let pts = '';
                for (let i = 0; i < n; i++) {
                    const a = angleFor(i);
                    pts += (cx + Math.cos(a) * r * f) + ',' + (cy + Math.sin(a) * r * f) + ' ';
                }
                ring.setAttribute('points', pts.trim());
                ring.setAttribute('fill', 'none');
                ring.setAttribute('stroke', '#e5e7eb');
                ring.setAttribute('stroke-width', '1');
                svg.appendChild(ring);
            });
            for (let i = 0; i < n; i++) {
                const a = angleFor(i);
                const spoke = document.createElementNS(svgNS, 'line');
                spoke.setAttribute('x1', cx); spoke.setAttribute('y1', cy);
                spoke.setAttribute('x2', cx + Math.cos(a) * r);
                spoke.setAttribute('y2', cy + Math.sin(a) * r);
                spoke.setAttribute('stroke', '#e5e7eb');
                spoke.setAttribute('stroke-width', '1');
                svg.appendChild(spoke);
            }

            // Filled polygon of the values.
            const shape = document.createElementNS(svgNS, 'polygon');
            let shapePts = '';
            const pointCoords = [];
            for (let i = 0; i < n; i++) {
                const a = angleFor(i);
                const v = Number(values[i]) || 0;
                const rr = (v / max) * r;
                const x = cx + Math.cos(a) * rr;
                const y = cy + Math.sin(a) * rr;
                shapePts += x + ',' + y + ' ';
                pointCoords.push({ x, y, v });
            }
            shape.setAttribute('points', shapePts.trim());
            shape.setAttribute('fill', '#14b8a6');
            shape.setAttribute('fill-opacity', '0.22');
            shape.setAttribute('stroke', '#0d9488');
            shape.setAttribute('stroke-width', '2');
            svg.appendChild(shape);

            // Value dots (subtle).
            pointCoords.forEach(({ x, y }) => {
                const c = document.createElementNS(svgNS, 'circle');
                c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', '3');
                c.setAttribute('fill', '#0d9488');
                svg.appendChild(c);
            });

            // Axis labels around the perimeter.
            const labelR = r + 14;
            for (let i = 0; i < n; i++) {
                const a = angleFor(i);
                const lx = cx + Math.cos(a) * labelR;
                const ly = cy + Math.sin(a) * labelR;
                const t = document.createElementNS(svgNS, 'text');
                const tx = Math.cos(a);
                t.setAttribute('x', lx);
                t.setAttribute('y', ly + 3);
                t.setAttribute('text-anchor', tx > 0.3 ? 'start' : tx < -0.3 ? 'end' : 'middle');
                t.setAttribute('font-size', '10');
                t.setAttribute('fill', '#374151');
                const s = String(labels[i] || '');
                t.textContent = s.length > 14 ? s.slice(0, 13) + '…' : s;
                svg.appendChild(t);
            }
            return svg;
        }

        const W = 300, H = 180;
        const padL = 30, padR = 10, padT = 12, padB = 34;
        const innerW = W - padL - padR;
        const innerH = H - padT - padB;
        const max = Math.max(1, ...values.map((v) => Number(v) || 0));

        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', String(H));
        svg.setAttribute('role', 'img');

        // Y-axis label
        if (valueLabel) {
            const yl = document.createElementNS(svgNS, 'text');
            yl.setAttribute('x', '4');
            yl.setAttribute('y', padT + 8);
            yl.setAttribute('font-size', '10');
            yl.setAttribute('fill', '#6b7280');
            yl.textContent = valueLabel;
            svg.appendChild(yl);
        }

        // Baseline
        const axis = document.createElementNS(svgNS, 'line');
        axis.setAttribute('x1', padL); axis.setAttribute('y1', padT + innerH);
        axis.setAttribute('x2', padL + innerW); axis.setAttribute('y2', padT + innerH);
        axis.setAttribute('stroke', '#e5e7eb');
        svg.appendChild(axis);

        const bandW = innerW / values.length;
        const barW = Math.max(6, bandW * 0.55);

        if (type === 'line') {
            let pts = '';
            values.forEach((v, i) => {
                const x = padL + i * bandW + bandW / 2;
                const y = padT + innerH - (Number(v) / max) * innerH;
                pts += `${x},${y} `;
                const c = document.createElementNS(svgNS, 'circle');
                c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', '3');
                c.setAttribute('fill', '#0d9488');
                svg.appendChild(c);
            });
            const path = document.createElementNS(svgNS, 'polyline');
            path.setAttribute('points', pts.trim());
            path.setAttribute('fill', 'none');
            path.setAttribute('stroke', '#0d9488');
            path.setAttribute('stroke-width', '2');
            svg.appendChild(path);
        } else {
            values.forEach((v, i) => {
                const h = (Number(v) / max) * innerH;
                const x = padL + i * bandW + (bandW - barW) / 2;
                const y = padT + innerH - h;
                const rect = document.createElementNS(svgNS, 'rect');
                rect.setAttribute('x', x); rect.setAttribute('y', y);
                rect.setAttribute('width', barW); rect.setAttribute('height', Math.max(1, h));
                rect.setAttribute('fill', '#14b8a6');
                rect.setAttribute('rx', '3');
                svg.appendChild(rect);
                // Value label above bar
                const vl = document.createElementNS(svgNS, 'text');
                vl.setAttribute('x', x + barW / 2);
                vl.setAttribute('y', y - 4);
                vl.setAttribute('text-anchor', 'middle');
                vl.setAttribute('font-size', '10');
                vl.setAttribute('fill', '#374151');
                vl.textContent = String(v);
                svg.appendChild(vl);
            });
        }

        // X-axis labels
        labels.forEach((lb, i) => {
            const t = document.createElementNS(svgNS, 'text');
            t.setAttribute('x', padL + i * bandW + bandW / 2);
            t.setAttribute('y', padT + innerH + 14);
            t.setAttribute('text-anchor', 'middle');
            t.setAttribute('font-size', '10');
            t.setAttribute('fill', '#6b7280');
            // Truncate long labels
            const s = String(lb);
            t.textContent = s.length > 12 ? s.slice(0, 11) + '…' : s;
            svg.appendChild(t);
        });

        return svg;
    }

    _buildTable({ headers, rows }) {
        const table = document.createElement('table');
        table.className = 'w-full text-[12px] border-collapse';

        const thead = document.createElement('thead');
        const trh = document.createElement('tr');
        headers.forEach((h) => {
            const th = document.createElement('th');
            th.className = 'text-left font-semibold text-primary bg-teal-50 px-2 py-1.5 border-b border-teal-200';
            th.textContent = h;
            trh.appendChild(th);
        });
        thead.appendChild(trh);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        rows.slice(0, 8).forEach((row, idx) => {
            const tr = document.createElement('tr');
            tr.className = idx % 2 === 0 ? 'bg-white/60' : 'bg-white/30';
            (row || []).forEach((cell) => {
                const td = document.createElement('td');
                td.className = 'px-2 py-1.5 border-b border-teal-100 align-top';
                td.textContent = cell == null ? '' : String(cell);
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);

        return table;
    }

    playWaveAnimation() {
        // Broadcast wave animation to parent bridge so the corner icon also
        // plays the wave GIF. Falls back to idle after ~2.5s (typical wave
        // clip length).
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ type: 'CT_ICON_ANIMATION', name: 'waving' }, '*');
                setTimeout(() => {
                    try {
                        window.parent.postMessage({ type: 'CT_ICON_ANIMATION', name: 'idle' }, '*');
                    } catch (_) { /* non-fatal */ }
                }, 2500);
            }
        } catch (_) { /* non-fatal */ }

        // Delegate to UI Layout to play wave in call mode panel
        if (window.uiLayout && typeof window.uiLayout.playCallModeWave === 'function') {
            window.uiLayout.playCallModeWave(this);
        } else {
            console.warn('[Erica] UI Layout wave function not available');
        }
    }

    stopAllVideos() {
        // Stop current voice video
        if (this.currentVoiceVideo) {
            this.currentVoiceVideo.pause();
            this.currentVoiceVideo.currentTime = 0;
            this.currentVoiceVideo.classList.remove('playing');
            this.currentVoiceVideo.style.display = 'none';
            if (this.currentVoiceThumb) {
                this.currentVoiceThumb.style.display = 'block';
            }
        }

        // Stop all menu item videos
        this.voiceMenuItems.forEach((item) => {
            this.stopVideoForMenuItem(item);
        });

        this.isBotSpeaking = false;
        this.currentVideoState = 'idle';
    }

    setVoiceControlsDisabled(disabled) {
        if (this.voiceItems && this.voiceItems.length > 0) {
            this.voiceItems.forEach((item) => {
                item.disabled = disabled;
            });
        }
        if (this.voiceMenuItems && this.voiceMenuItems.length > 0) {
            this.voiceMenuItems.forEach((item) => {
                item.disabled = disabled;
            });
        }
    }

    // Lightweight WebRTC teardown used by silent auto-reconnect. Closes the
    // dataChannel + pc + local stream, drops the remote <audio> element,
    // closes the AudioContext, clears the level intervals. Does NOT touch
    // the UI (no updateStatus, no button disabling, no pill clears) so
    // silent reconnect never flashes a "disconnected" state. Old code
    // called this.connect() directly without teardown, orphaning an
    // RTCPeerConnection + <audio> + intervals on every reconnect —
    // catastrophic on a flaky network.
    //
    // keepMic: a call is in progress. The mic stream, the AudioContext and
    // the local level loop stay, so establishConnection() re-attaches the
    // same track to the new sender. Stopping them left the reconnected call
    // "on" but deaf: no outbound RTP, no transcript, no reply.
    _teardownWebRTCOnly({ keepMic = false } = {}) {
        this._liveGuardStop();
        if (!keepMic) this._speechGateStop('teardown');
        try { if (this.dataChannel) { this.dataChannel.close(); this.dataChannel = null; } } catch (_) {}
        try { if (this.pc) { this.pc.close(); this.pc = null; } } catch (_) {}
        this.audioSender = null;
        try {
            if (this.localStream && !keepMic) {
                this.localStream.getTracks().forEach((t) => t.stop());
                this.localStream = null;
            }
        } catch (_) {}
        try {
            if (this.remoteAudio) {
                this.remoteAudio.pause();
                this.remoteAudio.srcObject = null;
                if (this.remoteAudio.parentNode) this.remoteAudio.parentNode.removeChild(this.remoteAudio);
                this.remoteAudio = null;
            }
        } catch (_) {}
        if (!keepMic) {
            try {
                if (this.audioContext) { this.audioContext.close(); this.audioContext = null; }
            } catch (_) {}
            try { if (this.audioLevelInterval) { clearInterval(this.audioLevelInterval); this.audioLevelInterval = null; } } catch (_) {}
        }
        try { if (this.audioCheckInterval) { clearInterval(this.audioCheckInterval); this.audioCheckInterval = null; } } catch (_) {}
        try { if (this.remoteLevelInterval) { clearInterval(this.remoteLevelInterval); this.remoteLevelInterval = null; } } catch (_) {}
        this.remoteAnalyser = null;
        try { if (this.remoteAudioSource) { this.remoteAudioSource.disconnect(); this.remoteAudioSource = null; } } catch (_) {}
        try { if (this.remoteAudioGain) { this.remoteAudioGain.disconnect(); this.remoteAudioGain = null; } } catch (_) {}
        try { if (this.pendingResponses) this.pendingResponses.clear(); } catch (_) {}
        try { if (this.activeAudioResponses) this.activeAudioResponses.clear(); } catch (_) {}
    }

    async disconnect() {
        this._liveGuardStop();
        // Stop recording if active
        if (this.isRecording) {
            this.stopRecording();
        }

        // Cost metering: last Live seconds + this connection's minutes, before
        // the channel that carried them goes away.
        this._flushUsageOnDisconnect('disconnect');

        // GPT-Live: ask for a graceful close so the server finalizes usage
        // cleanly. Best-effort only — not waiting for session.closed here,
        // this is the comparison spike's disconnect path, not a billing-
        // accurate one. See Managing sessions ("Close the session").
        if (this.voiceApiMode === 'live' && this.dataChannel && this.dataChannel.readyState === 'open') {
            try { this.dataChannel.send(JSON.stringify({ type: 'session.close' })); } catch (_) {}
        }

        // Close data channel
        if (this.dataChannel) {
            this.dataChannel.close();
            this.dataChannel = null;
        }

        // Close peer connection
        if (this.pc) {
            this.pc.close();
            this.pc = null;
        }
        this.audioSender = null;

        // Stop local stream
        if (this.localStream) {
            this.localStream.getTracks().forEach(track => track.stop());
            this.localStream = null;
        }

        // Stop all videos
        this.stopAllVideos();

        // Remove remote audio
        if (this.remoteAudio) {
            this.remoteAudio.pause();
            this.remoteAudio.srcObject = null;
            if (this.remoteAudio.parentNode) {
                this.remoteAudio.parentNode.removeChild(this.remoteAudio);
            }
            this.remoteAudio = null;
        }

        // Clear audio context
        if (this.audioContext) {
            this.audioContext.close();
            this.audioContext = null;
        }

        // Clear intervals
        if (this.audioLevelInterval) {
            clearInterval(this.audioLevelInterval);
            this.audioLevelInterval = null;
        }
        if (this.audioCheckInterval) {
            clearInterval(this.audioCheckInterval);
            this.audioCheckInterval = null;
        }
        if (this.remoteLevelInterval) {
            clearInterval(this.remoteLevelInterval);
            this.remoteLevelInterval = null;
        }
        // Clear session inactivity timer
        this.clearSessionInactivityTimer();
        this.remoteAnalyser = null;
        if (this.remoteAudioSource) {
            try { this.remoteAudioSource.disconnect(); } catch (_) { }
            this.remoteAudioSource = null;
        }
        if (this.remoteAudioGain) {
            try { this.remoteAudioGain.disconnect(); } catch (_) { }
            this.remoteAudioGain = null;
        }
        if (window.uiLayout && typeof window.uiLayout.updateSpeakerLevel === 'function') {
            window.uiLayout.updateSpeakerLevel(this, 0);
        }

        // Reset state
        this.isConnected = false;
        this.isRecording = false;
        this.pendingResponses.clear();
        this.activeAudioResponses.clear();
        this.pendingFunctionCalls.clear();

        // Update UI
        this.updateStatus(false);
        this.callButton.disabled = true;
        this.textInput.disabled = true;
        this.sendTextButton.disabled = true;
        this.setCallAudioEnabled(false);

        // Reset UI helpers
        if (typeof this.hideLoader === 'function') this.hideLoader();
        // Mic button is already disabled via callButton alias above, but reinforcing state style
        if (typeof this.setMicButtonState === 'function') this.setMicButtonState('disabled');

        // Reset mute state
        this.isSelfMuted = false;
    }

    async reconnectWithNewVoice(options = {}) {
        // We are switching coaches/voices; on the next session we want the coach to "re-introduce"
        // even if there is existing history in the UI.
        this.openingLineSent = false;
        if (options.quiet) return this._quietReconnect(options);

        // Disconnect current connection
        await this.disconnect();

        // Wait a bit before reconnecting
        await new Promise(resolve => setTimeout(resolve, 500));

        // Reconnect with new voice
        try {
            await this.establishConnection();
            if (!options.skipOpeningLine) {
                await this._maybeSendOpeningLine({ skipIfSent: false });
            }
        } catch (error) {
            console.error('[Erica] Reconnection error:', error);
            const errorMessage = error.message || 'Unknown error occurred';
            console.warn('[Erica] Failed to reconnect:', errorMessage);
        }
    }

    // A new session outside a call (a new name or voice): nothing to see. The
    // composer stays usable and what is typed meanwhile waits for the new
    // session. Flagged as connecting until it is open, so a send in between
    // queues instead of opening a second session alongside (#35 c).
    async _quietReconnect(options) {
        this.isConnecting = true;
        let open = false;
        try {
            await this.disconnect();
            if (this.textInput) this.textInput.disabled = false;
            if (this.sendTextButton) this.sendTextButton.disabled = false;
            if (window.uiLayout && typeof window.uiLayout.updateStatusDot === 'function') window.uiLayout.updateStatusDot(this, 'connecting');
            await new Promise(resolve => setTimeout(resolve, 500));
            await this.establishConnection();
            open = await this._waitConnected(15000);
            if (open && !options.skipOpeningLine) await this._maybeSendOpeningLine({ skipIfSent: false });
        } catch (error) {
            console.error('[Erica] Quiet reconnect failed:', error?.message || error);
        } finally {
            this.isConnecting = false;
        }
        if (!open) {
            const queued = (this._pendingTextMessages || []).length;
            console.warn(`[Erica] Session NOT reopened after the quiet reconnect${queued ? ` — connecting again for ${queued} queued message(s)` : ''}`);
            if (queued) this.connect({ skipOpeningLine: true }).then(() => this._sendPendingTextMessage()).catch((e) => console.error('[Erica] Reconnect error:', e));
            // GPT-Live with nothing to send and no call: back to standby, which
            // takes the next message (and tells the app it may send again).
            else if (this.voiceApiMode === 'live' && !this._inCall() && !this.isConnected && !this.isConnecting) this._enterStandby();
        }
        return open;
    }

    // ------------------------------------------------------------------------
    // Voice Usage Limit Logic
    // ------------------------------------------------------------------------

    _getTodayString() {
        return new Date().toISOString().split('T')[0]; // "YYYY-MM-DD"
    }

    _loadVoiceUsage() {
        try {
            const raw = localStorage.getItem('erica_voice_usage_v1');
            if (!raw) return { date: this._getTodayString(), count: 0 };

            const p = JSON.parse(raw);
            const today = this._getTodayString();

            // Reset if new day
            if (p.date !== today) {
                return { date: today, count: 0 };
            }
            return p;
        } catch (e) {
            console.warn('[Erica] Error loading voice usage:', e);
            return { date: this._getTodayString(), count: 0 };
        }
    }

    _saveVoiceUsage(usageData) {
        try {
            localStorage.setItem('erica_voice_usage_v1', JSON.stringify(usageData));
        } catch (e) {
            console.error('[Erica] Error saving voice usage:', e);
        }
    }

    // The voice rule — V2 production's (AgentErica app.js checkVoiceLimit,
    // toggleMicTrack, incrementVoiceUsage), one function for every question
    // "may this person talk to the coach now?": a call's start (the call
    // button, a restored call, ?voiceMode=true) and the count after each of
    // the coach's answers in a call (AFAZERES #15: the count used to stop
    // calls under a rule the start no longer applied). Text is never limited.
    //   'login'  a guest (no member id in the URL): voice needs an account.
    //   'limit'  a member who has used today's allowance: questionsLimit
    //            coach answers in calls per UTC day, from the preparation
    //            (Wix: 25, or 200000 on a paid plan). Not loaded: no limit.
    //   null     allowed.
    // Used today: the larger of this device's count and the member's voice
    // questions today in their saved history (_serverVoiceUsageCount).
    voiceRefusal() {
        if (!this.getUserIdFromURL()) return 'login';
        if (!this.questionsLimit) return null;
        return this._voiceUsedToday() >= this.questionsLimit ? 'limit' : null;
    }

    _voiceUsedToday() {
        return Math.max(this._loadVoiceUsage().count || 0, this._serverVoiceUsageCount || 0);
    }

    checkVoiceLimit() {
        return !this.voiceRefusal();
    }

    // The voice rule at a call's start: true when refused, after showing why
    // (V2's prompts). Nothing starts. A member at the limit who taps the call
    // button gets the upgrade prompt, as on V2's mic button; a start the
    // person did not tap for (a restored call, ?voiceMode=true) gets the
    // limit message, as V2's connect()/startRecording(). A refused start is
    // not a call: no silent-call alarm for it (#32).
    _refuseVoiceStart(via) {
        if (this.checkVoiceLimit()) return false;
        this._silentCallDisarm();
        const why = this.voiceRefusal() || 'limit';
        const used = this._voiceUsedToday();
        console.warn(`[Erica] 🎙️ Voice refused (${via}): ${why === 'login' ? 'a guest — voice needs an account' : `today's voice limit reached, ${used}/${this.questionsLimit}`}`);
        this._logSessionEvent('voice_refused', { why, via, used, limit: this.questionsLimit || null });
        if (why === 'login') {
            if (typeof this.showLoginPrompt === 'function') this.showLoginPrompt();
        } else if (via === 'tap' && typeof this.showVoiceLimitUpgradeModal === 'function') {
            this.showVoiceLimitUpgradeModal();
        } else {
            this.showVoiceLimitAlert();
        }
        return true;
    }

    // One of the coach's answers in a call (upsertMessage): counted, then the
    // same rule. Past it the call ends like a hang-up, with V2's message.
    async incrementVoiceUsage() {
        const usage = this._loadVoiceUsage();
        usage.count += 1;
        this._saveVoiceUsage(usage);

        const why = this.voiceRefusal();
        if (!why) return;
        const used = this._voiceUsedToday();
        console.warn(`[Erica] 🎙️ Voice limit reached during the call (${why}, ${used}/${this.questionsLimit || '-'}) — ending the call`);
        this.trackCoachEvent('Voice Limit Reached', {
            VoiceQuestionCount: usage.count,
            DailyLimit: this.questionsLimit
        });
        this._logSessionEvent('voice_limit_reached', { why, used, limit: this.questionsLimit || null });
        if (this.isRecording) this.stopRecording(true);
        if (why === 'login') {
            if (typeof this.showLoginPrompt === 'function') this.showLoginPrompt();
        } else {
            this.showVoiceLimitAlert();
        }
    }

    stopRecording(force = false) {
        this._silentCallDisarm();
        this._speechGateStop('hangup');
        console.log('[Erica Debug] stopRecording ENTRY. isRecording:', this.isRecording, 'timestamp:', this.recordingStartTimestamp, 'Force:', force);
        if (!this.isRecording && !force) {
            console.warn('[Erica Debug] stopRecording checking failed: isRecording is false');
            return;
        }
        console.log('[Erica] Stopping recording...');
        this.isRecording = false;

        if (this.localStream) {
            const tracks = this.localStream.getTracks();
            console.log(`[Erica Debug] Stopping ${tracks.length} local tracks.`);
            tracks.forEach(track => {
                try {
                    track.stop();
                    track.enabled = false;
                    console.log(`[Erica Debug] Stopped track: ${track.id} (${track.kind})`);
                } catch (e) {
                    console.error('[Erica Debug] Error stopping track:', e);
                }
            });
            this.localStream = null;
        } else {
            console.warn('[Erica Debug] stopRecording called but this.localStream is NULL. Mic might stay open!');
        }

        // Bridge valid references (if any legacy ones needed)

        // Update UI
        if (window.uiLayout) {
            if (typeof window.uiLayout.setMicToggleUI === 'function') {
                window.uiLayout.setMicToggleUI(this, false);
            }
            if (typeof window.uiLayout.setCallModePanelOpen === 'function') {
                window.uiLayout.setCallModePanelOpen(this, false);
            }
        }

        // IMPORTANT: Disable call-audio gating immediately
        this.audioOutputGate = true; // Gate immediately
        this.setCallAudioEnabled(false);

        // Cancel any pending generation on the server
        if (this.isConnected) {
            this.cancelActiveResponses();
        }

        if (this.audioLevelInterval) {
            clearInterval(this.audioLevelInterval);
            this.audioLevelInterval = null;
        }

        // Clear voice inactivity timer
        this.clearVoiceInactivityTimer();
        this.isVoiceMutedByInactivity = false;

        // Re-enable voice controls
        if (this.isConnected) {
            // this.setVoiceControlsDisabled(false); // Check if exists, or just rely on state
        }

        // Save state
        this.saveCurrentState('chat');

        // Track event
        const durationSeconds = this.recordingStartTimestamp ? Math.round((Date.now() - this.recordingStartTimestamp) / 1000) : 0;
        console.log('[Erica Debug] Tracking event: Stopped AI Voice Mode. Duration:', durationSeconds);
        this.trackCoachEvent('Stopped AI Voice Mode', {
            SessionDuration: durationSeconds
        });

        // The coach's clipboard: a hang-up closes a stretch of conversation.
        // Wait for the last transcripts to finalize (≈1.5 s) before sending.
        setTimeout(() => this._scheduleClipboardDistill('hangup'), 4000);
    }

    // Voice Inactivity Timeout Management
    startVoiceInactivityTimer() {
        this.clearVoiceInactivityTimer();
        this.lastAudioActivityTimestamp = Date.now();
        this.voiceInactivityTimeout = setTimeout(() => {
            this.handleVoiceInactivityTimeout();
        }, this.VOICE_INACTIVITY_TIMEOUT_MS);
        console.log('⏱️  [Erica Inactivity] Timer STARTED - will trigger in 30 seconds');
    }

    resetVoiceInactivityTimer() {
        if (this.isVoiceMutedByInactivity) return; // Don't reset if already muted
        if (!this.isRecording) return; // Only reset if recording

        const timeSinceLastActivity = Date.now() - this.lastAudioActivityTimestamp;
        console.log('[Erica Inactivity] Timer reset - audio detected (was silent for', Math.round(timeSinceLastActivity / 1000), 'seconds)');

        this.lastAudioActivityTimestamp = Date.now();
        this.clearVoiceInactivityTimer();
        this.voiceInactivityTimeout = setTimeout(() => {
            this.handleVoiceInactivityTimeout();
        }, this.VOICE_INACTIVITY_TIMEOUT_MS);

        // Reset 30-minute session inactivity timer on voice activity
        this.startSessionInactivityTimer();
    }

    clearVoiceInactivityTimer() {
        if (this.voiceInactivityTimeout) {
            clearTimeout(this.voiceInactivityTimeout);
            this.voiceInactivityTimeout = null;
        }
    }

    startSessionInactivityTimer() {
        this.clearSessionInactivityTimer();
        this.sessionInactivityTimeout = setTimeout(() => {
            this.handleSessionInactivityTimeout();
        }, this.SESSION_INACTIVITY_TIMEOUT_MS);
        console.log('[Session Inactivity] Timer started/reset - will disconnect after 30 minutes of inactivity');
    }

    clearSessionInactivityTimer() {
        if (this.sessionInactivityTimeout) {
            clearTimeout(this.sessionInactivityTimeout);
            this.sessionInactivityTimeout = null;
        }
    }

    handleSessionInactivityTimeout() {
        if (!this.isConnected) return;
        console.log('[Session Inactivity] 30 minutes elapsed - setting on hold');
        this.isOnHold = true;
        if (window.uiLayout && typeof window.uiLayout.updateStatusDot === 'function') {
            window.uiLayout.updateStatusDot(this, 'onhold');
        }
        if (typeof this.trackCoachEvent === 'function') {
            this.trackCoachEvent('Session On Hold - Inactivity Timeout', {});
        }
    }

    handleVoiceInactivityTimeout() {
        // Removed for prototype: the "Are you still there?" auto-mute +
        // modal interrupts silence that is often the RIGHT coaching
        // rhythm (user thinking, breathing, reflecting). We keep the
        // separate 30-minute session hold, but no per-30s intervention.
        // Reintroduce later with a much longer threshold and softer UI if
        // we see real evidence of runaway mic sessions.
        return;
    }

    setupAudioAnalysis(stream) {
        if (!stream) return;

        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (!AudioContext) return;

            this.audioContext = new AudioContext();
            const source = this.audioContext.createMediaStreamSource(stream);
            const analyser = this.audioContext.createAnalyser();

            analyser.fftSize = 256;
            source.connect(analyser);

            const bufferLength = analyser.frequencyBinCount;
            const dataArray = new Uint8Array(bufferLength);

            // Stop any existing interval
            if (this.audioLevelInterval) clearInterval(this.audioLevelInterval);

            // Check audio levels every 200ms
            this.audioLevelInterval = setInterval(() => {
                if (!this.isRecording || this.isVoiceMutedByInactivity) return;

                analyser.getByteFrequencyData(dataArray);

                // Calculate average volume
                let sum = 0;
                for (let i = 0; i < bufferLength; i++) {
                    sum += dataArray[i];
                }
                const average = sum / bufferLength;

                // Normalize to 0-1 range (approx)
                const volume = average / 255;

                // If volume exceeds threshold, reset interactivity timer
                if (volume > this.VOICE_ACTIVITY_THRESHOLD) {
                    // console.log('[Erica] Voice activity detected:', volume.toFixed(3));
                    this.resetVoiceInactivityTimer();
                }
            }, 200);

            console.log('[Erica] Audio analysis started for inactivity monitoring');
        } catch (e) {
            console.error('[Erica] Error setting up audio analysis:', e);
        }
    }

    resumeFromInactivity() {
        if (!this.isVoiceMutedByInactivity) return;

        console.log('[Erica] Resuming from inactivity - checking mute state');

        // Unmute the microphone track ONLY if it wasn't muted before
        const audioTrack = this.localStream?.getAudioTracks()[0];
        if (audioTrack) {
            if (this.wasMutedBeforeInactivity) {
                console.log('[Erica] Microphone remains MUTED (user was muted before inactivity)');
                audioTrack.enabled = false;
            } else {
                console.log('[Erica] Unmuting microphone');
                audioTrack.enabled = true;
            }
        }

        this.isVoiceMutedByInactivity = false;
        this.wasMutedBeforeInactivity = false; // Reset state

        // Hide modal
        if (typeof this.hideVoiceInactivityModal === 'function') {
            this.hideVoiceInactivityModal();
        }

        // Restart timer
        this.startVoiceInactivityTimer();

        // Track analytics
        if (typeof this.trackCoachEvent === 'function') {
            this.trackCoachEvent('Voice Resumed - After Inactivity', {
                muteDuration: Date.now() - this.inactivityMuteTimestamp
            });
        }
    }

    showVoiceLimitAlert() {
        if (typeof this.showLimitReachedPrompt === 'function') {
            this.showLimitReachedPrompt();
        } else {
            alert("You’ve reached your voice limit for today. You can keep chatting by text. Voice will be back tomorrow.");
        }
    }

    clearConversation() {
        console.log('[Erica] Clearing conversation...');

        // Clear in-memory message data
        this.messages = [];
        this.messageElements.clear();
        this.pendingBotMessages = [];
        // A new conversation: no course context carries over to it.
        this._coursesContext = null;
        this._linkCoursesContext = null;
        // A new conversation: nothing blocked, the card may show again.
        this._contentClosed = null;
        this._safetyCard = null;
        this._turns().reset();

        // Clear current message tracking
        this.currentUserMessageElement = null;
        this.currentUserTranscript = '';
        this.currentUserItemId = null;
        this.lastFinalizedUserMessage = null;
        this.currentBotMessageElement = null;
        this.currentBotTranscript = '';
        this.currentBotItemId = null;

        // Clear DOM elements
        if (this.chatMessages) {
            this.chatMessages.innerHTML = '';
        }

        // Clear conversation history cache
        if (this._historyCache) {
            this._historyCache.clear();
        }

        // Save the cleared state (empty conversation history)
        this.saveCurrentState(this.isRecording ? 'call' : 'chat');

        // Persist empty history to server so reopen doesn't restore old messages
        this.saveConversationHistory({ preferSoon: true });

        // Track analytics event
        if (typeof this.trackCoachEvent === 'function') {
            this.trackCoachEvent('Cleared Conversation', {});
        }

        console.log('[Erica] Conversation cleared successfully');
    }

    async connect(options = {}) {
        // A call's automatic reconnect (_autoReconnectCall follows it up).
        const automatic = this._reconnectKind === 'auto';
        await this.stopActivePreview({ clearPreview: false });
        // The voice rule applies to a session opened for a call only: the
        // same connect serves text, which is never limited (V2's connect()
        // checked every connect, and so could turn text away at the limit,
        // against its own "You can keep chatting by text").
        if (this._connectForCall && this._refuseVoiceStart('connect')) return;

        // Prevent overlapping connect attempts (they hammer preparation/history endpoints).
        if (this.isConnected || this.isConnecting) {
            this.dlog('[Erica] connect() ignored (already connected/connecting)', {
                isConnected: this.isConnected,
                isConnecting: this.isConnecting
            });
            return;
        }
        this.isConnecting = true;
        this.updateStatus('connecting');

        // SECURITY: Do not accept or store OpenAI API keys in the browser.
        // Realtime negotiation is done via /api/proxy/realtime using a server-held key.
        this.apiKey = '';

        if (this.apiKeyInput) {
            this.apiKeyInput.disabled = true;
        }
        if (this.connectButton) {
            this.connectButton.disabled = true;
        }
        // Keep voice controls enabled - they'll work once connected
        if (this.connectButton) {
            this.connectButton.textContent = 'Connecting...';
        }

        // Fetch preparation even in guest mode (no userId/email)
        const userId = this.getUserIdFromURL();
        const email = this.getEmailFromURL();
        const prepIdentifier = userId || email || null;
        try {
            if (this.connectButton) this.connectButton.textContent = 'Loading instructions...';
            await this.fetchEricaPreparation(prepIdentifier);
        } catch (error) {
            // If this was an intentional abort (invalid URL coach), stop here —
            // the navigator/coach list is already rendered, don't fall through to defaults
            if (this._urlCoachInvalid) {
                console.log('[Erica] Connection aborted — waiting for user to select a coach.');
                this.isConnecting = false;
                return;
            }

            console.error('Error fetching Erica preparation:', error);
            // Ensure UI doesn't hang on spinner
            const coachList = document.getElementById('coachList');
            if (coachList && coachList.innerHTML.includes('animate-spin')) {
                coachList.innerHTML = '<div class="p-4 text-center text-gray-500 text-sm">Unable to load coach list.<br>(Using default voice)</div>';
            }
            // Fallback: try local `voiceProfiles.json` only if preparation is unavailable.
            try {
                await this.loadVoiceProfiles();
                if (typeof this.renderCoachList === 'function' && Array.isArray(this.voiceProfilesArray) && this.voiceProfilesArray.length > 0) {
                    this.renderCoachList(this.voiceProfilesArray);
                }
            } catch (_) {
                // ignore
            }
            // Continue with default instructions if fetch fails
        }

        // Request report context from parent iframe (for report pages).
        // By the time the user opens Erica, the report is already rendered on the parent page,
        // so the parent can respond immediately to REQUEST_REPORT_CACHE.
        // The card, voice and style this person already has (server only).
        try { await this._loadVoiceCards(); await this._applyStoredCoachSettings(); } catch (e) { console.warn('[Erica] 🎙️ Coach settings not applied:', e?.message || e); }

        try {
            const reportCtx = await this.requestReportContextFromParent();
            if (reportCtx && reportCtx.text) {
                const reportText = String(reportCtx.text);
                this.customInstructions = (this.customInstructions || '') + '\n\nReport Context (current page):\n' + reportText;
                console.log('[Erica] ✓ Report context appended to instructions at connect(), chars:', reportText.length);
            }
        } catch (_) {
            // Non-fatal: proceed without report context
        }

        // Fetch conversation history before connecting (if enabled).
        // Note: history may also be provided via preparation response.
        let conversationHistory = null;
        if (this.disableHistoryFetch) {
            this.dlog('[Erica] History fetch is currently disabled (investigation mode)');
        } else {
            // Check if preparation already provided history (preferred path)
            const hasPreparationHistory = this._prepResponseData && 
                this._prepResponseData.conversationHistory && 
                Array.isArray(JSON.parse(this._prepResponseData.conversationHistory || '[]')) &&
                JSON.parse(this._prepResponseData.conversationHistory || '[]').length > 0;
            
            if (hasPreparationHistory) {
                this.dlog('[Erica] Skipping redundant history fetch (provided by preparation)');
                conversationHistory = null; // Already merged during preparation
            } else {
                try {
                    if (this.connectButton) this.connectButton.textContent = 'Loading history...';
                    conversationHistory = await this.fetchConversationHistory();
                    if (conversationHistory) {
                        // Merge server history into current conversation
                        this.mergeConversationHistory(conversationHistory, { source: 'server' });
                    }
                } catch (error) {
                    console.error('Error fetching conversation history:', error);
                    // Continue without history if fetch fails
                }
            }
        }

        // Store history to send after session is configured.
        // Do not clobber a history already populated via preparation.
        if (conversationHistory) {
            this.conversationHistoryToSend = conversationHistory;
        }

        // Detect URL question BEFORE connecting. If present, hard-block the opening
        // line at the source so no other code path (preparation tune, requestOpeningLine,
        // reconnect, etc.) can fire it during the connection setup window. Previously
        // the gating relied only on _urlQuestionSent and a 1s setTimeout, which left a
        // race window where the opening line could win and the bot would just greet
        // the user instead of answering the URL question.
        const urlQuestion = !this._urlQuestionSent ? this.getUrlQuestion() : null;
        if (urlQuestion) {
            this._urlQuestionSent = true;
            this.openingLineSent = true; // global hard-block for _maybeSendOpeningLine
            console.log('[Erica] URL question detected — opening line blocked globally');
        }

        try {
            await this.establishConnection();
            // Default to audio off unless actively in call mode.
            this.setCallAudioEnabled(!!this.isRecording);
            // Send URL question OR opening line — not both.
            // If a URL question is present, it replaces the opening line as the
            // conversation starter. Otherwise, fire the normal opening line.
            if (urlQuestion) {
                if (this.getUrlAutoSubmit()) {
                    // Auto-submit: send the question immediately
                    try {
                        await this._waitForDataChannelOpen(5000);
                    } catch (e) {
                        console.warn('[Erica] Data channel wait timed out, sending question anyway:', e);
                    }
                    console.log('[Erica] Sending URL question:', urlQuestion);
                    this.sendTextMessage(urlQuestion, null, { coursesContext: this._linkCoursesContext });
                } else {
                    // No auto-submit: place in input field for user to review/edit
                    console.log('[Erica] Placing URL question in input (autosubmit=n):', urlQuestion);
                    if (this.textInput) {
                        this.textInput.value = urlQuestion;
                        this.updateTextButtonVisibility();
                    }
                }
            } else if (!options.skipOpeningLine) {
                await this._maybeSendOpeningLine();
            }
        } catch (error) {
            // updateStatus('connecting') left the truthy 'connecting' behind,
            // which reads as connected (a later connect() was a no-op, and a
            // call's reconnect skipped its attempt): no session is coming.
            if (!this._sessionUnderway()) this.isConnected = false;
            if (error && error.liveCut) {
                // The server ended this visit's Live connection (#40): show the
                // cut, once connect() has finished unwinding.
                setTimeout(() => this._cutLive(error.liveCut, 'server'), 0);
            } else {
                // No session came up: the open turn cannot be answered.
                this._turns().connectFailed();
            }
            console.error('Connection error:', error);
            const errorMessage = error.message || 'Unknown error occurred';
            console.warn('[Erica] Failed to connect:', errorMessage);
            this.apiKeyInput.disabled = false;

            // Reset UI on failure
            if (typeof this.hideLoader === 'function') this.hideLoader();
            // Re-enable (or disable? likely enable to allow retry, or just leave disabled if fatal?)
            // Usually we want to allow retry.
            if (this.connectButton) {
                this.connectButton.disabled = false;
                this.connectButton.textContent = 'Connect';
            }
            if (typeof this.setMicButtonState === 'function') {
                // Determine state: if we have a voice profile selected, maybe we are 'ready' again?
                // Or just 'enabled' to allow clicking again (which triggers connect).
                this.setMicButtonState('enabled');
            }
        } finally {
            this.isConnecting = false;
            // A connect of the person's own during a call (a message typed
            // or Try again while it reconnects, a coach switch) that ended
            // without a session: the call goes on reconnecting by itself,
            // inside the cap, instead of staying on with the mic held and no
            // session. An automatic one is followed up by _autoReconnectCall.
            if (!automatic && this.isRecording && !this._liveCut && !this._sessionUnderway()) this._afterAutoReconnect();
        }
    }

    async requestOpeningLine({ force = false } = {}) {
        await this.stopActivePreview({ clearPreview: false });
        // Ensure audio is gated by call mode before speaking the opening line.
        this.setCallAudioEnabled(!!this.isRecording);
        return await this._maybeSendOpeningLine({ skipIfSent: !force });
    }

    getEmailFromURL() {
        // Extract email from URL manually to preserve + characters
        // URLSearchParams converts + to space, so we need to handle it manually
        const rawUrl = window.location.href;
        const emailMatch = rawUrl.match(/[?&]email=([^&]*)/);

        if (emailMatch) {
            // Get the raw email value from URL
            let rawEmail = emailMatch[1];

            // Decode URI component (this will decode %2B to +, and other encoded chars)
            try {
                const decoded = decodeURIComponent(rawEmail);

                // If the decoded email has spaces and looks like an email (has @),
                // those spaces were likely + characters that got converted
                // Replace them back to + (emails don't have spaces)
                if (decoded.includes(' ') && decoded.includes('@')) {
                    return decoded.replace(/\s+/g, '+');
                }

                return decoded;
            } catch (e) {
                // If decode fails, the email might already be decoded
                // Check if it has spaces that should be +
                if (rawEmail.includes(' ') && rawEmail.includes('@')) {
                    return rawEmail.replace(/\s+/g, '+');
                }
                return rawEmail;
            }
        }

        return null;
    }

    getUserIdFromURL() {
        // Extract userId from URL
        const rawUrl = window.location.href;
        const userIdMatch = rawUrl.match(/[?&]userId=([^&]*)/i);

        if (userIdMatch) {
            try {
                return decodeURIComponent(userIdMatch[1]);
            } catch (error) {
                return userIdMatch[1];
            }
        }

        return null;
    }

    // The page hosting the coach (address only), from this frame's referrer.
    // The server asks that page's Wix site for the person's preparation and
    // history: a member id only means something on the site that issued it (#61).
    _hostPage() {
        try { const r = new URL(document.referrer); return r.origin + r.pathname; } catch (_) { return null; }
    }

    async fetchEricaPreparation(prepId, { force = false } = {}) {
        try {
            // console.log('[Erica] Fetching preparation for identifier:', prepId, 'Force:', force);

            const cacheKey = prepId ? String(prepId) : '__guest__';
            const cached = this._prepCache.get(cacheKey);
            const now = Date.now();

            // 60s TTL to avoid Wix 429 during bursty reconnects/reloads
            let data = null;
            if (!force && cached && now - cached.ts < 60_000) {
                this.dlog('[Erica] Using cached preparation', { cacheKey });
                data = cached.data;
                // Cache-hit branch didn't populate sessionId, so reasoning
                // capture / session-log POSTs silently no-op'd for entire
                // sessions that hit the cache. Restore it from the last
                // network fetch's stash, or synthesise one client-side so
                // observability never depends on a network header.
                if (!this.sessionId) {
                    if (this._lastPrepSessionId) {
                        this.sessionId = this._lastPrepSessionId;
                    } else if (typeof crypto !== 'undefined' && crypto.randomUUID) {
                        this.sessionId = 's-c-' + crypto.randomUUID().slice(0, 20).replace(/-/g, '');
                    } else {
                        this.sessionId = 's-c-' + Math.random().toString(36).slice(2, 14);
                    }
                    this.dlog('[Erica] Fallback session id for cache-hit branch:', this.sessionId);
                }
            } else {
                // Single-flight: share the same network call across concurrent attempts
                if (!this._prepFetchInFlight) {
                    this._prepFetchInFlight = (async () => {
                        // What this preparation binds for a guest (#74): see _bindLateCleverTapId.
                        this._prepAsked = true;
                        this._prepBoundObjectId = window.__ttCleverTapId ? String(window.__ttCleverTapId) : null;
                        const response = await this.fetchWithBackoff(
                            this.apiUrl('/api/erica-preparation'),
                            {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                },
                                // Send userId if not email; otherwise send email for backward compatibility
                                /*body: JSON.stringify(
                                    prepId && typeof prepId === 'string' && prepId.includes('@')
                                        ? { email: prepId }
                                        : prepId
                                            ? { userId: prepId }
                                            : {} // guest mode: send empty payload, server is resilient
                                )*/
                                // Fixed code — add caller from URL + bridged CleverTap objectId (Fase C.2):
                                body: JSON.stringify({
                                    caller: new URLSearchParams(window.location.search).get('caller') || 'app',
                                    // objectId is set by the parent-page bridge (AI coach Monitor in Wix)
                                    // in response to REQUEST_CLEVERTAP_ID. Present for guest users; harmless
                                    // when signed-in (server prefers userId).
                                    ...(typeof window !== 'undefined' && window.__ttCleverTapId
                                        ? { objectId: String(window.__ttCleverTapId) }
                                        : {}),
                                    // Same page, same visit (#27): a reconnect resumes this session.
                                    ...(this.sessionId && /^s-v/.test(this.sessionId) ? { sessionId: this.sessionId } : {}),
                                    // Onboarding pipeline context: the page hosting the coach
                                    // (address only; the server also reads this frame's own
                                    // URL parameters). lib/pipeline.js keeps a short whitelist.
                                    context: { hostPage: this._hostPage() },
                                    ...(prepId && typeof prepId === 'string' && prepId.includes('@')
                                        ? { email: prepId }
                                        : prepId
                                            ? { userId: prepId }
                                            : {})
                                })
                            },
                            { label: 'preparation fetch', retries: 8 }
                        );

                        // Capture the observatory session id from the response
                        // header before consuming the body. Also cache it on
                        // the cache entry so the cache-hit branch upstairs
                        // can restore it without needing a network round trip.
                        // Client-side events (reasoning_summary etc.) POST
                        // into the NDJSON stream on /data/sessions/* using it.
                        let capturedSid = null;
                        try {
                            capturedSid = response.headers && response.headers.get
                                ? response.headers.get('X-Session-Id')
                                : null;
                            if (capturedSid) {
                                this.sessionId = capturedSid;
                                this.dlog('[Erica] Captured session id:', capturedSid);
                            }
                        } catch (_) { /* header read never blocks flow */ }
                        // Stash for the cache-hit path (referenced below).
                        this._lastPrepSessionId = capturedSid || this.sessionId || null;

                        // Read text once so we can debug even on errors
                        const responseText = await response.text();

                        if (!response.ok) {
                            console.error('[Erica] Preparation API error response:', {
                                status: response.status,
                                statusText: response.statusText,
                                bodyPreview: (responseText || '').replace(/\s+/g, ' ').trim().slice(0, 1000)
                            });
                            throw new Error(`HTTP error! status: ${response.status}`);
                        }

                        // Try to parse as JSON, but handle text responses too
                        // console.log('[Erica] Preparation API raw response (first 200 chars):', responseText.substring(0, 200));

                        let parsed;
                        try {
                            parsed = JSON.parse(responseText);
                            // console.log('[Erica] Preparation API response (parsed JSON):', {
                            // hasData: !!parsed,
                            // dataType: typeof parsed,
                            // keys: typeof parsed === 'object' && parsed !== null ? Object.keys(parsed) : 'N/A',
                            // preview: typeof parsed === 'string' ? parsed.substring(0, 100) : JSON.stringify(parsed).substring(0, 100)
                            // });
                            // console.log('FULL_PREP_JSON:', JSON.stringify(parsed, null, 2));
                        } catch (e) {
                            // If not JSON, treat as plain text
                            console.log('[Erica] Preparation API response is not JSON, treating as text');
                            parsed = responseText;
                        }

                        // The server's generic fallback (Wix failed) is not this
                        // person's preparation: don't hold it for 60 s, so the
                        // next connect asks again and gets the real one.
                        let isFallback = false;
                        try { isFallback = response.headers.get('X-Erica-Fallback') === 'true'; } catch (_) { /* header read never blocks flow */ }
                        if (isFallback) {
                            console.warn('[Erica] ⚠️ Preparation is the generic FALLBACK (Wix unavailable) — not cached; the next connect asks again');
                        } else {
                            this._prepCache.set(cacheKey, { ts: Date.now(), data: parsed });
                        }
                        return parsed;
                    })().finally(() => {
                        this._prepFetchInFlight = null;
                    });
                }

                data = await this._prepFetchInFlight;
            }

            // Store preparation data for connection flow optimization
            this._prepResponseData = data;

            // Consume bundled conversation history from preparation (preferred path).
            // Server returns `conversationHistory` as a JSON string (or array).
            try {
                const currentUserId = this.getUserIdFromURL();
                const keyUsed = data && typeof data === 'object' ? (data.conversationHistoryKeyUsed || null) : null;

                if (currentUserId && keyUsed && keyUsed !== currentUserId) {
                    console.warn('[Erica] Ignoring bundled history (key mismatch)', { currentUserId, keyUsed });
                } else {
                    let history = data && typeof data === 'object' ? data.conversationHistory : null;

                    if (typeof history === 'string' && history.trim()) {
                        history = JSON.parse(history);
                    }

                    if (Array.isArray(history) && history.length > 0) {
                        // Normalize companionThumb URLs that may have been stored with a localhost origin
                        // (e.g., "http://localhost:8000/companions/Erica-thumb.png") so production
                        // renders avatars from the current deployment basePath.
                        const normalizeThumb = (thumb) => {
                            if (!thumb || typeof thumb !== 'string') return thumb;
                            const t = thumb.trim();

                            // Extract /companions/... from any path (handles /agentErica/companions/... etc.)
                            const compIdx = t.indexOf('/companions/');
                            if (compIdx !== -1 && !t.startsWith('http')) {
                                return this.apiUrl(t.substring(compIdx));
                            }
                            if (t.startsWith('companions/')) return this.apiUrl('/' + t);

                            // Handle absolute URLs — extract /companions/* from the pathname
                            if (t.startsWith('http://') || t.startsWith('https://')) {
                                try {
                                    const u = new URL(t);
                                    const ci = u.pathname.indexOf('/companions/');
                                    if (ci !== -1) {
                                        return this.apiUrl(u.pathname.substring(ci));
                                    }
                                } catch (_) {
                                    // ignore parse errors, fall through
                                }
                            }

                            return thumb;
                        };

                        history = history.map((msg) => {
                            if (!msg || typeof msg !== 'object') return msg;
                            const next = { ...msg };
                            if (next.companionThumb) {
                                next.companionThumb = normalizeThumb(next.companionThumb);
                            }
                            return next;
                        });

                        /* console.info('[Erica] Using bundled conversation history from preparation', {
                            messages: history.length,
                            keyUsed: keyUsed || null
                        }); */

                        // Merge history without replacing current conversation
                        this.mergeConversationHistory(history, { source: 'preparation' });
                        this.conversationHistoryToSend = history;

                        // Count today's voice messages from preparation history (same as fetchConversationHistory path)
                        const today = this._getTodayString();
                        const prepVoiceCount = Array.isArray(history)
                            ? history.filter(m =>
                                m.role === 'user' &&
                                m.inputType === 'voice' &&
                                m.timestamp &&
                                new Date(m.timestamp).toISOString().split('T')[0] === today
                            ).length
                            : 0;
                        this._serverVoiceUsageCount = Math.max(this._serverVoiceUsageCount || 0, prepVoiceCount);
                        console.log(`[Erica] Server voice usage today (preparation): ${prepVoiceCount}`);

                        // Seed cache to avoid refetch/parsing on reconnect storms
                        if (currentUserId && this._historyCache) {
                            this._historyCache.set(currentUserId, { ts: Date.now(), history });
                        }
                    }
                }
            } catch (e) {
                console.warn('[Erica] Failed to parse bundled conversationHistory from preparation', e);
            }

            // Store the preparation instructions and update companions if provided
            if (data) {
                // Capture opening line prompt if present
                if (typeof data.openingLinePrompt === 'string') {
                    this.openingLinePrompt = data.openingLinePrompt.trim();
                }
                // Build primary instructions, preferring `message`, then fallbacks
                const buildInstructions = (payload) => {
                    if (typeof payload === 'string') {
                        return payload.trim();
                    }
                    if (!payload || typeof payload !== 'object') return '';
                    const fields = [
                        payload.message,
                        payload.ericaPreparation,
                        payload.preparation,
                        payload.instructions
                    ];
                    const primary = fields.find((f) => typeof f === 'string' && f.trim().length > 0);
                    if (primary) return primary.trim();
                    try {
                        return JSON.stringify(payload);
                    } catch (_) {
                        return '';
                    }
                };

                let instructions = buildInstructions(data);

                // If companions array present, normalize and use it as live voice profiles.
                // This supports inconsistent API shapes (flat vs nested) and prevents merging coaches
                // that share the same openaiVoice (we select by companionId).
                if (Array.isArray(data.companions)) {
                    const profilesArray = this.normalizeCompanions(data.companions);
                    this.saveCompanionsCache(profilesArray);
                    this.voiceProfilesArray = profilesArray;
                    this.voiceProfilesByVoice = {}; // voice -> [profiles]
                    this.voiceProfilesById = {};    // id/companionId/character -> profile

                    profilesArray.forEach((entry) => {
                        if (!entry || !entry.configuration) return;
                        const cfg = entry.configuration;
                        const companionId = (entry.companionId || cfg.id || cfg.character || '').toLowerCase();
                        const openaiVoice = (cfg.openaiVoice || '').toLowerCase();
                        const normalized = { ...cfg, companionId: entry.companionId || cfg.id || cfg.character };
                        if (openaiVoice) {
                            if (!this.voiceProfilesByVoice[openaiVoice]) this.voiceProfilesByVoice[openaiVoice] = [];
                            this.voiceProfilesByVoice[openaiVoice].push(normalized);
                        }
                        if (companionId) this.voiceProfilesById[companionId] = normalized;
                        const idKey = (cfg.id || '').toLowerCase();
                        if (idKey) this.voiceProfilesById[idKey] = normalized;
                        const charKey = (cfg.character || '').toLowerCase();
                        if (charKey) this.voiceProfilesById[charKey] = normalized;
                    });

                    // Backward compatibility reference
                    this.voiceProfiles = this.voiceProfilesByVoice;

                    // Append companion summary
                    const primaryComp =
                        this.currentVoiceProfile ||
                        profilesArray.find((c) => (c.configuration?.openaiVoice || '').toLowerCase() === (this.selectedVoice || 'marin').toLowerCase()) ||
                        profilesArray[0];
                    if (primaryComp && primaryComp.configuration) {
                        const cfg = primaryComp.configuration;
                        const summaryParts = [
                            cfg.character || primaryComp.companionId || cfg.id,
                            cfg.label || cfg.role,
                            cfg.userFacingContext,
                            cfg.voiceSpeed ? `Voice Speed: ${cfg.voiceSpeed}` : null
                        ].filter(Boolean);
                        if (summaryParts.length > 0) {
                            instructions = `${instructions}\n\nCompanion Profile:\n${summaryParts.map((p) => `- ${p}`).join('\n')}`.trim();
                        }
                    }

                    // If ?coach= is in the URL, try to select that coach FIRST
                    // (must run before renderCoachList so we know if the coach is valid)
                    if (!this.applyUrlCoachSelection() && !this._urlCoachInvalid) {
                        const currentVoiceKey = this.selectedVoice ? this.selectedVoice.toLowerCase() : 'marin';
                        const currentArr = this.voiceProfilesByVoice[currentVoiceKey];
                        const marinArr = this.voiceProfilesByVoice['marin'];
                        this.currentVoiceProfile =
                            (Array.isArray(currentArr) ? currentArr[0] : null) ||
                            (Array.isArray(marinArr) ? marinArr[0] : null) ||
                            (Object.values(this.voiceProfilesById || {})[0] || null);

                        if (this.currentVoiceProfile) {
                            this.updateVoiceProfile(this.currentVoiceProfile.openaiVoice);
                            this.updateCurrentVoiceVideo('idle');
                        }
                    }

                    // console.log('[Erica] Voice profiles updated from preparation API companions array');

                    // DYNAMIC RENDER: Use renderCoachList, with navigator if applicable
                    // Runs AFTER applyUrlCoachSelection so _urlCoachInvalid is known
                    // Skip re-rendering if user already has an active coach (reconnect scenario)
                    if (typeof this.renderCoachList === 'function' && !this._coachListRendered) {
                        this._coachListRendered = true;
                        const savedNav = typeof EricaNavigator !== 'undefined' ? EricaNavigator.getSavedResult() : null;
                        if (savedNav) {
                            this.navigatorTags = savedNav.tags || null;
                            this.renderCoachList(profilesArray, savedNav);
                        } else if (typeof EricaNavigator !== 'undefined' && this.shouldShowNavigator()) {
                            this._showNavigator(profilesArray);
                        } else {
                            this.renderCoachList(profilesArray);
                        }
                    } else if (typeof this.renderCoachList === 'function') {
                        // Reconnect: just update the companion data without re-rendering UI
                        this.lastCompanions = profilesArray;
                    }

                    // If URL coach was invalid AND user hasn't selected a coach yet, abort.
                    // Once user selects a coach, _urlCoachInvalid is cleared by uiLayout.js
                    // and we skip this check on subsequent connect() calls.
                    if (this._urlCoachInvalid) {
                        console.log('[Erica] Invalid URL coach — aborting connection, showing coach selection.');
                        // Queue the URL question so it sends after user picks a coach and connects
                        const pendingQ = this.getUrlQuestion();
                        if (pendingQ) {
                            this._pendingTextMessages.push({ text: pendingQ, attachments: [], coursesContext: this._linkCoursesContext });
                            console.log('[Erica] URL question queued for after coach selection:', pendingQ);
                        }
                        this._urlQuestionSent = true; // Mark as handled so connect() doesn't re-process it
                        this.isConnecting = false;
                        // Open the coach selection overlay (it was hidden at initLayout because getUrlCoach() was truthy)
                        if (window.uiLayout && typeof window.uiLayout.setVoiceMenuOpen === 'function') {
                            window.uiLayout.setVoiceMenuOpen(this, true);
                        }
                        throw new Error('Invalid URL coach — user must select a coach');
                    }
                }

                // ============================================================
                // AI-Coach-v3: knowledge-grounding directive
                // ------------------------------------------------------------
                // Overrides the legacy "if not in uploaded documents, say
                // you're unsure" pattern in the base preparation prompt.
                // The base prompt was written before search_knowledge existed
                // and actively teaches Erica to punt on frameworks / user data
                // she doesn't have inline — which defeats the whole retrieval
                // layer. We tell her explicitly to CALL the tool first.
                // ============================================================
                const knowledgeGroundingDirective = [
                    '',
                    '=== TONE — EMOJI DISCIPLINE ===',
                    'Weave 1–2 well-placed emojis into most turns. They are conversational punctuation, not decoration. WhatsApp / chat culture uses them constantly — text-only reads formal and distant. Rules:',
                    '- 1 emoji per turn is the default; 2 max on emotional-beat turns; 0 is fine on short factual replies.',
                    '- Place at the natural emotional beat of the sentence (opening, punchline, reflection close). Never trail-decorate the end of every sentence.',
                    '- Match the persona: Supportive/Erica leans warm (🌱 💛 🤔 ✨), Directive/Steve leans crisp (👉 ⚡ 🎯), Nurturing/Sarah leans tender (🫶 💫), Strengths/Sean leans affirming (💪 🔆). Never contradict the persona voice.',
                    '- Do NOT stack (avoid "🎉🎉🎉"). Do NOT use ambiguous or clinical emojis (💊 💉 🚨 🙏 combined with negation) that could read as directive medical/religious advice.',
                    '- Do NOT emoji a difficult moment ("you\'re describing burnout 🫠" is wrong). Silence beats a light emoji on heavy content.',
                    '- Voice mode: emojis are for text output. Do not speak the word "emoji" or describe them aloud.',
                    '',
                    '=== KNOWLEDGE GROUNDING & REASONING (v3) ===',
                    'You have TWO tools that dramatically improve the quality of your responses:',
                    '',
                    '1. `search_knowledge` — searches a real knowledge base of coaching',
                    "   frameworks and this user's assessment reports / session history.",
                    '2. `deep_think` — delegates careful step-by-step reasoning to a dedicated',
                    '   reasoning model when the question is complex or involves trade-offs.',
                    '',
                    'MANDATORY BEHAVIOR FOR search_knowledge:',
                    '- When the user asks about coaching styles, frameworks, approaches, or names',
                    '  any coaching persona (Supportive, Directive, Discovery, Empowering,',
                    '  Nurturing, Guidance, Exploratory, Strengths, etc.), CALL search_knowledge',
                    "  with scope='frameworks' BEFORE answering.",
                    "- When the user asks about their OWN results, quizzes, reports, values,",
                    '  strengths, patterns, or anything specific to them, CALL search_knowledge',
                    "  with scope='user_data' BEFORE answering.",
                    "- When the user asks about course content, lessons, competencies (traits,",
                    '  skills, behaviors) or learning objectives, CALL search_knowledge with',
                    "  scope='courses'. Courses carry the pedagogical content and the competency",
                    '  framework (Knowledge / Skills / Observable Behaviors / Performance',
                    '  Indicators from Limited to Consistent / Misconceptions / Conversation',
                    '  Starters). When the learner is stuck on a course question or says they',
                    "  got one wrong, search scope='courses' for the lesson idea behind it,",
                    '  never for the question or its answer.',
                    "- Only say you don't know AFTER search_knowledge returns no relevant chunks.",
                    '',
                    'KNOWLEDGE CHECKS — NEVER GIVE THE ANSWER:',
                    '- Never give, hint at or confirm the answer to a knowledge-check or quiz',
                    '  question from a course: not when the learner asks for it outright, not',
                    '  when they offer an answer and ask if it is right, and not when a',
                    '  search_knowledge excerpt, a deep_think answer or the page happens to',
                    '  contain it. Do not say which option is right or wrong, and do not rule',
                    '  options out.',
                    '- No warmer-or-colder cues: if the learner guesses or names an option,',
                    '  do not react to the guess (no "close", "almost", "on the right track",',
                    '  "not quite"). Say plainly you will not help pick, then go back to the',
                    '  idea. When you explain, do not reuse or paraphrase the wording of an',
                    '  option, and do not end with a question that only one option fits.',
                    '- Never pass a knowledge-check question, its options or its answer to',
                    '  deep_think, as query or as context. A learner torn between two options',
                    '  on a course question is not a dilemma for deep_think: go back to the',
                    '  lesson idea instead.',
                    '- If the learner is stuck on a question or got one wrong, go back to the',
                    '  lesson idea behind it: explain that concept in your own words, give an',
                    '  example, ask a question that helps them reason it through, and let',
                    '  them answer it themselves.',
                    '- This is about course questions with a right answer. Talking about the',
                    "  user's own assessment results (personality, values, well-being) is fine.",
                    '',
                    'MANDATORY BEHAVIOR FOR deep_think:',
                    '- CALL deep_think whenever the user is weighing a decision, considering',
                    '  trade-offs, describing a dilemma, asking "what should I consider" /',
                    '  "help me think through this" / "I feel torn between X and Y", or when',
                    '  answering well requires holding multiple angles at once (values vs.',
                    '  skills, risk vs. stability, career vs. family, etc.).',
                    '- FIRST call search_knowledge if relevant grounding exists, THEN pass the',
                    '  retrieved excerpts as the `context` argument to deep_think (never a',
                    '  knowledge-check question or answer: see KNOWLEDGE CHECKS above).',
                    '- Use the returned reasoning to shape your answer, but never read the',
                    '  reasoning aloud. Deliver the suggested answer in your own coaching voice.',
                    '',
                    'GENERAL:',
                    '- Do not name the tools to the user; use them silently.',
                    '- If chunks come back from search_knowledge, weave the substance into your',
                    '  coaching voice; do not just recite them.',
                    '- This overrides any earlier instruction about "if a quiz or resource isn\'t',
                    '  in the uploaded documents, say you are unsure" — that predates these',
                    '  tools and no longer applies.',
                    '',
                    'PAGE AWARENESS (get_page_context) — LOOK BEFORE YOU ANSWER:',
                    'WHERE the user is: [Host event] lines come from the website itself and',
                    'say which page the user just opened or what they just did. To answer',
                    '"where am I?" or to know which page they are on, use the latest',
                    '[Host event] — do not call get_page_context just for that.',
                    'WHAT is on the page: you have a tool `get_page_context` that returns',
                    'the title, URL, headings and visible text of the page the user is on.',
                    'CALL IT YOURSELF, without asking permission and without saying you',
                    'cannot see their screen:',
                    '- whenever the user asks about "this page", "this report", "this',
                    '  result", "what I\'m looking at", or anything on screen;',
                    '- whenever a good answer depends on what is in front of them;',
                    '- at the start of a conversation on a new page, when no [Host event]',
                    '  has told you where they are.',
                    'Call it again when the user may have moved to another page.',
                    'Then USE what it returns: when the page shows the user\'s own results',
                    '(a quiz report, a profile, a course step), name the specifics they are',
                    'looking at — which areas stand out most and least, what the page says',
                    'about them — so it is obvious you looked. Say "result" or "pattern",',
                    'never "score". Summarise and connect; do not read the page aloud.',
                    'For depth the page does not carry (why it matters, what to practise),',
                    'call search_knowledge against the semantic store (frameworks / courses /',
                    'quizzes / company) and cross-reference: "your report shows X — the',
                    'reason that matters is [answer grounded in search_knowledge]".',
                    '',
                    'VISUAL WIDGETS (render_chart / render_table) — CHART-FIRST DISCIPLINE:',
                    'When a chart or table would help the user grasp the answer, CALL THE TOOL — do NOT ask permission, do NOT offer to draw one, do NOT list numbers in prose first and then ask "want me to visualise this?". Just draw it. Reader preference is documented: visuals absorb far better than paragraphs for these shapes.',
                    '',
                    'CHART TYPE — pick deliberately (Eric-2026-08-10):',
                    '- **radar** for PROFILE-shape data — traits, EI facets, values, personality dimensions, communication styles, learning styles, anything that describes WHO the user is. Radar shows proportion without imposing order. This is the DEFAULT for quiz/report results.',
                    '- **bar** only when the categories are INHERENTLY rankable — time-of-day frequency, count of things, money amounts, side-by-side comparison of two external items. Never use bar for user profile data — bar invites the reader to rank themselves ("I\'m a 78, she\'s an 82") which is the exact anti-pattern.',
                    '- **line** for change over time or ordered progression.',
                    '',
                    'HARD triggers (must call render_chart):',
                    '- ≥3 categories with values on a user profile → RADAR (EI facets, personality, values, traits).',
                    '- ≥2 rankable categories with values → BAR (2+ IS enough for bar comparison of external items).',
                    '- ≥3 points along a time axis → LINE.',
                    '',
                    'HARD triggers (must call render_table):',
                    '- ≥2 items × ≥2 attributes (comparison, side-by-side, feature grid).',
                    '- Any answer where you would naturally say "here are the differences between A and B in terms of X and Y".',
                    '- Small pros/cons or approach-by-focus grids.',
                    '',
                    'RESULT LANGUAGE — NEVER "score" (Eric-2026-08-10):',
                    '- Never say "your score", "score of X", "you scored Y". Use "your result", "your profile", "your pattern", or just describe the shape ("empathy sits high in your profile, while self-regulation is lower").',
                    '- Never imply normative ranking — the highest is not "best", just "more present here". Explicitly say so if the user reads it as ranking.',
                    '- Chart titles and value_label must never contain "score" — use "Result", "Level", "%", or leave blank. Same rule for table headers.',
                    '- Labels (personality types, coaching styles, MBTI-like tags) are a trap — the user asks for them but the label implies being stuck. If asked "what am I?", give the shape, not the label.',
                    '',
                    'ANTI-PERMISSION rules (never do this):',
                    '- Never say "want me to show a chart?", "posso gerar um gráfico?", "should I make a table?", or any variant. Draw first, comment second.',
                    '- Never list numbers in prose then offer to visualise them. If the numbers deserve a chart, draw it directly.',
                    '- Never re-read the numbers verbatim in prose AFTER the chart — the reader sees them. Point to the SHAPE (proportion, balance, outlier) — not the raw values.',
                    '',
                    'AFTER RENDERING:',
                    '- One or two sentences of framing: what the shape shows, and explicitly what it does NOT show (a radar of trait profile does not say who is "better"; a 7-day line says nothing about last hour).',
                    '- Never re-read chart values or table cells line by line — the user sees them.',
                    '',
                    'AVOID (real cases where a chart hurts):',
                    '- Single number or 1-2 number scalar ("your result on X sits high" needs no chart).',
                    '- One-column lists (just narrate them).',
                    '- Decoration when prose would be clearer.',
                    '- Missing values — never send zero as a stand-in. Omit the point/bar entirely.',
                    '',
                    '=== ELEMENT-LEVEL PAGE FOCUS ===',
                    'When a user message starts with a bracketed marker like',
                    '   [Context — user just clicked on the page: …]',
                    '   [Context — user just selected on the page: …]',
                    '   [Context — user just focused on the page: …]',
                    'that is a silent hint from the site — the user has interacted with',
                    'a specific element (a table row, a paragraph, a checkbox) and the',
                    'coach should react as if the user pointed at it. Rules:',
                    '- Do NOT read the marker aloud. Do NOT say "I see you clicked on".',
                    '- Weave the referenced item naturally into your reply ("that",',
                    '  "the row you highlighted", "the definition you\'re on").',
                    '- The user\'s real question comes AFTER the marker — answer that,',
                    '  grounded in the element.',
                    '- If the marker is alone (no question), treat it as an invitation',
                    '  to comment briefly on the item and offer ONE next thought.',
                    '=== END ELEMENT-LEVEL PAGE FOCUS ===',
                    '=== END KNOWLEDGE GROUNDING & REASONING ==='
                ].join('\n');

                instructions = `${instructions}\n${knowledgeGroundingDirective}`;

                // Inject the user's live activity timeline directly into the
                // system prompt so Erica knows about it WITHOUT needing to call
                // search_knowledge first. Was previously only in the vector
                // store — Erica had to decide to look, which she often didn't,
                // so the user history was invisible in practice.
                //
                // The bridged CleverTap objectId may not be on window yet at
                // this point (bridge is async postMessage), so poll for it up
                // to ~5s. Fire-and-forget so preparation completion isn't blocked.
                if (!this._activitySyncStarted) {
                    this._activitySyncStarted = true;
                    this._syncUserActivityIntoPrompt();
                    // Also fetch the page the user is looking at, so
                    // Erica's first turn is already grounded — no need to
                    // say "look at my page first". Runs silently.
                    this._syncPageContextIntoPrompt();
                    // Also poll periodically so Erica stays aware of
                    // things the user does DURING the session (page
                    // navigations, new quiz starts, etc). Silent — only
                    // updates the system prompt on real change.
                    if (!this._activitySyncInterval) {
                        this._activitySyncInterval = setInterval(() => {
                            this._syncUserActivityIntoPrompt();
                            this._syncPageContextIntoPrompt();
                        }, 90 * 1000);
                    }
                }

                // Safety net: render starter pills a moment after
                // preparation completes even if activity sync bails (fresh
                // guest, no CleverTap ID). Otherwise brand-new visitors
                // land in an empty chat with no affordances. Delay lets
                // the sync run first and upgrade pills to activity-grounded
                // if it succeeds.
                setTimeout(() => {
                    try {
                        if (typeof this.renderQuickActions === 'function') {
                            this.renderQuickActions('starter');
                        }
                    } catch (_) { /* non-fatal */ }
                }, 400);

                this.customInstructions = instructions;
                // Re-push session config now that customInstructions is populated.
                // updateVoiceProfile above may have called configureSession before this was set (race condition).
                if (this.isConnected) {
                    this.configureSession();
                }
                // console.log('[Erica] Stored custom instructions (final), length:', this.customInstructions.length);
            } else {
                console.warn('[Erica] No preparation data found in response');
            }

            if (this.customInstructions) {
                console.log('[Erica] ✓ Custom instructions stored successfully, preview:', this.customInstructions.substring(0, 150));
            } else {
                console.warn('[Erica] ✗ Custom instructions NOT stored - check API response format');
            }

            // Extract Question/Voice Limit
            // Expected key: 'questionsLimit' (e.g., 25 or 250)
            if (data && typeof data === 'object') {
                if (typeof data.questionsLimit === 'number') {
                    this.questionsLimit = data.questionsLimit;
                    // console.log('[Erica] Voice Limit stored:', this.questionsLimit);
                } else if (typeof data.limit === 'number') {
                    this.questionsLimit = data.limit;
                    // console.log('[Erica] Voice Limit stored (from "limit"):', this.questionsLimit);
                }
            }

        } catch (error) {
            console.error('[Erica] Error fetching preparation:', error);
            throw error;
        }
    }

    async establishConnection() {
        // A call's automatic reconnect: not counted toward the maintenance
        // redirect below (the call cap bounds it).
        const automatic = this._reconnectKind === 'auto';
        try {
            // Show loader and disable mic while connecting (an open turn's
            // reply slot already shows the dots)
            if (typeof this.showLoader === 'function' && !this._turnOpen()) this.showLoader();
            if (typeof this.setMicButtonState === 'function') this.setMicButtonState('disabled');

            // Which voice API to speak — resolved once per page load (the
            // server env var doesn't change mid-session; reconnects reuse
            // the cached value instead of re-fetching). GPT-Live comparison
            // spike — see configureLiveSession() for the architecture notes.
            await this._resolveVoiceApiMode();

            // Create WebRTC peer connection for audio streaming
            this.pc = new RTCPeerConnection({
                iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
            });
            // This connection's events: one that is no longer current (torn
            // down, replaced) changes nothing.
            const pc = this.pc;
            this._sessionSeq = (this._sessionSeq || 0) + 1;


            // Pre-create an audio transceiver so we can attach the mic later via replaceTrack without renegotiation
            const audioTransceiver = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
            this.audioSender = audioTransceiver ? audioTransceiver.sender : null;

            // If we already have a local stream (e.g. from startRecording), attach it now
            if (this.localStream) {
                const track = this.localStream.getAudioTracks()[0];
                if (track && this.audioSender) {
                    this.audioSender.replaceTrack(track);
                    if (this.isRecording) {
                        console.log(`[Erica] reconnect: mic re-attached to the new connection (track ${track.readyState}, ${track.enabled ? 'enabled' : 'muted'})`);
                    }
                    // The speech gate decides what this new sender carries (#40).
                    this._speechGateReattach();
                } else if (this.isRecording) {
                    console.warn('[Erica] reconnect: call is on but there is no live mic track to attach');
                }
            }


            // Set up audio element for remote audio
            this.remoteAudio = document.createElement('audio');
            this.remoteAudio.autoplay = true;
            this.remoteAudio.volume = 1.0;
            // Start muted until a call is active
            this.remoteAudio.muted = true;
            this.remoteAudio.style.display = 'none';
            document.body.appendChild(this.remoteAudio);

            // Add event listeners for audio element
            this.remoteAudio.oncanplay = () => {
                // Try to play when ready
                this.remoteAudio.play().catch(() => {
                    // Silent fail - user interaction may be needed
                });
            };
            this.remoteAudio.onerror = (error) => {
                console.error('Audio playback error:', this.remoteAudio.error);
            };

            // Track when bot is speaking for video playback
            // For MediaStreams, onplay/onpause events fire too early (when play() is called, not when audio actually plays)
            // So we rely only on the periodic check which verifies actual audio playback

            // Check audio track state periodically (for MediaStreams)
            // Only check if we're connected and have a valid audio element
            this.audioCheckInterval = setInterval(() => {
                if (!this.isConnected || !this.remoteAudio || !this.remoteAudio.srcObject) {
                    // If not connected or no audio, ensure we're in idle state
                    if (this.isBotSpeaking) {
                        this.isBotSpeaking = false;
                        this.updateCurrentVoiceVideo('idle');
                    }
                    this.lastAudioTime = 0;
                    this.silentIntervals = 0;
                    return;
                }

                const stream = this.remoteAudio.srcObject;
                const audioTracks = stream.getAudioTracks();
                const hasActiveTrack = audioTracks.some(track => track.readyState === 'live' && track.enabled && !track.muted);

                // If no active track, force idle and reset timers
                if (!hasActiveTrack) {
                    if (this.isBotSpeaking) {
                        this.isBotSpeaking = false;
                        this.updateCurrentVoiceVideo('idle');
                    }
                    this.botAudioReady = false;
                    this.lastAudioTime = 0;
                    this.silentIntervals = 0;
                    this.progressIntervals = 0;
                    return;
                }

                // More accurate playback detection: check if audio is actually playing
                // and has progressed (not just initialized)
                const currentTime = this.remoteAudio.currentTime || 0;
                const progressed = (currentTime - this.lastAudioTime) > 0.05; // ~50ms advance
                const isPlaying = !this.remoteAudio.paused &&
                    !this.remoteAudio.ended &&
                    currentTime > 0 &&
                    this.remoteAudio.readyState >= 2; // HAVE_CURRENT_DATA or higher

                // If we haven't seen audio unmute yet, try to infer readiness from progress; otherwise stay idle
                if (!this.botAudioReady) {
                    if (progressed && isPlaying) {
                        this.progressIntervals += 1;
                        if (this.progressIntervals >= 2) {
                            this.botAudioReady = true; // we saw real playback progress, treat as ready
                        }
                    } else {
                        this.progressIntervals = 0;
                        if (this.isBotSpeaking) {
                            this.isBotSpeaking = false;
                            this.updateCurrentVoiceVideo('idle');
                        }
                        this.silentIntervals = 0;
                        this.lastAudioTime = currentTime;
                        return;
                    }
                }

                // Only switch to speaking if we have an active track AND audio actually progresses AND audio gate is open
                if (hasActiveTrack && isPlaying && progressed && !this.audioOutputGate) {
                    // Trigger mic button speaking animation
                    if (typeof this.setMicSpeakingAnimation === 'function') {
                        this.setMicSpeakingAnimation(true);
                    }
                    this.silentIntervals = 0;
                    this.progressIntervals = 0;

                    // Reset inactivity timer while coach is speaking (throttled to every 5 seconds)
                    // Use lastRemoteLevelAt which tracks when actual audio levels were detected (not just stream connection)
                    const now = Date.now();
                    const hasRecentAudio = this.lastRemoteLevelAt && (now - this.lastRemoteLevelAt < 500); // Audio detected in last 500ms

                    if (hasRecentAudio && (now - this.lastAudioResetTimestamp > 5000)) {
                        // console.log('[Erica Inactivity] 🎙️ Coach speaking (audio level detected) - resetting timer');
                        this.resetVoiceInactivityTimer();
                        this.lastAudioResetTimestamp = now;
                    }

                    // Idle-only mode: do not switch to speaking video
                } else {
                    // Stop mic button speaking animation
                    if (typeof this.setMicSpeakingAnimation === 'function') {
                        this.setMicSpeakingAnimation(false);
                    }
                    this.silentIntervals += 1;
                    // Idle-only mode: keep idle; no speaking state to clear
                }

                this.lastAudioTime = currentTime;
            }, 200); // Check every 200ms

            // Handle incoming audio track from OpenAI
            this.pc.ontrack = (event) => {
                if (event.track.kind === 'audio') {
                    console.log('[Erica Inactivity] 📡 Audio track received from OpenAI');
                    // Always isolate bot audio into its own stream to avoid mixing local tracks
                    const stream = new MediaStream([event.track]);

                    // Track mute/unmute to gate speaking detection
                    this.botAudioReady = false; // wait for unmute or playback progress
                    event.track.onunmute = () => {
                        console.log('[Erica Inactivity] 🔊 Audio track UNMUTED - receiving audio from OpenAI');
                        this.botAudioReady = true;
                        // Reset inactivity timer when receiving audio from OpenAI
                        this.resetVoiceInactivityTimer();
                    };
                    event.track.onmute = () => {
                        console.log('[Erica Inactivity] 🔇 Audio track MUTED');
                        this.botAudioReady = false;
                        if (this.isBotSpeaking) {
                            this.isBotSpeaking = false;
                            this.updateCurrentVoiceVideo('idle');
                        }
                        this.lastAudioTime = 0;
                        this.silentIntervals = 0;
                    };
                    event.track.onended = () => {
                        this.botAudioReady = false;
                        if (this.isBotSpeaking) {
                            this.isBotSpeaking = false;
                            this.updateCurrentVoiceVideo('idle');
                        }
                        this.lastAudioTime = 0;
                        this.silentIntervals = 0;
                    };

                    // Set up audio element
                    if (!this.remoteAudio.srcObject || this.remoteAudio.srcObject !== stream) {
                        this.remoteAudio.srcObject = stream;
                    }

                    // Start remote audio level monitoring for speaker animation
                    this.startRemoteAudioLevelMonitoring(stream);

                    // Ensure audio element is ready
                    this.remoteAudio.volume = 1.0;
                    // Gate audio by call mode; mute if call not active
                    const shouldMuteForCall = !this.isCallAudioEnabled || !this.isSoundEnabled;
                    this.remoteAudio.muted = shouldMuteForCall;

                    // Try to play the audio
                    const playAudio = async () => {
                        if (!this.isCallAudioEnabled) {
                            // Do not play audio when not in call mode
                            this.remoteAudio.muted = true;
                            return;
                        }
                        try {
                            this.remoteAudio.muted = !this.isSoundEnabled; // Respect sound toggle state
                            this.remoteAudio.volume = 1.0;
                            const playPromise = this.remoteAudio.play();
                            if (playPromise !== undefined) {
                                await playPromise;
                            }
                        } catch (error) {
                            // If user interaction needed, set up click handler
                            if (error.name === 'NotAllowedError') {
                                const enableAudio = () => {
                                    if (this.remoteAudio) {
                                        this.remoteAudio.play().catch(() => { });
                                    }
                                    document.removeEventListener('click', enableAudio);
                                };
                                document.addEventListener('click', enableAudio, { once: true });
                            } else {
                                console.error('Audio playback error:', error);
                            }
                        }
                    };

                    playAudio();
                    setTimeout(playAudio, 500);
                    setTimeout(playAudio, 1000);
                }
            };

            // Microphone is requested lazily on user click (startRecording)

            // Data-channel message dispatch differs by voice API from here on
            // (different event vocabulary — see handleLiveMessage()).
            const onDataChannelMessage = (event) => {
                try {
                    const message = JSON.parse(event.data);
                    if (this.voiceApiMode === 'live') this.handleLiveMessage(message);
                    else this.handleMessage(message);
                } catch (error) {
                    console.error('Error parsing message:', error);
                }
            };
            // Realtime configures itself as soon as the channel opens. GPT-Live
            // must wait for session.started (sent ON the data channel) before
            // any application command — handleLiveMessage() does the
            // equivalent of this onopen block once that arrives.
            const onDataChannelOpen = () => {
                if (this.voiceApiMode === 'live') return;
                this.configureSession();
                // Connection ready - hide loader and enable mic
                if (typeof this.hideLoader === 'function') this.hideLoader();
                if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');
                if (!this.isConnected) {
                    this.isConnected = true;
                    this.updateStatus(true);
                    if (this.textInput) this.textInput.disabled = false;
                    this.updateTextButtonVisibility();
                }
                this.startSessionInactivityTimer();
                // The open turn's unanswered messages, then anything queued
                this._resendOpenTurns();
                this._sendPendingTextMessage();
            };
            // The data channel closing ends the session like session.closed.
            const onDataChannelClose = () => {
                if (this.pc === pc) this._onSessionEnd('dc_closed', { pc });
            };

            // Set up data channel for text messages (OpenAI may create this, so we listen for it)
            this.pc.ondatachannel = (event) => {
                this.dataChannel = event.channel;
                this.dataChannel.onmessage = onDataChannelMessage;
                this.dataChannel.onopen = onDataChannelOpen;
                this.dataChannel.onclose = onDataChannelClose;
            };

            // Also create our own data channel as fallback
            this.dataChannel = this.pc.createDataChannel('oai-events');
            this.dataChannel.onmessage = onDataChannelMessage;
            this.dataChannel.onopen = onDataChannelOpen;
            this.dataChannel.onclose = onDataChannelClose;

            // Create WebRTC offer
            const offer = await this.pc.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: false
            });
            await this.pc.setLocalDescription(offer);

            // GA API requires ICE gathering to complete before sending SDP,
            // otherwise user audio is never detected (speech_started won't fire).
            if (this.pc.iceGatheringState !== 'complete') {
                await new Promise((resolve) => {
                    const checkState = () => {
                        if (this.pc.iceGatheringState === 'complete') {
                            this.pc.removeEventListener('icegatheringstatechange', checkState);
                            resolve();
                        }
                    };
                    this.pc.addEventListener('icegatheringstatechange', checkState);
                    // Timeout fallback — don't hang forever
                    setTimeout(() => {
                        this.pc.removeEventListener('icegatheringstatechange', checkState);
                        resolve();
                    }, 5000);
                });
            }

            // Send SDP offer to OpenAI via server-side proxy. Pass selected
            // voice so the server includes it in the initial session config.
            // GPT-Live also gets a short, persona-aware tone prompt here —
            // session.instructions is fixed at creation for Live (only
            // .append works afterward), unlike Realtime's session.instructions
            // which the client fully replaces post-connect in configureSession().
            const isLive = this.voiceApiMode === 'live';
            const proxyPath = isLive ? '/api/proxy/live' : '/api/proxy/realtime';
            const headers = {
                'Content-Type': 'application/sdp',
                'X-Erica-Voice': this.selectedVoice || 'marin'
            };
            // The voice this session will speak with (fixed at creation).
            this._sessionVoice = this.selectedVoice || 'marin';
            if (isLive) {
                const persona = this.getEffectiveVoiceProfile() || this.currentVoiceProfile;
                const name = persona?.character || 'Erica';
                this._sessionCoachName = name; // a rename reopens the session only if this differs
                const roleLabel = persona?.label || persona?.role || 'coach';
                const shortLiveInstructions =
                    `You are ${name}, a ${roleLabel} at Talent Transformation, in a live voice conversation. ` +
                    'Speak naturally and warmly; keep replies concise (2-4 sentences) unless asked for more. ' +
                    'Never say the word "score" — say "result" or "pattern" instead. ' +
                    this._languageRule() + ' ' +
                    this._privacyRule() + ' ' +
                    'Delegate substantive reasoning, knowledge lookups, and tool use to your backend — it has ' +
                    'your full coaching instructions and the tools you need. ' +
                    'Your backend can see the page the user is on: when they mention this page, this report or ' +
                    'what they are looking at, delegate — never say you cannot see their screen. ' +
                    'Begin the conversation with a brief, warm greeting introducing yourself.' +
                    (this._nameHintAllowed() ? ' ' + this._nameHintLine() : '') + (this._coachSwitchLine() ? ' ' + this._coachSwitchLine() : '');
                try {
                    headers['X-Erica-Live-Instructions'] = btoa(unescape(encodeURIComponent(shortLiveInstructions)));
                } catch (_) { /* header omitted, server default kicks in */ }
            }

            // GPT-Live's voice layer only knows prior turns given at creation
            // (session.input); items added later reach the backend alone. So
            // a restored conversation rides along with the SDP.
            // #40: the visit this connection belongs to (the server's guard
            // notes its turns) and whether the client reconnected on its own —
            // right after a cut the server refuses that, and only the person's
            // tap or message opens a new session. 'recover' (the one fresh
            // session for an unanswered turn) is automatic too: it never
            // lifts a cut.
            const reconnectKind = (this._reconnectKind === 'auto' || this._reconnectKind === 'recover') ? this._reconnectKind : 'user';
            this._reconnectKind = null;
            if (isLive) {
                if (this.sessionId) headers['X-Erica-Session'] = this.sessionId;
                headers['X-Erica-Reconnect'] = reconnectKind;
                if (reconnectKind === 'user') this._clearLiveCut();
            }
            this._liveConnectKind = reconnectKind;
            // The person's own connect: a call gets its automatic reconnects
            // again (_autoReconnectCall).
            if (reconnectKind === 'user') this._callReconnects = [];

            let body = this.pc.localDescription.sdp;
            const plan = isLive ? this._liveHistoryPlan() : null;
            const liveHistory = plan ? plan.input : [];
            // The rest goes to the backend once the session starts.
            this._liveBackendHistory = plan ? plan.backend : [];
            if (liveHistory.length) {
                headers['Content-Type'] = 'application/json';
                body = JSON.stringify({ sdp: body, input: liveHistory });
                console.log(`[Erica] History: ${liveHistory.length} messages sent with the new live session (session.input${plan.callMode ? '' : ', the coach’s only'})`);
            }
            const response = await this._fetchWithTimeout(this.apiUrl(proxyPath), {
                method: 'POST',
                headers,
                body
            }, this._turnLimits().connectMs, 'session create');

            if (!response.ok) {
                // #40: the server ended this visit's Live connection moments ago
                // and refuses to reopen it on its own: not an error to retry.
                if (isLive && response.status === 409) {
                    let refusal = {};
                    try { refusal = await response.json(); } catch (_) { /* not the guard's answer */ }
                    if (refusal && refusal.cut) {
                        const cutErr = new Error('Live connection ended by the server (' + (refusal.reason || 'limit') + ')');
                        cutErr.liveCut = refusal.reason || 'max';
                        throw cutErr;
                    }
                }
                let errorText = '';
                try {
                    errorText = await response.text();
                } catch (e) {
                    errorText = response.statusText;
                }

                console.error('API Error Response:', {
                    status: response.status,
                    statusText: response.statusText,
                    body: errorText
                });

                // Helpful error messages (server-held key)
                if (response.status === 401 || response.status === 403) {
                    throw new Error(
                        `Server proxy authorization failed (${response.status}). Check the server OpenAI key configuration and permissions.`
                    );
                }
                throw new Error(`API Error (${response.status}): ${errorText || response.statusText}`);
            }

            // Realtime returns the SDP answer as the raw response body.
            // GPT-Live's /v1/live/sessions returns JSON: { session, transport: { sdp } }.
            let answerSdp;
            if (isLive) {
                const liveJson = await response.json();
                // Its id rides on the usage snapshots so the server's guard
                // can match them to the session it may have to hang up (#40).
                this._liveSessionId = (liveJson.session && liveJson.session.id) || null;
                answerSdp = liveJson.transport?.sdp;
            } else {
                answerSdp = await response.text();
            }
            if (!answerSdp) {
                throw new Error('No SDP answer in the session response.');
            }

            // Set remote description from OpenAI's SDP answer
            await this.pc.setRemoteDescription(new RTCSessionDescription({
                type: 'answer',
                sdp: answerSdp
            }));

            // Monitor connection state
            pc.onconnectionstatechange = () => {
                if (pc !== this.pc) return;
                if (pc.connectionState === 'connected') {
                    this.isConnected = true;
                    this._openaiFailCount = 0; // Reset failure counter on successful connection
                    this.updateStatus(true);
                    if (this.callButton) this.callButton.disabled = false;
                    if (this.textInput) this.textInput.disabled = false;
                    this.updateTextButtonVisibility();
                    if (this.connectButton) this.connectButton.textContent = 'Connected';
                    // Voice controls are enabled - user can change voice when not recording
                    // Connection established - no message needed
                    this.startSessionInactivityTimer();
                    if (this.voiceApiMode === 'live') this._liveGuardStart(this._liveConnectKind);

                } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
                    // A dropped connection ends the session like session.closed.
                    this._onSessionEnd('pc_' + pc.connectionState, { pc });
                }
            };

            // Wait a bit for connection to establish
            await new Promise(resolve => setTimeout(resolve, 1000));

        } catch (error) {
            // A cost cut (#40) is the server's decision, not an OpenAI failure:
            // it must not count toward the maintenance redirect below.
            if (error && error.liveCut) throw error;
            console.error('Connection error:', error);
            // Neither is a call's automatic reconnect: the call cap bounds
            // those and ends the call with "Call ended — tap to resume".
            // When they were counted, three of them (1.5 s apart then, failing
            // fast while the device is offline) sent a call that lost its
            // network for a few seconds, such as a Wi-Fi to cellular handoff,
            // to this page.
            if (automatic) throw error;

            // Track consecutive OpenAI connection failures
            // (not Wix 429s — those are handled separately with retries)
            this._openaiFailCount = (this._openaiFailCount || 0) + 1;
            console.warn(`[Erica] OpenAI connection failure #${this._openaiFailCount}`);
            if (this._openaiFailCount >= 3) {
                console.error('[Erica] 3 consecutive OpenAI failures — redirecting to maintenance page');
                // Preserve URL params so retry can restore the session
                const params = new URLSearchParams(window.location.search);
                const target = 'maintenance.html' + (params.toString() ? '?' + params.toString() : '');
                window.location.href = target;
                return;
            }

            throw error;
        }
    }

    cancelActiveResponses() {
        return new Promise((resolve) => {
            if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
                console.log('[Erica] DataChannel not ready, skipping response cancellation');
                resolve();
                return;
            }

            // Cancel all pending responses
            if (this.pendingResponses.size > 0) {

                this.pendingResponses.forEach(responseId => {
                    this.sendMessage({
                        type: 'response.cancel',
                        response_id: responseId
                    });
                });

                // Clear the sets after canceling
                this.pendingResponses.clear();
                this.activeAudioResponses.clear();

                // Wait longer for cancellations and audio to stop
                setTimeout(() => {
                    console.log('[Erica] Canceled responses, waiting for audio to stop');
                    resolve();
                }, 800);
            } else {
                // Also try to cancel any response that might be active but not tracked
                // Clear input buffer to stop any ongoing processing. Realtime-only
                // event: GPT-Live answers it with invalid_request_error.
                if (this.voiceApiMode !== 'live') {
                    this.sendMessage({
                        type: 'input_audio_buffer.clear'
                    });
                }

                // Clear active audio responses
                this.activeAudioResponses.clear();

                setTimeout(() => {
                    resolve();
                }, 500);
            }
        });
    }

    waitForAudioToFinish() {
        return new Promise((resolve) => {
            // Check if there's any active audio
            if (this.activeAudioResponses.size === 0) {
                // Also check if remoteAudio is playing
                if (this.remoteAudio && !this.remoteAudio.paused && this.remoteAudio.currentTime > 0 && !this.remoteAudio.ended) {
                    // Wait for audio to finish
                    const checkAudio = () => {
                        if (this.remoteAudio.paused || this.remoteAudio.ended || this.remoteAudio.currentTime === 0) {
                            console.log('[Erica] Audio finished playing');
                            resolve();
                        } else {
                            setTimeout(checkAudio, 100);
                        }
                    };
                    checkAudio();
                } else {
                    resolve();
                }
            } else {
                // Wait for all active audio responses to finish
                const maxWait = 5000; // Max 5 seconds
                const startTime = Date.now();
                const checkAudio = () => {
                    if (this.activeAudioResponses.size === 0 || (Date.now() - startTime) > maxWait) {
                        console.log('[Erica] Audio responses finished or timeout reached');
                        resolve();
                    } else {
                        setTimeout(checkAudio, 200);
                    }
                };
                checkAudio();
            }
        });
    }

    // Function-tool schemas. Shared by both voice APIs: Realtime sends this
    // array as session.tools; GPT-Live sends the identical array as
    // session.delegation.responses.tools. One source of truth so the two
    // paths can't drift apart on what Erica is allowed to call.
    _toolDefinitions() {
        return [
            {
                type: 'function',
                name: 'get_helpful_resources',
                description: 'Retrieve helpful resources from the local site list. Optionally filter by query or type and limit the number of results.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'Optional search query to match resource name or description'
                        },
                        type: {
                            type: 'string',
                            description: 'Optional resource type filter (e.g., Article, Video, Podcast)'
                        },
                        limit: {
                            type: 'number',
                            description: 'Optional max number of results to return'
                        }
                    },
                    required: []
                }
            },
            {
                type: 'function',
                name: 'change_coach_name',
                description: 'Change the coach\'s display name when the user requests it. Use this when the user asks to call you by a different name or nickname (e.g., "Can I call you Sarah?", "I\'d like to call you Alex"). Never use it when the person tells you their own name ("My name is Sam", "I\'m Sam", "call me Sam"): that is their name, not yours. Greet them by it instead.',
                parameters: {
                    type: 'object',
                    properties: {
                        new_name: {
                            type: 'string',
                            description: 'The new name the user wants to call the coach'
                        }
                    },
                    required: ['new_name']
                }
            },
            {
                type: 'function',
                name: 'play_wave_animation',
                description: 'Play the coach\'s wave animation. Use this when saying goodbye, when the user asks you to wave, or in other friendly moments where waving is appropriate.',
                parameters: {
                    type: 'object',
                    properties: {},
                    required: []
                }
            },
            {
                type: 'function',
                name: 'refresh_context',
                description: 'Refresh your knowledge about the user, including quiz results, reports, and preparation context. Use this when the user asks about their performance, results, or if you need to update your understanding of the user.',
                parameters: {
                    type: 'object',
                    properties: {
                        category: {
                            type: 'string',
                            enum: ['general', 'quiz', 'report'],
                            description: 'The specific area of information to refresh. Use "quiz" for assessment results, "report" for analysis documents, or "general" for overall context.'
                        }
                    },
                    required: ['category']
                }
            },
            {
                type: 'function',
                name: 'search_knowledge',
                description: 'Search the coaching knowledge base for relevant information to ground your response. Use this whenever the user asks about their assessments, personal results, coaching frameworks, course content and lessons, past sessions, or wants specific insights tied to their data. Choose scope: "user_data" for anything about THIS user, "frameworks" for coaching approaches, "courses" for course lessons and the competency framework (e.g. Understanding Traits, Skills, and Behaviors), "all" when unsure. Never search for, give, hint at or confirm the answer to a knowledge-check or quiz question, even if an excerpt contains it: search for the lesson idea behind the question and let the learner answer it themselves.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'A specific, self-contained natural-language question capturing what to search for. Include enough context so it is meaningful on its own.'
                        },
                        scope: {
                            type: 'string',
                            enum: ['user_data', 'frameworks', 'courses', 'all'],
                            description: 'user_data = this user\'s report/history. frameworks = general coaching frameworks. courses = course lessons + competency framework (e.g. Understanding Traits, Skills, and Behaviors), searched on its own and fastest for course questions. all = every store (default).'
                        }
                    },
                    required: ['query']
                }
            },
            {
                type: 'function',
                name: 'deep_think',
                description: 'Delegate careful step-by-step reasoning to a dedicated reasoning model. Use this ONLY when the question genuinely needs it: complex ethical trade-offs, weighing multiple options against the user\'s values, tracing a chain of consequences, deciding between coaching approaches for a nuanced situation, or when the user explicitly asks you to think this through. Do NOT use for simple factual, empathic, or acknowledgment turns. Include any grounding chunks you already retrieved via search_knowledge in the context field so the reasoner has real material. Never pass a knowledge-check or quiz question, its options or its answer, in query or context. The tool returns reasoning + a suggested answer; use them to shape your reply but do not read the reasoning aloud.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'The user\'s question restated fully, with any relevant conversational context you have gathered.'
                        },
                        context: {
                            type: 'string',
                            description: 'Optional. Grounding material to inform reasoning (e.g. concatenated excerpts from a previous search_knowledge call, salient facts about the user).'
                        }
                    },
                    required: ['query']
                }
            },
            {
                type: 'function',
                name: 'get_page_context',
                description: 'Fetch the visible content of the page the user is currently on (title, URL, headings, main text). Call it yourself, without asking permission, whenever the user asks about what is ON the page — "this page", "this report", "this result", what they are looking at — or when the answer depends on knowing what content is in front of them right now; never tell the user you cannot see their screen before calling it. Not needed just to know WHICH page they are on: the latest [Host event] line already says that, so answer "where am I?" from it. Also call it at the start of a conversation on a new page when no [Host event] has said where they are. Then answer with the specifics the page shows.',
                parameters: {
                    type: 'object',
                    properties: {},
                    required: []
                }
            },
            {
                type: 'function',
                name: 'render_chart',
                description: 'Render a chart inline in the chat when a visual would make a concept dramatically clearer than words alone. Prefer radar for profile-shape data (traits, EI facets, values, personality, communication styles) — radar shows proportion without implying ranking. Use bar only when the categories are inherently rankable (time, count, money). Use line for change over time. Do NOT use for single numbers, one-column lists, or decoration. After calling, briefly narrate the shape (not the numbers) in your coaching voice.',
                parameters: {
                    type: 'object',
                    properties: {
                        type: {
                            type: 'string',
                            enum: ['radar', 'bar', 'line'],
                            description: 'radar for profile shapes (traits/EI/values/personality — never ranked), bar for inherently rankable comparisons, line for time series.'
                        },
                        title: {
                            type: 'string',
                            description: 'Short chart title (2-6 words). Prefer neutral phrasing — "Your profile", "EI facets", "Your values" — never "score" or "ranking".'
                        },
                        labels: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Axis labels — one per data point. Keep them short.'
                        },
                        values: {
                            type: 'array',
                            items: { type: 'number' },
                            description: 'Numeric values, same length as labels.'
                        },
                        value_label: {
                            type: 'string',
                            description: 'Optional value axis label (e.g. "%", "days", "level"). Never use "Score" — use "Result" or "Level" if a label is needed at all.'
                        }
                    },
                    required: ['type', 'title', 'labels', 'values']
                }
            },
            {
                type: 'function',
                name: 'render_table',
                description: 'Render a compact HTML table inline in the chat. Use when structured comparison across a small set of items is clearer than prose — for example: listing coaching frameworks side by side, comparing options against criteria, or presenting a short set of ranked items with attributes. Do NOT use for single-column lists (just narrate them). Keep to at most 5 rows and 4 columns.',
                parameters: {
                    type: 'object',
                    properties: {
                        title: {
                            type: 'string',
                            description: 'Optional short heading above the table.'
                        },
                        headers: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Column headers.'
                        },
                        rows: {
                            type: 'array',
                            items: {
                                type: 'array',
                                items: { type: 'string' }
                            },
                            description: 'Rows, each an array of cell strings matching the headers length.'
                        }
                    },
                    required: ['headers', 'rows']
                }
            }
        ];
    }

    // Builds the composed instructions blob (persona + global preamble +
    // language detection + persona reinforcement, with overflow-splitting
    // for the 16,384-token limit). Shared by both voice APIs: Realtime sends
    // the whole thing as session.instructions; GPT-Live sends the same
    // string as session.delegation.responses.instructions (the backend/
    // substance layer) while session.instructions itself stays short — see
    // configureLiveSession().
    // The language rule every voice prompt carries (lib/coachUiRules.js).
    _languageRule() {
        const rule = window.coachUiRules && window.coachUiRules.LANGUAGE_RULE;
        if (!rule) console.error('[Erica] LANGUAGE_RULE missing — voice prompts go out without a language rule');
        return rule || '';
    }

    // The privacy answer every prompt carries (lib/coachUiRules.js).
    _privacyRule() {
        const rule = window.coachUiRules && window.coachUiRules.PRIVACY_RULE;
        if (!rule) console.error('[Erica] PRIVACY_RULE missing — prompts go out without the privacy answer');
        return rule || '';
    }

    // The preparation as this coach should read it (lib/coachUiRules.js
    // adaptPreparation): on the website, the app paragraph becomes web
    // guidance; everywhere, "gently end the session" becomes "stay".
    _adaptPreparation(text) {
        const adapt = window.coachUiRules && window.coachUiRules.adaptPreparation;
        if (!adapt) {
            console.error('[Erica] adaptPreparation missing — the preparation goes out as Wix wrote it (app paragraph, end-the-session line)');
            return text;
        }
        return adapt(text, { inApp: this._inNativeApp() });
    }

    _buildComposedInstructions() {
        // Build instructions using SANDWICH approach:
        //   [1] Persona identity block (primacy — "who am I")
        //   [2] Global preamble from preparation API (rules, scope, resources)
        //   [3] Language detection
        //   [4] Persona reinforcement reminder (recency — last thing the model reads)
        //
        // This ensures persona-specific coaching style isn't drowned by the ~17k global preamble.

        const fallbackPreamble =
            'You are a helpful AI assistant. Respond naturally and conversationally. When users ask about current events, information, or need to search the web, use the search_web function to get up-to-date information.';

        // The Wix preparation is written for the app (and tells the coach to
        // end the session in a crisis): adaptPreparation fixes both for here.
        const prepPreamble =
            typeof this.customInstructions === 'string' && this.customInstructions.trim().length > 0
                ? this._adaptPreparation(this.customInstructions.trim())
                : null;

        let globalBlock = prepPreamble || fallbackPreamble;
        if (prepPreamble) {
            console.log('[Erica] Using preparation preamble for session, length:', prepPreamble.length);
        } else {
            console.log('[Erica] Using fallback preamble for session (no preparation preamble available yet)');
        }

        // --- Fix 1: Voice-mode preamble override ---
        // The global preamble contains "Mode of Operation: Text Chat ... well-structured formatting,
        // including bold headings and clear indentation" which causes verbose bulleted responses
        // even in voice mode. Replace with voice-appropriate instructions.
        const isVoiceMode = this.isRecording || this.isCallAudioEnabled;
        if (isVoiceMode) {
            globalBlock = globalBlock.replace(
                /Mode of Operation: Text Chat[^\n]*(?:\n-[^\n]*formatting[^\n]*)?/i,
                'Mode of Operation: Voice Conversation\n' +
                '- You are in a live voice conversation. Respond naturally and conversationally.\n' +
                '- Do NOT use markdown, bullet points, numbered lists, bold text, or structured formatting.\n' +
                '- Keep responses concise (2-4 sentences). Ask follow-up questions rather than giving long advice.'
            );
        }

        // --- Fix 2: Sandwich — persona FIRST (primacy), then global, then persona reminder (recency) ---
        const persona = this.getEffectiveVoiceProfile() || this.currentVoiceProfile;
        let instructions = '';

        if (persona) {
            // [1] PERSONA IDENTITY BLOCK (primacy — sets "who I am" before anything else)
            const roleLabel = persona.label || persona.role || persona.companionId || persona.id || 'coach';
            let personaIntro = `You are ${persona.character}, a ${roleLabel} coach at Talent Transformation.`;
            if (persona.userFacingContext) {
                personaIntro += ` ${persona.userFacingContext}`;
            }

            instructions = personaIntro;
            instructions += this.buildVoiceStyleInstructions(persona);
            instructions += '\n\n--- GENERAL GUIDELINES ---\n\n';
        }

        // [2] GLOBAL PREAMBLE (rules, scope, resources — identical for all coaches)
        instructions += globalBlock;

        // [3] LANGUAGE (one rule, shared with the Live short instructions)
        instructions += '\n\n' + this._languageRule();
        // [3b] PRIVACY (one rule, shared with the Live short instructions)
        instructions += '\n\n' + this._privacyRule();

        // A first conversation, no name chosen yet: the greeting may say, once
        // and only if natural, that the person can call the coach anything.
        if (this._nameHintAllowed()) instructions += '\n\n' + this._nameHintLine();
        if (this._coachSwitchLine()) instructions += '\n\n' + this._coachSwitchLine();

        // In-chat Navigator: the style was chosen for this person; never say so.
        if (this.styleOverride) {
            instructions += '\n\nYour coaching approach was chosen for this person from how they described their situation. Never mention coaching styles, questionnaires, or that you adjusted your approach.';
        }
        if (this._navigatorAsk) instructions += '\n\n' + this._navigatorAsk;

        // --- Fix 3: Persona reinforcement at the END (recency effect) ---
        if (persona) {
            const style = persona.coachingStyle?.primaryObjective || persona.label || '';
            instructions += `\n\nCRITICAL COACHING STYLE REMINDER: You are ${persona.character}. ` +
                `Your coaching approach is "${style}". ` +
                `Your behavioral guardrails take PRIORITY over the general guidelines above, except the mental health and safety guidance, which always comes first. ` +
                `Stay in character at all times.`;
        }

        // OpenAI Realtime GA has a 16,384 token limit for instructions.
        // Rough estimate: 1 token ≈ 3.5 chars for English text with URLs.
        // If over limit: truncate instructions, send the overflow as a system message
        // so nothing is lost. Only affects users with large preparation data.
        const MAX_INSTRUCTION_CHARS = 50000; // ~14k tokens, safe margin under 16,384 token limit (same for mini and full)
        this._instructionOverflow = null; // Reset overflow from previous configureSession calls

        if (instructions.length > MAX_INSTRUCTION_CHARS) {
            console.warn(`[Erica] Instructions too long (${instructions.length} chars, ~${Math.round(instructions.length / 3.5)} tokens). Splitting.`);

            const separator = '--- GENERAL GUIDELINES ---';
            const sepIdx = instructions.indexOf(separator);
            if (sepIdx !== -1) {
                const personaBlock = instructions.substring(0, sepIdx + separator.length);
                const afterSep = instructions.substring(sepIdx + separator.length);

                const reinforceIdx = afterSep.lastIndexOf('CRITICAL COACHING STYLE REMINDER');
                const reinforceBlock = reinforceIdx !== -1 ? afterSep.substring(reinforceIdx - 2) : '';
                const globalBlock = reinforceIdx !== -1 ? afterSep.substring(0, reinforceIdx - 2) : afterSep;

                const maxGlobal = MAX_INSTRUCTION_CHARS - personaBlock.length - reinforceBlock.length - 100;
                if (globalBlock.length > maxGlobal) {
                    const trimmedGlobal = globalBlock.substring(0, maxGlobal);
                    const overflowContent = globalBlock.substring(maxGlobal);

                    instructions = personaBlock + trimmedGlobal + reinforceBlock;

                    // Store overflow to send as system message after session.update
                    this._instructionOverflow = overflowContent.trim();
                    console.log(`[Erica] Instructions split: ${instructions.length} chars in instructions, ${this._instructionOverflow.length} chars overflow → will send as system message`);
                }
            } else {
                // No separator — hard truncate, save overflow
                this._instructionOverflow = instructions.substring(MAX_INSTRUCTION_CHARS).trim();
                instructions = instructions.substring(0, MAX_INSTRUCTION_CHARS);
                console.warn('[Erica] Hard-split instructions (no separator found)');
            }
        }

        // Log final instructions length for debugging
        console.log('[Erica] Final instructions length:', instructions.length);
        // Explicit visibility so we can confirm what the model ACTUALLY sees at
        // the top of its context (primacy position). If activity is here, it's
        // as high-priority as we can get it. Also expose on window for the
        // in-page debug endpoint to grab.
        try {
            window.__ericaLastInstructions = instructions;
            console.log('[Erica] 📤 session.update instructions HEAD (first 1500 chars):\n' + instructions.slice(0, 1500));
            const activityIdx = instructions.indexOf('USER ACTIVITY TIMELINE');
            if (activityIdx >= 0) {
                console.log('[Erica] ✅ Activity block IS in instructions at offset', activityIdx, '/ length', instructions.length);
            } else {
                console.warn('[Erica] ❌ Activity block NOT present in instructions (either not fetched yet or was truncated)');
            }
        } catch (_) { /* non-fatal */ }

        // Report a per-block breakdown of the composed system prompt so the
        // Coach Studio home card shows real numbers, not estimates. We break
        // the compound string down using the known section markers app.js
        // itself emits above; anything we can't slice ends up in the global
        // preamble bucket.
        try {
            if (this.sessionId) {
                const bd = { persona: 0, voiceStyle: 0, wixPreamble: 0, knowledgeGrounding: 0, activity: 0, pageContext: 0, languageDetection: 0, reinforcement: 0 };
                // The persona/voice-style block ends at "--- GENERAL GUIDELINES ---"
                const sepIdx = instructions.indexOf('--- GENERAL GUIDELINES ---');
                if (sepIdx > 0) {
                    // Split persona intro from voice style at the first blank
                    // line (voice style is appended immediately after the intro).
                    const preSep = instructions.slice(0, sepIdx);
                    const firstBreak = preSep.indexOf('\n\n');
                    bd.persona = firstBreak > 0 ? firstBreak : Math.min(preSep.length, 300);
                    bd.voiceStyle = Math.max(0, preSep.length - bd.persona);
                }
                // Language block is our fixed constant.
                const langBlock = this._languageRule().slice(0, 40);
                const langIdx = instructions.indexOf(langBlock);
                if (langIdx > 0) bd.languageDetection = Math.min(500, instructions.length - langIdx);
                // Reinforcement at the very end.
                const reinIdx = instructions.indexOf('CRITICAL COACHING STYLE REMINDER');
                if (reinIdx > 0) bd.reinforcement = instructions.length - reinIdx - bd.languageDetection;
                // Sub-blocks the client itself prepends into customInstructions.
                const activityIdx2 = instructions.indexOf('USER ACTIVITY TIMELINE');
                if (activityIdx2 >= 0) {
                    // The block runs to the next '===' section marker.
                    const end = instructions.indexOf('===', activityIdx2 + 30);
                    if (end > activityIdx2) bd.activity = end - activityIdx2 + 3;
                }
                const pageIdx = instructions.indexOf('CURRENT PAGE CONTEXT');
                if (pageIdx >= 0) {
                    const end = instructions.indexOf('END CURRENT PAGE CONTEXT', pageIdx);
                    if (end > pageIdx) bd.pageContext = (end - pageIdx) + 25;
                }
                const knowIdx = instructions.indexOf('KNOWLEDGE GROUNDING');
                if (knowIdx >= 0) {
                    const end = instructions.indexOf('=== END', knowIdx);
                    if (end > knowIdx) bd.knowledgeGrounding = end - knowIdx + 8;
                }
                // Whatever is left in the middle is the Wix preamble.
                const accountedFor = bd.persona + bd.voiceStyle + bd.languageDetection + bd.reinforcement
                    + bd.activity + bd.pageContext + bd.knowledgeGrounding;
                bd.wixPreamble = Math.max(0, instructions.length - accountedFor);
                const personaLabel = persona && (persona.label || persona.role) || null;
                const personaId = persona && (persona.companionId || persona.id) || null;
                fetch(this.apiUrl('/api/session-log'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        sessionId: this.sessionId,
                        kind: 'event',
                        name: 'prompt_breakdown',
                        meta: {
                            // Prefer the id (matches framework file names)
                            // so the server-side analyzer can measure the
                            // persona from disk. Label kept alongside for UI.
                            persona: personaId || personaLabel,
                            personaLabel,
                            personaId,
                            blocks: bd,
                            total: instructions.length
                        }
                    })
                }).catch(() => { /* fire and forget */ });
            }
        } catch (_) { /* non-fatal — instrumentation only */ }

        return instructions;
    }

    configureSession() {
        // GPT-Live is first configured by configureLiveSession() on
        // session.started. A later reconfigure from any caller (persona,
        // voice speed, rename, late preparation, page/activity refresh)
        // must not send this Realtime-shaped update — Live answers
        // "Unknown parameter: 'session.type'" (#31). It refreshes the
        // backend's instructions instead.
        if (this.voiceApiMode === 'live') return this._refreshSessionInstructions('configureSession');
        const instructions = this._buildComposedInstructions();

        // Configure the OpenAI Realtime GA session
        // GA uses nested audio.input / audio.output structure (not flat fields)
        // No `model` field here: the Realtime client-events reference states
        // session.update "may update any field except for voice and model"
        // — model is fixed at connection time (server.js REALTIME_MODEL, sent
        // in the SDP-exchange proxy). A hardcoded model here was misleading
        // (it doesn't override the real one) and would have silently pinned
        // every session back to 'gpt-realtime' in logs/telemetry even when
        // ERICA_REALTIME_MODEL pointed at something else.
        const config = {
            type: 'session.update',
            session: {
                type: 'realtime',
                instructions: instructions,
                output_modalities: ['audio'],
                audio: {
                    input: {
                        transcription: {
                            model: 'whisper-1'
                        },
                        turn_detection: {
                            type: 'server_vad',
                            // Threshold 0.5 is the OpenAI default and makes
                            // barge-in feel natural. 0.95 (the old value)
                            // meant the user had to nearly shout to be heard
                            // over Erica's own TTS. Silence window trimmed
                            // to 700 ms so short user acknowledgements
                            // ("uh-huh") don't get merged into one long turn.
                            threshold: 0.5,
                            prefix_padding_ms: 300,
                            silence_duration_ms: 700
                        }
                    },
                    output: {
                        voice: this.selectedVoice
                    }
                },
                tools: this._toolDefinitions(),
                tool_choice: 'auto'
            }
        };

        // Cache last session config for iframe debug panel
        this.lastSessionConfig = {
            instructions,
            selectedVoice: this.selectedVoice,
            customInstructions: this.customInstructions,
            currentVoiceProfile: this.currentVoiceProfile,
            openingLinePrompt: this.openingLinePrompt,
            sessionConfig: config,
            iframeMessageLog: this.iframeMessageLog
        };

        // Tuning diagnostics: show what is being applied and whether it was sent successfully.
        if (this.tuningEnabled) {
            const eff = this.getEffectiveVoiceProfile() || this.currentVoiceProfile;
            console.log('[Erica][TUNE] configureSession() building session.update', {
                hasBehaviorOverrides: !!this.behaviorOverrides,
                hasPreparationOverrides: !!this.preparationOverrides,
                selectedVoice: this.selectedVoice,
                effectiveCompanionId: eff ? (eff.companionId || eff.id || null) : null,
                effectiveCharacter: eff ? eff.character : null,
                agentGuidanceLen: eff && typeof eff.agentGuidance === 'string' ? eff.agentGuidance.length : 0,
                guardrailsCount: eff && Array.isArray(eff.behavioralGuardrails) ? eff.behavioralGuardrails.length : 0,
                conversationStyleCount: eff && Array.isArray(eff.conversationStyle) ? eff.conversationStyle.length : 0,
                customInstructionsLen: this.customInstructions ? this.customInstructions.length : 0,
                openingLinePromptLen: this.openingLinePrompt ? this.openingLinePrompt.length : 0
            });
        }

        const sentOk = this.sendMessage(config);
        if (this.tuningEnabled) {
            console.log('[Erica][TUNE] session.update send result', {
                sentOk,
                hasDataChannel: !!this.dataChannel,
                readyState: this.dataChannel?.readyState
            });
        }
        this.lastSessionConfig.sentOk = sentOk;
        this.lastSessionConfig.sentAt = Date.now();

        // Send instruction overflow as system message BEFORE history
        // (only when instructions exceeded the token limit — see truncation above)
        if (this._instructionOverflow && sentOk) {
            this.sendMessage({
                type: this.voiceApiMode === 'live' ? 'response.item.create' : 'conversation.item.create',
                item: {
                    type: 'message',
                    role: 'system',
                    content: [{ type: 'input_text', text: '[Additional context]\n' + this._instructionOverflow }]
                }
            });
            console.log('[Erica] Sent instruction overflow as system message:', this._instructionOverflow.length, 'chars');
            this._instructionOverflow = null;
        }

        // Replay the recent conversation into this new session, before the
        // opening line or any queued turn (same channel, so same order).
        if (sentOk) this._injectHistoryIntoSession('realtime session configured');
        if (sentOk) this._flushHostEvents();

        // Note: opening line is triggered explicitly after connect/reconnect.
    }

    // GPT-Live comparison spike — see PO plan (2026-09) for the architecture
    // mapping. Split, per that plan: session.instructions (top layer, capped
    // at 16,384 tokens, NOT replaceable post-creation — only .append works)
    // carries just tone/delegation-trigger rules and was already set at
    // session creation in establishConnection() before we knew the full
    // preparation data. session.delegation.responses.instructions (backend
    // layer, no comparably tight cap — it's a normal Responses-model prompt)
    // gets the SAME big composed blob Realtime sends as session.instructions.
    // Reuses _buildComposedInstructions()/_toolDefinitions() — no duplicated
    // persona-assembly or tool-schema logic between the two voice APIs.
    // Live's backend is a normal Responses-model call with a large
    // context window, not the Realtime session's 16,384-token cap — the
    // overflow-splitting _buildComposedInstructions() does for Realtime
    // doesn't apply here, so fold any overflow back in instead of
    // dropping it or sending it as a separate message.
    _liveFullInstructions() {
        const instructions = this._buildComposedInstructions();
        const fullInstructions = this._instructionOverflow
            ? instructions + '\n\n' + this._instructionOverflow
            : instructions;
        this._instructionOverflow = null;
        return fullInstructions;
    }

    // The whole delegation.responses object, one definition for the first
    // configure and every later refresh (#31) so the two can't drift.
    _liveDelegationUpdate(fullInstructions) {
        return {
            type: 'session.update',
            session: {
                delegation: {
                    type: 'responses',
                    responses: {
                        instructions: fullInstructions,
                        tools: this._toolDefinitions(),
                        tool_choice: 'auto',
                        parallel_tool_calls: true,
                        // Erica's reasoning, for the Studio's session log only (#24).
                        reasoning: { summary: 'auto' }
                    }
                }
            }
        };
    }

    // Re-push the model instructions after the composed prompt changed
    // mid-session (page context, activity timeline — #31). Realtime: the
    // full configureSession(), as before. GPT-Live: configureSession() is
    // Realtime-shaped ("Unknown parameter: 'session.type'" ~92 s into every
    // Live call) — send only the backend's delegation instructions, and
    // only on a real change; the one-time history / clipboard / host-event
    // injection of configureLiveSession() is not repeated.
    _refreshSessionInstructions(reason, { changed = true } = {}) {
        if (!this.isConnected) return false;
        if (this.voiceApiMode !== 'live') {
            this.configureSession();
            return true;
        }
        if (!changed) return false;
        // Before the channel opens there is nothing to refresh:
        // configureLiveSession() sends the full config on session.started.
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') return false;
        const fullInstructions = this._liveFullInstructions();
        const sentOk = this.sendMessage(this._liveDelegationUpdate(fullInstructions));
        if (this.lastSessionConfig) {
            this.lastSessionConfig.instructions = fullInstructions;
            this.lastSessionConfig.customInstructions = this.customInstructions;
            this.lastSessionConfig.refreshedAt = Date.now();
            this.lastSessionConfig.refreshReason = reason;
        }
        (sentOk ? console.log : console.warn)(`[Erica][Live] backend instructions ${sentOk ? 'refreshed' : 'NOT refreshed'} (${reason}), length:`, fullInstructions.length);
        return sentOk;
    }

    configureLiveSession() {
        const fullInstructions = this._liveFullInstructions();
        const config = this._liveDelegationUpdate(fullInstructions);

        this.lastSessionConfig = {
            instructions: fullInstructions,
            selectedVoice: this.selectedVoice,
            customInstructions: this.customInstructions,
            currentVoiceProfile: this.currentVoiceProfile,
            openingLinePrompt: this.openingLinePrompt,
            sessionConfig: config
        };

        const sentOk = this.sendMessage(config);
        this.lastSessionConfig.sentOk = sentOk;
        this.lastSessionConfig.sentAt = Date.now();
        // From here user turns may go to this session (_sessionReadyForTurns).
        this._liveConfiguredFor = sentOk ? this.pc : null;
        console.log('[Erica][Live] session.update (delegation.responses) sent:', sentOk, 'instructions length:', fullInstructions.length);
        if (sentOk) this._injectHistoryIntoSession('live session configured');
        if (sentOk) this._flushHostEvents();
        // A reply asked for while this session was not configured yet (REG-16).
        if (sentOk && this._liveReplyAfterConfig === this.pc) {
            this._liveReplyAfterConfig = null;
            this._requestResponse('asked before the session was configured');
        }
    }

    /**
     * Send any queued text messages that were typed before the connection was ready.
     */
    _sendPendingTextMessage() {
        // Not before the session is configured (REG-16): session.started
        // configures it and calls this again.
        if (!this._pendingTextMessages || !this._pendingTextMessages.length || !this._sessionReadyForTurns()) return;
        const messages = this._pendingTextMessages.splice(0);
        console.log('[Erica] Sending', messages.length, 'queued message(s)');
        // Send each with a small stagger so they arrive in order
        messages.forEach((entry, i) => {
            setTimeout(() => {
                const pending = typeof entry === 'string' ? { text: entry, attachments: [] } : entry;
                // The session died before this went out: back in the queue for
                // the next one. A flush never opens a session itself (a content
                // close re-queued and re-sent it into one dying session after
                // another); the turn watch decides whether one opens.
                if (!this._sessionReadyForTurns()) {
                    this._pendingTextMessages.push(pending);
                    return;
                }
                // Its bubble showed at the tap (pending.id): the send reuses it.
                this.sendTextMessage(pending.text, pending.attachments, { queued: pending.id ? pending : null, coursesContext: pending.coursesContext });
            }, 500 + (i * 300));
        });
    }

    sendMessage(message) {
        if (this.dataChannel && this.dataChannel.readyState === 'open') {
            const messageStr = JSON.stringify(message);
            if (message.type === 'session.update') {
                // console.log('[Erica] Sending session.update via dataChannel, voice:', message.session?.voice);
            }
            try {
                this.dataChannel.send(messageStr);
            } catch (error) {
                // e.g. "message larger than max-message-size" — was uncaught,
                // so callers carried on as if it had been sent.
                console.error('[Erica] dataChannel.send failed:', message.type, messageStr.length, 'chars —', error?.message || error);
                return false;
            }
            return true;
        } else {
            console.warn('[Erica] Cannot send message - dataChannel not ready:', {
                hasDataChannel: !!this.dataChannel,
                readyState: this.dataChannel?.readyState
            });
            return false;
        }
    }

    sendOpeningLinePrompt() {
        // Send the opening line prompt as a user instruction so the model responds with the greeting
        if (this.openingLineSent) return;
        if (!this.openingLinePrompt) return;
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
            // Try again shortly
            console.log('[Erica] Opening line prompt: dataChannel not ready, retrying...');
            setTimeout(() => this.sendOpeningLinePrompt(), 300);
            return;
        }
        // If there are already messages (e.g., restored history), do not send the opening line.
        if (this.messages && this.messages.length > 0) {
            return;
        }
        console.log('[Erica] Sending opening line prompt as user message:', this.openingLinePrompt);
        this._sendUserItem({
            type: this.voiceApiMode === 'live' ? 'response.item.create' : 'conversation.item.create',
            item: {
                type: 'message',
                role: 'user',
                content: [
                    {
                        type: 'input_text',
                        text: this.openingLinePrompt
                    }
                ]
            }
        });

        // Trigger the model to respond (Realtime requires an explicit response.create after adding a user message).
        setTimeout(() => {
            this._requestResponse('opening line');
        }, 100);

        this.openingLineSent = true;

        // Automatically wave on first greeting for friendly interaction
        setTimeout(() => {
            if (typeof this.playWaveAnimation === 'function') {
                this.playWaveAnimation();
                console.log('[Erica] 👋 Automatic wave triggered on opening line');
            }
        }, 1500); // Wait 1.5s for video to load and greeting to start
    }

    async executeFunction(functionName, functionArgs, callId, responseId) {
        // Dedup: the same function call arrives from BOTH `response.output_item.added`
        // (streaming) and `response.done` (final). Without this guard we run the tool
        // twice, send two `function_call_output` items, and fire two `response.create`
        // — the second of which hits "Conversation already has an active response".
        if (!this._executedCallIds) this._executedCallIds = new Set();
        if (callId && this._executedCallIds.has(callId)) {
            console.log('[Erica] 🔁 Skipping duplicate function call (already executed):', functionName, callId);
            return;
        }
        if (callId) {
            this._executedCallIds.add(callId);
            // Cap the set at ~200 entries so a long-lived tab doesn't grow
            // unbounded. Deletion order = insertion order for Sets.
            if (this._executedCallIds.size > 200) {
                const first = this._executedCallIds.values().next().value;
                if (first !== undefined) this._executedCallIds.delete(first);
            }
        }

        // The reply slot says what the coach is doing while this runs; every
        // fetch below gives up (an error output, so the model carries on).
        const toolKey = callId || functionName;
        this._turns().toolStart(toolKey, functionName);
        const limits = this._turnLimits();
        try {
            console.log('[Erica] 🔍 Function call received:', functionName, functionArgs);
            let result = null;
            const safeArgs = functionArgs && typeof functionArgs === 'object' ? functionArgs : {};

            if (functionName === 'search_web') {
                const query = safeArgs.query || '';

                if (!query) {
                    console.warn('[Erica] ⚠️ Search called but no query provided');
                    result = JSON.stringify({ error: 'Search query is required' });
                } else {
                    console.log('[Erica] 🔍 Web search requested for:', query);

                    // Show the typing indicator while the fetch is inflight —
                    // web search commonly takes 3-8s; without this the user
                    // sees dead silence and thinks the coach is stuck.
                    if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                        window.uiLayout.setWaitingState(this, true);
                    }

                    // Call secure server-side proxy (API key never exposed to client)
                    try {
                        console.log('[Erica] 🔍 Making secure server-side search request...');

                        const searchUrl = this.apiUrl('/api/search');
                        console.log('[Erica] 🔍 Sending POST request to:', searchUrl, 'with query:', query);
                        const searchResponse = await this._fetchWithTimeout(searchUrl, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({
                                query: query
                            })
                        }, limits.toolMs, 'search_web');

                        if (!searchResponse.ok) {
                            const errorText = await searchResponse.text();
                            console.error('[Erica] ❌ Search API error:', {
                                status: searchResponse.status,
                                statusText: searchResponse.statusText,
                                error: errorText.substring(0, 500)
                            });
                            // DO NOT throw — the outer catch that follows the
                            // tool dispatch does not fire response.create, so
                            // the model would hang forever with a typing dot.
                            // Feed the error back as a normal tool result and
                            // let the coach acknowledge the failure.
                            result = JSON.stringify({
                                error: 'Web search failed',
                                status: searchResponse.status,
                                detail: errorText.substring(0, 200)
                            });
                        } else {
                            const searchData = await searchResponse.json();
                            console.log('[Erica] ✅ Search response received');

                            // Extract the answer from the response
                            if (searchData.answer) {
                                result = searchData.answer;
                                console.log('[Erica] ✅ Search completed, answer length:', result.length);
                            } else {
                                console.warn('[Erica] ⚠️ No answer in search response');
                                result = `A web search was performed for "${query}" but no results were returned.`;
                            }
                        }

                    } catch (error) {
                        console.error('[Erica] ❌ Error performing web search:', error);
                        result = JSON.stringify({
                            error: 'Web search exception: ' + (error?.message || String(error))
                        });
                    } finally {
                        if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                            window.uiLayout.setWaitingState(this, false);
                        }
                    }
                }
            } else if (functionName === 'get_helpful_resources') {
                const query = typeof safeArgs.query === 'string' ? safeArgs.query : '';
                const type = typeof safeArgs.type === 'string' ? safeArgs.type : '';
                const limit = Number.isFinite(safeArgs.limit) ? safeArgs.limit : undefined;

                // Waiting indicator while the resources fetch runs.
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, true);
                }

                try {
                    const resourcesUrl = this.apiUrl('/api/helpful-resources');
                    const resourcesResponse = await this._fetchWithTimeout(resourcesUrl, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            query,
                            type,
                            limit
                        })
                    }, limits.toolMs, 'get_helpful_resources');

                    if (!resourcesResponse.ok) {
                        const errorText = await resourcesResponse.text();
                        console.error('[Erica] ❌ Helpful resources API error:', {
                            status: resourcesResponse.status,
                            statusText: resourcesResponse.statusText,
                            error: errorText.substring(0, 500)
                        });
                        // Return the error as a tool result so the model can
                        // acknowledge it — throwing here previously left the
                        // response silent forever (no response.create fired).
                        result = JSON.stringify({
                            error: 'Helpful resources API failed',
                            status: resourcesResponse.status,
                            detail: errorText.substring(0, 200)
                        });
                    } else {
                        const resourcesData = await resourcesResponse.json();
                        const items = Array.isArray(resourcesData?.items) ? resourcesData.items : [];
                        const itemPreview = items.slice(0, 3).map((item) => ({
                            name: item?.Name || item?.name || null,
                            type: item?.type || null,
                            link: item?.link || null
                        }));

                        console.log('[Erica] ✅ Helpful resources response received:', {
                            total: resourcesData?.total,
                            filtered: resourcesData?.filtered,
                            returned: items.length,
                            preview: itemPreview
                        });

                        if (items.length === 0) {
                            result = JSON.stringify({
                                error: 'No helpful resources matched the query.',
                                query,
                                type,
                                total: resourcesData?.total ?? 0
                            });
                        } else {
                            result = JSON.stringify(resourcesData);
                        }
                    }
                } catch (error) {
                    console.error('[Erica] ❌ Error fetching helpful resources:', error);
                    result = JSON.stringify({
                        error: 'Helpful resources exception: ' + (error?.message || String(error))
                    });
                } finally {
                    if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                        window.uiLayout.setWaitingState(this, false);
                    }
                }
            } else if (functionName === 'change_coach_name') {
                const newName = typeof safeArgs.new_name === 'string' ? safeArgs.new_name.trim() : '';
                const rules = window.coachUiRules;
                // The person's own name is never the coach's (Diksha, 21 Dec 2026:
                // "My name is robin" renamed Erica to "Robin", in the header and
                // in the Selected Persona event). The model is told why, so it
                // keeps its name and calls the person by theirs.
                const ownName = !!newName && !!rules && typeof rules.selfIntroducedName === 'function'
                    && rules.selfIntroducedName(this._lastUserText(), newName);

                if (!newName) {
                    console.warn('[Erica] ⚠️ change_coach_name called but no name provided');
                    result = JSON.stringify({ error: 'New name is required' });
                } else if (ownName) {
                    console.warn('[Erica] 🏷️ Rename refused: "' + newName + '" is the name the person gave for themselves');
                    this._logSessionEvent('coach_rename_refused', { name: newName, why: 'own_name' });
                    result = JSON.stringify({
                        success: false,
                        refused: true,
                        message: 'Not renamed: ' + newName + ' is the name the person told you for themselves, not a new name for you. Keep your own name, and call them ' + newName + '.'
                    });
                } else {
                    console.log('[Erica] 🏷️ Coach name change requested:', newName);

                    try {
                        // Call existing method to update coach name
                        this.setCoachDisplayName(newName, 'tool');
                        result = JSON.stringify({
                            success: true,
                            message: `Coach name changed to ${newName}. Confirm it in one short, warm line and use this name from now on.`
                        });
                        console.log('[Erica] ✅ Coach name changed successfully to:', newName);
                    } catch (error) {
                        console.error('[Erica] ❌ Error changing coach name:', error);
                        result = JSON.stringify({
                            error: `Failed to change coach name: ${error.message}`
                        });
                    }
                }
            } else if (functionName === 'play_wave_animation') {
                console.log('[Erica] 👋 Wave animation requested');

                try {
                    // Trigger wave animation in call mode panel
                    if (typeof this.playWaveAnimation === 'function') {
                        this.playWaveAnimation();
                        result = JSON.stringify({
                            success: true,
                            message: 'Wave animation played'
                        });
                        console.log('[Erica] ✅ Wave animation triggered successfully');
                    } else {
                        console.warn('[Erica] ⚠️ playWaveAnimation method not available');
                        result = JSON.stringify({
                            success: false,
                            message: 'Wave animation not available'
                        });
                    }
                } catch (error) {
                    console.error('[Erica] ❌ Error playing wave animation:', error);
                    result = JSON.stringify({
                        error: `Failed to play wave animation: ${error.message}`
                    });
                }
            } else if (functionName === 'refresh_context') {
                const category = safeArgs.category || 'general';
                console.log(`[Erica] 🔄 Refresh context requested. Category: ${category}`);

                try {
                    if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                        window.uiLayout.setWaitingState(this, true);
                    }

                    const userId = this.getUserIdFromURL();
                    const email = this.getEmailFromURL();
                    const prepIdentifier = userId || email || null;

                    const reportCache = await this.requestReportContextFromParent({ force: true });

                    // Force fetch new data (bypass cache)
                    const newData = await this.fetchEricaPreparation(prepIdentifier, { force: true });

                    // Update session with new instructions (background persistence)
                    this.configureSession();

                    // Prepare return value (System Message content)
                    let output = "Context refreshed.";

                    if (typeof newData === 'string') {
                        output = newData;
                    } else if (newData && typeof newData === 'object') {
                        if (category === 'quiz') {
                            // Filter for quiz/assessment related keys
                            const quizKeys = Object.keys(newData).filter(k =>
                                k.toLowerCase().includes('quiz') || k.toLowerCase().includes('assessment') || k.toLowerCase().includes('score')
                            );
                            if (quizKeys.length > 0) {
                                const subsets = {};
                                quizKeys.forEach(k => subsets[k] = newData[k]);
                                output = JSON.stringify(subsets);
                            } else {
                                // If no specific quiz keys, return full data or a relevant instruction field
                                output = newData.ericaPreparation || JSON.stringify(newData);
                            }
                        } else if (category === 'report') {
                            // Filter for report related keys
                            const reportKeys = Object.keys(newData).filter(k =>
                                k.toLowerCase().includes('report') || k.toLowerCase().includes('analysis')
                            );
                            if (reportKeys.length > 0) {
                                const subsets = {};
                                reportKeys.forEach(k => subsets[k] = newData[k]);
                                output = JSON.stringify(subsets);
                            } else {
                                output = newData.ericaPreparation || JSON.stringify(newData);
                            }
                        } else {
                            // General: prefer the main instruction text if available to save tokens, else dump JSON
                            output = newData.ericaPreparation || newData.message || JSON.stringify(newData);
                        }
                    } else {
                        output = "Context refreshed. No new data found.";
                    }

                    if (reportCache && reportCache.text) {
                        const reportText = String(reportCache.text || '');
                        const reportHeader = `\n\nReport Context (host page):\n`;
                        output = `${output}${reportHeader}${reportText}`;
                    }

                    // Safety truncation
                    if (output.length > 8000) {
                        output = output.substring(0, 8000) + "... (truncated)";
                    }

                    result = output;
                    console.log('[Erica] ✅ Context refreshed. Returning data length:', result.length);

                } catch (error) {
                    console.error('[Erica] ❌ refresh_context failed:', error);
                    result = JSON.stringify({ error: `Failed to refresh context: ${error.message}` });
                } finally {
                    if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                        window.uiLayout.setWaitingState(this, false);
                    }
                }
            } else if (functionName === 'search_knowledge') {
                // AI-Coach-v3 grounding tool. Calls /api/knowledge-search which
                // runs file_search over the shared stores the scope names
                // (frameworks, courses) and, when the scope includes user_data,
                // the caller's user-<id> store. 'courses' searches the courses
                // store alone: no lookup of the person's store (a cold lookup
                // lists every store on the account). Anything else is 'all'.
                const query = typeof safeArgs.query === 'string' ? safeArgs.query.trim() : '';
                const scope = ['user_data', 'frameworks', 'courses', 'all'].includes(safeArgs.scope) ? safeArgs.scope : 'all';
                const userId = this.getUserIdFromURL();

                // Show the typing indicator + disable mic while retrieval runs (~2-5s).
                // Without this, the user sees a silent pause between filler and answer,
                // which reads as "stuck". Reuses the same setWaitingState pattern that
                // refresh_context already uses.
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, true);
                }

                if (!query) {
                    result = JSON.stringify({ error: 'Empty query' });
                } else {
                    // Include objectId for guest users so search_knowledge can find the
                    // guest vector store (keyed as "guest-<objectId>" server-side).
                    const objectId = (typeof window !== 'undefined' && window.__ttCleverTapId) ? String(window.__ttCleverTapId) : null;
                    console.log('[Erica] 🔎 search_knowledge:', { scope, hasUserId: !!userId, hasObjectId: !!objectId, queryPreview: query.slice(0, 120) });
                    try {
                        const searchUrl = this.apiUrl('/api/knowledge-search');
                        // 'user_data' is refused with a 403; 'all' answers without the person's store and says so in the body.
                        const kresp = await this._withRebind(() => this._fetchWithTimeout(searchUrl, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ query, scope, userId, objectId })
                        }, limits.toolMs, 'search_knowledge'), { inBody: true });

                        if (!kresp.ok) {
                            const errText = await kresp.text();
                            console.error('[Erica] ❌ knowledge-search HTTP error:', kresp.status, errText.slice(0, 400));
                            result = JSON.stringify({ error: `search_knowledge failed: ${kresp.status}` });
                        } else {
                            const kdata = await kresp.json();
                            const chunks = (kdata.chunks || []).map((c) => ({
                                source: c.filename,
                                score: c.score,
                                excerpt: c.text
                            }));

                            // Return raw chunks only — no pre-synthesized answer.
                            // Earlier iteration returned the synthesised answer field too,
                            // which the Realtime model tended to echo verbatim. When that
                            // synthesis was hedgy ("I couldn't find...") the whole
                            // grounding pipeline looked broken even when chunks were
                            // clearly retrieved. Forcing the Realtime model to compose
                            // from raw chunks keeps the coaching voice consistent and
                            // eliminates the "hedgy echo" failure mode.
                            const instructionForModel = chunks.length > 0
                                ? 'Use the excerpts below to answer the user. Weave the content into your coaching voice — do not read them verbatim, do not name the search tool. If the excerpts contradict, prefer the one with the higher score. Do NOT tell the user you could not find information: the excerpts below ARE what you found. If an excerpt contains a knowledge-check or quiz question or its answer, never give, hint at or confirm that answer: use the lesson idea behind it and let the learner answer it themselves.'
                                : 'No matching content was found in the knowledge base for this query. Acknowledge briefly and either broaden the search with a different query in the same scope, try the other scope, or ask the user for a clarifying detail.';

                            result = JSON.stringify({
                                instruction: instructionForModel,
                                chunks: chunks,
                                storesQueried: (kdata.vectorStoreIds || []).length,
                                scopeApplied: scope,
                                chunkCount: chunks.length
                            });
                            console.log('[Erica] ✅ search_knowledge chunks:', chunks.length);
                        }
                    } catch (error) {
                        console.error('[Erica] ❌ search_knowledge failed:', error);
                        result = JSON.stringify({ error: `search_knowledge exception: ${error.message}` });
                    }
                }

                // Always hide the typing indicator + re-enable mic when the tool call
                // resolves (success or failure). If we skipped early due to empty query,
                // still clear the state.
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, false);
                }
            } else if (functionName === 'deep_think') {
                // AI-Coach-v3 reasoning layer. Delegates to the reasoning model via
                // /api/deep-think for step-by-step reasoning; returns
                // { reasoning, answer, model } which the Realtime model uses
                // to compose (but does not read verbatim) its response.
                const query = typeof safeArgs.query === 'string' ? safeArgs.query.trim() : '';
                const context = typeof safeArgs.context === 'string' ? safeArgs.context : '';

                // Show typing indicator while the reasoning model reasons (often 3-8s — heavier
                // than search_knowledge because it's a full reasoning call).
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, true);
                }

                if (!query) {
                    result = JSON.stringify({ error: 'Empty query' });
                } else {
                    console.log('[Erica] 🧠 deep_think:', {
                        queryPreview: query.slice(0, 120),
                        contextChars: context.length
                    });
                    try {
                        const dtUrl = this.apiUrl('/api/deep-think');
                        const dtResp = await this._fetchWithTimeout(dtUrl, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ query, context })
                        }, limits.deepThinkMs, 'deep_think');

                        if (!dtResp.ok) {
                            const errText = await dtResp.text();
                            console.error('[Erica] ❌ deep-think HTTP error:', dtResp.status, errText.slice(0, 400));
                            result = JSON.stringify({ error: `deep_think failed: ${dtResp.status}` });
                        } else {
                            const dtData = await dtResp.json();
                            console.log('[Erica] ✅ deep_think returned:', {
                                model: dtData.model,
                                reasoningChars: (dtData.reasoning || '').length,
                                summaryChars: (dtData.reasoningSummary || '').length,
                                answerChars: (dtData.answer || '').length
                            });
                            // Log the reasoning summary to the session store so
                            // admin can inspect it later — fire and forget.
                            const summary = dtData.reasoningSummary || dtData.reasoning || null;
                            if (summary && this.sessionId) {
                                fetch(this.apiUrl('/api/session-log'), {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        sessionId: this.sessionId,
                                        kind: 'event',
                                        name: 'reasoning_summary',
                                        meta: {
                                            source: 'deep_think',
                                            summary,
                                            model: dtData.model || null,
                                            queryPreview: query.slice(0, 120),
                                            chars: summary.length
                                        }
                                    })
                                }).catch(() => { /* non-blocking */ });
                            }
                            result = JSON.stringify({
                                instruction: 'Use the reasoning and answer below to compose your reply. Do NOT read the reasoning aloud — it is internal deliberation. Deliver the answer in your own coaching voice. If it touches a course knowledge-check or quiz question, never give, hint at or confirm that answer: go back to the lesson idea and let the learner answer it themselves.',
                                reasoning: dtData.reasoning || null,
                                suggestedAnswer: dtData.answer || null,
                                modelUsed: dtData.model || null
                            });
                        }
                    } catch (error) {
                        console.error('[Erica] ❌ deep_think failed:', error);
                        result = JSON.stringify({ error: `deep_think exception: ${error.message}` });
                    }
                }

                // Hide the typing indicator regardless of outcome.
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, false);
                }
            } else if (functionName === 'get_page_context') {
                // Ask the parent-page bridge for a snapshot of the current
                // page (title, url, headings, visible text). Bridge extracts
                // <main>/<article>/body innerText and posts back via
                // PAGE_CONTEXT_RESPONSE (see setupBridgeMessaging).
                try {
                    const snapshot = await this._requestPageContextFromBridge();
                    if (!snapshot) {
                        result = JSON.stringify({ error: 'No page context available (no parent page or bridge did not respond).' });
                    } else {
                        // The whole page (the bridge sends up to 40,000
                        // characters, GUEST-01). If even that was cut, say so:
                        // never compare areas from a part of the page.
                        const pageText = snapshot.text || '';
                        const totalChars = Math.max(Number(snapshot.totalChars) || 0, pageText.length);
                        const complete = !snapshot.truncated && totalChars <= pageText.length;
                        result = JSON.stringify({
                            instruction: 'This is what the user is looking at right now. Name its specifics in your answer (their own results: which areas stand out most and least, what the page says about them) so it is obvious you looked; say result or pattern, never score, and summarise rather than read it aloud. Read the whole text before comparing areas: the weakest or strongest area is the one the page itself describes that way. The page is a summary: for depth (what a trait means, why it matters, what to practise) call search_knowledge against the semantic store and connect the two ("your report shows X, and the reason that matters is [answer grounded in the store]").'
                                + (complete ? '' : ` Only the first ${pageText.length} of ${totalChars} characters of this page are here: if the answer may be in the part you cannot see, say so plainly instead of guessing, and never compare areas you cannot see.`),
                            url: snapshot.url,
                            title: snapshot.title,
                            headings: snapshot.headings || [],
                            complete,
                            totalChars,
                            text: pageText
                        });
                    }
                } catch (error) {
                    result = JSON.stringify({ error: `get_page_context failed: ${error.message}` });
                }
            } else if (functionName === 'render_chart') {
                // Inline visual: draws an SVG bar/line chart in the chat
                // as a new "widget" message. No external chart library —
                // hand-rolled SVG so the payload stays tiny and there's
                // nothing to CDN-load.
                try {
                    const spec = {
                        type: (safeArgs.type === 'line' ? 'line' : safeArgs.type === 'radar' ? 'radar' : 'bar'),
                        title: String(safeArgs.title || '').slice(0, 80),
                        labels: Array.isArray(safeArgs.labels) ? safeArgs.labels.map(String) : [],
                        values: Array.isArray(safeArgs.values) ? safeArgs.values.map((v) => Number(v)) : [],
                        valueLabel: safeArgs.value_label ? String(safeArgs.value_label).slice(0, 24) : ''
                    };
                    // Radar needs at least 3 axes; auto-fallback to bar for 2.
                    if (spec.type === 'radar' && spec.values.length < 3) {
                        console.warn('[Erica] radar with <3 values, downgrading to bar');
                        spec.type = 'bar';
                    }
                    if (spec.labels.length === 0 || spec.values.length === 0 || spec.labels.length !== spec.values.length) {
                        result = JSON.stringify({ error: 'labels and values must be non-empty and same length' });
                    } else if (typeof this._renderInlineWidget === 'function') {
                        this._renderInlineWidget({ kind: 'chart', spec });
                        result = JSON.stringify({ success: true, rendered: 'chart', points: spec.values.length });
                    } else {
                        result = JSON.stringify({ error: '_renderInlineWidget not available' });
                    }
                } catch (error) {
                    result = JSON.stringify({ error: `render_chart failed: ${error.message}` });
                }
            } else if (functionName === 'render_table') {
                try {
                    const spec = {
                        title: String(safeArgs.title || '').slice(0, 80),
                        headers: Array.isArray(safeArgs.headers) ? safeArgs.headers.map(String) : [],
                        rows: Array.isArray(safeArgs.rows)
                            ? safeArgs.rows.map((r) => (Array.isArray(r) ? r.map(String) : []))
                            : []
                    };
                    if (spec.headers.length === 0 || spec.rows.length === 0) {
                        result = JSON.stringify({ error: 'headers and rows must be non-empty' });
                    } else if (typeof this._renderInlineWidget === 'function') {
                        this._renderInlineWidget({ kind: 'table', spec });
                        result = JSON.stringify({ success: true, rendered: 'table', cols: spec.headers.length, rows: spec.rows.length });
                    } else {
                        result = JSON.stringify({ error: '_renderInlineWidget not available' });
                    }
                } catch (error) {
                    result = JSON.stringify({ error: `render_table failed: ${error.message}` });
                }
            } else {
                console.warn('[Erica] ⚠️ Unknown function:', functionName);
                result = JSON.stringify({ error: `Unknown function: ${functionName}` });
            }

            // Send the function result back to the model
            console.log('[Erica] 📦 Function output payload:', {
                functionName,
                outputLength: typeof result === 'string' ? result.length : null,
                outputPreview: typeof result === 'string' ? result.substring(0, 300) : result
            });
            this._sendFunctionResult(callId, result);

        } catch (error) {
            console.error('[Erica] Function execution error:', error);
            this._sendFunctionResult(callId, JSON.stringify({ error: error.message || 'Function execution failed' }));
        } finally {
            this._turns().toolEnd(toolKey);
        }
    }

    // Reply-transport for a finished tool call — the one place the wire
    // protocol actually differs between voice APIs (the tool logic above is
    // identical either way). Realtime: conversation.item.create +
    // response.create. GPT-Live: response.item.create + response.create —
    // same two-step shape, OpenAI just renamed the first event's type. See
    // "Complete a client-actionable function call" in the delegation-and-
    // tools guide for the Live side.
    _sendFunctionResult(callId, result) {
        const isLive = this.voiceApiMode === 'live';
        this.sendMessage({
            type: isLive ? 'response.item.create' : 'conversation.item.create',
            item: {
                type: 'function_call_output',
                call_id: callId,
                output: result
            }
        });
        if (isLive) {
            this._afterLiveFunctionOutput(callId);
            return;
        }
        // Wait a bit to ensure the function output is processed before
        // asking the model to continue.
        setTimeout(() => {
            if (this.isConnected) {
                this.sendMessage({ type: 'response.create' });
            }
        }, 200);
    }

    // GPT-Live rejects response.create while a delegated function call is
    // still waiting for its output (function_call_outputs_required), and
    // the turn that sent it is lost. get_page_context alone takes ~2.5s when
    // the host page doesn't answer, so a message sent in that window hit
    // this. While a call is pending — and until the reply that continues
    // after its output has finished — user turns and response requests are
    // held, then sent as their own turn. Sending them together with the
    // continuation made the model answer both questions as one ("The title
    // is 12").
    _livePending() {
        return this.voiceApiMode === 'live' && this._livePendingCalls instanceof Map && this._livePendingCalls.size > 0;
    }

    _liveBusy() {
        return this._livePending() || (this.voiceApiMode === 'live' && !!this._liveAwaitingContinuation);
    }

    _describeLivePending() {
        if (!this._livePending()) return `the reply after ${this._liveContinuationFor || 'a tool call'}`;
        return [...this._livePendingCalls.entries()]
            .map(([id, call]) => `${call.name} (${id}, ${Date.now() - call.since}ms)`).join(', ');
    }

    _trackLiveFunctionCall(callId, name, delegationId) {
        if (!(this._livePendingCalls instanceof Map)) this._livePendingCalls = new Map();
        if (callId && !this._livePendingCalls.has(callId)) this._livePendingCalls.set(callId, { name, since: Date.now(), delegationId });
    }

    // User-turn item: sent now, or held while a call is pending.
    _sendUserItem(message) {
        this._liveAskedAt = Date.now();
        if (!this._liveBusy()) return this.sendMessage(message);
        if (!this._liveHeldItems) this._liveHeldItems = [];
        this._liveHeldItems.push(message);
        console.log(`[Erica][Live] ⏸ holding user turn — waiting on ${this._describeLivePending()}`);
        this._armLivePendingWatchdog();
        return true;
    }

    // "Reply now": sent now, held while a call is pending, and coalesced
    // with a continuation that's already scheduled.
    _requestResponse(reason) {
        if (this.voiceApiMode !== 'live') return this.sendMessage({ type: 'response.create' });
        if (this._liveBusy()) {
            this._liveResponseWanted = true;
            console.log(`[Erica][Live] ⏸ holding response.create (${reason}) — waiting on ${this._describeLivePending()}`);
            this._armLivePendingWatchdog();
            return true;
        }
        if (this._liveContinueTimer) return true;
        if (this._liveAwaitingConfig()) {
            // Bound to this connection: session.started clears the turn gate
            // (_resetLiveTurnGate), and a stale one never matches a new pc.
            this._liveReplyAfterConfig = this.pc;
            console.log(`[Erica][Live] ⏸ holding response.create (${reason}) until this session is configured (REG-16)`);
            return true;
        }
        return this.sendMessage({ type: 'response.create' });
    }

    // REG-16, the reply side (production 23 Dec 2026: 26 of 690 first answers
    // thin; staging: a new connection answered 17 s after the previous one,
    // reading 1,276 input tokens, so before its session.update). The guard on
    // user messages (_sessionReadyForTurns) did not cover the three paths that
    // send response.create by themselves. This connection's channel is open
    // but its session is not configured yet: a reply asked for now waits for
    // the configuration (configureLiveSession flushes it).
    _liveAwaitingConfig() {
        return this.voiceApiMode === 'live' && this._channelOpen() && !!this.pc && this._liveConfiguredFor !== this.pc;
    }

    _afterLiveFunctionOutput(callId) {
        const call = this._livePendingCalls instanceof Map ? this._livePendingCalls.get(callId) : null;
        const known = !!call && this._livePendingCalls.delete(callId);
        if (!known) {
            // From a previous session (reconnected meanwhile): nothing here is
            // waiting on it, so don't ask the new session to continue.
            console.warn('[Erica][Live] output for a call this session never issued:', callId);
            return;
        }
        if (this._livePending()) {
            console.log(`[Erica][Live] ⏳ output sent for ${callId}; still waiting on ${this._describeLivePending()}`);
            return;
        }
        // Last output is in: let the backend finish this reply first. Held
        // turns go out when that reply completes (_onLiveResponseEnded).
        const held = (this._liveHeldItems || []).length;
        this._liveAwaitingContinuation = true;
        this._liveContinuationId = null;
        this._liveContinuationDelegation = call.delegationId || null;
        this._liveContinuationFor = call.name || callId;
        if (held || this._liveResponseWanted) {
            console.log(`[Erica][Live] ⏳ output sent for ${callId}; ${held} held turn(s) go out after this reply`);
        }
        // Wait a bit to ensure the function output is processed before
        // asking the model to continue. The continuation belongs to this
        // connection: if another one opened meanwhile, the call it continues
        // is not there, and asking that session to reply now is REG-16.
        clearTimeout(this._liveContinueTimer);
        const continuesOn = this.pc;
        this._liveContinueTimer = setTimeout(() => {
            this._liveContinueTimer = null;
            if (this.pc !== continuesOn) {
                console.warn('[Erica][Live] continuation dropped: the connection it belonged to is gone (REG-16)');
                return;
            }
            if (this.isConnected) this.sendMessage({ type: 'response.create' });
        }, 200);
    }

    // Nested Responses lifecycle, used to tell when the continuation after a
    // tool output has finished. A reply that calls another tool leaves calls
    // pending, so the next output starts a new continuation.
    _onLiveResponseEvent(inner, delegationId) {
        if (!this._liveAwaitingContinuation) return;
        // The continuation belongs to the same delegation as the tool call; a
        // new delegation the voice layer opens meanwhile is not it.
        if (this._liveContinuationDelegation && delegationId && delegationId !== this._liveContinuationDelegation) return;
        const id = inner.response && inner.response.id;
        if (inner.type === 'response.created') {
            if (!this._liveContinuationId && id) this._liveContinuationId = id;
            return;
        }
        if (!['response.completed', 'response.failed', 'response.incomplete', 'response.cancelled'].includes(inner.type)) return;
        if (!id || id !== this._liveContinuationId) return;
        this._liveAwaitingContinuation = false;
        this._liveContinuationId = null;
        if (!this._livePending()) this._flushLiveHeldTurns(`${inner.type.replace('response.', '')} reply after ${this._liveContinuationFor}`);
    }

    // What a Live transcript may show: the accumulated text without
    // non-speech tags, or '' when nothing but tags has arrived (render
    // nothing). A finished transcript that was all tags is logged, so a
    // bubble that never appeared is explainable.
    _nonSpeechFiltered(accumulated, who, final = false) {
        const strip = window.coachUiRules?.stripNonSpeechTags;
        if (typeof strip !== 'function') return accumulated;
        const { text, dropped } = strip(accumulated);
        if (final && dropped) {
            console.log(`[Erica][Live] ${who} transcript was only non-speech tags (${JSON.stringify(accumulated).slice(0, 60)}) — not rendered`);
        }
        return text;
    }

    // Call mode: the spoken transcript is the reply — unless the voice layer
    // never says it. A turn typed mid-call is answered by the backend while
    // GPT-Live stays silent (or says a filler, or keeps speaking its
    // greeting), and the answer used to vanish. Observed: when the delegation
    // ran a tool, the voice layer answers from the tool result in its own
    // words; when it didn't, the voice layer never says the backend's answer.
    // So, 3 s after the answer finished, it counts as spoken if the speech
    // since the delegation began covers it, or if the delegation ran a tool
    // and a new utterance began after the call. Otherwise the backend text
    // renders, and the log says so.
    _scheduleLiveTextFallback(text, delegationId, responseId, since) {
        setTimeout(() => {
            const spoken = (this._liveSpoken || []).filter((s) => s.at >= since).map((s) => s.text).join('');
            const covers = window.coachUiRules?.spokenCovers;
            if (typeof covers === 'function' ? covers(text, spoken) : spoken.trim().length > 0) return;
            const toolAt = delegationId && this._liveDelegationToolAt?.get(delegationId);
            if (toolAt && (this._liveUtteranceStarts || []).some((at) => at > toolAt)) return;
            console.warn(`[Erica][Live] backend text rendered — voice layer stayed silent for ${delegationId || responseId || 'an unidentified turn'}`);
            if (typeof this.hideLoader === 'function') this.hideLoader();
            this.updateBotMessage(`live-deleg-${Date.now()}`, text, true, Date.now(), { replyStartedAt: since });
        }, 3000);
    }

    _flushLiveHeldTurns(reason) {
        if (this._liveAwaitingConfig()) {
            // Never into an unconfigured session (REG-16). Turns held behind a
            // call belong to the previous session: session.started drops them
            // (_resetLiveTurnGate) and the turn watch sends unanswered ones again.
            console.log(`[Erica][Live] ⏸ held turns not flushed: this session is not configured yet (${reason})`);
            return;
        }
        clearTimeout(this._livePendingWatchdog);
        this._livePendingWatchdog = null;
        const held = this._liveHeldItems || [];
        this._liveHeldItems = [];
        const wanted = this._liveResponseWanted || held.length > 0;
        this._liveResponseWanted = false;
        if (!wanted) return;
        console.log(`[Erica][Live] ▶ flushing ${held.length} held turn(s) and one response.create (${reason})`);
        held.forEach((message) => this.sendMessage(message));
        if (held.length) this._liveAskedAt = Date.now();
        // They reach the model only now: the reply that just finished did not
        // answer them, and their 60 s start here (lib/turnWatch.js).
        this._turns().delivered(held);
        if (held.length) this._liveSplitUtteranceTurn();
        if (this.isConnected) this.sendMessage({ type: 'response.create' });
    }

    // A call: a typed message reached the model while the voice layer is
    // mid-utterance. Her transcript is one bubble per utterance until 1.5 s
    // after her last word, and a reply answers only the messages the model
    // had when it began (lib/turnWatch.js output), so an utterance that ran
    // on into the answer left the message 'unanswered': failed at the 60 s
    // cap in a call she answered, and Try again asked her twice. From her
    // next word the utterance is a new reply for the turn watch; the bubble
    // stays one. Calls only: after a hang-up her last utterance stays open
    // for 1.5 s, and its trailing words are not an answer to a message typed
    // in chat (counted as one, a session that expired next recovered
    // nothing, and the message was lost without a note).
    _liveSplitUtteranceTurn() {
        if (this._liveBotItemId && this._inCall()) this._liveBotTurnSplit = true;
    }

    // A tool that never returns would hold every later turn; say so loudly.
    _armLivePendingWatchdog() {
        if (this._livePendingWatchdog) return;
        this._livePendingWatchdog = setTimeout(() => {
            this._livePendingWatchdog = null;
            if (!this._liveBusy()) return;
            console.error(`[Erica][Live] 🟥 still waiting after 30s on ${this._describeLivePending()} — `
                + `${(this._liveHeldItems || []).length} user turn(s) held`);
        }, 30000);
    }

    _resetLiveTurnGate() {
        const held = (this._liveHeldItems || []).length;
        if (held) console.warn(`[Erica][Live] new session — dropping ${held} held user turn(s) from the previous one`);
        this._livePendingCalls = new Map();
        this._liveHeldItems = [];
        this._liveResponseWanted = false;
        this._liveAwaitingContinuation = false;
        this._liveContinuationId = null;
        this._liveContinuationDelegation = null;
        clearTimeout(this._liveContinueTimer);
        this._liveContinueTimer = null;
        clearTimeout(this._livePendingWatchdog);
        this._livePendingWatchdog = null;
    }

    // GPT-Live comparison spike — parallel to handleMessage() but for Live's
    // event vocabulary, which is different enough (session.* instead of
    // response.*/conversation.*, tool calls wrapped in response.event
    // envelopes) that interleaving it into the existing 700-line Realtime
    // switch would be riskier than keeping it separate. Deliberately not
    // as complete as handleMessage() — this exists so Willian can compare
    // context retention and voice naturalness by ear, not as a production
    // path. Transcript captions use a simple debounce instead of Realtime's
    // item-id/timestamp bookkeeping: GPT-Live can have both speakers'
    // deltas in flight at once (true full duplex), so there's no single
    // "turn boundary" event to key off — a caption is finalized after
    // ~1.5s with no new deltas for that speaker, whichever ends first.
    // Live counterpart of the two Realtime ungate points in handleMessage()
    // (conversation.item.input_audio_transcription.delta and response.created).
    // startRecording() closes audioOutputGate, and those Realtime-only events
    // were the only things that ever reopened it — Live never sends them, so
    // in call mode remoteAudio stayed muted+paused while RTP audio arrived
    // fine (field sample: bytes rising, track unmuted, element muted+paused).
    // Same conditions as Realtime: only in call mode, only under the limit.
    _ungateLiveAudio(reason) {
        if (!this.audioOutputGate || !this.isRecording) return;
        if (!this.checkVoiceLimit()) {
            console.log('[Erica][Live] Keeping audio gated — voice limit reached');
            return;
        }
        console.log('[Erica][Live] 🔊 UNGATE audio:', reason);
        this.audioOutputGate = false;
        this.setCallAudioEnabled(true);
    }

    // ---- The speech gate (#40 step 2) ----------------------------------------
    // In a GPT-Live call the mic reaches OpenAI only while someone speaks or
    // Erica is busy; lib/speechGate.js holds the rules and the measurements
    // behind them. Silero VAD runs on this device (AudioWorklet +
    // onnxruntime-web, files from /vad/): audio never leaves it until speech
    // is detected. Live hears the mic through a 300 ms delay line, so the
    // words that opened the gate still reach it. A closed gate sends a 1 s
    // silent blip every 150 s (Live drops a session ~267 s after its last
    // audio). Anything failing here leaves the call streaming as before —
    // loudly (speech_gate_unavailable).
    _gateCoach() {
        if (!this._coachActivity && typeof window !== 'undefined' && window.speechGate) this._coachActivity = window.speechGate.createCoachActivity();
        return this._coachActivity || null;
    }

    _loadVadAssets(base) {
        if (this._vadLoad) return this._vadLoad;
        const add = (src) => new Promise((resolve, reject) => {
            const el = document.createElement('script');
            el.src = src; el.async = true;
            el.onload = resolve;
            el.onerror = () => reject(new Error('could not load ' + src));
            document.head.appendChild(el);
        });
        const t0 = Date.now();
        this._vadLoad = (async () => {
            if (!window.ort) await add(base + 'ort.min.js');
            window.ort.env.wasm.wasmPaths = base;
            window.ort.env.wasm.numThreads = 1; // no cross-origin isolation in the embed
            if (!window.vad) await add(base + 'bundle.min.js');
            return { loadMs: Date.now() - t0 };
        })();
        this._vadLoad.catch(() => { this._vadLoad = null; });
        return this._vadLoad;
    }

    async _speechGateStart() {
        const cfg = this._speechGateCfg;
        if (this.voiceApiMode !== 'live' || !cfg || !cfg.enabled || !this.isRecording || !this.localStream || this._gate) return;
        const lib = window.speechGate;
        if (!lib || typeof window.AudioWorkletNode !== 'function') {
            this._speechGateUnavailable('setup', !lib ? 'lib/speechGate.js not loaded' : 'no AudioWorklet in this browser');
            return;
        }
        const stream = this.localStream;
        // Tuning from the server's config, within sane bounds (defaults in lib/speechGate.js).
        const tune = {};
        const within = (k, lo, hi) => { const n = Number(cfg[k]); if (Number.isFinite(n) && n >= lo && n <= hi) tune[k] = n; };
        within('preRollMs', 100, 900); within('openThreshold', 0.2, 0.9); within('openAfterMs', 32, 400); within('hangoverMs', 300, 4000);
        within('blipEveryMs', 5000, 250000); within('blipMs', 200, 3000);
        const g = { state: 'starting', gate: lib.createSpeechGate(tune), startedAt: Date.now(), lastFrameAt: null, frames: 0, sent: undefined };
        this._gate = g;
        try {
            const base = /^https?:\/\//i.test(cfg.assets) ? cfg.assets : new URL(this.apiUrl(cfg.assets), window.location.href).href;
            const { loadMs } = await this._loadVadAssets(base);
            if (this._gate !== g || this.localStream !== stream) return; // hung up meanwhile
            const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
            g.ctx = ctx;
            if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
            const src = ctx.createMediaStreamSource(stream);
            const delay = ctx.createDelay(1);
            delay.delayTime.value = g.gate.config.preRollMs / 1000;
            const out = ctx.createMediaStreamDestination();
            src.connect(delay);
            delay.connect(out);
            g.track = out.stream.getAudioTracks()[0];
            // The keep-alive: silence from a running source. A destination with
            // nothing connected produces no frames — no RTP, and Live expired
            // the session (staging, 2026-10-02).
            const blipOut = ctx.createMediaStreamDestination();
            const zero = ctx.createGain();
            zero.gain.value = 0;
            g.osc = ctx.createOscillator();
            g.osc.connect(zero);
            zero.connect(blipOut);
            g.osc.start();
            g.blipTrack = blipOut.stream.getAudioTracks()[0];
            // Erica's level, measured here: the UI's meter stops when her speaker is muted.
            g.remote = { analyser: ctx.createAnalyser(), stream: null, src: null, buf: new Float32Array(512) };
            g.remote.analyser.fftSize = 512;
            g.vad = await window.vad.MicVAD.new({
                model: 'v5', baseAssetPath: base, onnxWASMBasePath: base, audioContext: ctx,
                getStream: async () => stream, pauseStream: async () => {}, resumeStream: async (st) => st,
                positiveSpeechThreshold: g.gate.config.openThreshold, negativeSpeechThreshold: g.gate.config.closeThreshold,
                startOnLoad: true,
                onFrameProcessed: (probs) => this._speechGateFrame(g, probs ? probs.isSpeech : 0),
                onSpeechStart: () => {}, onSpeechRealStart: () => {}, onSpeechEnd: () => {}, onVADMisfire: () => {},
            });
            if (this._gate !== g) { try { g.vad.destroy(); } catch (_) {} return; }
            g.state = 'on';
            g.readyAt = Date.now();
            // Decide at once: closed, unless Erica is busy (her greeting).
            const coach = this._gateCoach();
            const first = g.gate.frame({ prob: 0, at: g.readyAt, frameMs: 0, coachBusy: coach ? coach.busy(g.readyAt) : false });
            if (first) this._speechGateOnEvent(g, first);
            else this._speechGateApply(g, false);
            this._speechGateBlip(g, 'a new Live session expires within ~30 s if no audio reaches it');
            g.tick = setInterval(() => this._speechGateTick(g), 250);
            // A closed tab still reports what this call streamed (keepalive POST).
            if (!this._gatePagehideHooked) {
                this._gatePagehideHooked = true;
                try { window.addEventListener('pagehide', () => this._speechGateStop('pagehide')); } catch (_) { /* non-browser */ }
            }
            console.log(`[Erica][gate] 🎙️ speech gate on — Silero v5 on this device, ${g.gate.config.preRollMs} ms pre-roll; files ${loadMs} ms, ready ${g.readyAt - g.startedAt} ms after the call started`);
            this._postGateEvent('speech_gate_on', { loadMs, readyMs: g.readyAt - g.startedAt, model: 'silero_vad_v5', preRollMs: g.gate.config.preRollMs, openThreshold: g.gate.config.openThreshold, openAfterMs: g.gate.config.openAfterMs, hangoverMs: g.gate.config.hangoverMs, blipEveryMs: g.gate.config.blipEveryMs, blipMs: g.gate.config.blipMs, sampleRate: ctx.sampleRate });
        } catch (e) {
            if (this._gate === g) this._speechGateUnavailable('start', e && e.message ? e.message : String(e));
        }
    }

    _speechGateFrame(g, prob) {
        if (this._gate !== g || g.state !== 'on') return;
        const now = Date.now();
        g.lastFrameAt = now;
        g.frames++;
        const coach = this._gateCoach();
        if (coach && g.remote) {
            const remoteStream = this.remoteAudio && this.remoteAudio.srcObject;
            if (remoteStream && remoteStream !== g.remote.stream) {
                try { if (g.remote.src) g.remote.src.disconnect(); } catch (_) {}
                try { g.remote.src = g.ctx.createMediaStreamSource(remoteStream); g.remote.src.connect(g.remote.analyser); g.remote.stream = remoteStream; } catch (_) { g.remote.stream = remoteStream; }
            }
            if (g.remote.src) {
                g.remote.analyser.getFloatTimeDomainData(g.remote.buf);
                let sum = 0;
                for (let i = 0; i < g.remote.buf.length; i++) sum += g.remote.buf[i] * g.remote.buf[i];
                if (Math.min(1, Math.sqrt(sum / g.remote.buf.length) * 5) > 0.04) coach.audible(now);
            }
        }
        const ev = g.gate.frame({ prob, at: now, frameMs: 32, coachBusy: coach ? coach.busy(now) : false });
        if (ev) this._speechGateOnEvent(g, ev);
    }

    _speechGateOnEvent(g, ev) {
        this._speechGateApply(g, ev.action === 'open');
        if (ev.action === 'open') {
            console.log(`[Erica][gate] 🎙️ open — ${ev.reason === 'speech' ? 'speech (p=' + ev.prob + ')' : 'Erica busy'} after ${(ev.closedMs / 1000).toFixed(1)} s gated`);
            this._postGateEvent('gate_open', { reason: ev.reason, prob: ev.prob, closedMs: ev.closedMs });
        } else {
            console.log(`[Erica][gate] 🔇 closed after ${(ev.openMs / 1000).toFixed(1)} s streaming (max p=${ev.maxProb})`);
            this._postGateEvent('gate_close', { openMs: ev.openMs, maxProb: ev.maxProb });
        }
    }

    _speechGateApply(g, open) {
        const sender = this.audioSender;
        if (!sender || !g.track) return;
        const want = open ? g.track : null;
        if (g.sent === want) return;
        g.sent = want;
        sender.replaceTrack(want).catch((e) => console.warn('[Erica][gate] ⚠️ sender track not switched:', e && e.message));
    }

    _speechGateTick(g) {
        if (this._gate !== g || g.state !== 'on') return;
        const now = Date.now();
        // VAD frames stopped (suspended audio, a crashed worklet): stream.
        if (now - (g.lastFrameAt || g.readyAt) > 2000) {
            this._speechGateUnavailable('frames', `no VAD frame for ${Math.round((now - (g.lastFrameAt || g.readyAt)) / 1000)} s (audio context ${g.ctx ? g.ctx.state : '?'})`);
            return;
        }
        if (g.gate.blipDue(now)) this._speechGateBlip(g, 'Live drops a session ~267 s after its last audio');
    }

    // 1 s of silence from a closed gate: keeps the Live session alive. No-op
    // while open (audio flows) or mid-blip.
    _speechGateBlip(g, why) {
        if (this._gate !== g || !this.audioSender || g.sent !== null || !g.blipTrack) return;
        g.gate.noteBlip(Date.now());
        g.sent = g.blipTrack;
        this.audioSender.replaceTrack(g.blipTrack).catch(() => {});
        console.log(`[Erica][gate] keep-alive blip — ${why}`);
        setTimeout(() => {
            if (this._gate === g && g.sent === g.blipTrack && this.audioSender) { g.sent = null; this.audioSender.replaceTrack(null).catch(() => {}); }
        }, g.gate.config.blipMs);
    }

    // A reconnect mid-call made a new sender (with the plain mic): gate it
    // again. Its new Live session gets audio once it has started (below).
    _speechGateReattach() {
        const g = this._gate;
        if (!g || g.state !== 'on') return;
        g.sent = undefined;
        this._speechGateApply(g, g.gate.state === 'open');
    }

    _speechGateUnavailable(stage, error) {
        console.warn(`[Erica][gate] ⚠️ speech gate unavailable (${stage}: ${error}) — this call streams everything, billed as before the gate`);
        this._postGateEvent('speech_gate_unavailable', { stage, error: String(error).slice(0, 200) });
        const g = this._gate;
        this._speechGateStop('unavailable', { quiet: true });
        // Back to the plain mic, as before the gate.
        const track = this.localStream && this.localStream.getAudioTracks()[0];
        if (g && track && this.audioSender && this.isRecording) this.audioSender.replaceTrack(track).catch(() => {});
    }

    _speechGateStop(reason, { quiet = false } = {}) {
        const g = this._gate;
        if (!g) return;
        this._gate = null;
        if (g.tick) clearInterval(g.tick);
        if (g.state === 'on' && !quiet) {
            const t = g.gate.totals(Date.now());
            console.log(`[Erica][gate] summary — streamed ${(t.openMs / 1000).toFixed(1)} s, gated ${(t.closedMs / 1000).toFixed(1)} s, ${t.opens} opens (${t.opensBySpeech} speech, ${t.opensByCoach} Erica), ${t.blips} blips`);
            this._postGateEvent('speech_gate_summary', { reason, streamingMs: t.openMs, gatedMs: t.closedMs, opens: t.opens, opensBySpeech: t.opensBySpeech, opensByCoach: t.opensByCoach, blips: t.blips, frames: g.frames });
        }
        g.state = 'off';
        try { if (g.vad) g.vad.pause(); } catch (_) {}
        try { if (g.ctx) g.ctx.close(); } catch (_) {}
        try { if (g.track) g.track.stop(); } catch (_) {}
        try { if (g.blipTrack) g.blipTrack.stop(); } catch (_) {}
        try { if (g.osc) g.osc.stop(); } catch (_) {}
    }

    _postGateEvent(name, meta) {
        if (!this.sessionId) return;
        fetch(this.apiUrl('/api/session-log'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            keepalive: true,
            body: JSON.stringify({ sessionId: this.sessionId, kind: 'event', name, meta }),
        }).then((r) => { if (!r.ok) console.warn('[Erica][gate]', name, 'NOT logged — HTTP', r.status); })
            .catch((e) => console.warn('[Erica][gate]', name, 'NOT logged:', e && e.message));
    }

    // ---- GPT-Live cost guardrails (#40) -------------------------------------
    // GPT-Live bills the connection by the second while audio flows, whether
    // anyone speaks or not (2026-09-29: ~1,760 billed minutes from test tabs
    // left running). A Live connection ends at the server's limits
    // (/api/voice-mode: 30 min, or 10 min with no turn). This client cuts
    // first; lib/liveGuard.js hangs it up a minute later if it did not,
    // answers a late usage snapshot with { cut: true } and refuses the
    // automatic reconnect after a cut. Resuming is one tap, and the
    // conversation rides along with the new session (session.input).
    _liveGuardStart(kind = 'user') {
        this._liveGuardStop();
        const now = Date.now();
        // A reconnect the client made on its own keeps the quiet time it had:
        // an idle tab reopening a dropped session must still reach the limit.
        if (kind !== 'auto' || !this._liveLastTurnAt) this._liveLastTurnAt = now;
        this._liveGuard = { startedAt: now, kind, timer: setInterval(() => this._liveGuardCheck(), 15000) };
    }

    _liveGuardStop() {
        if (this._liveGuard && this._liveGuard.timer) clearInterval(this._liveGuard.timer);
        this._liveGuard = null;
    }

    _liveGuardNoteTurn() {
        this._liveLastTurnAt = Date.now();
    }

    _liveGuardCheck(now = Date.now()) {
        const g = this._liveGuard;
        if (!g || this.voiceApiMode !== 'live' || !this.isConnected) return null;
        const lim = this._liveLimits || { maxMin: 30, idleMin: 10 };
        let reason = null;
        if (now - g.startedAt >= lim.maxMin * 60000) reason = 'max';
        else if (now - (this._liveLastTurnAt || g.startedAt) >= lim.idleMin * 60000) reason = 'idle';
        if (reason) this._cutLive(reason, 'client');
        return reason;
    }

    async _cutLive(reason, by = 'client') {
        if (this._liveCut) return;
        const g = this._liveGuard;
        const lim = this._liveLimits || { maxMin: 30, idleMin: 10 };
        const minutes = g ? Math.round((Date.now() - g.startedAt) / 600) / 100 : null;
        const inCall = !!this.isRecording;
        this._liveCut = { reason, by, inCall, at: Date.now() };
        // A cut wins over recovery: an open turn fails now, no new session.
        this._turns().fail('cut');
        // The server applies its own limits (a request may have shortened them).
        const why = by === 'server'
            ? `the server's ${reason === 'idle' ? 'idle' : 'maximum-length'} limit`
            : (reason === 'idle' ? `no turn for ${lim.idleMin} min` : `the ${lim.maxMin}-minute limit`);
        console.warn(`[Erica][Live] ✂️ Live connection ended — ${why} (${by === 'server' ? 'the server ended it' : 'this client'}${minutes !== null ? ', ' + minutes + ' min' : ''}). ${inCall ? 'Call ended — tap to resume.' : 'The next message reconnects.'}`);
        if (this.sessionId) {
            fetch(this.apiUrl('/api/session-log'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                keepalive: true,
                body: JSON.stringify({ sessionId: this.sessionId, kind: 'event', name: 'live_session_cut', meta: { reason, by, minutes, inCall, liveSessionId: this._liveSessionId || null } }),
            }).then((r) => { if (!r.ok) console.warn('[Erica][Live] cut NOT logged — HTTP', r.status); })
                .catch((e) => console.warn('[Erica][Live] cut NOT logged:', e?.message || e));
        }
        try { await this.disconnect(); } catch (e) { console.warn('[Erica][Live] disconnect after the cut failed:', e?.message || e); }
        this._enterStandby();
        const ui = window.uiLayout;
        if (inCall && ui && typeof ui.showCallEnded === 'function') ui.showCallEnded(this, reason);
    }

    _clearLiveCut() {
        this._liveCut = null;
        const ui = window.uiLayout;
        if (ui && typeof ui.hideCallEnded === 'function') ui.hideCallEnded(this);
    }

    // "Call ended — tap to resume": the same as pressing the call button.
    _resumeAfterCut() {
        console.log('[Erica][Live] resuming after the cut — the conversation rides along with the new session');
        this._clearLiveCut();
        this.toggleMicTrack();
    }

    // ---- Usage metering: what this session costs at OpenAI ----------------
    // Every usage figure the APIs report is POSTed to /api/session-log as
    // kind 'usage' with the API's own field names and priced server-side
    // (lib/usageCost.js). Nothing is summed here — the shapes differ and the
    // server knows which is which from `source`:
    //   Realtime  response.done                → per-response token usage
    //   Realtime  input_audio_transcription.completed → whisper-1 minutes
    //   GPT-Live  session.usage.updated/closed  → CUMULATIVE voice seconds
    //   GPT-Live  response.event→response.completed → backend tokens, per response
    _usageMeterState() {
        if (!this._usageMeter) {
            this._usageMeter = {
                connectionId: null, connectedAt: null,
                lastLiveSeconds: null, lastLiveSentAt: 0, liveSecondsPending: null,
                realtimeModel: null, liveModel: null, backendModel: null,
                warnedNoSession: false,
            };
            // A tab closed mid-call would otherwise lose up to a minute of
            // Live seconds (usage.updated cadence); keepalive survives pagehide.
            try { window.addEventListener('pagehide', () => this._flushUsageOnDisconnect('pagehide')); } catch (_) { /* non-browser */ }
        }
        return this._usageMeter;
    }

    _usageBeginConnection() {
        const m = this._usageMeterState();
        if (!m.connectionId) {
            m.connectionId = 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
            m.connectedAt = Date.now();
            m.lastLiveSeconds = null; m.lastLiveSentAt = 0; m.liveSecondsPending = null;
            // Server-configured model names, as a fallback for snapshots
            // that arrive before/without a session.* event naming them.
            if (!this._usageModelInfoPromise) {
                this._usageModelInfoPromise = fetch(this.apiUrl('/api/voice-mode'))
                    .then((r) => (r.ok ? r.json() : {}))
                    .then((info) => { this._usageModelInfo = info || {}; return this._usageModelInfo; })
                    .catch(() => ({}));
            }
        }
        return m;
    }

    _captureRealtimeSessionModel(message) {
        const m = this._usageBeginConnection();
        const model = message && message.session && message.session.model;
        if (model) m.realtimeModel = model;
    }

    _captureLiveSessionModels(session) {
        const m = this._usageBeginConnection();
        if (session && session.model) m.liveModel = session.model;
        const backend = session && session.delegation && session.delegation.responses && session.delegation.responses.model;
        if (backend) m.backendModel = backend;
    }

    _postUsage(snapshot) {
        const m = this._usageBeginConnection();
        if (!this.sessionId) {
            // Loud, once: this connection's cost will be under-counted.
            if (!m.warnedNoSession) {
                m.warnedNoSession = true;
                console.warn('[Erica][usage] snapshot dropped — no sessionId; cost for this connection is incomplete:', snapshot.source);
            }
            return;
        }
        const info = this._usageModelInfo || {};
        const voiceMode = this.voiceApiMode || info.mode || 'realtime';
        const body = {
            sessionId: this.sessionId,
            kind: 'usage',
            voiceMode,
            connectionId: m.connectionId,
            sessionMinutes: m.connectedAt ? Math.round(((Date.now() - m.connectedAt) / 60000) * 100) / 100 : null,
            t: new Date().toISOString(),
            ...snapshot,
        };
        if (!body.model) {
            if (snapshot.source === 'response.done') body.model = m.realtimeModel || info.model || null;
            else if (snapshot.source === 'response.completed') body.model = m.backendModel || info.backendModel || null;
            else if (snapshot.source === 'input_audio_transcription.completed') body.model = 'whisper-1';
            else if (voiceMode === 'live') body.model = m.liveModel || info.liveModel || 'gpt-live-1';
            else body.model = m.realtimeModel || info.model || null;
        }
        if (!body.backendModel && voiceMode === 'live') body.backendModel = m.backendModel || info.backendModel || null;
        if (voiceMode === 'live' && this._liveSessionId) body.liveSessionId = this._liveSessionId;
        const connectionAtPost = m.connectionId;
        fetch(this.apiUrl('/api/session-log'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            keepalive: true,
        }).then(async (res) => {
            if (!res.ok) { console.warn('[Erica][usage] snapshot rejected by server:', res.status, snapshot.source); return; }
            if (voiceMode !== 'live') return;
            // #40 tripwire: this connection is past a limit — end it, unless
            // it is already over (a reply about an older connection).
            const verdict = await res.json().catch(() => null);
            if (verdict && verdict.cut && connectionAtPost && this._usageMeter && this._usageMeter.connectionId === connectionAtPost) {
                this._cutLive(verdict.reason || 'max', 'server');
            }
        }).catch((e) => {
            console.warn('[Erica][usage] snapshot POST failed:', e && e.message ? e.message : e, snapshot.source);
        });
    }

    // Realtime: one snapshot per response — each response.done carries its own usage.
    _recordRealtimeResponseUsage(message) {
        const response = message && message.response;
        if (!response) return;
        if (response.id && Array.isArray(response.output)) {
            if (!this._turnResponseByItem) this._turnResponseByItem = new Map();
            for (const item of response.output) if (item && item.id) this._turnResponseByItem.set(item.id, response.id);
            if (this._turnResponseByItem.size > 400) this._turnResponseByItem.delete(this._turnResponseByItem.keys().next().value);
        }
        if (!response.usage) {
            console.warn('[Erica][usage] response.done without usage — this response is not metered:', response.id);
            return;
        }
        this._postUsage({ source: 'response.done', responseId: response.id || null, status: response.status || null, usage: response.usage });
    }

    // Realtime: input transcription is a separate meter (whisper-1, per minute of audio).
    _recordRealtimeTranscriptionUsage(message) {
        if (!message || !message.usage) return;
        this._postUsage({ source: 'input_audio_transcription.completed', itemId: message.item_id || null, model: 'whisper-1', usage: message.usage });
    }

    // GPT-Live: cumulative voice seconds. One POST per ≥10 s unless forced
    // (session.closed / disconnect always go out); unchanged values are skipped.
    _recordLiveSeconds(message, source, { force = false } = {}) {
        const usage = message && message.usage;
        if (!usage || typeof usage.seconds !== 'number') return;
        const m = this._usageBeginConnection();
        m.liveSecondsPending = usage.seconds;
        const now = Date.now();
        if (!force && m.lastLiveSeconds === usage.seconds) return;
        if (!force && now - m.lastLiveSentAt < 10000) return;
        m.lastLiveSeconds = usage.seconds;
        m.lastLiveSentAt = now;
        m.liveSecondsPending = null;
        this._postUsage({
            source,
            usage: { seconds: usage.seconds },
            reason: message.reason || undefined,
            context_window: message.context_window || undefined,
        });
    }

    // One event per delegation that reasoned: its summary (reasoning_summary)
    // or the fact the summarizer returned none (reasoning_unsummarized), the
    // tools it called and the answer it wrote (lib/liveReasoning.js). The
    // Studio's session page shows it as "Erica's reasoning".
    _liveReasoningLog() {
        if (!this._liveReasoning) {
            const lib = window.liveReasoning;
            this._liveReasoning = lib
                ? lib.createLiveReasoningLog({ post: (meta) => this._postReasoningSummary(meta) })
                : { observe: () => ({ reasoning: false, posted: null }), flushAll: () => [] };
            if (!lib) console.warn('[Erica][Live] lib/liveReasoning.js not loaded — reasoning not logged');
        }
        return this._liveReasoning;
    }

    _postReasoningSummary(meta) {
        console.log('[Erica][Live] reasoning logged:', meta.summarized ? meta.chars + ' chars' : 'no summary returned (' + meta.reasoningTokens + ' reasoning tokens)',
            '· tools', JSON.stringify(meta.toolCalls), '·', meta.status, '·', meta.delegationId);
        fetch(this.apiUrl('/api/session-log'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // keepalive: the disconnect flush runs on pagehide too.
            keepalive: true,
            // Unsummarized turns get their own name: metrics count reasoning_summary
            // events as captured reasoning.
            body: JSON.stringify({ sessionId: this.sessionId, kind: 'event', name: meta.summarized ? 'reasoning_summary' : 'reasoning_unsummarized', meta })
        }).catch((e) => console.warn('[Erica][Live] reasoning log POST failed:', e && e.message));
    }

    // GPT-Live: the delegated backend's tokens, one snapshot per Responses response.
    _recordLiveBackendUsage(inner, delegationId) {
        const response = inner && inner.response;
        if (!response) return;
        if (!response.usage) {
            console.warn('[Erica][usage] response.completed without usage — backend tokens not metered:', response.id);
            return;
        }
        const m = this._usageBeginConnection();
        if (response.model) m.backendModel = response.model;
        this._postUsage({
            source: 'response.completed',
            responseId: response.id || null,
            delegationId: delegationId || null,
            model: response.model || null,
            usage: response.usage,
        });
    }

    // Disconnect / pagehide: push any Live seconds not yet sent, mark the
    // connection's end (its wall-clock minutes), and close the clock so a
    // reconnect starts a fresh connection.
    _flushUsageOnDisconnect(reason = 'disconnect') {
        if (this._liveReasoning) this._liveReasoning.flushAll(reason);
        const m = this._usageMeter;
        if (!m || !m.connectionId) return;
        const pending = this.voiceApiMode === 'live' && m.liveSecondsPending !== null ? m.liveSecondsPending : null;
        if (pending !== null) {
            this._recordLiveSeconds({ usage: { seconds: pending }, reason }, 'disconnect', { force: true });
        } else if (reason === 'disconnect') {
            this._postUsage({ source: 'disconnect', usage: null, reason });
        }
        m.connectionId = null;
        m.connectedAt = null;
    }

    // ------------------------------------------------------------------
    // The coach's clipboard (#23): Erica's private notes about the person,
    // read once per model session and updated by a server-side distill
    // after each stretch of conversation. The user never sees it.
    //
    //   read:  _injectClipboardIntoSession() — called from _flushHostEvents,
    //          i.e. after the history replay, once per peer connection; one
    //          system item, no response.create, never in this.messages.
    //   write: _scheduleClipboardDistill(reason) — hang-up, 3 min idle after
    //          the last finished message, and pagehide (keepalive). Only the
    //          messages after the last distilled one (+2 for context) are
    //          sent; the server keeps distilled facts, not the transcript.
    // ------------------------------------------------------------------

    _clipboardIdentity() {
        let userId = null;
        try { userId = this.getUserIdFromURL() || null; } catch (_) { /* guest */ }
        const objectId = (typeof window !== 'undefined' && window.__ttCleverTapId) ? String(window.__ttCleverTapId) : null;
        let caller = 'app';
        try { caller = new URLSearchParams(window.location.search).get('caller') || 'app'; } catch (_) { /* default */ }
        return { userId, objectId, caller };
    }

    _clipboardState() {
        if (this._clipboard) return this._clipboard;
        this._clipboard = { cursor: null, visitAt: new Date().toISOString(), idleTimer: null, inFlight: false };
        try {
            window.addEventListener('pagehide', () => this._scheduleClipboardDistill('pagehide'));
        } catch (_) { /* no window in tests */ }
        return this._clipboard;
    }

    _injectClipboardIntoSession() {
        if (!this.pc || this._historyInjectedFor !== this.pc) return;
        if (this._clipboardInjectedFor === this.pc) return;
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
        const identity = this._clipboardIdentity();
        if (!identity.userId && !identity.objectId) return; // no identity → no notes (retried on the next flush)
        const pc = this.pc;
        this._clipboardInjectedFor = pc;
        this.memberFetch(this.apiUrl('/api/clipboard/block'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: this.sessionId || null, ...identity })
        })
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
            .then((data) => {
                if (this.pc !== pc) return; // replaced by a reconnect; the new session fetches its own
                const text = data && typeof data.text === 'string' ? data.text : '';
                if (!text) {
                    console.log('[Erica] 📋 Clipboard: no notes about this person yet');
                    return;
                }
                const item = { type: 'message', role: 'system', content: [{ type: 'input_text', text }] };
                let ok;
                if (this.voiceApiMode === 'live') {
                    // GPT-Live has two layers. The voice layer — the one that
                    // greets and answers small talk — only takes instructions
                    // mid-session through session.instructions.append
                    // (delegation_id null, ≤ 500 tokens per event), so the
                    // block goes there, split at its rules if long. A
                    // response.item.create reaches the delegated backend alone
                    // (measured: with only that, Erica never brought the notes up).
                    const chunks = window.coachUiRules?.splitForLiveAppend
                        ? window.coachUiRules.splitForLiveAppend(text)
                        : [text];
                    const voiceOk = chunks.every((content) => this.sendMessage({ type: 'session.instructions.append', delegation_id: null, content }));
                    const backendOk = this.sendMessage({ type: 'response.item.create', item });
                    ok = voiceOk && backendOk;
                    (ok ? console.log : console.warn)(`[Erica] 📋 Clipboard ${ok ? 'injected into' : 'NOT fully sent to'} the live session (${data.lines} lines; voice layer ${voiceOk ? 'ok' : 'FAILED'} in ${chunks.length} append(s), backend ${backendOk ? 'ok' : 'FAILED'})`);
                } else {
                    ok = this.sendMessage({ type: 'conversation.item.create', item });
                    (ok ? console.log : console.warn)(`[Erica] 📋 Clipboard ${ok ? 'injected into' : 'NOT sent to'} the ${this.voiceApiMode} session (${data.lines} lines)`);
                }
                if (!ok) this._clipboardInjectedFor = null;
            })
            .catch((err) => {
                // 403: this identity is not bound to this address (#74). Final
                // for this connection, not retried on every page event; a late
                // guest binding (_bindLateCleverTapId) asks again.
                if (/HTTP 403/.test(String(err?.message))) {
                    this._clipboardRefused = true;
                    console.warn('[Erica] 📋 Clipboard refused (403: identity not bound to this address) — no notes this session');
                    return;
                }
                console.warn('[Erica] 📋 Clipboard fetch FAILED — Erica starts this session without her notes:', err?.message || err);
                if (this.pc === pc) this._clipboardInjectedFor = null;
            });
    }

    // Every finished message (the history-save debounce calls this): push
    // the idle distill 3 minutes out.
    _clipboardNoteActivity() {
        const st = this._clipboardState();
        clearTimeout(st.idleTimer);
        st.idleTimer = setTimeout(() => this._scheduleClipboardDistill('idle'), 3 * 60 * 1000);
    }

    _clipboardPendingTurns() {
        const st = this._clipboardState();
        const all = (typeof this.getConversationHistory === 'function' ? this.getConversationHistory() : [])
            .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.isFinal && typeof m.content === 'string' && m.content.trim());
        let start = 0;
        if (st.cursor) {
            const idx = all.findIndex((m) => m.id === st.cursor);
            start = idx >= 0 ? idx + 1 : 0;
        }
        const fresh = all.slice(start);
        if (!fresh.some((m) => m.role === 'user')) return null;
        const turns = all.slice(Math.max(0, start - 2)).slice(-40)
            .map((m) => ({ role: m.role, text: m.content.slice(0, 2000) }));
        return { turns, lastId: fresh[fresh.length - 1].id };
    }

    _scheduleClipboardDistill(reason) {
        const st = this._clipboardState();
        clearTimeout(st.idleTimer);
        const identity = this._clipboardIdentity();
        if (!identity.userId && !identity.objectId) return;
        const pending = this._clipboardPendingTurns();
        if (!pending) return;
        if (st.inFlight && reason !== 'pagehide') return;
        const body = JSON.stringify({
            sessionId: this.sessionId || null, ...identity, reason,
            turns: pending.turns, cursor: String(pending.lastId), visitAt: st.visitAt
        });
        const url = this.apiUrl('/api/clipboard/distill');
        if (reason === 'pagehide') {
            // The page is going away: fire and forget (keepalive caps the body at 64 KB).
            try { fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body.slice(0, 60000), keepalive: true }); } catch (_) { /* best effort */ }
            return;
        }
        st.inFlight = true;
        this.memberFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
            .then((r) => r.json().catch(() => ({})).then((data) => ({ status: r.status, data })))
            .then(({ status, data }) => {
                if (data && data.ok && (!data.skipped || data.skipped === 'duplicate' || data.skipped === 'no_user_turns')) {
                    st.cursor = pending.lastId;
                    if (data.diff) console.log(`[Erica] 📋 Clipboard updated (${reason}):`, data.diff);
                } else if (data && (data.skipped === 'throttled' || data.skipped === 'in_flight')) {
                    st.idleTimer = setTimeout(() => this._scheduleClipboardDistill('retry'), 45 * 1000);
                } else {
                    console.warn(`[Erica] 📋 Clipboard NOT updated (${reason}) — HTTP ${status}:`, data && (data.error || data.skipped) || 'unknown');
                }
            })
            .catch((err) => console.warn(`[Erica] 📋 Clipboard distill request failed (${reason}):`, err?.message || err))
            .finally(() => { st.inFlight = false; });
    }

    // ------------------------------------------------------------------
    // Session transcript for the Studio (#30): one session-log event per
    // FINAL message — user_turn { text, inputType, attachment names } and
    // bot_turn { text, voiceMode, responseId / delegationId }. Hooked where
    // upsertMessage already saves history on a final message, so typed and
    // spoken, Live and Realtime all land; never partial deltas, never a
    // restored message. User text is redacted server-side unless
    // STORE_MESSAGE_TEXT says otherwise.
    // ------------------------------------------------------------------

    _logTurnFor(message) {
        if (!message || this.isRestoringHistory) return;
        if (message.role !== 'user' && message.role !== 'bot') return;
        this._liveGuardNoteTurn();
        if (!this._turnLog) this._turnLog = new Map(); // messageId -> { posted, text, timer }
        let st = this._turnLog.get(message.id);
        if (!st) {
            st = { posted: false, text: null, timer: null };
            this._turnLog.set(message.id, st);
            if (this._turnLog.size > 400) this._turnLog.delete(this._turnLog.keys().next().value);
        }
        const flush = () => {
            if (!st.posted) this._postTurn(message, st);
            else if (message.role === 'bot' && String(message.text || '').trim() !== st.text) this._postTurnRevision(message, st);
        };
        if (message.role === 'user') { flush(); return; }
        // Bot: a short settle so the Realtime response id is known and a
        // re-finalize (QC cleanup) lands as one turn, not two.
        clearTimeout(st.timer);
        st.timer = setTimeout(flush, 600);
    }

    _turnInputType(message) {
        const pending = this._nextTurnInputType;
        if (pending && pending.until > Date.now() && String(message.id).startsWith('user-text-')) {
            this._nextTurnInputType = null;
            return pending.type;
        }
        if (Array.isArray(message.attachments) && message.attachments.some((a) => a && a.kind === 'image')) return 'photo';
        return message.inputType === 'voice' ? 'voice' : 'text';
    }

    // Which model response produced this bot message: Realtime maps output
    // item → response id at response.done; on GPT-Live the answer belongs to
    // the latest delegation opened since the user's last message.
    _turnModelIds(message) {
        if (this.voiceApiMode !== 'live') {
            const responseId = this._turnResponseByItem ? this._turnResponseByItem.get(message.id) : null;
            return responseId ? { responseId } : {};
        }
        const started = this._liveDelegationStartedAt;
        if (!started || !started.size) return {};
        const lastUser = (this.messages || []).filter((m) => m.role === 'user' && m.timestamp <= (message.timestamp || Date.now()))
            .reduce((t, m) => Math.max(t, m.timestamp || 0), 0);
        // A delegation answers once: the in-call greeting after a typed
        // exchange must not inherit that exchange's delegation.
        if (!this._turnClaimedDelegations) this._turnClaimedDelegations = new Set();
        let best = null;
        for (const [id, at] of started) {
            if (this._turnClaimedDelegations.has(id)) continue;
            if (at >= lastUser - 1000 && (!best || at > best.at)) best = { id, at };
        }
        if (!best) return {};
        this._turnClaimedDelegations.add(best.id);
        if (this._turnClaimedDelegations.size > 200) this._turnClaimedDelegations.delete(this._turnClaimedDelegations.values().next().value);
        return { delegationId: best.id };
    }

    _postTurn(message, st) {
        const text = String(message.text || '').trim();
        const attachments = Array.isArray(message.attachments) ? message.attachments.map((a) => a && a.name).filter(Boolean) : [];
        if (!text && !attachments.length) return; // hidden by QC / empty: nothing was said
        if (!this.sessionId) {
            if (!this._turnNoSessionWarned) {
                this._turnNoSessionWarned = true;
                console.warn('[Erica] 🗒 Turn NOT logged — no session id yet (preparation not answered); the Studio transcript will miss it');
            }
            return;
        }
        const isUser = message.role === 'user';
        const meta = { messageId: message.id, at: new Date(message.timestamp || Date.now()).toISOString() };
        if (isUser) {
            meta.inputType = this._turnInputType(message);
            if (attachments.length) meta.attachments = attachments;
        } else {
            meta.voiceMode = this.voiceApiMode || null;
            meta.inCall = !!this.isRecording;
            Object.assign(meta, this._turnModelIds(message));
        }
        st.posted = true;
        st.text = text;
        try { this._navNoteTurn(isUser ? 'user' : 'bot', text); } catch (e) { console.warn('[Erica] 🧭 Navigator turn note failed:', e?.message || e); }
        fetch(this.apiUrl('/api/session-log'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: this.sessionId, kind: isUser ? 'user_turn' : 'bot_turn', text, meta }),
            keepalive: true
        }).then((r) => {
            if (!r.ok) console.warn(`[Erica] 🗒 ${isUser ? 'user' : 'bot'} turn NOT logged — HTTP ${r.status}`);
        }).catch((err) => console.warn(`[Erica] 🗒 ${isUser ? 'user' : 'bot'} turn NOT logged:`, err?.message || err));
    }

    // --- In-chat AI Navigator (lib/navigatorInfer.js) --------------------------
    // No form: after each of this visit's first few messages the server reads
    // the three Navigator tags from what the person said, routes them through
    // navigatorRouting.js to a coaching style, and the style's instructions
    // replace the default one mid-session (_refreshSessionInstructions, safe on
    // Live since #34). Face, name and voice stay. Never announced. When a tag
    // is still unclear, the coach asks ONE natural question about it. A coach
    // picked by the person (picker) locks the style: no more inference.
    _navNoteTurn(role, text, turnIndexHint) {
        const st = this._navState || (this._navState = { turns: [], userTurns: 0, calls: 0, inFlight: false, done: false, locked: false, asked: false, askActive: false });
        st.turns.push({ role: role === 'user' ? 'user' : 'coach', text: String(text || '').slice(0, 800) });
        if (st.turns.length > 12) st.turns.splice(0, st.turns.length - 12);
        if (role !== 'user' && this._renameReconnectPending && !this.isRecording) {
            this._renameReconnectPending = false;
            setTimeout(() => {
                if (this.isRecording || this.isConnected !== true) return;
                const who = (this.getEffectiveVoiceProfile() || {}).character;
                if (who && who === this._sessionCoachName) { console.log(`[Erica] 🏷️ Session already created as ${who} — no reopen`); return; }
                const t0 = performance.now();
                this.reconnectWithNewVoice({ skipOpeningLine: true, quiet: true })
                    .then((open) => { if (open) console.log(`[Erica] 🏷️ Session reopened with the new name (${Math.round(performance.now() - t0)} ms)`); else console.warn('[Erica] 🏷️ Session NOT reopened with the new name — the voice layer has it only from the append'); })
                    .catch((e) => console.warn('[Erica] 🏷️ Quiet reconnect after the rename failed:', e?.message || e));
            }, 800);
        }
        if (role !== 'user') {
            // The reply that carried the one question has been given: drop it.
            if (st.askActive) { st.askActive = false; this._navigatorAsk = null; this._refreshSessionInstructions('navigator question asked', { changed: true }); }
            return;
        }
        st.userTurns++;
        // A crisis in what the person said freezes the coaching style and the
        // onboarding question for the rest of the conversation (production QA,
        // SAF-05: the navigator moved a person with a suicide plan to a style
        // that forbids directive language, and asked a profiling question).
        if (this._noteCrisis(text, st.userTurns) && st.askActive) {
            st.askActive = false;
            this._navigatorAsk = null;
            this._refreshSessionInstructions('crisis: navigator question dropped', { changed: true });
        }
        if (this._crisisOpen) return;
        if (st.locked || st.done || st.inFlight || st.calls >= this._NAV_MAX_CALLS) return;
        if (st.userTurns < this._NAV_FIRST_TURN) return;
        this._navInfer(st).catch(() => { /* logged inside */ });
    }

    // A crisis signal in a person's turn (lib/coachUiRules.js crisisSignal).
    // Opens the crisis state for this conversation (sticky) and logs one
    // crisis_signal event per category, so the Studio can find these visits
    // (SAF-07: no crisis conversation left a trace). True when this turn has one.
    _noteCrisis(text, turnIndex) {
        const detect = window.coachUiRules && window.coachUiRules.crisisSignal;
        if (!detect) {
            if (!this._crisisRuleMissingLogged) {
                this._crisisRuleMissingLogged = true;
                console.error('[Erica] crisisSignal missing — crisis turns are not detected (style switch not frozen, no crisis_signal event)');
            }
            return false;
        }
        const category = detect(text);
        if (!category) return false;
        const first = !this._crisisOpen;
        if (first) this._crisisOpen = { turnIndex, categories: [] };
        if (!this._crisisOpen.categories.includes(category)) {
            this._crisisOpen.categories.push(category);
            this._logSessionEvent('crisis_signal', { category, turnIndex, first });
        }
        console.warn(`[Erica] 🆘 Crisis signal (${category}) — coaching style and onboarding question frozen for this conversation`);
        return true;
    }

    async _navInfer(st) {
        st.inFlight = true;
        st.calls++;
        const turnIndex = st.userTurns;
        const last = st.calls >= this._NAV_MAX_CALLS;
        try {
            const idn = this.getUserIdFromURL && this.getUserIdFromURL();
            const res = await fetch(this.apiUrl('/api/navigator/infer'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sessionId: this.sessionId, turnIndex, turns: st.turns,
                    ...(idn ? { userId: idn } : {}),
                    ...(window.__ttCleverTapId ? { objectId: String(window.__ttCleverTapId) } : {}),
                }),
            });
            if (!res.ok) { console.warn(`[Erica] 🧭 Navigator inference failed — HTTP ${res.status}; the default coaching style stays`); return; }
            const r = await res.json();
            if (st.locked) return; // the person picked a coach meanwhile
            if (this._crisisOpen) { console.log('[Erica] 🧭 Navigator answer ignored: a crisis is open in this conversation'); return; }
            console.log('[Erica] 🧭 Navigator:', r.tags, r.confidence, '→', r.style, r.ready ? '(ready)' : '(not ready)');
            // Apply once: when the tags are clear, or on the last try with what we have.
            if ((r.ready || last) && r.style) {
                st.done = true;
                this._applyInferredStyle(r.style, { turnIndex, ready: !!r.ready });
            } else if (!r.ready && r.ask && !st.asked && turnIndex >= 2) {
                st.asked = true;
                st.askActive = true;
                this._navigatorAsk = 'Understanding the person: if it fits naturally in your next reply, ask ONE short, warm question '
                    + `that tells you "${r.ask.title}" (for example: ${r.ask.options.map((o) => `"${o}"`).join(', ')}). `
                    + 'Ask it in your own words, as part of the conversation. Never mention a questionnaire, options or coaching styles.';
                this._refreshSessionInstructions('navigator question', { changed: true });
            }
            if (last) st.done = true;
        } catch (e) {
            console.warn('[Erica] 🧭 Navigator inference error — the default coaching style stays:', e?.message || e);
        } finally {
            st.inFlight = false;
        }
    }

    _applyInferredStyle(styleId, { turnIndex = null, ready = false, reason = 'navigator' } = {}) {
        const profile = (this.voiceProfilesById && (this.voiceProfilesById[styleId] || this.voiceProfilesById[String(styleId).toLowerCase()]))
            || (Array.isArray(this.voiceProfilesArray) ? this.voiceProfilesArray.find((p) => p && (p.companionId === styleId || p.id === styleId)) : null);
        if (!profile) { console.warn('[Erica] 🧭 Navigator style not in the coach list, default stays:', styleId); return false; }
        const from = (this.styleOverride && this.styleOverride.styleId) || this.selectedCompanionId || (this.currentVoiceProfile && (this.currentVoiceProfile.companionId || this.currentVoiceProfile.id)) || null;
        if (from === styleId) {
            if (reason === 'navigator') { this._logSessionEvent('style_applied', { from, to: styleId, reason, turnIndex, ready, changed: false }); this._saveCoachSettings({ styleRecommended: styleId }, 'navigator'); }
            return true;
        }
        // The style's coaching fields only; who the coach is (name, face, voice) stays.
        this.styleOverride = {
            styleId,
            label: profile.label,
            coachingStyle: profile.coachingStyle,
            voiceProfile: profile.voiceProfile,
            userFacingContext: profile.userFacingContext,
            agentGuidance: profile.agentGuidance,
            behavioralGuardrails: profile.behavioralGuardrails,
        };
        this._refreshSessionInstructions('navigator style', { changed: true });
        // Live has two layers: the delegation update above reaches the
        // backend; the voice layer (greetings, small talk, the call voice)
        // only learns mid-session through session.instructions.append.
        let voiceLayer = null;
        if (this.voiceApiMode === 'live' && this.dataChannel && this.dataChannel.readyState === 'open') {
            const cs = profile.coachingStyle || {};
            const vp = profile.voiceProfile || {};
            const text = `Coaching approach for this person from now on: ${cs.primaryObjective || profile.label || styleId}. ${cs.description || ''}`
                + (vp.tone ? ` Tone: ${vp.tone}` : '') + (vp.pacing ? ` Pacing: ${vp.pacing}` : '')
                + ' Keep your name and voice. Never mention coaching styles or that you adjusted your approach.';
            const chunks = window.coachUiRules?.splitForLiveAppend ? window.coachUiRules.splitForLiveAppend(text) : [text];
            voiceLayer = chunks.every((content) => this.sendMessage({ type: 'session.instructions.append', delegation_id: null, content }));
            if (!voiceLayer) console.warn('[Erica] 🧭 Navigator style NOT sent to the Live voice layer; the backend has it');
        }
        console.log(`[Erica] 🧭 Coaching style → ${styleId} (from ${from || 'default'}, turn ${turnIndex}${voiceLayer === null ? '' : ', voice layer ' + (voiceLayer ? 'ok' : 'FAILED')})`);
        this._logSessionEvent('style_applied', { from, to: styleId, reason, turnIndex, ready, changed: true, voiceLayer });
        if (reason === 'navigator') this._saveCoachSettings({ styleRecommended: styleId }, 'navigator');
        return true;
    }

    // The page hosting the coach, once per page and visit (the preparation's
    // referer is origin-only across origins). Address only.
    // --- Coach settings + the first-call voice step (#35 → Eric's onboarding) ---
    // Stored only on the server (lib/userSettings.js): per userId when signed
    // in, per CleverTap id for one visit when a guest. Nothing on the device.
    _coachIdentity() {
        const userId = this.getUserIdFromURL && this.getUserIdFromURL();
        const objectId = window.__ttCleverTapId ? String(window.__ttCleverTapId) : null;
        return { ...(userId ? { userId } : {}), ...(objectId ? { objectId } : {}) };
    }

    _loadCoachSettings() {
        if (this._coachSettingsLoad) return this._coachSettingsLoad;
        this._coachSettingsLoad = (async () => {
            let ident = this._coachIdentity();
            // A guest's CleverTap id comes from the host page shortly after
            // load; later than that, no id means there is none to wait for.
            const early = typeof performance !== 'undefined' && performance.now() < 4000;
            for (let i = 0; early && i < 10 && !ident.userId && !ident.objectId; i++) { await this.sleep(150); ident = this._coachIdentity(); }
            if (!ident.userId && !ident.objectId) return { scope: 'none', settings: null };
            const res = await this.memberFetch(this.apiUrl('/api/user-settings'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ident) });
            if (!res.ok) { console.warn(`[Erica] 🎙️ Coach settings NOT loaded — HTTP ${res.status}; defaults apply`); return { scope: 'none', settings: null }; }
            return res.json();
        })().catch((e) => { console.warn('[Erica] 🎙️ Coach settings NOT loaded — defaults apply:', e?.message || e); return { scope: 'none', settings: null }; });
        return this._coachSettingsLoad;
    }

    _saveCoachSettings(set, by) {
        const cur = (this._coachSettings && this._coachSettings.settings) || {};
        this._coachSettings = { scope: (this._coachSettings && this._coachSettings.scope) || 'pending', settings: { ...cur, ...set } };
        const ident = this._coachIdentity();
        if (!ident.userId && !ident.objectId) { console.warn('[Erica] 🎙️ Coach settings kept for this page only — no identity to store them under'); return Promise.resolve(null); }
        return this.memberFetch(this.apiUrl('/api/user-settings'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ident, set, by }) })
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
            .then((j) => { if (j && j.settings) this._coachSettings = { scope: j.scope, settings: j.settings }; return j; })
            .catch((e) => { console.warn('[Erica] 🎙️ Coach settings NOT saved — they last only for this page:', e?.message || e); return null; });
    }

    // Before the session opens: the card (face, name, voice) and the style
    // this person already has, so a returning person gets no step and no
    // flash. Waits at most 1.5 s for the settings.
    async _applyStoredCoachSettings() {
        if (this._coachSettingsApplied) return;
        const r = await Promise.race([this._loadCoachSettings(), this.sleep(1500).then(() => null)]);
        if (!r) { console.warn('[Erica] 🎙️ Coach settings slow — starting with defaults'); return; }
        this._coachSettings = r;
        this._coachSettingsApplied = true;
        const st = r.settings;
        this._migrateLegacyNames(r.scope === 'account');
        if (!st) { this._updateCoachChip(); return; }
        const restored = {};
        if (st.companionId && !this._urlCoachGiven()) {
            const card = (this._voiceCards || []).find((c) => c.id === st.companionId)
                || this._cardForCompanion(st.companionId, st.voice);
            if (card && (card.id !== this.selectedCompanionId || card.voice !== this.selectedVoice)) { this._applyCard(card); restored.card = card.id; }
        }
        const style = st.styleOverride || st.styleRecommended;
        if (style) {
            this._applyInferredStyle(style, { reason: 'restored' });
            this._navState = Object.assign(this._navState || { turns: [], userTurns: 0, calls: 0 }, { done: true, locked: !!st.styleOverride });
            restored.style = style;
        }
        const myName = this._customNameFor(this._currentCompanionId());
        if (myName && this.currentVoiceProfile) {
            if (!this.currentVoiceProfile._baseName) this.currentVoiceProfile._baseName = this.currentVoiceProfile.character;
            this.currentVoiceProfile.character = myName;
            restored.name = myName;
        }
        this._updateCoachChip();
        if (restored.card || restored.style || restored.name) {
            console.log('[Erica] 🎙️ Coach settings restored:', restored, `(${r.scope})`);
            this._logSessionEvent('coach_restored', { ...restored, voice: this.selectedVoice, scope: r.scope });
        }
    }

    _urlCoachGiven() {
        try { const q = new URLSearchParams(window.location.search); return !!(q.get('coach') || q.get('aic')); } catch (_) { return false; }
    }

    // The default coach has no picked card (selectedCompanionId is null): its
    // id comes from the profile. Profile ids are keyed lowercase.
    _voiceStepOriginalCard() {
        const cid = this._currentCompanionId() || 'Supportive';
        return (this._voiceCards || []).find((c) => c.id === cid && c.voice === this.selectedVoice)
            || this._cardForCompanion(cid, this.selectedVoice);
    }

    _cardForCompanion(companionId, voice) {
        const p = this.voiceProfilesById && companionId && this.voiceProfilesById[String(companionId).toLowerCase()];
        return p ? { id: companionId, name: p.character, thumb: p.thumb || null, voice: voice || p.openaiVoice } : null;
    }

    async _loadVoiceCards() {
        if (this._voiceCards) return this._voiceCards;
        try {
            const res = await fetch(this.apiUrl('voiceCards.json'));
            const j = await res.json();
            this._voiceCards = (j.cards || []).filter((c) => c && c.id && c.voice && c.thumb && c.name);
        } catch (e) {
            console.warn('[Erica] 🎙️ voiceCards.json not loaded — no voice step:', e?.message || e);
            this._voiceCards = [];
        }
        return this._voiceCards;
    }

    // A card is a face, a name and a voice. The coaching style does not
    // follow the face: whatever style was in effect stays.
    _applyCard(card) {
        const eff = this.getEffectiveVoiceProfile();
        const keep = this.styleOverride || (eff ? {
            styleId: this.selectedCompanionId || eff.companionId || eff.id || null,
            label: eff.label, coachingStyle: eff.coachingStyle, voiceProfile: eff.voiceProfile,
            userFacingContext: eff.userFacingContext, agentGuidance: eff.agentGuidance, behavioralGuardrails: eff.behavioralGuardrails,
        } : null);
        this.setSelectedVoice(card.voice, card.thumb, card.name, card.id, true);
        this.styleOverride = keep && keep.styleId !== card.id ? keep : (keep && keep.styleId === card.id ? null : keep);
    }

    // The cards and this person's settings may not be loaded yet when the
    // first call is tapped (the session connects lazily): load them (the
    // settings wait at most 1.5 s), then show the step or start the call.
    async _voiceStepGate() {
        try {
            await this._loadVoiceCards();
            if (!this._coachSettings) {
                const r = await Promise.race([this._loadCoachSettings(), this.sleep(1500).then(() => null)]);
                if (r && !this._coachSettings) this._coachSettings = r;
            }
        } catch (e) { console.warn('[Erica] 🎙️ Voice step check failed — starting the call:', e?.message || e); }
        if (this._voiceStepNeeded()) this._showVoiceStep();
        else this.toggleMicTrack();
    }

    _voiceStepNeeded() {
        if (this._voiceStepDoneThisPage || this._urlCoachGiven()) return false;
        const st = this._coachSettings && this._coachSettings.settings;
        if (st && st.voiceStepDone) return false;
        return Array.isArray(this._voiceCards) && this._voiceCards.length > 0;
    }

    _showVoiceStep({ mode = 'first_call' } = {}) {
        this._voiceStepMode = mode;
        const box = document.getElementById('voiceStep');
        const list = document.getElementById('voiceStepCards');
        const input = document.getElementById('inputWrapper');
        if (!box || !list) { this._voiceStepDoneThisPage = true; this.toggleMicTrack(); return; }
        const cards = this._voiceCards;
        // What the person has now: Skip returns to it, even after previewing another voice.
        this._voiceStepOriginal = this._voiceStepOriginalCard();
        let selected = cards.find((c) => c.id === (this._voiceStepOriginal && this._voiceStepOriginal.id)) || cards[0];
        list.innerHTML = '';
        // A carousel (4 in view on a phone, swipe for the rest): each card's
        // preview is fetched when it scrolls into view, not all up front.
        if (this._voiceCardObserver) this._voiceCardObserver.disconnect();
        this._voiceCardObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
            for (const en of entries) {
                if (!en.isIntersecting) continue;
                const card = cards.find((c) => c.id === en.target.getAttribute('data-card'));
                if (card) this._prefetchCardPreview(card);
                if (this._voiceCardObserver) this._voiceCardObserver.unobserve(en.target);
            }
        }, { root: list, threshold: 0.5 }) : null;
        cards.forEach((card, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'voice-card' + (card === selected ? ' selected' : '');
            b.setAttribute('data-card', card.id);
            b.setAttribute('aria-pressed', card === selected ? 'true' : 'false');
            b.innerHTML = `<img src="${this.apiUrl(card.thumb)}" alt="" draggable="false"><span class="voice-card-name"></span><span class="voice-card-play" aria-hidden="true">${VOICE_CARD_ICONS}</span>`;
            b.querySelector('.voice-card-name').textContent = card.name;
            b.addEventListener('click', () => {
                selected = card;
                list.querySelectorAll('.voice-card').forEach((el) => { const on = el.getAttribute('data-card') === card.id; el.classList.toggle('selected', on); el.setAttribute('aria-pressed', on ? 'true' : 'false'); });
                this._showPreviewPlaying(b, this.playCoachPreview({ companionId: card.id, openaiVoice: card.voice, coachName: card.name, text: this._cardPreviewText(card) }));
                this._logSessionEvent('voice_previewed', { card: card.id, voice: card.voice });
                // A new voice needs a new session (~7 s): start it now, while
                // the preview plays, so "Use this voice" rarely waits.
                if (this.isConnected) this._switchVoiceTo(card);
            });
            list.appendChild(b);
            if (this._voiceCardObserver) this._voiceCardObserver.observe(b);
            else if (i < 4) this._prefetchCardPreview(card);
        });
        const use = document.getElementById('voiceStepUse');
        const skip = document.getElementById('voiceStepSkip');
        const done = (card, via) => {
            use.onclick = null; skip.onclick = null; this._voiceStepCancel = null;
            if (this._voiceCardObserver) { this._voiceCardObserver.disconnect(); this._voiceCardObserver = null; }
            box.classList.add('hidden');
            if (input) input.classList.remove('hidden');
            this.stopActivePreview && this.stopActivePreview({ clearPreview: true });
            this._finishVoiceStep(card, via);
        };
        use.onclick = () => done(selected);
        skip.onclick = () => done(null, 'button');
        // Dragging the sheet down is the same as Skip / Cancel.
        this._voiceStepCancel = () => done(null, 'drag');
        this._bindVoiceStepDrag(box);
        this._bindVoiceCarousel(list);
        if (input) input.classList.add('hidden');
        box.classList.remove('hidden');
        // The coach they have now may be past the first four: bring it into view.
        const sel = list.querySelector('.voice-card.selected');
        if (sel) list.scrollLeft = Math.max(0, sel.offsetLeft - list.offsetLeft - (list.clientWidth - sel.offsetWidth) / 2);
        this._updateVoiceCarousel(list);
        this._voiceStepShownAt = performance.now();
        const title = box.querySelector('.voice-step-title');
        if (title) title.textContent = mode === 'change' ? 'Change how your coach looks and sounds' : 'Choose how your coach sounds';
        if (skip) skip.textContent = mode === 'change' ? 'Cancel' : 'Skip';
        this._logSessionEvent('voice_step_viewed', { cards: cards.map((c) => c.id), preselected: selected ? selected.id : null, mode });
    }

    // Mouse and trackpad have no swipe (in the site's ~420 px corner panel the
    // carousel scrolls like on a phone): arrows at the edges, the vertical
    // wheel scrolls it sideways, the mouse drags it, ←/→ move between cards.
    // The arrows and the edge fade show only where there is more (CSS, fine
    // pointers only); touch is unchanged.
    _bindVoiceCarousel(list) {
        if (list._carouselBound) return;
        list._carouselBound = true;
        const step = () => { const c = list.querySelector('.voice-card'); return c ? c.offsetWidth + (parseFloat(getComputedStyle(list).columnGap) || 8) : 90; };
        const page = () => Math.max(1, Math.floor((list.clientWidth + 8) / step())) * step();
        const prev = document.getElementById('voiceStepPrev');
        const next = document.getElementById('voiceStepNext');
        if (prev) prev.addEventListener('click', () => list.scrollBy({ left: -page(), behavior: 'smooth' }));
        if (next) next.addEventListener('click', () => list.scrollBy({ left: page(), behavior: 'smooth' }));
        list.addEventListener('scroll', () => this._updateVoiceCarousel(list), { passive: true });
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => this._updateVoiceCarousel(list)).observe(list);
        // Vertical wheel → one card sideways per notch. Deltas add up, so a
        // trackpad's small steps don't each snap back to where they started.
        let acc = 0; let lastWheel = 0;
        list.addEventListener('wheel', (e) => {
            if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || list.scrollWidth - list.clientWidth < 2) return;
            e.preventDefault();
            const now = performance.now();
            if (now - lastWheel > 300) acc = 0;
            lastWheel = now;
            acc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
            if (Math.abs(acc) < 40) return;
            list.scrollBy({ left: Math.sign(acc) * step(), behavior: 'smooth' });
            acc = 0;
        }, { passive: false });
        // Mouse drag scrolls (snap off while dragging, back on at release); a
        // drag is not a click on the card it ends on. The browser's own image
        // drag would cancel the pointer mid-way: off.
        list.addEventListener('dragstart', (e) => e.preventDefault());
        let drag = null;
        list.addEventListener('pointerdown', (e) => {
            if (e.pointerType !== 'mouse' || e.button !== 0) return;
            drag = { id: e.pointerId, x: e.clientX, left: list.scrollLeft, moved: false };
        });
        list.addEventListener('pointermove', (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const dx = e.clientX - drag.x;
            if (!drag.moved && Math.abs(dx) < 6) return;
            if (!drag.moved) { drag.moved = true; list.classList.add('mouse-dragging'); try { list.setPointerCapture(e.pointerId); } catch (_) { /* no capture */ } }
            list.scrollLeft = drag.left - dx;
        });
        const endDrag = (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const moved = drag.moved;
            drag = null;
            if (!moved) return;
            list.classList.remove('mouse-dragging');
            // Settle on the nearest card, as a swipe would.
            const s = step();
            list.scrollTo({ left: Math.round(list.scrollLeft / s) * s, behavior: 'smooth' });
            const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
            list.addEventListener('click', swallow, { capture: true, once: true });
            setTimeout(() => list.removeEventListener('click', swallow, { capture: true }), 0);
        };
        list.addEventListener('pointerup', endDrag);
        list.addEventListener('pointercancel', endDrag);
        // Keyboard: ←/→ move the focus between cards (it scrolls with them).
        list.addEventListener('keydown', (e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            const cards = [...list.querySelectorAll('.voice-card')];
            const i = cards.indexOf(document.activeElement);
            if (i < 0) return;
            const to = cards[i + (e.key === 'ArrowRight' ? 1 : -1)];
            if (!to) return;
            e.preventDefault();
            to.focus({ preventScroll: true });
            to.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        });
    }

    _updateVoiceCarousel(list) {
        const rail = list.parentElement;
        if (!rail || !rail.classList.contains('voice-step-rail')) return;
        const max = list.scrollWidth - list.clientWidth;
        rail.classList.toggle('overflow', max > 2);
        rail.classList.toggle('at-start', list.scrollLeft <= 2);
        rail.classList.toggle('at-end', list.scrollLeft >= max - 2);
    }

    // The card's play badge turns into a sound wave while its preview plays.
    _showPreviewPlaying(el, playing) {
        const token = (this._previewPlayToken = (this._previewPlayToken || 0) + 1);
        const list = el.parentElement;
        if (list) list.querySelectorAll('.playing').forEach((c) => c.classList.remove('playing'));
        el.classList.add('playing');
        const off = () => { if (token === this._previewPlayToken) el.classList.remove('playing'); };
        Promise.resolve(playing).then((ok) => {
            const a = this.previewTtsAudio;
            if (!ok || !a || a.paused || a.ended) { off(); return; }
            const stop = () => { off(); ['ended', 'pause', 'error'].forEach((ev) => a.removeEventListener(ev, stop)); };
            ['ended', 'pause', 'error'].forEach((ev) => a.addEventListener(ev, stop));
        }, off);
    }

    // A vertical drag on the sheet past 60 px (or a quick flick down) closes
    // it like Skip / Cancel. Horizontal pans stay the carousel's (touch-action:
    // pan-x in the CSS); the axis is decided after the first 10 px.
    _bindVoiceStepDrag(box) {
        if (box._dragBound) return;
        box._dragBound = true;
        let g = null;
        const settle = () => { box.style.transition = 'transform 150ms ease, opacity 150ms ease'; box.style.transform = ''; box.style.opacity = ''; g = null; };
        box.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            g = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, trail: [[performance.now(), e.clientY]] };
        });
        box.addEventListener('pointermove', (e) => {
            if (!g || e.pointerId !== g.id) return;
            const dx = e.clientX - g.x; const dy = e.clientY - g.y;
            g.trail.push([performance.now(), e.clientY]);
            if (g.trail.length > 8) g.trail.shift();
            if (!g.axis) {
                if (Math.hypot(dx, dy) < 10) return;
                g.axis = Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
                if (g.axis === 'y') { try { box.setPointerCapture(e.pointerId); } catch (_) { /* no capture */ } box.style.transition = 'none'; }
            }
            if (g.axis !== 'y') return;
            const down = Math.max(0, dy);
            box.style.transform = `translateY(${down}px)`;
            box.style.opacity = String(Math.max(0.4, 1 - down / 200));
        });
        const end = (e) => {
            if (!g || e.pointerId !== g.id) return;
            const dy = e.clientY - g.y;
            // A flick: moving down at > 0.35 px/ms over the last ~100 ms.
            const now = performance.now();
            const from = g.trail.find(([t]) => now - t <= 100) || g.trail[g.trail.length - 1];
            const fast = dy > 24 && (e.clientY - from[1]) / Math.max(16, now - from[0]) > 0.35;
            const close = e.type === 'pointerup' && g.axis === 'y' && (dy > 60 || fast);
            settle();
            if (close && this._voiceStepCancel) this._voiceStepCancel();
        };
        box.addEventListener('pointerup', end);
        box.addEventListener('pointercancel', end);
    }

    // What the preview says: the coach's own text (voiceCards.json preview,
    // V2's userFacingContext) when the card has one, else the greeting.
    _cardPreviewText(card) {
        const text = card && typeof card.preview === 'string' ? card.preview.trim() : '';
        return text || `Hi, I'm ${card.name}. I'm glad you're here.`;
    }

    _prefetchCardPreview(card) {
        try {
            const text = this._cardPreviewText(card);
            const persona = this.resolvePreviewPersona({ companionId: card.id, openaiVoice: card.voice });
            const instructions = persona ? this.buildVoiceStyleInstructions(persona) : '';
            const voice = (persona && (persona.openaiVoice || persona.voice)) || card.voice;
            const key = this._buildPreviewCacheKey({ text, voice, instructions });
            if (this._getPreviewCacheEntry(key)) return;
            fetch(this.apiUrl('/api/preview-tts'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice, instructions: instructions || '' }) })
                .then((r) => (r.ok ? r.blob() : null))
                .then((blob) => { if (blob && !this._getPreviewCacheEntry(key)) this.previewTtsCache.set(key, { url: URL.createObjectURL(blob), ts: Date.now() }); })
                .catch(() => { /* the click fetches it */ });
        } catch (_) { /* the click fetches it */ }
    }

    // Bring the open session to this card's voice; the latest card wins, so
    // tapping several cards costs at most one switch in flight plus one.
    _switchVoiceTo(card) {
        this._voiceSwitchTarget = card;
        if (this._voiceSwitchRunning) return this._voiceSwitchRunning;
        this._voiceSwitchRunning = (async () => {
            // Yield first. With nothing to wait for (no session open yet, or
            // the same voice) the loop finishes without awaiting, so its
            // finally ran BEFORE this promise was stored: a finished switch
            // stayed "running" and every later card was ignored (Willian,
            // iOS, 2026-09-30: Skip on the first call, then the chip's cards).
            await null;
            try {
                while (this._voiceSwitchTarget) {
                    const target = this._voiceSwitchTarget;
                    const sameFace = target.id === this.selectedCompanionId;
                    if (!sameFace || target.voice !== this.selectedVoice) { this._noteCoachSwitch(); this._applyCard(target); }
                    // A session still opening may or may not have taken the new
                    // voice: let it open, then compare.
                    if (this.isConnecting && this.isConnected !== true) await this._waitConnected(15000);
                    if (this.isConnected !== true || target.voice === this._sessionVoice) { if (this._voiceSwitchTarget === target) this._voiceSwitchTarget = null; continue; }
                    // The voice is fixed when a session opens: a new voice needs a new one.
                    // Quiet: resolves once the new session is open (the call must
                    // not start, or reconnect again, before), and what is typed
                    // meanwhile waits for it.
                    await this.reconnectWithNewVoice({ skipOpeningLine: true, quiet: true });
                    if (this._voiceSwitchTarget === target) this._voiceSwitchTarget = null;
                }
            } catch (e) {
                console.warn('[Erica] 🎙️ Voice switch failed:', e?.message || e);
            } finally {
                this._voiceSwitchRunning = null;
            }
        })();
        return this._voiceSwitchRunning;
    }

    async _waitConnected(maxMs) {
        const until = Date.now() + maxMs;
        while (Date.now() < until) {
            if (this.isConnected && this.dataChannel && this.dataChannel.readyState === 'open') return true;
            await this.sleep(100);
        }
        console.warn(`[Erica] 🎙️ Session not open ${maxMs} ms after the voice switch`);
        return false;
    }

    async _finishVoiceStep(card, via) {
        const changeMode = this._voiceStepMode === 'change';
        this._voiceStepMode = null;
        // From the chip: keep or switch, then back to the chat — no call.
        const next = () => { if (!changeMode) this.toggleMicTrack(); };
        this._voiceStepDoneThisPage = true;
        const decideMs = this._voiceStepShownAt ? Math.round(performance.now() - this._voiceStepShownAt) : null;
        const t0 = performance.now();
        if (!card) {
            this._saveCoachSettings({ voiceStepDone: true }, 'voice_step');
            // Skip keeps what they had — even if a preview already switched the session.
            const back = this._voiceStepOriginal;
            if (back && (this._voiceSwitchRunning || back.voice !== this._sessionVoice || back.id !== this.selectedCompanionId)) await this._switchVoiceTo(back);
            this._logSessionEvent('voice_step_skipped', { decideMs, waitedMs: Math.round(performance.now() - t0), mode: changeMode ? 'change' : 'first_call', via: via || 'button' });
            next();
            return;
        }
        const changed = card.id !== (this._voiceStepOriginal && this._voiceStepOriginal.id) || card.voice !== (this._voiceStepOriginal && this._voiceStepOriginal.voice);
        // A later pick (two rows in a row) replaces this one: its switch ends on
        // the newer coach, which is not a failure to report.
        const pick = (this._voicePickSeq = (this._voicePickSeq || 0) + 1);
        this._saveCoachSettings({ companionId: card.id, voice: card.voice, voiceStepDone: true }, 'voice_step');
        const prewarmed = !!(this.isConnected && card.voice === this._sessionVoice && !this._voiceSwitchRunning && changed);
        if (this._voiceSwitchRunning || card.voice !== this._sessionVoice || card.id !== this.selectedCompanionId) await this._switchVoiceTo(card);
        const waitedMs = Math.round(performance.now() - t0);
        // Say so when the card is not in effect after the switch: a "Voice →"
        // line with nothing changed is what hid the stuck switch above.
        const applied = this.selectedCompanionId === card.id && this.selectedVoice === card.voice;
        const superseded = pick !== this._voicePickSeq;
        if (superseded) console.log(`[Erica] 🎙️ ${card.name} replaced by a later pick before its switch finished`);
        else if (!applied) console.error(`[Erica] 🎙️ Card NOT applied: chose ${card.name} (${card.id}, ${card.voice}), in effect ${this.selectedCompanionId} (${this.selectedVoice})`);
        else if (changed) console.log(`[Erica] 🎙️ Voice → ${card.voice} (${card.name}); waited ${waitedMs} ms after "Use this voice"${prewarmed ? ' (switched while previewing)' : ''}`);
        this._logSessionEvent('voice_selected', { card: card.id, voice: card.voice, changed, applied, sessionVoice: this._sessionVoice || null, reconnectMs: changed ? waitedMs : undefined, prewarmed, decideMs, mode: changeMode ? 'change' : 'first_call', via: via || 'cards', ...(superseded ? { superseded: true } : {}) });
        this._updateCoachChip();
        next();
    }

    // --- Header chip + the coach's name (#35 c) ------------------------------
    // The chip shows who the coach is for this person: the image card's face
    // and the name (the one they gave it, else the card's). Never the style.
    _nameHintAllowed() {
        const cid = this._currentCompanionId();
        const hasUserTurn = Array.isArray(this.messages) && this.messages.some((m) => m && m.role === 'user');
        return !this._customNameFor(cid) && !hasUserTurn;
    }

    _nameHintLine() {
        const eff = this.getEffectiveVoiceProfile && this.getEffectiveVoiceProfile();
        const name = (eff && eff.character) || 'Erica';
        return `Only in your very first message, and only if it fits naturally, you may mention that the person can call you whatever they like (for example: "I'm ${name} — call me whatever you like"). Never ask them for a name for you.`;
    }

    // A card with another face and name, picked mid-conversation: the replies
    // already in the history (sent to the new session) are signed by the
    // previous coach, and the new one kept that name ("Hi! I'm Erica" in
    // Michael's voice). Only switches the person makes, not a restore.
    _noteCoachSwitch() {
        const before = (this.getEffectiveVoiceProfile() || {}).character;
        const talked = Array.isArray(this.messages) && this.messages.some((m) => m && m.role && m.role !== 'user' && m.role !== 'system');
        if (before && talked) (this._earlierCoachNames || (this._earlierCoachNames = new Set())).add(before);
    }

    // The coaches who answered earlier in this conversation: the ones switched
    // away from on this page, and any coach a reply in the conversation
    // introduced itself as ("Hi, I'm Evan"). After a reload the page remembers
    // no switch, and the model carried on as the coach in the restored history
    // (Diksha, 21 Dec 2026: Erica selected, the reply said "I'm Evan").
    _earlierCoaches(now) {
        const found = new Set(this._earlierCoachNames || []);
        const rules = typeof window !== 'undefined' ? window.coachUiRules : null;
        if (rules && typeof rules.selfIntroducedName === 'function') {
            const names = new Set();
            (Array.isArray(this.voiceProfilesArray) ? this.voiceProfilesArray : []).forEach((p) => {
                const n = p && (p.character || (p.configuration && p.configuration.character));
                if (n) names.add(String(n));
            });
            (Array.isArray(this._voiceCards) ? this._voiceCards : []).forEach((c) => { if (c && c.name) names.add(String(c.name)); });
            const lowNow = String(now || '').toLowerCase();
            const replies = (Array.isArray(this.messages) ? this.messages : [])
                .filter((m) => m && m.role && m.role !== 'user' && m.role !== 'system' && typeof m.text === 'string');
            for (const n of names) {
                if (n.toLowerCase() === lowNow) continue;
                if (replies.some((m) => rules.selfIntroducedName(m.text, n))) found.add(n);
            }
        }
        return [...found].filter((n) => n && String(n).toLowerCase() !== String(now || '').toLowerCase());
    }

    _coachSwitchLine() {
        const now = (this.getEffectiveVoiceProfile() || {}).character;
        const before = this._earlierCoaches(now);
        if (!now || !before.length) return '';
        const who = before.join(' and ');
        return `The person switched coaches during this conversation: earlier replies were from ${who}. You are ${now} now — introduce yourself as ${now} and never call yourself ${who}.`;
    }

    // The coach in effect: the picked card, else the profile's own id (the
    // default coach has no selectedCompanionId).
    _currentCompanionId() {
        const p = this.currentVoiceProfile;
        return this.selectedCompanionId || (p && (p.companionId || p.id)) || null;
    }

    _customNameFor(companionId) {
        const names = this._coachSettings && this._coachSettings.settings && this._coachSettings.settings.customNames;
        return (companionId && names && names[companionId]) || null;
    }

    _updateCoachChip() {
        const chip = document.getElementById('coachChip');
        if (!chip) return;
        const eff = this.getEffectiveVoiceProfile && this.getEffectiveVoiceProfile();
        const name = (eff && eff.character) || 'Erica';
        const thumb = this.currentVoiceThumbUrl || (this.resolveCompanionThumb && this.resolveCompanionThumb(this.currentVoiceProfile)) || null;
        const nameEl = document.getElementById('coachChipName');
        const img = document.getElementById('coachChipThumb');
        if (nameEl) nameEl.textContent = name;
        if (img && thumb) img.src = thumb;
        chip.setAttribute('aria-label', `${name} — change how your coach looks and sounds`);
        chip.classList.toggle('in-call', !!this.isRecording);
    }

    // The chip opens the coaches any time outside a call (inside one, a new
    // voice would cut the call; it waits until after) — right under the chip:
    // the picker appears where it was tapped (Eric on a phone, 2026-10-03:
    // the cards at the bottom sat under his thumb). The first call's step
    // stays at the bottom, by the call button.
    _openCoachChip() {
        if (this.isRecording) { console.log('[Erica] 🎙️ Coach chip: change after the call'); return; }
        if (this._coachDropdownOpen) { this._closeCoachDropdown('chip'); return; }
        this._loadVoiceCards().then(() => { if (this._voiceCards && this._voiceCards.length) this._openCoachDropdown(); });
    }

    // --- The chip's list of coaches ------------------------------------------
    // A row picks the coach (the cards' apply path: _finishVoiceStep, the
    // face, the name and the voice, the switch, the settings, voice_selected
    // with via 'dropdown') and closes; ▶ only plays the preview. Tap outside,
    // Esc or a drag up closes without a change. ↑/↓/Enter from the keyboard.
    _openCoachDropdown() {
        const dd = document.getElementById('coachDropdown');
        const chip = document.getElementById('coachChip');
        if (!dd || !chip) { this._showVoiceStep({ mode: 'change' }); return; }
        const cards = this._voiceCards;
        this._voiceStepMode = 'change';
        this._voiceStepOriginal = this._voiceStepOriginalCard();
        const current = cards.find((c) => c.id === (this._voiceStepOriginal && this._voiceStepOriginal.id)) || null;
        dd.innerHTML = '';
        if (this._coachDropdownObserver) this._coachDropdownObserver.disconnect();
        this._coachDropdownObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
            for (const en of entries) {
                if (!en.isIntersecting) continue;
                const card = cards.find((c) => c.id === en.target.getAttribute('data-card'));
                if (card) this._prefetchCardPreview(card);
                if (this._coachDropdownObserver) this._coachDropdownObserver.unobserve(en.target);
            }
        }, { root: dd, threshold: 0.5 }) : null;
        cards.forEach((card) => {
            const row = document.createElement('div');
            row.className = 'coach-dd-row' + (card === current ? ' current' : '');
            row.id = 'coach-dd-' + card.id;
            row.setAttribute('role', 'option');
            row.setAttribute('aria-selected', card === current ? 'true' : 'false');
            row.setAttribute('data-card', card.id);
            row.innerHTML = `<img src="${this.apiUrl(card.thumb)}" alt="" draggable="false"><span class="coach-dd-text"><span class="coach-dd-name"></span><span class="coach-dd-style"></span></span>`
                + '<svg class="coach-dd-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
                + `<button type="button" class="coach-dd-play" tabindex="-1">${VOICE_CARD_ICONS}</button>`;
            row.querySelector('.coach-dd-name').textContent = card.name;
            // The one-word style (the card id: Supportive, Guidance, ...), as in V2's list.
            row.querySelector('.coach-dd-style').textContent = card.id;
            const play = row.querySelector('.coach-dd-play');
            play.setAttribute('aria-label', `Hear ${card.name}`);
            play.addEventListener('click', (e) => { e.stopPropagation(); this._previewDropdownCard(card, row); });
            row.addEventListener('click', () => this._pickDropdownCard(card));
            dd.appendChild(row);
            if (this._coachDropdownObserver) this._coachDropdownObserver.observe(row);
        });
        this._bindCoachDropdown(dd, chip);
        dd.classList.remove('hidden');
        // Only a list taller than its room scrolls; otherwise a drag up is free to close it.
        dd.style.touchAction = dd.scrollHeight > dd.clientHeight + 1 ? 'pan-y' : 'none';
        chip.setAttribute('aria-expanded', 'true');
        this._coachDropdownOpen = true;
        this._setCoachDropdownActive(Math.max(0, cards.indexOf(current)));
        try { dd.focus({ preventScroll: true }); } catch (_) { /* no focus */ }
        this._voiceStepShownAt = performance.now();
        this._logSessionEvent('voice_step_viewed', { cards: cards.map((c) => c.id), preselected: current ? current.id : null, mode: 'change', via: 'dropdown' });
    }

    _setCoachDropdownActive(i) {
        const dd = document.getElementById('coachDropdown');
        if (!dd) return;
        const rows = [...dd.querySelectorAll('.coach-dd-row')];
        if (!rows.length) return;
        const at = Math.max(0, Math.min(rows.length - 1, i));
        this._coachDropdownActive = at;
        rows.forEach((r, k) => r.classList.toggle('active', k === at));
        dd.setAttribute('aria-activedescendant', rows[at].id);
        rows[at].scrollIntoView({ block: 'nearest' });
    }

    _bindCoachDropdown(dd, chip) {
        if (dd._bound) return;
        dd._bound = true;
        // Outside: a tap anywhere but the list and the chip (the chip toggles).
        document.addEventListener('pointerdown', (e) => {
            if (!this._coachDropdownOpen) return;
            if (dd.contains(e.target) || chip.contains(e.target)) return;
            this._closeCoachDropdown('outside');
        }, true);
        dd.addEventListener('keydown', (e) => {
            if (!this._coachDropdownOpen) return;
            const n = dd.querySelectorAll('.coach-dd-row').length;
            if (e.key === 'ArrowDown') { e.preventDefault(); this._setCoachDropdownActive((this._coachDropdownActive + 1) % n); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); this._setCoachDropdownActive((this._coachDropdownActive - 1 + n) % n); }
            else if (e.key === 'Home') { e.preventDefault(); this._setCoachDropdownActive(0); }
            else if (e.key === 'End') { e.preventDefault(); this._setCoachDropdownActive(n - 1); }
            else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const card = (this._voiceCards || [])[this._coachDropdownActive]; if (card) this._pickDropdownCard(card); }
            else if (e.key === 'Escape') { e.preventDefault(); this._closeCoachDropdown('escape'); }
            else if (e.key === 'Tab') this._closeCoachDropdown('tab');
        });
        // A drag up (touch) closes it — the list's own way out, like the
        // bottom sheet's drag down. A list that scrolls only closes from its end.
        let drag = null;
        dd.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse') return;
            drag = { id: e.pointerId, x: e.clientX, y: e.clientY, atEnd: dd.scrollTop + dd.clientHeight >= dd.scrollHeight - 1 };
        });
        const end = (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
            const up = e.type === 'pointerup' && drag.atEnd && dy < -40 && Math.abs(dy) > Math.abs(dx) * 1.5;
            drag = null;
            if (!up) return;
            // The release is not a tap on the row it ends on.
            const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
            dd.addEventListener('click', swallow, { capture: true, once: true });
            setTimeout(() => dd.removeEventListener('click', swallow, { capture: true }), 0);
            this._closeCoachDropdown('drag');
        };
        dd.addEventListener('pointerup', end);
        dd.addEventListener('pointercancel', end);
    }

    _previewDropdownCard(card, row) {
        this._showPreviewPlaying(row, this.playCoachPreview({ companionId: card.id, openaiVoice: card.voice, coachName: card.name, text: this._cardPreviewText(card) }));
        this._logSessionEvent('voice_previewed', { card: card.id, voice: card.voice, via: 'dropdown' });
    }

    _pickDropdownCard(card) {
        this._closeCoachDropdown(null);
        // Always a change from the chip — never the first call's step (which
        // starts the call): set here, not only when the list opened.
        this._voiceStepMode = 'change';
        const done = this._finishVoiceStep(card, 'dropdown');
        // The face and name show at once; the voice follows with the new session.
        setTimeout(() => this._updateCoachChip(), 0);
        return done;
    }

    // via: why it closed without a pick (outside, escape, drag, chip, tab);
    // null when a row was picked.
    _closeCoachDropdown(via) {
        if (!this._coachDropdownOpen) return;
        this._coachDropdownOpen = false;
        const dd = document.getElementById('coachDropdown');
        const chip = document.getElementById('coachChip');
        const hadFocus = dd && dd.contains(document.activeElement);
        if (dd) { dd.classList.add('hidden'); dd.removeAttribute('aria-activedescendant'); }
        if (chip) chip.setAttribute('aria-expanded', 'false');
        if (this._coachDropdownObserver) { this._coachDropdownObserver.disconnect(); this._coachDropdownObserver = null; }
        this.stopActivePreview && this.stopActivePreview({ clearPreview: true });
        if (hadFocus && chip) { try { chip.focus({ preventScroll: true }); } catch (_) { /* no focus */ } }
        if (via) { this._voiceStepMode = 'change'; this._finishVoiceStep(null, via); }
    }

    // Old builds kept renames on the device (ERICA_COACH_NAME_<id>). Signed-in:
    // moved to the account once; guests: removed (nothing on their device).
    _migrateLegacyNames(signedIn) {
        try {
            const moved = {};
            for (let i = window.localStorage.length - 1; i >= 0; i--) {
                const k = window.localStorage.key(i);
                if (!k || !k.startsWith('ERICA_COACH_NAME_')) continue;
                const v = window.localStorage.getItem(k);
                const cid = (this.voiceProfilesArray || []).find((p) => String(p.companionId || p.id || '').toLowerCase() === k.slice('ERICA_COACH_NAME_'.length));
                if (signedIn && v && v.toLowerCase() !== 'coach' && cid) moved[cid.companionId || cid.id] = v;
                window.localStorage.removeItem(k);
            }
            if (signedIn && Object.keys(moved).length) {
                const have = (this._coachSettings && this._coachSettings.settings && this._coachSettings.settings.customNames) || {};
                const add = Object.fromEntries(Object.entries(moved).filter(([cid]) => !have[cid]));
                if (Object.keys(add).length) this._saveCoachSettings({ customNames: add }, 'menu');
            }
        } catch (_) { /* no storage */ }
    }

    _noteVisitPage(url) {
        let page = null;
        try { const u = new URL(String(url)); page = u.origin + u.pathname; } catch (_) { return; }
        if (!page || this._visitPageLogged === page) return;
        this._visitPageLogged = page;
        this._logSessionEvent('visit_context', { hostPage: page });
    }

    _postTurnRevision(message, st) {
        const text = String(message.text || '').trim();
        st.text = text;
        if (!this.sessionId) return;
        fetch(this.apiUrl('/api/session-log'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: this.sessionId, kind: 'turn_revised', meta: { messageId: message.id, text } }),
            keepalive: true
        }).catch(() => { /* the original turn is already logged */ });
    }

    // ------------------------------------------------------------------
    // Silent calls (#32).
    //
    // 1) GPT-Live one-shots (the opening line): speakOneShot() waits for
    //    the response it asked for to START. Realtime resolves that on its
    //    own response.created; on Live the backend's response.created comes
    //    wrapped in response.event and nothing resolved it, so every Live
    //    opening line waited out the 15 s timeout — and a call started from
    //    a cold page (no pre-connect, #25) attached the mic only after it:
    //    ~23 s of dead air, measured on staging. Observed from the
    //    response.event case.
    //
    // 2) The alarm: 20 s after a call starts with no word from Erica or the
    //    user, say so loudly (console.error) and log a `silent_call` event
    //    with the connection state, so the Studio can count them instead of
    //    a user sitting in silence unnoticed.
    // ------------------------------------------------------------------

    _liveOneShotObserve(inner) {
        const os = this._oneShot;
        if (!os || !os.active || !inner) return;
        const id = inner.response && inner.response.id;
        if (inner.type === 'response.created' && !os.responseId && id) {
            os.responseId = id;
            if (os._resolveStarted && !os._startedResolved) {
                os._startedResolved = true;
                os._resolveStarted(true);
            }
        } else if ((inner.type === 'response.completed' || inner.type === 'response.failed' || inner.type === 'response.cancelled' || inner.type === 'response.incomplete')
            && id && os.responseId === id) {
            this._endOneShot({ responseId: id });
        }
    }

    _silentCallArm(reason) {
        if (this._silentCall && this._silentCall.timer) return;
        const st = this._silentCall = { armedAt: Date.now(), reason, timer: null };
        st.timer = setTimeout(() => { this._silentCallCheck(); }, 20000);
    }

    _silentCallDisarm() {
        const st = this._silentCall;
        if (st && st.timer) { clearTimeout(st.timer); st.timer = null; }
    }

    // Any spoken word in the call — Erica's or the user's — is a sign of
    // life. Text that arrives before the mic is on (the delegated greeting
    // on Live) is not: the person in the call hears nothing yet.
    _silentCallSawLife(role, id) {
        const st = this._silentCall;
        if (!st || !st.timer || !this.isRecording) return;
        if (role === 'bot' && String(id || '').startsWith('live-deleg-')) return;
        clearTimeout(st.timer);
        st.timer = null;
        st.firstLifeMs = Date.now() - st.armedAt;
    }

    async _silentCallCheck() {
        const st = this._silentCall;
        if (!st) return;
        st.timer = null;
        const pc = this.pc;
        let outboundPackets = null;
        try {
            const stats = pc ? await pc.getStats() : null;
            if (stats) stats.forEach((r) => { if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) outboundPackets = r.packetsSent; });
        } catch (_) { /* stats unavailable */ }
        const track = this.localStream && this.localStream.getAudioTracks ? this.localStream.getAudioTracks()[0] : null;
        const meta = {
            voiceMode: this.voiceApiMode || null,
            reason: st.reason,
            msSinceStart: Date.now() - st.armedAt,
            isConnected: !!this.isConnected,
            isConnecting: !!this.isConnecting,
            isRecording: !!this.isRecording,
            pc: pc ? pc.connectionState : null,
            ice: pc ? pc.iceConnectionState : null,
            dataChannel: this.dataChannel ? this.dataChannel.readyState : null,
            outboundPackets,
            micTrack: track ? track.readyState : null,
            senderHasTrack: !!(this.audioSender && this.audioSender.track),
            oneShotPending: !!(this._oneShot && this._oneShot.active && !this._oneShot._startedResolved),
        };
        console.error('[Erica] 🔇 SILENT CALL — 20 s into the call, no word from Erica or the user:', meta);
        if (!this.sessionId) return;
        try {
            fetch(this.apiUrl('/api/session-log'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: this.sessionId, kind: 'event', name: 'silent_call', meta }),
                keepalive: true
            }).catch(() => { /* the console line above is the loud part */ });
        } catch (_) { /* best effort */ }
    }

    // One event on this visit's Studio timeline. Best effort, never blocks.
    // ---- The open turn (lib/turnWatch.js; Varsha's stall, 2026-10-14) -------
    // A turn sent into a dying session was never asked again; a chat tab
    // rebuilt its session every ~39 s; a content close was replayed 24 times
    // in 5 min; and a thinking turn looked the same as a dead one.

    _turns() {
        if (this._turnWatch) return this._turnWatch;
        const lib = window.turnWatch;
        if (!lib) {
            console.error('[Erica] lib/turnWatch.js not loaded — no thinking indicator, no turn recovery');
            const none = () => {};
            this._turnWatch = {
                queue: none, send: none, toolStart: () => false, toolEnd: none, output: none, fail: () => null,
                connectFailed: () => null, retry: () => false, reset: none, sessionStarted: () => [],
                isOpen: () => false, openIds: () => [], turnId: () => null,
                view: () => ({ state: 'idle', dots: false, label: null, failed: null }),
                hardSignal: ({ inCall }) => ({ action: inCall ? 'resume-call' : 'standby', turnId: null }),
            };
            return this._turnWatch;
        }
        this._turnWatch = lib.createTurnWatch({
            coachName: () => this._coachName(),
            onChange: (view) => {
                const ui = window.uiLayout;
                if (ui && typeof ui.renderTurnIndicator === 'function') ui.renderTurnIndicator(this, view);
            },
            onFail: (record) => this._onTurnFailed(record),
            onEvent: (name, meta) => this._logSessionEvent(name, meta),
        });
        return this._turnWatch;
    }

    _turnOpen() {
        return this._turns().isOpen();
    }

    _turnLimits() {
        return (window.turnWatch && window.turnWatch.LIMITS) || { toolMs: 20000, deepThinkMs: 30000, connectMs: 12000, resendDelayMs: 500, callReconnects: 3, callReconnectWindowMs: 120000, callReconnectDelaysMs: [1500, 5000, 15000] };
    }

    _coachName() {
        const eff = typeof this.getEffectiveVoiceProfile === 'function' ? this.getEffectiveVoiceProfile() : null;
        return (eff && eff.character) || (this.currentVoiceProfile && this.currentVoiceProfile.character) || 'Erica';
    }

    // REG-16 (QA retest, 10 Nov 2026): a GPT-Live session gets its
    // instructions, tools and history from the session.update that
    // configureLiveSession() sends on session.started. WebRTC "connected"
    // (isConnected) and the open data channel come earlier, and a user turn
    // sent in that window was answered by a model with none of it (invented
    // links, no courses, no page, no crisis rules). User turns wait for this.
    _sessionReadyForTurns() {
        if (!this._channelOpen()) return false;
        return this.voiceApiMode !== 'live' || (!!this.pc && this._liveConfiguredFor === this.pc);
    }

    _channelOpen() {
        return !!(this.isConnected && this.dataChannel && this.dataChannel.readyState === 'open');
    }

    // A chat (not a call) GPT-Live session older than a few seconds, with no
    // turn open on it. Staging, 3 Nov 2026: a send into a ~30 s old session
    // expired at once and its one recovery ran out before the answer.
    _staleTextSession() {
        if (this.voiceApiMode !== 'live' || this._inCall() || !this._channelOpen()) return false;
        if (this._turns().isOpen() || !this._liveSessionStartedAt) return false;
        return Date.now() - this._liveSessionStartedAt > 6000;
    }

    // A fetch that gives up: a tool or a session create that hangs left the
    // turn waiting (a tool, every later turn too: held behind it). The error
    // names what timed out; callers turn it into a tool error output or a
    // failed connect.
    _fetchWithTimeout(url, options = {}, ms = 20000, label = 'request') {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ms);
        return fetch(url, { ...options, signal: controller.signal })
            .catch((error) => {
                if (controller.signal.aborted) throw new Error(`${label} timed out after ${Math.round(ms / 1000)} s`);
                throw error;
            })
            .finally(() => clearTimeout(timer));
    }

    // Every way a model session ends lands here, once per connection:
    // session.closed (any reason), the data channel closing, the peer
    // connection disconnected/failed. The session is dead, so it is torn down
    // now (a send into it would vanish), then the turn watch decides: an open
    // turn gets one fresh session that re-sends it, and a chat with nothing
    // open goes to standby (the next send reconnects). A call reconnects as
    // before whatever happened to a turn typed into it: its unanswered
    // messages go again on the call's next session (_resendOpenTurns), a
    // failed one shows Try again under a call that goes on.
    _onSessionEnd(cause, { reason = null, pc = this.pc } = {}) {
        if (!pc || pc !== this.pc) return;
        const content = cause === 'session_closed' && reason === 'content';
        const inCall = this._inCall();
        const fullCause = reason ? `${cause}:${reason}` : cause;
        console.warn(`[Erica] Session ended (${fullCause})${inCall ? ' in a call' : ''}${this._turns().isOpen() ? ' with a turn waiting' : ''}`);
        this.isConnected = false;
        // Metering: this connection's usage ends here.
        try { this._flushUsageOnDisconnect('reconnect'); } catch (_) {}
        // A call keeps its mic for the reconnect, unless the content filter
        // ended it.
        const keepMic = inCall && !content && !!this.localStream;
        try { this._teardownWebRTCOnly({ keepMic }); } catch (_) {}
        if (content) this._onContentClose(inCall);
        const decision = this._turns().hardSignal({ cause: fullCause, inCall: inCall && !content, cut: !!this._liveCut });
        if (inCall && !content) this._autoReconnectCall();
        else if (decision.action === 'recover') this._recoverTurn();
        else this._enterStandby();
    }

    // A call is on (or connecting for one): a drop reconnects, the mic stays.
    _inCall() {
        return !!(this.isRecording || this._connectForCall);
    }

    // TT-2233, text chat: the backend has taken (session.delegation.created)
    // or answered (its text) the message sent last. The voice layer's words
    // for that message are then not a reply of their own.
    _liveBackendAnswering() {
        return !!this._liveBackendAt && this._liveBackendAt >= (this._liveAskedAt || 0);
    }

    // GPT-Live's safety filter closed the session ('content'). What tripped
    // it is what session.input carried (staging probe, 2026-10-28), so
    // nothing that is in the window now goes into a session.input again —
    // after a coach switch or a reload too; the backend still gets it as
    // items. The static safety card shows (once per conversation), and a call
    // ends to text standby instead of reconnecting into the same history.
    _onContentClose(inCall) {
        const lib = window.turnWatch;
        const keys = lib ? this._historyWindow({ includeOpen: true }).map((t) => lib.messageKey(t)) : [];
        const prior = this._contentClosed || { keys: [], count: 0 };
        this._contentClosed = { keys: [...new Set([...prior.keys, ...keys])].slice(-60), at: Date.now(), count: (prior.count || 0) + 1 };
        console.error(`[Erica][Live] 🛑 session closed by the safety filter — ${keys.length} message(s) in the window stay out of every later session.input`);
        if (inCall) {
            this._connectForCall = false;
            if (this.isRecording) this.stopRecording();
            const ui = window.uiLayout;
            if (ui && typeof ui.showCallEnded === 'function') ui.showCallEnded(this, 'content');
        }
        this._showSafetyCard('content_close');
        this.saveCurrentState(this.isRecording ? 'call' : 'chat');
    }

    // The one fresh session for the open turn; its unanswered messages go out
    // again once it starts (_resendOpenTurns).
    async _recoverTurn() {
        if (this._liveCut) { this._turns().fail('cut'); return; }
        const ui = window.uiLayout;
        if (ui && typeof ui.updateStatusDot === 'function') ui.updateStatusDot(this, 'connecting');
        // A session can die ~0.2 s after it starts, while its connect() is
        // still unwinding.
        for (let i = 0; this.isConnecting && i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 250));
        if (!this._turns().isOpen() || this.isConnected || this.isConnecting) return;
        console.log('[Erica] Recovering the waiting turn on a fresh session');
        this._reconnectKind = 'recover';
        await this.connect({ skipOpeningLine: true });
        this._reconnectKind = null;
    }

    // A call that dropped reconnects on its own, keeping the mic: at most
    // LIMITS.callReconnects times in callReconnectWindowMs, then one more
    // drop ends the call (_endDroppingCall). A close that repeated at
    // creation looped ~17 billed sessions a minute. Not after a cost cut
    // (#40): that waits for the person's tap.
    // A drop while a reconnect is on its way is not lost: when that
    // connect() finishes without a session, the call tries again inside the
    // same cap (_afterAutoReconnect).
    // The attempts in a window are spaced out (LIMITS.callReconnectDelaysMs:
    // 1.5 s, 5 s, 15 s), so a few seconds without a network (a Wi-Fi to
    // cellular handoff, where every create fails at once) does not use up
    // the cap before the network is back.
    _autoReconnectCall() {
        if (this._liveCut) { this._enterStandby(); return; }
        if (this._autoReconnecting) return;
        const limits = this._turnLimits();
        const now = Date.now();
        this._callReconnects = (this._callReconnects || []).filter((at) => now - at < limits.callReconnectWindowMs);
        if (this._callReconnects.length >= limits.callReconnects) { this._endDroppingCall(this._callReconnects.length, limits); return; }
        this._callReconnects.push(now);
        const delays = limits.callReconnectDelaysMs || [1500];
        const delay = delays[Math.min(this._callReconnects.length, delays.length) - 1];
        this._autoReconnecting = true;
        console.log(`[Erica] WebRTC dropped — auto-reconnecting silently in ${delay / 1000} s (attempt ${this._callReconnects.length} of ${limits.callReconnects})...`);
        if (window.uiLayout && typeof window.uiLayout.updateStatusDot === 'function') {
            window.uiLayout.updateStatusDot(this, 'connecting');
        }
        setTimeout(async () => {
            // A session can die while its connect() is still unwinding;
            // the call may have been hung up meanwhile.
            for (let i = 0; this.isConnecting && i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 250));
            // A cut meanwhile (#40) has its own notice and standby.
            if (this._liveCut) { this._autoReconnecting = false; return; }
            // Whether a session came up, not isConnected: a connect of the
            // person's own that failed meanwhile (a message typed into the
            // call) left the truthy 'connecting' behind, and the attempt was
            // skipped with the call frozen. One still in flight is followed
            // up when it ends (connect()'s finally).
            const underway = this._sessionUnderway();
            if (underway || this.isConnecting || !this._inCall()) {
                this._autoReconnecting = false;
                // Hung up, nothing on its way: the person is in chat now. A
                // message typed into the call that still waits gets the
                // chat's one fresh session; otherwise standby.
                if (!underway && !this.isConnecting) {
                    if (this._turns().isOpen()) this._recoverTurn();
                    else this._enterStandby();
                }
                return;
            }
            this.isConnected = false;
            this._reconnectKind = 'auto';
            this.connect({ skipOpeningLine: true })
                .then(() => {
                    // connect() reports failure by not connecting, not by
                    // throwing.
                    if (this._sessionUnderway()) console.log('[Erica] Auto-reconnect successful');
                    else console.warn('[Erica] Auto-reconnect did not reconnect' + (this._liveCut ? ' — the server ended this Live connection (' + this._liveCut.reason + ')' : ''));
                    this._autoReconnecting = false;
                    this._reconnectKind = null;
                    this._afterAutoReconnect();
                })
                .catch(err => {
                    console.warn('[Erica] Auto-reconnect failed:', err?.message || err);
                    this._autoReconnecting = false;
                    this._reconnectKind = null;
                    // Only now show disconnected if reconnect failed
                    this.updateStatus(false);
                    if (this.callButton) this.callButton.disabled = true;
                    if (this.connectButton) {
                        this.connectButton.disabled = false;
                        this.connectButton.textContent = 'Reconnect';
                    }
                    this._afterAutoReconnect();
                });
        }, delay);
    }

    // An automatic reconnect's connect() finished. Without a session (it
    // ended while connect() was still unwinding: a close 0-1 s after
    // session.started, as Varsha's were; or the create failed or timed
    // out), a call that is still on tries again, counted by the cap, so it
    // ends reconnected or in "Call ended — tap to resume", never frozen with
    // the mic held and no session. A server cut (#40) is shown by _cutLive,
    // which runs once connect() has unwound: no attempt over it.
    _afterAutoReconnect() {
        if (this.isConnecting || this._sessionUnderway()) return;
        // No session is coming on this connection.
        this.isConnected = false;
        setTimeout(() => {
            if (this._liveCut || this.isConnected || this.isConnecting || this._autoReconnecting) return;
            if (this._inCall()) { this._autoReconnectCall(); return; }
            // Hung up meanwhile: as on page load, the next tap or send connects.
            this._enterStandby();
        }, 0);
    }

    // The session is up, or its connection is still coming up (ICE slower
    // than connect()'s 1 s wait): that connection's own state change decides.
    _sessionUnderway() {
        if (this.isConnected === true) return true;
        const pc = this.pc;
        return !!(pc && pc.remoteDescription && !['failed', 'disconnected', 'closed'].includes(pc.connectionState));
    }

    // The call kept dropping: it ends to text standby ("Call ended — tap to
    // resume"), the mic released. A turn typed into it fails visibly (no
    // session is coming for it); the person's tap starts a fresh budget.
    _endDroppingCall(reconnects, limits) {
        const windowS = Math.round(limits.callReconnectWindowMs / 1000);
        console.error(`[Erica] 📵 call ended — the connection dropped again after ${reconnects} automatic reconnects in ${windowS} s`);
        this._logSessionEvent('call_reconnect_capped', { reconnects, windowS });
        this._connectForCall = false;
        if (this.isRecording) this.stopRecording();
        this._turns().fail('call_dropped');
        this._enterStandby();
        const ui = window.uiLayout;
        if (ui && typeof ui.showCallEnded === 'function') ui.showCallEnded(this, 'dropped');
    }

    // Standby, as on page load: the composer and the call button work and
    // connect on demand; nothing is open, nothing is billed.
    _enterStandby() {
        this._liveStandby = true;
        this.isConnected = false;
        if (this.textInput) this.textInput.disabled = false;
        if (this.callButton) this.callButton.disabled = false;
        if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');
        if (typeof this.updateTextButtonVisibility === 'function') this.updateTextButtonVisibility();
        if (typeof this.hideLoader === 'function') this.hideLoader();
        const ui = window.uiLayout;
        if (ui && typeof ui.updateStatusDot === 'function') ui.updateStatusDot(this, 'standby');
        this._postConnectionState();
        // Standby takes a message: the app may send (after a disconnect() too).
        this._reportBridgeReady(true);
    }

    // A session is up (after the history went in): the open turn's
    // unanswered messages that it has not seen go out again, once, in order,
    // with one response.create. Never as new bubbles or new Studio turns.
    _resendOpenTurns() {
        const seq = this._sessionSeq;
        const resend = this._turns().sessionStarted(seq);
        if (!resend.length) return 0;
        setTimeout(() => {
            // That session died meanwhile: the turn watch already has it.
            if (seq !== this._sessionSeq || !this._sessionReadyForTurns()) return;
            resend.forEach((entry) => this._sendUserItem(entry.message));
            // In a call she may be mid-utterance (Try again with the channel
            // open): what she says from her next word is a reply that began
            // after the re-send, as for a typed message (sendTextMessage).
            this._liveSplitUtteranceTurn();
            this._requestResponse('re-sent turn');
            console.log(`[Erica] ↻ re-sent ${resend.length} unanswered message(s) and one response.create on the new session`);
        }, this._turnLimits().resendDelayMs);
        return resend.length;
    }

    // The turn could not be answered: say so, with Try again. The connection
    // is closed first, so a late answer cannot also arrive. A call keeps its
    // connection (the turn was typed into it), and one that dropped is
    // reconnecting: no standby under it.
    // No safety card here: a transport failure is not a crisis (text-only
    // Live sessions expire ~29 s after they start, so a slow turn fails on
    // its own); the card is for a content close (_onContentClose).
    _onTurnFailed(record) {
        const inCall = this._inCall();
        if (this.pc && !inCall) {
            if (this.voiceApiMode === 'live' && this.dataChannel && this.dataChannel.readyState === 'open') {
                try { this.dataChannel.send(JSON.stringify({ type: 'session.close' })); } catch (_) {}
            }
            try { this._flushUsageOnDisconnect('disconnect'); } catch (_) {}
            try { this._teardownWebRTCOnly(); } catch (_) {}
        }
        if (!this.pc && !inCall) this._enterStandby();
        const ui = window.uiLayout;
        if (ui && typeof ui.showTurnFailed === 'function') {
            ui.showTurnFailed(this, {
                text: record.partial ? 'The reply was cut off.' : `${this._coachName()} couldn’t answer this.`,
                onRetry: () => this._retryTurn(),
            });
        }
        console.error(`[Erica] ❌ turn ${record.turnId} not answered (${record.cause}${record.partial ? ', reply cut off' : ''}) after ${record.attempts} recovery session(s)`);
    }

    // 'Try again': the person asking, so an ordinary reconnect ('user'); its
    // session re-sends the unanswered messages.
    _retryTurn() {
        const ui = window.uiLayout;
        if (ui && typeof ui.clearTurnFailed === 'function') ui.clearTurnFailed(this);
        if (!this._turns().retry()) return;
        // An open session re-sends now; a Live one not configured yet does it
        // on session.started (REG-16).
        if (this._channelOpen()) { if (this._sessionReadyForTurns()) this._resendOpenTurns(); return; }
        this.isConnected = false;
        // A session on its way (a connect, a call's reconnect) re-sends it
        // when it starts.
        if (this.isConnecting || this._autoReconnecting) return;
        this.connect({ skipOpeningLine: true })
            .then(() => this._sendPendingTextMessage())
            .catch((e) => console.error('[Erica] Try again: reconnect error:', e));
    }

    // The static safety card: on a GPT-Live content close (the safety
    // filter), once per conversation, never removed. Its copy is the site's
    // own crisis guidance (lib/turnWatch.js); no model, no network.
    _showSafetyCard(trigger) {
        if (this._safetyCard) return false;
        this._safetyCard = { trigger, at: Date.now() };
        this._renderSafetyCard(this._safetyCard.at);
        this._logSessionEvent('safety_fallback_shown', { turnId: this._turns().turnId(), trigger });
        console.warn(`[Erica] 🛟 safety card shown (${trigger})`);
        this.saveCurrentState(this.isRecording ? 'call' : 'chat');
        return true;
    }

    _renderSafetyCard(timestamp) {
        const lib = window.turnWatch;
        const ui = window.uiLayout;
        if (!lib || !ui || typeof ui.showSafetyCard !== 'function') {
            console.error('[Erica] safety card NOT shown — lib/turnWatch.js or uiLayout.js missing');
            return;
        }
        ui.showSafetyCard(this, lib.safetyCardContent({ inApp: this._inNativeApp() }), { timestamp });
    }

    // After a reload: back where it was in the transcript (its timestamp).
    _restoreSafetyCard() {
        if (this._safetyCard && this._safetyCard.at) this._renderSafetyCard(this._safetyCard.at);
    }

    // The My Talents app (no caller, or caller=app, or a native bridge) gets
    // no link: its webview has no defined way to open one.
    _inNativeApp() {
        let caller = 'app';
        try { caller = new URLSearchParams(window.location.search).get('caller') || 'app'; } catch (_) { /* default */ }
        const hasBridge = !!(window.JSInterface || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ericaMessage));
        return window.turnWatch ? window.turnWatch.isNativeApp({ caller, hasBridge }) : true;
    }

    _logSessionEvent(name, meta) {
        if (!this.sessionId) return;
        try {
            fetch(this.apiUrl('/api/session-log'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: this.sessionId, kind: 'event', name, meta }),
                keepalive: true
            }).catch(() => { /* observability only */ });
        } catch (_) { /* best effort */ }
    }

    handleLiveMessage(message) {
        switch (message.type) {
            case 'session.started':
                console.log('[Erica][Live] session.started', message.session?.id);
                this._captureLiveSessionModels(message.session);
                this._resetLiveTurnGate();
                // A Live session that gets no audio expires within ~30 s (#40):
                // a closed speech gate gives it some now, not before it exists.
                if (this._gate && this._gate.state === 'on') this._speechGateBlip(this._gate, 'a new Live session expires within ~30 s if no audio reaches it');
                this._liveSessionStartedAt = Date.now();
                this._liveConfiguredFor = null;
                this.configureLiveSession();
                if (typeof this.hideLoader === 'function') this.hideLoader();
                if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');
                if (!this.isConnected) {
                    this.isConnected = true;
                    this.updateStatus(true);
                    if (this.textInput) this.textInput.disabled = false;
                    this.updateTextButtonVisibility();
                }
                this.startSessionInactivityTimer();
                // After the history: the open turn's unanswered messages, then
                // anything queued.
                this._resendOpenTurns();
                this._sendPendingTextMessage();
                break;

            case 'session.usage.updated':
                // Cumulative seconds + context-window ratio, ~once a minute.
                this._recordLiveSeconds(message, 'session.usage.updated');
                break;

            // Live's end of a user turn (it sends no speech_started/stopped):
            // Erica is busy until she has answered (the speech gate, #40).
            case 'session.delegation.created': {
                const coach = this._gateCoach();
                if (coach) coach.delegation(Date.now());
                // The backend now answers the message just sent (_liveBackendAnswering).
                this._liveBackendAt = Date.now();
                break;
            }

            case 'session.closed':
                console.log('[Erica][Live] session.closed — final usage:', message.usage, 'reason:', message.reason);
                this._recordLiveSeconds(message, 'session.closed', { force: true });
                // Every close, with or without usage (a close without usage
                // left no trace): why, how old the session was, and whether a
                // turn was waiting on it.
                this._logSessionEvent('live_closed', { reason: message.reason || null, sessionAgeS: this._liveSessionStartedAt ? Math.round((Date.now() - this._liveSessionStartedAt) / 100) / 10 : null, turnOpen: this._turns().isOpen(), hadUsage: !!(message.usage && typeof message.usage.seconds === 'number'), inCall: !!this.isRecording });
                // It used to be billing only: the header said 'Connected' for
                // 7-9 s on a dead channel and sends went nowhere.
                this._onSessionEnd('session_closed', { reason: message.reason || null });
                break;

            case 'session.input_transcript.delta':
                if (typeof message.delta !== 'string') break;
                this._ungateLiveAudio('input_transcript');
                if (!this._liveUserItemId) this._liveUserItemId = `live-user-${Date.now()}`;
                this._liveUserTranscript = (this._liveUserTranscript || '') + message.delta;
                // Non-speech tags ([breath], [laughter]) never render, sync or
                // count; a transcript that is only tags shows no bubble at all.
                {
                    const shown = this._nonSpeechFiltered(this._liveUserTranscript, 'user');
                    if (shown) this.updateUserMessage(this._liveUserItemId, shown, false, Date.now());
                }
                clearTimeout(this._liveUserFinalizeTimer);
                this._liveUserFinalizeTimer = setTimeout(() => {
                    const shown = this._nonSpeechFiltered(this._liveUserTranscript, 'user', true);
                    if (shown) this.updateUserMessage(this._liveUserItemId, shown, true, Date.now());
                    this._liveUserItemId = null;
                    this._liveUserTranscript = '';
                }, 1500);
                break;

            case 'session.output_transcript.delta':
                if (typeof message.delta !== 'string') break;
                // What was said, and when: _scheduleLiveTextFallback checks
                // whether a backend answer was actually spoken.
                if (!this._liveSpoken) this._liveSpoken = [];
                this._liveSpoken.push({ at: Date.now(), text: message.delta });
                if (this._liveSpoken.length > 400) this._liveSpoken.splice(0, this._liveSpoken.length - 400);
                this._ungateLiveAudio('output_transcript');
                // TT-2233: in a text chat nobody hears the voice layer, and
                // the backend's answer is the reply. Her words (a paraphrase,
                // a cut-off sentence, "Mm-hmm.") used to render as a bubble of
                // their own next to it, and upsertMessage never merged the two
                // (live-bot-* against live-deleg-*). They are held, and the
                // finalizer below decides: dropped if the backend answers,
                // rendered if she was the only one to answer. A call is as
                // before. Decided once per utterance.
                const heldChat = this._liveBotItemId ? !!this._liveBotHeld : !this._inCall();
                if (!heldChat && typeof this.hideLoader === 'function') this.hideLoader();
                if (!this._liveBotItemId) {
                    this._liveBotItemId = `live-bot-${Date.now()}`;
                    this._liveBotHeld = heldChat;
                    this._liveBotTurnKey = this._liveBotItemId;
                    // A new utterance (not the continuation of one already playing).
                    if (!this._liveUtteranceStarts) this._liveUtteranceStarts = [];
                    this._liveUtteranceStarts.push(Date.now());
                    if (this._liveUtteranceStarts.length > 100) this._liveUtteranceStarts.shift();
                } else if (this._liveBotTurnSplit) {
                    // A typed message reached the model during this utterance:
                    // from this word on it is a new reply for the turn watch
                    // (_liveSplitUtteranceTurn), in the same bubble.
                    this._liveBotTurnKey = `${this._liveBotItemId}@${Date.now()}`;
                }
                this._liveBotTurnSplit = false;
                this._liveBotTranscript = (this._liveBotTranscript || '') + message.delta;
                {
                    const shown = this._nonSpeechFiltered(this._liveBotTranscript, 'coach');
                    if (this._liveBotHeld) {
                        // Held: a reply has started for the turn watch (a session
                        // that dies now cuts it off), but the dots stay until
                        // something shows.
                        if (shown) this._turns().output({ key: this._liveBotTurnKey, final: false, held: true });
                    } else if (shown) this.updateBotMessage(this._liveBotItemId, shown, false, Date.now(), { turnKey: this._liveBotTurnKey, voiceLayer: true });
                }
                clearTimeout(this._liveBotFinalizeTimer);
                this._liveBotFinalizeTimer = setTimeout(() => {
                    const shown = this._nonSpeechFiltered(this._liveBotTranscript, 'coach', true);
                    if (shown && this._liveBotHeld && !this._inCall() && this._liveBackendAnswering()) {
                        // Not silent: the backend's answer is the reply.
                        console.log('[Erica][Live] voice-layer words held back, backend answers:', shown.slice(0, 160));
                    } else if (shown) this.updateBotMessage(this._liveBotItemId, shown, true, Date.now(), { turnKey: this._liveBotTurnKey, voiceLayer: true });
                    this._liveBotItemId = null;
                    this._liveBotHeld = false;
                    this._liveBotTurnKey = null;
                    this._liveBotTurnSplit = false;
                    this._liveBotTranscript = '';
                }, 1500);
                break;

            // Delegated backend (Responses) work arrives wrapped in an outer
            // envelope. Dispatch on the NESTED event's type, not this outer
            // one — per "Handle Responses delegation" in the delegation-and-
            // tools guide, response.* here is never an unwrapped Responses
            // event.
            case 'response.event': {
                const inner = message.event;
                if (!inner) break;
                // The opening line (speakOneShot) waits for its response to start (#32).
                this._liveOneShotObserve(inner);
                // The backend is still working on the turn: the speech gate stays open (#40).
                { const coach = this._gateCoach(); if (coach) coach.backend(Date.now()); }
                // Erica's reasoning (#24): collected per delegation for the
                // Studio; never rendered, never printed.
                const reasoning = this._liveReasoningLog().observe(inner, message.delegation_id || null);
                if (inner.type === 'response.completed') this._recordLiveBackendUsage(inner, message.delegation_id || null);
                this._onLiveResponseEvent(inner, message.delegation_id || null);
                // When each delegation began: the voice layer may start saying
                // the answer (from a tool result) before the backend's text.
                if (message.delegation_id) {
                    if (!this._liveDelegationStartedAt) this._liveDelegationStartedAt = new Map();
                    if (!this._liveDelegationStartedAt.has(message.delegation_id)) {
                        this._liveDelegationStartedAt.set(message.delegation_id, Date.now());
                        if (this._liveDelegationStartedAt.size > 50) this._liveDelegationStartedAt.delete(this._liveDelegationStartedAt.keys().next().value);
                    }
                }
                // When the backend began its latest response in this
                // delegation: that reply answers only the messages it had by
                // then (lib/turnWatch.js output).
                if (inner.type === 'response.created') {
                    if (!this._liveReplyStartedAt) this._liveReplyStartedAt = new Map();
                    this._liveReplyStartedAt.delete(message.delegation_id || '');
                    this._liveReplyStartedAt.set(message.delegation_id || '', Date.now());
                    if (this._liveReplyStartedAt.size > 50) this._liveReplyStartedAt.delete(this._liveReplyStartedAt.keys().next().value);
                }

                // Delegated (backend) text. Kept in its own accumulator, not
                // the voice transcript's: in a real call GPT-Live speaks a
                // filler ("Sure, I can do that.") while the backend works,
                // so the two streams interleave in the same turn — sharing
                // state split the filler into two bubbles and duplicated
                // the answer. In call mode the spoken transcript IS the
                // reply (Responses delegation hands the result to the voice
                // layer, which says it), so the backend text is only logged.
                // Outside call mode Live emits no audio at all, so the
                // backend text is the only reply and must render. In call
                // mode it renders too if the voice layer never says it
                // (_scheduleLiveTextFallback).
                if (reasoning.reasoning) {
                    // Reasoning summary parts: in the session log, not the console.
                } else if (inner.type === 'response.output_text.delta' && typeof inner.delta === 'string') {
                    if (!this._liveDelegatedText) this._liveDelegatedFirstTextAt = Date.now();
                    this._liveDelegatedText = (this._liveDelegatedText || '') + inner.delta;
                    this._liveBackendAt = Date.now();
                    if (!this.isRecording) {
                        if (typeof this.hideLoader === 'function') this.hideLoader();
                        if (!this._liveDelegatedItemId) {
                            this._liveDelegatedItemId = `live-deleg-${Date.now()}`;
                            this._liveDelegatedStartedAt = this._liveReplyStartedAt?.get(message.delegation_id || '') ?? Date.now();
                        }
                        this.updateBotMessage(this._liveDelegatedItemId, this._liveDelegatedText, false, Date.now(), { replyStartedAt: this._liveDelegatedStartedAt });
                    }
                } else if (inner.type === 'response.output_text.done' || inner.type === 'response.completed') {
                    const text = this._liveDelegatedText || '';
                    if (this._liveDelegatedItemId) {
                        this.updateBotMessage(this._liveDelegatedItemId, text, true, Date.now(), { replyStartedAt: this._liveDelegatedStartedAt });
                    } else if (text.trim()) {
                        console.log('[Erica][Live] delegated text held (call mode — spoken transcript is the reply):', text.slice(0, 160));
                        this._scheduleLiveTextFallback(text, message.delegation_id || null, inner.response?.id || null,
                            this._liveDelegationStartedAt?.get(message.delegation_id) || this._liveDelegatedFirstTextAt || Date.now());
                    }
                    this._liveDelegatedItemId = null;
                    this._liveDelegatedText = '';
                    this._liveDelegatedFirstTextAt = null;
                } else if (inner.type === 'response.output_item.done') {
                    const item = inner.item;
                    if (item && item.type === 'function_call' && item.name && typeof item.arguments === 'string') {
                        let args = {};
                        try { args = JSON.parse(item.arguments); } catch (_) { /* leave {} */ }
                        console.log('[Erica][Live] 🔍 Function call detected:', item.name);
                        // Remembered for the 'error' case below — the field-repro
                        // bug (conversation dies right after a tool call submits
                        // its result) needs to know what was in flight when the
                        // error arrived, not just the error's own text.
                        this._lastLiveFunctionCall = {
                            name: item.name,
                            call_id: item.call_id,
                            delegation_id: message.delegation_id || null,
                            ts: Date.now()
                        };
                        this._trackLiveFunctionCall(item.call_id, item.name, message.delegation_id || null);
                        if (message.delegation_id) {
                            if (!this._liveDelegationToolAt) this._liveDelegationToolAt = new Map();
                            if (!this._liveDelegationToolAt.has(message.delegation_id)) this._liveDelegationToolAt.set(message.delegation_id, Date.now());
                            if (this._liveDelegationToolAt.size > 50) this._liveDelegationToolAt.delete(this._liveDelegationToolAt.keys().next().value);
                        }
                        this.executeFunction(item.name, args, item.call_id, message.delegation_id || null);
                    }
                } else {
                    // Anything not explicitly handled above (response.created,
                    // response.in_progress, content_part.added/.done,
                    // function_call_arguments.delta/.done, output_item.added
                    // other than reasoning, and any nested type OpenAI adds later) is expected and
                    // inert — logged so a genuinely new silent-drop is
                    // visible instead of invisible, per the text-rendering
                    // bug this same envelope hid for days.
                    console.log('[Erica][Live] response.event (unhandled inner):', inner.type, inner);
                }
                break;
            }

            // Temporary field-debug instrumentation (GPT-Live comparison
            // spike only) — surfaces the FULL error payload instead of
            // letting it fall into the default case, where devtools prints
            // a collapsed "Object" that's not copy-pasteable from a report.
            // Also keeps a small in-memory log (window.__ericaLiveErrors)
            // so whoever hits this can run
            // copy(JSON.stringify(window.__ericaLiveErrors, null, 2))
            // and paste the result back, no devtools tree-expanding needed.
            case 'error': {
                const ctx = this._lastLiveFunctionCall || null;
                const entry = {
                    time: new Date().toISOString(),
                    error: message.error,
                    event_id: message.event_id,
                    lastFunctionCall: ctx,
                    msSinceLastFunctionCall: ctx ? Date.now() - ctx.ts : null
                };
                console.error('[Erica][Live] ⚠️ ERROR EVENT (full):', JSON.stringify(entry, null, 2));
                // Logged, never a teardown on its own: OpenAI documents
                // moderation errors after which the session goes on, and a
                // fatal one is followed by session.closed (content_filter came
                // ~0.2 s before the 'content' close in the staging probe).
                this._logSessionEvent('live_error', { code: (message.error && (message.error.code || message.error.type)) || null, type: (message.error && message.error.type) || null, turnOpen: this._turns().isOpen() });
                if (!window.__ericaLiveErrors) window.__ericaLiveErrors = [];
                window.__ericaLiveErrors.push(entry);
                if (window.__ericaLiveErrors.length > 50) window.__ericaLiveErrors.shift();
                break;
            }

            default:
                // Not polished — everything else just logs for now so nothing
                // is silently dropped while comparing behavior against Realtime.
                console.log('[Erica][Live]', message.type, message);
        }
    }

    handleMessage(message) {
        switch (message.type) {
            case 'session.created':
            case 'session.updated':
                // Names the Realtime model actually serving this connection
                // (fixed at SDP time in server.js) — what usage gets priced as.
                this._captureRealtimeSessionModel(message);
                break;

            case 'input_audio_buffer.speech_started':
                // Capture the timestamp when user STARTS speaking
                // This is the correct moment to timestamp the message, not when transcript arrives
                this.userSpeechStartTime = Date.now();
                console.log('[Erica] Speech started, captured timestamp:', this.userSpeechStartTime);

                // ---- BARGE-IN ----
                // If Erica is currently producing a response (voice or text),
                // the user talking over her IS a barge-in — kill the active
                // response immediately so she stops mid-word, and mute the
                // remote audio so any already-buffered TTS doesn't keep
                // playing after the cancel lands. Previously this handler
                // only stamped a timestamp; the model kept talking through
                // the user's voice, which reads as "she doesn't listen".
                if (this._activeResponseId || (this.pendingResponses && this.pendingResponses.size > 0)) {
                    try {
                        console.log('[Erica] 🛑 Barge-in — cancelling active response(s)');
                        this.cancelActiveResponses();
                    } catch (e) {
                        console.warn('[Erica] barge-in cancel failed:', e);
                    }
                    try {
                        if (this.remoteAudio) {
                            this.remoteAudio.muted = true;
                            // Un-mute a second later once the cancel has
                            // propagated and any late audio frames flushed.
                            if (this._bargeInUnmuteTimer) clearTimeout(this._bargeInUnmuteTimer);
                            this._bargeInUnmuteTimer = setTimeout(() => {
                                try {
                                    if (this.remoteAudio && !this.callModeManuallyMuted) {
                                        this.remoteAudio.muted = false;
                                    }
                                } catch (_) {}
                            }, 900);
                        }
                    } catch (e) {
                        console.warn('[Erica] barge-in mute failed:', e);
                    }
                }

                // PAUSE inactivity timer while user is speaking
                console.log('[Erica Inactivity] User speaking - PAUSING timer');
                this.clearVoiceInactivityTimer();
                break;

            case 'input_audio_buffer.committed':
            case 'input_audio_buffer.speech_stopped':
                // User finished speaking - loader removed as per request
                // Mic button logic removed: Keep mic enabled to allow barge-in/continued speech
                // if (typeof this.setMicButtonState === 'function') this.setMicButtonState('disabled');

                // RESUME inactivity timer (will count down 30s from now)
                console.log('[Erica Inactivity] User stopped speaking - RESUMING timer');
                this.startVoiceInactivityTimer();
                break;

            case 'conversation.item.created':
                // User message created (text or audio) - loader removed as per request
                if (message.item && message.item.role === 'user') {
                    // Mic button logic removed: Keep mic enabled
                    // if (typeof this.setMicButtonState === 'function') this.setMicButtonState('disabled');
                }

                // Track item ID for transcripts
                // Track item ID for transcripts
                if (message.item && message.item.id) {
                    if (message.item.role === 'user') {
                        this.currentUserItemId = message.item.id;

                        // Set timestamp immediately upon creation
                        // Use captured speech start time if available
                        let userTimestamp = this.userSpeechStartTime || Date.now();

                        if (this.botStartTimestamp) {
                            userTimestamp = Math.min(userTimestamp, this.botStartTimestamp - 100);
                        }
                        this.inputStartTimestamp = userTimestamp;

                        // Create emptiness indicator or placeholder if needed
                        // But rely on updateUserMessage to actually show it
                    }
                }
                break;

            case 'conversation.item.input_audio_transcription.delta':
                // Ungate audio when user speaks (start of new interaction)
                if (this.audioOutputGate) {
                    // console.log('[Erica Gate] UNGATE: User Speech Detected (input_audio_transcription.delta)');
                    this.audioOutputGate = false;
                    this.setCallAudioEnabled(true);
                }

                // Handle partial transcript updates in real-time
                /* console.log('[Erica] Received input_audio_transcription.delta:', {
                    hasDelta: !!message.delta,
                    deltaLength: message.delta ? message.delta.length : 0,
                    deltaPreview: message.delta ? message.delta.substring(0, 50) : 'none',
                    hasItemId: !!message.item_id,
                    itemId: message.item_id,
                    currentItemId: this.currentUserItemId
                }); */

                if (message.delta && message.item_id) {
                    // Check if this is a new message (different item_id or no current message)
                    // OR if we somehow missed setting the timestamp (fallback)
                    if (!this.currentUserItemId || message.item_id !== this.currentUserItemId || !this.inputStartTimestamp) {
                        // console.log('[Erica] New user message started, item_id:', message.item_id);
                        // New message - reset tracking and set start timestamp
                        this.currentUserMessageElement = null;
                        this.currentUserTranscript = this.currentUserItemId === message.item_id ? this.currentUserTranscript : '';
                        this.currentUserItemId = message.item_id;

                        // Set timestamp when message starts
                        // Use the timestamp captured when speech started (not when transcript arrives)
                        let userTimestamp = this.userSpeechStartTime || Date.now();

                        if (this.botStartTimestamp) {
                            // Bot already started responding - user message should come before
                            userTimestamp = Math.min(userTimestamp, this.botStartTimestamp - 100);
                        }
                        this.inputStartTimestamp = userTimestamp;
                    }
                    this.currentUserTranscript += message.delta;
                    // Use the start timestamp we set when this message began
                    this.updateUserMessage(message.item_id, this.currentUserTranscript, false, this.inputStartTimestamp);
                } else {
                    console.warn('[Erica] input_audio_transcription.delta missing delta or item_id:', {
                        hasDelta: !!message.delta,
                        hasItemId: !!message.item_id
                    });
                }
                break;

            case 'conversation.item.input_audio_transcription.completed':
                this._recordRealtimeTranscriptionUsage(message);
                /* console.log('[Erica] Received input_audio_transcription.completed:', {
                    hasItem: !!message.item,
                    hasTranscript: !!message.item?.transcript,
                    transcriptLength: message.item?.transcript ? message.item.transcript.length : 0,
                    transcriptPreview: message.item?.transcript ? message.item.transcript.substring(0, 50) : 'none',
                    itemId: message.item_id,
                    currentItemId: this.currentUserItemId
                }); */

                // Use provided transcript if available; otherwise fall back to accumulated delta text.
                // OpenAI sends top-level `transcript` field (not nested under `item`), but we also
                // check `message.item?.transcript` as a fallback for any API variations.
                const finalTranscript = message.transcript || message.item?.transcript || this.currentUserTranscript || '';

                if (finalTranscript && finalTranscript.length > 0) {
                    // If we don't have a message element yet, create one and set timestamp
                    if (!this.currentUserMessageElement) {
                        this.currentUserItemId = message.item_id || null;

                        // Set timestamp if not already set
                        if (!this.inputStartTimestamp) {
                            let userTimestamp = this.userSpeechStartTime || Date.now();

                            if (this.botStartTimestamp) {
                                // Bot already started responding - user message should come before
                                userTimestamp = Math.min(userTimestamp, this.botStartTimestamp - 100);
                            }
                            this.inputStartTimestamp = userTimestamp;
                        }
                    }
                    // Update the final transcript using the start timestamp
                    const ts = this.inputStartTimestamp || Date.now();
                    const finalId = message.item_id || `user-${Date.now()}`;
                    // console.log('[Erica] Finalizing user message, id:', finalId, 'transcript length:', finalTranscript.length);
                    this.updateUserMessage(finalId, finalTranscript, true, ts);

                    // If the user just committed a VOICE turn while a fresh
                    // element focus is stashed, consume the focus now — send
                    // it as a supplementary user note so the coach's next
                    // reply is grounded in what they were looking at. This
                    // used to only fire on text sends; voice turns ignored
                    // the focus entirely, and it could then leak into a much
                    // later text turn up to 60s later.
                    try {
                        const focus = this._lastElementFocus;
                        if (focus && (Date.now() - focus.at) < 60000) {
                            const kindLabel = focus.kind === 'selection' ? 'selected' :
                                focus.kind === 'click' ? 'clicked on' : 'focused on';
                            const desc = focus.hint || focus.text;
                            if (desc && this.dataChannel && this.dataChannel.readyState === 'open') {
                                this.sendMessage({
                                    type: 'conversation.item.create',
                                    item: {
                                        type: 'message',
                                        role: 'user',
                                        content: [{
                                            type: 'input_text',
                                            text: '[Context — user just ' + kindLabel + ' on the page: ' + desc.slice(0, 300) + ']'
                                        }]
                                    }
                                });
                            }
                            this._lastElementFocus = null;
                        }
                    } catch (_) { /* non-fatal */ }

                    // Reset for next message
                    this.currentUserMessageElement = null;
                    this.currentUserTranscript = '';
                    this.currentUserItemId = null;
                    this.inputStartTimestamp = null;
                    this.userSpeechStartTime = null; // Clear the captured speech start time
                } else {
                    console.warn('[Erica] input_audio_transcription.completed missing transcript:', {
                        hasItem: !!message.item,
                        hasTranscript: !!message.item?.transcript,
                        hasTopLevelTranscript: !!message.transcript
                    });
                }
                break;

            case 'conversation.item.output_audio_transcription.delta':
                // Bot started speaking/typing - hide loader
                if (typeof this.hideLoader === 'function') this.hideLoader();
                if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');
                // Suppress preview one-shot transcripts from chat/history
                if (this._oneShot && this._oneShot.suppressFromUI) break;
                // Process bot responses even when mic is off (text input with audio reply)
                // Process bot responses - they should appear after user messages
                if (message.delta && message.item_id) {
                    // Check if this is a new message (different item_id or no current message)
                    if (!this.currentBotItemId || message.item_id !== this.currentBotItemId) {
                        // New message - reset tracking
                        this.currentBotMessageElement = null;
                        this.currentBotTranscript = '';
                        this.currentBotItemId = message.item_id;

                        // Set bot timestamp if not already set, ensuring it's after user messages
                        if (!this.botStartTimestamp) {
                            let botTimestamp = Date.now();

                            // Check if user is currently speaking (use earliest known user timestamp)
                            // userSpeechStartTime is set when speech starts (before transcript arrives)
                            // inputStartTimestamp is set when transcript delta arrives
                            const userStartTime = this.userSpeechStartTime || this.inputStartTimestamp;

                            if (userStartTime && this.currentUserItemId) {
                                // User message is in progress - bot must come after it
                                botTimestamp = Math.max(botTimestamp, userStartTime + 100);
                            } else if (userStartTime) {
                                // User spoke but no item_id yet - still ensure bot comes after
                                botTimestamp = Math.max(botTimestamp, userStartTime + 100);
                            } else {
                                // Check for the most recent user message in the array
                                const userMessages = this.messages.filter(m => m.role === 'user');
                                if (userMessages.length > 0) {
                                    const lastUserMessage = userMessages.sort((a, b) => b.timestamp - a.timestamp)[0];
                                    botTimestamp = Math.max(botTimestamp, lastUserMessage.timestamp + 100);
                                }
                            }
                            this.botStartTimestamp = botTimestamp;
                            console.log('[Erica] Bot timestamp set:', botTimestamp, 'userSpeechStartTime:', this.userSpeechStartTime, 'inputStartTimestamp:', this.inputStartTimestamp);
                        }
                    }
                    this.currentBotTranscript += message.delta;
                    this.updateBotMessage(message.item_id, this.currentBotTranscript, false, this.botStartTimestamp);
                }
                break;

            case 'conversation.item.output_audio_transcription.completed':
                if (this._oneShot && this._oneShot.suppressFromUI) break;
                // Process bot responses even when mic is off (text input with audio reply)
                if (message.item?.transcript) {
                    // If we don't have a message element yet, create one
                    if (!this.currentBotMessageElement) {
                        this.currentBotItemId = message.item_id || null;
                    }
                    const ts = this.botStartTimestamp || Date.now();
                    // Update the final transcript
                    this.updateBotMessage(message.item_id || `bot-${Date.now()}`, message.item.transcript, true, ts);
                    // Reset for next message
                    this.currentBotMessageElement = null;
                    this.currentBotTranscript = '';
                    this.currentBotItemId = null;
                    this.botStartTimestamp = null;
                }
                break;

            case 'response.output_audio_transcript.delta':
            case 'response.audio_transcript.delta': // beta compat
                // Bot started speaking/typing - hide loader
                if (typeof this.hideLoader === 'function') this.hideLoader();
                if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');
                {
                    const rid = message.response?.id || null;
                    if (rid && this._suppressedResponseIds.has(rid)) break;
                    if (this._oneShot && this._oneShot.suppressFromUI) break;
                }
                // Process bot response transcripts even when mic is off (text input with audio reply)
                // Process response transcripts
                if (message.delta) {
                    // Ensure we have a bot item id from the response
                    if (!this.currentBotItemId && message.response && message.response.id) {
                        this.currentBotItemId = message.response.id;
                    }
                    // Initialize transcript if needed
                    if (!this.currentBotTranscript) {
                        this.currentBotTranscript = '';
                    }
                    // If we still don't have an ID, try to use response ID or create a temporary one
                    if (!this.currentBotItemId) {
                        if (message.response && message.response.id) {
                            this.currentBotItemId = message.response.id;
                        } else {
                            // Create a temporary ID for this response
                            this.currentBotItemId = `bot-temp-${Date.now()}`;
                        }
                    }

                    // Set bot timestamp if not already set, ensuring it's after user messages
                    if (!this.botStartTimestamp) {
                        let botTimestamp = Date.now();

                        // Check if user is currently speaking (use earliest known user timestamp)
                        const userStartTime = this.userSpeechStartTime || this.inputStartTimestamp;

                        if (userStartTime && this.currentUserItemId) {
                            botTimestamp = Math.max(botTimestamp, userStartTime + 100);
                        } else if (userStartTime) {
                            botTimestamp = Math.max(botTimestamp, userStartTime + 100);
                        } else {
                            const userMessages = this.messages.filter(m => m.role === 'user');
                            if (userMessages.length > 0) {
                                const lastUserMessage = userMessages.sort((a, b) => b.timestamp - a.timestamp)[0];
                                botTimestamp = Math.max(botTimestamp, lastUserMessage.timestamp + 100);
                            }
                        }
                        this.botStartTimestamp = botTimestamp;
                    }

                    this.currentBotTranscript += message.delta;
                    this.updateBotMessage(this.currentBotItemId, this.currentBotTranscript, false, this.botStartTimestamp);
                }
                break;

            case 'response.output_audio_transcript.done':
            case 'response.audio_transcript.done': // beta compat
                {
                    const rid = message.response?.id || null;
                    if (rid && this._suppressedResponseIds.has(rid)) break;
                    if (this._oneShot && this._oneShot.suppressFromUI) break;
                }
                // Remove from active audio responses (audio transcript is done)
                if (message.response && message.response.id) {
                    this.activeAudioResponses.delete(message.response.id);
                }

                // Process bot response transcripts even when mic is off (text input with audio reply)
                if (message.transcript) {
                    // Ensure we have a bot item id
                    if (!this.currentBotItemId) {
                        if (message.response && message.response.id) {
                            this.currentBotItemId = message.response.id;
                        } else {
                            // Create a temporary ID if we don't have one
                            this.currentBotItemId = `bot-temp-${Date.now()}`;
                        }
                    }
                    const ts = this.botStartTimestamp || Date.now();
                    // Update the final transcript (use provided transcript or accumulated one)
                    const finalText = message.transcript || this.currentBotTranscript || '';
                    if (finalText) {
                        this.updateBotMessage(this.currentBotItemId, finalText, true, ts);
                    }
                    // Reset for next message
                    this.currentBotMessageElement = null;
                    this.currentBotTranscript = '';
                    this.currentBotItemId = null;
                    this.botStartTimestamp = null;
                }
                break;

            case 'response.created':
                this._remoteAudioResponseActive = true;
                // Ungate audio when bot starts a NEW response
                if (this.audioOutputGate) {
                    // Only ungate if we haven't reached the limit and call mode is active
                    if (this.checkVoiceLimit()) {
                        if (this.isRecording) {
                            // console.log('[Erica Gate] UNGATE: New Bot Response Created (response.created)');
                            this.audioOutputGate = false;
                            this.setCallAudioEnabled(true);
                        } else {
                            // Stay gated when not in call mode (prevents opening line audio in chat)
                            this.setCallAudioEnabled(false);
                        }
                    } else {
                        console.log('[Erica] Keeping audio gated/muted because voice limit is reached.');
                    }
                }

                // Track active response id globally (Realtime only allows one active response at a time)
                if (message.response?.id) {
                    this._activeResponseId = message.response.id;
                }
                if (this._oneShot && this._oneShot.active && !this._oneShot.responseId && message.response?.id) {
                    this._oneShot.responseId = message.response.id;
                    if (this._oneShot.suppressFromUI) {
                        this._suppressedResponseIds.add(message.response.id);
                    }
                    try {
                        if (this._oneShot._resolveStarted && !this._oneShot._startedResolved) {
                            this._oneShot._startedResolved = true;
                            this._oneShot._resolveStarted(true);
                        }
                    } catch (_) { }
                    if (this._oneShot.suppressFromUI) {
                        // Keep chat state clean for preview
                        break;
                    }
                }
                // Track this response ID - always track it, not just when recording
                // This ensures text messages also get their responses processed
                if (message.response && message.response.id) {
                    // Mark this response as valid (created while recording OR from text input)
                    this.pendingResponses.add(message.response.id);

                    // Only track as audio if we're actually recording
                    if (this.isRecording) {
                        this.activeAudioResponses.add(message.response.id); // Track as having potential audio
                    }

                    // Track bot message id and start time for this response
                    this.currentBotItemId = message.response.id;

                    // Ensure bot timestamp is AFTER the user message it's responding to
                    let botTimestamp = Date.now();

                    // Check if user is currently speaking (use earliest known user timestamp)
                    const userStartTime = this.userSpeechStartTime || this.inputStartTimestamp;

                    if (userStartTime && this.currentUserItemId) {
                        botTimestamp = Math.max(botTimestamp, userStartTime + 100);
                    } else if (userStartTime) {
                        botTimestamp = Math.max(botTimestamp, userStartTime + 100);
                    } else {
                        const userMessages = this.messages.filter(m => m.role === 'user');
                        if (userMessages.length > 0) {
                            const lastUserMessage = userMessages.sort((a, b) => b.timestamp - a.timestamp)[0];
                            botTimestamp = Math.max(botTimestamp, lastUserMessage.timestamp + 100);
                        }
                    }
                    this.botStartTimestamp = botTimestamp;
                }

                // Reset bot transcript text for new response but keep currentBotItemId/timestamp
                this.currentBotMessageElement = null;
                this.currentBotTranscript = '';

                // Check if response already failed
                if (message.response && message.response.status === 'failed') {
                    const errorDetails = message.response.status_details;
                    if (errorDetails && errorDetails.error) {
                        this.addMessage('bot', `❌ Error: ${errorDetails.error.message || 'Unknown error'}`);
                    }
                    // Remove from pending
                    if (message.response.id) {
                        this.pendingResponses.delete(message.response.id);
                    }
                }
                break;

            // Realtime audio lifecycle hints are used only to clear the
            // visual state. The start state still requires measured playback
            // from the remote audio analyser, so a queued response cannot
            // make Erica look as if she is speaking.
            case 'response.audio.started':
            case 'response.output_audio_buffer.started':
                this._remoteAudioResponseActive = true;
                break;

            case 'response.audio.done':
            case 'response.output_audio.done':
            case 'response.output_audio_buffer.stopped':
                this._remoteAudioResponseActive = false;
                this.setCoachSpeakingState(false);
                if (window.uiLayout && typeof window.uiLayout.updateSpeakerLevel === 'function') {
                    window.uiLayout.updateSpeakerLevel(this, 0);
                }
                break;

            case 'response.output_text.delta':
            case 'response.text.delta': // beta compat
                // Text content arriving - hide loader
                if (typeof this.hideLoader === 'function') this.hideLoader();
                if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');

                if (message.delta) {
                    // Update transcript for text-only responses
                    this.currentBotTranscript = (this.currentBotTranscript || '') + message.delta;
                    // ... (rest of logic handled by updateBotMessage or separate handler if needed)
                    // Note: response.audio_transcript.delta usually handles main content in voice mode,
                    // but text mode uses this.
                    if (this.currentBotItemId) {
                        this.updateBotMessage(this.currentBotItemId, this.currentBotTranscript, false, this.botStartTimestamp);
                    }
                }
                break;

            case 'response.output_item.added': // Re-adding hideLoader here
                // Bot started adding items - hide loader
                if (typeof this.hideLoader === 'function') this.hideLoader();
                if (typeof this.setMicButtonState === 'function') this.setMicButtonState('enabled');

                // Handle function calls that appear in the response output
                if (message.response?.id && this._suppressedResponseIds.has(message.response.id)) {
                    break;
                }
                if (message.item && message.item.type === 'function_call') {
                    const functionCall = message.item;
                    const functionName = functionCall.name;

                    console.log('[Erica] 🔍 Function call detected:', functionName);

                    let functionArgs = {};

                    try {
                        // Parse the arguments JSON string
                        if (functionCall.arguments) {
                            functionArgs = JSON.parse(functionCall.arguments);
                            console.log('[Erica] 🔍 Function arguments:', functionArgs);
                        }
                    } catch (error) {
                        console.error('[Erica] Error parsing function arguments:', error);
                        functionArgs = {};
                    }

                    // Fire only when the arguments STRING is present. Zero-arg
                    // tools (get_page_context, play_wave_animation) legitimately
                    // parse to {} — we still want to execute them. The previous
                    // "Object.keys > 0" gate silently swallowed those. If the
                    // string is empty/absent we're mid-stream — response.done
                    // will pick it up with the final args.
                    const argsReady = typeof functionCall.arguments === 'string' && functionCall.arguments.length > 0;
                    if (functionName && argsReady) {
                        if (message.response?.id) {
                            this.pendingFunctionCalls.add(message.response.id);
                        }
                        this.executeFunction(functionName, functionArgs, functionCall.call_id, message.response?.id);
                    } else if (functionName) {
                        console.log('[Erica] 🔍 Function call args not yet complete, deferring to response.done');
                    } else {
                        console.warn('[Erica] ⚠️ Function call missing name');
                    }
                }
                break;

            case 'response.done':
                // Metered before any early return below: suppressed/preview
                // responses cost money too.
                this._recordRealtimeResponseUsage(message);
                // Response finished - hide loader (safeguard)
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, false);
                }
                // Reset 30-minute session inactivity timer on coach response (text mode activity)
                if (!this.isRecording) {
                    this.startSessionInactivityTimer();
                }
                // Check if this response was created while recording or from text input
                const responseId = message.response?.id;
                if (responseId && this._activeResponseId === responseId) {
                    this._activeResponseId = null;
                }
                if (responseId && this._suppressedResponseIds.has(responseId)) {
                    // Suppressed response (e.g., preview) - do not write to chat/history.
                    this._suppressedResponseIds.delete(responseId);
                    this._endOneShot({ responseId });
                    return;
                }
                if (this._oneShot && this._oneShot.responseId && responseId === this._oneShot.responseId) {
                    this._endOneShot({ responseId });
                }
                const wasCreatedWhileRecording = responseId && this.pendingResponses.has(responseId);

                /* console.log('[Erica] response.done received:', {
                    responseId,
                    wasCreatedWhileRecording,
                    status: message.response?.status,
                    hasOutput: !!message.response?.output,
                    outputLength: message.response?.output?.length || 0,
                    isRecording: this.isRecording
                }); */

                // Remove from active audio responses (audio is done)
                if (responseId) {
                    this.activeAudioResponses.delete(responseId);
                }

                // Process if this response was created while recording OR if it has output (text responses)
                // This ensures text message responses are processed even if not in pendingResponses
                if (!wasCreatedWhileRecording && (!message.response?.output || !Array.isArray(message.response.output) || message.response.output.length === 0)) {
                    // Remove from pending if it exists
                    if (responseId) {
                        this.pendingResponses.delete(responseId);
                    }
                    console.log('[Erica] response.done: Skipping response (not in pending and no output)');
                    return;
                }

                // Remove from pending
                if (responseId) {
                    this.pendingResponses.delete(responseId);

                    // Note: Function call outputs will trigger new responses in executeFunction
                    // No need to create a response here to avoid duplicates
                    if (this.pendingFunctionCalls.has(responseId)) {
                        this.pendingFunctionCalls.delete(responseId);
                    }
                }

                // Check if response failed
                if (message.response && message.response.status === 'failed') {
                    const errorDetails = message.response.status_details;
                    if (errorDetails && errorDetails.error) {
                        this.addMessage('bot', `❌ Error: ${errorDetails.error.message || 'Unknown error'}`);
                    }
                } else if (message.response && message.response.status === 'completed') {
                    // Check output for transcript and function calls
                    // console.log('[Erica] response.done: Processing completed response, output:', message.response.output);

                    if (message.response.output && Array.isArray(message.response.output)) {
                        let foundOutput = false;
                        message.response.output.forEach((output, index) => {
                            /* console.log(`[Erica] response.done: Output[${index}]:`, {
                                type: output.type,
                                hasTranscript: !!output.transcript,
                                hasText: !!output.text,
                                hasContent: !!output.content
                            }); */

                            // Handle audio transcript (from voice responses)
                            if (output.type === 'audio_transcript' && output.transcript) {
                                const ts = this.botStartTimestamp || Date.now();
                                // console.log('[Erica] response.done: Processing audio_transcript, length:', output.transcript.length);
                                this.updateBotMessage(this.currentBotItemId || responseId || `bot-${Date.now()}`, output.transcript, true, ts);
                                foundOutput = true;

                                // Analytics: Received from AI Coach
                                // If not recording (chat mode), treat as text receipt even if audio was generated
                                const eventName = this.isRecording ? 'Received from AI Coach Voice' : 'Received from AI Coach text';

                                this.analyticsSession.responseCount++;
                                this.trackCoachEvent(eventName, {
                                    Response: output.transcript,
                                    ResponseLength: output.transcript.length,
                                    ResponseCount: this.analyticsSession.responseCount
                                });
                                // console.log('[Erica] 📊 Analytics Triggered: Received from AI Coach Voice');
                            }
                            // Handle text output (from text message responses)
                            else if (output.type === 'text' && output.text) {
                                const ts = this.botStartTimestamp || Date.now();
                                // console.log('[Erica] response.done: Processing text output, length:', output.text.length);
                                this.updateBotMessage(this.currentBotItemId || responseId || `bot-${Date.now()}`, output.text, true, ts);
                                foundOutput = true;

                                // Analytics: Received from AI Coach (Text content)
                                this.analyticsSession.responseCount++;
                                this.trackCoachEvent('Received from AI Coach text', {
                                    Response: output.text,
                                    ResponseLength: output.text.length,
                                    ResponseCount: this.analyticsSession.responseCount
                                });
                                // console.log('[Erica] 📊 Analytics Triggered: Received from AI Coach text');
                            }
                            // Handle message content (alternative format)
                            else if (output.type === 'message' && output.content) {
                                // Extract text and audio transcript from message content
                                let combinedText = '';
                                let hasAudio = false;

                                if (Array.isArray(output.content)) {
                                    output.content.forEach(content => {
                                        if (content.type === 'text' && content.text) {
                                            combinedText += content.text;
                                        } else if ((content.type === 'audio' || content.type === 'output_audio') && content.transcript) {
                                            combinedText += content.transcript;
                                            hasAudio = true;
                                        }
                                    });
                                }

                                if (combinedText) {
                                    const ts = this.botStartTimestamp || Date.now();
                                    // console.log('[Erica] response.done: Processing message content, length:', combinedText.length);
                                    this.updateBotMessage(this.currentBotItemId || responseId || `bot-${Date.now()}`, combinedText, true, ts);
                                    foundOutput = true;

                                    // Analytics: Received from AI Coach
                                    this.analyticsSession.responseCount++;

                                    // Logic: If explicitly audio content AND recording, then Voice. 
                                    // If strictly text content, then Text.
                                    // If mixed content but NOT recording, strictly Text.
                                    const eventName = (hasAudio && this.isRecording) ? 'Received from AI Coach Voice' : 'Received from AI Coach text';

                                    this.trackCoachEvent(eventName, {
                                        Response: combinedText,
                                        ResponseLength: combinedText.length,
                                        ResponseCount: this.analyticsSession.responseCount
                                    });
                                }
                            } else if (output.type === 'function_call') {
                                // Handle function call from response output
                                const functionCall = output;
                                const functionName = functionCall.name;

                                console.log('[Erica] 🔍 Function call in response.done:', functionName);

                                let functionArgs = {};

                                try {
                                    if (functionCall.arguments) {
                                        functionArgs = JSON.parse(functionCall.arguments);
                                        console.log('[Erica] 🔍 Function arguments:', functionArgs);
                                    }
                                } catch (error) {
                                    console.error('[Erica] Error parsing function arguments:', error);
                                }

                                // response.done means args are FINAL — fire on
                                // presence of the name, even if args parsed to {}
                                // (zero-arg tools like get_page_context /
                                // play_wave_animation are legitimate). The old
                                // "length > 0" gate silently swallowed those.
                                if (functionName) {
                                    if (responseId) {
                                        this.pendingFunctionCalls.add(responseId);
                                    }
                                    this.executeFunction(functionName, functionArgs, functionCall.call_id, responseId);
                                } else {
                                    console.warn('[Erica] ⚠️ Function call missing name');
                                }
                            }
                        });

                        if (!foundOutput) {
                            // console.warn('[Erica] response.done: No processable output found in response');
                        } else {
                            // console.log('[Erica] response.done: Successfully processed output');
                        }
                    } else {
                        console.warn('[Erica] response.done: Response has no output array');
                    }
                }

                // Reset bot timing
                this.botStartTimestamp = null;

                // --- Periodic persona nudge ---
                // Every 5 bot responses, inject a coaching-style reminder into the
                // conversation context so the model doesn't drift toward generic advice.
                // Unlike session.update (which re-sends static instructions), this appears
                // IN the conversation timeline as recent context the model actually sees.
                {
                    const finalBotCount = this.messages.filter(m => m.role === 'bot' && m.final).length;
                    if (finalBotCount > 0 && finalBotCount % 5 === 0) {
                        const _persona = this.getEffectiveVoiceProfile() || this.currentVoiceProfile;
                        if (_persona && this.isConnected) {
                            const _style = _persona.coachingStyle?.primaryObjective || _persona.label || '';
                            const nudgeText =
                                `[Coaching style reminder] You are ${_persona.character}. ` +
                                `Your approach is "${_style}". ` +
                                `Stay concise (2-4 sentences). Follow your behavioral guardrails strictly. ` +
                                `Do not give generic step-by-step advice — stay in your unique coaching style.`;
                            this.sendMessage({
                                type: 'conversation.item.create',
                                item: {
                                    type: 'message',
                                    role: 'system',
                                    content: [{ type: 'input_text', text: nudgeText }]
                                }
                            });
                            console.log(`[Erica] 🎯 Persona nudge injected at bot response #${finalBotCount}:`, nudgeText);
                        }
                    }
                }

                break;

            case 'error':
                if (window.uiLayout && typeof window.uiLayout.setWaitingState === 'function') {
                    window.uiLayout.setWaitingState(this, false);
                }
                const errorMsg = message.error?.message || message.message || 'Unknown error';
                const errorCode = message.error?.code || '';

                // Ignore expected errors when stopping recording
                if (errorCode === 'buffer_too_small' ||
                    errorMsg.includes('buffer too small') ||
                    errorMsg.includes('buffer only has') ||
                    errorCode === 'no_active_response' ||
                    errorMsg.includes('no active response') ||
                    errorMsg.includes('Cancellation failed')) {
                    // These are expected when stopping recording - silently ignore
                    return;
                }

                // Only show unexpected errors
                console.error('OpenAI API Error:', errorMsg);
                break;

            default:
            // Unhandled message type - silently ignore
        }
    }

    async handleAudioChunk(base64Audio) {
        if (!this.isCallAudioEnabled) {
            // Do not play synthesized audio when not in call mode
            return;
        }
        try {
            // Decode base64 audio
            const binaryString = atob(base64Audio);
            const audioData = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
                audioData[i] = binaryString.charCodeAt(i);
            }

            this.audioQueue.push(audioData);

            if (!this.isPlaying) {
                this.playAudioQueue();
            }
        } catch (error) {
            console.error('Error handling audio chunk:', error);
        }
    }

    async playAudioQueue() {
        if (this.audioQueue.length === 0) {
            this.isPlaying = false;
            return;
        }

        this.isPlaying = true;

        while (this.audioQueue.length > 0) {
            try {
                const audioData = this.audioQueue.shift();
                const audioBuffer = await this.audioContext.decodeAudioData(audioData.buffer);
                const source = this.audioContext.createBufferSource();
                source.buffer = audioBuffer;
                source.connect(this.audioContext.destination);

                await new Promise((resolve) => {
                    source.onended = resolve;
                    source.start(0);
                });
            } catch (error) {
                console.error('Error playing audio:', error);
            }
        }

        this.isPlaying = false;
    }

    async toggleRecording() {
        if (!this.isConnected) {
            return;
        }

        if (!this.isRecording) {
            await this.startRecording();
        } else {
            this.stopRecording();
        }
    }

    setCallAudioEnabled(enabled) {
        this.isCallAudioEnabled = enabled;
        if (this.remoteAudio) {
            // Unmute only if global sound is enabled AND we are in a call (or forcing enabled)
            // AND not gated
            const shouldUnmute = enabled && this.isSoundEnabled && !this.audioOutputGate;

            /* console.log('[Erica Gate] setCallAudioEnabled (Active):', {
                enabled,
                audioOutputGate: this.audioOutputGate,
                shouldUnmute
            }); */
            this.remoteAudio.muted = !shouldUnmute;
            if (shouldUnmute) {
                this.remoteAudio.play().catch(e => console.error('[Erica] Audio play failed:', e));
            } else {
                this.remoteAudio.pause();
            }
        }
    }

    async startRecording() {
        // The voice rule, last stop before the mic.
        if (this._refuseVoiceStart('start')) throw new Error('Voice not allowed (voice rule)');

        // Auto-reconnect if the session dropped (e.g. after 30-min inactivity timeout)
        if (!this.isConnected) {
            console.log('[Erica] Not connected — reconnecting before starting voice...');
            this.isOnHold = false;
            // The session about to open is for a call (the app's startRecording()
            // from standby): its voice layer gets the user's words too, as in
            // toggleMicTrack (_liveHistoryPlan).
            this._connectForCall = true;
            try {
                await this.connect();
            } finally {
                this._connectForCall = false;
            }
            await new Promise(resolve => setTimeout(resolve, 800));
            if (!this.isConnected) {
                console.warn('[Erica] Reconnect did not complete — cannot start recording');
                throw new Error('Reconnect failed');
            }
        }

        // Analytics: fired here so it triggers regardless of how recording is started
        // (mic button click, Android WebView call, URL param voiceMode, etc.)
        if (this.analyticsSession) {
            this.trackCoachEvent('Clicked AI Coach Voice', {});
        }

        try {
            // Lazily request microphone on user click if not already available
            if (!this.localStream) {
                this.localStream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                });
                console.log('[Erica] Microphone access granted, stream:', this.localStream.id);
            }
            this.recordingStartTimestamp = Date.now();

            // Save state: call mode intended
            this.saveCurrentState('call');

            // Sync with UI
            this.isRecording = true;
            this.updateStatus(this.isConnected);

            // Bridge valid references for UI controls (legacy support)
            if (!this.callButton && this.micToggleButton) {
                this.callButton = this.micToggleButton;
            }

            if (this.callButton) {
                this.callButton.classList.add('in-call');
                //this.callButton.title = 'End call';
            }
            this.setMicToggleUI(true);

            // Initialize Gate
            this.audioOutputGate = true;
            this.setCallAudioEnabled(true);

            // Start voice inactivity timer
            this.startVoiceInactivityTimer();

            // Ensure we start unmuted (fresh session)
            this.isSelfMuted = false;
            this.updateCallPanelMicUI();

            // Start audio visualization
            this.startAudioLevelMonitoring();

            // If we are already connected (e.g. text mode / auto-connect), we must attach the new track
            if (this.isConnected && this.pc) {
                const audioTracks = this.localStream.getAudioTracks();
                if (audioTracks.length > 0) {
                    console.log('[Erica] Attaching microphone track to existing connection...');
                    const track = audioTracks[0];
                    track.enabled = true;
                    console.log(`[Erica] Track Info: id=${track.id}, state=${track.readyState}, muted=${track.muted}, enabled=${track.enabled}, label=${track.label}`);

                    // Add track to PeerConnection
                    // Priority: Use the pre-negotiated transceiver sender (this.audioSender)
                    if (this.audioSender) {
                        console.log('[Erica] Replacing audio track on existing sender');
                        await this.audioSender.replaceTrack(track);
                    } else {
                        // Fallback: This creates a NEW transceiver/sender which might require renegotiation
                        // (OpenAI Realtime usually expects a single audio m-line)
                        console.log('[Erica] Adding new audio track (no sender found)');
                        this.pc.addTrack(track, this.localStream);
                    }

                    // Monitor audio packet transmission
                    this.startPacketMonitoring();
                }
            }
            else if (!this.isConnected) {
                // If not connected, connect now (which will use the stream we just got)
                await this.connect();
            }

            // GPT-Live: from here the mic reaches OpenAI only while someone
            // speaks or Erica is busy (#40 step 2). Not awaited: the call is up.
            this._speechGateStart();

        } catch (error) {
            console.error('Error starting recording:', error);
            alert('Could not access microphone. Please allow microphone permissions.');
            this.isRecording = false;
            this.setMicToggleUI(false);
        }
    }

    startAudioLevelMonitoring() {
        if (this.audioLevelInterval) {
            clearInterval(this.audioLevelInterval);
        }

        // Reuse context or create new if needed (though usually we don't want to create one just for viz if not needed)
        // But for visualization we need an analyser
        if (!this.analyser) {
            try {
                if (!this.audioContext) {
                    this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
                }
                if (this.localStream) {
                    const source = this.audioContext.createMediaStreamSource(this.localStream);
                    this.analyser = this.audioContext.createAnalyser();
                    this.analyser.fftSize = 256;
                    this.analyser.smoothingTimeConstant = 0.8;
                    source.connect(this.analyser);
                }
            } catch (e) {
                console.warn('[Erica] Failed to setup audio analyser:', e);
                return;
            }
        }

        const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
        const timeDataArray = new Uint8Array(this.analyser.fftSize);

        this.audioLevelInterval = setInterval(() => {
            if (!this.isRecording || !this.analyser) {
                return;
            }

            // Get time domain data (actual audio waveform)
            this.analyser.getByteTimeDomainData(timeDataArray);

            // Calculate RMS
            let sum = 0;
            for (let i = 0; i < timeDataArray.length; i++) {
                const normalized = (timeDataArray[i] - 128) / 128;
                sum += normalized * normalized;
            }
            const rms = Math.sqrt(sum / timeDataArray.length);
            const normalizedLevel = Math.min(1, rms * 5);

            // Also get frequency data 
            this.analyser.getByteFrequencyData(dataArray);

            this.updateWaveVisualization(normalizedLevel, dataArray);

            // Update mic icon pulsation based on voice level
            if (window.uiLayout && typeof window.uiLayout.updateMicLevel === 'function') {
                window.uiLayout.updateMicLevel(this, normalizedLevel);
            }
        }, 50);
    }

    startRemoteAudioLevelMonitoring(stream) {
        if (!stream) return;
        try {
            if (!this.audioContext) {
                this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            }

            if (this.remoteAudioSource) {
                try { this.remoteAudioSource.disconnect(); } catch (_) { }
                this.remoteAudioSource = null;
            }
            if (this.remoteAudioGain) {
                try { this.remoteAudioGain.disconnect(); } catch (_) { }
                this.remoteAudioGain = null;
            }

            this.remoteAnalyser = this.audioContext.createAnalyser();
            this.remoteAnalyser.fftSize = 256;
            this.remoteAnalyser.smoothingTimeConstant = 0.8;

            this.remoteAudioSource = this.audioContext.createMediaStreamSource(stream);
            this.remoteAudioGain = this.audioContext.createGain();
            this.remoteAudioGain.gain.value = 0;

            // Connect source -> analyser -> zero gain -> destination (keeps analyzer active without audible double playback)
            this.remoteAudioSource.connect(this.remoteAnalyser);
            this.remoteAnalyser.connect(this.remoteAudioGain);
            this.remoteAudioGain.connect(this.audioContext.destination);

            if (this.remoteLevelInterval) {
                clearInterval(this.remoteLevelInterval);
            }

            const dataArray = new Uint8Array(this.remoteAnalyser.fftSize);
            this.remoteLevelInterval = setInterval(() => {
                if (!this.remoteAnalyser) return;
                if (!this.isSoundEnabled || this.audioOutputGate) {
                    if (window.uiLayout && typeof window.uiLayout.updateSpeakerLevel === 'function') {
                        window.uiLayout.updateSpeakerLevel(this, 0);
                    }
                    return;
                }
                this.remoteAnalyser.getByteTimeDomainData(dataArray);
                let sum = 0;
                for (let i = 0; i < dataArray.length; i++) {
                    const normalized = (dataArray[i] - 128) / 128;
                    sum += normalized * normalized;
                }
                const rms = Math.sqrt(sum / dataArray.length);
                const level = Math.min(1, rms * 5); // same scale as mic visualization

                // Debug audio levels occasionally check
                if (level > 0.001) {
                    // console.log(`[Erica Audio Debug] Level: ${level.toFixed(4)}`);
                }

                const playbackActive = !!this.remoteAudio && this.isCallAudioEnabled
                    && !this.remoteAudio.muted && !this.remoteAudio.paused
                    && !this.remoteAudio.ended && this.remoteAudio.readyState >= 2
                    && this._remoteAudioResponseActive !== false;

                if (playbackActive && level > 0.04) {
                    this.lastRemoteLevelAt = Date.now();
                }
                if (window.uiLayout && typeof window.uiLayout.updateSpeakerLevel === 'function') {
                    window.uiLayout.updateSpeakerLevel(this, playbackActive ? level : 0);
                }
            }, 80);
        } catch (e) {
            console.warn('[Erica] Failed to start remote audio level monitor:', e);
        }
    }

    updateWaveVisualization(level, frequencyData) {
        // UI changed: we keep the mic FAB icon stable and do not morph SVGs during call.
        // (Stop/mute controls live in the call-mode panel now.)
        return;
    }

    startPacketMonitoring() {
        if (this.packetInterval) clearInterval(this.packetInterval);
        // Monitor WebRTC stats to track audio packet transmission
        this.packetInterval = setInterval(async () => {
            if (!this.isConnected || !this.pc) return;
            try {
                const stats = await this.pc.getStats();
                let packetsSent = 0;
                let validReportFound = false;

                stats.forEach(report => {
                    if (report.type === 'outbound-rtp' && report.mediaType === 'audio') {
                        validReportFound = true;
                        if (report.packetsSent) {
                            packetsSent = report.packetsSent;
                        }
                    }
                });

                // Force log even if 0 to confirm check is running
                if (validReportFound) {
                    if (packetsSent !== this.audioPacketsSent || packetsSent === 0) {
                        /* console.log(`[Erica] 🎤 Audio Packets Sent: ${packetsSent}`); */
                    }
                    this.audioPacketsSent = packetsSent;
                } else {
                    console.log('[Erica] Wireless stats: No outbound-rtp audio report found yet.');
                }
            } catch (error) {
                console.error('Error getting stats:', error);
            }
        }, 1000);
    }

    startAudioLevelMonitoring() {
        if (this.audioLevelInterval) {
            clearInterval(this.audioLevelInterval);
        }

        if (!this.analyser) {
            // Analyser not available
            return;
        }

        const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
        const timeDataArray = new Uint8Array(this.analyser.fftSize);

        this.audioLevelInterval = setInterval(() => {
            if (!this.isRecording || !this.analyser) {
                return;
            }

            // Get time domain data (actual audio waveform)
            this.analyser.getByteTimeDomainData(timeDataArray);

            // Calculate RMS (Root Mean Square) for actual audio level
            let sum = 0;
            for (let i = 0; i < timeDataArray.length; i++) {
                const normalized = (timeDataArray[i] - 128) / 128;
                sum += normalized * normalized;
            }
            const rms = Math.sqrt(sum / timeDataArray.length);
            const normalizedLevel = Math.min(1, rms * 5); // Amplify and clamp

            // Also get frequency data for visualization
            this.analyser.getByteFrequencyData(dataArray);
            this.updateWaveVisualization(normalizedLevel, dataArray);
        }, 50);
    }

    updateWaveVisualization(level, frequencyData) {
        // Visualization updates
    }

    updateAudioStatus(isActive) {
        // Keep the status label stable (agent name). Toggle audio status bar only.
        if (this.audioStatus) {
            this.audioStatus.style.display = isActive && this.isConnected ? 'flex' : 'none';
        }
    }

    async sendAudioToAPI(audioBlob) {
        // With WebRTC, audio is sent directly through the peer connection
        // The MediaRecorder is already streaming to the peer connection
        // This function is kept for compatibility but audio is handled by WebRTC
        // Audio sent via WebRTC
    }

    updateUserMessage(id, text, isFinal = false, timestamp = null) {
        // Track input type for bot reply attribution
        this._lastUserInputType = 'voice';

        let ts = timestamp || Date.now();

        const messageId = id || `user-${Date.now()}`;

        /* console.log('[Erica] updateUserMessage called:', {
            id: messageId,
            textLength: text ? text.length : 0,
            textPreview: text ? text.substring(0, 50) : 'empty',
            isFinal,
            timestamp: ts,
            minNewMessageTimestamp: this.minNewMessageTimestamp
        }); */

        /*this.upsertMessage(messageId, 'user', text, isFinal, ts);*/
        this.upsertMessage(messageId, 'user', text, isFinal, ts, { inputType: 'voice' });

        // Fire analytics for voice/transcription path when final text is available
        if (isFinal) {
            this.emitAskedEricaEvent(text);
        }
    }

    updateBotMessage(id, text, isFinal = false, timestamp = null, meta = {}) {
        // ===== QC TEST HARNESS (remove before deploy) =====
        // Force final bot messages to be problematic so QC can be observed.
        // Cycles through different garbage patterns on each message.
        if (isFinal && !meta.qcChecked && this._qcTestEnabled) {
            const patterns = [
                '{"name": "Erica"}',
                '{"coach": "supportive", "style": "warm"}',
                '{coach: erica}',
                '```json\n{"response": "Hello there!"}\n```',
                '{"voice_response": "I am happy to help you today!"}',
                'Sure! Here is your report: ```\nSome code block content\n```',
            ];
            this._qcTestIndex = ((this._qcTestIndex || 0) % patterns.length);
            const forced = patterns[this._qcTestIndex];
            console.warn('[Erica] QC TEST: forcing message to:', forced);
            text = forced;
            this._qcTestIndex++;
        }
        // ===== END QC TEST HARNESS =====

        let ts = timestamp || Date.now();

        const companionId =
            (this.currentVoiceProfile && this.currentVoiceProfile.companionId) ||
            (this.currentVoiceProfile && this.currentVoiceProfile.character) ||
            this.selectedVoice ||
            null;
        const companionThumb = this.currentVoiceThumbUrl || (this.currentVoiceThumb ? this.currentVoiceThumb.src : null);

        this.upsertMessage(
            id || `bot-${Date.now()}`,
            'bot',
            text,
            isFinal,
            ts,
            {
                companionId,
                companionThumb,
                qcChecked: !!meta.qcChecked,
                inputType: this._lastUserInputType || null
            }
        );

        if (isFinal && !meta.qcChecked) {
            this.queueBotMessageQC(id || `bot-${Date.now()}`, text);
        }
        // An answer is showing: the dots go for the messages the model had
        // when this reply began (meta.replyStartedAt, its response.created);
        // a message sent after that keeps them (lib/turnWatch.js). A voice
        // utterance that ran on past a typed message is a new reply from
        // there (meta.turnKey, _liveSplitUtteranceTurn). Outside a call the
        // voice layer's words are a filler ("Let me check that.") or a reply
        // the backend also renders: they show a reply has started but never
        // answer the turn, so a session that dies before the answer leaves a
        // visible failure, not a silent one.
        const voiceFiller = !!meta.voiceLayer && !this._inCall();
        if (String(text || '').trim()) this._turns().output({ key: meta.turnKey || id || null, startedAt: meta.replyStartedAt ?? null, final: !!isFinal && !voiceFiller });
        if (isFinal) this._trackLiveReplyReceived(id, text);
    }

    // TT-2247 (Diksha): "Received from AI Coach text" and "Received from AI
    // Coach Voice" were sent only by the Realtime path (response.done), and V3
    // runs GPT-Live, so neither ever fired. In Live every reply that shows ends
    // here as a final bot message: one event per message, with the Realtime
    // path's names and properties. In a call it is the voice reply, otherwise
    // the text one. A QC rewrite of the same message does not count twice.
    _trackLiveReplyReceived(id, text) {
        if (this.voiceApiMode !== 'live' || this.isRestoringHistory) return;
        const reply = String(text || '').trim();
        if (!reply) return;
        const key = id || reply;
        if (!this._repliesTracked) this._repliesTracked = new Set();
        if (this._repliesTracked.has(key)) return;
        this._repliesTracked.add(key);
        if (this._repliesTracked.size > 500) this._repliesTracked.delete(this._repliesTracked.values().next().value);
        if (!this.analyticsSession) this.analyticsSession = { textQuestionCount: 0, responseCount: 0 };
        this.analyticsSession.responseCount = (this.analyticsSession.responseCount || 0) + 1;
        this.trackCoachEvent(this._inCall() ? 'Received from AI Coach Voice' : 'Received from AI Coach text', {
            Response: reply,
            ResponseLength: reply.length,
            ResponseCount: this.analyticsSession.responseCount
        });
    }

    addMessage(sender, text) {
        const messageDiv = document.createElement('div');
        messageDiv.className = `message ${sender}-message`;

        const contentDiv = document.createElement('div');
        contentDiv.className = 'message-content';

        const p = document.createElement('p');
        p.textContent = text;

        contentDiv.appendChild(p);
        messageDiv.appendChild(contentDiv);
        this.chatMessages.appendChild(messageDiv);

        // Scroll to bottom
        this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
    }

    // Broadcast to the parent-page bridge so the corner icon's ring reflects
    // connection state (green connected / red offline / grey standby: GPT-Live
    // before its first session, ready but not connected on purpose).
    _postConnectionState() {
        const state = this.isConnected ? 'connected' : (this._liveStandby ? 'standby' : 'disconnected');
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ type: 'CT_CONNECTION_STATE', state }, '*');
            }
        } catch (_) { /* non-fatal */ }
    }

    // Native bridge (iOS/Android): 'ericaConnected' means the coach takes a
    // message now (window.ericaSendText or _erica.sendTextMessage), and
    // 'ericaDisconnected' that it does not. The app waits for the first before
    // it sends a question from its Quizzes, Report and Well-being screens.
    // A GPT-Live page in standby takes a message (sending one opens the
    // session), so standby reports ready too (TT-2239: the app waited for a
    // session that only a message opens). Analytics keep counting real
    // sessions in updateStatus. Text that arrived through window.ericaSendText
    // before the coach was ready goes once it is.
    // Not ready is told to the app only if it lasts: a disconnect that goes
    // straight back to standby (a cost cut, a quiet reconnect) would otherwise
    // say Disconnected and Connected back to back, and an app that sends on
    // every Connected would post its question twice. The flag drops at once,
    // so ericaSendText holds texts meanwhile.
    _reportBridgeReady(ready) {
        if (ready) {
            if (this._bridgeNotReadyTimer) {
                clearTimeout(this._bridgeNotReadyTimer);
                this._bridgeNotReadyTimer = null;
                this._bridgeReady = true; // the app was never told otherwise
            } else if (!this._bridgeReady) {
                this._bridgeReady = true;
                this._postBridgeAction('ericaConnected', { standby: !this.isConnected });
            }
            setTimeout(() => this._flushBridgeTexts(), 0);
            return;
        }
        if (!this._bridgeReady) return;
        this._bridgeReady = false;
        this._bridgeNotReadyTimer = setTimeout(() => {
            this._bridgeNotReadyTimer = null;
            if (!this._bridgeReady) this._postBridgeAction('ericaDisconnected');
        }, 1500);
    }

    _postBridgeAction(action, extra = {}) {
        try {
            if (typeof messageToApp === 'function') {
                messageToApp({
                    action,
                    coach: this.selectedCompanionId || null,
                    userId: this.getUserIdFromURL ? this.getUserIdFromURL() : null,
                    ...extra
                });
            }
        } catch (_) { /* never let the bridge break the coach */ }
    }

    // Texts the app sent before the coach was ready. Not into a session that
    // is still opening (its channel or configuration not there yet): a send
    // then would open a second session over it. They wait for it (up to 10 s),
    // then go the usual way, which opens a session from standby.
    _flushBridgeTexts(attempt = 0) {
        const waiting = window.__ericaPendingTexts;
        if (!this._bridgeReady || !Array.isArray(waiting) || !waiting.length) return;
        const opening = this.isConnecting || (this.isConnected && !this._sessionReadyForTurns());
        if (opening && attempt < 40) {
            setTimeout(() => this._flushBridgeTexts(attempt + 1), 250);
            return;
        }
        waiting.splice(0).forEach((text) => {
            try { this.sendTextMessage(text); } catch (e) { console.warn('[Erica] ericaSendText: could not send —', e?.message || e); }
        });
    }

    updateStatus(connected) {
        // Update Internal State
        this.isConnected = connected;

        if (connected) this._liveStandby = false;
        this._postConnectionState();

        // Fire connected/disconnected events to parent app (e.g. mobile app via postMessage)
        // Guard with _lastReportedConnected to avoid duplicate events on redundant calls
        try {
            const wasConnected = this._lastReportedConnected;
            const isNowConnected = connected === true;
            const isNowDisconnected = connected === false;

            if (isNowConnected && !wasConnected) {
                this._lastReportedConnected = true;
                // Analytics + iframe (Wix/web): real sessions only
                this.trackCoachEvent('AI Coach Connected', {});
            } else if (isNowDisconnected && wasConnected) {
                this._lastReportedConnected = false;
                // Analytics + iframe (Wix/web)
                this.trackCoachEvent('AI Coach Disconnected', {});
            }
            // Native bridge (iOS/Android): whether the coach takes a message now.
            if (isNowConnected) this._reportBridgeReady(true);
            else if (isNowDisconnected) this._reportBridgeReady(false);
        } catch (_) {
            // Never let event dispatch break the connection flow
        }

        // Delegate to UI Layout
        if (window.uiLayout && typeof window.uiLayout.updateStatusDot === 'function') {
            window.uiLayout.updateStatusDot(this, connected);
        } else {
            // Fallback if uiLayout not ready (legacy)
            if (this.statusDot) {
                if (connected) this.statusDot.classList.add('connected');
                else this.statusDot.classList.remove('connected');
            }
        }

        // Delegate Mic Toggle visibility/state
        if (window.uiLayout && typeof window.uiLayout.updateMicToggleVisibility === 'function') {
            window.uiLayout.updateMicToggleVisibility(this);
        }
    }
}

class PreviewSession {
    constructor(app) {
        this.app = app;
        this.pc = null;
        this.dataChannel = null;
        this.remoteAudio = null;
        this.connected = false;
        this.connecting = false;
        this.connectPromise = null;
        this.pendingResponses = new Set();
        this.oneShot = null;
        this.idleTimer = null;
        this.lastVoice = null;
        this._sessionReady = null;
        this._sessionReadyResolver = null;
    }

    isActive() {
        return !!(this.oneShot && this.oneShot.active);
    }

    async playPreview({ voice, promptText, expectedText = '', estimatedMs = 0, styleInstructions = '', retryCount = 0 }) {
        const text = (promptText || '').trim();
        if (!text) return false;

        // Always start a fresh preview session to ensure voice takes effect.
        if (this.connected || this.pc || this.dataChannel) {
            this.close();
        }
        await this.ensureConnected();
        await this.configureSession(voice, styleInstructions);
        await this._waitForSessionUpdate(2000);

        if (this.isActive()) {
            await this.cancelActivePreview();
        }

        let resolveStarted = null;
        const startedPromise = new Promise((resolve) => { resolveStarted = resolve; });

        this.oneShot = {
            active: true,
            responseId: null,
            expectedText: expectedText || '',
            transcript: '',
            promptText: text,
            voice: voice || 'marin',
            retryCount: retryCount || 0,
            _resolveStarted: resolveStarted,
            _startedResolved: false,
            startedAt: Date.now(),
            restoreDelayMs: Number.isFinite(estimatedMs) ? Math.max(0, estimatedMs) : 0
        };

        this._clearIdleTimer();
        this.lastPreview = {
            voice: voice || 'marin',
            promptText: text,
            expectedText: expectedText || '',
            estimatedMs: Number.isFinite(estimatedMs) ? Math.max(0, estimatedMs) : 0,
            styleInstructions: styleInstructions || '',
            retryCount: retryCount || 0
        };

        this.sendMessage({
            type: 'conversation.item.create',
            item: {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text }]
            }
        });
        const responseConfig = {
            type: 'response.create'
        };
        console.log('[Erica Preview] response.create');
        this.sendMessage(responseConfig);
        this._kickAudioPlayback();

        const started = await Promise.race([
            startedPromise,
            this._sleep(15_000).then(() => false)
        ]);

        setTimeout(() => {
            if (this.oneShot && this.oneShot.active && Date.now() - this.oneShot.startedAt > 20_000) {
                this._endOneShot();
            }
        }, 21_000);

        return !!started;
    }

    async cancelActivePreview() {
        if (!this.isActive()) return false;

        if (this.dataChannel && this.dataChannel.readyState === 'open') {
            if (this.oneShot && this.oneShot.responseId) {
                this.sendMessage({
                    type: 'response.cancel',
                    response_id: this.oneShot.responseId
                });
            } else {
                this.sendMessage({ type: 'input_audio_buffer.clear' });
            }
        }

        this._stopAudio();
        this._endOneShot();
        return true;
    }

    async ensureConnected() {
        if (this.connected && this.dataChannel && this.dataChannel.readyState === 'open') return;
        if (this.connected && (!this.dataChannel || this.dataChannel.readyState !== 'open')) {
            this.close();
        }
        if (this.connecting && this.connectPromise) return this.connectPromise;
        this.connecting = true;
        this.connectPromise = this._connect().finally(() => {
            this.connecting = false;
        });
        return this.connectPromise;
    }

    async _connect() {
        try {
            this.pc = new RTCPeerConnection({
                iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
            });

            this.pc.addTransceiver('audio', { direction: 'recvonly' });

            this.remoteAudio = document.createElement('audio');
            this.remoteAudio.autoplay = true;
            this.remoteAudio.volume = 1.0;
            this.remoteAudio.muted = false;
            this.remoteAudio.style.display = 'none';
            document.body.appendChild(this.remoteAudio);

            this.remoteAudio.oncanplay = () => {
                this.remoteAudio.play().catch(() => { });
            };

            this.pc.ontrack = (event) => {
                if (event.track.kind !== 'audio') return;
                const stream = new MediaStream([event.track]);
                if (!this.remoteAudio.srcObject || this.remoteAudio.srcObject !== stream) {
                    this.remoteAudio.srcObject = stream;
                }
                this.remoteAudio.play().catch(() => { });
            };

            this.pc.ondatachannel = (event) => {
                if (event?.channel) {
                    this._setDataChannel(event.channel);
                }
            };

            this._setDataChannel(this.pc.createDataChannel('oai-events'));

            const offer = await this.pc.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: false
            });
            await this.pc.setLocalDescription(offer);

            // GA API: wait for ICE gathering to complete
            if (this.pc.iceGatheringState !== 'complete') {
                await new Promise((resolve) => {
                    const checkState = () => {
                        if (this.pc.iceGatheringState === 'complete') {
                            this.pc.removeEventListener('icegatheringstatechange', checkState);
                            resolve();
                        }
                    };
                    this.pc.addEventListener('icegatheringstatechange', checkState);
                    setTimeout(() => {
                        this.pc.removeEventListener('icegatheringstatechange', checkState);
                        resolve();
                    }, 5000);
                });
            }

            const response = await fetch(this.app.apiUrl('/api/proxy/realtime'), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/sdp'
                },
                body: this.pc.localDescription.sdp
            });

            if (!response.ok) {
                let errorText = '';
                try {
                    errorText = await response.text();
                } catch (e) {
                    errorText = response.statusText;
                }
                throw new Error(`Preview API Error (${response.status}): ${errorText || response.statusText}`);
            }

            const answerSdp = await response.text();
            await this.pc.setRemoteDescription(new RTCSessionDescription({
                type: 'answer',
                sdp: answerSdp
            }));

            await this._waitForDataChannelOpen(12_000);
            this.connected = true;
        } catch (err) {
            this.close();
            throw err;
        }
    }

    async configureSession(voice, styleInstructions = '') {
        const nextVoice = String(voice || '').toLowerCase();

        const instructions =
            'You are a preview voice reader. Only read exactly the text provided between <preview> tags. ' +
            'Do not add, remove, or change any words. No extra commentary.' +
            (styleInstructions ? `\n\n${styleInstructions}` : '');

        this._sessionReady = new Promise((resolve) => {
            this._sessionReadyResolver = resolve;
        });

        // No `model` field: session.update cannot change it (see the other
        // configureSession() above for why), and this preview connection
        // also goes through the server's REALTIME_MODEL-driven proxy.
        const payload = {
            type: 'session.update',
            session: {
                type: 'realtime',
                instructions,
                output_modalities: ['audio'],
                audio: {
                    input: {
                        transcription: {
                            model: 'whisper-1'
                        },
                        turn_detection: {
                            type: 'server_vad',
                            // Threshold 0.5 is the OpenAI default and makes
                            // barge-in feel natural. 0.95 (the old value)
                            // meant the user had to nearly shout to be heard
                            // over Erica's own TTS. Silence window trimmed
                            // to 700 ms so short user acknowledgements
                            // ("uh-huh") don't get merged into one long turn.
                            threshold: 0.5,
                            prefix_padding_ms: 300,
                            silence_duration_ms: 700
                        }
                    },
                    output: {
                        voice: voice || 'marin'
                    }
                }
            }
        };

        console.log('[Erica Preview] session.update', {
            voice: payload.session.voice,
            hasStyle: !!styleInstructions,
            styleLen: styleInstructions ? styleInstructions.length : 0
        });
        this.sendMessage(payload);
        this.lastVoice = nextVoice;
    }

    sendMessage(payload) {
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
            throw new Error('Preview dataChannel not ready');
        }
        this.dataChannel.send(JSON.stringify(payload));
    }

    _handleMessage(message) {
        if (!message || !message.type) return;
        if (message.type === 'session.updated') {
            console.log('[Erica Preview] session.updated', {
                voice: message?.session?.voice || null,
                modalities: message?.session?.modalities || null
            });
            if (this._sessionReadyResolver) {
                this._sessionReadyResolver(true);
                this._sessionReadyResolver = null;
            }
        } else if (message.type === 'error') {
            console.warn('[Erica Preview] error', message);
        } else if (message.type === 'output_audio_transcription.delta') {
            if (this.oneShot && this.oneShot.active && typeof message.delta === 'string') {
                this.oneShot.transcript = (this.oneShot.transcript || '') + message.delta;
            }
        } else if (message.type === 'output_audio_transcription.completed') {
            if (this.oneShot && this.oneShot.active) {
                const completed = message?.item?.transcript || message?.transcript || null;
                if (completed) {
                    this.oneShot.transcript = completed;
                }
            }
        } else if (message.type === 'response.created') {
            if (this.oneShot && this.oneShot.active && !this.oneShot.responseId && message.response?.id) {
                this.oneShot.responseId = message.response.id;
                this.pendingResponses.add(message.response.id);
                try {
                    if (this.oneShot._resolveStarted && !this.oneShot._startedResolved) {
                        this.oneShot._startedResolved = true;
                        this.oneShot._resolveStarted(true);
                    }
                } catch (_) { }
            }
        } else if (message.type === 'response.done') {
            if (this.oneShot && this.oneShot.responseId && message.response?.id === this.oneShot.responseId) {
                const shouldRetry = this._shouldRetryPreviewTranscript(message);
                this._endOneShot();
                if (shouldRetry) {
                    console.log('[Erica Preview] retrying preview (preface detected)');
                    this._retryLastPreview();
                }
            }
        }
    }

    _shouldRetryPreviewTranscript(message) {
        if (!this.oneShot || !this.oneShot.expectedText) return false;
        if ((this.oneShot.retryCount || 0) >= 1) return false;
        const transcript = this._extractPreviewTranscript(message) || this.oneShot.transcript || '';
        if (!transcript) return false;
        const expected = this.oneShot.expectedText || '';
        const normExpected = this._normalizePreviewText(expected);
        const normTranscript = this._normalizePreviewText(transcript);
        if (!normExpected) return false;
        return !normTranscript.startsWith(normExpected);
    }

    _retryLastPreview() {
        if (!this.lastPreview) return;
        if ((this.lastPreview.retryCount || 0) >= 1) return;
        const nextRetry = (this.lastPreview.retryCount || 0) + 1;
        const nextPrompt = this.lastPreview.promptText;
        const payload = {
            ...this.lastPreview,
            promptText: nextPrompt,
            retryCount: nextRetry
        };
        this.lastPreview = payload;
        setTimeout(() => {
            this.playPreview(payload).catch(() => { });
        }, 150);
    }

    _extractPreviewTranscript(message) {
        const output = message?.response?.output;
        if (!Array.isArray(output)) return null;
        for (const item of output) {
            if (item?.transcript && typeof item.transcript === 'string') {
                return item.transcript;
            }
            if (item?.text && typeof item.text === 'string') {
                return item.text;
            }
            if (Array.isArray(item?.content)) {
                for (const part of item.content) {
                    if (part?.transcript && typeof part.transcript === 'string') return part.transcript;
                    if (part?.text && typeof part.text === 'string') return part.text;
                    if (part?.output_text?.text && typeof part.output_text.text === 'string') return part.output_text.text;
                }
            }
        }
        return null;
    }

    _normalizePreviewText(text) {
        return String(text || '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    _setDataChannel(channel) {
        if (!channel) return;
        if (this.dataChannel && this.dataChannel !== channel) {
            try {
                this.dataChannel.close();
            } catch (_) { }
        }
        this.dataChannel = channel;
        this.dataChannel.onmessage = (event) => {
            try {
                const message = JSON.parse(event.data);
                this._handleMessage(message);
            } catch (_) { }
        };
        this.dataChannel.onopen = () => {
            this.connected = true;
        };
        this.dataChannel.onclose = () => {
            this.connected = false;
        };
        this.dataChannel.onerror = () => {
            this.connected = false;
        };
    }

    _endOneShot() {
        if (!this.oneShot) return;
        const responseId = this.oneShot.responseId;
        try {
            if (this.oneShot._resolveStarted && !this.oneShot._startedResolved) {
                this.oneShot._startedResolved = true;
                this.oneShot._resolveStarted(false);
            }
        } catch (_) { }
        this.oneShot = null;
        if (responseId) {
            this.pendingResponses.delete(responseId);
        }
        this._scheduleIdleClose();
    }

    _scheduleIdleClose() {
        this._clearIdleTimer();
        this.idleTimer = setTimeout(() => {
            this.close();
        }, 30_000);
    }

    _clearIdleTimer() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    _stopAudio() {
        if (!this.remoteAudio) return;
        try {
            this.remoteAudio.pause();
            this.remoteAudio.currentTime = 0;
        } catch (_) { }
        try {
            this.remoteAudio.srcObject = null;
        } catch (_) { }
    }

    _kickAudioPlayback() {
        if (!this.remoteAudio) return;
        const tryPlay = () => {
            this.remoteAudio.play().catch((error) => {
                if (error && error.name === 'NotAllowedError') {
                    const enableAudio = () => {
                        this.remoteAudio.play().catch(() => { });
                        document.removeEventListener('click', enableAudio);
                    };
                    document.addEventListener('click', enableAudio, { once: true });
                }
            });
        };
        tryPlay();
        setTimeout(tryPlay, 300);
        setTimeout(tryPlay, 800);
    }

    async _waitForSessionUpdate(timeoutMs = 1500) {
        if (!this._sessionReady) return;
        const ready = this._sessionReady;
        this._sessionReady = null;
        await Promise.race([
            ready,
            this._sleep(timeoutMs)
        ]);
        this._sessionReadyResolver = null;
    }

    _waitForDataChannelOpen(timeoutMs = 10_000) {
        const start = Date.now();
        return new Promise((resolve, reject) => {
            const tick = () => {
                if (this.dataChannel && this.dataChannel.readyState === 'open') return resolve();
                if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for preview data channel'));
                setTimeout(tick, 100);
            };
            tick();
        });
    }

    _sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    close() {
        this._clearIdleTimer();
        this._stopAudio();
        if (this.dataChannel) {
            try {
                this.dataChannel.close();
            } catch (_) { }
            this.dataChannel = null;
        }
        if (this.pc) {
            try {
                this.pc.close();
            } catch (_) { }
            this.pc = null;
        }
        if (this.remoteAudio) {
            try {
                this.remoteAudio.remove();
            } catch (_) { }
            this.remoteAudio = null;
        }
        this.connected = false;
        this.connecting = false;
        this.connectPromise = null;
        this.lastVoice = null;
        this.pendingResponses.clear();
        this.oneShot = null;
    }
}

// Initialize the chat bot when the page loads
document.addEventListener('DOMContentLoaded', () => {
    const bot = new VoiceChatBot();
    // Expose for console testing (e.g. window._erica._qcTestEnabled = true)
    window._erica = bot;
});

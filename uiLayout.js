(function (global) {
    /**
     * Initialize UI layout: query DOM elements and wire UI event handlers.
     * Mutates the provided app instance to set element references.
     */
    function initLayout(app) {
        if (!app) return;

        // --- Element queries ---
        // Hidden/Functional elements
        app.apiKeyInput = document.getElementById('apiKeyInput'); // Hidden
        app.connectButton = document.getElementById('connectButton'); // Hidden
        app.voiceList = document.getElementById('voiceList'); // Hidden

        // Main UI Elements
        app.chatMessages = document.getElementById('chatMessages');
        app.chatLoader = document.getElementById('chatLoader');

        // Call mode panel (appears when recording/call is active)
        app.callModePanel = document.getElementById('callModePanel');
        app.callModeAvatarImg = document.getElementById('callModeAvatarImg');
        app.callModeAvatarVideo = document.getElementById('callModeAvatarVideo');
        app.callModeSpeakingVideo = document.getElementById('callModeSpeakingVideo');
        app.callModeWaveVideo = document.getElementById('callModeWaveVideo');
        app.callSpeakerBtn = document.getElementById('callSpeakerBtn');
        app.centerCoachAvatar = document.getElementById('centerCoachAvatar');
        app.voiceBars = document.getElementById('voiceBars');
        app.callSpeakerOnIcon = document.getElementById('callSpeakerOnIcon');
        app.callSpeakerOffIcon = document.getElementById('callSpeakerOffIcon');
        app.callMicMuteBtn = document.getElementById('callMicMuteBtn');
        app.callMicOnIcon = document.getElementById('callMicOnIcon');
        app.callMicOffIcon = document.getElementById('callMicOffIcon');

        // Header actions
        app.backToCoachListBtn = document.getElementById('backToCoachListBtn');
        app.moreMenuBtn = document.getElementById('moreMenuBtn');
        app.moreMenu = document.getElementById('moreMenu');
        app.menuChangeCoachName = document.getElementById('menuChangeCoachName');
        app.menuSwitchCoachingStyle = document.getElementById('menuSwitchCoachingStyle');
        app.menuClearConversation = document.getElementById('menuClearConversation');
        app.menuSpeedItems = Array.from(document.querySelectorAll('.menuSpeedItem'));
        app.voiceSpeedSection = document.getElementById('voiceSpeedSection');

        // Status Indicators
        app.connectionStatusDot = document.getElementById('connectionStatusDot');
        app.connectionStatusText = document.getElementById('connectionStatusText');
        app.agentNameDisplay = document.getElementById('agentNameDisplay');
        app.coachTypeText = document.getElementById('coachTypeText');
        app.headerAvatar = document.getElementById('headerAvatar');

        // Backward-compatible aliases used throughout `app.js`
        // - `statusText` is used to display the current coach/voice label in legacy UI
        // - `currentVoiceThumb` is used as the active coach avatar/thumb (and for message avatars)
        app.statusText = app.agentNameDisplay || app.statusText || null;
        try {
            const headerImg = app.headerAvatar ? app.headerAvatar.querySelector('img') : null;
            const headerVideo = app.headerAvatar ? app.headerAvatar.querySelector('video') : null;
            app.currentVoiceThumb = headerImg || app.currentVoiceThumb || null;
            app.currentVoiceVideo = headerVideo || app.currentVoiceVideo || null;
        } catch (_) {
            app.currentVoiceThumb = app.currentVoiceThumb || null;
            app.currentVoiceVideo = app.currentVoiceVideo || null;
        }

        // Input & Controls
        app.textInput = document.getElementById('userTextInput'); // New ID
        app.sendTextButton = document.getElementById('sendMessageBtn'); // New ID
        app.dictationButton = document.getElementById('dictationBtn');
        app.inputWrapper = document.getElementById('inputWrapper');
        app.attachmentButton = document.getElementById('attachmentButton');
        app.attachmentInput = document.getElementById('attachmentInput');
        app.attachmentPreview = document.getElementById('attachmentPreview');
        app.attachmentStatus = document.getElementById('attachmentStatus');
        app.callEndedNotice = document.getElementById('callEndedNotice');
        app.pendingAttachments = Array.isArray(app.pendingAttachments) ? app.pendingAttachments : [];

        // Mic Controls
        app.micToggleButton = document.getElementById('micToggleBtn'); // New ID
        app.callButton = app.micToggleButton; // Legacy alias for app.js compatibility
        app.micIcon = document.getElementById('micIcon');
        app.micStopIcon = document.getElementById('micStopIcon');
        app.micRipple = document.getElementById('micRipple');

        // Sound Controls (legacy support, though not in new UI explicitly yet)
        app.soundButton = document.getElementById('soundButton');
        app.isSoundEnabled = true;

        // Coach name modal
        app.coachNameModal = document.getElementById('coachNameModal');
        app.coachNameBackdrop = document.getElementById('coachNameBackdrop');
        app.coachNameInput = document.getElementById('coachNameInput');
        app.coachNameCount = document.getElementById('coachNameCount');
        app.coachNameCloseBtn = document.getElementById('coachNameCloseBtn');
        app.coachNameCancelBtn = document.getElementById('coachNameCancelBtn');
        app.coachNameSaveBtn = document.getElementById('coachNameSaveBtn');

        // Legacy/Compat elements (keep null checks safe)
        app.voiceMenu = document.getElementById('voiceMenu');
        app.voiceMenuOverlay = document.getElementById('voiceMenuOverlay');

        // Scroll-to-bottom floating button — appears when the user has
        // scrolled up from the latest message. Small helper wired directly
        // here since the behavior is purely UI, no app-state dependency.
        (function setupScrollToBottom() {
            const btn = document.getElementById('scrollToBottomBtn');
            const scrollContainer = document.getElementById('chatContainer');
            if (!btn || !scrollContainer) return;

            const NEAR_BOTTOM_THRESHOLD_PX = 80;

            // Expose a shared "is user near the bottom?" test on the app so
            // scroll-follow decisions (e.g. auto-scroll on assistant final)
            // can respect the user's intent — if they scrolled up to read
            // history, don't yank them back down. Matches ChatGPT / Claude
            // scroll behaviour.
            app.isChatNearBottom = function () {
                if (typeof window.coachUiRules?.isNearBottom === 'function') {
                    return window.coachUiRules.isNearBottom(
                        scrollContainer.scrollHeight,
                        scrollContainer.scrollTop,
                        scrollContainer.clientHeight,
                        NEAR_BOTTOM_THRESHOLD_PX
                    );
                }
                const distance = scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;
                return distance <= NEAR_BOTTOM_THRESHOLD_PX;
            };

            // TT-2243: the chat follows its latest message with instant jumps.
            // #chatContainer has Tailwind's scroll-smooth, so a scrollTop write
            // (and scrollTo with behavior 'auto') animated. While a restored
            // history or a streaming reply grew the list, the animation lagged
            // behind, isChatNearBottom() turned false and the follow stopped:
            // the chat opened at its oldest messages, or stopped mid-way. One
            // write with scroll-behavior auto set inline is instant in every
            // browser (the 'instant' keyword is missing from older WebKit).
            app.jumpChatToLatest = function () {
                const prev = scrollContainer.style.scrollBehavior;
                scrollContainer.style.scrollBehavior = 'auto';
                scrollContainer.scrollTop = scrollContainer.scrollHeight;
                scrollContainer.style.scrollBehavior = prev;
            };

            // Opening on a history (restored from this browser, or merged from
            // the server): at the latest message, and kept there while the
            // layout settles (avatars, fonts, the composer's height), unless
            // the user scrolls, touches or presses a key in the chat first.
            app.openChatAtLatest = function () {
                app.jumpChatToLatest();
                let touched = false;
                const mark = () => { touched = true; };
                const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
                events.forEach((e) => scrollContainer.addEventListener(e, mark, { passive: true }));
                const again = () => { if (!touched) app.jumpChatToLatest(); };
                requestAnimationFrame(again);
                [150, 500, 1200].forEach((ms) => setTimeout(again, ms));
                setTimeout(() => events.forEach((e) => scrollContainer.removeEventListener(e, mark)), 1300);
            };

            // Scroll so a specific message element's TOP sits at the top of
            // the visible viewport (with a small offset). Used on assistant
            // final so the user starts reading from the beginning of the
            // response without having to scroll up manually.
            app.scrollMessageTopIntoView = function (el) {
                if (!el || !scrollContainer) return;
                const offset = 8; // tiny headroom
                const containerRect = scrollContainer.getBoundingClientRect();
                const elementRect = el.getBoundingClientRect();
                const elTop = elementRect.top - containerRect.top + scrollContainer.scrollTop;
                scrollContainer.scrollTo({ top: Math.max(0, elTop - offset), behavior: 'smooth' });
            };

            // Shared with trackComposerHeight()/setCallModePanelOpen() below,
            // which is why it lives on `app`: the button also stays hidden
            // during a call (there's no useful "scroll the text history"
            // action mid-call), not just when the user is already near the
            // bottom.
            app.updateScrollToBottomVisibility = function () {
                const callPanelOpen = !!app._callPanelOpen;
                if (callPanelOpen || app.isChatNearBottom()) {
                    btn.classList.add('hidden');
                } else {
                    btn.classList.remove('hidden');
                }
            };

            scrollContainer.addEventListener('scroll', app.updateScrollToBottomVisibility, { passive: true });
            btn.addEventListener('click', () => {
                scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' });
            });

            // Recheck when content grows (new messages/pills appended). Node
            // additions inside chatMessages are the main trigger — a small
            // MutationObserver is cheaper than polling.
            const chatMsgs = document.getElementById('chatMessages');
            if (chatMsgs && typeof MutationObserver !== 'undefined') {
                const mo = new MutationObserver(() => app.updateScrollToBottomVisibility());
                mo.observe(chatMsgs, { childList: true, subtree: false });
            }

            // Initial state
            app.updateScrollToBottomVisibility();
        })();

        // State
        app.isBotSpeaking = false;
        app.currentVideoState = 'idle';

        // --- Check for saved state and determine initial UI ---
        // If we have a valid saved session, hide the coach selection and auto-resume
        if (typeof app.shouldShowCoachSelection === 'function') {
            const showSelection = app.shouldShowCoachSelection();

            if (!showSelection) {
                // Hide coach selection modal
                setVoiceMenuOpen(app, false);
                // console.log('[Erica] Auto-resuming from saved state');
            } else {
                // Show coach selection modal (default behavior)
                setVoiceMenuOpen(app, true);
                // console.log('[Erica] No saved state, showing coach selection');
            }
        }

        // --- Event listeners ---

        // Coach/Voice Selection Logic
        app.voiceMenuItems = Array.from(document.querySelectorAll('.voice-menu-item'));
        if (app.voiceMenuItems && app.voiceMenuItems.length > 0) {
            app.voiceMenuItems.forEach((item) => {
                item.addEventListener('click', () => {
                    // Only allow voice change when connected but not recording
                    if (!app.isConnected || app.isRecording) {
                        // Optional: Add visual feedback if locked?
                        return;
                    }

                    const voice = item.getAttribute('data-voice');
                    const thumb = item.getAttribute('data-thumb');
                    const character = item.getAttribute('data-character');

                    if (voice && voice !== app.selectedVoice) {
                        console.log('[Erica] Changing voice to', voice, '(' + character + ')');

                        // Update app state (methods usually on app instance)
                        if (typeof app.setSelectedVoice === 'function') {
                            app.setSelectedVoice(voice, thumb, character);
                        }

                        // Close menu
                        const overlay = document.getElementById('voiceMenuOverlay');
                        if (overlay) overlay.style.display = 'none';

                        // Update Active State in UI
                        // Remove active from all
                        app.voiceMenuItems.forEach(mi => {
                            mi.classList.remove('active');
                            mi.querySelector('.group-\\[\\.active\\]\\:opacity-100')?.classList.remove('opacity-100');
                            mi.querySelector('.group-\\[\\.active\\]\\:opacity-100')?.classList.add('opacity-0');
                        });
                        // Add to current
                        item.classList.add('active');
                        item.querySelector('.group-\\[\\.active\\]\\:opacity-100')?.classList.remove('opacity-0');
                        item.querySelector('.group-\\[\\.active\\]\\:opacity-100')?.classList.add('opacity-100');

                        // Trigger reconnect if needed
                        if (app.isConnected && typeof app.reconnectWithNewVoice === 'function') {
                            app.reconnectWithNewVoice();
                        }
                    } else if (voice === app.selectedVoice) {
                        // Just close if same
                        const overlay = document.getElementById('voiceMenuOverlay');
                        if (overlay) overlay.style.display = 'none';
                    }
                });
            });
        }

        // --- Input Handlers ---
        if (app.textInput) {
            app.textInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    app.sendTextMessage();
                }
            });
            app.textInput.addEventListener('input', () => {
                updateTextButtonVisibility(app);
                // Restore from on hold as soon as user starts typing
                if (app.isOnHold && app.isConnected) {
                    app.isOnHold = false;
                    updateStatusDot(app, 'connected');
                    if (typeof app.startSessionInactivityTimer === 'function') {
                        app.startSessionInactivityTimer();
                    }
                }
            });
        }

        if (app.sendTextButton) {
            app.sendTextButton.addEventListener('click', () => app.sendTextMessage());
        }

        setupAttachments(app);

        // #40: a Live call the cost limits ended; one tap starts it again.
        if (app.callEndedNotice) {
            app.callEndedNotice.addEventListener('click', () => {
                if (typeof app._resumeAfterCut === 'function') app._resumeAfterCut();
            });
        }

        if (app.dictationButton) {
            setupDictation(app);
        }

        // Must run from page load, not only when a call opens: quick-action
        // chips can make the composer taller in plain text mode too (no call
        // involved at all), and #chatContainer's padding needs to track that
        // from the start or the very first pill reveal bleeds a message
        // behind the composer.
        trackComposerHeight(app);

        if (app.micToggleButton) {
            app.micToggleButton.addEventListener('click', () => {
                app.toggleMicTrack();
            });
        }

        // More menu (3-dot dropdown)
        if (app.moreMenuBtn && app.moreMenu) {
            app.moreMenuBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const next = !isMoreMenuOpen(app);
                setMoreMenuOpen(app, next);
            });
        }
        // Header chip: the coach's face and name; opens the image cards (#35 c).
        const coachChip = document.getElementById('coachChip');
        if (coachChip) coachChip.addEventListener('click', (e) => { e.preventDefault(); if (typeof app._openCoachChip === 'function') app._openCoachChip(); });

        if (app.menuChangeCoachName) {
            app.menuChangeCoachName.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                setMoreMenuOpen(app, false);

                // Analytics: Clicked Change Persona Name
                if (typeof app.trackCoachEvent === 'function') {
                    app.trackCoachEvent('Clicked Change Persona Name', {});
                }

                if (typeof app.promptCoachNameChange === 'function') {
                    app.promptCoachNameChange();
                }
            });
        }

        // Coach name modal handlers
        const updateCoachNameCount = () => {
            if (!app.coachNameInput || !app.coachNameCount || !app.coachNameSaveBtn) return;
            const raw = app.coachNameInput.value || '';
            const trimmed = raw.trim();
            app.coachNameCount.textContent = `${trimmed.length}/9`;
            app.coachNameSaveBtn.disabled = trimmed.length === 0 || trimmed.length > 9;
        };

        if (app.coachNameInput) {
            app.coachNameInput.addEventListener('input', updateCoachNameCount);
            app.coachNameInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!app.coachNameSaveBtn?.disabled) {
                        app.coachNameSaveBtn?.click();
                    }
                }
            });
        }
        if (app.coachNameCloseBtn) {
            app.coachNameCloseBtn.addEventListener('click', () => {
                if (typeof app.closeCoachNameModal === 'function') app.closeCoachNameModal();
            });
        }
        if (app.coachNameCancelBtn) {
            app.coachNameCancelBtn.addEventListener('click', () => {
                if (typeof app.closeCoachNameModal === 'function') app.closeCoachNameModal();
            });
        }
        if (app.coachNameBackdrop) {
            app.coachNameBackdrop.addEventListener('click', () => {
                if (typeof app.closeCoachNameModal === 'function') app.closeCoachNameModal();
            });
        }
        if (app.coachNameSaveBtn) {
            app.coachNameSaveBtn.addEventListener('click', () => {
                const trimmed = (app.coachNameInput?.value || '').trim();
                if (!trimmed || trimmed.length > 9) return;
                if (typeof app.setCoachDisplayName === 'function') {
                    app.setCoachDisplayName(trimmed, 'menu');
                }
                if (typeof app.closeCoachNameModal === 'function') app.closeCoachNameModal();
            });
        }

        app.openCoachNameModal = function (name) {
            if (!app.coachNameModal || !app.coachNameInput) return;
            app.coachNameInput.value = String(name || '').trim();
            if (app.coachNameCount) {
                const len = app.coachNameInput.value.trim().length;
                app.coachNameCount.textContent = `${len}/9`;
            }
            if (app.coachNameSaveBtn) {
                const len = app.coachNameInput.value.trim().length;
                app.coachNameSaveBtn.disabled = len === 0 || len > 9;
            }
            app.coachNameModal.classList.remove('hidden');
            app.coachNameModal.classList.add('flex');
            setTimeout(() => {
                try { app.coachNameInput.focus(); } catch (_) { }
            }, 0);
        };
        app.closeCoachNameModal = function () {
            if (!app.coachNameModal) return;
            app.coachNameModal.classList.add('hidden');
            app.coachNameModal.classList.remove('flex');
        };
        if (app.menuSwitchCoachingStyle) {
            app.menuSwitchCoachingStyle.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                // Prevent switching coaches during voice mode
                if (app.isRecording) return;
                setMoreMenuOpen(app, false);
                // Re-open coach picker
                setVoiceMenuOpen(app, true);
            });
        }
        if (app.menuClearConversation) {
            app.menuClearConversation.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                setMoreMenuOpen(app, false);

                // Show custom confirmation modal (window.confirm is blocked in WebViews)
                const modal = document.getElementById('clearConversationModal');
                if (modal) {
                    modal.classList.remove('hidden');
                    modal.classList.add('flex');
                } else {
                    // Fallback if modal HTML is missing
                    if (typeof app.clearConversation === 'function') app.clearConversation();
                }
            });
        }

        // Clear conversation modal button handlers
        const clearModal = document.getElementById('clearConversationModal');
        const clearConfirmBtn = document.getElementById('clearConversationConfirm');
        const clearCancelBtn = document.getElementById('clearConversationCancel');
        const clearBackdrop = document.getElementById('clearConversationBackdrop');

        const closeClearModal = () => {
            if (clearModal) {
                clearModal.classList.add('hidden');
                clearModal.classList.remove('flex');
            }
        };

        if (clearConfirmBtn) {
            clearConfirmBtn.addEventListener('click', () => {
                closeClearModal();
                if (typeof app.clearConversation === 'function') {
                    app.clearConversation();
                }
            });
        }
        if (clearCancelBtn) {
            clearCancelBtn.addEventListener('click', closeClearModal);
        }
        if (clearBackdrop) {
            clearBackdrop.addEventListener('click', closeClearModal);
        }
        if (app.menuSpeedItems && app.menuSpeedItems.length > 0) {
            app.menuSpeedItems.forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const speed = btn.getAttribute('data-speed');
                    if (speed && typeof app.setVoiceSpeed === 'function') {
                        app.setVoiceSpeed(speed);
                    }
                    updateMoreMenuSpeedChecks(app);
                    setMoreMenuOpen(app, false);
                });
            });
        }

        // Close menu on outside click / Escape
        document.addEventListener('click', (e) => {
            if (!isMoreMenuOpen(app)) return;
            if (app.moreMenu && app.moreMenu.contains(e.target)) return;
            if (app.moreMenuBtn && app.moreMenuBtn.contains(e.target)) return;
            setMoreMenuOpen(app, false);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            if (isMoreMenuOpen(app)) {
                setMoreMenuOpen(app, false);
                return;
            }
            minimiseOnEscape(app, e);
        });

        // Call panel buttons
        if (app.callSpeakerBtn) {
            app.callSpeakerBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (typeof app.toggleSound === 'function') app.toggleSound();
                updateCallPanelSpeakerUI(app);
            });
        }
        if (app.callMicMuteBtn) {
            app.callMicMuteBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (typeof app.toggleSelfMute === 'function') {
                    app.toggleSelfMute();
                }
                updateCallPanelMicUI(app);
            });
        }
        // Back arrow should re-open the coach picker
        if (app.backToCoachListBtn) {
            app.backToCoachListBtn.addEventListener('click', (e) => {
                e.preventDefault();
                // Avoid switching coaches mid-call; user can stop recording first.
                if (app.isRecording) return;
                if (typeof messageToApp === 'function') {
                    messageToApp({ action: 'ericaOnBackClick' });
                }
                setVoiceMenuOpen(app, true);
            });
        }

        // Expose global method for Android system back button — calls same logic as back arrow
        window.ericaGoBack = function () {
            if (app.isRecording) return;
            if (typeof messageToApp === 'function') {
                messageToApp({ action: 'ericaOnBackClick' });
            }
            setVoiceMenuOpen(app, true);
        };

        // Initialize state
        updateTextButtonVisibility(app);
        setCallModePanelOpen(app, false);
        updateMoreMenuSpeedChecks(app);

        // Hide voice speed controls for guest users
        hideSpeedControlsForGuests(app);

        // Coach list renderer (used by app.js after /api/erica-preparation returns companions)
        // IMPORTANT: bind to this specific app instance (avoid referencing an undefined global "app").
        app.renderCoachList = function (companions, navigatorResult) {
            return renderCoachList(app, companions, navigatorResult);
        };

        // Login prompt modal (shown when unauthenticated users try to use voice mode)
        app.loginPromptModal = document.getElementById('loginPromptModal');
        app.loginPromptBackdrop = document.getElementById('loginPromptBackdrop');
        app.loginPromptCloseBtn = document.getElementById('loginPromptCloseBtn');
        app.loginPromptYesBtn = document.getElementById('loginPromptYesBtn');
        app.loginPromptNoBtn = document.getElementById('loginPromptNoBtn');

        if (app.loginPromptCloseBtn) {
            app.loginPromptCloseBtn.addEventListener('click', () => {
                if (typeof app.hideLoginPrompt === 'function') app.hideLoginPrompt();
            });
        }
        /*if (app.loginPromptBackdrop) {
            app.loginPromptBackdrop.addEventListener('click', () => {
                if (typeof app.hideLoginPrompt === 'function') app.hideLoginPrompt();
            });
        }*/
        if (app.loginPromptNoBtn) {
            app.loginPromptNoBtn.addEventListener('click', () => {
                if (typeof app.hideLoginPrompt === 'function') app.hideLoginPrompt();
            });
        }
        if (app.loginPromptYesBtn) {
            app.loginPromptYesBtn.addEventListener('click', () => {
                // Analytics: user tapped "Yes, I Want Personalized Guidance"
                if (typeof app.trackCoachEvent === 'function') {
                    app.trackCoachEvent('Requested Sign Up', { Intent: 'voice' });
                }

                // Save intention to call so next load (with userId) auto-restores call mode
                if (typeof app.saveCurrentState === 'function') {
                    app.saveCurrentState('call');
                }

                // Redirect to signup/login page
                if (typeof app.handleLoginPromptAccept === 'function') {
                    app.handleLoginPromptAccept();
                } else {
                    // Send to parent iframe (Wix)
                    if (app.iframeMessaging && typeof app.iframeMessaging.sendToHost === 'function') {
                        console.log('[Erica] Sending login request via sendToHost...');
                        app.iframeMessaging.sendToHost({ action: "ericaRequestLogin" });
                    }
                    // Send to native app (iOS / Android)
                    if (typeof messageToApp === 'function') {
                        messageToApp({ action: "ericaRequestLogin" });
                    }
                }
                if (typeof app.hideLoginPrompt === 'function') app.hideLoginPrompt();
            });
        }

        app.showLoginPrompt = function () {
            if (!app.loginPromptModal) return;
            app.loginPromptModal.classList.remove('hidden');
            app.loginPromptModal.classList.add('flex');
            // Analytics: modal appeared
            if (typeof app.trackCoachEvent === 'function') {
                app.trackCoachEvent('Shown Sign Up Prompt', {});
            }
            // Send action to native app (iOS/Android) - like login button
            if (typeof messageToApp === 'function') {
                messageToApp({ action: "ericaShowSignUpPrompt" });
            }
        };
        app.hideLoginPrompt = function () {
            if (!app.loginPromptModal) return;
            app.loginPromptModal.classList.add('hidden');
            app.loginPromptModal.classList.remove('flex');
        };

        // Limit Reached Prompt (shown when questionsLimit is exceeded)
        app.limitReachedModal = document.getElementById('limitReachedModal');
        app.limitReachedBackdrop = document.getElementById('limitReachedBackdrop');
        app.limitReachedCloseBtn = document.getElementById('limitReachedCloseBtn');
        app.limitReachedOkBtn = document.getElementById('limitReachedOkBtn');

        app.hideLimitReachedPrompt = function () {
            if (!app.limitReachedModal) return;
            app.limitReachedModal.classList.add('hidden');
            app.limitReachedModal.classList.remove('flex');

            // Safeguard: Ensure recording is stopped when user acknowledges the limit
            if (typeof app.stopRecording === 'function') {
                console.log('[Erica] Limit modal closed - enforcing stopRecording (Force)');
                app.stopRecording(true);
            }
        };

        app.showLimitReachedPrompt = function () {
            if (!app.limitReachedModal) return;
            app.limitReachedModal.classList.remove('hidden');
            app.limitReachedModal.classList.add('flex');
            // Analytics: voice limit reached
            if (typeof app.trackCoachEvent === 'function') {
                app.trackCoachEvent('Voice Limit Reached', {});
            }
        };

        if (app.limitReachedCloseBtn) {
            app.limitReachedCloseBtn.addEventListener('click', app.hideLimitReachedPrompt);
        }
        if (app.limitReachedBackdrop) {
            app.limitReachedBackdrop.addEventListener('click', app.hideLimitReachedPrompt);
        }
        if (app.limitReachedOkBtn) {
            app.limitReachedOkBtn.addEventListener('click', app.hideLimitReachedPrompt);
        }

        // Voice Limit Upgrade Modal (shown when user clicks mic after limit reached)
        app.voiceUpgradeModal = document.getElementById('voiceUpgradeModal');
        app.voiceUpgradeBackdrop = document.getElementById('voiceUpgradeBackdrop');
        app.upgradeCloseBtn = document.getElementById('upgradeCloseBtn');
        app.upgradeYesBtn = document.getElementById('upgradeYesBtn');
        app.upgradeNoBtn = document.getElementById('upgradeNoBtn');

        app.hideVoiceLimitUpgradeModal = function () {
            if (!app.voiceUpgradeModal) return;
            app.voiceUpgradeModal.classList.add('hidden');
            app.voiceUpgradeModal.classList.remove('flex');
        };

        app.showVoiceLimitUpgradeModal = function () {
            if (!app.voiceUpgradeModal) return;
            app.voiceUpgradeModal.classList.remove('hidden');
            app.voiceUpgradeModal.classList.add('flex');
            // Analytics: upgrade prompt shown
            if (typeof app.trackCoachEvent === 'function') {
                app.trackCoachEvent('Shown Upgrade Prompt', {});
            }
        };

        if (app.upgradeCloseBtn) {
            app.upgradeCloseBtn.addEventListener('click', app.hideVoiceLimitUpgradeModal);
        }
        if (app.voiceUpgradeBackdrop) {
            app.voiceUpgradeBackdrop.addEventListener('click', app.hideVoiceLimitUpgradeModal);
        }
        if (app.upgradeNoBtn) {
            app.upgradeNoBtn.addEventListener('click', app.hideVoiceLimitUpgradeModal);
        }
        if (app.upgradeYesBtn) {
            app.upgradeYesBtn.addEventListener('click', () => {
                console.log('[Erica] User clicked "Yep, upgrade me"');

                // Analytics: upgrade requested
                if (typeof app.trackCoachEvent === 'function') {
                    app.trackCoachEvent('Requested Upgrade', {});
                }

                // Save intention to call so next load (after upgrade) auto-restores call mode
                if (typeof app.saveCurrentState === 'function') {
                    app.saveCurrentState('call');
                }

                // Send upgrade request to parent frame
                if (app.iframeMessaging && typeof app.iframeMessaging.sendToHost === 'function') {
                    console.log('[Erica] Sending upgrade request via sendToHost...');
                    app.iframeMessaging.sendToHost({ action: "ericaRequestUpgrade" });
                }

                // Send upgrade request to native app (iOS / Android)
                if (typeof messageToApp === 'function') {
                    messageToApp({ action: "ericaRequestUpgrade" });
                }

                app.hideVoiceLimitUpgradeModal();
            });
        }

        // Voice Inactivity Modal (shown when no audio detected for 30 seconds)
        app.voiceInactivityModal = document.getElementById('voiceInactivityModal');
        app.voiceInactivityBackdrop = document.getElementById('voiceInactivityBackdrop');
        app.voiceInactivityCloseBtn = document.getElementById('voiceInactivityCloseBtn');
        app.voiceInactivityContinueBtn = document.getElementById('voiceInactivityContinueBtn');

        app.hideVoiceInactivityModal = function () {
            if (!app.voiceInactivityModal) return;
            app.voiceInactivityModal.classList.add('hidden');
            app.voiceInactivityModal.classList.remove('flex');
        };

        app.showVoiceInactivityModal = function () {
            if (!app.voiceInactivityModal) return;
            app.voiceInactivityModal.classList.remove('hidden');
            app.voiceInactivityModal.classList.add('flex');
        };

        if (app.voiceInactivityCloseBtn) {
            app.voiceInactivityCloseBtn.addEventListener('click', () => {
                if (typeof app.resumeFromInactivity === 'function') {
                    app.resumeFromInactivity();
                }
            });
        }
        if (app.voiceInactivityBackdrop) {
            app.voiceInactivityBackdrop.addEventListener('click', () => {
                if (typeof app.resumeFromInactivity === 'function') {
                    app.resumeFromInactivity();
                }
            });
        }
        if (app.voiceInactivityContinueBtn) {
            app.voiceInactivityContinueBtn.addEventListener('click', () => {
                if (typeof app.resumeFromInactivity === 'function') {
                    app.resumeFromInactivity();
                }
            });
        }
        // --- Loader & UI State Helpers ---
        app.showLoader = function () {
            if (app.chatLoader && app.chatMessages) {
                // Determine insertion point:
                // If there are messages, we want to be *after* the last one.
                // Just appending ensures it's at the visual bottom.
                // Note: insertMessageInOrder sorts by timestamp, so new real messages 
                // will arrive and sorted correctly. The loader is untimestamped/ephemeral.

                //app.chatMessages.appendChild(app.chatLoader);

                app.chatLoader.classList.remove('hidden');
                // Scroll to bottom
                const container = document.getElementById('chatContainer');
                if (container) jumpToLatest(app, container);
            }
        };

        app.hideLoader = function () {
            if (app.chatLoader) {
                app.chatLoader.classList.add('hidden');
            }
        };

        app.setMicButtonState = function (state) {
            // state: 'enabled' | 'disabled'
            if (!app.micToggleButton) return;

            if (state === 'disabled') {
                app.micToggleButton.setAttribute('disabled', 'true');
                app.micToggleButton.classList.add('mic-disabled', 'pointer-events-none', 'opacity-50', 'cursor-not-allowed');
            } else {
                app.micToggleButton.removeAttribute('disabled');
                app.micToggleButton.classList.remove('mic-disabled', 'pointer-events-none', 'opacity-50', 'cursor-not-allowed');
            }
        };

        app.setMicSpeakingAnimation = function (isSpeaking) {
            // The FAB is the call action, not Erica's speaking indicator.
            // Output animation is driven by updateSpeakerLevel(), which is
            // gated by actual remote playback.
            if (app.micToggleButton) app.micToggleButton.classList.remove('speaking-pulse');
        };
    }

    function updateTextButtonVisibility(app) {
        if (!app.textInput || !app.sendTextButton) return;
        const hasText = typeof window.coachUiRules?.hasSendableText === 'function'
            ? window.coachUiRules.hasSendableText(app.textInput.value)
            : app.textInput.value.trim().length > 0;
        const hasAttachment = Array.isArray(app.pendingAttachments)
            && app.pendingAttachments.some((attachment) => attachment.state === 'ready');

        if (hasText || hasAttachment) {
            app.sendTextButton.disabled = false;
            app.sendTextButton.classList.remove('hidden', 'opacity-50');
            app.sendTextButton.classList.add('text-supportiveColor');
            app.sendTextButton.setAttribute('aria-hidden', 'false');
            app.sendTextButton.removeAttribute('tabindex');
        } else {
            app.sendTextButton.disabled = true;
            app.sendTextButton.classList.add('hidden', 'opacity-50');
            app.sendTextButton.classList.remove('text-teal-600');
            app.sendTextButton.setAttribute('aria-hidden', 'true');
            app.sendTextButton.setAttribute('tabindex', '-1');
        }
    }

    function setupAttachments(app) {
        if (!app.attachmentButton || !app.attachmentInput) return;

        const rules = window.attachmentRules;
        if (!rules) return;

        const setStatus = (message, isError = false) => {
            if (!app.attachmentStatus) return;
            app.attachmentStatus.textContent = message || '';
            app.attachmentStatus.classList.toggle('attachment-status-error', !!isError);
        };

        const getBytes = (excludeIndex = -1) => app.pendingAttachments.reduce((total, attachment, index) => {
            return index === excludeIndex ? total : total + (Number(attachment.size) || 0);
        }, 0);

        const releasePreview = (attachment) => {
            if (attachment && attachment.previewUrl) {
                URL.revokeObjectURL(attachment.previewUrl);
                attachment.previewUrl = null;
            }
        };

        const svgIcon = (paths, size) => {
            const ns = 'http://www.w3.org/2000/svg';
            const svg = document.createElementNS(ns, 'svg');
            svg.setAttribute('width', String(size));
            svg.setAttribute('height', String(size));
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');
            paths.forEach((d) => {
                const path = document.createElementNS(ns, 'path');
                path.setAttribute('d', d);
                svg.appendChild(path);
            });
            return svg;
        };

        const render = () => {
            const preview = app.attachmentPreview;
            if (!preview) return;
            preview.textContent = '';
            preview.classList.toggle('hidden', app.pendingAttachments.length === 0);

            app.pendingAttachments.forEach((attachment, index) => {
                const tile = document.createElement('div');
                tile.className = 'attachment-tile'
                    + (attachment.state === 'loading' ? ' is-loading' : '')
                    + (attachment.state === 'sending' ? ' is-sending' : '');
                tile.setAttribute('data-attachment-index', String(index));

                const src = attachment.dataUrl || attachment.previewUrl;
                if (attachment.kind === 'image' && src) {
                    const img = document.createElement('img');
                    img.className = 'attachment-tile-img';
                    img.src = src;
                    img.alt = attachment.name;
                    tile.appendChild(img);
                } else {
                    const file = document.createElement('div');
                    file.className = 'attachment-tile-file';
                    file.appendChild(svgIcon(['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4'], 20));
                    const label = document.createElement('span');
                    label.className = 'attachment-tile-name';
                    label.textContent = attachment.name;
                    file.appendChild(label);
                    tile.appendChild(file);
                }

                if (attachment.state === 'loading') {
                    const spinner = document.createElement('span');
                    spinner.className = 'attachment-tile-spinner';
                    spinner.setAttribute('aria-hidden', 'true');
                    tile.appendChild(spinner);
                } else if (attachment.state === 'sending') {
                    const sending = document.createElement('span');
                    sending.className = 'attachment-tile-sending';
                    sending.textContent = 'Sending…';
                    tile.appendChild(sending);
                }

                if (attachment.state !== 'sending') {
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.className = 'attachment-tile-remove';
                    remove.setAttribute('aria-label', `Remove ${attachment.name}`);
                    const dot = document.createElement('span');
                    dot.appendChild(svgIcon(['M18 6 6 18', 'm6 6 12 12'], 12));
                    remove.appendChild(dot);
                    remove.addEventListener('click', () => {
                        releasePreview(attachment);
                        app.pendingAttachments.splice(index, 1);
                        if (!app.pendingAttachments.some((entry) => entry.state === 'loading')) setStatus('');
                        render();
                    });
                    tile.appendChild(remove);
                }
                preview.appendChild(tile);
            });
            updateTextButtonVisibility(app);
        };

        const readText = (file) => new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('couldn’t be read.'));
            reader.onload = () => {
                const prepared = rules.truncateText(reader.result);
                resolve({ text: prepared.text, truncated: prepared.truncated });
            };
            reader.readAsText(file);
        });

        const loadImage = (url) => new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('couldn’t be opened in this browser. Try a JPG or PNG.'));
            img.src = url;
        });

        // Re-encode to JPEG under the per-photo budget: full-size phone
        // photos would otherwise exceed the data channel's message cap and
        // fail to send. Browsers apply EXIF orientation when drawing an
        // <img> to canvas, so rotated phone photos stay upright.
        async function preparePhoto(item) {
            const img = await loadImage(item.previewUrl);
            const budget = rules.imageBudgetFor(app.pc?.sctp?.maxMessageSize);
            let side = rules.MAX_IMAGE_SIDE;
            for (let attempt = 0; attempt < 7; attempt++) {
                const { width, height } = rules.fitWithin(img.naturalWidth, img.naturalHeight, side);
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, width, height);
                ctx.drawImage(img, 0, 0, width, height);
                for (const quality of [0.82, 0.7, 0.58]) {
                    const dataUrl = canvas.toDataURL('image/jpeg', quality);
                    if (dataUrl.length <= budget) {
                        return { dataUrl, size: dataUrl.length, width, height };
                    }
                }
                side = Math.round(side * 0.75);
            }
            throw new Error('is too detailed to send. Try a different photo.');
        }

        async function processFile(file) {
            const name = String(file?.name || 'File');
            const validation = rules.validateFile(file, app.pendingAttachments.length, getBytes());
            if (!validation.ok) {
                // Rejected files never become tiles — the reason shows inline
                // and there is nothing half-added to clean up.
                setStatus(`“${name}” wasn’t added. ${validation.error}`, true);
                return;
            }

            const item = {
                file,
                name,
                size: Number(file.size) || 0,
                kind: validation.kind,
                state: 'loading',
                previewUrl: validation.kind === 'image' ? URL.createObjectURL(file) : null
            };
            app.pendingAttachments.push(item);
            setStatus(validation.kind === 'image' ? 'Preparing photo…' : `Reading ${name}…`);
            render();

            try {
                const payload = validation.kind === 'image' ? await preparePhoto(item) : await readText(file);
                if (!app.pendingAttachments.includes(item)) return; // removed while preparing
                releasePreview(item);
                Object.assign(item, payload, { state: 'ready' });
                if (!app.pendingAttachments.some((entry) => entry.state === 'loading')) setStatus('');
            } catch (error) {
                releasePreview(item);
                const at = app.pendingAttachments.indexOf(item);
                if (at >= 0) app.pendingAttachments.splice(at, 1);
                setStatus(`“${name}” ${error.message || 'couldn’t be read.'}`, true);
            }
            render();
        }

        app.getReadyAttachments = () => app.pendingAttachments
            .filter((attachment) => attachment.state === 'ready')
            .map(({ file, previewUrl, ...attachment }) => attachment);
        app.clearAttachments = () => {
            app.pendingAttachments.forEach(releasePreview);
            app.pendingAttachments.splice(0);
            setStatus('');
            render();
        };
        // Queued send (connection not ready yet): keep the tiles visible as
        // "Sending…" instead of letting them vanish for the seconds it takes
        // to reconnect; back to ready if the send is refused.
        app.markAttachmentsSending = (sending) => {
            app.pendingAttachments.forEach((attachment) => {
                if (sending && attachment.state === 'ready') attachment.state = 'sending';
                else if (!sending && attachment.state === 'sending') attachment.state = 'ready';
            });
            render();
        };
        app.showAttachmentError = (message) => setStatus(message, true);

        app.attachmentButton.addEventListener('click', () => app.attachmentInput.click());
        app.attachmentInput.addEventListener('change', async () => {
            const files = Array.from(app.attachmentInput.files || []);
            app.attachmentInput.value = '';
            for (const file of files) await processFile(file);
        });
        render();
    }

    function setupDictation(app) {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Recognition) {
            app.dictationButton.disabled = true;
            app.dictationButton.setAttribute('aria-label', 'Dictation is not supported in this browser');
            app.dictationButton.title = 'Dictation is not supported in this browser';
            return;
        }

        let recognition = null;
        const setListening = (listening) => {
            app.dictationButton.classList.toggle('dictation-active', listening);
            app.dictationButton.setAttribute('aria-pressed', listening ? 'true' : 'false');
            app.dictationButton.setAttribute('aria-label', listening ? 'Stop dictation' : 'Dictate a text message');
            app.dictationButton.title = listening ? 'Stop dictation' : 'Dictate a text message';
        };

        app.dictationButton.setAttribute('aria-pressed', 'false');
        app.dictationButton.addEventListener('click', () => {
            if (recognition) {
                recognition.stop();
                return;
            }

            recognition = new Recognition();
            // navigator.language (the browser/OS locale — what language the
            // person actually speaks) must come first. document.documentElement.lang
            // is a static markup attribute ("en", set once in index.html for
            // the page's own text) that has nothing to do with the speaker's
            // language — with it first, `|| navigator.language` never ran,
            // so dictation always transcribed as English regardless of the
            // browser's locale. That's the reported bug: Portuguese speech
            // decoded as English produces exactly the kind of phonetic
            // nonsense ("Hello song hello Google") that was reported.
            recognition.lang = navigator.language || document.documentElement.lang || 'en-US';
            recognition.interimResults = true;
            recognition.continuous = false;
            const baseText = app.textInput.value.trim();
            let finalText = '';
            recognition.onstart = () => setListening(true);
            recognition.onresult = (event) => {
                let interimText = '';
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const transcript = event.results[i][0]?.transcript || '';
                    if (event.results[i].isFinal) finalText += transcript;
                    else interimText += transcript;
                }
                const spoken = `${finalText}${interimText}`.trim();
                app.textInput.value = [baseText, spoken].filter(Boolean).join(baseText && spoken ? ' ' : '');
                updateTextButtonVisibility(app);
            };
            recognition.onerror = (event) => {
                console.warn('[Erica] Dictation failed:', event.error || 'unknown error');
                recognition = null;
                setListening(false);
            };
            recognition.onend = () => {
                recognition = null;
                setListening(false);
            };
            recognition.start();
        });
    }

    function updateMicToggleVisibility(app) {
        // In the new UI, the mic button is always visible but might change state
        // If we want to hide it when not connected, we can:
        if (!app.micToggleButton) return;
        // logic to hide/show if needed, for now keep visible
    }

    function hideSpeedControlsForGuests(app) {
        // Check if user has a userId (from URL or potentially from cache/localStorage)
        const userId = typeof app.getUserIdFromURL === 'function' ? app.getUserIdFromURL() : null;

        // If no userId found, hide the voice speed section
        if (!userId && app.voiceSpeedSection) {
            app.voiceSpeedSection.style.display = 'none';
        }
    }

    // Two things sit above/behind the composer and both need to know its
    // ACTUAL height, not a value hardcoded for whatever the composer looked
    // like the day it was written:
    //   - #chatContainer's bottom padding, so the last message doesn't
    //     scroll UNDER the composer. Reported (18-Sep, mobile): after quick
    //     -action chips moved to live inside the composer bar, the last
    //     assistant bubble's tail rendered behind the (translucent) composer
    //     — teal bleeding through next to the pills read as "the first pill
    //     is teal and overlaps the text" from a screenshot, but the pill
    //     itself was never miscolored; the message behind it was cut off.
    //     pb-28 (112px) was calibrated for a composer with no pill row; with
    //     pills visible the composer measured 272px on a phone — a 160px
    //     shortfall.
    //   - #scrollToBottomBtn, which floats just above the composer.
    // (The call controls used to be a third, separately floating panel; they
    // now live inside the composer pill, so they move with it for free.)
    // One observer on the composer bar keeps these correct for ANY reason
    // the composer's height changes (attachment previews, textarea growth,
    // the pill row), and it runs in every mode.
    // ResizeObserver looked like the obvious tool here, and shipped first —
    // but verified directly (staging, mobile) that it never fires for this
    // element: attached a throwaway observer on #composerBar and toggled
    // #quickActions' hidden class (a real, confirmed height change) with it
    // live, and the fire count stayed at zero. #composerBar is
    // `position: fixed`, and ResizeObserver not reacting to fixed-position
    // elements is a known engine quirk, not something to design around
    // hoping it works on whichever browser a person happens to open Coach
    // Studio in. MutationObserver watches attribute/child changes instead of
    // layout boxes, which sidesteps the whole class of bug: it observes
    // #composerBar's subtree for the specific things that change its height
    // (quickActions' hidden class, the textarea growing, attachment
    // previews being added/removed) directly, confirmed
    // firing in the same manual test that showed ResizeObserver silent.
    let _composerMutationObserver = null;
    function trackComposerHeight(app) {
        const composerBar = document.getElementById('composerBar');
        const chatContainer = document.getElementById('chatContainer');
        if (!composerBar) return;
        const reposition = () => {
            const h = Math.round(composerBar.getBoundingClientRect().height);
            // Write only when the target actually differs from what's
            // already applied. The observer's subtree covers composerBar's
            // mic FAB, which during an active call gets its --mic-scale/
            // --mic-glow custom properties and .mic-speaking class rewritten
            // on every audio frame (updateMicLevel) — each of those is a
            // 'style'/'class' mutation this observer is watching for.
            // Without this guard, every one of those frames re-applies the
            // same bottom/padding value via inline style — wasted layout
            // work, and on engines where composerBar's measured height
            // jitters by a pixel (iOS Safari's dynamic toolbar) it keeps
            // restarting any transition on the targets before it settles.
            if (chatContainer) {
                const paddingTarget = `${h + 24}px`;
                if (chatContainer.style.paddingBottom !== paddingTarget) {
                    chatContainer.style.paddingBottom = paddingTarget;
                }
            }
            // scrollToBottomBtn had a hardcoded bottom-24 (96px) — fine for a
            // bare composer, but the composer's real height with the pill
            // row visible runs well past that, so the button sat physically
            // behind it (and lost the paint order tie too: same z-40,
            // composerBar comes later in the DOM). Same fix as the panel
            // above: float it just above the composer's actual height.
            const scrollBtn = document.getElementById('scrollToBottomBtn');
            if (scrollBtn) {
                const scrollBtnTarget = `${h + 14}px`;
                if (scrollBtn.style.bottom !== scrollBtnTarget) {
                    scrollBtn.style.bottom = scrollBtnTarget;
                }
                if (typeof app.updateScrollToBottomVisibility === 'function') {
                    app.updateScrollToBottomVisibility();
                }
            }
        };
        reposition();
        if (!_composerMutationObserver && typeof MutationObserver === 'function') {
            _composerMutationObserver = new MutationObserver(() => reposition());
            _composerMutationObserver.observe(composerBar, {
                attributes: true,
                attributeFilter: ['class', 'style'],
                childList: true,
                subtree: true,
            });
        }
    }

    function setCallModePanelOpen(app, open) {
        const panel = app.callModePanel;
        if (!panel) return;

        // Read by reposition() (trackComposerHeight) and by
        // updateScrollToBottomVisibility() — set immediately, not derived
        // from the panel's 'hidden' class, because that class is added on a
        // 300ms delay on close (to let the fade-out finish) and reading it
        // early would keep the scroll button wrongly hidden for that window.
        app._callPanelOpen = !!open;

        // The controls live inside the composer pill, in the textarea's place
        // (see #callModePanel in index.html): the swap is purely what's inside
        // the pill, so the composer's geometry — and everything positioned
        // from it — doesn't change between modes.
        if (app.inputWrapper) app.inputWrapper.classList.toggle('voice-mode-active', !!open);
        panel.classList.toggle('hidden', !open);
        if (app.micToggleButton) {
            app.micToggleButton.classList.toggle('call-active', !!open);
            const label = open ? 'End call' : 'Start voice call';
            app.micToggleButton.setAttribute('aria-label', label);
            app.micToggleButton.title = label;
        }
        trackComposerHeight(app);

        if (open) {
            if (typeof messageToApp === 'function') {
                const thumb = app.currentVoiceThumbUrl || null;
                const thumbAbsolute = thumb && !thumb.startsWith('http')
                    ? new URL(thumb, window.location.origin).href
                    : thumb;
                messageToApp({
                    action: 'ericaDetailsPage',
                    coach: app.selectedCompanionId || null,
                    coachImage: thumbAbsolute
                });
            }
        }

        const chatContainer = document.getElementById('chatContainer');

        if (open) {
            try {
                // Helpers/Logic reused from renderCoachList to ensure consistency
                const normalizeIdleVideoPath = (path) => {
                    if (!path || typeof path !== 'string') return null;
                    const t = path.trim();
                    if (!t) return null;
                    // Note: app.apiUrl might not be available in all contexts, but is fine here
                    if (typeof app?.apiUrl === 'function') {
                        if (t.startsWith('/companions/')) return app.apiUrl(t);
                        if (t.startsWith('companions/')) return app.apiUrl('/' + t);
                    }
                    return t;
                };

                const toTitleCase = (value) => {
                    const s = String(value || '').trim();
                    if (!s) return '';
                    return s.charAt(0).toUpperCase() + s.slice(1);
                };

                // Build candidates based on profile
                const buildCandidates = (type) => { // type: 'idle', 'speaking', 'waving'
                    const profile = app.currentVoiceProfile || {};
                    const raw = [];
                    // Priority: explicit path in profile (if matches type), then the persona's asset name

                    // 1. Explicit path overrides
                    // We include ALL known video paths as seeds, because we can derive speaking from idle, etc.
                    if (profile.idleVideo) raw.push(profile.idleVideo);
                    if (profile.speakingVideo) raw.push(profile.speakingVideo);
                    if (profile.wavingVideo) raw.push(profile.wavingVideo);

                    // 2. The persona's asset name (Steve.webm). Not the voice, the
                    // companion style or the display name: none of those name a
                    // file, and each miss was a 404 (Marin.webm, marin.webm).
                    const personaKey = window.coachUiRules?.personaAssetKey?.(profile)
                        || window.coachUiRules?.personaAssetKey?.({ thumb: app.currentVoiceThumbUrl });
                    raw.push(personaKey);

                    const items = [];
                    raw.forEach((val) => {
                        if (!val || typeof val !== 'string') return;
                        const cleaned = val.trim();
                        if (!cleaned) return;

                        // Check if it's a full path (from explicit override)
                        if (cleaned.includes('/') || cleaned.includes('.')) {
                            // Fix up path to ensure 84p if it's a standard companion path
                            let p = cleaned;
                            if (p.includes('/idle/') && !p.includes('/84p/')) p = p.replace('/idle/', '/idle/84p/');
                            if (p.includes('/speaking/') && !p.includes('/84p/')) p = p.replace('/speaking/', '/speaking/84p/');
                            if (p.includes('/waving/') && !p.includes('/84p/')) p = p.replace('/waving/', '/waving/84p/');

                            // If we are looking for 'speaking' but got an 'idle' path, swap it
                            if (type === 'speaking' && p.includes('/idle/')) p = p.replace('/idle/', '/speaking/');
                            if (type === 'waving' && p.includes('/idle/')) p = p.replace('/idle/', '/waving/');

                            items.push(p);
                            return;
                        }

                        // It's a name, generate paths
                        items.push(cleaned);
                        const firstToken = cleaned.split(' ')[0];
                        if (firstToken && firstToken !== cleaned) items.push(firstToken);
                        const title = toTitleCase(firstToken || cleaned);
                        if (title && title !== cleaned) items.push(title);
                    });

                    const unique = Array.from(new Set(items.filter(Boolean)));
                    // Map names to full paths
                    return unique.map(v => {
                        if (v.includes('/')) return normalizeIdleVideoPath(v.replace('.mp4', '.webm'));
                        return normalizeIdleVideoPath(`companions/${type}/84p/${encodeURIComponent(v)}.webm`);
                    }).filter(Boolean);
                };

                const idleCandidates = buildCandidates('idle');
                const speakingCandidates = buildCandidates('speaking');
                const waveCandidates = buildCandidates('waving');

                // Try candidates function
                const tryLoadVideo = (videoEl, candidates, onAllFailed) => {
                    if (!videoEl || !candidates || candidates.length === 0) {
                        if (onAllFailed) onAllFailed();
                        return;
                    }
                    let idx = 0;
                    const tryNext = () => {
                        if (idx >= candidates.length) {
                            if (onAllFailed) onAllFailed();
                            return;
                        }
                        const src = candidates[idx++];
                        videoEl.src = src;
                        // console.log(`[Erica] Trying ${videoEl.className} candidate: ${src}`);
                    };

                    videoEl.onerror = () => {
                        // console.warn(`[Erica] Failed to load video: ${videoEl.src}`);
                        tryNext();
                    };

                    // Reset error handler when successful (optional, but good practice)
                    videoEl.oncanplay = () => {
                        videoEl.onerror = null;
                        // Video loaded successfully
                    };

                    tryNext();
                };

                // 1. IDLE VIDEO
                if (app.callModeAvatarVideo) {
                    app.callModeAvatarVideo.style.display = 'block';
                    if (app.callModeAvatarImg) app.callModeAvatarImg.style.display = 'none';

                    tryLoadVideo(app.callModeAvatarVideo, idleCandidates, () => {
                        // Fallback to image if all videos fail
                        app.callModeAvatarVideo.style.display = 'none';
                        if (app.callModeAvatarImg) app.callModeAvatarImg.style.display = 'block';
                    });
                }

                // 2. SPEAKING VIDEO
                if (app.callModeSpeakingVideo) {
                    app.callModeSpeakingVideo.style.display = 'none';
                    tryLoadVideo(app.callModeSpeakingVideo, speakingCandidates, () => {
                        console.log('[Erica] No speaking video available after trying candidates.');
                    });
                }

                // 3. WAVE VIDEO
                if (app.callModeWaveVideo) {
                    app.callModeWaveVideo.style.display = 'none';
                    tryLoadVideo(app.callModeWaveVideo, waveCandidates, () => {
                        console.log('[Erica] No wave video available.');
                    });

                    app.callModeWaveVideo.onended = () => {
                        app.callModeWaveVideo.style.display = 'none';
                        if (app.callModeAvatarVideo) app.callModeAvatarVideo.style.display = 'block';
                        // Reset speaking video
                        if (app.callModeSpeakingVideo) {
                            app.callModeSpeakingVideo.style.display = 'none';
                            app.callModeSpeakingVideo.style.opacity = '0';
                        }
                    };
                }

                // Set image as fallback
                const imgSrc = app.currentVoiceThumbUrl ||
                    (app.currentVoiceThumb ? app.currentVoiceThumb.src : null);
                if (imgSrc && app.callModeAvatarImg) {
                    app.callModeAvatarImg.src = imgSrc;
                }
            } catch (_) { }

            updateCallPanelSpeakerUI(app);
            updateCallPanelMicUI(app);

            // Nudge scroll to bottom so the most recent message stays visible above the panel
            if (chatContainer) {
                setTimeout(() => {
                    try {
                        chatContainer.scrollTop = chatContainer.scrollHeight;
                    } catch (_) { }
                }, 0);
            }
        }

        // Disable back button and switch coaching style button during voice mode
        if (app.backToCoachListBtn) {
            app.backToCoachListBtn.disabled = !!open;
            app.backToCoachListBtn.classList.toggle('opacity-50', !!open);
            app.backToCoachListBtn.classList.toggle('cursor-not-allowed', !!open);
            app.backToCoachListBtn.classList.toggle('pointer-events-none', !!open);
        }
        if (app.menuSwitchCoachingStyle) {
            app.menuSwitchCoachingStyle.disabled = !!open;
            app.menuSwitchCoachingStyle.classList.toggle('opacity-50', !!open);
            app.menuSwitchCoachingStyle.classList.toggle('cursor-not-allowed', !!open);
            app.menuSwitchCoachingStyle.classList.toggle('pointer-events-none', !!open);
        }
    }

    function isMoreMenuOpen(app) {
        if (!app || !app.moreMenu) return false;
        return !app.moreMenu.classList.contains('hidden');
    }

    function setMoreMenuOpen(app, open) {
        if (!app || !app.moreMenu) return;
        app.moreMenu.classList.toggle('hidden', !open);
        if (app.moreMenuBtn) {
            app.moreMenuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        if (open) updateMoreMenuSpeedChecks(app);
    }

    function updateMoreMenuSpeedChecks(app) {
        if (!app || !app.menuSpeedItems || app.menuSpeedItems.length === 0) return;
        const raw = app.currentVoiceProfile ? app.currentVoiceProfile.voiceSpeed : null;
        const current = typeof app.normalizeSpeedValue === 'function' ? app.normalizeSpeedValue(raw) : (raw || '1x');
        app.menuSpeedItems.forEach((btn) => {
            const speed = btn.getAttribute('data-speed');
            const check = btn.querySelector('.menuCheck');
            const isActive = speed === current;
            btn.classList.toggle('bg-gray-100', isActive);
            btn.classList.toggle('font-medium', isActive);
            if (check) check.classList.toggle('hidden', !isActive);
        });
    }

    function updateCallPanelSpeakerUI(app) {
        const enabled = !!app.isSoundEnabled;
        if (app.callSpeakerOnIcon) app.callSpeakerOnIcon.classList.toggle('hidden', !enabled);
        if (app.callSpeakerOffIcon) app.callSpeakerOffIcon.classList.toggle('hidden', enabled);
        if (app.callSpeakerBtn) {
            app.callSpeakerBtn.setAttribute('aria-label', enabled ? 'Mute speaker' : 'Unmute speaker');
        }
    }

    function updateSpeakerLevel(app, level = 0) {
        if (!app.callSpeakerBtn) return;
        const clamped = Math.max(0, Math.min(1, level || 0));
        const scale = (1 + clamped * 0.25).toFixed(3);
        const glow = Math.round(6 + clamped * 14);
        //app.callSpeakerBtn.style.setProperty('--speaker-scale', scale);
        //app.callSpeakerBtn.style.setProperty('--speaker-glow', `${glow}px`);
        //app.callSpeakerBtn.classList.toggle('speaker-active', clamped > 0.04 && !!app.isSoundEnabled);

        const isSpeaking = typeof window.coachUiRules?.shouldAnimateCoach === 'function'
            ? window.coachUiRules.shouldAnimateCoach(clamped, app.isSoundEnabled, app.audioOutputGate)
            : clamped > 0.04 && !!app.isSoundEnabled && !app.audioOutputGate;
        if (typeof app.setCoachSpeakingState === 'function') {
            app.setCoachSpeakingState(isSpeaking);
        } else if (app.centerCoachAvatar) {
            app.centerCoachAvatar.classList.toggle('coach-speaking', isSpeaking);
        }

        // Voice bars replaced by a gentle colour shift on the speaker button
        // itself (subtler, matches the flat design of the compact controls
        // bar). Bars kept hidden regardless of state.
        if (app.voiceBars) {
            app.voiceBars.style.display = 'none';
        }
        if (app.callSpeakerBtn) {
            app.callSpeakerBtn.style.color = isSpeaking ? 'rgb(20, 184, 166)' : '';
            app.callSpeakerBtn.style.background = isSpeaking ? 'rgba(20, 184, 166, 0.12)' : '';
        }

        // Smooth fade transitions for speaking video with delayed hiding
        if (app.callModeSpeakingVideo) {
            // Priority: If wave is playing, don't show speaking video
            if (app.callModeWaveVideo && app.callModeWaveVideo.style.display !== 'none') {
                return;
            }

            const shouldShowSpeaking = clamped > 0.04 && !!app.isSoundEnabled;

            if (shouldShowSpeaking) {
                // Clear any pending hide timeout
                if (app._speakingVideoHideTimeout) {
                    clearTimeout(app._speakingVideoHideTimeout);
                    app._speakingVideoHideTimeout = null;
                }

                // Show speaking video with fade-in
                if (app.callModeSpeakingVideo.style.display === 'none') {
                    app.callModeSpeakingVideo.style.display = 'block';
                    // Ensure video is playing (browser might pause hidden videos)
                    app.callModeSpeakingVideo.play().catch(() => { });
                    // Force reflow to ensure transition works
                    app.callModeSpeakingVideo.offsetHeight;
                }
                app.callModeSpeakingVideo.style.opacity = '0.95';
            } else {
                // Fade out speaking video
                app.callModeSpeakingVideo.style.opacity = '0';

                // Delay hiding to allow fade-out and prevent choppy short pauses
                // Clear any existing timeout
                if (app._speakingVideoHideTimeout) {
                    clearTimeout(app._speakingVideoHideTimeout);
                }

                // Wait 500ms (fade duration + tolerance) before hiding
                app._speakingVideoHideTimeout = setTimeout(() => {
                    if (app.callModeSpeakingVideo && app.callModeSpeakingVideo.style.opacity === '0') {
                        app.callModeSpeakingVideo.style.display = 'none';
                    }
                    app._speakingVideoHideTimeout = null;
                }, 500);
            }
        }

        // Also animate the coach-list speaker icon for the active preview (if any)
        const previewId = app.currentPreviewCompanionId || null;
        const previewButtons = document.querySelectorAll('.audio-preview-btn');
        previewButtons.forEach((btn) => {
            const id = btn.getAttribute('data-companion-id') || null;
            const isActive = !!previewId && id === previewId && !!app.isSoundEnabled;
            if (isActive) {
                const opacity = (0.5 + clamped * 0.5).toFixed(3);
                btn.style.setProperty('--preview-opacity', opacity);
                btn.style.setProperty('--preview-glow', `${glow}px`);
                btn.style.setProperty('--preview-color', 'rgb(16, 185, 129)');
                btn.classList.toggle('speaker-active', clamped > 0.04);
            } else {
                btn.style.setProperty('--preview-opacity', '1');
                btn.style.setProperty('--preview-glow', '0px');
                btn.style.setProperty('--preview-color', '');
                btn.classList.remove('speaker-active');
            }
        });
    }

    function playCallModeWave(app) {
        if (!app || !app.callModeWaveVideo) return;

        if (app.callModeWaveVideo.readyState < 2) {
            console.warn('[Erica] Wave video not ready yet');
            return;
        }

        console.log('[Erica] Playing wave animation');

        // Hide idle and speaking videos completely
        if (app.callModeAvatarVideo) {
            app.callModeAvatarVideo.style.display = 'none';
        }
        if (app.callModeSpeakingVideo) {
            app.callModeSpeakingVideo.style.display = 'none';
        }

        // Show and play wave video
        app.callModeWaveVideo.style.display = 'block';
        app.callModeWaveVideo.currentTime = 0;
        app.callModeWaveVideo.play().catch((error) => {
            console.error('[Erica] Error playing wave video:', error);
            // Restore idle video on error
            if (app.callModeAvatarVideo) {
                app.callModeAvatarVideo.style.display = 'block';
            }
        });
    }

    function updateMicLevel(app, level = 0) {
        if (!app.callMicMuteBtn && !app.micToggleButton) return;

        const clamped = Math.max(0, Math.min(1, level || 0));
        const scale = (1 + clamped * 0.15).toFixed(3);
        const glow = Math.round(4 + clamped * 12);

        // Update call mode mic button if it exists
        if (app.callMicMuteBtn) {
            app.callMicMuteBtn.style.setProperty('--mic-scale', scale);
            app.callMicMuteBtn.style.setProperty('--mic-glow', `${glow}px`);
            app.callMicMuteBtn.classList.toggle('mic-speaking', clamped > 0.04);
        }

        // Update floating mic FAB if it exists and is visible
        if (app.micToggleButton && !app.micToggleButton.classList.contains('hidden')) {
            app.micToggleButton.style.setProperty('--mic-scale', scale);
            app.micToggleButton.style.setProperty('--mic-glow', `${glow}px`);
            app.micToggleButton.classList.toggle('mic-speaking', clamped > 0.04);
        }
    }

    function updateCallPanelMicUI(app) {
        const muted = !!app.isSelfMuted;
        if (app.callMicOnIcon) app.callMicOnIcon.classList.toggle('hidden', muted);
        if (app.callMicOffIcon) app.callMicOffIcon.classList.toggle('hidden', !muted);
        if (app.callMicMuteBtn) {
            app.callMicMuteBtn.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
        }
    }

    function setMicToggleUI(app, isEnabled) {
        if (!app.micToggleButton) return;

        const btn = app.micToggleButton;
        const icon = app.micIcon;
        const ripple = app.micRipple;

        if (isEnabled) {
            // Active Recording State
            btn.classList.add('mic-active'); // Triggers red pulse animation from CSS

            // Keep icon stable; in a call this button is End call.
            if (icon) {
                icon.classList.remove('scale-0', 'opacity-0');
                icon.classList.add('scale-100', 'opacity-100');
            }
            if (ripple) {
                ripple.classList.remove('opacity-0', 'scale-75'); // animate ripple
                ripple.classList.add('animate-ping', 'opacity-30');
            }

        } else {
            // Idle State
            btn.classList.remove('mic-active');

            if (icon) {
                icon.classList.remove('scale-0', 'opacity-0');
                icon.classList.add('scale-100', 'opacity-100');
            }
            if (ripple) {
                ripple.classList.add('opacity-0', 'scale-75');
                ripple.classList.remove('animate-ping', 'opacity-30');
            }
        }

        // Show/hide the in-call panel with the same source of truth as the mic state.
        setCallModePanelOpen(app, !!isEnabled);
    }

    function updateStatusDot(app, statusOrConnected) {
        // Normalize input: true -> 'connected', false -> 'disconnected', string -> string
        let state = 'disconnected';
        if (statusOrConnected === true || statusOrConnected === 'connected') state = 'connected';
        else if (statusOrConnected === 'connecting') state = 'connecting';
        else if (statusOrConnected === 'onhold') state = 'onhold';
        // Live standby (#40 cut, or page load): nothing open, connects on demand.
        else if (statusOrConnected === 'standby') state = 'standby';
        else state = 'disconnected';

        // Connection loader overlay — show when connecting/disconnected, hide when connected/onhold.
        // An open turn has its own reply slot (dots, 'Reconnecting...'): no
        // full-panel overlay over it.
        const connectionLoader = document.getElementById('connectionLoader');
        if (connectionLoader) {
            const turnOpen = !!(app && typeof app._turnOpen === 'function' && app._turnOpen());
            if (state === 'connecting' || state === 'disconnected') {
                if (turnOpen) connectionLoader.classList.add('hidden');
                else connectionLoader.classList.remove('hidden');
            } else {
                connectionLoader.classList.add('hidden');
            }
        }

        // Header Status
        if (app.connectionStatusDot) {
            // Reset base classes
            app.connectionStatusDot.classList.remove('bg-gray-300', 'bg-green-500', 'bg-yellow-500', 'bg-orange-400', 'shadow-[0_0_8px_rgba(34,197,94,0.6)]', 'animate-pulse');

            if (state === 'connected') {
                app.connectionStatusDot.classList.add('bg-green-500', 'shadow-[0_0_8px_rgba(34,197,94,0.6)]');
            } else if (state === 'connecting') {
                app.connectionStatusDot.classList.add('bg-yellow-500', 'animate-pulse');
            } else if (state === 'onhold') {
                app.connectionStatusDot.classList.add('bg-orange-400', 'animate-pulse');
            } else if (state === 'standby') {
                app.connectionStatusDot.classList.add('bg-gray-300');
            } else {
                app.connectionStatusDot.classList.add('bg-gray-300');
            }
        }

        if (app.connectionStatusText) {
            if (state === 'connected') {
                app.connectionStatusText.textContent = 'Connected';
                app.connectionStatusText.classList.remove('text-yellow-600', 'text-gray-500', 'text-orange-500');
                app.connectionStatusText.classList.add('text-green-600', 'opacity-100');
                app.connectionStatusText.classList.remove('opacity-0');
            } else if (state === 'connecting') {
                app.connectionStatusText.textContent = 'Connecting...';
                app.connectionStatusText.classList.remove('text-green-600', 'text-gray-500', 'text-orange-500');
                app.connectionStatusText.classList.add('text-yellow-600', 'opacity-100');
                app.connectionStatusText.classList.remove('opacity-0');
            } else if (state === 'standby') {
                // As on page load: no status word, the grey dot says "not open".
                app.connectionStatusText.classList.remove('text-green-600', 'text-yellow-600', 'text-orange-500', 'opacity-100');
                app.connectionStatusText.classList.add('opacity-0');
            } else if (state === 'onhold') {
                app.connectionStatusText.textContent = 'On Hold';
                app.connectionStatusText.classList.remove('text-teal-600', 'text-green-600', 'text-yellow-600', 'text-gray-500');
                app.connectionStatusText.classList.add('text-orange-500', 'opacity-100');
                app.connectionStatusText.classList.remove('opacity-0');
            } else {
                app.connectionStatusText.textContent = 'Disconnected';
                app.connectionStatusText.classList.remove('text-teal-600', 'text-green-600', 'text-yellow-600', 'opacity-100');
                //app.connectionStatusText.classList.add('text-gray-500', 'opacity-0');
                app.connectionStatusText.classList.add('text-gray-500');
            }
        }
    }

    // Instant whatever the container's CSS scroll-behavior (app.jumpChatToLatest, TT-2243).
    function jumpToLatest(app, container) {
        if (typeof app.jumpChatToLatest === 'function') app.jumpChatToLatest();
        else container.scrollTop = container.scrollHeight;
    }

    function insertMessageInOrder(app, newElement, message) {
        if (!app.chatMessages) return;

        const wasNearBottom = typeof app.isChatNearBottom === 'function'
            ? app.isChatNearBottom()
            : true;

        // Ensure timestamp attribute is up to date
        const newTs = message.timestamp || Date.now();
        newElement.setAttribute('data-timestamp', newTs);

        // If element is already in DOM, remove it if we want to re-sort (optional, but safer)
        // For now, only insert if not present to avoid jitter, as timestamps don't tend to change radically.
        // If element is already in DOM, continue logic to check if it needs moving (re-sorting)
        // This ensures backdated user messages jump above bot responses even after initial insertion.
        // if (newElement.parentNode === app.chatMessages) return;

        // Find insertion point
        const children = Array.from(app.chatMessages.children);
        let inserted = false;

        // Iterate backwards might be faster if appending to end usually, 
        // but iterating forwards is safer for "insert before first item that is NEWER"
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (child === newElement) continue;

            const childTs = parseInt(child.getAttribute('data-timestamp') || '0');

            // If child is newer than newElement, insert newElement BEFORE child
            // (Oldest at top, Newest at bottom)
            if (childTs > newTs) {
                app.chatMessages.insertBefore(newElement, child);
                inserted = true;
                break;
            }
        }

        if (!inserted) {
            app.chatMessages.appendChild(newElement);
        }

        // Follow the latest response only when the user was already following
        // it. This keeps streaming stable without interrupting history reading.
        // A message the user sends always brings the chat to it (TT-2243), and
        // a bulk restore does not follow per message: it jumps once at its end
        // (openChatAtLatest, from app.js).
        const container = document.getElementById('chatContainer');
        if (container && !app.isRestoringHistory && (wasNearBottom || message.role === 'user')) {
            jumpToLatest(app, container);
        }
    }

    // function formatText(text) {
    //     if (!text) return '';

    //     // 1. Escape HTML to prevent XSS
    //     let html = text
    //         .replace(/&/g, '&amp;')
    //         .replace(/</g, '&lt;')
    //         .replace(/>/g, '&gt;');

    //     // 2. Clickable links: https://... or http://...
    //     html = html.replace(/https?:\/\/[^\s<>"]+/g, url => {
    //         const href = url.replace(/&amp;/g, '&');
    //         return `<a href="${href}" target="_blank" rel="noopener noreferrer" class="font-medium underline">${url}</a>`;
    //     });

    //     // 3. Bold: **text**
    //     html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

    //     // 4. Italic: *text* or _text_
    //     html = html.replace(/\*(?!\*)(.*?)\*(?!\*)/g, '<em>$1</em>');

    //     // 5. Process line by line to group list items
    //     const lines = html.split('\n');
    //     const result = [];
    //     let inUl = false;
    //     let inOl = false;

    //     for (const line of lines) {
    //         const ulMatch = line.match(/^[\-\*] (.+)$/);   // - item or * item
    //         const olMatch = line.match(/^\d+\. (.+)$/);    // 1. item

    //         if (ulMatch) {
    //             if (inOl) { result.push('</ol>'); inOl = false; }
    //             if (!inUl) { result.push('<ul class="list-disc pl-7 my-1 space-y-0.5">'); inUl = true; }
    //             result.push(`<li>${ulMatch[1]}</li>`);
    //         } else if (olMatch) {
    //             if (inUl) { result.push('</ul>'); inUl = false; }
    //             if (!inOl) { result.push('<ol class="list-decimal pl-7 my-1 space-y-0.5">'); inOl = true; }
    //             result.push(`<li>${olMatch[1]}</li>`);
    //         } else {
    //             if (inUl) { result.push('</ul>'); inUl = false; }
    //             if (inOl) { result.push('</ol>'); inOl = false; }
    //             result.push(line === '' ? '<br>' : `<span>${line}</span>`);
    //         }
    //     }

    //     // Close any open list
    //     if (inUl) result.push('</ul>');
    //     if (inOl) result.push('</ol>');

    //     return result.join('');
    // }

    function formatText(text) {
        if (!text) return '';

        // 1. Escape HTML to prevent XSS
        let html = text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');

        // 2. Clickable links — brackets and parentheses end the URL, and the
        //    sentence's own punctuation (. , ! ? : ' …) stays after the link:
        //    "…Privacy Policy: https://…/privacy-policy." linked the full stop
        //    and opened a 404 (Willian, 3 Nov 2026).
        html = html.replace(/https?:\/\/[^\s<>"[\]()]+/g, match => {
            const trail = (match.match(/[.,!?:'…]+$/) || [''])[0];
            const url = trail ? match.slice(0, -trail.length) : match;
            const href = url.replace(/&amp;/g, '&');
            return `<a href="${href}" target="_blank" rel="noopener noreferrer" class="font-medium underline">${url}</a>${trail}`;
        });

        // 3. Bold: **text**
        html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

        // 4. Italic: *text*
        html = html.replace(/\*(?!\*)(.*?)\*(?!\*)/g, '<em>$1</em>');

        // 5. Pre-normalize: merge empty numbered items with the next content line.
        //    AI sometimes sends "1.\n**Title**" instead of "1. **Title**".
        const splitLines = html.split('\n');
        const normalizedLines = [];
        for (let i = 0; i < splitLines.length; i++) {
            if (/^\d+\.\s*$/.test(splitLines[i].trim()) && i + 1 < splitLines.length) {
                // Find next non-empty line and merge with the number
                let j = i + 1;
                while (j < splitLines.length && splitLines[j].trim() === '') j++;
                if (j < splitLines.length) {
                    normalizedLines.push(splitLines[i].trim() + ' ' + splitLines[j].trim());
                    i = j; // skip the merged line
                    continue;
                }
            }
            normalizedLines.push(splitLines[i]);
        }

        // 6. Pre-scan: detect if numbered list items have description lines following them.
        //    Rule: use <ol> ONLY when all numbered items are standalone (no descriptions).
        //          Use <ul> for everything else — items with descriptions, or mixed content.
        //    A "description" is any non-empty, non-list line that immediately follows a numbered item.
        let numberedHasDescriptions = false;
        let lastWasNumbered = false;
        for (const line of normalizedLines) {
            const trimmed = line.trim();
            const isOlItem = /^\d+\. .+/.test(trimmed);
            const isAnyListItem = /^[\-\*] .+/.test(trimmed) || isOlItem;
            if (isOlItem) {
                lastWasNumbered = true;
            } else if (lastWasNumbered && trimmed !== '' && !isAnyListItem) {
                numberedHasDescriptions = true;
                break;
            } else if (trimmed !== '') {
                lastWasNumbered = false;
            }
        }

        // 7. Process line by line
        const lines = normalizedLines;
        const result = [];
        let inUl = false;
        let inOl = false;
        let paragraphLines = [];
        let lastListType = null;
        let inDescriptionMode = false; // true after a numbered list item when descriptions are expected

        const flushParagraph = () => {
            if (paragraphLines.length > 0) {
                result.push(`<span class="block mb-1">${paragraphLines.join('<br>')}</span>`);
                paragraphLines = [];
            }
        };

        const appendToLastLi = (extraText) => {
            for (let i = result.length - 1; i >= 0; i--) {
                if (result[i].startsWith('<li>')) {
                    result[i] = result[i].replace(/<\/li>$/, `<span class="block text-gray-500 text-sm font-normal">${extraText.trim()}</span></li>`);
                    return true;
                }
            }
            return false;
        };

        for (const line of lines) {
            const trimmed = line.trim();
            const ulMatch = trimmed.match(/^[\-\*] (.+)$/);
            const olMatch = trimmed.match(/^\d+\. (.+)$/);
            const isIndentedContinuation = line.match(/^\s{2,}/) && trimmed.length > 0 && !ulMatch && !olMatch;

            if (ulMatch) {
                flushParagraph();
                if (inOl) { result.push('</ol>'); inOl = false; }
                if (!inUl) { result.push('<ul class="list-disc pl-7 my-1 space-y-1">'); inUl = true; }
                result.push(`<li>${ulMatch[1].trim()}</li>`);
                lastListType = 'ul';
                inDescriptionMode = false;
            } else if (olMatch) {
                flushParagraph();
                if (inUl) { result.push('</ul>'); inUl = false; }
                if (numberedHasDescriptions) {
                    // Has descriptions → render as bullets
                    if (!inOl) { result.push('<ul class="list-disc pl-7 my-1 space-y-2">'); inOl = true; }
                } else {
                    // No descriptions → render as numbered
                    if (!inOl) { result.push('<ol class="list-decimal pl-7 my-1 space-y-0.5">'); inOl = true; }
                }
                result.push(`<li>${olMatch[1].trim()}</li>`);
                lastListType = 'ol';
                inDescriptionMode = numberedHasDescriptions; // expect description lines after this item
            } else if (trimmed === '') {
                inDescriptionMode = false;
                if (!inUl && !inOl) flushParagraph();
            } else if (isIndentedContinuation && lastListType) {
                // Explicitly indented continuation line
                appendToLastLi(trimmed);
            } else if (inDescriptionMode && lastListType === 'ol') {
                // Non-indented description line following a numbered item (AI format without indentation)
                appendToLastLi(trimmed);
            } else {
                if (inUl) { result.push('</ul>'); inUl = false; lastListType = null; }
                if (inOl) { result.push('</ol>'); inOl = false; lastListType = null; }
                inDescriptionMode = false;
                paragraphLines.push(trimmed);
            }
        }

        flushParagraph();
        if (inUl) result.push('</ul>');
        if (inOl) result.push('</ol>');

        return result.join('');
    }

    function renderStreamingText(textElement, rawText, isVoice) {
        if (!textElement) return;
        const text = String(rawText || '');
        textElement.replaceChildren();
        textElement.removeAttribute('data-streaming-final');
        if (!text) {
            textElement.removeAttribute('data-streaming');
            return;
        }

        const parts = typeof window.coachUiRules?.streamingHighlightParts === 'function'
            ? window.coachUiRules.streamingHighlightParts(text, 4)
            : { before: '', highlight: text };
        if (parts.before) textElement.appendChild(document.createTextNode(parts.before));
        const marker = document.createElement('span');
        marker.className = `streaming-highlight${isVoice ? ' streaming-highlight-voice' : ''}`;
        marker.setAttribute('data-streaming-highlight', '1');
        marker.textContent = parts.highlight;
        textElement.appendChild(marker);
        textElement.setAttribute('data-streaming', '1');
    }

    // Photos and files a user bubble carries. A photo is its image while the
    // page lives; after a reload only its name was kept (history never stores
    // images), so it says so instead of leaving a blank.
    function renderBubbleAttachments(messageDiv, attachments) {
        const key = JSON.stringify(attachments.map((a) => [a.kind, a.name, !!a.src]));
        let box = messageDiv._attachmentsEl;
        if (box && box._key === key) return;
        if (!attachments.length) {
            if (box) box.remove();
            messageDiv._attachmentsEl = null;
            return;
        }
        if (!box) {
            box = document.createElement('div');
            box.className = 'bubble-attachments';
            messageDiv._contentWrapper.insertBefore(box, messageDiv._textElement);
            messageDiv._attachmentsEl = box;
        }
        box._key = key;
        box.textContent = '';
        attachments.forEach((attachment) => {
            if (attachment.kind === 'image' && attachment.src) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'bubble-photo';
                button.setAttribute('aria-label', `Open photo ${attachment.name}`);
                const img = document.createElement('img');
                img.src = attachment.src;
                img.alt = attachment.name;
                button.appendChild(img);
                button.addEventListener('click', () => openImageLightbox(attachment.src, attachment.name));
                box.appendChild(button);
            } else if (attachment.kind === 'image') {
                const tile = document.createElement('div');
                tile.className = 'bubble-photo-missing';
                tile.setAttribute('role', 'img');
                tile.setAttribute('aria-label', `Photo ${attachment.name} — not kept after reload`);
                tile.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="9" cy="9" r="2"></circle><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"></path></svg>';
                const name = document.createElement('span');
                name.className = 'bubble-photo-missing-name';
                name.textContent = attachment.name;
                const note = document.createElement('span');
                note.className = 'bubble-photo-missing-note';
                note.textContent = 'Photo not kept after reload';
                tile.append(name, note);
                box.appendChild(tile);
            } else {
                const chip = document.createElement('span');
                chip.className = 'bubble-file-chip';
                chip.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"></path><path d="M14 2v4a2 2 0 0 0 2 2h4"></path></svg>';
                const name = document.createElement('span');
                name.textContent = attachment.name;
                chip.appendChild(name);
                box.appendChild(chip);
            }
        });
    }

    // TT-2238 (Eric, 16 Nov 2026: "I cannot click away ... or use the escape
    // key"): in the site's corner panel Escape asks the page (bridge.js) to
    // fold the chat back to the icon. Keys inside the iframe never reach the
    // page, so the coach says so itself. Whatever is open inside the coach
    // takes Escape first: the more menu (above), the coach list (it handles
    // the key), the photo viewer, the first call's voice step, the coach picker.
    function minimiseOnEscape(app, e) {
        const rules = window.coachUiRules;
        if (!rules || typeof rules.escapeMinimises !== 'function') return;
        if (window.parent === window) return; // not embedded: nothing to fold
        const voiceStep = document.getElementById('voiceStep');
        const picker = document.getElementById('voiceMenuOverlay');
        const insideOpen = !!document.querySelector('.image-lightbox')
            || !!(voiceStep && !voiceStep.classList.contains('hidden'))
            || !!(picker && picker.style.display === 'flex')
            || !!app._coachDropdownOpen;
        if (!rules.escapeMinimises(e, insideOpen)) return;
        try { window.parent.postMessage({ type: 'MINIMIZE_TO_ICON' }, '*'); } catch (_) { /* no parent */ }
    }

    function openImageLightbox(src, alt) {
        const overlay = document.createElement('div');
        overlay.className = 'image-lightbox';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', alt || 'Photo');
        const img = document.createElement('img');
        img.src = src;
        img.alt = alt || '';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'image-lightbox-close';
        close.setAttribute('aria-label', 'Close photo');
        close.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>';
        overlay.append(img, close);
        const onKey = (event) => { if (event.key === 'Escape') dismiss(); };
        const dismiss = () => {
            overlay.remove();
            document.removeEventListener('keydown', onKey);
        };
        overlay.addEventListener('click', (event) => { if (event.target !== img) dismiss(); });
        document.addEventListener('keydown', onKey);
        document.body.appendChild(overlay);
        close.focus();
    }

    function updateMessageElement(app, message) {
        if (!app.chatMessages) return;

        const scrollContainer = document.getElementById('chatContainer');
        const wasNearBottom = typeof app.isChatNearBottom === 'function'
            ? app.isChatNearBottom()
            : true;

        // If final message has empty text (e.g. QC hid garbage), hide existing element or skip
        if (!message.text && message.final) {
            const existingDiv = app.messageElements.get(message.id);
            if (existingDiv) {
                existingDiv.style.display = 'none';
            }
            return;
        }

        // Hide summary/system messages from UI as requested
        if (message.role === 'system' || message.type === 'summary') return;

        let messageDiv = app.messageElements.get(message.id);

        if (!messageDiv) {
            messageDiv = document.createElement('div');
            messageDiv.setAttribute('data-message-id', message.id);
            messageDiv.setAttribute('data-timestamp', message.timestamp || Date.now()); // Add timestamp for sorting

            // Common Classes
            messageDiv.className = 'w-full flex animate-fade-in-up';

            // Inner content wrapper
            const contentWrapper = document.createElement('div');
            // Text element
            const p = document.createElement('p');

            // Keep the conventional chat layout: user-authored messages on
            // the right, Coach responses on the left. The role is the source
            // of truth, never message order.
            // Erica's bubble no longer carries an inline avatar — she IS the
            // corner icon on the parent page, so repeating a thumbnail per
            // bubble is redundant clutter.
            if (message.role === 'user') {
                messageDiv.classList.add(window.coachUiRules?.messageAlignment?.('user') || 'justify-end');
                contentWrapper.className = 'max-w-[80%] bg-lightGray backdrop-blur-sm border border-gray-100 rounded-2xl rounded-br-md px-4 py-3 text-[14px] leading-relaxed text-gray-700 select-text';
                contentWrapper.appendChild(p);
                messageDiv.appendChild(contentWrapper);
            } else {
                messageDiv.classList.add(window.coachUiRules?.messageAlignment?.(message.role) || 'justify-start');
                contentWrapper.className = 'max-w-[80%] bg-primary text-white rounded-2xl rounded-bl-md px-4 py-3 text-[14px] leading-relaxed select-text';
                contentWrapper.appendChild(p);
                messageDiv.appendChild(contentWrapper);
            }

            messageDiv._textElement = p;
            messageDiv._contentWrapper = contentWrapper;

            insertMessageInOrder(app, messageDiv, message);
            app.messageElements.set(message.id, messageDiv);

            // A new bubble just arrived — any PREVIOUSLY-latest long assistant
            // bubble is no longer latest and should now be collapsible. Sweep
            // any other bubbles above this one and apply the collapse UI to
            // long ones that don't have it yet.
            try {
                let sib = messageDiv.previousElementSibling;
                while (sib) {
                    if (sib.hasAttribute && sib.hasAttribute('data-message-id')) {
                        const olderText = sib._textElement;
                        const alreadyToggled = sib.querySelector('[data-collapse-toggle]');
                        if (olderText && !alreadyToggled) {
                            const olderRaw = (olderText.textContent || '').trim();
                            const olderLong = olderRaw.length > 480 || (olderRaw.match(/\n/g) || []).length >= 6;
                            // Only collapse assistant bubbles (user bubbles are user-authored).
                            // justify-end is the USER's alignment class (see the
                            // role==='user' branch above) — this check was
                            // inverted, so it collapsed long USER messages
                            // (explicitly the one thing the comment says never
                            // to do) and left long assistant replies
                            // uncollapsed, the opposite of this feature's point.
                            const isAssistant = !sib.classList.contains('justify-end');
                            if (olderLong && isAssistant) applyCollapse(sib, olderText);
                        }
                    }
                    sib = sib.previousElementSibling;
                }
            } catch (_) { /* non-fatal */ }
        }

        // User bubbles show what was attached above the text: the photo
        // itself (tap to enlarge) or a named chip for a text file — never the
        // raw "[Attached: …]" line.
        let shownText = message.text || '';
        if (message.role === 'user' && window.coachUiRules?.userBubbleParts) {
            const parts = window.coachUiRules.userBubbleParts(message);
            shownText = parts.text;
            renderBubbleAttachments(messageDiv, parts.attachments);
        }

        // Update Text
        const textElement = messageDiv._textElement;
        if (textElement) {
            // A photo sent with no words: the bubble is just the photo.
            textElement.style.display = message.role === 'user' && !shownText ? 'none' : '';
            if (message.final) {
                textElement.removeAttribute('data-streaming');
                textElement.removeAttribute('data-streaming-final');
                textElement.innerHTML = formatText(shownText);
            } else if (message.role !== 'user') {
                // The newest transcript phrase is the best available timing
                // signal during streaming. It is visual-only and falls back
                // to plain text if the helper is unavailable.
                renderStreamingText(textElement, message.text || '', !!app.isRecording);
            } else {
                textElement.removeAttribute('data-streaming');
                textElement.textContent = shownText; // plain during streaming
            }
        }

        // Collapse LONG assistant messages into a "show more" preview so a
        // single big reply doesn't dominate the scroll. Only applied on the
        // final text (streaming previews are always shown in full) and only
        // to assistant bubbles (user messages are user-authored, no need).
        // Threshold: 480 chars OR 6+ line breaks. Preview shows first ~280
        // chars followed by an ellipsis + "Show more" toggle.
        //
        // IMPORTANT: the LATEST bubble is never collapsed — half the reply
        // disappearing the moment it arrives is a bad experience. We only
        // collapse older messages, after the user has had a chance to read
        // them. When a NEWER bubble is inserted below, that older bubble
        // will get collapsed on its next update (or via a sweep — see below).
        function isLatestAssistantBubble(div) {
            if (!div) return true;
            // Consider it latest if no later assistant bubble exists in DOM
            // below it. (Non-message elements after it like pill containers
            // don't count.)
            let sib = div.nextElementSibling;
            while (sib) {
                if (sib.hasAttribute && sib.hasAttribute('data-message-id')) {
                    // Any later bubble means this one is no longer latest.
                    return false;
                }
                sib = sib.nextElementSibling;
            }
            return true;
        }
        function applyCollapse(bubbleDiv, txtEl) {
            if (!bubbleDiv || !txtEl) return;
            if (bubbleDiv.querySelector('[data-collapse-toggle]')) return; // already collapsed
            txtEl.setAttribute('data-collapsed', '1');
            txtEl.style.maxHeight = '7.2em';
            txtEl.style.overflow = 'hidden';
            txtEl.style.position = 'relative';
            txtEl.style.webkitMaskImage = 'linear-gradient(to bottom, black 70%, transparent 100%)';
            txtEl.style.maskImage = 'linear-gradient(to bottom, black 70%, transparent 100%)';
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.setAttribute('data-collapse-toggle', '1');
            toggle.className = 'block mt-2 text-xs font-semibold text-white/90 hover:text-white underline underline-offset-2 focus:outline-none focus:ring-2 focus:ring-white/40 rounded';
            toggle.textContent = 'Show more';
            toggle.addEventListener('click', () => {
                const collapsed = txtEl.getAttribute('data-collapsed') === '1';
                if (collapsed) {
                    txtEl.setAttribute('data-collapsed', '0');
                    txtEl.style.maxHeight = '';
                    txtEl.style.overflow = '';
                    txtEl.style.webkitMaskImage = '';
                    txtEl.style.maskImage = '';
                    toggle.textContent = 'Show less';
                } else {
                    txtEl.setAttribute('data-collapsed', '1');
                    txtEl.style.maxHeight = '7.2em';
                    txtEl.style.overflow = 'hidden';
                    txtEl.style.webkitMaskImage = 'linear-gradient(to bottom, black 70%, transparent 100%)';
                    txtEl.style.maskImage = 'linear-gradient(to bottom, black 70%, transparent 100%)';
                    toggle.textContent = 'Show more';
                    bubbleDiv.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                }
            });
            (bubbleDiv._contentWrapper || txtEl.parentElement || bubbleDiv).appendChild(toggle);
        }
        function removeCollapse(bubbleDiv, txtEl) {
            const t = bubbleDiv?.querySelector('[data-collapse-toggle]');
            if (t) t.remove();
            if (txtEl) {
                txtEl.removeAttribute('data-collapsed');
                txtEl.style.maxHeight = '';
                txtEl.style.overflow = '';
                txtEl.style.webkitMaskImage = '';
                txtEl.style.maskImage = '';
            }
        }
        if (message.final && message.role !== 'user' && textElement) {
            const raw = (message.text || '').trim();
            const isLong = raw.length > 480 || (raw.match(/\n/g) || []).length >= 6;
            const isLatest = isLatestAssistantBubble(messageDiv);
            const existingToggle = messageDiv.querySelector('[data-collapse-toggle]');
            if (isLong && !isLatest) {
                if (!existingToggle) applyCollapse(messageDiv, textElement);
            } else if (existingToggle) {
                // Latest OR shrank below threshold → show in full.
                removeCollapse(messageDiv, textElement);
            }
        }

        // Streaming: the near-bottom test taken before this update is the
        // user's intent. Testing again after the text grew failed whenever a
        // chunk was taller than the threshold, and the follow stopped (TT-2243).
        if (scrollContainer && wasNearBottom && !message.final && !app.isRestoringHistory) {
            requestAnimationFrame(() => jumpToLatest(app, scrollContainer));
        }

        // Typing Indicator logic (append to contentWrapper if needed)
        // (Simplified for now, can add back detailed pill logic if desired)
        if (!message.final && message.text) {
            // Optional: Add cursor/dots
        }
    }

    // --- Dynamic Render Logic ---
    function renderCoachList(app, companions, navigatorResult) {
        const listContainer = document.getElementById('coachList');
        if (!listContainer || !companions) return;

        // Cache last companions and navigator result for re-render (e.g., after rename)
        app.lastCompanions = companions;
        if (navigatorResult) app._lastNavigatorResult = navigatorResult;
        const navResult = navigatorResult || app._lastNavigatorResult || null;

        listContainer.innerHTML = ''; // Clear existing

        const normalizeThumb = (thumb) => {
            if (!thumb || typeof thumb !== 'string') return null;
            const t = thumb.trim();
            if (!t) return null;

            if (typeof app?.apiUrl === 'function') {
                // Extract /companions/... from any path (handles /agentErica/companions/... etc.)
                const compIdx = t.indexOf('/companions/');
                if (compIdx !== -1 && !t.startsWith('http')) {
                    return app.apiUrl(t.substring(compIdx));
                }
                if (t.startsWith('companions/')) return app.apiUrl('/' + t);
                if (t.startsWith('http://') || t.startsWith('https://')) {
                    try {
                        const u = new URL(t);
                        const ci = u.pathname.indexOf('/companions/');
                        if (ci !== -1) {
                            return app.apiUrl(u.pathname.substring(ci));
                        }
                    } catch (_) {
                        // ignore
                    }
                }
            }

            return t;
        };

        const normalizeIdleVideoPath = (path) => {
            if (!path || typeof path !== 'string') return null;
            const t = path.trim();
            if (!t) return null;
            if (typeof app?.apiUrl === 'function') {
                if (t.startsWith('/companions/')) return app.apiUrl(t);
                if (t.startsWith('companions/')) return app.apiUrl('/' + t);
            }
            return t;
        };

        const toTitleCase = (value) => {
            const s = String(value || '').trim();
            if (!s) return '';
            return s.charAt(0).toUpperCase() + s.slice(1);
        };

        const buildIdleVideoCandidates = (name, config, comp) => {
            const raw = [];
            raw.push(config?.character, config?.id, comp?.companionId, name);
            const items = [];
            raw.forEach((val) => {
                if (!val || typeof val !== 'string') return;
                const cleaned = val.trim();
                if (!cleaned) return;
                items.push(cleaned);
                const firstToken = cleaned.split(' ')[0];
                if (firstToken && firstToken !== cleaned) items.push(firstToken);
                const title = toTitleCase(firstToken || cleaned);
                if (title && title !== cleaned) items.push(title);
            });

            const unique = Array.from(new Set(items.filter(Boolean)));
            return unique.map(v => normalizeIdleVideoPath(`/companions/idle/84p/${encodeURIComponent(v)}.webm`)).filter(Boolean);
        };

        const buildWaveVideoCandidates = (name, config, comp) => {
            const raw = [];
            raw.push(config?.character, config?.id, comp?.companionId, name);
            const items = [];
            raw.forEach((val) => {
                if (!val || typeof val !== 'string') return;
                const cleaned = val.trim();
                if (!cleaned) return;
                items.push(cleaned);
                const firstToken = cleaned.split(' ')[0];
                if (firstToken && firstToken !== cleaned) items.push(firstToken);
                const title = toTitleCase(firstToken || cleaned);
                if (title && title !== cleaned) items.push(title);
            });

            const unique = Array.from(new Set(items.filter(Boolean)));
            const candidates = [];
            unique.forEach((v) => {
                candidates.push(normalizeIdleVideoPath(`/companions/waving/84p/${encodeURIComponent(v)}.webm`));
                candidates.push(normalizeIdleVideoPath(`/companions/waving/${encodeURIComponent(v)}.mp4`));
            });
            return candidates.filter(Boolean);
        };

        const buildThumbCandidates = (name, config, comp) => {
            const candidates = [];

            // Prefer explicit thumb from config (if server provides it)
            const explicit = normalizeThumb(config?.thumb);
            if (explicit) candidates.push(explicit);

            // Otherwise infer from known naming convention in /companions
            const baseName = (name || config?.id || comp?.companionId || '').toString().trim();
            const noSpace = baseName.replace(/\s+/g, '');
            const variants = Array.from(new Set([
                baseName,
                noSpace,
                baseName.toLowerCase(),
                noSpace.toLowerCase(),
                baseName.charAt(0).toUpperCase() + baseName.slice(1),
                (baseName.charAt(0).toUpperCase() + baseName.slice(1)).toLowerCase()
            ].filter(Boolean)));

            variants.forEach(v => {
                const file = `/companions/${encodeURIComponent(v)}-thumb.png`;
                if (typeof app?.apiUrl === 'function') {
                    candidates.push(app.apiUrl(file));
                } else {
                    candidates.push(file);
                }
            });

            // Deduplicate while keeping order
            return Array.from(new Set(candidates));
        };

        // Collect cards with their companionId for section-based rendering
        const allCards = [];

        companions.forEach(comp => {
            const config = comp.configuration || {};
            const nameKey = (comp.companionId || config.id || config.character || '').toString();
            let storedName = null;
            try {
                const key = `ERICA_COACH_NAME_${nameKey.toLowerCase()}`;
                storedName = window.localStorage?.getItem(key) || null;
                // Fix: Ignore cached "coach" or "Coach" to prevent generic name override
                if (storedName && storedName.toLowerCase() === 'coach') {
                    storedName = null;
                }
            } catch (_) { }
            const name = storedName || config.character || config.id || comp.companionId || 'Coach';
            // Badge should be the short coaching-style key (e.g., "Supportive"), not the descriptive label.
            // In your data:
            // - `id` / `companionId` => short
            // - `label` => longer description (e.g., "Calm, Reassuring Coach")
            let role = config.id || config.companionId || comp.companionId || config.role || 'Coach';
            if (typeof role === 'string' && role.length > 48) {
                role = comp.companionId || config.id || 'Coach';
            }
            const subtitleText = (config.label && config.label !== role) ? config.label : '';
            const voice = config.openaiVoice || '';
            const companionId = comp.companionId || config.companionId || config.id || config.character || null;
            const fullDesc = config.userFacingContext || '';
            const firstSentence = fullDesc.split('.')[0];
            const shortDesc = (firstSentence ? firstSentence : fullDesc) ? ((firstSentence ? firstSentence : fullDesc).trim() + (fullDesc.includes('.') ? '.' : '')) : '';
            const initials = name.substring(0, 1).toUpperCase();

            // Colors based on name (hashing or simple rotation)
            const bgColors = ['bg-teal-400', 'bg-directiveColor', 'bg-exploratoryColor', 'bg-cyan-400', 'bg-guidanceColor'];
            const colorIndex = (name.charCodeAt(0) + name.length) % bgColors.length;
            const avatarColor = bgColors[colorIndex];

            // Role Badge Color (Optional: vary by role)
            let roleColor = "bg-teal-100 text-teal-700";
            if (role === 'Supportive') {
                roleColor = "bg-supportiveColor text-white";
                roleType = "supportiveColor";
            }
            if (role === 'Directive') {
                roleColor = "bg-directiveColor text-white";
                roleType = "directiveColor";
            }
            if (role === 'Exploratory') {
                roleColor = "bg-exploratoryColor text-white";
                roleType = "exploratoryColor";
            }
            if (role === 'Guidance') {
                roleColor = "bg-guidanceColor text-white";
                roleType = "guidanceColor";
            }
            if (role === 'Discovery') {
                roleColor = "bg-discoveryColor text-white";
                roleType = "discoveryColor";
            }
            if (role === 'Empowering') {
                roleColor = "bg-empoweringColor text-white";
                roleType = "empoweringColor";
            }
            if (role == 'Strengths') {
                roleColor = "bg-strengthsColor text-white";
                roleType = "strengthsColor";
            }
            if (role == 'Nurturing') {
                roleColor = "bg-nurturingColor text-white";
                roleType = "nurturingColor";
            }
            if (role == 'Observational') {
                roleColor = "bg-observationalColor text-white";
                roleType = "observationalColor";
            }

            // Check if this coach is currently selected
            const isCurrentCoach = app.selectedCompanionId === companionId ||
                (app.selectedVoice === voice && !app.selectedCompanionId);

            // Card HTML
            const card = document.createElement('div');
            // Add active styling if this is the current coach
            const activeClass = isCurrentCoach ? ' active-coach' : '';
            card.className = `coachListItem bg-white rounded-2xl border-2 border-borderColor p-4 shadow-sm w-full transition-all duration-200 hover:shadow-md${activeClass} ${roleType}`;
            card.setAttribute('data-companion-id', companionId || '');
            card.setAttribute('data-voice', voice || '');

            const thumbCandidates = buildThumbCandidates(name, config, comp);
            const initialThumb = thumbCandidates[0] || '';

            card.innerHTML = `
                    <div class="flex items-start justify-between gap-3">
                        <!-- Left: Avatar -->
                        <div class="w-[48px] h-[48px] flex-shrink-0 rounded-full shadow-sm bg-white border border-gray-100 flex items-center justify-center">
                            <div class="w-[48px] h-[48px] rounded-full overflow-hidden flex items-center justify-center bg-white relative">
                                <video class="coach-idle-video coach-media absolute inset-0 w-full h-full object-cover" autoplay muted loop playsinline preload="auto" style="display:none;"></video>
                                <video class="coach-wave-video coach-media absolute inset-0 w-full h-full object-cover" muted playsinline preload="metadata" style="display:none;"></video>
                                <img class="coach-thumb coach-media w-full h-full object-cover" alt="${name}" referrerpolicy="no-referrer" loading="eager" src="${initialThumb}">
                                <div class="coach-initials absolute inset-0 ${avatarColor} flex items-center justify-center text-white font-bold text-xl" style="display:none;">
                                    ${initials}
                                </div>
                            </div>
                        </div>
                        
                        <!-- Middle: Info -->
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center gap-1.5 mb-1 flex-wrap">
                                <h3 class="text-base font-semibold text-gray-900">${name}</h3>
                                ${isCurrentCoach ? '<span class="text-[10px] text-primary font-medium whitespace-nowrap">● Active</span>' : ''}
                            </div>
                            <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${roleColor}">
                                ${role}
                            </span>
                        </div>
                        
                        <!-- Right: Connect Button -->
                        <button class="connect-action-btn flex items-center gap-1 px-2.5 py-1 rounded-full border border-gray-300 text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 transition-colors group cursor-pointer" data-voice="${voice}">
                            ${isCurrentCoach ? 'Resume' : 'Connect'}
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="text-iconColor group-hover:text-gray-600">
                                <polyline points="9 18 15 12 9 6"></polyline>
                            </svg>
                        </button>
                    </div>
                    
                    <!-- Info Row -->
                    <div class="mt-1 flex items-start gap-1.5">
                        <button class="info-toggle-btn text-gray-400 hover:text-gray-600 transition-colors text-iconColor border-borderColor border rounded-full w-[24px] h-[24px] hover:bg-lightGray" title="More Info">
                            <svg class="m-auto" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <circle cx="12" cy="12" r="10"></circle>
                                <line x1="12" y1="16" x2="12" y2="12"></line>
                                <line x1="12" y1="8" x2="12.01" y2="8"></line>
                            </svg>
                        </button>
                        <button type="button" class="audio-preview-btn text-gray-400 hover:text-gray-600 transition-colors text-iconColor border-borderColor border rounded-full w-[24px] h-[24px] hover:bg-lightGray" title="Audio Preview" aria-label="Audio preview">
                            <span class="preview-icon inline-flex">
                                <svg cclass="m-auto" lass="speaker-anim" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                                    <path d="M19.364 18.364a9 9 0 0 0 0-12.728"></path>
                                </svg>
                            </span>
                            <span class="preview-spinner hidden inline-flex">
                                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" class="animate-spin">
                                    <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" opacity="0.25"></circle>
                                    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>
                                </svg>
                            </span>
                        </button>
                        <p class="text-sm text-gray-500 leading-snug flex-1 mt-0.5 pl-1">${subtitleText || shortDesc}</p>
                    </div>
                    
                    <!-- Expanded Info (Hidden) -->
                    <div class="details-panel hidden mt-3 p-2.5 rounded-xl border-l-4 border-teal-400 text-sm text-gray-700 italic leading-relaxed animate-fade-in bg-lightGray/50">
                        ${fullDesc}
                    </div>
                `;

            // Avatar fallback: try multiple candidate thumb files, then fall back to initials
            const thumbImg = card.querySelector('.coach-thumb');
            const initialsOverlay = card.querySelector('.coach-initials');
            const idleVideo = card.querySelector('.coach-idle-video');
            const waveVideo = card.querySelector('.coach-wave-video');
            if (thumbImg) {
                // Store candidate list so we can try alternate casing (e.g., Omar vs omar)
                thumbImg._candidates = thumbCandidates;
                thumbImg._candidateIdx = 0;

                thumbImg.onerror = () => {
                    const list = Array.isArray(thumbImg._candidates) ? thumbImg._candidates : [];
                    const nextIdx = (thumbImg._candidateIdx || 0) + 1;
                    if (nextIdx < list.length) {
                        thumbImg._candidateIdx = nextIdx;
                        thumbImg.src = list[nextIdx];
                        return;
                    }
                    // No more candidates -> show initials
                    thumbImg.style.display = 'none';
                    if (initialsOverlay) initialsOverlay.style.display = 'flex';
                };
            }

            /*const showThumb = () => {
                if (thumbImg && thumbImg.style.display !== 'none') {
                    // keep thumb visible if it loaded
                } else if (initialsOverlay) {
                    initialsOverlay.style.display = 'flex';
                }
            };*/
            const showThumb = () => {
                if (thumbImg) {
                    thumbImg.style.display = 'block';
                    if (idleVideo) idleVideo.style.display = 'none';
                    if (initialsOverlay) initialsOverlay.style.display = 'none';
                } else if (initialsOverlay) {
                    initialsOverlay.style.display = 'flex';
                }
            };

            if (idleVideo) {
                const idleCandidates = buildIdleVideoCandidates(name, config, comp);
                let idleIdx = 0;

                const showVideo = () => {
                    idleVideo.style.display = 'block';
                    if (thumbImg) thumbImg.style.display = 'none';
                    if (initialsOverlay) initialsOverlay.style.display = 'none';
                };

                const tryNextIdle = () => {
                    if (!idleCandidates || idleIdx >= idleCandidates.length) {
                        idleVideo.style.display = 'none';
                        showThumb();
                        return;
                    }
                    idleVideo.src = idleCandidates[idleIdx++];
                    idleVideo.load();
                };

                idleVideo.addEventListener('canplay', () => {
                    showVideo();
                    idleVideo.play().catch(() => {
                        showThumb();
                    });
                }, { once: true });

                idleVideo.addEventListener('error', () => {
                    tryNextIdle();
                });

                tryNextIdle();
            }

            if (waveVideo) {
                const waveCandidates = buildWaveVideoCandidates(name, config, comp);
                let waveIdx = 0;
                let waveReady = false;
                let wavePlaying = false;
                let hoverTimer = null;
                let hovered = false;

                const tryNextWave = () => {
                    if (!waveCandidates || waveIdx >= waveCandidates.length) {
                        waveReady = false;
                        return;
                    }
                    waveVideo.src = waveCandidates[waveIdx++];
                    waveVideo.load();
                };

                waveVideo.addEventListener('canplay', () => {
                    waveReady = true;
                });
                waveVideo.addEventListener('error', () => {
                    tryNextWave();
                });

                const showIdle = () => {
                    if (idleVideo) idleVideo.style.display = 'block';
                    if (waveVideo) waveVideo.style.display = 'none';
                    if (idleVideo) {
                        idleVideo.play().catch(() => {
                            showThumb();
                        });
                    }
                };

                const playWaveOnce = () => {
                    if (!waveReady || wavePlaying) return;
                    wavePlaying = true;
                    if (idleVideo) idleVideo.style.display = 'none';
                    waveVideo.style.display = 'block';
                    waveVideo.currentTime = 0;
                    waveVideo.play().catch(() => {
                        wavePlaying = false;
                        showIdle();
                    });
                };

                waveVideo.addEventListener('ended', () => {
                    wavePlaying = false;
                    showIdle();
                });

                card.addEventListener('mouseenter', () => {
                    hovered = true;
                    if (hoverTimer) clearTimeout(hoverTimer);
                    hoverTimer = setTimeout(() => {
                        if (hovered) playWaveOnce();
                    }, 250);
                });

                card.addEventListener('mouseleave', () => {
                    hovered = false;
                    if (hoverTimer) {
                        clearTimeout(hoverTimer);
                        hoverTimer = null;
                    }
                    // Do not interrupt wave; it will finish then return to idle.
                });

                tryNextWave();
            }

            // WIRE EVENTS
            // 1. Info Toggle
            const toggleBtn = card.querySelector('.info-toggle-btn');
            const detailsPanel = card.querySelector('.details-panel');
            if (toggleBtn && detailsPanel) {
                toggleBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    detailsPanel.classList.toggle('hidden');
                    toggleBtn.classList.toggle('text-primary');
                    toggleBtn.classList.toggle('border-primary/30');
                    // Analytics
                    if (!detailsPanel.classList.contains('hidden')) {
                        if (typeof app.trackCoachEvent === 'function') {
                            app.trackCoachEvent('Reviewed Persona Info', { Persona: name || 'Unknown' });
                        }
                    }
                });
            }

            // 1.5 Audio Preview
            const audioBtn = card.querySelector('.audio-preview-btn');
            if (audioBtn) {
                audioBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    // Analytics
                    if (typeof app.trackCoachEvent === 'function') {
                        app.trackCoachEvent('Reviewed Persona Voice', { Persona: name || 'Unknown' });
                    }
                    // Basic Preview Implementation (if supported)
                    if (typeof app.playVoicePreview === 'function') {
                        app.playVoicePreview(voice);
                    }
                });
            }

            // 2. Connect Action
            const connectBtn = card.querySelector('.connect-action-btn');
            if (connectBtn) {
                connectBtn.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();

                    if (typeof app.stopActivePreview === 'function') {
                        await app.stopActivePreview({ clearPreview: false });
                    }

                    console.log('[Erica] Selected coach:', name);
                    // Clear invalid coach flag so connect() doesn't abort
                    app._urlCoachInvalid = false;
                    // Mark as explicit user choice (not default fallback)
                    app._userExplicitlySelectedCoach = true;

                    try {
                        window.parent.postMessage(
                            { action: "onCoachSelect", coach: JSON.stringify({ 'name': name, 'image': thumbImg?.src }) },
                            "*"
                        );
                    } catch (_) {}


                    const prevVoice = app.selectedVoice || null;
                    const prevCompanionId = app.selectedCompanionId || null;

                    // Set Voice
                    if (typeof app.setSelectedVoice === 'function') {
                        // Provide thumb if available so header/avatar updates immediately
                        const chosenThumb = (thumbImg && thumbImg.style.display !== 'none') ? thumbImg.src : null;
                        app.setSelectedVoice(voice, chosenThumb, name, companionId);
                    }
                    // Onboarding pipeline: the person chose a coaching style
                    // themselves (lib/pipeline.js; Eric's "style overridden").
                    if ((prevCompanionId || null) !== (companionId || null) && typeof app._logSessionEvent === 'function') {
                        app._logSessionEvent('style_overridden', { from: (app.styleOverride && app.styleOverride.styleId) || prevCompanionId || null, to: companionId || null, via: 'picker' });
                    }
                    // Kept on the server (account, or this visit for a guest).
                    if ((prevCompanionId || null) !== (companionId || null) && typeof app._saveCoachSettings === 'function') {
                        app._saveCoachSettings({ companionId: companionId || null, voice: voice || null, styleOverride: companionId || null }, 'picker');
                    }
                    // A coach the person picked brings its own style: the
                    // in-chat Navigator stops, and its style is dropped.
                    app.styleOverride = null;
                    app._navigatorAsk = null;
                    app._navState = Object.assign(app._navState || { turns: [], userTurns: 0, calls: 0 }, { locked: true });

                    // Close Overlay
                    const overlay = document.getElementById('voiceMenuOverlay');
                    if (overlay) overlay.style.display = 'none';

                    // Apply the coach selection to the OpenAI session.
                    // This mirrors the legacy behavior: voice/persona changes require a fresh Realtime session.
                    // - If we're already connected (or have an active datachannel), reconnect.
                    // - If we're mid-connect, just let the in-flight connection finish using the updated selection.
                    // - Otherwise, start a connection now.
                    const hasActiveDc = !!(app.dataChannel && app.dataChannel.readyState === 'open');
                    const isMidConnect = !!app.isConnecting && !app.isConnected;
                    const canReconnect = typeof app.reconnectWithNewVoice === 'function';
                    const canConnect = typeof app.connect === 'function';
                    const sameCoach =
                        (!!prevVoice && prevVoice === voice) &&
                        ((prevCompanionId || null) === (companionId || null));

                    if (isMidConnect) {
                        return;
                    }

                    if ((app.isConnected || hasActiveDc) && sameCoach) {
                        if (typeof app.setCallAudioEnabled === 'function') {
                            app.setCallAudioEnabled(!!app.isRecording);
                        }
                        if (typeof app.requestOpeningLine === 'function') {
                            app.requestOpeningLine();
                        }
                        return;
                    }

                    if (canReconnect && (app.isConnected || hasActiveDc)) {
                        if (typeof app.setCallAudioEnabled === 'function') {
                            app.setCallAudioEnabled(!!app.isRecording);
                        }
                        app.reconnectWithNewVoice();
                        return;
                    }

                    if (canConnect && !app.isConnected) {
                        if (typeof app.setCallAudioEnabled === 'function') {
                            app.setCallAudioEnabled(!!app.isRecording);
                        }
                        app.connect().catch(() => { });
                    }
                });
            }

            // 3. Audio Preview
            const previewBtn = card.querySelector('.audio-preview-btn');
            if (previewBtn) {
                previewBtn.setAttribute('data-companion-id', companionId || '');
                previewBtn.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typeof app.playCoachPreview === 'function') {
                        // Show full description while preview plays (same behavior as info button)
                        if (detailsPanel && detailsPanel.classList.contains('hidden')) {
                            detailsPanel.classList.remove('hidden');
                        }
                        if (toggleBtn) {
                            toggleBtn.classList.add('text-teal-600');
                        }
                        const iconEl = previewBtn.querySelector('.preview-icon');
                        const spinEl = previewBtn.querySelector('.preview-spinner');
                        const targetId = companionId || null;
                        const activeId = app.currentPreviewCompanionId || null;
                        const isActivePreview = typeof app.isPreviewActive === 'function' ? app.isPreviewActive() : false;
                        const isSamePreview =
                            isActivePreview &&
                            targetId &&
                            activeId &&
                            String(targetId).toLowerCase() === String(activeId).toLowerCase();

                        const resetPreviewBtn = () => {
                            previewBtn.dataset.previewBusy = '';
                            previewBtn.classList.remove('opacity-70', 'text-green-500');
                            previewBtn.classList.add('text-gray-400');
                            if (iconEl) iconEl.classList.remove('hidden');
                            if (spinEl) spinEl.classList.add('hidden');
                        };

                        const setPreviewPlaying = () => {
                            // Reset any other preview buttons that are still green
                            document.querySelectorAll('.audio-preview-btn.text-teal-600').forEach(btn => {
                                if (btn !== previewBtn) {
                                    btn.classList.remove('text-teal-600');
                                    btn.classList.add('text-gray-400');
                                    const otherIcon = btn.querySelector('.preview-icon');
                                    const otherSpin = btn.querySelector('.preview-spinner');
                                    if (otherIcon) otherIcon.classList.remove('hidden');
                                    if (otherSpin) otherSpin.classList.add('hidden');
                                    btn.dataset.previewBusy = '';
                                }
                            });
                            previewBtn.dataset.previewBusy = '';
                            previewBtn.classList.remove('opacity-70', 'text-gray-400');
                            previewBtn.classList.add('text-teal-600');
                            if (spinEl) spinEl.classList.add('hidden');
                            if (iconEl) iconEl.classList.remove('hidden');
                            // Revert to normal when audio finishes naturally
                            if (app.previewTtsAudio) {
                                app.previewTtsAudio.onended = () => {
                                    app.previewTtsPlaying = false;
                                    resetPreviewBtn();
                                };
                            }
                        };

                        // Allow click-to-cancel even while preview is active
                        if (isSamePreview && typeof app.stopActivePreview === 'function') {
                            await app.stopActivePreview({ clearPreview: true });
                            resetPreviewBtn();
                            return;
                        }

                        if (previewBtn.dataset.previewBusy === '1' && !isActivePreview) {
                            return;
                        }

                        previewBtn.dataset.previewBusy = '1';
                        previewBtn.classList.add('opacity-70');
                        if (iconEl) iconEl.classList.add('hidden');
                        if (spinEl) spinEl.classList.remove('hidden');

                        const text = fullDesc || subtitleText || '';
                        try {
                            const previewPromise = app.playCoachPreview({
                                companionId,
                                openaiVoice: voice,
                                coachName: name,
                                text
                            });
                            const timeoutPromise = new Promise((resolve) => setTimeout(resolve, 15000));
                            const result = await Promise.race([previewPromise, timeoutPromise]);
                            if (result === true) {
                                setPreviewPlaying();
                            } else {
                                resetPreviewBtn();
                            }
                        } catch (e) {
                            resetPreviewBtn();
                        }
                    }
                });
            }

            allCards.push({ card, companionId, name, role });
        });

        // --- Section-based rendering ---
        // If navigatorResult exists, group cards into: Primary / Autonomy / Browse all
        // Otherwise, render flat list (existing behavior)

        // Helper: make a card compact (smaller avatar, inline badge, hide info/audio row)
        const makeCompact = (cardObj) => {
            const el = cardObj.card;
            // Shrink avatar from 48px to 36px
            const avatarContainer = el.querySelector('.w-\\[48px\\].h-\\[48px\\]');
            if (avatarContainer) {
                avatarContainer.className = avatarContainer.className
                    .replace(/w-\[48px\]/g, 'w-[36px]')
                    .replace(/h-\[48px\]/g, 'h-[36px]');
            }
            const innerAvatar = el.querySelectorAll('.w-\\[48px\\].h-\\[48px\\]');
            innerAvatar.forEach(a => {
                a.className = a.className
                    .replace(/w-\[48px\]/g, 'w-[36px]')
                    .replace(/h-\[48px\]/g, 'h-[36px]');
            });

            // Move style badge inline with name
            const nameEl = el.querySelector('h3');
            const badgeEl = el.querySelector('.rounded-full.text-xs.font-medium');
            if (nameEl && badgeEl) {
                const nameRow = nameEl.parentElement;
                // Remove badge from its current location
                badgeEl.parentElement.removeChild(badgeEl);
                // Make badge smaller and add to name row
                badgeEl.classList.add('ml-1');
                badgeEl.style.fontSize = '10px';
                badgeEl.style.padding = '1px 6px';
                nameRow.appendChild(badgeEl);
            }

            // Reduce padding
            el.classList.remove('p-4');
            el.classList.add('p-3');
        };

        // Hide/show the default "Choose Your Coach" header based on navigator result
        const coachListHeader = document.getElementById('coachListHeader');

        if (navResult && navResult.primary) {
            if (coachListHeader) coachListHeader.style.display = 'none';
            const primaryId = String(navResult.primary).toLowerCase();
            const autonomyId = navResult.autonomy ? String(navResult.autonomy).toLowerCase() : null;

            const primaryCard = allCards.find(c =>
                String(c.companionId || '').toLowerCase() === primaryId ||
                String(c.role || '').toLowerCase() === primaryId
            );
            const autonomyCard = autonomyId ? allCards.find(c =>
                c !== primaryCard && (
                    String(c.companionId || '').toLowerCase() === autonomyId ||
                    String(c.role || '').toLowerCase() === autonomyId
                )
            ) : null;
            const restCards = allCards.filter(c => c !== primaryCard && c !== autonomyCard);

            // --- "Your match" header + explanation ---
            const matchSection = document.createElement('div');
            matchSection.className = 'text-center mb-4';
            const primaryName = primaryCard ? primaryCard.name : navResult.primary;
            const primaryStyle = primaryCard ? primaryCard.role : navResult.primary;
            matchSection.innerHTML = `
                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-teal-50 text-primary text-xs font-semibold mb-2">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z"/></svg>
                    Your match
                </span>
                <h2 class="text-2xl font-bold text-gray-900 mt-2">We Found Your AI Coach</h2>
                <h3 class="text-lg font-semibold text-gray-700 mt-1">Meet ${primaryName}</h3>
                <p class="text-sm text-gray-500 mt-1 px-4">Based on your answers, we recommend ${primaryName} because their ${primaryStyle} coaching style fits what you need right now.</p>
            `;
            listContainer.appendChild(matchSection);

            if (primaryCard) {
                // Add "Recommended" badge
                const nameEl = primaryCard.card.querySelector('h3');
                if (nameEl && !nameEl.parentElement.querySelector('.recommended-badge')) {
                    const badge = document.createElement('span');
                    badge.className = 'recommended-badge text-[10px] text-green-600 font-medium whitespace-nowrap';
                    badge.textContent = '● Recommended';
                    nameEl.parentElement.appendChild(badge);
                }
                // Highlight border
                primaryCard.card.classList.add('border-primary', 'border-2');
                primaryCard.card.classList.remove('border-borderColor');
                // Make Connect button filled teal (only for "Connect", not "Resume")
                const connectBtn = primaryCard.card.querySelector('.connect-action-btn');
                const isResume = connectBtn && connectBtn.textContent.trim().startsWith('Resume');
                if (connectBtn && !isResume) {
                    connectBtn.className = connectBtn.className
                        .replace('border-gray-300', 'border-primary')
                        .replace('text-gray-700', 'text-white')
                        .replace('bg-white', 'bg-primary')
                        .replace('hover:bg-gray-50', 'hover:bg-teal-600');
                } else if (connectBtn && isResume) {
                    // Ensure Resume button keeps dark text (never white)
                    connectBtn.classList.remove('text-white');
                    connectBtn.classList.add('text-gray-700');
                }
                listContainer.appendChild(primaryCard.card);
            }

            // --- "Also a great fit" section (compact) ---
            if (autonomyCard) {
                const alsoHeader = document.createElement('div');
                alsoHeader.className = 'text-xs text-gray-500 font-medium mt-5 mb-2';
                alsoHeader.textContent = 'Other Great Fits';
                listContainer.appendChild(alsoHeader);
                makeCompact(autonomyCard);
                listContainer.appendChild(autonomyCard.card);
            }

            // --- "Browse all coaches" section (compact) ---
            if (restCards.length > 0) {
                const browseHeader = document.createElement('div');
                browseHeader.className = 'flex items-center justify-between mt-5 mb-2';
                browseHeader.innerHTML = `
                    <span class="text-xs text-gray-500 font-medium">Explore All AI Coaches</span>
                    <button class="retake-quiz-btn text-xs text-primary font-medium hover:underline cursor-pointer" type="button">Retake quiz</button>
                `;
                listContainer.appendChild(browseHeader);

                // Wire retake quiz button — clears saved result and relaunches navigator
                const retakeBtn = browseHeader.querySelector('.retake-quiz-btn');
                if (retakeBtn) {
                    retakeBtn.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        console.log('[Erica] Retake quiz clicked');
                        // Clear saved navigator result
                        if (typeof EricaNavigator !== 'undefined') {
                            EricaNavigator.clearSavedResult();
                        }
                        app._lastNavigatorResult = null;
                        app.navigatorTags = null;
                        // Relaunch navigator
                        if (typeof app._showNavigator === 'function' && Array.isArray(app.lastCompanions)) {
                            listContainer.innerHTML = '';
                            app._showNavigator(app.lastCompanions);
                        }
                    });
                }

                restCards.forEach(c => {
                    makeCompact(c);
                    listContainer.appendChild(c.card);
                });
            }
        } else {
            // No navigator result — flat list (existing behavior)
            if (coachListHeader) coachListHeader.style.display = '';
            allCards.forEach(c => listContainer.appendChild(c.card));
        }
    }


    function setVoiceMenuOpen(app, open) {
        const overlay = document.getElementById('voiceMenuOverlay');
        const menu = document.getElementById('voiceMenu');

        if (overlay) {
            overlay.style.display = open ? 'flex' : 'none';
        }

        if (open && typeof messageToApp === 'function') {
            messageToApp({ action: 'ericaListingPage' });
        }
    }

    function setWaitingState(app, isWaiting) {
        // An open typed turn has its own reply slot (renderTurnIndicator),
        // which names the tool: no second set of dots for it.
        const turnOpen = !!(app && typeof app._turnOpen === 'function' && app._turnOpen());
        const loader = document.getElementById('chatLoader');
        const micBtn = document.getElementById('micToggleBtn');
        const chatContainer = document.getElementById('chatMessages');
        const scrollContainer = document.getElementById('chatContainer');

        if (loader) {
            if (isWaiting && !turnOpen) {
                loader.classList.remove('hidden');
                // Ensure it's at the bottom
                if (chatContainer) {
                    chatContainer.appendChild(loader);
                }
                // Scroll to bottom
                if (scrollContainer) {
                    scrollContainer.scrollTo({
                        top: scrollContainer.scrollHeight,
                        behavior: 'smooth'
                    });
                }
            } else {
                loader.classList.add('hidden');
            }
        }

        if (micBtn) {
            // Only manipulate if we found the button
            if (isWaiting) {
                micBtn.disabled = true;
                micBtn.classList.add('opacity-50', 'cursor-not-allowed', 'pointer-events-none');
            } else {
                micBtn.disabled = false;
                micBtn.classList.remove('opacity-50', 'cursor-not-allowed', 'pointer-events-none');
            }
        }
    }

    // #40: "Call ended — tap to resume", docked above the composer controls.
    // Also after GPT-Live's safety filter closed a call ('content'), and
    // after a call's connection kept dropping ('dropped').
    function showCallEnded(app, reason) {
        const el = app.callEndedNotice || document.getElementById('callEndedNotice');
        if (!el) return;
        const lim = app._liveLimits || { maxMin: 30, idleMin: 10 };
        el.title = reason === 'idle'
            ? `Ended after ${lim.idleMin} quiet minute${lim.idleMin === 1 ? '' : 's'}, so an open call costs nothing. Your conversation continues where it was.`
            : reason === 'content'
                ? 'The call ended. You can keep writing here, or tap to call again.'
                : reason === 'dropped'
                    ? 'The connection kept dropping, so the call ended. Your conversation continues where it was.'
                    : `Calls end after ${lim.maxMin} minute${lim.maxMin === 1 ? '' : 's'}. Your conversation continues where it was.`;
        el.dataset.reason = reason || '';
        el.classList.remove('hidden');
    }

    function hideCallEnded(app) {
        const el = app.callEndedNotice || document.getElementById('callEndedNotice');
        if (el) el.classList.add('hidden');
    }

    // ---- The open turn (lib/turnWatch.js) ------------------------------------
    // The coach's reply slot while a sent turn waits: typing dots, then a
    // label ('{Coach} is thinking...', a tool, 'Reconnecting...'). Always the
    // last thing in the transcript.
    function renderTurnIndicator(app, view) {
        const list = app && app.chatMessages;
        if (!list) return;
        let el = document.getElementById('turnIndicator');
        if (!view || !view.dots) {
            if (el) el.classList.add('hidden');
            return;
        }
        if (!el) {
            el = document.createElement('div');
            el.id = 'turnIndicator';
            el.className = 'turn-indicator w-full flex justify-start';
            // Sorts after every message insertMessageInOrder places.
            el.setAttribute('data-timestamp', '9999999999999');
            const bubble = document.createElement('div');
            bubble.className = 'turn-indicator-bubble';
            const dots = document.createElement('div');
            dots.className = 'turn-indicator-dots';
            for (let i = 0; i < 3; i++) {
                const dot = document.createElement('div');
                dot.className = 'typing-dot';
                dots.appendChild(dot);
            }
            const label = document.createElement('span');
            label.className = 'turn-indicator-label';
            label.setAttribute('data-turn-label', '');
            label.setAttribute('aria-live', 'polite');
            bubble.appendChild(dots);
            bubble.appendChild(label);
            el.appendChild(bubble);
        }
        const wasNearBottom = typeof app.isChatNearBottom === 'function' ? app.isChatNearBottom() : true;
        const label = el.querySelector('[data-turn-label]');
        if (label) {
            label.textContent = view.label || '';
            label.classList.toggle('hidden', !view.label);
        }
        el.classList.remove('hidden');
        if (el.parentNode !== list || list.lastChild !== el) list.appendChild(el);
        const container = document.getElementById('chatContainer');
        if (container && wasNearBottom) jumpToLatest(app, container);
    }

    // Under a turn the coach could not answer: why, and Try again.
    function showTurnFailed(app, { text, onRetry } = {}) {
        const list = app && app.chatMessages;
        if (!list) return null;
        clearTurnFailed(app);
        const el = document.createElement('div');
        el.className = 'turn-failed w-full flex justify-start';
        el.setAttribute('data-turn-failed', '');
        const box = document.createElement('div');
        box.className = 'turn-failed-box';
        const note = document.createElement('span');
        note.className = 'turn-failed-text';
        note.textContent = text || '';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'turn-failed-retry';
        retry.textContent = 'Try again';
        retry.addEventListener('click', () => { if (typeof onRetry === 'function') onRetry(); });
        box.appendChild(note);
        box.appendChild(retry);
        el.appendChild(box);
        insertMessageInOrder(app, el, { timestamp: Date.now() });
        return el;
    }

    function clearTurnFailed(app) {
        const list = app && app.chatMessages;
        if (!list) return;
        list.querySelectorAll('[data-turn-failed]').forEach((el) => el.remove());
    }

    // The static safety card (copy from lib/turnWatch.js): text nodes only,
    // never formatText, so nothing is auto-linked; a link only on the web.
    function showSafetyCard(app, content, { timestamp } = {}) {
        const list = app && app.chatMessages;
        if (!list || !content || list.querySelector('[data-safety-card]')) return null;
        const el = document.createElement('div');
        el.className = 'safety-card-row w-full flex justify-start';
        el.setAttribute('data-safety-card', '');
        el.setAttribute('role', 'note');
        const card = document.createElement('div');
        card.className = 'safety-card';
        const title = document.createElement('p');
        title.className = 'safety-card-title';
        title.textContent = content.title || '';
        card.appendChild(title);
        (content.paragraphs || []).forEach((text) => {
            const p = document.createElement('p');
            p.textContent = text;
            card.appendChild(p);
        });
        if (content.link) {
            const p = document.createElement('p');
            const a = document.createElement('a');
            a.setAttribute('href', content.link.url);
            a.setAttribute('target', '_blank');
            a.setAttribute('rel', 'noopener noreferrer');
            a.className = 'safety-card-link';
            a.textContent = content.link.label;
            p.appendChild(a);
            card.appendChild(p);
        } else if (content.pointer) {
            const p = document.createElement('p');
            p.className = 'safety-card-pointer';
            p.textContent = content.pointer;
            card.appendChild(p);
        }
        el.appendChild(card);
        insertMessageInOrder(app, el, { timestamp: timestamp || Date.now() });
        return el;
    }

    // Export helpers
    global.uiLayout = {
        formatText,
        showCallEnded,
        hideCallEnded,
        renderTurnIndicator,
        minimiseOnEscape,
        showTurnFailed,
        clearTurnFailed,
        showSafetyCard,
        initLayout,
        updateTextButtonVisibility,
        updateMicToggleVisibility,
        setMicToggleUI,
        updateStatusDot,
        updateMessageElement,
        setVoiceMenuOpen,
        updateSpeakerLevel,
        updateMicLevel,
        updateMicLevel,
        playCallModeWave,
        updateCallPanelMicUI, // Exported for app.js sync
        setWaitingState, // Exported
        setSpeedPillSelection: () => { },
        setSpeakButtonState: () => { },
        setCallAudioIcon: () => { },
        updateAudioStatus: () => { },
        setCallModePanelOpen, // Exported now
        renderCoachList, // Expose as: uiLayout.renderCoachList(app, companions)
    };

    global.initLayout = initLayout;
})(typeof window !== 'undefined' ? window : this);

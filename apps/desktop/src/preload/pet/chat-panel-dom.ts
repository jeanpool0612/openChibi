import { assistantDisplayName } from "../../pets/pet-chat-view-state.js";

export const composerStylesText = `
  .chat-composer,
  .compact-composer-form {
    display: flex;
    align-items: flex-end;
  }
  .chat-input-wrapper {
    display: flex;
    align-items: flex-end;
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    padding: 0;
    line-height: 0;
  }
  .chat-textarea {
    display: block;
    box-sizing: border-box;
    width: 100%;
    min-height: 36px;
    max-height: 96px;
    margin: 0;
    line-height: 18px;
  }
  .compact-composer-textarea {
    display: block;
    box-sizing: border-box;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 28px;
    margin: 0;
    line-height: 16px;
  }
  .chat-send-btn,
  .chat-cancel-turn-btn,
  .chat-composer-mic-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    padding: 0;
    margin: 0;
    border: none;
    box-sizing: border-box;
  }
  .chat-composer-mic-btn,
  .compact-composer-mic-btn {
    border-radius: 10px;
    background: rgba(148, 163, 184, 0.16);
    color: inherit;
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease, transform 120ms ease;
  }
  .chat-composer-mic-btn:hover:not(:disabled),
  .compact-composer-mic-btn:hover:not(:disabled) {
    background: rgba(56, 189, 248, 0.22);
    color: #38bdf8;
  }
  .chat-composer-mic-btn.is-active,
  .compact-composer-mic-btn.is-active {
    background: rgba(239, 68, 68, 0.22);
    color: #ef4444;
  }
  .chat-composer-mic-btn.is-processing,
  .compact-composer-mic-btn.is-processing {
    opacity: 0.6;
    cursor: progress;
  }
  .compact-composer-send-btn,
  .compact-composer-cancel-btn,
  .compact-composer-mic-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    padding: 0;
    margin: 0;
    border: none;
    box-sizing: border-box;
  }
  .chat-send-btn:disabled,
  .compact-composer-send-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    box-shadow: none;
    transform: none;
  }
  .chat-error-action-btn {
    border: 1px solid rgba(56, 189, 248, 0.45);
    background: rgba(56, 189, 248, 0.18);
    color: inherit;
    border-radius: 7px;
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    margin-left: 6px;
  }
  .chat-error-action-btn:hover {
    background: rgba(56, 189, 248, 0.3);
  }
`;

export function buildCompactComposerDom() {
  const activePetName = assistantDisplayName(
    document.documentElement.dataset.petDisplayName,
    document.documentElement.dataset.petAssetName,
  );
  const compactEl = document.createElement("div");
  compactEl.className = "openpets-compact-composer";
  compactEl.setAttribute("role", "region");
  compactEl.setAttribute("aria-label", `Chat rápido con ${activePetName}`);

  const compactHeader = document.createElement("div");
  compactHeader.className = "compact-composer-header";

  const compactTitle = document.createElement("div");
  compactTitle.className = "compact-composer-title";
  const compactAvatar = document.createElement("span");
  compactAvatar.textContent = "✨";
  const compactLabel = document.createElement("span");
  compactLabel.textContent = "Chat";
  const compactStatusDot = document.createElement("span");
  compactStatusDot.className = "compact-composer-status-dot";
  compactStatusDot.style.display = "none";
  compactTitle.appendChild(compactAvatar);
  compactTitle.appendChild(compactLabel);
  compactTitle.appendChild(compactStatusDot);

  const compactActions = document.createElement("div");
  compactActions.className = "compact-composer-actions";

  const compactOpenChatBtn = document.createElement("button");
  compactOpenChatBtn.type = "button";
  compactOpenChatBtn.className = "compact-composer-btn is-open-chat";
  compactOpenChatBtn.dataset.chatOpenBtn = "true";
  compactOpenChatBtn.setAttribute("aria-label", "Abrir chat");
  compactOpenChatBtn.setAttribute("title", "Abrir chat");
  compactOpenChatBtn.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

  const compactCloseBtn = document.createElement("button");
  compactCloseBtn.type = "button";
  compactCloseBtn.className = "compact-composer-btn is-close";
  compactCloseBtn.dataset.chatComposerCloseBtn = "true";
  compactCloseBtn.setAttribute("aria-label", "Cerrar cuadro");
  compactCloseBtn.setAttribute("title", "Cerrar (Esc)");
  compactCloseBtn.innerHTML =
    '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

  compactActions.appendChild(compactOpenChatBtn);
  compactActions.appendChild(compactCloseBtn);
  compactHeader.appendChild(compactTitle);
  compactHeader.appendChild(compactActions);
  compactEl.appendChild(compactHeader);

  const compactError = document.createElement("div");
  compactError.className = "compact-composer-error";
  compactError.dataset.compactChatError = "true";
  compactError.style.display = "none";
  const compactErrorText = document.createElement("span");
  const compactErrorAction = document.createElement("button");
  compactErrorAction.type = "button";
  compactErrorAction.className = "chat-error-action-btn";
  compactErrorAction.dataset.compactVoiceSetupBtn = "true";
  compactErrorAction.textContent = "Instalar voz local";
  compactErrorAction.style.display = "none";
  compactError.appendChild(compactErrorText);
  compactError.appendChild(compactErrorAction);
  compactEl.appendChild(compactError);

  const compactForm = document.createElement("form");
  compactForm.className = "compact-composer-form";
  compactForm.dataset.compactChatForm = "true";
  compactForm.style.display = "flex";
  compactForm.style.alignItems = "flex-end";

  const compactInput = document.createElement("textarea");
  compactInput.className = "compact-composer-textarea";
  compactInput.dataset.compactChatInput = "true";
  compactInput.placeholder = `Escribe a ${activePetName}…`;
  compactInput.rows = 1;
  compactInput.style.display = "block";
  compactInput.style.boxSizing = "border-box";
  compactInput.style.flex = "1 1 auto";
  compactInput.style.minWidth = "0";
  compactInput.style.minHeight = "28px";
  compactInput.style.height = "28px";
  compactInput.style.margin = "0";

  const compactSendBtn = document.createElement("button");
  compactSendBtn.type = "submit";
  compactSendBtn.className = "compact-composer-send-btn";
  compactSendBtn.dataset.compactChatSendBtn = "true";
  compactSendBtn.setAttribute("aria-label", "Enviar mensaje");
  compactSendBtn.setAttribute("title", "Enviar (Enter)");
  compactSendBtn.disabled = true;
  compactSendBtn.style.display = "flex";
  compactSendBtn.style.alignItems = "center";
  compactSendBtn.style.justifyContent = "center";
  compactSendBtn.style.flexShrink = "0";
  compactSendBtn.style.width = "28px";
  compactSendBtn.style.height = "28px";
  compactSendBtn.style.padding = "0";
  compactSendBtn.style.margin = "0";
  compactSendBtn.style.boxSizing = "border-box";
  compactSendBtn.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';

  const compactCancelBtn = document.createElement("button");
  compactCancelBtn.type = "button";
  compactCancelBtn.className = "compact-composer-cancel-btn";
  compactCancelBtn.dataset.compactChatCancelBtn = "true";
  compactCancelBtn.setAttribute("aria-label", "Cancelar");
  compactCancelBtn.setAttribute("title", "Cancelar");
  compactCancelBtn.style.display = "none";
  compactCancelBtn.style.alignItems = "center";
  compactCancelBtn.style.justifyContent = "center";
  compactCancelBtn.style.flexShrink = "0";
  compactCancelBtn.style.width = "28px";
  compactCancelBtn.style.height = "28px";
  compactCancelBtn.style.padding = "0";
  compactCancelBtn.style.margin = "0";
  compactCancelBtn.style.boxSizing = "border-box";
  compactCancelBtn.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>';

  const compactMicBtn = document.createElement("button");
  compactMicBtn.type = "button";
  compactMicBtn.className = "compact-composer-mic-btn";
  compactMicBtn.dataset.compactChatMicBtn = "true";
  compactMicBtn.setAttribute("aria-label", `Hablar con ${activePetName}`);
  compactMicBtn.setAttribute("title", `Hablar con ${activePetName}`);
  compactMicBtn.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';

  compactForm.appendChild(compactInput);
  compactForm.appendChild(compactMicBtn);
  compactForm.appendChild(compactSendBtn);
  compactForm.appendChild(compactCancelBtn);
  compactEl.appendChild(compactForm);
  document.body.appendChild(compactEl);

  return {
    compactLabel,
    compactStatusDot,
    compactOpenChatBtn,
    compactCloseBtn,
    compactError,
    compactErrorText,
    compactErrorAction,
    compactForm,
    compactInput,
    compactMicBtn,
    compactSendBtn,
    compactCancelBtn,
  };
}

export function buildFullChatPanelDom() {
  const activePetName = assistantDisplayName(
    document.documentElement.dataset.petDisplayName,
    document.documentElement.dataset.petAssetName,
  );
  const panelEl = document.createElement("div");
  panelEl.className = "openpets-chat-panel";
  panelEl.setAttribute("role", "region");
  panelEl.setAttribute("aria-label", `Chat con ${activePetName}`);

  const header = document.createElement("div");
  header.className = "chat-header";

  const headerLeft = document.createElement("div");
  headerLeft.className = "chat-header-left";
  const avatar = document.createElement("div");
  avatar.className = "chat-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = "✨";
  const title = document.createElement("div");
  title.className = "chat-title";
  title.textContent = activePetName;
  const statusPill = document.createElement("div");
  statusPill.className = "chat-status-pill";
  statusPill.dataset.statusPill = "true";
  const statusDot = document.createElement("span");
  statusDot.className = "chat-status-dot";
  const statusText = document.createElement("span");
  statusText.dataset.statusText = "true";
  statusText.textContent = "Listo";
  statusPill.appendChild(statusDot);
  statusPill.appendChild(statusText);
  headerLeft.appendChild(avatar);
  headerLeft.appendChild(title);
  headerLeft.appendChild(statusPill);

  const headerRight = document.createElement("div");
  headerRight.className = "chat-header-right";
  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.className = "chat-voice-btn";
  voiceBtn.dataset.chatVoiceBtn = "true";
  voiceBtn.setAttribute("aria-label", "Activar o detener voz");
  voiceBtn.innerHTML =
    '<svg class="chat-mic-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
  const voiceBtnLabel = document.createElement("span");
  voiceBtnLabel.dataset.voiceBtnLabel = "true";
  voiceBtnLabel.textContent = "Hablar";
  voiceBtn.appendChild(voiceBtnLabel);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "chat-close-btn";
  closeBtn.dataset.chatCloseBtn = "true";
  closeBtn.setAttribute("aria-label", "Cerrar chat");
  closeBtn.setAttribute("title", "Cerrar chat (Esc)");
  closeBtn.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
  headerRight.appendChild(voiceBtn);
  headerRight.appendChild(closeBtn);
  header.appendChild(headerLeft);
  header.appendChild(headerRight);
  panelEl.appendChild(header);

  const voiceBanner = document.createElement("div");
  voiceBanner.className = "chat-voice-banner";
  voiceBanner.dataset.voiceBanner = "true";
  voiceBanner.style.display = "none";

  const voiceBannerInfo = document.createElement("div");
  voiceBannerInfo.className = "chat-voice-banner-info";
  const voiceWave = document.createElement("div");
  voiceWave.className = "chat-voice-wave";
  voiceWave.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i += 1) {
    const bar = document.createElement("div");
    bar.className = "chat-voice-bar";
    voiceWave.appendChild(bar);
  }
  const voiceBannerText = document.createElement("span");
  voiceBannerText.dataset.voiceBannerText = "true";
  voiceBannerText.textContent = "Escuchando…";
  voiceBannerInfo.appendChild(voiceWave);
  voiceBannerInfo.appendChild(voiceBannerText);

  const voiceBannerActions = document.createElement("div");
  voiceBannerActions.className = "chat-voice-actions";
  voiceBannerActions.dataset.voiceBannerActions = "true";
  voiceBanner.appendChild(voiceBannerInfo);
  voiceBanner.appendChild(voiceBannerActions);
  panelEl.appendChild(voiceBanner);

  const errorBanner = document.createElement("div");
  errorBanner.className = "chat-error-banner";
  errorBanner.dataset.errorBanner = "true";
  errorBanner.style.display = "none";
  const errorText = document.createElement("span");
  errorText.dataset.errorText = "true";
  const errorAction = document.createElement("button");
  errorAction.type = "button";
  errorAction.className = "chat-error-action-btn";
  errorAction.dataset.panelVoiceSetupBtn = "true";
  errorAction.textContent = "Instalar voz local";
  errorAction.style.display = "none";
  const errorDismiss = document.createElement("button");
  errorDismiss.type = "button";
  errorDismiss.className = "chat-close-btn";
  errorDismiss.dataset.errorDismiss = "true";
  errorDismiss.setAttribute("aria-label", "Cerrar aviso");
  errorDismiss.textContent = "✕";
  errorBanner.appendChild(errorText);
  errorBanner.appendChild(errorAction);
  errorBanner.appendChild(errorDismiss);
  panelEl.appendChild(errorBanner);

  const transcript = document.createElement("div");
  transcript.className = "chat-transcript";
  transcript.dataset.chatTranscript = "true";
  transcript.setAttribute("tabindex", "0");
  transcript.setAttribute("role", "log");
  transcript.setAttribute("aria-live", "polite");
  panelEl.appendChild(transcript);

  const suggestions = document.createElement("div");
  suggestions.className = "chat-suggestions";
  suggestions.dataset.chatSuggestions = "true";
  suggestions.style.display = "none";
  panelEl.appendChild(suggestions);

  const composer = document.createElement("form");
  composer.className = "chat-composer";
  composer.dataset.chatComposer = "true";
  composer.style.display = "flex";
  composer.style.alignItems = "flex-end";

  const inputWrapper = document.createElement("div");
  inputWrapper.className = "chat-input-wrapper";
  inputWrapper.style.display = "flex";
  inputWrapper.style.alignItems = "flex-end";
  inputWrapper.style.flex = "1 1 auto";
  inputWrapper.style.minWidth = "0";
  inputWrapper.style.margin = "0";
  inputWrapper.style.padding = "0";
  inputWrapper.style.lineHeight = "0";

  const input = document.createElement("textarea");
  input.className = "chat-textarea";
  input.dataset.chatInput = "true";
  input.placeholder = `Escribe a ${activePetName}…`;
  input.rows = 1;
  input.style.display = "block";
  input.style.boxSizing = "border-box";
  input.style.width = "100%";
  input.style.minHeight = "36px";
  input.style.height = "36px";
  input.style.margin = "0";
  input.style.lineHeight = "18px";
  inputWrapper.appendChild(input);

  const sendBtn = document.createElement("button");
  sendBtn.type = "submit";
  sendBtn.className = "chat-send-btn";
  sendBtn.dataset.chatSendBtn = "true";
  sendBtn.setAttribute("aria-label", "Enviar mensaje");
  sendBtn.setAttribute("title", "Enviar mensaje (Enter)");
  sendBtn.disabled = true;
  sendBtn.style.display = "flex";
  sendBtn.style.alignItems = "center";
  sendBtn.style.justifyContent = "center";
  sendBtn.style.flexShrink = "0";
  sendBtn.style.width = "36px";
  sendBtn.style.height = "36px";
  sendBtn.style.padding = "0";
  sendBtn.style.margin = "0";
  sendBtn.style.boxSizing = "border-box";
  sendBtn.innerHTML =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';

  const cancelTurnBtn = document.createElement("button");
  cancelTurnBtn.type = "button";
  cancelTurnBtn.className = "chat-cancel-turn-btn";
  cancelTurnBtn.dataset.chatCancelTurnBtn = "true";
  cancelTurnBtn.setAttribute("aria-label", "Cancelar");
  cancelTurnBtn.setAttribute("title", "Cancelar");
  cancelTurnBtn.style.display = "none";
  cancelTurnBtn.style.alignItems = "center";
  cancelTurnBtn.style.justifyContent = "center";
  cancelTurnBtn.style.flexShrink = "0";
  cancelTurnBtn.style.width = "36px";
  cancelTurnBtn.style.height = "36px";
  cancelTurnBtn.style.padding = "0";
  cancelTurnBtn.style.margin = "0";
  cancelTurnBtn.style.boxSizing = "border-box";
  cancelTurnBtn.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>';

  const composerMicBtn = document.createElement("button");
  composerMicBtn.type = "button";
  composerMicBtn.className = "chat-composer-mic-btn";
  composerMicBtn.dataset.chatComposerMicBtn = "true";
  composerMicBtn.setAttribute("aria-label", `Hablar con ${activePetName}`);
  composerMicBtn.setAttribute("title", `Hablar con ${activePetName}`);
  composerMicBtn.innerHTML =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';

  composer.appendChild(inputWrapper);
  composer.appendChild(composerMicBtn);
  composer.appendChild(sendBtn);
  composer.appendChild(cancelTurnBtn);
  panelEl.appendChild(composer);
  document.body.appendChild(panelEl);

  return {
    panelEl,
    statusPill,
    statusText,
    voiceBtn,
    voiceBtnLabel,
    closeBtn,
    voiceBanner,
    voiceBannerText,
    voiceBannerActions,
    errorBanner,
    errorText,
    errorAction,
    errorDismiss,
    transcript,
    suggestions,
    composer,
    input,
    composerMicBtn,
    sendBtn,
    cancelTurnBtn,
  };
}

const { randomInt } = require('node:crypto');

const DEFAULT_API_BASE = 'https://hr.acewebexperts.in';
const MIN_CAPTURE_DELAY_MS = 5 * 60 * 1000;
const MAX_CAPTURE_DELAY_MS = 20 * 60 * 1000;

function parseIntervalMinutes(intervalPreset) {
  const raw = String(intervalPreset || '').trim();
  const match = raw.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!match) {
    return { minMinutes: 5, maxMinutes: 20 };
  }
  const minMinutes = Math.max(1, Math.min(60, Number(match[1])));
  const maxMinutes = Math.max(minMinutes, Math.min(120, Number(match[2])));
  return { minMinutes, maxMinutes };
}

function computeActivityPercent(idleSeconds) {
  const safeIdle = Number(idleSeconds) || 0;
  if (safeIdle <= 60) return 100;
  if (safeIdle <= 300) return 50;
  return 0;
}

function computeCaptureDelayMs(randFn = randomInt, minMinutes = 5, maxMinutes = 10) {
  const safeMin = Math.max(1, Number(minMinutes) || 5);
  const safeMax = Math.max(safeMin, Number(maxMinutes) || 10);
  const minMs = safeMin * 60 * 1000;
  const maxMs = safeMax * 60 * 1000;
  return randFn(minMs, maxMs + 1);
}

function validateApiBase(nextUrl) {
  const parsed = new URL(String(nextUrl || '').trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Use an HTTP or HTTPS server URL.');
  }
  return parsed.origin;
}

function createAgentController(deps) {
  const {
    firebaseApiKey,
    readAuthBytes,
    writeAuthBytes,
    isEncryptionAvailable,
    encryptString,
    decryptString,
    fetchImpl,
    captureScreenshot,
    getActiveWindow,
    getIdleSeconds,
    onStatusUpdate,
    nowMs = () => Date.now(),
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    randIntFn = randomInt,
    agentVersion = '1.0.5',
  } = deps;

  let apiBase = DEFAULT_API_BASE;
  let refreshToken = '';
  let idToken = '';
  let tokenExpiresAt = 0;
  let consentAccepted = false;
  let running = false;
  let stateTimer = null;
  let captureTimer = null;
  let liveViewTimer = null;
  let livePollInFlight = false;
  let lastState = null;

  function publish(message, state = 'ready', detail = '') {
    if (typeof onStatusUpdate === 'function') {
      onStatusUpdate({ message, state, detail, liveViewPolicyRequired: lastState?.liveViewPolicyRequired === true });
    }
  }

  function saveAuth() {
    if (!isEncryptionAvailable()) {
      throw new Error('OS secure storage is unavailable. Agent sign-in cannot be saved safely.');
    }
    const payload = JSON.stringify({ refreshToken, apiBase, consentAccepted });
    writeAuthBytes(encryptString(payload));
  }

  function loadAuth() {
    try {
      const bytes = readAuthBytes();
      if (!bytes) return;
      const payload = isEncryptionAvailable() ? decryptString(bytes) : bytes.toString('utf8');
      const data = JSON.parse(payload);
      refreshToken = data.refreshToken || '';
      apiBase = data.apiBase ? validateApiBase(data.apiBase) : DEFAULT_API_BASE;
      consentAccepted = data.consentAccepted === true;
    } catch {
      // Ignore unreadable or first-run auth file
    }
  }

  function isInvalidAuthSession(error) {
    const code = String(error?.message || error || '').toUpperCase();
    return /USER_NOT_FOUND|INVALID_REFRESH_TOKEN|TOKEN_EXPIRED|INVALID_GRANT|CREDENTIAL_TOO_OLD_LOGIN_AGAIN/.test(code);
  }

  function clearSavedSession() {
    refreshToken = '';
    idToken = '';
    tokenExpiresAt = 0;
    consentAccepted = false;
    lastState = null;
    try { saveAuth(); } catch {}
  }

  async function refreshIdToken(force = false) {
    if (!refreshToken) throw new Error('Sign in to the monitoring agent again.');
    if (!force && idToken && nowMs() < tokenExpiresAt - 120000) return idToken;
    const response = await fetchImpl(`https://securetoken.googleapis.com/v1/token?key=${firebaseApiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    });
    const data = await response.json();
    if (!response.ok) {
      const authError = new Error(data.error?.message || 'Session refresh failed.');
      if (isInvalidAuthSession(authError)) {
        clearSavedSession();
        throw new Error('Your saved sign-in session is no longer valid. Please sign in again with your HRMS email and password.');
      }
      throw authError;
    }
    idToken = data.id_token;
    refreshToken = data.refresh_token || refreshToken;
    tokenExpiresAt = nowMs() + Number(data.expires_in || 3600) * 1000;
    saveAuth();
    return idToken;
  }

  async function api(pathname, options = {}) {
    const token = await refreshIdToken();
    const response = await fetchImpl(`${apiBase.replace(/\/$/, '')}${pathname}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Server request failed (${response.status})`);
    return data;
  }

  async function setApiBase(nextUrl) {
    apiBase = validateApiBase(nextUrl);
    saveAuth();
    return { success: true, apiBase };
  }

  async function login({ email, password }) {
    try {
      const response = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseApiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Sign-in failed.');

      // signInWithPassword does not reliably return emailVerified. Read the
      // authoritative flag from accounts:lookup using the freshly issued ID token.
      const lookupResponse = await fetchImpl(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseApiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: data.idToken }),
        }
      );
      const lookupData = await lookupResponse.json().catch(() => ({}));
      if (!lookupResponse.ok) {
        throw new Error(lookupData.error?.message || 'Could not verify your Firebase account status. Please try again.');
      }
      const account = Array.isArray(lookupData.users) ? lookupData.users[0] : null;
      if (!account) throw new Error('Firebase did not return the signed-in user. Please sign in again.');
      if (account.emailVerified !== true) {
        const verificationResponse = await fetchImpl(
          `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${firebaseApiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken: data.idToken }),
          }
        );
        const verificationData = await verificationResponse.json().catch(() => ({}));
        if (!verificationResponse.ok) {
          throw new Error(verificationData.error?.message || 'Could not send the verification email. Please contact HR.');
        }
        return {
          success: false,
          verificationSent: true,
          error: 'Your work email is not verified. We sent a verification link to your inbox. Check Spam/Junk too, verify it, then sign in again.',
        };
      }
      refreshToken = data.refreshToken;
      idToken = data.idToken;
      tokenExpiresAt = nowMs() + Number(data.expiresIn || 3600) * 1000;
      saveAuth();
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async function acceptConsent(accepted) {
    try {
      if (!accepted) throw new Error('Consent is required before monitoring can start.');
      await api('/api/monitoring/consent', {
        method: 'POST',
        body: JSON.stringify({ accepted: true, policyVersion: '2026-11-30-live-preview', disclosureAccepted: true }),
      });
      consentAccepted = true;
      saveAuth();
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  function resolvePolicyTiming(stateObj) {
    if (Number.isFinite(Number(stateObj?.captureMinMinutes)) && Number.isFinite(Number(stateObj?.captureMaxMinutes))) {
      return {
        minMinutes: Math.max(1, Number(stateObj.captureMinMinutes)),
        maxMinutes: Math.max(Number(stateObj.captureMinMinutes), Number(stateObj.captureMaxMinutes)),
      };
    }
    return parseIntervalMinutes(stateObj?.screenshotIntervalMinutes);
  }

  async function pollLiveView() {
    if (!running || livePollInFlight || !consentAccepted) return;
    livePollInFlight = true;
    try {
      const request = await api('/api/monitoring/live-view/request');
      if (!request.active) return;
      const state = await api('/api/monitoring/state');
      lastState = state;
      if (!state.monitoringAllowed || !state.liveViewAllowed) return;
      const screenshot = await captureScreenshot();
      const screenshotBase64 = Buffer.isBuffer(screenshot) ? screenshot.toString('base64') : String(screenshot);
      await api('/api/monitoring/live-view/frame', {
        method: 'POST',
        body: JSON.stringify({ screenshotBase64 }),
      });
      publish('Authorized live preview is active.', 'live_view', 'Your screen is currently being previewed by an authorized HRMS administrator.');
    } catch (error) {
      publish(error.message || 'Live preview connection failed.', 'warning');
    } finally {
      livePollInFlight = false;
    }
  }

  async function captureAndUpload() {
    if (!running || !consentAccepted) return { captured: false, reason: 'stopped' };
    const state = await api('/api/monitoring/state');
    lastState = state;
    if (!state.monitoringAllowed) {
      publish(state.message || 'Monitoring paused.', state.state || 'paused', state.detail || '');
      return { captured: false, reason: state.state || 'paused' };
    }

    const mode = state.monitoringMode === 'basic' ? 'basic' : 'full';
    let activeWindow = null;
    try {
      activeWindow = await getActiveWindow();
    } catch {
      activeWindow = null;
    }
    const idleSeconds = Number(getIdleSeconds()) || 0;
    const activityPercent = computeActivityPercent(idleSeconds);
    let screenshotBase64 = '';
    if (mode === 'full') {
      const screenshot = await captureScreenshot();
      screenshotBase64 = Buffer.isBuffer(screenshot) ? screenshot.toString('base64') : String(screenshot);
    }

    const snapshotBody = {
      mode,
      ...(screenshotBase64 ? { screenshotBase64, screenshotMimeType: 'image/jpeg' } : {}),
      activeApp: activeWindow?.owner?.name || 'Unknown',
      windowTitle: activeWindow?.title || '',
      idleSeconds,
      activityPercent,
      capturedAt: new Date(nowMs()).toISOString(),
    };
    const res = await api('/api/monitoring/snapshot', {
      method: 'POST',
      body: JSON.stringify(snapshotBody),
    });
    const { minMinutes, maxMinutes } = resolvePolicyTiming(state);
    publish(
      mode === 'basic' ? 'Monitoring ON · activity sampled (basic mode).' : 'Monitoring ON · screenshot captured.',
      'monitoring',
      `${state.meeting ? 'Meeting in progress · ' : ''}Next sample in ${minMinutes}–${maxMinutes} minutes. Idle: ${idleSeconds}s.`
    );
    return { captured: true, mode, snapshotBody, response: res };
  }

  function scheduleCapture() {
    clearTimeoutFn(captureTimer);
    captureTimer = null;
    if (!running) return null;
    const { minMinutes, maxMinutes } = resolvePolicyTiming(lastState);
    const delayMs = computeCaptureDelayMs(randIntFn, minMinutes, maxMinutes);
    captureTimer = setTimeoutFn(async () => {
      try {
        await captureAndUpload();
      } catch (error) {
        publish(error.message || 'Monitoring capture failed.', 'warning');
      }
      scheduleCapture();
    }, delayMs);
    return delayMs;
  }

  async function checkStateAndHeartbeat() {
    if (!running) return null;
    try {
      const state = await api('/api/monitoring/state');
      lastState = state;
      await api('/api/monitoring/heartbeat', {
        method: 'POST',
        body: JSON.stringify({
          agentVersion,
          state: state.state,
          mode: state.monitoringMode || 'full',
        }),
      });
      if (state.monitoringAllowed) {
        publish('Monitoring ON', 'monitoring');
        if (!captureTimer) {
          // Take the first permitted screenshot immediately after check-in/agent start.
          // Subsequent captures use a fresh random 5–20 minute delay.
          scheduleCapture();
          try {
            await captureAndUpload();
          } catch (captureError) {
            publish(captureError.message || 'Initial screenshot upload failed.', 'warning');
          }
        }
      } else {
        clearTimeoutFn(captureTimer);
        captureTimer = null;
        publish(state.message || 'Monitoring paused.', state.state || 'paused', state.detail || '');
      }
      return { ok: true, state };
    } catch (error) {
      if (isInvalidAuthSession(error) || /saved sign-in session is no longer valid/i.test(String(error?.message || ''))) {
        clearSavedSession();
        publish('Your saved sign-in session expired. Sign in again with your HRMS email and password.', 'auth_required');
      } else {
        publish(error.message || 'Agent is offline.', 'warning');
      }
      return { ok: false, error: error.message };
    }
  }

  function start({ skipImmediatePoll = false } = {}) {
    if (!refreshToken || !consentAccepted) {
      throw new Error('Sign in and accept the monitoring policy first.');
    }
    if (running) return;
    running = true;
    if (!skipImmediatePoll) {
      void checkStateAndHeartbeat();
    }
    stateTimer = setIntervalFn(() => {
      void checkStateAndHeartbeat();
    }, 30000);
    liveViewTimer = setIntervalFn(() => {
      void pollLiveView();
    }, 2500);
  }

  function stop() {
    running = false;
    clearIntervalFn(stateTimer);
    clearTimeoutFn(captureTimer);
    clearIntervalFn(liveViewTimer);
    stateTimer = null;
    captureTimer = null;
    liveViewTimer = null;
    publish('Monitoring OFF. Agent is stopped.', 'paused');
  }

  async function withdraw() {
    try {
      stop();
      if (refreshToken) {
        await api('/api/monitoring/consent/revoke', { method: 'POST', body: JSON.stringify({}) });
      }
      consentAccepted = false;
      refreshToken = '';
      idToken = '';
      tokenExpiresAt = 0;
      lastState = null;
      saveAuth();
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  function getStatus() {
    const { minMinutes, maxMinutes } = resolvePolicyTiming(lastState);
    return {
      running,
      state: running ? (lastState?.state || 'starting') : 'paused',
      message: running ? 'Agent is running.' : 'Agent is stopped.',
      detail: lastState?.detail || '',
      monitoringMode: lastState?.monitoringMode || 'full',
      captureIntervalMinutes: `${minMinutes}-${maxMinutes}`,
      authenticated: Boolean(refreshToken),
      consentAccepted,
      liveViewPolicyRequired: lastState?.liveViewPolicyRequired === true,
      captureScheduled: Boolean(captureTimer),
      apiBase,
    };
  }

  return {
    loadAuth,
    saveAuth,
    setApiBase,
    login,
    acceptConsent,
    start,
    stop,
    withdraw,
    captureAndUpload,
    pollLiveView,
    checkStateAndHeartbeat,
    scheduleCapture,
    getStatus,
  };
}

module.exports = {
  DEFAULT_API_BASE,
  MIN_CAPTURE_DELAY_MS,
  MAX_CAPTURE_DELAY_MS,
  parseIntervalMinutes,
  computeActivityPercent,
  computeCaptureDelayMs,
  validateApiBase,
  createAgentController,
};

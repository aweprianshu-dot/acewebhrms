import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  MIN_CAPTURE_DELAY_MS,
  MAX_CAPTURE_DELAY_MS,
  computeActivityPercent,
  computeCaptureDelayMs,
  validateApiBase,
  DEFAULT_API_BASE,
  createAgentController,
} = require('../desktop-agent/agent-core.cjs');

test('desktop agent validates server URLs, capture random intervals, and idle activity scoring', () => {
  assert.equal(DEFAULT_API_BASE, 'https://hr.acewebexperts.in');
  assert.equal(validateApiBase('https://hrms.acewebexperts.com/dashboard'), 'https://hrms.acewebexperts.com');
  assert.throws(() => validateApiBase('ftp://invalid.local'), /HTTP or HTTPS/);

  assert.equal(computeActivityPercent(0), 100);
  assert.equal(computeActivityPercent(60), 100);
  assert.equal(computeActivityPercent(180), 50);
  assert.equal(computeActivityPercent(301), 0);

  for (let i = 0; i < 25; i += 1) {
    const ms = computeCaptureDelayMs();
    assert.ok(ms >= MIN_CAPTURE_DELAY_MS && ms <= MAX_CAPTURE_DELAY_MS);
  }
});

test('desktop agent rejects unverified emails and unavailable OS secureStorage', async () => {
  const unverifiedCtrl = createAgentController({
    firebaseApiKey: 'test-key',
    readAuthBytes: () => null,
    writeAuthBytes: () => {},
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    fetchImpl: async (url: string) => url.includes('signInWithPassword')
      ? new Response(JSON.stringify({ refreshToken: 'rt', idToken: 'it', expiresIn: '3600' }), { status: 200 })
      : new Response(JSON.stringify({ users: [{ emailVerified: false }] }), { status: 200 }),
    captureScreenshot: async () => Buffer.from('png'),
    getActiveWindow: async () => ({ owner: { name: 'Code' }, title: 'main.cjs' }),
    getIdleSeconds: () => 5,
  });

  const res = await unverifiedCtrl.login({ email: 'dev@acewebexperts.com', password: 'secret' });
  assert.equal(res.success, false);
  assert.match(String(res.error), /Verify your work email/);

  const noSafeStorageCtrl = createAgentController({
    firebaseApiKey: 'test-key',
    readAuthBytes: () => null,
    writeAuthBytes: () => {},
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    fetchImpl: async (url: string) => url.includes('signInWithPassword')
      ? new Response(JSON.stringify({ refreshToken: 'rt', idToken: 'it', expiresIn: '3600' }), { status: 200 })
      : new Response(JSON.stringify({ users: [{ emailVerified: true }] }), { status: 200 }),
    captureScreenshot: async () => Buffer.from('png'),
    getActiveWindow: async () => null,
    getIdleSeconds: () => 0,
  });

  const storageRes = await noSafeStorageCtrl.login({ email: 'dev@acewebexperts.com', password: 'secret' });
  assert.equal(storageRes.success, false);
  assert.match(String(storageRes.error), /OS secure storage is unavailable/);
});

test('desktop agent runs complete consent -> check-in wait -> active capture -> break pause -> offline -> withdraw lifecycle', async () => {
  let savedBuf: Buffer | null = null;
  const statuses: Array<{ message: string; state: string; detail: string }> = [];
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];

  let currentServerState: Record<string, unknown> = {
    monitoringAllowed: false,
    state: 'waiting',
    message: 'Waiting for attendance check-in.',
    detail: 'Not checked in yet.',
  };
  let failNetwork = false;

  const ctrl = createAgentController({
    firebaseApiKey: 'test-key',
    readAuthBytes: () => savedBuf,
    writeAuthBytes: (buf: Buffer) => {
      savedBuf = buf;
    },
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    fetchImpl: async (url: string, opts?: RequestInit) => {
      const parsedBody = opts?.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
      calls.push({ url, body: parsedBody });

      if (failNetwork) {
        throw new Error('ECONNREFUSED');
      }
      if (url.includes('signInWithPassword')) {
        return new Response(JSON.stringify({ refreshToken: 'rt_1', idToken: 'id_1', expiresIn: '3600' }), { status: 200 });
      }
      if (url.includes('accounts:lookup')) {
        return new Response(JSON.stringify({ users: [{ emailVerified: true }] }), { status: 200 });
      }
      if (url.endsWith('/api/monitoring/consent')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.endsWith('/api/monitoring/consent/revoke')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.endsWith('/api/monitoring/state')) {
        return new Response(JSON.stringify(currentServerState), { status: 200 });
      }
      if (url.endsWith('/api/monitoring/heartbeat')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/api/monitoring/snapshot')) {
        return new Response(JSON.stringify({ id: 'snap_123' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    },
    captureScreenshot: async () => Buffer.from('fake-png-bytes'),
    getActiveWindow: async () => ({ owner: { name: 'VS Code' }, title: 'server.ts - ACE HRMS' }),
    getIdleSeconds: () => 25,
    onStatusUpdate: (s: { message: string; state: string; detail: string }) => statuses.push(s),
    setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
    clearIntervalFn: () => {},
    setTimeoutFn: () => 2 as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: () => {},
  });

  await ctrl.setApiBase('https://hrms.acewebexperts.com');
  const loginRes = await ctrl.login({ email: 'alice@acewebexperts.com', password: 'Password@123' });
  assert.equal(loginRes.success, true);

  assert.equal(ctrl.getStatus().apiBase, DEFAULT_API_BASE);
  const deniedConsent = await ctrl.acceptConsent(false);
  assert.equal(deniedConsent.success, false);

  const consentRes = await ctrl.acceptConsent(true);
  assert.equal(consentRes.success, true);
  assert.ok(savedBuf !== null);

  // 1. Before check-in: waiting state, capture NOT scheduled
  ctrl.start({ skipImmediatePoll: true });
  await ctrl.checkStateAndHeartbeat();
  assert.equal(ctrl.getStatus().captureScheduled, false);
  assert.equal(ctrl.getStatus().state, 'waiting');

  // 2. Checked in (active working hours): schedules capture + uploads screenshot metadata
  currentServerState = {
    monitoringAllowed: true,
    state: 'monitoring',
    meeting: false,
    message: 'Monitoring ON',
  };
  await ctrl.checkStateAndHeartbeat();
  assert.equal(ctrl.getStatus().captureScheduled, true);

  const snapResult = await ctrl.captureAndUpload();
  assert.equal(snapResult.captured, true);
  assert.equal(snapResult.snapshotBody.activeApp, 'VS Code');
  assert.equal(snapResult.snapshotBody.windowTitle, 'server.ts - ACE HRMS');
  assert.equal(snapResult.snapshotBody.idleSeconds, 25);
  assert.equal(snapResult.snapshotBody.activityPercent, 100);
  assert.equal(snapResult.snapshotBody.screenshotBase64, Buffer.from('fake-png-bytes').toString('base64'));

  // 3. Employee starts Lunch break -> server returns monitoringAllowed: false, paused
  currentServerState = {
    monitoringAllowed: false,
    state: 'paused',
    message: 'Break in progress — monitoring paused.',
  };
  await ctrl.checkStateAndHeartbeat();
  assert.equal(ctrl.getStatus().captureScheduled, false);
  assert.equal(ctrl.getStatus().state, 'paused');

  // 4. Network drops -> agent surfaces warning status cleanly without throwing
  failNetwork = true;
  const offlineRes = await ctrl.checkStateAndHeartbeat();
  assert.equal(offlineRes.ok, false);
  assert.equal(statuses.at(-1)?.state, 'warning');
  failNetwork = false;

  // 5. Withdraw consent & sign out
  const withdrawRes = await ctrl.withdraw();
  assert.equal(withdrawRes.success, true);
  assert.equal(ctrl.getStatus().authenticated, false);
  assert.equal(ctrl.getStatus().consentAccepted, false);
  assert.ok(calls.some((c) => c.url.endsWith('/api/monitoring/consent/revoke')));
});


test('desktop agent clears an invalid saved Firebase refresh token and requests email/password sign-in', async () => {
  let savedBuf: Buffer | null = Buffer.from(JSON.stringify({
    refreshToken: 'stale-refresh-token',
    apiBase: 'https://hr.acewebexperts.in',
    consentAccepted: true,
  }), 'utf8');
  const statuses: Array<{ message: string; state: string }> = [];
  const ctrl = createAgentController({
    firebaseApiKey: 'test-key',
    readAuthBytes: () => savedBuf,
    writeAuthBytes: (buf: Buffer) => { savedBuf = buf; },
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    fetchImpl: async () => new Response(
      JSON.stringify({ error: { message: 'USER_NOT_FOUND' } }),
      { status: 400 }
    ),
    captureScreenshot: async () => Buffer.from('png'),
    getActiveWindow: async () => null,
    getIdleSeconds: () => 0,
    onStatusUpdate: (s: { message: string; state: string }) => statuses.push(s),
  });
  ctrl.loadAuth();
  assert.equal(ctrl.getStatus().authenticated, true);
  assert.equal(ctrl.getStatus().consentAccepted, true);
  ctrl.start({ skipImmediatePoll: true });
  const result = await ctrl.checkStateAndHeartbeat();
  assert.equal(result?.ok, false);
  assert.equal(ctrl.getStatus().authenticated, false);
  assert.equal(ctrl.getStatus().consentAccepted, false);
  assert.equal(statuses.at(-1)?.state, 'auth_required');
  assert.match(statuses.at(-1)?.message || '', /sign in again/i);
});


test('desktop agent sends Firebase verification email when password login succeeds but email is unverified', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const ctrl = createAgentController({
    firebaseApiKey: 'test-key',
    readAuthBytes: () => null,
    writeAuthBytes: () => {},
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    fetchImpl: async (url: string, opts?: RequestInit) => {
      const body = opts?.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : {};
      calls.push({ url, body });
      if (url.includes('signInWithPassword')) {
        return new Response(JSON.stringify({
          idToken: 'unverified-id-token', refreshToken: 'refresh-token', expiresIn: '3600',
        }), { status: 200 });
      }
      if (url.includes('accounts:lookup')) {
        return new Response(JSON.stringify({ users: [{ emailVerified: false }] }), { status: 200 });
      }
      if (url.includes('sendOobCode')) {
        return new Response(JSON.stringify({ email: 'employee@example.com' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    captureScreenshot: async () => Buffer.from('png'),
    getActiveWindow: async () => null,
    getIdleSeconds: () => 0,
  });
  const result = await ctrl.login({ email: 'employee@example.com', password: 'Password123!' });
  assert.equal(result.success, false);
  assert.equal(result.verificationSent, true);
  assert.match(result.error || '', /sent a verification link/i);
  assert.ok(calls.some((call) => call.url.includes('sendOobCode')
    && call.body.requestType === 'VERIFY_EMAIL'
    && call.body.idToken === 'unverified-id-token'));
  assert.equal(ctrl.getStatus().authenticated, false);
});


test('desktop agent trusts accounts:lookup emailVerified flag and does not resend verification for a verified account', async () => {
  const calls: string[] = [];
  const ctrl = createAgentController({
    firebaseApiKey: 'test-key',
    readAuthBytes: () => null,
    writeAuthBytes: () => {},
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    fetchImpl: async (url: string) => {
      calls.push(url);
      if (url.includes('signInWithPassword')) {
        return new Response(JSON.stringify({ idToken: 'verified-id-token', refreshToken: 'verified-refresh', expiresIn: '3600' }), { status: 200 });
      }
      if (url.includes('accounts:lookup')) {
        return new Response(JSON.stringify({ users: [{ email: 'awe.prianshu@gmail.com', emailVerified: true }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    captureScreenshot: async () => Buffer.from('png'),
    getActiveWindow: async () => null,
    getIdleSeconds: () => 0,
  });
  const result = await ctrl.login({ email: 'awe.prianshu@gmail.com', password: 'Password123!' });
  assert.equal(result.success, true);
  assert.ok(calls.some((url) => url.includes('accounts:lookup')));
  assert.ok(!calls.some((url) => url.includes('sendOobCode')));
  assert.equal(ctrl.getStatus().authenticated, true);
});

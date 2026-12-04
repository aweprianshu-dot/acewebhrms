import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { parseServiceAccountFromEnv } from '../src/server/firebaseAdminConfig.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase-applet-config.json'), 'utf8')) as {
  projectId: string;
};
const expectedProjectId = 'gen-lang-client-0209720424';

if (config.projectId !== expectedProjectId) {
  throw new Error(`Refusing to configure MFA for unexpected Firebase project: ${config.projectId}`);
}
if (process.env.ENABLE_TOTP_MFA_CONFIRM !== 'ENABLE_TOTP_MFA') {
  throw new Error('Set ENABLE_TOTP_MFA_CONFIRM=ENABLE_TOTP_MFA to confirm this project-wide Identity Platform change.');
}

const parsed = parseServiceAccountFromEnv(expectedProjectId);
if (parsed.configured && (parsed.parseStatus !== 'valid' || parsed.projectIdConsistent !== true)) {
  throw new Error(parsed.errorMessage || 'Firebase service account configuration is invalid.');
}
const app = getApps()[0] || initializeApp({
  projectId: expectedProjectId,
  ...(parsed.serviceAccount ? { credential: cert(parsed.serviceAccount) } : {}),
});

await getAuth(app).projectConfigManager().updateProjectConfig({
  multiFactorConfig: {
    state: 'ENABLED',
    providerConfigs: [{
      state: 'ENABLED',
      totpProviderConfig: { adjacentIntervals: 5 },
    }],
  },
});

console.log(`TOTP MFA project configuration update submitted for ${expectedProjectId}. Verify the setting in Identity Platform and complete a real test-account enrollment/sign-in challenge before marking MFA ready.`);

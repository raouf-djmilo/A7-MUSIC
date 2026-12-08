#!/usr/bin/env node
import fs from 'node:fs';
import admin from 'firebase-admin';

const rawSecret = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
if (!rawSecret) {
  console.log('⚠️ FIREBASE_SERVICE_ACCOUNT not set; skipping OTA push notifications.');
  process.exit(0);
}

let serviceAccount;
try {
  const decoded = rawSecret.startsWith('{')
    ? rawSecret
    : Buffer.from(rawSecret, 'base64').toString('utf8');
  serviceAccount = JSON.parse(decoded);
} catch (err) {
  console.error('❌ Invalid FIREBASE_SERVICE_ACCOUNT JSON:', err?.message || err);
  process.exit(1);
}

const appJson = JSON.parse(fs.readFileSync('app.json', 'utf8'));
const expoConfig = appJson?.expo || {};
const runtimeVersion = String(expoConfig.runtimeVersion || expoConfig.version || '1.6.5');

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const db = admin.firestore();
const snapshot = await db
  .collection('device_tokens')
  .where('runtimeVersion', '==', runtimeVersion)
  .get();

const tokens = Array.from(
  new Set(
    snapshot.docs
      .map((doc) => doc.data()?.token)
      .filter((t) => typeof t === 'string' && t.startsWith('ExponentPushToken['))
  )
);

if (tokens.length === 0) {
  console.log(`ℹ️ No registered tokens found for runtimeVersion ${runtimeVersion}.`);
  process.exit(0);
}

const title = (process.env.OTA_TITLE || '').trim() || 'A7 MUSIC Update Available';
const body = 'Tap to install the latest improvements and updates.';

for (let i = 0; i < tokens.length; i += 100) {
  const chunk = tokens.slice(i, i + 100);
  const messages = chunk.map((to) => ({
    to,
    sound: 'default',
    priority: 'high',
    title,
    body,
    data: { type: 'ota_update', runtimeVersion },
  }));

  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(messages),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`❌ Expo Push API error (${res.status}):`, errText);
    process.exit(1);
  }

  const payload = await res.json();
  console.log(`✅ Sent OTA push batch (${chunk.length} devices):`, JSON.stringify(payload?.data?.length || 0));
}

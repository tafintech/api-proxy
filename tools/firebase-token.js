#!/usr/bin/env node

/**
 * Get Firebase bearer token for any user by email.
 * Uses only the service account JSON — no password, no API key.
 *
 * Usage:
 *   node tools/firebase-token.js                # tokens for FIREBASE_EMAIL
 *   node tools/firebase-token.js user@test.com  # tokens for specific email
 *
 * Required .env vars:
 *   FIREBASE_EMAIL    - default user email (overridden by CLI arg)
 *   FIREBASE_SA_JSON  - service account JSON as base64-encoded string
 */

const axios = require('axios');
const admin = require('firebase-admin');
const { GoogleAuth } = require('google-auth-library');

require('dotenv').config();

// ── Validate ─────────────────────────────────────────────────
function validateEnv() {
  if (!process.env.FIREBASE_SA_JSON) { console.error('Missing FIREBASE_SA_JSON in .env'); process.exit(1); }
}

function getSA() {
  const raw = process.env.FIREBASE_SA_JSON;
  const json = Buffer.from(raw, 'base64').toString('utf8');
  return JSON.parse(json);
}

// ── Init Admin SDK ───────────────────────────────────────────
let app;
function initAdmin() {
  if (app) return;
  app = admin.initializeApp({ credential: admin.credential.cert(getSA()) });
}

// ── Exchange custom token → idToken using service account OAuth2 ─
async function exchangeCustomToken(customToken) {
  const auth = new GoogleAuth({
    credentials: getSA(),
    scopes: ['https://www.googleapis.com/auth/identitytoolkit', 'https://www.googleapis.com/auth/cloud-platform'],
  });
  const client = await auth.getClient();
  const { token } = await client.getAccessToken();

  const { data } = await axios.post(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken',
    { token: customToken, returnSecureToken: true },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return { idToken: data.idToken, refreshToken: data.refreshToken };
}

// ── Create 14-day session cookie ─────────────────────────────
async function createSessionCookie(idToken) {
  const expiresIn = 60 * 60 * 24 * 14 * 1000;
  return admin.auth().createSessionCookie(idToken, { expiresIn });
}

// ── Print ────────────────────────────────────────────────────
function printToken({ sessionCookie }) {
  console.log(`\naccessToken=Bearer ${sessionCookie}\n`);
}

// ── Main ─────────────────────────────────────────────────────
async function main() {
  const email = process.argv[2] || process.env.FIREBASE_EMAIL;

  validateEnv();
  initAdmin();

  if (!email) {
    console.error('Provide email as argument or set FIREBASE_EMAIL in .env');
    process.exit(1);
  }

  console.log(`Looking up ${email}...`);
  const user = await admin.auth().getUserByEmail(email);
  console.log(`Found UID: ${user.uid}`);

  console.log('Minting custom token...');
  const customToken = await admin.auth().createCustomToken(user.uid);

  console.log('Exchanging for ID token...');
  const { idToken } = await exchangeCustomToken(customToken);

  console.log('Creating session cookie (14 days)...');
  const sessionCookie = await createSessionCookie(idToken);

  printToken({ sessionCookie });
  process.exit(0);
}

main().catch(err => {
  console.error('Error:', err.response?.data || err.message);
  process.exit(1);
});

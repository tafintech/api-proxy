#!/usr/bin/env node

/**
 * Get PilotAI XSRF token by logging in with email/password.
 *
 * Usage:
 *   node tools/pilotai-token.js
 *
 * Required .env vars:
 *   PILOTAI_EMAIL         - login email
 *   PILOTAI_PASSWORD      - login password
 *   PILOTAI_AUTH_URL      - auth base URL (e.g. https://auth.pilotai.com)
 *   PILOTAI_DASHBOARD_URL - dashboard URL (e.g. https://dashboard.pilotai.com)
 */

const axios = require('axios');
require('dotenv').config();

const EMAIL = process.env.PILOTAI_EMAIL;
const PASSWORD = process.env.PILOTAI_PASSWORD;
const AUTH_URL = process.env.PILOTAI_AUTH_URL;
const DASHBOARD_URL = process.env.PILOTAI_DASHBOARD_URL;

const BASE_HEADERS = {
  'accept': 'application/json',
  'origin': DASHBOARD_URL,
  'referer': `${DASHBOARD_URL}/`,
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
};

function validateEnv() {
  if (!EMAIL) { console.error('Missing PILOTAI_EMAIL in .env'); process.exit(1); }
  if (!PASSWORD) { console.error('Missing PILOTAI_PASSWORD in .env'); process.exit(1); }
  if (!AUTH_URL) { console.error('Missing PILOTAI_AUTH_URL in .env'); process.exit(1); }
  if (!DASHBOARD_URL) { console.error('Missing PILOTAI_DASHBOARD_URL in .env'); process.exit(1); }
}

/** Parse set-cookie headers into a { name: value } map */
function parseCookies(setCookieHeaders) {
  const jar = {};
  for (const h of setCookieHeaders) {
    const pair = h.split(';')[0];
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx)] = pair.slice(idx + 1);
  }
  return jar;
}

/** Build a Cookie header string from a jar object */
function cookieString(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

async function fetchCsrf() {
  console.log('Fetching CSRF token...');
  const { headers } = await axios.get(`${AUTH_URL}/sanctum/csrf-cookie`, {
    headers: BASE_HEADERS,
    validateStatus: (s) => s < 400,
  });
  const jar = parseCookies(headers['set-cookie'] || []);
  const xsrf = jar['XSRF-TOKEN'];
  if (!xsrf) throw new Error('No XSRF-TOKEN cookie received from csrf-cookie endpoint');
  return { jar, xsrf: decodeURIComponent(xsrf) };
}

async function login() {
  const { jar, xsrf } = await fetchCsrf();

  console.log('Logging in...');
  const { headers } = await axios.post(
    `${AUTH_URL}/login`,
    { email: EMAIL, password: PASSWORD, with_product: 'pilot-ai_free' },
    {
      headers: {
        ...BASE_HEADERS,
        'content-type': 'application/json',
        'cookie': cookieString(jar),
        'x-xsrf-token': xsrf,
      },
      maxRedirects: 0,
      validateStatus: (s) => s < 400,
    },
  );

  const loginJar = parseCookies(headers['set-cookie'] || []);
  const allJar = { ...jar, ...loginJar };
  const token = allJar['XSRF-TOKEN'];
  if (!token) throw new Error('No XSRF-TOKEN in login response');
  return { xsrf: decodeURIComponent(token), cookies: cookieString(allJar) };
}

async function main() {
  validateEnv();
  console.log(`Logging in as ${EMAIL}...`);
  const { xsrf, cookies } = await login();
  console.log(`\naccessToken=${xsrf}`);
  console.log(`allCookies=${cookies}\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Error:', err.response?.data || err.message);
  process.exit(1);
});

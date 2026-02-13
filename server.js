#!/usr/bin/env node

const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
require('dotenv').config();

const exec = promisify(execFile);
const PORT = process.env.PORT || 4040;
const ACCESS_TOKEN = process.env.ACCESS_TOKEN;
const TRADEALGO_API = process.env.TRADEALGO_API_URL;
const PILOTAI_API = process.env.PILOTAI_API_URL;
const PILOTAI_DASHBOARD = process.env.PILOTAI_DASHBOARD_URL;

if (!ACCESS_TOKEN) { console.error('Missing ACCESS_TOKEN in .env'); process.exit(1); }
if (!TRADEALGO_API) { console.error('Missing TRADEALGO_API_URL in .env'); process.exit(1); }
if (!PILOTAI_API) { console.error('Missing PILOTAI_API_URL in .env'); process.exit(1); }
if (!PILOTAI_DASHBOARD) { console.error('Missing PILOTAI_DASHBOARD_URL in .env'); process.exit(1); }

const TTL = 5 * 60 * 1000; // 5 minutes
let tradealgoToken = null;
let tradealgoExp = 0;
let pilotaiXsrf = null;
let pilotaiCookies = null;
let pilotaiExp = 0;

// ── Run a tool script and parse accessToken= from stdout ─────
async function runTool(script) {
  const { stdout } = await exec('node', [path.join(__dirname, 'tools', script)]);
  const m = stdout.match(/accessToken=(.+)/);
  if (!m) throw new Error(`No accessToken in output of ${script}`);
  return m[1].trim();
}

async function refreshTradeAlgo() {
  console.log('[tradealgo] fetching token…');
  const raw = await runTool('firebase-token.js');
  tradealgoToken = raw.replace(/^Bearer\s+/, '');
  tradealgoExp = Date.now() + TTL;
  console.log('[tradealgo] ready (cached 5m)');
}

async function refreshPilotAI() {
  console.log('[pilotai] fetching token…');
  const { stdout } = await exec('node', [path.join(__dirname, 'tools', 'pilotai-token.js')]);
  const xm = stdout.match(/accessToken=(.+)/);
  const cm = stdout.match(/allCookies=(.+)/);
  if (!xm || !cm) throw new Error('No accessToken/allCookies in pilotai-token output');
  pilotaiXsrf = xm[1].trim();
  pilotaiCookies = cm[1].trim();
  pilotaiExp = Date.now() + TTL;
  console.log('[pilotai] ready (cached 5m)');
}

// ── Express ──────────────────────────────────────────────────
const app = express();

// health check for Elastic Beanstalk (before auth middleware)
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// static access token guard – every request must include it
app.use((req, res, next) => {
  const token = req.headers['x-access-token']
    || (req.headers.authorization && req.headers.authorization.replace(/^Bearer\s+/i, ''))
    || req.query.access_token;
  if (token !== ACCESS_TOKEN) {
    return res.status(401).json({ error: 'Invalid or missing access token' });
  }
  next();
});

// ensure token before proxy
app.use('/tradealgo', async (_req, res, next) => {
  try { if (!tradealgoToken || Date.now() > tradealgoExp) await refreshTradeAlgo(); next(); }
  catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

app.use('/pilotai', async (_req, res, next) => {
  try { if (!pilotaiCookies || Date.now() > pilotaiExp) await refreshPilotAI(); next(); }
  catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// proxy /tradealgo/* → TRADEALGO_API/*  (cookie: access_token)
app.use('/tradealgo', createProxyMiddleware({
  target: TRADEALGO_API,
  changeOrigin: true,
  pathRewrite: { '^/tradealgo': '' },
  on: {
    proxyReq: (p) => {
      p.setHeader('authorization', `Bearer ${tradealgoToken}`);
      const target = `${p.protocol}//${p.host}${p.path}`;
      console.log(`[tradealgo] → ${p.method} ${target}`);
      console.log(`[tradealgo]   headers: ${JSON.stringify(Object.fromEntries(Object.entries(p.getHeaders())))}`);
    },
    proxyRes: (p, req) => {
      const target = `${TRADEALGO_API}${req.url}`;
      console.log(`[tradealgo] ← ${p.statusCode} ${target}`);
      if (p.statusCode === 401) { tradealgoToken = null; tradealgoExp = 0; }
    },
    error: (err, req, res) => {
      console.error(`[tradealgo] ERROR ${req.url}:`, err.message);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    },
  },
}));

// proxy /pilotai/* → PILOTAI_API/*  (cookie: XSRF-TOKEN)
app.use('/pilotai', createProxyMiddleware({
  target: PILOTAI_API,
  changeOrigin: true,
  pathRewrite: { '^/pilotai': '' },
  on: {
    proxyReq: (p) => {
      p.setHeader('cookie', pilotaiCookies);
      p.setHeader('x-xsrf-token', pilotaiXsrf);
      p.setHeader('origin', PILOTAI_DASHBOARD);
      p.setHeader('referer', `${PILOTAI_DASHBOARD}/`);
      const target = `${p.protocol}//${p.host}${p.path}`;
      console.log(`[pilotai] → ${p.method} ${target}`);
      console.log(`[pilotai]   headers: ${JSON.stringify(Object.fromEntries(Object.entries(p.getHeaders())))}`);
    },
    proxyRes: (p, req) => {
      const target = `${PILOTAI_API}${req.url}`;
      console.log(`[pilotai] ← ${p.statusCode} ${target}`);
      if (p.statusCode === 401 || p.statusCode === 419) { pilotaiCookies = null; pilotaiXsrf = null; pilotaiExp = 0; }
    },
    error: (err, req, res) => {
      console.error(`[pilotai] ERROR ${req.url}:`, err.message);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    },
  },
}));

const http = require('http');
const server = http.createServer(app);
server.listen(PORT, () => {
  console.log(`Proxy → http://localhost:${PORT}`);
  console.log(`  /tradealgo/* → ${TRADEALGO_API}`);
  console.log(`  /pilotai/*   → ${PILOTAI_API}`);
});

// graceful shutdown for Elastic Beanstalk deploys
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down…');
  server.close(() => process.exit(0));
});

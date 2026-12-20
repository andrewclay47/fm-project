'use strict';
// /hub routes: the save hub, rendered from the data folder on each request (it's quick: one
// snapshot plus history), with its CSS/JS and the bundled font. Read-only: no API, no config.

const path = require('path');
const express = require('express');
const { loadModel } = require('./model');
const { renderPath } = require('./render');

const ROOT = path.join(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'public', 'hub');
const FONTS = path.join(ROOT, 'node_modules', '@fontsource', 'oswald', 'files');
const FONT_FILES = ['latin-400', 'latin-600', 'latin-700', 'latin-ext-400', 'latin-ext-600'].map((f) => `oswald-${f}-normal.woff2`);

function hubRouter({ store, log = () => {} }) {
  const router = express.Router({ strict: true });
  router.use('/assets/fonts', express.static(FONTS, { maxAge: '7d', index: false }));
  router.use('/assets', express.static(ASSETS, { maxAge: 0, index: false }));
  router.get(/.*/, (req, res, next) => {
    const p = decodeURIComponent(req.path).replace(/^\/+/, '');
    if (p.includes('..')) return next();
    let html;
    try {
      html = renderPath(loadModel(store), p, { zones: store.config?.league?.zones });
    } catch (err) {
      log(`hub: ${p}: ${err.stack || err.message}`);
      return res.status(500).type('text').send(`The hub couldn't build this page: ${err.message}`);
    }
    if (html == null) return next();
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  });
  return router;
}

/** Mount on an app: /hub → /hub/ so relative links resolve. */
function mountHub(app, opts) {
  // Express treats /hub and /hub/ alike, so look at the raw URL to avoid a redirect loop.
  app.get('/hub', (req, res, next) => {
    const [p, q] = req.originalUrl.split('?');
    if (p.endsWith('/')) return next();
    res.redirect(301, `/hub/${q ? `?${q}` : ''}`);
  });
  app.use('/hub', hubRouter(opts));
}

module.exports = { mountHub, hubRouter, ASSETS, FONTS, FONT_FILES };

/**
 * Ares Core offline shell.
 * Scope-relative: registration scope is /Aeres/ on Pages and / in preview.
 * Navigations: network first, never written back. Offline falls back to the shell.
 * Hashed assets: match any Aeres cache, then network.
 * Fonts, icons, and images: cache first in the current build cache.
 * Dev module URLs (/src, /@, /node_modules): network first.
 * Non-GET and cross-origin requests are not intercepted.
 *
 * The deploy patch replaces the placeholder line below. Do not duplicate it.
 */
const BASE = new URL(self.registration.scope).pathname;
const BUILD_ASSETS = []; const BUILD_ID = "dev"; const ENTRY = "";
const CACHE = `aeres-${BUILD_ID}`;
const META = "aeres-meta";
const LEGACY = "ares-core-v1";
const PRECACHE_LIMIT = 200;

const SEED = [
  "",
  "manifest.webmanifest",
  "favicon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "fonts/ibm-plex-sans-400.woff2",
  "fonts/ibm-plex-sans-500.woff2",
  "fonts/ibm-plex-sans-600.woff2",
  "fonts/ibm-plex-sans-ext-400.woff2",
  "fonts/ibm-plex-sans-ext-500.woff2",
  "fonts/ibm-plex-sans-ext-600.woff2",
  "fonts/ibm-plex-sans-greek-400.woff2",
  "fonts/ibm-plex-sans-greek-500.woff2",
  "fonts/ibm-plex-sans-greek-600.woff2",
  "fonts/ibm-plex-mono-400.woff2",
  "fonts/ibm-plex-mono-500.woff2",
  "fonts/ibm-plex-mono-600.woff2",
  "fonts/ibm-plex-mono-ext-400.woff2",
  "fonts/ibm-plex-mono-ext-500.woff2",
  "fonts/ibm-plex-mono-ext-600.woff2",
];

function abs(relative) {
  return new URL(relative, self.registration.scope).href;
}

function rel(pathname) {
  if (!pathname.startsWith(BASE)) return null;
  return pathname.slice(BASE.length);
}

function requiredPaths() {
  const seen = new Set();
  const paths = [];
  for (const path of [...SEED, ...BUILD_ASSETS]) {
    if (seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  return paths;
}

function sameOrigin(href, base) {
  try {
    const url = new URL(href, base);
    if (url.origin !== self.location.origin) return null;
    const relative = rel(url.pathname);
    if (relative == null || relative === "sw.js") return null;
    return url.href;
  } catch {
    return null;
  }
}

function shouldHarvest(pathname) {
  const relative = rel(pathname);
  if (relative == null) return false;
  return (
    relative.startsWith("assets/") ||
    relative.startsWith("fonts/") ||
    relative.startsWith("icons/") ||
    relative.startsWith("src/") ||
    relative.startsWith("@") ||
    relative.startsWith("node_modules/") ||
    relative.startsWith("__grok/") ||
    relative === "manifest.webmanifest" ||
    relative === "favicon.svg" ||
    /\.(?:js|mjs|css|woff2|svg|png|jpe?g|webp|ico|webmanifest)$/i.test(relative)
  );
}

function extractRefs(text, base) {
  const found = [];
  const patterns = [
    /\bfrom\s*["'`]([^"'`]+)["'`]/g,
    /\bimport\s*["'`]([^"'`]+)["'`]/g,
    /\bimport\s*\(\s*["'`]([^"'`]+)["'`]/g,
    /(?:src|href)\s*=\s*["']([^"']+)["']/g,
    /url\(\s*["']?([^"')\s]+)["']?\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      if (!raw || raw.startsWith("data:") || raw.startsWith("blob:") || raw.startsWith("#")) continue;
      const resolved = sameOrigin(raw, base);
      if (!resolved) continue;
      if (shouldHarvest(new URL(resolved).pathname)) found.push(resolved);
    }
  }
  return found;
}

function isTextAsset(pathname, contentType) {
  return (
    contentType.includes("text/html") ||
    contentType.includes("javascript") ||
    contentType.includes("text/css") ||
    contentType.includes("json") ||
    /\.(?:js|mjs|css|html|webmanifest)$/i.test(pathname)
  );
}

function isImmutableAsset(relative) {
  return (
    relative.startsWith("fonts/") ||
    relative.startsWith("icons/") ||
    relative === "favicon.svg" ||
    /\.(?:woff2|png|svg|jpe?g|webp|ico)$/i.test(relative)
  );
}

function isDevPath(relative) {
  return relative.startsWith("src/") || relative.startsWith("@") || relative.startsWith("node_modules/");
}

async function harvestExtras() {
  const cache = await caches.open(CACHE);
  const queue = requiredPaths().map((path) => abs(path));
  const seen = new Set();
  while (queue.length > 0 && seen.size < PRECACHE_LIMIT) {
    const url = queue.shift();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    let response;
    try {
      response = await cache.match(url);
      if (!response) {
        response = await fetch(url, { cache: "reload" });
        if (!response.ok) continue;
        await cache.put(url, response.clone());
      }
    } catch {
      continue;
    }
    const contentType = response.headers.get("content-type") || "";
    const path = new URL(url).pathname;
    if (!isTextAsset(path, contentType)) continue;
    let text = "";
    try {
      text = await response.text();
    } catch {
      continue;
    }
    for (const next of extractRefs(text, url)) {
      if (!seen.has(next)) queue.push(next);
    }
  }
}

async function install() {
  try {
    if (BUILD_ID !== "dev") {
      if (BUILD_ASSETS.length === 0 || !ENTRY) throw new Error("Aeres SW: empty build");
      const shell = await fetch(abs(""), { cache: "reload" });
      if (!shell.ok) throw new Error(`Aeres SW: shell ${shell.status}`);
      const html = await shell.text();
      if (!html.includes(ENTRY)) throw new Error("Aeres SW: stale shell");
    }
    const cache = await caches.open(CACHE);
    await cache.addAll(requiredPaths().map((path) => new Request(abs(path), { cache: "reload" })));
    try {
      await harvestExtras();
    } catch {
      /* extras are best-effort */
    }
    await self.skipWaiting();
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
}

function metaUrl() {
  return abs("aeres-meta");
}

async function readMeta() {
  try {
    const cache = await caches.open(META);
    const response = await cache.match(metaUrl());
    if (!response) return { previous: null, current: null };
    const data = await response.json();
    return {
      previous: typeof data.previous === "string" ? data.previous : null,
      current: typeof data.current === "string" ? data.current : null,
    };
  } catch {
    return { previous: null, current: null };
  }
}

async function writeMeta(data) {
  const cache = await caches.open(META);
  await cache.put(metaUrl(), new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } }));
}

async function activate() {
  const meta = await readMeta();
  let previousId = null;
  if (meta.current && meta.current !== BUILD_ID) previousId = meta.current;
  else if (meta.previous && meta.previous !== BUILD_ID) previousId = meta.previous;
  const keys = await caches.keys();
  await Promise.all(
    keys.map((key) => {
      if (key === META) return null;
      if (key === LEGACY) return caches.delete(key);
      if (!key.startsWith("aeres-")) return null;
      const id = key.slice("aeres-".length);
      if (id === BUILD_ID || id === previousId) return null;
      return caches.delete(key);
    }),
  );
  await writeMeta({ previous: previousId, current: BUILD_ID });
  await self.clients.claim();
}

async function serveManifest(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  const source = hit || (await fetch(request));
  const body = await source.arrayBuffer();
  const response = new Response(body, {
    status: source.ok ? 200 : source.status,
    headers: {
      "content-type": "application/manifest+json; charset=utf-8",
      "cache-control": "no-cache",
    },
  });
  if (!hit && source.ok) await cache.put(request, response.clone());
  return response;
}

async function navigationFirst(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const shell = abs("");
    const own = await (await caches.open(CACHE)).match(shell);
    if (own) return own;
    const any = await caches.match(shell);
    if (any) return any;
    throw error;
  }
}

async function assetsFirst(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function networkFirstDev(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const hit = (await cache.match(request)) || (await caches.match(abs("")));
    if (hit) return hit;
    throw error;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(install());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activate());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const relative = rel(url.pathname);
  if (relative == null || relative === "sw.js") return;
  if (relative === "manifest.webmanifest") {
    event.respondWith(serveManifest(request));
    return;
  }
  const accept = request.headers.get("accept") || "";
  if (request.mode === "navigate" || accept.includes("text/html")) {
    event.respondWith(navigationFirst(request));
    return;
  }
  if (relative.startsWith("assets/")) {
    event.respondWith(assetsFirst(request));
    return;
  }
  if (isImmutableAsset(relative)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (isDevPath(relative)) event.respondWith(networkFirstDev(request));
});

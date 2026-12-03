const STATIC_CACHE = 'sikobaelah-static-v20261203.1';
const PWA_META_CACHE = 'sikobaelah-pwa-meta-v1';

const SCOPE_URL = new URL(self.registration.scope);
const SCOPE_PATH = SCOPE_URL.pathname.endsWith('/') ? SCOPE_URL.pathname : `${SCOPE_URL.pathname}/`;

function scopedUrl(relativePath) {
    return new URL(relativePath, SCOPE_URL).href;
}

const CORE_ASSETS = [
    'src/index.html',
    'src/assets/js/portal-database.js',
    'src/assets/js/pwa-install.js',
    'src/assets/img/sikobaelah.png',
    'manifest.webmanifest'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(STATIC_CACHE)
            .then((cache) => Promise.allSettled(CORE_ASSETS.map((asset) => cache.add(scopedUrl(asset)))))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((key) => key.startsWith('sikobaelah-static-') && key !== STATIC_CACHE)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

function buildFallbackManifestResponse(requestUrl) {
    const rawId = (requestUrl.searchParams.get('id') || '').trim().toLowerCase();
    const isSchool = Boolean(rawId && rawId !== 'portal');
    const titleBase = isSchool ? rawId.toUpperCase() : 'SiKoBaELah';
    const querySuffix = isSchool ? `?id=${encodeURIComponent(rawId)}` : '?id=portal';
    const startUrl = isSchool
        ? scopedUrl(`src/index.html?id=${encodeURIComponent(rawId)}`)
        : scopedUrl('src/index.html');

    const manifest = {
        id: scopedUrl(isSchool ? `?school=${encodeURIComponent(rawId)}` : '?school=portal'),
        name: isSchool ? `${titleBase} - SiKoBaELah` : 'SiKoBaELah - Portal Aplikasi Sekolah',
        short_name: titleBase.slice(0, 15),
        description: 'Sistem Kolaboratif berBasis Elektronik Sekolah',
        start_url: startUrl,
        scope: SCOPE_URL.href,
        display: 'standalone',
        orientation: 'any',
        background_color: '#0f172a',
        theme_color: '#0d6efd',
        icons: [
            {
                src: scopedUrl(`pwa-icon-192.png${querySuffix}`),
                sizes: '192x192',
                type: 'image/png',
                purpose: 'any'
            },
            {
                src: scopedUrl(`pwa-icon-512.png${querySuffix}`),
                sizes: '512x512',
                type: 'image/png',
                purpose: 'any'
            }
        ]
    };

    return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: {
            'Content-Type': 'application/manifest+json; charset=utf-8',
            'Cache-Control': 'no-cache'
        }
    });
}

async function handleDynamicPwaManifest(request, requestUrl) {
    const cache = await caches.open(PWA_META_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    return buildFallbackManifestResponse(requestUrl);
}

async function handleDynamicPwaIcon(request) {
    const metaCache = await caches.open(PWA_META_CACHE);
    const cachedIcon = await metaCache.match(request);
    if (cachedIcon) return cachedIcon;

    const fallbackUrl = scopedUrl('src/assets/img/sikobaelah.png');
    const cachedFallback = await caches.match(fallbackUrl);
    if (cachedFallback) return cachedFallback;

    try {
        const netRes = await fetch(fallbackUrl);
        if (netRes && netRes.ok) return netRes;
    } catch (_) { }

    return new Response('', { status: 404 });
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    let url;
    try {
        url = new URL(request.url);
    } catch (_) {
        return;
    }

    if (url.origin !== self.location.origin) return;
    if (url.pathname.endsWith('/version.json')) return;

    if (url.pathname === `${SCOPE_PATH}pwa-manifest.webmanifest`) {
        event.respondWith(handleDynamicPwaManifest(request, url));
        return;
    }

    if (url.pathname === `${SCOPE_PATH}pwa-icon-192.png` || url.pathname === `${SCOPE_PATH}pwa-icon-512.png`) {
        event.respondWith(handleDynamicPwaIcon(request));
        return;
    }

    event.respondWith((async () => {
        try {
            const networkResponse = await fetch(request);
            if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
                const cache = await caches.open(STATIC_CACHE);
                cache.put(request, networkResponse.clone()).catch(() => { });
            }
            return networkResponse;
        } catch (error) {
            const exactMatch = await caches.match(request);
            if (exactMatch) return exactMatch;

            if (request.mode === 'navigate') {
                const shellMatch = await caches.match(scopedUrl('src/index.html'), { ignoreSearch: true });
                if (shellMatch) return shellMatch;
            }

            const looseMatch = await caches.match(request, { ignoreSearch: true });
            if (looseMatch) return looseMatch;

            throw error;
        }
    })());
});

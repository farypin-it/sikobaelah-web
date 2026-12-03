(function (window, document) {
    'use strict';

    const PWA_META_CACHE = 'sikobaelah-pwa-meta-v1';
    let deferredInstallPrompt = null;
    let currentManifestHash = '';
    let pwaSyncPromise = null;
    let isInstalledInSession = false;
    let schoolReadyResolved = false;
    let latestSyncSeq = 0;
    let schoolWaitTimer = null;
    let swRegisterPromise = null;

    function isDesktopElectronApp() {
        try {
            if (window.location.protocol === 'file:') return true;
            if (window.electronAPI) return true;
            if (window.process && window.process.type) return true;
            if (typeof navigator === 'object' && navigator.userAgent && navigator.userAgent.toLowerCase().includes('electron')) {
                return true;
            }
        } catch (_) { }
        return false;
    }

    function isRunningStandalone() {
        try {
            return (
                (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
                window.navigator.standalone === true ||
                (document.referrer && document.referrer.startsWith('android-app://'))
            );
        } catch (_) {
            return false;
        }
    }

    function detectPlatform() {
        const ua = String((navigator && navigator.userAgent) || '');
        const platform = String((navigator && navigator.platform) || '');
        const maxTouchPoints = Number((navigator && navigator.maxTouchPoints) || 0);

        const isIOS = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
        const isAndroid = /Android/i.test(ua);
        const isWindows = /Windows/i.test(ua);
        const isMac = !isIOS && /Macintosh|Mac OS X/i.test(ua);
        const isInAppBrowser =
            /FBAN|FBAV|Instagram|Line\/|TikTok|BytedanceWebview|WhatsApp|MicroMessenger/i.test(ua) ||
            (isAndroid && /; wv\)/i.test(ua));
        const isFirefox = /Firefox|FxiOS/i.test(ua);
        const isSafariIOS = isIOS && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);

        return {
            isIOS,
            isAndroid,
            isWindows,
            isMac,
            isInAppBrowser,
            isFirefox,
            isSafariIOS
        };
    }

    function getBaseUrl() {
        if (typeof window.getDeploymentBasePath === 'function') {
            const basePath = window.getDeploymentBasePath();
            return window.location.origin + (basePath || '') + '/';
        }
        return new URL('../', window.location.href).href;
    }

    function getActiveSchoolId() {
        if (typeof window.SIKOBAELAH_DB === 'undefined') return '';
        return String(window.SIKOBAELAH_DB.activeSchoolId || window.SIKOBAELAH_DB.getSchoolIdFromUrl() || '').trim().toLowerCase();
    }

    function buildShortName(namaSekolah, schoolId) {
        const raw = String(namaSekolah || '').trim();
        if (!raw) {
            return schoolId ? schoolId.toUpperCase().slice(0, 15) : 'SiKoBaELah';
        }
        if (raw.length <= 15) return raw;

        let compact = raw
            .replace(/\s+/g, ' ')
            .replace(/\bSMA\s+Negeri\b/gi, 'SMAN')
            .replace(/\bSMK\s+Negeri\b/gi, 'SMKN')
            .replace(/\bSMP\s+Negeri\b/gi, 'SMPN')
            .replace(/\bSD\s+Negeri\b/gi, 'SDN')
            .replace(/\bSLB\s+Negeri\b/gi, 'SLBN')
            .replace(/\bMadrasah\s+Aliyah\s+Negeri\b/gi, 'MAN')
            .replace(/\bKabupaten\b/gi, 'Kab.')
            .trim();

        if (compact.length <= 20) return compact;
        const cut = compact.slice(0, 20);
        const lastSpace = cut.lastIndexOf(' ');
        return (lastSpace >= 10 ? cut.slice(0, lastSpace) : cut).trim();
    }

    function getActiveSchoolContext() {
        const schoolId = getActiveSchoolId();
        const cfg = (typeof window.SIKOBAELAH_DB !== 'undefined' && typeof window.SIKOBAELAH_DB.getConfig === 'function')
            ? window.SIKOBAELAH_DB.getConfig()
            : {};

        const schoolName = String(cfg.nama_sekolah || '').trim();
        const portalName = String(cfg.nama_portal || 'SiKoBaELah').trim();
        const fullName = schoolId
            ? (schoolName ? `${schoolName} - ${portalName}` : `${schoolId.toUpperCase()} - ${portalName}`)
            : `${portalName} - Portal Aplikasi Sekolah`;

        const shortName = buildShortName(schoolName || (schoolId ? '' : portalName), schoolId);

        let rawLogo = './assets/img/sikobaelah.png';
        if (typeof window.resolveImgPath === 'function') {
            if (schoolId && cfg.logo_sekolah) {
                rawLogo = window.resolveImgPath(cfg.logo_sekolah, 'sekolah');
            } else if (cfg.logo_aplikasi) {
                rawLogo = window.resolveImgPath(cfg.logo_aplikasi, 'app');
            } else {
                rawLogo = window.resolveImgPath('sikobaelah.png', 'app');
            }
        }

        const themeColor = /^#[0-9a-f]{6}$/i.test(String(cfg.theme_color_1 || ''))
            ? cfg.theme_color_1
            : '#0d6efd';

        return {
            schoolId,
            schoolName,
            fullName,
            shortName,
            logoSrc: rawLogo,
            fallbackLogoSrc: typeof window.resolveImgPath === 'function'
                ? window.resolveImgPath('sikobaelah.png', 'app')
                : './assets/img/sikobaelah.png',
            themeColor,
            key: schoolId || 'portal'
        };
    }

    function getCanonicalShareUrl() {
        const schoolId = getActiveSchoolId();
        const baseUrl = getBaseUrl();
        if (schoolId) {
            return baseUrl + encodeURIComponent(schoolId);
        }
        return window.location.href;
    }

    function loadImageForCanvas(src, useCrossOrigin) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            if (useCrossOrigin) {
                img.crossOrigin = 'anonymous';
            }
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Gagal memuat gambar logo: ' + src));
            img.src = src;
        });
    }

    async function loadBestLogoImage(primarySrc, fallbackSrc) {
        const sources = [primarySrc];
        if (fallbackSrc && fallbackSrc !== primarySrc) {
            sources.push(fallbackSrc);
        }

        for (const src of sources) {
            if (!src) continue;
            const isRemote = /^https?:\/\//i.test(src) && !src.startsWith(window.location.origin);
            try {
                return await loadImageForCanvas(src, isRemote);
            } catch (_) {
                // Coba sumber fallback berikutnya
            }
        }
        return null;
    }

    function renderSquarePngIcon(img, size) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        // Latar putih bersih agar ikon di iOS/Android/Windows rapi dan tidak menghitam
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);

        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
            const pad = Math.round(size * 0.1);
            const maxDim = size - pad * 2;
            const scale = Math.min(maxDim / img.naturalWidth, maxDim / img.naturalHeight);
            const drawW = Math.round(img.naturalWidth * scale);
            const drawH = Math.round(img.naturalHeight * scale);
            const drawX = Math.round((size - drawW) / 2);
            const drawY = Math.round((size - drawH) / 2);
            ctx.drawImage(img, drawX, drawY, drawW, drawH);
        }
        return canvas;
    }

    function canvasToPngBlob(canvas) {
        return new Promise((resolve) => {
            if (!canvas || typeof canvas.toBlob !== 'function') {
                resolve(null);
                return;
            }
            try {
                canvas.toBlob((blob) => resolve(blob || null), 'image/png');
            } catch (_) {
                resolve(null);
            }
        });
    }

    function upsertHeadTag(id, tagName, attrs) {
        let el = document.getElementById(id);
        if (!el) {
            el = document.createElement(tagName);
            el.id = id;
            document.head.appendChild(el);
        }
        Object.keys(attrs).forEach((key) => {
            el.setAttribute(key, attrs[key]);
        });
        return el;
    }

    function updateAppleMetaTags(ctx, icon180DataUrl) {
        upsertHeadTag('pwaThemeColorMeta', 'meta', {
            name: 'theme-color',
            content: ctx.themeColor
        });
        upsertHeadTag('pwaMobileCapableMeta', 'meta', {
            name: 'mobile-web-app-capable',
            content: 'yes'
        });
        upsertHeadTag('pwaAppleCapableMeta', 'meta', {
            name: 'apple-mobile-web-app-capable',
            content: 'yes'
        });
        upsertHeadTag('pwaAppleStatusBarMeta', 'meta', {
            name: 'apple-mobile-web-app-status-bar-style',
            content: 'default'
        });
        upsertHeadTag('pwaAppleTitleMeta', 'meta', {
            name: 'apple-mobile-web-app-title',
            content: ctx.shortName
        });

        let iconHref = ctx.fallbackLogoSrc;
        if (ctx.logoSrc && !ctx.logoSrc.startsWith('data:')) {
            try {
                iconHref = new URL(ctx.logoSrc, window.location.href).href;
            } catch (_) {
                iconHref = ctx.logoSrc;
            }
        } else if (icon180DataUrl) {
            iconHref = icon180DataUrl;
        }
        if (iconHref) {
            upsertHeadTag('pwaAppleTouchIcon', 'link', {
                rel: 'apple-touch-icon',
                sizes: '180x180',
                href: iconHref
            });
        }
    }

    async function waitForServiceWorkerController(registration) {
        if (navigator.serviceWorker.controller) return true;

        if (registration && registration.waiting) {
            try {
                registration.waiting.postMessage({ type: 'SKIP_WAITING' });
            } catch (_) { }
        }

        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                navigator.serviceWorker.removeEventListener('controllerchange', onChange);
                resolve();
            };
            const onChange = () => finish();
            navigator.serviceWorker.addEventListener('controllerchange', onChange);
            window.setTimeout(finish, 1800);
        });

        return Boolean(navigator.serviceWorker.controller);
    }

    function computeSimpleHash(text) {
        let hash = 0;
        const str = String(text || '');
        for (let i = 0; i < str.length; i++) {
            hash = ((hash << 5) - hash) + str.charCodeAt(i);
            hash |= 0;
        }
        return Math.abs(hash).toString(36);
    }

    function ensureServiceWorkerRegistered() {
        if (isDesktopElectronApp() || !('serviceWorker' in navigator)) {
            return Promise.resolve(null);
        }
        if (swRegisterPromise) return swRegisterPromise;

        const baseUrl = getBaseUrl();
        const swUrl = baseUrl + 'sw.js';
        swRegisterPromise = (async () => {
            try {
                const registration = await navigator.serviceWorker.register(swUrl, { scope: baseUrl });
                await navigator.serviceWorker.ready;
                await waitForServiceWorkerController(registration);
                return registration;
            } catch (err) {
                console.warn('[SiKoBaELah PWA] Gagal mendaftarkan Service Worker:', err);
                return null;
            }
        })();
        return swRegisterPromise;
    }

    async function syncPerSchoolManifestAndIcons(forceRefresh) {
        if (isDesktopElectronApp()) return;
        const mySeq = ++latestSyncSeq;
        const ctx = getActiveSchoolContext();

        const img = await loadBestLogoImage(ctx.logoSrc, ctx.fallbackLogoSrc);
        if (mySeq !== latestSyncSeq) return;

        const canvas180 = img ? renderSquarePngIcon(img, 180) : null;
        let appleDataUrl = '';
        try {
            appleDataUrl = canvas180 ? canvas180.toDataURL('image/png') : '';
        } catch (_) {
            appleDataUrl = '';
        }
        updateAppleMetaTags(ctx, appleDataUrl);

        if (!('serviceWorker' in navigator) || !('caches' in window)) return;

        const baseUrl = getBaseUrl();
        const registration = await ensureServiceWorkerRegistered();
        if (mySeq !== latestSyncSeq || !registration) return;

        const hashInput = [ctx.key, ctx.fullName, ctx.shortName, ctx.logoSrc, ctx.themeColor].join('|');
        const nextHash = computeSimpleHash(hashInput);
        if (!forceRefresh && nextHash === currentManifestHash && document.getElementById('pwaDynamicManifest')) {
            return;
        }

        const query = `?id=${encodeURIComponent(ctx.key)}&v=${encodeURIComponent(nextHash)}`;
        const icon192Url = `${baseUrl}pwa-icon-192.png${query}`;
        const icon512Url = `${baseUrl}pwa-icon-512.png${query}`;
        const manifestUrl = `${baseUrl}pwa-manifest.webmanifest${query}`;

        const canvas192 = img ? renderSquarePngIcon(img, 192) : null;
        const canvas512 = img ? renderSquarePngIcon(img, 512) : null;
        const [blob192, blob512] = await Promise.all([
            canvasToPngBlob(canvas192),
            canvasToPngBlob(canvas512)
        ]);
        if (mySeq !== latestSyncSeq) return;

        const startUrl = ctx.schoolId
            ? `${baseUrl}src/index.html?id=${encodeURIComponent(ctx.schoolId)}`
            : `${baseUrl}src/index.html`;

        const manifestPayload = {
            id: `${baseUrl}?school=${encodeURIComponent(ctx.key)}`,
            name: ctx.fullName,
            short_name: ctx.shortName,
            description: 'Sistem Kolaboratif berBasis Elektronik Sekolah',
            start_url: startUrl,
            scope: baseUrl,
            display: 'standalone',
            orientation: 'any',
            background_color: '#0f172a',
            theme_color: ctx.themeColor,
            icons: [
                {
                    src: icon192Url,
                    sizes: '192x192',
                    type: 'image/png',
                    purpose: 'any'
                },
                {
                    src: icon512Url,
                    sizes: '512x512',
                    type: 'image/png',
                    purpose: 'any'
                }
            ]
        };

        try {
            const metaCache = await caches.open(PWA_META_CACHE);
            if (mySeq !== latestSyncSeq) return;

            if (blob192) {
                await metaCache.put(icon192Url, new Response(blob192, {
                    status: 200,
                    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }
                }));
            }
            if (blob512) {
                await metaCache.put(icon512Url, new Response(blob512, {
                    status: 200,
                    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }
                }));
            }
            await metaCache.put(manifestUrl, new Response(JSON.stringify(manifestPayload), {
                status: 200,
                headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' }
            }));
            if (mySeq !== latestSyncSeq) return;

            currentManifestHash = nextHash;

            const oldManifest = document.getElementById('pwaDynamicManifest');
            if (oldManifest && oldManifest.getAttribute('href') === manifestUrl) {
                return;
            }
            if (oldManifest) oldManifest.remove();

            const link = document.createElement('link');
            link.id = 'pwaDynamicManifest';
            link.rel = 'manifest';
            link.href = manifestUrl;
            document.head.appendChild(link);
        } catch (err) {
            console.warn('[SiKoBaELah PWA] Gagal menyimpan manifest sekolah:', err);
        }
    }

    function schedulePwaSync(forceRefresh) {
        if (isDesktopElectronApp()) return Promise.resolve();
        pwaSyncPromise = syncPerSchoolManifestAndIcons(Boolean(forceRefresh)).catch((err) => {
            console.warn('[SiKoBaELah PWA] Sinkronisasi manifest terhenti:', err);
        });
        return pwaSyncPromise;
    }

    function playSoundClick() {
        try {
            if (window.sound && typeof window.sound.playClick === 'function') {
                window.sound.playClick();
            }
        } catch (_) { }
    }

    function playSoundHover() {
        try {
            if (window.sound && typeof window.sound.playHover === 'function') {
                window.sound.playHover();
            }
        } catch (_) { }
    }

    function populatePwaModalHeader() {
        const ctx = getActiveSchoolContext();
        const logoEl = document.getElementById('pwaModalSchoolLogo');
        const titleEl = document.getElementById('pwaModalTitle');
        const subEl = document.getElementById('pwaModalSubtitle');
        const badgeEl = document.getElementById('pwaInstalledBanner');

        if (logoEl) {
            logoEl.src = ctx.logoSrc || ctx.fallbackLogoSrc;
            logoEl.onerror = () => {
                logoEl.src = ctx.fallbackLogoSrc;
            };
        }
        if (titleEl) {
            titleEl.textContent = ctx.schoolName
                ? `Pasang Aplikasi ${ctx.schoolName}`
                : 'Pasang Aplikasi SiKoBaELah';
        }
        if (subEl) {
            subEl.textContent = ctx.schoolId
                ? 'Pasang portal sekolah ini ke layar utama HP atau Laptop agar terbuka cepat seperti aplikasi.'
                : 'Pasang portal SiKoBaELah ke layar utama HP atau Laptop untuk akses instan.';
        }

        if (badgeEl) {
            const installedNow = isRunningStandalone() || isInstalledInSession;
            badgeEl.hidden = !installedNow;
        }

        const platform = detectPlatform();
        const badges = {
            android: document.getElementById('pwaTagAndroid'),
            windows: document.getElementById('pwaTagWindows'),
            iphone: document.getElementById('pwaTagIphone')
        };
        if (badges.android) badges.android.hidden = !platform.isAndroid;
        if (badges.windows) badges.windows.hidden = !platform.isWindows;
        if (badges.iphone) badges.iphone.hidden = !platform.isIOS;
    }

    function showChooserView(statusText, isError) {
        const chooser = document.getElementById('pwaChooserView');
        const guide = document.getElementById('pwaGuideView');
        const statusEl = document.getElementById('pwaInstallStatus');
        if (chooser) chooser.hidden = false;
        if (guide) guide.hidden = true;
        if (statusEl) {
            if (statusText) {
                statusEl.textContent = statusText;
                statusEl.hidden = false;
                statusEl.classList.toggle('is-error', Boolean(isError));
            } else {
                statusEl.textContent = '';
                statusEl.hidden = true;
                statusEl.classList.remove('is-error');
            }
        }
    }

    function renderGuideView(config) {
        const chooser = document.getElementById('pwaChooserView');
        const guide = document.getElementById('pwaGuideView');
        const iconWrap = document.getElementById('pwaGuideIcon');
        const titleEl = document.getElementById('pwaGuideTitle');
        const introEl = document.getElementById('pwaGuideIntro');
        const stepsList = document.getElementById('pwaGuideSteps');
        const copyBox = document.getElementById('pwaGuideCopyBox');
        const urlPreview = document.getElementById('pwaShareUrlPreview');

        if (chooser) chooser.hidden = true;
        if (guide) guide.hidden = false;
        if (iconWrap) iconWrap.innerHTML = config.iconHtml || '';
        if (titleEl) titleEl.textContent = config.title || '';
        if (introEl) introEl.textContent = config.intro || '';

        if (stepsList) {
            stepsList.replaceChildren();
            (config.steps || []).forEach((step, idx) => {
                const li = document.createElement('li');
                const num = document.createElement('span');
                num.className = 'pwa-step-num';
                num.textContent = String(idx + 1);

                const body = document.createElement('div');
                body.className = 'pwa-step-text';

                const strong = document.createElement('strong');
                strong.textContent = step.title;
                const desc = document.createElement('span');
                desc.textContent = step.desc;

                body.append(strong, desc);
                li.append(num, body);
                stepsList.appendChild(li);
            });
        }

        if (copyBox) {
            copyBox.hidden = !config.showCopyLink;
        }
        if (urlPreview) {
            urlPreview.textContent = getCanonicalShareUrl();
        }
    }

    function getIosGuideConfig(platform, ctx) {
        const appLabel = ctx.shortName || 'SiKoBaELah';
        const steps = [];

        if (platform.isInAppBrowser) {
            steps.push({
                title: 'Buka Tautan di Browser Safari',
                desc: 'Saat ini halaman terbuka dari browser dalam aplikasi (misal WhatsApp/Instagram). Salin link di bawah lalu tempelkan di Safari.'
            });
        } else if (!platform.isSafariIOS && platform.isIOS) {
            steps.push({
                title: 'Gunakan Browser Safari',
                desc: 'Agar ikon sekolah muncul di layar utama iPhone dengan sempurna, buka halaman ini di aplikasi Safari.'
            });
        } else {
            steps.push({
                title: 'Pastikan Membuka Halaman di Safari',
                desc: 'Buka tautan portal sekolah ini di browser Safari pada iPhone atau iPad Anda.'
            });
        }

        steps.push(
            {
                title: 'Ketuk Tombol Bagikan (Share)',
                desc: 'Ketuk ikon kotak dengan panah menghadap ke atas di bilah bawah (atau pojok kanan atas) Safari.'
            },
            {
                title: 'Pilih "Tambah ke Layar Utama"',
                desc: 'Gulir menu ke bawah lalu ketuk pilihan Tambah ke Layar Utama (Add to Home Screen).'
            },
            {
                title: 'Ketuk "Tambah" (Add)',
                desc: `Pastikan nama aplikasi tertulis "${appLabel}", lalu ketuk Tambah di pojok kanan atas. Ikon aplikasi langsung muncul di Layar Utama iPhone.`
            }
        );

        return {
            title: 'Cara Pasang di iPhone / iPad',
            intro: 'iPhone tidak menyediakan tombol pasang otomatis dari dalam web, ikuti 4 langkah mudah berikut:',
            iconHtml: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"/></svg>',
            steps,
            showCopyLink: true
        };
    }

    function getFallbackInstallGuide(targetOs, platform, ctx) {
        const isTargetAndroid = targetOs === 'android';
        const appLabel = ctx.shortName || 'SiKoBaELah';

        if (isRunningStandalone() || isInstalledInSession) {
            return {
                title: `Aplikasi ${appLabel} Sudah Terpasang`,
                intro: 'Perangkat Anda saat ini sudah menjalankan atau memasang versi aplikasi portal sekolah ini.',
                iconHtml: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z"/></svg>',
                steps: [
                    {
                        title: 'Cek Layar Utama / Desktop',
                        desc: `Ikon aplikasi "${appLabel}" sudah tersedia di layar perangkat Anda.`
                    }
                ],
                showCopyLink: false
            };
        }

        if (isTargetAndroid) {
            const mismatch = !platform.isAndroid;
            const steps = [];
            if (mismatch) {
                steps.push({
                    title: 'Buka Link Ini di HP Android',
                    desc: 'Anda sedang membuka halaman dari perangkat non-Android. Salin link di bawah dan buka di Chrome pada HP Android.'
                });
            } else if (platform.isInAppBrowser) {
                steps.push({
                    title: 'Buka di Google Chrome',
                    desc: 'Tautan terbuka di dalam aplikasi (WhatsApp/Instagram). Ketuk titik tiga (⋮) di pojok kanan atas lalu pilih "Buka di Chrome".'
                });
            }
            steps.push(
                {
                    title: 'Ketuk Menu Browser (⋮)',
                    desc: 'Di Google Chrome / Microsoft Edge Android, ketuk ikon titik tiga (⋮) di pojok kanan atas.'
                },
                {
                    title: 'Pilih "Tambahkan ke layar utama" atau "Install app"',
                    desc: `Konfirmasi pemasangan untuk menambahkan ikon "${appLabel}" langsung ke layar utama HP Android.`
                }
            );
            return {
                title: 'Pemasangan di HP Android',
                intro: mismatch
                    ? 'Pemasangan langsung ke Android dijalankan dari browser HP Android:'
                    : 'Jika jendela pasang otomatis belum muncul di browser ini, pasang lewat menu browser:',
                iconHtml: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85a.637.637 0 0 0-.83.22l-1.88 3.24a11.463 11.463 0 0 0-8.94 0L5.65 5.67a.643.643 0 0 0-.87-.2c-.28.18-.37.54-.22.83L6.4 9.48A10.78 10.78 0 0 0 1 18h22a10.78 10.78 0 0 0-5.4-8.52zM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z"/></svg>',
                steps,
                showCopyLink: true
            };
        }

        // Target Windows / Laptop
        const mismatchDesktop = platform.isAndroid || platform.isIOS;
        const steps = [];
        if (mismatchDesktop) {
            steps.push({
                title: 'Buka Link Ini di Laptop Windows',
                desc: 'Anda sedang membuka dari HP. Salin link sekolah di bawah dan buka di Chrome atau Microsoft Edge pada laptop Windows.'
            });
        }
        steps.push(
            {
                title: 'Klik Ikon Pasang di Bilah Alamat (Address Bar)',
                desc: 'Di Chrome atau Microsoft Edge Laptop, perhatikan ikon layar/tanda tambah (+) di ujung kanan kotak alamat URL lalu klik "Install / Pasang".'
            },
            {
                title: 'Atau Melalui Menu Browser (⋮)',
                desc: `Buka menu ⋮ → pilih "Cast, save, and share" / "Apps" → "Install page as app" untuk memasang "${appLabel}" di Desktop & Start Menu Windows.`
            }
        );

        return {
            title: 'Pemasangan di Laptop Windows',
            intro: mismatchDesktop
                ? 'Pemasangan langsung ke Windows dijalankan dari browser Chrome / Edge di laptop:'
                : 'Jika pop-up pasang otomatis tidak muncul (misal sudah pernah terpasang atau browser membatasi), ikuti langkah cepat ini:',
            iconHtml: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.45L10.94 4.3v7.31H3V5.45zm0 13.1l7.94 1.15v-7.2H3v6.05zm8.88 1.28L21 21v-8.5h-9.12v7.33zm0-15.66v7.44H21V3l-9.12 1.17z"/></svg>',
            steps,
            showCopyLink: true
        };
    }

    function bukaModalPwa() {
        if (isDesktopElectronApp()) return;
        playSoundClick();
        populatePwaModalHeader();
        showChooserView('', false);

        const modal = document.getElementById('modalPwaInstall');
        if (modal) modal.classList.add('show');

        schedulePwaSync(false);
    }

    function tutupModalPwa() {
        playSoundHover();
        const modal = document.getElementById('modalPwaInstall');
        if (modal) modal.classList.remove('show');
    }

    function kembaliKePilihanPwa() {
        playSoundHover();
        showChooserView('', false);
    }

    async function pilihPlatformPwa(targetOs) {
        playSoundClick();
        const platform = detectPlatform();
        const ctx = getActiveSchoolContext();

        if (targetOs === 'iphone') {
            renderGuideView(getIosGuideConfig(platform, ctx));
            return;
        }

        const isCompatibleDevice =
            (targetOs === 'android' && platform.isAndroid) ||
            (targetOs === 'windows' && !platform.isAndroid && !platform.isIOS);

        if (isCompatibleDevice && !deferredInstallPrompt && pwaSyncPromise) {
            showChooserView('Menyiapkan pemasang aplikasi sekolah...', false);
            try {
                await Promise.race([
                    pwaSyncPromise,
                    new Promise((resolve) => window.setTimeout(resolve, 1400))
                ]);
                if (!deferredInstallPrompt) {
                    await new Promise((resolve) => window.setTimeout(resolve, 350));
                }
            } catch (_) { }
        }

        if (isCompatibleDevice && deferredInstallPrompt) {
            const promptEvent = deferredInstallPrompt;
            deferredInstallPrompt = null;
            try {
                await promptEvent.prompt();
                const choiceResult = await promptEvent.userChoice;
                if (choiceResult && choiceResult.outcome === 'accepted') {
                    isInstalledInSession = true;
                    tutupModalPwa();
                    if (window.Swal && typeof window.Swal.fire === 'function') {
                        window.Swal.fire({
                            icon: 'success',
                            title: 'Berhasil Dipasang!',
                            text: `${ctx.shortName} sedang dipasang ke layar perangkat Anda.`,
                            timer: 2600,
                            showConfirmButton: false
                        });
                    }
                } else {
                    showChooserView('Pemasangan dibatalkan. Anda dapat mengklik tombol lagi kapan saja.', false);
                }
                return;
            } catch (err) {
                console.warn('[SiKoBaELah PWA] Gagal memicu dialog install:', err);
            }
        }

        showChooserView('', false);
        renderGuideView(getFallbackInstallGuide(targetOs, platform, ctx));
    }

    async function salinLinkSekolahPwa() {
        playSoundClick();
        const url = getCanonicalShareUrl();
        const btn = document.getElementById('pwaCopyLinkBtn');
        const labelEl = document.getElementById('pwaCopyLinkLabel') || btn;
        const originalText = labelEl ? (labelEl.dataset.defaultLabel || labelEl.textContent) : 'Salin Link Sekolah';

        let copied = false;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(url);
                copied = true;
            }
        } catch (_) {
            copied = false;
        }

        if (!copied) {
            try {
                const tempInput = document.createElement('input');
                tempInput.value = url;
                tempInput.setAttribute('readonly', '');
                tempInput.style.position = 'fixed';
                tempInput.style.opacity = '0';
                document.body.appendChild(tempInput);
                tempInput.select();
                copied = document.execCommand('copy');
                document.body.removeChild(tempInput);
            } catch (_) {
                copied = false;
            }
        }

        if (labelEl) {
            labelEl.dataset.defaultLabel = originalText;
            labelEl.textContent = copied ? 'Tautan Tersalin!' : 'Gagal Menyalin';
            window.setTimeout(() => {
                labelEl.textContent = originalText;
            }, 2200);
        }
    }

    function muatUlangPortal(btnEl) {
        playSoundClick();
        const targetBtn = btnEl || document.getElementById('topRefreshBtn');
        if (targetBtn) {
            targetBtn.classList.add('is-spinning');
        }

        const schoolId = getActiveSchoolId();
        window.setTimeout(() => {
            try {
                if (schoolId) {
                    const currentUrl = new URL(window.location.href);
                    const segs = currentUrl.pathname.split('/').filter(Boolean);
                    const lastSeg = (segs[segs.length - 1] || '').toLowerCase();
                    const prevSeg = (segs[segs.length - 2] || '').toLowerCase();
                    const pathHasSchool = lastSeg === schoolId || (lastSeg === 'index.html' && prevSeg === schoolId);
                    if (!pathHasSchool && !currentUrl.searchParams.get('id')) {
                        currentUrl.searchParams.set('id', schoolId);
                        window.location.replace(currentUrl.href);
                        return;
                    }
                }
            } catch (_) { }
            window.location.reload();
        }, 180);
    }

    // Tangkap event install PWA sedini mungkin
    window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        deferredInstallPrompt = event;
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        isInstalledInSession = true;
        populatePwaModalHeader();
    });

    // Tutup modal via backdrop atau tombol Escape
    document.addEventListener('click', (event) => {
        const modal = document.getElementById('modalPwaInstall');
        if (modal && event.target === modal) {
            tutupModalPwa();
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            const modal = document.getElementById('modalPwaInstall');
            if (modal && modal.classList.contains('show')) {
                tutupModalPwa();
            }
        }
    });

    window.addEventListener('sikobaelah:school-ready', () => {
        schoolReadyResolved = true;
        if (schoolWaitTimer) {
            window.clearTimeout(schoolWaitTimer);
            schoolWaitTimer = null;
        }
        schedulePwaSync(true);
    });

    window.addEventListener('sikobaelah:data-updated', () => {
        if (schoolReadyResolved || !getActiveSchoolId()) {
            schedulePwaSync(false);
        }
    });

    document.addEventListener('DOMContentLoaded', () => {
        const pwaBtn = document.getElementById('topPwaInstallBtn');
        if (isDesktopElectronApp()) {
            if (pwaBtn) pwaBtn.style.display = 'none';
            return;
        }

        if (pwaBtn) {
            pwaBtn.style.display = 'inline-flex';
        }

        // Daftarkan Service Worker lebih awal secara paralel
        ensureServiceWorkerRegistered();

        const schoolId = getActiveSchoolId();
        const cfg = (typeof window.SIKOBAELAH_DB !== 'undefined' && typeof window.SIKOBAELAH_DB.getConfig === 'function')
            ? window.SIKOBAELAH_DB.getConfig()
            : {};

        if (!schoolId || (cfg && cfg.nama_sekolah)) {
            schoolReadyResolved = true;
            schedulePwaSync(false);
        } else {
            // Pada kunjungan pertama tanpa cache sekolah, tunggu data sekolah dari server dulu
            // (dengan batas tunggu aman agar manifest tetap terdaftar bila jaringan lambat)
            schoolWaitTimer = window.setTimeout(() => {
                if (!schoolReadyResolved) {
                    schoolReadyResolved = true;
                    schedulePwaSync(false);
                }
            }, 6500);
        }
    });

    window.bukaModalPwa = bukaModalPwa;
    window.tutupModalPwa = tutupModalPwa;
    window.kembaliKePilihanPwa = kembaliKePilihanPwa;
    window.pilihPlatformPwa = pilihPlatformPwa;
    window.salinLinkSekolahPwa = salinLinkSekolahPwa;
    window.muatUlangPortal = muatUlangPortal;
})(window, document);

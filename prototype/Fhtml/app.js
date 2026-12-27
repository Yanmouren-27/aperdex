/**
 * Aperdex High-Fidelity Interactive Prototype — App Shell & Router
 *
 * Mounts all 15 Figma screens (`Welcome 引导` 186:1379 + `主页面` 195:1812)
 * inside a crisp 402×874 mobile viewport with ZERO non-Figma UI chrome.
 *
 * Routing:
 * - URL hash (`#184:177` ... `#186:662`) or query (`?screen=184:177`), default `#184:177`
 * - Keyboard `ArrowLeft` / `ArrowRight` stepping across all 15 screens
 * - Smooth progressive `document.startViewTransition` on interactive transitions
 */

import { SVGS, getNavGraphSvg } from './assets/svgs.js?v=20261227f';
import {
  PHOTOS,
  GALLERY_PHOTOS,
  ALL_PHOTO_INDICES,
  getPhotoAt,
  getPeopleInPhoto,
} from './assets/photos.js?v=20261227f';
import { WELCOME_SCREEN_IDS, renderWelcomeScreens } from './screens/welcome.js?v=20261227f';
import { MAIN_SCREEN_IDS, renderMainScreens } from './screens/main.js?v=20261227f';

export const SCREEN_ORDER = [
  ...WELCOME_SCREEN_IDS,
  ...MAIN_SCREEN_IDS,
];

const WELCOME_SET = new Set(WELCOME_SCREEN_IDS);
const MAIN_SET = new Set(MAIN_SCREEN_IDS);
const MAIN_TABS = new Set(['4:3', '30:1353', '30:1426']);

const SLUG_TO_ID = {
  'welcome-1-splash': '184:177',
  'welcome-2-model': '186:875',
  'welcome-3-first-search': '184:245',
  'welcome-4-search': '186:966',
  'welcome-5-detail': '186:1022',
  'welcome-6-organize': '186:1235',
  'welcome-7-people': '186:1321',
  'welcome-8-here': '69:1782',
  'welcome-9-wake-delete': '208:1818',
  'welcome-10-delete': '30:1518',
  'main-recent': '4:3',
  'main-people': '30:1353',
  'main-organize': '30:1426',
  'main-search': '29:751',
  'main-detail': '195:1643',
  'main-detail-sheet': '186:417',
  'main-detail-share': '186:662',
  'main-delete': '208:2283',
};

let _activePhotoIndex = 0;

const appState = {
  currentScreen: '4:3',
  previousScreen: null,
  lastMainTab: '4:3',
  prevNavTab: null,
  navGlideFromX: null,
  searchQuery: '',
  searchPillLabel: '',
  activeCollectionIndices: [...ALL_PHOTO_INDICES],
  get activePhotoIndex() {
    return _activePhotoIndex;
  },
  set activePhotoIndex(val) {
    const n = Number(val);
    const len = GALLERY_PHOTOS.length;
    _activePhotoIndex = Number.isFinite(n) && n >= 0 ? Math.floor(n) % len : 0;
  },
  get activeFilmstripIndex() {
    return _activePhotoIndex;
  },
  set activeFilmstripIndex(val) {
    const n = Number(val);
    const len = GALLERY_PHOTOS.length;
    _activePhotoIndex = Number.isFinite(n) && n >= 0 ? Math.floor(n) % len : 0;
  },
  selectedPeople: new Set(),
  deletedPhotoIndices: new Set(),
  likedPhotoIndices: new Set(),
  settingsOpen: false,
};

let activeCleanup = null;
let sharedCleanups = [];
let viewportEl = null;

export function getAppState() {
  return appState;
}

/* ==========================================================================
   Shared Figma Primitive DOM Builders (passed to screen modules via ctx.ui)
   ========================================================================== */

export function createStatusBar() {
  const bar = document.createElement('div');
  bar.className = 'ios-status-bar';
  bar.setAttribute('aria-hidden', 'true');
  bar.innerHTML = `
    <span class="ios-status-bar__time">9:41</span>
    <span class="ios-status-bar__island"></span>
    <span class="ios-status-bar__icons">
      ${SVGS.statusSignal}
      ${SVGS.statusWifi}
      ${SVGS.statusBattery}
    </span>
  `;
  return bar;
}

const NAV_SLOT_X = {
  archive: 0,
  recent: 78,
  people: 155,
};
const NAV_PILL_WIDTH = 98;
const NAV_PILL_MIN_X = 0;
const NAV_PILL_MAX_X = 155;
const NAV_LONG_PRESS_MS = 160;
const NAV_DRAG_THRESHOLD_PX = 5;

function clampPillX(x) {
  return Math.max(NAV_PILL_MIN_X, Math.min(NAV_PILL_MAX_X, x));
}

function nearestNavTab(x) {
  if (x < 39) return 'archive';
  if (x < 116.5) return 'recent';
  return 'people';
}

export function createNavBar({
  activeTab = 'recent',
  searchDark = false,
  blankCapsule = false,
  top = 788,
  left = 16,
  searchLeft = 299,
  onTabClick = null,
  onSearchClick = null,
} = {}) {
  const nav = document.createElement('nav');
  nav.className = 'nav-dock';
  nav.setAttribute('aria-label', '主导航');
  nav.style.left = `${left}px`;
  nav.style.top = `${top}px`;
  if (activeTab) {
    nav.dataset.active = activeTab;
  }

  const capsule = document.createElement('div');
  capsule.className = 'nav-dock__capsule nav-capsule';

  if (!blankCapsule) {
    const tabs = [
      { id: 'archive', label: '整理', icon: SVGS.navArchive, target: '30:1426' },
      { id: 'recent', label: '最近', icon: SVGS.navGallery, target: '4:3' },
      { id: 'people', label: '人物', icon: getNavGraphSvg(), target: '30:1353' },
    ];
    const tabMap = Object.fromEntries(tabs.map((t) => [t.id, t]));
    const targetSlotX = activeTab && activeTab in NAV_SLOT_X ? NAV_SLOT_X[activeTab] : 78;
    let currentPillX = targetSlotX;
    let suppressNextClick = false;
    let glideRaf = 0;

    const applyPillX = (x) => {
      const clamped = clampPillX(x);
      currentPillX = clamped;
      capsule.style.setProperty('--pill-x', `${clamped}px`);
      capsule.dataset.pillX = String(Math.round(clamped * 100) / 100);
    };

    // Base layer: 3 accessible tab buttons with pure-black icons
    const tabButtons = {};
    for (const tab of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nav-dock__tab nav-dock__tab--${tab.id}`;
      btn.dataset.tab = tab.id;
      btn.setAttribute('aria-label', tab.label);
      if (activeTab === tab.id) {
        btn.setAttribute('aria-current', 'page');
      }
      const iconWrap = document.createElement('span');
      iconWrap.className = 'nav-dock__icon';
      iconWrap.innerHTML = tab.icon;
      btn.appendChild(iconWrap);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (suppressNextClick) {
          suppressNextClick = false;
          return;
        }
        if (tab.id === activeTab) return;
        appState.prevNavTab = activeTab;
        appState.navGlideFromX = currentPillX;
        const beforeScreen = appState.currentScreen;
        if (onTabClick) {
          onTabClick(tab.id, tab.target);
        } else {
          navigateTo(tab.target, { instant: true });
        }
        if (appState.currentScreen === beforeScreen) {
          appState.navGlideFromX = null;
        }
      });
      tabButtons[tab.id] = btn;
      capsule.appendChild(btn);
    }

    // Sliding black pill layer + counter-translated pure-white icon overlay
    if (activeTab) {
      const pill = document.createElement('div');
      pill.className = 'nav-dock__indicator nav-pill';
      pill.setAttribute('aria-hidden', 'true');

      const whiteIcons = document.createElement('div');
      whiteIcons.className = 'nav-pill__icons';
      // Separate getNavGraphSvg() call guarantees unique SVG <mask> ID vs base layer
      const overlaySpecs = [
        { id: 'archive', svg: SVGS.navArchive },
        { id: 'recent', svg: SVGS.navGallery },
        { id: 'people', svg: getNavGraphSvg() },
      ];
      for (const spec of overlaySpecs) {
        const span = document.createElement('span');
        span.className = `nav-pill__icon nav-pill__icon--${spec.id}`;
        span.innerHTML = spec.svg;
        whiteIcons.appendChild(span);
      }
      pill.appendChild(whiteIcons);
      capsule.appendChild(pill);

      // Initialize pill position (with optional smooth glide from previous tab/drag release)
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const incomingX = appState.navGlideFromX;
      appState.navGlideFromX = null;
      if (
        !reduceMotion &&
        typeof incomingX === 'number' &&
        Math.abs(incomingX - targetSlotX) > 0.5
      ) {
        capsule.classList.add('is-instant');
        applyPillX(incomingX);
        glideRaf = window.requestAnimationFrame(() => {
          // Force style flush so browser interpolates --pill-x from incomingX -> targetSlotX
          void capsule.offsetWidth;
          capsule.classList.remove('is-instant');
          applyPillX(targetSlotX);
        });
      } else {
        capsule.classList.add('is-instant');
        applyPillX(targetSlotX);
        glideRaf = window.requestAnimationFrame(() => {
          capsule.classList.remove('is-instant');
        });
      }

      // Long-press + smooth 1:1 drag state machine (touch & mouse Pointer Events)
      let activePointerId = null;
      let startClientX = 0;
      let startPillX = targetSlotX;
      let dragScale = 1;
      let startedOnPill = false;
      let isDragging = false;
      let longPressTimer = 0;

      const clearPressTimer = () => {
        if (longPressTimer) {
          window.clearTimeout(longPressTimer);
          longPressTimer = 0;
        }
      };

      const detachWindowListeners = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerEnd);
        window.removeEventListener('pointercancel', onPointerEnd);
      };

      const engageDrag = (clientX) => {
        if (isDragging) return;
        isDragging = true;
        capsule.classList.remove('is-instant');
        capsule.classList.add('is-dragging');
        if (!startedOnPill) {
          const rect = capsule.getBoundingClientRect();
          const scale = rect.width > 0 ? rect.width / 253 : 1;
          dragScale = scale;
          const relX = (clientX - rect.left) / scale;
          const centeredX = clampPillX(relX - NAV_PILL_WIDTH / 2);
          startPillX = centeredX;
          startClientX = clientX;
          applyPillX(centeredX);
        }
        try {
          capsule.setPointerCapture(activePointerId);
        } catch {
          // Pointer capture may fail for synthetic events; window listeners still track
        }
      };

      const onPointerMove = (e) => {
        if (e.pointerId !== activePointerId) return;
        const dx = (e.clientX - startClientX) / dragScale;
        if (!isDragging) {
          if (Math.abs(dx) > NAV_DRAG_THRESHOLD_PX) {
            clearPressTimer();
            engageDrag(e.clientX);
          } else {
            return;
          }
        }
        e.preventDefault();
        applyPillX(startPillX + (e.clientX - startClientX) / dragScale);
      };

      const onPointerEnd = (e) => {
        if (e.pointerId !== activePointerId) return;
        clearPressTimer();
        detachWindowListeners();
        try {
          if (capsule.hasPointerCapture(activePointerId)) {
            capsule.releasePointerCapture(activePointerId);
          }
        } catch {
          // Ignore release errors
        }
        const wasDragging = isDragging;
        activePointerId = null;
        isDragging = false;
        capsule.classList.remove('is-dragging');

        if (!wasDragging) return;

        // Prevent synthetic click on underlying tab button right after drag/long-press
        suppressNextClick = true;
        window.setTimeout(() => {
          suppressNextClick = false;
        }, 0);

        const releasedX = currentPillX;
        const nearestId = nearestNavTab(releasedX);
        const snapX = NAV_SLOT_X[nearestId];

        if (nearestId !== activeTab) {
          const destTab = tabMap[nearestId];
          appState.prevNavTab = activeTab;
          appState.navGlideFromX = releasedX;
          const beforeScreen = appState.currentScreen;
          if (onTabClick) {
            onTabClick(destTab.id, destTab.target);
          } else {
            navigateTo(destTab.target, { instant: true });
          }
          if (appState.currentScreen === beforeScreen) {
            // Screen stayed (e.g. Welcome onboarding restricted tab) -> spring back
            appState.navGlideFromX = null;
            applyPillX(targetSlotX);
          }
        } else {
          // Released over same tab -> smoothly snap back to exact slot
          applyPillX(snapX);
        }
      };

      capsule.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (activePointerId !== null) return;
        e.stopPropagation();
        suppressNextClick = false;
        activePointerId = e.pointerId;
        startClientX = e.clientX;
        startPillX = currentPillX;

        const rect = capsule.getBoundingClientRect();
        dragScale = rect.width > 0 ? rect.width / 253 : 1;
        const relX = (e.clientX - rect.left) / dragScale;
        startedOnPill = relX >= currentPillX && relX <= currentPillX + NAV_PILL_WIDTH;

        window.addEventListener('pointermove', onPointerMove, { passive: false });
        window.addEventListener('pointerup', onPointerEnd);
        window.addEventListener('pointercancel', onPointerEnd);

        clearPressTimer();
        longPressTimer = window.setTimeout(() => {
          longPressTimer = 0;
          if (activePointerId !== null) {
            engageDrag(startClientX);
          }
        }, NAV_LONG_PRESS_MS);
      });

      // Prevent browser context menu on mobile long-press
      capsule.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      });

      sharedCleanups.push(() => {
        clearPressTimer();
        detachWindowListeners();
        if (glideRaf) {
          window.cancelAnimationFrame(glideRaf);
          glideRaf = 0;
        }
      });
    }
  }

  nav.appendChild(capsule);

  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = searchDark
    ? 'nav-dock__search nav-dock__search--dark'
    : 'nav-dock__search';
  searchBtn.style.left = `${searchLeft}px`;
  searchBtn.setAttribute('aria-label', '搜索');
  searchBtn.innerHTML = `<span class="nav-dock__search-icon">${SVGS.search}</span>`;
  searchBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onSearchClick) {
      onSearchClick();
    } else {
      navigateTo('29:751');
    }
  });
  nav.appendChild(searchBtn);

  return nav;
}

export function createBackButton({
  icon = 'back',
  left = 16,
  top = 57,
  ariaLabel = null,
  onClick = null,
} = {}) {
  const iconMap = {
    back: SVGS.back,
    config: SVGS.config,
    close: SVGS.close,
    check: SVGS.check,
    delete: SVGS.delete,
  };
  const defaultLabels = {
    back: '返回',
    config: '设置',
    close: '删除',
    check: '喜欢',
    delete: '删除模式',
  };
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-back';
  btn.style.left = `${left}px`;
  btn.style.top = `${top}px`;
  btn.setAttribute('aria-label', ariaLabel || defaultLabels[icon] || '返回');
  btn.innerHTML = iconMap[icon] || SVGS.back;
  if (onClick) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
  }
  return btn;
}

export function createGlassButton({
  icon = 'info',
  left = 0,
  top = 0,
  ariaLabel = '',
  onClick = null,
} = {}) {
  const iconMap = {
    archive: SVGS.archive,
    share: SVGS.share,
    info: SVGS.info,
  };
  const labelMap = {
    archive: '归档',
    share: '分享',
    info: '详情',
  };
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-glass-circle';
  btn.style.left = `${left}px`;
  btn.style.top = `${top}px`;
  btn.setAttribute('aria-label', ariaLabel || labelMap[icon] || icon);
  btn.innerHTML = iconMap[icon] || SVGS.info;
  if (onClick) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
  }
  return btn;
}

export function createLocationPill({
  left = null,
  top = 57,
  location = null,
  time = null,
  photo = null,
  photoIndex = null,
} = {}) {
  const resolvedPhoto =
    photo || (typeof photoIndex === 'number' ? getPhotoAt(photoIndex) : null);
  const placeText = location ?? resolvedPhoto?.location ?? '地点中山北路';
  const timeText = time ?? resolvedPhoto?.time ?? '时间';

  const pill = document.createElement('div');
  pill.className = 'pill-location';
  if (typeof left === 'number') {
    pill.style.left = `${left}px`;
    pill.style.transform = 'none';
  }
  pill.style.top = `${top}px`;

  const placeEl = document.createElement('span');
  placeEl.className = 'pill-location__place';
  placeEl.textContent = placeText;

  const timeEl = document.createElement('span');
  timeEl.className = 'pill-location__time';
  timeEl.textContent = timeText;

  pill.append(placeEl, timeEl);
  return pill;
}

export function createSearchPill({
  keyword = '搜索关键词',
  avatars = null,
  photoIndex = null,
  avatarCount = null,
  avatarPhotos = null,
  left = null,
  top = 0,
  onClick = null,
  onAvatarsClick = null,
} = {}) {
  const pill = document.createElement('div');
  pill.className = 'pill-search-bar';
  if (typeof left === 'number') {
    pill.style.left = `${left}px`;
    pill.style.transform = 'none';
  }
  pill.style.top = `${top}px`;
  pill.setAttribute('role', 'button');
  pill.tabIndex = 0;
  pill.setAttribute('aria-label', keyword);

  let resolvedAvatars;
  if (Array.isArray(avatars)) {
    resolvedAvatars = avatars;
  } else if (typeof photoIndex === 'number') {
    resolvedAvatars = getPeopleInPhoto(photoIndex);
  } else if (Array.isArray(avatarPhotos)) {
    const count = typeof avatarCount === 'number' ? avatarCount : avatarPhotos.length;
    resolvedAvatars = avatarPhotos.slice(0, count);
  } else {
    resolvedAvatars = getPeopleInPhoto(appState.activePhotoIndex);
  }

  const shownAvatars = resolvedAvatars.slice(0, 4);

  const kwEl = document.createElement('span');
  kwEl.className = 'pill-search-bar__keyword';
  kwEl.textContent = keyword;
  pill.appendChild(kwEl);

  if (shownAvatars.length > 0) {
    const avatarsWrap = document.createElement('span');
    avatarsWrap.className = 'pill-search-bar__avatars';
    avatarsWrap.style.width = `${23 + (shownAvatars.length - 1) * 17}px`;
    avatarsWrap.style.flexBasis = `${23 + (shownAvatars.length - 1) * 17}px`;
    for (let i = 0; i < shownAvatars.length; i += 1) {
      const item = shownAvatars[i];
      const circle = document.createElement('span');
      circle.className = 'pill-search-bar__avatar';
      circle.style.left = `${i * 17}px`;
      const src = typeof item === 'string' ? item : item?.src;
      if (src) {
        const img = document.createElement('img');
        img.className = 'avatar-cover';
        img.src = src;
        img.alt = '';
        img.width = 23;
        img.height = 23;
        img.decoding = 'async';
        if (item?.objectPosition) {
          img.style.objectPosition = item.objectPosition;
        }
        circle.appendChild(img);
      }
      avatarsWrap.appendChild(circle);
    }
    if (onAvatarsClick) {
      avatarsWrap.addEventListener('click', (e) => {
        e.stopPropagation();
        onAvatarsClick(e);
      });
    }
    pill.appendChild(avatarsWrap);
  } else {
    pill.classList.add('pill-search-bar--no-avatars');
  }

  if (onClick) {
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    pill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onClick(e);
      }
    });
  }

  return pill;
}

const sharedUi = {
  createStatusBar,
  createNavBar,
  createBackButton,
  createGlassButton,
  createLocationPill,
  createSearchPill,
};

/* ==========================================================================
   Router & Screen Mounting
   ========================================================================== */

function resolveScreenId(raw) {
  if (!raw) return null;
  const cleaned = decodeURIComponent(String(raw)).replace(/^#/, '').trim();
  if (WELCOME_SET.has(cleaned) || MAIN_SET.has(cleaned)) {
    return cleaned;
  }
  if (SLUG_TO_ID[cleaned]) {
    return SLUG_TO_ID[cleaned];
  }
  return null;
}

function getScreenIdFromLocation() {
  const fromHash = resolveScreenId(window.location.hash);
  if (fromHash) return fromHash;
  const params = new URLSearchParams(window.location.search);
  const fromQuery = resolveScreenId(params.get('screen'));
  if (fromQuery) return fromQuery;
  return '4:3';
}

function goBack(fallbackScreenId = null) {
  const target = fallbackScreenId || appState.lastMainTab || '4:3';
  navigateTo(target);
}

function mountScreen(screenId) {
  if (!viewportEl) return;

  for (const fn of sharedCleanups) {
    try {
      fn();
    } catch {
      // Ignore cleanup errors on screen teardown
    }
  }
  sharedCleanups = [];

  if (typeof activeCleanup === 'function') {
    try {
      activeCleanup();
    } catch {
      // Ignore cleanup errors on screen teardown
    }
    activeCleanup = null;
  }

  viewportEl.replaceChildren();

  const ctx = {
    navigateTo,
    goBack,
    state: appState,
    svgs: SVGS,
    photos: PHOTOS,
    ui: sharedUi,
  };

  let cleanup = null;
  if (WELCOME_SET.has(screenId)) {
    cleanup = renderWelcomeScreens(screenId, viewportEl, ctx);
  } else if (MAIN_SET.has(screenId)) {
    cleanup = renderMainScreens(screenId, viewportEl, ctx);
  }
  if (typeof cleanup === 'function') {
    activeCleanup = cleanup;
  }

  viewportEl.dataset.screen = screenId;
  const screenEl = viewportEl.querySelector('.screen');
  if (screenEl) {
    // Invisible debug toggle in the 16px blank margin directly below the `最近` button (x=105..185, y=858..874):
    // Tap once from normal mode -> enter Welcome flow (184:177); tap again anywhere in Welcome -> return to normal mode.
    const inWelcome = WELCOME_SET.has(screenId);
    const debugToggle = document.createElement('button');
    debugToggle.type = 'button';
    debugToggle.className = 'welcome-debug-toggle sharp';
    debugToggle.setAttribute('aria-label', inWelcome ? '调试返回普通模式' : '调试进入引导流程');
    debugToggle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    debugToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (inWelcome) {
        navigateTo(appState.lastMainTab || '4:3');
      } else {
        navigateTo('184:177');
      }
    });
    screenEl.appendChild(debugToggle);

    screenEl.setAttribute('tabindex', '-1');
    screenEl.focus({ preventScroll: true });
  }
}

export function navigateTo(screenId, { instant = false, syncUrl = true } = {}) {
  const targetId = resolveScreenId(screenId) || '4:3';
  const prevId = appState.currentScreen;

  if (prevId !== targetId) {
    appState.previousScreen = prevId;
  }
  appState.currentScreen = targetId;
  if (MAIN_TABS.has(targetId)) {
    appState.lastMainTab = targetId;
  }
  if (targetId !== '30:1426') {
    appState.settingsOpen = false;
  }

  if (syncUrl) {
    const desiredHash = `#${targetId}`;
    if (decodeURIComponent(window.location.hash) !== desiredHash) {
      history.replaceState(null, '', desiredHash);
    }
  }

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hasNavGlide = typeof appState.navGlideFromX === 'number';
  if (instant || hasNavGlide || reduceMotion || typeof document.startViewTransition !== 'function') {
    mountScreen(targetId);
    return;
  }

  const transition = document.startViewTransition(() => {
    mountScreen(targetId);
  });
  transition.finished.catch(() => {
    // Ignore aborted transitions during rapid navigation
  });
}

function handleKeydown(event) {
  const active = document.activeElement;
  if (
    active &&
    (active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.isContentEditable)
  ) {
    return;
  }

  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    const idx = SCREEN_ORDER.indexOf(appState.currentScreen);
    if (idx === -1) return;
    const nextIdx =
      event.key === 'ArrowRight'
        ? Math.min(SCREEN_ORDER.length - 1, idx + 1)
        : Math.max(0, idx - 1);
    if (nextIdx !== idx) {
      event.preventDefault();
      navigateTo(SCREEN_ORDER[nextIdx], { instant: true });
    }
  }
}

function init() {
  viewportEl = document.getElementById('viewport');
  if (!viewportEl) return;

  const initialId = getScreenIdFromLocation();
  navigateTo(initialId, { instant: true, syncUrl: true });

  window.addEventListener('hashchange', () => {
    const hashId = getScreenIdFromLocation();
    if (hashId !== appState.currentScreen) {
      navigateTo(hashId, { instant: true, syncUrl: false });
    }
  });

  window.addEventListener('keydown', handleKeydown);

  window.__aperdex = {
    navigateTo,
    getAppState,
    SCREEN_ORDER,
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

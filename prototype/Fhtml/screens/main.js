/**
 * Aperdex High-Fidelity Prototype — Main Screens (`主页面` 195:1812)
 * Implements all 7 Figma screens with 100% photo-grounded data:
 * - Real Vision-cropped face avatars (`face_p0.jpg`..`face_p10.jpg`) matched to true
 *   co-occurrence orbital clusters in `人物` (`30:1353`) and `搜索` (`29:751`).
 * - Real collection filtering across person taps, archive subsets, and local keyword/OCR search.
 * - Live-synced location/time pill, photo-grounded face cluster in `搜索交互组件`, and real
 *   filename/fileSizeLabel/thumbnail in `4 详情` (`186:662`).
 * - Strict `border-radius: 0px` on all sharp photos & filmstrips; zero invented UI elements.
 */

export const MAIN_SCREEN_IDS = [
  '4:3',
  '30:1353',
  '30:1426',
  '29:751',
  '195:1643',
  '186:417',
  '186:662',
  '208:2283',
];

/* Exact Figma `4:3` `photos` (`26:390`, container offset y = -57) 9 sharp tiles */
const RECENT_TILES = [
  { id: '26:387', left: 0, top: 0, w: 200, h: 198, photoIndex: 0 },
  { id: '26:386', left: 202, top: 57, w: 200, h: 238, photoIndex: 1 },
  { id: '26:385', left: 0, top: 200, w: 200, h: 89, photoIndex: 2 },
  { id: '26:378', left: 0, top: 291, w: 200, h: 249, photoIndex: 3 },
  { id: '26:379', left: 202, top: 297, w: 200, h: 147, photoIndex: 4 },
  { id: '26:383', left: 202, top: 446, w: 200, h: 239, photoIndex: 5 },
  { id: '26:384', left: 0, top: 542, w: 200, h: 235, photoIndex: 6 },
  { id: '26:389', left: 202, top: 687, w: 200, h: 249, photoIndex: 7 },
  { id: '26:388', left: 0, top: 779, w: 200, h: 277, photoIndex: 8 },
];

/* Exact Figma `30:1353` `人物关系展示canvas` (`96:239`, offset x = -45, y = 90)
 * Common solar center of all 3 concentric orbit rings: (245.5, 355.5)
 * - Sun (用户本人): 96:215 stationary at center (245.5, 355.5)
 * - Planets (朋友): revolve smoothly along their concentric orbit trajectories
 * - Satellites (朋友的朋友): revolve smoothly around their parent planet's moving center
 */
const PEOPLE_ORBIT_CENTER = { x: 245.5, y: 355.5 };

const PEOPLE_RINGS = [
  { id: '96:221', left: 0, top: 109, size: 492, dashed: false },
  { id: '96:218', left: 76, top: 186, size: 339, dashed: true },
  { id: '96:216', left: 156, top: 266, size: 179, dashed: false },
];

const PEOPLE_NODES = [
  // Center sun — 用户本人 (stationary at solar center 245.5, 355.5)
  { id: '96:215', left: 210, top: 320, size: 71, orbitKind: 'sun' },

  // Ring 1 (r = 89.5px) — Planet 1 + 1 Satellite (friend of friend)
  {
    id: '96:217',
    left: 275,
    top: 264,
    size: 48,
    orbitKind: 'planet',
    orbitRadius: 89.5,
    startAngle: Math.atan2(-67.5, 53.5),
    periodSec: 34,
  },
  {
    id: '96:220',
    left: 323,
    top: 295,
    size: 25,
    orbitKind: 'satellite',
    parentId: '96:217',
    orbitRadius: 39.0,
    startAngle: Math.atan2(19.5, 36.5),
    periodSec: 12,
  },

  // Ring 2 (r = 169.5px) — Planet 2 + 2 resonant Satellites (locked 143.4° apart, zero overlap)
  {
    id: '96:219',
    left: 323,
    top: 463,
    size: 52,
    orbitKind: 'planet',
    orbitRadius: 169.5,
    startAngle: Math.atan2(133.5, 103.5),
    periodSec: 54,
  },
  {
    id: '96:231',
    left: 377,
    top: 466,
    size: 26,
    orbitKind: 'satellite',
    parentId: '96:219',
    orbitRadius: 42.2,
    startAngle: Math.atan2(-10, 41),
    periodSec: 15,
  },
  {
    id: '96:230',
    left: 305,
    top: 510,
    size: 29,
    orbitKind: 'satellite',
    parentId: '96:219',
    orbitRadius: 46.2,
    startAngle: Math.atan2(35.5, -29.5),
    periodSec: 15,
  },

  // Ring 3 (r = 246px) — Planet 3
  {
    id: '96:222',
    left: 196,
    top: 76,
    size: 67,
    orbitKind: 'planet',
    orbitRadius: 246,
    startAngle: Math.atan2(-246, -16),
    periodSec: 76,
  },

  // Outer 4th orbital belt (shared angular period = 115s, preserving spacing with zero collisions)
  {
    id: '96:229',
    left: 67,
    top: 20,
    size: 56,
    orbitKind: 'planet',
    orbitRadius: Math.hypot(-150.5, -307.5),
    startAngle: Math.atan2(-307.5, -150.5),
    periodSec: 115,
  },
  {
    id: '96:228',
    left: 357,
    top: 0,
    size: 50,
    orbitKind: 'planet',
    orbitRadius: Math.hypot(136.5, -330.5),
    startAngle: Math.atan2(-330.5, 136.5),
    periodSec: 115,
  },
  {
    id: '96:226',
    left: 88,
    top: 638,
    size: 49,
    orbitKind: 'planet',
    orbitRadius: Math.hypot(-133, 307),
    startAngle: Math.atan2(307, -133),
    periodSec: 115,
  },
  {
    id: '96:227',
    left: 387,
    top: 638,
    size: 47,
    orbitKind: 'planet',
    orbitRadius: Math.hypot(165, 306),
    startAngle: Math.atan2(306, 165),
    periodSec: 115,
  },
];

/* Exact Figma `30:1426` 2×2 `归档单元` coordinates */
const ORGANIZE_CARDS = [
  { id: '77:1982', left: 16, top: 197, label: 'Logos' },
  { id: '77:1990', left: 197, top: 197, label: 'Logos' },
  { id: '77:1998', left: 16, top: 492, label: 'Logos' },
  { id: '77:2006', left: 197, top: 492, label: 'Logos' },
];

/* Exact Figma `195:1651` sharp filmstrip tile base widths (`h=57`; active expands to `w=48`) */
const FILMSTRIP_BASE_WIDTHS = [35, 37, 36, 35, 36, 36, 36, 35, 35, 35, 35];

function createScreenRoot(screenId, modifierClass) {
  const section = document.createElement('section');
  section.className = `screen ${modifierClass}`;
  section.dataset.screenId = screenId;
  return section;
}

function createHeaderTitle(text) {
  const h1 = document.createElement('h1');
  h1.className = 'screen-header-title';
  h1.textContent = text;
  return h1;
}

function createPhotoImg(photo, className = 'photo-cover sharp') {
  const img = document.createElement('img');
  img.className = className;
  img.src = photo.src;
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  if (photo.width) img.width = photo.width;
  if (photo.height) img.height = photo.height;
  if (photo.objectPosition) {
    img.style.objectPosition = photo.objectPosition;
  }
  return img;
}

function createArchiveCard(label, cover, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cover ? 'archive-card archive-card--has-photo' : 'archive-card';
  if (cover) {
    btn.appendChild(createPhotoImg(cover, 'archive-card__media'));
  }
  const labelEl = document.createElement('span');
  labelEl.className = 'archive-card__label';
  labelEl.textContent = label;
  btn.appendChild(labelEl);
  if (onClick) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
  }
  return btn;
}

function resolveActiveCollection(ctx) {
  const total = ctx.photos.GALLERY_PHOTOS.length;
  const deleted = ctx.state.deletedPhotoIndices || new Set();
  const raw = ctx.state.activeCollectionIndices;
  const valid = Array.isArray(raw)
    ? raw.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < total && !deleted.has(idx))
    : [];
  const allRemaining = ctx.photos.ALL_PHOTO_INDICES.filter((idx) => !deleted.has(idx));
  const fallbackPool = allRemaining.length > 0 ? allRemaining : [...ctx.photos.ALL_PHOTO_INDICES];
  const collection = valid.length > 0 ? valid : fallbackPool;

  const rawIdx = ctx.state.activePhotoIndex;
  const safeIdx =
    Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < total && !deleted.has(rawIdx)
      ? rawIdx
      : collection[0];
  const activePhotoIndex = collection.includes(safeIdx) ? safeIdx : collection[0];
  ctx.state.activePhotoIndex = activePhotoIndex;

  return { collection, activePhotoIndex };
}

function createFilmstrip({
  photos,
  collectionIndices,
  activePhotoIndex = 0,
  interactive = true,
  onSelect = null,
} = {}) {
  const strip = document.createElement('div');
  strip.className = interactive
    ? 'detail-filmstrip sharp'
    : 'detail-filmstrip detail-filmstrip--passive sharp';
  if (interactive) {
    strip.setAttribute('role', 'listbox');
    strip.setAttribute('aria-label', '照片集');
  } else {
    strip.setAttribute('aria-hidden', 'true');
  }

  const slotPhotoIndices =
    Array.isArray(collectionIndices) && collectionIndices.length > 0
      ? [...collectionIndices]
      : [...photos.ALL_PHOTO_INDICES];

  const tiles = [];
  const activeSlotIdx = Math.max(0, slotPhotoIndices.indexOf(activePhotoIndex));

  slotPhotoIndices.forEach((photoIdx, slotIdx) => {
    const baseW = FILMSTRIP_BASE_WIDTHS[slotIdx % FILMSTRIP_BASE_WIDTHS.length];
    const photo = photos.getPhotoAt(photoIdx);
    const el = interactive
      ? document.createElement('button')
      : document.createElement('div');
    if (interactive) {
      el.type = 'button';
      el.setAttribute('role', 'option');
      el.setAttribute('aria-label', `照片 ${slotIdx + 1}`);
      el.setAttribute('aria-selected', slotIdx === activeSlotIdx ? 'true' : 'false');
    }
    el.className = slotIdx === activeSlotIdx
      ? 'detail-filmstrip__tile sharp is-active'
      : 'detail-filmstrip__tile sharp';
    el.style.width = `${baseW}px`;
    el.dataset.slotIndex = String(slotIdx);
    el.dataset.photoIndex = String(photoIdx);

    el.appendChild(createPhotoImg(photo, 'photo-cover sharp'));

    if (interactive && onSelect) {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelect(photoIdx, slotIdx);
      });
    }

    tiles.push(el);
    strip.appendChild(el);
  });

  function setActive(nextSlotIdx) {
    tiles.forEach((tile, idx) => {
      const isCurrent = idx === nextSlotIdx;
      tile.classList.toggle('is-active', isCurrent);
      if (interactive) {
        tile.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
      }
    });
  }

  return { el: strip, tiles, slotPhotoIndices, setActive };
}

function bindSheetDismissDrag(sheetEl, onDismiss) {
  let pointerId = null;
  let startY = 0;
  let currentDy = 0;

  const onPointerDown = (e) => {
    if (e.target.closest('button, input')) return;
    pointerId = e.pointerId;
    startY = e.clientY;
    currentDy = 0;
    sheetEl.classList.add('is-dragging');
    sheetEl.setPointerCapture?.(pointerId);
  };

  const onPointerMove = (e) => {
    if (pointerId !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - startY);
    currentDy = dy;
    sheetEl.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
  };

  const finish = (e) => {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    sheetEl.classList.remove('is-dragging');
    if (currentDy > 60) {
      sheetEl.style.transform = '';
      onDismiss();
    } else {
      sheetEl.style.transform = '';
    }
    currentDy = 0;
  };

  sheetEl.addEventListener('pointerdown', onPointerDown);
  sheetEl.addEventListener('pointermove', onPointerMove);
  sheetEl.addEventListener('pointerup', finish);
  sheetEl.addEventListener('pointercancel', finish);

  return () => {
    sheetEl.removeEventListener('pointerdown', onPointerDown);
    sheetEl.removeEventListener('pointermove', onPointerMove);
    sheetEl.removeEventListener('pointerup', finish);
    sheetEl.removeEventListener('pointercancel', finish);
  };
}

/* ==========================================================================
   1. Screen 4:3 — 最近
   ========================================================================== */

function renderRecent(container, ctx) {
  const screen = createScreenRoot('4:3', 'screen--recent');

  const scroll = document.createElement('div');
  scroll.className = 'recent-scroll sharp';

  const grid = document.createElement('div');
  grid.className = 'recent-photos sharp';

  const deleted = ctx.state.deletedPhotoIndices || new Set();
  const visiblePool = ctx.photos.ALL_PHOTO_INDICES.filter((idx) => !deleted.has(idx));
  const pool = visiblePool.length > 0 ? visiblePool : ctx.photos.ALL_PHOTO_INDICES;

  RECENT_TILES.forEach((tile, index) => {
    const resolvedPhotoIndex = pool[index % pool.length];
    const photo = ctx.photos.getPhotoAt(resolvedPhotoIndex);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'recent-tile sharp';
    btn.dataset.nodeId = tile.id;
    btn.dataset.photoIndex = String(resolvedPhotoIndex);
    btn.setAttribute('aria-label', `照片 ${index + 1}`);
    btn.style.left = `${tile.left}px`;
    btn.style.top = `${tile.top}px`;
    btn.style.width = `${tile.w}px`;
    btn.style.height = `${tile.h}px`;
    btn.appendChild(createPhotoImg(photo, 'photo-cover sharp'));
    btn.addEventListener('click', () => {
      ctx.state.activeCollectionIndices = [...pool];
      ctx.state.searchQuery = '';
      ctx.state.searchPillLabel = '';
      ctx.state.selectedPeople.clear();
      ctx.state.activePhotoIndex = resolvedPhotoIndex;
      ctx.navigateTo('195:1643');
    });
    grid.appendChild(btn);
  });

  scroll.appendChild(grid);
  screen.appendChild(scroll);

  const bleed = document.createElement('div');
  bleed.className = 'recent-top-bleed sharp';
  bleed.setAttribute('aria-hidden', 'true');
  screen.appendChild(bleed);

  screen.appendChild(createHeaderTitle('最近'));

  screen.appendChild(
    ctx.ui.createNavBar({
      activeTab: 'recent',
      left: 17,
      top: 788,
      searchLeft: 299,
    })
  );

  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);
}

/* ==========================================================================
   2. Screen 30:1353 — 人物
   ========================================================================== */

function renderPeople(container, ctx) {
  const screen = createScreenRoot('30:1353', 'screen--people');

  const canvas = document.createElement('div');
  canvas.className = 'people-canvas sharp';

  PEOPLE_RINGS.forEach((ring, ringIdx) => {
    const ringEl = document.createElement('div');
    ringEl.className = ring.dashed
      ? 'people-orbit-ring people-orbit-ring--dashed'
      : 'people-orbit-ring people-orbit-ring--solid';
    ringEl.setAttribute('aria-hidden', 'true');
    ringEl.style.left = `${ring.left}px`;
    ringEl.style.top = `${ring.top}px`;
    ringEl.style.width = `${ring.size}px`;
    ringEl.style.height = `${ring.size}px`;
    const makeOrbit = ctx.svgs?.createHandDrawnOrbitSvg;
    ringEl.innerHTML =
      typeof makeOrbit === 'function'
        ? makeOrbit(ring.size, { dashed: ring.dashed, seed: ringIdx + 1 })
        : `<svg width="${ring.size}" height="${ring.size}" viewBox="0 0 ${ring.size} ${ring.size}" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="${ring.size / 2}" cy="${ring.size / 2}" r="${ring.size / 2 - 1}" stroke="#B8B8B8" stroke-width="1.35"${ring.dashed ? ' stroke-dasharray="5 5"' : ''}/></svg>`;
    canvas.appendChild(ringEl);
  });

  const nodeEls = new Map();
  let hoveredCount = 0;

  PEOPLE_NODES.forEach((node, idx) => {
    const person = ctx.photos.getPersonByNodeId(node.id) || ctx.photos.getAvatarAt(idx);
    const btn = document.createElement('button');
    btn.type = 'button';
    const roleClass =
      node.orbitKind === 'sun'
        ? ' people-node--sun'
        : node.orbitKind === 'satellite'
          ? ' people-node--satellite'
          : ' people-node--planet';
    btn.className = `people-node${roleClass}`;
    btn.dataset.nodeId = node.id;
    btn.dataset.personId = person.id;
    btn.dataset.orbitKind = node.orbitKind;
    btn.setAttribute('aria-label', `人物 ${idx + 1}`);
    btn.style.width = `${node.size}px`;
    btn.style.height = `${node.size}px`;
    btn.appendChild(createPhotoImg(person, 'avatar-cover'));

    const onEnter = () => {
      hoveredCount += 1;
      speedScale = 0;
    };
    const onLeave = () => {
      hoveredCount = Math.max(0, hoveredCount - 1);
    };
    const onDown = (e) => {
      e.stopPropagation();
      speedScale = 0;
    };
    btn.addEventListener('pointerenter', onEnter);
    btn.addEventListener('pointerleave', onLeave);
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('focus', onEnter);
    btn.addEventListener('blur', onLeave);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const matches = ctx.photos.getPhotosForPerson(person.id);
      const deleted = ctx.state.deletedPhotoIndices || new Set();
    const aliveMatches = matches.filter((idx) => !deleted.has(idx));
    const aliveAll = ctx.photos.ALL_PHOTO_INDICES.filter((idx) => !deleted.has(idx));
    const collection =
      aliveMatches.length > 0
        ? aliveMatches
        : aliveAll.length > 0
          ? aliveAll
          : [...ctx.photos.ALL_PHOTO_INDICES];
      ctx.state.activeCollectionIndices = collection;
      ctx.state.activePhotoIndex = collection[0];
      ctx.state.searchQuery = '';
      ctx.state.searchPillLabel = '';
      ctx.state.selectedPeople.clear();
      ctx.navigateTo('195:1643');
    });

    nodeEls.set(node.id, { node, el: btn });
    canvas.appendChild(btn);
  });

  /* Real-time planetary & satellite orbital engine (upright faces, hover-pause, drag-to-spin) */
  const TWO_PI = Math.PI * 2;
  let elapsedSec = 0;
  let manualPhaseOffset = 0;
  let speedScale = 1;
  let lastTs = null;
  let rafId = 0;

  const updateOrbitPositions = () => {
    const centers = new Map();
    centers.set('96:215', { x: PEOPLE_ORBIT_CENTER.x, y: PEOPLE_ORBIT_CENTER.y });

    // Pass 1: Sun + Planets along their exact concentric circular orbits
    for (const node of PEOPLE_NODES) {
      if (node.orbitKind === 'sun') {
        const entry = nodeEls.get(node.id);
        const x = PEOPLE_ORBIT_CENTER.x - node.size / 2;
        const y = PEOPLE_ORBIT_CENTER.y - node.size / 2;
        entry.el.style.translate = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
      } else if (node.orbitKind === 'planet') {
        const omega = TWO_PI / node.periodSec;
        const angle = node.startAngle + elapsedSec * omega + manualPhaseOffset * (34 / node.periodSec);
        const cx = PEOPLE_ORBIT_CENTER.x + Math.cos(angle) * node.orbitRadius;
        const cy = PEOPLE_ORBIT_CENTER.y + Math.sin(angle) * node.orbitRadius;
        centers.set(node.id, { x: cx, y: cy });
        const entry = nodeEls.get(node.id);
        const x = cx - node.size / 2;
        const y = cy - node.size / 2;
        entry.el.style.translate = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
      }
    }

    // Pass 2: Satellites revolving around their parent planet's live position
    for (const node of PEOPLE_NODES) {
      if (node.orbitKind !== 'satellite') continue;
      const parentCenter = centers.get(node.parentId) || PEOPLE_ORBIT_CENTER;
      const omega = TWO_PI / node.periodSec;
      const angle = node.startAngle + elapsedSec * omega + manualPhaseOffset * 1.6;
      const cx = parentCenter.x + Math.cos(angle) * node.orbitRadius;
      const cy = parentCenter.y + Math.sin(angle) * node.orbitRadius;
      const entry = nodeEls.get(node.id);
      const x = cx - node.size / 2;
      const y = cy - node.size / 2;
      entry.el.style.translate = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
    }
  };

  // Interactive canvas drag-to-spin around the solar center
  let dragPointerId = null;
  let lastPointerAngle = 0;

  const getCanvasAngle = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? rect.width / 492 : 1;
    const scaleY = rect.height > 0 ? rect.height / 687 : 1;
    const localX = (clientX - rect.left) / scaleX;
    const localY = (clientY - rect.top) / scaleY;
    return Math.atan2(localY - PEOPLE_ORBIT_CENTER.y, localX - PEOPLE_ORBIT_CENTER.x);
  };

  const onCanvasPointerDown = (e) => {
    if (e.target.closest('button')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragPointerId = e.pointerId;
    lastPointerAngle = getCanvasAngle(e.clientX, e.clientY);
    canvas.classList.add('is-dragging');
    canvas.setPointerCapture?.(dragPointerId);
  };

  const onCanvasPointerMove = (e) => {
    if (dragPointerId !== e.pointerId) return;
    const nextAngle = getCanvasAngle(e.clientX, e.clientY);
    let delta = nextAngle - lastPointerAngle;
    if (delta > Math.PI) delta -= TWO_PI;
    if (delta < -Math.PI) delta += TWO_PI;
    lastPointerAngle = nextAngle;
    manualPhaseOffset += delta;
    updateOrbitPositions();
  };

  const onCanvasPointerEnd = (e) => {
    if (dragPointerId !== e.pointerId) return;
    dragPointerId = null;
    canvas.classList.remove('is-dragging');
    try {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
  };

  canvas.addEventListener('pointerdown', onCanvasPointerDown);
  canvas.addEventListener('pointermove', onCanvasPointerMove);
  canvas.addEventListener('pointerup', onCanvasPointerEnd);
  canvas.addEventListener('pointercancel', onCanvasPointerEnd);

  // Place all 11 nodes at exact Figma initial coordinates on frame 0
  updateOrbitPositions();

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduceMotion) {
    const tick = (ts) => {
      if (lastTs === null) {
        lastTs = ts;
      }
      const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;

      const targetSpeed = hoveredCount > 0 || dragPointerId !== null ? 0 : 1;
      speedScale += (targetSpeed - speedScale) * Math.min(1, dt * 8);

      if (speedScale > 0.002) {
        elapsedSec += dt * speedScale;
        updateOrbitPositions();
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
  }

  screen.appendChild(canvas);
  screen.appendChild(createHeaderTitle('人物'));

  screen.appendChild(
    ctx.ui.createNavBar({
      activeTab: 'people',
      left: 16,
      top: 787,
      searchLeft: 299,
    })
  );

  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);

  return () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    canvas.removeEventListener('pointerdown', onCanvasPointerDown);
    canvas.removeEventListener('pointermove', onCanvasPointerMove);
    canvas.removeEventListener('pointerup', onCanvasPointerEnd);
    canvas.removeEventListener('pointercancel', onCanvasPointerEnd);
  };
}

/* ==========================================================================
   3. Screen 30:1426 — 整理 (+ Interactive Pull-up 设置 Sheet)
   ========================================================================== */

function renderOrganize(container, ctx) {
  const screen = createScreenRoot('30:1426', 'screen--organize');
  const cleanups = [];
  const covers = ctx.photos.ARCHIVE_COVERS.organize;

  ORGANIZE_CARDS.forEach((card, idx) => {
    const cover = covers[idx % covers.length];
    const cardEl = createArchiveCard(card.label, cover, () => {
      const subset =
        Array.isArray(cover.photoIndices) && cover.photoIndices.length > 0
          ? [...cover.photoIndices]
          : [...ctx.photos.ALL_PHOTO_INDICES];
      ctx.state.activeCollectionIndices = subset;
      ctx.state.activePhotoIndex = subset.includes(cover.photoIndex)
        ? cover.photoIndex
        : subset[0];
      ctx.state.searchQuery = '';
      ctx.state.searchPillLabel = '';
      ctx.state.selectedPeople.clear();
      ctx.navigateTo('195:1643');
    });
    cardEl.classList.add('organize-card');
    cardEl.style.left = `${card.left}px`;
    cardEl.style.top = `${card.top}px`;
    screen.appendChild(cardEl);
  });

  screen.appendChild(createHeaderTitle('整理'));

  const backdrop = document.createElement('div');
  backdrop.className = 'settings-backdrop sharp';
  backdrop.hidden = !ctx.state.settingsOpen;

  const sheet = document.createElement('div');
  sheet.className = 'sheet-frosted settings-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', '设置');
  sheet.hidden = !ctx.state.settingsOpen;
  sheet.innerHTML = `
    <div class="sheet-grabber" aria-hidden="true"></div>
    <h2 class="settings-sheet__title">设置</h2>
    <p class="settings-sheet__body">设置陈列</p>
  `;

  let closeTimer = null;

  const setSettingsOpen = (open) => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    ctx.state.settingsOpen = open;
    gearBtn.setAttribute('aria-expanded', open ? 'true' : 'false');

    if (open) {
      backdrop.hidden = false;
      sheet.hidden = false;
      sheet.classList.remove('is-closing');
      sheet.classList.remove('is-opening');
      void sheet.offsetHeight;
      sheet.classList.add('is-opening');
    } else {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      sheet.classList.remove('is-opening');
      if (reduced || sheet.hidden) {
        sheet.classList.remove('is-closing');
        sheet.hidden = true;
        backdrop.hidden = true;
      } else {
        sheet.classList.add('is-closing');
        closeTimer = setTimeout(() => {
          sheet.classList.remove('is-closing');
          sheet.hidden = true;
          backdrop.hidden = true;
          closeTimer = null;
        }, 280);
      }
    }
  };

  const gearBtn = ctx.ui.createBackButton({
    icon: 'config',
    left: 337,
    top: 57,
    ariaLabel: '设置',
    onClick: () => setSettingsOpen(!ctx.state.settingsOpen),
  });
  gearBtn.setAttribute('aria-expanded', ctx.state.settingsOpen ? 'true' : 'false');
  screen.appendChild(gearBtn);

  screen.appendChild(
    ctx.ui.createNavBar({
      activeTab: 'archive',
      left: 16,
      top: 788,
      searchLeft: 302,
    })
  );

  backdrop.addEventListener('click', () => setSettingsOpen(false));
  cleanups.push(bindSheetDismissDrag(sheet, () => setSettingsOpen(false)));

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && ctx.state.settingsOpen) {
      e.preventDefault();
      setSettingsOpen(false);
    }
  };
  window.addEventListener('keydown', onKeyDown);
  cleanups.push(() => {
    window.removeEventListener('keydown', onKeyDown);
    if (closeTimer) clearTimeout(closeTimer);
  });

  screen.appendChild(backdrop);
  screen.appendChild(sheet);
  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);

  return () => {
    cleanups.forEach((fn) => fn());
  };
}

/* ==========================================================================
   4. Screen 29:751 — 搜索
   ========================================================================== */

function renderSearch(container, ctx) {
  const screen = createScreenRoot('29:751', 'screen--search');

  screen.appendChild(createHeaderTitle('搜索'));

  /* Horizontal `推荐图片集` cards (real photo subsets) */
  const cardsRow = document.createElement('div');
  cardsRow.className = 'search-cards-row sharp';
  cardsRow.setAttribute('role', 'region');
  cardsRow.setAttribute('aria-label', '推荐图片集');

  const cardLabels = ['recommendation', 'Logos', 'Logos'];
  const searchCovers = ctx.photos.ARCHIVE_COVERS.search;
  cardLabels.forEach((label, idx) => {
    const cover = searchCovers[idx % searchCovers.length];
    const card = createArchiveCard(label, cover, () => {
      const subset =
        Array.isArray(cover.photoIndices) && cover.photoIndices.length > 0
          ? [...cover.photoIndices]
          : [...ctx.photos.ALL_PHOTO_INDICES];
      ctx.state.activeCollectionIndices = subset;
      ctx.state.activePhotoIndex = subset.includes(cover.photoIndex)
        ? cover.photoIndex
        : subset[0];
      ctx.state.searchQuery = '';
      ctx.state.searchPillLabel = '';
      ctx.state.selectedPeople.clear();
      ctx.navigateTo('195:1643');
    });
    cardsRow.appendChild(card);
  });
  screen.appendChild(cardsRow);

  /* Selectable circular avatars row (`推荐人物头像集`, top 6 real Vision-cropped people) */
  const avatarsRow = document.createElement('div');
  avatarsRow.className = 'search-avatars-row sharp';
  avatarsRow.setAttribute('role', 'group');
  avatarsRow.setAttribute('aria-label', '推荐人物');

  const recommended = ctx.photos.RECOMMENDED_PEOPLE;
  const recommendedIds = new Set(recommended.map((p) => p.id));
  for (const id of Array.from(ctx.state.selectedPeople)) {
    if (!recommendedIds.has(id)) {
      ctx.state.selectedPeople.delete(id);
    }
  }

  const avatarButtons = new Map();
  let autoSelfSelected = false;

  recommended.forEach((person, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-avatar';
    btn.dataset.personId = person.id;
    btn.setAttribute('aria-label', `人物 ${idx + 1}`);
    btn.setAttribute('aria-pressed', ctx.state.selectedPeople.has(person.id) ? 'true' : 'false');
    btn.appendChild(createPhotoImg(person, 'avatar-cover'));
    btn.addEventListener('click', () => {
      if (person.id === 'p0') {
        autoSelfSelected = false;
      }
      if (ctx.state.selectedPeople.has(person.id)) {
        ctx.state.selectedPeople.delete(person.id);
        btn.setAttribute('aria-pressed', 'false');
      } else {
        ctx.state.selectedPeople.add(person.id);
        btn.setAttribute('aria-pressed', 'true');
      }
    });
    avatarButtons.set(person.id, btn);
    avatarsRow.appendChild(btn);
  });
  screen.appendChild(avatarsRow);

  const getSelectedPersonIds = () =>
    Array.from(ctx.state.selectedPeople).filter((id) => recommendedIds.has(id));

  const executeRealSearch = (queryStr) => {
    const cleanQuery = String(queryStr || '').trim();
    const intent = ctx.photos.parseSearchIntent(cleanQuery);
    const manualPeople = getSelectedPersonIds();
    const personIds = Array.from(new Set([...manualPeople, ...intent.inferredPersonIds]));
    const effectiveQuery = intent.keywords.length > 0 ? intent.keywords.join(' ') : cleanQuery;

    let matches = ctx.photos.searchPhotos({ query: effectiveQuery, personIds });
    if (matches.length === 0 && intent.keywords.length > 1) {
      // Relax multi-keyword AND to the primary semantic keyword with the selected person(s)
      matches = ctx.photos.searchPhotos({ query: intent.keywords[0], personIds });
    }
    if (matches.length === 0 && effectiveQuery && personIds.length > 0) {
      matches = ctx.photos.searchPhotos({ query: effectiveQuery });
      if (matches.length > 0) {
        ctx.state.selectedPeople.clear();
      }
    }
    if (matches.length === 0 && personIds.length > 1) {
      const latestPair = personIds.slice(-2);
      matches = ctx.photos.searchPhotos({ personIds: latestPair });
      if (matches.length > 0) {
        ctx.state.selectedPeople.clear();
        latestPair.forEach((id) => ctx.state.selectedPeople.add(id));
      }
    }
    if (matches.length === 0 && personIds.length > 0) {
      const latestPersonId = personIds[personIds.length - 1];
      matches = ctx.photos.searchPhotos({ personIds: [latestPersonId] });
      if (matches.length > 0) {
        ctx.state.selectedPeople.clear();
        ctx.state.selectedPeople.add(latestPersonId);
      }
    }
    const deleted = ctx.state.deletedPhotoIndices || new Set();
    const aliveMatches = matches.filter((idx) => !deleted.has(idx));
    const aliveAll = ctx.photos.ALL_PHOTO_INDICES.filter((idx) => !deleted.has(idx));
    const collection =
      aliveMatches.length > 0
        ? aliveMatches
        : aliveAll.length > 0
          ? aliveAll
          : [...ctx.photos.ALL_PHOTO_INDICES];
    ctx.state.searchQuery = cleanQuery;
    ctx.state.searchPillLabel = intent.pillSummary || cleanQuery;
    ctx.state.activeCollectionIndices = collection;
    ctx.state.activePhotoIndex = collection[0];
    ctx.navigateTo('195:1643');
  };

  /* Search input pill with real-time inline spaced rectangular keyword pills (`[我] 在 [阳光] 下的 [自拍]`) */
  const searchRow = document.createElement('div');
  searchRow.className = 'search-bar-row sharp';

  const form = document.createElement('form');
  form.className = 'search-input-form sharp';

  const inputShell = document.createElement('div');
  inputShell.className = 'search-input-pill search-input-shell';

  const editor = document.createElement('div');
  editor.className = 'search-input-editor';
  editor.contentEditable = 'true';
  editor.setAttribute('role', 'textbox');
  editor.setAttribute('aria-label', '搜索');
  editor.setAttribute('aria-multiline', 'false');
  editor.setAttribute('spellcheck', 'false');
  editor.setAttribute('enterkeyhint', 'search');

  let prevPillKeys = new Set();
  let isComposing = false;

  const getEditorText = () =>
    (editor.textContent || '').replace(/[\r\n\u200B]/g, '');

  const getCaretOffset = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return getEditorText().length;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.endContainer)) return getEditorText().length;
    const pre = document.createRange();
    pre.selectNodeContents(editor);
    pre.setEnd(range.endContainer, range.endOffset);
    return pre.toString().replace(/[\r\n\u200B]/g, '').length;
  };

  const setCaretOffset = (targetOffset) => {
    const sel = window.getSelection();
    if (!sel) return;
    const totalLen = getEditorText().length;
    const clamped = Math.max(0, Math.min(totalLen, targetOffset));
    const range = document.createRange();

    if (clamped === 0) {
      range.setStart(editor, 0);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }

    let remaining = clamped;
    const children = Array.from(editor.childNodes);
    for (let idx = 0; idx < children.length; idx += 1) {
      const node = children[idx];
      const len = (node.textContent || '').length;
      if (node.nodeType === Node.TEXT_NODE) {
        if (remaining <= len) {
          range.setStart(node, remaining);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
        remaining -= len;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (remaining < len) {
          const textChild = node.firstChild;
          if (textChild && textChild.nodeType === Node.TEXT_NODE) {
            range.setStart(textChild, remaining);
          } else {
            range.setStart(node, 0);
          }
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
        if (remaining === len) {
          // Place caret OUTSIDE the pill span so the next typed character stays outside with clean gap!
          const nextNode = children[idx + 1];
          if (nextNode && nextNode.nodeType === Node.TEXT_NODE) {
            range.setStart(nextNode, 0);
          } else {
            range.setStart(editor, idx + 1);
          }
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          return;
        }
        remaining -= len;
      }
    }

    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const syncInlineKeywordPills = ({
    textOverride = null,
    animateNew = true,
    restoreCaret = true,
  } = {}) => {
    const rawText = textOverride !== null ? String(textOverride) : getEditorText();
    const cleanText = rawText.replace(/[\r\n\u200B]/g, '');
    const savedCaret = restoreCaret ? getCaretOffset() : cleanText.length;
    const intent = ctx.photos.parseSearchIntent(cleanText);
    const nextPillKeys = new Set();

    editor.replaceChildren();
    for (const seg of intent.segments) {
      if (seg.isPill) {
        const key = `${seg.start}:${seg.text}`;
        nextPillKeys.add(key);
        const span = document.createElement('span');
        const isFresh = animateNew && !prevPillKeys.has(key);
        const classes = ['search-token-pill'];
        if (seg.start === 0) classes.push('search-token-pill--leading');
        if (isFresh) classes.push('search-token-pill--fresh');
        span.className = classes.join(' ');
        span.dataset.tokenKind = seg.kind;
        span.dataset.tokenText = seg.text;
        span.textContent = seg.text;
        editor.appendChild(span);
      } else {
        editor.appendChild(document.createTextNode(seg.text));
      }
    }
    prevPillKeys = nextPillKeys;

    if (restoreCaret && document.activeElement === editor) {
      setCaretOffset(savedCaret);
      if (savedCaret >= cleanText.length) {
        editor.scrollLeft = editor.scrollWidth;
      }
    }

    // Live-sync `[我]` keyword extraction with 1st recommended person (`p0`)
    const selfBtn = avatarButtons.get('p0');
    if (selfBtn) {
      if (intent.hasSelf && !ctx.state.selectedPeople.has('p0')) {
        ctx.state.selectedPeople.add('p0');
        selfBtn.setAttribute('aria-pressed', 'true');
        autoSelfSelected = true;
      } else if (!intent.hasSelf && autoSelfSelected) {
        ctx.state.selectedPeople.delete('p0');
        selfBtn.setAttribute('aria-pressed', 'false');
        autoSelfSelected = false;
      }
    }
  };

  editor.addEventListener('compositionstart', () => {
    isComposing = true;
  });
  editor.addEventListener('compositionend', () => {
    isComposing = false;
    ctx.state.searchQuery = getEditorText();
    syncInlineKeywordPills({ animateNew: true, restoreCaret: true });
  });
  editor.addEventListener('input', () => {
    if (isComposing) return;
    ctx.state.searchQuery = getEditorText();
    syncInlineKeywordPills({ animateNew: true, restoreCaret: true });
  });
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const pasted = (e.clipboardData?.getData('text/plain') || '').replace(/[\r\n]+/g, ' ');
    const cur = getEditorText();
    const caret = getCaretOffset();
    const next = cur.slice(0, caret) + pasted + cur.slice(caret);
    ctx.state.searchQuery = next;
    syncInlineKeywordPills({ textOverride: next, animateNew: true, restoreCaret: false });
    setCaretOffset(caret + pasted.length);
  });
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !isComposing && !e.isComposing) {
      e.preventDefault();
      executeRealSearch(getEditorText());
    }
  });
  inputShell.addEventListener('click', (e) => {
    if (e.target === inputShell) {
      editor.focus();
      setCaretOffset(getEditorText().length);
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    executeRealSearch(getEditorText());
  });

  inputShell.appendChild(editor);
  form.appendChild(inputShell);
  searchRow.appendChild(form);

  syncInlineKeywordPills({
    textOverride: ctx.state.searchQuery || '',
    animateNew: false,
    restoreCaret: false,
  });

  searchRow.appendChild(
    ctx.ui.createBackButton({
      icon: 'back',
      left: 322,
      top: 0,
      ariaLabel: '返回',
      onClick: () => ctx.goBack(),
    })
  );
  screen.appendChild(searchRow);

  /* Sharp `输入法占位` block (border-radius: 0) */
  const ime = document.createElement('div');
  ime.className = 'search-ime-block sharp';
  ime.innerHTML = '<span class="search-ime-block__label">输入法</span>';
  ime.addEventListener('click', () => {
    editor.focus();
    setCaretOffset(getEditorText().length);
  });
  screen.appendChild(ime);

  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);
}

/* ==========================================================================
   5. Screen 195:1643 — 搜索/照片集
   ========================================================================== */

function renderDetail(container, ctx) {
  const screen = createScreenRoot('195:1643', 'screen--detail');

  const { collection, activePhotoIndex: initialPhotoIdx } = resolveActiveCollection(ctx);
  let activePhotoIdx = initialPhotoIdx;
  const initialPhoto = ctx.photos.getPhotoAt(activePhotoIdx);

  /* Top bar */
  screen.appendChild(
    ctx.ui.createBackButton({
      icon: 'back',
      left: 16,
      top: 57,
      ariaLabel: '返回',
      onClick: () => ctx.goBack(),
    })
  );

  let locationPill = ctx.ui.createLocationPill({
    photo: initialPhoto,
    top: 57,
  });
  screen.appendChild(locationPill);

  screen.appendChild(
    ctx.ui.createGlassButton({
      icon: 'archive',
      left: 338,
      top: 57,
      ariaLabel: '归档',
      onClick: () => ctx.navigateTo('30:1426'),
    })
  );

  /* Sharp `中轴照片` (402×594, border-radius: 0) with interactive zoom/pan & swipe-up */
  const heroFrame = document.createElement('div');
  heroFrame.className = 'detail-hero-frame sharp';
  heroFrame.setAttribute('role', 'img');
  heroFrame.setAttribute('aria-label', '照片');

  const heroSurface = document.createElement('div');
  heroSurface.className = 'detail-hero-surface sharp';
  const heroImg = createPhotoImg(initialPhoto, 'photo-cover sharp detail-hero-img');
  heroSurface.appendChild(heroImg);
  heroFrame.appendChild(heroSurface);
  screen.appendChild(heroFrame);

  /* Bottom bar (`底部栏`) — dynamically updates real faces when photo changes */
  const bottomBar = document.createElement('div');
  bottomBar.className = 'detail-bottom-bar sharp';

  bottomBar.appendChild(
    ctx.ui.createGlassButton({
      icon: 'share',
      left: 0,
      top: 0,
      ariaLabel: '分享',
      onClick: () => ctx.navigateTo('186:662'),
    })
  );

  const buildSearchPill = (photoIdx) =>
    ctx.ui.createSearchPill({
      keyword: ctx.state.searchPillLabel || ctx.state.searchQuery || '搜索关键词',
      avatars: ctx.photos.getPeopleInPhoto(photoIdx),
      top: 0,
      onClick: () => ctx.navigateTo('29:751'),
    });

  let searchPill = buildSearchPill(activePhotoIdx);
  bottomBar.appendChild(searchPill);

  /* Live drag-down trash target pill (`208:2177` 84×48 r=32 glass pill) revealed when dragging photo down */
  const trashPill = document.createElement('div');
  trashPill.className = 'detail-trash-pill';
  trashPill.setAttribute('aria-hidden', 'true');
  trashPill.innerHTML = ctx.svgs.delete;
  bottomBar.appendChild(trashPill);

  bottomBar.appendChild(
    ctx.ui.createGlassButton({
      icon: 'info',
      left: 321,
      top: 0,
      ariaLabel: '详情',
      onClick: () => ctx.navigateTo('186:417'),
    })
  );

  let scale = 1;
  let tx = 0;
  let ty = 0;

  const clampPan = (nextTx, nextTy, nextScale) => {
    const maxX = ((nextScale - 1) * 402) / 2;
    const maxY = ((nextScale - 1) * 594) / 2;
    return [
      Math.max(-maxX, Math.min(maxX, nextTx)),
      Math.max(-maxY, Math.min(maxY, nextTy)),
    ];
  };

  const applyHeroTransform = (previewDy = 0, previewScale = 1) => {
    heroFrame.classList.toggle('is-zoomed', scale > 1.01);
    if (scale <= 1.01 && previewDy === 0 && previewScale === 1) {
      heroSurface.style.transform = '';
      return;
    }
    const yOffset = scale <= 1.01 ? previewDy : ty;
    const effectiveScale = scale <= 1.01 ? previewScale : scale;
    heroSurface.style.transform = `translate3d(${tx}px, ${yOffset}px, 0) scale(${effectiveScale})`;
  };

  const syncActivePhotoUi = (photoIdx) => {
    const photo = ctx.photos.getPhotoAt(photoIdx);
    heroImg.src = photo.src;
    if (photo.width) heroImg.width = photo.width;
    if (photo.height) heroImg.height = photo.height;
    heroImg.style.objectPosition = photo.objectPosition || '50% 50%';

    const nextLocPill = ctx.ui.createLocationPill({ photo, top: 57 });
    locationPill.replaceWith(nextLocPill);
    locationPill = nextLocPill;

    const nextSearchPill = buildSearchPill(photoIdx);
    searchPill.replaceWith(nextSearchPill);
    searchPill = nextSearchPill;
  };

  const resetZoom = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    applyHeroTransform(0);
  };

  /* Sharp horizontal `照片集` filmstrip synced to activeCollectionIndices */
  const filmstrip = createFilmstrip({
    photos: ctx.photos,
    collectionIndices: collection,
    activePhotoIndex: activePhotoIdx,
    interactive: true,
    onSelect: (photoIdx, slotIdx) => selectSlot(slotIdx, photoIdx),
  });
  let activeSlotIdx = Math.max(0, filmstrip.slotPhotoIndices.indexOf(activePhotoIdx));

  const selectSlot = (nextSlotIdx, forcedPhotoIdx = null, { scrollIntoView = true } = {}) => {
    const clampedSlot = Math.max(0, Math.min(filmstrip.tiles.length - 1, nextSlotIdx));
    const nextPhotoIdx = forcedPhotoIdx ?? filmstrip.slotPhotoIndices[clampedSlot];
    activeSlotIdx = clampedSlot;
    activePhotoIdx = nextPhotoIdx;
    ctx.state.activePhotoIndex = nextPhotoIdx;
    filmstrip.setActive(clampedSlot);
    syncActivePhotoUi(nextPhotoIdx);
    resetZoom();
    if (scrollIntoView) {
      filmstrip.tiles[clampedSlot]?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
  };

  screen.appendChild(filmstrip.el);
  screen.appendChild(bottomBar);

  /* Pointer zoom, 2D pan, swipe-up -> 186:417, horizontal swipe -> next/prev */
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let startTx = 0;
  let startTy = 0;
  let moved = false;
  let lastTapTime = 0;

  const onPointerDown = (e) => {
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    startTx = tx;
    startTy = ty;
    moved = false;
    heroFrame.classList.add('is-dragging');
    heroFrame.setPointerCapture?.(pointerId);
  };

  const onPointerMove = (e) => {
    if (pointerId !== e.pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.hypot(dx, dy) > 6) {
      moved = true;
    }

    if (scale > 1.01) {
      [tx, ty] = clampPan(startTx + dx, startTy + dy, scale);
      applyHeroTransform(0);
    } else if (dy < 0 && Math.abs(dy) > Math.abs(dx)) {
      bottomBar.classList.remove('is-delete-drag', 'is-delete-armed');
      applyHeroTransform(Math.max(-96, dy * 0.45), 1);
    } else if (dy > 10 && Math.abs(dy) > Math.abs(dx)) {
      // Dragging photo DOWN morphs bottom pill into Trash icon (`唤醒删除模式` 208:1818)
      const previewY = Math.min(130, dy * 0.55);
      const shrink = 1 - Math.min(0.08, (dy / 220) * 0.08);
      bottomBar.classList.add('is-delete-drag');
      bottomBar.classList.toggle('is-delete-armed', dy > 60);
      applyHeroTransform(previewY, shrink);
    } else {
      bottomBar.classList.remove('is-delete-drag', 'is-delete-armed');
    }
  };

  const onPointerUp = (e) => {
    if (pointerId !== e.pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    pointerId = null;
    heroFrame.classList.remove('is-dragging');
    bottomBar.classList.remove('is-delete-drag', 'is-delete-armed');

    if (!moved) {
      const now = Date.now();
      const isDoubleTap = now - lastTapTime < 300;
      lastTapTime = now;
      if (isDoubleTap) {
        if (scale > 1.01) {
          resetZoom();
        } else {
          scale = 2;
          tx = 0;
          ty = 0;
          applyHeroTransform(0);
        }
      }
      return;
    }

    if (scale <= 1.01) {
      if (dy < -45 && Math.abs(dy) > Math.abs(dx)) {
        applyHeroTransform(0);
        ctx.navigateTo('186:417');
        return;
      }
      if (dy > 60 && Math.abs(dy) > Math.abs(dx)) {
        applyHeroTransform(0);
        ctx.navigateTo('208:2283');
        return;
      }
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        const step = dx < 0 ? 1 : -1;
        selectSlot(activeSlotIdx + step);
        return;
      }
      applyHeroTransform(0);
    }
  };

  const onWheel = (e) => {
    e.preventDefault();
    const delta = -e.deltaY * 0.004;
    const nextScale = Math.max(1, Math.min(2.8, scale + delta));
    scale = nextScale;
    if (scale <= 1.01) {
      resetZoom();
    } else {
      [tx, ty] = clampPan(tx, ty, scale);
      applyHeroTransform(0);
    }
  };

  heroFrame.addEventListener('pointerdown', onPointerDown);
  heroFrame.addEventListener('pointermove', onPointerMove);
  heroFrame.addEventListener('pointerup', onPointerUp);
  heroFrame.addEventListener('pointercancel', onPointerUp);
  heroFrame.addEventListener('wheel', onWheel, { passive: false });

  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);

  return () => {
    heroFrame.removeEventListener('pointerdown', onPointerDown);
    heroFrame.removeEventListener('pointermove', onPointerMove);
    heroFrame.removeEventListener('pointerup', onPointerUp);
    heroFrame.removeEventListener('pointercancel', onPointerUp);
    heroFrame.removeEventListener('wheel', onWheel);
  };
}

/* ==========================================================================
   6. Screen 186:417 — 上滑/点击详情
   ========================================================================== */

function renderDetailSheet(container, ctx) {
  const screen = createScreenRoot('186:417', 'screen--detail-sheet');
  const { collection, activePhotoIndex } = resolveActiveCollection(ctx);
  const currentPhoto = ctx.photos.getPhotoAt(activePhotoIndex);

  /* Pushed-up sharp `中轴照片` backdrop (y = -76) */
  const heroBackdrop = document.createElement('div');
  heroBackdrop.className = 'detail-sheet-backdrop sharp';
  heroBackdrop.appendChild(createPhotoImg(currentPhoto, 'photo-cover sharp'));
  heroBackdrop.addEventListener('click', () => ctx.navigateTo('195:1643'));
  screen.appendChild(heroBackdrop);

  /* Background filmstrip & bottom bar softly visible through frosted sheet glass */
  const passiveStrip = createFilmstrip({
    photos: ctx.photos,
    collectionIndices: collection,
    activePhotoIndex,
    interactive: false,
  });
  screen.appendChild(passiveStrip.el);

  const passiveBottomBar = document.createElement('div');
  passiveBottomBar.className = 'detail-bottom-bar detail-bottom-bar--passive sharp';
  passiveBottomBar.setAttribute('aria-hidden', 'true');
  passiveBottomBar.appendChild(
    ctx.ui.createGlassButton({ icon: 'share', left: 0, top: 0, ariaLabel: '分享' })
  );
  passiveBottomBar.appendChild(
    ctx.ui.createSearchPill({
      keyword: ctx.state.searchPillLabel || ctx.state.searchQuery || '搜索关键词',
      avatars: ctx.photos.getPeopleInPhoto(activePhotoIndex),
      top: 0,
    })
  );
  passiveBottomBar.appendChild(
    ctx.ui.createGlassButton({ icon: 'info', left: 321, top: 0, ariaLabel: '详情' })
  );
  screen.appendChild(passiveBottomBar);

  /* Top controls (location pill is pushed off-screen above viewport in Figma 186:417) */
  screen.appendChild(
    ctx.ui.createBackButton({
      icon: 'back',
      left: 16,
      top: 57,
      ariaLabel: '返回',
      onClick: () => ctx.navigateTo('195:1643'),
    })
  );

  screen.appendChild(
    ctx.ui.createGlassButton({
      icon: 'archive',
      left: 338,
      top: 57,
      ariaLabel: '归档',
      onClick: () => ctx.navigateTo('30:1426'),
    })
  );

  /* Frosted pull-up `详细详情页` sheet (top-only 30px corners, exact Figma text) */
  const sheet = document.createElement('div');
  sheet.className = 'sheet-frosted detail-info-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', '详情');
  sheet.innerHTML = `
    <h2 class="detail-info-sheet__title">详情</h2>
    <p class="detail-info-sheet__body">照片基本信息陈列</p>
  `;
  screen.appendChild(sheet);

  const unbindDrag = bindSheetDismissDrag(sheet, () => ctx.navigateTo('195:1643'));
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      ctx.navigateTo('195:1643');
    }
  };
  window.addEventListener('keydown', onKeyDown);

  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);

  return () => {
    unbindDrag();
    window.removeEventListener('keydown', onKeyDown);
  };
}

/* ==========================================================================
   7. Screen 186:662 — 4 详情 (iOS Native Share Sheet)
   ========================================================================== */

function renderDetailShare(container, ctx) {
  const screen = createScreenRoot('186:662', 'screen--detail-share');
  const { collection, activePhotoIndex } = resolveActiveCollection(ctx);
  const currentPhoto = ctx.photos.getPhotoAt(activePhotoIndex);

  /* Top bar */
  screen.appendChild(
    ctx.ui.createBackButton({
      icon: 'back',
      left: 16,
      top: 57,
      ariaLabel: '返回',
      onClick: () => ctx.navigateTo('195:1643'),
    })
  );

  screen.appendChild(
    ctx.ui.createLocationPill({
      photo: currentPhoto,
      top: 57,
    })
  );

  screen.appendChild(
    ctx.ui.createGlassButton({
      icon: 'archive',
      left: 338,
      top: 57,
      ariaLabel: '归档',
      onClick: () => ctx.navigateTo('30:1426'),
    })
  );

  /* Sharp hero backdrop behind share sheet (tap to dismiss) */
  const heroBackdrop = document.createElement('div');
  heroBackdrop.className = 'share-hero-backdrop sharp';
  heroBackdrop.appendChild(createPhotoImg(currentPhoto, 'photo-cover sharp'));
  heroBackdrop.addEventListener('click', () => ctx.navigateTo('195:1643'));
  screen.appendChild(heroBackdrop);

  /* Background filmstrip & bottom bar underneath share sheet (matches Figma 186:662 tree) */
  const passiveStrip = createFilmstrip({
    photos: ctx.photos,
    collectionIndices: collection,
    activePhotoIndex,
    interactive: false,
  });
  screen.appendChild(passiveStrip.el);

  const passiveBottomBar = document.createElement('div');
  passiveBottomBar.className = 'detail-bottom-bar detail-bottom-bar--passive sharp';
  passiveBottomBar.setAttribute('aria-hidden', 'true');
  passiveBottomBar.appendChild(
    ctx.ui.createGlassButton({ icon: 'share', left: 0, top: 0, ariaLabel: '分享' })
  );
  passiveBottomBar.appendChild(
    ctx.ui.createSearchPill({
      keyword: ctx.state.searchPillLabel || ctx.state.searchQuery || '搜索关键词',
      avatars: ctx.photos.getPeopleInPhoto(activePhotoIndex),
      top: 0,
    })
  );
  passiveBottomBar.appendChild(
    ctx.ui.createGlassButton({ icon: 'info', left: 321, top: 0, ariaLabel: '详情' })
  );
  screen.appendChild(passiveBottomBar);

  /* Exact `iOS Native Share Sheet` (`186:702`) */
  const sheet = document.createElement('div');
  sheet.className = 'share-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', '分享');

  const dismiss = () => ctx.navigateTo('195:1643');

  /* Media Preview Header with REAL filename, REAL fileSizeLabel & synced 52×52 r=10px thumbnail */
  const header = document.createElement('div');
  header.className = 'share-sheet__header sharp';

  const thumb = document.createElement('div');
  thumb.className = 'share-sheet__thumb';
  thumb.appendChild(createPhotoImg(currentPhoto, 'share-sheet__thumb-img'));
  header.appendChild(thumb);

  const meta = document.createElement('div');
  meta.className = 'share-sheet__meta';
  const nameEl = document.createElement('span');
  nameEl.className = 'share-sheet__filename';
  nameEl.textContent = currentPhoto.filename;
  const sizeEl = document.createElement('span');
  sizeEl.className = 'share-sheet__filesize';
  sizeEl.textContent = currentPhoto.fileSizeLabel;
  meta.append(nameEl, sizeEl);
  header.appendChild(meta);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'share-sheet__close';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.innerHTML = ctx.svgs.shareClose;
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dismiss();
  });
  header.appendChild(closeBtn);
  sheet.appendChild(header);

  const div1 = document.createElement('div');
  div1.className = 'share-sheet__divider sharp';
  sheet.appendChild(div1);

  /* AirDrop & People Row */
  const contactsRow = document.createElement('div');
  contactsRow.className = 'share-sheet__row sharp';

  const contacts = [
    { label: 'MacBook', icon: ctx.svgs.shareMacbook, device: true },
    { label: '林清', icon: ctx.svgs.sharePerson, device: false },
    { label: '周远', icon: ctx.svgs.sharePerson, device: false },
    { label: '陈禾', icon: ctx.svgs.sharePerson, device: false },
  ];

  for (const item of contacts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'share-contact';
    btn.innerHTML = `
      <span class="share-contact__avatar${item.device ? ' share-contact__avatar--device' : ''}">${item.icon}</span>
      <span class="share-contact__label">${item.label}</span>
    `;
    btn.addEventListener('click', dismiss);
    contactsRow.appendChild(btn);
  }
  sheet.appendChild(contactsRow);

  const div2 = document.createElement('div');
  div2.className = 'share-sheet__divider sharp';
  sheet.appendChild(div2);

  /* App Icons Row */
  const appsRow = document.createElement('div');
  appsRow.className = 'share-sheet__row sharp';

  const apps = [
    { label: 'AirDrop', icon: ctx.svgs.shareAirdrop },
    { label: '信息', icon: ctx.svgs.shareMessages },
    { label: '微信', icon: ctx.svgs.shareWechat },
    { label: 'Mail', icon: ctx.svgs.shareMail },
  ];

  for (const app of apps) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'share-app';
    btn.innerHTML = `
      <span class="share-app__icon">${app.icon}</span>
      <span class="share-app__label">${app.label}</span>
    `;
    btn.addEventListener('click', dismiss);
    appsRow.appendChild(btn);
  }
  sheet.appendChild(appsRow);

  /* Native Actions Group */
  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'share-actions';

  const actions = [
    { label: '存储图像', icon: ctx.svgs.shareSaveImage },
    { label: '拷贝图像', icon: ctx.svgs.shareCopyImage },
    { label: '添加到相簿', icon: ctx.svgs.shareAddAlbum },
  ];

  actions.forEach((act, idx) => {
    if (idx > 0) {
      const rowDiv = document.createElement('div');
      rowDiv.className = 'share-actions__divider sharp';
      actionsGroup.appendChild(rowDiv);
    }
    const rowBtn = document.createElement('button');
    rowBtn.type = 'button';
    rowBtn.className = 'share-actions__row sharp';
    rowBtn.innerHTML = `
      <span class="share-actions__label">${act.label}</span>
      <span class="share-actions__icon">${act.icon}</span>
    `;
    rowBtn.addEventListener('click', dismiss);
    actionsGroup.appendChild(rowBtn);
  });

  sheet.appendChild(actionsGroup);
  screen.appendChild(sheet);

  const unbindDrag = bindSheetDismissDrag(sheet, dismiss);
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      dismiss();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  screen.appendChild(ctx.ui.createStatusBar());
  container.appendChild(screen);

  return () => {
    unbindDrag();
    window.removeEventListener('keydown', onKeyDown);
  };
}

/* ==========================================================================
   8. Screen 208:2283 — 删除模式 (Interactive Swipe-Left Delete / Swipe-Right Like)
   ========================================================================== */

function renderDeleteMode(container, ctx) {
  const screen = createScreenRoot('208:2283', 'screen--delete-mode');
  const { collection, activePhotoIndex } = resolveActiveCollection(ctx);

  // Rotate collection so the active photo starts cleanly at Card 1 (top of vertical feed)
  const startPos = Math.max(0, collection.indexOf(activePhotoIndex));
  const orderedIndices = [
    ...collection.slice(startPos),
    ...collection.slice(0, startPos),
  ];

  const feed = document.createElement('div');
  feed.className = 'delete-feed sharp';
  feed.setAttribute('aria-label', '删除模式照片列表');

  let currentTopPhotoIdx = orderedIndices[0];

  const bottomBar = document.createElement('div');
  bottomBar.className = 'delete-bottom-bar sharp';

  const buildSearchPill = (photoIdx) =>
    ctx.ui.createSearchPill({
      keyword: ctx.state.searchPillLabel || ctx.state.searchQuery || '搜索关键词',
      avatars: ctx.photos.getPeopleInPhoto(photoIdx),
      top: 0,
      onClick: () => ctx.navigateTo('29:751'),
    });

  let searchPill = buildSearchPill(currentTopPhotoIdx);

  const syncPill = (photoIdx) => {
    if (photoIdx === currentTopPhotoIdx) return;
    currentTopPhotoIdx = photoIdx;
    ctx.state.activePhotoIndex = photoIdx;
    const nextPill = buildSearchPill(photoIdx);
    searchPill.replaceWith(nextPill);
    searchPill = nextPill;
  };

  const getTopVisiblePair = () => {
    const slots = Array.from(feed.querySelectorAll('.delete-card-slot:not(.is-collapsing)'));
    const topSlot =
      slots.find((s) => s.offsetTop + s.offsetHeight - 160 >= feed.scrollTop) || slots[0];
    return topSlot
      ? { slot: topSlot, card: topSlot.querySelector('.delete-card'), photoIdx: Number(topSlot.dataset.photoIndex) }
      : null;
  };

  const actOnCard = (slot, card, photoIdx, direction) => {
    if (slot.dataset.busy === '1') return;
    slot.dataset.busy = '1';
    feed.classList.add('has-interacted');

    if (direction === 'delete') {
      ctx.state.deletedPhotoIndices.add(photoIdx);
      ctx.state.activeCollectionIndices = ctx.state.activeCollectionIndices.filter(
        (id) => id !== photoIdx
      );
      card.classList.add('is-deleting');
      window.setTimeout(() => {
        slot.classList.add('is-collapsing');
        window.setTimeout(() => {
          slot.remove();
          const next = getTopVisiblePair();
          if (next) {
            syncPill(next.photoIdx);
          } else {
            // All items in this subset were triaged -> return cleanly to gallery/detail
            ctx.navigateTo('195:1643');
          }
        }, 280);
      }, 180);
    } else {
      ctx.state.likedPhotoIndices.add(photoIdx);
      card.classList.add('is-liking');
      window.setTimeout(() => {
        card.classList.remove('is-liking');
        card.style.transform = '';
        card.style.opacity = '';
        slot.dataset.busy = '0';
        const nextSlot = slot.nextElementSibling;
        if (nextSlot && !nextSlot.classList.contains('is-collapsing')) {
          feed.scrollTo({ top: nextSlot.offsetTop - 110, behavior: 'smooth' });
          syncPill(Number(nextSlot.dataset.photoIndex));
        }
      }, 240);
    }
  };

  orderedIndices.forEach((photoIdx, slotPos) => {
    const photo = ctx.photos.getPhotoAt(photoIdx);
    const slot = document.createElement('div');
    slot.className = 'delete-card-slot sharp';
    slot.dataset.photoIndex = String(photoIdx);

    const card = document.createElement('div');
    card.className = 'delete-card sharp';
    card.dataset.photoIndex = String(photoIdx);
    card.appendChild(createPhotoImg(photo, 'photo-cover sharp'));

    if (slotPos === 0) {
      const cue = document.createElement('div');
      cue.className = 'delete-cue';
      cue.innerHTML = `<span class="delete-cue__text delete-cue__text--left">Swipe left to delete</span>`;
      const arrow = document.createElement('div');
      arrow.className = 'delete-cue__arrow';
      arrow.style.left = `${ctx.svgs.deleteSwipeLeftArrow.x}px`;
      arrow.style.top = `${ctx.svgs.deleteSwipeLeftArrow.y}px`;
      arrow.style.width = `${ctx.svgs.deleteSwipeLeftArrow.w}px`;
      arrow.style.height = `${ctx.svgs.deleteSwipeLeftArrow.h}px`;
      arrow.innerHTML = ctx.svgs.deleteSwipeLeftArrow.svg;
      cue.appendChild(arrow);
      card.appendChild(cue);
    } else if (slotPos === 1) {
      const cue = document.createElement('div');
      cue.className = 'delete-cue';
      cue.innerHTML = `<span class="delete-cue__text delete-cue__text--right">Swipe right to add like</span>`;
      const arrow = document.createElement('div');
      arrow.className = 'delete-cue__arrow';
      arrow.style.left = `${ctx.svgs.deleteSwipeRightArrow.x}px`;
      arrow.style.top = `${ctx.svgs.deleteSwipeRightArrow.y}px`;
      arrow.style.width = `${ctx.svgs.deleteSwipeRightArrow.w}px`;
      arrow.style.height = `${ctx.svgs.deleteSwipeRightArrow.h}px`;
      arrow.innerHTML = ctx.svgs.deleteSwipeRightArrow.svg;
      cue.appendChild(arrow);
      card.appendChild(cue);
    }

    let pid = null;
    let sx = 0;
    let sy = 0;
    let dx = 0;
    let lockedHorizontal = false;

    card.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      pid = e.pointerId;
      sx = e.clientX;
      sy = e.clientY;
      dx = 0;
      lockedHorizontal = false;
    });

    card.addEventListener('pointermove', (e) => {
      if (pid !== e.pointerId) return;
      const mx = e.clientX - sx;
      const my = e.clientY - sy;
      if (!lockedHorizontal) {
        if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.2) {
          lockedHorizontal = true;
          card.classList.add('is-dragging');
          card.setPointerCapture?.(pid);
        } else if (Math.abs(my) > 12) {
          pid = null;
          return;
        } else {
          return;
        }
      }
      dx = mx;
      card.style.transform = `translate3d(${dx.toFixed(1)}px, 0, 0) rotate(${(dx * 0.022).toFixed(2)}deg)`;
      card.style.opacity = String(Math.max(0.45, 1 - Math.abs(dx) / 520));
    });

    const finishSwipe = (e) => {
      if (pid !== e.pointerId) return;
      pid = null;
      card.classList.remove('is-dragging');
      if (lockedHorizontal && dx < -80) {
        actOnCard(slot, card, photoIdx, 'delete');
      } else if (lockedHorizontal && dx > 80) {
        actOnCard(slot, card, photoIdx, 'like');
      } else {
        card.style.transform = '';
        card.style.opacity = '';
      }
      dx = 0;
      lockedHorizontal = false;
    };

    card.addEventListener('pointerup', finishSwipe);
    card.addEventListener('pointercancel', finishSwipe);

    slot.appendChild(card);
    feed.appendChild(slot);
  });

  const onFeedScroll = () => {
    const top = getTopVisiblePair();
    if (top) syncPill(top.photoIdx);
  };
  feed.addEventListener('scroll', onFeedScroll, { passive: true });

  bottomBar.appendChild(
    ctx.ui.createBackButton({
      icon: 'close',
      left: 0,
      top: 0,
      ariaLabel: '删除',
      onClick: () => {
        const pair = getTopVisiblePair();
        if (pair) actOnCard(pair.slot, pair.card, pair.photoIdx, 'delete');
      },
    })
  );
  bottomBar.appendChild(searchPill);
  bottomBar.appendChild(
    ctx.ui.createBackButton({
      icon: 'check',
      left: 322,
      top: 0,
      ariaLabel: '喜欢',
      onClick: () => {
        const pair = getTopVisiblePair();
        if (pair) actOnCard(pair.slot, pair.card, pair.photoIdx, 'like');
      },
    })
  );

  const backBtn = ctx.ui.createBackButton({
    icon: 'back',
    left: 19,
    top: 55,
    ariaLabel: '返回',
    onClick: () => ctx.navigateTo('195:1643'),
  });

  screen.append(feed, backBtn, bottomBar, ctx.ui.createStatusBar());
  container.appendChild(screen);

  return () => {
    feed.removeEventListener('scroll', onFeedScroll);
  };
}

/* ==========================================================================
   Public Entrypoint
   ========================================================================== */

export function renderMainScreens(screenId, container, ctx) {
  switch (screenId) {
    case '4:3':
      return renderRecent(container, ctx);
    case '30:1353':
      return renderPeople(container, ctx);
    case '30:1426':
      return renderOrganize(container, ctx);
    case '29:751':
      return renderSearch(container, ctx);
    case '195:1643':
      return renderDetail(container, ctx);
    case '186:417':
      return renderDetailSheet(container, ctx);
    case '186:662':
      return renderDetailShare(container, ctx);
    case '208:2283':
      return renderDeleteMode(container, ctx);
    default:
      return renderRecent(container, ctx);
  }
}

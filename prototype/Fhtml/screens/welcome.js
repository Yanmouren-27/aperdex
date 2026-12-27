/**
 * Aperdex Prototype — Welcome 引导 (186:1379) Screens (8 Screens)
 *
 * Exports:
 * - WELCOME_SCREEN_IDS
 * - renderWelcomeScreens(screenId, container, ctx)
 *
 * STRICT MANDATES:
 * 1. Zero invented text, icons, buttons, badges, or overlays beyond Figma `186:1379`.
 * 2. Strict corner-radius fidelity matching `all_screens_tree.json` & `html_spec.json`.
 */

export const WELCOME_SCREEN_IDS = [
  '184:177',
  '186:875',
  '184:245',
  '186:966',
  '186:1022',
  '186:1235',
  '186:1321',
  '69:1782',
  '208:1818',
  '30:1518',
];

const FILMSTRIP_BASE_WIDTHS = [35, 37, 36, 35, 36, 36, 36, 35, 35, 35, 35];

const PEOPLE_NODES = [
  { id: '186:1331', x: 22, y: 110, size: 56, label: '人物' },
  { id: '186:1330', x: 312, y: 90, size: 50, label: '人物' },
  { id: '186:1338', x: 151, y: 166, size: 67, label: '人物' },
  { id: '186:1345', x: 165, y: 410, size: 71, label: '主角' },
  { id: '186:1334', x: 230, y: 354, size: 48, label: '人物' },
  { id: '186:1335', x: 278, y: 385, size: 25, label: 'friend of friend', target: true },
  { id: '186:1341', x: 278, y: 553, size: 52, label: '人物' },
  { id: '186:1342', x: 260, y: 600, size: 29, label: '人物' },
  { id: '186:1343', x: 332, y: 556, size: 26, label: '人物' },
  { id: '186:1328', x: 43, y: 728, size: 49, label: '人物' },
  { id: '186:1329', x: 342, y: 728, size: 47, label: '人物' },
];

function createScreenRoot(screenId, extraClass) {
  const section = document.createElement('section');
  section.className = `screen ${extraClass}`;
  section.dataset.screenId = screenId;
  return section;
}

function createSvgLayer(asset, extraClass = '') {
  const wrap = document.createElement('div');
  wrap.className = extraClass ? `w-svg-layer ${extraClass}` : 'w-svg-layer';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.style.left = `${asset.x}px`;
  wrap.style.top = `${asset.y}px`;
  wrap.style.width = `${asset.w}px`;
  wrap.style.height = `${asset.h}px`;
  wrap.innerHTML = asset.svg;
  return wrap;
}

function createMediaImg(item, className, width, height, priority = false) {
  const img = document.createElement('img');
  img.className = className;
  img.src = item.src;
  img.alt = '';
  img.width = width;
  img.height = height;
  img.decoding = 'async';
  if (priority) {
    img.fetchPriority = 'high';
  }
  if (item.objectPosition) {
    img.style.objectPosition = item.objectPosition;
  }
  return img;
}

function createArchiveCard(label, extraClass = '', onClick = null, cover = null) {
  const btn = document.createElement('button');
  btn.type = 'button';
  const classes = ['archive-card'];
  if (cover?.src) classes.push('archive-card--has-photo');
  if (extraClass) classes.push(extraClass);
  btn.className = classes.join(' ');

  if (cover?.src) {
    btn.appendChild(createMediaImg(cover, 'archive-card__media', 160, 160));
  }

  const span = document.createElement('span');
  span.className = 'archive-card__label';
  span.textContent = label;
  btn.appendChild(span);
  if (onClick) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
  }
  return btn;
}

function createFilmstrip(photos, initialActive = 0, onSelect = null) {
  const strip = document.createElement('div');
  strip.className = 'w-filmstrip sharp';
  strip.setAttribute('role', 'listbox');
  strip.setAttribute('aria-label', '照片集');

  let activeIdx = initialActive;
  const tiles = FILMSTRIP_BASE_WIDTHS.map((baseWidth, idx) => {
    const initialW = idx === activeIdx ? 48 : baseWidth;
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'w-filmstrip__tile sharp';
    tile.dataset.index = String(idx);
    tile.setAttribute('role', 'option');
    tile.setAttribute('aria-selected', idx === activeIdx ? 'true' : 'false');
    tile.setAttribute('aria-label', `照片 ${idx + 1}`);
    tile.style.width = `${initialW}px`;

    const item = photos?.getPhotoAt?.(idx);
    if (item?.src) {
      tile.appendChild(createMediaImg(item, 'photo-cover sharp', initialW, 57));
    }

    tile.addEventListener('click', (e) => {
      e.stopPropagation();
      if (idx === activeIdx) return;
      activeIdx = idx;
      tiles.forEach((btn, i) => {
        const isActive = i === activeIdx;
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        btn.style.width = `${isActive ? 48 : FILMSTRIP_BASE_WIDTHS[i]}px`;
      });
      if (onSelect && item) {
        onSelect(item, idx);
      }
    });
    strip.appendChild(tile);
    return tile;
  });

  return strip;
}

/**
 * Mounts an interactive frosted pull-up sheet (`详情` or `设置`) on demand only,
 * keeping off-screen Figma drawers out of DOM & innerText until opened.
 */
function createDrawerController(screen, { title, body }) {
  let backdropEl = null;
  let sheetEl = null;

  const close = () => {
    if (backdropEl) {
      backdropEl.remove();
      backdropEl = null;
    }
    if (sheetEl) {
      sheetEl.remove();
      sheetEl = null;
    }
    window.removeEventListener('keydown', onEsc);
  };

  const onEsc = (e) => {
    if (e.key === 'Escape') {
      close();
    }
  };

  const open = () => {
    if (sheetEl) return;

    backdropEl = document.createElement('button');
    backdropEl.type = 'button';
    backdropEl.className = 'w-sheet-backdrop sharp';
    backdropEl.setAttribute('aria-label', '关闭');
    backdropEl.addEventListener('click', close);

    sheetEl = document.createElement('div');
    sheetEl.className = 'sheet-frosted w-sheet';
    sheetEl.setAttribute('role', 'dialog');
    sheetEl.setAttribute('aria-label', title);

    const grabber = document.createElement('div');
    grabber.className = 'sheet-grabber';
    grabber.setAttribute('aria-hidden', 'true');

    const grabberBtn = document.createElement('button');
    grabberBtn.type = 'button';
    grabberBtn.className = 'w-sheet__grabber-btn sharp';
    grabberBtn.setAttribute('aria-label', '收起');
    grabberBtn.addEventListener('click', close);

    const heading = document.createElement('h2');
    heading.className = 'w-sheet__title';
    heading.textContent = title;

    const content = document.createElement('p');
    content.className = 'w-sheet__body';
    content.textContent = body;

    sheetEl.append(grabber, grabberBtn, heading, content);
    screen.append(backdropEl, sheetEl);
    window.addEventListener('keydown', onEsc);
  };

  const toggle = () => {
    if (sheetEl) {
      close();
    } else {
      open();
    }
  };

  return { open, close, toggle };
}

/* ==========================================================================
   1. `184:177` — Welcome 1 Splash
   ========================================================================== */

function renderSplash(container, ctx) {
  const screen = createScreenRoot('184:177', 'w-splash');

  const tapLayer = document.createElement('button');
  tapLayer.type = 'button';
  tapLayer.className = 'w-splash__tap-layer sharp';
  tapLayer.setAttribute('aria-label', 'Aperdex — Press anywhere');
  tapLayer.addEventListener('click', () => {
    ctx.navigateTo('186:875');
  });

  const brand = document.createElement('h1');
  brand.className = 'w-splash__brand';
  brand.textContent = 'Aperdex';

  const prompt = document.createElement('p');
  prompt.className = 'w-splash__prompt';
  prompt.textContent = 'Press anywhere';

  screen.append(tapLayer, brand, prompt, ctx.ui.createStatusBar());
  container.appendChild(screen);
}

/* ==========================================================================
   2. `186:875` — Welcome 2 Model Download (`search Local safely`)
   ========================================================================== */

function renderModelDownload(container, ctx) {
  const screen = createScreenRoot('186:875', 'w-model');

  const dots = document.createElement('div');
  dots.className = 'w-step-dots';
  dots.setAttribute('aria-hidden', 'true');
  dots.innerHTML = `
    <span class="w-step-dots__dot w-step-dots__dot--active"></span>
    <span class="w-step-dots__dot"></span>
  `;

  const illustration = createSvgLayer(ctx.svgs.welcome2PadlockHouse, 'w-model__illustration');

  const title = document.createElement('h1');
  title.className = 'w-heading-32 w-model__title';
  title.textContent = 'search Local safely';

  const progressGroup = document.createElement('div');
  progressGroup.className = 'w-model__progress-group';

  const numbersRow = document.createElement('div');
  numbersRow.className = 'w-model__progress-numbers';

  const sizeEl = document.createElement('span');
  sizeEl.className = 'w-model__size';
  sizeEl.setAttribute('aria-live', 'polite');
  sizeEl.textContent = '10.9 / 16 MB';

  const pctEl = document.createElement('span');
  pctEl.className = 'w-model__pct';
  pctEl.textContent = '68%';

  numbersRow.append(sizeEl, pctEl);

  const progressEl = document.createElement('progress');
  progressEl.className = 'w-model__progress';
  progressEl.max = 100;
  progressEl.value = 68;
  progressEl.setAttribute('aria-label', 'Model download progress');

  progressGroup.append(numbersRow, progressEl);

  const actions = document.createElement('div');
  actions.className = 'w-model__actions';

  const laterBtn = document.createElement('button');
  laterBtn.type = 'button';
  laterBtn.className = 'w-model__btn w-model__btn--later';
  laterBtn.textContent = 'later';

  const downloadBtn = document.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.className = 'w-model__btn w-model__btn--download';
  downloadBtn.textContent = 'download model';

  let rafId = null;
  let timerId = null;
  let downloading = false;

  const cancelDownload = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  laterBtn.addEventListener('click', () => {
    cancelDownload();
    ctx.navigateTo('184:245');
  });

  downloadBtn.addEventListener('click', () => {
    if (downloading) return;
    downloading = true;
    downloadBtn.disabled = true;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      progressEl.value = 100;
      pctEl.textContent = '100%';
      sizeEl.textContent = '16.0 / 16 MB';
      timerId = setTimeout(() => ctx.navigateTo('184:245'), 120);
      return;
    }

    const startPct = 68;
    const endPct = 100;
    const duration = 620;
    const startTime = performance.now();

    const step = (now) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / duration);
      // Smooth ease-out cubic
      const eased = 1 - Math.pow(1 - t, 3);
      const currentPct = startPct + (endPct - startPct) * eased;
      const roundedPct = Math.round(currentPct);
      const currentMb = ((16 * currentPct) / 100).toFixed(1);

      progressEl.value = currentPct;
      pctEl.textContent = `${roundedPct}%`;
      sizeEl.textContent = `${currentMb} / 16 MB`;

      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        rafId = null;
        timerId = setTimeout(() => ctx.navigateTo('184:245'), 140);
      }
    };

    rafId = requestAnimationFrame(step);
  });

  actions.append(laterBtn, downloadBtn);
  screen.append(
    dots,
    illustration,
    title,
    progressGroup,
    actions,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);

  return cancelDownload;
}

/* ==========================================================================
   3. `184:245` — Welcome 3 First Search (`taste the first search`)
   ========================================================================== */

function renderFirstSearch(container, ctx) {
  const screen = createScreenRoot('184:245', 'w-first-search');

  const dots = document.createElement('div');
  dots.className = 'w-step-dots';
  dots.setAttribute('aria-hidden', 'true');
  dots.innerHTML = `
    <span class="w-step-dots__dot w-step-dots__dot--muted"></span>
    <span class="w-step-dots__dot w-step-dots__dot--active"></span>
  `;

  const illustration = createSvgLayer(ctx.svgs.welcome3MagnifierGrid);
  const arrow = createSvgLayer(ctx.svgs.welcome3Arrow);

  const title = document.createElement('h1');
  title.className = 'w-heading-32 w-first-search__title';
  title.textContent = 'taste the first search';

  const nav = ctx.ui.createNavBar({
    activeTab: null,
    blankCapsule: true,
    searchDark: true,
    top: 788,
    left: 16,
    searchLeft: 302,
    onSearchClick: () => ctx.navigateTo('186:966'),
  });

  screen.append(dots, illustration, title, arrow, nav, ctx.ui.createStatusBar());
  container.appendChild(screen);
}

/* ==========================================================================
   4. `186:966` — Welcome 4 Onboarding Search (`搜索`)
   ========================================================================== */

function renderOnboardingSearch(container, ctx) {
  const screen = createScreenRoot('186:966', 'w-search');
  const goNext = () => ctx.navigateTo('186:1022');

  const heading = document.createElement('h1');
  heading.className = 'screen-header-title';
  heading.textContent = '搜索';

  // Recommended image cards (`推荐图片集` at 16, 124)
  const searchCovers = ctx.photos?.ARCHIVE_COVERS?.search || [];
  const cardsRow = document.createElement('div');
  cardsRow.className = 'w-search__cards';
  cardsRow.append(
    createArchiveCard('recommendation', '', goNext, searchCovers[0]),
    createArchiveCard('Logos', '', goNext, searchCovers[1]),
    createArchiveCard('Logos', '', goNext, searchCovers[2]),
  );

  // Recommended people avatars (`推荐人物头像集` at 16, 298) — top 6 real Vision-cropped people
  const recommendedPeople = ctx.photos?.RECOMMENDED_PEOPLE || [];
  const avatarsRow = document.createElement('div');
  avatarsRow.className = 'w-search__avatars';
  for (let i = 0; i < 6; i += 1) {
    const avatar = document.createElement('button');
    avatar.type = 'button';
    avatar.className = 'w-search__avatar';
    avatar.setAttribute('aria-label', `推荐人物 ${i + 1}`);
    const person = recommendedPeople[i] || ctx.photos?.getAvatarAt?.(i);
    if (person?.id) {
      avatar.dataset.personId = person.id;
    }
    if (person?.src) {
      avatar.appendChild(createMediaImg(person, 'avatar-cover', 68, 68));
    }
    avatar.addEventListener('click', goNext);
    avatarsRow.appendChild(avatar);
  }

  // Search pill + back button (`搜索框` at 16, 468)
  const searchRegion = document.createElement('search');
  searchRegion.className = 'w-search__bar-row';

  const searchPill = document.createElement('button');
  searchPill.type = 'button';
  searchPill.className = 'w-search__pill';
  searchPill.setAttribute('aria-label', '搜索');
  searchPill.addEventListener('click', goNext);

  const backBtn = ctx.ui.createBackButton({
    icon: 'back',
    left: 322,
    top: 0,
    ariaLabel: '返回',
    onClick: () => ctx.navigateTo('184:245'),
  });

  searchRegion.append(searchPill, backBtn);

  // Sharp keyboard placeholder (`输入法占位` at 3, 522, 402×352, r=0)
  const ime = document.createElement('div');
  ime.className = 'w-search__ime sharp';
  const imeLabel = document.createElement('span');
  imeLabel.className = 'w-search__ime-label';
  imeLabel.textContent = '输入法';
  ime.appendChild(imeLabel);

  screen.append(
    cardsRow,
    avatarsRow,
    searchRegion,
    ime,
    heading,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);
}

/* ==========================================================================
   5. `186:1022` — Welcome 5 Onboarding Detail (`make a photography`)
   ========================================================================== */

function renderOnboardingDetail(container, ctx) {
  const screen = createScreenRoot('186:1022', 'w-detail-onboard');
  const drawer = createDrawerController(screen, {
    title: '详情',
    body: '照片基本信息陈列',
  });
  const goOrganize = () => ctx.navigateTo('186:1235');

  const initialIdx = 0;
  const hero = document.createElement('div');
  hero.className = 'w-hero-photo sharp';
  const heroItem = ctx.photos?.getPhotoAt?.(initialIdx);
  const heroImg = heroItem?.src
    ? createMediaImg(heroItem, 'photo-cover sharp', 402, 594, true)
    : null;
  if (heroImg) {
    hero.appendChild(heroImg);
  }

  let locationPill = ctx.ui.createLocationPill({
    photo: heroItem,
    top: 57,
  });

  let searchPill = ctx.ui.createSearchPill({
    keyword: '搜索关键词',
    avatars: ctx.photos?.getPeopleInPhoto?.(initialIdx) || [],
    top: 810,
    onClick: goOrganize,
    onAvatarsClick: goOrganize,
  });

  const filmstrip = createFilmstrip(ctx.photos, initialIdx, (selected, idx) => {
    if (heroImg && selected?.src) {
      heroImg.src = selected.src;
      heroImg.style.objectPosition = selected.objectPosition || '50% 50%';
    }
    const nextLocationPill = ctx.ui.createLocationPill({
      photo: selected,
      top: 57,
    });
    locationPill.replaceWith(nextLocationPill);
    locationPill = nextLocationPill;

    const nextSearchPill = ctx.ui.createSearchPill({
      keyword: '搜索关键词',
      avatars: ctx.photos?.getPeopleInPhoto?.(idx) || [],
      top: 810,
      onClick: goOrganize,
      onAvatarsClick: goOrganize,
    });
    searchPill.replaceWith(nextSearchPill);
    searchPill = nextSearchPill;
  });

  const backBtn = ctx.ui.createBackButton({
    icon: 'back',
    left: 16,
    top: 57,
    ariaLabel: '返回',
    onClick: () => ctx.navigateTo('186:966'),
  });

  // Visible Figma `button_归档` (`203:1814`) at (338, 57, 48×48, r=32) where WELCOME5_ARROW points
  const archiveBtn = ctx.ui.createGlassButton({
    icon: 'archive',
    left: 338,
    top: 57,
    ariaLabel: '归档',
    onClick: goOrganize,
  });

  const shareBtn = ctx.ui.createGlassButton({
    icon: 'share',
    left: 16,
    top: 810,
    ariaLabel: '分享',
    onClick: goOrganize,
  });

  const infoBtn = ctx.ui.createGlassButton({
    icon: 'info',
    left: 337,
    top: 810,
    ariaLabel: '详情',
    onClick: () => drawer.toggle(),
  });

  const caption = document.createElement('h1');
  caption.className = 'w-detail-onboard__caption';
  caption.textContent = 'make a photography';

  const arrow = createSvgLayer(ctx.svgs.welcome5Arrow);

  screen.append(
    hero,
    filmstrip,
    backBtn,
    locationPill,
    archiveBtn,
    shareBtn,
    searchPill,
    infoBtn,
    caption,
    arrow,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);

  return () => drawer.close();
}

/* ==========================================================================
   6. `186:1235` — Welcome 6 Onboarding Organize (`See your friends`)
   ========================================================================== */

function renderOnboardingOrganize(container, ctx) {
  const screen = createScreenRoot('186:1235', 'w-organize');
  const drawer = createDrawerController(screen, {
    title: '设置',
    body: '设置陈列',
  });

  // 2×2 `归档单元` cards under the Frame 31 dim overlay
  const organizeCovers = ctx.photos?.ARCHIVE_COVERS?.organize || [];
  const cards = [1, 2, 3, 4].map((idx) =>
    createArchiveCard(
      'Logos',
      `w-organize__card w-organize__card--${idx}`,
      () => ctx.navigateTo('186:1321'),
      organizeCovers[idx - 1],
    ),
  );

  // Gear button under Frame 31 dim overlay (exact Figma z-order)
  const gearBtn = ctx.ui.createBackButton({
    icon: 'config',
    left: 337,
    top: 57,
    ariaLabel: '设置',
    onClick: () => drawer.toggle(),
  });
  gearBtn.classList.add('w-organize__gear');

  // Exact Figma `Frame 31` (`186:1190`) dim layer (`rgba(190, 190, 190, 0.5)`)
  const dimOverlay = document.createElement('div');
  dimOverlay.className = 'w-organize__dim sharp';
  dimOverlay.setAttribute('aria-hidden', 'true');

  const heading = document.createElement('h1');
  heading.className = 'screen-header-title';
  heading.textContent = '整理';

  const caption = document.createElement('p');
  caption.className = 'w-organize__caption';
  caption.textContent = 'See your friends';

  const arrow = createSvgLayer(ctx.svgs.welcome6Arrow);

  const nav = ctx.ui.createNavBar({
    activeTab: 'archive',
    top: 788,
    left: 16,
    searchLeft: 302,
    onTabClick: (tab) => {
      if (tab === 'people') {
        ctx.navigateTo('186:1321');
      }
    },
    onSearchClick: () => ctx.navigateTo('186:966'),
  });

  screen.append(
    ...cards,
    gearBtn,
    dimOverlay,
    heading,
    caption,
    arrow,
    nav,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);

  return () => drawer.close();
}

/* ==========================================================================
   7. `186:1321` — Welcome 7 Onboarding People (`friend of friend`)
   ========================================================================== */

function renderOnboardingPeople(container, ctx) {
  const screen = createScreenRoot('186:1321', 'w-people');

  const heading = document.createElement('h1');
  heading.className = 'screen-header-title';
  heading.textContent = '人物';

  // 3 concentric hand-drawn orbital rings matching `人物` (`30:1353`)
  const ringSpecs = [
    { idx: 1, size: 179, dashed: false, seed: 3 },
    { idx: 2, size: 339, dashed: true, seed: 2 },
    { idx: 3, size: 492, dashed: false, seed: 1 },
  ];
  const rings = ringSpecs.map(({ idx, size, dashed, seed }) => {
    const ring = document.createElement('div');
    ring.className = `w-people__ring w-people__ring--${idx}`;
    ring.setAttribute('aria-hidden', 'true');
    const makeOrbit = ctx.svgs?.createHandDrawnOrbitSvg;
    ring.innerHTML =
      typeof makeOrbit === 'function'
        ? makeOrbit(size, { dashed, seed })
        : `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 1}" stroke="#B8B8B8" stroke-width="1.35"${dashed ? ' stroke-dasharray="5 5"' : ''}/></svg>`;
    return ring;
  });

  // 11 circular person nodes at exact Figma coordinates mapped by true co-occurrence node ID
  const nodes = PEOPLE_NODES.map((n, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = n.target ? 'w-people__node w-people__node--target' : 'w-people__node';
    btn.dataset.nodeId = n.id;
    btn.style.left = `${n.x}px`;
    btn.style.top = `${n.y}px`;
    btn.style.width = `${n.size}px`;
    btn.style.height = `${n.size}px`;
    btn.setAttribute('aria-label', n.label);
    const person = ctx.photos?.getPersonByNodeId?.(n.id) || ctx.photos?.getAvatarAt?.(idx);
    if (person?.id) {
      btn.dataset.personId = person.id;
    }
    if (person?.src) {
      btn.appendChild(createMediaImg(person, 'avatar-cover', n.size, n.size));
    }
    btn.addEventListener('click', () => {
      ctx.navigateTo('69:1782');
    });
    return btn;
  });

  const caption = document.createElement('p');
  caption.className = 'w-people__caption';
  caption.textContent = 'friend of friend';

  const arrow = createSvgLayer(ctx.svgs.welcome7Arrow);

  const nav = ctx.ui.createNavBar({
    activeTab: 'people',
    top: 787,
    left: 16,
    searchLeft: 299,
    onTabClick: (tab) => {
      if (tab === 'archive') {
        ctx.navigateTo('186:1235');
      }
    },
    onSearchClick: () => ctx.navigateTo('186:966'),
  });

  screen.append(
    ...rings,
    ...nodes,
    heading,
    caption,
    arrow,
    nav,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);
}

/* ==========================================================================
   8. `69:1782` — Welcome 8 Onboarding Detail People Pill (`He/She is here!`)
   ========================================================================== */

function renderOnboardingHere(container, ctx) {
  const screen = createScreenRoot('69:1782', 'w-here');
  const drawer = createDrawerController(screen, {
    title: '详情',
    body: '照片基本信息陈列',
  });
  const goWakeDelete = () => {
    ctx.navigateTo('208:1818');
  };

  // IMG_4081.JPG (index 0) contains p0 (Woman A), p1 (Man B), and p2 (Woman C — Welcome 7 arrow target!)
  const initialIdx = 0;
  const hero = document.createElement('div');
  hero.className = 'w-hero-photo sharp';
  const heroItem = ctx.photos?.getPhotoAt?.(initialIdx);
  const heroImg = heroItem?.src
    ? createMediaImg(heroItem, 'photo-cover sharp', 402, 594, true)
    : null;
  if (heroImg) {
    hero.appendChild(heroImg);
  }

  let locationPill = ctx.ui.createLocationPill({
    photo: heroItem,
    top: 57,
  });

  let searchPill = ctx.ui.createSearchPill({
    keyword: '搜索关键词',
    avatars: ctx.photos?.getPeopleInPhoto?.(initialIdx) || [],
    top: 810,
    onClick: goWakeDelete,
    onAvatarsClick: goWakeDelete,
  });

  const filmstrip = createFilmstrip(ctx.photos, initialIdx, (selected, idx) => {
    if (heroImg && selected?.src) {
      heroImg.src = selected.src;
      heroImg.style.objectPosition = selected.objectPosition || '50% 50%';
    }
    const nextLocationPill = ctx.ui.createLocationPill({
      photo: selected,
      top: 57,
    });
    locationPill.replaceWith(nextLocationPill);
    locationPill = nextLocationPill;

    const nextSearchPill = ctx.ui.createSearchPill({
      keyword: '搜索关键词',
      avatars: ctx.photos?.getPeopleInPhoto?.(idx) || [],
      top: 810,
      onClick: goWakeDelete,
      onAvatarsClick: goWakeDelete,
    });
    searchPill.replaceWith(nextSearchPill);
    searchPill = nextSearchPill;
  });

  const backBtn = ctx.ui.createBackButton({
    icon: 'back',
    left: 16,
    top: 57,
    ariaLabel: '返回',
    onClick: () => ctx.navigateTo('186:1321'),
  });

  const archiveBtn = ctx.ui.createGlassButton({
    icon: 'archive',
    left: 338,
    top: 57,
    ariaLabel: '归档',
    onClick: goWakeDelete,
  });

  const shareBtn = ctx.ui.createGlassButton({
    icon: 'share',
    left: 16,
    top: 810,
    ariaLabel: '分享',
    onClick: goWakeDelete,
  });

  const infoBtn = ctx.ui.createGlassButton({
    icon: 'info',
    left: 337,
    top: 810,
    ariaLabel: '详情',
    onClick: () => drawer.toggle(),
  });

  const caption = document.createElement('h1');
  caption.className = 'w-here__caption';
  caption.textContent = 'He/She is here!';

  const arrow = createSvgLayer(ctx.svgs.welcome8Arrow);

  screen.append(
    hero,
    filmstrip,
    backBtn,
    locationPill,
    archiveBtn,
    shareBtn,
    searchPill,
    infoBtn,
    caption,
    arrow,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);

  return () => drawer.close();
}

/* ==========================================================================
   9. `208:1818` — Welcome 9 Wake Delete Mode (`唤醒删除模式` — `Drag here`)
   ========================================================================== */

function renderOnboardingWakeDelete(container, ctx) {
  const screen = createScreenRoot('208:1818', 'w-wake-delete');
  const drawer = createDrawerController(screen, {
    title: '详情',
    body: '照片基本信息陈列',
  });
  const goDeleteMode = () => ctx.navigateTo('30:1518');

  const initialIdx = 0;
  const hero = document.createElement('div');
  hero.className = 'w-hero-photo w-wake-delete__hero sharp';
  const heroItem = ctx.photos?.getPhotoAt?.(initialIdx);
  const heroImg = heroItem?.src
    ? createMediaImg(heroItem, 'photo-cover sharp', 402, 594, true)
    : null;
  if (heroImg) {
    hero.appendChild(heroImg);
  }

  let locationPill = ctx.ui.createLocationPill({
    photo: heroItem,
    top: 57,
  });

  const filmstrip = createFilmstrip(ctx.photos, initialIdx, (selected) => {
    if (heroImg && selected?.src) {
      heroImg.src = selected.src;
      heroImg.style.objectPosition = selected.objectPosition || '50% 50%';
    }
    const nextLocationPill = ctx.ui.createLocationPill({
      photo: selected,
      top: 57,
    });
    locationPill.replaceWith(nextLocationPill);
    locationPill = nextLocationPill;
  });

  const backBtn = ctx.ui.createBackButton({
    icon: 'back',
    left: 16,
    top: 57,
    ariaLabel: '返回',
    onClick: () => ctx.navigateTo('69:1782'),
  });

  const archiveBtn = ctx.ui.createGlassButton({
    icon: 'archive',
    left: 338,
    top: 57,
    ariaLabel: '归档',
    onClick: goDeleteMode,
  });

  const shareBtn = ctx.ui.createGlassButton({
    icon: 'share',
    left: 16,
    top: 810,
    ariaLabel: '分享',
    onClick: goDeleteMode,
  });

  /* Exact Figma `208:2177` centered 84×48 r=32 glass Trash pill */
  const trashPill = document.createElement('button');
  trashPill.type = 'button';
  trashPill.className = 'w-wake-delete__trash-pill';
  trashPill.setAttribute('aria-label', '删除模式');
  trashPill.innerHTML = ctx.svgs.delete;
  trashPill.addEventListener('click', (e) => {
    e.stopPropagation();
    goDeleteMode();
  });

  const infoBtn = ctx.ui.createGlassButton({
    icon: 'info',
    left: 337,
    top: 810,
    ariaLabel: '详情',
    onClick: () => drawer.toggle(),
  });

  const caption = document.createElement('h1');
  caption.className = 'w-wake-delete__caption';
  caption.textContent = 'Drag here';

  const dragCue = createSvgLayer(ctx.svgs.welcome9DragCue);

  /* Interactive drag-down gesture on hero photo -> enters Welcome 10 (`30:1518`) */
  let pointerId = null;
  let startY = 0;
  let curDy = 0;

  const onPointerDown = (e) => {
    pointerId = e.pointerId;
    startY = e.clientY;
    curDy = 0;
    hero.classList.add('is-dragging');
    hero.setPointerCapture?.(pointerId);
  };

  const onPointerMove = (e) => {
    if (pointerId !== e.pointerId) return;
    curDy = Math.max(0, e.clientY - startY);
    const previewY = Math.min(130, curDy * 0.55);
    const shrink = 1 - Math.min(0.08, (curDy / 220) * 0.08);
    hero.style.transform = curDy > 4 ? `translate3d(0, ${previewY.toFixed(1)}px, 0) scale(${shrink.toFixed(3)})` : '';
    trashPill.classList.toggle('is-armed', curDy > 55);
  };

  const onPointerEnd = (e) => {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    hero.classList.remove('is-dragging');
    hero.style.transform = '';
    trashPill.classList.remove('is-armed');
    if (curDy > 55) {
      goDeleteMode();
    }
    curDy = 0;
  };

  hero.addEventListener('pointerdown', onPointerDown);
  hero.addEventListener('pointermove', onPointerMove);
  hero.addEventListener('pointerup', onPointerEnd);
  hero.addEventListener('pointercancel', onPointerEnd);

  screen.append(
    hero,
    filmstrip,
    backBtn,
    locationPill,
    archiveBtn,
    shareBtn,
    trashPill,
    infoBtn,
    caption,
    dragCue,
    ctx.ui.createStatusBar(),
  );
  container.appendChild(screen);

  return () => {
    drawer.close();
    hero.removeEventListener('pointerdown', onPointerDown);
    hero.removeEventListener('pointermove', onPointerMove);
    hero.removeEventListener('pointerup', onPointerEnd);
    hero.removeEventListener('pointercancel', onPointerEnd);
  };
}

/* ==========================================================================
   10. `30:1518` — Welcome 10 Onboarding Delete Mode (`删除模式`)
   ========================================================================== */

function renderOnboardingDelete(container, ctx) {
  const screen = createScreenRoot('30:1518', 'screen--delete-mode');

  const enterMainApp = () => {
    if (ctx.photos?.ALL_PHOTO_INDICES) {
      ctx.state.activeCollectionIndices = [...ctx.photos.ALL_PHOTO_INDICES];
    }
    ctx.state.activePhotoIndex = 0;
    ctx.state.searchQuery = '';
    ctx.state.searchPillLabel = '';
    ctx.navigateTo('4:3');
  };

  const feed = document.createElement('div');
  feed.className = 'delete-feed sharp';
  feed.setAttribute('aria-label', '删除模式照片列表');

  const initialPhotos = [0, 1, 2, 3, 4];
  let activePhotoIdx = initialPhotos[0];
  let swipedCount = 0;

  const bottomBar = document.createElement('div');
  bottomBar.className = 'delete-bottom-bar sharp';

  const buildPill = (photoIdx) =>
    ctx.ui.createSearchPill({
      keyword: '搜索关键词',
      avatars: ctx.photos?.getPeopleInPhoto?.(photoIdx) || [],
      top: 0,
      onClick: enterMainApp,
      onAvatarsClick: enterMainApp,
    });

  let searchPill = buildPill(activePhotoIdx);

  const syncPillForTopCard = () => {
    const firstSlot = feed.querySelector('.delete-card-slot:not(.is-collapsing)');
    if (!firstSlot) {
      enterMainApp();
      return;
    }
    const idx = Number(firstSlot.dataset.photoIndex || 0);
    if (idx !== activePhotoIdx) {
      activePhotoIdx = idx;
      const nextPill = buildPill(idx);
      searchPill.replaceWith(nextPill);
      searchPill = nextPill;
    }
  };

  const actOnCard = (slot, card, direction) => {
    if (slot.dataset.done === '1') return;
    slot.dataset.done = '1';
    feed.classList.add('has-interacted');
    swipedCount += 1;

    if (direction === 'delete') {
      card.classList.add('is-deleting');
      window.setTimeout(() => {
        slot.classList.add('is-collapsing');
        window.setTimeout(() => {
          slot.remove();
          if (swipedCount >= 2 || feed.querySelectorAll('.delete-card-slot').length === 0) {
            enterMainApp();
          } else {
            syncPillForTopCard();
          }
        }, 260);
      }, 170);
    } else {
      card.classList.add('is-liking');
      window.setTimeout(() => {
        card.classList.remove('is-liking');
        card.style.transform = '';
        if (swipedCount >= 2) {
          enterMainApp();
        } else {
          const nextSlot = slot.nextElementSibling;
          if (nextSlot) {
            feed.scrollTo({ top: nextSlot.offsetTop - 110, behavior: 'smooth' });
            const nextIdx = Number(nextSlot.dataset.photoIndex || 0);
            activePhotoIdx = nextIdx;
            const nextPill = buildPill(nextIdx);
            searchPill.replaceWith(nextPill);
            searchPill = nextPill;
          } else {
            enterMainApp();
          }
        }
      }, 240);
    }
  };

  initialPhotos.forEach((photoIdx, slotPos) => {
    const photo = ctx.photos.getPhotoAt(photoIdx);
    const slot = document.createElement('div');
    slot.className = 'delete-card-slot sharp';
    slot.dataset.photoIndex = String(photoIdx);

    const card = document.createElement('div');
    card.className = 'delete-card sharp';
    card.appendChild(createMediaImg(photo, 'photo-cover sharp', 370, 538, slotPos === 0));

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
        actOnCard(slot, card, 'delete');
      } else if (lockedHorizontal && dx > 80) {
        actOnCard(slot, card, 'like');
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

  const getTopVisiblePair = () => {
    const slots = Array.from(feed.querySelectorAll('.delete-card-slot:not(.is-collapsing)'));
    const topSlot = slots.find((s) => s.offsetTop + s.offsetHeight - 160 >= feed.scrollTop) || slots[0];
    return topSlot ? { slot: topSlot, card: topSlot.querySelector('.delete-card') } : null;
  };

  bottomBar.appendChild(
    ctx.ui.createBackButton({
      icon: 'close',
      left: 0,
      top: 0,
      ariaLabel: '删除',
      onClick: () => {
        const pair = getTopVisiblePair();
        if (pair) actOnCard(pair.slot, pair.card, 'delete');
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
        if (pair) actOnCard(pair.slot, pair.card, 'like');
      },
    })
  );

  const backBtn = ctx.ui.createBackButton({
    icon: 'back',
    left: 19,
    top: 55,
    ariaLabel: '返回',
    onClick: () => ctx.navigateTo('208:1818'),
  });

  screen.append(feed, backBtn, bottomBar, ctx.ui.createStatusBar());
  container.appendChild(screen);
}

/* ==========================================================================
   Public Entrypoint
   ========================================================================== */

const RENDERERS = {
  '184:177': renderSplash,
  '186:875': renderModelDownload,
  '184:245': renderFirstSearch,
  '186:966': renderOnboardingSearch,
  '186:1022': renderOnboardingDetail,
  '186:1235': renderOnboardingOrganize,
  '186:1321': renderOnboardingPeople,
  '69:1782': renderOnboardingHere,
  '208:1818': renderOnboardingWakeDelete,
  '30:1518': renderOnboardingDelete,
};

export function renderWelcomeScreens(screenId, container, ctx) {
  const render = RENDERERS[screenId];
  if (!render) return undefined;
  return render(container, ctx);
}

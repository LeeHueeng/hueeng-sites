/* Omnibus 커뮤니티 화면 — 빌드 없는 바닐라 JS. 같은 출처의 /api/ 만 부른다.
   - 사용자가 쓴 글·별명·파일 이름은 textContent 로만 넣는다(innerHTML 을 쓰지 않는다. CSP Trusted Types 로 막혀 있다)
   - 주소: 목록 ?board=&page=&q=  ·  글 ?post=<번호>  ·  글쓰기 ?write=1&board=  ·  언어 ?lang=(선택)
   - 언어: ?lang= → 이 브라우저에서 고른 언어 → 브라우저 언어 → 한국어
   - 비밀글 비밀번호는 이 탭의 메모리에만 둔다(저장하지 않는다) */
(function () {
  'use strict';

  const I18N = window.OMNIBUS_I18N;
  const LANGS = ['ko', 'en', 'ja', 'zh-Hans'];
  const FALLBACK_LANG = 'en';
  const LANG_NAMES = { ko: '한국어', en: 'English', ja: '日本語', 'zh-Hans': '简体中文' };
  const LANG_TAGS = { ko: 'KO', en: 'EN', ja: 'JA', 'zh-Hans': 'ZH' };
  const BOARDS = ['qna', 'ideas', 'free', 'showcase'];
  // 서버(app/rules.py)와 같은 값 — 서버가 최종 판단하고, 여기서는 미리 알려 주기만 한다
  const LIMITS = { title: 100, body: 5000, comment: 1000, nick: 20, pwMin: 4, pwMax: 64, images: 4, imageBytes: 8 * 1024 * 1024, detail: 300, query: 50 };
  const CONTACT_EMAIL = 'hi@hueeng.com';
  // 개인정보처리방침 주소 — 새 사이트(omnibus.hueeng.com) 구성에 맞춰 여기만 고친다
  const PRIVACY_URL = { ko: '/privacy/', en: '/privacy/en/', ja: '/privacy/en/', 'zh-Hans': '/privacy/en/' };
  const BASE = '/community/';
  const STORE_KEY = 'omnibus.community.lang';
  const PHOTO_MAX_EDGE = 2400;               // 올리기 전에 브라우저에서 한 번 줄인다(서버가 다시 1600px 로)
  const TOKEN_REUSE_MS = 6 * 3600 * 1000;    // 폼 토큰은 서버에서 12시간 유효 — 절반 지나면 새로 받는다
  const STATIC_VARS = { 'write.passwordHint': { min: LIMITS.pwMin }, 'write.photosHint': { max: LIMITS.images } };
  const WRITE_FIELDS = {
    title_length: 'w-title', body_length: 'w-body', banned_word: 'w-body', too_many_links: 'w-body',
    nickname_length: 'w-nick', nickname_reserved: 'w-nick', password_length: 'w-pass',
    secret_not_allowed: 'w-secret', invalid_board: 'w-board',
    images_not_allowed: 'w-photos-button', too_many_images: 'w-photos-button', image_too_large: 'w-photos-button',
    image_invalid: 'w-photos-button', image_too_many_pixels: 'w-photos-button',
  };

  const state = {
    lang: FALLBACK_LANG,
    langParam: null,        // 주소에 ?lang= 이 있었거나 직접 골랐으면 내부 링크에도 붙인다
    view: null,
    lastSearch: null,
    lastUrl: null,
    lastListUrl: null,
    boardsInfo: null,
    listData: null,         // { route, data } — 언어만 바꿀 때 다시 받지 않고 그린다
    postData: null,         // { post, comments }
    token: null, tokenAt: 0, tokenMin: 3, tokenPromise: null,
    secretPw: new Map(),
    photos: [],             // 글쓰기 사진: { file, url, busy }
    dirty: false,
    busy: false,
    listReq: 0, postReq: 0, // 늦게 도착한 응답은 버린다
  };

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const chars = (s) => Array.from(s || '').length;   // 서버(파이썬)처럼 글자 수를 센다(이모지 = 1)
  const safeLang = (l) => (LANGS.includes(l) ? l : FALLBACK_LANG);

  // ── 요소 만들기 ────────────────────────────────────────
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') el.className = value;
        else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
        else el.setAttribute(key, value === true ? '' : String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : String(child));   // 글자는 글자 노드로만
    }
    return el;
  }

  const ICONS = {
    lock: ['M7 11V8a5 5 0 0 1 10 0v3', 'M5 11h14v10H5z'],
    flag: ['M5 21V4', 'M5 4h11l-2 4 2 4H5'],
    trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
    x: ['M6 6l12 12', 'M18 6L6 18'],
    image: ['M3 5h18v14H3z', 'M21 16l-5-5-8 8'],
  };
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'icon');
    for (const d of ICONS[name]) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  // ── 언어 ───────────────────────────────────────────────
  function raw(key) {
    const dict = I18N[state.lang] || I18N[FALLBACK_LANG];
    if (key in dict) return dict[key];
    const base = I18N[FALLBACK_LANG];
    return key in base ? base[key] : key;
  }
  function t(key, vars) {
    const text = raw(key);
    if (typeof text !== 'string') return '';
    const all = Object.assign({ app: (I18N[state.lang] || I18N[FALLBACK_LANG]).app }, vars);
    return text.replace(/\{(\w+)\}/g, (m, name) => (all[name] === undefined || all[name] === null ? m : String(all[name])));
  }
  // 문구 사이에 링크 같은 요소를 끼운다 — 예: tNodes('write.agree', { rules: <a>, privacy: <a> })
  function tNodes(key, nodes, vars) {
    const text = t(key, vars);
    const out = [];
    let last = 0;
    text.replace(/\{(\w+)\}/g, (m, name, index) => {
      if (!(name in nodes)) return m;
      if (index > last) out.push(text.slice(last, index));
      out.push(nodes[name]);
      last = index + m.length;
      return m;
    });
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function matchLang(tag) {
    if (!tag) return null;
    const value = String(tag).toLowerCase();
    if (value.startsWith('zh')) return 'zh-Hans';
    const base = value.split('-')[0];
    return LANGS.includes(base) ? base : null;
  }
  function detectLang() {
    const fromUrl = matchLang(new URLSearchParams(location.search).get('lang'));
    if (fromUrl) {
      state.langParam = fromUrl;
      return fromUrl;
    }
    try {
      const saved = matchLang(localStorage.getItem(STORE_KEY));
      if (saved) return saved;
    } catch (e) { /* 저장소를 못 쓰는 브라우저 */ }
    const prefs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
    for (const pref of prefs) {
      const lang = matchLang(pref);
      if (lang) return lang;
    }
    return FALLBACK_LANG;
  }

  function applyStatic() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n, STATIC_VARS[el.dataset.i18n]);
    });
    document.querySelectorAll('[data-i18n-attr]').forEach((el) => {
      el.dataset.i18nAttr.split(';').forEach((pair) => {
        const [attr, key] = pair.split(':').map((s) => s.trim());
        if (attr && key) el.setAttribute(attr, t(key));
      });
    });
    $('lang-select').value = state.lang;
    $('rules-list').replaceChildren(...(raw('rules.items') || []).map((item) => h('li', null, item)));
    $('rules-contact').replaceChildren(...tNodes('rules.contact', { email: h('a', { href: 'mailto:' + CONTACT_EMAIL }, CONTACT_EMAIL) }));
    const privacy = PRIVACY_URL[state.lang] || PRIVACY_URL[FALLBACK_LANG];
    $('privacy-link').setAttribute('href', privacy);
    $('w-agree').replaceChildren(...tNodes('write.agree', {
      rules: h('a', { href: '#rules' }, t('write.rulesLink')),
      privacy: h('a', { href: privacy, target: '_blank', rel: 'noopener' }, t('write.privacyLink')),
    }));
    renderPreviews();
  }

  // ── 주소 ───────────────────────────────────────────────
  function readRoute() {
    const params = new URLSearchParams(location.search);
    const post = parseInt(params.get('post') || '', 10);
    if (post > 0) return { view: 'post', id: post };
    const board = BOARDS.includes(params.get('board')) ? params.get('board') : '';
    if (params.has('write')) return { view: 'write', board };
    const page = Math.min(10000, Math.max(1, parseInt(params.get('page') || '1', 10) || 1));
    const q = (params.get('q') || '').trim().slice(0, LIMITS.query);
    return { view: 'list', board, page, q };
  }
  function url(params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null && value !== '' && value !== false) search.set(key, value === true ? '1' : String(value));
    }
    if (state.langParam) search.set('lang', state.langParam);
    const qs = search.toString();
    return BASE + (qs ? '?' + qs : '');
  }
  const listUrl = (board, page, q) => url({ board, page: page > 1 ? page : null, q });
  function withLang(path) {
    const target = new URL(path, location.origin);
    if (state.langParam) target.searchParams.set('lang', state.langParam);
    else target.searchParams.delete('lang');
    return target.pathname + target.search;
  }
  function leaveOk() {
    return !(state.view === 'write' && state.dirty) || window.confirm(t('write.leave'));
  }
  function go(path, opts) {
    const options = opts || {};
    if (!options.force && !leaveOk()) return;
    state.dirty = false;
    const next = withLang(path);
    if (options.replace) history.replaceState(null, '', next);
    else history.pushState(null, '', next);
    render({ focus: true });
  }

  function render(opts) {
    const options = opts || {};
    const route = readRoute();
    const previous = state.view;
    state.view = route.view;
    state.lastSearch = location.search;
    state.lastUrl = location.pathname + location.search;
    $('view-list').hidden = route.view !== 'list';
    $('view-post').hidden = route.view !== 'post';
    $('view-write').hidden = route.view !== 'write';
    $('hero').hidden = route.view !== 'list';
    updateTabs(route);
    if (options.focus) window.scrollTo(0, 0);
    if (route.view === 'list') showList(route, options);
    else if (route.view === 'post') showPost(route.id, options);
    else showWrite(route, previous !== 'write', options);
  }

  // ── 서버 ───────────────────────────────────────────────
  class ApiErr extends Error {
    constructor(status, code, data) {
      super(code);
      this.status = status;
      this.code = code;
      this.data = data || {};
    }
  }
  async function api(path, opts) {
    const options = opts || {};
    const init = { method: options.method || 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' };
    if (options.headers) Object.assign(init.headers, options.headers);
    if (options.json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.json);
    } else if (options.form) {
      init.body = options.form;
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new ApiErr(0, 'network');
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) { /* JSON 이 아닌 응답(중간 서버의 오류 화면 등) */ }
    if (!res.ok) {
      const extra = data && typeof data === 'object' ? data : {};
      let code = typeof extra.error === 'string' ? extra.error : 'generic';
      if (code === 'generic' && res.status === 413) code = 'payload_too_large';
      if (code === 'generic' && res.status === 429) code = 'rate_limited';
      if (code === 'rate_limited' && !extra.retry_after) extra.retry_after = Number(res.headers.get('Retry-After')) || 60;
      throw new ApiErr(res.status, code, extra);
    }
    if (!data) throw new ApiErr(res.status, 'generic');
    return data;
  }
  function waitText(seconds) {
    const s = Math.max(1, Math.ceil(Number(seconds) || 60));
    if (s < 60) return t('wait.seconds', { n: s });
    if (s < 3600) return t('wait.minutes', { n: Math.ceil(s / 60) });
    return t('wait.hours', { n: Math.ceil(s / 3600) });
  }
  function errorText(err) {
    const code = err && err.code ? err.code : 'generic';
    if (code === 'rate_limited') return t('err.rate_limited', { wait: waitText(err.data.retry_after) });
    if (code === 'form_token_used') return t('err.form_token_used');
    if (code.startsWith('form_token')) return t('err.form_token');
    const key = 'err.' + code;
    if (typeof raw(key) === 'string' && raw(key) !== key) {
      const max = err.data.max !== undefined ? err.data.max : undefined;
      return t(key, { max, min: err.data.min });
    }
    return t('err.generic');
  }

  // 글쓰기 폼 토큰 — 폼을 열 때 받아 두고, 받은 지 3초가 지나야 보낸다(서버가 확인). 쓴 토큰은 버린다.
  function ensureToken(force) {
    if (!force && state.token && Date.now() - state.tokenAt < TOKEN_REUSE_MS) return Promise.resolve(state.token);
    if (!state.tokenPromise) {
      state.tokenPromise = api('/api/form-token')
        .then((data) => {
          state.token = data.token;
          state.tokenAt = Date.now();
          state.tokenMin = Number(data.min_seconds) || 0;
          return data.token;
        })
        .finally(() => { state.tokenPromise = null; });
    }
    return state.tokenPromise;
  }
  async function withToken(send) {
    let fresh = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const token = await ensureToken(fresh);
      fresh = false;
      const wait = state.tokenAt + state.tokenMin * 1000 + 250 - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        const result = await send(token);
        state.token = null;
        ensureToken().catch(() => {});
        return result;
      } catch (err) {
        if (err.code === 'form_token_too_fast') {
          await sleep(Math.min(5000, Number(err.data.wait_ms) || 1000) + 250);
          continue;
        }
        if (err.code === 'form_token_expired' || err.code === 'form_token_invalid') {
          fresh = true;
          continue;
        }
        // form_token_used: 같은 토큰으로 이미 올라갔다(응답만 못 받은 경우) — 다시 보내면 두 번 올라가므로 멈춘다
        if (err.code === 'form_token_used') state.token = null;
        throw err;
      }
    }
    throw new ApiErr(400, 'form_token_invalid');
  }

  // ── 공통 조각 ──────────────────────────────────────────
  function badge(kind, ...content) {
    return h('span', { class: 'badge ' + kind }, content);
  }
  function langTag(lang) {
    const l = safeLang(lang);
    const label = t('badge.langTitle', { lang: LANG_NAMES[l] });
    return h('span', { class: 'lang-tag', title: label }, h('span', { 'aria-hidden': 'true' }, LANG_TAGS[l]), h('span', { class: 'sr-only' }, label));
  }
  function authorNode(item) {
    if (item.is_admin) return badge('official', t('badge.official'));
    return h('span', { class: 'author' }, item.nickname || '');
  }
  function fmtDate(iso, long) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    let options;
    if (long) options = { dateStyle: 'medium', timeStyle: 'short' };
    else if (date.toDateString() === now.toDateString()) options = { timeStyle: 'short' };
    else if (date.getFullYear() === now.getFullYear()) options = { month: 'short', day: 'numeric' };
    else options = { dateStyle: 'medium' };
    try {
      return new Intl.DateTimeFormat(state.lang, options).format(date);
    } catch (e) {
      return date.toLocaleString();
    }
  }
  function timeNode(iso, long) {
    return h('time', { datetime: iso, title: fmtDate(iso, true) }, fmtDate(iso, long));
  }
  // 글 속 주소를 링크로(http/https 만). 나머지는 그대로 글자.
  const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
  function linkify(text) {
    const out = [];
    let last = 0;
    for (const match of String(text).matchAll(LINK_RE)) {
      let found = match[0];
      const trail = found.match(/[.,!?;:)\]}'"’”。、，！？]+$/);
      if (trail) found = found.slice(0, -trail[0].length);
      if (!found) continue;
      const href = /^www\./i.test(found) ? 'https://' + found : found;
      let ok = false;
      try {
        const parsed = new URL(href);
        ok = parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch (e) { ok = false; }
      if (!ok) continue;
      if (match.index > last) out.push(text.slice(last, match.index));
      out.push(h('a', { href, target: '_blank', rel: 'nofollow ugc noopener noreferrer' }, found));
      last = match.index + found.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function boardCount(key) {
    const info = state.boardsInfo;
    if (!info) return null;
    if (!key) return info.total;
    const board = info.boards.find((b) => b.key === key);
    return board ? board.count : null;
  }
  function updateTabs(route) {
    document.querySelectorAll('#board-tabs a').forEach((a) => {
      const key = a.dataset.board;
      a.setAttribute('href', listUrl(key));
      if (route.view === 'list' && key === route.board) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      const count = boardCount(key);
      a.querySelector('.tab-count').textContent = count === null ? '' : String(count);
    });
    document.querySelectorAll('a[data-nav][href="/community/"], a.brand').forEach((a) => a.setAttribute('href', url({})));
  }
  async function loadBoards() {
    try {
      state.boardsInfo = await api('/api/boards');
    } catch (e) {
      return;
    }
    updateTabs(readRoute());
  }
  function backLink(board) {
    const href = state.lastListUrl || listUrl(board || '');
    return h('a', { class: 'back', href, 'data-nav': '' }, h('span', { 'aria-hidden': 'true' }, '←'), ' ', t('post.back'));
  }
  let toastTimer = 0;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    $('announcer').textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
      $('announcer').textContent = '';
    }, 4200);
  }
  function setBusy(button, busy, label) {
    button.disabled = busy;
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    button.replaceChildren(...(busy ? [h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' '] : []), label);
  }
  function updateCounter(input, out, max) {
    const n = chars(input.value);
    out.textContent = n + ' / ' + max;
    out.classList.toggle('over', n > max);
  }
  function showError(box, message, field) {
    box.textContent = message;
    box.hidden = false;
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  }
  function clearError(box, scope) {
    box.textContent = '';
    box.hidden = true;
    scope.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  }

  // ── 목록 ───────────────────────────────────────────────
  async function showList(route, opts) {
    const req = ++state.listReq;
    state.lastListUrl = location.pathname + location.search;
    renderListHead(route);
    if (opts.focus) $('list-heading').focus({ preventScroll: true });
    const status = $('list-status');
    const list = $('post-list');
    status.replaceChildren(t('list.loading'));
    list.setAttribute('aria-busy', 'true');
    const qs = new URLSearchParams();
    if (route.board) qs.set('board', route.board);
    if (route.page > 1) qs.set('page', String(route.page));
    if (route.q) qs.set('q', route.q);
    let data;
    try {
      data = await api('/api/posts' + (qs.toString() ? '?' + qs : ''));
    } catch (err) {
      if (req !== state.listReq) return;
      state.listData = null;
      list.removeAttribute('aria-busy');
      list.replaceChildren();
      $('pager').hidden = true;
      $('search-status').hidden = true;
      status.replaceChildren(h('p', { class: 'empty' }, errorText(err)));
      return;
    }
    if (req !== state.listReq) return;
    state.listData = { route, data };
    renderList(route, data);
  }
  function renderListHead(route) {
    $('list-heading').textContent = t(route.board ? 'board.' + route.board : 'board.all');
    $('board-desc').textContent = t('board.desc.' + (route.board || 'all'));
    document.title = (route.board ? t('board.' + route.board) + ' · ' : '') + t('meta.title');
    $('search-input').value = route.q;
    $('write-link').setAttribute('href', url({ write: true, board: route.board || null }));
  }
  function renderList(route, data) {
    const list = $('post-list');
    const status = $('list-status');
    list.removeAttribute('aria-busy');
    list.classList.toggle('is-gallery', route.board === 'showcase');
    const search = $('search-status');
    if (data.q) {
      search.hidden = false;
      $('search-result').textContent = t('list.results', { q: data.q, n: data.total });
      $('clear-search').setAttribute('href', listUrl(route.board));
    } else {
      search.hidden = true;
    }
    list.replaceChildren(...data.items.map((item) => postItem(item, !route.board, route.board === 'showcase')));
    status.replaceChildren(data.items.length ? '' : h('p', { class: 'empty' }, t(data.q ? 'list.emptySearch' : 'list.empty')));
    renderPager(route, data);
  }
  function postItem(p, showBoard, gallery) {
    const lang = safeLang(p.lang);
    const tags = [];
    if (p.is_pinned) tags.push(badge('notice', t('badge.notice')));
    if (showBoard) tags.push(badge('board', t('board.' + p.board)));
    if (p.is_secret) tags.push(badge('secret', icon('lock'), t('badge.secret')));
    if (p.answered && p.board === 'qna') tags.push(badge('answered', t('badge.answered')));
    const title = p.is_secret
      ? h('span', { class: 'pi-title muted' }, t('list.secretTitle'))
      : h('span', { class: 'pi-title', lang }, p.title);
    const meta = h('span', { class: 'pi-meta' },
      authorNode(p),
      timeNode(p.created_at, false),
      p.comment_count ? h('span', null, t('list.comments', { n: p.comment_count })) : null,
      p.image_count ? h('span', null, t('list.photos', { n: p.image_count })) : null,
      langTag(lang));
    const text = h('span', { class: 'pi-text' },
      h('span', { class: 'pi-top' }, tags),
      title,
      p.excerpt ? h('span', { class: 'pi-excerpt', lang }, p.excerpt) : null,
      meta);
    let thumb = null;
    if (p.thumb) thumb = h('img', { class: 'pi-thumb', src: p.thumb, alt: '', loading: 'lazy', decoding: 'async', width: 96, height: 72 });
    else if (gallery) thumb = h('span', { class: 'pi-thumb placeholder', 'aria-hidden': 'true' }, icon('image'));
    return h('li', { class: 'post-item' + (p.is_pinned ? ' pinned' : '') },
      h('a', { class: 'post-link', href: url({ post: p.id }), 'data-nav': '' }, text, thumb));
  }
  function renderPager(route, data) {
    const nav = $('pager');
    if (data.pages <= 1) {
      nav.hidden = true;
      nav.replaceChildren();
      return;
    }
    const cur = data.page;
    const last = data.pages;
    const link = (n, label, extra) => h('a', Object.assign({ href: listUrl(route.board, n, route.q), 'data-nav': '' }, extra), label);
    const items = [];
    items.push(cur > 1 ? link(cur - 1, '‹ ' + t('pager.prev'), { rel: 'prev' }) : h('span', { class: 'disabled', 'aria-hidden': 'true' }, '‹ ' + t('pager.prev')));
    const pages = new Set([1, last]);
    for (let n = cur - 2; n <= cur + 2; n += 1) if (n >= 1 && n <= last) pages.add(n);
    let prev = 0;
    for (const n of [...pages].sort((a, b) => a - b)) {
      if (n - prev > 1) items.push(h('span', { class: 'gap', 'aria-hidden': 'true' }, '…'));
      const label = t('pager.page', { n });
      items.push(n === cur ? h('span', { 'aria-current': 'page', 'aria-label': label }, String(n)) : link(n, String(n), { 'aria-label': label }));
      prev = n;
    }
    items.push(cur < last ? link(cur + 1, t('pager.next') + ' ›', { rel: 'next' }) : h('span', { class: 'disabled', 'aria-hidden': 'true' }, t('pager.next') + ' ›'));
    nav.replaceChildren(...items);
    nav.hidden = false;
  }

  // ── 글 보기 ────────────────────────────────────────────
  async function showPost(id, opts) {
    const req = ++state.postReq;
    const view = $('view-post');
    state.postData = null;
    view.removeAttribute('aria-labelledby');
    view.replaceChildren(backLink(), h('p', { class: 'status', role: 'status' }, t('list.loading')));
    document.title = t('meta.title');
    const pw = state.secretPw.get(id);
    try {
      const data = await api('/api/posts/' + id, { headers: pw ? { 'X-Post-Password': encodeURIComponent(pw) } : undefined });
      if (req !== state.postReq) return;
      state.postData = data;
      renderPost(data, opts);
    } catch (err) {
      if (req !== state.postReq) return;
      if ((err.code === 'secret_locked' || err.code === 'wrong_password') && err.data.post) {
        state.secretPw.delete(id);
        renderLocked(err.data.post, err.code === 'wrong_password' ? errorText(err) : '', opts);
      } else {
        const message = err.code === 'not_found' ? t('post.notFound') : errorText(err);
        view.replaceChildren(backLink(), h('p', { class: 'empty', role: 'alert' }, message));
      }
    }
  }
  function renderPost(data, opts) {
    const post = data.post;
    const lang = safeLang(post.lang);
    const view = $('view-post');
    const heading = h('h2', { id: 'post-heading', tabindex: '-1', lang }, post.title);
    const tags = h('p', { class: 'post-tags' },
      h('a', { href: listUrl(post.board), 'data-nav': '' }, t('board.' + post.board)),
      post.is_pinned ? badge('notice', t('badge.notice')) : null,
      post.is_secret ? badge('secret', icon('lock'), t('badge.secret')) : null,
      post.answered && post.board === 'qna' ? badge('answered', t('badge.answered')) : null);
    const meta = h('p', { class: 'meta' }, authorNode(post), timeNode(post.created_at, true), langTag(lang));
    const photos = post.images && post.images.length
      ? h('ul', { class: 'post-photos', 'aria-label': t('post.photosLabel') }, post.images.map((img, i) => h('li', null,
        h('a', { href: img.url, target: '_blank', rel: 'noopener' },
          h('img', { src: img.url, width: img.width, height: img.height, alt: t('post.photoAlt', { n: i + 1 }), loading: i ? 'lazy' : 'eager', decoding: 'async' })))))
      : null;
    const actions = post.is_admin ? null : h('div', { class: 'post-actions' },
      post.is_secret ? null : h('button', { class: 'btn small ghost', type: 'button', onclick: () => openReport('post', post.id) }, icon('flag'), t('post.report')),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => openDelete('post', post.id) }, icon('trash'), t('post.delete')));
    const article = h('article', { class: 'post', 'aria-labelledby': 'post-heading' },
      h('header', { class: 'post-head' }, tags, heading, meta),
      h('div', { class: 'post-body', lang }, linkify(post.body)),
      photos,
      actions);
    view.setAttribute('aria-labelledby', 'post-heading');
    view.replaceChildren(backLink(post.board), article, commentsSection(post, data.comments));
    document.title = post.title + ' · ' + t('meta.title');
    if (opts.focus) heading.focus({ preventScroll: true });
  }
  function renderLocked(stub, message, opts) {
    const view = $('view-post');
    const input = h('input', { id: 'lock-pass', type: 'password', maxlength: LIMITS.pwMax, autocomplete: 'current-password', required: true, 'aria-describedby': 'lock-desc' });
    const error = h('p', { class: 'form-error', id: 'lock-error', role: 'alert', hidden: !message }, message || '');
    const heading = h('h2', { id: 'post-heading', tabindex: '-1' }, icon('lock'), t('secret.title'));
    const submit = h('button', { class: 'btn primary', type: 'submit' }, t('secret.open'));
    const form = h('form', { class: 'inline-form', novalidate: true },
      h('label', { for: 'lock-pass', class: 'sr-only' }, t('secret.password')), input, submit);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input.value) {
        input.focus();
        return;
      }
      setBusy(submit, true, t('secret.open'));
      state.secretPw.set(stub.id, input.value);
      showPost(stub.id, { focus: true });
    });
    view.setAttribute('aria-labelledby', 'post-heading');
    view.replaceChildren(backLink(stub.board), h('div', { class: 'locked' },
      h('p', { class: 'post-tags' }, h('a', { href: listUrl(stub.board), 'data-nav': '' }, t('board.' + stub.board)), badge('secret', icon('lock'), t('badge.secret'))),
      heading,
      h('p', { id: 'lock-desc' }, t('secret.desc')),
      h('p', { class: 'meta' }, authorNode(stub), timeNode(stub.created_at, true), langTag(stub.lang)),
      error,
      form));
    document.title = t('secret.title') + ' · ' + t('meta.title');
    if (message) input.focus();
    else if (opts.focus) heading.focus({ preventScroll: true });
  }

  // ── 댓글 ───────────────────────────────────────────────
  function commentItem(c, post) {
    const lang = safeLang(c.lang);
    const actions = c.is_admin ? null : h('span', { class: 'c-actions' },
      post.is_secret ? null : h('button', { class: 'btn small ghost', type: 'button', onclick: () => openReport('comment', c.id) }, t('post.report')),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => openDelete('comment', c.id) }, t('post.delete')));
    return h('li', { class: 'comment' + (c.is_admin ? ' official' : ''), id: 'c' + c.id },
      h('div', { class: 'c-head' }, h('span', { class: 'meta' }, authorNode(c), timeNode(c.created_at, true), langTag(lang)), actions),
      h('div', { class: 'c-body', lang }, linkify(c.body)));
  }
  function updateCommentCount() {
    const n = state.postData ? state.postData.comments.length : 0;
    const heading = $('comments-heading');
    if (heading) heading.textContent = t('comments.title', { n });
    const empty = $('comments-empty');
    if (empty) empty.hidden = n > 0;
  }
  function commentsSection(post, comments) {
    const list = h('ol', { class: 'comment-list', id: 'comment-list' }, comments.map((c) => commentItem(c, post)));
    return h('section', { class: 'comments', 'aria-labelledby': 'comments-heading' },
      h('h3', { id: 'comments-heading' }, t('comments.title', { n: comments.length })),
      h('p', { class: 'empty', id: 'comments-empty', hidden: comments.length > 0 }, t('comments.empty')),
      list,
      commentForm(post));
  }
  function commentForm(post) {
    const f = {};
    f.body = h('textarea', { id: 'c-body', rows: 4, maxlength: LIMITS.comment, required: true, 'aria-describedby': 'c-body-count' });
    f.counter = h('p', { class: 'counter', id: 'c-body-count' }, '0 / ' + LIMITS.comment);
    f.nick = h('input', { id: 'c-nick', type: 'text', maxlength: LIMITS.nick, autocomplete: 'nickname', 'aria-describedby': 'c-nick-hint' });
    f.pass = h('input', { id: 'c-pass', type: 'password', minlength: LIMITS.pwMin, maxlength: LIMITS.pwMax, autocomplete: 'new-password', required: true, 'aria-describedby': 'c-pass-hint' });
    f.website = h('input', { id: 'c-website', type: 'text', tabindex: '-1', autocomplete: 'off' });
    f.error = h('p', { class: 'form-error', id: 'c-error', role: 'alert', hidden: true });
    f.submit = h('button', { class: 'btn primary', type: 'submit' }, t('comments.submit'));
    f.body.addEventListener('input', () => updateCounter(f.body, f.counter, LIMITS.comment));
    f.form = h('form', { class: 'form-card comment-form', novalidate: true, 'aria-labelledby': 'c-form-title' },
      h('h3', { id: 'c-form-title' }, t('comments.write')),
      post.is_secret ? h('p', { class: 'hint' }, t('comments.secretNote')) : null,
      h('div', { class: 'field' }, h('label', { for: 'c-body' }, t('comments.body')), f.body, f.counter),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { for: 'c-nick' }, t('write.nickname')), f.nick, h('p', { class: 'hint', id: 'c-nick-hint' }, t('write.nicknameHint'))),
        h('div', { class: 'field' }, h('label', { for: 'c-pass' }, t('write.password')), f.pass, h('p', { class: 'hint', id: 'c-pass-hint' }, t('comments.passwordHint', { min: LIMITS.pwMin })))),
      h('div', { class: 'hp', 'aria-hidden': 'true' }, h('label', { for: 'c-website' }, t('write.honeypot')), f.website),
      f.error,
      h('div', { class: 'actions' }, f.submit));
    f.form.addEventListener('submit', (e) => submitComment(e, post, f));
    ensureToken().catch(() => {});
    return f.form;
  }
  async function submitComment(e, post, f) {
    e.preventDefault();
    if (f.form.dataset.busy) return;
    clearError(f.error, f.form);
    const body = f.body.value.trim();
    if (!body || chars(body) > LIMITS.comment) return showError(f.error, t('err.body_length', { max: LIMITS.comment }), f.body);
    if (chars(f.nick.value.trim()) > LIMITS.nick) return showError(f.error, t('err.nickname_length', { max: LIMITS.nick }), f.nick);
    const pw = f.pass.value;
    if (chars(pw) < LIMITS.pwMin || chars(pw) > LIMITS.pwMax) {
      return showError(f.error, t('err.password_length', { min: LIMITS.pwMin, max: LIMITS.pwMax }), f.pass);
    }
    f.form.dataset.busy = '1';
    setBusy(f.submit, true, t('write.submitting'));
    try {
      const payload = { body: f.body.value, nickname: f.nick.value, password: pw, lang: state.lang, website: f.website.value };
      if (post.is_secret) payload.post_password = state.secretPw.get(post.id) || '';
      const res = await withToken((token) => api('/api/posts/' + post.id + '/comments', { method: 'POST', json: Object.assign({ form_token: token }, payload) }));
      if (state.postData && state.postData.post.id === post.id) state.postData.comments.push(res.comment);
      const list = $('comment-list');
      if (list) list.append(commentItem(res.comment, post));
      updateCommentCount();
      f.body.value = '';
      f.pass.value = '';
      updateCounter(f.body, f.counter, LIMITS.comment);
      toast(t('toast.commented'));
    } catch (err) {
      const fields = { body_length: f.body, banned_word: f.body, too_many_links: f.body, nickname_length: f.nick, nickname_reserved: f.nick, password_length: f.pass };
      showError(f.error, errorText(err), fields[err.code]);
    } finally {
      delete f.form.dataset.busy;
      setBusy(f.submit, false, t('comments.submit'));
    }
  }
  function removeComment(id) {
    const li = $('c' + id);
    if (li) li.remove();
    if (state.postData) state.postData.comments = state.postData.comments.filter((c) => c.id !== id);
    updateCommentCount();
  }

  // ── 지우기 · 신고 ──────────────────────────────────────
  let dialogTarget = null;
  let dialogReturn = null;
  function openDialog(dialog, target) {
    dialogTarget = target;
    dialogReturn = document.activeElement;
    const error = dialog.querySelector('.form-error');
    clearError(error, dialog);
    dialog.querySelector('form').reset();
    dialog.showModal();
  }
  function closeDialog(dialog) {
    if (dialog.open) dialog.close();
  }
  function openDelete(kind, id) {
    $('dlg-delete-title').textContent = t(kind === 'post' ? 'dlg.deletePost' : 'dlg.deleteComment');
    openDialog($('dlg-delete'), { kind, id });
    $('dlg-delete-pass').focus();
  }
  function openReport(kind, id) {
    openDialog($('dlg-report'), { kind, id });
    const first = $('dlg-report').querySelector('input[name="reason"]');
    if (first) first.focus();
  }
  async function submitDelete(e) {
    e.preventDefault();
    const target = dialogTarget;
    const input = $('dlg-delete-pass');
    const error = $('dlg-delete-error');
    const button = e.submitter || $('dlg-delete-form').querySelector('button[type="submit"]');
    clearError(error, $('dlg-delete'));
    if (!input.value) return showError(error, t('err.password_length', { min: LIMITS.pwMin, max: LIMITS.pwMax }), input);
    setBusy(button, true, t('dlg.deleteConfirm'));
    try {
      const path = target.kind === 'post' ? '/api/posts/' + target.id : '/api/comments/' + target.id;
      await api(path, { method: 'DELETE', json: { password: input.value } });
      closeDialog($('dlg-delete'));
      toast(t('toast.deleted'));
      if (target.kind === 'post') {
        state.secretPw.delete(target.id);
        loadBoards();
        go(state.lastListUrl || url({}), { replace: true, force: true });
      } else {
        removeComment(target.id);
      }
    } catch (err) {
      showError(error, errorText(err), err.code === 'wrong_password' ? input : null);
    } finally {
      setBusy(button, false, t('dlg.deleteConfirm'));
    }
  }
  async function submitReport(e) {
    e.preventDefault();
    const target = dialogTarget;
    const form = $('dlg-report-form');
    const error = $('dlg-report-error');
    const button = e.submitter || form.querySelector('button[type="submit"]');
    clearError(error, $('dlg-report'));
    const reason = form.querySelector('input[name="reason"]:checked');
    if (!reason) return showError(error, t('err.bad_reason'), form.querySelector('input[name="reason"]'));
    const detail = $('dlg-report-detail').value;
    if (chars(detail.trim()) > LIMITS.detail) return showError(error, t('err.detail_length', { max: LIMITS.detail }), $('dlg-report-detail'));
    setBusy(button, true, t('dlg.reportSubmit'));
    try {
      const path = (target.kind === 'post' ? '/api/posts/' : '/api/comments/') + target.id + '/report';
      const res = await api(path, { method: 'POST', json: { reason: reason.value, detail } });
      closeDialog($('dlg-report'));
      toast(t(res.hidden ? 'toast.reportedHidden' : 'toast.reported'));
      if (res.hidden && target.kind === 'post') {
        loadBoards();
        go(state.lastListUrl || url({}), { replace: true, force: true });
      } else if (res.hidden) {
        removeComment(target.id);
      }
    } catch (err) {
      showError(error, errorText(err), null);
    } finally {
      setBusy(button, false, t('dlg.reportSubmit'));
    }
  }

  // ── 글쓰기 ─────────────────────────────────────────────
  function showWrite(route, entering, opts) {
    document.title = t('write.title') + ' · ' + t('meta.title');
    const back = state.lastListUrl || listUrl(route.board);
    $('write-back').setAttribute('href', back);
    $('w-cancel').setAttribute('href', back);
    if (entering) {
      resetWriteForm(route.board || 'free');
      ensureToken().catch(() => {});
    }
    if (opts.focus) $('write-heading').focus({ preventScroll: true });
  }
  function resetWriteForm(board) {
    $('write-form').reset();
    $('w-board').value = BOARDS.includes(board) ? board : 'free';
    $('w-lang').value = state.lang;
    clearPhotos();
    clearError($('w-error'), $('write-form'));
    state.dirty = false;
    syncBoardFields();
    updateCounter($('w-body'), $('w-body-count'), LIMITS.body);
  }
  function syncBoardFields() {
    const board = $('w-board').value;
    $('w-secret-field').hidden = board !== 'qna';
    if (board !== 'qna') $('w-secret').checked = false;
    $('w-photos-field').hidden = board !== 'showcase';
  }
  function clearPhotos() {
    state.photos.forEach((p) => p.url && URL.revokeObjectURL(p.url));
    state.photos = [];
    renderPreviews();
  }
  function renderPreviews() {
    const list = $('w-previews');
    list.replaceChildren(...state.photos.map((p, i) => (p.busy
      ? h('li', { class: 'busy' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }))
      : h('li', null,
        h('img', { src: p.url, alt: t('post.photoAlt', { n: i + 1 }) }),
        h('button', { type: 'button', 'aria-label': t('write.removePhoto', { n: i + 1 }), onclick: () => removePhoto(i) }, icon('x'))))));
    $('w-photo-count').textContent = t('write.photoCount', { n: state.photos.length, max: LIMITS.images });
    $('w-photos-button').disabled = state.photos.length >= LIMITS.images;
  }
  function removePhoto(index) {
    const [removed] = state.photos.splice(index, 1);
    if (removed && removed.url) URL.revokeObjectURL(removed.url);
    renderPreviews();
    $('w-photos-button').focus();
  }
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const src = URL.createObjectURL(file);
      img.onload = () => resolve({ img, src });
      img.onerror = () => {
        URL.revokeObjectURL(src);
        reject(new Error('read'));
      };
      img.src = src;
    });
  }
  function canvasBlob(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }
  // 브라우저에서 한 번 다시 그린다: 위치(EXIF GPS) 같은 정보가 이 기기를 떠나지 않고, 큰 화면 캡처도 8MB 안으로 줄어든다.
  // 서버는 이것과 상관없이 다시 확인하고 다시 그린다.
  async function preparePhoto(file) {
    if (file.type && !file.type.startsWith('image/')) throw new Error('type');
    let loaded;
    try {
      loaded = await loadImage(file);
    } catch (e) {
      if (/^image\/(jpeg|png|webp|gif)$/.test(file.type) && file.size <= LIMITS.imageBytes) return file;   // 서버에 맡긴다
      throw new Error('read');
    }
    const { img, src } = loaded;
    try {
      const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
      const width = Math.max(1, Math.round(img.naturalWidth * scale));
      const height = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);
      let blob = await canvasBlob(canvas, 'image/webp', 0.9);
      if (!blob || blob.type !== 'image/webp') {
        ctx.globalCompositeOperation = 'destination-over';   // WebP 를 못 만드는 브라우저: 흰 바탕 JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        blob = await canvasBlob(canvas, 'image/jpeg', 0.9);
      }
      if (!blob || blob.size > LIMITS.imageBytes) throw new Error('read');
      return new File([blob], blob.type === 'image/webp' ? 'photo.webp' : 'photo.jpg', { type: blob.type });
    } finally {
      URL.revokeObjectURL(src);
    }
  }
  async function addPhotos(files) {
    clearError($('w-error'), $('write-form'));
    for (const file of files) {
      if (state.photos.length >= LIMITS.images) {
        showError($('w-error'), t('err.too_many_images', { max: LIMITS.images }), null);
        break;
      }
      const entry = { file: null, url: null, busy: true };
      state.photos.push(entry);
      renderPreviews();
      try {
        entry.file = await preparePhoto(file);
        entry.url = URL.createObjectURL(entry.file);
        entry.busy = false;
        state.dirty = true;
      } catch (err) {
        state.photos.splice(state.photos.indexOf(entry), 1);
        showError($('w-error'), t(err.message === 'type' ? 'err.photoType' : 'err.photoRead', { name: file.name }), null);
      }
      renderPreviews();
    }
  }
  async function submitPost(e) {
    e.preventDefault();
    if (state.busy) return;
    const error = $('w-error');
    clearError(error, $('write-form'));
    const board = $('w-board').value;
    const title = $('w-title').value.trim();
    const body = $('w-body').value.trim();
    const pw = $('w-pass').value;
    if (!title || chars(title) > LIMITS.title) return showError(error, t('err.title_length', { max: LIMITS.title }), $('w-title'));
    if (!body || chars(body) > LIMITS.body) return showError(error, t('err.body_length', { max: LIMITS.body }), $('w-body'));
    if (chars($('w-nick').value.trim()) > LIMITS.nick) return showError(error, t('err.nickname_length', { max: LIMITS.nick }), $('w-nick'));
    if (chars(pw) < LIMITS.pwMin || chars(pw) > LIMITS.pwMax) {
      return showError(error, t('err.password_length', { min: LIMITS.pwMin, max: LIMITS.pwMax }), $('w-pass'));
    }
    if (state.photos.some((p) => p.busy)) return;   // 사진을 아직 준비하는 중
    const fd = new FormData();
    fd.set('board', board);
    fd.set('title', $('w-title').value);
    fd.set('body', $('w-body').value);
    fd.set('nickname', $('w-nick').value);
    fd.set('password', pw);
    fd.set('lang', $('w-lang').value);
    if (board === 'qna' && $('w-secret').checked) fd.set('secret', '1');
    fd.set('website', $('w-website').value);
    if (board === 'showcase') state.photos.forEach((p) => fd.append('images', p.file, p.file.name));
    state.busy = true;
    $('write-form').setAttribute('aria-busy', 'true');
    setBusy($('w-submit'), true, t('write.submitting'));
    try {
      const res = await withToken((token) => {
        fd.set('form_token', token);
        return api('/api/posts', { method: 'POST', form: fd });
      });
      if (res.post && res.post.is_secret) state.secretPw.set(res.id, pw);
      state.dirty = false;
      clearPhotos();
      $('write-form').reset();
      toast(t('toast.posted'));
      loadBoards();
      go(url({ post: res.id }), { replace: true, force: true });
    } catch (err) {
      const field = WRITE_FIELDS[err.code] ? $(WRITE_FIELDS[err.code]) : null;
      showError(error, errorText(err), field && !field.closest('[hidden]') ? field : null);
      if (!field) error.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } finally {
      state.busy = false;
      $('write-form').removeAttribute('aria-busy');
      setBusy($('w-submit'), false, t('write.submit'));
    }
  }

  // ── 언어 바꾸기 ────────────────────────────────────────
  function changeLang(lang) {
    state.lang = lang;
    state.langParam = lang;
    try {
      localStorage.setItem(STORE_KEY, lang);
    } catch (e) { /* 저장 못 해도 이번 방문에는 적용 */ }
    history.replaceState(null, '', withLang(location.pathname + location.search));
    state.lastSearch = location.search;
    state.lastUrl = location.pathname + location.search;
    if (state.lastListUrl) state.lastListUrl = withLang(state.lastListUrl);
    applyStatic();
    const route = readRoute();
    updateTabs(route);
    if (route.view === 'list') {
      renderListHead(route);
      if (state.listData) renderList(state.listData.route, state.listData.data);
      else showList(route, {});
    } else if (route.view === 'post') {
      if (state.postData) {
        const keep = ['c-body', 'c-nick', 'c-pass'].map((id) => ($(id) ? $(id).value : ''));
        renderPost(state.postData, {});
        ['c-body', 'c-nick', 'c-pass'].forEach((id, i) => { if ($(id)) $(id).value = keep[i]; });
        if ($('c-body')) updateCounter($('c-body'), $('c-body-count'), LIMITS.comment);
      } else {
        showPost(route.id, {});
      }
    } else {
      document.title = t('write.title') + ' · ' + t('meta.title');
      updateCounter($('w-body'), $('w-body-count'), LIMITS.body);
    }
  }

  // ── 시작 ───────────────────────────────────────────────
  function bind() {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-nav]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const dest = new URL(a.href, location.href);
      if (dest.origin !== location.origin || dest.pathname !== BASE) return;
      e.preventDefault();
      go(dest.pathname + dest.search);
    });
    window.addEventListener('popstate', () => {
      if (location.search === state.lastSearch) return;      // 같은 쪽 안의 #이동
      if (!leaveOk()) {
        history.pushState(null, '', state.lastUrl);
        return;
      }
      state.dirty = false;
      render({ focus: true });
    });
    window.addEventListener('beforeunload', (e) => {
      if (state.view === 'write' && state.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    $('lang-select').addEventListener('change', (e) => changeLang(matchLang(e.target.value) || FALLBACK_LANG));
    $('search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const route = readRoute();
      go(listUrl(route.board, 1, $('search-input').value.trim().slice(0, LIMITS.query)));
    });
    const form = $('write-form');
    form.addEventListener('submit', submitPost);
    form.addEventListener('input', (e) => {
      if (e.target.id !== 'w-website') state.dirty = true;
      if (e.target.id === 'w-body') updateCounter($('w-body'), $('w-body-count'), LIMITS.body);
    });
    $('w-board').addEventListener('change', syncBoardFields);
    $('w-photos-button').addEventListener('click', () => $('w-photos').click());
    $('w-photos').addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length) addPhotos(files);
    });
    $('dlg-delete-form').addEventListener('submit', submitDelete);
    $('dlg-report-form').addEventListener('submit', submitReport);
    document.querySelectorAll('dialog').forEach((dialog) => {
      dialog.addEventListener('click', (e) => {
        if (e.target.closest('[data-close]')) closeDialog(dialog);
        else if (e.target === dialog) closeDialog(dialog);   // 바깥(배경)을 누르면 닫기
      });
      dialog.addEventListener('close', () => {
        if (dialogReturn && document.contains(dialogReturn)) dialogReturn.focus();
        dialogReturn = null;
      });
    });
  }

  function init() {
    if (!I18N) return;
    state.lang = detectLang();
    bind();
    applyStatic();
    render({ focus: false });
    loadBoards();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

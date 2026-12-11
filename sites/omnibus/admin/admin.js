/* Omnibus 커뮤니티 관리 화면 — 운영자용(한국어). 빌드 없는 바닐라 JS.
   - /admin/ 과 /api/admin/* 은 Cloudflare Access(이메일 코드) 뒤에 있다. Access 를 통과한 요청에는 Cloudflare 가
     Cf-Access-Jwt-Assertion 헤더를 붙이고, 서버가 그 토큰(서명·aud·만료·이메일)을 직접 확인한다.
   - 쓰기 요청에는 X-Admin-Request: 1 을 붙인다(없으면 서버가 거절 — 다른 사이트가 보내는 위조 요청 막기)
   - 사용자가 쓴 글은 textContent 로만 넣는다(innerHTML 을 쓰지 않는다)
   주소: ?view=reported|hidden|unanswered|recent|notice · ?post=<번호> */
(function () {
  'use strict';

  const APP = 'Omnibus';                    // 앱 이름 — 바뀌면 여기만 고친다
  const TITLE = APP + ' 커뮤니티 관리';
  const OFFICIAL = APP + ' 운영자';
  const BASE = '/admin/';
  const BOARDS = { qna: '문의하기', ideas: '기능 추가 요청', free: '자유게시판', showcase: '어떻게 꾸몄어요' };
  const VIEWS = { reported: '신고 들어온 것', hidden: '숨긴 것', unanswered: '답 없는 문의', recent: '최근 글·댓글', notice: '공지 쓰기' };
  const EMPTY = { reported: '확인할 신고가 없어요.', hidden: '숨긴 글·댓글이 없어요.', unanswered: '답을 기다리는 문의가 없어요.', recent: '아직 글이 없어요.' };
  const REASONS = { spam: '광고·도배', abuse: '욕설·괴롭힘·차별', personal: '개인정보 노출', illegal: '불법·음란물', other: '기타' };
  const LANGS = { ko: '한국어', en: 'English', ja: '日本語', 'zh-Hans': '简体中文' };
  const HIDDEN_REASONS = { reports: '신고가 쌓여 자동으로 숨김', admin: '운영자가 숨김' };
  const DONE = { hide: '숨겼어요.', unhide: '다시 보이게 했어요(지금까지의 신고는 확인한 것으로).', delete: '지웠어요.', pin: '맨 위에 고정했어요.', unpin: '고정을 풀었어요.' };
  const ERRORS = {
    admin_disabled: '관리 기능이 꺼져 있어요 — 서버 .env 의 CF_ACCESS_TEAM · CF_ACCESS_AUD · ADMIN_EMAILS 를 확인하세요.',
    admin_unauthorized: 'Cloudflare Access 토큰이 오지 않았어요. 이 주소가 Access 앱에 들어 있는지 확인하고 새로고침하세요.',
    admin_forbidden: '관리자 확인에 실패했어요(허용되지 않은 계정이거나 로그인이 만료됨). 새로고침해서 다시 로그인하세요.',
    admin_unavailable: 'Cloudflare Access 공개 키를 받지 못했어요. 잠시 후 다시 해 주세요.',
    access_expired: 'Access 로그인이 만료됐어요. 새로고침해서 다시 로그인하세요.',
    network: '서버에 닿지 않아요(로그인이 만료됐을 수도 있어요). 새로고침해 주세요.',
  };

  const state = { lastQueue: 'reported', req: 0 };
  const $ = (id) => document.getElementById(id);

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
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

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
    const method = options.method || 'GET';
    const init = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', redirect: 'manual' };
    if (method !== 'GET') init.headers['X-Admin-Request'] = '1';
    if (options.json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.json);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new ApiErr(0, 'network');
    }
    if (res.type === 'opaqueredirect') throw new ApiErr(401, 'access_expired');   // Access 가 로그인 화면으로 돌림
    let data = null;
    try {
      data = await res.json();
    } catch (e) { /* JSON 이 아님 */ }
    if (!res.ok) throw new ApiErr(res.status, data && typeof data.error === 'string' ? data.error : 'generic', data);
    if (!data) throw new ApiErr(res.status, 'generic');
    return data;
  }
  function errorText(err) {
    if (ERRORS[err.code]) return ERRORS[err.code];
    if (err.code === 'rate_limited') return '요청이 너무 많아요. 잠시 후 다시 해 주세요.';
    const detail = err.data && err.data.message ? ' — ' + err.data.message : '';
    return '처리하지 못했어요 (' + (err.status || '-') + ' ' + err.code + detail + ')';
  }
  function banner(message, isError) {
    const el = $('banner');
    el.textContent = message || '';
    el.hidden = !message;
    el.classList.toggle('error', Boolean(isError));
  }
  let toastTimer = 0;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.textContent = ''; }, 3500);
  }
  function fmt(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }
  function url(params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {})) if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
    const qs = search.toString();
    return BASE + (qs ? '?' + qs : '');
  }
  function route() {
    const params = new URLSearchParams(location.search);
    const post = parseInt(params.get('post') || '', 10);
    if (post > 0) return { view: 'post', id: post };
    const view = params.get('view');
    return { view: VIEWS[view] ? view : 'reported' };
  }
  function go(path) {
    history.pushState(null, '', path);
    render(true);
  }
  function render(focus) {
    const r = route();
    document.querySelectorAll('.tabs a').forEach((a) => {
      if (a.dataset.view === r.view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    banner('');
    state.req += 1;
    if (r.view === 'post') showDetail(r.id, state.req);
    else if (r.view === 'notice') showNotice();
    else {
      state.lastQueue = r.view;
      showQueue(r.view, 1, false, state.req);
    }
    if (focus) {
      window.scrollTo(0, 0);
      $('main').focus({ preventScroll: true });
    }
  }

  // ── 카드(글·댓글 하나) ─────────────────────────────────
  function card(item, opts) {
    const options = opts || {};
    const isPost = item.type === 'post';
    const classes = ['card'];
    if (item.is_deleted) classes.push('is-deleted');
    else if (item.is_hidden) classes.push('is-hidden');
    if (item.is_admin) classes.push('is-official');
    const board = isPost ? item.board : item.post.board;
    const tags = h('div', { class: 'tags' },
      h('span', { class: 'tag kind' }, (isPost ? '글 #' : '댓글 #') + item.id),
      h('span', { class: 'tag' }, BOARDS[board] || board),
      item.is_admin ? h('span', { class: 'tag official' }, OFFICIAL) : null,
      item.is_deleted ? h('span', { class: 'tag danger' }, item.deleted_by === 'author' ? '작성자가 지움' : '운영자가 지움') : null,
      item.is_hidden ? h('span', { class: 'tag warn' }, HIDDEN_REASONS[item.hidden_reason] || '숨김') : null,
      isPost && item.is_secret ? h('span', { class: 'tag' }, '비밀글') : null,
      !isPost && item.post.is_secret ? h('span', { class: 'tag' }, '비밀글의 댓글') : null,
      isPost && item.is_pinned ? h('span', { class: 'tag' }, '고정') : null,
      isPost && board === 'qna' && !item.is_admin ? h('span', { class: item.answered ? 'tag ok' : 'tag warn' }, item.answered ? '답변함' : '답 없음') : null,
      item.reports.open ? h('span', { class: 'tag danger' }, '확인 안 한 신고 ' + item.reports.open) : null);
    const title = isPost
      ? h('h2', null, h('a', { href: url({ post: item.id }), 'data-nav': '', lang: item.lang }, item.title))
      : h('h2', null, h('a', { href: url({ post: item.post.id }), 'data-nav': '' }, '글 #' + item.post.id + ' ',
        h('span', { class: 'muted', lang: item.lang }, '«' + (item.post.title || '') + '»'), ' 에 단 댓글'));
    const meta = h('p', { class: 'meta' },
      h('span', null, item.is_admin ? OFFICIAL : item.nickname),
      h('time', { datetime: item.created_at }, fmt(item.created_at)),
      h('span', null, LANGS[item.lang] || item.lang),
      isPost ? h('span', null, '댓글 ' + item.comment_count) : null);
    const photos = isPost && item.images && item.images.length
      ? h('div', { class: 'photos' }, item.images.map((img, i) => h('a', { href: img.url, target: '_blank', rel: 'noopener' },
        h('img', { src: img.url, alt: '사진 ' + (i + 1), loading: 'lazy', width: img.width, height: img.height }))))
      : null;
    const reports = item.reports.total
      ? h('details', { class: 'reports', open: item.reports.open > 0 },
        h('summary', null, '신고 ' + item.reports.total + '건 (확인 안 한 것 ' + item.reports.open + ')'),
        h('ul', null, item.reports.recent.map((r) => h('li', { class: r.open ? null : 'closed' },
          REASONS[r.reason] || r.reason, r.detail ? ' — ' + r.detail : '', ' · ', fmt(r.created_at), r.open ? '' : ' (확인함)'))))
      : null;
    const article = h('article', { class: classes.join(' '), id: item.type + '-' + item.id },
      tags, title, meta, h('div', { class: 'body', lang: item.lang }, item.body), photos, reports);
    if (!item.is_deleted) {
      const actions = h('div', { class: 'actions' });
      if (isPost && !options.detail) actions.append(h('a', { class: 'btn', href: url({ post: item.id }), 'data-nav': '' }, '자세히 · 답하기'));
      if (!isPost && !options.detail) actions.append(h('a', { class: 'btn', href: url({ post: item.post.id }), 'data-nav': '' }, '글 보기'));
      actions.append(button(item.is_hidden ? '다시 보이기' : '숨기기', () => act(item, item.is_hidden ? 'unhide' : 'hide', options)));
      if (isPost) actions.append(button(item.is_pinned ? '고정 풀기' : '맨 위에 고정', () => act(item, item.is_pinned ? 'unpin' : 'pin', options)));
      actions.append(button('지우기', () => act(item, 'delete', options), 'danger'));
      article.append(actions);
    }
    return article;
  }
  function button(label, onclick, kind) {
    return h('button', { class: 'btn' + (kind ? ' ' + kind : ''), type: 'button', onclick }, label);
  }
  async function act(item, action, options) {
    if (action === 'delete') {
      const what = item.type === 'post' ? '이 글(사진 포함)을' : '이 댓글을';
      if (!window.confirm(what + ' 지울까요? 되돌릴 수 없어요.')) return;
    }
    const el = $(item.type + '-' + item.id);
    el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const path = '/api/admin/' + (item.type === 'post' ? 'posts/' : 'comments/') + item.id + '/' + action;
      const res = await api(path, { method: 'POST' });
      el.replaceWith(card(res.item, options));
      toast(DONE[action]);
    } catch (err) {
      el.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      toast(errorText(err));
    }
  }

  // ── 목록 ───────────────────────────────────────────────
  async function showQueue(view, page, append, req) {
    const box = $('view');
    document.title = VIEWS[view] + ' · ' + TITLE;
    if (!append) box.replaceChildren(h('h1', null, VIEWS[view]), h('p', { class: 'muted' }, '불러오는 중…'));
    let data;
    try {
      data = await api('/api/admin/queue?view=' + encodeURIComponent(view) + '&page=' + page);
    } catch (err) {
      if (req !== state.req) return;
      banner(errorText(err), true);
      if (!append) box.replaceChildren(h('h1', null, VIEWS[view]));
      return;
    }
    if (req !== state.req) return;
    let list = $('items');
    if (!append || !list) {
      list = h('ul', { class: 'items', id: 'items' });
      box.replaceChildren(h('h1', null, VIEWS[view]), list);
      if (!data.items.length) box.append(h('p', { class: 'muted' }, EMPTY[view]));
    }
    const more = $('more');
    if (more) more.remove();
    data.items.forEach((item) => list.append(h('li', null, card(item))));
    if (data.has_more) {
      box.append(h('div', { class: 'more', id: 'more' }, button('더 보기', () => showQueue(view, page + 1, true, state.req))));
    }
  }

  // ── 글 하나(숨김·삭제·비밀글·모든 댓글) ─────────────────
  async function showDetail(id, req) {
    const box = $('view');
    document.title = '글 #' + id + ' · ' + TITLE;
    box.replaceChildren(h('h1', null, '글 #' + id), h('p', { class: 'muted' }, '불러오는 중…'));
    let data;
    try {
      data = await api('/api/admin/posts/' + id);
    } catch (err) {
      if (req !== state.req) return;
      banner(errorText(err), true);
      box.replaceChildren(backLink(), h('h1', null, '글 #' + id));
      return;
    }
    if (req !== state.req) return;
    const post = data.post;
    box.replaceChildren(
      backLink(),
      h('h1', null, '글 #' + id, ' ', h('a', { href: '/community/?post=' + id, target: '_blank', rel: 'noopener', class: 'muted' }, '커뮤니티에서 보기 ↗')),
      card(post, { detail: true }),
      h('h2', { class: 'section-title' }, '댓글 ' + data.comments.length + '개 (숨기거나 지운 것 포함)'),
      data.comments.length
        ? h('ul', { class: 'comments' }, data.comments.map((c) => h('li', null, card(c, { detail: true }))))
        : h('p', { class: 'muted' }, '댓글이 없어요.'),
      post.is_deleted ? null : replyForm(post));
  }
  function backLink() {
    return h('p', null, h('a', { href: url({ view: state.lastQueue }), 'data-nav': '' }, '← ' + VIEWS[state.lastQueue]));
  }
  function langSelect(id, value) {
    return h('select', { id }, Object.entries(LANGS).map(([key, name]) => h('option', { value: key, selected: key === value }, name)));
  }
  function replyForm(post) {
    const body = h('textarea', { id: 'reply-body', maxlength: 4000, required: true });
    const lang = langSelect('reply-lang', post.lang);
    const submit = h('button', { class: 'btn primary', type: 'submit' }, OFFICIAL + ' 이름으로 답글 올리기');
    const form = h('form', { class: 'form', novalidate: true },
      h('h3', null, '운영자 답글'),
      h('p', { class: 'muted' }, '공식 표시(' + OFFICIAL + ')가 붙고, 문의하기 글이면 ‘답변 완료’로 바뀝니다.' + (post.is_secret ? ' 비밀글이라 글쓴이와 운영자만 봅니다.' : '')),
      h('div', { class: 'field' }, h('label', { for: 'reply-body' }, '내용'), body),
      h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'reply-lang' }, '언어'), lang), h('div', { class: 'field' }, submit)));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!body.value.trim()) {
        body.focus();
        return;
      }
      submit.disabled = true;
      try {
        await api('/api/admin/posts/' + post.id + '/reply', { method: 'POST', json: { body: body.value, lang: lang.value } });
        toast('답글을 올렸어요.');
        showDetail(post.id, state.req);
      } catch (err) {
        toast(errorText(err));
        submit.disabled = false;
      }
    });
    return form;
  }

  // ── 공지 쓰기 ──────────────────────────────────────────
  function showNotice() {
    document.title = VIEWS.notice + ' · ' + TITLE;
    const board = h('select', { id: 'n-board' }, Object.entries(BOARDS).map(([key, name]) => h('option', { value: key }, name)));
    const title = h('input', { id: 'n-title', type: 'text', maxlength: 100, required: true });
    const body = h('textarea', { id: 'n-body', maxlength: 5000, required: true });
    const lang = langSelect('n-lang', 'ko');
    const pinned = h('input', { id: 'n-pinned', type: 'checkbox', checked: true });
    const submit = h('button', { class: 'btn primary', type: 'submit' }, '공지 올리기');
    const form = h('form', { class: 'form', novalidate: true },
      h('p', { class: 'muted' }, OFFICIAL + ' 이름으로 글을 올립니다. 고정하면 그 게시판과 ‘전체’ 맨 위에 보입니다.'),
      h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'n-board' }, '게시판'), board), h('div', { class: 'field' }, h('label', { for: 'n-lang' }, '언어'), lang)),
      h('div', { class: 'field' }, h('label', { for: 'n-title' }, '제목'), title),
      h('div', { class: 'field' }, h('label', { for: 'n-body' }, '내용'), body),
      h('div', { class: 'field' }, h('label', { class: 'check' }, pinned, '맨 위에 고정')),
      submit);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!title.value.trim()) return title.focus();
      if (!body.value.trim()) return body.focus();
      submit.disabled = true;
      try {
        const res = await api('/api/admin/notices', {
          method: 'POST',
          json: { board: board.value, title: title.value, body: body.value, lang: lang.value, pinned: pinned.checked },
        });
        toast('공지를 올렸어요.');
        go(url({ post: res.id }));
      } catch (err) {
        toast(errorText(err));
        submit.disabled = false;
      }
    });
    $('view').replaceChildren(h('h1', null, VIEWS.notice), form);
  }

  // ── 시작 ───────────────────────────────────────────────
  async function init() {
    document.title = TITLE;
    $('brand-title').textContent = TITLE;
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-nav]');
      if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const dest = new URL(a.href, location.href);
      if (dest.origin !== location.origin || dest.pathname !== BASE) return;
      e.preventDefault();
      go(dest.pathname + dest.search);
    });
    window.addEventListener('popstate', () => render(true));
    try {
      const me = await api('/api/admin/me');
      $('who').textContent = me.email;
    } catch (err) {
      banner(errorText(err), true);
      if (err.code === 'admin_disabled' || err.status === 401 || err.status === 403 || err.code === 'network' || err.code === 'access_expired') return;
    }
    render(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

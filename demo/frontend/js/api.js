/**
 * 前端统一请求层：userToken/sessionId、统一响应解包、★track() 埋点上报、后台 token 注入、错误提示。
 * 全局暴露 window.KM_API，所有页面在页面脚本之前引入。
 */
(function (global) {
  'use strict';

  var FALLBACK_BASE = 'http://localhost:8080';

  /** 同源直开时用相对路径；双击 file:// 打开时回落到本地服务绝对地址。 */
  function base() {
    return /^https?:$/.test(location.protocol) ? '' : FALLBACK_BASE;
  }

  function makeId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'u_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
  }

  /** 匿名身份：localStorage 持久化，跨会话去重互动。 */
  function userToken() {
    var token = localStorage.getItem('km_user_token');
    if (!token) {
      token = makeId();
      localStorage.setItem('km_user_token', token);
    }
    return token;
  }

  /** 会话身份：sessionStorage 持久化。 */
  function sessionId() {
    var sid = sessionStorage.getItem('km_session_id');
    if (!sid) {
      sid = makeId();
      sessionStorage.setItem('km_session_id', sid);
    }
    return sid;
  }

  /**
   * 页面级链路追踪 ID：sessionStorage 持久化，同一页面所有业务请求与埋点共用，
   * 便于后端把一条链上的业务请求与埋点串成完整链路。格式 tr_<时间戳36>_<随机串>。
   * @returns {string} 当前页面 traceId
   */
  function getTraceId() {
    var tid = sessionStorage.getItem('km_trace_id');
    if (!tid) {
      tid = 'tr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
      sessionStorage.setItem('km_trace_id', tid);
    }
    return tid;
  }

  function adminToken() {
    return localStorage.getItem('km_admin_token') || '';
  }

  function setAdminToken(token) {
    localStorage.setItem('km_admin_token', token || '');
  }

  function clearAdminToken() {
    localStorage.removeItem('km_admin_token');
  }

  /* ---------------------- 全局请求 loading（并发计数安全） ---------------------- */
  var pendingCount = 0;

  /**
   * 幂等注入全局 loading 遮罩：自设计「知识罗盘 · 思考星轨」SVG icon。
   * api.js 位于 body 底部时通常即刻就绪；body 未就绪时由 DOMContentLoaded 兜底。
   * @returns {HTMLElement|null} 遮罩节点；body 尚未就绪时返回 null
   */
  function ensureGlobalLoading() {
    var el = document.getElementById('km-global-loading');
    if (el) return el;
    if (!document.body) return null;

    el = document.createElement('div');
    el.id = 'km-global-loading';
    el.className = 'km-global-loading';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML =
      '<div class="km-global-loading-card">' +
        '<svg class="km-think-icon" viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
          '<defs>' +
            '<linearGradient id="kmThinkGradient" x1="0" y1="0" x2="1" y2="1">' +
              '<stop offset="0%" stop-color="#2F6B8A"/>' +
              '<stop offset="100%" stop-color="#416B54"/>' +
            '</linearGradient>' +
          '</defs>' +
          '<circle cx="40" cy="40" r="32" fill="none" stroke="rgba(47,107,138,0.16)" stroke-width="1" stroke-dasharray="2 6"/>' +
          '<circle cx="40" cy="40" r="12" fill="rgba(47,107,138,0.07)"/>' +
          '<g class="km-think-orbit">' +
            '<circle cx="40" cy="40" r="22" fill="none" stroke="url(#kmThinkGradient)" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="76 62"/>' +
            '<circle class="km-think-dot" cx="40" cy="18" r="4.2" fill="#2F6B8A"/>' +
            '<circle class="km-think-dot" cx="59" cy="51" r="3.6" fill="#416B54"/>' +
            '<circle class="km-think-dot" cx="21" cy="51" r="3" fill="#8A6A1F"/>' +
          '</g>' +
          '<path class="km-think-star" d="M40 29 L43.2 36.8 L51 40 L43.2 43.2 L40 51 L36.8 43.2 L29 40 L36.8 36.8 Z" fill="#B23A2E"/>' +
        '</svg>' +
        '<span class="km-global-loading-text">思考中...</span>' +
      '</div>';
    document.body.appendChild(el);
    return el;
  }

  /** 显示全局 loading：每笔业务请求计数 +1。 */
  function showLoading() {
    pendingCount += 1;
    var el = ensureGlobalLoading();
    if (el) el.classList.add('is-visible');
  }

  /** 隐藏全局 loading：计数 -1，归零才淡出，避免并发请求时提前消失。 */
  function hideLoading() {
    pendingCount = Math.max(0, pendingCount - 1);
    if (pendingCount === 0) {
      var el = document.getElementById('km-global-loading');
      if (el) el.classList.remove('is-visible');
    }
  }

  /** body 就绪兜底：确保遮罩节点在首屏请求前已注入。 */
  function injectLoadingOnReady() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { ensureGlobalLoading(); });
    } else {
      ensureGlobalLoading();
    }
  }

  /** 统一请求，失败抛带 code 的 Error；全程挂载全局 loading（埋点 track 不走此处）。 */
  function request(path, options) {
    showLoading();
    var opts = options || {};
    // 链路追踪：业务请求统一带 X-Trace-Id，与同页面埋点同链
    var headers = { 'Content-Type': 'application/json', 'X-Trace-Id': getTraceId() };
    if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
    }
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) init.body = opts.body;

    var pending;
    try {
      pending = fetch(base() + path, init);
    } catch (err) {
      // fetch 同步抛错时也要收回计数，避免遮罩残留
      hideLoading();
      throw err;
    }

    return pending
      .then(function (res) {
        return res.json().then(function (body) {
          if (!body || typeof body.code !== 'number') throw new Error('服务返回格式异常');
          if (body.code === 40101 && path.indexOf('/api/admin/') === 0) {
            clearAdminToken();
            if (location.pathname.indexOf('admin-login.html') < 0) {
              location.href = '/admin-login.html';
            }
          }
          if (body.code !== 200) {
            var err = new Error(body.msg || '请求失败');
            err.code = body.code;
            err.data = body.data;
            throw err;
          }
          return body.data;
        });
      })
      .catch(function (err) {
        if (err && typeof err.code === 'number') throw err;
        var netErr = new Error('网络连接失败，请确认服务已启动（localhost:8080）');
        netErr.code = 0;
        throw netErr;
      })
      // finally 透传成功值与错误语义，仅在结束时收回计数
      .finally(function () { hideLoading(); });
  }

  function get(path) { return request(path, { method: 'GET' }); }

  /**
   * 地图 SDK 配置：复用通用 get 包装，自动带全局 loading 与 X-Trace-Id。
   * @returns {Promise<Object>} {provider,keyMode,keyCipher?,serviceHost?,expiresAt?}
   */
  function getMapSdkConfig() { return get('/api/map/sdk-config'); }

  /**
   * 楼栋 POI（FeatureCollection）：同样走通用 get，保持 loading/trace 口径一致。
   * @returns {Promise<Object>} GeoJSON FeatureCollection
   */
  function getMapBuildings() { return get('/api/map/buildings'); }

  function post(path, data) { return request(path, { method: 'POST', body: JSON.stringify(data || {}) }); }
  function put(path, data) { return request(path, { method: 'PUT', body: JSON.stringify(data || {}) }); }
  function del(path) { return request(path, { method: 'DELETE' }); }

  function authGet(path) { return request(path, { method: 'GET', token: adminToken() }); }
  function authPost(path, data) { return request(path, { method: 'POST', body: JSON.stringify(data || {}), token: adminToken() }); }
  function authPut(path, data) { return request(path, { method: 'PUT', body: JSON.stringify(data || {}), token: adminToken() }); }
  function authDel(path) { return request(path, { method: 'DELETE', token: adminToken() }); }

  /** ★埋点上报：自动带 anonId/sessionId/source/page，失败静默不影响主流程。 */
  function track(name, props, extra) {
    var options = extra || {};
    var payload = {
      name: name,
      props: props || {},
      anonId: userToken(),
      sessionId: sessionId(),
      source: options.source || (props && props.source) || 'web',
      page: options.page || location.pathname
    };
    // 即发即忘：keepalive 保证页面切换/关闭时埋点不丢，失败静默、绝不阻塞交互
    try {
      fetch(base() + '/api/event', {
        method: 'POST',
        // 埋点与业务请求共用同一 traceId，即发即忘、不弹 loading
        headers: { 'Content-Type': 'application/json', 'X-Trace-Id': getTraceId() },
        body: JSON.stringify(payload),
        keepalive: true
      }).catch(function () { return null; });
    } catch (err) {
      // 埋点失败不影响主流程
    }
    return null;
  }

  /** 轻提示。 */
  function toast(message, type) {
    var el = document.createElement('div');
    el.className = 'km-toast' + (type === 'error' ? ' km-toast-error' : '');
    el.textContent = String(message || '');
    document.body.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2600);
  }

  /** F-34 全站 footer 入口：文本缺失显示「内容准备中」，不留死链。 */
  function bindPolicyLinks() {
    var links = document.querySelectorAll('[data-policy]');
    Array.prototype.forEach.call(links, function (link) {
      link.addEventListener('click', function (event) {
        event.preventDefault();
        toast('内容准备中');
      });
    });
  }

  /* ------------------- F-34 共享 footer + 法律文本模态框 ------------------- */
  var footerMounted = false;
  var legalCopy = { privacy: '', minor: '' };

  function legalButton(label, key) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'km-legal-btn';
    btn.textContent = label;
    btn.addEventListener('click', function () { openLegalModal(label, legalCopy[key]); });
    return btn;
  }

  function ensureLegalModal() {
    var modal = document.getElementById('km-legal-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'km-legal-modal';
    modal.className = 'km-legal-modal hidden';

    var mask = document.createElement('div');
    mask.className = 'km-modal-mask';

    var body = document.createElement('div');
    body.className = 'km-modal-body km-legal-modal-body';

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'km-modal-close';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭');

    var notice = document.createElement('div');
    notice.className = 'km-legal-notice';
    notice.textContent = '演示占位，正式文本由甲方/法务审定后替换';

    var title = document.createElement('h3');
    title.id = 'km-legal-title';

    var content = document.createElement('div');
    content.id = 'km-legal-content';
    content.className = 'km-legal-content';

    body.appendChild(close);
    body.appendChild(notice);
    body.appendChild(title);
    body.appendChild(content);
    modal.appendChild(mask);
    modal.appendChild(body);
    document.body.appendChild(modal);

    close.addEventListener('click', function () { modal.classList.add('hidden'); });
    mask.addEventListener('click', function () { modal.classList.add('hidden'); });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') modal.classList.add('hidden');
    });
    return modal;
  }

  /** 按 \n 分段渲染占位正文；引用行用引用样式；不使用 innerHTML 注入用户内容。 */
  function openLegalModal(title, text) {
    var modal = ensureLegalModal();
    document.getElementById('km-legal-title').textContent = title || '';
    var content = document.getElementById('km-legal-content');
    content.innerHTML = '';
    var raw = String(text || '');
    var lines = raw ? raw.split('\n') : ['内容准备中（演示占位，正式文本待法务审定）'];
    lines.forEach(function (line) {
      var p = document.createElement('p');
      if (!line.trim()) {
        p.className = 'km-legal-blank';
        p.textContent = '';
      } else if (line.trim().indexOf('>') === 0) {
        p.className = 'km-legal-quote';
        p.textContent = line.trim().replace(/^>\s*/, '');
      } else {
        p.textContent = line;
      }
      content.appendChild(p);
    });
    modal.classList.remove('hidden');
  }

  function renderFooter(data) {
    var host = document.getElementById('km-footer');
    if (!host) return;
    legalCopy.privacy = (data && data.privacyText) || '';
    legalCopy.minor = (data && data.minorText) || '';
    host.innerHTML = '';

    var footer = document.createElement('footer');
    footer.className = 'km-footer';
    var links = document.createElement('div');
    links.className = 'km-footer-links';
    links.appendChild(legalButton('隐私政策', 'privacy'));
    links.appendChild(legalButton('未成年人保护说明', 'minor'));

    var attribution = document.createElement('div');
    attribution.className = 'km-footer-attribution';
    attribution.textContent = (data && data.attribution) || '地图底图仅供 Demo 演示；上线须由甲方完成地图审图合规并配置合规底图，审图号：________（占位）';
    var disclaimer = document.createElement('div');
    disclaimer.className = 'km-footer-disclaimer';
    disclaimer.textContent = (data && data.disclaimer) || '经纬度按种子数据标注未做坐标纠偏；生成式 AI 备案 / ICP 由甲方自理。';

    footer.appendChild(links);
    footer.appendChild(attribution);
    footer.appendChild(disclaimer);
    host.appendChild(footer);
  }

  /** 6 页共用：向 <div id="km-footer"></div> 挂载统一 footer，各页入口调用一次。 */
  function mountFooter() {
    if (footerMounted) return Promise.resolve();
    footerMounted = true;
    return get('/api/map/points')
      .then(renderFooter)
      .catch(function () { renderFooter(null); });
  }

  /** HTML 转义，用于必须拼接 html 的场景（正文一律用 textContent）。 */
  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  injectLoadingOnReady();

  global.KM_API = {
    base: base,
    userToken: userToken,
    sessionId: sessionId,
    getTraceId: getTraceId,
    adminToken: adminToken,
    setAdminToken: setAdminToken,
    clearAdminToken: clearAdminToken,
    request: request,
    get: get,
    getMapSdkConfig: getMapSdkConfig,
    getMapBuildings: getMapBuildings,
    post: post,
    put: put,
    del: del,
    authGet: authGet,
    authPost: authPost,
    authPut: authPut,
    authDel: authDel,
    track: track,
    toast: toast,
    bindPolicyLinks: bindPolicyLinks,
    mountFooter: mountFooter,
    escapeHtml: escapeHtml
  };
})(window);

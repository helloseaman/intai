/**
 * 详情页：正文分段渲染 / TTS 三态 / 互动 / 评论 / 分享三件套 / 最近浏览(F-35) / 北极星埋点。
 * 铁律：正文与评论一律用 textContent 渲染，防 XSS。
 */
(function () {
  'use strict';

  var api = window.KM_API;
  if (!api) {
    window.alert('api.js 未加载，请检查静态资源路径');
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  /**
   * trace 兜底：新 tab 由虚拟锚点打开时 URL 携带首页 trace。
   * 浏览器对同源新 tab 复制 sessionStorage 的实现存在差异，这里在首次
   * api.get()/api.track()（getTraceId）之前主动回写，保证两页链路 ID 一致。
   */
  var traceFromUrl = params.get('trace');
  if (traceFromUrl && window.KM_API) sessionStorage.setItem('km_trace_id', traceFromUrl);
  var materialId = params.get('id') || '';
  var source = params.get('source') || 'web';
  var material = null;
  var ttsState = 'idle';
  var utterance = null;
  var bound = false;

  /** 状态切换。 */
  function showOnly(rootId) {
    ['skeleton', 'emptyState', 'errorState', 'noPermState'].forEach(function (id) {
      $(id).classList.toggle('hidden', id !== rootId);
    });
  }

  function showContent() {
    ['skeleton', 'emptyState', 'errorState', 'noPermState'].forEach(function (id) {
      $(id).classList.add('hidden');
    });
    $('detailRoot').classList.remove('hidden');
    $('commentSection').classList.remove('hidden');
  }

  /** 更新 OG meta（三方抓取以 meta 存在为验收口径）。 */
  function updateMeta() {
    var title = (material.title || '素材详情') + ' · 课外知识地图';
    var desc = String(material.summary || material.content || '').replace(/\s+/g, ' ').slice(0, 120);
    document.title = title;
    $('ogTitle').setAttribute('content', title);
    $('ogDesc').setAttribute('content', desc);
    $('ogUrl').setAttribute('content', location.href.split('#')[0]);
  }

  /** 正文按行分段渲染，安全无 XSS。 */
  function renderContent() {
    var content = $('materialContent');
    content.innerHTML = '';
    var lines = String(material.content || '').split('\n');
    lines.forEach(function (line) {
      var p = document.createElement('p');
      if (!line.trim()) {
        p.className = 'km-para-blank';
        p.textContent = '';
      } else {
        p.textContent = line;
        if (/^【.*】/.test(line)) p.className = 'km-para-head';
      }
      content.appendChild(p);
    });
    $('materialTitle').textContent = material.title || '';
  }

  /** ★北极星埋点：material_detail_view 必带 content_type / source / material_valid。 */
  function trackDetailView() {
    api.track(
      'material_detail_view',
      {
        material_id: material.id,
        content_type: material.content_type || '',
        source: source,
        material_valid: material.material_valid === true
      },
      { source: source }
    );
  }

  /* ------------------------------- TTS -------------------------------- */
  function ttsSupported() {
    return 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  }

  function setTtsState(state) {
    ttsState = state;
    var text = state === 'playing' ? '朗读中' : state === 'paused' ? '已暂停' : state === 'stopped' ? '已停止' : '就绪';
    $('ttsStatus').textContent = text;
    var bar = document.querySelector('.km-tts-bar');
    bar.classList.toggle('is-playing', state === 'playing');
    bar.classList.toggle('is-paused', state === 'paused');
  }

  function playTts() {
    if (!ttsSupported()) {
      api.toast('当前浏览器不支持朗读', 'error');
      if (material) api.track('tts_error', { material_id: material.id, reason: 'unsupported' });
      return;
    }
    if (ttsState === 'paused') {
      window.speechSynthesis.resume();
      setTtsState('playing');
      if (material) api.track('tts_play', { material_id: material.id, action: 'resume' });
      return;
    }
    if (ttsState === 'playing') return;
    utterance = new SpeechSynthesisUtterance(String(material ? material.content || '' : ''));
    utterance.lang = 'zh-CN';
    utterance.rate = 1;
    utterance.onend = function () { utterance = null; setTtsState('idle'); };
    utterance.onerror = function () {
      utterance = null;
      setTtsState('idle');
      if (material) api.track('tts_error', { material_id: material.id });
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    setTtsState('playing');
    if (material) api.track('tts_play', { material_id: material.id });
  }

  function pauseTts() {
    if (!ttsSupported()) {
      api.toast('当前浏览器不支持朗读', 'error');
      return;
    }
    if (ttsState !== 'playing') return;
    window.speechSynthesis.pause();
    setTtsState('paused');
    if (material) api.track('tts_pause', { material_id: material.id });
  }

  function stopTts() {
    if (!ttsSupported()) return;
    window.speechSynthesis.cancel();
    utterance = null;
    setTtsState('stopped');
    if (material) api.track('tts_stop', { material_id: material.id });
  }

  /** 切换素材 / 离开页面自动停止上一段朗读。 */
  function stopTtsSilently() {
    if (ttsSupported()) window.speechSynthesis.cancel();
    utterance = null;
    setTtsState('idle');
  }

  /* ------------------------------ 互动区 ------------------------------- */
  async function onLike() {
    try {
      var data = await api.post('/api/material/' + encodeURIComponent(material.id) + '/like', {
        userToken: api.userToken()
      });
      $('likeCount').textContent = String(data.likeCount);
      api.toast(data.liked ? '点赞成功' : '已点赞');
    } catch (err) {
      api.toast(err.message || '点赞失败', 'error');
    }
  }

  async function onRate(score) {
    try {
      var data = await api.post('/api/material/' + encodeURIComponent(material.id) + '/rate', {
        userToken: api.userToken(),
        score: score
      });
      $('rateInfo').textContent = data.rateCount > 0 ? '均分 ' + data.avgScore + '（' + data.rateCount + ' 人评分）' : '暂无评分';
      Array.prototype.forEach.call($('rateStars').querySelectorAll('button'), function (btn) {
        btn.classList.toggle('active', Number(btn.dataset.score) === score);
      });
      if (!data.recommend) api.toast('评分已记录，该素材已移出推荐池');
      else api.toast('评分成功');
    } catch (err) {
      api.toast(err.message || '评分失败', 'error');
    }
  }

  async function onCollect() {
    try {
      var data = await api.post('/api/material/' + encodeURIComponent(material.id) + '/collect', {
        userToken: api.userToken()
      });
      $('collectBtn').textContent = data.collected ? '★ 已收藏' : '☆ 收藏';
      api.toast(data.collected ? '收藏成功' : '已取消收藏');
    } catch (err) {
      api.toast(err.message || '收藏失败', 'error');
    }
  }

  async function loadComments() {
    try {
      var data = await api.get('/api/material/' + encodeURIComponent(material.id) + '/comments');
      var list = data.list || [];
      var box = $('commentList');
      box.innerHTML = '';
      $('commentEmpty').classList.toggle('hidden', list.length > 0);
      list.forEach(function (c) {
        var item = document.createElement('div');
        item.className = 'km-comment-item';
        var meta = document.createElement('div');
        meta.className = 'km-comment-meta';
        meta.textContent = (c.createTime || '').replace('T', ' ').slice(0, 19);
        var text = document.createElement('div');
        text.className = 'km-comment-text';
        text.textContent = c.content || '';
        item.appendChild(meta);
        item.appendChild(text);
        box.appendChild(item);
      });
    } catch (err) {
      $('commentEmpty').classList.remove('hidden');
    }
  }

  async function onComment() {
    var content = $('commentInput').value.trim();
    if (!content) {
      api.toast('请输入评论内容');
      return;
    }
    try {
      await api.post('/api/material/' + encodeURIComponent(material.id) + '/comment', {
        userToken: api.userToken(),
        content: content
      });
      $('commentInput').value = '';
      api.toast('评论成功');
      await loadComments();
    } catch (err) {
      api.toast(err.message || '评论失败', 'error');
    }
  }

  /* ------------------------------ 分享区 ------------------------------- */
  function copyLink() {
    var url = location.href.split('#')[0];
    function done(fallback) {
      api.toast(fallback ? '请手动复制链接：' + url : '链接已复制');
      api.track('share_link_copy', { material_id: material.id, fallback: Boolean(fallback) });
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { done(false); }).catch(function () { manual(); });
    } else {
      manual();
    }
    function manual() {
      var ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      done(!ok);
    }
  }

  /**
   * 解析二维码构造器：vendor/qrcode.min.js 以全局函数暴露，兼容 UMD 对象包裹形式。
   * @returns {Function|null} 可用的 QRCode 构造函数，未加载返回 null。
   */
  function getQrcodeCtor() {
    var lib = window.QRCode;
    if (typeof lib === 'function') return lib;
    if (lib && typeof lib.QRCode === 'function') return lib.QRCode;
    return null;
  }

  /** 展示分享二维码：始终编码当前详情页 URL，生成失败给出明确提示。 */
  function showQrcode() {
    var box = $('qrcodeBox');
    box.innerHTML = '';
    box.classList.remove('hidden');
    var QrcodeCtor = getQrcodeCtor();
    if (!QrcodeCtor) {
      api.toast('二维码组件未加载', 'error');
      return;
    }
    try {
      /* jshint -W055 */
      new QrcodeCtor(box, {
        text: location.href.split('#')[0],
        width: 160,
        height: 160,
        colorDark: '#1f2937',
        colorLight: '#ffffff'
      });
      if (!box.querySelector('canvas, img')) throw new Error('二维码画布未生成');
      api.track('share_qrcode_view', { material_id: material.id });
    } catch (err) {
      api.toast('二维码生成失败', 'error');
    }
  }

  /* --------------------------- 最近浏览 F-35 --------------------------- */
  function getRecent() {
    try {
      var arr = JSON.parse(localStorage.getItem('km_recent') || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (err) {
      return [];
    }
  }

  function pushRecent() {
    var arr = getRecent().filter(function (item) { return item.id !== material.id; });
    arr.unshift({ id: material.id, title: material.title || '素材' });
    localStorage.setItem('km_recent', JSON.stringify(arr.slice(0, 3)));
  }

  function renderRecent() {
    var arr = getRecent();
    var box = $('recentList');
    box.innerHTML = '';
    if (!arr.length) {
      var tip = document.createElement('span');
      tip.className = 'km-tip';
      tip.textContent = '暂无浏览记录';
      box.appendChild(tip);
      return;
    }
    arr.forEach(function (item) {
      var a = document.createElement('a');
      a.className = 'km-recent-chip';
      a.href = '/material-detail.html?id=' + encodeURIComponent(item.id) + '&source=recent';
      a.textContent = item.title || '素材';
      box.appendChild(a);
    });
  }

  /** 点位入口带来的行政区闪动（1.2s × 3 自动停）。 */
  function maybeFlashRegion() {
    var region = params.get('region');
    var code = params.get('code');
    if (!region || !code) return;
    var banner = document.createElement('div');
    banner.className = 'km-detail-region-flash';
    banner.textContent = '📍 ' + region + '（' + code + '）';
    document.body.appendChild(banner);
    setTimeout(function () {
      if (banner.parentNode) banner.parentNode.removeChild(banner);
    }, 3900);
  }

  /** 只绑定一次事件，重试加载不会重复注册。 */
  function bindInteractions() {
    if (bound) return;
    bound = true;
    $('ttsPlay').addEventListener('click', playTts);
    $('ttsPause').addEventListener('click', pauseTts);
    $('ttsStop').addEventListener('click', stopTts);
    $('likeBtn').addEventListener('click', onLike);
    $('collectBtn').addEventListener('click', onCollect);
    $('commentBtn').addEventListener('click', onComment);
    $('commentInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') onComment();
    });
    $('copyLinkBtn').addEventListener('click', copyLink);
    $('qrcodeBtn').addEventListener('click', showQrcode);
    Array.prototype.forEach.call($('rateStars').querySelectorAll('button'), function (btn) {
      btn.addEventListener('click', function () { onRate(Number(btn.dataset.score)); });
    });
    $('retryBtn').addEventListener('click', load);
    window.addEventListener('beforeunload', stopTtsSilently);
  }

  /** 加载素材。 */
  async function load() {
    if (!materialId) {
      showOnly('emptyState');
      renderRecent();
      return;
    }
    showOnly('skeleton');
    $('detailRoot').classList.add('hidden');
    $('commentSection').classList.add('hidden');
    try {
      material = await api.get('/api/material/' + encodeURIComponent(materialId));
      showContent();
      renderContent();
      updateMeta();
      bindInteractions();
      stopTtsSilently();
      trackDetailView();
      pushRecent();
      renderRecent();
      loadComments();
      maybeFlashRegion();
    } catch (err) {
      if (err.code === 40401) {
        showOnly('emptyState');
      } else if (err.code === 40101 || err.code === 40301) {
        showOnly('noPermState');
      } else {
        showOnly('errorState');
        api.toast(err.message || '加载失败', 'error');
      }
      renderRecent();
    }
  }

  api.mountFooter();
  load();
})();

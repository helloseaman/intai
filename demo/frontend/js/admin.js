/**
 * 后台 4 页共用脚本：按 body[data-page] 分流 login / material / topic / config。
 * 40101 由 api.js 统一跳登录；常驻 >6 与非法阈值由后端 40001 拦截并 toast。
 */
(function () {
  'use strict';

  var api = window.KM_API;
  if (!api) {
    window.alert('api.js 未加载，请检查静态资源路径');
    return;
  }

  var page = document.body.dataset.page || '';
  var $ = function (id) { return document.getElementById(id); };

  function statusText(status) {
    var map = { 0: '待审', 1: '通过', 2: '驳回', 3: '下架' };
    return map[Number(status)] || String(status);
  }

  function cell(text, className) {
    var td = document.createElement('td');
    td.textContent = text === undefined || text === null ? '' : String(text);
    if (className) td.className = className;
    return td;
  }

  function actionButton(label, action, id, key, danger) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'km-btn' + (danger ? ' km-btn-danger' : '');
    btn.textContent = label;
    btn.dataset.action = action;
    btn.dataset.id = String(id);
    if (key !== undefined) btn.dataset.key = String(key);
    return btn;
  }

  function bindLogout() {
    var btn = $('logoutBtn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      api.clearAdminToken();
      location.href = '/admin-login.html';
    });
  }

  /** 登录页。 */
  function initLogin() {
    $('loginForm').addEventListener('submit', async function (event) {
      event.preventDefault();
      var btn = $('loginBtn');
      btn.disabled = true;
      btn.textContent = '登录中…';
      try {
        var data = await api.post('/api/admin/login', {
          username: $('username').value.trim(),
          password: $('password').value
        });
        api.setAdminToken(data.token);
        location.href = '/admin-material.html';
      } catch (err) {
        api.toast(err.message || '登录失败', 'error');
        btn.disabled = false;
        btn.textContent = '登录';
      }
    });
  }

  /** 素材管理页。 */
  function initMaterial() {
    var pageNum = 1;
    var pageSize = 10;
    var auditPage = 1;

    function filters() {
      return {
        page: pageNum,
        pageSize: pageSize,
        type: $('filterType').value,
        status: $('filterStatus').value,
        recommend: $('filterRecommend').value,
        start: $('filterStart').value,
        end: $('filterEnd').value
      };
    }

    async function loadMaterials() {
      $('materialLoading').classList.remove('hidden');
      $('materialError').classList.add('hidden');
      try {
        var f = filters();
        var query = new URLSearchParams();
        Object.keys(f).forEach(function (k) { query.set(k, String(f[k])); });
        var data = await api.authGet('/api/admin/materials?' + query.toString());
        var list = data.list || [];
        var tbody = $('materialTableBody');
        tbody.innerHTML = '';
        $('materialEmpty').classList.toggle('hidden', list.length > 0);
        $('materialTableWrap').classList.toggle('hidden', list.length === 0);

        list.forEach(function (m) {
          var tr = document.createElement('tr');
          tr.appendChild(cell(m.id, 'km-td-clip'));
          tr.appendChild(cell(m.title, 'km-td-clip'));
          tr.appendChild(cell(m.type));
          tr.appendChild(cell(m.content_type));
          tr.appendChild(cell(m.avgScore));
          tr.appendChild(cell(m.likeCount));
          var statusTd = cell(statusText(m.status), 'km-status-' + Number(m.status));
          tr.appendChild(statusTd);
          tr.appendChild(cell(m.recommend ? '是' : '否'));
          tr.appendChild(cell(String(m.createTime || '').replace('T', ' ').slice(0, 19)));

          var actionTd = document.createElement('td');
          var actions = document.createElement('div');
          actions.className = 'km-actions';
          if (Number(m.status) === 3) {
            actions.appendChild(actionButton('恢复', 'restore', m.id));
          } else {
            actions.appendChild(actionButton('下架', 'offline', m.id, undefined, true));
          }
          actions.appendChild(actionButton('审核日志', 'audit', m.id, m.sourceKey));
          actionTd.appendChild(actions);
          tr.appendChild(actionTd);
          tbody.appendChild(tr);
        });

        var totalPages = Math.max(1, Math.ceil(Number(data.total || 0) / pageSize));
        $('pageInfo').textContent = '第 ' + pageNum + ' 页 / 共 ' + totalPages + ' 页（' + (data.total || 0) + ' 条）';
        $('prevPage').disabled = pageNum <= 1;
        $('nextPage').disabled = pageNum >= totalPages;
      } catch (err) {
        $('materialError').classList.remove('hidden');
        api.toast(err.message || '列表加载失败', 'error');
      } finally {
        $('materialLoading').classList.add('hidden');
      }
    }

    async function loadAudit() {
      try {
        var data = await api.authGet('/api/admin/audit-logs?page=' + auditPage + '&pageSize=10');
        var list = data.list || [];
        var tbody = $('auditTableBody');
        tbody.innerHTML = '';
        $('auditEmpty').classList.toggle('hidden', list.length > 0);
        list.forEach(function (log) {
          var tr = document.createElement('tr');
          tr.appendChild(cell(String(log.time || '').replace('T', ' ').slice(0, 19)));
          tr.appendChild(cell(log.sourceKey));
          tr.appendChild(cell(log.bizType));
          tr.appendChild(cell(log.result === 'pass' ? '通过' : '驳回'));
          tr.appendChild(cell(log.reason, 'km-td-clip'));
          tbody.appendChild(tr);
        });
        $('auditPageInfo').textContent = '第 ' + auditPage + ' 页（' + (data.total || 0) + ' 条）';
        $('auditPrev').disabled = auditPage <= 1;
        $('auditNext').disabled = list.length === 0;
      } catch (err) {
        $('auditEmpty').classList.remove('hidden');
      }
    }

    $('filterBtn').addEventListener('click', function () {
      pageNum = 1;
      loadMaterials();
    });
    $('materialRetry').addEventListener('click', loadMaterials);
    $('prevPage').addEventListener('click', function () {
      if (pageNum > 1) { pageNum -= 1; loadMaterials(); }
    });
    $('nextPage').addEventListener('click', function () { pageNum += 1; loadMaterials(); });
    $('auditPrev').addEventListener('click', function () {
      if (auditPage > 1) { auditPage -= 1; loadAudit(); }
    });
    $('auditNext').addEventListener('click', function () { auditPage += 1; loadAudit(); });

    $('materialTableBody').addEventListener('click', async function (event) {
      var btn = event.target.closest('button[data-action]');
      if (!btn) return;
      var id = btn.dataset.id;
      var action = btn.dataset.action;
      try {
        if (action === 'offline' || action === 'restore') {
          await api.authPost('/api/admin/material/' + encodeURIComponent(id) + '/' + action, {});
          api.toast(action === 'offline' ? '素材已下架' : '素材已恢复');
          await loadMaterials();
        } else if (action === 'audit') {
          var data = await api.authGet('/api/admin/audit-logs?page=1&pageSize=100');
          var related = (data.list || []).filter(function (log) { return log.sourceKey === btn.dataset.key; });
          if (related.length) {
            api.toast('最近审核：' + (related[0].result === 'pass' ? '通过' : '驳回') + ' ' + (related[0].reason || ''));
          } else {
            api.toast('该素材暂无审核日志');
          }
        }
      } catch (err) {
        api.toast(err.message || '操作失败', 'error');
      }
    });

    loadMaterials();
    loadAudit();
  }

  /** 话题管理页。 */
  function initTopic() {
    var topics = [];

    function resetForm() {
      $('editingTopicId').value = '';
      $('topicTitle').value = '';
      $('topicType').value = 'permanent';
      $('topicSort').value = '1';
      $('topicEnabled').value = 'true';
      $('topicSourceKey').value = '';
      $('topicDesc').value = '';
      $('saveTopicBtn').textContent = '新增话题';
    }

    async function loadTopics() {
      $('topicLoading').classList.remove('hidden');
      try {
        var data = await api.authGet('/api/admin/topics');
        topics = data.list || [];
        var tbody = $('topicTableBody');
        tbody.innerHTML = '';
        $('topicEmpty').classList.toggle('hidden', topics.length > 0);
        topics.forEach(function (t) {
          var tr = document.createElement('tr');
          tr.appendChild(cell(t.id));
          tr.appendChild(cell(t.title, 'km-td-clip'));
          tr.appendChild(cell(t.type));
          tr.appendChild(cell(t.sort));
          tr.appendChild(cell(t.enabled ? '启用' : '停用'));
          tr.appendChild(cell(t.sourceKey));
          var td = document.createElement('td');
          var actions = document.createElement('div');
          actions.className = 'km-actions';
          actions.appendChild(actionButton('编辑', 'edit', t.id));
          actions.appendChild(actionButton(t.enabled ? '停用' : '启用', 'toggle', t.id));
          actions.appendChild(actionButton('上移', 'up', t.id));
          actions.appendChild(actionButton('下移', 'down', t.id));
          actions.appendChild(actionButton('删除', 'delete', t.id, undefined, true));
          td.appendChild(actions);
          tr.appendChild(td);
          tbody.appendChild(tr);
        });
      } catch (err) {
        api.toast(err.message || '话题列表加载失败', 'error');
      } finally {
        $('topicLoading').classList.add('hidden');
      }
    }

    function payloadFromForm() {
      return {
        title: $('topicTitle').value.trim(),
        type: $('topicType').value,
        sort: Number($('topicSort').value) || 1,
        enabled: $('topicEnabled').value === 'true',
        description: $('topicDesc').value.trim(),
        sourceKey: $('topicSourceKey').value.trim(),
        cover: ''
      };
    }

    $('topicForm').addEventListener('submit', async function (event) {
      event.preventDefault();
      var payload = payloadFromForm();
      if (!payload.title) {
        api.toast('标题不能为空', 'error');
        return;
      }
      var editingId = $('editingTopicId').value;
      try {
        if (editingId) {
          await api.authPut('/api/admin/topics/' + encodeURIComponent(editingId), payload);
          api.toast('话题已更新');
        } else {
          await api.authPost('/api/admin/topics', payload);
          api.toast('话题已新增');
        }
        resetForm();
        await loadTopics();
      } catch (err) {
        api.toast(err.message || '保存失败', 'error');
      }
    });

    $('resetTopicBtn').addEventListener('click', resetForm);

    $('topicTableBody').addEventListener('click', async function (event) {
      var btn = event.target.closest('button[data-action]');
      if (!btn) return;
      var id = btn.dataset.id;
      var action = btn.dataset.action;
      var topic = topics.find(function (t) { return String(t.id) === String(id); });
      if (!topic) return;
      try {
        if (action === 'edit') {
          $('editingTopicId').value = topic.id;
          $('topicTitle').value = topic.title || '';
          $('topicType').value = topic.type;
          $('topicSort').value = topic.sort || 1;
          $('topicEnabled').value = topic.enabled ? 'true' : 'false';
          $('topicSourceKey').value = topic.sourceKey || '';
          $('topicDesc').value = topic.description || '';
          $('saveTopicBtn').textContent = '保存修改';
        } else if (action === 'toggle') {
          await api.authPut('/api/admin/topics/' + encodeURIComponent(id), { enabled: !topic.enabled });
          api.toast(topic.enabled ? '话题已停用' : '话题已启用');
          await loadTopics();
        } else if (action === 'delete') {
          await api.authDel('/api/admin/topics/' + encodeURIComponent(id));
          api.toast('话题已删除');
          await loadTopics();
        } else if (action === 'up' || action === 'down') {
          var index = topics.findIndex(function (t) { return String(t.id) === String(id); });
          var target = action === 'up' ? index - 1 : index + 1;
          if (target < 0 || target >= topics.length) return;
          var tmp = topics[index];
          topics[index] = topics[target];
          topics[target] = tmp;
          await api.authPut('/api/admin/topics/sort', { ids: topics.map(function (t) { return t.id; }) });
          api.toast('排序已更新');
          await loadTopics();
        }
      } catch (err) {
        api.toast(err.message || '操作失败', 'error');
      }
    });

    resetForm();
    loadTopics();
  }

  /** 系统配置页。 */
  function initConfig() {
    async function loadConfig() {
      $('configLoading').classList.remove('hidden');
      $('configError').classList.add('hidden');
      try {
        var data = await api.authGet('/api/admin/config');
        $('configScore').value = String(data.materialMinScore);
      } catch (err) {
        $('configError').classList.remove('hidden');
        api.toast(err.message || '配置加载失败', 'error');
      } finally {
        $('configLoading').classList.add('hidden');
      }
    }

    $('configForm').addEventListener('submit', async function (event) {
      event.preventDefault();
      var btn = $('saveConfigBtn');
      btn.disabled = true;
      btn.textContent = '保存中…';
      try {
        var data = await api.authPut('/api/admin/config', {
          materialMinScore: Number($('configScore').value)
        });
        $('configScore').value = String(data.materialMinScore);
        api.toast('配置已保存并即时生效');
      } catch (err) {
        api.toast(err.message || '保存失败', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '保存';
      }
    });

    $('configRetry').addEventListener('click', loadConfig);
    loadConfig();
  }

  /** F-34 全站 footer（4 个后台页同样固定可达）。 */
  api.mountFooter();

  /** 分流入口。 */
  if (page === 'login') {
    initLogin();
  } else if (!api.adminToken()) {
    location.href = '/admin-login.html';
  } else {
    bindLogout();
    if (page === 'material') initMaterial();
    else if (page === 'topic') initTopic();
    else if (page === 'config') initConfig();
  }
})();

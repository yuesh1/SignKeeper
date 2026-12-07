(() => {
  const state = {
    tab: 'signatures',
    overview: null,
    providers: [],
    accounts: [],
    signs: [],
    templates: [],
    logs: [],
    webhooks: [],
    filters: {
      search: '',
      accountId: '',
      status: 'all',
      logAccountId: '',
    },
    editingSign: null,
  };

  // ==================== Helpers ====================

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(path, {
      ...options,
      headers,
    });

    if (res.status === 401) {
      openModal('modal-login');
      throw new Error('请先输入管理密码登录');
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (HTTP ${res.status})`);
    }
    return data;
  }

  function openModal(id) {
    document.getElementById(id)?.classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id)?.classList.add('hidden');
  }

  function providerLabel(provider) {
    const map = {
      aliyun: '阿里云',
      tencent: '腾讯云',
      huawei: '华为云',
      demo: '演示沙盒',
    };
    return map[provider] || provider;
  }

  function auditBadge(status) {
    switch (status) {
      case 'APPROVED':
        return '<span class="badge badge-ok">审核通过</span>';
      case 'PENDING':
        return '<span class="badge badge-warn">审核中</span>';
      case 'REJECTED':
        return '<span class="badge badge-danger">未通过</span>';
      case 'CANCELLED':
        return '<span class="badge badge-muted">已取消</span>';
      default:
        return '<span class="badge badge-muted">未知</span>';
    }
  }

  function webhookTypeLabel(type) {
    return { dingtalk: '钉钉机器人', feishu: '飞书机器人', wecom: '企业微信', custom: '自定义 JSON' }[type] || type;
  }

  // ==================== Data Loading ====================

  async function bootstrap() {
    try {
      const authStatus = await fetch('/api/auth/status').then((r) => r.json());
      if (authStatus.authEnabled) {
        document.getElementById('btn-logout').classList.remove('hidden');
      }
      if (authStatus.authEnabled && !authStatus.authenticated) {
        openModal('modal-login');
        return;
      }
      await refreshAll();
    } catch (err) {
      toast(err.message || '初始化失败', 'error');
    }
  }

  async function refreshAll() {
    const [overviewRes, providersRes, accountsRes, signsRes, templatesRes, logsRes, webhooksRes] =
      await Promise.all([
        api('/api/overview'),
        api('/api/providers'),
        api('/api/accounts'),
        api('/api/signs'),
        api('/api/templates'),
        api(`/api/logs?limit=120${state.filters.logAccountId ? `&accountId=${state.filters.logAccountId}` : ''}`),
        api('/api/webhooks'),
      ]);

    state.overview = overviewRes;
    state.providers = providersRes.providers;
    state.accounts = accountsRes.accounts;
    state.signs = signsRes.signs;
    state.templates = templatesRes.templates;
    state.logs = logsRes.logs;
    state.webhooks = webhooksRes.webhooks;

    renderAll();
  }

  // ==================== Rendering ====================

  function renderAll() {
    renderOverview();
    renderAccountFilterOptions();
    renderSignsTable();
    renderAccountsView();
    renderLogsTable();
    renderSettingsView();
  }

  function renderOverview() {
    const ov = state.overview;
    if (!ov) return;

    const { stats, scheduler, hasDemoAccount } = ov;
    document.getElementById('stat-monitored').textContent = stats.monitoredSigns;
    document.getElementById('stat-total-meta').textContent = `共 ${stats.totalSigns} 个签名（${stats.approvedSigns} 个已过审）`;
    document.getElementById('stat-attention').textContent = stats.attentionCount;
    document.getElementById('stat-due-meta').textContent =
      stats.configErrorCount > 0
        ? `含 ${stats.configErrorCount} 个配置异常熔断 · ${stats.dueCount} 个到期/待首次保活`
        : `其中 ${stats.dueCount} 个已到期或待首次保活`;
    document.getElementById('stat-healthy').textContent = stats.healthyCount;
    document.getElementById('stat-accounts').textContent = stats.totalAccounts;
    document.getElementById('stat-scheduler-meta').textContent = scheduler.running
      ? `定时调度运行中 (${scheduler.keepAliveCron})`
      : '定时调度未启动';

    const demoBadge = document.getElementById('demo-indicator');
    demoBadge.classList.toggle('hidden', !hasDemoAccount);

    const hasAccounts = stats.totalAccounts > 0;
    document.getElementById('onboarding-box').classList.toggle('hidden', hasAccounts);
    document.getElementById('signs-panel').classList.toggle('hidden', !hasAccounts);
  }

  function renderAccountFilterOptions() {
    const selects = [
      { el: document.getElementById('filter-account'), current: state.filters.accountId },
      { el: document.getElementById('logs-account-filter'), current: state.filters.logAccountId },
    ];
    for (const { el, current } of selects) {
      const options = ['<option value="">全部云账号</option>'];
      for (const acc of state.accounts) {
        options.push(`<option value="${acc.id}">${esc(acc.name)} (${providerLabel(acc.provider)})</option>`);
      }
      el.innerHTML = options.join('');
      el.value = current;
    }
  }

  function getFilteredSigns() {
    const q = state.filters.search.trim().toLowerCase();
    return state.signs.filter((s) => {
      if (state.filters.accountId && String(s.accountId) !== state.filters.accountId) {
        return false;
      }
      if (
        state.filters.status === 'action' &&
        !(s.healthStatus === 'due' || s.healthStatus === 'never_sent' || s.healthStatus === 'config_error')
      ) {
        return false;
      }
      if (state.filters.status === 'warning' && s.healthStatus !== 'warning') {
        return false;
      }
      if (state.filters.status === 'healthy' && s.healthStatus !== 'healthy') {
        return false;
      }
      if (state.filters.status === 'inactive' && !(s.healthStatus === 'paused' || s.healthStatus === 'not_approved')) {
        return false;
      }
      if (q) {
        const hay = `${s.signName} ${s.accountName} ${s.resolvedTemplate?.templateCode || ''} ${s.businessType}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderHealthCell(sign) {
    const freezeWindow = state.overview?.settings?.freezeWindowDays || 180;
    const retryBackoffActive = Boolean(sign.retryAfter && new Date(sign.retryAfter).getTime() > Date.now());
    const retryBackoffHtml = retryBackoffActive
      ? `<div class="sub-meta tnum" style="color:var(--warn);">瞬时失败退避中，将于 ${formatDateTime(sign.retryAfter)} 自动重试</div>`
      : '';

    if (sign.healthStatus === 'not_approved') {
      return `
        <div class="health-cell">
          <div class="health-top">
            <span class="badge badge-muted">不可保活</span>
            <span class="sub-meta">未过审</span>
          </div>
          <div class="progress-track"><div class="progress-bar muted" style="width:0%"></div></div>
        </div>`;
    }

    if (sign.healthStatus === 'paused') {
      return `
        <div class="health-cell">
          <div class="health-top">
            <span class="badge badge-muted">已暂停监控</span>
            <span class="sub-meta">周期 ${sign.effectiveCycleDays} 天</span>
          </div>
          <div class="progress-track"><div class="progress-bar muted" style="width:0%"></div></div>
        </div>`;
    }

    if (sign.healthStatus === 'config_error') {
      return `
        <div class="health-cell">
          <div class="health-top">
            <span class="badge badge-danger">配置异常·已熔断</span>
            <span class="sub-meta">已停定时重试</span>
          </div>
          <div class="progress-track"><div class="progress-bar danger" style="width:100%"></div></div>
          <div class="sub-meta error-text">${esc(sign.lastResultMessage || sign.lastResultCode || '接口校验未通过，请检查签名/模板参数')}</div>
          <div class="sub-meta">请点右侧「配置」修正后自动恢复，或点「立即保活」测试</div>
        </div>`;
    }

    if (sign.healthStatus === 'never_sent') {
      return `
        <div class="health-cell">
          <div class="health-top">
            <span class="badge badge-warn">待首次保活</span>
            <span class="sub-meta">周期 ${sign.effectiveCycleDays} 天</span>
          </div>
          <div class="progress-track"><div class="progress-bar warn" style="width:100%"></div></div>
          <div class="sub-meta">建议立即发送一次以建立活跃基线</div>
          ${retryBackoffHtml}
        </div>`;
    }

    const remain = sign.daysUntilFreeze ?? 0;
    const pct = Math.max(4, Math.min(100, Math.round((remain / freezeWindow) * 100)));
    const barClass =
      sign.healthStatus === 'due' ? 'danger' : sign.healthStatus === 'warning' ? 'warn' : 'ok';
    const labelBadge =
      sign.healthStatus === 'due'
        ? `<span class="badge badge-danger">待立即保活</span>`
        : sign.healthStatus === 'warning'
          ? `<span class="badge badge-warn">即将到期</span>`
          : `<span class="badge badge-ok">活跃健康</span>`;

    return `
      <div class="health-cell">
        <div class="health-top">
          ${labelBadge}
          <span class="tnum" style="font-weight:600;">距冻结 ${remain > 0 ? `剩 ${remain} 天` : '已超期'}</span>
        </div>
        <div class="progress-track"><div class="progress-bar ${barClass}" style="width:${pct}%"></div></div>
        <div class="sub-meta tnum">下次保活: ${formatDate(sign.nextKeepaliveAt)} · 每 ${sign.effectiveCycleDays} 天</div>
        ${retryBackoffHtml}
      </div>`;
  }

  function renderSignsTable() {
    const tbody = document.getElementById('signs-tbody');
    const items = getFilteredSigns();

    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">没有符合筛选条件的短信签名</td></tr>';
      return;
    }

    tbody.innerHTML = items
      .map((s) => {
        const tplHtml = s.resolvedTemplate
          ? `<div class="mono" style="font-weight:500;">${esc(s.resolvedTemplate.templateCode)}</div>
             <div class="sub-meta" title="${esc(s.previewText || s.resolvedTemplate.templateContent)}">${esc(
               (s.previewText || s.resolvedTemplate.templateContent || s.resolvedTemplate.templateName).slice(0, 44)
             )}${(s.previewText || s.resolvedTemplate.templateContent || '').length > 44 ? '…' : ''}</div>`
          : `<span class="badge badge-danger">未匹配到模板</span>`;

        const phoneHtml = s.effectivePhoneMasked
          ? `<span class="mono">${esc(s.effectivePhoneMasked)}</span>`
          : `<span class="badge badge-warn">未配置手机号</span>`;

        let latestStatusHtml = '';
        if (s.lastResultCode === 'CLOUD_ACTIVITY') {
          latestStatusHtml = `<div style="margin-top:4px;"><span class="badge badge-info" title="${esc(s.lastResultMessage || '')}">云端业务活跃</span></div>`;
        } else if (s.latestReceipt) {
          const r = s.latestReceipt;
          if (r.status === 'delivered') {
            latestStatusHtml = `<div style="margin-top:4px;"><span class="badge badge-ok" title="送达时间: ${esc(r.receiveDate || r.sentAt)}">回执: 已送达</span></div>`;
          } else if (r.status === 'failed') {
            latestStatusHtml = `<div style="margin-top:4px;"><span class="badge badge-danger" title="${esc(r.message)}">回执: 投递失败</span></div>`;
          } else if (r.status === 'pending') {
            latestStatusHtml = `<div style="margin-top:4px;"><span class="badge badge-warn" title="${esc(r.message)}">回执: 等待中</span></div>`;
          }
        } else if (s.lastResultMessage) {
          latestStatusHtml = `<div class="sub-meta" title="${esc(s.lastResultMessage)}">最近: ${esc(s.lastResultCode || '')}</div>`;
        }

        return `
          <tr>
            <td>
              <div class="sign-title">【${esc(s.signName)}】</div>
              <div class="sub-meta">
                ${esc(s.accountName)} · ${esc(s.businessType || '通用类型')}
                ${s.provider === 'demo' ? ' · <span style="color:var(--info);">演示</span>' : ''}
              </div>
              ${s.rejectReason ? `<div class="sub-meta" style="color:var(--danger);">驳回原因: ${esc(s.rejectReason)}</div>` : ''}
            </td>
            <td>${auditBadge(s.auditStatus)}${latestStatusHtml}</td>
            <td>${renderHealthCell(s)}</td>
            <td style="max-width:260px;">${tplHtml}</td>
            <td>${phoneHtml}</td>
            <td style="text-align:right; white-space:nowrap;">
              <button class="btn btn-sm btn-soft" data-action="keepalive-sign" data-id="${s.id}" ${s.readyForKeepAlive ? '' : 'disabled'} title="${esc(s.readinessIssue || '立即发送 1 条保活短信')}">立即保活</button>
              <button class="btn btn-sm" data-action="config-sign" data-id="${s.id}">配置</button>
            </td>
          </tr>`;
      })
      .join('');
  }

  function renderAccountsView() {
    const listEl = document.getElementById('accounts-list');
    if (state.accounts.length === 0) {
      listEl.innerHTML = '<div class="empty-cell">暂未添加云账号，点击右上角「+ 新增云账号」或「加载演示账号」开始使用。</div>';
    } else {
      listEl.innerHTML = state.accounts
        .map((acc) => {
          const syncBadge =
            acc.lastSyncStatus === 'ok'
              ? '<span class="badge badge-ok">同步正常</span>'
              : acc.lastSyncStatus === 'error'
                ? '<span class="badge badge-danger">同步异常</span>'
                : '<span class="badge badge-muted">未同步</span>';

          return `
            <div class="account-row">
              <div class="account-info">
                <div class="account-name-line">
                  <span class="account-name">${esc(acc.name)}</span>
                  <span class="badge ${acc.provider === 'demo' ? 'badge-info' : 'badge-muted'}">${providerLabel(acc.provider)}</span>
                  ${acc.enabled ? syncBadge : '<span class="badge badge-muted">已停用</span>'}
                </div>
                <div class="account-meta-grid">
                  <span>AK: <code class="mono">${esc(acc.accessKeyIdMasked)}</code></span>
                  <span>签名: <strong>${acc.approvedSignCount}</strong>/${acc.signCount} 已过审</span>
                  <span>模板: <strong>${acc.templateCount}</strong> 个</span>
                  <span>默认周期: <strong>${acc.cycleDays}</strong> 天</span>
                  <span>接收号: <code class="mono">${esc(acc.defaultPhone || '未设置')}</code></span>
                  <span>上次同步: ${formatDateTime(acc.lastSyncAt)}</span>
                </div>
                ${acc.lastSyncMessage ? `<div class="sub-meta" style="margin-top:4px;">${esc(acc.lastSyncMessage)}</div>` : ''}
              </div>
              <div class="account-actions">
                <button class="btn btn-sm" data-action="sync-account" data-id="${acc.id}">同步签名</button>
                <button class="btn btn-sm btn-soft" data-action="keepalive-account" data-id="${acc.id}">保活全部</button>
                <button class="btn btn-sm" data-action="view-templates" data-id="${acc.id}">查看模板 (${acc.templateCount})</button>
                <button class="btn btn-sm" data-action="edit-account" data-id="${acc.id}">编辑</button>
                <button class="btn btn-sm btn-danger-ghost" data-action="delete-account" data-id="${acc.id}">删除</button>
              </div>
            </div>`;
        })
        .join('');
    }

    const providersGrid = document.getElementById('providers-grid');
    providersGrid.innerHTML = state.providers
      .map(
        (p) => `
        <div class="provider-item">
          <div class="provider-item-head">
            <strong style="font-size:13.5px;">${esc(p.name)}</strong>
            ${
              p.implemented
                ? '<span class="badge badge-ok">已支持</span>'
                : '<span class="badge badge-muted">预留扩展</span>'
            }
          </div>
          <p>${esc(p.description)}</p>
          <div class="sub-meta" style="margin-top:8px;">冻结窗口 ${p.freezeWindowDays} 天 · 推荐保活周期 ${p.recommendedCycleDays} 天</div>
        </div>`
      )
      .join('');
  }

  function renderReceiptCell(log) {
    if (!log.bizId) {
      return '<span class="sub-meta">—（未生成流水号）</span>';
    }

    let badge = '<span class="badge badge-muted">未查询</span>';
    if (log.receiptStatus === 'delivered') {
      badge = '<span class="badge badge-ok">已送达手机</span>';
    } else if (log.receiptStatus === 'failed') {
      badge = '<span class="badge badge-danger">运营商投递失败</span>';
    } else if (log.receiptStatus === 'pending') {
      badge = '<span class="badge badge-warn">等待回执</span>';
    } else if (log.receiptStatus === 'unknown') {
      badge = '<span class="badge badge-warn">查询异常</span>';
    }

    const detailLine = log.receiptMessage
      ? `<div class="sub-meta" style="margin-top:4px; color:${log.receiptStatus === 'failed' ? 'var(--danger)' : 'var(--ink-secondary)'};">${esc(log.receiptMessage)}</div>`
      : '';
    const receiveLine = log.receiptReceiveDate
      ? `<div class="sub-meta tnum">送达时间: ${esc(log.receiptReceiveDate)}</div>`
      : '';
    const contentLine = log.receiptContent
      ? `<div class="sub-meta" title="${esc(log.receiptContent)}">内容: ${esc(log.receiptContent.slice(0, 38))}${log.receiptContent.length > 38 ? '…' : ''}</div>`
      : '';

    return `${badge}${detailLine}${receiveLine}${contentLine}`;
  }

  function renderLogsTable() {
    const tbody = document.getElementById('logs-tbody');
    if (state.logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">暂无保活发送记录</td></tr>';
      return;
    }

    const triggerLabel = { scheduled: '定时任务', manual: '手动触发', batch: '批量保活' };

    tbody.innerHTML = state.logs
      .map((log) => {
        const statusBadge =
          log.status === 'success'
            ? '<span class="badge badge-ok">已受理</span>'
            : log.status === 'simulated'
              ? '<span class="badge badge-info">演示模拟</span>'
              : '<span class="badge badge-danger">提交失败</span>';

        const canQueryReceipt = Boolean(log.bizId);

        return `
          <tr>
            <td class="tnum" style="white-space:nowrap;">
              <div>${formatDateTime(log.createdAt)}</div>
              <div class="sub-meta">${triggerLabel[log.triggerType] || log.triggerType} · ${log.durationMs} ms</div>
            </td>
            <td>
              <div style="font-weight:600;">【${esc(log.signName)}】</div>
              <div class="sub-meta">${esc(log.accountName)}</div>
            </td>
            <td>
              <div class="mono">${esc(log.templateCode || '—')}</div>
              <div class="sub-meta mono">${esc(log.phoneMasked)}</div>
            </td>
            <td style="min-width:220px; max-width:360px;">
              ${statusBadge}
              <div class="sub-meta log-message${log.status === 'failed' ? ' error-text' : ''}">${esc(log.message)}</div>
              ${log.bizId ? `<div class="sub-meta mono">BizId: ${esc(log.bizId)}</div>` : ''}
            </td>
            <td style="max-width:280px;">
              ${renderReceiptCell(log)}
            </td>
            <td style="text-align:right; white-space:nowrap;">
              ${
                canQueryReceipt
                  ? `<button class="btn btn-sm" data-action="query-receipt" data-id="${log.id}">查回执</button>`
                  : '<span class="sub-meta">—</span>'
              }
            </td>
          </tr>`;
      })
      .join('');
  }

  function renderSettingsView() {
    const tbody = document.getElementById('webhooks-tbody');
    if (state.webhooks.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂未配置 Webhook 通知渠道，点击右上角「+ 添加 Webhook」接入钉钉/飞书/企微。</td></tr>';
    } else {
      tbody.innerHTML = state.webhooks
        .map((w) => {
          const events = [
            w.notifyOnSuccess ? '成功' : null,
            w.notifyOnFailure ? '失败' : null,
            w.notifyOnWarning ? '临期预警' : null,
          ]
            .filter(Boolean)
            .join(' / ');

          return `
            <tr>
              <td>
                <div style="font-weight:600;">${esc(w.name)}</div>
                <div class="sub-meta mono">${esc(w.urlMasked)}</div>
              </td>
              <td><span class="badge badge-muted">${webhookTypeLabel(w.type)}</span></td>
              <td>${esc(events || '无')}</td>
              <td>
                <div>${w.lastStatus ? esc(w.lastStatus) : '尚未发送'}</div>
                <div class="sub-meta">${formatDateTime(w.lastSentAt)}</div>
              </td>
              <td style="text-align:right; white-space:nowrap;">
                <button class="btn btn-sm btn-soft" data-action="test-webhook" data-id="${w.id}">发送测试</button>
                <button class="btn btn-sm btn-danger-ghost" data-action="delete-webhook" data-id="${w.id}">删除</button>
              </td>
            </tr>`;
        })
        .join('');
    }

    const ov = state.overview;
    if (ov) {
      document.getElementById('set-cycle').value = ov.settings.defaultCycleDays;
      document.getElementById('set-warning').value = ov.settings.warningThresholdDays;
      document.getElementById('set-stagger').value = ov.settings.staggerSpreadDays;
      document.getElementById('set-min-interval').value = ov.settings.rateLimitMinIntervalSec;
      document.getElementById('set-max-hour').value = ov.settings.rateLimitMaxPerHour;
      document.getElementById('set-max-day').value = ov.settings.rateLimitMaxPerDay;
      document.getElementById('set-alert-cooldown').value = ov.settings.alertCooldownHours;
      document.getElementById('set-scheduler-enabled').checked = ov.settings.schedulerEnabled;
      document.getElementById('set-autosync-enabled').checked = ov.settings.autoSyncEnabled;
      document.getElementById('set-detect-activity').checked = ov.settings.detectCloudActivity;
      document.getElementById('set-monthly-digest').checked = ov.settings.monthlyDigestEnabled;

      const secGrid = document.getElementById('security-status-grid');
      secGrid.innerHTML = `
        <div class="security-item">
          <div class="metric-label">密钥落盘加密</div>
          <div style="font-weight:600; margin-top:4px; color:var(--ok);">AES-256-GCM 已启用</div>
          <div class="sub-meta">密钥来源: ${ov.security.encryptionKeySource === 'env' ? '环境变量 ENCRYPTION_KEY' : '本地 .master.key 文件'}</div>
        </div>
        <div class="security-item">
          <div class="metric-label">控制台访问认证</div>
          <div style="font-weight:600; margin-top:4px; color:${ov.security.authEnabled ? 'var(--ok)' : 'var(--warn)'};">
            ${ov.security.authEnabled ? '已启用密码保护' : '未设置 ADMIN_PASSWORD'}
          </div>
          <div class="sub-meta">公网部署时建议通过环境变量配置</div>
        </div>
        <div class="security-item">
          <div class="metric-label">定时保活 Cron</div>
          <div class="mono" style="font-weight:600; margin-top:4px;">${esc(ov.scheduler.keepAliveCron)}</div>
          <div class="sub-meta">${esc(ov.scheduler.lastRunSummary || '等待下个调度窗口')}</div>
        </div>
        <div class="security-item">
          <div class="metric-label">每日自动同步 Cron</div>
          <div class="mono" style="font-weight:600; margin-top:4px;">${esc(ov.scheduler.syncCron)}</div>
          <div class="sub-meta">上次自动同步: ${formatDateTime(ov.scheduler.lastSyncRunAt)}</div>
        </div>`;
    }
  }

  // ==================== Navigation ====================

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    ['signatures', 'accounts', 'logs', 'settings', 'guide'].forEach((name) => {
      document.getElementById(`view-${name}`).classList.toggle('hidden', name !== tab);
    });
  }

  // ==================== Modals & Forms ====================

  function openAccountModal(account = null) {
    const isEdit = Boolean(account);
    document.getElementById('modal-account-title').textContent = isEdit ? '编辑云短信账号' : '添加云短信账号';
    document.getElementById('acc-id').value = isEdit ? account.id : '';
    document.getElementById('acc-name').value = isEdit ? account.name : '';
    document.getElementById('acc-provider').value = isEdit ? account.provider : 'aliyun';
    document.getElementById('acc-provider').disabled = isEdit;
    document.getElementById('acc-ak-id').value = isEdit ? account.accessKeyId : '';
    document.getElementById('acc-ak-secret').value = '';
    document.getElementById('acc-ak-secret').required = !isEdit;
    document.getElementById('acc-secret-req').style.display = isEdit ? 'none' : 'inline';
    document.getElementById('acc-secret-hint').style.display = isEdit ? 'block' : 'none';
    document.getElementById('acc-phone').value = isEdit ? account.defaultPhone : '';
    document.getElementById('acc-cycle').value = isEdit
      ? account.cycleDays
      : state.overview?.settings?.defaultCycleDays || 150;
    document.getElementById('acc-region').value = isEdit ? account.region : 'cn-hangzhou';
    document.getElementById('acc-tpl').value = isEdit ? account.defaultTemplateCode : '';
    document.getElementById('acc-auto-discover').checked = isEdit ? account.autoDiscover : true;
    document.getElementById('acc-enabled').checked = isEdit ? account.enabled : true;
    document.getElementById('btn-save-account').textContent = isEdit ? '保存更改' : '保存并同步签名';

    const banner = document.getElementById('acc-test-banner');
    banner.className = 'status-banner hidden';
    banner.textContent = '';

    openModal('modal-account');
  }

  function openSignConfigModal(sign) {
    state.editingSign = sign;
    document.getElementById('modal-sign-title').textContent = `配置签名【${sign.signName}】`;
    document.getElementById('sign-id').value = sign.id;
    document.getElementById('sign-enabled').checked = sign.enabled;
    document.getElementById('sign-phone').value = sign.phoneOverride || '';
    document.getElementById('sign-cycle').value = sign.cycleDaysOverride || '';

    const accountTemplates = state.templates.filter((t) => t.accountId === sign.accountId && t.auditStatus === 'APPROVED');
    const select = document.getElementById('sign-template');
    const opts = ['<option value="">自动匹配（优先关联模板或默认模板）</option>'];
    for (const tpl of accountTemplates) {
      const assoc = tpl.associatedSignName ? ` [关联: ${tpl.associatedSignName}]` : '';
      opts.push(
        `<option value="${esc(tpl.templateCode)}">${esc(tpl.templateCode)} — ${esc(tpl.templateName)}${esc(assoc)}</option>`
      );
    }
    select.innerHTML = opts.join('');
    select.value = sign.templateCodeOverride || '';

    document.getElementById('sign-params').value = sign.templateParamsOverride
      ? JSON.stringify(sign.templateParamsOverride, null, 2)
      : '';

    updateSignPreview();
    openModal('modal-sign');
  }

  function updateSignPreview() {
    const sign = state.editingSign;
    if (!sign) return;

    const selectedCode = document.getElementById('sign-template').value;
    const accountTemplates = state.templates.filter((t) => t.accountId === sign.accountId);
    let tpl = accountTemplates.find((t) => t.templateCode === selectedCode);
    if (!tpl && sign.resolvedTemplate) {
      tpl = accountTemplates.find((t) => t.templateCode === sign.resolvedTemplate.templateCode);
    }

    const varsHint = document.getElementById('sign-vars-hint');
    const previewBox = document.getElementById('sign-preview-box');

    if (!tpl) {
      varsHint.textContent = '当前账号暂无已过审模板预览';
      previewBox.textContent = '暂无模板预览';
      return;
    }

    varsHint.textContent =
      tpl.variables.length > 0
        ? `检测到模板变量：${tpl.variables.map((v) => `\${${v}}`).join('、')}（留空 JSON 将自动填充合规值）`
        : '该模板无变量，无需填写参数';

    let params = { ...sign.previewParams };
    const rawJson = document.getElementById('sign-params').value.trim();
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        if (parsed && typeof parsed === 'object') {
          params = { ...params, ...parsed };
        }
      } catch {
        previewBox.textContent = 'JSON 格式无效，请检查语法';
        return;
      }
    }

    const rendered = tpl.templateContent.replace(/\$\{([a-zA-Z0-9_.-]+)\}/g, (_, key) =>
      Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : `\${${key}}`
    );
    previewBox.textContent = `【${sign.signName}】${rendered}`;
  }

  function openTemplatesModal(accountId) {
    const acc = state.accounts.find((a) => a.id === accountId);
    const list = state.templates.filter((t) => t.accountId === accountId);
    document.getElementById('modal-templates-title').textContent = `${acc ? acc.name : ''} — 已同步短信模板 (${list.length})`;
    const body = document.getElementById('templates-modal-body');

    if (list.length === 0) {
      body.innerHTML = '<div class="empty-cell">该账号下暂无已同步模板，请先点击「同步签名」。</div>';
    } else {
      body.innerHTML = `
        <table>
          <thead>
            <tr>
              <th>模板 Code / 名称</th>
              <th>状态</th>
              <th>模板内容与变量</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map(
                (t) => `
              <tr>
                <td>
                  <div class="mono" style="font-weight:600;">${esc(t.templateCode)}</div>
                  <div class="sub-meta">${esc(t.templateName)} · ${esc(t.templateType)}</div>
                  ${t.associatedSignName ? `<div class="sub-meta">关联签名: 【${esc(t.associatedSignName)}】</div>` : ''}
                </td>
                <td>${auditBadge(t.auditStatus)}</td>
                <td>
                  <div style="font-size:13px;">${esc(t.templateContent)}</div>
                  ${
                    t.variables.length > 0
                      ? `<div class="sub-meta">变量: ${t.variables
                          .map((v) => {
                            const rule = t.variableRules && t.variableRules[v] ? ` (${esc(t.variableRules[v])})` : '';
                            return `<code class="mono">\${${esc(v)}}</code>${rule}`;
                          })
                          .join(' ')}</div>`
                      : '<div class="sub-meta">无变量</div>'
                  }
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
    }
    openModal('modal-templates');
  }

  // ==================== Actions ====================

  async function seedDemo() {
    try {
      const res = await api('/api/demo/seed', { method: 'POST' });
      if (res.accountsCreated > 0) {
        toast(`已加载 ${res.accountsCreated} 个演示账号（同步 ${res.signsSynced} 个签名）`, 'ok');
      } else {
        toast('演示账号已存在', 'info');
      }
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function syncAll() {
    try {
      toast('正在同步所有启用的云账号...', 'info');
      const res = await api('/api/sync-all', { method: 'POST' });
      const okCount = res.results.filter((r) => r.ok).length;
      toast(`同步完成：${okCount}/${res.results.length} 个账号成功`, okCount === res.results.length ? 'ok' : 'error');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function runDueKeepAlives() {
    try {
      toast('正在按防流控错峰策略对到期签名发送保活短信...', 'info');
      const res = await api('/api/keepalive/due', { method: 'POST' });
      if (res.results.length === 0) {
        toast('当前没有到期或待首次保活的签名', 'info');
      } else {
        const okCount = res.summary?.succeeded ?? res.results.filter((r) => r.result.countsAsKeepAlive).length;
        const deferred = res.summary?.deferred ?? res.results.filter((r) => r.deferred).length;
        const suffix = deferred > 0 ? `，${deferred} 个触发防流控已自动延后错峰补发` : '';
        toast(`批量保活完成：成功 ${okCount}/${res.results.length} 个${suffix}`, okCount > 0 ? 'ok' : 'info');
      }
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function refreshPendingReceipts() {
    try {
      toast('正在向云端查询待定运营商回执...', 'info');
      const res = await api('/api/logs/receipts/refresh', { method: 'POST' });
      if (res.summary.total === 0) {
        toast('当前没有待查询回执的近期短信记录', 'info');
      } else {
        toast(
          `回执刷新完成：已送达 ${res.summary.delivered}，投递失败 ${res.summary.failed}，等待中 ${res.summary.pending}`,
          res.summary.failed > 0 ? 'error' : 'ok'
        );
      }
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function sendHealthDigestNow() {
    try {
      const res = await api('/api/digest/send', { method: 'POST' });
      if (res.sentWebhooks === 0) {
        toast('未配置已启用的 Webhook 通道，无法推送健康报告', 'info');
      } else {
        toast(
          `健康心跳报告已发送至 ${res.succeededWebhooks}/${res.sentWebhooks} 个 Webhook 通道`,
          res.succeededWebhooks > 0 ? 'ok' : 'error'
        );
      }
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function exportBackup() {
    try {
      const data = await api('/api/backup/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `signkeeper-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('脱敏配置备份已下载（不含密钥）', 'ok');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function handleImportBackup(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api('/api/backup/import', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      toast(
        `导入完成：全局设置已恢复，匹配更新 ${res.accountsMatched} 个账号、${res.signOverridesApplied} 个签名覆盖项${res.accountsSkipped > 0 ? `（跳过 ${res.accountsSkipped} 个未添加账号）` : ''}`,
        'ok'
      );
      await refreshAll();
    } catch (err) {
      toast(`导入失败：${err.message}`, 'error');
    }
  }

  // ==================== Event Wiring ====================

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.getElementById('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    switchTab('signatures');
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && backdrop.id !== 'modal-login') {
        closeModal(backdrop.id);
      }
    });
  });

  document.getElementById('btn-quick-add-account').addEventListener('click', () => openAccountModal());
  document.getElementById('btn-add-account').addEventListener('click', () => openAccountModal());
  document.getElementById('btn-onboard-add').addEventListener('click', () => openAccountModal());
  document.getElementById('btn-onboard-demo').addEventListener('click', seedDemo);
  document.getElementById('btn-seed-demo').addEventListener('click', seedDemo);
  document.getElementById('btn-sync-all').addEventListener('click', syncAll);
  document.getElementById('btn-accounts-sync-all').addEventListener('click', syncAll);
  document.getElementById('btn-run-due').addEventListener('click', runDueKeepAlives);
  document.getElementById('btn-refresh-receipts').addEventListener('click', refreshPendingReceipts);
  document.getElementById('btn-refresh-logs').addEventListener('click', refreshAll);
  document.getElementById('btn-send-digest').addEventListener('click', sendHealthDigestNow);
  document.getElementById('btn-export-backup').addEventListener('click', exportBackup);
  document.getElementById('btn-import-backup').addEventListener('click', () => {
    const input = document.getElementById('input-import-backup');
    input.value = '';
    input.click();
  });
  document.getElementById('input-import-backup').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) void handleImportBackup(file);
  });
  document.getElementById('btn-add-webhook').addEventListener('click', () => {
    document.getElementById('form-webhook').reset();
    openModal('modal-webhook');
  });

  // Filters
  document.getElementById('filter-search').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    renderSignsTable();
  });
  document.getElementById('filter-account').addEventListener('change', (e) => {
    state.filters.accountId = e.target.value;
    renderSignsTable();
  });
  document.getElementById('filter-status-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-pill');
    if (!btn) return;
    state.filters.status = btn.dataset.status;
    document.querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p === btn));
    renderSignsTable();
  });
  document.getElementById('logs-account-filter').addEventListener('change', async (e) => {
    state.filters.logAccountId = e.target.value;
    const logsRes = await api(
      `/api/logs?limit=120${state.filters.logAccountId ? `&accountId=${state.filters.logAccountId}` : ''}`
    );
    state.logs = logsRes.logs;
    renderLogsTable();
  });

  // Provider selector preset convenience for Demo
  document.getElementById('acc-provider').addEventListener('change', (e) => {
    if (e.target.value === 'demo') {
      if (!document.getElementById('acc-name').value) {
        document.getElementById('acc-name').value = '演示沙盒账号';
      }
      document.getElementById('acc-ak-id').value = 'DEMO_AK_CUSTOM_01';
      document.getElementById('acc-ak-secret').value = 'demo-secret-key';
      if (!document.getElementById('acc-phone').value) {
        document.getElementById('acc-phone').value = '13800138000';
      }
    }
  });

  // Test Account Connection
  document.getElementById('btn-test-account').addEventListener('click', async () => {
    const banner = document.getElementById('acc-test-banner');
    banner.className = 'status-banner info';
    banner.textContent = '正在校验 AccessKey 与云端短信接口连通性...';
    const idVal = document.getElementById('acc-id').value;

    try {
      const res = await api('/api/accounts/test', {
        method: 'POST',
        body: JSON.stringify({
          accountId: idVal ? Number(idVal) : undefined,
          provider: document.getElementById('acc-provider').value,
          accessKeyId: document.getElementById('acc-ak-id').value,
          accessKeySecret: document.getElementById('acc-ak-secret').value || undefined,
          region: document.getElementById('acc-region').value,
        }),
      });
      banner.className = `status-banner ${res.ok ? 'ok' : 'error'}`;
      banner.textContent = res.ok
        ? `${res.message}（检测到 ${res.signCount ?? 0} 个签名，${res.templateCount ?? 0} 个模板）`
        : res.message;
    } catch (err) {
      banner.className = 'status-banner error';
      banner.textContent = err.message;
    }
  });

  // Save Account
  document.getElementById('form-account').addEventListener('submit', async (e) => {
    e.preventDefault();
    const idVal = document.getElementById('acc-id').value;
    const payload = {
      name: document.getElementById('acc-name').value,
      provider: document.getElementById('acc-provider').value,
      accessKeyId: document.getElementById('acc-ak-id').value,
      accessKeySecret: document.getElementById('acc-ak-secret').value || undefined,
      region: document.getElementById('acc-region').value,
      defaultPhone: document.getElementById('acc-phone').value,
      defaultTemplateCode: document.getElementById('acc-tpl').value,
      cycleDays: Number(document.getElementById('acc-cycle').value),
      autoDiscover: document.getElementById('acc-auto-discover').checked,
      enabled: document.getElementById('acc-enabled').checked,
    };

    try {
      if (idVal) {
        await api(`/api/accounts/${idVal}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast('账号配置已更新', 'ok');
      } else {
        const res = await api('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ ...payload, syncImmediately: true }),
        });
        toast(
          res.syncResult?.ok ? `账号已添加，${res.syncResult.message}` : `账号已添加（${res.syncResult?.message || '请稍后同步'}）`,
          res.syncResult?.ok ? 'ok' : 'info'
        );
      }
      closeModal('modal-account');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Sign Config live preview & submit
  document.getElementById('sign-template').addEventListener('change', updateSignPreview);
  document.getElementById('sign-params').addEventListener('input', updateSignPreview);

  document.getElementById('form-sign').addEventListener('submit', async (e) => {
    e.preventDefault();
    const signId = document.getElementById('sign-id').value;
    const rawParams = document.getElementById('sign-params').value.trim();
    let parsedParams = null;

    if (rawParams) {
      try {
        parsedParams = JSON.parse(rawParams);
      } catch {
        toast('自定义模板变量必须是合法的 JSON 对象', 'error');
        return;
      }
    }

    const cycleVal = document.getElementById('sign-cycle').value.trim();

    try {
      await api(`/api/signs/${signId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: document.getElementById('sign-enabled').checked,
          phoneOverride: document.getElementById('sign-phone').value.trim() || null,
          templateCodeOverride: document.getElementById('sign-template').value || null,
          templateParamsOverride: parsedParams,
          cycleDaysOverride: cycleVal ? Number(cycleVal) : null,
        }),
      });
      toast('签名保活配置已保存', 'ok');
      closeModal('modal-sign');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Save Webhook
  document.getElementById('form-webhook').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/webhooks', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('wh-name').value,
          type: document.getElementById('wh-type').value,
          url: document.getElementById('wh-url').value,
          secret: document.getElementById('wh-secret').value || undefined,
          notifyOnSuccess: document.getElementById('wh-on-success').checked,
          notifyOnFailure: document.getElementById('wh-on-failure').checked,
          notifyOnWarning: document.getElementById('wh-on-warning').checked,
        }),
      });
      toast('Webhook 通知渠道已保存', 'ok');
      closeModal('modal-webhook');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Save Settings
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          defaultCycleDays: Number(document.getElementById('set-cycle').value),
          warningThresholdDays: Number(document.getElementById('set-warning').value),
          staggerSpreadDays: Number(document.getElementById('set-stagger').value),
          rateLimitMinIntervalSec: Number(document.getElementById('set-min-interval').value),
          rateLimitMaxPerHour: Number(document.getElementById('set-max-hour').value),
          rateLimitMaxPerDay: Number(document.getElementById('set-max-day').value),
          alertCooldownHours: Number(document.getElementById('set-alert-cooldown').value),
          schedulerEnabled: document.getElementById('set-scheduler-enabled').checked,
          autoSyncEnabled: document.getElementById('set-autosync-enabled').checked,
          detectCloudActivity: document.getElementById('set-detect-activity').checked,
          monthlyDigestEnabled: document.getElementById('set-monthly-digest').checked,
        }),
      });
      toast('全局保活与防流控策略已保存', 'ok');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Login & Logout
  document.getElementById('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('login-error');
    errEl.classList.add('hidden');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: document.getElementById('login-password').value }),
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || '登录失败';
        errEl.classList.remove('hidden');
        return;
      }
      document.getElementById('login-password').value = '';
      closeModal('modal-login');
      document.getElementById('btn-logout').classList.remove('hidden');
      await refreshAll();
    } catch {
      errEl.textContent = '网络请求失败';
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    openModal('modal-login');
  });

  // Delegated Row Actions
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = Number(btn.dataset.id);

    try {
      if (action === 'keepalive-sign') {
        btn.disabled = true;
        const res = await api(`/api/signs/${id}/keepalive`, { method: 'POST' });
        const ok = res.outcome.result.countsAsKeepAlive;
        toast(res.outcome.result.message, ok ? 'ok' : 'error');
        await refreshAll();
      } else if (action === 'config-sign') {
        const sign = state.signs.find((s) => s.id === id);
        if (sign) openSignConfigModal(sign);
      } else if (action === 'sync-account') {
        btn.disabled = true;
        const res = await api(`/api/accounts/${id}/sync`, { method: 'POST' });
        toast(res.message, res.ok ? 'ok' : 'error');
        await refreshAll();
      } else if (action === 'keepalive-account') {
        btn.disabled = true;
        const res = await api(`/api/accounts/${id}/keepalive`, { method: 'POST' });
        const ok = res.summary?.succeeded ?? res.results.filter((r) => r.result.countsAsKeepAlive).length;
        const deferred = res.summary?.deferred ?? res.results.filter((r) => r.deferred).length;
        const suffix = deferred > 0 ? `，${deferred} 个触发防流控已自动延后错峰补发` : '';
        toast(`账号保活完成：成功 ${ok}/${res.results.length} 个${suffix}`, ok > 0 ? 'ok' : 'info');
        await refreshAll();
      } else if (action === 'view-templates') {
        openTemplatesModal(id);
      } else if (action === 'edit-account') {
        const acc = state.accounts.find((a) => a.id === id);
        if (acc) openAccountModal(acc);
      } else if (action === 'delete-account') {
        const acc = state.accounts.find((a) => a.id === id);
        if (!confirm(`确定删除云账号「${acc?.name || id}」及其本地同步记录吗？`)) return;
        await api(`/api/accounts/${id}`, { method: 'DELETE' });
        toast('账号已删除', 'ok');
        await refreshAll();
      } else if (action === 'test-webhook') {
        btn.disabled = true;
        const res = await api(`/api/webhooks/${id}/test`, { method: 'POST' });
        toast(res.ok ? '测试通知发送成功' : `测试发送失败: ${res.message}`, res.ok ? 'ok' : 'error');
        await refreshAll();
      } else if (action === 'query-receipt') {
        btn.disabled = true;
        const res = await api(`/api/logs/${id}/receipt`, { method: 'POST' });
        const status = res.receipt?.status;
        const tone = status === 'delivered' ? 'ok' : status === 'failed' || !res.ok ? 'error' : 'info';
        toast(res.receipt?.message || '回执查询完成', tone);
        await refreshAll();
      } else if (action === 'delete-webhook') {
        if (!confirm('确定删除该 Webhook 通知渠道吗？')) return;
        await api(`/api/webhooks/${id}`, { method: 'DELETE' });
        toast('通知渠道已删除', 'ok');
        await refreshAll();
      }
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  // Copy buttons
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copy);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent);
        const old = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => (btn.textContent = old), 1600);
      } catch {
        toast('复制失败，请手动选中复制', 'error');
      }
    });
  });

  bootstrap();
})();

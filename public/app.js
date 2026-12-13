(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const store = {
    get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
  };

  const CATS = {
    income: ['Sales', 'Services', 'Interest', 'Other income'],
    expense: ['Rent', 'Salaries', 'Stock', 'Utilities', 'Transport', 'Marketing', 'Taxes', 'Supplies', 'Other expense']
  };
  const CURRENCIES = ['USD', 'ZAR', 'EUR', 'GBP', 'KES', 'NGN', 'GHS', 'BWP', 'ZMW', 'INR', 'AUD', 'CAD'];
  const PERIODS = [['month', 'This month'], ['lastmonth', 'Last month'], ['90d', 'Last 90 days'], ['year', 'This year'], ['all', 'All time']];

  const state = { user: null, tx: [], period: store.get('period', 'month'), currency: store.get('currency', 'USD'), charts: {}, mode: 'login' };

  /* ---------- helpers ---------- */
  async function api(path, method = 'GET', body) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    let res;
    try {
      res = await fetch('/api/' + path, {
        method, credentials: 'same-origin', signal: ctl.signal,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? 'The server took too long to respond. Please try again.' : 'Cannot reach the server. Check your connection.');
    } finally { clearTimeout(timer); }
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  const money = (n) => new Intl.NumberFormat(undefined, { style: 'currency', currency: state.currency }).format(n || 0);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const today = () => iso(new Date());
  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  function range(p) {
    const now = new Date(), y = now.getFullYear(), m = now.getMonth();
    if (p === 'month') return [iso(new Date(y, m, 1)), '9999-12-31', now.toLocaleString(undefined, { month: 'long', year: 'numeric' })];
    if (p === 'lastmonth') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0)), new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' })];
    if (p === '90d') return [iso(new Date(Date.now() - 90 * 864e5)), '9999-12-31', 'Last 90 days'];
    if (p === 'year') return [iso(new Date(y, 0, 1)), '9999-12-31', String(y)];
    return ['0000-01-01', '9999-12-31', 'All time'];
  }
  const inPeriod = (p) => { const [a, b] = range(p); return state.tx.filter((t) => t.date >= a && t.date <= b); };

  /* ---------- auth ---------- */
  function setMode(mode) {
    state.mode = mode;
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
    $$('.reg-only').forEach((el) => el.classList.toggle('hidden', mode !== 'register'));
    $('#authSubmit').textContent = mode === 'login' ? 'Sign in' : 'Create account';
    $('#authForm [name=password]').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    $('#authError').textContent = '';
  }
  $$('.tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));

  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const btn = $('#authSubmit'); btn.disabled = true; $('#authError').textContent = '';
    try {
      const body = state.mode === 'login' ? { email: f.email, password: f.password } : f;
      const { user } = await api('auth/' + state.mode, 'POST', body);
      e.target.reset();
      await start(user);
    } catch (err) { $('#authError').textContent = err.message; }
    btn.disabled = false;
  });

  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('auth/logout', 'POST', {}); } catch { /* ignore */ }
    state.user = null; state.tx = [];
    Object.values(state.charts).forEach((c) => c.destroy()); state.charts = {};
    $('#app').classList.add('hidden'); $('#auth').classList.remove('hidden'); setMode('login');
  });

  /* ---------- shell ---------- */
  async function start(user) {
    state.user = user;
    $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
    $('#whoName').textContent = user.name; $('#whoBiz').textContent = user.business;
    $('#adminTab').classList.toggle('hidden', user.role !== 'superadmin');
    show('dashboard');
    try { state.tx = (await api('transactions')).transactions; } catch (err) { toast(err.message); }
    renderAll();
  }

  function show(view) {
    $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + view));
    $$('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    if (view === 'admin') loadAdmin();
    if (view === 'dashboard') renderDashboard();
  }
  $$('#nav button').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  $$('[data-goto]').forEach((b) => b.addEventListener('click', () => show(b.dataset.goto)));

  $('#themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next; store.set('theme', next);
    if (state.user) renderDashboard();
  });

  function fillSelect(sel, opts, value) {
    sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    sel.value = value;
  }
  fillSelect($('#currency'), CURRENCIES.map((c) => [c, c]), state.currency);
  fillSelect($('#period'), PERIODS, state.period);
  fillSelect($('#periodTx'), PERIODS, 'all');
  $('#currency').addEventListener('change', (e) => { state.currency = e.target.value; store.set('currency', state.currency); renderAll(); if (!$('#view-admin').classList.contains('hidden')) loadAdmin(); });
  $('#period').addEventListener('change', (e) => { state.period = e.target.value; store.set('period', state.period); renderDashboard(); });
  $('#periodTx').addEventListener('change', renderTable);
  $('#typeFilter').addEventListener('change', renderTable);
  $('#search').addEventListener('input', renderTable);

  function renderAll() { renderDashboard(); renderTable(); }

  /* ---------- dashboard ---------- */
  const sum = (arr, type) => arr.filter((t) => t.type === type).reduce((a, t) => a + t.amount, 0);

  function renderDashboard() {
    const rows = inPeriod(state.period);
    const inc = sum(rows, 'income'), exp = sum(rows, 'expense'), profit = inc - exp;
    $('#periodLabel').textContent = range(state.period)[2];
    $('#kIncome').textContent = money(inc);
    $('#kExpense').textContent = money(exp);
    $('#kProfit').textContent = money(profit);
    $('#kProfit').className = 'num ' + (profit >= 0 ? 'pos' : 'neg');
    $('#kProfitLabel').textContent = profit >= 0 ? 'Net profit' : 'Net loss';
    $('#kProfitCard').className = 'card kpi ' + (profit >= 0 ? 'profit' : 'loss');
    $('#kMargin').textContent = inc > 0 ? ((profit / inc) * 100).toFixed(1) + '%' : '–';

    $('#recent').innerHTML = state.tx.slice(0, 6).map((t) => `
      <div class="recent-row"><div><b>${esc(t.category)}</b><small>${esc(t.date)}${t.description ? ' · ' + esc(t.description) : ''}</small></div>
      <span class="num ${t.type === 'income' ? 'pos' : 'neg'}">${t.type === 'income' ? '+' : '−'}${money(t.amount)}</span></div>`).join('')
      || '<p class="empty">No transactions yet.</p>';

    if (typeof Chart === 'undefined') return;
    Chart.defaults.font.family = css('--body') || 'sans-serif';
    Chart.defaults.color = css('--muted');
    drawFlow(rows); drawCats(rows);
  }

  function drawFlow(rows) {
    const daily = state.period === 'month' || state.period === 'lastmonth';
    const buckets = {};
    rows.forEach((t) => {
      const k = daily ? t.date : t.date.slice(0, 7);
      (buckets[k] ||= { i: 0, e: 0 })[t.type === 'income' ? 'i' : 'e'] += t.amount;
    });
    const keys = Object.keys(buckets).sort();
    $('#flowEmpty').classList.toggle('hidden', keys.length > 0);
    $('#chartFlow').parentElement.classList.toggle('hidden', keys.length === 0);
    state.charts.flow?.destroy();
    if (!keys.length) return;
    state.charts.flow = new Chart($('#chartFlow'), {
      data: {
        labels: keys.map((k) => (daily ? k.slice(8) : k)),
        datasets: [
          { type: 'bar', label: 'Income', data: keys.map((k) => buckets[k].i), backgroundColor: css('--accent'), borderRadius: 6, maxBarThickness: 28 },
          { type: 'bar', label: 'Expenses', data: keys.map((k) => buckets[k].e), backgroundColor: css('--loss'), borderRadius: 6, maxBarThickness: 28 },
          { type: 'line', label: 'Profit', data: keys.map((k) => buckets[k].i - buckets[k].e), borderColor: css('--warn'), backgroundColor: css('--warn'), tension: .15, pointRadius: 3 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.parsed.y)}` } } },
        scales: { x: { grid: { display: false } }, y: { grid: { color: css('--line') }, ticks: { callback: (v) => money(v).replace(/\.00$/, '') } } }
      }
    });
  }

  function drawCats(rows) {
    const by = {};
    rows.filter((t) => t.type === 'expense').forEach((t) => { by[t.category] = (by[t.category] || 0) + t.amount; });
    const entries = Object.entries(by).sort((a, b) => b[1] - a[1]);
    $('#catsEmpty').classList.toggle('hidden', entries.length > 0);
    $('#chartCats').parentElement.classList.toggle('hidden', entries.length === 0);
    state.charts.cats?.destroy();
    if (!entries.length) return;
    const palette = ['#ff6b6b', '#f5b942', '#35e0a1', '#5aa9ff', '#b58cff', '#ff8fd0', '#7ee0e0', '#c3d36b', '#ff9a5c'];
    state.charts.cats = new Chart($('#chartCats'), {
      type: 'doughnut',
      data: { labels: entries.map((e) => e[0]), datasets: [{ data: entries.map((e) => e[1]), backgroundColor: entries.map((_, i) => palette[i % palette.length]), borderColor: css('--card'), borderWidth: 3 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: (c) => `${c.label}: ${money(c.parsed)}` } } } }
    });
  }

  /* ---------- transactions ---------- */
  function updateCatList() {
    const type = $('#txForm [name=type]:checked').value;
    $('#catList').innerHTML = CATS[type].map((c) => `<option value="${esc(c)}">`).join('');
    $('#txForm [name=category]').placeholder = 'e.g. ' + CATS[type][0];
  }
  $$('#txForm [name=type]').forEach((r) => r.addEventListener('change', updateCatList));
  updateCatList();
  $('#txForm [name=date]').value = today();

  $('#txForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    $('#txError').textContent = '';
    try {
      const { transaction } = await api('transactions', 'POST', { ...f, amount: Number(f.amount) });
      state.tx.push(transaction);
      state.tx.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : b.id - a.id));
      e.target.amount.value = ''; e.target.description.value = ''; e.target.category.value = '';
      renderAll(); toast('Transaction added');
    } catch (err) { $('#txError').textContent = err.message; }
  });

  function filteredTx() {
    const q = $('#search').value.trim().toLowerCase(), type = $('#typeFilter').value;
    const [a, b] = range($('#periodTx').value);
    return state.tx.filter((t) => t.date >= a && t.date <= b && (!type || t.type === type) &&
      (!q || t.category.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)));
  }

  function renderTable() {
    const rows = filteredTx();
    $('#txEmpty').classList.toggle('hidden', rows.length > 0);
    $('#txBody').innerHTML = rows.map((t) => `
      <tr><td class="num">${esc(t.date)}</td><td>${esc(t.category)}</td><td class="muted">${esc(t.description)}</td>
      <td class="r num ${t.type === 'income' ? 'pos' : 'neg'}">${t.type === 'income' ? '+' : '−'}${money(t.amount)}</td>
      <td class="r"><button class="x" data-del="${t.id}" aria-label="Delete transaction" title="Delete">✕</button></td></tr>`).join('');
  }
  $('#txBody').addEventListener('click', async (e) => {
    const id = e.target.closest('[data-del]')?.dataset.del;
    if (!id || !confirm('Delete this transaction?')) return;
    try { await api('transactions/' + id, 'DELETE'); state.tx = state.tx.filter((t) => String(t.id) !== id); renderAll(); toast('Deleted'); }
    catch (err) { toast(err.message); }
  });

  $('#exportBtn').addEventListener('click', () => {
    const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const lines = [['Date', 'Type', 'Category', 'Note', 'Amount'].join(',')]
      .concat(filteredTx().map((t) => [t.date, t.type, t.category, t.description, t.amount.toFixed(2)].map(cell).join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `bizledger-${today()}.csv`; a.click(); URL.revokeObjectURL(a.href);
  });

  /* ---------- admin ---------- */
  async function loadAdmin() {
    try {
      const { users } = await api('admin/users');
      const owners = users.filter((u) => u.role !== 'superadmin');
      const inc = owners.reduce((a, u) => a + u.income, 0), exp = owners.reduce((a, u) => a + u.expense, 0);
      $('#adminKpis').innerHTML = [
        ['Accounts', owners.length], ['Active', owners.filter((u) => u.active).length],
        ['Transactions', owners.reduce((a, u) => a + u.tx_count, 0)], ['Combined profit', money(inc - exp)]
      ].map(([l, v]) => `<div class="card kpi"><span class="muted">${l}</span><b class="num">${esc(v)}</b></div>`).join('');
      $('#adminBody').innerHTML = users.map((u) => {
        const p = u.income - u.expense, isAdmin = u.role === 'superadmin';
        return `<tr><td><b>${esc(u.business)}</b></td><td>${esc(u.name)}<br><small class="muted">${esc(u.email)}</small></td>
          <td class="num">${esc(u.created_at.slice(0, 10))}</td><td class="r num">${u.tx_count}</td>
          <td class="r num pos">${money(u.income)}</td><td class="r num neg">${money(u.expense)}</td>
          <td class="r num ${p >= 0 ? 'pos' : 'neg'}">${money(p)}</td>
          <td>${isAdmin ? '<span class="pill admin">Super admin</span>' : `<span class="pill ${u.active ? 'ok' : 'off'}">${u.active ? 'Active' : 'Suspended'}</span>`}</td>
          <td class="actions"><button class="btn small" data-act="view" data-id="${u.id}" data-name="${esc(u.business)}">Ledger</button>
          ${isAdmin ? '' : `<button class="btn small" data-act="${u.active ? 'suspend' : 'activate'}" data-id="${u.id}">${u.active ? 'Suspend' : 'Activate'}</button>
          <button class="btn small danger" data-act="delete" data-id="${u.id}" data-name="${esc(u.business)}">Delete</button>`}</td></tr>`;
      }).join('');
    } catch (err) { toast(err.message); }
  }

  $('#adminBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const { act, id, name } = b.dataset;
    try {
      if (act === 'view') {
        const { transactions } = await api(`admin/users/${id}/transactions`);
        $('#ledgerTitle').textContent = `${name} — ledger`;
        $('#ledgerBody').innerHTML = transactions.map((t) => `<tr><td class="num">${esc(t.date)}</td><td>${esc(t.category)}</td><td class="muted">${esc(t.description)}</td>
          <td class="r num ${t.type === 'income' ? 'pos' : 'neg'}">${t.type === 'income' ? '+' : '−'}${money(t.amount)}</td></tr>`).join('')
          || '<tr><td colspan="4" class="empty">No transactions.</td></tr>';
        $('#ledgerDlg').showModal();
      } else if (act === 'delete') {
        if (!confirm(`Permanently delete "${name}" and all of its data?`)) return;
        await api('admin/users/' + id, 'DELETE'); toast('Account deleted'); loadAdmin();
      } else {
        await api(`admin/users/${id}/status`, 'POST', { active: act === 'activate' });
        toast(act === 'activate' ? 'Account activated' : 'Account suspended'); loadAdmin();
      }
    } catch (err) { toast(err.message); }
  });
  $('#ledgerClose').addEventListener('click', () => $('#ledgerDlg').close());

  /* ---------- boot ---------- */
  (async () => {
    const saved = store.get('theme', null);
    document.documentElement.dataset.theme = saved || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    setMode('login');
    try {
      const { user } = await api('me');
      if (user) { await start(user); return $('#boot')?.remove(); }
    } catch (err) {
      $('#authError').textContent = err.message;
    }
    $('#auth').classList.remove('hidden');
    $('#boot')?.remove();
  })();
})();

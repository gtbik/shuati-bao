import { api } from './api.js';

const CATEGORIES = ['全部', '软考与IT', '公考', '法考/律资', '教师资格', '财会金融', '其他专业'];

const appState = {
  view: 'home', // home | practice | online | import | wrong | favorites | stats
  banks: [],
  bankCache: {}, // id -> full bank with questions
  userState: {
    answers: {},
    wrongIds: [],
    favoriteIds: [],
    examHistory: [],
    dailyLog: {},
    settings: { theme: 'light', fontSize: 'md' }
  },
  homeFilter: { category: '全部', keyword: '' },
  onlineState: {
    keyword: '',
    category: '全部',
    loading: false,
    results: null,
    urlInput: '',
    urlLoading: false
  },
  importState: {
    title: '',
    category: '软考与IT',
    description: '',
    rawText: '',
    previewQuestions: [],
    format: 'auto'
  },
  practice: null // active session
};

// ---------- Helpers ----------

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(message) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

function openModal(title, bodyHtml, footerHtml = '') {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-footer').innerHTML = footerHtml;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

function arraysEqual(a, b) {
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function typeLabel(type) {
  if (type === 'multiple') return '多选题';
  if (type === 'judge') return '判断题';
  return '单选题';
}

function getBankStats(bankId, totalCount) {
  const prefix = `${bankId}::`;
  let answered = 0;
  let correct = 0;
  for (const [k, v] of Object.entries(appState.userState.answers)) {
    if (k.startsWith(prefix)) {
      answered++;
      if (v.correct) correct++;
    }
  }
  const pct = totalCount > 0 ? Math.round((answered / totalCount) * 100) : 0;
  const acc = answered > 0 ? Math.round((correct / answered) * 100) : 0;
  return { answered, correct, pct, acc };
}

async function ensureBankLoaded(bankId) {
  if (!appState.bankCache[bankId]) {
    const { bank } = await api.getBank(bankId);
    appState.bankCache[bankId] = bank;
  }
  return appState.bankCache[bankId];
}

async function ensureAllBanksLoaded() {
  await Promise.all(appState.banks.map((b) => ensureBankLoaded(b.id).catch(() => null)));
}

function applyPreferences() {
  const { theme = 'light', fontSize = 'md' } = appState.userState.settings || {};
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-font', fontSize);
  document.querySelectorAll('[data-theme-set]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeSet === theme);
  });
  document.querySelectorAll('[data-font-set]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fontSet === fontSize);
  });
}

function updateBadges() {
  document.getElementById('badge-banks').textContent = appState.banks.length;
  document.getElementById('badge-wrong').textContent = appState.userState.wrongIds.length;
  document.getElementById('badge-fav').textContent = appState.userState.favoriteIds.length;
}

function stopExamTimer() {
  if (appState.practice && appState.practice.timerId) {
    clearInterval(appState.practice.timerId);
    appState.practice.timerId = null;
  }
}

function setView(viewName) {
  if (viewName !== 'practice') stopExamTimer();
  appState.view = viewName;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.getElementById('sidebar').classList.remove('open');
  render();
}

// ---------- Practice Session Starter ----------

async function startPracticeSession({ bankId, mode = 'sequential', customTitle = null, customItems = null }) {
  stopExamTimer();
  let items = [];
  let title = customTitle || '';

  if (customItems) {
    items = customItems;
  } else {
    const bank = await ensureBankLoaded(bankId);
    title = bank.title;
    items = bank.questions.map((q) => ({ bankId: bank.id, bankTitle: bank.title, question: q }));
  }

  if (items.length === 0) {
    toast('当前没有可练习的题目');
    return;
  }

  if (mode === 'random' || mode === 'exam') {
    items = [...items].sort(() => Math.random() - 0.5);
  }

  const isExam = mode === 'exam';
  const durationSec = Math.max(300, items.length * 60);

  appState.practice = {
    mode, // sequential | random | exam | review
    bankId: bankId || 'mixed',
    title,
    items,
    index: 0,
    reciteMode: false, // 背题模式
    // Per-index state: { selected: [], submitted: boolean, correct: boolean }
    sessionAnswers: {},
    examSubmitted: false,
    startedAt: Date.now(),
    remainingSec: durationSec,
    timerId: null
  };

  if (isExam) {
    appState.practice.timerId = setInterval(() => {
      if (!appState.practice || appState.practice.examSubmitted) return;
      appState.practice.remainingSec -= 1;
      const el = document.getElementById('exam-timer');
      if (el) el.textContent = `⏱ ${formatDuration(Math.max(0, appState.practice.remainingSec))}`;
      if (appState.practice.remainingSec <= 0) {
        submitExam();
      }
    }, 1000);
  }

  appState.view = 'practice';
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.remove('active'));
  render();
}

async function submitCurrentAnswer() {
  const p = appState.practice;
  if (!p) return;
  const item = p.items[p.index];
  const ansState = p.sessionAnswers[p.index] || { selected: [], submitted: false };
  if (ansState.selected.length === 0) {
    toast('请先选择答案');
    return;
  }
  const isCorrect = arraysEqual(ansState.selected, item.question.answer);
  p.sessionAnswers[p.index] = {
    selected: [...ansState.selected],
    submitted: true,
    correct: isCorrect
  };

  try {
    const { state } = await api.recordAnswer({
      bankId: item.bankId,
      questionId: item.question.id,
      selected: ansState.selected,
      correct: isCorrect
    });
    appState.userState = state;
    updateBadges();
  } catch (err) {
    console.error(err);
  }

  render();
}

async function submitExam() {
  const p = appState.practice;
  if (!p || p.examSubmitted) return;
  stopExamTimer();
  p.examSubmitted = true;

  let correctCount = 0;
  for (let i = 0; i < p.items.length; i++) {
    const item = p.items[i];
    const st = p.sessionAnswers[i] || { selected: [] };
    const isCorrect = st.selected.length > 0 && arraysEqual(st.selected, item.question.answer);
    p.sessionAnswers[i] = { selected: st.selected, submitted: true, correct: isCorrect };
    if (isCorrect) correctCount++;

    if (st.selected.length > 0) {
      api.recordAnswer({
        bankId: item.bankId,
        questionId: item.question.id,
        selected: st.selected,
        correct: isCorrect
      }).then(({ state }) => {
        appState.userState = state;
        updateBadges();
      }).catch(() => {});
    }
  }

  const score = Math.round((correctCount / p.items.length) * 100);
  const durationSec = Math.max(1, Math.round((Date.now() - p.startedAt) / 1000));
  try {
    const { state } = await api.saveExamRecord({
      bankId: p.bankId,
      bankTitle: p.title,
      score,
      correctCount,
      totalCount: p.items.length,
      durationSec
    });
    appState.userState = state;
  } catch (_) {}

  toast(`交卷成功！得分 ${score} 分（对 ${correctCount}/${p.items.length} 题）`);
  render();
}

// ---------- Renderers ----------

function render() {
  const root = document.getElementById('view-root');
  switch (appState.view) {
    case 'home':
      renderHome(root);
      break;
    case 'practice':
      renderPractice(root);
      break;
    case 'online':
      renderOnline(root);
      break;
    case 'import':
      renderImport(root);
      break;
    case 'wrong':
      renderCollection(root, 'wrong');
      break;
    case 'favorites':
      renderCollection(root, 'favorites');
      break;
    case 'stats':
      renderStats(root);
      break;
    default:
      renderHome(root);
  }
}

function renderHome(root) {
  const allAnswers = Object.values(appState.userState.answers);
  const totalAnswered = allAnswers.length;
  const totalCorrect = allAnswers.filter((a) => a.correct).length;
  const totalAcc = totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) : 0;
  const totalQuestions = appState.banks.reduce((sum, b) => sum + b.questionCount, 0);

  const filtered = appState.banks.filter((b) => {
    const catOk = appState.homeFilter.category === '全部' || b.category === appState.homeFilter.category;
    const kw = appState.homeFilter.keyword.trim().toLowerCase();
    const kwOk = !kw || `${b.title} ${b.subtitle} ${b.description} ${(b.tags || []).join(' ')}`.toLowerCase().includes(kw);
    return catOk && kwOk;
  });

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">我的题库</h1>
        <p class="page-desc">内置软考、公考、法考等专业真题库，支持随时导入本地题库或联网检索扩展</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn" id="home-go-online">🌐 联网找题库</button>
        <button class="btn btn-primary" id="home-go-import">📥 导入题库</button>
      </div>
    </div>

    <div class="summary-strip">
      <div class="card summary-card">
        <div class="summary-label">题库总量</div>
        <div class="summary-value">${appState.banks.length} <span style="font-size:13px;font-weight:500;color:var(--text-muted)">套</span></div>
        <div class="summary-sub">共 ${totalQuestions} 道专业题目</div>
      </div>
      <div class="card summary-card">
        <div class="summary-label">已刷题目</div>
        <div class="summary-value">${totalAnswered}</div>
        <div class="summary-sub">覆盖率 ${totalQuestions > 0 ? Math.round((totalAnswered / totalQuestions) * 100) : 0}%</div>
      </div>
      <div class="card summary-card">
        <div class="summary-label">综合正确率</div>
        <div class="summary-value" style="color:var(--success)">${totalAcc}%</div>
        <div class="summary-sub">答对 ${totalCorrect} 题</div>
      </div>
      <div class="card summary-card">
        <div class="summary-label">待消灭错题</div>
        <div class="summary-value" style="color:${appState.userState.wrongIds.length ? 'var(--danger)' : 'var(--text)'}">${appState.userState.wrongIds.length}</div>
        <div class="summary-sub">${appState.userState.wrongIds.length ? '点击左侧错题本集中攻克' : '目前没有积压错题'}</div>
      </div>
    </div>

    <div class="toolbar">
      <div class="pill-tabs">
        ${CATEGORIES.map((cat) => `
          <button class="pill-tab ${appState.homeFilter.category === cat ? 'active' : ''}" data-cat="${esc(cat)}">${esc(cat)}</button>
        `).join('')}
      </div>
      <div class="search-box">
        <span class="search-box-icon">🔍</span>
        <input class="input" id="home-search-input" placeholder="筛选本地题库..." value="${esc(appState.homeFilter.keyword)}" />
      </div>
    </div>

    ${filtered.length === 0 ? `
      <div class="card empty-state">
        <div class="empty-icon">📭</div>
        <div class="empty-title">没有匹配的本地题库</div>
        <p>你可以切换分类，或前往「联网检索」搜索并一键导入更多专业题库。</p>
        <button class="btn btn-primary" id="empty-go-online">前往联网检索</button>
      </div>
    ` : `
      <div class="bank-grid">
        ${filtered.map((bank) => {
          const st = getBankStats(bank.id, bank.questionCount);
          return `
            <div class="card bank-card">
              <div class="bank-card-top">
                <div>
                  <h3 class="bank-title">${esc(bank.title)}</h3>
                  <div class="bank-subtitle">${esc(bank.subtitle)}</div>
                </div>
                <span class="tag tag-primary">${esc(bank.category)}</span>
              </div>
              <p class="bank-desc">${esc(bank.description)}</p>
              <div class="bank-tags">
                <span class="tag">${bank.questionCount} 题</span>
                ${(bank.tags || []).slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
              </div>
              <div class="progress-wrap">
                <div class="progress-meta">
                  <span>已练 ${st.answered} / ${bank.questionCount} 题</span>
                  <span>${st.answered > 0 ? `正确率 ${st.acc}%` : '未开始'}</span>
                </div>
                <div class="progress-bar">
                  <div class="progress-fill" style="width:${st.pct}%"></div>
                </div>
              </div>
              <div class="bank-actions">
                <button class="btn btn-primary btn-sm" data-start-bank="${esc(bank.id)}" data-mode="sequential">顺序刷题</button>
                <button class="btn btn-sm" data-start-bank="${esc(bank.id)}" data-mode="random" title="打乱顺序练习">随机</button>
                <button class="btn btn-sm" data-start-bank="${esc(bank.id)}" data-mode="exam" title="限时模拟考试">模考</button>
                <button class="btn btn-sm" data-export-bank="${esc(bank.id)}" title="导出 JSON">导出</button>
                ${!bank.builtin ? `<button class="btn btn-danger-ghost btn-sm" data-delete-bank="${esc(bank.id)}" title="删除题库">删</button>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('home-go-online')?.addEventListener('click', () => setView('online'));
  document.getElementById('home-go-import')?.addEventListener('click', () => setView('import'));
  document.getElementById('empty-go-online')?.addEventListener('click', () => setView('online'));

  root.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.homeFilter.category = btn.dataset.cat;
      renderHome(root);
    });
  });

  const searchInput = document.getElementById('home-search-input');
  searchInput?.addEventListener('input', (e) => {
    appState.homeFilter.keyword = e.target.value;
    renderHome(root);
    const nextInput = document.getElementById('home-search-input');
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
    }
  });

  root.querySelectorAll('[data-start-bank]').forEach((btn) => {
    btn.addEventListener('click', () => {
      startPracticeSession({ bankId: btn.dataset.startBank, mode: btn.dataset.mode });
    });
  });

  root.querySelectorAll('[data-export-bank]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const bank = await ensureBankLoaded(btn.dataset.exportBank);
        downloadFile(`${bank.id}.json`, JSON.stringify(bank, null, 2), 'application/json');
        toast(`已导出《${bank.title}》`);
      } catch (err) {
        toast(err.message);
      }
    });
  });

  root.querySelectorAll('[data-delete-bank]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteBank;
      if (!confirm('确定删除该导入题库吗？')) return;
      try {
        await api.deleteBank(id);
        delete appState.bankCache[id];
        await refreshBanks();
        toast('题库已删除');
        renderHome(root);
      } catch (err) {
        toast(err.message);
      }
    });
  });
}

function renderPractice(root) {
  const p = appState.practice;
  if (!p) return setView('home');

  const item = p.items[p.index];
  const q = item.question;
  const key = `${item.bankId}::${q.id}`;
  const isFav = appState.userState.favoriteIds.includes(key);
  const ansState = p.sessionAnswers[p.index] || { selected: [], submitted: false, correct: false };
  const isExam = p.mode === 'exam';
  const showResult = p.reciteMode || (isExam ? p.examSubmitted : ansState.submitted);

  const modeName = {
    sequential: '顺序刷题',
    random: '随机刷题',
    exam: '模拟考试',
    review: '专项重练'
  }[p.mode] || '刷题';

  let examBannerHtml = '';
  if (isExam && p.examSubmitted) {
    const correctCount = Object.values(p.sessionAnswers).filter((v) => v.correct).length;
    const score = Math.round((correctCount / p.items.length) * 100);
    examBannerHtml = `
      <div class="card result-banner">
        <div style="font-size:13.5px;color:var(--text-muted);margin-bottom:6px;">模拟考试成绩单</div>
        <div class="result-score">${score} <span style="font-size:18px;font-weight:500;">分</span></div>
        <div style="margin-top:8px;color:var(--text-secondary);">
          共 ${p.items.length} 题 · 答对 <strong style="color:var(--success)">${correctCount}</strong> 题 · 答错 <strong style="color:var(--danger)">${p.items.length - correctCount}</strong> 题
        </div>
        <div style="margin-top:14px;display:flex;justify-content:center;gap:10px;">
          <button class="btn btn-primary btn-sm" id="exam-restart">再考一次</button>
          <button class="btn btn-sm" id="exam-back-home">返回题库列表</button>
        </div>
      </div>
    `;
  }

  root.innerHTML = `
    <div class="card practice-topbar">
      <div class="practice-title-group">
        <button class="btn btn-sm" id="practice-back">← 返回</button>
        <span class="tag tag-primary">${modeName}</span>
        <span class="practice-bank-name">${esc(p.title)}</span>
      </div>
      <div class="practice-controls">
        ${isExam && !p.examSubmitted ? `
          <span class="timer-pill" id="exam-timer">⏱ ${formatDuration(p.remainingSec)}</span>
          <button class="btn btn-primary btn-sm" id="btn-submit-exam">交卷判分</button>
        ` : ''}
        ${!isExam ? `
          <button class="btn btn-sm ${p.reciteMode ? 'btn-soft' : ''}" id="btn-toggle-recite">
            ${p.reciteMode ? '📖 背题模式：开' : '📖 背题模式'}
          </button>
        ` : ''}
        <button class="btn btn-sm ${isFav ? 'btn-soft' : ''}" id="btn-toggle-fav">
          ${isFav ? '⭐ 已收藏' : '☆ 收藏'}
        </button>
      </div>
    </div>

    ${examBannerHtml}

    <div class="practice-layout">
      <div class="card question-card">
        <div class="question-meta">
          <div class="question-meta-left">
            <span class="q-index">第 ${p.index + 1} / ${p.items.length} 题</span>
            <span class="tag tag-primary">${typeLabel(q.type)}</span>
            <span class="tag">${esc(q.tag || '综合')}</span>
            <span class="tag ${q.difficulty === '困难' ? 'tag-danger' : q.difficulty === '简单' ? 'tag-success' : 'tag-warning'}">${esc(q.difficulty || '中等')}</span>
          </div>
          ${item.bankTitle && p.bankId === 'mixed' ? `<span class="tag">${esc(item.bankTitle)}</span>` : ''}
        </div>

        <div class="question-stem">${esc(q.stem)}</div>

        <div class="options-list">
          ${q.options.map((opt) => {
            const selected = ansState.selected.includes(opt.key);
            const isAnswer = q.answer.includes(opt.key);
            let cls = 'option-item';
            if (showResult) {
              if (isAnswer) cls += ' is-correct';
              else if (selected && !isAnswer) cls += ' is-wrong';
            } else if (selected) {
              cls += ' selected';
            }
            return `
              <button class="${cls}" data-opt-key="${esc(opt.key)}" ${showResult && !p.reciteMode ? 'disabled' : ''}>
                <span class="option-key">${esc(opt.key)}</span>
                <span class="option-text">${esc(opt.text)}</span>
              </button>
            `;
          }).join('')}
        </div>

        <div class="question-action-bar">
          <div style="display:flex;gap:8px;align-items:center;">
            <button class="btn" id="btn-prev" ${p.index === 0 ? 'disabled' : ''}>← 上一题</button>
            ${!showResult && !isExam && q.type === 'multiple' ? `
              <button class="btn btn-primary" id="btn-confirm-multi">确认提交</button>
            ` : ''}
            <button class="btn ${showResult ? 'btn-primary' : ''}" id="btn-next" ${p.index === p.items.length - 1 ? 'disabled' : ''}>下一题 →</button>
          </div>
          <span class="shortcut-hint">快捷键：A-D 选选项 · Enter 确认/下题 · ←/→ 切题 · S 收藏</span>
        </div>

        ${showResult ? `
          <div class="explanation-box ${!p.reciteMode && ansState.submitted ? (ansState.correct ? 'exp-correct' : 'exp-wrong') : ''}">
            <div class="explanation-header">
              <span>
                ${p.reciteMode
                  ? `参考答案：${q.answer.join('、')}`
                  : ansState.correct
                    ? `✓ 回答正确！答案：${q.answer.join('、')}`
                    : `✕ 回答错误（你的选择：${ansState.selected.join('、') || '未作答'}，正确答案：${q.answer.join('、')}）`
                }
              </span>
              ${appState.userState.wrongIds.includes(key) ? `
                <button class="btn btn-sm" id="btn-master-wrong">✓ 已掌握，移出错题本</button>
              ` : ''}
            </div>
            <div class="explanation-body">${esc(q.explanation || '暂无解析')}</div>
            ${q.source ? `<div class="explanation-source">来源：${esc(q.source)}</div>` : ''}
          </div>
        ` : ''}
      </div>

      <!-- Answer Sheet -->
      <aside class="card sheet-card">
        <div class="sheet-title">
          <span>答题卡</span>
          <span style="font-size:12.5px;color:var(--text-muted);font-weight:500;">
            ${Object.values(p.sessionAnswers).filter((v) => v.selected && v.selected.length > 0).length} / ${p.items.length}
          </span>
        </div>
        <div class="sheet-grid">
          ${p.items.map((_, idx) => {
            const st = p.sessionAnswers[idx];
            let cls = 'sheet-num';
            if (idx === p.index) cls += ' current';
            if (st && st.submitted && (!isExam || p.examSubmitted)) {
              cls += st.correct ? ' correct' : ' wrong';
            } else if (st && st.selected && st.selected.length > 0) {
              cls += ' answered';
            }
            return `<button class="${cls}" data-jump-idx="${idx}">${idx + 1}</button>`;
          }).join('')}
        </div>
        <div class="sheet-legend">
          <span><i class="legend-dot" style="background:var(--success)"></i>正确</span>
          <span><i class="legend-dot" style="background:var(--danger)"></i>错误</span>
          <span><i class="legend-dot" style="background:var(--primary)"></i>已选</span>
        </div>
      </aside>
    </div>
  `;

  document.getElementById('practice-back')?.addEventListener('click', () => setView('home'));
  document.getElementById('exam-back-home')?.addEventListener('click', () => setView('home'));
  document.getElementById('exam-restart')?.addEventListener('click', () => {
    startPracticeSession({ bankId: p.bankId, mode: 'exam' });
  });

  document.getElementById('btn-toggle-recite')?.addEventListener('click', () => {
    p.reciteMode = !p.reciteMode;
    renderPractice(root);
  });

  document.getElementById('btn-toggle-fav')?.addEventListener('click', async () => {
    const { state, favorited } = await api.toggleFavorite(item.bankId, q.id);
    appState.userState = state;
    updateBadges();
    toast(favorited ? '已加入收藏夹' : '已取消收藏');
    renderPractice(root);
  });

  document.getElementById('btn-submit-exam')?.addEventListener('click', () => {
    const answeredCount = Object.values(p.sessionAnswers).filter((v) => v.selected && v.selected.length > 0).length;
    if (answeredCount < p.items.length) {
      if (!confirm(`还有 ${p.items.length - answeredCount} 题未作答，确定现在交卷吗？`)) return;
    }
    submitExam();
  });

  document.getElementById('btn-prev')?.addEventListener('click', () => {
    if (p.index > 0) {
      p.index--;
      renderPractice(root);
    }
  });

  document.getElementById('btn-next')?.addEventListener('click', () => {
    if (p.index < p.items.length - 1) {
      p.index++;
      renderPractice(root);
    }
  });

  document.getElementById('btn-confirm-multi')?.addEventListener('click', () => submitCurrentAnswer());

  document.getElementById('btn-master-wrong')?.addEventListener('click', async () => {
    const { state } = await api.removeWrong(key);
    appState.userState = state;
    updateBadges();
    toast('已移出错题本');
    renderPractice(root);
  });

  root.querySelectorAll('[data-opt-key]').forEach((btn) => {
    btn.addEventListener('click', () => handleOptionSelect(btn.dataset.optKey));
  });

  root.querySelectorAll('[data-jump-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      p.index = Number(btn.dataset.jumpIdx);
      renderPractice(root);
    });
  });
}

function handleOptionSelect(optKey) {
  const p = appState.practice;
  if (!p) return;
  const isExam = p.mode === 'exam';
  const cur = p.sessionAnswers[p.index] || { selected: [], submitted: false, correct: false };
  if ((isExam && p.examSubmitted) || (!isExam && cur.submitted)) return;

  const q = p.items[p.index].question;
  if (q.type === 'multiple') {
    const exists = cur.selected.includes(optKey);
    cur.selected = exists
      ? cur.selected.filter((k) => k !== optKey)
      : [...cur.selected, optKey].sort();
    p.sessionAnswers[p.index] = cur;
    render();
  } else {
    cur.selected = [optKey];
    p.sessionAnswers[p.index] = cur;
    if (isExam) {
      render();
    } else {
      submitCurrentAnswer();
    }
  }
}

// ---------- Online Search View ----------

async function runOnlineSearch() {
  appState.onlineState.loading = true;
  render();
  try {
    const data = await api.onlineSearch(appState.onlineState.keyword, appState.onlineState.category);
    appState.onlineState.results = data;
  } catch (err) {
    toast(`联网检索失败：${err.message}`);
  } finally {
    appState.onlineState.loading = false;
    render();
  }
}

function renderOnline(root) {
  const st = appState.onlineState;
  if (!st.results && !st.loading) {
    runOnlineSearch();
    return;
  }

  const res = st.results || { curatedPacks: [], githubRepos: [], livePack: null, networkStatus: {} };
  const hotTags = ['软考', '公考', '法考', 'PMP', '网络工程师', '行政执法', '计算机'];

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">联网检索题库</h1>
        <p class="page-desc">搜索云端精选专业题包、实时检索 GitHub 开源题库，或直接输入网页链接抓取解析题目</p>
      </div>
    </div>

    <div class="card search-hero">
      <div class="search-row">
        <input class="input" id="online-q" placeholder="输入考试或专业关键词，如：软考、公考、法考、PMP、数据结构..." value="${esc(st.keyword)}" />
        <select class="select" id="online-cat" style="width:150px;">
          ${CATEGORIES.map((c) => `<option value="${esc(c)}" ${st.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <button class="btn btn-primary" id="online-search-btn" ${st.loading ? 'disabled' : ''}>
          ${st.loading ? '检索中...' : '🔍 联网检索'}
        </button>
      </div>
      <div class="hot-keywords">
        <span>热门检索：</span>
        ${hotTags.map((t) => `<button class="hot-chip" data-hot="${esc(t)}">${esc(t)}</button>`).join('')}
      </div>
    </div>

    <!-- Direct URL Import -->
    <div class="card search-hero" style="padding:16px 20px;">
      <div style="font-weight:700;font-size:14.5px;margin-bottom:8px;">🔗 通过网页链接直接抓取题库（支持 GitHub / JSON / CSV / Markdown / TXT）</div>
      <div class="search-row">
        <input class="input" id="online-url-input" placeholder="粘贴题库文件链接，例如 https://raw.githubusercontent.com/.../questions.json 或 .md" value="${esc(st.urlInput)}" />
        <button class="btn btn-soft" id="online-url-btn" ${st.urlLoading ? 'disabled' : ''}>
          ${st.urlLoading ? '抓取解析中...' : '抓取并预览'}
        </button>
      </div>
    </div>

    <!-- Curated Cloud Packs -->
    <div class="section-heading">
      <span>☁️ 云端精选专业题库包（${res.curatedPacks.length}）</span>
      <span style="font-size:12.5px;font-weight:400;color:var(--text-muted);">专业校对 · 含详细解析 · 一键导入即可刷题</span>
    </div>

    ${res.curatedPacks.length === 0 ? `
      <div class="card empty-state" style="padding:28px;">
        <div>云端精选库中暂无匹配“${esc(st.keyword)}”的题包，可查看下方 GitHub 实时开源检索结果。</div>
      </div>
    ` : `
      <div class="bank-grid">
        ${res.curatedPacks.map((pack) => `
          <div class="card bank-card">
            <div class="bank-card-top">
              <div>
                <h3 class="bank-title">${esc(pack.title)}</h3>
                <div class="bank-subtitle">${esc(pack.subtitle || '')}</div>
              </div>
              <span class="tag tag-primary">${esc(pack.category)}</span>
            </div>
            <p class="bank-desc">${esc(pack.description)}</p>
            <div class="bank-tags">
              <span class="tag">${pack.questionCount} 题</span>
              ${(pack.tags || []).slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
            </div>
            <div class="bank-actions">
              <button class="btn btn-sm" data-preview-curated="${esc(pack.id)}">预览样题</button>
              <button class="btn ${pack.installed ? '' : 'btn-primary'} btn-sm" data-install-curated="${esc(pack.id)}" ${pack.installed ? 'disabled' : ''}>
                ${pack.installed ? '✓ 已在我的题库' : '⬇ 一键导入'}
              </button>
            </div>
          </div>
        `).join('')}
      </div>
    `}

    <!-- Live API Pack (OpenTDB) -->
    ${res.livePack ? `
      <div class="section-heading">
        <span>⚡ 实时在线题库源</span>
      </div>
      <div class="card repo-item">
        <div>
          <div style="font-weight:700;font-size:15px;">${esc(res.livePack.title)}</div>
          <div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${esc(res.livePack.description)}</div>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-install-live">⬇ 一键导入 (${res.livePack.questionCount}题)</button>
      </div>
    ` : ''}

    <!-- GitHub Open Source Search -->
    <div class="section-heading">
      <span>🐙 GitHub 开源题库实时检索</span>
      <span class="tag">${esc(res.networkStatus?.githubNote || '等待检索')}</span>
    </div>

    ${res.githubRepos && res.githubRepos.length > 0 ? `
      <div class="repo-list">
        ${res.githubRepos.map((repo) => `
          <div class="card repo-item">
            <div style="flex:1;min-width:240px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <a href="${esc(repo.url)}" target="_blank" rel="noopener noreferrer" style="font-weight:700;color:var(--primary);text-decoration:none;">
                  ${esc(repo.title)}
                </a>
                <span class="tag">★ ${repo.stars}</span>
                <span class="tag">${esc(repo.language)}</span>
              </div>
              <div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${esc(repo.description)}</div>
            </div>
            <div style="display:flex;gap:8px;">
              <a class="btn btn-sm" href="${esc(repo.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">查看仓库 ↗</a>
            </div>
          </div>
        `).join('')}
      </div>
    ` : `
      <div class="card empty-state" style="padding:24px;">
        <div style="font-size:14px;">${st.keyword ? '未检索到相关 GitHub 公开仓库，或当前处于离线/限流状态。你仍可使用上方云端精选题包与链接抓取功能。' : '在上方输入关键词（如「软考」「公考」「法考」）点击「联网检索」，即可实时搜索全网开源题库仓库。'}</div>
      </div>
    `}
  `;

  const triggerSearch = () => {
    st.keyword = document.getElementById('online-q').value.trim();
    st.category = document.getElementById('online-cat').value;
    runOnlineSearch();
  };

  document.getElementById('online-search-btn')?.addEventListener('click', triggerSearch);
  document.getElementById('online-q')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') triggerSearch();
  });
  document.getElementById('online-cat')?.addEventListener('change', triggerSearch);

  root.querySelectorAll('[data-hot]').forEach((chip) => {
    chip.addEventListener('click', () => {
      st.keyword = chip.dataset.hot;
      st.category = '全部';
      runOnlineSearch();
    });
  });

  // Preview curated pack
  root.querySelectorAll('[data-preview-curated]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pack = res.curatedPacks.find((p) => p.id === btn.dataset.previewCurated);
      if (!pack) return;
      const body = (pack.sampleQuestions || []).map((q, i) => `
        <div class="preview-item">
          <div class="preview-stem">${i + 1}. ${esc(q.stem)}</div>
          <div style="font-size:13px;color:var(--text-secondary);margin-bottom:6px;">
            ${q.options.map((o) => `<div>${esc(o.key)}. ${esc(o.text)}</div>`).join('')}
          </div>
          <div class="preview-meta">答案：<strong>${esc(q.answer.join('、'))}</strong> · 考点：${esc(q.tag)}</div>
        </div>
      `).join('');
      openModal(
        `样题预览 · ${pack.title}`,
        body,
        `<button class="btn" id="m-close">关闭</button>
         ${!pack.installed ? `<button class="btn btn-primary" id="m-install">一键导入我的题库</button>` : ''}`
      );
      document.getElementById('m-close')?.addEventListener('click', closeModal);
      document.getElementById('m-install')?.addEventListener('click', async () => {
        closeModal();
        await installCuratedPack(pack.id);
      });
    });
  });

  root.querySelectorAll('[data-install-curated]').forEach((btn) => {
    btn.addEventListener('click', () => installCuratedPack(btn.dataset.installCurated));
  });

  document.getElementById('btn-install-live')?.addEventListener('click', async () => {
    if (!res.livePack) return;
    try {
      await api.importBank({
        title: res.livePack.title,
        category: res.livePack.category,
        description: res.livePack.description,
        tags: res.livePack.tags,
        source: 'OpenTDB 实时联网检索',
        questions: res.livePack.questions
      });
      await refreshBanks();
      toast('实时在线题包已导入「我的题库」！');
    } catch (err) {
      toast(err.message);
    }
  });

  // URL Fetch
  document.getElementById('online-url-btn')?.addEventListener('click', async () => {
    const url = document.getElementById('online-url-input').value.trim();
    st.urlInput = url;
    if (!url) return toast('请先输入题库网页链接');
    st.urlLoading = true;
    renderOnline(root);
    try {
      const data = await api.fetchUrl(url);
      st.urlLoading = false;
      renderOnline(root);
      const previewHtml = `
        <p style="margin-top:0;font-size:13.5px;color:var(--text-secondary);">成功解析出 <strong>${data.count}</strong> 道有效题目（仅展示前 5 道预览）：</p>
        ${data.questions.slice(0, 5).map((q, i) => `
          <div class="preview-item">
            <div class="preview-stem">${i + 1}. ${esc(q.stem)}</div>
            <div class="preview-meta">答案：${esc(q.answer.join('、'))} · 选项数：${q.options.length}</div>
          </div>
        `).join('')}
        <div class="form-group" style="margin-top:14px;">
          <label class="form-label">为导入的题库命名</label>
          <input class="input" id="url-bank-title" value="网络抓取题库 (${new Date().toLocaleDateString()})" />
        </div>
      `;
      openModal(
        '联网抓取解析成功',
        previewHtml,
        `<button class="btn" id="m-cancel">取消</button>
         <button class="btn btn-primary" id="m-confirm-url">确认导入 (${data.count}题)</button>`
      );
      document.getElementById('m-cancel')?.addEventListener('click', closeModal);
      document.getElementById('m-confirm-url')?.addEventListener('click', async () => {
        const title = document.getElementById('url-bank-title').value.trim() || '网络抓取题库';
        await api.importBank({
          title,
          category: '其他专业',
          description: `从链接抓取导入：${data.url}`,
          source: data.url,
          questions: data.questions
        });
        closeModal();
        await refreshBanks();
        toast(`成功导入《${title}》（${data.count} 题）`);
        setView('home');
      });
    } catch (err) {
      st.urlLoading = false;
      renderOnline(root);
      toast(err.message);
    }
  });
}

async function installCuratedPack(id) {
  try {
    const { bank } = await api.installCurated(id);
    await refreshBanks();
    toast(`已成功导入《${bank.title}》！`);
    runOnlineSearch();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- Local Import View ----------

const SAMPLE_IMPORT_TEXT = `1. 在计算机网络 OSI 七层参考模型中，负责提供端到端可靠传输服务的是（ ）。
A. 物理层
B. 网络层
C. 传输层
D. 应用层
答案：C
解析：传输层（第4层）通过 TCP 等协议实现端到端（进程到进程）的可靠数据传输、流量控制与差错恢复。
考点：计算机网络

2. 【多选】根据《民法典》，下列属于民事法律行为有效应当具备的条件有（ ）。
A. 行为人具有相应的民事行为能力
B. 意思表示真实
C. 不违反法律、行政法规的强制性规定，不违背公序良俗
D. 必须经过公证机关公证
答案：ABC
解析：根据《民法典》第143条，民事法律行为有效具备三个要件（A、B、C），一般民事法律行为无需公证。
考点：民法典总则`;

function renderImport(root) {
  const st = appState.importState;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">导入题库</h1>
        <p class="page-desc">支持上传 JSON、CSV、TXT、Markdown 文件，或直接粘贴试题文本自动识别题干、选项、答案与解析</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-sm" id="dl-tpl-txt">下载 TXT 模板</button>
        <button class="btn btn-sm" id="dl-tpl-csv">下载 CSV 模板</button>
        <button class="btn btn-sm" id="dl-tpl-json">下载 JSON 模板</button>
      </div>
    </div>

    <div class="import-grid">
      <div class="card import-panel">
        <div class="dropzone" id="import-dropzone">
          <div style="font-size:26px;margin-bottom:6px;">📄</div>
          <div style="font-weight:600;margin-bottom:4px;">点击选择文件，或拖拽题库文件到此处</div>
          <div style="font-size:12.5px;color:var(--text-muted);">支持 .json / .csv / .txt / .md 格式</div>
          <input type="file" id="import-file-input" accept=".json,.csv,.txt,.md" hidden />
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label">题库名称 *</label>
            <input class="input" id="imp-title" placeholder="例如：2025 软考高项冲刺题库" value="${esc(st.title)}" />
          </div>
          <div class="form-group">
            <label class="form-label">所属分类</label>
            <select class="select" id="imp-cat">
              ${CATEGORIES.filter((c) => c !== '全部').map((c) => `<option value="${esc(c)}" ${st.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="form-group">
          <label class="form-label">题库简介（选填）</label>
          <input class="input" id="imp-desc" placeholder="一句话说明题库内容或来源" value="${esc(st.description)}" />
        </div>

        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <label class="form-label" style="margin:0;">题目内容（支持直接粘贴）</label>
            <button class="btn btn-sm" id="btn-fill-sample">填入示例题目</button>
          </div>
          <textarea class="textarea" id="imp-text" placeholder="直接粘贴题目文本、CSV 或 JSON 内容...&#10;&#10;文本格式示例：&#10;1. 题目内容...&#10;A. 选项一&#10;B. 选项二&#10;C. 选项三&#10;D. 选项四&#10;答案：A&#10;解析：解析说明...">${esc(st.rawText)}</textarea>
        </div>

        <div style="display:flex;gap:10px;">
          <button class="btn" id="btn-preview-parse">🔍 智能识别预览</button>
          <button class="btn btn-primary" id="btn-do-import" style="flex:1;">✓ 确认导入并开始刷题</button>
        </div>
      </div>

      <div class="card import-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h3 style="margin:0;font-size:15.5px;">解析预览</h3>
          <span class="tag ${st.previewQuestions.length ? 'tag-success' : ''}">
            已识别 ${st.previewQuestions.length} 题
          </span>
        </div>

        ${st.previewQuestions.length === 0 ? `
          <div class="empty-state" style="padding:36px 12px;">
            <div class="empty-icon">✨</div>
            <div class="empty-title">等待解析题目</div>
            <p style="font-size:13px;">上传文件或粘贴题目后，点击「智能识别预览」即可检查解析结果，支持单选、多选与判断题自动识别。</p>
          </div>
        ` : `
          <div style="max-height:460px;overflow-y:auto;">
            ${st.previewQuestions.map((q, i) => `
              <div class="preview-item">
                <div class="preview-stem">${i + 1}. [${typeLabel(q.type)}] ${esc(q.stem)}</div>
                <div style="font-size:13px;color:var(--text-secondary);margin-bottom:6px;">
                  ${q.options.map((o) => `<div>${esc(o.key)}. ${esc(o.text)}</div>`).join('')}
                </div>
                <div class="preview-meta">答案：<strong style="color:var(--success)">${esc(q.answer.join('、'))}</strong> · 考点：${esc(q.tag)}</div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </div>
  `;

  const syncFields = () => {
    st.title = document.getElementById('imp-title').value;
    st.category = document.getElementById('imp-cat').value;
    st.description = document.getElementById('imp-desc').value;
    st.rawText = document.getElementById('imp-text').value;
  };

  const handleFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
      st.rawText = String(e.target.result || '');
      if (!st.title) st.title = file.name.replace(/\.[^.]+$/, '');
      const ext = file.name.split('.').pop().toLowerCase();
      st.format = ['json', 'csv'].includes(ext) ? ext : 'auto';
      try {
        const res = await api.parsePreview(st.rawText, st.format);
        st.previewQuestions = res.questions;
        toast(`已读取文件，识别出 ${res.count} 道题目`);
      } catch (err) {
        toast(err.message);
      }
      renderImport(root);
    };
    reader.readAsText(file, 'utf-8');
  };

  const dropzone = document.getElementById('import-dropzone');
  const fileInput = document.getElementById('import-file-input');
  dropzone?.addEventListener('click', () => fileInput.click());
  fileInput?.addEventListener('change', (e) => handleFile(e.target.files[0]));
  dropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    handleFile(e.dataTransfer.files[0]);
  });

  document.getElementById('btn-fill-sample')?.addEventListener('click', async () => {
    st.title = st.title || '示例自定义题库';
    st.rawText = SAMPLE_IMPORT_TEXT;
    st.format = 'auto';
    const res = await api.parsePreview(st.rawText, 'auto');
    st.previewQuestions = res.questions;
    renderImport(root);
  });

  document.getElementById('btn-preview-parse')?.addEventListener('click', async () => {
    syncFields();
    if (!st.rawText.trim()) return toast('请先上传文件或粘贴题目内容');
    try {
      const res = await api.parsePreview(st.rawText, 'auto');
      st.previewQuestions = res.questions;
      toast(res.count > 0 ? `成功识别 ${res.count} 道题目` : '未识别出题目，请对照模板检查格式');
      renderImport(root);
    } catch (err) {
      toast(err.message);
    }
  });

  document.getElementById('btn-do-import')?.addEventListener('click', async () => {
    syncFields();
    if (!st.title.trim()) return toast('请输入题库名称');
    if (!st.rawText.trim()) return toast('请提供题目内容');
    try {
      const { bank } = await api.importBank({
        title: st.title.trim(),
        category: st.category,
        description: st.description.trim() || '本地自定义导入题库',
        content: st.rawText,
        format: 'auto'
      });
      await refreshBanks();
      appState.importState = { title: '', category: '软考与IT', description: '', rawText: '', previewQuestions: [], format: 'auto' };
      toast(`导入成功！共 ${bank.questions.length} 题`);
      startPracticeSession({ bankId: bank.id, mode: 'sequential' });
    } catch (err) {
      toast(err.message);
    }
  });

  // Template downloads
  document.getElementById('dl-tpl-txt')?.addEventListener('click', () => {
    downloadFile('刷题宝导入模板.txt', SAMPLE_IMPORT_TEXT, 'text/plain');
  });
  document.getElementById('dl-tpl-csv')?.addEventListener('click', () => {
    const csv = '题干,选项A,选项B,选项C,选项D,答案,解析,考点,题型\n"HTTP状态码404表示什么？","服务器内部错误","未找到资源","永久重定向","无权限访问","B","404 Not Found表示请求的资源不存在","计算机网络","单选"\n';
    downloadFile('刷题宝导入模板.csv', '\uFEFF' + csv, 'text/csv');
  });
  document.getElementById('dl-tpl-json')?.addEventListener('click', () => {
    const tpl = {
      title: '示例JSON题库',
      category: '软考与IT',
      questions: [
        {
          type: 'single',
          stem: 'CAP 定理中的 P 代表什么？',
          options: [
            { key: 'A', text: '性能（Performance）' },
            { key: 'B', text: '分区容错性（Partition Tolerance）' },
            { key: 'C', text: '持久性（Persistence）' },
            { key: 'D', text: '并行性（Parallelism）' }
          ],
          answer: ['B'],
          explanation: 'CAP 分别指 Consistency、Availability、Partition Tolerance。',
          tag: '分布式系统'
        }
      ]
    };
    downloadFile('刷题宝导入模板.json', JSON.stringify(tpl, null, 2), 'application/json');
  });
}

// ---------- Wrong Book & Favorites View ----------

async function renderCollection(root, kind) {
  await ensureAllBanksLoaded();
  const isWrong = kind === 'wrong';
  const ids = isWrong ? appState.userState.wrongIds : appState.userState.favoriteIds;

  const items = [];
  for (const key of ids) {
    const [bankId, qId] = key.split('::');
    const bank = appState.bankCache[bankId];
    if (!bank) continue;
    const question = bank.questions.find((q) => q.id === qId);
    if (question) items.push({ key, bankId, bankTitle: bank.title, question });
  }

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${isWrong ? '错题本' : '收藏夹'}</h1>
        <p class="page-desc">${isWrong ? '自动汇总刷题与模考中的错题，针对薄弱考点反复巩固' : '随时复习你收藏的重点好题与高频母题'}</p>
      </div>
      ${items.length > 0 ? `
        <button class="btn btn-primary" id="col-start-practice">
          ▶ ${isWrong ? `开始错题重练 (${items.length}题)` : `刷收藏题 (${items.length}题)`}
        </button>
      ` : ''}
    </div>

    ${items.length === 0 ? `
      <div class="card empty-state">
        <div class="empty-icon">${isWrong ? '🎉' : '⭐'}</div>
        <div class="empty-title">${isWrong ? '错题本空空如也' : '还没有收藏题目'}</div>
        <p>${isWrong ? '刷题时做错的题目会自动收录到这里。' : '刷题过程中点击右上角「☆ 收藏」即可把好题收入囊中。'}</p>
        <button class="btn btn-primary" id="col-go-home">去题库刷题</button>
      </div>
    ` : `
      <div class="q-list">
        ${items.map((item, idx) => `
          <div class="card q-list-item">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span class="q-index">#${idx + 1}</span>
                <span class="tag tag-primary">${esc(item.bankTitle)}</span>
                <span class="tag">${esc(item.question.tag || '综合')}</span>
              </div>
              ${isWrong
                ? `<button class="btn btn-sm" data-remove-wrong="${esc(item.key)}">✓ 已掌握移出</button>`
                : `<button class="btn btn-sm" data-unfav-bank="${esc(item.bankId)}" data-unfav-q="${esc(item.question.id)}">取消收藏</button>`
              }
            </div>
            <div style="font-weight:600;margin-bottom:10px;white-space:pre-line;">${esc(item.question.stem)}</div>
            <div style="font-size:13.5px;color:var(--text-secondary);margin-bottom:10px;display:flex;flex-direction:column;gap:4px;">
              ${item.question.options.map((o) => `
                <div style="${item.question.answer.includes(o.key) ? 'color:var(--success);font-weight:600;' : ''}">
                  ${esc(o.key)}. ${esc(o.text)}
                </div>
              `).join('')}
            </div>
            <div style="font-size:13.5px;background:var(--surface-subtle);padding:10px 14px;border-radius:8px;color:var(--text-secondary);">
              <strong>答案：${esc(item.question.answer.join('、'))}</strong>　${esc(item.question.explanation)}
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;

  document.getElementById('col-go-home')?.addEventListener('click', () => setView('home'));
  document.getElementById('col-start-practice')?.addEventListener('click', () => {
    startPracticeSession({
      mode: 'review',
      customTitle: isWrong ? '错题本专项重练' : '收藏夹专项复习',
      customItems: items
    });
  });

  root.querySelectorAll('[data-remove-wrong]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { state } = await api.removeWrong(btn.dataset.removeWrong);
      appState.userState = state;
      updateBadges();
      toast('已移出错题本');
      renderCollection(root, 'wrong');
    });
  });

  root.querySelectorAll('[data-unfav-bank]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { state } = await api.toggleFavorite(btn.dataset.unfavBank, btn.dataset.unfavQ);
      appState.userState = state;
      updateBadges();
      toast('已取消收藏');
      renderCollection(root, 'favorites');
    });
  });
}

// ---------- Stats View ----------

function renderStats(root) {
  const answers = Object.values(appState.userState.answers);
  const totalAnswered = answers.length;
  const totalCorrect = answers.filter((a) => a.correct).length;
  const acc = totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) : 0;
  const todayKey = new Date().toISOString().slice(0, 10);
  const todayCount = appState.userState.dailyLog[todayKey] || 0;
  const activeDays = Object.keys(appState.userState.dailyLog).length;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">学习统计</h1>
        <p class="page-desc">追踪各专业题库的刷题进度、正确率与模拟考试成绩</p>
      </div>
    </div>

    <div class="summary-strip">
      <div class="card summary-card">
        <div class="summary-label">今日刷题</div>
        <div class="summary-value">${todayCount}</div>
        <div class="summary-sub">累计学习 ${activeDays} 天</div>
      </div>
      <div class="card summary-card">
        <div class="summary-label">累计作答</div>
        <div class="summary-value">${totalAnswered}</div>
        <div class="summary-sub">正确 ${totalCorrect} 题</div>
      </div>
      <div class="card summary-card">
        <div class="summary-label">总正确率</div>
        <div class="summary-value" style="color:var(--success)">${acc}%</div>
        <div class="summary-sub">持续刷题稳步提升</div>
      </div>
      <div class="card summary-card">
        <div class="summary-label">模拟考试次数</div>
        <div class="summary-value">${appState.userState.examHistory.length}</div>
        <div class="summary-sub">最近 50 条记录</div>
      </div>
    </div>

    <div class="section-heading"><span>各题库掌握进度</span></div>
    <div class="card" style="padding:18px 20px;">
      ${appState.banks.map((b) => {
        const st = getBankStats(b.id, b.questionCount);
        return `
          <div style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
            <div style="flex:1;min-width:220px;">
              <div style="font-weight:600;font-size:14.5px;">${esc(b.title)}</div>
              <div class="progress-bar" style="margin-top:6px;">
                <div class="progress-fill" style="width:${st.pct}%"></div>
              </div>
            </div>
            <div style="font-size:13px;color:var(--text-secondary);min-width:150px;text-align:right;">
              已练 ${st.answered}/${b.questionCount} · 正确率 ${st.acc}%
            </div>
            ${st.answered > 0 ? `<button class="btn btn-sm" data-reset-bank="${esc(b.id)}">重置进度</button>` : ''}
          </div>
        `;
      }).join('')}
    </div>

    <div class="section-heading"><span>最近模拟考试记录</span></div>
    ${appState.userState.examHistory.length === 0 ? `
      <div class="card empty-state" style="padding:30px;">
        <div>还没有模拟考试记录，去题库点击「模考」体验限时测验吧！</div>
      </div>
    ` : `
      <div class="repo-list">
        ${appState.userState.examHistory.map((rec) => `
          <div class="card repo-item">
            <div>
              <div style="font-weight:700;">${esc(rec.bankTitle)}</div>
              <div style="font-size:12.5px;color:var(--text-muted);margin-top:2px;">
                ${new Date(rec.finishedAt).toLocaleString()} · 用时 ${formatDuration(rec.durationSec)}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:12px;">
              <span class="tag">${rec.correctCount} / ${rec.totalCount} 正确</span>
              <span style="font-size:20px;font-weight:800;color:${rec.score >= 60 ? 'var(--success)' : 'var(--danger)'}">${rec.score} 分</span>
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;

  root.querySelectorAll('[data-reset-bank]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确定清空该题库的刷题进度吗？（错题本和收藏夹将保留）')) return;
      const { state } = await api.resetBankProgress(btn.dataset.resetBank);
      appState.userState = state;
      toast('已重置进度');
      renderStats(root);
    });
  });
}

// ---------- File Download Helper ----------

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- Keyboard Shortcuts ----------

document.addEventListener('keydown', (e) => {
  if (appState.view !== 'practice' || !appState.practice) return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

  const p = appState.practice;
  const q = p.items[p.index].question;
  const key = e.key.toUpperCase();

  const keyMap = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', A: 'A', B: 'B', C: 'C', D: 'D' };
  if (keyMap[key]) {
    const targetKey = keyMap[key];
    if (q.options.some((o) => o.key === targetKey)) {
      e.preventDefault();
      handleOptionSelect(targetKey);
    }
    return;
  }

  if (e.key === 'ArrowLeft' && p.index > 0) {
    e.preventDefault();
    p.index--;
    render();
  } else if (e.key === 'ArrowRight' && p.index < p.items.length - 1) {
    e.preventDefault();
    p.index++;
    render();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const cur = p.sessionAnswers[p.index];
    if (p.mode !== 'exam' && q.type === 'multiple' && cur && !cur.submitted && cur.selected.length > 0) {
      submitCurrentAnswer();
    } else if (p.index < p.items.length - 1) {
      p.index++;
      render();
    }
  } else if (key === 'S') {
    e.preventDefault();
    document.getElementById('btn-toggle-fav')?.click();
  } else if (e.key === ' ') {
    if (p.mode !== 'exam') {
      e.preventDefault();
      p.reciteMode = !p.reciteMode;
      render();
    }
  }
});

// ---------- Bootstrap ----------

async function refreshBanks() {
  const { banks } = await api.getBanks();
  appState.banks = banks;
  updateBadges();
}

async function init() {
  // Sidebar nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  // Mobile menu
  document.getElementById('menu-toggle')?.addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  // Modal close
  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  // Theme & font preferences
  document.querySelectorAll('[data-theme-set]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const theme = btn.dataset.themeSet;
      appState.userState.settings.theme = theme;
      applyPreferences();
      api.updateSettings({ theme }).catch(() => {});
    });
  });

  document.querySelectorAll('[data-font-set]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fontSize = btn.dataset.fontSet;
      appState.userState.settings.fontSize = fontSize;
      applyPreferences();
      api.updateSettings({ fontSize }).catch(() => {});
    });
  });

  try {
    const [{ banks }, { state }] = await Promise.all([api.getBanks(), api.getState()]);
    appState.banks = banks;
    appState.userState = state;
    applyPreferences();
    updateBadges();
    render();
  } catch (err) {
    document.getElementById('view-root').innerHTML = `
      <div class="card empty-state">
        <div class="empty-icon">⚠️</div>
        <div class="empty-title">无法连接到本地服务</div>
        <p>${esc(err.message)}</p>
      </div>
    `;
  }
}

init();

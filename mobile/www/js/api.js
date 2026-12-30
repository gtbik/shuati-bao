import { SEED_BANKS, ONLINE_CATALOG } from './seed-data.js';

const STORAGE_BANKS_KEY = 'shuatibao_custom_banks_v1';
const STORAGE_STATE_KEY = 'shuatibao_user_state_v1';

// ---------- Native Networking Bridge (Android / iOS / Browser fallback) ----------

let reqSeq = 1;
const pendingIosCallbacks = new Map();

window.__onNativeNetResponse = function (id, ok, status, text, error) {
  const cb = pendingIosCallbacks.get(id);
  if (!cb) return;
  pendingIosCallbacks.delete(id);
  if (ok) cb.resolve({ ok: status >= 200 && status < 300, status, text });
  else cb.reject(new Error(error || `网络请求失败 (${status})`));
};

async function nativeFetchText(url) {
  // 0. Windows Desktop (Go embedded local HTTP proxy, bypasses CORS natively)
  if (window.__SHUATIBAO_WIN__) {
    const resp = await fetch(`/__win_fetch?url=${encodeURIComponent(url)}`);
    if (!resp.ok) {
      const msg = await resp.text().catch(() => '');
      throw new Error(msg || `网络请求失败 (${resp.status})`);
    }
    return resp.text();
  }

  // 1. Android WebView JavascriptInterface (bypasses CORS natively)
  if (window.AndroidBridge && typeof window.AndroidBridge.fetchUrl === 'function') {
    const raw = window.AndroidBridge.fetchUrl(url);
    const parsed = JSON.parse(raw);
    if (!parsed.ok) throw new Error(parsed.error || `请求失败 (${parsed.status})`);
    return parsed.body || '';
  }

  // 2. iOS WKWebView WKScriptMessageHandler (bypasses CORS natively)
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nativeNet) {
    const id = String(reqSeq++);
    return new Promise((resolve, reject) => {
      pendingIosCallbacks.set(id, {
        resolve: (res) => {
          if (!res.ok) reject(new Error(`远程返回状态 ${res.status}`));
          else resolve(res.text || '');
        },
        reject
      });
      window.webkit.messageHandlers.nativeNet.postMessage({ id, url });
      setTimeout(() => {
        if (pendingIosCallbacks.has(id)) {
          pendingIosCallbacks.delete(id);
          reject(new Error('网络请求超时'));
        }
      }, 12000);
    });
  }

  // 3. Browser / PWA fallback
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.text();
}

// ---------- Local Storage (with Windows disk persistence sync) ----------

let winHydrated = false;
let winHydratePromise = null;

async function ensureWinHydrated() {
  if (!window.__SHUATIBAO_WIN__ || winHydrated) return;
  if (!winHydratePromise) {
    winHydratePromise = fetch('/__win_store')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data === 'object') {
          if (Array.isArray(data.customBanks)) {
            localStorage.setItem(STORAGE_BANKS_KEY, JSON.stringify(data.customBanks));
          }
          if (data.userState && typeof data.userState === 'object') {
            localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(data.userState));
          }
        }
        winHydrated = true;
      })
      .catch(() => {
        winHydrated = true;
      });
  }
  await winHydratePromise;
}

function syncWinStore() {
  if (!window.__SHUATIBAO_WIN__) return;
  const payload = {
    customBanks: loadCustomBanks(),
    userState: loadUserState()
  };
  fetch('/__win_store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

function loadCustomBanks() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_BANKS_KEY) || '[]');
  } catch (_) {
    return [];
  }
}

function saveCustomBanks(list) {
  localStorage.setItem(STORAGE_BANKS_KEY, JSON.stringify(list));
  syncWinStore();
}

function getAllFullBanks() {
  const custom = loadCustomBanks();
  const map = new Map();
  for (const b of SEED_BANKS) map.set(b.id, b);
  for (const b of custom) map.set(b.id, b);
  return Array.from(map.values()).sort((a, b) => (a.order || 999) - (b.order || 999));
}

function loadUserState() {
  const def = {
    answers: {},
    wrongIds: [],
    favoriteIds: [],
    examHistory: [],
    dailyLog: {},
    settings: { theme: 'light', fontSize: 'md', autoNext: false, showExplanationImmediately: true }
  };
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_STATE_KEY) || 'null');
    if (!parsed) return def;
    return { ...def, ...parsed, settings: { ...def.settings, ...(parsed.settings || {}) } };
  } catch (_) {
    return def;
  }
}

function saveUserState(state) {
  localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
  syncWinStore();
  return state;
}

// ---------- Smart Question Parser (JSON / CSV / TXT / Markdown) ----------

function sanitizeId(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || `bank-${Date.now()}`;
}

function detectCategory(text) {
  const s = String(text || '').toLowerCase();
  if (/软考|架构|软件设计|网络工程|系统集成|计算机|算法|pmp/.test(s)) return '软考与IT';
  if (/公考|公务员|行测|申论|事业编|省考|国考/.test(s)) return '公考';
  if (/法考|律师|司法|刑法|民法|行政法|商经/.test(s)) return '法考/律资';
  if (/教资|教师/.test(s)) return '教师资格';
  if (/cpa|会计|经济法|注册会计师|财会/.test(s)) return '财会金融';
  return '其他专业';
}

function normalizeQuestion(raw, index) {
  const stem = String(raw.stem || raw.question || raw.title || '').trim();
  if (!stem) return null;

  let options = [];
  if (Array.isArray(raw.options)) {
    options = raw.options.map((opt, idx) => {
      if (typeof opt === 'string') {
        const cleaned = opt.replace(/^[A-Fa-f][\.、\)\s]+/, '').trim();
        return { key: String.fromCharCode(65 + idx), text: cleaned };
      }
      return {
        key: String(opt.key || String.fromCharCode(65 + idx)).toUpperCase().trim(),
        text: String(opt.text || opt.label || '').trim()
      };
    }).filter((o) => o.text);
  } else if (raw.options && typeof raw.options === 'object') {
    options = Object.entries(raw.options).map(([k, v]) => ({
      key: String(k).toUpperCase().trim(),
      text: String(v).trim()
    })).filter((o) => o.text);
  }

  let answer = raw.answer;
  if (Array.isArray(answer)) {
    answer = answer.map((a) => String(a).toUpperCase().trim()).filter(Boolean).sort();
  } else if (typeof answer === 'string') {
    const cleaned = answer.toUpperCase().replace(/[^A-F对错TF√×]/g, '');
    if (cleaned === '对' || cleaned === 'T' || cleaned === '√') answer = ['A'];
    else if (cleaned === '错' || cleaned === 'F' || cleaned === '×') answer = ['B'];
    else answer = cleaned.split('').filter((c) => /[A-F]/.test(c)).sort();
  } else {
    answer = [];
  }

  let type = raw.type;
  if (!type) {
    if (options.length === 2 && (options[0].text === '正确' || options[0].text === '对')) type = 'judge';
    else if (answer.length > 1) type = 'multiple';
    else type = 'single';
  }
  if (type === 'judge' && options.length === 0) {
    options = [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }];
  }
  if (options.length < 2 || answer.length === 0) return null;

  return {
    id: String(raw.id || `q-${index + 1}`),
    type,
    stem,
    options,
    answer,
    explanation: String(raw.explanation || raw.analysis || '暂无详细解析').trim(),
    tag: String(raw.tag || raw.topic || raw.chapter || '综合').trim(),
    difficulty: ['简单', '中等', '困难'].includes(raw.difficulty) ? raw.difficulty : '中等',
    source: String(raw.source || '').trim()
  };
}

function parseQuestionText(content, formatHint = 'auto') {
  const trimmed = String(content || '').trim();
  if (!trimmed) return [];

  if (formatHint === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.questions) ? parsed.questions : Array.isArray(parsed.items) ? parsed.items : [];
      const normalized = list.map((q, i) => normalizeQuestion(q, i)).filter(Boolean);
      if (normalized.length > 0) return normalized;
    } catch (_) {
      if (formatHint === 'json') throw new Error('JSON 格式解析失败');
    }
  }

  if (formatHint === 'csv' || (trimmed.split('\n')[0] || '').includes(',')) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length >= 2 && /题干|题目|stem|question/i.test(lines[0])) {
      const parseCsvLine = (line) => {
        const res = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
            else inQ = !inQ;
          } else if (ch === ',' && !inQ) { res.push(cur.trim()); cur = ''; }
          else cur += ch;
        }
        res.push(cur.trim());
        return res;
      };
      const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
      const findIdx = (ps) => headers.findIndex((h) => ps.some((p) => h.includes(p)));
      const stemIdx = findIdx(['题干', '题目', 'stem', 'question']);
      const aIdx = findIdx(['选项a', 'option_a', 'a']);
      const bIdx = findIdx(['选项b', 'option_b', 'b']);
      const cIdx = findIdx(['选项c', 'option_c', 'c']);
      const dIdx = findIdx(['选项d', 'option_d', 'd']);
      const ansIdx = findIdx(['答案', 'answer']);
      const expIdx = findIdx(['解析', 'explanation', 'analysis']);
      const tagIdx = findIdx(['考点', '分类', 'tag', 'chapter']);
      if (stemIdx !== -1 && ansIdx !== -1) {
        const results = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = parseCsvLine(lines[i]);
          const options = [];
          if (aIdx !== -1 && cols[aIdx]) options.push({ key: 'A', text: cols[aIdx] });
          if (bIdx !== -1 && cols[bIdx]) options.push({ key: 'B', text: cols[bIdx] });
          if (cIdx !== -1 && cols[cIdx]) options.push({ key: 'C', text: cols[cIdx] });
          if (dIdx !== -1 && cols[dIdx]) options.push({ key: 'D', text: cols[dIdx] });
          const q = normalizeQuestion({
            stem: cols[stemIdx],
            options,
            answer: cols[ansIdx],
            explanation: expIdx !== -1 ? cols[expIdx] : '',
            tag: tagIdx !== -1 ? cols[tagIdx] : '导入题目'
          }, results.length);
          if (q) results.push(q);
        }
        if (results.length > 0) return results;
      }
    }
  }

  const lines = trimmed.split(/\r?\n/);
  const blocks = [];
  let current = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const isNew = /^(?:#{1,4}\s*)?(?:第?\s*\d+\s*[题\.、\)\）]|\d+[\.、\)\）]\s*)/.test(line) &&
      !/^[A-Fa-f][\.、\)\）\s]/.test(line);
    if (isNew && current.length > 0) { blocks.push(current); current = [line]; }
    else current.push(line);
  }
  if (current.length > 0) blocks.push(current);

  const parsedQuestions = [];
  for (const block of blocks) {
    const stemLines = [];
    const options = [];
    let answer = '';
    const explanationLines = [];
    let tag = '导入题目';
    let mode = 'stem';
    for (const line of block) {
      const ansM = line.match(/^(?:\*{0,2})(?:参考)?(?:正确)?答案(?:\*{0,2})\s*[:：]\s*(.+)$/i);
      const expM = line.match(/^(?:\*{0,2})(?:答案)?(?:详细)?解析(?:\*{0,2})\s*[:：]\s*(.*)$/i);
      const tagM = line.match(/^(?:\*{0,2})(?:考点|标签|章节)(?:\*{0,2})\s*[:：]\s*(.+)$/i);
      const optM = line.match(/^([A-Fa-f])[\.、\)\）\s]+(.+)$/);
      if (ansM) { answer = ansM[1].trim(); mode = 'meta'; }
      else if (expM) { if (expM[1].trim()) explanationLines.push(expM[1].trim()); mode = 'explanation'; }
      else if (tagM) { tag = tagM[1].trim(); mode = 'meta'; }
      else if (optM && mode !== 'explanation') { options.push({ key: optM[1].toUpperCase(), text: optM[2].trim() }); mode = 'options'; }
      else if (mode === 'explanation') explanationLines.push(line);
      else if (mode === 'options' && options.length > 0) options[options.length - 1].text += ' ' + line;
      else stemLines.push(line);
    }
    const stem = stemLines.join(' ').replace(/^(?:#{1,4}\s*)?(?:第?\s*\d+\s*[题\.、\)\）]\s*)/, '').trim();
    const q = normalizeQuestion({ stem, options, answer, explanation: explanationLines.join('\n'), tag }, parsedQuestions.length);
    if (q) parsedQuestions.push(q);
  }
  return parsedQuestions;
}

// ---------- Online Search (Native HTTP) ----------

async function searchGitHubRepos(keyword) {
  const q = encodeURIComponent(`${keyword} 题库 OR 真题 OR quiz`);
  const url = `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=8`;
  try {
    const text = await nativeFetchText(url);
    const data = JSON.parse(text);
    const items = (data.items || []).map((repo) => ({
      id: `gh-${repo.id}`,
      sourceType: 'github',
      title: repo.full_name,
      description: repo.description || 'GitHub 开源题库/备考资料仓库',
      category: detectCategory(`${keyword} ${repo.name} ${repo.description || ''}`),
      stars: repo.stargazers_count,
      language: repo.language || 'Markdown',
      url: repo.html_url
    }));
    return { items, error: null };
  } catch (err) {
    return { items: [], error: err.message };
  }
}

async function searchOpenTdb(keyword) {
  const lower = keyword.toLowerCase();
  let catId = '';
  if (/计算机|软考|编程|算法|cs|computer|it|软件/.test(lower)) catId = '&category=18';
  else if (/历史|history/.test(lower)) catId = '&category=23';
  else if (/科学|science/.test(lower)) catId = '&category=17';
  else if (/数学|math/.test(lower)) catId = '&category=19';
  else return { pack: null };

  try {
    const text = await nativeFetchText(`https://opentdb.com/api.php?amount=10${catId}&type=multiple`);
    const data = JSON.parse(text);
    if (data.response_code !== 0 || !Array.isArray(data.results) || !data.results.length) return { pack: null };
    const decode = (s) => String(s || '').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const keys = ['A', 'B', 'C', 'D'];
    const questions = data.results.map((item, idx) => {
      const opts = [...item.incorrect_answers, item.correct_answer].map(decode).sort((a, b) => a.localeCompare(b));
      const cIdx = opts.indexOf(decode(item.correct_answer));
      return {
        id: `otdb-${Date.now()}-${idx}`,
        type: 'single',
        stem: decode(item.question),
        options: opts.slice(0, 4).map((t, i) => ({ key: keys[i], text: t })),
        answer: [keys[cIdx] || 'A'],
        explanation: `OpenTDB 实时联网题库（分类：${decode(item.category)}）。正确答案：${decode(item.correct_answer)}。`,
        tag: decode(item.category),
        difficulty: item.difficulty === 'easy' ? '简单' : item.difficulty === 'hard' ? '困难' : '中等',
        source: 'Open Trivia DB (实时联网)'
      };
    });
    return {
      pack: {
        id: `opentdb-${Date.now()}`,
        sourceType: 'live-api',
        title: `OpenTDB 实时在线题包（${keyword}）`,
        category: detectCategory(keyword),
        description: `实时联网获取的 ${questions.length} 道专业英文客观题，一键导入即可练习。`,
        questionCount: questions.length,
        tags: ['实时联网', keyword],
        questions
      }
    };
  } catch (_) {
    return { pack: null };
  }
}

// ---------- Exported API (matches desktop server API 1:1) ----------

export const api = {
  async getBanks() {
    await ensureWinHydrated();
    const banks = getAllFullBanks().map((b) => ({
      id: b.id,
      title: b.title,
      category: b.category,
      subtitle: b.subtitle || '',
      description: b.description || '',
      tags: b.tags || [],
      source: b.source || '内置专业题库',
      questionCount: b.questions.length,
      builtin: Boolean(b.builtin),
      updatedAt: b.updatedAt || null
    }));
    return { banks };
  },

  async getBank(id) {
    const bank = getAllFullBanks().find((b) => b.id === id);
    if (!bank) throw new Error('未找到该题库');
    return { bank };
  },

  async deleteBank(id) {
    const list = loadCustomBanks().filter((b) => b.id !== id);
    saveCustomBanks(list);
    return { ok: true };
  },

  async importBank(payload) {
    let questions = [];
    if (Array.isArray(payload.questions)) {
      questions = payload.questions.map((q, i) => normalizeQuestion(q, i)).filter(Boolean);
    } else if (typeof payload.content === 'string') {
      questions = parseQuestionText(payload.content, payload.format || 'auto');
    }
    if (!questions.length) throw new Error('未能解析出有效题目，请检查格式');

    const bank = {
      id: payload.id ? sanitizeId(payload.id) : `${sanitizeId(payload.title || 'custom')}-${Date.now().toString(36)}`,
      title: String(payload.title || '自定义导入题库').trim(),
      category: String(payload.category || detectCategory(payload.title)).trim(),
      subtitle: String(payload.subtitle || `${questions.length} 道精选题目`).trim(),
      description: String(payload.description || '用户导入题库').trim(),
      tags: Array.isArray(payload.tags) && payload.tags.length ? payload.tags : ['用户导入'],
      source: String(payload.source || '本地导入').trim(),
      builtin: false,
      updatedAt: new Date().toISOString(),
      questions
    };
    const list = loadCustomBanks().filter((b) => b.id !== bank.id);
    list.unshift(bank);
    saveCustomBanks(list);
    return { bank };
  },

  async parsePreview(content, format = 'auto') {
    const questions = parseQuestionText(content, format);
    return { count: questions.length, questions: questions.slice(0, 20) };
  },

  async onlineSearch(q = '', category = '全部') {
    const keyword = q.trim();
    const localIds = new Set(getAllFullBanks().map((b) => b.id));
    const curatedPacks = ONLINE_CATALOG.filter((pack) => {
      const catMatch = category === '全部' || pack.category === category;
      if (!catMatch) return false;
      if (!keyword) return true;
      const hay = `${pack.title} ${pack.category} ${pack.description} ${(pack.tags || []).join(' ')}`.toLowerCase();
      return hay.includes(keyword.toLowerCase());
    }).map((pack) => ({
      id: pack.id,
      sourceType: 'cloud-curated',
      title: pack.title,
      category: pack.category,
      subtitle: pack.subtitle,
      description: pack.description,
      tags: pack.tags || [],
      source: pack.source || '云端专业题库源',
      questionCount: (pack.questions || []).length,
      installed: localIds.has(pack.id),
      sampleQuestions: (pack.questions || []).slice(0, 3)
    }));

    let githubResult = { items: [], error: null };
    let openTdbResult = { pack: null };
    if (keyword) {
      [githubResult, openTdbResult] = await Promise.all([
        searchGitHubRepos(keyword),
        searchOpenTdb(keyword)
      ]);
    }
    return {
      keyword,
      category,
      curatedPacks,
      livePack: openTdbResult.pack,
      githubRepos: githubResult.items,
      networkStatus: {
        githubOnline: !githubResult.error,
        githubNote: githubResult.error || (keyword ? '已实时联网检索 GitHub 开源题库' : '输入关键词即可实时联网检索')
      }
    };
  },

  async installCurated(id) {
    const pack = ONLINE_CATALOG.find((p) => p.id === id);
    if (!pack) throw new Error('云端题包不存在');
    return this.importBank({ ...pack, source: '联网检索导入' });
  },

  async fetchUrl(url) {
    let target = String(url || '').trim();
    if (!/^https?:\/\//i.test(target)) throw new Error('请输入有效的 http:// 或 https:// 链接');
    const ghMatch = target.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (ghMatch) target = `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}`;
    const text = await nativeFetchText(target);
    const questions = parseQuestionText(text, 'auto');
    if (!questions.length) throw new Error('已获取内容，但未识别出标准题目格式（支持 JSON / CSV / TXT / MD）');
    return { url: target, count: questions.length, questions };
  },

  async getState() {
    await ensureWinHydrated();
    return { state: loadUserState() };
  },

  async recordAnswer({ bankId, questionId, selected, correct }) {
    const state = loadUserState();
    const key = `${bankId}::${questionId}`;
    const prev = state.answers[key] || { attempts: 0 };
    state.answers[key] = {
      selected: Array.isArray(selected) ? selected : [],
      correct: Boolean(correct),
      attempts: prev.attempts + 1,
      updatedAt: new Date().toISOString()
    };
    if (!correct && !state.wrongIds.includes(key)) state.wrongIds.unshift(key);
    const today = new Date().toISOString().slice(0, 10);
    state.dailyLog[today] = (state.dailyLog[today] || 0) + 1;
    return { state: saveUserState(state) };
  },

  async toggleFavorite(bankId, questionId) {
    const state = loadUserState();
    const key = `${bankId}::${questionId}`;
    const idx = state.favoriteIds.indexOf(key);
    if (idx >= 0) state.favoriteIds.splice(idx, 1);
    else state.favoriteIds.unshift(key);
    return { state: saveUserState(state), favorited: idx < 0 };
  },

  async removeWrong(key) {
    const state = loadUserState();
    state.wrongIds = state.wrongIds.filter((id) => id !== key);
    return { state: saveUserState(state) };
  },

  async saveExamRecord(record) {
    const state = loadUserState();
    state.examHistory.unshift({
      id: `exam-${Date.now()}`,
      ...record,
      finishedAt: new Date().toISOString()
    });
    state.examHistory = state.examHistory.slice(0, 50);
    return { state: saveUserState(state) };
  },

  async updateSettings(patch) {
    const state = loadUserState();
    state.settings = { ...state.settings, ...patch };
    return { state: saveUserState(state) };
  },

  async resetBankProgress(bankId) {
    const state = loadUserState();
    const prefix = `${bankId}::`;
    for (const k of Object.keys(state.answers)) {
      if (k.startsWith(prefix)) delete state.answers[k];
    }
    return { state: saveUserState(state) };
  }
};

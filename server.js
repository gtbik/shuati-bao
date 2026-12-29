const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = process.env.PORT !== undefined ? Number(process.env.PORT) : 3456;
const HOST = process.env.HOST || '127.0.0.1';

const ROOT_DIR = __dirname;
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(ROOT_DIR, 'public');
const SEED_DATA_DIR = process.env.SEED_DATA_DIR || path.join(ROOT_DIR, 'data');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
const BANKS_DIR = path.join(DATA_DIR, 'banks');
const CATALOG_PATH = fs.existsSync(path.join(DATA_DIR, 'online-catalog.json'))
  ? path.join(DATA_DIR, 'online-catalog.json')
  : path.join(SEED_DATA_DIR, 'online-catalog.json');
const USER_STATE_PATH = path.join(DATA_DIR, 'user-state.json');

fs.mkdirSync(BANKS_DIR, { recursive: true });

// Seed built-in banks into user DATA_DIR on first run (when running as standalone .app)
if (path.resolve(DATA_DIR) !== path.resolve(SEED_DATA_DIR)) {
  const seedBanksDir = path.join(SEED_DATA_DIR, 'banks');
  if (fs.existsSync(seedBanksDir)) {
    for (const file of fs.readdirSync(seedBanksDir)) {
      if (!file.endsWith('.json')) continue;
      const dest = path.join(BANKS_DIR, file);
      if (!fs.existsSync(dest)) {
        fs.copyFileSync(path.join(seedBanksDir, file), dest);
      }
    }
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8'
};

// ---------- Helpers ----------

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache'
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('请求体过大（上限 10MB）'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sanitizeId(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || `bank-${Date.now()}`;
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
    if (cleaned === '对' || cleaned === 'T' || cleaned === '√') {
      answer = ['A'];
    } else if (cleaned === '错' || cleaned === 'F' || cleaned === '×') {
      answer = ['B'];
    } else {
      answer = cleaned.split('').filter((c) => /[A-F]/.test(c)).sort();
    }
  } else {
    answer = [];
  }

  let type = raw.type;
  if (!type) {
    if (options.length === 2 && (options[0].text === '正确' || options[0].text === '对')) {
      type = 'judge';
    } else if (answer.length > 1) {
      type = 'multiple';
    } else {
      type = 'single';
    }
  }
  if (type === 'judge' && options.length === 0) {
    options = [
      { key: 'A', text: '正确' },
      { key: 'B', text: '错误' }
    ];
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

// Smart parser for TXT / Markdown / CSV / JSON
function parseQuestionText(content, formatHint = 'auto') {
  const trimmed = String(content || '').trim();
  if (!trimmed) return [];

  // 1. Try JSON
  if (formatHint === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.questions)
          ? parsed.questions
          : Array.isArray(parsed.items)
            ? parsed.items
            : [];
      const normalized = list.map((q, i) => normalizeQuestion(q, i)).filter(Boolean);
      if (normalized.length > 0) return normalized;
    } catch (_) {
      if (formatHint === 'json') throw new Error('JSON 格式解析失败，请检查语法');
    }
  }

  // 2. Try CSV
  if (formatHint === 'csv' || (trimmed.split('\n')[0] || '').includes(',')) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length >= 2 && /题干|题目|stem|question/i.test(lines[0])) {
      const parseCsvLine = (line) => {
        const result = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
              cur += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (ch === ',' && !inQuotes) {
            result.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
        result.push(cur.trim());
        return result;
      };

      const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
      const findIdx = (patterns) => headers.findIndex((h) => patterns.some((p) => h.includes(p)));
      const stemIdx = findIdx(['题干', '题目', 'stem', 'question']);
      const aIdx = findIdx(['选项a', 'option_a', 'a']);
      const bIdx = findIdx(['选项b', 'option_b', 'b']);
      const cIdx = findIdx(['选项c', 'option_c', 'c']);
      const dIdx = findIdx(['选项d', 'option_d', 'd']);
      const ansIdx = findIdx(['答案', 'answer']);
      const expIdx = findIdx(['解析', 'explanation', 'analysis']);
      const tagIdx = findIdx(['考点', '分类', 'tag', 'chapter']);
      const typeIdx = findIdx(['题型', 'type']);

      if (stemIdx !== -1 && ansIdx !== -1) {
        const results = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = parseCsvLine(lines[i]);
          const options = [];
          if (aIdx !== -1 && cols[aIdx]) options.push({ key: 'A', text: cols[aIdx] });
          if (bIdx !== -1 && cols[bIdx]) options.push({ key: 'B', text: cols[bIdx] });
          if (cIdx !== -1 && cols[cIdx]) options.push({ key: 'C', text: cols[cIdx] });
          if (dIdx !== -1 && cols[dIdx]) options.push({ key: 'D', text: cols[dIdx] });
          const rawType = typeIdx !== -1 ? cols[typeIdx] : '';
          const type = /多选|multiple/i.test(rawType)
            ? 'multiple'
            : /判断|judge/i.test(rawType)
              ? 'judge'
              : undefined;
          const q = normalizeQuestion({
            stem: cols[stemIdx],
            options,
            answer: cols[ansIdx],
            explanation: expIdx !== -1 ? cols[expIdx] : '',
            tag: tagIdx !== -1 ? cols[tagIdx] : '导入题目',
            type
          }, results.length);
          if (q) results.push(q);
        }
        if (results.length > 0) return results;
      }
    }
  }

  // 3. Smart TXT / Markdown parser
  // Supports blocks starting with "1." / "1、" / "第1题" / "### 1."
  const lines = trimmed.split(/\r?\n/);
  const blocks = [];
  let current = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const isNewQuestion = /^(?:#{1,4}\s*)?(?:第?\s*\d+\s*[题\.、\)\）]|\d+[\.、\)\）]\s*)/.test(line) &&
      !/^[A-Fa-f][\.、\)\）\s]/.test(line);
    if (isNewQuestion && current.length > 0) {
      blocks.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current);

  const parsedQuestions = [];
  for (const block of blocks) {
    let stemLines = [];
    const options = [];
    let answer = '';
    let explanationLines = [];
    let tag = '导入题目';
    let mode = 'stem';

    for (const line of block) {
      const ansMatch = line.match(/^(?:\*{0,2})(?:参考)?(?:正确)?答案(?:\*{0,2})\s*[:：]\s*(.+)$/i);
      const expMatch = line.match(/^(?:\*{0,2})(?:答案)?(?:详细)?解析(?:\*{0,2})\s*[:：]\s*(.*)$/i);
      const tagMatch = line.match(/^(?:\*{0,2})(?:考点|标签|章节)(?:\*{0,2})\s*[:：]\s*(.+)$/i);
      const optMatch = line.match(/^([A-Fa-f])[\.、\)\）\s]+(.+)$/);

      if (ansMatch) {
        answer = ansMatch[1].trim();
        mode = 'meta';
      } else if (expMatch) {
        if (expMatch[1].trim()) explanationLines.push(expMatch[1].trim());
        mode = 'explanation';
      } else if (tagMatch) {
        tag = tagMatch[1].trim();
        mode = 'meta';
      } else if (optMatch && mode !== 'explanation') {
        options.push({ key: optMatch[1].toUpperCase(), text: optMatch[2].trim() });
        mode = 'options';
      } else if (mode === 'explanation') {
        explanationLines.push(line);
      } else if (mode === 'options' && options.length > 0) {
        options[options.length - 1].text += ' ' + line;
      } else {
        stemLines.push(line);
      }
    }

    const stem = stemLines
      .join(' ')
      .replace(/^(?:#{1,4}\s*)?(?:第?\s*\d+\s*[题\.、\)\）]\s*)/, '')
      .trim();

    const q = normalizeQuestion({
      stem,
      options,
      answer,
      explanation: explanationLines.join('\n'),
      tag
    }, parsedQuestions.length);
    if (q) parsedQuestions.push(q);
  }

  return parsedQuestions;
}

// ---------- Data Store ----------

function loadAllBanks() {
  const files = fs.readdirSync(BANKS_DIR).filter((f) => f.endsWith('.json'));
  const banks = [];
  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(BANKS_DIR, file), 'utf8');
      const bank = JSON.parse(content);
      if (bank && bank.id && Array.isArray(bank.questions)) {
        banks.push(bank);
      }
    } catch (err) {
      console.error(`Failed to read bank ${file}:`, err.message);
    }
  }
  return banks.sort((a, b) => (a.order || 999) - (b.order || 999));
}

function loadBankById(bankId) {
  const safeId = path.basename(bankId);
  const filePath = path.join(BANKS_DIR, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function saveBank(bank) {
  const safeId = sanitizeId(bank.id || bank.title);
  bank.id = safeId;
  bank.updatedAt = new Date().toISOString();
  const filePath = path.join(BANKS_DIR, `${safeId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(bank, null, 2), 'utf8');
  return bank;
}

function deleteBank(bankId) {
  const safeId = path.basename(bankId);
  const filePath = path.join(BANKS_DIR, `${safeId}.json`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return true;
  }
  return false;
}

function loadUserState() {
  const defaultState = {
    answers: {}, // { `${bankId}::${questionId}`: { selected, correct, attempts, updatedAt } }
    wrongIds: [], // [`${bankId}::${questionId}`]
    favoriteIds: [], // [`${bankId}::${questionId}`]
    examHistory: [], // [{ id, bankId, bankTitle, score, correctCount, totalCount, durationSec, finishedAt }]
    dailyLog: {}, // { 'YYYY-MM-DD': count }
    settings: {
      theme: 'light', // light | paper | dark
      fontSize: 'md', // sm | md | lg
      autoNext: false,
      showExplanationImmediately: true
    }
  };

  if (!fs.existsSync(USER_STATE_PATH)) {
    fs.writeFileSync(USER_STATE_PATH, JSON.stringify(defaultState, null, 2), 'utf8');
    return defaultState;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(USER_STATE_PATH, 'utf8'));
    return {
      ...defaultState,
      ...parsed,
      settings: { ...defaultState.settings, ...(parsed.settings || {}) }
    };
  } catch (_) {
    return defaultState;
  }
}

function saveUserState(state) {
  fs.writeFileSync(USER_STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

function loadOnlineCatalog() {
  if (!fs.existsSync(CATALOG_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  } catch (_) {
    return [];
  }
}

// ---------- Online Search Engine ----------

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'ShuatiBao/1.0 (QuestionBankSearcher)',
        ...(options.headers || {})
      }
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function searchGitHubRepos(keyword) {
  const q = encodeURIComponent(`${keyword} 题库 OR 真题 OR quiz`);
  const url = `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=8`;
  try {
    const res = await fetchWithTimeout(url, {
      headers: { Accept: 'application/vnd.github+json' }
    }, 6500);
    if (!res.ok) return { items: [], error: `GitHub API 状态 ${res.status}` };
    const data = await res.json();
    const items = (data.items || []).map((repo) => ({
      id: `gh-${repo.id}`,
      sourceType: 'github',
      title: repo.full_name,
      description: repo.description || 'GitHub 开源题库/备考资料仓库',
      category: detectCategory(`${keyword} ${repo.name} ${repo.description || ''}`),
      stars: repo.stargazers_count,
      language: repo.language || 'Markdown',
      url: repo.html_url,
      defaultBranch: repo.default_branch || 'main',
      updatedAt: repo.updated_at
    }));
    return { items, error: null };
  } catch (err) {
    return { items: [], error: err.name === 'AbortError' ? '连接超时' : err.message };
  }
}

async function searchOpenTdb(keyword) {
  // For general/IT/science English-style trivia or computer science practice
  const lower = keyword.toLowerCase();
  let categoryId = '';
  if (/计算机|软考|编程|算法|cs|computer|it|软件/.test(lower)) categoryId = '&category=18';
  else if (/历史|history/.test(lower)) categoryId = '&category=23';
  else if (/科学|science/.test(lower)) categoryId = '&category=17';
  else if (/数学|math/.test(lower)) categoryId = '&category=19';
  else return { pack: null, error: null };

  try {
    const res = await fetchWithTimeout(`https://opentdb.com/api.php?amount=10${categoryId}&type=multiple`, {}, 6000);
    if (!res.ok) return { pack: null, error: null };
    const data = await res.json();
    if (data.response_code !== 0 || !Array.isArray(data.results) || data.results.length === 0) {
      return { pack: null, error: null };
    }
    const decodeHtml = (s) => String(s || '')
      .replace(/&quot;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');

    const questions = data.results.map((item, idx) => {
      const allOpts = [...item.incorrect_answers, item.correct_answer].map(decodeHtml);
      // Deterministic shuffle
      allOpts.sort((a, b) => a.localeCompare(b));
      const correctIdx = allOpts.indexOf(decodeHtml(item.correct_answer));
      const keys = ['A', 'B', 'C', 'D'];
      return {
        id: `otdb-${Date.now()}-${idx}`,
        type: 'single',
        stem: decodeHtml(item.question),
        options: allOpts.slice(0, 4).map((text, i) => ({ key: keys[i], text })),
        answer: [keys[correctIdx] || 'A'],
        explanation: `OpenTDB 实时联网题库（分类：${decodeHtml(item.category)}，难度：${item.difficulty}）。正确答案：${decodeHtml(item.correct_answer)}。`,
        tag: decodeHtml(item.category),
        difficulty: item.difficulty === 'easy' ? '简单' : item.difficulty === 'hard' ? '困难' : '中等',
        source: 'Open Trivia DB (实时联网)'
      };
    });

    return {
      pack: {
        id: `opentdb-${categoryId.replace(/\D/g, '') || 'general'}`,
        sourceType: 'live-api',
        title: `OpenTDB 实时在线题包（${keyword}）`,
        category: detectCategory(keyword),
        description: `通过 Open Trivia Database 实时联网获取的 ${questions.length} 道计算机/专业英文客观题，可直接一键导入练习。`,
        questionCount: questions.length,
        tags: ['实时联网', '英文原题', keyword],
        questions
      },
      error: null
    };
  } catch (err) {
    return { pack: null, error: err.message };
  }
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

// ---------- HTTP Router ----------

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // API Routes
    if (pathname.startsWith('/api/')) {
      // GET /api/banks
      if (req.method === 'GET' && pathname === '/api/banks') {
        const banks = loadAllBanks().map((b) => ({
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
        return sendJson(res, 200, { banks });
      }

      // GET /api/banks/:id
      if (req.method === 'GET' && /^\/api\/banks\/[^/]+$/.test(pathname)) {
        const bankId = decodeURIComponent(pathname.split('/').pop());
        const bank = loadBankById(bankId);
        if (!bank) return sendJson(res, 404, { error: '未找到该题库' });
        return sendJson(res, 200, { bank });
      }

      // DELETE /api/banks/:id
      if (req.method === 'DELETE' && /^\/api\/banks\/[^/]+$/.test(pathname)) {
        const bankId = decodeURIComponent(pathname.split('/').pop());
        const ok = deleteBank(bankId);
        if (!ok) return sendJson(res, 404, { error: '未找到该题库' });
        return sendJson(res, 200, { ok: true });
      }

      // POST /api/banks/import
      if (req.method === 'POST' && pathname === '/api/banks/import') {
        const rawBody = await readRequestBody(req);
        const body = JSON.parse(rawBody || '{}');
        let questions = [];

        if (Array.isArray(body.questions)) {
          questions = body.questions.map((q, i) => normalizeQuestion(q, i)).filter(Boolean);
        } else if (typeof body.content === 'string') {
          questions = parseQuestionText(body.content, body.format || 'auto');
        }

        if (questions.length === 0) {
          return sendJson(res, 400, { error: '未能解析出有效题目，请检查格式（至少包含题干、2个选项和答案）' });
        }

        const bank = saveBank({
          id: body.id ? sanitizeId(body.id) : `${sanitizeId(body.title || 'custom')}-${Date.now().toString(36)}`,
          title: String(body.title || '自定义导入题库').trim(),
          category: String(body.category || detectCategory(body.title)).trim(),
          subtitle: String(body.subtitle || `${questions.length} 道精选题目`).trim(),
          description: String(body.description || '用户导入题库').trim(),
          tags: Array.isArray(body.tags) && body.tags.length > 0 ? body.tags : ['用户导入'],
          source: String(body.source || '本地导入').trim(),
          builtin: false,
          questions
        });

        return sendJson(res, 201, { bank });
      }

      // POST /api/banks/parse-preview
      if (req.method === 'POST' && pathname === '/api/banks/parse-preview') {
        const rawBody = await readRequestBody(req);
        const body = JSON.parse(rawBody || '{}');
        const questions = parseQuestionText(body.content || '', body.format || 'auto');
        return sendJson(res, 200, { count: questions.length, questions: questions.slice(0, 20) });
      }

      // POST /api/online/fetch-url
      if (req.method === 'POST' && pathname === '/api/online/fetch-url') {
        const rawBody = await readRequestBody(req);
        const body = JSON.parse(rawBody || '{}');
        const targetUrl = String(body.url || '').trim();
        if (!/^https?:\/\//i.test(targetUrl)) {
          return sendJson(res, 400, { error: '请输入有效的 http:// 或 https:// 题库链接' });
        }
        try {
          // Convert GitHub blob URL to raw URL automatically
          let fetchUrl = targetUrl;
          const ghBlobMatch = targetUrl.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
          if (ghBlobMatch) {
            fetchUrl = `https://raw.githubusercontent.com/${ghBlobMatch[1]}/${ghBlobMatch[2]}/${ghBlobMatch[3]}`;
          }
          const resp = await fetchWithTimeout(fetchUrl, {}, 10000);
          if (!resp.ok) {
            return sendJson(res, 502, { error: `远程链接返回错误状态码：${resp.status}` });
          }
          const text = await resp.text();
          const questions = parseQuestionText(text, 'auto');
          if (questions.length === 0) {
            return sendJson(res, 422, {
              error: '已获取网页内容，但未识别出标准题目格式。支持 JSON、CSV 或标准题号/选项/答案文本格式。'
            });
          }
          return sendJson(res, 200, {
            url: fetchUrl,
            count: questions.length,
            questions
          });
        } catch (err) {
          return sendJson(res, 502, { error: `联网抓取失败：${err.message}` });
        }
      }

      // GET /api/online/search?q=...&category=...
      if (req.method === 'GET' && pathname === '/api/online/search') {
        const keyword = (parsedUrl.searchParams.get('q') || '').trim();
        const category = (parsedUrl.searchParams.get('category') || '全部').trim();

        const catalog = loadOnlineCatalog();
        const localIds = new Set(loadAllBanks().map((b) => b.id));

        const matchedCatalog = catalog.filter((pack) => {
          const catMatch = category === '全部' || pack.category === category;
          if (!catMatch) return false;
          if (!keyword) return true;
          const haystack = `${pack.title} ${pack.category} ${pack.description} ${(pack.tags || []).join(' ')}`.toLowerCase();
          return haystack.includes(keyword.toLowerCase());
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
        let openTdbResult = { pack: null, error: null };

        if (keyword) {
          [githubResult, openTdbResult] = await Promise.all([
            searchGitHubRepos(keyword),
            searchOpenTdb(keyword)
          ]);
        }

        return sendJson(res, 200, {
          keyword,
          category,
          curatedPacks: matchedCatalog,
          livePack: openTdbResult.pack,
          githubRepos: githubResult.items,
          networkStatus: {
            githubOnline: !githubResult.error,
            githubNote: githubResult.error || (keyword ? '已实时检索 GitHub 开源题库' : '输入关键词即可实时检索 GitHub 开源题库')
          }
        });
      }

      // POST /api/online/install-curated
      if (req.method === 'POST' && pathname === '/api/online/install-curated') {
        const rawBody = await readRequestBody(req);
        const body = JSON.parse(rawBody || '{}');
        const catalog = loadOnlineCatalog();
        const pack = catalog.find((p) => p.id === body.id);
        if (!pack) return sendJson(res, 404, { error: '云端题包不存在' });
        const saved = saveBank({
          ...pack,
          builtin: false,
          source: pack.source || '联网检索导入'
        });
        return sendJson(res, 201, { bank: saved });
      }

      // GET /api/state
      if (req.method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, { state: loadUserState() });
      }

      // POST /api/state/answer
      if (req.method === 'POST' && pathname === '/api/state/answer') {
        const rawBody = await readRequestBody(req);
        const body = JSON.parse(rawBody || '{}');
        const { bankId, questionId, selected, correct } = body;
        if (!bankId || !questionId) return sendJson(res, 400, { error: '缺少题目参数' });

        const state = loadUserState();
        const key = `${bankId}::${questionId}`;
        const prev = state.answers[key] || { attempts: 0 };
        state.answers[key] = {
          selected: Array.isArray(selected) ? selected : [],
          correct: Boolean(correct),
          attempts: prev.attempts + 1,
          updatedAt: new Date().toISOString()
        };

        if (!correct) {
          if (!state.wrongIds.includes(key)) state.wrongIds.unshift(key);
        }

        const today = new Date().toISOString().slice(0, 10);
        state.dailyLog[today] = (state.dailyLog[today] || 0) + 1;

        saveUserState(state);
        return sendJson(res, 200, { state });
      }

      // POST /api/state/favorite
      if (req.method === 'POST' && pathname === '/api/state/favorite') {
        const rawBody = await readRequestBody(req);
        const { bankId, questionId } = JSON.parse(rawBody || '{}');
        const state = loadUserState();
        const key = `${bankId}::${questionId}`;
        const idx = state.favoriteIds.indexOf(key);
        if (idx >= 0) state.favoriteIds.splice(idx, 1);
        else state.favoriteIds.unshift(key);
        saveUserState(state);
        return sendJson(res, 200, { state, favorited: idx < 0 });
      }

      // POST /api/state/wrong/remove
      if (req.method === 'POST' && pathname === '/api/state/wrong/remove') {
        const rawBody = await readRequestBody(req);
        const { key } = JSON.parse(rawBody || '{}');
        const state = loadUserState();
        state.wrongIds = state.wrongIds.filter((id) => id !== key);
        saveUserState(state);
        return sendJson(res, 200, { state });
      }

      // POST /api/state/exam-record
      if (req.method === 'POST' && pathname === '/api/state/exam-record') {
        const rawBody = await readRequestBody(req);
        const record = JSON.parse(rawBody || '{}');
        const state = loadUserState();
        state.examHistory.unshift({
          id: `exam-${Date.now()}`,
          bankId: record.bankId,
          bankTitle: record.bankTitle,
          score: Number(record.score) || 0,
          correctCount: Number(record.correctCount) || 0,
          totalCount: Number(record.totalCount) || 0,
          durationSec: Number(record.durationSec) || 0,
          finishedAt: new Date().toISOString()
        });
        state.examHistory = state.examHistory.slice(0, 50);
        saveUserState(state);
        return sendJson(res, 200, { state });
      }

      // POST /api/state/settings
      if (req.method === 'POST' && pathname === '/api/state/settings') {
        const rawBody = await readRequestBody(req);
        const patch = JSON.parse(rawBody || '{}');
        const state = loadUserState();
        state.settings = { ...state.settings, ...patch };
        saveUserState(state);
        return sendJson(res, 200, { state });
      }

      // POST /api/state/reset-bank
      if (req.method === 'POST' && pathname === '/api/state/reset-bank') {
        const rawBody = await readRequestBody(req);
        const { bankId } = JSON.parse(rawBody || '{}');
        const state = loadUserState();
        const prefix = `${bankId}::`;
        for (const k of Object.keys(state.answers)) {
          if (k.startsWith(prefix)) delete state.answers[k];
        }
        saveUserState(state);
        return sendJson(res, 200, { state });
      }

      return sendJson(res, 404, { error: 'API 路径不存在' });
    }

    // Static file serving
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safeFilePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safeFilePath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    } else {
      // Fallback to index.html
      const indexPath = path.join(PUBLIC_DIR, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(indexPath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not Found');
      }
    }
  } catch (err) {
    console.error('Server error:', err);
    sendJson(res, 500, { error: err.message || '服务器内部错误' });
  }
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`SHUATIBAO_READY_PORT=${actualPort}`);
  console.log(`刷题宝已启动: http://${HOST}:${actualPort}`);
});

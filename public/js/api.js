async function request(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  getBanks: () => request('./api/banks'),
  getBank: (id) => request(`./api/banks/${encodeURIComponent(id)}`),
  deleteBank: (id) => request(`./api/banks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importBank: (payload) => request('./api/banks/import', { method: 'POST', body: JSON.stringify(payload) }),
  parsePreview: (content, format = 'auto') =>
    request('./api/banks/parse-preview', { method: 'POST', body: JSON.stringify({ content, format }) }),

  onlineSearch: (q = '', category = '全部') =>
    request(`./api/online/search?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}`),
  installCurated: (id) =>
    request('./api/online/install-curated', { method: 'POST', body: JSON.stringify({ id }) }),
  fetchUrl: (url) =>
    request('./api/online/fetch-url', { method: 'POST', body: JSON.stringify({ url }) }),

  getState: () => request('./api/state'),
  recordAnswer: (payload) =>
    request('./api/state/answer', { method: 'POST', body: JSON.stringify(payload) }),
  toggleFavorite: (bankId, questionId) =>
    request('./api/state/favorite', { method: 'POST', body: JSON.stringify({ bankId, questionId }) }),
  removeWrong: (key) =>
    request('./api/state/wrong/remove', { method: 'POST', body: JSON.stringify({ key }) }),
  saveExamRecord: (record) =>
    request('./api/state/exam-record', { method: 'POST', body: JSON.stringify(record) }),
  updateSettings: (patch) =>
    request('./api/state/settings', { method: 'POST', body: JSON.stringify(patch) }),
  resetBankProgress: (bankId) =>
    request('./api/state/reset-bank', { method: 'POST', body: JSON.stringify({ bankId }) })
};

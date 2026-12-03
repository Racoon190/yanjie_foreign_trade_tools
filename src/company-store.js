/* 公司资料：多家公司各存一套，新建报价单 / PI 时自动带出当前公司。
 * 之前只有一份 yanjie:seller:v1，还被单据的「清空」带着一起重置；
 * 现在资料独立存 yanjie:companies:v1，单据只读不写，清空单据不影响档案。
 */
(function () {
  'use strict';

  const LIST_KEY = 'yanjie:companies:v1';
  const ACTIVE_KEY = 'yanjie:company:active:v1';
  const LEGACY_KEY = 'yanjie:seller:v1';

  const FIELDS = [
    'company',
    'companyEn',
    'contact',
    'phone',
    'email',
    'site',
    'address',
    'addressEn',
    'bank',
    'bankAccount',
    'swift',
    'bankAddr',
  ];

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }

  function normalize(profile) {
    const out = { id: profile.id || `c-${Date.now().toString(36)}` };
    for (const field of FIELDS) out[field] = typeof profile[field] === 'string' ? profile[field] : '';
    return out;
  }

  function migrate() {
    const list = readJson(LIST_KEY, null);
    if (Array.isArray(list) && list.length) return list.map(normalize);
    const legacy = readJson(LEGACY_KEY, null) || {};
    const first = normalize({ ...legacy, id: 'c-default' });
    writeJson(LIST_KEY, [first]);
    writeJson(ACTIVE_KEY, first.id);
    return [first];
  }

  function list() {
    return migrate();
  }

  function activeId() {
    const id = window.localStorage.getItem(ACTIVE_KEY);
    const all = list();
    return all.some((item) => item.id === id) ? id : all[0] && all[0].id;
  }

  function active() {
    const all = list();
    return all.find((item) => item.id === activeId()) || all[0] || normalize({});
  }

  function save(patch) {
    const id = activeId();
    const all = list().map((item) => (item.id === id ? normalize({ ...item, ...patch, id }) : item));
    writeJson(LIST_KEY, all);
    // 兼容老键，避免别处仍读 yanjie:seller:v1
    writeJson(LEGACY_KEY, active());
    return active();
  }

  function setActive(id) {
    if (!list().some((item) => item.id === id)) return active();
    window.localStorage.setItem(ACTIVE_KEY, id);
    writeJson(LEGACY_KEY, active());
    return active();
  }

  function add(name) {
    const all = list();
    const profile = normalize({ company: name || `公司 ${all.length + 1}` });
    all.push(profile);
    writeJson(LIST_KEY, all);
    window.localStorage.setItem(ACTIVE_KEY, profile.id);
    return profile;
  }

  function remove(id) {
    let all = list();
    if (all.length <= 1) return false;
    all = all.filter((item) => item.id !== id);
    writeJson(LIST_KEY, all);
    if (activeId() === id) window.localStorage.setItem(ACTIVE_KEY, all[0].id);
    return true;
  }

  // 新建单据时带出：只把资料拷进单据状态，不回写档案
  function forDocument() {
    const profile = active();
    const out = {};
    for (const field of FIELDS) out[field] = profile[field] || '';
    return out;
  }

  window.YanJieCompanies = { list, active, activeId, save, setActive, add, remove, forDocument, FIELDS };
})();

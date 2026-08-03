"use strict";

const ROBLOX_URL = "https://www.roblox.com";
const COOKIE_NAME = ".ROBLOSECURITY";
const STORE_KEY = "accounts";
const SETTINGS_KEY = "settings";
const SYNC_META_KEY = "accounts_meta_v2";
const SYNC_CHUNK_PREFIX = "accounts_chunk_v2_";
const SYNC_CHUNK_BYTES = 7000;
const MENU_PREFIX = "ram-switch:";

async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return Object.assign({ syncEnabled: false }, data[SETTINGS_KEY] || {});
}

async function readSyncAccounts() {
  const data = await chrome.storage.sync.get(null);
  const meta = data[SYNC_META_KEY];
  if (meta && Number.isInteger(meta.chunks) && meta.chunks >= 0) {
    const result = [];
    for (let index = 0; index < meta.chunks; index += 1) {
      const chunk = data[SYNC_CHUNK_PREFIX + index];
      if (!Array.isArray(chunk)) throw new Error("Синхронизированный список повреждён");
      result.push(...chunk);
    }
    return result;
  }
  return Array.isArray(data[STORE_KEY]) ? data[STORE_KEY] : [];
}

function splitSyncAccounts(accounts) {
  const chunks = [];
  let current = [];
  for (const account of accounts) {
    const candidate = current.concat(account);
    if (new TextEncoder().encode(JSON.stringify(candidate)).length > SYNC_CHUNK_BYTES) {
      if (!current.length) throw new Error("Запись аккаунта слишком большая");
      chunks.push(current);
      current = [account];
    } else current = candidate;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

async function writeSyncAccounts(accounts) {
  const chunks = splitSyncAccounts(accounts);
  const old = await chrome.storage.sync.get(null);
  const values = {};
  chunks.forEach((chunk, index) => { values[SYNC_CHUNK_PREFIX + index] = chunk; });
  if (Object.keys(values).length) await chrome.storage.sync.set(values);
  await chrome.storage.sync.set({ [SYNC_META_KEY]: { chunks: chunks.length, updatedAt: Date.now() } });
  const stale = Object.keys(old).filter((key) => key === STORE_KEY ||
    (key.startsWith(SYNC_CHUNK_PREFIX) && Number(key.slice(SYNC_CHUNK_PREFIX.length)) >= chunks.length));
  if (stale.length) await chrome.storage.sync.remove(stale);
}

async function getAccounts() {
  const settings = await getSettings();
  if (settings.syncEnabled) return readSyncAccounts();
  const data = await chrome.storage.local.get(STORE_KEY);
  return Array.isArray(data[STORE_KEY]) ? data[STORE_KEY] : [];
}

async function setAccounts(accounts) {
  const settings = await getSettings();
  if (settings.syncEnabled) await writeSyncAccounts(accounts);
  else await chrome.storage.local.set({ [STORE_KEY]: accounts });
}

async function getCookie() {
  return chrome.cookies.get({ url: ROBLOX_URL, name: COOKIE_NAME });
}

async function removeCookies() {
  const cookies = await chrome.cookies.getAll({ domain: "roblox.com", name: COOKIE_NAME });
  for (const cookie of cookies) {
    const details = {
      url: "https://" + cookie.domain.replace(/^\./, "") + (cookie.path || "/"),
      name: COOKIE_NAME,
      storeId: cookie.storeId,
    };
    if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;
    await chrome.cookies.remove(details);
  }
}

async function setCookie(value, expirationDate) {
  const result = await chrome.cookies.set({
    url: ROBLOX_URL,
    name: COOKIE_NAME,
    value,
    domain: ".roblox.com",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    expirationDate: expirationDate || Math.floor(Date.now() / 1000) + 31536000,
  });
  if (!result || result.value !== value) throw new Error("Cookie не установлена");
}

async function fetchUser() {
  const response = await fetch("https://users.roblox.com/v1/users/authenticated", {
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) return null;
  return response.json();
}

async function reloadTabs() {
  const tabs = await chrome.tabs.query({ url: "*://*.roblox.com/*" });
  if (!tabs.length) {
    await chrome.tabs.create({ url: ROBLOX_URL + "/home" });
    return;
  }
  await Promise.all(tabs.filter((tab) => tab.id).map((tab) => chrome.tabs.reload(tab.id, { bypassCache: true })));
}

async function showBadge(text, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }).catch(() => {}), 2500);
}

async function quickSwitch(accountId) {
  const accounts = await getAccounts();
  const target = accounts.find((account) => String(account.id) === String(accountId));
  if (!target) throw new Error("Аккаунт не найден");
  const previous = await getCookie();
  if (previous && previous.value === target.cookieValue) {
    await showBadge("✓", "#2783de");
    return;
  }

  try {
    await removeCookies();
    await setCookie(target.cookieValue, target.expirationDate);
    const user = await fetchUser();
    if (!user || String(user.id) !== String(target.id)) throw new Error("Roblox отклонил сессию");
    target.sessionInvalid = false;
    target.lastSuccessfulAt = Date.now();
    target.lastError = "";
    target.failureCount = 0;
    target.username = user.name || target.username;
    target.displayName = user.displayName || target.displayName;
    await setAccounts(accounts);
    await reloadTabs();
    await showBadge("✓", "#2783de");
  } catch (error) {
    target.sessionInvalid = true;
    target.lastFailureAt = Date.now();
    target.lastError = error.message;
    target.failureCount = (target.failureCount || 0) + 1;
    await setAccounts(accounts);
    await removeCookies();
    if (previous && previous.value) await setCookie(previous.value, previous.expirationDate);
    await showBadge("!", "#e56458");
    throw error;
  }
}

function removeAllMenus() {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function createMenu(properties) {
  return new Promise((resolve, reject) => {
    chrome.contextMenus.create(properties, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

async function rebuildMenus() {
  await removeAllMenus();
  const accounts = (await getAccounts())
    .slice()
    .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite) || (a.order ?? 0) - (b.order ?? 0))
    .slice(0, 20);
  await createMenu({ id: "ram-root", title: "Быстрое переключение", contexts: ["action"] });
  if (!accounts.length) {
    await createMenu({ id: "ram-empty", parentId: "ram-root", title: "Нет сохранённых аккаунтов", enabled: false, contexts: ["action"] });
    return;
  }
  for (const account of accounts) {
    const title = (account.favorite ? "★ " : "") + (account.alias || account.displayName || account.username || "Аккаунт");
    await createMenu({
      id: MENU_PREFIX + encodeURIComponent(String(account.id)),
      parentId: "ram-root",
      title: title.slice(0, 64),
      contexts: ["action"],
    });
  }
}

let menuRebuildRunning = false;
let menuRebuildRequested = false;

function scheduleMenuRebuild() {
  menuRebuildRequested = true;
  if (menuRebuildRunning) return;
  menuRebuildRunning = true;

  (async () => {
    try {
      while (menuRebuildRequested) {
        menuRebuildRequested = false;
        await rebuildMenus();
      }
    } finally {
      menuRebuildRunning = false;
      if (menuRebuildRequested) scheduleMenuRebuild();
    }
  })().catch(() => {});
}

chrome.runtime.onInstalled.addListener(scheduleMenuRebuild);
chrome.runtime.onStartup.addListener(scheduleMenuRebuild);
chrome.storage.onChanged.addListener(scheduleMenuRebuild);
chrome.contextMenus.onClicked.addListener((info) => {
  if (!String(info.menuItemId).startsWith(MENU_PREFIX)) return;
  const id = decodeURIComponent(String(info.menuItemId).slice(MENU_PREFIX.length));
  quickSwitch(id).catch(() => {});
});

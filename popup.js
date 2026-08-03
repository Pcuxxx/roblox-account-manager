"use strict";

const ROBLOX_URL = "https://www.roblox.com";
const COOKIE_NAME = ".ROBLOSECURITY";
const COOKIE_DOMAIN = ".roblox.com";
const STORE_KEY = "accounts";
const SETTINGS_KEY = "settings";
const SYNC_META_KEY = "accounts_meta_v2";
const SYNC_CHUNK_PREFIX = "accounts_chunk_v2_";
const SYNC_CHUNK_BYTES = 7000;
const ONE_YEAR_S = 60 * 60 * 24 * 365;
const FETCH_TIMEOUT = 5000;
const SWITCH_VERIFY_DELAY = 250;

const CHECK_SVG =
  '<svg class="check" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M13.5 4.5 6.5 11.5 3 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

const PLAY_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 5 7 5-7 5V5Z" fill="currentColor"/></svg>';
const MORE_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="5" cy="10" r="1.35" fill="currentColor"/><circle cx="10" cy="10" r="1.35" fill="currentColor"/><circle cx="15" cy="10" r="1.35" fill="currentColor"/></svg>';
const DELETE_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8m0-8-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const DRAG_SVG = '<svg viewBox="0 0 12 18" aria-hidden="true"><circle cx="3" cy="4" r="1"/><circle cx="9" cy="4" r="1"/><circle cx="3" cy="9" r="1"/><circle cx="9" cy="9" r="1"/><circle cx="3" cy="14" r="1"/><circle cx="9" cy="14" r="1"/></svg>';

const $currentCard = document.getElementById("currentCard");
const $currentActions = document.getElementById("currentActions");
const $list = document.getElementById("list");
const $count = document.getElementById("count");
const $toast = document.getElementById("toast");
const $settingsBtn = document.getElementById("settingsBtn");
const $settingsPanel = document.getElementById("settingsPanel");
const $syncToggle = document.getElementById("syncToggle");
const $searchInput = document.getElementById("searchInput");
const $exportBtn = document.getElementById("exportBtn");
const $importBtn = document.getElementById("importBtn");
const $importFile = document.getElementById("importFile");
const $placeInput = document.getElementById("placeInput");
const $launchActiveBtn = document.getElementById("launchActiveBtn");
const $accountModal = document.getElementById("accountModal");
const $modalTitle = document.getElementById("modalTitle");
const $modalCloseBtn = document.getElementById("modalCloseBtn");
const $aliasInput = document.getElementById("aliasInput");
const $groupInput = document.getElementById("groupInput");
const $noteInput = document.getElementById("noteInput");
const $defaultPlaceInput = document.getElementById("defaultPlaceInput");
const $favoriteInput = document.getElementById("favoriteInput");
const $saveAccountBtn = document.getElementById("saveAccountBtn");
const $editorTab = document.getElementById("editorTab");
const $diagnosticsTab = document.getElementById("diagnosticsTab");
const $diagnosticsContent = document.getElementById("diagnosticsContent");
const $checkAccountBtn = document.getElementById("checkAccountBtn");

let dragSourceId = null;
let lastAccounts = [];
let lastActiveId = null;
let actionBusy = false;
let editingAccountId = null;

// ===== Helpers =====
function timedFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);

  return fetch(url, {
    ...opts,
    cache: "no-store",
    signal: ctrl.signal,
  }).finally(() => clearTimeout(timer));
}

async function getCurrentCookie() {
  try {
    return await chrome.cookies.get({
      url: ROBLOX_URL,
      name: COOKIE_NAME,
    });
  } catch {
    return null;
  }
}

async function setCookie(value, expirationDate) {
  const cookie = await chrome.cookies.set({
    url: ROBLOX_URL,
    name: COOKIE_NAME,
    value,
    domain: COOKIE_DOMAIN,
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    expirationDate:
      expirationDate || Math.floor(Date.now() / 1000) + ONE_YEAR_S,
  });
  if (!cookie || cookie.value !== value) {
    throw new Error("Браузер не подтвердил установку cookie");
  }
  return cookie;
}

async function removeCookie() {
  const cookies = await chrome.cookies.getAll({
    domain: "roblox.com",
    name: COOKIE_NAME,
  });

  for (const cookie of cookies) {
    const host = cookie.domain.replace(/^\./, "");
    const details = {
      url: "https://" + host + (cookie.path || "/"),
      name: COOKIE_NAME,
      storeId: cookie.storeId,
    };
    if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;
    await chrome.cookies.remove(details);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setBusy(value) {
  actionBusy = value;
  document.querySelectorAll("button, input, textarea").forEach((el) => {
    if (el !== $searchInput) el.disabled = value;
  });
}

async function fetchAuthedUser() {
  try {
    const res = await timedFetch(
      "https://users.roblox.com/v1/users/authenticated",
      { credentials: "include" }
    );

    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchAvatar(userId) {
  try {
    const url =
      "https://thumbnails.roblox.com/v1/users/avatar-headshot" +
      "?userIds=" +
      encodeURIComponent(userId) +
      "&size=48x48&format=Png&isCircular=true";

    const res = await timedFetch(url);

    if (!res.ok) return null;

    const data = await res.json();
    return data && data.data && data.data[0]
      ? data.data[0].imageUrl
      : null;
  } catch {
    return null;
  }
}

async function fetchPremiumStatus(userId) {
  try {
    const res = await timedFetch(
      "https://premiumfeatures.roblox.com/v1/users/" +
        encodeURIComponent(userId) +
        "/validate-membership",
      { credentials: "include" }
    );

    if (!res.ok) return false;

    const data = await res.json();
    return data === true;
  } catch {
    return false;
  }
}

// ===== Settings (sync toggle) =====
async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return Object.assign({ syncEnabled: false }, data[SETTINGS_KEY] || {});
}

async function setSettings(patch) {
  const current = await getSettings();
  const next = Object.assign({}, current, patch);
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

async function getStorageArea() {
  const settings = await getSettings();
  return settings.syncEnabled ? chrome.storage.sync : chrome.storage.local;
}

function splitSyncAccounts(accounts) {
  const chunks = [];
  let current = [];
  for (const account of accounts) {
    const candidate = current.concat(account);
    if (new TextEncoder().encode(JSON.stringify(candidate)).length > SYNC_CHUNK_BYTES) {
      if (!current.length) throw new Error("Одна запись аккаунта превышает лимит синхронизации");
      chunks.push(current);
      current = [account];
    } else {
      current = candidate;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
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

async function writeSyncAccounts(accounts) {
  const chunks = splitSyncAccounts(accounts);
  const old = await chrome.storage.sync.get(null);
  const values = {};
  chunks.forEach((chunk, index) => { values[SYNC_CHUNK_PREFIX + index] = chunk; });
  if (Object.keys(values).length) await chrome.storage.sync.set(values);
  await chrome.storage.sync.set({ [SYNC_META_KEY]: { chunks: chunks.length, updatedAt: Date.now() } });
  const stale = Object.keys(old).filter((key) =>
    key === STORE_KEY || (key.startsWith(SYNC_CHUNK_PREFIX) && Number(key.slice(SYNC_CHUNK_PREFIX.length)) >= chunks.length)
  );
  if (stale.length) await chrome.storage.sync.remove(stale);
}

async function enableSync() {
  const localData = await chrome.storage.local.get(STORE_KEY);
  const localAccounts = Array.isArray(localData[STORE_KEY])
    ? localData[STORE_KEY]
    : [];

  const syncAccounts = await readSyncAccounts();

  if (syncAccounts.length) {
    const merged = syncAccounts.slice();
    for (const local of localAccounts) {
      const index = merged.findIndex((item) => String(item.id) === String(local.id));
      if (index === -1) merged.push(local);
      else if ((local.savedAt || 0) > (merged[index].savedAt || 0)) merged[index] = local;
    }
    await writeSyncAccounts(merged.map((account, index) => ({ ...account, order: index })));
    await setSettings({ syncEnabled: true });
    toast("Локальные и синхронные аккаунты объединены");
    return true;
  }

  try {
    await writeSyncAccounts(localAccounts);
  } catch {
    toast("Список слишком большой для синхронизации Chrome", true);
    return false;
  }

  await setSettings({ syncEnabled: true });
  toast("Синхронизация включена");
  return true;
}

async function disableSync() {
  const syncAccounts = await readSyncAccounts();

  if (syncAccounts.length) {
    await chrome.storage.local.set({ [STORE_KEY]: syncAccounts });
  }

  await setSettings({ syncEnabled: false });
  toast("Синхронизация выключена, аккаунты сохранены локально");
  return true;
}

// ===== Accounts storage =====
async function getAccounts() {
  const settings = await getSettings();
  const area = settings.syncEnabled ? chrome.storage.sync : chrome.storage.local;
  const data = settings.syncEnabled ? null : await area.get(STORE_KEY);
  let accounts = settings.syncEnabled
    ? await readSyncAccounts()
    : (Array.isArray(data[STORE_KEY]) ? data[STORE_KEY] : []);

  const needsMigration = accounts.some((a) => typeof a.order !== "number");

  if (needsMigration && accounts.length) {
    accounts = accounts
      .slice()
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
      .map((a, i) => ({ ...a, order: i }));

    if (settings.syncEnabled) await writeSyncAccounts(accounts);
    else await area.set({ [STORE_KEY]: accounts });
  }

  return accounts;
}

async function setAccounts(accounts) {
  const settings = await getSettings();
  if (settings.syncEnabled) await writeSyncAccounts(accounts);
  else await chrome.storage.local.set({ [STORE_KEY]: accounts });
}

function isExpired(acc) {
  return (
    acc.sessionInvalid === true ||
    typeof acc.expirationDate === "number" &&
    acc.expirationDate > 0 &&
    acc.expirationDate * 1000 < Date.now()
  );
}

async function reloadRobloxTabs() {
  try {
    const tabs = await chrome.tabs.query({
      url: "*://*.roblox.com/*",
    });

    if (!tabs.length) {
      await chrome.tabs.create({
        url: ROBLOX_URL + "/home",
      });
      return;
    }

    for (const tab of tabs) {
      if (tab.id) {
        chrome.tabs.reload(tab.id, {
          bypassCache: true,
        });
      }
    }
  } catch {
    // ignore
  }
}

let toastTimer = null;

function toast(message, isError = false) {
  $toast.textContent = message;
  $toast.classList.toggle("error", !!isError);
  $toast.classList.add("show");

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $toast.classList.remove("show");
  }, 2400);
}

function parsePlaceId(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  if (/^\d{1,20}$/.test(text)) return text;
  try {
    const url = new URL(text);
    const queryId = url.searchParams.get("placeId") || url.searchParams.get("placeid");
    if (queryId && /^\d{1,20}$/.test(queryId)) return queryId;
    const match = url.pathname.match(/\/games\/(\d+)/i);
    return match ? match[1] : null;
  } catch {
    const match = text.match(/(?:placeId=|\/games\/)(\d+)/i);
    return match ? match[1] : null;
  }
}

async function launchPlace(placeId) {
  const parsed = parsePlaceId(placeId);
  if (!parsed) throw new Error("Укажите корректную ссылку на игру или Place ID");
  await chrome.tabs.create({
    url: "https://www.roblox.com/games/start?placeId=" + encodeURIComponent(parsed),
  });
}

function formatDate(timestamp) {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "medium" });
}

function addDiagnostic(label, value, state = "") {
  const key = document.createElement("div");
  key.className = "diag-label";
  key.textContent = label;
  const result = document.createElement("div");
  result.className = "diag-value" + (state ? " diag-" + state : "");
  result.textContent = value;
  $diagnosticsContent.append(key, result);
}

function renderDiagnostics(account) {
  $diagnosticsContent.innerHTML = "";
  const expired = typeof account.expirationDate === "number" && account.expirationDate * 1000 < Date.now();
  const status = account.sessionInvalid ? "Требуется повторный вход" : expired ? "Истёк срок cookie" : "Нет известных ошибок";
  addDiagnostic("Состояние", status, account.sessionInvalid || expired ? "bad" : "ok");
  addDiagnostic("Roblox ID", String(account.id));
  addDiagnostic("Сохранён", formatDate(account.savedAt));
  addDiagnostic("Cookie истекает", account.expirationDate ? formatDate(account.expirationDate * 1000) : "Сессионная");
  addDiagnostic("Успешный вход", formatDate(account.lastSuccessfulAt));
  addDiagnostic("Последняя ошибка", formatDate(account.lastFailureAt));
  addDiagnostic("Число ошибок", String(account.failureCount || 0));
  addDiagnostic("Причина", account.lastError || "—", account.lastError ? "bad" : "");
}

// ===== DOM builders =====
function makeAvatar(url, size) {
  const wrap = document.createElement("div");
  wrap.className = "avatar avatar-" + size + (url ? "" : " shimmer");

  if (url) {
    const img = document.createElement("img");
    img.alt = "";
    img.style.opacity = "0";
    img.style.transition = "opacity 0.2s";

    img.onload = () => {
      img.style.opacity = "1";
      wrap.classList.remove("shimmer");
    };

    img.onerror = () => {
      img.remove();
      wrap.classList.add("shimmer");
    };

    img.src = url;
    wrap.appendChild(img);
  }

  return wrap;
}

const PREMIUM_SVG =
  '<svg viewBox="0 0 94.332 94.332" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
  '<path fill="currentColor" d="M85.756.0002a8.5756 8.5756 0 0 1 8.5757 8.5756v77.1807a8.5756 8.5756 0 0 1-8.3077 8.5713l-.2678.004H45.022v-8.5758h40.7342V8.5755H8.5756v85.7562A8.5756 8.5756 0 0 1 0 85.7561V8.5755A8.5756 8.5756 0 0 1 8.3076.0041L8.5756 0Zm-6.4317 15.0074v64.3172h-8.5756V23.5832H23.583v70.7485h-8.5756V15.0076ZM45.022 64.3174v-8.5757h10.7195V38.5905H38.5903v55.7412h-8.5756V30.0149h34.3025v34.3025Zm25.7267 6.4317v8.5757H45.022v-8.5757Z"/>' +
  "</svg>";

function makePremiumBadge() {
  const badge = document.createElement("span");
  badge.className = "badge-premium";
  badge.title = "Roblox Premium";
  badge.innerHTML = PREMIUM_SVG;
  return badge;
}

function makeMeta(displayName, username, isPremium) {
  const wrap = document.createElement("div");
  wrap.className = "acc-meta";

  const nameRow = document.createElement("div");
  nameRow.className = "acc-name-row";

  const name = document.createElement("span");
  name.className = "acc-name";
  name.textContent = displayName || username || "Аккаунт";
  nameRow.appendChild(name);

  if (isPremium) {
    nameRow.appendChild(makePremiumBadge());
  }

  const user = document.createElement("div");
  user.className = "acc-username";
  user.textContent = username ? "@" + username : "";

  wrap.appendChild(nameRow);
  wrap.appendChild(user);

  return wrap;
}

function makeSkeletonMeta() {
  const wrap = document.createElement("div");
  wrap.className = "acc-meta";

  const line1 = document.createElement("div");
  line1.className = "shimmer";
  line1.style.cssText =
    "height:14px;width:110px;border-radius:4px;margin-bottom:5px;";

  const line2 = document.createElement("div");
  line2.className = "shimmer";
  line2.style.cssText = "height:11px;width:72px;border-radius:4px;";

  wrap.appendChild(line1);
  wrap.appendChild(line2);

  return wrap;
}

// ===== Drag and drop =====
function attachDragHandlers(handle, row, accId) {
  handle.draggable = true;

  handle.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  handle.addEventListener("dragstart", (event) => {
    dragSourceId = String(accId);
    row.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(accId));
  });

  handle.addEventListener("dragend", () => {
    row.classList.remove("dragging");
    dragSourceId = null;
    document
      .querySelectorAll(".row.drag-over")
      .forEach((el) => el.classList.remove("drag-over"));
  });
}

async function reorderAccounts(sourceId, targetId) {
  const accounts = await getAccounts();
  const sorted = accounts
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const fromIdx = sorted.findIndex((a) => String(a.id) === String(sourceId));
  const toIdx = sorted.findIndex((a) => String(a.id) === String(targetId));

  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;

  const [moved] = sorted.splice(fromIdx, 1);
  sorted.splice(toIdx, 0, moved);

  const reordered = sorted.map((a, i) => ({ ...a, order: i }));
  await setAccounts(reordered);

  const cookie = await getCurrentCookie();
  const activeAcc =
    cookie && cookie.value
      ? reordered.find((a) => a.cookieValue === cookie.value)
      : null;

  renderList(reordered, activeAcc ? activeAcc.id : null);
}

// ===== Sync =====
async function syncActiveAccount(cookie, authedUser, refreshPremium = true) {
  if (!cookie || !cookie.value || !authedUser || !authedUser.id) return;

  const accounts = await getAccounts();
  const idx = accounts.findIndex((a) => String(a.id) === String(authedUser.id));

  if (idx === -1) return;

  const old = accounts[idx];
  const isPremium = refreshPremium
    ? await fetchPremiumStatus(authedUser.id)
    : !!old.isPremium;

  const changed =
    old.cookieValue !== cookie.value ||
    old.expirationDate !== cookie.expirationDate ||
    old.username !== authedUser.name ||
    old.displayName !== authedUser.displayName ||
    !!old.isPremium !== isPremium;

  if (!changed) return;

  accounts[idx] = {
    ...old,
    cookieValue: cookie.value,
    expirationDate: cookie.expirationDate,
    username: authedUser.name || old.username,
    displayName: authedUser.displayName || old.displayName,
    isPremium,
  };

  await setAccounts(accounts);
}

// ===== Render =====
function renderCurrent(cookie, meta, avatarUrl) {
  $currentCard.innerHTML = "";
  $currentActions.innerHTML = "";

  if (!cookie || !cookie.value) {
    const empty = document.createElement("div");
    empty.className = "current-empty";
    empty.textContent = "Войдите на roblox.com, затем сохраните аккаунт.";
    $currentCard.appendChild(empty);
    return;
  }

  const card = document.createElement("div");
  card.className = "current-card";

  card.appendChild(makeAvatar(avatarUrl || null, 40));

  if (meta) {
    card.appendChild(makeMeta(meta.displayName, meta.username, meta.isPremium));
  } else {
    card.appendChild(makeSkeletonMeta());
  }

  $currentCard.appendChild(card);

  const save = document.createElement("button");
  save.className = "btn btn-primary";
  save.textContent = "Сохранить";
  save.onclick = saveCurrentAccount;

  const logout = document.createElement("button");
  logout.className = "btn btn-ghost";
  logout.textContent = "Выйти";
  logout.onclick = logoutCurrent;

  $currentActions.appendChild(save);
  $currentActions.appendChild(logout);
}

function renderList(accounts, activeId) {
  lastAccounts = accounts.slice();
  lastActiveId = activeId;
  $count.textContent = accounts.length ? String(accounts.length) : "";
  $list.innerHTML = "";

  if (!accounts.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Пока пусто. Сохраните текущий аккаунт.";
    $list.appendChild(empty);
    return;
  }

  const query = ($searchInput.value || "").trim().toLocaleLowerCase("ru");
  const sorted = accounts
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .filter((a) => {
      if (!query) return true;
      return [a.displayName, a.username, a.alias]
        .filter(Boolean)
        .some((value) => String(value).toLocaleLowerCase("ru").includes(query));
    });

  if (!sorted.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Ничего не найдено";
    $list.appendChild(empty);
    return;
  }

  sorted.forEach((acc) => {
    const active = String(acc.id) === String(activeId);
    const expired = isExpired(acc);

    const row = document.createElement("button");
    row.type = "button";
    row.className =
      "row" + (active ? " active" : "") + (expired ? " expired" : "");

    if (!active) {
      row.title = expired
        ? "Токен мог протухнуть, но можно попробовать переключиться"
        : "Переключиться";
      row.onclick = () => switchAccount(acc.id);
    } else {
      row.title = "Этот аккаунт уже активен";
      row.setAttribute("aria-disabled", "true");
    }

    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.title = "Перетащите, чтобы изменить порядок";
    handle.innerHTML = DRAG_SVG;
    attachDragHandlers(handle, row, acc.id);
    row.appendChild(handle);

    row.appendChild(makeAvatar(acc.avatarUrl, 32));
    row.appendChild(makeMeta(acc.alias || acc.displayName, acc.username, acc.isPremium));

    if (acc.favorite) {
      const favorite = document.createElement("span");
      favorite.className = "favorite-star";
      favorite.title = "Закреплён";
      favorite.textContent = "★";
      row.appendChild(favorite);
    }

    if (acc.group) {
      const group = document.createElement("span");
      group.className = "group-chip";
      group.title = acc.group;
      group.textContent = acc.group;
      row.appendChild(group);
    }

    if (expired) {
      const badge = document.createElement("span");
      badge.className = "badge-expired";
      badge.textContent = acc.sessionInvalid ? "Нужен вход" : "Истёк";
      row.appendChild(badge);
    }

    const checkWrap = document.createElement("span");
    checkWrap.innerHTML = CHECK_SVG;
    row.appendChild(checkWrap.firstChild);

    const play = document.createElement("span");
    play.className = "row-tool";
    play.title = "Запустить игру этим аккаунтом";
    play.innerHTML = PLAY_SVG;
    play.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const placeId = parsePlaceId($placeInput.value) || parsePlaceId(acc.defaultPlaceId);
      if (!placeId) {
        toast("Сначала укажите игру или сохраните её в редакторе", true);
        $placeInput.focus();
        return;
      }
      switchAccount(acc.id, { placeId });
    };
    row.appendChild(play);

    const edit = document.createElement("span");
    edit.className = "row-tool";
    edit.title = "Редактор и диагностика";
    edit.innerHTML = MORE_SVG;
    edit.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      openAccountModal(acc.id);
    };
    row.appendChild(edit);

    const del = document.createElement("span");
    del.className = "row-del";
    del.title = "Удалить";
    del.innerHTML = DELETE_SVG;

    del.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      deleteAccount(acc.id);
    };

    row.appendChild(del);

    row.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (!dragSourceId || dragSourceId === String(acc.id)) return;
      row.classList.add("drag-over");
    });

    row.addEventListener("dragleave", () => {
      row.classList.remove("drag-over");
    });

    row.addEventListener("drop", (event) => {
      event.preventDefault();
      row.classList.remove("drag-over");
      const sourceId =
        event.dataTransfer.getData("text/plain") || dragSourceId;
      if (!sourceId || sourceId === String(acc.id)) return;
      reorderAccounts(sourceId, acc.id);
    });

    $list.appendChild(row);
  });
}

function showModalTab(name) {
  const editor = name === "editor";
  $editorTab.hidden = !editor;
  $diagnosticsTab.hidden = editor;
  document.querySelectorAll(".modal-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.tab === name);
  });
}

async function openAccountModal(accountId, tab = "editor") {
  const accounts = await getAccounts();
  const account = accounts.find((item) => String(item.id) === String(accountId));
  if (!account) return;
  editingAccountId = account.id;
  $modalTitle.textContent = account.alias || account.displayName || account.username || "Аккаунт";
  $aliasInput.value = account.alias || "";
  $groupInput.value = account.group || "";
  $noteInput.value = account.note || "";
  $defaultPlaceInput.value = account.defaultPlaceId || "";
  $favoriteInput.checked = account.favorite === true;
  renderDiagnostics(account);
  showModalTab(tab);
  $accountModal.hidden = false;
}

function closeAccountModal() {
  $accountModal.hidden = true;
  editingAccountId = null;
}

async function saveAccountEdits() {
  const accounts = await getAccounts();
  const account = accounts.find((item) => String(item.id) === String(editingAccountId));
  if (!account) return;
  const defaultText = $defaultPlaceInput.value.trim();
  const defaultPlaceId = defaultText ? parsePlaceId(defaultText) : null;
  if (defaultText && !defaultPlaceId) {
    toast("Некорректная игра по умолчанию", true);
    return;
  }
  account.alias = $aliasInput.value.trim();
  account.group = $groupInput.value.trim();
  account.note = $noteInput.value.trim();
  account.defaultPlaceId = defaultPlaceId || "";
  account.favorite = $favoriteInput.checked;
  await setAccounts(accounts);
  renderList(accounts, lastActiveId);
  $modalTitle.textContent = account.alias || account.displayName || account.username || "Аккаунт";
  toast("Изменения сохранены");
}

async function diagnoseAccount(accountId) {
  if (actionBusy) return;
  setBusy(true);
  const accounts = await getAccounts();
  const target = accounts.find((item) => String(item.id) === String(accountId));
  const previousCookie = await getCurrentCookie();
  try {
    const alreadyActive = previousCookie && previousCookie.value === target.cookieValue;
    if (!alreadyActive) {
      await removeCookie();
      await setCookie(target.cookieValue, target.expirationDate);
    }
    await delay(SWITCH_VERIFY_DELAY);
    const installed = await getCurrentCookie();
    const user = await fetchAuthedUser();
    if (!installed || installed.value !== target.cookieValue || !user || String(user.id) !== String(target.id)) {
      throw new Error("Roblox отклонил сохранённую сессию");
    }
    target.sessionInvalid = false;
    target.lastSuccessfulAt = Date.now();
    target.lastError = "";
    target.failureCount = 0;
    target.username = user.name || target.username;
    target.displayName = user.displayName || target.displayName;
    toast("Сессия исправна");
  } catch (error) {
    target.sessionInvalid = true;
    target.lastFailureAt = Date.now();
    target.lastError = error.message;
    target.failureCount = (target.failureCount || 0) + 1;
    toast(error.message, true);
  } finally {
    try {
      if (!previousCookie || previousCookie.value !== target.cookieValue) {
        await removeCookie();
        if (previousCookie && previousCookie.value) {
          await setCookie(previousCookie.value, previousCookie.expirationDate);
        }
      }
    } catch (restoreError) {
      target.lastError = "Проверка завершена, но возврат исходной сессии не удался: " + restoreError.message;
      target.lastFailureAt = Date.now();
      toast(target.lastError, true);
    }
    try {
      await setAccounts(accounts);
      renderList(accounts, lastActiveId);
      renderDiagnostics(target);
    } finally {
      setBusy(false);
    }
  }
}

// ===== Actions =====
async function saveCurrentAccount() {
  if (actionBusy) return;
  setBusy(true);
  try {
  const cookie = await getCurrentCookie();

  if (!cookie || !cookie.value) {
    toast("Вы не вошли в Roblox", true);
    return;
  }

  const [user, accounts] = await Promise.all([
    fetchAuthedUser(),
    getAccounts(),
  ]);

  if (!user || !user.id) {
    toast("Roblox не подтвердил текущую сессию", true);
    return;
  }

  const id = user.id;

  const [avatarUrl, isPremium] =
    user && user.id
      ? await Promise.all([fetchAvatar(user.id), fetchPremiumStatus(user.id)])
      : [null, false];

  const idx = accounts.findIndex((a) => String(a.id) === String(id));
  const minOrder = accounts.length
    ? Math.min(...accounts.map((a) => a.order ?? 0))
    : 0;

  const account = {
    ...(idx !== -1 ? accounts[idx] : {}),
    id,
    username: (user && user.name) || "",
    displayName: (user && user.displayName) || "",
    avatarUrl: avatarUrl || "",
    isPremium: !!isPremium,
    cookieValue: cookie.value,
    expirationDate: cookie.expirationDate,
    savedAt: Date.now(),
    sessionInvalid: false,
    lastSuccessfulAt: Date.now(),
    lastError: "",
    failureCount: 0,
    order: idx !== -1 ? accounts[idx].order ?? minOrder - 1 : minOrder - 1,
  };

  if (idx !== -1) {
    accounts[idx] = account;
    toast("Аккаунт обновлён");
  } else {
    accounts.push(account);
    toast("Аккаунт сохранён");
  }

  await setAccounts(accounts);

  renderCurrent(
    cookie,
    {
      displayName: account.displayName,
      username: account.username,
      isPremium: account.isPremium,
    },
    account.avatarUrl
  );

  renderList(accounts, id);
  } catch (error) {
    toast("Не удалось сохранить: " + error.message, true);
  } finally {
    setBusy(false);
  }
}

async function switchAccount(accId, options = {}) {
  if (actionBusy) return;
  setBusy(true);
  try {
  const [cookie, accounts] = await Promise.all([
    getCurrentCookie(),
    getAccounts(),
  ]);

  const target = accounts.find((a) => String(a.id) === String(accId));

  if (!target) return;

  // Защита от переподключения на уже активный аккаунт.
  if (cookie && cookie.value && target.cookieValue === cookie.value) {
    toast("Этот аккаунт уже активен");
    renderList(accounts, target.id);
    if (options.placeId) {
      await launchPlace(options.placeId);
      setTimeout(() => window.close(), 250);
    }
    return;
  }

  // Перед переключением обновляем cookie аккаунта, с которого уходим.
  const previousCookie = cookie ? { ...cookie } : null;
  const authed = cookie && cookie.value ? await fetchAuthedUser() : null;
  if (authed && authed.id) await syncActiveAccount(cookie, authed, false);

  await removeCookie();
  await setCookie(target.cookieValue, target.expirationDate);

  await delay(SWITCH_VERIFY_DELAY);
  const installed = await getCurrentCookie();
  const verifiedUser = await fetchAuthedUser();
  const switchValid =
    installed && installed.value === target.cookieValue &&
    verifiedUser && String(verifiedUser.id) === String(target.id);

  if (!switchValid) {
    const latest = await getAccounts();
    const failed = latest.find((a) => String(a.id) === String(target.id));
    if (failed) {
      failed.sessionInvalid = true;
      failed.lastFailureAt = Date.now();
      failed.lastError = verifiedUser
        ? "Получен другой Roblox ID: " + verifiedUser.id
        : "Roblox отклонил сохранённую сессию";
      failed.failureCount = (failed.failureCount || 0) + 1;
    }
    await setAccounts(latest);
    await removeCookie();
    if (previousCookie && previousCookie.value) {
      await setCookie(previousCookie.value, previousCookie.expirationDate);
    }
    renderList(latest, authed ? authed.id : null);
    toast("Сессия аккаунта недействительна — вход восстановлен", true);
    return;
  }

  const latestAccounts = await getAccounts();
  const verifiedTarget = latestAccounts.find((a) => String(a.id) === String(target.id));
  if (verifiedTarget) {
    verifiedTarget.sessionInvalid = false;
    verifiedTarget.lastSuccessfulAt = Date.now();
    verifiedTarget.lastError = "";
    verifiedTarget.failureCount = 0;
    verifiedTarget.username = verifiedUser.name || verifiedTarget.username;
    verifiedTarget.displayName = verifiedUser.displayName || verifiedTarget.displayName;
    await setAccounts(latestAccounts);
  }

  toast(
    "Переключено на " + (target.displayName || target.username || "аккаунт")
  );

  renderCurrent(
    { value: target.cookieValue, expirationDate: target.expirationDate },
    {
      displayName: target.displayName,
      username: target.username,
      isPremium: target.isPremium,
    },
    target.avatarUrl
  );

  renderList(latestAccounts, target.id);

  await reloadRobloxTabs();

  if (options.placeId) await launchPlace(options.placeId);

  setTimeout(() => {
    window.close();
  }, 400);
  } catch (error) {
    toast("Переключение не удалось: " + error.message, true);
  } finally {
    setBusy(false);
  }
}

async function deleteAccount(accId) {
  const [cookie, accountsRaw] = await Promise.all([
    getCurrentCookie(),
    getAccounts(),
  ]);

  let accounts = accountsRaw.slice();

  const activeBeforeDelete =
    cookie && cookie.value
      ? accounts.find((a) => a.cookieValue === cookie.value)
      : null;

  accounts = accounts.filter((a) => String(a.id) !== String(accId));

  await setAccounts(accounts);

  toast("Аккаунт удалён");

  const activeAfterDelete =
    activeBeforeDelete && activeBeforeDelete.id !== accId
      ? activeBeforeDelete.id
      : null;

  renderList(accounts, activeAfterDelete);
}

async function logoutCurrent() {
  await removeCookie();

  toast("Вышли из аккаунта");

  const accounts = await getAccounts();

  renderCurrent(null, null, null);
  renderList(accounts, null);

  await reloadRobloxTabs();
}

// ===== Search and backups =====
function normalizeImportedAccount(value, index) {
  if (!value || typeof value !== "object") return null;
  if ((!value.id && value.id !== 0) || typeof value.cookieValue !== "string" || !value.cookieValue) return null;
  return {
    id: value.id,
    username: typeof value.username === "string" ? value.username : "",
    displayName: typeof value.displayName === "string" ? value.displayName : "",
    alias: typeof value.alias === "string" ? value.alias : "",
    group: typeof value.group === "string" ? value.group : "",
    note: typeof value.note === "string" ? value.note : "",
    defaultPlaceId: parsePlaceId(value.defaultPlaceId) || "",
    favorite: value.favorite === true,
    avatarUrl: typeof value.avatarUrl === "string" && /^https:\/\//.test(value.avatarUrl) ? value.avatarUrl : "",
    isPremium: value.isPremium === true,
    cookieValue: value.cookieValue,
    expirationDate: Number.isFinite(value.expirationDate) ? value.expirationDate : undefined,
    savedAt: Number.isFinite(value.savedAt) ? value.savedAt : Date.now(),
    order: Number.isFinite(value.order) ? value.order : index,
    sessionInvalid: value.sessionInvalid === true,
    lastSuccessfulAt: Number.isFinite(value.lastSuccessfulAt) ? value.lastSuccessfulAt : undefined,
    lastFailureAt: Number.isFinite(value.lastFailureAt) ? value.lastFailureAt : undefined,
    lastError: typeof value.lastError === "string" ? value.lastError : "",
    failureCount: Number.isFinite(value.failureCount) ? Math.max(0, value.failureCount) : 0,
  };
}

async function exportAccounts() {
  const accounts = await getAccounts();
  if (!accounts.length) {
    toast("Список аккаунтов пуст", true);
    return;
  }
  const payload = JSON.stringify({
    format: "roblox-account-manager",
    version: 2,
    exportedAt: new Date().toISOString(),
    accounts,
  }, null, 2);
  const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "roblox-accounts-" + new Date().toISOString().slice(0, 10) + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Резервная копия экспортирована");
}

async function importAccounts(file) {
  try {
    const parsed = JSON.parse(await file.text());
    const source = Array.isArray(parsed) ? parsed : parsed && parsed.accounts;
    if (!Array.isArray(source)) throw new Error("неверный формат файла");
    const imported = source.map(normalizeImportedAccount).filter(Boolean);
    if (!imported.length) throw new Error("в файле нет аккаунтов");

    const current = await getAccounts();
    const merged = current.slice();
    for (const account of imported) {
      const idx = merged.findIndex((item) => String(item.id) === String(account.id));
      if (idx === -1) merged.push(account);
      else if (account.savedAt >= (merged[idx].savedAt || 0)) merged[idx] = account;
    }
    const normalized = merged
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((account, index) => ({ ...account, order: index }));
    await setAccounts(normalized);
    const cookie = await getCurrentCookie();
    const active = cookie ? normalized.find((a) => a.cookieValue === cookie.value) : null;
    renderList(normalized, active ? active.id : null);
    toast("Импортировано: " + imported.length);
  } catch (error) {
    toast("Импорт не удался: " + error.message, true);
  } finally {
    $importFile.value = "";
  }
}

function initToolbar() {
  $searchInput.addEventListener("input", () => renderList(lastAccounts, lastActiveId));
  $exportBtn.addEventListener("click", () => exportAccounts().catch((e) => toast(e.message, true)));
  $importBtn.addEventListener("click", () => $importFile.click());
  $importFile.addEventListener("change", () => {
    if ($importFile.files && $importFile.files[0]) importAccounts($importFile.files[0]);
  });
  $launchActiveBtn.addEventListener("click", async () => {
    try {
      const cookie = await getCurrentCookie();
      if (!cookie || !cookie.value) throw new Error("Сначала войдите в Roblox или выберите аккаунт");
      const placeId = parsePlaceId($placeInput.value);
      if (!placeId) throw new Error("Укажите корректную ссылку на игру или Place ID");
      await setSettings({ lastPlaceId: placeId });
      await launchPlace(placeId);
      setTimeout(() => window.close(), 250);
    } catch (error) {
      toast(error.message, true);
    }
  });

  $modalCloseBtn.addEventListener("click", closeAccountModal);
  $accountModal.addEventListener("click", (event) => {
    if (event.target === $accountModal) closeAccountModal();
  });
  document.querySelectorAll(".modal-tab").forEach((tab) => {
    tab.addEventListener("click", () => showModalTab(tab.dataset.tab));
  });
  $saveAccountBtn.addEventListener("click", () => saveAccountEdits().catch((error) => toast(error.message, true)));
  $checkAccountBtn.addEventListener("click", () => diagnoseAccount(editingAccountId));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$accountModal.hidden) closeAccountModal();
    if (!event.altKey || !/^[1-9]$/.test(event.key) || !$accountModal.hidden) return;
    const sorted = lastAccounts.slice().sort((a, b) =>
      Number(!!b.favorite) - Number(!!a.favorite) || (a.order ?? 0) - (b.order ?? 0));
    const account = sorted[Number(event.key) - 1];
    if (account) switchAccount(account.id);
  });
}

// ===== Settings UI =====
async function initSettingsUI() {
  const settings = await getSettings();
  $syncToggle.checked = !!settings.syncEnabled;

  $settingsBtn.addEventListener("click", () => {
    $settingsPanel.hidden = !$settingsPanel.hidden;
  });

  $syncToggle.addEventListener("change", async (event) => {
    const wantEnabled = event.target.checked;
    event.target.disabled = true;

    try {
      const ok = wantEnabled ? await enableSync() : await disableSync();
      if (!ok) {
        event.target.checked = !wantEnabled;
        return;
      }
      const [cookie, accounts] = await Promise.all([getCurrentCookie(), getAccounts()]);
      const knownActive = cookie && cookie.value
        ? accounts.find((a) => a.cookieValue === cookie.value) || null
        : null;
      renderList(accounts, knownActive ? knownActive.id : null);
    } catch (error) {
      event.target.checked = !wantEnabled;
      toast("Ошибка синхронизации: " + error.message, true);
    } finally {
      event.target.disabled = false;
    }
  });
}

// ===== Init =====
async function init() {
  initToolbar();
  await initSettingsUI();

  const startupSettings = await getSettings();
  $placeInput.value = startupSettings.lastPlaceId || "";

  const [cookie, accounts] = await Promise.all([
    getCurrentCookie(),
    getAccounts(),
  ]);

  // Фаза 1: всё локально, без запросов к Roblox.
  const knownActive =
    cookie && cookie.value
      ? accounts.find((a) => a.cookieValue === cookie.value) || null
      : null;

  renderCurrent(
    cookie,
    knownActive
      ? {
          displayName: knownActive.displayName,
          username: knownActive.username,
          isPremium: knownActive.isPremium,
        }
      : null,
    knownActive ? knownActive.avatarUrl : null
  );

  renderList(accounts, knownActive ? knownActive.id : null);

  // Фаза 2: тихая фоновая проверка через Roblox API.
  if (!cookie || !cookie.value) return;

  const authed = await fetchAuthedUser();

  if (!authed || !authed.id) return;

  const freshAccounts = await getAccounts();
  const matched = freshAccounts.find((a) => String(a.id) === String(authed.id)) || null;

  const avatarUrl =
    matched && matched.avatarUrl
      ? matched.avatarUrl
      : await fetchAvatar(authed.id);

  await syncActiveAccount(cookie, authed);

  const latestAccounts = await getAccounts();
  const latestActive = latestAccounts.find((a) => String(a.id) === String(authed.id)) || null;

  const activeChanged = !knownActive || knownActive.id !== authed.id;

  const currentChanged =
    !knownActive ||
    knownActive.displayName !== authed.displayName ||
    knownActive.username !== authed.name ||
    (knownActive.avatarUrl || "") !== (avatarUrl || "") ||
    !!(knownActive && knownActive.isPremium) !==
      !!(latestActive && latestActive.isPremium);

  if (currentChanged) {
    renderCurrent(
      cookie,
      {
        displayName: authed.displayName,
        username: authed.name,
        isPremium: latestActive ? !!latestActive.isPremium : false,
      },
      avatarUrl
    );
  }

  if (activeChanged || currentChanged) {
    renderList(latestAccounts, authed.id);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  init().catch((err) => {
    toast("Ошибка: " + err.message, true);
  });
});

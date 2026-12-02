// state.js — v3 (Группы + Пользователи)

import { showNoticeLong } from './notice.js';

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

function isValidYear(y) { return Number.isInteger(y) && y >= MIN_YEAR && y <= MAX_YEAR; }

// Год задан явно (в ссылке или сохранён в браузере) — его и уважаем
function explicitYear() {
    const params = new URLSearchParams(window.location.search);
    const urlYear = Number(params.get("year"));
    if (isValidYear(urlYear)) return urlYear;

    const lsYear = Number(localStorage.getItem("vacationYear"));
    if (isValidYear(lsYear)) return lsYear;

    return null;
}

function resolveInitialYear() {
    const explicit = explicitYear();
    if (explicit) return explicit;
    return new Date().getFullYear();
}

export const state = {
    year: resolveInitialYear(),
    users: [],
    groups: [],
    loading: true,
    error: null,
    _unsubscribeUsers: null,
    _unsubscribeGroups: null,
    _pendingRemote: null,
    _localEditing: false,
};

export const stateEvents = new EventTarget();

function emitChange() {
    stateEvents.dispatchEvent(new Event('statechange'));
}

function usersCollection(year) {
    return window.firestore.collection(window.db, "vacationData_v2", String(year), "users");
}

// Собираем сотрудников из соседних лет: главный год — тот, где их больше всего.
// Так в «Кто вы?» видно всех, даже если часть записей осталась в другом году,
// а приложение по умолчанию открывает год с основной командой.
export async function collectPeopleFromNearbyYears(preferred) {
    const candidates = [preferred, preferred + 1, preferred - 1, preferred + 2, preferred - 2];
    const byYear = [];

    for (const year of candidates) {
        try {
            const snapshot = await window.firestore.getDocs(usersCollection(year));
            const users = [];
            snapshot.forEach(doc => users.push({ id: doc.id, ...doc.data() }));
            if (users.length > 0) byYear.push({ year, users });
        } catch (error) {
            console.error(`[state] Не удалось прочитать ${year} год:`, error);
        }
    }

    const main = byYear.reduce((best, item) => (!best || item.users.length > best.users.length ? item : best), null);
    const mainYear = main ? main.year : preferred;

    // Сначала весь основной год: это разные документы, поэтому однофамильцев
    // показываем отдельно (раньше они «склеивались» в одного человека).
    const people = [];
    const takenKeys = new Set();

    byYear
        .filter(item => item.year === mainYear)
        .forEach(item => item.users.forEach(user => {
            people.push({ ...user, year: item.year });
            personKeys(user).forEach(key => takenKeys.add(key));
        }));

    // Затем те, кого нет в основном году
    byYear
        .filter(item => item.year !== mainYear)
        .forEach(item => item.users.forEach(user => {
            const keys = personKeys(user);
            if (keys.some(key => takenKeys.has(key))) return;
            keys.forEach(key => takenKeys.add(key));
            people.push({ ...user, year: item.year });
        }));

    people.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru'));

    return { people, mainYear };
}

// Людей сравниваем по табельному номеру, а если его нет — по ФИО.
// Ключей может быть два: иначе связка «в одном году номер заполнен, в другом нет»
// разъедется и человек задвоится.
export function personKeys(user) {
    const keys = [];
    const personnelNumber = String(((user && user.profile) || {}).personnelNumber || '').trim().toLowerCase();
    if (personnelNumber) keys.push(`pn:${personnelNumber}`);

    const name = normalizePersonName(user && user.name);
    if (name) keys.push(`name:${name}`);

    return keys;
}

export async function detectMainYear(preferred) {
    const { mainYear } = await collectPeopleFromNearbyYears(preferred);
    return mainYear;
}

// Сравниваем ФИО без учёта порядка слов и регистра
export function normalizePersonName(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .sort()
        .join(' ');
}

function groupsCollection(year) {
    return window.firestore.collection(window.db, "vacationData_v2", String(year), "groups");
}

function isUserTypingNow() {
    const el = document.activeElement;
    if (!el) return false;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return true;
    if (el.isContentEditable) return true;
    return false;
}

function applyRemoteUsers(users) {
    if (isUserTypingNow() || state._localEditing) {
        state._pendingRemote = users;
        return;
    }
    state.users = users;
    state.loading = false;
    emitChange();
}

export function flushPendingRemote() {
    if (!state._pendingRemote) return;
    // Пока пользователь вводит или есть несохранённые правки, применять снапшот нельзя:
    // он может быть старше локальных изменений и «откатит» карточку назад.
    if (isUserTypingNow() || state._localEditing) return;

    state.users = state._pendingRemote;
    state._pendingRemote = null;
    state.loading = false;
    emitChange();
}

// Отложенный снапшот устарел (во время него были локальные правки) — отбрасываем.
// Свежие данные придут снапшотом после завершения записи.
export function discardPendingRemote() {
    state._pendingRemote = null;
}

document.addEventListener("focusout", () => setTimeout(flushPendingRemote, 50), true);

async function startSubscription(year) {
    if (state._unsubscribeUsers) state._unsubscribeUsers();
    if (state._unsubscribeGroups) state._unsubscribeGroups();

    await window.firebaseReady;

    // Свежий токен обязателен: без него первые запросы уходят как неавторизованные,
    // правила отдают пустые данные, и список появляется только после перезагрузки
    try {
        if (window.auth && window.auth.currentUser) await window.auth.currentUser.getIdToken(true);
    } catch (error) {
        console.warn('[state] не удалось обновить токен перед загрузкой данных:', error);
    }

    state.year = year;
    state.loading = true;
    state.users = [];
    state.groups = [];
    emitChange();

    const { onSnapshot, query } = window.firestore;

    state._unsubscribeUsers = onSnapshot(query(usersCollection(year)), (snapshot) => {
        const users = [];
        snapshot.forEach(doc => {
            const data = doc.data();
            if (!data.order) data.order = 0;
            if (!data.groupId) data.groupId = '';
            users.push({ id: doc.id, ...data });
        });

        users.sort((a, b) => a.order - b.order);

        if (state._localEditing) {
            // Локальные правки ещё не сохранены: не теряем данные, применим после сохранения.
            state._pendingRemote = users;
            return;
        }

        retryCount = 0;
        applyRemoteUsers(users);
    }, (error) => {
        console.error("[state] Ошибка синхронизации пользователей:", error);
        state.error = error.message;
        state.loading = false;
        emitChange();

        // Разовый сбой сети или токена не должен требовать перезагрузки страницы
        retrySubscription(year, error);
    });

    state._unsubscribeGroups = onSnapshot(query(groupsCollection(year)), (snapshot) => {
        const groups = [];
        snapshot.forEach(doc => {
            groups.push({ id: doc.id, ...doc.data() });
        });

        // «Без группы» должна существовать всегда. Иначе сотрудники без группы
        // (или с уже удалённой группой) просто исчезли бы из панели и календаря.
        if (!groups.some(group => group.id === 'ungrouped')) {
            groups.push({
                id: 'ungrouped',
                name: 'Без группы',
                color: '#555555',
                isVisible: true,
                showIfEmpty: true,
                isCollapsed: false,
                order: 9999
            });
        }

        groups.sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name));

        state.groups = groups;
        emitChange();
    }, (error) => {
        console.error("[state] Ошибка синхронизации групп:", error);
        retrySubscription(year, error);
    });
}

// Повторная загрузка при разовом сбое: подписка пересоздаётся с новым токеном
let retryCount = 0;
let retryTimer = null;

function retrySubscription(year, error) {
    const denied = !!error && error.code === 'permission-denied';

    if (retryCount >= 2) {
        // Дальше пробовать бессмысленно: пустой график без объяснения пугает,
        // поэтому говорим словами, что произошло и что делать.
        if (denied) {
            showNoticeLong('Нет доступа к данным графика. Обновите страницу (Ctrl+F5) и войдите заново.');
        }
        return;
    }

    retryCount += 1;
    clearTimeout(retryTimer);

    retryTimer = setTimeout(() => {
        console.info(`[state] повторная загрузка данных, попытка ${retryCount}`);
        startSubscription(year);
    }, 1500 * retryCount);
}

export async function initState() {
    // если год не задан ссылкой или localStorage — берём год с основной командой
    if (!explicitYear()) {
        state.year = await detectMainYear(state.year);
    }

    const year = state.year;
    localStorage.setItem("vacationYear", String(year));
    const url = new URL(window.location.href);
    url.searchParams.set("year", String(year));
    window.history.replaceState({}, "", url);

    await startSubscription(year);
}

export async function setYear(newYear) {
    if (newYear === state.year) return;
    localStorage.setItem("vacationYear", String(newYear));
    const url = new URL(window.location.href);
    url.searchParams.set("year", String(newYear));
    window.history.pushState({}, "", url);
    await startSubscription(newYear);
}

export function getAvailableYears() {
    const currentYear = new Date().getFullYear();
    const years = [];
    for (let y = currentYear - 2; y <= currentYear + 3; y++) {
        years.push(y);
    }
    return years;
}

export async function addGroup(name, color, showIfEmpty = false, extra = {}) {
    return createGroupIn(state.year, { name, color, showIfEmpty, ...extra });
}

// Создание группы в конкретном году — нужно для переноса групп между годами
export async function createGroupIn(year, group) {
    const colRef = groupsCollection(year);
    const newDocRef = window.firestore.doc(colRef);

    const newGroup = {
        name: group.name,
        color: group.color || '#808080',
        isVisible: true,
        showIfEmpty: !!group.showIfEmpty,
        isCollapsed: false,
        order: typeof group.order === 'number' ? group.order : Date.now()
    };

    try {
        await window.firestore.setDoc(newDocRef, newGroup);
        return newDocRef.id;
    } catch (e) {
        console.error("Ошибка создания группы:", e);
        return '';
    }
}

// Только чтение: группы другого года — для переноса в текущий год.
// «Без группы» пропускаем: она есть в каждом году и ей нельзя управлять.
export async function readGroupsOfYear(year) {
    const snapshot = await window.firestore.getDocs(groupsCollection(year));
    const groups = [];

    snapshot.forEach(doc => {
        if (doc.id === 'ungrouped') return;

        const data = doc.data() || {};
        const name = String(data.name || '').trim();
        if (!name) return;

        groups.push({
            id: doc.id,
            name,
            color: data.color || '#808080',
            showIfEmpty: !!data.showIfEmpty,
            order: typeof data.order === 'number' ? data.order : 0
        });
    });

    groups.sort((a, b) => (a.order || 0) - (b.order || 0));
    return groups;
}

// Только чтение: карточки сотрудников другого года — для переноса в текущий год.
// Нужны все поля: переносим карточку как есть (кроме отпусков — они по годам).
export async function readUsersOfYear(year) {
    const snapshot = await window.firestore.getDocs(usersCollection(year));
    const users = [];

    snapshot.forEach(doc => {
        users.push({ id: doc.id, ...(doc.data() || {}) });
    });

    users.sort((a, b) => (a.order || 0) - (b.order || 0));
    return users;
}

export async function updateGroup(groupId, data) {
    const docRef = window.firestore.doc(window.db, "vacationData_v2", String(state.year), "groups", groupId);
    try {
        await window.firestore.setDoc(docRef, data, { merge: true });
    } catch (e) {
        console.error("Ошибка обновления группы:", e);
    }
}

export async function deleteGroup(groupId) {
    const docRef = window.firestore.doc(window.db, "vacationData_v2", String(state.year), "groups", groupId);
    try {
        await window.firestore.deleteDoc(docRef);

        const usersToUpdate = state.users.filter(u => u.groupId === groupId);
        for (const u of usersToUpdate) {
            const userDocRef = window.firestore.doc(window.db, "vacationData_v2", String(state.year), "users", u.id);
            await window.firestore.setDoc(userDocRef, { groupId: '' }, { merge: true });
        }
    } catch (e) {
        console.error("Ошибка удаления группы:", e);
    }
}
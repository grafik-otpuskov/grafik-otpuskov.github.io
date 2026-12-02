// scripts/admin-panel.js — панель администратора: роли сотрудников и пароли.
// Рисуется в окне профиля у глобального администратора (отдельных кнопок не плодим).
//
// Важно: панель доступна только входу «Администратор» (у него нет своей карточки),
// обычным сотрудникам с ролью admin она не показывается — им роль даёт права
// в календаре, но не доступ к паролям и управлению всеми.

import { state, stateEvents } from './state.js';
import {
    ROLES, ROLE_LABELS, listAccessRecords, setEmployeeRole, sendResetForEmployee,
    deleteAccessByEmployee, detachEmployeeFromAccount, setInviteCode, getInviteHash, getCurrentUid
} from './auth.js';
import { showNoticeLong } from './notice.js';
import { logEvent } from './log.js';

// Роли ограничили двумя: сотрудник и администратор
const ROLE_OPTIONS = [ROLES.USER, ROLES.ADMIN];

const escapeHtml = (value) => String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

let users = [];
let access = {};            // ключ документа — uid аккаунта
let accessByEmployee = {};  // id сотрудника → { uid, role }
let groupNames = {};
let statusNode = null;

// Аккаунт сотрудника (появляется после получения доступа)
const accountOf = (employeeId) => accessByEmployee[employeeId] || null;

// Почта сотрудника: актуальную ведём в карточке профиля (поле «Почта»),
// а в документе доступа она может отстать — используем её только как запасной.
const emailOf = (user) => {
    const profile = (user && user.profile) || {};
    const account = user ? accountOf(user.id) : null;
    const accessEmail = account ? ((access[account.uid] || {}).email || '') : '';
    return profile.email || accessEmail || '';
};

// Роль берём из аккаунта, а если аккаунта ещё нет — из пометки администратора
const roleOf = (employeeId) => {
    const account = accountOf(employeeId);
    const planned = (users.find(item => item.id === employeeId) || {}).plannedRole;
    const role = account ? account.role : planned;
    return ROLE_OPTIONS.includes(role) ? role : ROLES.USER;
};

// --- фильтры и сортировка: как автофильтр в Excel, прямо в заголовках ---

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

const COLUMNS = [
    { key: 'name', label: 'Сотрудник' },
    { key: 'personnelNumber', label: 'Табельный' },
    { key: 'group', label: 'Группа' },
    { key: 'email', label: 'Почта' },
    { key: 'role', label: 'Роль' }
];

let sortKey = 'name';   // ключ столбца
let sortDir = 1;        // 1 — по возрастанию, -1 — по убыванию

// ключ столбца → Set выбранных значений; пусто — фильтра нет
const columnFilters = {};

const hasActiveFilters = () => COLUMNS.some(col => columnFilters[col.key]);

// Группа для фильтра: «Без группы» — один общий ключ
const groupKeyOf = (user) => {
    const id = user && user.groupId;
    return (id && id !== 'ungrouped' && groupNames[id]) ? id : '__none__';
};

// Значение столбца для сортировки и фильтра ('' — пусто)
function rawValueOf(user, key) {
    const profile = user.profile || {};

    switch (key) {
        case 'personnelNumber': return profile.personnelNumber || '';
        case 'group': return groupKeyOf(user) === '__none__' ? '' : (groupNames[user.groupId] || '');
        case 'email': return emailOf(user);
        case 'role': return ROLE_LABELS[roleOf(user.id)] || '';
        default: return user.name || '';
    }
}

// Как значение подписано в списке фильтра
const labelOf = (value, key) => value || (key === 'group' ? 'Без группы' : '—');

// Уникальные значения столбца для списка фильтра
function columnOptions(key) {
    const found = new Map();

    users.forEach(user => {
        const value = rawValueOf(user, key);
        if (!found.has(value)) found.set(value, labelOf(value, key));
    });

    return [...found.entries()]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => collator.compare(a.label, b.label));
}

function matchesColumnFilters(user) {
    return COLUMNS.every(col => {
        const selected = columnFilters[col.key];
        if (!selected) return true;
        return selected.has(rawValueOf(user, col.key));
    });
}

function compareUsers(a, b) {
    const cmp = collator.compare(rawValueOf(a, sortKey), rawValueOf(b, sortKey));
    if (cmp !== 0) return cmp * sortDir;
    return collator.compare(a.name || '', b.name || '');
}

const sortMark = (key) => (sortKey === key ? (sortDir > 0 ? ' ↑' : ' ↓') : '');

function setStatus(text, isError = false) {
    if (!statusNode) return;

    statusNode.textContent = text || '';
    statusNode.classList.toggle('profile-norm__warn', !!isError);
}

// Ждём, пока приложение определит год и загрузит данные: при быстром открытии
// панели список сотрудников оказывался пустым — год ещё не был выбран.
async function waitForState() {
    if (!state.loading) return;

    await new Promise(resolve => {
        let timer = null;

        const done = () => {
            stateEvents.removeEventListener('statechange', check);
            if (timer) clearTimeout(timer);
            resolve();
        };

        const check = () => { if (!state.loading) done(); };

        stateEvents.addEventListener('statechange', check);
        timer = setTimeout(done, 6000);   // на всякий случай не ждём бесконечно
    });
}

async function loadData() {
    const usersSnapshot = await window.firestore.getDocs(
        window.firestore.collection(window.db, 'vacationData_v2', String(state.year), 'users')
    );

    users = [];
    usersSnapshot.forEach(doc => users.push({ id: doc.id, ...doc.data() }));

    const groupsSnapshot = await window.firestore.getDocs(
        window.firestore.collection(window.db, 'vacationData_v2', String(state.year), 'groups')
    );

    groupNames = {};
    groupsSnapshot.forEach(doc => { groupNames[doc.id] = doc.data().name || ''; });

    access = await listAccessRecords();
    buildAccessMap();
    await syncAdminFlags();
    await backfillClaims();
    await applyPlannedRoles();
}

function buildAccessMap() {
    accessByEmployee = {};

    Object.keys(access).forEach(uid => {
        const record = access[uid] || {};
        if (record.employeeId) accessByEmployee[record.employeeId] = { uid, role: record.role || ROLES.USER };
    });
}

// Администратор держит приложение открытым — следим за коллекцией доступов и
// сразу переносим заранее назначенные роли, как только у человека появился
// аккаунт. Иначе роль «залипала» до следующего открытия панели.
let rolesWatchUnsubscribe = null;

export function watchPlannedRoles() {
    if (rolesWatchUnsubscribe) return;

    const { collection, onSnapshot } = window.firestore;

    rolesWatchUnsubscribe = onSnapshot(collection(window.db, 'access'), async snapshot => {
        const records = {};
        snapshot.forEach(doc => { records[doc.id] = doc.data(); });

        access = records;
        buildAccessMap();

        try {
            if (users.length === 0) await loadData();   // первый раз — подтянуть карточки
            else await applyPlannedRoles();
        } catch (error) {
            console.warn('[admin] не удалось применить назначенные роли:', error);
        }
    }, error => {
        console.warn('[admin] не удалось следить за доступами:', error);
    });
}

// Аккаунт сотрудника для заранее назначенной роли. Связь ищем по порядку:
// 1) привязка карточки (employeeId в документе доступа), 2) метка владельца
// карточки, 3) совпадение ФИО — на случай, когда человек ещё не привязался.
function findAccountForUser(user) {
    const records = Object.keys(access).map(uid => ({ uid, ...(access[uid] || {}) }));
    const keyOf = (value) => String(value || '').trim().toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ');

    // Среди подходящих аккаунтов предпочитаем тот, что не привязан к другой карточке:
    // иначе можно случайно выдать роль не тому (например, тестовому аккаунту)
    const pick = (list) => (list || []).find(record => !record.employeeId || record.employeeId === user.id) || (list || [])[0] || null;

    // 1) Привязка карточки в документе доступа — текущая связь «кто это»
    const byEmployee = accountOf(user.id);
    if (byEmployee) return byEmployee;

    // 2) Метка владельца карточки
    if (user.claimedBy) {
        const claimed = records.find(record => record.uid === user.claimedBy);
        if (claimed) return { uid: claimed.uid, role: claimed.role || ROLES.USER };
    }

    // 3) Почта (она есть и в карточке, и в аккаунте)
    const cardEmail = String((user.profile || {}).email || '').trim().toLowerCase();

    if (cardEmail) {
        const byEmail = pick(records.filter(record => String(record.email || '').trim().toLowerCase() === cardEmail));
        if (byEmail) return { uid: byEmail.uid, role: byEmail.role || ROLES.USER };
    }

    // 4) Совпадение ФИО. Сравниваем по словам: в карточке есть отчество,
    // которого в документе доступа обычно нет, и сравнение строк не совпадало.
    const wordsOf = (value) => keyOf(value).split(' ').filter(Boolean);
    const containsAll = (words, pool) => words.length > 0 && words.every(word => pool.includes(word));
    const wantedWords = wordsOf(user.name);

    if (wantedWords.length) {
        const byName = pick(records.filter(record => {
            const candidateWords = wordsOf(record.name);
            return candidateWords.length > 0
                && (containsAll(wantedWords, candidateWords) || containsAll(candidateWords, wantedWords));
        }));
        if (byName) return { uid: byName.uid, role: byName.role || ROLES.USER };
    }

    return null;
}

// Применяем роль к аккаунту сотрудника: пишем в документ доступа, обновляем карту
// «сотрудник → аккаунт» (иначе таблица покажет роль из связи employeeId, которой
// может не быть) и восстанавливаем саму связь, если она ищется по метке владельца.
// Возвращает false, если аккаунт не найден.
async function applyRoleToUser(user, role) {
    const account = findAccountForUser(user);
    if (!account) return false;

    await window.firestore.setDoc(
        window.firestore.doc(window.db, 'access', account.uid),
        { role },
        { merge: true }
    );

    access[account.uid] = { ...(access[account.uid] || {}), role };
    account.role = role;
    accessByEmployee[user.id] = { uid: account.uid, role };

    const linked = Object.keys(access).some(uid => (access[uid] || {}).employeeId === user.id);

    // Метка владельца — точная связь (в ней uid того, кто занял карточку): если связи
    // не было, восстанавливаем её, чтобы профиль и карточка в сессии сотрудника сошлись
    if (!linked && user.claimedBy === account.uid) {
        try {
            await window.firestore.setDoc(
                window.firestore.doc(window.db, 'access', account.uid),
                { employeeId: user.id },
                { merge: true }
            );
            access[account.uid] = { ...(access[account.uid] || {}), employeeId: user.id };
        } catch (error) {
            console.warn('[admin] не удалось восстановить привязку карточки:', error);
        }
    }

    return true;
}

// Роль, назначенную заранее (до получения доступа), применяем, как только появился
// аккаунт. Пишем прямо в найденный документ доступа — тогда роль применится и когда
// связь employeeId не успела оформиться (человек пропустил привязку карточки).
// Роль, назначенную заранее (человеку ещё без аккаунта), применяем, как только он
// получил доступ. Смотрим ТОЛЬКО plannedRole: признак «★» на карточке для этого не
// годится — он живёт в интерфейсе и спорил бы с ручной сменой роли (роль «отскакивала»).
async function applyPlannedRoles() {
    for (const user of users) {
        const planned = user.plannedRole;
        if (!planned) continue;

        const account = findAccountForUser(user);

        if (!account) {
            // Обычную роль хранить смысла нет — она и так по умолчанию
            if (planned === ROLES.USER) delete user.plannedRole;
            else console.info(`[admin] роль «${planned}» для «${user.name}» ждёт: аккаунт ещё не найден`);
            continue;
        }

        if (account.role === planned) {
            await clearPlannedRole(user.id);
            delete user.plannedRole;
            continue;
        }

        try {
            await applyRoleToUser(user, planned);
            await clearPlannedRole(user.id);
            delete user.plannedRole;
        } catch (error) {
            console.warn('[admin] не удалось применить назначенную роль:', error);
        }
    }
}

function clearPlannedRole(employeeId) {
    return window.firestore.setDoc(
        window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', employeeId),
        { plannedRole: null },
        { merge: true }
    );
}

// Признак администратора дублируем на карточку: тогда значок ★ в списке видят все,
// а не только администраторы (список доступов читают только они)
async function setAdminFlag(employeeId, isAdminValue) {
    const value = !!isAdminValue;

    try {
        await window.firestore.setDoc(
            window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', employeeId),
            { isAdmin: value },
            { merge: true }
        );
        return true;
    } catch (error) {
        console.warn('[admin] не удалось обновить признак администратора:', error);
        return false;
    }
}

// Разовый догон: у карточек, заведённых раньше, признака админа ещё нет.
// Флаг только ДОБАВЛЯЕМ: снимает его явное действие администратора (смена роли),
// иначе назначение, которое ждёт привязки к аккаунту, терялось бы при загрузке
async function syncAdminFlags() {
    for (const user of users) {
        const shouldBeAdmin = roleOf(user.id) === ROLES.ADMIN || user.plannedRole === ROLES.ADMIN;
        if (!shouldBeAdmin || user.isAdmin === true) continue;

        if (await setAdminFlag(user.id, true)) user.isAdmin = true;
    }
}

// Карточки, привязанные ДО появления защиты, не имеют метки владельца.
// Проставляем её: тогда второй аккаунт уже не сможет занять эту карточку.
async function backfillClaims() {
    for (const user of users) {
        const account = accountOf(user.id);
        if (!account || user.claimedBy) continue;

        try {
            await window.firestore.setDoc(
                window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', user.id),
                { claimedBy: account.uid },
                { merge: true }
            );
            user.claimedBy = account.uid;
        } catch (error) {
            console.warn('[admin] не удалось закрепить карточку:', error);
        }
    }
}

function matchesQuery(user, query) {
    if (!query) return true;

    const profile = user.profile || {};
    const haystack = [
        user.name,
        profile.personnelNumber,
        emailOf(user),
        groupNames[user.groupId] || ''
    ].join(' ').toLowerCase();

    return haystack.includes(query);
}

// Подсказка у выбора роли: видно, к какому аккаунту применится роль
// (роль, почта, и предупреждение, если аккаунт привязан к другой карточке)
function pendingRoleHint(user) {
    const account = findAccountForUser(user);

    if (!account) {
        return ' title="Аккаунт для этой карточки не найден: роль применится, когда человек получит доступ"';
    }

    const record = access[account.uid] || {};
    const email = record.email || 'почта не указана';
    const mismatch = record.employeeId && record.employeeId !== user.id
        ? ' · аккаунт привязан к другой карточке'
        : '';

    return ` title="Аккаунт найден: ${account.role || 'user'} · ${email}${mismatch}"`;
}

function rowHtml(user) {
    const profile = user.profile || {};
    const role = roleOf(user.id);

    const options = ROLE_OPTIONS.map(value =>
        `<option value="${value}"${value === role ? ' selected' : ''}>${ROLE_LABELS[value]}</option>`
    ).join('');

    return `
        <tr>
            <td class="admin-table__name">${escapeHtml(user.name || '—')}</td>
            <td>${escapeHtml(profile.personnelNumber || '—')}</td>
            <td>${escapeHtml(groupNames[user.groupId] || 'Без группы')}</td>
            <td>${escapeHtml(emailOf(user) || '—')}</td>
            <td><select class="year-select admin-table__role" id="role-${escapeHtml(user.id)}"${pendingRoleHint(user)}>${options}</select></td>
            <td class="admin-table__actions">
                <button type="button" class="btn btn_small" id="reset-${escapeHtml(user.id)}">Письмо для пароля</button>
                ${(accountOf(user.id) || user.claimedBy) ? `<button type="button" class="btn btn_small" id="unbind-${escapeHtml(user.id)}">Освободить</button>` : ''}
                <button type="button" class="btn btn_small admin-table__delete" id="delete-${escapeHtml(user.id)}">Удалить</button>
            </td>
        </tr>
    `;
}

function renderUsers() {
    const listNode = document.getElementById('admin-users');
    const searchNode = document.getElementById('admin-search');
    if (!listNode) return;

    const query = (searchNode ? searchNode.value : '').trim().toLowerCase();

    const rows = users
        .filter(user => matchesQuery(user, query))
        .filter(matchesColumnFilters)
        .sort(compareUsers);

    const head = (col) => `
        <th>
            <span class="admin-table__label" data-sort="${col.key}" title="Сортировать">${col.label}${sortMark(col.key)}</span>
            <button type="button" class="admin-table__filter${columnFilters[col.key] ? ' admin-table__filter_active' : ''}"
                data-filter="${col.key}" title="Фильтр по столбцу" aria-label="Фильтр по столбцу">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
                    stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon>
                </svg>
            </button>
        </th>`;

    listNode.innerHTML = `
        <table class="admin-table">
            <thead>
                <tr>
                    ${COLUMNS.map(head).join('')}
                    <th></th>
                </tr>
            </thead>
            <tbody>${rows.map(rowHtml).join('') || '<tr><td colspan="6">Никого не найдено</td></tr>'}</tbody>
        </table>
    `;

    listNode.querySelectorAll('.admin-table__label').forEach(node => {
        node.addEventListener('click', () => {
            const key = node.dataset.sort;
            if (sortKey === key) sortDir = -sortDir;
            else { sortKey = key; sortDir = 1; }
            renderUsers();
        });
    });

    listNode.querySelectorAll('.admin-table__filter').forEach(node => {
        node.addEventListener('click', (event) => {
            event.stopPropagation();

            const key = node.dataset.filter;
            // повторный клик по той же стрелке закрывает меню
            if (menuNode && menuAnchor && menuAnchor.dataset.filter === key) closeColumnMenu();
            else openColumnMenu(key, node);
        });
    });

    rows.forEach(user => {
        const roleSelect = document.getElementById(`role-${user.id}`);
        if (roleSelect) roleSelect.addEventListener('change', () => changeRole(user, roleSelect.value));

        const resetButton = document.getElementById(`reset-${user.id}`);
        if (resetButton) resetButton.addEventListener('click', () => resetPassword(user));

        const deleteButton = document.getElementById(`delete-${user.id}`);
        if (deleteButton) deleteButton.addEventListener('click', () => removeUser(user));

        const unbindButton = document.getElementById(`unbind-${user.id}`);
        if (unbindButton) unbindButton.addEventListener('click', () => unbindUser(user));
    });

    const admins = Object.keys(access).filter(uid => (access[uid] || {}).role === ROLES.ADMIN).length;
    const narrowed = rows.length !== users.length;

    setStatus(`Год: ${state.year} · сотрудников: ${users.length}`
        + (narrowed ? ` · показано: ${rows.length}` : '')
        + ` · администраторов: ${admins}`);

    const filtersResetButton = document.getElementById('admin-filters-reset');
    if (filtersResetButton) filtersResetButton.hidden = !(hasActiveFilters() || !!query);
}

// --- доступы (аккаунты) ---

// Список аккаунтов: видно, какая почта с какой карточкой связана и с какой ролью.
// Нужен, чтобы вычищать лишние (тестовые) доступы, которые мешают назначению роли.
function renderAccounts() {
    const node = document.getElementById('admin-accounts');
    if (!node) return;

    const rows = Object.keys(access)
        .map(uid => ({ uid, ...(access[uid] || {}) }))
        .sort((a, b) => String(a.email || '').localeCompare(String(b.email || ''), 'ru'));

    if (rows.length === 0) {
        node.innerHTML = '<div class="admin-panel__hint">Аккаунтов нет</div>';
        return;
    }

    node.innerHTML = `
        <table class="admin-table">
            <thead>
                <tr><th>Почта</th><th>Имя</th><th>Роль</th><th>Карточка</th><th></th></tr>
            </thead>
            <tbody>
                ${rows.map(record => {
                    const employee = record.employeeId ? users.find(user => user.id === record.employeeId) : null;
                    const card = employee
                        ? employee.name
                        : (record.employeeId ? '(карточка не найдена)' : '—');

                    // Свой текущий вход удалять нельзя: человек остался бы без доступа
                    const isSelf = record.uid === getCurrentUid();
                    const action = isSelf
                        ? '<span style="color: var(--text-muted); font-size: 12px;">текущий вход</span>'
                        : `<button type="button" class="btn btn_small admin-table__delete"
                                id="account-delete-${escapeHtml(record.uid)}">Удалить доступ</button>`;

                    return `<tr>
                        <td>${escapeHtml(record.email || '—')}</td>
                        <td>${escapeHtml(record.name || '—')}</td>
                        <td>${escapeHtml(ROLE_LABELS[record.role] || record.role || '—')}</td>
                        <td>${escapeHtml(card)}</td>
                        <td class="admin-table__actions">
                            ${action}
                        </td>
                    </tr>`;
                }).join('')}
            </tbody>
        </table>
    `;

    rows.forEach(record => {
        const button = document.getElementById(`account-delete-${record.uid}`);
        if (button) button.addEventListener('click', () => removeAccount(record));
    });
}

// Удаляем лишний доступ: вход по этой почте пропадёт, данные графика не трогаем
async function removeAccount(record) {
    const title = record.email || record.name || record.uid;

    if (record.uid === getCurrentUid()) {
        setStatus('Это ваш текущий вход: удалить его нельзя — вы потеряете доступ.', true);
        return;
    }

    const adminWarning = (record.role === ROLES.ADMIN)
        ? '\n\nВНИМАНИЕ: у этого аккаунта роль администратора.'
        : '';

    if (!confirm(`Удалить доступ для «${title}»?${adminWarning}\n\nВход по этой почте пропадёт. Карточки и отпуска останутся.`)) return;

    try {
        await window.firestore.deleteDoc(window.firestore.doc(window.db, 'access', record.uid));

        delete access[record.uid];
        buildAccessMap();
        renderUsers();
        renderAccounts();

        showNoticeLong(`Доступ удалён: ${title}`);
        logEvent({
            action: 'access.delete',
            level: 'warn',
            message: `Удалил доступ: ${title}`,
            details: { email: record.email || '', name: record.name || '', role: record.role || '' }
        });
    } catch (error) {
        console.error('[admin] не удалось удалить доступ:', error);
        setStatus(`Не удалось удалить доступ: ${error.message}`, true);
    }
}

// --- выпадающий фильтр в заголовке столбца (как в Excel) ---

let menuNode = null;
let menuAnchor = null;

export function closeColumnMenu() {
    if (menuNode) menuNode.remove();
    menuNode = null;
    menuAnchor = null;
}

function positionColumnMenu(panel, anchor) {
    const rect = anchor.getBoundingClientRect();
    const margin = 8;

    const left = Math.min(
        Math.max(margin, rect.left),
        Math.max(margin, window.innerWidth - panel.offsetWidth - margin)
    );

    let top = rect.bottom + 4;
    if (top + panel.offsetHeight > window.innerHeight - margin) {
        top = Math.max(margin, rect.top - panel.offsetHeight - 4);
    }

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
}

function resetFilters() {
    COLUMNS.forEach(col => { delete columnFilters[col.key]; });

    const searchNode = document.getElementById('admin-search');
    if (searchNode) searchNode.value = '';

    closeColumnMenu();
    renderUsers();
}

function openColumnMenu(key, anchor) {
    if (!COLUMNS.some(col => col.key === key)) return;

    closeColumnMenu();

    const options = columnOptions(key);
    const selected = columnFilters[key] || null;

    menuNode = document.createElement('div');
    menuNode.className = 'column-menu';
    menuNode.innerHTML = `
        <button type="button" class="column-menu__sort" data-sort="asc">↑ По возрастанию</button>
        <button type="button" class="column-menu__sort" data-sort="desc">↓ По убыванию</button>
        <div class="column-menu__divider"></div>
        <input type="text" class="column-menu__search" placeholder="Найти значение…" autocomplete="off" />
        <label class="column-menu__item">
            <input type="checkbox" data-all ${selected ? '' : 'checked'} />
            <span>Выбрать все</span>
        </label>
        <div class="column-menu__list"></div>
        <div class="column-menu__hint">Enter — оставить только найденное</div>
        <div class="column-menu__divider"></div>
        <button type="button" class="column-menu__reset" ${selected ? '' : 'disabled'}>Сбросить фильтр</button>
    `;

    document.body.appendChild(menuNode);
    menuAnchor = anchor;
    positionColumnMenu(menuNode, anchor);

    const panel = menuNode;
    const allBox = panel.querySelector('input[data-all]');
    const search = panel.querySelector('.column-menu__search');
    const listNode = panel.querySelector('.column-menu__list');
    const resetButton = panel.querySelector('.column-menu__reset');

    const applySelection = () => {
        const values = rows.filter(item => item.box.checked).map(item => item.value);

        if (values.length === rows.length) delete columnFilters[key];
        else columnFilters[key] = new Set(values);

        allBox.checked = !columnFilters[key];
        // Кнопка сброса появляется вместе с фильтром: меню не перерисовывается,
        // поэтому состояние disabled обновляем вручную
        resetButton.disabled = !columnFilters[key];
        renderUsers();
    };

    // Строки-значения строим вручную: по ним ищем и подсвечиваем найденное
    const rows = options.map(option => {
        const row = document.createElement('label');
        row.className = 'column-menu__item';

        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = !selected || selected.has(option.value);
        box.addEventListener('change', applySelection);

        const text = document.createElement('span');
        text.textContent = option.label;

        row.appendChild(box);
        row.appendChild(text);
        listNode.appendChild(row);

        return { value: option.value, box, row, haystack: option.label.toLowerCase() };
    });

    const emptyNode = document.createElement('div');
    emptyNode.className = 'column-menu__hint';
    emptyNode.textContent = 'Ничего не найдено';
    emptyNode.hidden = true;
    listNode.appendChild(emptyNode);

    const filterRows = () => {
        const query = search.value.trim().toLowerCase();
        let visible = 0;

        rows.forEach(item => {
            const show = !query || item.haystack.includes(query);
            item.row.classList.toggle('column-menu__item_hidden', !show);
            if (show) visible += 1;
        });

        emptyNode.hidden = visible > 0;
    };

    search.addEventListener('input', filterRows);
    search.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();

        const visible = rows.filter(item => !item.row.classList.contains('column-menu__item_hidden'));
        if (visible.length === 0) return;

        // Enter — оставляем только первое найденное значение
        rows.forEach(item => { item.box.checked = item === visible[0]; });
        applySelection();
        closeColumnMenu();
    });

    allBox.addEventListener('change', () => {
        rows.forEach(item => { item.box.checked = allBox.checked; });
        applySelection();
    });

    panel.querySelectorAll('.column-menu__sort').forEach(button => {
        button.addEventListener('click', () => {
            sortKey = key;
            sortDir = button.dataset.sort === 'desc' ? -1 : 1;
            closeColumnMenu();
            renderUsers();
        });
    });

    resetButton.addEventListener('click', () => {
        delete columnFilters[key];
        closeColumnMenu();
        renderUsers();
    });

    panel.addEventListener('mousedown', (event) => event.stopPropagation());
    search.focus();
}

// Клик мимо меню и Esc закрывают выпадающий фильтр
document.addEventListener('mousedown', (event) => {
    if (!menuNode) return;
    if (menuNode.contains(event.target)) return;
    // клики по стрелкам столбцов обрабатывает сам заголовок
    if (event.target.closest && event.target.closest('.admin-table__filter')) return;
    closeColumnMenu();
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeColumnMenu();
});

// --- действия ---

// Код приглашения: его сотрудники вводят при получении доступа
async function saveInviteCode() {
    const input = document.getElementById('invite-code');
    const value = input ? input.value.trim() : '';

    if (value.length < 4) {
        setStatus('Код приглашения: не короче 4 символов', true);
        return;
    }

    try {
        const saved = await setInviteCode(value);
        // Читаем обратно: так сразу видно, если код не записался
        const actual = await getInviteHash();

        if (actual !== saved) throw new Error('код не сохранился в базе');

        input.value = '';
        setStatus('Код приглашения обновлён');
        showNoticeLong('Код приглашения обновлён');
    } catch (error) {
        console.error('[admin] не удалось сменить код приглашения:', error);
        setStatus(`Не удалось сохранить код: ${error.message}`, true);
    }
}

// Меняем роль: если аккаунт есть — пишем в него, если нет — запоминаем до получения доступа
async function changeRole(user, role) {

    const nextRole = ROLE_OPTIONS.includes(role) ? role : ROLES.USER;
    const select = document.getElementById(`role-${user.id}`);
    if (select) select.disabled = true;

    try {
        // Аккаунт ищем не только по привязке карточки: она могла не оформиться —
        // человек пропустил привязку или карточка осталась в другом году
        const account = findAccountForUser(user);

        if (account) {
            await applyRoleToUser(user, nextRole);
            delete user.plannedRole;

            user.isAdmin = nextRole === ROLES.ADMIN;
            await setAdminFlag(user.id, user.isAdmin);
            await clearPlannedRole(user.id);

            showNoticeLong(`Роль «${user.name}»: ${ROLE_LABELS[nextRole]}`);
            renderUsers();
            return;
        }

        // Аккаунта пока нет: роль запоминаем, выбор в интерфейсе не сбрасываем
        const value = nextRole === ROLES.USER ? null : nextRole;
        await window.firestore.setDoc(
            window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', user.id),
            { plannedRole: value },
            { merge: true }
        );

        user.isAdmin = nextRole === ROLES.ADMIN;
        await setAdminFlag(user.id, user.isAdmin);

        if (value) {
            user.plannedRole = value;
            setStatus(`«${user.name}»: роль «${ROLE_LABELS[nextRole]}» применится автоматически, как только человек получит доступ`);
        } else {
            delete user.plannedRole;
            setStatus(`«${user.name}»: обычная роль сотрудника`);
        }

        renderUsers();
    } catch (error) {
        console.error('[admin] не удалось сменить роль:', error);
        setStatus(`Не удалось сменить роль: ${error.message}`, true);
        if (select) select.disabled = false;
    }
}

// Освобождение карточки: снимаем метку владельца и отвязываем аккаунты.
// Работает и для «фантомных» привязок — когда аккаунта уже нет, а метка осталась.
async function unbindUser(user) {
    if (!accountOf(user.id) && !user.claimedBy) return;

    if (!confirm(`Освободить карточку «${user.name}»?\n\nПривязка будет снята, человек сможет привязаться заново.`)) return;

    try {
        await detachEmployeeFromAccount(user.id, state.year);
        delete accessByEmployee[user.id];
        delete user.claimedBy;
        renderUsers();
        showNoticeLong(`Карточка «${user.name}» освобождена`);
    } catch (error) {
        console.error('[admin] не удалось освободить карточку:', error);
        setStatus(`Не удалось освободить: ${error.message}`, true);
    }
}

// Пароль сотрудник меняет сам: администратор отправляет письмо Firebase
async function resetPassword(user) {
    if (!confirm(`Отправить «${user.name}» письмо для смены пароля?`)) return;

    try {
        const result = await sendResetForEmployee(user.id, state.year);

        if (!result.ok) {
            setStatus(result.reason === 'no-account'
                ? 'У сотрудника ещё нет аккаунта — смена пароля не нужна'
                : 'В доступе не указана почта — письмо отправить некуда', true);
            return;
        }

        showNoticeLong(`Письмо для смены пароля отправлено на ${result.email}`);
    } catch (error) {
        console.error('[admin] не удалось отправить письмо:', error);
        setStatus(`Не удалось отправить письмо: ${error.message}`, true);
    }
}

async function removeUser(user) {
    // Если это карточка текущего входа — удаление снесло бы и свой доступ
    const ownUid = getCurrentUid();
    const linkedUid = Object.keys(access).find(uid => (access[uid] || {}).employeeId === user.id);
    if (ownUid && linkedUid === ownUid) {
        setStatus('Это ваша карточка: удаление уберёт и ваш доступ. Сначала отвяжите аккаунт в своём профиле.', true);
        return;
    }

    if (!confirm(`Удалить сотрудника «${user.name}»?\n\nВместе с ним удалятся все отпуска и доступ (пароль).`)) return;

    try {
        await window.firestore.deleteDoc(
            window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', user.id)
        );
        // Доступ привязан к аккаунту Firebase — удаляем по uid
        await deleteAccessByEmployee(user.id);

        users = users.filter(item => item.id !== user.id);
        delete access[user.id];
        renderUsers();
        showNoticeLong(`Сотрудник «${user.name}» удалён`);
    } catch (error) {
        console.error('[admin] не удалось удалить сотрудника:', error);
        setStatus(`Не удалось удалить сотрудника: ${error.message}`, true);
    }
}

// --- разметка и вход в панель ---

function buildPanelHtml() {
    return `
        <div class="admin-panel">
            <div class="help-tabs" id="admin-tabs">
                <button type="button" class="help-tab help-tab_active" data-tab="staff">Сотрудники и роли</button>
                <button type="button" class="help-tab" data-tab="access">Доступы</button>
                <button type="button" class="help-tab" data-tab="invite">Код приглашения</button>
            </div>

            <div class="admin-panel__section admin-tab" data-tab="staff">
                <div class="admin-panel__search">
                    <input type="text" class="profile-form__input" id="admin-search"
                        placeholder="Поиск: ФИО, табельный, группа, почта" autocomplete="off" />
                    <button type="button" class="btn btn_small" id="admin-filters-reset" hidden>Сбросить фильтры</button>
                    <button type="button" class="btn btn_small" id="admin-apply-roles"
                        title="Применить роли с карточек к аккаунтам">Применить роли</button>
                </div>

                <div class="admin-panel__table" id="admin-users"></div>
            </div>

            <div class="admin-panel__section admin-tab" data-tab="access" hidden>
                <div class="admin-panel__hint">Все аккаунты, которые могут войти: почта, имя, роль и к какой
                    карточке привязан. Лишние (например, тестовые) доступы можно удалить — вход по этой почте
                    пропадёт, а карточки и отпуска останутся.</div>
                <div class="admin-panel__table" id="admin-accounts"></div>
            </div>

            <div class="admin-panel__section admin-tab" data-tab="invite" hidden>
                <div class="admin-pass">
                    <label class="admin-pass__label" for="invite-code">Код приглашения</label>
                    <input type="text" class="profile-form__input" id="invite-code"
                        placeholder="Новый код приглашения" autocomplete="off" />
                    <button type="button" class="btn btn_add" id="invite-code-save">Сохранить</button>
                </div>

                <div class="admin-panel__hint">Этот код сотрудники вводят при получении доступа —
                    вместе со своей почтой и паролем.</div>
            </div>

            <div class="admin-panel__status" id="admin-status"></div>
        </div>
    `;
}

// Вкладки панели: показываем один раздел за раз, чтобы не было простыни
function showAdminTab(tab) {
    document.querySelectorAll('#admin-tabs .help-tab').forEach(node => {
        node.classList.toggle('help-tab_active', node.dataset.tab === tab);
    });

    document.querySelectorAll('.admin-panel .admin-tab').forEach(node => {
        node.hidden = node.dataset.tab !== tab;
    });
}

export async function renderAdminPanel(container) {
    closeColumnMenu();
    container.innerHTML = buildPanelHtml();
    statusNode = document.getElementById('admin-status');

    const searchNode = document.getElementById('admin-search');
    if (searchNode) searchNode.addEventListener('input', renderUsers);

    const resetFiltersButton = document.getElementById('admin-filters-reset');
    if (resetFiltersButton) resetFiltersButton.addEventListener('click', resetFilters);

    const adminTabs = document.getElementById('admin-tabs');
    if (adminTabs) {
        adminTabs.addEventListener('click', (event) => {
            const button = event.target.closest ? event.target.closest('.help-tab') : null;
            if (button && button.dataset.tab) showAdminTab(button.dataset.tab);
        });
    }

    // Принудительно применяем назначенные заранее роли — на случай, когда человек
    // уже получил доступ, а роль ждёт (раньше это происходило только при загрузке)
    const applyRolesButton = document.getElementById('admin-apply-roles');
    if (applyRolesButton) applyRolesButton.addEventListener('click', async () => {
        applyRolesButton.disabled = true;
        setStatus('Применяем назначенные роли…');

        try {
            await loadData();
            renderUsers();
            renderAccounts();
            setStatus('Назначенные роли применены, если аккаунты найдены. Проверьте роль в таблице');
        } catch (error) {
            console.error('[admin] не удалось применить роли:', error);
            setStatus(`Не удалось применить роли: ${error.message}`, true);
        } finally {
            applyRolesButton.disabled = false;
        }
    });

    const inviteButton = document.getElementById('invite-code-save');
    if (inviteButton) inviteButton.addEventListener('click', saveInviteCode);

    setStatus('Загружаем сотрудников…');

    try {
        await waitForState();
        await loadData();
        renderUsers();
        renderAccounts();
    } catch (error) {
        console.error('[admin] не удалось загрузить данные:', error);
        setStatus(`Не удалось загрузить сотрудников: ${error.message}`, true);
    }
}


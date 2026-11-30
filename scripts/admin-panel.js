// scripts/admin-panel.js — панель администратора: роли сотрудников и пароли.
// Рисуется в окне профиля у глобального администратора (отдельных кнопок не плодим).
//
// Важно: панель доступна только входу «Администратор» (у него нет своей карточки),
// обычным сотрудникам с ролью admin она не показывается — им роль даёт права
// в календаре, но не доступ к паролям и управлению всеми.

import { state } from './state.js';
import {
    ROLES, ROLE_LABELS, listAccessRecords, setEmployeeRole, sendResetForEmployee,
    deleteAccessByEmployee, detachEmployeeFromAccount, setTeamPassword, setAdminPassword, hasAdminPassword
} from './auth.js';
import { showNoticeLong } from './notice.js';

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

const hasPassword = (employeeId) => !!accountOf(employeeId);

// --- фильтры и сортировка таблицы ---

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

let sortKey = 'name';   // name | personnelNumber | group | email | role
let sortDir = 1;        // 1 — по возрастанию, -1 — по убыванию
let roleFilter = '';
let groupFilter = '';
let accessFilter = '';  // '' | yes | no

// Группа для фильтра: «Без группы» — один общий ключ
const groupKeyOf = (user) => {
    const id = user && user.groupId;
    return (id && id !== 'ungrouped' && groupNames[id]) ? id : '__none__';
};

function matchesFilters(user) {
    if (roleFilter && roleOf(user.id) !== roleFilter) return false;
    if (groupFilter && groupKeyOf(user) !== groupFilter) return false;

    if (accessFilter) {
        const gotAccess = hasPassword(user.id);
        if (accessFilter === 'yes' && !gotAccess) return false;
        if (accessFilter === 'no' && gotAccess) return false;
    }

    return true;
}

function sortValue(user, key) {
    const profile = user.profile || {};

    switch (key) {
        case 'personnelNumber': return profile.personnelNumber || '';
        case 'group': return groupNames[user.groupId] || '';
        case 'email': return emailOf(user);
        case 'role': return ROLE_LABELS[roleOf(user.id)] || '';
        default: return user.name || '';
    }
}

function compareUsers(a, b) {
    const cmp = collator.compare(sortValue(a, sortKey), sortValue(b, sortKey));
    if (cmp !== 0) return cmp * sortDir;
    return collator.compare(a.name || '', b.name || '');
}

const sortMark = (key) => (sortKey === key ? (sortDir > 0 ? ' ↑' : ' ↓') : '');

function setStatus(text, isError = false) {
    if (!statusNode) return;

    statusNode.textContent = text || '';
    statusNode.classList.toggle('profile-norm__warn', !!isError);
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

// Роль, назначенную заранее (до получения доступа), применяем, как только появился аккаунт
async function applyPlannedRoles() {
    for (const user of users) {
        const planned = user.plannedRole;
        if (!planned) continue;

        const account = accountOf(user.id);

        if (!account) {
            // Обычную роль хранить смысла нет — она и так по умолчанию
            if (planned === ROLES.USER) delete user.plannedRole;
            continue;
        }

        if (account.role === planned) {
            await clearPlannedRole(user.id);
            delete user.plannedRole;
            continue;
        }

        try {
            await setEmployeeRole(user.id, planned);
            access[account.uid] = { ...(access[account.uid] || {}), role: planned };
            account.role = planned;
            await clearPlannedRole(user.id);
            delete user.plannedRole;
        } catch (error) {
            console.warn('[admin] не удалось применить заранее назначенную роль:', error);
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
            <td><select class="year-select admin-table__role" id="role-${escapeHtml(user.id)}">${options}</select></td>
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
        .filter(matchesFilters)
        .sort(compareUsers);

    const head = (key, label) =>
        `<th class="admin-table__sortable" data-sort="${key}" title="Сортировать по столбцу">${label}${sortMark(key)}</th>`;

    listNode.innerHTML = `
        <table class="admin-table">
            <thead>
                <tr>
                    ${head('name', 'Сотрудник')}
                    ${head('personnelNumber', 'Табельный')}
                    ${head('group', 'Группа')}
                    ${head('email', 'Почта')}
                    ${head('role', 'Роль')}
                    <th></th>
                </tr>
            </thead>
            <tbody>${rows.map(rowHtml).join('') || '<tr><td colspan="6">Никого не найдено</td></tr>'}</tbody>
        </table>
    `;

    listNode.querySelectorAll('th[data-sort]').forEach(th => {
        th.addEventListener('click', () => {
            const key = th.dataset.sort;
            if (sortKey === key) sortDir = -sortDir;
            else { sortKey = key; sortDir = 1; }
            renderUsers();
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

    setStatus(`Сотрудников: ${users.length}`
        + (narrowed ? ` · показано: ${rows.length}` : '')
        + ` · администраторов: ${admins}`);
}

// --- фильтры над таблицей ---

function syncFilterControls() {
    const roleNode = document.getElementById('admin-role-filter');
    if (roleNode) roleNode.value = roleFilter;

    const groupNode = document.getElementById('admin-group-filter');
    if (groupNode) groupNode.value = groupFilter;

    const accessNode = document.getElementById('admin-access-filter');
    if (accessNode) accessNode.value = accessFilter;
}

// Списки ролей и групп строим по данным — вызывается после загрузки сотрудников
function fillFilters() {
    const roleNode = document.getElementById('admin-role-filter');
    if (roleNode) {
        roleNode.innerHTML = [
            '<option value="">Все роли</option>',
            `<option value="${ROLES.ADMIN}">${ROLE_LABELS[ROLES.ADMIN]}</option>`,
            `<option value="${ROLES.USER}">${ROLE_LABELS[ROLES.USER]}</option>`
        ].join('');
    }

    const groupNode = document.getElementById('admin-group-filter');
    if (groupNode) {
        const options = Object.keys(groupNames)
            .filter(id => id !== 'ungrouped')
            .sort((a, b) => collator.compare(groupNames[a] || '', groupNames[b] || ''))
            .map(id => `<option value="${escapeHtml(id)}">${escapeHtml(groupNames[id] || 'Без имени')}</option>`);

        groupNode.innerHTML = [
            '<option value="">Все группы</option>',
            ...options,
            '<option value="__none__">Без группы</option>'
        ].join('');
    }

    syncFilterControls();
}

function resetFilters() {
    roleFilter = '';
    groupFilter = '';
    accessFilter = '';

    const searchNode = document.getElementById('admin-search');
    if (searchNode) searchNode.value = '';

    syncFilterControls();
    renderUsers();
}

// --- действия ---

// Меняем только роль: пароль не трогаем (saveUserAccess с password = null)
async function refreshAdminPasswordHint() {
    const hint = document.querySelector('.admin-panel__hint');

    try {
        const isSet = await hasAdminPassword();
        if (!hint) return;

        hint.textContent = isSet
            ? 'Отдельный пароль администратора задан — он используется для входа «Войти как администратор».'
            : 'Отдельного пароля администратора пока нет — для входа админом работает пароль команды.';
        hint.classList.toggle('admin-panel__hint_warn', !isSet);
    } catch (error) {
        console.warn('[admin] не удалось проверить пароль администратора:', error);
    }
}

async function saveTeamPassword() {
    const input = document.getElementById('team-password');
    const value = input ? input.value : '';

    if (!value || value.length < 4) {
        setStatus('Пароль команды: не короче 4 символов', true);
        return;
    }

    try {
        await setTeamPassword(value);
        input.value = '';
        setStatus('Пароль команды обновлён');
        showNoticeLong('Пароль команды обновлён');
    } catch (error) {
        console.error('[admin] не удалось сменить пароль команды:', error);
        setStatus(`Не удалось сохранить пароль: ${error.message}`, true);
    }
}

async function saveAdminPassword() {
    const input = document.getElementById('admin-password');
    const value = input ? input.value : '';

    if (!value || value.length < 4) {
        setStatus('Пароль администратора: не короче 4 символов', true);
        return;
    }

    try {
        await setAdminPassword(value);
        input.value = '';
        setStatus('Пароль администратора обновлён');
        showNoticeLong('Пароль администратора обновлён');
        await refreshAdminPasswordHint();
    } catch (error) {
        console.error('[admin] не удалось сменить пароль администратора:', error);
        setStatus(`Не удалось сохранить пароль: ${error.message}`, true);
    }
}
// Меняем роль: если аккаунт есть — пишем в него, если нет — запоминаем до получения доступа
async function changeRole(user, role) {

    const nextRole = ROLE_OPTIONS.includes(role) ? role : ROLES.USER;
    const select = document.getElementById(`role-${user.id}`);
    if (select) select.disabled = true;

    try {
        const account = accountOf(user.id);

        if (account) {
            await setEmployeeRole(user.id, nextRole);
            access[account.uid] = { ...(access[account.uid] || {}), role: nextRole };
            account.role = nextRole;
            delete user.plannedRole;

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
            <div class="admin-panel__section">
                <div class="admin-panel__title">Сотрудники и роли</div>
                <div class="admin-panel__search">
                    <input type="text" class="profile-form__input" id="admin-search"
                        placeholder="Поиск: ФИО, табельный, группа, почта" autocomplete="off" />
                </div>

                <div class="admin-panel__filters">
                    <select class="year-select" id="admin-role-filter" title="Фильтр по роли"></select>
                    <select class="year-select" id="admin-group-filter" title="Фильтр по группе"></select>
                    <select class="year-select" id="admin-access-filter" title="Фильтр по доступу">
                        <option value="">Любой доступ</option>
                        <option value="yes">Есть доступ</option>
                        <option value="no">Нет доступа</option>
                    </select>
                    <button type="button" class="btn btn_small" id="admin-filters-reset">Сбросить</button>
                </div>

                <div class="admin-panel__table" id="admin-users"></div>
            </div>

            <div class="admin-panel__section">
                <div class="admin-panel__title">Пароли</div>

                <div class="admin-pass">
                    <label class="admin-pass__label" for="team-password">Пароль команды</label>
                    <input type="password" class="profile-form__input" id="team-password"
                        placeholder="Новый пароль команды" autocomplete="new-password" />
                    <button type="button" class="btn btn_add" id="team-password-save">Сохранить</button>
                </div>

                <div class="admin-pass">
                    <label class="admin-pass__label" for="admin-password">Пароль администратора</label>
                    <input type="password" class="profile-form__input" id="admin-password"
                        placeholder="Новый пароль администратора" autocomplete="new-password" />
                    <button type="button" class="btn btn_add" id="admin-password-save">Сохранить</button>
                </div>

                <div class="admin-panel__hint"></div>
            </div>

            <div class="admin-panel__status" id="admin-status"></div>
        </div>
    `;
}

export async function renderAdminPanel(container) {
    container.innerHTML = buildPanelHtml();
    statusNode = document.getElementById('admin-status');

    const searchNode = document.getElementById('admin-search');
    if (searchNode) searchNode.addEventListener('input', renderUsers);

    const roleFilterNode = document.getElementById('admin-role-filter');
    if (roleFilterNode) roleFilterNode.addEventListener('change', () => {
        roleFilter = roleFilterNode.value;
        renderUsers();
    });

    const groupFilterNode = document.getElementById('admin-group-filter');
    if (groupFilterNode) groupFilterNode.addEventListener('change', () => {
        groupFilter = groupFilterNode.value;
        renderUsers();
    });

    const accessFilterNode = document.getElementById('admin-access-filter');
    if (accessFilterNode) accessFilterNode.addEventListener('change', () => {
        accessFilter = accessFilterNode.value;
        renderUsers();
    });

    const resetFiltersButton = document.getElementById('admin-filters-reset');
    if (resetFiltersButton) resetFiltersButton.addEventListener('click', resetFilters);

    const teamButton = document.getElementById('team-password-save');
    if (teamButton) teamButton.addEventListener('click', saveTeamPassword);

    const adminButton = document.getElementById('admin-password-save');
    if (adminButton) adminButton.addEventListener('click', saveAdminPassword);

    setStatus('Загружаем сотрудников…');

    try {
        await loadData();
        fillFilters();
        renderUsers();
        await refreshAdminPasswordHint();
    } catch (error) {
        console.error('[admin] не удалось загрузить данные:', error);
        setStatus(`Не удалось загрузить сотрудников: ${error.message}`, true);
    }
}


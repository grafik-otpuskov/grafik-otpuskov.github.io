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
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru'));

    listNode.innerHTML = `
        <table class="admin-table">
            <thead>
                <tr>
                    <th>Сотрудник</th>
                    <th>Табельный</th>
                    <th>Группа</th>
                    <th>Почта</th>
                    <th>Роль</th>
                    <th></th>
                </tr>
            </thead>
            <tbody>${rows.map(rowHtml).join('') || '<tr><td colspan="6">Никого не найдено</td></tr>'}</tbody>
        </table>
    `;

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

    setStatus(`Сотрудников: ${users.length}`
        + (query ? ` · найдено: ${rows.length}` : '')
        + ` · администраторов: ${Object.keys(access).filter(uid => (access[uid] || {}).role === ROLES.ADMIN).length}`);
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

    const teamButton = document.getElementById('team-password-save');
    if (teamButton) teamButton.addEventListener('click', saveTeamPassword);

    const adminButton = document.getElementById('admin-password-save');
    if (adminButton) adminButton.addEventListener('click', saveAdminPassword);

    setStatus('Загружаем сотрудников…');

    try {
        await loadData();
        renderUsers();
        await refreshAdminPasswordHint();
    } catch (error) {
        console.error('[admin] не удалось загрузить данные:', error);
        setStatus(`Не удалось загрузить сотрудников: ${error.message}`, true);
    }
}


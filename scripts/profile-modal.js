// scripts/profile-modal.js — профиль сотрудника в отдельном широком окне

import { state, stateEvents } from './state.js';
import { loadDictionaries } from './dictionaries.js';
import { PROFILE_FIELDS, PROFILE_SECTIONS, getProfile, getEntitlement, isParentalLeave, toTemplateDate, sanitizeProfile, validateProfile, hasProfileErrors, composeFullName } from './profile.js';
import { createProfileForm } from './profile-form.js';
import { canEditUser, getCurrentUserId, clearSession, isAdmin, isAdminCard, changeLoginEmail } from './auth.js';
import { logEvent } from './log.js';
import { showNoticeLong } from './notice.js';
import { renderAdminPanel, closeColumnMenu } from './admin-panel.js';
import { renderAccountRow, clearAccountBox, getLoginEmail, describeEmailError } from './account-box.js';

const el = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

let profileForm = null;
let currentUser = null;
let editable = false;
let pendingEmail = '';   // почта входа, которую подтверждает пользователь
let newCardDraft = null; // черновик новой карточки: в базу попадает только после «Сохранить»

export function initProfileModal() {
    const popup = el('profile-popup');

    el('btn-profile').addEventListener('click', () => openProfileModal(getCurrentUserId()));
    el('profile-popup-close').addEventListener('click', closeProfileModal);
    el('profile-popup-cancel').addEventListener('click', closeProfileModal);
    el('profile-popup-save').addEventListener('click', saveProfile);
    el('profile-popup-delete').addEventListener('click', deleteProfile);
    popup.addEventListener('mousedown', (e) => {
        if (e.target === popup) closeProfileModal();
    });
}

export async function openProfileModal(userId, options = {}) {
    const popup = el('profile-popup');
    const user = userId ? state.users.find(item => item.id === userId) : null;

    // Новая карточка ещё не сохранена: живёт только внутри этого окна
    newCardDraft = options.isNew ? (options.draft || null) : null;
    currentUser = user || newCardDraft || null;
    editable = !!currentUser && canEditUser(currentUser.id);

    el('profile-popup-save').style.display = editable ? 'inline-flex' : 'none';

    // удалять может админ (любой профиль) или сам сотрудник (свой профиль)
    const isOwnProfile = !!currentUser && currentUser.id === getCurrentUserId();
    const canDelete = !newCardDraft && !!currentUser && (isAdmin() || (editable && isOwnProfile));
    const deleteButton = el('profile-popup-delete');

    deleteButton.hidden = !canDelete;
    deleteButton.textContent = isOwnProfile ? 'Удалить профиль' : 'Удалить сотрудника';

    el('profile-norm').textContent = '';

    // Панель администрирования: у входа «Администратор» (без своей карточки) — сразу,
    // у админа со своей карточкой — по кнопке в подвале профиля, а не вместо профиля
    const showAdminPanel = isAdmin() && (options.admin === true || (!userId && !getCurrentUserId()));

    const oldAdminButton = el('profile-admin-open');
    if (oldAdminButton) oldAdminButton.remove();

    resetEmailConfirm();

    if (showAdminPanel) {
        el('profile-popup-title').textContent = 'Администрирование';
        el('profile-popup-delete').hidden = true;
        el('profile-popup-save').style.display = 'none';
        el('profile-popup-content').classList.add('popup__content_admin');
        popup.classList.add('popup_opened');

        await renderAdminPanel(el('profile-popup-content'));
        renderAccountRow(el('profile-account'));
        return;
    }

    el('profile-popup-content').classList.remove('popup__content_admin');

    if (!currentUser) {
        el('profile-popup-title').textContent = 'Профиль';
        el('profile-popup-content').innerHTML = `<div class="profile-view__row">${
            userId ? 'Сотрудник не найден' : 'Вы вошли как администратор. Чтобы заполнить профиль, выберите себя при входе.'
        }</div>`;
        popup.classList.add('popup_opened');
        return;
    }

    await loadDictionaries();

    el('profile-popup-title').textContent = newCardDraft
        ? 'Новый сотрудник'
        : (isOwnProfile
            ? 'Мой профиль'
            : (currentUser.name ? `${currentUser.name}${isAdminCard(currentUser) ? ' — администратор' : ''}` : 'Профиль сотрудника'));

    const adminBadge = (!newCardDraft && isAdminCard(currentUser)) ? buildAdminBadge() : null;

    const content = editable
        ? createFormElement(currentUser)
        : buildReadOnly(getProfile(currentUser), !isAdmin() && !isOwnProfile);

    el('profile-popup-content').replaceChildren(...(adminBadge ? [adminBadge, content] : [content]));
    updateNormSummary();

    // Почта — это адрес входа: меняет её только сам сотрудник (Firebase требует
    // подтвердить текущий пароль). В чужом профиле поле оставляем только для чтения.
    if (!isOwnProfile) lockEmailField();

    // Админу со своей карточкой панель доступна кнопкой из подвала профиля
    if (isAdmin()) addAdminButton();

    popup.classList.add('popup_opened');

    // Чтобы переименовать было быстро: сразу ставим курсор в «Фамилия»,
    // когда правим чужой профиль или ФИО ещё не заполнено
    if (editable) {
        const current = getProfile(currentUser);
        const incomplete = !current.lastName || !current.firstName;

        if (!isOwnProfile || incomplete) {
            const lastNameInput = el('profile-popup-content').querySelector('.pf-field[data-field="lastName"] input');
            if (lastNameInput) {
                lastNameInput.focus();
                lastNameInput.select();
            }
        }
    }
}

export function closeProfileModal() {
    el('profile-popup').classList.remove('popup_opened');
    closeColumnMenu();
    resetEmailConfirm();
    newCardDraft = null;
    if (profileForm) {
        profileForm.destroy();
        profileForm = null;
    }
    currentUser = null;
}

// Форма профиля — общий модуль, тот же, что и при регистрации
function createFormElement(user) {
    profileForm = createProfileForm(getProfile(user), {
        users: state.users,
        currentUserId: user.id,
        onChange: updateNormSummary
    });

    return profileForm.element;
}

// Форма профиля (buildForm/buildField) перенесена в scripts/profile-form.js

// Значения списка (getComboOptions) — в scripts/profile-form.js


function buildAdminBadge() {
    const badge = document.createElement('div');
    badge.className = 'profile-view__badge';
    badge.title = 'Полные права на управление графиком';
    badge.innerHTML = '★ Администратор';
    return badge;
}

function buildReadOnly(profile, maskPrivate) {
    const view = document.createElement('div');
    view.className = 'profile-view';

    PROFILE_SECTIONS.forEach(section => {
        const fields = PROFILE_FIELDS.filter(field => field.section === section);
        if (fields.length === 0) return;

        const title = document.createElement('div');
        title.className = 'profile-form__section';
        title.textContent = section;
        view.appendChild(title);

        fields.forEach(field => {
            // Табельный номер и дата приёма — персональные данные: чужие не показываем
            const isPrivate = field.key === 'personnelNumber' || field.key === 'hireDate';
            const raw = profile[field.key];
            const hidden = maskPrivate && isPrivate && raw;

            const text = hidden
                ? '••••••'
                : (field.type === 'date' ? toTemplateDate(raw) : String(raw === undefined || raw === null ? '' : raw));

            const row = document.createElement('div');
            row.className = 'profile-view__row';
            row.innerHTML = `<span class="profile-view__label">${escapeHtml(field.label)}</span>
                <span class="profile-view__value">${text ? escapeHtml(text) : '—'}</span>`;
            view.appendChild(row);
        });
    });

    return view;
}

function collectProfile() {
    return profileForm ? profileForm.collect() : {};
}

function updateNormSummary() {
    const node = el('profile-norm');
    if (!node || !currentUser || !editable) return;

    const profile = collectProfile();

    if (isParentalLeave(profile)) {
        node.innerHTML = '<span class="profile-norm__warn">Отпуск по уходу за ребенком — норму не считаем</span>';
        return;
    }

    node.innerHTML = `Норма в году: ${profile.annualDays} + ${profile.northernDays} + ${profile.irregularDays} = `
        + `<b>${getEntitlement(profile)}</b> календарных дней`;
}

// --- смена почты входа прямо в профиле ---
// Поле «Почта» — это та же почта, что и для входа. Firebase требует подтвердить
// личность, поэтому текущий пароль спрашиваем один раз — при сохранении.

// Кнопка «Администрирование» для админа со своей карточкой: профиль остаётся профилем,
// а панель открывается отдельной кнопкой в подвале окна
function addAdminButton() {
    const actions = el('profile-popup').querySelector('.popup__actions');
    if (!actions || el('profile-admin-open')) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn_small';
    button.id = 'profile-admin-open';
    button.textContent = 'Администрирование';
    button.addEventListener('click', () => openProfileModal('', { admin: true }));

    actions.prepend(button);
}

// «Почта» — адрес входа, поэтому в чужом профиле она только для чтения
function lockEmailField() {
    const input = el('profile-popup-content').querySelector('.pf-field[data-field="email"] input');
    if (!input) return;

    input.disabled = true;
    input.title = 'Почту меняет сам сотрудник — это адрес для входа';
}

function resetEmailConfirm() {
    pendingEmail = '';
    clearAccountBox(el('profile-account'));
    const save = el('profile-popup-save');
    if (save) save.textContent = 'Сохранить';
}

function showEmailConfirm(email, message, kind) {
    const box = el('profile-account');

    if (pendingEmail !== email) {
        pendingEmail = email;
        box.innerHTML = `
            <span class="account-box__text">Почта входа станет <b>${escapeHtml(email)}</b> — введите текущий пароль</span>
            <input type="password" class="profile-form__input" id="account-password" placeholder="Текущий пароль" autocomplete="current-password" />
            <div class="account-box__message" id="account-email-message" hidden></div>
        `;
        box.hidden = false;
        el('profile-popup-save').textContent = 'Подтвердить';
        const input = el('account-password');
        if (input) input.focus();
    }

    const node = el('account-email-message');
    if (!node) return;

    node.textContent = message || '';
    node.hidden = !message;
    node.classList.toggle('account-box__message_error', kind === 'error');
    node.classList.toggle('account-box__message_ok', kind === 'ok');
}

async function saveProfile() {
    if (!currentUser || !editable) return;

    const button = el('profile-popup-save');
    // Чистим и проверяем ДО сохранения: почта и длины полей уедут и в Excel
    const profile = sanitizeProfile(collectProfile());
    const errors = validateProfile(profile);

    if (hasProfileErrors(errors)) {
        if (profileForm && profileForm.showErrors) profileForm.showErrors(errors);
        el('profile-norm').innerHTML = '<span class="profile-norm__warn">Проверьте выделенные поля</span>';
        return;
    }

    // «Почта» в своём профиле — та же почта, что и для входа. Если её изменили,
    // сначала меняем адрес аккаунта в Firebase (нужен текущий пароль).
    const isOwn = currentUser.id === getCurrentUserId();
    const newEmail = String(profile.email || '').trim();
    const emailChanged = isOwn && !!newEmail
        && newEmail.toLowerCase() !== String(getLoginEmail() || '').toLowerCase();

    if (!emailChanged && pendingEmail) resetEmailConfirm();

    if (emailChanged) {
        const passwordNode = el('account-password');
        const password = passwordNode ? passwordNode.value : '';

        if (!password) {
            showEmailConfirm(newEmail, '');
            return;
        }

        button.disabled = true;
        button.textContent = 'Меняем почту…';

        let result;
        try {
            result = await changeLoginEmail(newEmail, password);
        } catch (error) {
            console.error('[profile] ошибка смены почты:', error);
            result = { ok: false, reason: 'auth-error' };
        }

        if (!result.ok) {
            button.disabled = false;
            button.textContent = 'Подтвердить';
            showEmailConfirm(newEmail, describeEmailError(result.reason), 'error');
            return;
        }

        try { localStorage.setItem('vacationLastEmail', newEmail); } catch (error) { /* не критично */ }

        // Прямая смена недоступна — Firebase отправил письмо-подтверждение
        const doneText = result.pending
            ? `Письмо для подтверждения отправлено на ${newEmail}: перейдите по ссылке в письме — после этого почта входа изменится`
            : `Почта входа изменена на ${newEmail}`;

        resetEmailConfirm();
        showNoticeLong(doneText);
    }

    button.disabled = true;
    button.textContent = 'Сохранение…';

    try {
        const ref = window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', currentUser.id);

        // Имя сотрудника всегда «Фамилия Имя Отчество» — как в шаблоне Excel
        const fullName = composeFullName(profile) || currentUser.name;

        // Новую карточку пишем целиком (цвет, порядок, список отпусков): в базе
        // её ещё нет, и «Сохранить» — это и есть её создание
        const isCreating = !!newCardDraft;
        let cardData = { profile, name: fullName };

        if (isCreating) {
            const { id: draftId, ...rest } = newCardDraft;
            cardData = { ...rest, profile, name: fullName };
        }

        await window.firestore.setDoc(ref, cardData, { merge: true });

        currentUser.profile = profile;
        currentUser.name = fullName;

        // Записываем в журнал ДО закрытия окна: closeProfileModal обнуляет currentUser
        logEvent({
            action: isCreating ? 'user.add' : 'user.profile',
            message: isCreating ? `Добавил сотрудника «${fullName}»` : `Обновил профиль «${fullName}»`,
            targetId: currentUser.id,
            targetName: fullName,
            details: {
                position: profile.position,
                email: profile.email,
                personnelNumber: profile.personnelNumber
            }
        });

        stateEvents.dispatchEvent(new Event('statechange'));
        closeProfileModal();
    } catch (error) {
        console.error('[profile] Ошибка сохранения:', error);
    } finally {
        button.disabled = false;
        button.textContent = 'Сохранить';
    }
}

// Удаление профиля: админ — любой, сотрудник — только свой.
// Удаляем и сотрудника (вместе с отпусками), и доступ (пароль).
async function deleteProfile() {
    if (!currentUser) return;

    const isOwnProfile = currentUser.id === getCurrentUserId();
    if (!isAdmin() && !(editable && isOwnProfile)) return;

    const message = isOwnProfile
        ? `Удалить профиль «${currentUser.name}»?\n\nВместе с ним удалятся все отпуска и доступ (пароль). Это действие нельзя отменить.`
        : `Удалить сотрудника «${currentUser.name}»?\n\nВместе с ним удалятся все отпуска и доступ (пароль). Это действие нельзя отменить.`;

    if (!confirm(message)) return;

    const button = el('profile-popup-delete');
    const userId = currentUser.id;

    button.disabled = true;
    button.textContent = 'Удаление…';

    try {
        await window.firestore.deleteDoc(window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', userId));
        await window.firestore.deleteDoc(window.firestore.doc(window.db, 'access', userId));

        if (isOwnProfile) {
            logEvent({
                action: 'user.delete',
                level: 'warn',
                message: `Удалил свой профиль «${currentUser.name}»`,
                targetId: userId,
                targetName: currentUser.name
            });
            closeProfileModal();
            clearSession();
            window.location.href = 'login.html';
            return;
        }

        // админ удалил другого сотрудника — остаёмся в системе, обновляем список
        state.users = state.users.filter(user => user.id !== userId);
        closeProfileModal();
        stateEvents.dispatchEvent(new Event('statechange'));
    } catch (error) {
        console.error('[profile] Ошибка удаления:', error);
        button.disabled = false;
        button.textContent = isOwnProfile ? 'Удалить профиль' : 'Удалить сотрудника';
    }
}

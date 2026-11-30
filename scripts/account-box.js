// scripts/account-box.js — почта для входа (адрес аккаунта Firebase).
//
// В профиле сотрудника почта меняется прямо в поле «Почта» — это одно и то же
// поле и для входа, и для отчёта. Здесь живут общие помощники и компактная
// строка для панели администратора (у неё нет формы профиля).

import { changeLoginEmail, getCurrentUserId } from './auth.js';
import { state } from './state.js';
import { showNoticeLong } from './notice.js';

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());

// Текущая почта входа — адрес аккаунта Firebase
export const getLoginEmail = () => (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '';

// Понятные тексты вместо кодов Firebase
export function describeEmailError(reason) {
    switch (reason) {
        case 'auth/invalid-email':
            return 'Проверьте адрес почты';
        case 'auth/email-already-in-use':
            return 'Такую почту уже использует другой аккаунт';
        case 'auth/wrong-password':
        case 'auth/invalid-credential':
        case 'auth/invalid-login-credentials':
            return 'Неверный текущий пароль';
        case 'auth/requires-recent-login':
            return 'Сессия устарела — выйдите и войдите заново';
        case 'auth/too-many-requests':
            return 'Слишком много попыток. Подождите пару минут';
        case 'auth/network-request-failed':
            return 'Нет связи с сервером. Проверьте интернет';
        case 'auth/operation-not-allowed':
            return 'Firebase не разрешил смену почты — сообщите администратору';
        case 'no-user':
            return 'Сессия не найдена — войдите заново';
        default:
            return 'Не удалось сменить почту. Попробуйте ещё раз';
    }
}

export function clearAccountBox(container) {
    if (!container) return;
    container.hidden = true;
    container.replaceChildren();
}

// Переносим новую почту в карточку сотрудника (у входа «Администратор» карточки может и не быть)
export async function saveEmailToCard(email) {
    const userId = getCurrentUserId();
    if (!userId) return;

    try {
        await window.firestore.setDoc(
            window.firestore.doc(window.db, 'vacationData_v2', String(state.year), 'users', userId),
            { profile: { email } },
            { merge: true }
        );
    } catch (error) {
        console.warn('[account] не удалось записать почту в карточку:', error);
    }
}

// Компактная строка «Почта для входа» для панели администратора:
// у админа нет формы профиля, поэтому меняем почту прямо здесь.
export function renderAccountRow(container) {
    if (!container) return;

    container.hidden = false;
    container.innerHTML = `
        <span class="account-box__text">Почта для входа: <b>${escapeHtml(getLoginEmail() || '—')}</b></span>
        <input type="email" class="profile-form__input" id="account-email" placeholder="Новая почта" autocomplete="off" />
        <input type="password" class="profile-form__input" id="account-password" placeholder="Текущий пароль" autocomplete="current-password" />
        <button type="button" class="btn btn_add" id="account-email-save">Сменить</button>
        <div class="account-box__message" id="account-email-message" hidden></div>
    `;

    const emailInput = container.querySelector('#account-email');
    const passwordInput = container.querySelector('#account-password');
    const messageNode = container.querySelector('#account-email-message');
    const saveButton = container.querySelector('#account-email-save');

    const showMessage = (text, kind) => {
        messageNode.textContent = text || '';
        messageNode.hidden = !text;
        messageNode.classList.toggle('account-box__message_error', kind === 'error');
        messageNode.classList.toggle('account-box__message_ok', kind === 'ok');
    };

    const submit = async () => {
        const email = emailInput.value.trim();
        const password = passwordInput.value;

        showMessage('');

        if (!validEmail(email)) {
            showMessage('Укажите почту в формате name@company.ru', 'error');
            emailInput.focus();
            return;
        }
        if (email.toLowerCase() === getLoginEmail().toLowerCase()) {
            showMessage('Это и есть текущая почта — введите другую', 'error');
            emailInput.focus();
            return;
        }
        if (!password) {
            showMessage('Введите текущий пароль', 'error');
            passwordInput.focus();
            return;
        }

        saveButton.disabled = true;
        saveButton.textContent = 'Меняем…';

        try {
            const result = await changeLoginEmail(email, password);

            if (!result.ok) {
                showMessage(describeEmailError(result.reason), 'error');
                return;
            }

            try { localStorage.setItem('vacationLastEmail', email); } catch (error) { /* не критично */ }

            await saveEmailToCard(email);

            // Прямая смена недоступна — Firebase отправил письмо-подтверждение
            const textNode = container.querySelector('.account-box__text');
            if (textNode && !result.pending) {
                textNode.innerHTML = `Почта для входа: <b>${escapeHtml(email)}</b>`;
            }

            emailInput.value = '';
            passwordInput.value = '';

            const doneText = result.pending
                ? `Письмо для подтверждения отправлено на ${email}: перейдите по ссылке в письме — после этого почта входа изменится`
                : `Почта для входа изменена на ${email}`;

            showMessage(doneText, 'ok');
            showNoticeLong(doneText);
        } catch (error) {
            console.error('[account] не удалось сменить почту:', error);
            showMessage(describeEmailError('auth-error'), 'error');
        } finally {
            saveButton.disabled = false;
            saveButton.textContent = 'Сменить';
        }
    };

    saveButton.addEventListener('click', submit);
    [emailInput, passwordInput].forEach(node => {
        node.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') submit();
        });
    });
}

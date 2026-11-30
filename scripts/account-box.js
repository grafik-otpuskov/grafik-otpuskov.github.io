// scripts/account-box.js — «Почта для входа»: смена адреса аккаунта Firebase.
// Один и тот же блок показываем и в своём профиле, и в панели администратора.

import { changeLoginEmail, getCurrentUserId } from './auth.js';
import { state } from './state.js';
import { showNoticeLong } from './notice.js';

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());

const accountEmail = () => (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '';

// Понятные тексты вместо кодов Firebase
function describeError(reason) {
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
            return 'Смена почты сейчас недоступна — сообщите администратору';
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

export function renderAccountBox(container) {
    if (!container) return;

    const current = accountEmail();
    container.hidden = false;
    container.innerHTML = `
        <div class="admin-panel__title">Почта для входа</div>
        <p class="account-box__current">Сейчас: <b>${escapeHtml(current || '—')}</b></p>
        <input type="email" class="profile-form__input" id="account-email" placeholder="Новая почта" autocomplete="off" />
        <input type="password" class="profile-form__input" id="account-password" placeholder="Текущий пароль" autocomplete="current-password" />
        <button type="button" class="btn btn_add" id="account-email-save">Сменить почту</button>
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
        if (email.toLowerCase() === accountEmail().toLowerCase()) {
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
                showMessage(describeError(result.reason), 'error');
                return;
            }

            try { localStorage.setItem('vacationLastEmail', email); } catch (error) { /* не критично */ }

            // Почту переносим и в карточку сотрудника — иначе профиль показывал бы старую
            await saveEmailToCard(email);

            const currentNode = container.querySelector('.account-box__current');
            if (currentNode) currentNode.innerHTML = `Сейчас: <b>${escapeHtml(email)}</b>`;

            emailInput.value = '';
            passwordInput.value = '';
            showMessage(`Почта для входа изменена на ${email}`, 'ok');
            showNoticeLong(`Почта для входа изменена на ${email}`);
        } catch (error) {
            console.error('[account] не удалось сменить почту:', error);
            showMessage(describeError('auth-error'), 'error');
        } finally {
            saveButton.disabled = false;
            saveButton.textContent = 'Сменить почту';
        }
    };

    saveButton.addEventListener('click', submit);
    [emailInput, passwordInput].forEach(node => {
        node.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') submit();
        });
    });
}

// Перенос новой почты в карточку сотрудника (у входа «Администратор» карточки может и не быть)
async function saveEmailToCard(email) {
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
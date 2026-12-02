// scripts/login.js — вход: почта и пароль (Firebase Auth) → получение доступа по
// коду приглашения → привязка к своей карточке в графике.

import {
    ROLES,
    saveSession,
    isAuthenticated,
    signIn,
    registerSelf,
    requestPasswordReset,
    bootstrapAccess,
    attachEmployeeToSelf,
    listAccessRecords
} from './auth.js';
import { createProfileForm } from './profile-form.js';
import { loadDictionaries } from './dictionaries.js';
import { getProfile, getEntitlement, isParentalLeave, sanitizeProfile, validateProfile, hasProfileErrors } from './profile.js';
import { collectPeopleFromNearbyYears } from './state.js';
import { logEvent } from './log.js';

const el = (id) => document.getElementById(id);

// Сравниваем ФИО без учёта порядка слов: «Петров Иван» и «Иван Петров» — один человек
const normalizeName = (value) => String(value || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');

const stepEmail = el('step-email');
const stepSignup = el('step-signup');
const stepSelf = el('step-self');
const stepProfile = el('step-profile');

let people = [];
let currentYear = null;
let regProfileForm = null;
let pendingUser = null;

function showStep(step) {
    [stepEmail, stepSignup, stepSelf, stepProfile].forEach(node => { node.hidden = node !== step; });
    document.querySelector('.login').classList.toggle('login_wide', step === stepProfile);
}

function showError(node, message) {
    node.textContent = message || '';
    node.hidden = !message;
}

function resolveYear() {
    const params = new URLSearchParams(window.location.search);
    const urlYear = Number(params.get('year'));
    if (Number.isInteger(urlYear) && urlYear >= 2000 && urlYear <= 2100) return urlYear;

    const stored = Number(localStorage.getItem('vacationYear'));
    if (Number.isInteger(stored) && stored >= 2000 && stored <= 2100) return stored;

    return new Date().getFullYear();
}

function finishLogin(userId, name, role, year) {
    // запоминаем год записи, чтобы приложение открыло тот же год
    if (year) localStorage.setItem('vacationYear', String(year));
    saveSession({ userId, name, role });

    logEvent({
        action: 'auth.login',
        message: `Вход: ${name} (${role === ROLES.ADMIN ? 'администратор' : 'сотрудник'})`,
        targetId: userId,
        targetName: name,
        year
    });

    window.location.href = 'index.html';
}

// --- шаг профиля после регистрации ---

async function showProfileStep(userId, userName) {
    pendingUser = { id: userId, name: userName };

    await loadDictionaries();

    // Токен после создания аккаунта применяется не сразу: обновляем его,
    // иначе карточку не прочитать и профиль откроется пустым
    try {
        if (window.auth && window.auth.currentUser) await window.auth.currentUser.getIdToken(true);
    } catch (error) {
        console.warn('[login] не удалось обновить токен:', error);
    }

    // Профиль берём из карточки сотрудника: если человек уже был в графике
    // (например, из Excel), поля должны быть заполнены, а не пустые
    let source = people.find(item => item.id === userId) || null;

    for (let attempt = 0; attempt < 2 && (!source || !source.profile); attempt++) {
        try {
            const snap = await window.firestore.getDoc(
                window.firestore.doc(window.db, 'vacationData_v2', String(currentYear), 'users', userId)
            );
            if (snap.exists()) source = { id: userId, ...snap.data() };
        } catch (error) {
            console.warn('[login] не удалось прочитать карточку сотрудника:', error);
        }

        if (!source || !source.profile) await new Promise(resolve => setTimeout(resolve, 600));
    }

    // Если карточка уже заполнена (например, данные пришли из Excel) — форму не показываем,
    // человек сразу попадает в график. Пустая форма только пугает.
    const existingProfile = getProfile(source || {});
    const alreadyFilled = ['legalEntity', 'city', 'department', 'position', 'personnelNumber', 'hireDate', 'email']
        .some(key => existingProfile[key]);

    if (alreadyFilled) {
        finishLogin(userId, userName, ROLES.USER, currentYear);
        return;
    }

    regProfileForm = createProfileForm(existingProfile, {
        users: people.length ? people : selfCandidates,
        currentUserId: userId,
        onChange: updateRegNorm
    });

    // Почту подставляем из аккаунта — её человек уже ввёл при получении доступа
    const accountEmail = (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '';
    const emailInput = regProfileForm.element.querySelector('.pf-field[data-field="email"] input');

    if (emailInput && accountEmail && !emailInput.value) {
        emailInput.value = accountEmail;
        emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    }

    el('reg-profile-form').replaceChildren(regProfileForm.element);
    showError(el('reg-profile-error'), '');
    updateRegNorm();
    showStep(stepProfile);
}

function updateRegNorm() {
    const node = el('reg-profile-norm');
    if (!node || !regProfileForm) return;

    const profile = regProfileForm.collect();

    node.innerHTML = isParentalLeave(profile)
        ? '<span class="profile-norm__warn">Отпуск по уходу за ребенком — норму не считаем</span>'
        : `Норма в году: ${profile.annualDays} + ${profile.northernDays} + ${profile.irregularDays} = <b>${getEntitlement(profile)}</b> календарных дней`;
}

el('reg-profile-save').addEventListener('click', async () => {
    if (!pendingUser || !regProfileForm) return;

    const button = el('reg-profile-save');
    const errorNode = el('reg-profile-error');
    showError(errorNode, '');

    // Чистим и проверяем до входа: почта и длины полей уедут ещё и в Excel
    const profile = sanitizeProfile(regProfileForm.collect());
    const errors = validateProfile(profile);

    if (hasProfileErrors(errors)) {
        if (regProfileForm.showErrors) regProfileForm.showErrors(errors);
        showError(errorNode, 'Проверьте выделенные поля');
        return;
    }

    button.disabled = true;
    button.textContent = 'Сохранение…';

    try {
        const ref = window.firestore.doc(window.db, 'vacationData_v2', String(currentYear), 'users', pendingUser.id);
        await window.firestore.setDoc(ref, { profile }, { merge: true });

        finishLogin(pendingUser.id, pendingUser.name, ROLES.USER, currentYear);
    } catch (error) {
        console.error('[login] Ошибка сохранения профиля:', error);
        showError(errorNode, 'Не удалось сохранить профиль — можно заполнить позже');
        button.disabled = false;
        button.textContent = 'Сохранить и войти';
    }
});

el('reg-profile-skip').addEventListener('click', () => {
    if (!pendingUser) return;
    finishLogin(pendingUser.id, pendingUser.name, ROLES.USER, currentYear);
});

// --- вход по почте (Firebase Auth) и регистрация по коду приглашения ---

const LAST_EMAIL_KEY = 'vacationLastEmail';

// Понятные тексты вместо кодов Firebase
function describeAuthError(reason) {
    switch (reason) {
        case 'auth/invalid-email':
            return 'Проверьте адрес почты';
        case 'auth/invalid-credential':
        case 'auth/wrong-password':
        case 'auth/user-not-found':
            return 'Неверная почта или пароль';
        case 'auth/too-many-requests':
            return 'Слишком много попыток входа. Подождите пару минут';
        case 'auth/network-request-failed':
            return 'Нет связи с сервером. Проверьте интернет';
        case 'auth/operation-not-allowed':
            return 'Вход по почте сейчас выключен — сообщите администратору';
        case 'no-access':
            return 'Аккаунт есть, но доступ к графику не выдан. Если код приглашения не подошёл — заполните «Получить доступ» заново (тот же пароль и верный код) или обратитесь к администратору';
        case 'access-write-failed':
            return 'Код приглашения не подошёл';
        case 'auth/email-already-in-use':
            return 'Такая почта уже зарегистрирована. Если это ваша почта — войдите или сбросьте пароль письмом; если нет — обратитесь к администратору';
        case 'auth/weak-password':
            return 'Пароль должен быть не короче 6 символов';
        default:
            return 'Не удалось выполнить вход. Попробуйте ещё раз';
    }
}

const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
const namePartPattern = /^[А-Яа-яЁёA-Za-z][А-Яа-яЁёA-Za-z-]*$/;

function goToApp(year) {
    if (year) localStorage.setItem('vacationYear', String(year));
    window.location.href = 'index.html';
}

el('email-submit').addEventListener('click', async () => {
    const button = el('email-submit');
    const errorNode = el('email-error');
    const noticeNode = el('email-notice');
    const email = el('email-input').value.trim();
    const password = el('email-password').value;

    showError(errorNode, '');
    showError(noticeNode, '');

    if (!validEmail(email)) {
        showError(errorNode, 'Укажите свою почту — например name@company.ru');
        el('email-input').focus();
        return;
    }
    if (!password) {
        showError(errorNode, 'Введите пароль');
        el('email-password').focus();
        return;
    }

    button.disabled = true;
    button.textContent = 'Вход…';

    try {
        const result = await signIn(email, password);

        if (!result.ok) {
            const reason = describeAuthError(result.reason);

            showError(errorNode, reason);

            // Неудачную попытку входа пишем в журнал: у человека ещё нет сессии,
            // поэтому правило Firestore разрешает такие записи без авторизации
            logEvent({
                action: 'auth.login_failed',
                level: 'warn',
                message: `Неудачный вход: ${email} — ${reason}`,
                targetName: email,
                actorName: email,
                details: { email, reason: result.reason },
                year: resolveYear()
            });

            return;
        }

        try { localStorage.setItem(LAST_EMAIL_KEY, email); } catch (error) { /* не критично */ }

        // Карточка могла остаться только «на бумаге» (её удалили или она из другого года) —
        // тогда тоже предлагаем найти себя в графике
        let hasCard = false;

        if (result.access.employeeId) {
            try {
                const { people: found } = await collectPeopleFromNearbyYears(resolveYear());
                hasCard = found.some(item => item.id === result.access.employeeId);
            } catch (error) {
                console.warn('[login] не удалось проверить карточку:', error);
                hasCard = true;
            }
        }

        // Администратора не заставляем выбирать себя: ему карточка не нужна
        if (!hasCard && result.access.role !== ROLES.ADMIN) {
            logEvent({
                action: 'auth.login',
                message: `Вход без карточки: ${result.access.name || email}`,
                targetName: result.access.name || email
            });

            pendingSignup = {
                name: result.access.name || '',
                employeeId: '',
                fromLogin: true,
                role: result.access.role || ROLES.USER
            };
            await openSelfStep();
            return;
        }

        logEvent({
            action: 'auth.login',
            message: `Вход: ${result.access.name || email} (${result.access.role === ROLES.ADMIN ? 'администратор' : 'сотрудник'})`,
            targetId: result.access.employeeId || '',
            targetName: result.access.name || email
        });

        goToApp();
    } catch (error) {
        console.error('[login] ошибка входа:', error);
        showError(errorNode, describeAuthError('auth-error'));
    } finally {
        button.disabled = false;
        button.textContent = 'Войти';
    }
});

// Письмо для сброса пароля
el('email-reset').addEventListener('click', async () => {
    const errorNode = el('email-error');
    const noticeNode = el('email-notice');
    const email = el('email-input').value.trim();

    showError(errorNode, '');
    showError(noticeNode, '');

    if (!validEmail(email)) {
        showError(errorNode, 'Сначала введите почту, потом нажмите «Забыли пароль»');
        return;
    }

    try {
        await requestPasswordReset(email);
        showError(noticeNode, `Письмо для сброса пароля отправлено на ${email}. Проверьте почту и папку «Спам»`);
    } catch (error) {
        console.error('[login] сброс пароля:', error);
        showError(errorNode, describeAuthError(error && error.code));
    }
});

// Первый вход: создаём документ доступа сами, если есть верный код приглашения
// (администратором становится только тот, кто заходит первым — пока админов нет)
el('email-bootstrap').addEventListener('click', async () => {
    const errorNode = el('email-error');
    const noticeNode = el('email-notice');
    const email = el('email-input').value.trim();
    const password = el('email-password').value;

    showError(errorNode, '');
    showError(noticeNode, '');

    if (!validEmail(email) || !password) {
        showError(errorNode, 'Сначала введите почту и пароль, потом нажмите эту ссылку');
        return;
    }

    const inviteCode = prompt('Код приглашения (общий пароль команды):');
    if (!inviteCode) return;

    try {
        const result = await bootstrapAccess(email, password, inviteCode);

        if (!result.ok) {
            showError(errorNode, describeAuthError(result.reason));
            return;
        }

        logEvent({
            action: 'auth.bootstrap',
            level: 'warn',
            message: `Первый вход: создан доступ (${result.role === ROLES.ADMIN ? 'администратор' : 'сотрудник'})`,
            targetId: result.uid
        });

        goToApp();
    } catch (error) {
        console.error('[login] первый вход:', error);
        showError(errorNode, 'Не удалось создать доступ');
    }
});

el('email-signup').addEventListener('click', () => {
    showError(el('email-error'), '');
    showError(el('email-notice'), '');
    showStep(stepSignup);
    el('signup-last').focus();
});

el('signup-cancel').addEventListener('click', () => showStep(stepEmail));

el('signup-submit').addEventListener('click', async () => {
    const button = el('signup-submit');
    const errorNode = el('signup-error');

    const lastName = el('signup-last').value.trim();
    const firstName = el('signup-first').value.trim();
    const email = el('signup-email').value.trim();
    const password = el('signup-password').value;
    const password2 = el('signup-password2').value;
    const inviteCode = el('signup-invite').value;

    showError(errorNode, '');

    if (!lastName || !firstName) {
        showError(errorNode, 'Укажите фамилию и имя — оба поля обязательны');
        (lastName ? el('signup-first') : el('signup-last')).focus();
        return;
    }
    if (!namePartPattern.test(lastName) || !namePartPattern.test(firstName)) {
        showError(errorNode, 'Фамилия и имя — только буквы (можно дефис), без цифр и лишних пробелов');
        return;
    }
    if (!validEmail(email)) {
        showError(errorNode, 'Укажите почту — на неё можно будет сбросить пароль');
        el('signup-email').focus();
        return;
    }
    if (password.length < 6) {
        showError(errorNode, 'Пароль должен быть не короче 6 символов');
        return;
    }
    if (password !== password2) {
        showError(errorNode, 'Пароли не совпадают');
        return;
    }
    if (!inviteCode) {
        showError(errorNode, 'Введите код приглашения — его выдаёт администратор');
        el('signup-invite').focus();
        return;
    }

    const name = `${lastName} ${firstName}`;
    const duplicate = people.find(user => normalizeName(user.name) === normalizeName(name));
    if (duplicate) {
        showError(errorNode, `«${name}» уже есть в графике. Вернитесь назад и войдите или уточните у администратора`);
        return;
    }

    button.disabled = true;
    button.textContent = 'Создание…';

    try {
        const result = await registerSelf({ email, password, inviteCode, name });

        if (!result.ok) {
            showError(errorNode, describeAuthError(result.reason));
            return;
        }

        pendingSignup = { employeeId: result.employeeId, name };

        logEvent({
            action: 'auth.signup',
            message: `Получил доступ: ${name}`,
            targetId: result.employeeId,
            targetName: name
        });

        // Дальше — «найдите себя в графике»: привязка к своей карточке,
        // чтобы не появился дубль сотрудника
        await openSelfStep();
    } catch (error) {
        console.error('[login] ошибка регистрации:', error);
        showError(errorNode, 'Не удалось завершить регистрацию, попробуйте ещё раз');
    } finally {
        button.disabled = false;
        button.textContent = 'Создать и продолжить';
    }
});

['signup-last', 'signup-first', 'signup-email', 'signup-password', 'signup-password2', 'signup-invite'].forEach(id => {
    el(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') el('signup-submit').click();
    });
});

['email-input', 'email-password'].forEach(id => {
    el(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') el('email-submit').click();
    });
});

// --- шаг «найдите себя в графике» после получения доступа ---

let pendingSignup = null;
let selfCandidates = [];
let selfQuery = '';

async function openSelfStep() {
    // После создания аккаунта токен может примениться не мгновенно: если читать сразу,
    // запрос уходит без него и правила отдают пустой список. Обновляем токен и пробуем ещё раз.
    try {
        if (window.auth && window.auth.currentUser) await window.auth.currentUser.getIdToken(true);
    } catch (error) {
        console.warn('[login] не удалось обновить токен:', error);
    }

    selfCandidates = [];

    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const { people: found, mainYear } = await collectPeopleFromNearbyYears(resolveYear());
            currentYear = mainYear;
            selfCandidates = found
                .filter(item => item.year === mainYear)
                .map(item => ({ id: item.id, name: item.name || '', claimedBy: item.claimedBy || '' }));

            if (selfCandidates.length > 0) break;
        } catch (error) {
            console.error('[login] не удалось прочитать сотрудников:', error);
            selfCandidates = [];
        }

        await new Promise(resolve => setTimeout(resolve, 700));
    }

    // Карточки, занятые чужим аккаунтом, не предлагаем
    try {
        const records = await listAccessRecords();
        const taken = new Set(Object.keys(records).map(uid => (records[uid] || {}).employeeId).filter(Boolean));
        const myUid = (window.auth && window.auth.currentUser && window.auth.currentUser.uid) || '';

        selfCandidates = selfCandidates.filter(item =>
            !taken.has(item.id) && (!item.claimedBy || item.claimedBy === myUid)
        );
    } catch (error) {
        console.warn('[login] не удалось проверить занятые карточки:', error);
    }

    selfCandidates.sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));

    selfQuery = '';
    el('self-search').value = '';
    renderSelfList();
    showStep(stepSelf);
    el('self-search').focus();
}

function renderSelfList() {
    const list = el('self-list');
    const query = selfQuery.trim().toLowerCase();
    const items = selfCandidates
        .filter(item => !query || String(item.name).toLowerCase().includes(query))
        .slice(0, 100);

    list.innerHTML = '';

    if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'login__hint';
        empty.textContent = query
            ? 'Никого не нашли — нажмите «Меня нет в списке»'
            : 'Список не загрузился. Нажмите «Обновить список»';
        list.appendChild(empty);

        if (!query) {
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'login__list-item';
            retry.textContent = 'Обновить список';
            retry.addEventListener('click', () => openSelfStep());
            list.appendChild(retry);
        }

        return;
    }

    items.forEach(item => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'login__list-item';
        button.textContent = item.name || '(без имени)';
        button.addEventListener('click', () => pickSelf(item));
        list.appendChild(button);
    });
}

async function pickSelf(candidate) {
    const errorNode = el('self-error');
    showError(errorNode, '');

    // Привязаться можно только к своей карточке: имя должно совпадать с тем,
    // что человек ввёл при получении доступа. Сравниваем по СЛОВАМ, а не строками:
    // в карточке обычно есть отчество, которого в форме нет, и из-за него
    // «Кочеткова Анна» не совпадала с «Кочеткова Анна Игоревна».
    const splitWords = (value) => normalizeName(value).split(' ').filter(Boolean);
    const wantedWords = splitWords(pendingSignup ? pendingSignup.name : '');
    const candidateWords = splitWords(candidate.name);
    const containsAll = (words, pool) => words.length > 0 && words.every(word => pool.includes(word));
    let matches = containsAll(wantedWords, candidateWords) || containsAll(candidateWords, wantedWords);

    // В документе доступа имени может не быть (например, роль назначили заранее).
    // Тогда сверять нечем: не блокируем наглухо, но просим подтвердить вручную.
    if (!matches && wantedWords.length === 0) {
        matches = window.confirm(`В вашем доступе не указано имя. Привязать карточку «${candidate.name}»?`);
    }

    if (!matches) {
        const entered = (pendingSignup && pendingSignup.name) || '';
        showError(errorNode, entered
            ? `«${candidate.name}» — это другая карточка. Вы указали «${entered}»: найдите свою или нажмите «Меня нет в списке»`
            : 'В доступе не указано имя, сверить не удалось. Нажмите «Меня нет в списке» или обратитесь к администратору');
        return;
    }

    const uid = window.auth && window.auth.currentUser ? window.auth.currentUser.uid : '';
    const cardRef = window.firestore.doc(window.db, 'vacationData_v2', String(currentYear), 'users', candidate.id);

    if (uid) {
        // Сначала обновляем сессию: без свежего токена правила Firestore могут
        // не увидеть наш документ доступа и отклонить запись
        try {
            if (window.auth.currentUser) await window.auth.currentUser.getIdToken(true);
        } catch (tokenError) {
            console.warn('[login] не удалось обновить токен:', tokenError);
        }

        // Метка владельца — мягкая защита от захвата чужой карточки. Если её не
        // удалось поставить (карточка когда-то была помечена другим аккаунтом),
        // привязку НЕ блокируем: настоящая связь — employeeId в документе доступа,
        // он пишется ниже и правилами разрешён всегда.
        try {
            await window.firestore.setDoc(cardRef, { claimedBy: uid }, { merge: true });
        } catch (claimError) {
            console.warn('[login] метку владельца поставить не удалось, продолжаем привязку:', claimError);
        }
    }

    try {
        const result = await attachEmployeeToSelf(candidate.id);
        if (!result.ok) {
            showError(errorNode, 'Не удалось привязать карточку, попробуйте ещё раз');
            return;
        }

        // Почту из аккаунта переносим в карточку сотрудника — чтобы профиль был заполнен
        const accountEmail = (window.auth && window.auth.currentUser && window.auth.currentUser.email) || '';

        if (accountEmail) {
            try {
                await window.firestore.setDoc(
                    window.firestore.doc(window.db, 'vacationData_v2', String(currentYear), 'users', candidate.id),
                    { profile: { email: accountEmail } },
                    { merge: true }
                );
            } catch (error) {
                console.warn('[login] не удалось записать почту в карточку:', error);
            }
        }

        // Если привязка идёт при обычном входе — сразу в приложение, форму профиля не показываем
        if (pendingSignup && pendingSignup.fromLogin) {
            finishLogin(candidate.id, candidate.name, ROLES.USER, currentYear);
            return;
        }

        logEvent({ action: 'auth.attach', message: `Привязался к карточке «${candidate.name}»`, targetId: candidate.id, targetName: candidate.name });
        await showProfileStep(candidate.id, candidate.name);
    } catch (error) {
        console.error('[login] привязка карточки:', error);
        showError(errorNode, 'Не удалось привязать карточку, попробуйте ещё раз');
    }
}

// «Меня нет в списке» — создаём свою карточку сотрудника
async function createOwnCard() {
    const errorNode = el('self-error');
    if (!pendingSignup) return;

    showError(errorNode, '');

    try {
        const { doc, setDoc } = window.firestore;
        const ref = doc(window.db, 'vacationData_v2', String(currentYear), 'users', pendingSignup.employeeId);

        await setDoc(ref, {
            name: pendingSignup.name,
            color: '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0'),
            vacations: [],
            order: Date.now(),
            isHidden: false,
            isVisible: true,
            groupId: ''
        });

        await showProfileStep(pendingSignup.employeeId, pendingSignup.name);
    } catch (error) {
        console.error('[login] создание карточки:', error);
        showError(errorNode, 'Не удалось создать карточку, попробуйте ещё раз');
    }
}

el('self-search').addEventListener('input', (event) => {
    selfQuery = event.target.value;
    renderSelfList();
});

el('self-create').addEventListener('click', createOwnCard);

el('self-skip').addEventListener('click', () => {
    if (!pendingSignup) return;
    logEvent({ action: 'auth.signup', message: `Вошел без привязки: ${pendingSignup.name}`, targetName: pendingSignup.name });
    // Роль берём из аккаунта (у администратора она своя) — «Пропустить» права не меняет
    finishLogin('', pendingSignup.name, pendingSignup.role || ROLES.USER, currentYear);
});

// --- старт ---

if (isAuthenticated()) {
    window.location.replace('index.html');
} else {
    // Подставляем почту, которой входили в прошлый раз — набирать заново не нужно
    let lastEmail = '';

    try {
        lastEmail = localStorage.getItem(LAST_EMAIL_KEY) || '';
    } catch (error) {
        console.warn('[login] не удалось прочитать сохранённую почту:', error);
    }

    showStep(stepEmail);

    if (lastEmail) {
        el('email-input').value = lastEmail;
        el('email-password').focus();
    } else {
        el('email-input').focus();
    }
}

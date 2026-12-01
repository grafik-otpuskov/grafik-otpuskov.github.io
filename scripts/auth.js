// scripts/auth.js — вход, роли и права доступа
//
// Этап A: роли живут в Firestore (коллекция access), проверка паролей — на клиенте.
// Это разграничение прав и удобство, а не защита от недобросовестного пользователя
// (клиентские проверки всегда можно обойти через DevTools).
// Этап B: Firebase Auth + правила Firestore сделают то же самое по-настоящему —
// тогда меняется только этот модуль, остальной код остаётся как есть.

const SESSION_KEY = 'vacationAuth';
const USER_ID_KEY = 'vacationUserId';
const USER_NAME_KEY = 'vacationUserName';
const ROLE_KEY = 'vacationUserRole';

export const ROLES = {
    ADMIN: 'admin',
    USER: 'user',
    VIEWER: 'viewer'
};

export const ROLE_LABELS = {
    admin: 'Администратор',
    user: 'Сотрудник',
    viewer: 'Только просмотр'
};

export const ACCESS_COLLECTION = 'access';

// --- сессия ---

export function isAuthenticated() {
    return sessionStorage.getItem(SESSION_KEY) === 'true';
}

export function getCurrentUserId() {
    return sessionStorage.getItem(USER_ID_KEY) || '';
}

export function getCurrentUserName() {
    return sessionStorage.getItem(USER_NAME_KEY) || '';
}

export function getRole() {
    return sessionStorage.getItem(ROLE_KEY) || '';
}

export function getRoleLabel() {
    return ROLE_LABELS[getRole()] || '';
}

export function isAdmin() {
    return getRole() === ROLES.ADMIN;
}

// Полные права на управление сотрудниками (добавление, удаление, роли)
export function canManageUsers() {
    return isAdmin();
}

// Редактирование отпусков/имени/цвета: админ — всех, сотрудник — только себя
export function canEditUser(userId) {
    const role = getRole();
    if (role === ROLES.ADMIN) return true;
    if (role === ROLES.USER) return !!userId && getCurrentUserId() === userId;
    return false;
}

export function saveSession({ userId = '', name = '', role = ROLES.USER } = {}) {
    sessionStorage.setItem(SESSION_KEY, 'true');
    sessionStorage.setItem(USER_ID_KEY, userId);
    sessionStorage.setItem(USER_NAME_KEY, name);
    sessionStorage.setItem(ROLE_KEY, role);
}

export function clearSession() {
    [SESSION_KEY, USER_ID_KEY, USER_NAME_KEY, ROLE_KEY].forEach(key => sessionStorage.removeItem(key));
}

// --- пароли ---

const textEncoder = new TextEncoder();
const PBKDF2_ITERATIONS = 100000;

const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (b64) => Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));

async function deriveHash(password, salt) {
    const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    return crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
        key,
        256
    );
}

export async function makePasswordRecord(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await deriveHash(password, salt);
    return { salt: toBase64(salt), hash: toBase64(hash) };
}

export async function verifyPassword(password, record) {
    if (!record || !record.salt || !record.hash) return false;
    const hash = await deriveHash(password, fromBase64(record.salt));
    return toBase64(hash) === record.hash;
}

// SHA-256 в hex — в таком виде хранится уже существующий общий пароль команды
export async function sha256Hex(text) {
    const buffer = await crypto.subtle.digest('SHA-256', textEncoder.encode(text));
    return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// --- Firestore ---

const docRef = (...segments) => window.firestore.doc(window.db, ...segments);

export async function verifyTeamPassword(password) {
    const snap = await window.firestore.getDoc(docRef('auth', 'password'));
    const expected = snap.exists() ? (snap.data().hash || '') : '';
    if (!expected) return false;
    return (await sha256Hex(password)) === expected;
}

export async function hasAdminPassword() {
    const snap = await window.firestore.getDoc(docRef('auth', 'adminPassword'));
    return snap.exists() && !!snap.data().hash;
}

// Пока отдельный админский пароль не задан, как запасной путь работает общий пароль команды,
// чтобы можно было войти и назначить настоящий (меняется на странице админки).
export async function verifyAdminPassword(password) {
    const snap = await window.firestore.getDoc(docRef('auth', 'adminPassword'));
    if (snap.exists() && snap.data().hash) return verifyPassword(password, snap.data());
    return verifyTeamPassword(password);
}

export async function setAdminPassword(password) {
    const record = await makePasswordRecord(password);
    await window.firestore.setDoc(docRef('auth', 'adminPassword'), { ...record, updatedAt: Date.now() }, { merge: true });
}

// Общий пароль команды хранится как SHA-256 (так его проверяет verifyTeamPassword)
export async function setTeamPassword(password) {
    const hash = await sha256Hex(password);
    await window.firestore.setDoc(docRef('auth', 'password'), { hash, updatedAt: Date.now() }, { merge: true });
    return hash;
}

// --- доступы сотрудников ---

export async function getAccessRecord(userId) {
    const snap = await window.firestore.getDoc(docRef(ACCESS_COLLECTION, userId));
    return snap.exists() ? snap.data() : null;
}

// password === null — меняем только имя/роль, пароль не трогаем
export async function saveUserAccess(userId, name, password, role = ROLES.USER) {
    const data = { name, role, updatedAt: Date.now() };

    if (password) {
        const record = await makePasswordRecord(password);
        data.salt = record.salt;
        data.hash = record.hash;
    }

    await window.firestore.setDoc(docRef(ACCESS_COLLECTION, userId), data, { merge: true });
    return data;
}

// Сброс пароля: удаляем запись доступа (роль сохраняем отдельно) —
// сотрудник задаст пароль заново при следующем входе.
export async function resetUserPassword(userId, name, role = ROLES.USER) {
    const ref = docRef(ACCESS_COLLECTION, userId);
    await window.firestore.deleteDoc(ref);
    await window.firestore.setDoc(ref, { name, role, updatedAt: Date.now() });
}

export async function listAccessRecords() {
    const snap = await window.firestore.getDocs(window.firestore.collection(window.db, ACCESS_COLLECTION));
    const records = {};
    snap.forEach(doc => { records[doc.id] = doc.data(); });
    return records;
}

// --- Firebase Auth: вход, регистрация по коду приглашения, сессия ---
//
// Ключ доступа теперь — uid из Firebase Auth, а не id документа сотрудника.
// Документ access/{uid} хранит: role, name, employeeId (кто это в графике),
// email и invite (SHA-256 кода приглашения — его проверяют правила Firestore).

const UID_KEY = 'vacationUserUid';

export function getCurrentUid() {
    return sessionStorage.getItem(UID_KEY) || '';
}

// Сохранение сессии с uid: он нужен, чтобы читать свой документ доступа
export function saveAuthSession({ uid = '', employeeId = '', name = '', role = ROLES.USER } = {}) {
    saveSession({ userId: employeeId, name, role });
    if (uid) sessionStorage.setItem(UID_KEY, uid);
    else sessionStorage.removeItem(UID_KEY);
}

export function clearAuthSession() {
    clearSession();
    sessionStorage.removeItem(UID_KEY);
}

export function hashInviteCode(code) {
    return sha256Hex(code);
}

export async function readAccessByUid(uid) {
    if (!uid) return null;
    const snap = await window.firestore.getDoc(docRef(ACCESS_COLLECTION, uid));
    return snap.exists() ? snap.data() : null;
}

// Вход: почта + пароль (Firebase Auth). Без документа доступа внутрь не пускаем.
export async function signIn(email, password) {
    const { signInWithEmailAndPassword } = window.firebaseAuth;

    let credential;
    try {
        credential = await signInWithEmailAndPassword(window.auth, String(email || '').trim(), password);
    } catch (error) {
        return { ok: false, reason: (error && error.code) || 'auth-error' };
    }

    const uid = credential.user.uid;
    const access = await readAccessByUid(uid);

    if (!access) {
        await signOutNow();
        return { ok: false, reason: 'no-access' };
    }

    saveAuthSession({
        uid,
        employeeId: access.employeeId || '',
        name: access.name || '',
        role: access.role || ROLES.USER
    });

    return { ok: true, uid, access };
}

// Регистрация «меня нет в списке»: создаём аккаунт и документ доступа.
// Код приглашения правила Firestore сверяют с auth/password, поэтому без верного
// кода документ доступа создать нельзя — и данные остаются закрытыми.
export async function registerSelf({ email, password, inviteCode, employeeId = '', name = '' }) {
    const invite = await hashInviteCode(inviteCode);
    const { createUserWithEmailAndPassword, signInWithEmailAndPassword } = window.firebaseAuth;
    const normalizedEmail = String(email || '').trim();

    let credential;
    let createdNow = false;

    try {
        credential = await createUserWithEmailAndPassword(window.auth, normalizedEmail, password);
        createdNow = true;
    } catch (error) {
        const code = (error && error.code) || 'auth-error';
        if (code !== 'auth/email-already-in-use') return { ok: false, reason: code };

        // Почта уже занята. Частая причина — «хвост» прошлой неудачной попытки:
        // аккаунт создался, а доступ не выдан (код приглашения не подошёл).
        // Проверяем тем же паролем: если доступа нет — доводим регистрацию до конца.
        try {
            credential = await signInWithEmailAndPassword(window.auth, normalizedEmail, password);
        } catch (signInError) {
            return { ok: false, reason: 'auth/email-already-in-use' };
        }

        const existing = await readAccessByUid(credential.user.uid);
        if (existing) {
            // Доступ уже есть — форма работает как вход. Но код приглашения всё
            // равно проверяем: иначе кажется, что старый код продолжает работать
            let expected = '';
            try { expected = await getInviteHash(); } catch (error) { /* прочитать не удалось */ }

            if (expected && invite !== expected) {
                await signOutNow();
                return { ok: false, reason: 'access-write-failed' };
            }

            saveAuthSession({
                uid: credential.user.uid,
                employeeId: existing.employeeId || '',
                name: existing.name || name,
                role: existing.role || ROLES.USER
            });
            return { ok: true, uid: credential.user.uid, employeeId: existing.employeeId || '', alreadyRegistered: true };
        }
    }

    const uid = credential.user.uid;
    // id сотрудника в графике: детерминированный, чтобы записать его сразу в доступ
    // (менять документ доступа сам сотрудник потом не может — это право администратора)
    const employeeIdFinal = employeeId || `u_${uid}`;

    try {
        await window.firestore.setDoc(docRef(ACCESS_COLLECTION, uid), {
            role: ROLES.USER,
            name,
            employeeId: employeeIdFinal,
            email: normalizedEmail,
            invite,
            updatedAt: Date.now()
        });
    } catch (error) {
        console.error('[auth] не удалось создать доступ:', error);

        // Аккаунт, созданный «впустую» (код приглашения не подошёл), убираем:
        // иначе почта останется занятой и человек не сможет зарегистрироваться заново
        if (createdNow) await removeFreshAccount();
        else await signOutNow();

        return { ok: false, reason: 'access-write-failed', uid };
    }

    saveAuthSession({ uid, employeeId: employeeIdFinal, name, role: ROLES.USER });
    return { ok: true, uid, employeeId: employeeIdFinal };
}

// Убираем аккаунт, который создали только что: без доступа он бесполезен и
// только мешал бы повторной регистрации с тем же адресом.
async function removeFreshAccount() {
    try {
        const user = window.auth && window.auth.currentUser;
        const { deleteUser } = window.firebaseAuth;

        if (user && typeof deleteUser === 'function') await deleteUser(user);
    } catch (error) {
        console.warn('[auth] не удалось удалить созданный аккаунт:', error);
    }

    clearAuthSession();
}

export async function signOutNow() {
    try {
        await window.firebaseAuth.signOut(window.auth);
    } catch (error) {
        console.warn('[auth] выход из Firebase не удался:', error);
    }
    clearAuthSession();
}

// Проверка сессии при загрузке: пользователь в Firebase есть — подтягиваем роль
// и сотрудника; доступа нет — выходим.
export async function restoreAuthSession() {
    const { onAuthStateChanged } = window.firebaseAuth;

    return new Promise(resolve => {
        const unsubscribe = onAuthStateChanged(window.auth, async user => {
            unsubscribe();

            if (!user) {
                clearAuthSession();
                resolve(null);
                return;
            }

            const access = await readAccessByUid(user.uid);
            if (!access) {
                await signOutNow();
                resolve(null);
                return;
            }

            saveAuthSession({
                uid: user.uid,
                employeeId: access.employeeId || '',
                name: access.name || '',
                role: access.role || ROLES.USER
            });

            resolve({ uid: user.uid, access });
        });
    });
}

// Письмо для сброса пароля — штатная бесплатная функция Firebase
export async function requestPasswordReset(email) {
    await window.firebaseAuth.sendPasswordResetEmail(window.auth, String(email || '').trim());
}

// Прямую смену почты Firebase разрешает только если в проекте выключена защита
// от перебора адресов (Authentication → Settings → «Email enumeration protection»).
// По умолчанию защита включена, и updateEmail отвечает auth/operation-not-allowed —
// тогда меняем почту штатным письмом-подтверждением (verifyBeforeUpdateEmail).
// Блокировку запоминаем (в том числе между загрузками), чтобы не дёргать
// заведомо неуспешный вызов каждый раз.
const DIRECT_EMAIL_BLOCKED_KEY = 'vacationEmailDirectBlocked';

let directEmailChangeBlocked = (() => {
    try { return localStorage.getItem(DIRECT_EMAIL_BLOCKED_KEY) === '1'; } catch (error) { return false; }
})();

function markDirectEmailChangeBlocked() {
    directEmailChangeBlocked = true;
    try { localStorage.setItem(DIRECT_EMAIL_BLOCKED_KEY, '1'); } catch (error) { /* не критично */ }
}

// Держим почту в документе доступа в актуальном виде: оттуда её берут
// «Письмо для пароля» и колонка «Почта» в админке.
export async function syncAccessEmail(uid, email) {
    if (!uid || !email) return;

    try {
        await window.firestore.setDoc(docRef(ACCESS_COLLECTION, uid), { email, updatedAt: Date.now() }, { merge: true });
    } catch (error) {
        console.warn('[auth] не удалось обновить почту в документе доступа:', error);
    }
}

// Смена почты для входа. Firebase требует свежую сессию, поэтому сначала
// подтверждаем текущий пароль (reauthenticate), и только потом меняем адрес.
export async function changeLoginEmail(newEmail, currentPassword) {
    const user = window.auth && window.auth.currentUser;
    if (!user) return { ok: false, reason: 'no-user' };

    const email = String(newEmail || '').trim();
    if (!email) return { ok: false, reason: 'auth/invalid-email' };

    const {
        EmailAuthProvider, reauthenticateWithCredential,
        updateEmail, verifyBeforeUpdateEmail
    } = window.firebaseAuth;

    try {
        const credential = EmailAuthProvider.credential(user.email, currentPassword);
        await reauthenticateWithCredential(user, credential);
    } catch (error) {
        return { ok: false, reason: (error && error.code) || 'auth-error' };
    }

    // 1) Прямая смена: если проект разрешает — почта меняется сразу
    if (!directEmailChangeBlocked) {
        try {
            await updateEmail(user, email);
            await syncAccessEmail(user.uid, email);
            return { ok: true, email };
        } catch (error) {
            const code = (error && error.code) || 'auth-error';
            if (code !== 'auth/operation-not-allowed') return { ok: false, reason: code };
            markDirectEmailChangeBlocked();
        }
    }

    // 2) Иначе — письмо-подтверждение на новый адрес (штатный путь Firebase)
    try {
        await verifyBeforeUpdateEmail(user, email);
    } catch (error) {
        return { ok: false, reason: (error && error.code) || 'auth-error' };
    }

    return { ok: true, pending: true, email };
}

// Следим за своим документом доступа: роль могла измениться, пока приложение
// открыто (например, администратор назначил её заранее, и она применилась).
export function watchOwnAccess(onChange) {
    const uid = getCurrentUid();
    if (!uid) return () => {};

    return window.firestore.onSnapshot(
        window.firestore.doc(window.db, ACCESS_COLLECTION, uid),
        snapshot => { if (snapshot.exists()) onChange(snapshot.data() || {}); },
        error => console.warn('[auth] не удалось следить за своим доступом:', error)
    );
}

// --- код приглашения (общий пароль команды) ---

export async function getInviteHash() {
    const snap = await window.firestore.getDoc(docRef('auth', 'password'));
    return snap.exists() ? (snap.data().hash || '') : '';
}

export async function setInviteCode(code) {
    const hash = await sha256Hex(code);
    await window.firestore.setDoc(docRef('auth', 'password'), { hash, updatedAt: Date.now() }, { merge: true });
    return hash;
}

// Первичный доступ без консоли: у аккаунта ещё нет документа доступа, но есть
// верный код приглашения — создаём документ. Роль «администратор» выдаём только
// если администраторов в системе ещё нет (защита от самоприсвоения роли).
export async function bootstrapAccess(email, password, inviteCode) {
    const { signInWithEmailAndPassword } = window.firebaseAuth;

    let credential;
    try {
        credential = await signInWithEmailAndPassword(window.auth, String(email || '').trim(), password);
    } catch (error) {
        return { ok: false, reason: (error && error.code) || 'auth-error' };
    }

    const uid = credential.user.uid;
    const invite = await hashInviteCode(inviteCode);
    const expected = await getInviteHash();

    if (!expected || invite !== expected) {
        await signOutNow();
        return { ok: false, reason: 'access-write-failed' };
    }

    let role = ROLES.USER;
    try {
        const records = await listAccessRecords();
        const hasAdmin = Object.keys(records).some(id => (records[id] || {}).role === ROLES.ADMIN);
        role = hasAdmin ? ROLES.USER : ROLES.ADMIN;
    } catch (error) {
        console.warn('[auth] не удалось проверить роли, создаём обычный доступ:', error);
    }

    const name = role === ROLES.ADMIN ? 'Администратор' : '';

    try {
        await window.firestore.setDoc(docRef(ACCESS_COLLECTION, uid), {
            role,
            name,
            employeeId: '',
            email: String(email || '').trim(),
            invite,
            updatedAt: Date.now()
        });
    } catch (error) {
        console.error('[auth] не удалось создать доступ:', error);
        return { ok: false, reason: 'access-write-failed', uid };
    }

    saveAuthSession({ uid, employeeId: '', name, role });
    return { ok: true, uid, role };
}

// --- работа с ролями и паролями по сотруднику (для админки) ---
// Роль теперь живёт в access/{uid}, поэтому ищем документ доступа по сотруднику.

export async function findAccessKeyByEmployee(employeeId) {
    if (!employeeId) return '';
    const records = await listAccessRecords();
    return Object.keys(records).find(uid => (records[uid] || {}).employeeId === employeeId) || '';
}

export async function setEmployeeRole(employeeId, role) {
    const uid = await findAccessKeyByEmployee(employeeId);
    if (!uid) return { ok: false, reason: 'no-account' };

    await window.firestore.setDoc(docRef(ACCESS_COLLECTION, uid), { role }, { merge: true });
    return { ok: true, uid };
}

// Пароль меняет сам сотрудник — администратор только отправляет письмо.
// Почту берём из карточки профиля (там её ведёт сам сотрудник), а документ
// доступа — только запасной вариант, если карточки ещё нет.
export async function sendResetForEmployee(employeeId, year) {
    const uid = await findAccessKeyByEmployee(employeeId);
    if (!uid) return { ok: false, reason: 'no-account' };

    let cardEmail = '';
    if (year) {
        try {
            const snap = await window.firestore.getDoc(docRef('vacationData_v2', String(year), 'users', employeeId));
            cardEmail = snap.exists() ? (((snap.data() || {}).profile || {}).email || '') : '';
        } catch (error) {
            console.warn('[auth] не удалось прочитать почту из карточки:', error);
        }
    }

    const record = await readAccessByUid(uid);
    const email = cardEmail || (record && record.email) || '';
    if (!email) return { ok: false, reason: 'no-email' };

    await requestPasswordReset(email);
    return { ok: true, email };
}

export async function deleteAccessByEmployee(employeeId) {
    const uid = await findAccessKeyByEmployee(employeeId);
    if (!uid) return false;
    await window.firestore.deleteDoc(docRef(ACCESS_COLLECTION, uid));
    return true;
}

// Привязка к уже существующей карточке сотрудника (при получении доступа).
// Меняем только поле employeeId в своём документе доступа — это разрешено правилами.
export async function attachEmployeeToSelf(employeeId) {
    const uid = getCurrentUid();
    if (!uid || !employeeId) return { ok: false, reason: 'no-uid' };

    try {
        await window.firestore.setDoc(docRef(ACCESS_COLLECTION, uid), { employeeId }, { merge: true });
    } catch (error) {
        console.error('[auth] не удалось привязать карточку:', error);
        return { ok: false, reason: 'write-failed' };
    }

    sessionStorage.setItem(USER_ID_KEY, employeeId);
    return { ok: true };
}

// Отвязка карточки от аккаунта (администратор): снимаем привязку у ВСЕХ аккаунтов,
// которые на неё ссылаются, и освобождаем саму карточку (метка claimedBy)
export async function detachEmployeeFromAccount(employeeId, year) {
    if (!employeeId) return { ok: false, reason: 'no-account' };

    const records = await listAccessRecords();
    const uids = Object.keys(records).filter(uid => (records[uid] || {}).employeeId === employeeId);

    for (const uid of uids) {
        await window.firestore.setDoc(docRef(ACCESS_COLLECTION, uid), { employeeId: '' }, { merge: true });
    }

    // Метку владельца снимаем всегда — даже если связанного аккаунта уже нет
    if (year) {
        try {
            await window.firestore.setDoc(
                docRef('vacationData_v2', String(year), 'users', employeeId),
                { claimedBy: null },
                { merge: true }
            );
        } catch (error) {
            console.warn('[auth] не удалось снять метку карточки:', error);
            return { ok: false, reason: 'claim-failed' };
        }
    }

    return { ok: true, count: uids.length };
}

// --- кто из сотрудников администратор (для значков в интерфейсе) ---

let adminIds = null;
let adminIdsPromise = null;

// Один запрос на всю страницу; повторные вызовы используют результат
export function loadAdminIds() {
    if (adminIdsPromise) return adminIdsPromise;

    adminIdsPromise = window.firestore.getDocs(window.firestore.collection(window.db, ACCESS_COLLECTION))
        .then(snapshot => {
            adminIds = new Set();
            snapshot.forEach(doc => {
                const data = doc.data() || {};
                // Ключ документа — uid, а в интерфейсе нужен id сотрудника
                const employeeId = data.employeeId || doc.id;
                if (data.role === ROLES.ADMIN) adminIds.add(employeeId);
            });
            return adminIds;
        })
        .catch(error => {
            console.warn('[auth] не удалось прочитать роли сотрудников:', error);
            adminIds = new Set();
            return adminIds;
        });

    return adminIdsPromise;
}

// Значки показываем только если роли уже загрузились
export function isKnownAdmin(userId) {
    if (!adminIds || !userId) return false;
    return adminIds.has(userId);
}

// Значок администратора в списке нужен всем, но список доступов читают только
// администраторы. Поэтому роль дублируется на саму карточку (поле isAdmin).
export function isAdminCard(user) {
    if (!user) return false;
    return user.isAdmin === true || isKnownAdmin(user.id);
}

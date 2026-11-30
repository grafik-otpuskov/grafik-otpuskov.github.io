// firebase-config.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";
import {
    initializeFirestore, // <--- Используем новый метод
    collection,
    doc,
    setDoc,
    getDoc,
    getDocs,
    deleteDoc,
    onSnapshot,
    query,
    orderBy,          // __ для журнала: сортировка
    limit,            // __ для журнала: страницы и чистка
    startAfter,       // __ для журнала: постраничная загрузка
    where,            // __ для журнала: фильтры
    getCountFromServer, // __ для журнала: контроль объёма
    persistentLocalCache // <--- НОВЫЙ КЭШ
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-firestore.js";
import {
    getAuth,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut as firebaseSignOut,
    onAuthStateChanged,
    sendPasswordResetEmail,
    updatePassword,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updateEmail,
    verifyBeforeUpdateEmail,
    deleteUser
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyAZTTvp4KIf_j5Dop59SIW6n8X2GBZvZE0",
    authDomain: "vacation-calendar-2026.firebaseapp.com",
    projectId: "vacation-calendar-2026",
    storageBucket: "vacation-calendar-2026.firebasestorage.app",
    messagingSenderId: "619665470112",
    appId: "1:619665470112:web:d4679b0d4d1694c38c8fc5",
};

const app = initializeApp(firebaseConfig);

// Активируем локальный кэш Firestore
const db = initializeFirestore(app, {
    localCache: persistentLocalCache()
});

// --- Firebase Auth: по-настоящему защищённый вход (этап B) ---
const auth = getAuth(app);

window.db = db;
window.auth = auth;
window.firebaseAuth = {
    getAuth,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut: firebaseSignOut,
    onAuthStateChanged,
    sendPasswordResetEmail,
    updatePassword,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updateEmail,
    verifyBeforeUpdateEmail,
    deleteUser
};
window.firestore = {
    collection,
    doc,
    setDoc,
    getDoc,
    getDocs,
    deleteDoc,
    onSnapshot,
    query,
    orderBy,
    limit,
    startAfter,
    where,
    getCountFromServer,
};

window.firebaseReady = Promise.resolve(db);

// --- App Check (необязательно, включается вписыванием ключа) -----------------
// Ключ берётся в Firebase Console → App Check → приложения → веб-приложение →
// регистрация с reCAPTCHA v3. Пока строка пустая, этот блок ничего не делает,
// поэтому приложение работает как раньше; после вписывания ключа в консоли
// включается «Enforce» для Firestore — и сторонние скрипты/боты с нашим apiKey
// перестают читать и писать данные.
const APP_CHECK_SITE_KEY = '';

if (APP_CHECK_SITE_KEY) {
    // Динамический импорт: если модуль не загрузится, приложение продолжит работать
    import('https://www.gstatic.com/firebasejs/12.7.0/firebase-app-check.js')
        .then(module => {
            const Provider = module.ReCaptchaEnterpriseProvider || module.ReCaptchaV3Provider;
            module.initializeAppCheck(app, {
                provider: new Provider(APP_CHECK_SITE_KEY),
                isTokenAutoRefreshEnabled: true
            });
            console.info('[app] App Check подключён');
        })
        .catch(error => console.warn('[app] App Check не подключился:', error));
}

export {
    db, collection, doc, setDoc, getDoc, getDocs, deleteDoc, onSnapshot,
    query, orderBy, limit, startAfter, where, getCountFromServer,
    auth, getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword,
    firebaseSignOut, onAuthStateChanged, sendPasswordResetEmail, updatePassword,
    EmailAuthProvider, reauthenticateWithCredential, updateEmail, verifyBeforeUpdateEmail, deleteUser
};
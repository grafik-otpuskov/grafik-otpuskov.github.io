// scripts/reset-dialog.js — «Сбросить всё»: только админ, с резервной копией.
// Сначала сохраняем копию (в базу и/или файлом), затем удаляем данные года.

import { state, stateEvents, getAvailableYears, readUsersOfYear, readGroupsOfYear } from './state.js';
import { logEvent } from './log.js';
import { buildSnapshot, downloadSnapshot, saveSnapshotToDb } from './backup.js';
import { listAccessRecords } from './auth.js';
import { showNoticeLong } from './notice.js';

const el = (id) => document.getElementById(id);

// Год берём из селекта в окне, а не из шапки: сбросить можно любой год
const selectedYear = () => Number(el('reset-year').value) || state.year;

const countVacations = (users) => (users || []).reduce((sum, user) => sum + (user.vacations || []).length, 0);

// Данные выбранного года: открытый уже загружен, остальные читаем
async function loadYearData(year) {
    if (year === state.year) {
        return { users: state.users || [], groups: state.groups || [] };
    }

    const [users, groups] = await Promise.all([
        readUsersOfYear(year),
        readGroupsOfYear(year)
    ]);

    return { users, groups };
}

let summaryRequest = 0;

function renderSummary(year, users, otherYear) {
    el('reset-summary').innerHTML = `Год: <b>${year}</b>${otherYear ? ' (не открыт в шапке)' : ''}<br>`
        + `Удалим сотрудников: <b>${(users || []).length}</b><br>`
        + `Вместе с ними удалятся отпуска: <b>${countVacations(users)}</b><br>`
        + 'Группы и справочники останутся — это структура, а не данные.';
}

async function refreshSummary() {
    const year = selectedYear();
    const summaryNode = el('reset-summary');
    const request = ++summaryRequest;

    el('reset-run').textContent = `Сбросить ${year}`;

    if (year === state.year) {
        renderSummary(year, state.users || [], false);
        return;
    }

    summaryNode.textContent = `Читаем ${year} год…`;

    try {
        const { users } = await loadYearData(year);
        if (request !== summaryRequest) return;
        renderSummary(year, users, true);
    } catch (error) {
        console.error('[reset] не удалось прочитать год:', error);
        if (request === summaryRequest) summaryNode.textContent = `Не удалось прочитать ${year} год`;
    }
}

function syncRunButton() {
    el('reset-run').disabled = !el('reset-confirm').checked;
}

function fillYears() {
    const select = el('reset-year');

    select.innerHTML = getAvailableYears().map(year => `<option value="${year}">${year}</option>`).join('');
    select.value = String(state.year);
}

export function openResetDialog() {
    fillYears();
    el('reset-confirm').checked = false;
    el('reset-run').disabled = true;
    el('reset-popup').classList.add('popup_opened');
    refreshSummary();
}

export function closeResetDialog() {
    el('reset-popup').classList.remove('popup_opened');
}

async function runReset() {
    const button = el('reset-run');
    const year = selectedYear();
    const withSnapshot = el('reset-snapshot').checked;
    const withDownload = el('reset-download').checked;
    const withAccess = el('reset-access').checked;

    button.disabled = true;
    button.textContent = 'Сбрасываем…';

    let snapshotId = '';
    let users = [];
    let vacationsCount = 0;

    try {
        const data = await loadYearData(year);
        users = data.users;
        vacationsCount = countVacations(users);

        // 1. Резервная копия — до любых удалений
        if (withSnapshot || withDownload) {
            const snapshot = buildSnapshot(year, users, data.groups);

            if (withDownload) downloadSnapshot(snapshot, 'перед сбросом');
            if (withSnapshot) snapshotId = await saveSnapshotToDb(snapshot, 'Перед сбросом данных');
        }

        // 2. Удаляем сотрудников года вместе с отпусками
        await Promise.all(users.map(user => window.firestore.deleteDoc(
            window.firestore.doc(window.db, 'vacationData_v2', String(year), 'users', user.id)
        )));

        // 3. Доступы людей из этого года. Документы доступов лежат под uid аккаунта,
        // поэтому ищем их по employeeId, а не по id карточки
        let accessRemoved = 0;

        if (withAccess && users.length > 0) {
            try {
                const cardIds = new Set(users.map(user => user.id));
                const records = await listAccessRecords();
                const uids = Object.keys(records).filter(uid => cardIds.has((records[uid] || {}).employeeId));

                await Promise.all(uids.map(uid => window.firestore.deleteDoc(
                    window.firestore.doc(window.db, 'access', uid)
                )));

                accessRemoved = uids.length;
            } catch (error) {
                console.warn('[reset] не удалось удалить доступы:', error);
            }
        }

        // 4. Если сбрасывали открытый год, чистим и на экране
        if (year === state.year) state.users = [];

        // 5. Записываем в журнал: операция опасная, уровень «важно»
        logEvent({
            action: 'data.reset',
            level: 'warn',
            message: `Сбросил данные за ${year}: удалено сотрудников ${users.length}, отпусков ${vacationsCount}`,
            details: {
                year,
                users: users.length,
                vacations: vacationsCount,
                snapshot: snapshotId || 'нет',
                access: withAccess ? `удалено ${accessRemoved}` : 'сохранены'
            }
        });

        showNoticeLong(`Данные за ${year} сброшены. Удалено сотрудников: ${users.length}`
            + (snapshotId ? '. Резервная копия сохранена в базе' : ''));

        closeResetDialog();
        stateEvents.dispatchEvent(new Event('statechange'));
    } catch (error) {
        console.error('[reset] не удалось сбросить данные:', error);
        showNoticeLong(`Не удалось сбросить: ${error.message}`);
    } finally {
        button.textContent = `Сбросить ${year}`;
        syncRunButton();
    }
}

export function initResetDialog() {
    const popup = el('reset-popup');
    const openButton = el('btn-reset');
    if (!popup || !openButton) return;

    openButton.addEventListener('click', openResetDialog);
    el('reset-cancel').addEventListener('click', closeResetDialog);
    el('reset-close-x').addEventListener('click', closeResetDialog);
    popup.addEventListener('mousedown', (event) => {
        if (event.target === popup) closeResetDialog();
    });

    // Смена года: пересчитываем сводку и снимаем подтверждение
    el('reset-year').addEventListener('change', () => {
        el('reset-confirm').checked = false;
        syncRunButton();
        refreshSummary();
    });

    el('reset-confirm').addEventListener('change', syncRunButton);
    el('reset-run').addEventListener('click', runReset);
}

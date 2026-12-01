// scripts/groups.js — настройки групп: личные переключатели всем, управление — админам
import { state, stateEvents, addGroup, updateGroup, deleteGroup, getAvailableYears, readGroupsOfYear, createGroupIn, readUsersOfYear } from './state.js';
import { getIconEdit, getIconTrash } from './utils.js';
import { isAdmin } from './auth.js';
import { logEvent } from './log.js';
import { updateCalendarVacations } from './calendar-grid.js';
import { isGroupHidden, setGroupHidden, isGroupCollapsed, setGroupCollapsed, getOverlapScope, setOverlapScope, isUserHidden, setUserHidden } from './view-prefs.js';

// 1 группа / 2 группы / 5 групп — для понятных подписей
function plural(count, one, few, many) {
    const n = Math.abs(count) % 100;
    const n1 = n % 10;
    if (n > 10 && n < 20) return many;
    if (n1 > 1 && n1 < 5) return few;
    if (n1 === 1) return one;
    return many;
}

export function initGroupsUI() {
    const popup = document.getElementById('groups-popup');
    const openBtn = document.getElementById('btn-manage-groups');
    const closeBtn = document.getElementById('groups-popup-close');
    const createBtn = document.getElementById('btn-create-group');
    const content = document.getElementById('groups-popup-content');

    let editingGroupId = null;

    const iconEdit = getIconEdit();
    const iconDelete = getIconTrash();

    openBtn.addEventListener('click', () => {
        editingGroupId = null;
        popup.classList.add('popup_opened');
        renderGroupsList();
    });

    closeBtn.addEventListener('click', () => popup.classList.remove('popup_opened'));
    popup.addEventListener('mousedown', (e) => { if (e.target === popup) popup.classList.remove('popup_opened'); });

    createBtn.addEventListener('click', () => { editingGroupId = null; renderForm(); });

    function renderForm() {
        content.innerHTML = '';
        createBtn.style.display = 'none';

        const isEditing = !!editingGroupId;
        const groupToEdit = isEditing ? state.groups.find(g => g.id === editingGroupId) : null;
        const currentColor = isEditing ? groupToEdit.color : '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0');
        const currentShowIfEmpty = isEditing ? (groupToEdit.showIfEmpty || false) : false;

        const form = document.createElement('div');
        form.style.cssText = 'display: flex; flex-direction: column; gap: 12px; margin-bottom: 16px; background: var(--bg-main); padding: 12px; border-radius: 8px; border: 1px solid var(--border-color);';
        form.innerHTML = `
            <div style="display: flex; gap: 12px; align-items: center;">
                <input type="color" id="group-color-input" value="${currentColor}" class="group-color-picker" style="margin-right: 4px;">
                <input type="text" id="group-name-input" class="form__date" placeholder="Название группы" value="${isEditing ? groupToEdit.name : ''}" style="font-size: 14px; padding: 10px; flex: 1; border-color: var(--border-color);">
            </div>
            <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-secondary); cursor: pointer;">
                <input type="checkbox" id="group-show-empty-input" ${currentShowIfEmpty ? 'checked' : ''}>
                Показывать в панели, если пустая
            </label>
            <div style="display: flex; gap: 8px;">
                <button type="button" id="btn-save-group" class="btn btn_add" style="flex: 1;">Сохранить</button>
                <button type="button" id="btn-cancel-group" class="btn btn_small" style="flex: 1; margin-top: 0;">Отмена</button>
            </div>
        `;
        content.appendChild(form);

        const nameInput = form.querySelector('#group-name-input');
        const colorInput = form.querySelector('#group-color-input');
        const showEmptyInput = form.querySelector('#group-show-empty-input');
        nameInput.focus();

        nameInput.addEventListener('input', () => nameInput.style.borderColor = 'var(--border-color)');

        form.querySelector('#btn-save-group').addEventListener('click', async (e) => {
            const btn = e.target;
            const name = nameInput.value.trim();
            const color = colorInput.value;
            const showIfEmpty = showEmptyInput.checked;

            if (!name) {
                nameInput.style.borderColor = 'var(--accent-red)';
                nameInput.focus();
                return;
            }

            btn.textContent = 'Сохранение...';
            btn.disabled = true;

            try {
                if (isEditing) {
                    await updateGroup(editingGroupId, { name, color, showIfEmpty });
                    logEvent({
                        action: 'group.update',
                        message: `Изменил группу «${name}»`,
                        targetId: editingGroupId,
                        targetName: name,
                        details: { color, showIfEmpty: showIfEmpty ? 'да' : 'нет' }
                    });
                } else {
                    await addGroup(name, color, showIfEmpty);
                    logEvent({
                        action: 'group.add',
                        message: `Создал группу «${name}»`,
                        targetName: name,
                        details: { color }
                    });
                }
                editingGroupId = null;
                renderGroupsList();
            } catch (err) {
                console.error(err);
                btn.textContent = 'Ошибка!';
                btn.disabled = false;
            }
        });

        form.querySelector('#btn-cancel-group').addEventListener('click', () => {
            editingGroupId = null;
            renderGroupsList();
        });
    }

    function renderGroupsList() {
        content.innerHTML = '';

        const admin = isAdmin();
        createBtn.style.display = admin ? 'block' : 'none';

        const hint = document.createElement('div');
        hint.className = 'groups-hint';
        hint.textContent = 'Глаз в шапке группы скрывает или показывает сразу всех её сотрудников. '
            + 'Нужен один — нажмите этот глаз, а потом включите нужного в списке.';
        content.appendChild(hint);

        // Личная настройка: какие пересечения показывать
        const scopeRow = document.createElement('label');
        scopeRow.className = 'groups-setting';
        scopeRow.innerHTML = '<span>Пересечения отпусков показывать</span>'
            + '<select class="year-select" id="overlap-scope">'
            + '<option value="group">только внутри группы</option>'
            + '<option value="all">со всеми сотрудниками</option>'
            + '</select>';
        content.appendChild(scopeRow);

        const scopeSelect = scopeRow.querySelector('#overlap-scope');
        scopeSelect.value = getOverlapScope();
        scopeSelect.addEventListener('change', (event) => {
            setOverlapScope(event.target.value);
            stateEvents.dispatchEvent(new Event('statechange'));
        });

        // «Без группы» не показываем — ей нельзя управлять
        const visibleGroups = state.groups.filter(g => g.id !== 'ungrouped');

        // Управление для админов. Кнопки показываем и в пустом году:
        // «Скопировать группы из другого года» нужна именно там.
        if (admin) {
            const toolbar = document.createElement('div');
            toolbar.className = 'groups-toolbar';

            const massAssignBtn = document.createElement('button');
            massAssignBtn.className = 'btn btn_small';
            massAssignBtn.textContent = 'Массовое назначение сотрудников';
            massAssignBtn.style.background = 'var(--accent-blue)';
            massAssignBtn.style.color = '#fff';
            massAssignBtn.style.border = 'none';
            massAssignBtn.addEventListener('click', renderMassAssignForm);

            const copyGroupsBtn = document.createElement('button');
            copyGroupsBtn.className = 'btn btn_small';
            copyGroupsBtn.textContent = `Скопировать группы из другого года`;
            copyGroupsBtn.addEventListener('click', renderCopyGroupsForm);

            const moveUsersBtn = document.createElement('button');
            moveUsersBtn.className = 'btn btn_small';
            moveUsersBtn.textContent = 'Перенести сотрудников из другого года';
            moveUsersBtn.addEventListener('click', renderTransferUsersForm);

            toolbar.append(massAssignBtn, copyGroupsBtn, moveUsersBtn);
            content.appendChild(toolbar);
        }

        if (visibleGroups.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'groups-empty';
            empty.textContent = 'Групп пока нет';
            content.appendChild(empty);
            return;
        }

        visibleGroups.forEach(group => {
            const item = document.createElement('div');
            item.className = 'groups-item';

            const groupHidden = isGroupHidden(group.id);
            const collapsed = isGroupCollapsed(group.id);

            item.innerHTML = `
                <div class="groups-item__head">
                    <div class="groups-item__dot" style="background: ${group.color};"></div>
                    <div class="groups-item__name">${group.name}</div>
                    ${admin ? `<button class="btn_icon btn-edit-group" title="Редактировать">${iconEdit}</button>` : ''}
                    ${admin ? `<button class="btn_icon btn-delete-group" title="Удалить" style="color: var(--accent-red);">${iconDelete}</button>` : ''}
                </div>
                <label class="groups-item__toggle">
                    <input type="checkbox" class="toggle-group-visible" ${groupHidden ? '' : 'checked'}>
                    <span>Показывать на календаре</span>
                </label>
                <label class="groups-item__toggle">
                    <input type="checkbox" class="toggle-group-collapsed" ${collapsed ? 'checked' : ''}>
                    <span>Сворачивать сотрудников по умолчанию</span>
                </label>
            `;

            item.querySelector('.toggle-group-visible').addEventListener('change', (e) => {
                setGroupHidden(group.id, !e.target.checked);
                // Скрытие/показ группы должно сразу отражаться на календаре:
                // statechange перерисовывает только панель слева, а точки отпусков
                // на календаре обновляются отдельно.
                updateCalendarVacations();
                stateEvents.dispatchEvent(new Event('statechange'));
            });

            item.querySelector('.toggle-group-collapsed').addEventListener('change', (e) => {
                setGroupCollapsed(group.id, e.target.checked);
                stateEvents.dispatchEvent(new Event('statechange'));
            });

            if (admin) {
                item.querySelector('.btn-edit-group').addEventListener('click', () => { editingGroupId = group.id; renderForm(); });
                item.querySelector('.btn-delete-group').addEventListener('click', async () => {
                    if (!confirm(`Удалить группу "${group.name}"?`)) return;

                    await deleteGroup(group.id);
                    logEvent({
                        action: 'group.delete',
                        level: 'warn',
                        message: `Удалил группу «${group.name}»`,
                        targetId: group.id,
                        targetName: group.name
                    });
                });
            }

            content.appendChild(item);
        });
    }

    // Перенос групп из другого года: только добавление недостающих,
    // существующие группы и сотрудники не затрагиваются.
    function renderCopyGroupsForm() {
        content.innerHTML = '';
        createBtn.style.display = 'none';

        const allYears = getAvailableYears();
        // «Откуда» по умолчанию — ближайший другой год: обычно группы нужны оттуда
        const sourceDefault = allYears.find(y => y !== state.year) || state.year;

        const form = document.createElement('div');
        form.style.cssText = 'display: flex; flex-direction: column; gap: 12px; background: var(--bg-main); padding: 12px; border-radius: 8px; border: 1px solid var(--border-color);';
        form.innerHTML = `
            <div style="font-size: 14px; font-weight: 600;">Скопировать группы из другого года</div>
            <div style="font-size: 12px; color: var(--text-muted); line-height: 1.45;">
                Переносятся только группы (название и цвет). Существующие в ${state.year} группы не меняются,
                сотрудники и отпуска не затрагиваются.
            </div>
            <div style="display: flex; gap: 8px;">
                <label style="flex: 1; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-muted);">
                    Откуда
                    <select id="copy-source-select" class="year-select" style="width: 100%;">
                        ${allYears.map(y => `<option value="${y}"${y === sourceDefault ? ' selected' : ''}>${y}</option>`).join('')}
                    </select>
                </label>
                <label style="flex: 1; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-muted);">
                    Куда
                    <select id="copy-target-select" class="year-select" style="width: 100%;">
                        ${allYears.map(y => `<option value="${y}"${y === state.year ? ' selected' : ''}>${y}</option>`).join('')}
                    </select>
                </label>
            </div>
            <div id="copy-note" class="groups-mass-note">Выберите годы и нажмите «Проверить»</div>
            <div style="display: flex; gap: 8px;">
                <button type="button" id="btn-copy-check" class="btn btn_small" style="flex: 1; margin-top: 0;">Проверить</button>
                <button type="button" id="btn-copy-run" class="btn btn_add" style="flex: 1;" disabled>Скопировать</button>
            </div>
            <button type="button" id="btn-copy-cancel" class="btn btn_small" style="margin-top: 0;">Отмена</button>
        `;
        content.appendChild(form);

        const sourceSelect = form.querySelector('#copy-source-select');
        const targetSelect = form.querySelector('#copy-target-select');
        const noteEl = form.querySelector('#copy-note');
        const runBtn = form.querySelector('#btn-copy-run');

        // Что добавится, если нажать «Скопировать»
        let pending = [];
        // Максимальный порядок в целевом году (чтобы новые группы встали в конец)
        let targetMaxOrder = 0;

        const resetNote = (text) => {
            noteEl.className = 'groups-mass-note';
            noteEl.textContent = text;
            runBtn.disabled = true;
            pending = [];
        };

        const describe = async () => {
            const sourceYear = Number(sourceSelect.value);
            const targetYear = Number(targetSelect.value);

            noteEl.className = 'groups-mass-note';
            runBtn.disabled = true;
            pending = [];

            if (sourceYear === targetYear) {
                noteEl.className = 'groups-mass-note groups-mass-note_error';
                noteEl.textContent = 'Выберите разные годы — «откуда» и «куда»';
                return;
            }

            noteEl.textContent = 'Читаем группы…';

            let found = [];
            let targetGroups = [];
            try {
                found = await readGroupsOfYear(sourceYear);
                targetGroups = await readGroupsOfYear(targetYear);
            } catch (err) {
                console.error('[groups] не удалось прочитать группы года:', err);
                noteEl.className = 'groups-mass-note groups-mass-note_error';
                noteEl.textContent = 'Не удалось прочитать группы этого года';
                return;
            }

            if (found.length === 0) {
                noteEl.className = 'groups-mass-note groups-mass-note_error';
                noteEl.textContent = `В ${sourceYear} году групп нет`;
                return;
            }

            // Совпадение определяем по названию: цвета у одноимённых групп могут отличаться
            const existing = new Set(targetGroups.map(g => g.name.trim().toLowerCase()));
            targetMaxOrder = targetGroups.reduce((max, g) => Math.max(max, g.order || 0), 0);

            pending = found.filter(g => !existing.has(g.name.trim().toLowerCase()));
            const skipped = found.length - pending.length;

            if (pending.length === 0) {
                noteEl.className = 'groups-mass-note groups-mass-note_error';
                noteEl.textContent = `Все группы из ${sourceYear} (${found.length}) уже есть в ${targetYear} — добавлять нечего`;
                return;
            }

            const names = pending.map(g => `«${g.name}»`).join(', ');
            noteEl.textContent = `В ${sourceYear}: ${found.length} ${plural(found.length, 'группа', 'группы', 'групп')}. `
                + `Добавим в ${targetYear} — ${pending.length}: ${names}`
                + (skipped > 0 ? `. Пропустим ${skipped} — такие уже есть` : '');
            runBtn.disabled = false;
        };

        form.querySelector('#btn-copy-check').addEventListener('click', describe);
        sourceSelect.addEventListener('change', () => resetNote('Нажмите «Проверить»'));
        targetSelect.addEventListener('change', () => resetNote('Нажмите «Проверить»'));
        form.querySelector('#btn-copy-cancel').addEventListener('click', renderGroupsList);

        runBtn.addEventListener('click', async () => {
            if (pending.length === 0) return;

            const sourceYear = Number(sourceSelect.value);
            const targetYear = Number(targetSelect.value);
            const names = pending.map(g => `«${g.name}»`).join(', ');
            if (!confirm(`Добавить в ${targetYear} год группы из ${sourceYear}: ${names}?`)) return;

            runBtn.disabled = true;
            runBtn.textContent = 'Копируем…';

            // Новые группы ставим после существующих, порядок внутри переноса сохраняем
            const baseOrder = targetMaxOrder;
            const added = [];
            const failed = [];

            try {
                for (const [index, group] of pending.entries()) {
                    const newId = await createGroupIn(targetYear, {
                        name: group.name,
                        color: group.color,
                        showIfEmpty: group.showIfEmpty,
                        order: baseOrder + index + 1
                    });
                    if (newId) added.push(group.name);
                    else failed.push(group.name);
                }

                logEvent({
                    action: 'group.copy',
                    level: 'warn',
                    message: `Скопировал группы из ${sourceYear} в ${targetYear}: добавлено ${added.length}`,
                    details: {
                        fromYear: sourceYear,
                        toYear: targetYear,
                        added: added.length,
                        skipped: pending.length - added.length,
                        names: added.join(', ')
                    }
                });

                if (added.length > 0) {
                    const hint = targetYear === state.year
                        ? ''
                        : ` Они появятся, когда переключитесь на ${targetYear} год.`;
                    alert(`Добавлено групп: ${added.length}`
                        + (failed.length > 0 ? `. Не удалось: ${failed.length}` : '')
                        + hint);
                }

                renderGroupsList();
            } catch (err) {
                console.error('[groups] не удалось скопировать группы:', err);
                noteEl.className = 'groups-mass-note groups-mass-note_error';
                noteEl.textContent = 'Не удалось скопировать группы';
                runBtn.textContent = 'Скопировать';
                runBtn.disabled = false;
            }
        });

        resetNote('Нажмите «Проверить», чтобы увидеть, что добавится');
    }

    // Перенос сотрудников из другого года: карточки копируются с теми же ID,
    // поэтому привязки аккаунтов начинают работать и в целевом году.
    // Отпуска не переносим: они относятся к конкретному году.
    function renderTransferUsersForm() {
        content.innerHTML = '';
        createBtn.style.display = 'none';

        const allYears = getAvailableYears();
        const sourceDefault = allYears.find(y => y !== state.year) || state.year;

        const form = document.createElement('div');
        form.style.cssText = 'display: flex; flex-direction: column; gap: 12px; background: var(--bg-main); padding: 12px; border-radius: 8px; border: 1px solid var(--border-color);';
        form.innerHTML = `
            <div style="font-size: 14px; font-weight: 600;">Перенести сотрудников из другого года</div>
            <div style="font-size: 12px; color: var(--text-muted); line-height: 1.45;">
                Копируются ФИО, данные профиля, цвет и привязка к аккаунту; группа подставляется,
                если такая нашлась в целевом году. Отпуска не переносятся: они относятся к конкретному
                году. Кто уже есть в целевом году, пропускается.
            </div>
            <div style="display: flex; gap: 8px;">
                <label style="flex: 1; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-muted);">
                    Откуда
                    <select id="move-source-select" class="year-select" style="width: 100%;">
                        ${allYears.map(y => `<option value="${y}"${y === sourceDefault ? ' selected' : ''}>${y}</option>`).join('')}
                    </select>
                </label>
                <label style="flex: 1; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-muted);">
                    Куда
                    <select id="move-target-select" class="year-select" style="width: 100%;">
                        ${allYears.map(y => `<option value="${y}"${y === state.year ? ' selected' : ''}>${y}</option>`).join('')}
                    </select>
                </label>
            </div>
            <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-primary); cursor: pointer;">
                <input type="checkbox" id="move-with-groups" checked> Добавить их группы, если таких нет в целевом году
            </label>
            <div id="move-users" style="max-height: 200px; overflow: auto; border: 1px solid var(--border-color); border-radius: 8px; padding: 8px; background: var(--bg-card); font-size: 13px; color: var(--text-muted);">Загрузка списка…</div>
            <div id="move-note" class="groups-mass-note">Отметьте сотрудников и нажмите «Проверить»</div>
            <div style="display: flex; gap: 8px;">
                <button type="button" id="btn-move-check" class="btn btn_small" style="flex: 1; margin-top: 0;">Проверить</button>
                <button type="button" id="btn-move-run" class="btn btn_add" style="flex: 1;" disabled>Перенести</button>
            </div>
            <button type="button" id="btn-move-cancel" class="btn btn_small" style="margin-top: 0;">Отмена</button>
        `;
        content.appendChild(form);

        const sourceSelect = form.querySelector('#move-source-select');
        const targetSelect = form.querySelector('#move-target-select');
        const withGroupsBox = form.querySelector('#move-with-groups');
        const listEl = form.querySelector('#move-users');
        const noteEl = form.querySelector('#move-note');
        const runBtn = form.querySelector('#btn-move-run');

        let sourceUsers = [];
        let targetUsers = [];

        const nameKey = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

        const noteError = (text) => {
            noteEl.className = 'groups-mass-note groups-mass-note_error';
            noteEl.textContent = text;
            runBtn.disabled = true;
        };

        const readYears = async () => {
            const sourceYear = Number(sourceSelect.value);
            const targetYear = Number(targetSelect.value);

            if (sourceYear === targetYear) {
                noteError('Выберите разные годы: «откуда» и «куда»');
                return false;
            }

            try {
                sourceUsers = await readUsersOfYear(sourceYear);
                targetUsers = await readUsersOfYear(targetYear);
            } catch (err) {
                console.error('[groups] не удалось прочитать сотрудников года:', err);
                noteError('Не удалось прочитать сотрудников этого года');
                return false;
            }

            return true;
        };

        // Список сотрудников источника: тех, кто уже есть в целевом году, только помечаем
        const buildRows = () => {
            const takenIds = new Set(targetUsers.map(user => user.id));
            const takenNames = new Set(targetUsers.map(user => nameKey(user.name)).filter(Boolean));

            listEl.replaceChildren();
            let available = 0;

            sourceUsers.filter(user => String(user.name || '').trim()).forEach(user => {
                const exists = takenIds.has(user.id) || takenNames.has(nameKey(user.name));
                if (!exists) available += 1;

                const row = document.createElement('label');
                row.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 4px 0;'
                    + (exists ? ' color: var(--text-muted);' : ' color: var(--text-primary); cursor: pointer;');

                const box = document.createElement('input');
                box.type = 'checkbox';
                box.className = 'move-user-checkbox';
                box.value = user.id;
                box.disabled = exists;

                const text = document.createElement('span');
                text.textContent = (user.name || '') + (exists ? ' (уже есть)' : '');

                row.append(box, text);
                listEl.appendChild(row);
            });

            if (listEl.childElementCount === 0) {
                const empty = document.createElement('div');
                empty.textContent = 'В этом году сотрудников нет';
                listEl.appendChild(empty);
                return 0;
            }

            const allRow = document.createElement('label');
            allRow.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 6px 0 0; margin-top: 6px; border-top: 1px solid var(--border-color); color: var(--text-secondary); cursor: pointer;';

            const allBox = document.createElement('input');
            allBox.type = 'checkbox';

            const allText = document.createElement('span');
            allText.textContent = 'Отметить всех';

            allBox.addEventListener('change', () => {
                listEl.querySelectorAll('.move-user-checkbox').forEach(box => {
                    if (!box.disabled) box.checked = allBox.checked;
                });
            });

            allRow.append(allBox, allText);
            listEl.appendChild(allRow);

            return available;
        };

        const selectedUsers = () => {
            const ids = new Set([...listEl.querySelectorAll('.move-user-checkbox')]
                .filter(box => box.checked && !box.disabled)
                .map(box => box.value));

            return sourceUsers.filter(user => ids.has(user.id));
        };

        // Какие группы нужны при переносе и каких нет в целевом году
        const prepareGroups = async (sourceYear, targetYear, cards) => {
            const sourceGroups = await readGroupsOfYear(sourceYear);
            const targetGroups = await readGroupsOfYear(targetYear);

            const sourceById = new Map(sourceGroups.map(group => [group.id, group]));
            const targetByName = new Map(targetGroups.map(group => [group.name.trim().toLowerCase(), group]));

            const needed = new Map();
            cards.forEach(card => {
                const group = card.groupId ? sourceById.get(card.groupId) : null;
                if (group) needed.set(group.name.trim().toLowerCase(), group);
            });

            return {
                sourceById,
                targetByName,
                toCreate: [...needed.values()].filter(group => !targetByName.has(group.name.trim().toLowerCase())),
                targetMaxOrder: targetGroups.reduce((max, group) => Math.max(max, group.order || 0), 0)
            };
        };

        // Список обновляем при смене годов и при открытии формы
        const reload = async () => {
            noteEl.className = 'groups-mass-note';
            noteEl.textContent = 'Отметьте сотрудников и нажмите «Проверить»';
            runBtn.disabled = true;

            if (!await readYears()) {
                listEl.textContent = 'Выберите разные годы';
                return;
            }

            if (buildRows() === 0) {
                noteError('Переносить нечего: в целевом году уже есть все сотрудники этого года');
            }
        };

        // «Проверить»: показываем, что именно добавится
        const describe = async () => {
            runBtn.disabled = true;
            if (!await readYears()) return;

            const cards = selectedUsers();
            if (cards.length === 0) {
                noteError('Отметьте хотя бы одного сотрудника');
                return;
            }

            const sourceYear = Number(sourceSelect.value);
            const targetYear = Number(targetSelect.value);

            let groups = null;
            if (withGroupsBox.checked) {
                try {
                    groups = await prepareGroups(sourceYear, targetYear, cards);
                } catch (err) {
                    console.error('[groups] не удалось прочитать группы года:', err);
                }
            }

            noteEl.className = 'groups-mass-note';
            noteEl.textContent = `К переносу в ${targetYear}: ${cards.length} `
                + plural(cards.length, 'сотрудник', 'сотрудника', 'сотрудников')
                + (groups && groups.toCreate.length > 0
                    ? `. Добавим групп: ${groups.toCreate.length} (${groups.toCreate.map(g => `«${g.name}»`).join(', ')})`
                    : '');

            runBtn.disabled = false;
        };

        runBtn.addEventListener('click', async () => {
            const cards = selectedUsers();
            if (cards.length === 0) return;

            const sourceYear = Number(sourceSelect.value);
            const targetYear = Number(targetSelect.value);

            const question = `Перенести в ${targetYear} год из ${sourceYear}?`
                + `\n\nОтмечено сотрудников: ${cards.length}. Отпуска не переносятся.`;

            if (!confirm(question)) return;

            runBtn.disabled = true;
            runBtn.textContent = 'Переносим…';

            try {
                // Сначала группы (если нужно), потом сами карточки
                const groupMap = {};   // id группы источника → id группы в целевом году
                let groupsAdded = 0;

                if (withGroupsBox.checked) {
                    const prepared = await prepareGroups(sourceYear, targetYear, cards);
                    const targetIdByName = new Map(
                        [...prepared.targetByName.values()].map(group => [group.name.trim().toLowerCase(), group.id])
                    );

                    let order = prepared.targetMaxOrder;

                    for (const group of prepared.toCreate) {
                        order += 1;

                        const newId = await createGroupIn(targetYear, {
                            name: group.name,
                            color: group.color,
                            showIfEmpty: group.showIfEmpty,
                            order
                        });

                        if (newId) {
                            targetIdByName.set(group.name.trim().toLowerCase(), newId);
                            groupsAdded += 1;
                        }
                    }

                    cards.forEach(card => {
                        const group = card.groupId ? prepared.sourceById.get(card.groupId) : null;
                        if (!group) return;

                        const targetId = targetIdByName.get(group.name.trim().toLowerCase());
                        if (targetId) groupMap[card.groupId] = targetId;
                    });
                }

                let added = 0;
                const failed = [];

                for (const [index, user] of cards.entries()) {
                    // Карточку копируем как есть, отпуска начинаем с нуля
                    const card = {
                        name: user.name || '',
                        profile: user.profile || {},
                        color: user.color || '#808080',
                        groupId: groupMap[user.groupId] || '',
                        order: Date.now() + index,
                        isHidden: user.isHidden === true,
                        isVisible: user.isVisible !== false,
                        vacations: []
                    };

                    if (user.claimedBy) card.claimedBy = user.claimedBy;
                    if (user.plannedRole) card.plannedRole = user.plannedRole;
                    if (user.isAdmin === true) card.isAdmin = true;

                    try {
                        await window.firestore.setDoc(
                            window.firestore.doc(window.db, 'vacationData_v2', String(targetYear), 'users', user.id),
                            card
                        );
                        added += 1;
                    } catch (err) {
                        console.error('[groups] не удалось перенести сотрудника:', user.name, err);
                        failed.push(user.name);
                    }
                }

                logEvent({
                    action: 'user.copy',
                    level: 'warn',
                    message: `Перенёс сотрудников из ${sourceYear} в ${targetYear}: ${added}`,
                    details: {
                        fromYear: sourceYear,
                        toYear: targetYear,
                        added,
                        groups: groupsAdded,
                        failed: failed.length
                    }
                });

                const hint = targetYear === state.year
                    ? ''
                    : ` Они появятся, когда переключитесь на ${targetYear} год.`;

                alert(`Перенесено сотрудников: ${added}`
                    + (groupsAdded > 0 ? `. Добавлено групп: ${groupsAdded}` : '')
                    + (failed.length > 0 ? `. Не удалось: ${failed.length}` : '')
                    + hint);

                renderGroupsList();
            } catch (err) {
                console.error('[groups] не удалось перенести сотрудников:', err);
                noteError('Не удалось перенести сотрудников');
                runBtn.textContent = 'Перенести';
                runBtn.disabled = false;
            }
        });

        sourceSelect.addEventListener('change', reload);
        targetSelect.addEventListener('change', reload);
        form.querySelector('#btn-move-check').addEventListener('click', describe);
        form.querySelector('#btn-move-cancel').addEventListener('click', renderGroupsList);

        reload();
    }

    function renderMassAssignForm() {
        content.innerHTML = '';
        createBtn.style.display = 'none';

        const form = document.createElement('div');
        form.style.cssText = 'display: flex; flex-direction: column; gap: 12px; background: var(--bg-main); padding: 12px; border-radius: 8px; border: 1px solid var(--border-color);';

        let userListHtml = '';
        if (state.users.length === 0) {
            userListHtml = '<div style="color: var(--text-muted); font-size: 13px;">Нет сотрудников</div>';
        } else {
            state.users.forEach(u => {
                userListHtml += `
                    <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-primary); cursor: pointer; padding: 4px 0;">
                        <input type="checkbox" class="mass-user-checkbox" value="${u.id}">
                        ${u.name}
                    </label>
                `;
            });
        }

        // В массовом назначении тоже исключаем ungrouped из списка групп, но оставляем опцию "Без группы"
        const realGroups = state.groups.filter(g => g.id !== 'ungrouped');

        form.innerHTML = `
            <div style="font-size: 14px; font-weight: 600; margin-bottom: 4px;">Выберите сотрудников:</div>
            <div style="max-height: 150px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; padding-right: 4px;">
                ${userListHtml}
            </div>
            <div style="font-size: 14px; font-weight: 600; margin-top: 8px;">Назначить в группу:</div>
            <select id="mass-group-select" class="year-select" style="width: 100%;">
                <option value="">-- Без группы --</option>
                ${realGroups.map(g => `<option value="${g.id}">${g.name}</option>`).join('')}
            </select>
            <div id="mass-note" class="groups-mass-note"></div>
            <div style="display: flex; gap: 8px; margin-top: 8px;">
                <button type="button" id="btn-mass-save" class="btn btn_add" style="flex: 1;">Переназначить</button>
                <button type="button" id="btn-mass-cancel" class="btn btn_small" style="flex: 1; margin-top: 0;">Отмена</button>
            </div>
        `;
        content.appendChild(form);

        form.querySelector('#btn-mass-cancel').addEventListener('click', () => {
            renderGroupsList();
        });

        // Подсказка: сколько выбранных уже сидят в целевой группе
        const noteEl = form.querySelector('#mass-note');
        const selectedUsers = () => [...form.querySelectorAll('.mass-user-checkbox:checked')]
            .map(cb => state.users.find(u => u.id === cb.value))
            .filter(Boolean);

        const describeMass = () => {
            const targetId = form.querySelector('#mass-group-select').value;
            const checked = selectedUsers();
            const already = checked.filter(u => (u.groupId || '') === targetId).length;

            noteEl.className = 'groups-mass-note';

            if (checked.length === 0) {
                noteEl.textContent = '';
                return;
            }

            if (already === checked.length) {
                noteEl.className = 'groups-mass-note groups-mass-note_error';
                noteEl.textContent = `Все выбранные уже в этой группе (${already}) — переназначать нечего`;
                return;
            }

            noteEl.textContent = already > 0 ? `Уже в этой группе: ${already} — их не тронем` : '';
        };

        form.addEventListener('change', describeMass);
        describeMass();

        form.querySelector('#btn-mass-save').addEventListener('click', async (e) => {
            const btn = e.target;
            const targetGroupId = form.querySelector('#mass-group-select').value;
            const checked = selectedUsers();

            if (checked.length === 0) {
                alert('Выберите хотя бы одного сотрудника');
                return;
            }

            // Переназначаем только тех, кто ещё не в этой группе
            const toMove = checked.filter(u => (u.groupId || '') !== targetGroupId);
            if (toMove.length === 0) {
                describeMass();
                alert('Все выбранные сотрудники уже в этой группе');
                return;
            }

            btn.textContent = 'Сохранение...';
            btn.disabled = true;

            try {
                await Promise.all(toMove.map(user => {
                    user.groupId = targetGroupId;
                    const { id, ...dataToSave } = user;
                    const docRef = window.firestore.doc(window.db, "vacationData_v2", String(state.year), "users", user.id);
                    return window.firestore.setDoc(docRef, dataToSave, { merge: true });
                }));

                const skipped = checked.length - toMove.length;
                if (skipped > 0) alert(`Переназначено: ${toMove.length}. Уже были в группе: ${skipped}.`);

                const targetName = state.groups.find(g => g.id === targetGroupId);
                logEvent({
                    action: 'group.mass',
                    level: 'warn',
                    message: `Переназначил сотрудников (${toMove.length}) в группу «${targetName ? targetName.name : targetGroupId}»`,
                    targetId: targetGroupId,
                    targetName: targetName ? targetName.name : '',
                    details: { moved: toMove.length, skipped }
                });

                renderGroupsList();
            } catch (err) {
                console.error(err);
                btn.textContent = 'Ошибка!';
                btn.disabled = false;
            }
        });
    }

    stateEvents.addEventListener('statechange', () => {
        if (popup.classList.contains('popup_opened')) {
            if (!document.getElementById('group-name-input')
                && !document.getElementById('mass-group-select')
                && !document.getElementById('copy-source-select')) renderGroupsList();
        }
    });
}
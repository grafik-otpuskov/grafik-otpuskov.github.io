// scripts/help-popup.js — окно «Инструкции»: вкладки, документ, скачивание.
// Сотруднику доступна только инструкция сотрудника, администратору — обе.

import { INSTRUCTIONS } from './instructions.js';
import { isAdmin } from './auth.js';

const el = (id) => document.getElementById(id);

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// Инлайн-разметка: **жирный** и голые ссылки
function renderInline(text) {
    return escapeHtml(text)
        .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
        .replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" target="_blank" rel="noopener">${url}</a>`);
}

// Мини-Markdown нашего формата: «# » и «## » заголовки, списки «- » и «1. », абзацы
export function renderMarkdown(markdown) {
    const html = [];
    let listType = '';

    const closeList = () => {
        if (listType) {
            html.push(`</${listType}>`);
            listType = '';
        }
    };

    String(markdown || '').split('\n').forEach(raw => {
        const line = raw.trim();

        if (!line) {
            closeList();
            return;
        }

        if (line.startsWith('## ')) { closeList(); html.push(`<h2>${renderInline(line.slice(3))}</h2>`); return; }
        if (line.startsWith('# ')) { closeList(); html.push(`<h1>${renderInline(line.slice(2))}</h1>`); return; }

        const bullet = line.match(/^[-•]\s+(.*)$/);
        if (bullet) {
            if (listType !== 'ul') { closeList(); html.push('<ul>'); listType = 'ul'; }
            html.push(`<li>${renderInline(bullet[1])}</li>`);
            return;
        }

        const numbered = line.match(/^\d+\.\s+(.*)$/);
        if (numbered) {
            if (listType !== 'ol') { closeList(); html.push('<ol>'); listType = 'ol'; }
            html.push(`<li>${renderInline(numbered[1])}</li>`);
            return;
        }

        closeList();
        html.push(`<p>${renderInline(line)}</p>`);
    });

    closeList();
    return html.join('\n');
}

// Кому что показываем: сотруднику — только его инструкцию
const availableDocs = () => INSTRUCTIONS.filter(doc => doc.audience === 'all' || isAdmin());

let currentId = '';

export function openHelp() {
    const docs = availableDocs();
    if (docs.length === 0) return;

    if (!docs.some(doc => doc.id === currentId)) currentId = docs[0].id;

    const tabs = el('help-tabs');
    tabs.hidden = docs.length < 2;
    tabs.innerHTML = docs.map(doc =>
        `<button type="button" class="help-tab${doc.id === currentId ? ' help-tab_active' : ''}"` +
        ` data-doc="${doc.id}">${escapeHtml(doc.title)}</button>`
    ).join('');

    tabs.querySelectorAll('.help-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            currentId = tab.dataset.doc;
            openHelp();
        });
    });

    showDoc(currentId);
    el('help-popup').classList.add('popup_opened');
}

export function closeHelp() {
    el('help-popup').classList.remove('popup_opened');
}

function showDoc(id) {
    const doc = INSTRUCTIONS.find(item => item.id === id);
    if (!doc) return;

    el('help-content').innerHTML = renderMarkdown(doc.markdown);
    el('help-download').textContent = `Скачать файлом: ${doc.title.toLowerCase()}`;
}

// Скачиваем готовый HTML: открывается в браузере и печатается в PDF
function downloadDoc(id) {
    const doc = INSTRUCTIONS.find(item => item.id === id);
    if (!doc) return;

    const page = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(doc.title)}</title>
<style>
    body { max-width: 780px; margin: 40px auto; padding: 0 24px; line-height: 1.6;
           font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #1f2937; }
    h1 { font-size: 24px; margin: 0 0 16px; }
    h2 { font-size: 17px; margin: 26px 0 8px; padding-bottom: 6px; border-bottom: 1px solid #e5e7eb; }
    ul, ol { margin: 8px 0; padding-left: 22px; }
    li { margin: 4px 0; }
    p { margin: 8px 0; }
    a { color: #2563eb; }
    @media print { body { margin: 0; } }
</style>
</head>
<body>
${renderMarkdown(doc.markdown)}
</body>
</html>`;

    const blob = new Blob([page], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = doc.fileName;

    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function initHelp() {
    el('btn-help').addEventListener('click', openHelp);
    el('help-close').addEventListener('click', closeHelp);
    el('help-close-x').addEventListener('click', closeHelp);
    el('help-download').addEventListener('click', () => downloadDoc(currentId));

    const popup = el('help-popup');
    popup.addEventListener('mousedown', (event) => {
        if (event.target === popup) closeHelp();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && popup.classList.contains('popup_opened')) closeHelp();
    });
}

// scripts/holidays.js — нерабочие праздничные дни РФ.
//
// Именно эти дни (ст. 112 ТК РФ) не входят в календарные дни отпуска: отпуск
// продлевается на их количество, а норма дней не расходуется (ст. 120 ТК РФ).
// Перенесённые выходные (постановления правительства) здесь не нужны: они
// праздничными днями не являются и отпуск не продлевают.
//
// Если новый год принесёт дополнительные нерабочие праздничные дни, даты можно
// дописать в EXTRA_BY_YEAR — расчёт подхватит их автоматически.

// Месяц-день: 1–8 января (новогодние каникулы и Рождество), 23 февраля,
// 8 марта, 1 мая, 9 мая, 12 июня, 4 ноября
const FIXED_HOLIDAYS = [
    '01-01', '01-02', '01-03', '01-04', '01-05', '01-06', '01-07', '01-08',
    '02-23', '03-08', '05-01', '05-09', '06-12', '11-04'
];

const EXTRA_BY_YEAR = {
    // Пример: 2026: ['01-09']
};

const dayKey = (date) => `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export function isHoliday(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;

    const key = dayKey(date);
    if (FIXED_HOLIDAYS.includes(key)) return true;

    const extra = EXTRA_BY_YEAR[date.getFullYear()];
    return Array.isArray(extra) && extra.includes(key);
}

// Сколько нерабочих праздничных дней попало в период (границы включительно)
export function countHolidays(startStr, endStr) {
    if (!startStr || !endStr) return 0;

    const start = new Date(startStr);
    const end = new Date(endStr);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return 0;

    let count = 0;
    for (const day = new Date(start); day <= end; day.setDate(day.getDate() + 1)) {
        if (isHoliday(day)) count += 1;
    }

    return count;
}

// --- производственный календарь (выходные, праздники и перенесённые выходные) ---
//
// Нужен для подсчёта РАБОЧИХ дней: суббота с воскресеньем не всё решают, есть ещё
// перенесённые выходные и рабочие субботы (например, 14 июня 2027 нерабочий, потому
// что праздник 12 июня выпал на субботу). Данные те же, что раскрашивают календарь
// (isdayoff.ru), и кэшируются в браузере, чтобы расчёт работал и без сети.
//
// Для дней ОТПУСКА эти данные не используются: норму не расходуют только
// нерабочие праздничные дни (ст. 120 ТК РФ), перенесённый выходной норму тратит.

const STORAGE_PREFIX = 'vacationProdCal_';
const dayOffsByYear = new Map();

const toIso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// '1' — нерабочий день по производственному календарю, '0' и '2' — рабочий
// ('2' — сокращённый день). Любой другой ответ API считаем ошибкой и игнорируем.
function parseDays(year, data) {
    if (typeof data !== 'string') return null;
    if (data.length !== 365 && data.length !== 366) return null;
    if (!/^[0-9]+$/.test(data)) return null;

    const dayOffs = new Set();
    for (let index = 0; index < data.length; index += 1) {
        if (data[index] === '1') dayOffs.add(toIso(new Date(year, 0, index + 1)));
    }

    return dayOffs;
}

function readCached(year) {
    try {
        return parseDays(year, localStorage.getItem(`${STORAGE_PREFIX}${year}`) || '');
    } catch (error) {
        return null;
    }
}

function dayOffsOf(year) {
    if (dayOffsByYear.has(year)) return dayOffsByYear.get(year);

    // Кэшируем и «данных нет»: иначе localStorage будет читаться на каждый день.
    // Когда придут данные из сети, setProductionCalendar перезапишет значение.
    const cached = readCached(year) || null;
    dayOffsByYear.set(year, cached);
    return cached;
}

export function hasProductionCalendar(year) {
    return !!dayOffsOf(year);
}

export function isProductionDayOff(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;

    const dayOffs = dayOffsOf(date.getFullYear());
    return dayOffs ? dayOffs.has(toIso(date)) : false;
}

// Сохраняем ответ API. true — данные изменились (значит, стоит перерисовать карточки)
export function setProductionCalendar(year, data) {
    const dayOffs = parseDays(year, data);
    if (!dayOffs) return false;

    let previous = null;
    try {
        previous = localStorage.getItem(`${STORAGE_PREFIX}${year}`);
    } catch (error) {
        previous = null;
    }

    dayOffsByYear.set(year, dayOffs);

    if (previous === data) return false;

    try {
        localStorage.setItem(`${STORAGE_PREFIX}${year}`, data);
    } catch (error) {
        console.warn('[holidays] не удалось сохранить производственный календарь', error);
    }

    return true;
}

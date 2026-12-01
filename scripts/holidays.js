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

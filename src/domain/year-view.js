// 1년 보기용 집계. 순수 함수 — 저장 기록을 읽기만 한다.
import { weekday } from './dates.js';
import { isActiveTrip } from './balances.js';
import { tripDates } from './model.js';

const pad = (n, width = 2) => String(n).padStart(width, '0');

/**
 * 한 해를 1~12월로 나눠 날짜마다 어떤 출타인지, 달마다 일수(totals)와 기간(periods)을 낸다. 취소 일정은 뺀다.
 * start/end는 색 띠의 둥근 끝: 출타의 처음·끝, 그리고 주·달이 바뀌어 띠가 끊기는 자리.
 * 그 해의 날짜만 만든다 — 앞뒤 해의 날짜를 계산하지 않으므로 9999년도 열린다.
 * @param {number} year
 * @param {any[]} trips
 */
export function yearMonths(year, trips) {
  const active = trips.filter((t) => isActiveTrip(t) && t.segments.length).map((t) => ({ trip: t, range: tripDates(t) }));
  return Array.from({ length: 12 }, (_, i) => {
    const month = `${pad(year, 4)}-${pad(i + 1)}`;
    const count = new Date(Date.UTC(year, i + 1, 0)).getUTCDate();
    const days = Array.from({ length: count }, (_d, n) => ({ date: `${month}-${pad(n + 1)}`, kind: null, status: null, start: false, end: false }));
    const lead = weekday(days[0].date);
    const last = days[count - 1].date;
    const totals = { leave: 0, performance: 0, outing: 0, visit: 0 };
    const periods = [];
    for (const { trip, range } of active) {
      for (const s of trip.segments) {
        if (s.end < days[0].date || s.start > last) continue;
        const start = s.start > days[0].date ? s.start : days[0].date;
        const end = s.end < last ? s.end : last;
        periods.push({ kind: s.kind, status: trip.status, start, end });
        for (let n = Number(start.slice(8)); n <= Number(end.slice(8)); n += 1) {
          const d = days[n - 1];
          const wd = (lead + n - 1) % 7;
          totals[s.kind] += 1;
          d.kind = s.kind;
          d.status = trip.status;
          d.start = d.date === range.start || wd === 0 || n === 1;
          d.end = d.date === range.end || wd === 6 || n === count;
        }
      }
    }
    periods.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const cells = [...Array(lead).fill(null), ...days];
    while (cells.length % 7) cells.push(null);
    const weeks = [];
    for (let w = 0; w < cells.length; w += 7) weeks.push(cells.slice(w, w + 7));
    return { month, weeks, totals, periods };
  });
}

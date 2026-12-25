// 1년 보기: 열두 달을 한 화면에. 날짜 칸이 작아 달 하나가 버튼 하나다(누르면 그 달의 한 달 보기).
import { h, formatDate, weekdayName } from './dom.js';
import { yearMonths } from '../domain/year-view.js';
import { receivedByDate } from '../domain/received.js';
import { SEGMENT_KIND_LABELS, TRIP_STATUS_LABELS } from '../domain/model.js';
import { statusLabel } from '../domain/share-text.js';
import { serviceMarks } from './service.js';

const PEOPLE_DOTS_MAX = 3;
/** [집계 이름, 화면의 짧은 이름, 낭독용 이름, 단위] */
const TOTALS = [['leave', '휴가', '휴가', '일'], ['performance', '성과', '성과제외박', '일'], ['outing', '외출', '외출', '회'], ['visit', '면회', '면회외출', '회']];

/** plans: 휴가 계산기 계획(status 'draft'). openHint: 달을 누르면 무엇이 열리는지 */
export function yearSection({ month, state, today, schedule, viewOnly = false, plans = [], openHint = '한 달 보기로 열기', onOpenMonth, onYearShift, onYearToday }) {
  const year = Number(month.slice(0, 4));
  // 보기 전용: 내 출타와 복무 표식은 만들지도 않는다 — 화면과 낭독 문구 어디에도 남지 않게
  const months = yearMonths(year, viewOnly ? [] : [...state.trips, ...plans]);
  const marks = viewOnly ? new Map() : serviceMarks(schedule ?? null);
  const people = receivedByDate(state.received ?? [], months.flatMap((m) => m.weeks.flat()).filter(Boolean).map((d) => d.date));
  const shift = (delta, label, mark) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, disabled: year + delta < 1 || year + delta > 9999, 'data-year-shift': delta, onClick: () => onYearShift(delta) }, mark);
  return h('section', { class: 'year', 'aria-label': `${year}년 달력` },
    h('div', { class: 'year-head' },
      h('h2', { class: 'year-head__title', 'aria-live': 'polite' }, `${year}년`),
      shift(-1, '이전 해', '‹'), shift(1, '다음 해', '›'),
      year !== Number(today.slice(0, 4)) ? h('button', { type: 'button', class: 'btn btn--small btn--ghost year-head__today', 'data-testid': 'year-today', onClick: onYearToday }, '오늘') : null),
    h('div', { class: 'year-grid' }, months.map((m) => monthCard(m, { year, today, marks, people, received: state.received ?? [], openHint, onOpenMonth }))));
}

/** 낭독용 기간: '10월 29일~10월 31일' */
function spoken(start, end) {
  const text = (d) => formatDate(d, { weekday: false });
  return start === end ? text(start) : `${text(start)}~${text(end)}`;
}

function monthCard({ month, weeks, totals, periods }, { year, today, marks, people, received, openHint, onOpenMonth }) {
  const n = Number(month.slice(5));
  const current = month === today.slice(0, 7);
  const days = weeks.flat().filter(Boolean);
  const counted = TOTALS.filter(([key]) => totals[key] > 0);
  const events = days.flatMap((d) => (marks.get(d.date) ?? []).map((mk) => ({ date: d.date, mk })));
  const [first, last] = [days[0].date, days.at(-1).date];
  const shared = received.flatMap((entry) => entry.items.filter((it) => it.start <= last && it.end >= first)
    .map((it) => `받은 일정 ${entry.nickname} ${spoken(it.start > first ? it.start : first, it.end < last ? it.end : last)} ${statusLabel(it.confirmed)}`));
  const label = [`${year}년 ${n}월`, current ? '이번 달' : null,
    ...counted.map(([key, , name, unit]) => `${name} ${totals[key]}${unit}`),
    ...periods.map((x) => `${spoken(x.start, x.end)} ${SEGMENT_KIND_LABELS[x.kind]} ${x.status === 'draft' ? '계산기 계획' : TRIP_STATUS_LABELS[x.status]}`),
    ...events.map(({ date, mk }) => `${formatDate(date, { weekday: false })} ${mk.label}`),
    ...shared, openHint].filter(Boolean).join(', ');
  return h('button', { type: 'button', class: `ymonth${current ? ' is-current' : ''}`, 'data-testid': 'year-month', 'data-month': month, 'aria-label': label, onClick: () => onOpenMonth(month) },
    h('span', { class: 'ymonth__title', 'aria-hidden': 'true' }, `${n}월`),
    h('span', { class: 'ymonth__grid', 'aria-hidden': 'true' },
      [0, 1, 2, 3, 4, 5, 6].map((i) => h('span', { class: 'ymonth__wd' }, weekdayName(i))),
      weeks.map((week) => week.map((d, wd) => (d ? dayCell(d, wd, today, people.get(d.date) ?? []) : h('span', null))))),
    counted.length || events.length ? h('span', { class: 'ymonth__foot', 'aria-hidden': 'true' },
      counted.length ? h('span', { class: 'ymonth__sum' }, counted.map(([key, short]) => `${short} ${totals[key]}`).join(' · ')) : null,
      events.length ? h('span', { class: 'ymonth__marks' },
        events.map(({ date, mk }) => h('span', { class: 'ymonth__mark' }, h('b', { class: `svc-mark svc-mark--${mk.kind}` }, mk.mark), String(Number(date.slice(8)))))) : null) : null);
}

function dayCell(d, wd, today, who) {
  const classes = ['ymonth__day'];
  if (wd === 0) classes.push('is-sun');
  if (wd === 6) classes.push('is-sat');
  if (d.kind) classes.push('band', `band--${d.kind}`, `band--${d.status}`);
  if (d.start) classes.push('band--start');
  if (d.end) classes.push('band--end');
  if (d.date === today) classes.push('is-today');
  return h('span', { class: classes.join(' '), 'data-day': d.date },
    h('span', { class: 'ymonth__num' }, String(Number(d.date.slice(8)))),
    who.length ? h('span', { class: 'ymonth__people' }, 
      // 넷 이상이면 두 명 + '+' (칸 폭에 점 셋까지만 들어간다). 이름은 달을 열거나 낭독 문구로 확인한다
      who.slice(0, who.length > PEOPLE_DOTS_MAX ? PEOPLE_DOTS_MAX - 1 : PEOPLE_DOTS_MAX).map(({ entry }) => h('i', { class: `ymonth__person person-bar--c${entry.color}` })),
      who.length > PEOPLE_DOTS_MAX ? h('i', { class: 'ymonth__more' }, '+') : null) : null);
}

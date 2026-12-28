import { applicationWindow } from '../domain/application-window.js';
import { preparationItems } from '../domain/preparation.js';
import { APPLICATION_PHASE_TEXT } from './preparation.js';
import { h, fill, formatDate, formatRange, shortDate, weekdayName } from './dom.js';
import { monthGrid, weekday, compareDates, inclusiveDays, shiftMonth, addDays } from '../domain/dates.js';
import { SEGMENT_KIND_LABELS, TRIP_STATUS_LABELS } from '../domain/model.js';
import { isActiveTrip } from '../domain/balances.js';
import { receivedByDate } from '../domain/received.js';
import { statusLabel } from '../domain/share-text.js';
import { findPerformanceTrips } from '../domain/service.js';
import { serviceMarks } from './service.js';
import { planLabel, planSummaryText, todayItems } from './plan.js';
import { yearSection } from './year.js';

/** 받은 사람 수가 많을 때 칸에 보이는 막대 수 */
const PEOPLE_BARS_MAX = 3;

const KIND_MARK = { leave: '휴', performance: '성', outing: '외', visit: '면' };
/** 좁은 달력 칸에 들어가는 짧은 이름 (글자 중간에서 잘리지 않게) */
const KIND_SHORT = { leave: '휴가', performance: '성과', outing: '외출', visit: '면회' };

/** 날짜별 활성 일정 구간 */
function segmentsByDate(trips, cells) {
  const map = new Map();
  const first = cells[0].date;
  const last = cells.at(-1).date;
  for (const t of trips) {
    if (!isActiveTrip(t)) continue;
    for (const s of t.segments) {
      if (compareDates(s.end, first) < 0 || compareDates(s.start, last) > 0) continue;
      for (const c of cells) {
        if (compareDates(c.date, s.start) >= 0 && compareDates(c.date, s.end) <= 0) {
          if (!map.has(c.date)) map.set(c.date, []);
          map.get(c.date).push({ trip: t, seg: s });
        }
      }
    }
  }
  return map;
}

function nextTrip(state, today) {
  return state.trips
    .filter((t) => t.status === 'planned' && t.segments.length)
    .map((t) => ({ t, start: minStart(t), end: maxEnd(t) }))
    .filter((x) => compareDates(x.end, today) >= 0)
    .sort((a, b) => compareDates(a.start, b.start))[0] ?? null;
}

const minStart = (t) => t.segments.reduce((m, s) => (compareDates(s.start, m) < 0 ? s.start : m), t.segments[0].start);
const maxEnd = (t) => t.segments.reduce((m, s) => (compareDates(s.end, m) > 0 ? s.end : m), t.segments[0].end);

function pass({ state, balances, today, onOpenTrip, onAddTrip, onOpenPlan }) {
  const next = nextTrip(state, today);
  const days = balances.availableTodayAfterPlans;
  let body;
  if (next) {
    const dday = compareDates(next.start, today);
    body = h('button', { type: 'button', class: 'pass__main', onClick: () => onOpenTrip(next.t.id) },
      h('span', { class: 'pass__label' }, '다음 출타'),
      h('strong', { class: 'pass__title' }, next.t.title),
      h('span', { class: 'pass__route' },
        h('span', null, shortDate(next.start)), h('span', { class: 'pass__plane', 'aria-hidden': 'true' }, '✈'), h('span', null, shortDate(next.end))),
      h('span', { class: 'pass__dday' }, dday > 0 ? `D-${dday}` : '출타 중'));
  } else {
    body = h('div', { class: 'pass__main' },
      h('span', { class: 'pass__label' }, '다음 출타'),
      h('strong', { class: 'pass__title pass__title--empty' }, state.grants.length ? '계획한 출타가 없습니다' : '보유 휴가부터 입력하세요'),
      // 일반 일정의 입구는 날짜 상세의 '이 날부터 일정 추가' 하나로 둔다(같은 단추가 두 곳에 있던 것을 정리)
      state.grants.length
        ? h('span', { class: 'pass__hint' }, "달력에서 날짜를 고른 뒤 '이 날부터 일정 추가'를 누르세요")
        : h('button', { type: 'button', class: 'btn btn--small btn--ghost', onClick: () => onAddTrip() }, '내 휴가 입력'));
  }
  return [h('section', { class: 'pass', 'aria-label': '출타증 요약' },
    body,
    h('div', { class: 'pass__perf', 'aria-hidden': 'true' }),
    h('div', { class: 'pass__stub' },
      h('span', { class: 'pass__label' }, '남은 휴가'),
      h('strong', { class: 'pass__days', 'data-testid': 'available-today' }, String(days), h('small', null, '일')),
      h('span', { class: 'pass__note' }, '오늘 기준 계획 후 잔여'))),
    next && onOpenPlan ? planStrip(next.t, today, onOpenPlan) : null];
}

/** 출타증 아래 계획서 띠: 출타 중이면 오늘 할 일, 아니면 계획서 요약 */
function planStrip(trip, today, onOpenPlan) {
  const items = todayItems(trip, today);
  const first = items[0];
  return h('button', { type: 'button', class: `plan-strip${items.length ? ' plan-strip--today' : ''}`, 'data-testid': 'plan-strip', onClick: () => onOpenPlan(trip.id) },
    h('span', { class: 'plan-strip__label' }, items.length ? `오늘 할 일 ${items.length}개` : planLabel(trip)),
    h('span', { class: 'plan-strip__text' }, first
      ? `${first.time ? `${first.time} ` : ''}${first.text}${items.length > 1 ? ` 외 ${items.length - 1}개` : ''}`
      : trip.plan ? planSummaryText(trip) : '출타 동안 할 일을 날짜별로 계획해 보세요'),
    h('span', { class: 'plan-strip__go', 'aria-hidden': 'true' }, '›'));
}

/**
 * @param {HTMLElement} root
 * @param {{month:string,state:any,balances:any,today:string,selected:string,onSelectDate:(d:string)=>void,onMonthChange:(m:string)=>void,onOpenTrip:(id:string)=>void,onAddTrip:(date?:string)=>void}} opts
 */
export function renderCalendar(root, opts) {
  const { month, state, today, selected } = opts;
  const viewOnly = opts.viewOnly === true;
  if (opts.mode === 'year') {
    // 1년 보기: 출타증·날짜 상세·공유 단추를 빼고 달력부터 보여 준다. 편집은 한 달 보기에서만 한다.
    fill(root, viewOnly ? viewOnlyNote(state) : null, h('div', { class: 'grp stage__main stage__main--year' }, modeSwitch(opts),
      yearSection(opts), legend(Boolean(opts.schedule) && !viewOnly, (state.received ?? []).length > 0, viewOnly, true)));
    return;
  }
  const cells = monthGrid(month);
  // 보기 전용: 내 일정 막대·복무 표식·출타증·안내를 그리지 않는다(기록은 보존). 받은 일정만 남는다.
  const byDate = viewOnly ? new Map() : segmentsByDate(state.trips, cells);
  const people = receivedByDate(state.received ?? [], cells.map((c) => c.date));
  const grantById = new Map(state.grants.map((g) => [g.id, g]));
  const marks = viewOnly ? new Map() : serviceMarks(opts.schedule ?? null);
  const [y, m] = month.split('-').map(Number);

  // 3열: [빈 칸] [‹ 제목 ›] [오늘]. 오늘 단추가 있든 없든 제목은 화면 가운데에 머문다.
  const head = h('div', { class: 'cal-head' },
    h('span', { class: 'cal-head__side' }),
    h('div', { class: 'cal-head__nav' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '이전 달', onClick: () => opts.onMonthChange(shiftMonth(month, -1)) }, '‹'),
      h('h2', { class: 'cal-head__title', 'aria-live': 'polite' }, `${y}년 ${m}월`),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '다음 달', onClick: () => opts.onMonthChange(shiftMonth(month, 1)) }, '›')),
    h('span', { class: 'cal-head__side cal-head__side--end' },
      month !== today.slice(0, 7) ? h('button', { type: 'button', class: 'btn btn--small btn--ghost cal-head__today', onClick: () => { opts.onMonthChange(today.slice(0, 7)); opts.onSelectDate(today); } }, '오늘') : null));

  const grid = h('div', { class: 'cal', role: 'grid', 'aria-label': `${y}년 ${m}월 달력` },
    h('div', { class: 'cal__row cal__row--head', role: 'row' },
      [0, 1, 2, 3, 4, 5, 6].map((i) => h('span', { class: `cal__wd${i === 0 ? ' is-sun' : ''}${i === 6 ? ' is-sat' : ''}`, role: 'columnheader' }, weekdayName(i)))));

  for (let w = 0; w < cells.length; w += 7) {
    const row = h('div', { class: 'cal__row', role: 'row' });
    for (const c of cells.slice(w, w + 7)) {
      const items = byDate.get(c.date) ?? [];
      const wd = weekday(c.date);
      const labelParts = [formatDate(c.date)];
      const bars = items.map(({ trip, seg }) => {
        // 한 출타는 하나의 막대로 이어 보이게: 둥근 끝은 출타 시작·끝(또는 주 경계)에만.
        const segStart = seg.start === c.date;
        const startsHere = minStart(trip) === c.date || wd === 0;
        const endsHere = maxEnd(trip) === c.date || wd === 6;
        const showLabel = startsHere || segStart;
        labelParts.push(`${SEGMENT_KIND_LABELS[seg.kind]} ${TRIP_STATUS_LABELS[trip.status]}: ${trip.title}`);
        const grant = seg.grantId ? grantById.get(seg.grantId) : null;
        const text = showLabel ? (seg.kind === 'leave' && grant ? shortGrant(grant) : KIND_SHORT[seg.kind]) : '';
        return h('span', {
          class: `bar bar--${seg.kind} bar--${trip.status}${startsHere ? ' bar--start' : ''}${endsHere ? ' bar--end' : ''}${segStart && !startsHere ? ' bar--seg' : ''}`,
          'aria-hidden': 'true',
        }, showLabel ? h('b', { class: 'bar__mark' }, KIND_MARK[seg.kind]) : null, text ? h('span', { class: 'bar__text' }, text) : null);
      });
      const classes = ['day'];
      if (!c.inMonth) classes.push('is-out');
      if (c.date === today) classes.push('is-today');
      if (c.date === selected) classes.push('is-selected');
      if (wd === 0) classes.push('is-sun');
      if (wd === 6) classes.push('is-sat');
      if (c.date === today) labelParts.push('오늘');
      const dayMarks = marks.get(c.date) ?? [];
      for (const mk of dayMarks) labelParts.push(mk.label);
      const who = people.get(c.date) ?? [];
      for (const { entry, item } of who) labelParts.push(`${entry.nickname} ${statusLabel(item.confirmed)}`);
      row.append(h('button', {
        type: 'button', role: 'gridcell', class: classes.join(' '), 'data-date': c.date,
        'aria-selected': c.date === selected ? 'true' : 'false', 'aria-label': labelParts.join(', '),
        onClick: () => opts.onSelectDate(c.date),
      }, h('span', { class: 'day__marks', 'aria-hidden': 'true' },
        dayMarks.map((mk) => h('b', { class: `svc-mark svc-mark--${mk.kind}`, 'data-testid': 'service-mark' }, mk.mark))),
      h('span', { class: 'day__num' }, String(Number(c.date.slice(8)))), h('span', { class: 'day__bars' }, bars), peopleBars(who)));
    }
    grid.append(row);
  }

  // 묶음(grp)은 휴대폰에서는 위에서 아래로 그냥 이어지고, iPad에서는 CSS가 달력과 옆 칸으로 나눠 놓는다.
  fill(root, h('div', { class: 'grp stage stage--month' },
    h('div', { class: 'grp stage__brief' }, viewOnly ? viewOnlyNote(state) : pass(opts), opts.welcome ? welcome(opts) : null),
    h('div', { class: 'grp stage__main' }, modeSwitch(opts),
      h('section', { class: 'cal-wrap', 'aria-label': '월간 달력' }, head, shareRow(opts), grid, legend(Boolean(opts.schedule) && !viewOnly, (state.received ?? []).length > 0, viewOnly))),
    dayDetail(opts, grantById, marks.get(selected) ?? [], people.get(selected) ?? [], byDate.get(selected) ?? [])));
}

/** 한 달 / 1년 전환 */
function modeSwitch({ mode, onModeChange }) {
  const item = (value, label) => h('button', { type: 'button', class: 'cal-mode__btn', 'data-testid': `cal-mode-${value}`,
    'aria-pressed': (mode ?? 'month') === value ? 'true' : 'false', onClick: () => onModeChange(value) }, label);
  return h('div', { class: 'cal-mode', role: 'group', 'aria-label': '달력 보기 방식' }, item('month', '한 달'), item('year', '1년'));
}

/** 일정 공유·받기 입구. 공유는 내 일정이 있어야 의미가 있으므로 onShare가 없으면(보기 전용) 받기만 보인다. */
function shareRow({ onShare, onReceive }) {
  if (!onShare && !onReceive) return null;
  return h('div', { class: `share-row${onShare && onReceive ? '' : ' share-row--single'}` },
    onShare ? h('button', { type: 'button', class: 'btn btn--small btn--ghost', 'data-testid': 'open-share', onClick: onShare }, '일정 공유') : null,
    onReceive ? h('button', { type: 'button', class: 'btn btn--small btn--ghost', 'data-testid': 'open-receive', onClick: onReceive }, '일정 받기') : null);
}

function shortGrant(g) {
  return { reward: '포상', consolation: '위로', compensation: '보상', petition: '청원', other: '기타' }[g.kind] ?? '정기';
}

/** 칸 아래 사람별 가는 색 막대 (최대 3개 + 'n'). 색은 받을 때 정한 자리라 삭제해도 바뀌지 않는다. */
function peopleBars(who) {
  if (!who.length) return null;
  const shown = who.slice(0, PEOPLE_BARS_MAX);
  return h('span', { class: 'day__people', 'aria-hidden': 'true', 'data-testid': 'people-bars' },
    shown.map(({ entry }) => h('i', { class: `person-bar person-bar--c${entry.color}` })),
    who.length > PEOPLE_BARS_MAX ? h('i', { class: 'person-bar person-bar--more' }, `+${who.length - PEOPLE_BARS_MAX}`) : null);
}

/** 보기 전용 머리: 출타증 자리에 짧은 안내 */
function viewOnlyNote(state) {
  const n = (state.received ?? []).length;
  return h('section', { class: 'view-only-note', 'data-testid': 'view-only-note', 'aria-label': '받은 일정만 보기' },
    h('p', null, h('b', null, '받은 일정만 보기'), n ? ` · ${n}명의 일정을 받았습니다` : ' · 아직 받은 일정이 없습니다'),
    h('p', { class: 'muted small' }, '바뀐 일정은 다시 받아야 합니다. 설정에서 이 모드를 끌 수 있습니다.'));
}

function legend(hasSchedule, hasPeople = false, viewOnly = false, year = false) {
  if (viewOnly) return hasPeople ? h('p', { class: 'legend' }, h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--people', 'aria-hidden': 'true' }), '받은 동기 일정 (사람마다 색)')) : null;
  return h('p', { class: 'legend' },
    h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--planned', 'aria-hidden': 'true' }), '계획'),
    h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--completed', 'aria-hidden': 'true' }), '사용완료'),
    year ? [['leave', '휴가'], ['performance', '성과제외박'], ['outing', '외출'], ['visit', '면회외출']].map(([kind, label]) =>
      h('span', { class: 'legend__item' }, h('i', { class: `swatch swatch--kind band--${kind}`, 'aria-hidden': 'true' }), label))
      : h('span', { class: 'legend__item' }, '휴 휴가 · 성 성과제외박 · 외 외출 · 면 면회외출'),
    hasSchedule ? h('span', { class: 'legend__item' }, year ? '달 아래: 진 진급 · 전 전역 · 성 성과제 생기는 날' : '날짜 위: 진 진급 · 전 전역 · 성 성과제 생기는 날') : null,
    hasPeople ? h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--people', 'aria-hidden': 'true' }), '받은 동기 일정 (사람마다 색)') : null);
}

function dayDetail({ state, today, selected, schedule, onOpenTrip, onAddTrip, onPerformanceTrip, onOpenPlan, viewOnly = false }, grantById, dayMarks, who = [], mine = []) {
  const trips = viewOnly ? [] : state.trips.filter((t) => t.segments.some((s) => compareDates(selected, s.start) >= 0 && compareDates(selected, s.end) <= 0));
  trips.sort((a, b) => Number(isActiveTrip(b)) - Number(isActiveTrip(a)));
  const outToo = mine.length && who.length ? who.map(({ entry }) => entry.nickname) : [];
  let empty = null;
  if (viewOnly) empty = who.length ? null : h('p', { class: 'muted', 'data-testid': 'view-only-empty' }, '받은 일정이 여기에 표시됩니다.');
  else if (!trips.length) empty = h('p', { class: 'muted' }, who.length ? '이 날 내 일정은 없습니다.' : '이 날 일정이 없습니다.');
  return h('section', { class: 'day-detail', 'aria-labelledby': 'day-detail-title' },
    h('h2', { id: 'day-detail-title', class: 'section-title' }, formatDate(selected)),
    viewOnly ? null : serviceDetail(dayMarks, schedule, selected, onPerformanceTrip, state.trips, onOpenTrip),
    trips.length ? h('ul', { class: 'trip-list' }, trips.map((t) => tripCard(t, grantById, onOpenTrip, today, onOpenPlan))) : empty,
    peopleList(who),
    outToo.length ? h('p', { class: 'small people-same-day', 'data-testid': 'people-same-day' }, `${outToo.join('·')}도 이 날 나갑니다.`) : null,
    viewOnly ? null : h('button', { type: 'button', class: 'btn btn--primary btn--block', 'data-testid': 'add-trip', onClick: () => onAddTrip(selected) }, '이 날부터 일정 추가'));
}

/** 선택한 날에 나가는 받은 동기 목록: '별명 · 확정/계획'. 종류는 없다. */
export function peopleList(who) {
  if (!who.length) return null;
  return h('ul', { class: 'people-list', 'data-testid': 'people-list', 'aria-label': '받은 동기 일정' },
    who.map(({ entry, item }) => h('li', null,
      h('i', { class: `person-dot person-bar--c${entry.color}`, 'aria-hidden': 'true' }),
      h('span', null, `${entry.nickname} · ${statusLabel(item.confirmed)}`))));
}

export function tripCard(t, grantById, onOpenTrip, today, onOpenPlan = null) {
  const items = preparationItems(t.segments);
  const count = items.filter(i => t.preparation.includes(i.id)).length;
  const window = t.status === 'planned' ? applicationWindow(t.segments, today) : null;
  const start = minStart(t);
  const end = maxEnd(t);
  const leaveDays = t.segments.filter((s) => s.kind === 'leave').reduce((n, s) => n + inclusiveDays(s.start, s.end), 0);
  const parts = t.segments.map((s) => {
    const n = inclusiveDays(s.start, s.end);
    if (s.kind === 'leave') return `${grantById.get(s.grantId)?.label ?? '삭제된 휴가'} ${n}일`;
    return `${SEGMENT_KIND_LABELS[s.kind]}${n > 1 ? ` ${n}일` : ''}`;
  });
  return h('li', null,
    h('button', { type: 'button', class: `trip-card trip-card--${t.status}`, onClick: () => onOpenTrip(t.id) },
      h('span', { class: 'trip-card__top' },
        h('strong', { class: 'trip-card__title' }, t.title),
        h('span', { class: `chip chip--${t.status}` }, TRIP_STATUS_LABELS[t.status])),
      h('span', { class: 'trip-card__dates' }, formatRange(start, end)),
      h('span', { class: 'trip-card__parts' }, parts.join(' + '), leaveDays ? (t.status === 'cancelled' ? ' · 취소되어 차감 안 함' : ` · 휴가 ${leaveDays}일 차감`) : ''),
      t.status !== 'cancelled' ? h('span', { class: 'trip-card__preparation small', 'data-testid': 'trip-preparation-summary' },
        window ? h('span', null, `신청 기간: ${APPLICATION_PHASE_TEXT[window.phase]}`) : null,
        h('span', null, `출타 준비 ${count}/${items.length}`)) : null),
    onOpenPlan && t.status !== 'cancelled' ? h('button', { type: 'button', class: `trip-card__plan${t.plan ? ' is-written' : ''}`, 'data-testid': 'open-plan-card', onClick: () => onOpenPlan(t.id) },
      h('span', { class: 'trip-card__plan-label' }, planLabel(t)),
      h('span', { class: 'trip-card__plan-text' }, t.plan ? planSummaryText(t) : '쓰기'),
      h('span', { class: 'plan-strip__go', 'aria-hidden': 'true' }, '›')) : null);
}


/** 첫 실행 안내: 기록을 넣기 전에 브라우저·복원 경로부터 알려 준다 */
function welcome({ welcome: w, onHelp, onRestore }) {
  const safariTransfer = w.platform === 'ios' && !w.inApp && (w.standalone || w.safari);
  return h('section', { class: 'welcome', 'aria-labelledby': 'welcome-title', 'data-testid': 'welcome' },
    h('h2', { id: 'welcome-title', class: 'section-title' }, '처음이세요?'),
    w.inApp ? h('p', { class: 'notice' }, `${w.inApp} 안에서 열었습니다. 여기 입력한 기록은 Safari·Chrome으로 옮기면 보이지 않습니다. 먼저 메뉴에서 "다른 브라우저로 열기"를 눌러 주세요.`) : null,
    safariTransfer ? h('p', { class: 'notice' }, '아이폰·아이패드의 Safari와 홈 화면 앱은 기록이 따로 저장되며 자동으로 동기화되지 않습니다. Safari에서 쓴 기록은 백업 파일로 옮겨야 합니다. 아래 버튼에서 방법을 확인하세요.') : null,
    h('ol', { class: 'rules' },
      h('li', null, '아이폰은 Safari, 안드로이드는 Chrome으로 열고 홈 화면에 추가하세요.'),
      h('li', null, '같은 아이폰의 Safari나 다른 휴대폰에 기록이 있다면 새로 입력하기 전에 백업 파일로 복원하세요.'),
      h('li', null, '기존 기록이 없다면 "내 휴가" 탭에서 지금 남은 휴가를 입력하세요.')),
    h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'btn btn--ghost btn--small', onClick: onHelp }, '사용법 보기'),
      h('button', { type: 'button', class: 'btn btn--ghost btn--small', onClick: onRestore },
        safariTransfer ? (w.standalone ? 'Safari 기록 가져오기' : 'Safari 기록 옮기는 방법') : '백업에서 복원')));
}

/** 선택한 날의 복무 일정(진급·전역·성과제)과 성과제 일정 만들기 */
function serviceDetail(dayMarks, schedule, selected, onPerformanceTrip, trips, onOpenTrip) {
  const items = dayMarks.filter((mk) => !mk.lastPartial);
  const last = schedule?.lastPartial && schedule.lastPartial.end === selected ? schedule.lastPartial : null;
  if (!items.length && !last) return null;
  const perfButton = (label, perf, disabledReason) => {
    const existing = findPerformanceTrips(trips, perf);
    if (existing.length) return h('div', { class: 'svc-day__action' },
      existing.some(t => t.performanceSource == null) ? h('p', { class: 'small muted' }, '이 기간에 등록한 성과제 일정입니다.') : null,
      existing.map(t =>
      h('button', { type: 'button', class: 'btn btn--ghost btn--block', 'data-testid': 'perf-existing-trip', onClick: () => onOpenTrip(t.id) },
        existing.length === 1 ? '기존 성과제 일정 보기' : `일정 보기: ${t.title}`)));
    return h('div', { class: 'svc-day__action' },
    h('button', { type: 'button', class: 'btn btn--ghost btn--block', 'data-testid': 'perf-trip', disabled: Boolean(disabledReason),
      'aria-describedby': disabledReason ? 'perf-trip-why' : null, onClick: () => onPerformanceTrip?.(perf) }, label),
    disabledReason ? h('p', { id: 'perf-trip-why', class: 'muted small' }, disabledReason) : null);
  };
  return h('ul', { class: 'svc-day', 'aria-label': '복무 일정' },
    items.map((mk) => h('li', { class: `svc-day__item svc-day__item--${mk.kind}` },
      h('span', null, h('b', { class: `svc-mark svc-mark--${mk.kind}`, 'aria-hidden': 'true' }, mk.mark), mk.label),
      mk.perf ? perfButton('성과제외박 일정 추가', { n: mk.perf.n, start: mk.perf.date, days: mk.perf.days, sourceDate: mk.perf.date, legacyFrom: mk.perf.date, legacyThrough: schedule.performances[mk.perf.n] ? addDays(schedule.performances[mk.perf.n].date, -1) : schedule.discharge }, null) : null)),
    last ? h('li', { class: 'svc-day__item svc-day__item--perf' },
      h('span', null, h('b', { class: 'svc-mark svc-mark--perf', 'aria-hidden': 'true' }, '성'),
        `마지막 성과제 (${shortDate(last.start)}~${shortDate(last.end)}) · ${last.days === null ? '일수 확인 필요' : last.days === 0 ? '지급 없음' : `${last.days}일`}`),
      perfButton('성과제외박 일정 추가',
        { n: last.n, start: last.days ? addDays(last.end, 1 - last.days) : last.end, days: last.days, sourceDate: last.end, legacyFrom: last.start, legacyThrough: last.end },
        last.days === null ? '설정 → 내 복무 정보에서 일수를 확인해 입력하면 만들 수 있습니다.' : last.days === 0 ? '지급 없음으로 입력되어 있습니다.' : null)) : null);
}

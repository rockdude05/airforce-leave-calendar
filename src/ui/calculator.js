// 휴가 계산기 화면: 전역까지 쓸 수 있는 휴가 합계, 계산기 계획 목록, 1년 달력, 계산에 넣은 것.
import { h, fill, formatDate, formatRange, issueList, weekdayName } from './dom.js';
import { addDays, inclusiveDays, koreanDate, monthGrid, shiftMonth, weekday } from '../domain/dates.js';
import { CALC_SOURCES, CALC_SOURCE_LABELS, EXPECTED_KINDS, GRANT_KIND_LABELS, newId, planEnd } from '../domain/model.js';
import { bestParts, calculate, defaultSplit, performanceKnown, performanceLimit, planEditIssues, planSegments, spanCapacity } from '../domain/calculator.js';
import { isActiveTrip } from '../domain/balances.js';
import { LIMITS } from '../domain/validation.js';
import { OJT_GUIDANCE } from '../domain/ojt-guidance.js';
import { plainDot } from './service.js';
import { yearSection } from './year.js';

/** 화면에 늘어놓는 순서 */
const ROWS = ['regular', 'performance', 'other'];
const SHORT_LABELS = { regular: '정기', performance: '성과제', other: '포상·위로' };
const KIND_OF = { regular: 'leave', other: 'leave', performance: 'performance' };
const EXCLUDED = {
  past: ['지난 날짜', '시작일이 지나 계산에서 뺐습니다. 다녀왔으면 실제 일정으로 옮기고, 아니면 날짜를 고치거나 지우세요.'],
  real: ['실제 일정과 겹침', '같은 날짜에 실제 일정이 있어 계산에서 뺐습니다. 이미 옮긴 계획이면 지우세요.'],
  discharge: ['전역일 뒤', '전역일을 넘어 계산에서 뺐습니다. 날짜를 고쳐 주세요.'],
};
const LEAVE_LIMIT_DAYS = 15;

/** 내 휴가 / 휴가 계산기 전환 */
export function grantsModeSwitch(mode, onChange) {
  const item = (value, label) => h('button', { type: 'button', class: 'cal-mode__btn', 'data-testid': `grants-mode-${value}`, 'aria-pressed': mode === value ? 'true' : 'false', onClick: () => onChange(value) }, label);
  return h('div', { class: 'cal-mode cal-mode--wide', role: 'group', 'aria-label': '휴가 화면 전환' }, item('mine', '내 휴가'), item('calc', '휴가 계산기'));
}

const partsText = (plan) => plan.parts.map((p) => `${SHORT_LABELS[p.source]} ${p.days}일`).join(' + ');
function shortText({ source, days, from }) {
  return from ? `${CALC_SOURCE_LABELS[source]} ${days}일은 아직 생기지 않습니다 (${koreanDate(from)}부터)` : `${CALC_SOURCE_LABELS[source]} ${days}일이 모자랍니다`;
}
const sheetHead = (title, onClose) => h('header', { class: 'sheet__head' }, h('h2', null, title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': '닫기', onClick: onClose }, '✕'));
const errorsOf = (r) => [issueList(r.issues ?? []), r.error ? h('p', { class: 'form-error', role: 'alert' }, r.error) : null];

/** @param {HTMLElement} root */
export function renderCalculator(root, { state, today, month, modeSwitch, onEditService, onAddGrant, onOpenPlan, onNewPlan, onTransfer, onEditPerformance, onEditExpected, onYearShift, onYearToday }) {
  const title = h('h1', { class: 'view-title' }, '휴가 계산기');
  const calc = calculate(state, today);
  if (!calc) {
    fill(root, modeSwitch, title, h('section', { class: 'empty', 'data-testid': 'calc-need-service' },
      h('p', null, '전역까지 받을 수 있는 휴가를 모두 더해 미리 계획해 보는 화면입니다.'),
      h('p', { class: 'muted small' }, '입대일과 성과제 주기를 넣으면 전역일, 진급 정기휴가, 성과제 횟수를 계산합니다.'),
      h('button', { type: 'button', class: 'btn btn--primary btn--block', onClick: onEditService }, '입대일 입력')));
    return;
  }
  const drafts = calc.plans.filter((r) => !r.excluded).map((r) => ({ status: 'draft', segments: planSegments(r.plan).map((s) => ({ kind: KIND_OF[s.source], start: s.start, end: s.end })) }));
  fill(root, modeSwitch, title,
    h('div', { class: 'grp cols cols--calc' },
      h('div', { class: 'grp col' }, summarySection(calc, { onEditPerformance }), notices(calc, { onEditPerformance, onEditService, onAddGrant })),
      h('div', { class: 'grp col' }, plansSection(calc, { onOpenPlan, onNewPlan, onTransfer })),
      h('div', { class: 'grp col col--year' }, yearSection({ month, state, today, schedule: calc.schedule, plans: drafts, openHint: '이 달에 계획 넣기', onOpenMonth: onNewPlan, onYearShift, onYearToday }),
        h('p', { class: 'legend' },
          h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--kind band--leave band--draft', 'aria-hidden': 'true' }), '계산기 계획 (점선)'),
          h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--planned', 'aria-hidden': 'true' }), '실제 계획'),
          h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--completed', 'aria-hidden': 'true' }), '사용완료'),
          h('span', { class: 'legend__item' }, h('i', { class: 'swatch swatch--kind band--performance', 'aria-hidden': 'true' }), '성과제외박'))),
      h('div', { class: 'grp col' }, basisSection(state, calc, today, { onEditPerformance, onEditExpected, onEditService }))));
}

function summarySection(calc, { onEditPerformance }) {
  const cell = (label, value, cls = '') => h('div', { class: `totals__item ${cls}` }, h('span', null, label), h('strong', null, `${value}일`));
  const over = calc.pools.performance.over;
  const { unrecorded } = calc.performance;
  return h('section', { class: 'totals', 'aria-label': '휴가 계산 결과', 'data-testid': 'calc-summary' },
    h('div', { class: 'totals__item totals__item--main' }, h('span', null, '전역까지 더 쓸 수 있는 휴가'),
      h('strong', { 'data-testid': 'calc-free' }, `${calc.free}일`)),
    cell('등록·예상 휴가 합계', calc.total), cell('계산기 계획', calc.inPlans),
    calc.short ? h('p', { class: 'calc-short', role: 'status', 'data-testid': 'calc-short' }, `계산기 계획에서 ${calc.short}일이 모자랍니다`) : null,
    h('div', { class: 'calc-table-wrap' }, h('table', { class: 'calc-table' },
      h('caption', null, '전역까지의 휴가 일수 (남음 = 계획까지 뺀 뒤)'),
      h('thead', null, h('tr', null, ['종류', '합계', '사용', '실제 계획', '계산기', '남음'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, ROWS.map((s) => { const p = calc.pools[s]; return h('tr', { 'data-source': s }, h('th', { scope: 'row' }, SHORT_LABELS[s]), [p.total, p.used, p.planned, p.inPlans].map((n) => h('td', null, String(n))), h('td', { class: 'is-free' }, String(p.free))); })))),
    h('p', { class: 'muted small totals__note' }, '정기·포상은 앱에 넣기 전에 쓴 날이 합계에 없습니다.',
      unrecorded ? ` 성과제 사용에는 일정 기록이 없는 ${unrecorded}일이 들어 있습니다.` : '',
      over ? ` 실제 성과제 일정이 계산보다 ${over}일 많습니다.` : '',
      calc.free > calc.openDays ? ` 전역까지 비어 있는 날이 ${calc.openDays}일이라 남은 휴가를 다 쓸 수 없습니다.` : ''),
    // 표의 남음(전역까지)과 헷갈리지 않게 오늘 쓸 수 있는 일수를 따로 보인다. 어림 안내가 뜨면 거기에 같은 숫자와 단추가 있다
    calc.daysLeft && !needsEstimate(calc.performance) ? h('div', { class: 'calc-now', 'data-testid': 'calc-now' }, h('p', { class: 'small' }, '이 중 오늘 쓸 수 있는 성과제 ', h('b', null, `${calc.performance.now}일`)),
      h('button', { type: 'button', class: 'btn btn--ghost btn--small', 'aria-label': '오늘 쓸 수 있는 성과제 고치기', onClick: onEditPerformance }, '고치기')) : null);
}

/** 어림을 확인받을 것이 있는지 — 지난 성과제가 모두 일정 기록으로 설명되면 묻지 않는다 */
const needsEstimate = (p) => p.estimated && (p.unrecorded > 0 || p.now > 0);

function notices(calc, { onEditPerformance, onEditService, onAddGrant }) {
  const item = (testId, text, label, onClick) => h('div', { class: 'calc-notice', 'data-testid': testId }, h('p', { class: 'small' }, text), h('button', { type: 'button', class: 'btn btn--ghost btn--small', onClick }, label));
  const p = calc.performance;
  const list = [
    calc.daysLeft === 0 ? h('p', { class: 'notice' }, '전역일이 지났습니다. 날짜가 다르면 복무 정보를 고쳐 주세요.') : null,
    needsEstimate(p) ? item('calc-perf-estimate', `지금 쓸 수 있는 성과제를 ${p.now}일로 어림했습니다.${p.unrecorded ? ` 지난 성과제 중 일정 기록이 없는 ${p.unrecorded}일은 이미 쓴 것으로 셌습니다.` : ''} 실제와 다르면 고쳐 주세요.`, '일수 입력', onEditPerformance) : null,
    p.excess ? item('calc-perf-excess', `남은 성과제를 ${p.remaining + p.excess}일로 넣었지만 ${koreanDate(p.asOf)}까지 생긴 성과제가 ${p.known === p.limit ? '' : '많아야 '}${p.remaining}일이라 ${p.remaining}일로 계산했습니다.`, '일수 고치기', onEditPerformance) : null,
    p.conflict ? item('calc-perf-conflict', `다녀온 것으로 기록한 성과제가 넣은 남은 일수와 ${p.conflict}일 맞지 않습니다. 남은 일수나 일정 기록 중 하나를 고쳐 주세요.`, '일수 고치기', onEditPerformance) : null,
    p.partial === null ? item('calc-partial', '전역 직전 마지막 성과제는 일수를 몰라 뺐습니다. 부대에 확인해 복무 정보에 넣으면 더합니다.', '복무 정보', onEditService) : null,
    p.cut ? h('p', { class: 'notice', 'data-testid': 'calc-cut' }, `전역일에 걸려 쓸 수 없는 성과제 ${p.cut}일은 뺐습니다. 전역일을 확인해 주세요.`) : null,
    ...calc.missing.map((m) => item('calc-missing', `${m.rank} 정기휴가가 내 휴가에 없습니다. 남은 일수가 있으면 넣어 주세요.`, `${m.rank} 휴가 추가`, () => onAddGrant(m.kind))),
  ].filter(Boolean);
  return list.length ? h('section', { class: 'calc-notices', 'aria-label': '계산 전 확인할 것' }, list) : null;
}

function plansSection(calc, { onOpenPlan, onNewPlan, onTransfer }) {
  return h('section', { 'aria-labelledby': 'calc-plans-title' },
    h('div', { class: 'section-head' }, h('h2', { id: 'calc-plans-title', class: 'section-title' }, '계산기 계획'),
      calc.daysLeft ? h('button', { type: 'button', class: 'btn btn--primary btn--small', 'data-testid': 'calc-add', onClick: () => onNewPlan(null) }, '계획 넣기') : null),
    calc.plans.length ? h('ul', { class: 'calc-plans' }, calc.plans.map((r) => planItem(r, { onOpenPlan, onTransfer })))
      : h('p', { class: 'muted small' }, '아직 계획이 없습니다. 여기서 짠 계획은 실제 일정과 남은 휴가를 바꾸지 않습니다.'));
}

function planItem(r, { onOpenPlan, onTransfer }) {
  const [tag, why] = EXCLUDED[r.excluded] ?? [];
  const total = inclusiveDays(r.start, r.end);
  const year = r.start.slice(0, 4);
  return h('li', { class: `calc-plan${r.excluded ? ' is-excluded' : r.short.length ? ' is-short' : ''}`, 'data-testid': 'calc-plan' },
    h('button', { type: 'button', class: 'calc-plan__main', onClick: () => onOpenPlan(r.plan.id) },
      h('span', { class: 'calc-plan__top' }, h('strong', null, `${year}년 ${formatRange(r.start, r.end)}`), tag ? h('span', { class: 'chip chip--pending' }, tag) : null),
      h('span', { class: 'small' }, `${total}일 · ${partsText(r.plan)}`),
      why ? h('span', { class: 'small calc-plan__why' }, why) : r.short.map((s) => h('span', { class: 'small calc-plan__why' }, shortText(s)))),
    r.excluded === 'real' || r.excluded === 'discharge' ? null : h('button', { type: 'button', class: 'calc-plan__move', 'aria-label': `${formatRange(r.start, r.end)} 계획을 실제 일정으로 옮기기`, onClick: () => onTransfer(r.plan.id) }, '실제 일정으로 옮기기'));
}

function basisSection(state, calc, today, { onEditPerformance, onEditExpected, onEditService }) {
  const p = calc.performance;
  const row = (label, text, action) => h('li', { class: 'calc-basis__row' }, h('div', null, h('b', null, label), h('span', { class: 'small' }, text)), action);
  const btn = (label, name, testId, onClick) => h('button', { type: 'button', class: 'btn btn--ghost btn--small', 'aria-label': name, 'data-testid': testId, onClick }, label);
  const regular = calc.units.filter((u) => u.source === 'regular' && (u.free || u.used || u.planned || calc.plans.some((r) => r.days.some((d) => d.unit === u))));
  const others = calc.units.filter((u) => u.source === 'other' && u.origin === 'grant');
  const sumOf = (list) => list.reduce((n, u) => n + u.used + u.planned + u.free + calc.plans.reduce((k, r) => k + r.days.filter((d) => d.unit === u).length, 0), 0);
  const basis = p.before + p.carry + p.remaining + p.roundDays + (p.partial ?? 0);
  return h('section', { 'aria-labelledby': 'calc-basis-title' }, h('h2', { id: 'calc-basis-title', class: 'section-title' }, '계산에 넣은 휴가'),
    h('ul', { class: 'calc-basis' },
      row('정기', regular.length ? regular.map((u) => `${u.label} ${sumOf([u])}일${u.from > today ? ` (${plainDot(u.from)}부터)` : ''}`).join(' · ') : '없음'),
      row(`성과제${p.estimated ? ' (어림)' : ''}`, `${p.before ? `앞서 쓴 ${p.before}일 + ` : ''}${p.carry ? `지난 회차에서 남겨 둔 ${p.carry}일 + ` : ''}${plainDot(p.asOf)} 기준 ${p.remaining}일 + 그 뒤 ${p.rounds}회 ${p.roundDays}일${p.partial ? ` + 마지막 ${p.partial}일` : ''} = ${basis}일${basis > calc.pools.performance.total && !calc.daysLeft ? ` (쓰지 않고 전역해 사라진 ${basis - calc.pools.performance.total}일 포함)` : ''}`, btn('고치기', '지금 쓸 수 있는 성과제 고치기', 'calc-edit-perf', onEditPerformance)),
      row('받은 포상·위로 등', `${sumOf(others)}일 (내 휴가에 있는 것)`),
      state.calculator.expected.map((e) => row(`예상 ${GRANT_KIND_LABELS[e.kind]} ${e.days}일`, e.from ? `${plainDot(e.from)}부터${e.from <= today ? ' · 받을 날이 됐습니다' : ''}` : '받을 날짜 미정', btn('고치기', `예상 ${GRANT_KIND_LABELS[e.kind]} ${e.days}일 고치기`, 'calc-edit-expected', () => onEditExpected(e.id))))),
    h('button', { type: 'button', class: 'btn btn--ghost btn--block', 'data-testid': 'calc-add-expected', onClick: () => onEditExpected(null) }, '예상 포상·위로 추가'),
    h('p', { class: 'muted small' }, '성과제를 모아 쓰거나 나눠 쓰는 것, 휴가에 붙여 쓰는 것은 부대에 확인하세요. 전역일과 성과제 주기는 ', h('button', { type: 'button', class: 'link-btn', onClick: onEditService }, '복무 정보'), '에서 고칩니다.'));
}

/** 계획 넣기·고치기: 달력에서 시작일과 끝일을 누르고 종류별 일수를 나눈다 */
export function renderCalcPlanForm(root, { getState, today, plan, month: startMonth, onSave, onDelete, onOpenPlan, onClose }) {
  const id = plan?.id ?? newId('c');
  let discharge = calculate(getState(), today).schedule.discharge;
  let month = plan ? plan.start.slice(0, 7) : startMonth;
  let start = plan?.start ?? null;
  let end = plan ? planEnd(plan) : null;
  let counts = Object.fromEntries(CALC_SOURCES.map((s) => [s, plan?.parts.find((p) => p.source === s)?.days ?? 0]));
  /** 시작일만 누른 상태 — 다음에 누르는 날이 끝일이 된다 */
  let picking = false;
  let touched = false;
  let gap = '';
  /** 화면에 마지막으로 보여 준 배정 결과 — 다른 창이 기록을 바꿔 달라졌으면 저장하지 않고 다시 보여 준다 */
  let shown = '';
  const picker = h('div', { class: 'pick' });
  const detail = h('div', { class: 'pick-detail' });
  const out = h('div', { class: 'issue-box' });
  const others = () => getState().calculator.plans.filter((p) => p.id !== id);

  /** 고를 수 없는 이유. 고를 수 있으면 null */
  function blocked(d) {
    if (d < today) return '지난 날짜';
    if (d > discharge) return '전역일 뒤';
    if (getState().trips.some((t) => isActiveTrip(t) && t.segments.some((s) => s.start <= d && s.end >= d))) return '실제 일정';
    return others().some((p) => p.start <= d && planEnd(p) >= d) ? '다른 계획' : null;
  }
  /** 편집 중 다른 창이 복무 정보를 지우거나 전역일을 바꿨는지 */
  function ready() {
    const schedule = calculate(getState(), today)?.schedule;
    if (!schedule) { showError({ ok: false, issues: planEditIssues(getState(), { start: today, parts: [{ source: 'regular', days: 1 }] }, today) }); return false; }
    discharge = schedule.discharge;
    return true;
  }
  const split = () => { counts = defaultSplit(getState(), today, { id, start, end }); };

  function tap(d) {
    if (!ready()) return;
    touched = true; gap = ''; fill(out);
    if (picking && d >= start) {
      let clear = true;
      for (let x = start; x <= d; x = addDays(x, 1)) if (blocked(x)) { clear = false; break; }
      if (clear) { end = d; picking = false; } else { start = end = d; gap = '사이에 다른 일정이 있어 이 날부터 다시 고릅니다.'; }
    } else { start = end = d; picking = true; }
    split(); drawPicker(d); drawDetail();
  }

  function drawPicker(focus) {
    const [y, m] = month.split('-').map(Number);
    const nav = (delta, label, mark, off) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, 'data-nav': delta, disabled: off, onClick: () => { if (!ready()) return; month = shiftMonth(month, delta); drawPicker(`nav${delta}`); } }, mark);
    const here = others().filter((p) => p.start.slice(0, 7) <= month && planEnd(p).slice(0, 7) >= month);
    fill(picker,
      h('div', { class: 'pick__head' }, nav(-1, '이전 달', '‹', month <= today.slice(0, 7)), h('strong', { 'aria-live': 'polite' }, `${y}년 ${m}월`), nav(1, '다음 달', '›', month >= discharge.slice(0, 7))),
      h('div', { class: 'pick__grid', role: 'group', 'aria-label': `${y}년 ${m}월 날짜 고르기` },
        [0, 1, 2, 3, 4, 5, 6].map((i) => h('span', { class: 'pick__wd', 'aria-hidden': 'true' }, weekdayName(i))),
        monthGrid(month).map((c) => {
          if (!c.inMonth) return h('span', null);
          const why = blocked(c.date);
          const on = start !== null && c.date >= start && c.date <= end;
          const wd = weekday(c.date);
          const cls = ['pick__day', on ? 'is-on' : '', on && c.date === start ? 'is-start' : '', on && c.date === end ? 'is-end' : '', why === '실제 일정' || why === '다른 계획' ? 'is-taken' : '', wd === 0 ? 'is-sun' : wd === 6 ? 'is-sat' : ''].filter(Boolean).join(' ');
          return h('button', { type: 'button', class: cls, 'data-pick': c.date, disabled: Boolean(why), 'aria-pressed': on ? 'true' : 'false', 'aria-label': `${formatDate(c.date)}${why ? `, ${why}` : ''}`, onClick: () => tap(c.date) }, String(Number(c.date.slice(8))));
        })),
      here.length ? h('p', { class: 'small pick__here' }, '이 달의 다른 계획: ', here.map((p) => h('button', { type: 'button', class: 'link-btn', onClick: () => onOpenPlan(p.id) }, `${plainDot(p.start)} (${partsText(p)})`))) : null);
    if (focus) (picker.querySelector(`[data-pick="${focus}"]`) ?? picker.querySelector(`[data-nav="${String(focus).replace('nav', '')}"]:not(:disabled)`) ?? picker.querySelector('[data-nav]:not(:disabled)'))?.focus({ preventScroll: true });
  }

  /** 한쪽을 하루 늘리거나 줄이면 다른 쪽이 하루 맞춰진다 — 합은 언제나 고른 기간과 같다 */
  function shift(source, delta) {
    if (!ready()) return;
    const rest = CALC_SOURCES.filter((s) => s !== source);
    const can = spanCapacity(getState(), today, { id, start, end });
    const spare = (s) => can[s] - counts[s];
    const partner = delta > 0 ? rest.filter((s) => counts[s] > 0).sort((a, b) => spare(a) - spare(b))[0] : rest.sort((a, b) => spare(b) - spare(a))[0];
    counts = { ...counts, [source]: counts[source] + delta, [partner]: counts[partner] - delta };
    touched = true; fill(out); drawDetail(`${source}${delta}`);
  }

  /** 지금 기록으로 계산한 계획과 그 결과. key가 같으면 화면에 보인 내용과 같다 */
  function current() {
    const next = { id, start, parts: bestParts(getState(), today, { id, start, counts }) };
    const calc = calculate(getState(), today, [...others(), next]);
    const row = calc.plans.find((r) => r.plan === next);
    const can = spanCapacity(getState(), today, { id, start, end });
    // 저장하면 다른 계획에서 새로 모자라게 되는 날 수 (고칠 때는 지금 저장된 상태와 비교)
    const own = (r) => r?.short.reduce((n, x) => n + x.days, 0) ?? 0;
    const saved = calculate(getState(), today);
    const hurt = calc.plans.reduce((n, r) => n + (r === row ? 0 : Math.max(0, own(r) - own(saved.plans.find((x) => x.plan.id === r.plan.id)))), 0);
    return { next, calc, row, can, hurt, key: JSON.stringify([next, can, hurt, calc.free, calc.short, row.short, row.excluded]) };
  }

  function drawDetail(focus) {
    save.disabled = start === null;
    if (start === null) { fill(detail, h('p', { class: 'muted small' }, '나갈 날과 돌아올 날을 차례로 누르세요.')); return; }
    const total = inclusiveDays(start, end);
    const { next, calc, row, can, hurt, key } = current();
    shown = key;
    const leaveDays = counts.regular + counts.other;
    const step = (s, delta, mark, label, off) => h('button', { type: 'button', class: 'step-btn', 'data-step': `${s}${delta}`, 'aria-label': `${SHORT_LABELS[s]} 하루 ${label}`, disabled: off, onClick: () => shift(s, delta) }, mark);
    fill(detail,
      h('p', { class: 'pick-detail__range', 'aria-live': 'polite', 'data-testid': 'calc-range' }, h('strong', null, `${formatRange(start, end)} · ${total}일`), picking ? h('span', { class: 'muted small' }, ' 돌아올 날을 누르세요 (하루면 그대로)') : null),
      gap ? h('p', { class: 'small calc-plan__why', role: 'status' }, gap) : null,
      h('ul', { class: 'calc-steps' }, ROWS.map((s) => h('li', { 'data-source': s },
        h('span', null, h('b', null, SHORT_LABELS[s]), h('small', null, `이 기간에 ${can[s]}일까지`)),
        h('span', { class: 'calc-steps__ctl' }, step(s, -1, '−', '줄이기', counts[s] === 0), h('output', null, `${counts[s]}일`), step(s, 1, '+', '늘리기', counts[s] === total))))),
      next.parts.length > 1 ? h('p', { class: 'small', 'data-testid': 'calc-order' }, h('b', null, '순서 '), planSegments(next).map((x) => `${SHORT_LABELS[x.source]} ${plainDot(x.start).slice(5)}${x.days > 1 ? `~${plainDot(x.end).slice(5)}` : ''}`).join(' → ')) : null,
      row.short.map((x) => h('p', { class: 'small calc-plan__why' }, shortText(x), '. 그대로 저장할 수는 있습니다.')),
      hurt > 0 ? h('p', { class: 'small calc-plan__why', 'data-testid': 'calc-hurt' }, `저장하면 다른 계산기 계획에서 ${hurt}일이 모자라게 됩니다.`) : null,
      leaveDays > LEAVE_LIMIT_DAYS ? h('p', { class: 'small muted', 'data-testid': 'calc-leave-limit' }, OJT_GUIDANCE.find((n) => n.id === 'leave-limit').text) : null,
      h('p', { class: 'small', 'data-testid': 'calc-after' }, `저장하면 전역까지 더 쓸 수 있는 휴가 `, h('b', null, `${calc.free}일`)));
    if (focus) (detail.querySelector(`[data-step="${focus}"]:not(:disabled)`) ?? detail.querySelector(`[data-step^="${focus.replace(/-?1$/, '')}"]:not(:disabled)`))?.focus({ preventScroll: true });
  }

  const showError = (r) => { if (!r.ok) { fill(out, errorsOf(r)); out.scrollIntoView({ block: 'nearest' }); } };
  const save = h('button', { type: 'button', class: 'btn btn--primary', 'data-testid': 'calc-save', onClick: () => {
    if (!ready()) return;
    const { next, key } = current();
    if (key !== shown) { drawPicker(); drawDetail(); showError({ ok: false, error: '그사이 다른 창에서 기록이 바뀌어 계산 결과가 달라졌습니다. 내용을 확인하고 다시 저장해 주세요.' }); return; }
    const issues = planEditIssues(getState(), next, today);
    if (issues.length) { showError({ ok: false, issues }); drawPicker(); return; }
    showError(onSave(next));
  } }, plan ? '변경 저장' : '계획 저장');
  fill(root, sheetHead(plan ? '계산기 계획 고치기' : '계산기 계획 넣기', onClose),
    h('div', { class: 'sheet__body' }, picker, detail, out,
      h('div', { class: 'sheet__actions' }, save, h('button', { type: 'button', class: 'btn btn--ghost', onClick: onClose }, '닫기')),
      plan ? h('div', { class: 'quick-actions' }, h('button', { type: 'button', class: 'btn btn--danger-quiet', 'data-testid': 'calc-delete', onClick: () => showError(onDelete(id)) }, '이 계획 지우기')) : null));
  drawPicker(); drawDetail();
  return { isDirty: () => touched };
}

function numberForm(root, { title, body, saveLabel = '저장', testId, onSubmit, onClose, extra = null }) {
  const out = h('div', { class: 'issue-box' });
  const show = (r) => { if (!r.ok) fill(out, errorsOf(r)); };
  fill(root, sheetHead(title, onClose), h('form', { class: 'sheet__body', novalidate: true, onSubmit: (e) => { e.preventDefault(); show(onSubmit()); } }, body, out,
    h('div', { class: 'sheet__actions' }, h('button', { type: 'submit', class: 'btn btn--primary', 'data-testid': testId }, saveLabel), h('button', { type: 'button', class: 'btn btn--ghost', onClick: onClose }, '닫기')),
    extra?.(show)));
}
const toNumber = (v) => (String(v).trim() === '' ? NaN : Number(v));

/** 지금 쓸 수 있는 성과제 일수 (기준일 = 오늘 아침) */
export function renderPerformanceForm(root, { state, calc, today, saved, onSave, onClose }) {
  const p = calc.performance;
  const limit = performanceLimit(state, today);
  const known = performanceKnown(state, today);
  /** 넣은 값이 다녀온 기록과 맞지 않으면 저장 전에 보여 준다 */
  const check = h('p', { class: 'small calc-plan__why', role: 'status', 'data-testid': 'calc-perf-check' });
  const showCheck = () => {
    const n = toNumber(value);
    const c = Number.isInteger(n) && n >= 0 && n <= limit ? calculate({ ...state, calculator: { ...state.calculator, performance: { asOf: today, remaining: n } } }, today).performance : null;
    check.textContent = c?.conflict ? `어제까지 다녀온 것으로 기록한 성과제가 ${c.before + c.conflict}일인데, 이대로면 ${c.before}일만 쓴 것이 됩니다. 남은 일수를 다시 확인해 주세요.` : '';
  };
  const last = calc.schedule.lastPartial;
  // 기준일이 지난 값은 오늘 남은 일수가 아니다. 채워 두면 그대로 저장해 그 뒤에 생긴 성과제가 쓴 것으로 바뀐다
  const pristine = saved?.asOf === today ? String(saved.remaining) : '';
  let value = pristine;
  numberForm(root, {
    title: '지금 쓸 수 있는 성과제', testId: 'calc-save-perf', onClose,
    body: [h('p', { class: 'small' }, `오늘(${formatDate(today)}) 아침 기준으로 아직 쓰지 않은 성과제 일수를 넣으세요. 오늘 생긴 성과제와 오늘 쓴 날은 포함하고, 어제까지 다녀온 날은 뺍니다. 오늘 뒤에 생기는 성과제는 앱이 더합니다. ${known === limit ? `오늘까지 생긴 성과제는 모두 ${limit}일입니다.` : `오늘까지 생긴 것이 확인된 성과제는 ${known}일이고, 마지막 회차 일수는 복무 정보에 없습니다.`}`),
      h('div', { class: 'field' }, h('label', { for: 'c-perf' }, '남은 성과제 일수'), h('input', { id: 'c-perf', type: 'number', inputmode: 'numeric', min: 0, max: limit, step: 1, value, placeholder: String(p.morning), 'aria-describedby': 'c-perf-help', onInput: (e) => { value = e.target.value; showCheck(); } }),
        h('p', { class: 'muted small', id: 'c-perf-help' }, '앞으로 갈 일정에 잡아 둔 날은 빼지 말고 넣으세요. 예: 3일이 있고 다음 주에 2일을 쓸 예정이면 3. 잡아 둔 일정은 앱이 따로 뺍니다.')), check,
      saved ? h('p', { class: 'muted small' }, saved.asOf === today ? `오늘 아침 ${saved.remaining}일로 넣어 두었습니다.` : `지난 입력은 ${koreanDate(saved.asOf)} 아침 ${saved.remaining}일입니다. 그 뒤 생긴 성과제와 일정을 더하고 빼면 오늘 아침 기준 ${p.morning}일입니다. 맞으면 고치지 않아도 됩니다.`) : null,
      last && last.start > today ? (p.partial ? h('p', { class: 'muted small' }, `전역 직전 마지막 성과제 ${p.partial}일은 따로 더하므로 여기에 넣지 마세요.`) : null)
        : last ? h('p', { class: 'muted small', 'data-testid': 'calc-perf-last' }, '전역 직전 마지막 성과제도 아직 쓰지 않았다면 포함해서 넣으세요.') : null],
    onSubmit: () => onSave({ asOf: today, remaining: toNumber(value) }),
    extra: saved ? (show) => h('div', { class: 'quick-actions' }, h('button', { type: 'button', class: 'btn btn--quiet', onClick: () => show(onSave(null)) }, '지우고 앱이 어림하게 하기')) : null,
  });
  return { isDirty: () => value !== pristine };
}

/** 아직 받지 않은 포상·위로 */
export function renderExpectedForm(root, { expected, onSave, onReceived, onDelete, onClose }) {
  const draft = expected ? { ...expected } : { id: newId('x'), kind: 'reward', days: '', from: null };
  const pristine = JSON.stringify(draft);
  numberForm(root, {
    title: expected ? '예상 휴가 고치기' : '예상 휴가 추가', testId: 'calc-save-expected', onClose,
    body: [h('p', { class: 'small' }, '아직 받지 않았지만 받을 것 같은 휴가를 넣으세요. 이미 내 휴가에 있는 휴가와 가점으로 바뀐 포상은 넣지 않습니다.'),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { for: 'c-kind' }, '종류'), h('select', { id: 'c-kind', onChange: (e) => { draft.kind = e.target.value; } }, EXPECTED_KINDS.map((k) => h('option', { value: k, selected: k === draft.kind }, GRANT_KIND_LABELS[k])))),
        h('div', { class: 'field' }, h('label', { for: 'c-days' }, '일수'), h('input', { id: 'c-days', type: 'number', inputmode: 'numeric', min: 1, max: LIMITS.amount, step: 1, value: draft.days, onInput: (e) => { draft.days = e.target.value === '' ? '' : Number(e.target.value); } }))),
      h('div', { class: 'field' }, h('label', { for: 'c-from' }, '받을 날짜 (선택)'), h('input', { id: 'c-from', type: 'date', value: draft.from ?? '', onInput: (e) => { draft.from = e.target.value || null; } }),
        h('p', { class: 'muted small' }, '비워 두면 언제든 쓸 수 있는 것으로 계산합니다.'))],
    onSubmit: () => onSave({ ...draft, days: toNumber(draft.days) }),
    extra: expected ? (show) => h('div', { class: 'quick-actions' },
      h('button', { type: 'button', class: 'btn btn--ghost btn--block', 'data-testid': 'calc-received', onClick: () => onReceived(expected.id) }, '받았어요 — 내 휴가에 추가'),
      h('button', { type: 'button', class: 'btn btn--danger-quiet', 'data-testid': 'calc-delete-expected', onClick: () => show(onDelete(expected.id)) }, '지우기 (이미 내 휴가에 넣었거나 못 받게 됐을 때)')) : null,
  });
  return { isDirty: () => JSON.stringify(draft) !== pristine };
}

/** 실제 일정으로 옮기기 전 확인 */
export function renderTransferConfirm(root, { preview, notice = null, onConfirm, onEdit, onClose }) {
  const out = h('div', { class: 'issue-box' });
  const blocked = preview.reasons.length > 0 || preview.issues.some((i) => i.severity === 'error');
  const warned = preview.issues.some((i) => i.severity === 'warning');
  const go = h('button', { type: 'button', class: 'btn btn--primary', disabled: warned, 'data-testid': 'calc-confirm-transfer', onClick: () => { const r = onConfirm(); if (!r.ok) fill(out, errorsOf(r)); } }, '실제 일정으로 옮기기');
  fill(root, sheetHead('실제 일정으로 옮기기', onClose), h('div', { class: 'sheet__body' },
    notice ? h('p', { class: 'notice', role: 'alert' }, notice) : null,
    h('p', { class: 'pick-detail__range' }, h('strong', null, `${formatRange(preview.start, preview.end)} · ${preview.days}일`)),
    preview.reasons.length ? h('ul', { class: 'issues', 'data-testid': 'calc-transfer-reasons' }, preview.reasons.map((t) => h('li', { class: 'issue issue--warning' }, h('span', { class: 'issue__tag' }, '옮길 수 없음'), h('span', { class: 'issue__msg' }, t))))
      : [h('p', { class: 'small' }, '달력에 계획 일정으로 들어가고 아래 휴가에서 빠집니다.'),
        h('ul', { class: 'calc-takes', 'data-testid': 'calc-takes' }, preview.takes.map((t) => h('li', null, h('span', null, t.label), h('b', null, `${t.days}일`))))],
    issueList(preview.issues),
    !blocked && warned ? h('label', { class: 'choice choice--confirm' }, h('input', { type: 'checkbox', 'data-testid': 'calc-transfer-understood', onChange: (e) => { go.disabled = !e.target.checked; } }), h('span', null, '확인 필요 내용을 읽었습니다')) : null,
    out,
    h('div', { class: 'sheet__actions' }, blocked ? h('button', { type: 'button', class: 'btn btn--primary', onClick: onEdit }, '계획 고치기') : go, h('button', { type: 'button', class: 'btn btn--ghost', onClick: onClose }, '닫기'))));
  return null;
}

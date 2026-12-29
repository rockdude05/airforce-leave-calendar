// 휴가 계산기: 전역까지 쓸 수 있는 휴가를 모두 모아 계획을 배정해 본다. 순수 함수 — 저장하지 않는다.
// 공급은 '몫'(unit: 일수 + 쓸 수 있는 기간), 수요는 하루 단위다. 설계: docs/superpowers/specs/2026-12-25-leave-calculator-design.md
import { addDays, inclusiveDays, koreanDate } from './dates.js';
import { CALC_SOURCES, CALC_SOURCE_LABELS, GRANT_KIND_LABELS, emptyTransport, planDays, planEnd } from './model.js';
import { grantWindow, isActiveTrip, allocationByGrant } from './balances.js';
import { computeSchedule, LAST_PERFORMANCE_MAX, PERFORMANCE_DAYS, PERFORMANCE_TOTAL } from './service.js';
import { planPromotionGrants } from './promotion.js';
import { validateTrip } from './validation.js';

const FIRST_DAY = '0001-01-01';
const sourceOfKind = (kind) => (kind.startsWith('regular') ? 'regular' : 'other');
const min = (a, b) => (a < b ? a : b);
const max = (a, b) => (a > b ? a : b);

const problem = (code, message) => [{ code, message, severity: 'error' }];

/** [{source, date}] — 계획을 하루씩 펼친다 */
function planDates(plan) {
  let i = 0;
  return plan.parts.flatMap(({ source, days }) => Array.from({ length: days }, () => ({ source, date: addDays(plan.start, i++) })));
}

/** 이어지는 종류 구간: [{source, start, end, days}] */
export function planSegments(plan) {
  let start = plan.start;
  return plan.parts.map(({ source, days }) => {
    const seg = { source, start, end: addDays(start, days - 1), days };
    start = addDays(start, days);
    return seg;
  });
}

/** 지급 건 → 몫. 실제 일정에 배정된 날은 먼저 빼고, 남은 몫 중 만료됐거나 전역 뒤인 것은 쓸 수 없다. */
function grantUnits(state, { today, discharge }) {
  const alloc = allocationByGrant(state.trips);
  return state.grants.map((g) => {
    const w = grantWindow(g);
    const { used = 0, planned = 0 } = alloc[g.id] ?? {};
    const to = w.end ? min(w.end, discharge) : discharge;
    return { id: g.id, origin: 'grant', source: sourceOfKind(g.kind), label: g.label, from: w.start, to, used, planned, free: w.start <= to && to >= today ? g.amount - used - planned : 0 };
  });
}

/** 전역일에 걸려 잘린 뒤의 회차들과 마지막 덜 찬 회차 */
function performanceRounds({ performances, lastPartial, discharge }) {
  const rounds = performances.map((p) => ({ date: p.date, days: Math.min(p.days, inclusiveDays(p.date, discharge)), cut: Math.max(0, p.days - inclusiveDays(p.date, discharge)) }));
  const last = lastPartial && { start: lastPartial.start, end: lastPartial.end, days: lastPartial.days && Math.min(lastPartial.days, inclusiveDays(lastPartial.start, discharge)) };
  return { rounds, last };
}

/** 그날까지 생긴 성과제. days: 아는 만큼, limit: 남은 일수로 넣을 수 있는 최대(마지막 회차 일수를 모르면 그 기간에 받을 수 있는 최대까지, 총 43일 안에서) */
function performanceGiven({ rounds, last }, date) {
  const full = rounds.reduce((n, r) => n + (r.date <= date ? r.days : 0), 0);
  if (!last || last.start > date) return { days: full, limit: full };
  return last.days === null ? { days: full, limit: Math.max(full, Math.min(PERFORMANCE_TOTAL, full + Math.min(LAST_PERFORMANCE_MAX, inclusiveDays(last.start, last.end)))) } : { days: full + last.days, limit: full + last.days };
}

/** 지금 쓸 수 있는 성과제로 넣을 수 있는 최대 일수 */
export const performanceLimit = (state, date) => performanceGiven(performanceRounds(computeSchedule(state.service, date)), date).limit;
/** 그날까지 생긴 것이 확인된 성과제 일수 (일수를 모르는 마지막 회차는 뺀다) */
export const performanceKnown = (state, date) => performanceGiven(performanceRounds(computeSchedule(state.service, date)), date).days;

/** 남은 일수를 저장할 때만 하는 검사 — 저장된 기록의 불변식이 아니다(복무 날짜를 고치면 달라진다) */
export function performanceIssues(state, performance) {
  if (!performance || !state.service) return [];
  const limit = performanceLimit(state, performance.asOf);
  return performance.remaining <= limit ? [] : problem('CALC_PERFORMANCE_LIMIT', `${koreanDate(performance.asOf)}까지 생긴 성과제는 ${performanceKnown(state, performance.asOf) === limit ? '모두' : '많아야'} ${limit}일입니다. 그중 아직 쓰지 않은 일수만 넣으세요. 앞으로 생길 성과제는 앱이 더합니다.`);
}

/**
 * 성과제 몫. 총 43일 = 이미 쓴 날 + 기준일의 잔량 + 기준일 뒤에 생기는 회차.
 * 기준을 넣지 않았으면 가장 최근 회차가 생긴 날로 어림한다: 그 전 회차(old)는 기록된 일정이 쓴 만큼만 배정하고, 남은 몫은 기록 없이 이미 쓴 것으로 본다.
 */
function performanceUnits(state, schedule, today) {
  const { discharge } = schedule;
  const all = performanceRounds(schedule);
  const { rounds, last } = all;
  const latest = rounds.filter((r) => r.date <= today).at(-1) ?? null;
  const set = state.calculator.performance;
  const given = set && performanceGiven(all, set.asOf);
  const base = set ? { asOf: set.asOf, remaining: Math.min(set.remaining, given.limit) } : latest ? { asOf: latest.date, remaining: latest.days } : { asOf: today, remaining: 0 };
  const unit = (id, from, days, sourceDate, old = false) => ({ id, origin: 'performance', source: 'performance', label: CALC_SOURCE_LABELS.performance, from, to: discharge, used: 0, planned: 0, ahead: 0, late: 0, unlinked: 0, free: days, sourceDate, old });
  const later = rounds.filter((r) => r.date > base.asOf);
  const cut = rounds.reduce((n, r) => n + (r.date > base.asOf || (!set && r.date === base.asOf) ? r.cut : 0), 0);
  const old = set ? [] : rounds.filter((r) => r.date < base.asOf);
  const units = [...old.map((r) => unit(`round-${r.date}`, r.date, r.days, r.date, true)), unit('base', base.asOf, base.remaining, set ? null : latest?.date ?? null), ...later.map((r) => unit(`round-${r.date}`, r.date, r.days, r.date))];
  // 마지막 덜 찬 회차가 이미 시작된 뒤에 넣은 기준 잔량에는 그 몫도 들어 있다 — 다시 더하지 않는다
  const partialLater = last !== null && (!set || last.start > base.asOf);
  if (partialLater && last.days) units.push(unit('last', last.start, last.days, last.end));
  const info = { ...base, cut, estimated: !set && latest !== null, rounds: later.length, roundDays: later.reduce((n, r) => n + r.days, 0), partial: partialLater ? last.days : 0,
    before: set ? Math.max(0, given.days - base.remaining) : 0, excess: set ? set.remaining - base.remaining : 0, limit: given?.limit ?? 0, known: given?.days ?? 0 };
  return { units, info };
}

/**
 * 실제 성과제 일정을 하루씩 뺀다. 어제까지의 날을 오늘·앞으로의 날보다 먼저(오늘 일정이나 계획을 넣어도 오늘 아침의 잔량이 달라지지 않는다), 그 안에서는 다녀온 일정부터(공급을 넘겨도 '사용'에서 빠지지 않는다).
 * 회차가 연결된 일정은 (그 날 이미 생긴) 그 회차를 먼저 쓴다. byLink가 false면 지난 회차(old) 연결만 지킨다 — 계획은 그 몫을 쓸 수 없어 지켜도 모자라지 않고, 풀면 남겨 둔 날이 사라진다.
 * 나머지는 계획 배정과 같이 그 날까지 생긴 몫 중 늦게 생긴 것부터, 없으면 다음에 생길 몫을 당겨 쓴 것으로 본다.
 * 어림할 때의 지난 회차(old)는 다녀온 날과 그 회차를 직접 이은 계획만 쓴다 — 앞으로 갈 계획은 지난 회차가 남아 있다는 근거가 아니다. @returns 공급보다 더 쓴 날 수
 */
function takeRealPerformance(trips, units, from, today, byLink) {
  const days = trips.filter(isActiveTrip).flatMap((t) => t.segments.filter((s) => s.kind === 'performance' && s.end >= from)
    .flatMap((s) => { const start = max(s.start, from); return Array.from({ length: inclusiveDays(start, s.end) }, (_, i) => ({ date: addDays(start, i), key: t.status === 'completed' ? 'used' : 'planned', source: t.performanceSource })); }))
    .map((d) => ({ ...d, ahead: d.key === 'planned' && d.date >= today, link: byLink || units.some((u) => u.old && u.sourceDate === d.source) ? d.source : null }));
  let over = 0;
  for (const { date, key, link, source, ahead } of days.sort((a, b) => (a.date >= today) - (b.date >= today) || (a.key === 'planned') - (b.key === 'planned') || (a.link === null) - (b.link === null) || (a.date < b.date ? -1 : 1))) {
    const usable = (x) => x.free > 0 && !(x.old && ahead);
    const u = (link && units.find((x) => x.free > 0 && x.from <= date && x.sourceDate === link)) ?? units.findLast((x) => usable(x) && x.from <= date) ?? units.find(usable);
    if (u) { u.free -= 1; u[key] += 1; if (ahead) u.ahead += 1; if (key === 'used' && date >= today) u.late += 1; if (source === null && !ahead) u.unlinked += 1; } else over += 1;
  }
  return over;
}

/**
 * 기준일 전에 이미 쓴 날을 사용으로 센다. before: 앞서 쓴 날, carry: 지난 회차에서 앞으로 갈 계획에 남겨 둔 날, unrecorded: 앞서 쓴 날 중 일정 기록이 없는 날,
 * conflict: 다녀온 기록이 넣은 잔량보다 많은 날(기록과 입력 중 하나가 틀렸다). @returns 기준 잔량 밖의 사용 일수
 */
function settlePastPerformance(state, units, info) {
  if (state.calculator.performance) {
    const recorded = (trips) => trips.flatMap((t) => t.segments).filter((s) => s.kind === 'performance' && s.start < info.asOf)
      .reduce((n, s) => n + inclusiveDays(s.start, min(s.end, addDays(info.asOf, -1))), 0);
    // 마지막 회차 일수를 모르면 다녀온 기록이 확인된 일수를 넘어도 그 회차를 쓴 것일 수 있다 — 생길 수 있는 최대를 넘을 때만 맞지 않는 것으로 본다
    const done = recorded(state.trips.filter((t) => t.status === 'completed'));
    const room = info.limit - info.remaining;
    info.before = Math.max(info.before, Math.min(done, room));
    info.unrecorded = Math.max(0, info.before - recorded(state.trips.filter(isActiveTrip)));
    info.conflict = Math.max(0, done - room);
    info.carry = 0;
    return info.before;
  }
  let left = 0;
  for (const u of units) if (u.old) { left += u.free; u.free = 0; }
  info.unrecorded = left;
  info.carry = units.reduce((n, u) => n + (u.old ? u.ahead : 0), 0);
  info.before = left + units.reduce((n, u) => n + (u.old ? u.used + u.planned - u.ahead : 0), 0);
  info.conflict = 0;
  return left;
}

const ORIGIN_ORDER = { grant: 0, performance: 0, promotion: 1, expected: 2 };
/**
 * 그 날 쓸 수 있는 몫 중 끝나는 날이 가장 빠른 것 — 종류별 날짜가 정해져 있으면 배정되는 날 수가 최대가 된다.
 * 같으면 보유 휴가 먼저, 그다음 늦게 생긴 것 먼저: 일찍 생긴 휴가를 남겨야 더 이른 날짜의 새 계획에 쓸 수 있다.
 */
function pickUnit(units, source, date) {
  let best = null;
  for (const u of units) {
    if (u.source !== source || u.free <= 0 || u.from > date || u.to < date) continue;
    if (!best || u.to < best.to || (u.to === best.to && (ORIGIN_ORDER[u.origin] - ORIGIN_ORDER[best.origin] || (u.from > best.from ? -1 : 1)) < 0)) best = u;
  }
  return best;
}

/** 차감하지 않는 계획의 사유 */
function exclusion(plan, state, { today, discharge }) {
  const end = planEnd(plan);
  if (plan.start < today) return 'past';
  if (end > discharge) return 'discharge';
  return overlapsTrip(state, plan.start, end) ? 'real' : null;
}
const overlapsTrip = (state, start, end) => state.trips.some((t) => isActiveTrip(t) && t.segments.some((s) => s.start <= end && s.end >= start));

/**
 * 합계 = 사용 + 실제 계획 + 계산기 계획(배정된 날) + 남음. 배정하지 못한 날(short)과 공급보다 더 쓴 성과제(over)는 따로 센다.
 * include: 지난 날짜여도 배정해 볼 계획 id (실제 일정으로 옮길 때). 지금은 만료됐어도 그 날짜에 쓸 수 있던 휴가까지 보므로 이때의 합계는 화면에 쓰지 않는다.
 * 복무 정보가 없으면 null — 성과제와 전역일을 모르는 채 숫자를 내지 않는다.
 */
export function calculate(state, today, plans = state.calculator.plans, { include = null } = {}) {
  if (!state.service) return null;
  // 옮긴 일정은 저장된 회차를 그대로 쓰게 해야 남은 계획의 배정이 바뀌지 않는다. 그래서 모자라면 연결은 표시일 뿐이므로 (지난 회차 연결만 두고) 풀고 다시 배정한다.
  const linked = assign(state, today, plans, include, true);
  if (!linked.short && !linked.pools.performance.over) return linked;
  const free = assign(state, today, plans, include, false);
  return free.short + free.pools.performance.over < linked.short + linked.pools.performance.over ? free : linked;
}

function assign(state, today, plans, include, byLink) {
  const schedule = computeSchedule(state.service, today);
  const { discharge } = schedule;
  const { units: perfUnits, info } = performanceUnits(state, schedule, today);
  const over = takeRealPerformance(state.trips, perfUnits, state.calculator.performance ? info.asOf : FIRST_DAY, today, byLink);
  const past = settlePastPerformance(state, perfUnits, info);
  // now: 오늘까지 생긴 것 중 남은 성과제 — 앞으로 갈 실제 일정은 아직 쓰지 않은 것이므로 더한다(이미 지난 계획은 빼고). 전역한 뒤에는 남은 휴가를 쓸 수 없다
  const discharged = today > discharge && include === null;
  if (discharged) for (const u of perfUnits) u.free = 0;
  info.now = today > discharge ? 0 : perfUnits.reduce((n, u) => n + (u.from <= today ? u.free + u.ahead : 0), 0);
  // morning: 오늘 아침 기준의 같은 숫자 — 오늘 다녀온 것으로 표시한 날을 더한다. 직접 넣는 잔량과 기준이 같다
  info.morning = today > discharge ? 0 : info.now + perfUnits.reduce((n, u) => n + (u.from <= today ? u.late : 0), 0);
  const promo = planPromotionGrants(state, state.service, { today, newId: (p) => `${p}-calc` }).rows;
  const usable = (u) => ({ ...u, used: 0, planned: 0, free: u.from <= discharge && !discharged ? u.free : 0 });
  const units = [
    ...grantUnits(state, { today: include === null ? today : FIRST_DAY, discharge }), ...perfUnits,
    ...promo.filter((r) => r.action === 'add').map((r) => usable({ id: r.kind, origin: 'promotion', source: 'regular', label: `${GRANT_KIND_LABELS[r.kind]} 예정`, from: r.planned.availableFrom, to: discharge, free: r.planned.amount })),
    ...state.calculator.expected.map((e) => usable({ id: e.id, origin: 'expected', source: 'other', label: `예상 ${GRANT_KIND_LABELS[e.kind]}`, from: e.from ?? FIRST_DAY, to: discharge, free: e.days })),
  ];

  const rows = [...plans].sort((a, b) => (a.start < b.start ? -1 : 1)).map((plan) => ({ plan, start: plan.start, end: planEnd(plan), excluded: exclusion(plan, state, { today: plan.id === include ? FIRST_DAY : today, discharge }), days: [], short: [] }));
  const inPlans = { regular: 0, performance: 0, other: 0 };
  const missed = [];
  for (const row of rows) {
    if (row.excluded) continue;
    for (const d of planDates(row.plan)) {
      const unit = pickUnit(units, d.source, d.date);
      if (unit) { unit.free -= 1; inPlans[d.source] += 1; } else missed.push({ row, ...d });
      row.days.push({ ...d, unit });
    }
  }
  // 남은 몫 중 이 날보다 뒤에 생기는 것이 있으면 그만큼은 '아직 생기지 않음', 나머지는 일수 부족
  const later = units.filter((u) => u.free > 0).map((u) => ({ source: u.source, from: u.from, left: u.free })).sort((a, b) => (a.from < b.from ? -1 : 1));
  for (const { row, source, date } of missed) {
    const u = later.find((x) => x.source === source && x.left > 0 && x.from > date);
    if (u) u.left -= 1;
    const slot = row.short.find((x) => x.source === source && x.from === (u?.from ?? null));
    if (slot) slot.days += 1; else row.short.push({ source, days: 1, from: u?.from ?? null });
  }

  const sum = (source, key) => units.reduce((n, u) => n + (u.source === source ? u[key] : 0), 0);
  const pools = Object.fromEntries(CALC_SOURCES.map((source) => {
    const p = { used: sum(source, 'used') + (source === 'performance' ? past : 0), planned: sum(source, 'planned'), inPlans: inPlans[source], free: sum(source, 'free'), over: source === 'performance' ? over : 0 };
    return [source, { ...p, total: p.used + p.planned + p.inPlans + p.free }];
  }));
  const all = (key) => CALC_SOURCES.reduce((n, s) => n + pools[s][key], 0);
  return {
    schedule, units, pools, plans: rows, performance: info,
    total: all('total'), used: all('used'), planned: all('planned'), inPlans: all('inPlans'), free: all('free'), short: missed.length,
    missing: promo.filter((r) => r.action === 'past').map(({ kind, rank }) => ({ kind, rank })),
    daysLeft: today <= discharge ? inclusiveDays(today, discharge) : 0,
    openDays: openDays(state, rows, today, discharge),
  };
}

/** 오늘부터 전역일까지 실제 일정도 계산기 계획도 없는 날 수 */
function openDays(state, rows, today, discharge) {
  if (today > discharge) return 0;
  const ranges = [...state.trips.filter(isActiveTrip).flatMap((t) => t.segments), ...rows.filter((r) => !r.excluded)];
  return ranges.reduce((n, { start, end }) => (end < today || start > discharge ? n : n - inclusiveDays(max(start, today), min(end, discharge))), inclusiveDays(today, discharge));
}

const replacePlan = (state, plan) => [...state.calculator.plans.filter((p) => p.id !== plan.id), plan];

function permutations(list) {
  return list.length < 2 ? [list] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/**
 * 종류별 일수가 정해졌을 때 이어 붙일 순서. 다른 계획까지 모두 넣고 전체 모자람 → 이 계획의 모자람이 적은 순서를 고르고,
 * 같으면 성과제 → 포상 → 정기 순. 이미 저장한 다른 계획의 순서는 바꾸지 않는다.
 */
export function bestParts(state, today, span) {
  return bestOrder(state, today, span)?.parts ?? [];
}

function bestOrder(state, today, { id, start, counts }) {
  let best = null;
  for (const order of permutations(CALC_SOURCES.filter((s) => counts[s] > 0))) {
    const parts = order.map((source) => ({ source, days: counts[source] }));
    const plan = { id: id ?? 'new-plan', start, parts };
    const c = calculate(state, today, replacePlan(state, plan));
    const own = c.plans.find((p) => p.plan === plan).short.reduce((n, s) => n + s.days, 0);
    if (!best || c.short < best.total || (c.short === best.total && own < best.own)) best = { parts, total: c.short, own };
  }
  return best;
}

/** 전체 모자람을 늘리지 않고 그 기간에 종류별로 며칠까지 넣을 수 있는지. 다른 계획이 다른 몫으로 옮겨 갈 수 있으면 그만큼도 센다. */
export function spanCapacity(state, today, { id, start, end }) {
  const others = state.calculator.plans.filter((p) => p.id !== id);
  const { short } = calculate(state, today, others);
  const days = inclusiveDays(start, end);
  return Object.fromEntries(CALC_SOURCES.map((source) => {
    const span = { id: 'span', start, parts: [{ source, days }] };
    const c = calculate(state, today, [...others, span]);
    return [source, c.plans.find((r) => r.plan === span).excluded ? 0 : days - (c.short - short)];
  }));
}

/**
 * 날짜를 고른 직후의 종류별 일수: 성과제(한 회차 분까지) → 정기 → 포상·위로, 그래도 모자라면 정기에 둔다.
 * 한 종류는 이어서만 쓸 수 있어 가능 일수를 더해도 모자랄 수 있다 — 며칠을 다른 종류로 바꿔 모자람이 가장 많이 주는 쪽으로 바꾼다.
 */
export function defaultSplit(state, today, span) {
  const can = spanCapacity(state, today, span);
  const round = PERFORMANCE_DAYS[state.service.performanceCycleWeeks];
  let left = inclusiveDays(span.start, span.end);
  const take = (n) => { const k = Math.min(left, n); left -= k; return k; };
  const performance = take(Math.min(can.performance, round));
  const regular = take(can.regular);
  const other = take(can.other);
  let counts = { performance, regular: regular + left, other };
  let { total } = bestOrder(state, today, { ...span, counts });
  // 어떻게 나눠도 이보다 줄지 않는 모자람 — 닿으면 더 찾지 않는다
  const room = { ...can, performance: Math.min(can.performance, round) };
  const others = calculate(state, today, state.calculator.plans.filter((p) => p.id !== span.id)).short;
  const floor = others + Math.max(0, inclusiveDays(span.start, span.end) - room.performance - room.regular - room.other);
  for (let better = counts; total > floor && better;) {
    better = null;
    for (const from of CALC_SOURCES) for (const to of CALC_SOURCES) {
      if (from === to) continue;
      for (let k = 1; k <= Math.min(counts[from], room[to] - counts[to]) && total > floor; k += 1) {
        const next = { ...counts, [from]: counts[from] - k, [to]: counts[to] + k };
        const r = bestOrder(state, today, { ...span, counts: next });
        if (r.total < total) { better = next; total = r.total; }
      }
    }
    counts = better ?? counts;
  }
  return counts;
}

/** 계획을 편집해 저장할 때만 하는 검사 (저장된 기록의 불변식이 아니다) */
export function planEditIssues(state, plan, today) {
  if (!state.service) return problem('CALC_NO_SERVICE', '복무 정보가 없어 계산할 수 없습니다. 입대일을 먼저 입력해 주세요.');
  const end = planEnd(plan);
  if (plan.start < today) return problem('CALC_PAST', '오늘 이전 날짜에는 계획을 넣을 수 없습니다.');
  if (end > computeSchedule(state.service, today).discharge) return problem('CALC_AFTER_DISCHARGE', '전역일 뒤에는 계획을 넣을 수 없습니다.');
  if (overlapsTrip(state, plan.start, end)) return problem('CALC_TRIP_OVERLAP', '실제 일정과 겹칩니다. 다른 날짜를 골라 주세요.');
  if (state.calculator.plans.some((p) => p.id !== plan.id && p.start <= end && planEnd(p) >= plan.start)) return problem('CALC_PLAN_OVERLAP', '다른 계산기 계획과 겹칩니다. 다른 날짜를 골라 주세요.');
  return [];
}

/** 예상 휴가를 실제로 받았다: 받은 일수만큼 줄이고 0이 되면 줄을 없앤다 */
export function receiveExpected(calc, id, days) {
  return { ...calc, expected: calc.expected.flatMap((e) => (e.id !== id ? [e] : e.days > days ? [{ ...e, days: e.days - days }] : [])) };
}

/**
 * 옮긴 일정이 어느 성과제 회차인지. 배정된 회차에 자리가 있으면 그 회차, 이미 다른 일정이 그 회차로 저장돼 찼으면
 * 자리가 남은 가장 늦은 회차로 잇는다(차감은 일수로만 하므로 옮기는 순서에 따라 배정 회차가 서로 바뀔 수 있다).
 * 여러 회차에 걸치거나 모자라거나 자리가 없으면 null. 회차를 잇지 않은 지난 일정이 이미 쓴 자리는 남은 자리가 아니다.
 */
function performanceSourceFor(state, calc, row) {
  const days = row.days.filter((d) => d.source === 'performance');
  const first = days[0]?.unit;
  if (!first || days.some((d) => d.unit !== first)) return null;
  const inPlan = (u, rows) => rows.reduce((n, r) => n + r.days.filter((d) => d.unit === u).length, 0);
  const linked = (date) => state.trips.filter((t) => isActiveTrip(t) && t.performanceSource === date)
    .reduce((n, t) => n + t.segments.reduce((k, s) => k + (s.kind === 'performance' ? inclusiveDays(s.start, s.end) : 0), 0), 0);
  const rounds = calc.units.filter((u) => u.source === 'performance' && u.sourceDate && !u.old && u.from <= days[0].date)
    .map((u) => ({ u, room: u.used + u.planned - u.unlinked + u.free + inPlan(u, calc.plans) - linked(u.sourceDate) - days.length }));
  const others = calc.plans.filter((r) => r !== row);
  const pick = rounds.find((r) => r.u === first && r.room >= 0)
    ?? rounds.findLast((r) => r.room - inPlan(r.u, others) >= 0);
  return pick?.u.sourceDate ?? null;
}

/** 미리보기용 임시 id — 백업에서 온 id와 겹치지 않게 한다 */
function unusedId(state) {
  const used = new Set(state.trips.flatMap((t) => [t.id, ...t.segments.map((s) => s.id)]));
  return (p) => { let id = p; while (used.has(id)) id += '-'; return id; };
}

/**
 * 계산기 계획을 실제 일정으로 만든 결과. 저장하지 않는다. 계산기가 지급 건만으로 배정했으면 그 배정 그대로 쓰고(다른 계획의 배정이 바뀌지 않게),
 * 아니면 지급 건만으로 다시 배정한다. 예상 휴가가 필요하면 reasons에 이유가 남고 trip은 null.
 * key는 미리보기와 저장 직전 결과가 같은지 비교하는 값(만들 때마다 바뀌는 id는 빼고 만든다).
 * @returns {{trip:any|null, takes:{label:string,days:number}[], reasons:string[], issues:any[], key:string}|null}
 */
export function transferPreview(state, planId, today, makeId = unusedId(state)) {
  const plan = state.calculator.plans.find((p) => p.id === planId);
  if (!plan || !state.service) return null;
  const before = calculate(state, today);
  const { discharge } = before.schedule;
  const mine = calculate(state, today, state.calculator.plans, { include: planId });
  const row = mine.plans.find((p) => p.plan === plan);
  const settled = !row.excluded && row.days.every((d) => d.source === 'performance' || d.unit?.origin === 'grant');
  const units = grantUnits(state, { today: FIRST_DAY, discharge });
  const takes = new Map();
  const missing = {};
  const segments = [];
  const push = (kind, date, grantId) => {
    const last = segments.at(-1);
    if (last && last.kind === kind && last.grantId === grantId) last.end = date;
    else segments.push({ id: makeId(`s-${segments.length + 1}`), kind, start: date, end: date, grantId });
  };
  for (const [i, { source, date }] of planDates(plan).entries()) {
    const unit = source === 'performance' ? null : settled ? row.days[i].unit : pickUnit(units, source, date);
    if (source !== 'performance' && !unit) { missing[source] = (missing[source] ?? 0) + 1; continue; }
    if (unit && !settled) unit.free -= 1;
    const label = unit?.label ?? CALC_SOURCE_LABELS.performance;
    const key = unit ? `grant:${unit.id}` : 'performance';
    takes.set(key, { label, days: (takes.get(key)?.days ?? 0) + 1 });
    push(unit ? 'leave' : 'performance', date, unit?.id ?? null);
  }
  const reasons = [];
  if (planEnd(plan) > discharge) reasons.push('전역일을 넘는 계획입니다. 날짜를 고친 뒤 옮길 수 있습니다.');
  if (missing.other) reasons.push(`포상·위로 등 ${missing.other}일은 이 날짜에 쓸 수 있는 보유 휴가에 없습니다. 아직 받지 않았으면 받아서 내 휴가에 넣고, 이미 넣었으면 다른 일정에 썼는지와 사용 기간을 확인해 주세요.`);
  if (missing.regular) reasons.push(`정기휴가 ${missing.regular}일은 이 날짜에 쓸 수 있는 보유 휴가에 없습니다. 내 휴가의 일수와 사용 시작일을 확인해 주세요.`);
  const issues = [];
  let trip = null;
  if (!reasons.length) {
    const perfDays = row.days.filter((d) => d.source === 'performance');
    trip = {
      id: makeId('t'), title: segments.some((s) => s.kind === 'leave') ? `${Number(plan.start.slice(5, 7))}월 휴가` : CALC_SOURCE_LABELS.performance,
      status: 'planned', segments, transport: emptyTransport(), shareConfirmed: false, preparation: [],
      performanceSource: performanceSourceFor(state, mine, row), plan: null,
    };
    issues.push(...validateTrip(state, trip));
    // 기준일 이전 날짜는 성과제 잔량에서 세지 않는다. 다만 첫 성과제가 생기기 전이면 쓸 것이 없던 날이다
    const first = before.schedule.performances[0]?.date ?? before.schedule.lastPartial?.start;
    const perfShort = perfDays.filter((d) => !d.unit && (d.date >= before.performance.asOf || (first && d.date < first))).length;
    const nextRound = row.short.find((s) => s.source === 'performance' && s.from)?.from;
    if (perfShort) issues.push({ code: 'CALC_PERFORMANCE_SHORT', severity: 'warning', message: `계산으로는 성과제가 ${perfShort}일 모자랍니다${nextRound ? ` (다음 성과제는 ${koreanDate(nextRound)})` : ''}. 부대에 확인한 뒤 옮기세요.` });
    const ownShort = before.plans.find((p) => p.plan === plan).short.reduce((n, s) => n + s.days, 0);
    const after = calculate({ ...state, trips: [...state.trips, trip] }, today, state.calculator.plans.filter((p) => p !== plan));
    const extra = after.short - (before.short - ownShort);
    if (extra > 0) issues.push({ code: 'CALC_OTHERS_SHORT', severity: 'info', message: `옮기고 나면 다른 계산기 계획에서 ${extra}일이 모자라게 됩니다.` });
  }
  const list = [...takes.values()];
  const key = JSON.stringify([today, plan, list, reasons, issues, trip && [trip.title, trip.performanceSource, trip.segments.map(({ id, ...s }) => s)]]);
  return { trip, takes: list, reasons, issues, key, start: plan.start, end: planEnd(plan), days: planDays(plan) };
}

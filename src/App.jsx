import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, CalendarDays, ChartNoAxesColumn, Clock3, Coffee, Home, MapPin, Plus, Settings2, Sparkles, Target, Train, X, Check, ChevronLeft, ChevronRight, ArrowRight, BriefcaseBusiness, Cloud, CloudOff, LogOut } from 'lucide-react';
import { supabase, supabaseConfigured } from './lib/supabase.js';
import { addLocalIds, reconcileStudyData, readRemoteData, writeRemoteData } from './lib/sync.js';

const subjects = ['영어', '국어', '행정법', '행정학'];
const initialCourses = [
  { id: 'kor-basic', subject: '국어', title: '[2027] 배영표 국어 기본이론', total: 64, completed: 16 },
  { id: 'eng-basic', subject: '영어', title: '[2027] 헤더진 영어 기본이론', total: 60, completed: 10 },
  { id: 'admin-basic', subject: '행정학', title: '[2027] 이광호 행정학개론 기본이론', total: 64, completed: 3 },
  { id: 'law-basic', subject: '행정법', title: '[2027] 이재준 행정법총론 기본이론', total: 67, completed: 9 },
];
const coreCourseIds = new Set(initialCourses.map(course => course.id));
const weekdays = ['월', '화', '수', '목', '금', '토', '일'];
const baseHours = [6, 6, 6, 9, 9, 9, 5];
const seed = {
  sessions: [],
  courses: initialCourses,
  trips: [
    { route: '집 → 탐라도서관', minutes: 9, note: '도보 · 실측' },
    { route: '도서관 → 편의점', minutes: 13, note: '도보 · 실측' },
    { route: '편의점 → 스터디카페', minutes: 13, note: '도보 · 실측' },
    { route: '스터디카페 → 집', minutes: 2, note: '도보 · 실측' },
  ],
};
const load = () => {
  try {
    const saved = JSON.parse(localStorage.getItem('pass-note') || '{}');
    const migrateProgress = Array.isArray(saved.courses) && Number(saved.progressRevision || 0) < 2;
    const courses = saved.courses
      ? saved.courses.filter(course => coreCourseIds.has(course.id)).map(course => {
          if (!migrateProgress) return course;
          const current = initialCourses.find(item => item.id === course.id);
          return current ? { ...course, completed: current.completed, total: current.total, subject: current.subject, title: current.title } : course;
        })
      : initialCourses;
    return { ...seed, ...saved, courses, progressRevision: migrateProgress ? 2 : Number(saved.progressRevision || 0) };
  } catch { return seed; }
};
const todayKey = () => new Intl.DateTimeFormat('sv-SE').format(new Date());
const fmt = (mins) => `${Math.floor(mins / 60)}시간 ${mins % 60}분`;
const fmtHours = (hours) => Number.isInteger(hours) ? hours : Number(hours.toFixed(1));
const fmtMinutes = (mins) => `${Math.floor(mins / 60) ? `${Math.floor(mins / 60)}시간 ` : ''}${mins % 60 ? `${mins % 60}분` : ''}`.trim() || '0분';
const studyDate = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return d; };
const dateKey = (d) => new Intl.DateTimeFormat('sv-SE').format(d);
const dayName = (d) => weekdays[(d.getDay() + 6) % 7];
const lecturePlanStart = new Date(2026, 10, 11);
const lecturePlanDays = 44;
const lecturePlanEnd = '2026-12-24';
const noStudyDates = new Set(['2026-12-09', '2026-12-10']);
// Special situations that take study time (work shifts, appointments, military reserve, ...).
// Several can fall on one day. start/end are "HH:MM"; allDay means no study at all that day.
// The regular Mon–Wed 20:00–24:00 shift is built in and is not part of this list.
const defaultEvents = [];
const eventsToMap = (list) => list.filter(e => e.date && (e.allDay || (e.start && e.end))).reduce((map, e) => { (map[e.date] ||= []).push(e); return map; }, {});
// Refreshed from the saved list on every render of the app, before the plan is built.
let specialEvents = eventsToMap(defaultEvents);
// Minutes of added time plans per day (date -> minutes); they take room away from lectures.
let planBlocksByDate = {};
const toMinutes = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };
const isNoStudyDay = (key) => noStudyDates.has(key) || (specialEvents[key] || []).some(e => e.allDay);
// How many lectures each day can hold, as a share (largest-remainder rounding).
// caps[i] (optional) is a hard maximum for day i; what does not fit goes to the other days.
function quotasByWeight(total, weights, caps = []) {
  const quotas = weights.map(() => 0);
  let open = weights.map((_, i) => i).filter(i => weights[i] > 0);
  let left = total;
  while (open.length) {
    const sum = open.reduce((a, i) => a + weights[i], 0);
    const raw = open.map(i => left * weights[i] / sum);
    const shares = raw.map(Math.floor);
    let rest = left - shares.reduce((a, q) => a + q, 0);
    raw.map((value, k) => [value - shares[k], k]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, k]) => { if (rest > 0) { shares[k]++; rest--; } });
    const over = open.filter((i, k) => caps[i] != null && shares[k] > caps[i]);
    if (!over.length) { open.forEach((i, k) => { quotas[i] = shares[k]; }); break; }
    over.forEach(i => { quotas[i] = caps[i]; left -= caps[i]; });
    open = open.filter(i => !over.includes(i));
  }
  return quotas;
}
const TRAVEL_MINUTES = 15;          // default travel time to and from a shift or an appointment
const STUDY_DAY_END = 24 * 60; // study may continue until midnight (24:00)
const BREAK_MINUTES = 10;           // break between two study blocks (lunch stays 60 minutes)
const LECTURE_START = 8 * 60;       // online lectures start at 08:00
const REGULAR_SHIFT = { title: '편의점 근무', from: 20 * 60, to: 24 * 60 };
const showClock = (value) => value === 24 * 60 ? '24:00' : `${String(Math.floor(value / 60) % 24).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

// Work shifts and appointments of a day with their travel time (minutes since midnight).
const dayBusy = (date) => {
  const key = dateKey(date);
  const list = (specialEvents[key] || []).filter(e => !e.allDay).map(e => ({
    title: e.title, sub: '특별 일정', from: toMinutes(e.start), to: toMinutes(e.end),
    travel: e.travel !== undefined && e.travel !== '' && e.travel !== null ? Number(e.travel) : TRAVEL_MINUTES,
  }));
  if ([1, 2, 3].includes(date.getDay())) list.push({ title: REGULAR_SHIFT.title, sub: '정기 근무', from: REGULAR_SHIFT.from, to: REGULAR_SHIFT.to, travel: TRAVEL_MINUTES });
  // Merge adjacent/overlapping work intervals before adding commute buffers. This prevents
  // travel for the first segment from being inserted inside the next segment's work time.
  return list.sort((x, y) => x.from - y.from).reduce((merged, item) => {
    const previous = merged[merged.length - 1];
    if (previous && item.from <= previous.to) {
      previous.to = Math.max(previous.to, item.to);
      previous.travel = Math.max(previous.travel, item.travel);
      const titles = new Set([...(previous.title.split(' · ')), item.title]);
      previous.title = titles.size === 1 ? [...titles][0] : [...titles].some(title => title.includes('편의점')) ? '편의점 근무' : '연속 일정';
      previous.sub = previous.sub === item.sub ? previous.sub : '연속 근무 및 특별 일정';
    } else merged.push({ ...item });
    return merged;
  }, []);
};

// Lays out one day: words, lectures and time plans are put only into the free time, never into a
// shift or its travel time. Whatever does not fit before the end of the day is counted as unplaced.
function layoutDay({ date, wordMinutes, wordSub, tasks, timeBlocks }) {
  const key = dateKey(date);
  const busy = dayBusy(date).map(b => [b.from - b.travel, Math.min(1440, b.to) + b.travel]);
  let cursor = 420; // the day starts at 07:00 with the words
  const rows = [];
  let lunchAdded = false, started = false, unplacedLectures = 0, unplacedBlocks = 0;
  const slot = (duration) => {
    let start = cursor, moved = true;
    while (moved) { moved = false; for (const [from, to] of busy) if (start < to && start + duration > from) { start = to; moved = true; } }
    return start;
  };
  const push = (start, title, sub, subject, duration, type) => rows.push({ title, sub, subject, time: `${showClock(start)}–${showClock(start + duration)}`, type, tag: title.startsWith('영단어') ? '매일' : '' });
  // A study block, with the break in front of it when it is not the first one of the day.
  const placeStudy = (title, sub, subject, duration, breakTitle) => {
    const markRows = rows.length, markCursor = cursor, markLunch = lunchAdded;
    if (started && breakTitle !== 'none') {
      // Lunch is the break closest to 12:00: the next break is at least about 70 minutes away, so
      // from 11:30 on this one is nearer to noon.
      const lunch = !lunchAdded && cursor >= 690 && cursor <= 900;
      const length = lunch ? 60 : BREAK_MINUTES;
      if (slot(length) === cursor) {
        push(cursor, lunch ? '점심 및 휴식' : '휴식', lunch ? '식사와 재충전' : '다음 강의 전 잠깐 쉬어가기', '', length, 'break');
        cursor += length;
        if (lunch) lunchAdded = true;
      }
    }
    // Lectures never start before 08:00; the first one follows the words right away, without a break.
    if (breakTitle === 'none' && title !== '영단어 암기') cursor = Math.max(cursor, LECTURE_START);
    let start = slot(duration);
    // A break that would end up in front of a shift is dropped (the block jumps behind the shift anyway).
    if (rows.length > markRows && start > cursor) { rows.length = markRows; cursor = markCursor; lunchAdded = markLunch; start = slot(duration); }
    if (start + duration > STUDY_DAY_END) { rows.length = markRows; cursor = markCursor; lunchAdded = markLunch; return false; }
    push(start, title, sub, subject, duration, 'study');
    cursor = start + duration;
    started = true;
    return true;
  };
  if (wordMinutes > 0) placeStudy('영단어 암기', wordSub, '영어', wordMinutes, 'none');
  let firstAfterWords = wordMinutes > 0;
  tasks.forEach(({ course, count, lectureNumbers = [] }) => {
    let remaining = count, index = 0, failed = false;
    while (remaining > 0 && !failed) {
      let chunk = Math.min(2, remaining);
      // A two-lecture block that runs across noon is split, so the lunch break can start near 12:00.
      if (!lunchAdded && chunk === 2 && cursor < 720 && cursor + 120 > 720 && Math.abs(cursor + 60 - 720) < Math.abs(cursor + 120 - 720)) chunk = 1;
      const title = String(course.title || '').replace(/^\[\d+\]\s*/, '').replace(' 기본이론', '');
      // Does a block (with its break) fit right now, without being pushed behind a shift?
      const fitsNow = (duration) => (started && !firstAfterWords) ? (slot(BREAK_MINUTES + duration) === cursor && cursor + BREAK_MINUTES + duration <= STUDY_DAY_END) : (slot(duration) === cursor && cursor + duration <= STUDY_DAY_END);
      if (chunk === 2 && !fitsNow(120) && fitsNow(60)) chunk = 1;
      const label = (n) => { const numbers = lectureNumbers.slice(index, index + n); return numbers.length > 1 ? `${numbers[0]}–${numbers[numbers.length - 1]}강` : numbers.length === 1 ? `${numbers[0]}강` : `${n}강`; };
      const breakKind = firstAfterWords ? 'none' : 'normal';
      let placed = placeStudy(`${course.subject} 기본이론`, `${title} · ${label(chunk)} 시청`, course.subject, chunk * 60, breakKind);
      if (!placed && chunk === 2) { chunk = 1; placed = placeStudy(`${course.subject} 기본이론`, `${title} · ${label(1)} 시청`, course.subject, 60, breakKind); }
      if (!placed) { unplacedLectures += remaining; failed = true; break; }
      firstAfterWords = false;
      index += chunk;
      remaining -= chunk;
    }
  });
  (timeBlocks || []).forEach(block => {
    if (!placeStudy(block.title, '시간 계획', block.subject, block.minutes, firstAfterWords ? 'none' : 'normal')) unplacedBlocks++;
    else firstAfterWords = false;
  });
  return { rows, unplacedLectures, unplacedBlocks };
}

// Most lectures a day can hold, found by laying the day out (words, breaks, lunch, time plans,
// shifts and travel time included). Cached until the shifts or the time plans change.
const capacityCache = new Map();
let capacitySignature = '';
const refreshCapacityCache = () => {
  const signature = JSON.stringify([specialEvents, planBlocksByDate]);
  if (signature !== capacitySignature) { capacitySignature = signature; capacityCache.clear(); }
};
const lectureCapacity = (date) => {
  const key = dateKey(date);
  if (isNoStudyDay(key)) return 0;
  if (capacityCache.has(key)) return capacityCache.get(key);
  const blocks = (planBlocksByDate[key] || []).map(minutes => ({ title: '', subject: '', minutes }));
  const dummy = { id: 'x', subject: '', title: '' };
  let best = 0;
  for (let n = 1; n <= 16; n++) {
    const out = layoutDay({ date, wordMinutes: 60, wordSub: '', tasks: [{ course: dummy, count: n, lectureNumbers: [] }], timeBlocks: blocks });
    if (out.unplacedLectures || out.unplacedBlocks) break;
    best = n;
  }
  capacityCache.set(key, best);
  return best;
};
const lectureDayCap = lectureCapacity;
// Share of a free day that is usable: evening events (20:00+) leave 0.7, a Mon–Wed evening shift
// leaves 0.7, earlier events leave less, events from 22:00 on do not matter. The hard limit is the
// capacity above, so no day gets more lectures than fit around work and travel.
const lectureDayWeight = (date) => {
  const key = dateKey(date);
  if (isNoStudyDay(key)) return 0;
  const weights = [];
  if ([1, 2, 3].includes(date.getDay())) weights.push(0.7);
  (specialEvents[key] || []).forEach(e => {
    const start = toMinutes(e.start);
    weights.push(start >= 22 * 60 ? 1 : start >= 20 * 60 ? 0.7 : Math.max(0, Math.floor((start - 555) / 65)) / 12);
  });
  return weights.length ? Math.min(...weights) : 1;
};
function allocateLectureDays(courses, remaining, dates, weightFn = null, capFn = null) {
  const total = remaining.reduce((sum, count) => sum + count, 0);
  if (!dates.length) return [];
  const lighterIndexes = dates.map((date, i) => dateKey(date) === '2026-11-20' ? i : -1).filter(i => i >= 0);
  const fixed = new Map(lighterIndexes.map(i => [i, Math.min(6, Math.max(0, total))]));
  const fixedTotal = [...fixed.values()].reduce((sum, count) => sum + count, 0);
  const flexibleDays = dates.length - fixed.size;
  const flexibleTotal = Math.max(0, total - fixedTotal);
  const base = flexibleDays ? Math.floor(flexibleTotal / flexibleDays) : 0;
  const extra = flexibleDays ? flexibleTotal % flexibleDays : 0;
  let flexibleIndex = 0;
  let quotas = dates.map((_, dayIndex) => {
    if (fixed.has(dayIndex)) return fixed.get(dayIndex);
    const quota = base + (Math.floor((flexibleIndex + 1) * extra / Math.max(1, flexibleDays)) > Math.floor(flexibleIndex * extra / Math.max(1, flexibleDays)) ? 1 : 0);
    flexibleIndex++;
    return quota;
  });
  if (weightFn) quotas = quotasByWeight(total, dates.map(weightFn), dates.map(date => (capFn ? capFn(date) : null)));
  const assigned = courses.map(() => 0);
  let slot = 0;
  const result = dates.map((date, dayIndex) => {
    const counts = courses.map(() => 0);
    for (let n = 0; n < quotas[dayIndex] && slot < total; n++) {
      let best = -1;
      let bestScore = -Infinity;
      courses.forEach((course, i) => {
        if (assigned[i] >= remaining[i]) return;
        if (course.id === 'eng-basic' && dateKey(date) < '2026-11-11') return;
        const score = ((slot + 1) * remaining[i] / Math.max(1, total)) - assigned[i];
        if (score > bestScore) { best = i; bestScore = score; }
      });
      if (best < 0) break;
      assigned[best]++;
      counts[best]++;
      slot++;
    }
    return { date, goal: counts.reduce((sum, count) => sum + count, 0), tasks: courses.map((course, i) => ({ course, count: counts[i] })).filter(task => task.count) };
  });
  // Lectures that do not fit into the days (every day is at its limit) are reported, not dropped silently.
  result.shortfall = Math.max(0, total - slot);
  return result;
}

const lectureMarkerPattern = /\[lec:(\d+)\]/;
// The starting progress (initialCourses.completed) was set on 11/11 around 14:00 KST.
const baselineCutMs = Date.parse('2026-11-11T05:30:00Z');
const lectureMarkedNumbers = (sessions) => sessions
  .filter(session => session.courseId && session.kind === '인강 시청')
  .map(session => Number((String(session.memo || '').match(lectureMarkerPattern) || [])[1]))
  .filter(Boolean);
// Which lecture numbers are finished per course, derived only from synced sessions so
// every device agrees: the starting progress, older sessions without a [lec:N] marker
// (counted in order), and numbered sessions.
function lectureDoneSets(courses, sessions) {
  return new Map(courses.map(course => {
    const own = sessions.filter(session => session.courseId === course.id && session.kind === '인강 시청');
    const marked = new Set(lectureMarkedNumbers(own));
    const base = Number(initialCourses.find(item => item.id === course.id)?.completed ?? course.completed ?? 0);
    const done = new Set(marked);
    for (let n = 1; n <= Math.min(Number(course.total), base); n++) done.add(n);
    // Older records have no [lec:N] marker. Their memo usually says which lecture it was
    // ("16강 수강 완료"); the starting progress already includes records saved before it was set.
    let unnumbered = 0;
    own.filter(session => !lectureMarkerPattern.test(String(session.memo || ''))).forEach(session => {
      const written = String(session.memo || '').match(/(\d+)강 수강 완료/);
      if (written) done.add(Number(written[1]));
      else if ((Date.parse(session.at) || 0) > baselineCutMs) unnumbered++;
    });
    for (let n = base + 1; unnumbered > 0 && n <= Number(course.total); n++) {
      if (!done.has(n)) { done.add(n); unnumbered--; }
    }
    return [course.id, done];
  }));
}
// Progress counts always follow the recorded sessions, so phone and PC cannot drift apart.
function withDerivedProgress(data) {
  const courses = data.courses || [];
  const sets = lectureDoneSets(courses, data.sessions || []);
  return { ...data, courses: courses.map(course => ({ ...course, completed: Math.min(Number(course.total), sets.get(course.id).size) })) };
}
// Catch-up sessions are real study time, but they belong to the missed day, not to today's plan.
const isCatchupSession = (session) => /^\[catchup/.test(String(session.memo || '')) || String(session.memo || '').includes('미완료분 보충');
// Starting exams, used until the user adds or edits exams in the app (date: null while undecided).
const defaultExams = [
  { id: 'national', short: '국가직', name: '국가직 9급 공무원 시험', track: '일반행정', date: '2027-03-27' },
  { id: 'local', short: '지방직', name: '지방직 9급 공무원 시험', track: '일반행정', date: null },
];
const daysUntil = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const now = new Date();
  return Math.round((new Date(y, m - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
};
const ddayLabel = (dateStr) => {
  if (!dateStr) return '일정 미정';
  const days = daysUntil(dateStr);
  return days === 0 ? 'D-DAY' : days > 0 ? `D-${days}` : `D+${-days}`;
};
const examDateText = (exam) => {
  if (!exam.date) return '일정 미정';
  const [y, m, d] = exam.date.split('-').map(Number);
  return `${y}년 ${m}월 ${d}일(${['일', '월', '화', '수', '목', '금', '토'][new Date(y, m - 1, d).getDay()]})`;
};
// The closest upcoming exam with a date; falls back to the first exam when none is dated.
const nearestExam = (list) => list.filter(exam => exam.date && daysUntil(exam.date) >= 0).sort((x, y) => daysUntil(x.date) - daysUntil(y.date))[0] || list[0] || null;
// Exams are stored as 1-minute placeholder sessions (kind '시험') so they sync like other records.
const isPseudoSession = (session) => session.kind === '메모' || session.kind === '시험' || session.kind === '계획' || session.kind === '특별일정' || session.kind === '학습계획';
// "Replan from what is left": the newest 계획 record says from which day, and at which
// moment, the remaining lectures were spread again over the days up to the end date.
const latestRebase = (sessions) => sessions.filter(s => s.kind === '계획').map(s => {
  try {
    const value = JSON.parse(s.memo);
    return value && value.date && value.at
      ? { date: value.date, from: value.from || value.date, at: value.at, atMs: Date.parse(value.at) || 0, manual: value.manual === true, v: Number(value.v) || 0 }
      : null;
  } catch { return null; }
}).filter(Boolean).sort((a, b) => b.atMs - a.atMs)[0] || null;
// Study plans added in the app (stored as 1-minute placeholder records of kind '학습계획'):
//  - { kind: 'lecture', id, subject, title, total, done, method: 'deadline' | 'perDay', start, end, perDay }
//  - { kind: 'time', id, subject, title, minutes, start, end, weekdays: [0..6] }
const parseStudyPlan = (session) => { try { const v = JSON.parse(session.memo); return v && v.id && !v.empty && (v.kind === 'lecture' || v.kind === 'time') ? v : null; } catch { return null; } };
const parseDateKey = (key) => { const [y, m, d] = String(key).split('-').map(Number); return new Date(y, m - 1, d); };
const planToCourse = (plan) => ({ id: plan.id, subject: plan.subject, title: plan.title, total: Number(plan.total), completed: Number(plan.done) || 0, custom: true, start: plan.start, end: plan.end || null, method: plan.method || 'deadline', perDay: Number(plan.perDay) || 0 });
const parseEvent = (session) => { try { const v = JSON.parse(session.memo); return v && v.date && !v.empty && (v.allDay || (v.start && v.end)) ? v : null; } catch { return null; } };
const expiredScheduleDeletionKey = 'pass-note-expired-schedule-deletions';
const readExpiredScheduleDeletions = () => {
  try { return new Set(JSON.parse(localStorage.getItem(expiredScheduleDeletionKey) || '[]')); } catch { return new Set(); }
};
const writeExpiredScheduleDeletions = (ids) => {
  try { localStorage.setItem(expiredScheduleDeletionKey, JSON.stringify([...ids])); } catch { /* Local cleanup still works. */ }
};
const clearExpiredScheduleDeletions = (ids) => {
  const pending = readExpiredScheduleDeletions();
  ids.forEach(id => pending.delete(id));
  writeExpiredScheduleDeletions(pending);
};
const parseExam = (session) => { try { const exam = JSON.parse(session.memo); return exam && exam.name && !exam.empty ? exam : null; } catch { return null; } };
const tabLabels = ['홈', '오늘의 시간표', '일정', '공부 기록', '학습 통계 및 진도', '설정'];
const newestFirst = (a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || String(b.date).localeCompare(String(a.date));
const cleanMemo = (memo) => String(memo || '').replace(/\[(?:lec:\d+|catchup(?::[^\]]*)?|extra|plan:[^\]]*)\]\s*/g, '').trim();
const nextUndoneLecture = (course, doneSet) => {
  for (let n = 1; n <= Number(course.total); n++) if (!doneSet.has(n)) return n;
  return null;
};

const makePlanDates = (length) => Array.from({ length }, (_, i) => {
  const date = new Date(lecturePlanStart);
  date.setDate(date.getDate() + i);
  return date;
});
// Plan for the four core courses (basic theory) until lecturePlanEnd. `dates` may reach further
// (for courses added later); the core courses never get lectures after lecturePlanEnd.
// Lecture number of a recorded lecture: from its [lec:N] marker or from the memo ("16강 수강 완료").
const lectureNumberOf = (session) => {
  const marked = String(session.memo || '').match(lectureMarkerPattern);
  if (marked) return Number(marked[1]);
  const written = String(session.memo || '').match(/(\d+)강 수강 완료/);
  return written ? Number(written[1]) : 0;
};
// The lectures that were really watched on a day (from the records), grouped by course.
const watchedTasksFor = (key, courses, sessions) => courses.map(course => {
  const own = sessions.filter(s => s.courseId === course.id && s.kind === '인강 시청' && s.date === key);
  if (!own.length) return null;
  const numbers = [...new Set(own.map(lectureNumberOf).filter(Boolean))].sort((a, b) => a - b);
  return { course, count: own.length, lectureNumbers: numbers };
}).filter(Boolean);

// "17–18강", "11, 13강" or just "2강" when the numbers are not known.
const numbersText = ({ count, lectureNumbers = [] }) => {
  if (!lectureNumbers.length) return `${count}강`;
  const run = lectureNumbers.every((n, i) => i === 0 || n === lectureNumbers[i - 1] + 1);
  return lectureNumbers.length === 1 ? `${lectureNumbers[0]}강` : run ? `${lectureNumbers[0]}–${lectureNumbers[lectureNumbers.length - 1]}강` : `${lectureNumbers.join(', ')}강`;
};
const taskBrief = (tasks) => tasks.map(task => `${task.course.subject} ${numbersText(task)}`).join(' · ');

let lastCoreShortfall = 0;
function buildCorePlan(courses, sessions = [], today = new Date(), dates = makePlanDates(lecturePlanDays)) {
  lastCoreShortfall = 0;
  const todayKeyValue = dateKey(today);
  const startKey = dateKey(lecturePlanStart);
  const planSessions = sessions.filter(session =>
    session.courseId && session.kind === '인강 시청' &&
    session.date >= startKey && session.date <= lecturePlanEnd
  );
  const planStartKey = '2026-11-11';
  const firstRebalanceKey = '2026-11-12';
  const initialById = new Map(initialCourses.map(course => [course.id, course]));
  const initialRemaining = courses.map(course => {
    const baseline = initialById.get(course.id);
    return Math.max(0, Number(baseline?.total ?? course.total) - Number(baseline?.completed ?? 0));
  });
  const baselineTodayTasks = [
    { courseId: 'eng-basic', count: 2 },
    { courseId: 'admin-basic', count: 1 },
  ].map(task => ({
    course: courses.find(course => course.id === task.courseId),
    count: task.count,
  })).filter(task => task.course && task.count > 0);
  const baselineToday = {
    date: new Date(lecturePlanStart),
    goal: baselineTodayTasks.reduce((sum, task) => sum + task.count, 0),
    tasks: baselineTodayTasks,
  };
  const postStartDates = dates.filter(date => dateKey(date) >= firstRebalanceKey && dateKey(date) <= lecturePlanEnd);
  const baselinePostStart = allocateLectureDays(initialCourses, initialRemaining, postStartDates);
  const baselineByDate = new Map([
    [planStartKey, baselineToday],
    ...baselinePostStart.map(day => [dateKey(day.date), day]),
  ]);

  // The plan moves forward with the calendar: every date keeps its original lecture
  // count, and missed lectures are NOT carried into later days. Lecture numbers follow
  // the plan, but jump ahead when the user has actually watched more than planned.
  const baseDays = dates.map(date => {
    const key = dateKey(date);
    const day = baselineByDate.get(key) || { date, goal: 0, tasks: [] };
    return {
      ...day,
      tasks: day.tasks.map(({ course, count }) => ({ course: courses.find(item => item.id === course.id) || course, count })),
    };
  });

  // Lecture numbers are tracked one by one. Past days keep the original numbering.
  // Today and later days take the next lectures that are not watched yet, so extra
  // lectures watched early push later numbers forward, and missed ones never move.
  const doneSets = lectureDoneSets(courses, sessions);
  const doneBeforeToday = new Map(courses.map(course => {
    const watchedToday = new Set(lectureMarkedNumbers(sessions.filter(session => session.courseId === course.id && session.date === todayKeyValue)));
    return [course.id, new Set([...doneSets.get(course.id)].filter(n => !watchedToday.has(n)))];
  }));
  const nextNumber = new Map(initialCourses.map(course => [course.id, Number(course.completed) + 1]));
  const baselineDays = baseDays.map(day => {
    const key = dateKey(day.date);
    const isPast = key < todayKeyValue;
    const isToday = key === todayKeyValue;
    const tasks = day.tasks.map(({ course, count }) => {
      const total = Number(course.total);
      const skip = isPast ? new Set() : isToday ? doneBeforeToday.get(course.id) : doneSets.get(course.id);
      let n = nextNumber.get(course.id) || 1;
      const lectureNumbers = [];
      while (lectureNumbers.length < count && n <= total) {
        if (!skip.has(n)) lectureNumbers.push(n);
        n++;
      }
      nextNumber.set(course.id, n);
      return { course, count: lectureNumbers.length, lectureNumbers };
    }).filter(task => task.count > 0);
    return { ...day, goal: tasks.reduce((sum, task) => sum + task.count, 0), tasks };
  });

  // After a replan, every lecture that was still not watched at that moment (including
  // missed ones) is spread evenly from the replan day to the end date. From then on the
  // plan is fixed again: missed lectures stay in the catch-up list and do not move.
  const rebase = latestRebase(sessions);
  let numberedDays = baselineDays;
  if (rebase && rebase.date <= lecturePlanEnd) {
    const doneAtRebase = lectureDoneSets(courses, sessions.filter(session => (Date.parse(session.at) || 0) < rebase.atMs));
    const candidates = new Map(courses.map(course => [course.id, Array.from({ length: Number(course.total) }, (_, i) => i + 1).filter(n => !doneAtRebase.get(course.id).has(n))]));
    const rebaseDates = dates.filter(date => dateKey(date) >= (rebase.from || rebase.date) && dateKey(date) <= lecturePlanEnd);
    const counts = courses.map(course => candidates.get(course.id).length);
    // Split the lectures over the days, then lay every day out for real. A day whose lectures do not
    // fit (lectures of several courses need more breaks than the estimate) gets a lower limit and
    // the split is done again, so no day is planned over a shift or its travel time.
    const limits = new Map();
    const capWithLimits = (date) => {
      const base = lectureDayCap(date);
      const limit = limits.get(dateKey(date));
      return limit === undefined ? base : Math.min(base === null ? Infinity : base, limit);
    };
    // The daily cap already includes shifts, travel, vocabulary, breaks, lunch and time plans.
    // Use that real capacity as the allocation weight too, instead of penalizing work days twice.
    let allocated = allocateLectureDays(courses, counts, rebaseDates, capWithLimits, capWithLimits);
    for (let attempt = 0; attempt < 8; attempt++) {
      let changed = false;
      allocated.forEach(day => {
        if (!day.goal) return;
        const blocks = (planBlocksByDate[dateKey(day.date)] || []).map(minutes => ({ title: '', subject: '', minutes }));
        const out = layoutDay({ date: day.date, wordMinutes: 60, wordSub: '', tasks: day.tasks, timeBlocks: blocks });
        if (out.unplacedLectures > 0) { limits.set(dateKey(day.date), Math.max(0, day.goal - out.unplacedLectures)); changed = true; }
      });
      if (!changed) break;
      allocated = allocateLectureDays(courses, counts, rebaseDates, capWithLimits, capWithLimits);
    }
    lastCoreShortfall = allocated.shortfall || 0;
    const pointer = new Map(courses.map(course => [course.id, 0]));
    const rebuilt = new Map(allocated.map(day => {
      const key = dateKey(day.date);
      const isPast = key < todayKeyValue;
      const isToday = key === todayKeyValue;
      const tasks = day.tasks.map(({ course, count }) => {
        const list = candidates.get(course.id);
        const skip = isPast ? new Set() : isToday ? doneBeforeToday.get(course.id) : doneSets.get(course.id);
        let p = pointer.get(course.id);
        const lectureNumbers = [];
        while (lectureNumbers.length < count && p < list.length) {
          const n = list[p++];
          if (!skip.has(n)) lectureNumbers.push(n);
        }
        pointer.set(course.id, p);
        return { course, count: lectureNumbers.length, lectureNumbers };
      }).filter(task => task.count > 0);
      return [key, { ...day, goal: tasks.reduce((sum, task) => sum + task.count, 0), tasks }];
    }));
    numberedDays = baselineDays.map(day => {
      const key = dateKey(day.date);
      return rebuilt.get(key) || (key >= rebase.date ? { ...day, goal: 0, tasks: [] } : day);
    });
  }

  return numberedDays.map(day => {
    const key = dateKey(day.date);
    // A skip-today replan keeps vocabulary today but removes every lecture from today's plan.
    const skipLecturesToday = Boolean(rebase && rebase.from > rebase.date && key === rebase.date);
    const actualByCourse = courses.map(course =>
      planSessions.filter(session => session.courseId === course.id && session.date === key && !isCatchupSession(session)).length
    );
    // Days before a replan were folded into the new schedule, so nothing counts as missed there.
    const absorbed = Boolean(rebase) && key < rebase.date;
    const missedTasks = key < todayKeyValue && !absorbed
      ? day.tasks.map(({ course, lectureNumbers }) => {
          const missing = lectureNumbers.filter(n => !doneSets.get(course.id).has(n));
          return { course, count: missing.length, lectureNumbers: missing };
        }).filter(task => task.count)
      : [];
    const actualMinutes = sessions.filter(session => session.date === key && !isPseudoSession(session) && !isCatchupSession(session))
      .reduce((sum, session) => sum + Number(session.minutes), 0);
    const vocabularyMinutes = sessions.filter(session => session.date === key && session.kind === '단어 암기' && !isCatchupSession(session))
      .reduce((sum, session) => sum + Number(session.minutes), 0);
    // Missed study never changes later days: it only shows up in the catch-up list.
    const wordRecoveryMinutes = 0;
    // For days before a replan only the lectures that were really watched stay listed;
    // the ones not watched now sit on the new days, so they must not appear twice.
    const keptTasks = skipLecturesToday ? [] : absorbed
      ? day.tasks.map(({ course, lectureNumbers }) => {
          const kept = lectureNumbers.filter(n => doneSets.get(course.id).has(n));
          return { course, count: kept.length, lectureNumbers: kept };
        }).filter(task => task.count)
      : day.tasks;
    return {
      ...day,
      tasks: keptTasks,
      watchedTasks: watchedTasksFor(key, courses, sessions),
      goal: keptTasks.reduce((sum, task) => sum + task.count, 0),
      actualLectures: actualByCourse.reduce((sum, count) => sum + count, 0),
      actualMinutes,
      missedLectures: missedTasks.reduce((sum, task) => sum + task.count, 0),
      absorbed,
      missedTasks,
      missedWordMinutes: key < todayKeyValue && !isNoStudyDay(key) ? Math.max(0, 60 - vocabularyMinutes) : 0,
      wordRecoveryMinutes,
      wordMinutes: isNoStudyDay(key) ? 0 : 60 + wordRecoveryMinutes,
      recoveryLectures: 0,
    };
  });
}
// Start and last day of a course that was added in the app. A "perDay" course ends when its
// remaining lectures are used up, counting only the days that can hold lectures.
const courseWindow = (course) => {
  if (course.method !== 'perDay') return { start: course.start, end: course.end || course.start };
  let left = Math.max(0, Number(course.total) - Number(course.completed));
  const per = Math.max(1, Number(course.perDay) || 1);
  const day = parseDateKey(course.start);
  let end = course.start;
  for (let i = 0; i < 400 && left > 0; i++) {
    const cap = lectureDayCap(day);
    if (lectureDayWeight(day) > 0) { left -= cap != null ? Math.min(per, cap) : per; end = dateKey(day); }
    day.setDate(day.getDate() + 1);
  }
  return { start: course.start, end };
};

// Whole plan: the core courses (unchanged logic) plus courses and time plans added in the app.
function buildLecturePlan(allCourses, sessions = [], today = new Date(), timePlans = []) {
  const coreCourses = allCourses.filter(course => coreCourseIds.has(course.id));
  const extraCourses = allCourses.filter(course => !coreCourseIds.has(course.id));
  if (!extraCourses.length && !timePlans.length) {
    const only = buildCorePlan(coreCourses, sessions, today);
    only.shortfall = lastCoreShortfall;
    return only;
  }
  const windows = new Map(extraCourses.map(course => [course.id, courseWindow(course)]));
  let endKey = lecturePlanEnd;
  windows.forEach(win => { if (win.end > endKey) endKey = win.end; });
  timePlans.forEach(plan => { if (plan.end > endKey) endKey = plan.end; });
  const length = Math.max(lecturePlanDays, Math.round((parseDateKey(endKey) - lecturePlanStart) / 86400000) + 1);
  const dates = makePlanDates(length);
  const coreDays = buildCorePlan(coreCourses, sessions, today, dates);
  const coreShortfall = lastCoreShortfall;
  const todayKeyValue = dateKey(today);
  const rebase = latestRebase(sessions);
  const doneSets = lectureDoneSets(allCourses, sessions);
  const doneBeforeToday = new Map(allCourses.map(course => {
    const watched = new Set(lectureMarkedNumbers(sessions.filter(s => s.courseId === course.id && s.date === todayKeyValue)));
    return [course.id, new Set([...doneSets.get(course.id)].filter(n => !watched.has(n)))];
  }));

  // Lectures of the added courses per day. Like the core plan, the split is fixed when the
  // course is added (or when the schedule is rebuilt), and lecture numbers skip finished ones.
  const extraByDate = new Map();
  extraCourses.forEach(course => {
    const win = windows.get(course.id);
    const useRebase = Boolean(rebase) && rebase.date <= win.end;
    const refMs = useRebase ? rebase.atMs : 0;
    const doneAtRef = lectureDoneSets([course], sessions.filter(s => (Date.parse(s.at) || 0) < refMs)).get(course.id);
    const candidates = Array.from({ length: Number(course.total) }, (_, i) => i + 1).filter(n => !doneAtRef.has(n));
    const rebaseFrom = useRebase ? (rebase.from || rebase.date) : win.start;
    const fromKey = rebaseFrom > win.start ? rebaseFrom : win.start;
    const windowDates = dates.filter(date => { const k = dateKey(date); return k >= fromKey && k <= win.end; });
    let quotas;
    if (course.method === 'perDay') {
      let left = candidates.length;
      const per = Math.max(1, Number(course.perDay) || 1);
      quotas = windowDates.map(date => {
        if (lectureDayWeight(date) <= 0 || left <= 0) return 0;
        const cap = lectureDayCap(date);
        const q = Math.min(left, cap != null ? Math.min(per, cap) : per);
        left -= q;
        return q;
      });
    } else {
      quotas = quotasByWeight(candidates.length, windowDates.map(lectureDayWeight), windowDates.map(lectureDayCap));
    }
    let p = 0;
    windowDates.forEach((date, i) => {
      const key = dateKey(date);
      const skip = key < todayKeyValue ? new Set() : key === todayKeyValue ? doneBeforeToday.get(course.id) : doneSets.get(course.id);
      const numbers = [];
      while (numbers.length < quotas[i] && p < candidates.length) {
        const n = candidates[p++];
        if (!skip.has(n)) numbers.push(n);
      }
      if (numbers.length) {
        const list = extraByDate.get(key) || [];
        list.push({ course, count: numbers.length, lectureNumbers: numbers });
        extraByDate.set(key, list);
      }
    });
  });

  const timeBlocksFor = (date) => {
    const key = dateKey(date);
    if (isNoStudyDay(key)) return [];
    return timePlans
      .filter(plan => plan.start <= key && key <= plan.end && (!plan.weekdays || plan.weekdays.includes(date.getDay())))
      .map(plan => ({ id: plan.id, title: plan.title, subject: plan.subject, minutes: Number(plan.minutes) }));
  };

  const merged = coreDays.map(day => {
    const key = dateKey(day.date);
    const extraTasks = extraByDate.get(key) || [];
    const absorbed = Boolean(day.absorbed);
    const keptExtra = absorbed
      ? extraTasks.map(({ course, lectureNumbers }) => {
          const kept = lectureNumbers.filter(n => doneSets.get(course.id).has(n));
          return { course, count: kept.length, lectureNumbers: kept };
        }).filter(task => task.count)
      : extraTasks;
    const missedExtra = key < todayKeyValue && !absorbed
      ? extraTasks.map(({ course, lectureNumbers }) => {
          const missing = lectureNumbers.filter(n => !doneSets.get(course.id).has(n));
          return { course, count: missing.length, lectureNumbers: missing };
        }).filter(task => task.count)
      : [];
    const actualExtra = extraCourses.reduce((sum, course) => sum + sessions.filter(s => s.courseId === course.id && s.kind === '인강 시청' && s.date === key && !isCatchupSession(s)).length, 0);
    const blocks = timeBlocksFor(day.date);
    const tasks = [...day.tasks, ...keptExtra];
    return {
      ...day,
      tasks,
      watchedTasks: [...day.watchedTasks, ...watchedTasksFor(key, extraCourses, sessions)],
      goal: tasks.reduce((sum, task) => sum + task.count, 0),
      missedTasks: [...day.missedTasks, ...missedExtra],
      missedLectures: day.missedLectures + missedExtra.reduce((sum, task) => sum + task.count, 0),
      actualLectures: day.actualLectures + actualExtra,
      timeBlocks: blocks,
      timeMinutes: blocks.reduce((sum, block) => sum + block.minutes, 0),
    };
  }).filter(day => dateKey(day.date) <= lecturePlanEnd || day.tasks.length > 0 || day.timeBlocks.length > 0);
  merged.shortfall = coreShortfall;
  return merged;
}
function buildStudyBacklog(lecturePlan, sessions, courses) {
  const doneSets = lectureDoneSets(courses, sessions);
  const lectureWatchDates = new Map();
  sessions.filter(session => session.courseId && session.kind === '인강 시청').forEach(session => {
    const number = Number((String(session.memo || '').match(lectureMarkerPattern) || [])[1]);
    if (number) lectureWatchDates.set(`${session.courseId}|${number}`, session.date);
  });
  const completed = new Map();
  sessions.forEach(session => {
    const match = String(session.memo || '').match(/^\[catchup:([^\]]+)\]/);
    if (match) completed.set(match[1], session);
  });
  const pending = [];
  const done = [];
  const rebase = latestRebase(sessions);
  lecturePlan.filter(day => dateKey(day.date) < todayKey()).forEach(day => {
    const dueDate = dateKey(day.date);
    // Days before a replan were folded into the new schedule, so they are not listed again.
    day.tasks.filter(() => !rebase || dueDate >= rebase.date).forEach(({ course, lectureNumbers }) => {
      lectureNumbers.forEach(number => {
        const id = `lecture|${dueDate}|${course.id}|${number}`;
        const item = { id, type: 'lecture', number, date: day.date, course, subject: course.subject, title: course.title.replace(/^\[\d+\]\s*/, ''), minutes: 60 };
        const watchedOn = lectureWatchDates.get(`${course.id}|${number}`);
        if (!doneSets.get(course.id)?.has(number)) pending.push(item);
        else if (watchedOn && watchedOn > dueDate) done.push({ ...item, completedDate: watchedOn });
      });
    });
    (day.timeBlocks || []).forEach(block => {
      const recorded = sessions.filter(s => s.date === dueDate && String(s.memo || '').includes(`[plan:${block.id}]`) && !isCatchupSession(s)).reduce((sum, s) => sum + Number(s.minutes), 0);
      const short = block.minutes - recorded;
      const id = `plan|${dueDate}|${block.id}`;
      const item = { id, type: 'plan', date: day.date, subject: block.subject, title: block.title, minutes: Math.max(0, short) };
      const completion = completed.get(id);
      if (completion) done.push({ ...item, minutes: Number(completion.minutes) || item.minutes, completedDate: completion.date });
      else if (short > 0) pending.push(item);
    });
    if (day.missedWordMinutes > 0) {
      const id = `words|${dueDate}`;
      const item = { id, type: 'words', date: day.date, subject: '영어', title: '영단어 암기', minutes: day.missedWordMinutes };
      const completion = completed.get(id);
      (completion ? done : pending).push(completion ? { ...item, completedDate: completion.date } : item);
    }
  });
  return { pending, done };
}

function friendlyAuthError(error) {
  const message = error?.message || String(error);
  if (error?.code === 'over_email_send_rate_limit' || /email rate limit exceeded/i.test(message)) {
    return 'Supabase 기본 이메일 발송 한도(프로젝트당 시간당 2통)를 넘었어. 한 시간 정도 기다린 뒤 다시 시도하거나 Custom SMTP를 설정해줘.';
  }
  if (error?.code === 'over_request_rate_limit') {
    return '짧은 시간에 요청이 많았어. 몇 분 뒤 다시 시도해줘.';
  }
  return message;
}

function App() {
  const [data, setData] = useState(() => {
    const initial = addLocalIds(withDerivedProgress(load()));
    try { localStorage.setItem('pass-note', JSON.stringify(initial)); } catch { /* Keep the in-memory copy when storage is unavailable. */ }
    return initial;
  });
  const [tab, setTab] = useState(() => {
    try { const saved = localStorage.getItem('pass-note-tab'); return tabLabels.includes(saved) ? saved : '홈'; } catch { return '홈'; }
  });
  useEffect(() => { try { localStorage.setItem('pass-note-tab', tab); } catch { /* Remembering the tab is optional. */ } }, [tab]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [modal, setModal] = useState('');
  const [weekShift, setWeekShift] = useState(0);
  const [form, setForm] = useState({ subject: '영어', kind: '복습·문제풀이', minutes: 60, memo: '', courseId: '', lecture: '' });
  const [goalInput, setGoalInput] = useState('');
  const [examForm, setExamForm] = useState({ id: '', name: '', track: '일반행정', date: '' });
  const [replanAsk, setReplanAsk] = useState(null);
  const [planForm, setPlanForm] = useState({ id: '', kind: 'lecture', subject: '국어', title: '', total: '', done: '0', method: 'deadline', start: '2026-12-09', end: '', perDay: '2', minutes: '120', weekdays: [0, 1, 2, 3, 4, 5, 6] });
  const [eventForm, setEventForm] = useState({ id: '', title: '', date: '', start: '14:00', end: '16:00', allDay: false, travel: '15' });
  const [goalNote, setGoalNote] = useState('');
  const [tripForm, setTripForm] = useState({ route: '', minutes: 10, note: '도보' });
  const [toast, setToast] = useState('');
  const [authUser, setAuthUser] = useState(null);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authMode, setAuthMode] = useState('login');
  const [authMessage, setAuthMessage] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [syncReady, setSyncReady] = useState(false);
  const [authChecked, setAuthChecked] = useState(!supabase);
  const [syncStatus, setSyncStatus] = useState(supabaseConfigured ? 'signed-out' : 'local-only');
  const authCallbackHandled = useRef(false);
  const dataRef = useRef(data);
  dataRef.current = data;
  const changeCount = useRef(0);
  const pulling = useRef(false);
  const syncedRef = useRef(null);
  if (syncedRef.current === null) {
    try { syncedRef.current = new Set(JSON.parse(localStorage.getItem('pass-note-synced') || '[]')); } catch { syncedRef.current = new Set(); }
  }
  const markSynced = (sessions) => {
    syncedRef.current = new Set(sessions.map(session => session.localId || session.at));
    try { localStorage.setItem('pass-note-synced', JSON.stringify([...syncedRef.current])); } catch { /* Sync still works without the saved list. */ }
  };
  const save = (next, removedSessionIds = []) => {
    const normalized = addLocalIds(withDerivedProgress(next));
    changeCount.current += 1;
    setData(normalized);
    try { localStorage.setItem('pass-note', JSON.stringify(normalized)); } catch { /* Keep the in-memory copy when storage is unavailable. */ }
    if (supabase && authUser && syncReady) {
      setSyncStatus('syncing');
      writeRemoteData(supabase, authUser.id, normalized, removedSessionIds, syncedRef.current)
        .then(() => {
          clearExpiredScheduleDeletions(removedSessionIds);
          markSynced(normalized.sessions);
          setSyncStatus('synced');
        })
        .catch(error => { setSyncStatus('error'); setAuthMessage(`동기화에 실패했어: ${error.message}`); });
    }
  };

  // Expired schedule entries no longer affect the timetable. Remove only special-event
  // records; study history, completion records, and course progress are preserved.
  useEffect(() => {
    const expired = data.sessions.filter(session => {
      if (session.kind !== '특별일정') return false;
      const entry = parseEvent(session);
      return !entry || entry.date < todayKey();
    });
    if (!expired.length) return;
    const removedIds = expired.map(session => session.localId || session.at);
    if (supabase) {
      const pending = readExpiredScheduleDeletions();
      removedIds.forEach(id => pending.add(id));
      writeExpiredScheduleDeletions(pending);
    }
    const removed = new Set(removedIds);
    save({ ...data, sessions: data.sessions.filter(session => !removed.has(session.localId || session.at)) }, removedIds);
  }, [data]);

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (active) { setAuthUser(session?.user ?? null); setAuthChecked(true); }
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (active) setAuthUser(session?.user ?? null);
      if (active && event === 'PASSWORD_RECOVERY') { setAuthMode('set-password'); setTab('설정'); }
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!supabase || authCallbackHandled.current) return;
    const currentUrl = new URL(window.location.href);
    const tokenHash = currentUrl.searchParams.get('token_hash');
    const hashParams = new URLSearchParams(currentUrl.hash.slice(1));
    const authError = currentUrl.searchParams.get('error_description') || hashParams.get('error_description') || currentUrl.searchParams.get('error') || hashParams.get('error_code') || hashParams.get('error');
    if (authError) {
      authCallbackHandled.current = true;
      setAuthMessage(`이메일 로그인에 실패했어: ${authError}`);
      setTab('설정');
      window.history.replaceState({}, document.title, currentUrl.pathname);
      return;
    }
    if (!tokenHash) return;
    authCallbackHandled.current = true;
    setAuthMessage('이메일 링크를 확인하고 있어…');
    setTab('설정');
    const type = currentUrl.searchParams.get('type') || 'email';
    if (type === 'recovery') setAuthMode('set-password');
    supabase.auth.verifyOtp({ token_hash: tokenHash, type })
      .then(({ data: result, error }) => {
        window.history.replaceState({}, document.title, currentUrl.pathname);
        if (error) {
          setAuthMessage(`로그인 링크를 확인하지 못했어: ${error.message}`);
          return;
        }
        if (result.user) setAuthUser(result.user);
        setAuthMessage('로그인됐어. 계정 기록을 불러오는 중이야.');
      })
      .catch(error => setAuthMessage(`로그인 링크를 확인하지 못했어: ${error.message}`));
  }, []);

  useEffect(() => {
    if (!supabase || !authUser) {
      setSyncReady(false);
      setSyncStatus(supabaseConfigured ? 'signed-out' : 'local-only');
      return undefined;
    }
    let active = true;
    setSyncReady(false);
    setSyncStatus('syncing');
    (async () => {
      try {
        const local = addLocalIds(load());
        const remote = await readRemoteData(supabase, authUser.id);
        remote.courses = remote.courses.filter(course => coreCourseIds.has(course.id));
        const pendingDeletionIds = readExpiredScheduleDeletions();
        remote.sessions = remote.sessions.filter(session => !pendingDeletionIds.has(session.localId));
        const merged = withDerivedProgress(reconcileStudyData(remote, local, syncedRef.current));
        localStorage.setItem('pass-note', JSON.stringify(merged));
        setData(merged);
        await writeRemoteData(supabase, authUser.id, merged, [...pendingDeletionIds], new Set(remote.sessions.map(session => session.localId)));
        clearExpiredScheduleDeletions([...pendingDeletionIds]);
        markSynced(merged.sessions);
        if (active) { setSyncReady(true); setSyncStatus('synced'); setAuthMessage('이 기기의 기록을 계정과 동기화했어.'); }
      } catch (error) {
        if (active) { setSyncReady(false); setSyncStatus('error'); setAuthMessage(`연결에 실패했어: ${error.message} · Supabase SQL 적용 여부를 확인해줘.`); }
      }
    })();
    return () => { active = false; };
  }, [authUser?.id]);

  // Keep this device up to date with changes made on other devices.
  useEffect(() => {
    if (!supabase || !authUser || !syncReady) return undefined;
    let active = true;
    const pull = async () => {
      if (!active || pulling.current || document.visibilityState === 'hidden') return;
      pulling.current = true;
      const before = changeCount.current;
      try {
        const remote = await readRemoteData(supabase, authUser.id);
        remote.courses = remote.courses.filter(course => coreCourseIds.has(course.id));
        // Skip if the user saved something while we were reading; the next pull will catch up.
        if (!active || changeCount.current !== before) return;
        const local = dataRef.current;
        const merged = withDerivedProgress(reconcileStudyData(remote, local, syncedRef.current));
        const signature = (value) => value.sessions.map(session => session.localId).sort().join('|') + '#' + value.courses.map(course => `${course.id}:${course.completed}`).join(',');
        if (signature(merged) !== signature(local)) {
          // Keep the previous copy in case records were dropped by mistake.
          if (merged.sessions.length < local.sessions.length) { try { localStorage.setItem('pass-note-prev', JSON.stringify(local)); } catch { /* Optional safety copy. */ } }
          try { localStorage.setItem('pass-note', JSON.stringify(merged)); } catch { /* Keep the in-memory copy. */ }
          setData(merged);
        }
        const remoteIds = new Set(remote.sessions.map(session => session.localId));
        if (merged.sessions.some(session => Number(session.minutes) > 0 && !remoteIds.has(session.localId))) {
          await writeRemoteData(supabase, authUser.id, merged, [], remoteIds);
        }
        markSynced(merged.sessions);
        setSyncStatus('synced');
      } catch (error) {
        setSyncStatus('error');
        setAuthMessage(`다른 기기의 기록을 불러오지 못했어: ${error.message}`);
      } finally { pulling.current = false; }
    };
    const timer = setInterval(pull, 15000);
    window.addEventListener('focus', pull);
    document.addEventListener('visibilitychange', pull);
    window.addEventListener('online', pull);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', pull); document.removeEventListener('visibilitychange', pull); window.removeEventListener('online', pull); };
  }, [authUser?.id, syncReady]);

  // One-time migration for old plans. Never overwrite a user's explicit replan:
  // current versions carry manual:true; older "today is vocabulary only" replans
  // are recognized by their from date being later than the record date.
  const rebuiltOnce = useRef(false);
  useEffect(() => {
    if (rebuiltOnce.current || !authChecked) return;
    if (supabase && authUser && !syncReady) return;
    rebuiltOnce.current = true;
    const current = dataRef.current;
    const existingRebase = latestRebase(current.sessions);
    if (existingRebase && (existingRebase.manual || existingRebase.v >= 2 || existingRebase.from > existingRebase.date)) return;
    if (!current.sessions.some(s => !isPseudoSession(s))) return;
    const at = new Date().toISOString();
    const session = { subject: '계획', kind: '계획', minutes: 1, memo: JSON.stringify({ date: todayKey(), from: todayKey(), at, v: 2, manual: false }), date: todayKey(), at };
    const old = current.sessions.filter(s => s.kind === '계획');
    save({ ...current, sessions: [session, ...current.sessions.filter(s => s.kind !== '계획')] }, old.map(s => s.localId || s.at));
    setToast('종료일 변경에 따라 기존 계획을 한 번 갱신했어요');
    setTimeout(() => setToast(''), 6000);
  }, [authChecked, authUser?.id, syncReady]);

  const signInWithPassword = async (event) => {
    event.preventDefault();
    if (!supabase) return;
    setAuthBusy(true); setAuthMessage('');
    try {
      const { data: result, error } = await supabase.auth.signInWithPassword({ email: authEmail.trim(), password: authPassword });
      if (error) setAuthMessage(`로그인하지 못했어: ${friendlyAuthError(error)}`);
      else if (result.user) { setAuthUser(result.user); setAuthMessage('로그인됐어. 기록을 불러오는 중이야.'); }
    } catch (error) {
      setAuthMessage(`로그인하지 못했어: ${friendlyAuthError(error)}`);
    } finally { setAuthBusy(false); }
  };
  const signUpWithPassword = async (event) => {
    event.preventDefault();
    if (!supabase) return;
    if (authPassword.length < 8) { setAuthMessage('비밀번호는 8자 이상으로 입력해줘.'); return; }
    if (authPassword !== confirmPassword) { setAuthMessage('비밀번호가 서로 달라. 다시 확인해줘.'); return; }
    setAuthBusy(true); setAuthMessage('');
    try {
      const { data: result, error } = await supabase.auth.signUp({ email: authEmail.trim(), password: authPassword, options: { emailRedirectTo: window.location.origin } });
      if (error) setAuthMessage(`가입하지 못했어: ${friendlyAuthError(error)}`);
      else if (result.session && result.user) { setAuthUser(result.user); setAuthMessage('가입과 로그인이 완료됐어.'); }
      else setAuthMessage('가입 요청을 보냈어. 이메일 확인 링크를 눌러 가입을 마쳐줘.');
    } catch (error) {
      setAuthMessage(`가입하지 못했어: ${friendlyAuthError(error)}`);
    } finally { setAuthBusy(false); }
  };
  const sendPasswordReset = async (event) => {
    event.preventDefault();
    if (!supabase || !authEmail.trim()) return;
    setAuthBusy(true); setAuthMessage('');
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(authEmail.trim(), { redirectTo: window.location.origin });
      setAuthMessage(error ? `재설정 메일을 보내지 못했어: ${friendlyAuthError(error)}` : '비밀번호 재설정 메일을 보냈어. 메일의 링크를 열어 새 비밀번호를 설정해줘.');
    } catch (error) {
      setAuthMessage(`재설정 메일을 보내지 못했어: ${friendlyAuthError(error)}`);
    } finally { setAuthBusy(false); }
  };
  const updatePassword = async (event) => {
    event.preventDefault();
    if (!supabase) return;
    if (authPassword.length < 8) { setAuthMessage('비밀번호는 8자 이상으로 입력해줘.'); return; }
    if (authPassword !== confirmPassword) { setAuthMessage('비밀번호가 서로 달라. 다시 확인해줘.'); return; }
    setAuthBusy(true); setAuthMessage('');
    try {
      const { error } = await supabase.auth.updateUser({ password: authPassword });
      if (error) setAuthMessage(`비밀번호를 바꾸지 못했어: ${friendlyAuthError(error)}`);
      else { setAuthMode('login'); setAuthPassword(''); setConfirmPassword(''); setAuthMessage('비밀번호를 설정했어. 이제 이메일과 비밀번호로 로그인하면 돼.'); }
    } catch (error) {
      setAuthMessage(`비밀번호를 바꾸지 못했어: ${friendlyAuthError(error)}`);
    } finally { setAuthBusy(false); }
  };
  const signOut = async () => { await supabase?.auth.signOut(); setAuthMessage('로그아웃했어. 기록은 이 기기에 남아 있어.'); };
  const hasCustomExams = data.sessions.some(s => s.kind === '시험');
  const examList = hasCustomExams
    ? data.sessions.filter(s => s.kind === '시험').sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).map(parseExam).filter(Boolean)
    : defaultExams;
  const nearest = nearestExam(examList);
  const hasCustomEvents = data.sessions.some(s => s.kind === '특별일정');
  const savedEvents = hasCustomEvents
    ? data.sessions.filter(s => s.kind === '특별일정').sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).map(parseEvent).filter(Boolean)
    : defaultEvents).filter(entry => entry.date >= todayKey());
  // Keep these requested shifts active only while they can still affect the timetable.
  // On Dec 21, preserve an existing shift's end time; otherwise extend the regular 20:00–24:00 shift.
  const eventList = [
    { date: '2026-12-17', title: '편의점 추가 근무', start: '20:00', end: '24:00' },
    { date: '2026-12-21', title: '편의점 근무', start: '16:00', end: '24:00' },
  ].filter(update => update.date >= todayKey()).reduce((events, update) => {
    const index = events.findIndex(entry => entry.date === update.date && /근무|편의점/.test(entry.title || ''));
    if (index < 0) return [...events, { ...update, id: update.date === '2026-12-17' ? 'ev-1217' : 'ev-1221', travel: TRAVEL_MINUTES }];
    return events.map((entry, i) => i !== index ? entry : update.date === '2026-12-21'
      ? { ...entry, start: update.start }
      : { ...entry, start: update.start, end: update.end });
  }, savedEvents).slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.start || '').localeCompare(String(b.start || '')));
  specialEvents = eventsToMap(eventList);
  // Courses and time plans added in the app. Their progress is derived from the records, too.
  const { planItems, timePlans, allCourses } = useMemo(() => {
    const items = data.sessions.filter(s => s.kind === '학습계획').sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).map(parseStudyPlan).filter(Boolean);
    const base = items.filter(p => p.kind === 'lecture').map(planToCourse);
    const sets = lectureDoneSets(base, data.sessions);
    const custom = base.map(course => ({ ...course, completed: Math.min(course.total, sets.get(course.id).size) }));
    return { planItems: items, timePlans: items.filter(p => p.kind === 'time'), allCourses: [...data.courses, ...custom] };
  }, [data.courses, data.sessions]);
  // Time plans per day (lengths of the blocks), used to work out how many lectures still fit.
  planBlocksByDate = (() => {
    const map = {};
    timePlans.forEach(plan => {
      const day = parseDateKey(plan.start);
      for (let i = 0; i < 400 && dateKey(day) <= plan.end; i++) {
        const key = dateKey(day);
        if (!isNoStudyDay(key) && (!plan.weekdays || plan.weekdays.includes(day.getDay()))) (map[key] ||= []).push(Number(plan.minutes));
        day.setDate(day.getDate() + 1);
      }
    });
    return map;
  })();
  refreshCapacityCache();
  const sessionsToday = data.sessions.filter((s) => s.date === todayKey() && !isPseudoSession(s));
  const extraSessionsToday = sessionsToday.filter(s => String(s.memo || '').startsWith('[extra]')).sort(newestFirst);
  const savedMemos = [
    ...data.sessions.filter(s => s.kind === '메모').map(s => ({ key: s.at, date: s.date, text: cleanMemo(s.memo), at: s.at })),
    ...Object.entries(data.dailyGoals || {}).filter(([, v]) => v?.note).map(([date, v]) => ({ key: `legacy-${date}`, date, text: v.note, legacy: true })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 30);
  const todayGoals = data.dailyGoals?.[todayKey()] || { tasks: [], note: '' };
  const todayMinutes = sessionsToday.filter(s => !isCatchupSession(s)).reduce((a, s) => a + Number(s.minutes), 0);
  const courseCompleted = allCourses.reduce((sum,c)=>sum+Number(c.completed),0);
  const courseTotal = allCourses.reduce((sum,c)=>sum+Number(c.total),0);
  const lecturePlan = useMemo(() => buildLecturePlan(allCourses, data.sessions, new Date(), timePlans), [allCourses, data.sessions, timePlans]);
  const planShortfall = lecturePlan.shortfall || 0;
  const studyBacklog = useMemo(() => buildStudyBacklog(lecturePlan, data.sessions, allCourses), [lecturePlan, data.sessions, allCourses]);
  const lectureDone = useMemo(() => lectureDoneSets(allCourses, data.sessions), [allCourses, data.sessions]);
  const isLectureDone = (courseId, number) => lectureDone.get(courseId)?.has(number) || false;
  const todayPlan = lecturePlan.find(day => dateKey(day.date) === todayKey());
  const futureLectureDays = lecturePlan.filter(day => dateKey(day.date) >= todayKey()).length;
  const todayActualLectures = sessionsToday.filter(session => session.courseId && session.kind === '인강 시청' && !isCatchupSession(session)).length;
  const todayActualWords = sessionsToday.filter(session => session.kind === '단어 암기' && !String(session.memo || '').startsWith('[catchup:')).reduce((sum, session) => sum + Number(session.minutes), 0);
  const todayUnfinishedLectures = todayPlan ? todayPlan.tasks.reduce((sum, { course, lectureNumbers }) => sum + lectureNumbers.filter(n => !isLectureDone(course.id, n)).length, 0) : 0;
  const todayUnfinishedMinutes = todayPlan ? todayUnfinishedLectures * 60 + Math.max(0, todayPlan.wordMinutes - todayActualWords) : 0;
  const todayActualLecturesByCourse = Object.fromEntries(allCourses.map(course => [course.id, sessionsToday.filter(session => session.courseId === course.id && session.kind === '인강 시청').length]));
  const todayGoalLectureTasks = (todayPlan?.tasks || []).flatMap(({ course, count, lectureNumbers = [] }) => Array.from({ length: count }, (_, index) => ({ course, lectureNumber: lectureNumbers[index] || Number(course.completed) - todayActualLecturesByCourse[course.id] + index + 1, key: `lecture:${course.id}:${lectureNumbers[index] || index + 1}` })));
  const todayGoalCompleted = todayGoalLectureTasks.reduce((sum, task) => sum + (isLectureDone(task.course.id, task.lectureNumber) ? 1 : 0), 0) + (todayGoals.tasks || []).filter(task => task.done).length;
  const todayGoalTotal = todayGoalLectureTasks.length + (todayGoals.tasks || []).length;
  const todayTimeBlocks = todayPlan?.timeBlocks || [];
  const blockRecorded = (block) => sessionsToday.filter(s => String(s.memo || '').includes(`[plan:${block.id}]`) && !isCatchupSession(s)).reduce((sum, s) => sum + Number(s.minutes), 0);
  const wordPlanMinutes = todayPlan?.wordMinutes ?? 60;
  const todayWordsDone = wordPlanMinutes > 0 && todayActualWords >= wordPlanMinutes;
  const todayStudyTotal = todayGoalLectureTasks.length + (wordPlanMinutes > 0 ? 1 : 0) + todayTimeBlocks.length;
  const todayStudyDone = todayGoalLectureTasks.filter(task => isLectureDone(task.course.id, task.lectureNumber)).length + (todayWordsDone ? 1 : 0) + todayTimeBlocks.filter(block => blockRecorded(block) >= block.minutes).length;  const weekStart = useMemo(() => { const d = studyDate(weekShift * 7); d.setDate(d.getDate() - (d.getDay() + 6) % 7); d.setHours(0, 0, 0, 0); return d; }, [weekShift]);
  const weekDates = Array.from({ length: 7 }, (_, i) => { const d = new Date(weekStart); d.setDate(d.getDate() + i); return d; });
  const weekSessions = data.sessions.filter((s) => !isPseudoSession(s) && s.date >= dateKey(weekDates[0]) && s.date <= dateKey(weekDates[6])).sort(newestFirst);
  const weekMinutes = weekSessions.reduce((a, s) => a + Number(s.minutes), 0);
  const weekTargetHours = weekDates.reduce((sum, d) => sum + dayTarget(d, lecturePlan), 0);
  const weekTargetMinutes = weekTargetHours * 60;
  const formCourse = allCourses.find(course => course.id === form.courseId) || allCourses[0];
  const formLectureOptions = formCourse ? Array.from({ length: Number(formCourse.total) }, (_, i) => i + 1).filter(n => !isLectureDone(formCourse.id, n)) : [];
  const formLecture = formLectureOptions.includes(Number(form.lecture)) ? Number(form.lecture) : formLectureOptions[0];
  const addSession = (e) => {
    e.preventDefault();
    const { courseId, lecture, ...rest } = form;
    if (form.kind === '인강 시청') {
      if (!formCourse || !formLecture) { setToast('기록할 과정과 강의 번호를 골라줘'); setTimeout(() => setToast(''), 2400); return; }
      const extra = form.memo.trim() ? ` · ${form.memo.trim()}` : '';
      const session = { subject: formCourse.subject, kind: '인강 시청', courseId: formCourse.id, minutes: Number(form.minutes), memo: `[extra][lec:${formLecture}] ${formCourse.title} · ${formLecture}강 수강 완료${extra}`, date: todayKey(), at: new Date().toISOString() };
      save({ ...data, courses: data.courses.map(c => c.id === formCourse.id ? { ...c, completed: Number(c.completed) + 1 } : c), sessions: [session, ...data.sessions] });
      setForm({ ...form, memo: '', lecture: '' });
      setModal(''); setToast(`${formCourse.subject} ${formLecture}강 수료로 기록했어요`); setTimeout(() => setToast(''), 2400);
      return;
    }
    save({ ...data, sessions: [{ ...rest, memo: `[extra] ${form.memo || ''}`.trim(), minutes: Number(form.minutes), date: todayKey(), at: new Date().toISOString() }, ...data.sessions] });
    setModal(''); setToast('공부 기록을 저장했어요'); setTimeout(() => setToast(''), 2400);
  };
  const addTrip = (e) => { e.preventDefault(); save({ ...data, trips: [...data.trips, { ...tripForm, minutes: Number(tripForm.minutes) }] }); setTripForm({ route: '', minutes: 10, note: '도보' }); setModal(''); };
  const addDailyGoal = (e) => {
    e.preventDefault();
    const title = goalInput.trim();
    if (!title) return;
    const dailyGoals = {
      ...(data.dailyGoals || {}),
      [todayKey()]: { ...todayGoals, tasks: [...(todayGoals.tasks || []), { id: `${Date.now()}`, title, done: false }] },
    };
    save({ ...data, dailyGoals });
    setGoalInput('');
  };
  const toggleDailyGoal = (id) => {
    const dailyGoals = {
      ...(data.dailyGoals || {}),
      [todayKey()]: { ...todayGoals, tasks: (todayGoals.tasks || []).map(task => task.id === id ? { ...task, done: !task.done } : task) },
    };
    save({ ...data, dailyGoals });
  };
  // Memos are stored as 1-minute placeholder sessions (the database requires minutes > 0, and they are excluded from study totals) so they sync to every device like other records.
  const saveDailyGoalNote = () => {
    const text = goalNote.trim();
    if (!text) return;
    const session = { subject: '메모', kind: '메모', minutes: 1, memo: text, date: todayKey(), at: new Date().toISOString() };
    save({ ...data, sessions: [session, ...data.sessions] });
    setGoalNote('');
    setToast('메모를 저장했어');
    setTimeout(() => setToast(''), 2200);
  };
  const deleteMemo = (memo) => {
    if (memo.legacy) {
      save({ ...data, dailyGoals: { ...(data.dailyGoals || {}), [memo.date]: { ...data.dailyGoals[memo.date], note: '' } } });
      return;
    }
    const removed = data.sessions.find(s => s.at === memo.at);
    save({ ...data, sessions: data.sessions.filter(s => s.at !== memo.at) }, removed ? [removed.localId || removed.at] : []);
  };
  const completeLecture = (course, number) => {
    if (!course) return;
    const doneSet = lectureDone.get(course.id) || new Set();
    const lectureNumber = number || nextUndoneLecture(course, doneSet);
    if (!lectureNumber || doneSet.has(lectureNumber) || Number(course.completed) >= Number(course.total)) return;
    const nextCourse = { ...course, completed: Number(course.completed) + 1 };
    const pastItem = studyBacklog.pending.find(item => item.type === 'lecture' && item.course.id === course.id && item.number === lectureNumber);
    const memo = `${pastItem ? '[catchup]' : ''}[lec:${lectureNumber}] ${course.title} · ${lectureNumber}강 수강 완료${pastItem ? ' (미완료분 보충)' : ''}`;
    const session = { subject: course.subject, kind: '인강 시청', courseId: course.id, minutes: 60, memo, date: todayKey(), at: new Date().toISOString() };
    save({ ...data, courses: data.courses.map(c => c.id === course.id ? nextCourse : c), sessions: [session, ...data.sessions] });
    setToast(pastItem ? `${course.title} ${lectureNumber}강 보충 완료 · 1시간 기록` : `${course.title} ${lectureNumber}강 완료 · 1시간 기록`);
    setTimeout(() => setToast(''), 2600);
  };
  const recordCatchup = (item) => {
    if (item.type === 'lecture') {
      completeLecture(allCourses.find(entry => entry.id === item.course.id), item.number);
      return;
    }
    const at = new Date().toISOString();
    const marker = `[catchup:${item.id}]`;
    if (item.type === 'plan') {
      const planSession = { subject: item.subject, kind: '복습·문제풀이', minutes: item.minutes, memo: `${marker} ${item.title} · ${new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric'}).format(item.date)} 미완료분 보충`, date: todayKey(), at };
      save({ ...data, sessions: [planSession, ...data.sessions] });
      setToast(`${item.title} ${fmtMinutes(item.minutes)} 보충 완료로 기록했어`);
      setTimeout(() => setToast(''), 2600);
      return;
    }
    const session = { subject: '영어', kind: '단어 암기', minutes: item.minutes, memo: `${marker} ${new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric'}).format(item.date)} 미완료분 보충`, date: todayKey(), at };
    save({ ...data, sessions: [session, ...data.sessions] });
    setToast(`영단어 ${fmtMinutes(item.minutes)} 보충 완료로 기록했어`);
    setTimeout(() => setToast(''), 2600);
  };
  const completeWords = () => {
    const minutes = wordPlanMinutes - todayActualWords;
    if (minutes <= 0) return;
    const session = { subject: '영어', kind: '단어 암기', minutes, memo: '영단어 암기 완료', date: todayKey(), at: new Date().toISOString() };
    save({ ...data, sessions: [session, ...data.sessions] });
    setToast(`영단어 ${fmtMinutes(minutes)} 완료로 기록했어`);
    setTimeout(() => setToast(''), 2600);
  };  const removeSessions = (ats) => {
    const removed = data.sessions.filter(session => ats.includes(session.at));
    if (!removed.length) return false;
    save({ ...data, sessions: data.sessions.filter(session => !ats.includes(session.at)) }, removed.map(session => session.localId || session.at));
    return true;
  };
  const undoLecture = (course, number) => {
    const own = data.sessions.filter(session => session.courseId === course.id && session.kind === '인강 시청');
    const numbered = own.filter(session => Number((String(session.memo || '').match(lectureMarkerPattern) || [])[1]) === number).sort(newestFirst)[0];
    const todayUnnumbered = own.filter(session => session.date === todayKey() && !lectureMarkerPattern.test(String(session.memo || ''))).sort(newestFirst)[0];
    const target = numbered || todayUnnumbered;
    if (target && removeSessions([target.at])) setToast(`${course.subject} ${number}강 완료를 취소했어`);
    else setToast('이전에 끝낸 강의라 여기서는 취소할 수 없어');
    setTimeout(() => setToast(''), 2600);
  };
  const undoWords = () => {
    let total = todayActualWords;
    const removeAts = [];
    for (const session of sessionsToday.filter(s => s.kind === '단어 암기' && !String(s.memo || '').startsWith('[catchup:')).sort(newestFirst)) {
      if (total < wordPlanMinutes) break;
      removeAts.push(session.at);
      total -= Number(session.minutes);
    }
    if (removeSessions(removeAts)) setToast('영단어 완료를 취소했어');
    setTimeout(() => setToast(''), 2600);
  };  // Rewrites the whole exam list (delete old placeholder sessions, create the new ones).
  const commitExams = (nextList) => {
    const old = data.sessions.filter(s => s.kind === '시험');
    const base = Date.now();
    const created = (nextList.length ? nextList : [{ empty: true, name: '(없음)' }]).map((exam, index) => ({
      subject: '시험', kind: '시험', minutes: 1, memo: JSON.stringify(exam), date: todayKey(), at: new Date(base + index).toISOString(),
    }));
    save({ ...data, sessions: [...created, ...data.sessions.filter(s => s.kind !== '시험')] }, old.map(s => s.localId || s.at));
  };
  const saveExam = (event) => {
    event.preventDefault();
    const name = examForm.name.trim();
    if (!name) return;
    const entry = { id: examForm.id || `exam-${Date.now()}`, name, track: examForm.track.trim(), date: examForm.date || null, short: examForm.id ? (examList.find(e => e.id === examForm.id)?.short || '') : '' };
    commitExams(examForm.id ? examList.map(e => e.id === entry.id ? entry : e) : [...examList, entry]);
    setModal('');
    setToast(examForm.id ? '시험 정보를 수정했어요' : '시험을 추가했어요');
    setTimeout(() => setToast(''), 2400);
  };
  const deleteExam = (exam) => { commitExams(examList.filter(e => e.id !== exam.id)); };
  const openExamForm = (exam) => { setExamForm(exam ? { id: exam.id, name: exam.name, track: exam.track || '', date: exam.date || '' } : { id: '', name: '', track: '일반행정', date: '' }); setModal('exam'); };
  // Restore records from a backup file (설정 > 기록 백업 다운로드). Only records this device
  // does not have yet are added, then they are uploaded again.
  const importBackup = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = Array.isArray(parsed.sessions) ? parsed.sessions.filter(s => s && s.date && s.kind && Number(s.minutes) > 0) : [];
      const have = new Set(data.sessions.map(s => s.localId || s.at));
      const fresh = incoming.map(s => ({ ...s, localId: s.localId || s.at })).filter(s => !have.has(s.localId));
      const freshIds = new Set(fresh.map(s => s.localId));
      syncedRef.current = new Set([...syncedRef.current].filter(id => !freshIds.has(id)));
      save({ ...data, sessions: [...data.sessions, ...fresh], dailyGoals: { ...(parsed.dailyGoals || {}), ...(data.dailyGoals || {}) } });
      setToast(fresh.length ? `백업에서 기록 ${fresh.length}개를 불러왔어요` : '새로 불러올 기록이 없어요 (이미 모두 있어요)');
    } catch {
      setToast('백업 파일을 읽지 못했어요');
    }
    setTimeout(() => setToast(''), 3200);
  };
  const activeRebase = latestRebase(data.sessions);
  const startReplan = (skipToday = false) => {
    // An in-app confirmation is used because browser dialogs can be blocked silently on phones.
    setReplanAsk({ skipToday });
  };
  const performReplan = (skipToday = false) => {
    setReplanAsk(null);
    const from = skipToday ? dateKey(studyDate(1)) : todayKey();
    const at = new Date().toISOString();
    const session = { subject: '계획', kind: '계획', minutes: 1, memo: JSON.stringify({ date: todayKey(), from, at, v: 2, manual: true }), date: todayKey(), at };
    const old = data.sessions.filter(s => s.kind === '계획');
    save({ ...data, sessions: [session, ...data.sessions.filter(s => s.kind !== '계획')] }, old.map(s => s.localId || s.at));
    setToast(`남은 양을 기준으로 일정을 다시 만들었어요 (${skipToday ? '내일' : '오늘'}부터 12월 24일까지)`);
    setTimeout(() => setToast(''), 3600);
  };
  const undoReplan = () => {
    const old = data.sessions.filter(s => s.kind === '계획');
    if (!old.length) return;
    save({ ...data, sessions: data.sessions.filter(s => s.kind !== '계획') }, old.map(s => s.localId || s.at));
    setToast('원래 일정으로 되돌렸어요');
    setTimeout(() => setToast(''), 2600);
  };
  // Special events are saved like exams: 1-minute placeholder records of kind '특별일정'.
  const commitEvents = (nextList) => {
    const old = data.sessions.filter(s => s.kind === '특별일정');
    const base = Date.now();
    const created = (nextList.length ? nextList : [{ empty: true, date: '-', title: '-' }]).map((entry, index) => ({
      subject: '특별일정', kind: '특별일정', minutes: 1, memo: JSON.stringify(entry), date: todayKey(), at: new Date(base + index).toISOString(),
    }));
    save({ ...data, sessions: [...created, ...data.sessions.filter(s => s.kind !== '특별일정')] }, old.map(s => s.localId || s.at));
  };
  const saveEvent = (event) => {
    event.preventDefault();
    const end = eventForm.end === '00:00' ? '24:00' : eventForm.end;
    if (!eventForm.date || (!eventForm.allDay && (!eventForm.start || !eventForm.end || end <= eventForm.start))) {
      setToast('날짜와 시간을 확인해줘 (종료가 시작보다 늦어야 해)');
      setTimeout(() => setToast(''), 2800);
      return;
    }
    const entry = { id: eventForm.id || `ev-${Date.now()}`, title: eventForm.title.trim() || '특별 일정', date: eventForm.date, allDay: eventForm.allDay, start: eventForm.allDay ? '' : eventForm.start, end: eventForm.allDay ? '' : end, travel: eventForm.travel === '' ? TRAVEL_MINUTES : Math.max(0, Number(eventForm.travel) || 0) };
    commitEvents(eventForm.id ? eventList.map(e => e.id === entry.id ? entry : e) : [...eventList, entry]);
    setModal('');
    setToast(eventForm.id ? '일정을 수정했어요' : '일정을 추가했어요');
    setTimeout(() => setToast(''), 2400);
  };
  const deleteEvent = (entry) => { commitEvents(eventList.filter(e => e.id !== entry.id)); };
  const openEventForm = (entry) => {
    setEventForm(entry ? { id: entry.id, title: entry.title, date: entry.date, start: entry.start || '14:00', end: entry.end === '24:00' ? '00:00' : (entry.end || '16:00'), allDay: Boolean(entry.allDay), travel: String(entry.travel ?? TRAVEL_MINUTES) } : { id: '', title: '', date: todayKey(), start: '14:00', end: '16:00', allDay: false, travel: String(TRAVEL_MINUTES) });
    setModal('event');
  };
  const completeTimeBlock = (block) => {
    const minutes = block.minutes - blockRecorded(block);
    if (minutes <= 0) return;
    const session = { subject: block.subject, kind: '복습·문제풀이', minutes, memo: `[plan:${block.id}] ${block.title}`, date: todayKey(), at: new Date().toISOString() };
    save({ ...data, sessions: [session, ...data.sessions] });
    setToast(`${block.title} ${fmtMinutes(minutes)} 완료로 기록했어`);
    setTimeout(() => setToast(''), 2600);
  };
  const undoTimeBlock = (block) => {
    const ats = sessionsToday.filter(s => String(s.memo || '').includes(`[plan:${block.id}]`) && !isCatchupSession(s)).map(s => s.at);
    if (removeSessions(ats)) setToast(`${block.title} 완료를 취소했어`);
    setTimeout(() => setToast(''), 2600);
  };
  // Added courses / time plans are saved like exams: 1-minute placeholder records of kind '학습계획'.
  const commitPlans = (nextList) => {
    const old = data.sessions.filter(s => s.kind === '학습계획');
    const base = Date.now();
    const created = (nextList.length ? nextList : [{ empty: true, id: '-' }]).map((entry, index) => ({
      subject: '학습계획', kind: '학습계획', minutes: 1, memo: JSON.stringify(entry), date: todayKey(), at: new Date(base + index).toISOString(),
    }));
    save({ ...data, sessions: [...created, ...data.sessions.filter(s => s.kind !== '학습계획')] }, old.map(s => s.localId || s.at));
  };
  const planWarn = (message) => { setToast(message); setTimeout(() => setToast(''), 3200); };
  const savePlan = (event) => {
    event.preventDefault();
    const f = planForm;
    const title = f.title.trim();
    if (!title) return planWarn('이름을 적어줘');
    if (!f.start) return planWarn('시작 날짜를 골라줘');
    let entry;
    if (f.kind === 'lecture') {
      const total = Number(f.total), done = Number(f.done) || 0, perDay = Number(f.perDay);
      if (!(total >= 1)) return planWarn('총 강의 수를 1 이상으로 넣어줘');
      if (done < 0 || done > total) return planWarn('이미 들은 강의 수가 총 강의 수보다 클 수 없어');
      if (f.method === 'deadline' && (!f.end || f.end < f.start)) return planWarn('목표 완강일이 시작일보다 빠를 수 없어');
      if (f.method === 'perDay' && !(perDay >= 1)) return planWarn('하루 강의 수를 1 이상으로 넣어줘');
      entry = { id: f.id || `plan-${Date.now()}`, kind: 'lecture', subject: f.subject, title, total, done, method: f.method, start: f.start, end: f.method === 'deadline' ? f.end : '', perDay: f.method === 'perDay' ? perDay : 0 };
    } else {
      const minutes = Number(f.minutes);
      if (!(minutes >= 10)) return planWarn('하루 공부 시간을 10분 이상으로 넣어줘');
      if (!f.end || f.end < f.start) return planWarn('종료일이 시작일보다 빠를 수 없어');
      if (!f.weekdays.length) return planWarn('공부할 요일을 하나 이상 골라줘');
      entry = { id: f.id || `plan-${Date.now()}`, kind: 'time', subject: f.subject, title, minutes, start: f.start, end: f.end, weekdays: f.weekdays };
    }
    commitPlans(f.id ? planItems.map(p => p.id === entry.id ? entry : p) : [...planItems, entry]);
    setModal('');
    planWarn(f.id ? '학습 계획을 수정했어요' : '학습 계획을 추가했어요');
  };
  const deletePlan = (plan) => { commitPlans(planItems.filter(p => p.id !== plan.id)); };
  const openPlanForm = (kind, plan) => {
    setPlanForm(plan
      ? { id: plan.id, kind: plan.kind, subject: plan.subject, title: plan.title, total: String(plan.total || ''), done: String(plan.done ?? 0), method: plan.method || 'deadline', start: plan.start, end: plan.end || '', perDay: String(plan.perDay || 2), minutes: String(plan.minutes || 120), weekdays: plan.weekdays || [0, 1, 2, 3, 4, 5, 6] }
      : { id: '', kind, subject: '국어', title: '', total: '', done: '0', method: 'deadline', start: '2026-12-09', end: '', perDay: '2', minutes: '120', weekdays: [0, 1, 2, 3, 4, 5, 6] });
    setModal('plan');
  };
  const removeSession = (at) => { const removed = data.sessions.find((s) => s.at === at); const courses = removed?.courseId ? data.courses.map(c => c.id === removed.courseId ? { ...c, completed: Math.max(0, c.completed - 1) } : c) : data.courses; save({ ...data, courses, sessions: data.sessions.filter((s) => s.at !== at) }, removed ? [removed.localId || removed.at] : []); };
  const menu = [{ label: '홈', icon: Home }, { label: '오늘의 시간표', icon: CalendarDays }, { label: '일정', icon: CalendarDays }, { label: '공부 기록', icon: Clock3 }, { label: '학습 통계 및 진도', icon: ChartNoAxesColumn }, { label: '설정', icon: Settings2 }];
  return <div className="app-shell">
    <aside className={mobileMenuOpen?"sidebar is-open":"sidebar"}><div className="brand"><button className="brand-home" onClick={()=>{setTab('홈');setMobileMenuOpen(false)}} aria-label="합격 기록장 홈으로"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>합격 기록장</strong><span>MY STUDY JOURNAL</span></div></button><button className="sidebar-close icon-button" onClick={()=>setMobileMenuOpen(false)} aria-label="사이드 메뉴 닫기"><X size={17}/></button></div><div className="profile-card"><div><b>목표 시험</b><small>{nearest?`${nearest.short||nearest.name}${nearest.track?` ${nearest.track}`:''} · ${ddayLabel(nearest.date)}`:'시험을 추가해줘'}</small></div><ChevronRight size={16} className="muted"/></div><div className="side-label">MENU</div><nav>{menu.map(({label, icon: Icon}) => <button key={label} className={`nav-item ${tab === label ? 'active' : ''}`} onClick={() => {setTab(label);setMobileMenuOpen(false)}}><Icon size={18}/>{label}{label === '홈' && <span className="nav-dot"/>}</button>)}</nav><div className="side-label plan-label">MY GOAL</div><div className="goal-mini"><div className="goal-line"><Target size={17}/><b>주간 목표</b></div><strong>{fmtHours(weekTargetHours)}<span>시간</span></strong><div className="mini-track"><i style={{width:`${Math.min(weekTargetMinutes ? weekMinutes / weekTargetMinutes * 100 : 0,100)}%`}}/></div><small>{fmt(weekMinutes)} 달성</small></div><div className="sidebar-bottom"><div className="sync-state"><i/> {syncStatus==='synced'?'Supabase 동기화됨':syncStatus==='syncing'?'동기화 중':syncStatus==='error'?'동기화 확인 필요':supabaseConfigured?'로그인 후 동기화':'이 기기에 자동 저장'}</div></div></aside>
    <main className="main"><header className="topbar"><div className="header-brand-group"><button className="header-brand" onClick={()=>setMobileMenuOpen(!mobileMenuOpen)} aria-label={mobileMenuOpen?"메뉴 닫기":"메뉴 열기"} aria-expanded={mobileMenuOpen}><Sparkles size={17}/> 합격 기록장</button></div><div className="crumb">나의 학습 <span>/</span> <b>{tab}</b></div><div className="top-right"><button className={`sync-pill ${syncStatus}`} onClick={()=>setTab('설정')}><span className="sync-pill-icon">{syncStatus==='synced'?<Cloud size={15}/>:<CloudOff size={15}/>}</span>{syncStatus==='synced'?'동기화됨':syncStatus==='syncing'?'연결 중':syncStatus==='error'?'연결 확인':supabaseConfigured?'로그인 필요':'기기 저장'}</button><span className="date-pill"><CalendarDays size={15}/>{new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric',weekday:'short'}).format(new Date())}</span></div></header>
      <div className="content">{tab === '홈' && <>
<section className="welcome"><div><div className="eyebrow">{new Intl.DateTimeFormat('en-US',{weekday:'long',month:'long',day:'numeric'}).format(new Date()).toUpperCase()} · MY STUDY PLAN</div><h1>오늘도 한 걸음,<br/><em>합격에 가까워지고 있어요.</em></h1><p>꾸준히 쌓는 오늘의 공부가 내일의 실력이 됩니다.</p></div><div className="welcome-stamp"><span>2027</span><b>합격을 향해</b><small>{nearest?`${nearest.short||nearest.name} ${ddayLabel(nearest.date)}`:'ONE DAY AT A TIME'}</small></div></section>
<section className="stat-grid"><div className="stat-card primary-stat"><div className="stat-head"><span>오늘 순공부</span><Clock3 size={17}/></div><div className="stat-value">{(todayMinutes/60).toFixed(todayMinutes%60?1:0)}<small>시간</small></div><div className="stat-foot"><span className="green-chip">목표 {fmtHours(dayTarget(new Date(),lecturePlan))}시간</span><span>{Math.min(Math.round(todayMinutes/Math.max(dayTarget(new Date(),lecturePlan)*60,1)*100),100)}% 달성</span></div><div className="progress"><i style={{width:`${Math.min(todayMinutes/Math.max(dayTarget(new Date(),lecturePlan)*60,1)*100,100)}%`}}/></div></div><div className="stat-card"><div className="stat-head"><span>이번 주 순공부</span><Target size={17}/></div><div className="stat-value">{(weekMinutes/60).toFixed(weekMinutes%60?1:0)}<small>시간</small><b className="of-total">/ {fmtHours(weekTargetHours)}시간</b></div><div className="stat-foot"><span>목표까지</span><b>{fmt(Math.max(weekTargetMinutes-weekMinutes,0))}</b></div><div className="progress"><i className="blue-fill" style={{width:`${Math.min(weekTargetMinutes?weekMinutes/weekTargetMinutes*100:0,100)}%`}}/></div></div><div className="stat-card"><div className="stat-head"><span>이번 주 기록</span><BookOpen size={17}/></div><div className="stat-value">{weekSessions.length}<small>회</small></div><div className="stat-foot"><span>가장 많이 공부한 과목</span><b>{topSubject(weekSessions)}</b></div></div></section>
<div className="shift-notice"><BriefcaseBusiness size={16}/><span><b>고정 근무 일정</b> · 매주 월–수 20:00–24:00</span></div>
<details className="panel home-progress-panel" open><summary className="panel-heading"><div><div className="eyebrow">SUBJECT BALANCE</div><h2>과목별 학습 현황</h2></div></summary><div className="subject-list">{allCourses.map((course,i)=>{const pct=Math.round(course.completed/course.total*100);return <div className="subject-row" key={course.id}><span className={`subject-icon color-${i}`}>{course.subject==='영어'?'A':course.subject.slice(0,1)}</span><b>{course.subject}</b><div className="subject-bar"><i style={{width:`${pct}%`}}/></div><small>{course.completed}/{course.total}강</small></div>})}</div></details>
<section className="home-shortcuts"><button className="panel" onClick={()=>setTab('오늘의 시간표')}><CalendarDays size={20}/><b>오늘의 시간표</b><small>{todayPlan?.goal||0}강 배정 · 강의별 번호와 완료 체크</small></button><button className="panel" onClick={()=>setTab('일정')}><CalendarDays size={20}/><b>일정</b><small>주간 일정과 기본이론 완강 일정</small></button><button className="panel" onClick={()=>setTab('공부 기록')}><Clock3 size={20}/><b>공부 기록</b><small>공부 시간, 미완료·추가 공부 기록</small></button><button className="panel" onClick={()=>setTab('학습 통계 및 진도')}><ChartNoAxesColumn size={20}/><b>학습 통계 및 진도</b><small>{courseCompleted}/{courseTotal}강 완료</small></button></section>
</>}
{tab === '오늘의 시간표' && <>
<div className="page-title"><div className="eyebrow">TODAY'S TIMETABLE</div><h1>오늘의 시간표</h1><p>실제 수강할 과목과 강의 번호를 확인하고, 완료하면 바로 체크해줘.</p></div>{planShortfall>0&&<div className="plan-warning">12월 24일까지 {planShortfall}강이 일정에 들어가지 않아요. 근무와 이동 시간을 피해 하루에 들어갈 수 있는 강의 수가 다 찼어요. 종료일을 늦추거나 근무·시간 계획을 조정해줘.</div>}
<section className="panel today-timetable-panel"><div className="panel-heading"><div><div className="eyebrow">TODAY'S PLAN</div><h2>시간대별 일정</h2></div><span className="record-count">{todayPlan?.goal||0}강 계획</span></div><div className="schedule-list">{todaySchedule(new Date(),lecturePlan).map((item,i)=><div className={`schedule-row ${item.type}`} key={i}><div className="time-col">{item.time}</div><div className="timeline"><i/></div><div className="schedule-info"><div className="schedule-title">{item.title}</div><small>{item.sub}</small></div>{item.type==='work'?<BriefcaseBusiness size={16}/>:item.type==='study'?<span className="subject-pill">{item.subject}</span>:<Coffee size={16}/>}</div>)}</div></section>
<section className="panel today-lecture-check-panel"><div className="panel-heading"><div><div className="eyebrow">TODAY'S STUDY</div><h2>오늘 해야 할 학습</h2></div><span className="record-count">{todayStudyDone}/{todayStudyTotal} 완료</span></div><div className="daily-goal-progress"><i style={{width:`${todayStudyTotal?todayStudyDone/todayStudyTotal*100:0}%`}}/></div><p className="daily-goal-help">완료를 누르면 실제 진도와 공부 기록에 바로 반영되고, 완료한 항목을 다시 누르면 취소돼. 못 한 학습은 내일 일정을 바꾸지 않고 공부 기록의 미완료 공부에 쌓여.</p><div className="daily-goal-list">{wordPlanMinutes>0&&<button type="button" className={`daily-goal-item ${todayWordsDone?'done':''}`} onClick={todayWordsDone?undoWords:completeWords}><span className="daily-goal-check">{todayWordsDone&&<Check size={15}/>}</span><span><b>영어 · 영단어 암기</b><small>{fmtMinutes(wordPlanMinutes)}{todayActualWords>0&&!todayWordsDone?` · ${fmtMinutes(todayActualWords)} 기록됨`:''}</small></span></button>}{todayGoalLectureTasks.map(task=>{const checked=isLectureDone(task.course.id,task.lectureNumber);return <button type="button" className={`daily-goal-item ${checked?'done':''}`} key={task.key} onClick={()=>{const course=allCourses.find(c=>c.id===task.course.id);checked?undoLecture(course,task.lectureNumber):completeLecture(course,task.lectureNumber)}}><span className="daily-goal-check">{checked&&<Check size={15}/>}</span><span><b>{task.course.subject} · {task.lectureNumber}강</b><small>{task.course.title.replace(/^\[\d+\]\s*/, '')}</small></span></button>})}{todayTimeBlocks.map(block=>{const recorded=blockRecorded(block);const done=recorded>=block.minutes;return <button type="button" className={`daily-goal-item ${done?'done':''}`} key={block.id} onClick={()=>done?undoTimeBlock(block):completeTimeBlock(block)}><span className="daily-goal-check">{done&&<Check size={15}/>}</span><span><b>{block.subject} · {block.title}</b><small>{fmtMinutes(block.minutes)}{recorded>0&&!done?` · ${fmtMinutes(recorded)} 기록됨`:''}</small></span></button>})}</div></section>
</>}
{tab === '일정' && <>
<div className="page-title"><div className="eyebrow">SCHEDULE</div><h1>일정</h1><p>이번 주 일정과 강의 번호, 기본이론 완강 일정을 한눈에 확인해.</p></div>{planShortfall>0&&<div className="plan-warning">12월 24일까지 {planShortfall}강이 일정에 들어가지 않아요. 근무와 이동 시간을 피해 하루에 들어갈 수 있는 강의 수가 다 찼어요. 종료일을 늦추거나 근무·시간 계획을 조정해줘.</div>}
<section className="panel replan-panel"><div className="panel-heading"><div><div className="eyebrow">REPLAN</div><h2>남은 양으로 일정 다시 만들기</h2></div>{activeRebase&&<span className="record-count">{activeRebase.date.slice(5).replace('-','/')}에 만듦 · {activeRebase.from.slice(5).replace('-','/')}부터 강의 배정</span>}</div><p className="daily-goal-help">일정이 많이 밀렸을 때 쓰는 기능이야. 아직 못 들은 강의 전체(미완료 포함)를 12월 24일까지 날짜별로 다시 나누고, 근무와 이동 시간을 피해 강의를 배정해. 다시 만든 뒤에는 못 들어도 다음 날로 밀리지 않고 미완료 목록에 쌓여. 영단어는 매일 1시간 그대로야.</p><div className="replan-actions"><button className="primary-button" type="button" onClick={()=>startReplan(true)}>오늘은 영단어만 · 내일부터 다시 만들기</button><button className="export-button" type="button" onClick={()=>startReplan(false)}>오늘부터 다시 만들기</button>{activeRebase&&<button className="export-button" type="button" onClick={undoReplan}>원래 일정으로 되돌리기</button>}</div></section>

<div className="week-switch"><button className="icon-button" onClick={()=>setWeekShift(weekShift-1)}><ChevronLeft size={18}/></button><b>{new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric'}).format(weekDates[0])} – {new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric'}).format(weekDates[6])}</b><button className="icon-button" onClick={()=>setWeekShift(weekShift+1)}><ChevronRight size={18}/></button><button className="today-button" onClick={()=>setWeekShift(0)}>이번 주</button></div><section className="weekly-agenda-grid">{weekDates.map((d,i)=>{const date=dateKey(d);const goal=dayTarget(d,lecturePlan);const mins=weekSessions.filter(item=>item.date===date).reduce((sum,item)=>sum+Number(item.minutes),0);const items=todaySchedule(d,lecturePlan);const planDay=lecturePlan.find(day=>dateKey(day.date)===date);const brief=planDay?(date<todayKey()?(taskBrief(planDay.watchedTasks||[])||'수강한 강의 없음'):taskBrief(planDay.tasks)):"";return <details className="panel weekly-day-card" key={date} open={date===todayKey()}><summary className="weekly-day-header"><div><div className="weekly-day-title"><b>{weekdays[i]} {d.getDate()}일</b>{date===todayKey()&&<i>오늘</i>}</div><small>{brief||`${items.filter(item=>item.type==='study').length}개 학습 블록`}</small></div><strong>{fmtHours(goal)}<small>시간</small></strong></summary><div className="weekly-day-progress"><i style={{width:`${Math.min(goal?mins/(goal*60)*100:0,100)}%`}}/></div><div className="weekly-agenda-list">{items.map((item,index)=><div className={`weekly-agenda-row ${item.type}`} key={`${item.time}-${index}`}><time>{item.time}</time><div><b>{item.title}</b><small>{item.sub}</small></div></div>)}</div></details>})}</section>
<details className="panel lecture-plan-panel compact-lecture-plan"><summary className="lecture-plan-summary"><div className="lecture-plan-head"><div><div className="eyebrow">NOV 11 – DEC 24</div><h2>기본이론 완강 일정</h2><p>남은 {courseTotal-courseCompleted}강 · 종료일은 12월 24일로 유지하고, 계획은 날짜대로 진행되고, 못 들은 강의는 미완료 목록에 남아.</p></div><span className="lecture-plan-total">근무 일정 반영</span></div></summary><div className="lecture-plan-list">{lecturePlan.map(day=>{const key=dateKey(day.date);return <article className="lecture-plan-day" key={key}><div className="lecture-plan-date"><b>{new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric',weekday:'short'}).format(day.date)}</b><span>{key<todayKey()?(day.watchedTasks||[]).reduce((s,t)=>s+t.count,0):day.goal}강 <i>· 단어 {fmtMinutes(key<todayKey()?Math.max(0,day.wordMinutes-(day.missedWordMinutes||0)):day.wordMinutes)}</i></span></div><div className="lecture-plan-tasks">{(key<todayKey()?(day.watchedTasks||[]):day.tasks).map(task=><span key={task.course.id}><b>{task.course.subject}</b>{task.course.title.replace(/^\[\d+\]\s*/, '')} · {numbersText(task)}</span>)}</div>{key<todayKey()&&<div className="lecture-plan-status missed"><b>실제 {day.actualLectures}강 완료</b><span>{day.absorbed?'못 들은 강의는 다시 만든 일정에 포함됐어':`미완료 ${day.missedLectures}강`} · 단어 {fmtMinutes(day.missedWordMinutes)}</span></div>}{key===todayKey()&&<div className="lecture-plan-status"><b>실제 {day.actualLectures}/{day.goal}강 · {fmt(day.actualMinutes)}</b><span>오늘 남은 강의 {todayUnfinishedLectures}강</span></div>}{key>todayKey()&&day.recoveryLectures>0&&<div className="lecture-plan-status recovery">미완료 강의 보충 +{day.recoveryLectures}강</div>}{key>todayKey()&&day.wordRecoveryMinutes>0&&<div className="lecture-plan-status recovery">단어 미완료 {day.wordRecoveryMinutes}분 보충</div>}{(specialEvents[key]||[]).map(e=><div className="lecture-plan-work" key={e.id}><BriefcaseBusiness size={14}/>{e.title} {e.allDay?'하루 종일':`${e.start}–${e.end}`}</div>)}{(day.date.getDay()>=1&&day.date.getDay()<=3)&&!(specialEvents[key]||[]).some(e=>!e.allDay&&/근무|편의점/.test(e.title||'')&&toMinutes(e.start)<=REGULAR_SHIFT.from&&toMinutes(e.end)>=REGULAR_SHIFT.to)&&<div className="lecture-plan-work"><BriefcaseBusiness size={14}/>편의점 근무 20:00–24:00</div>}</article>})}</div></details>
</>}
{tab === '공부 기록' && <><div className="page-title page-title-row"><div><div className="eyebrow">STUDY LOG</div><h1>공부 기록</h1><p>강의 시청과 복습·문제풀이 시간을 구분해 기록해요.</p></div><button className="primary-button" onClick={()=>setModal('session')}><Plus size={17}/> 기록 추가</button></div><section className="panel study-plan-status"><div><span>오늘 계획</span><b>{todayPlan?.goal ?? 0}강 · 단어 {fmtMinutes(todayPlan?.wordMinutes ?? 0)}</b></div><div><span>실제 완료</span><b>{todayActualLectures}강 · {fmt(todayMinutes)}</b></div><p>미완료 {todayUnfinishedLectures}강 · {fmt(todayUnfinishedMinutes)} 은 내일로 밀리지 않고, 아래 미완료 공부 목록에 쌓여.</p></section><section className="panel catchup-panel"><div className="panel-heading"><div><div className="eyebrow">CATCH-UP LIST</div><h2>미완료 공부</h2></div><span className="record-count">{studyBacklog.pending.length}개 남음</span></div><p className="catchup-intro">하루가 지나면 못한 강의와 영단어가 여기에 쌓여. 실제로 보충한 뒤 완료 기록을 눌러 체크해줘.</p>{studyBacklog.pending.length?<div className="catchup-list">{studyBacklog.pending.map(item=><article className="catchup-item" key={item.id}><div className={`catchup-icon ${item.type}`}>{item.type==='lecture'?<BookOpen size={17}/>:<Clock3 size={17}/>}</div><div className="catchup-copy"><b>{item.title}</b><span>{new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric',weekday:'short'}).format(item.date)} · {item.type==='lecture'?`${item.number}강 · 약 1시간`:item.type==='plan'?`시간 계획 ${fmtMinutes(item.minutes)}`:`단어 ${fmtMinutes(item.minutes)}`}</span></div><button className="catchup-complete" onClick={()=>recordCatchup(item)}>보충 완료</button></article>)}</div>:<div className="catchup-empty"><Check size={17}/><span>밀린 공부가 없어. 오늘 계획을 이어가자!</span></div>}{studyBacklog.done.length>0&&<details className="catchup-history"><summary>완료한 보충 {studyBacklog.done.length}건 보기</summary><div className="catchup-list">{studyBacklog.done.slice().reverse().map(item=><article className="catchup-item done" key={item.id}><div className="catchup-icon"><Check size={16}/></div><div className="catchup-copy"><b>{item.title}</b><span>{new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric'}).format(item.date)} 미완료 · {new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric'}).format(new Date(item.completedDate+'T00:00:00'))} 보충 완료</span></div><Check size={17}/></article>)}</div></details>}</section><section className="panel daily-goals-panel"><div className="panel-heading"><div><div className="eyebrow">EXTRA STUDY</div><h2>추가 공부 기록</h2></div><button className="primary-button" onClick={()=>setModal('session')}><Plus size={17}/> 추가 공부 기록하기</button></div><p className="daily-goal-help">계획 밖에서 공부한 내용을 과목과 학습 종류별로 기록해. 인강 시청을 고르면 강의 번호까지 진도에 반영돼서, 미리 들은 강의는 이후 일정에서 빠져. 계획 강의나 미완료 보충은 여기 말고 아래 기록 목록에 바로 남아.</p>{extraSessionsToday.length?<div className="record-list full-record-list">{extraSessionsToday.map(s=><RecordRow key={s.at} item={s} onDelete={removeSession}/>)}</div>:<div className="catchup-empty"><Check size={17}/><span>오늘 추가로 기록한 공부가 아직 없어.</span></div>}<label className="daily-goal-note">메모<textarea value={goalNote} onChange={event=>setGoalNote(event.target.value)} placeholder="미흡한 부분, 보충학습, 내일로 넘길 내용 등을 적어줘."/></label><button className="export-button daily-goal-save" type="button" disabled={!goalNote.trim()} onClick={saveDailyGoalNote}>메모 저장</button>{savedMemos.length>0&&<div className="memo-list"><div className="eyebrow">저장한 메모</div>{savedMemos.map(memo=><div className="memo-item" key={memo.key}><div><small>{new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric'}).format(new Date(memo.date+'T00:00:00'))}</small><p>{memo.text}</p></div><button className="delete-button" aria-label="메모 삭제" onClick={()=>deleteMemo(memo)}><X size={15}/></button></div>)}</div>}</section><div className="week-switch"><button className="icon-button" onClick={()=>setWeekShift(weekShift-1)}><ChevronLeft size={18}/></button><b>{new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric'}).format(weekDates[0])} – {new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric'}).format(weekDates[6])}</b><button className="icon-button" onClick={()=>setWeekShift(weekShift+1)}><ChevronRight size={18}/></button><button className="today-button" onClick={()=>setWeekShift(0)}>이번 주</button></div><div className="record-summary"><div><span>{weekShift===0?'이번 주':'선택한 주'} 순공부</span><b>{fmt(weekMinutes)}</b></div><div><span>기록 횟수</span><b>{weekSessions.length}회</b></div><div><span>{weekShift===0?'이번 주':'선택한 주'} 목표</span><b>{fmtHours(weekTargetHours)}시간</b></div></div><div className="panel logs-panel"><div className="panel-heading"><div><div className="eyebrow">{weekShift===0?'THIS WEEK':'SELECTED WEEK'}</div><h2>기록 목록</h2></div><span className="record-count">{weekSessions.length}개 기록</span></div>{weekSessions.length ? <div className="record-list full-record-list">{weekSessions.map(s=><RecordRow key={s.at} item={s} onDelete={removeSession}/>)}</div>:<div className="empty-state"><div className="empty-icon"><BookOpen size={20}/></div><b>아직 기록이 없어요</b><span>첫 공부 기록을 추가해 보세요.</span></div>}</div></>}
      {tab === '학습 통계 및 진도' && <><div className="page-title page-title-row"><div><div className="eyebrow">LECTURE TRACKER</div><h1>인강 진도</h1><p>기본이론 4개 과정만 한 달 일정에 넣었어. 강의 1개는 약 1시간으로 계산해.</p></div><div className="lecture-total"><b>{courseCompleted}<small> / {courseTotal}강</small></b><span>{courseTotal-courseCompleted}강 남음 · 약 {courseTotal-courseCompleted}시간</span></div></div><div className="course-subject-tabs"><span>강의 {allCourses.length}개</span><span>남은 수강 시간 약 {courseTotal-courseCompleted}시간</span></div>{subjects.filter(s=>allCourses.some(c=>c.subject===s)).map((subject,index)=>{const subjectCourses=allCourses.filter(c=>c.subject===subject);const subjectCompleted=subjectCourses.reduce((sum,c)=>sum+Number(c.completed),0);const subjectTotal=subjectCourses.reduce((sum,c)=>sum+Number(c.total),0);const subjectPct=subjectTotal?Math.round(subjectCompleted/subjectTotal*100):0;return <section className="panel course-group" key={subject}><div className="course-group-head"><span className={`subject-icon color-${subjects.indexOf(subject)}`}>{['영어','국어','행정법','행정학','한국사'].indexOf(subject)===0?'A':subject.slice(0,1)}</span><div className="course-group-summary"><div><b>{subject}</b><small>{subjectCompleted} / {subjectTotal}강 수강</small><div className="course-group-progress"><i style={{width:`${subjectPct}%`}}/></div></div><strong>{subjectPct}%</strong></div></div>{subjectCourses.map(course=>{const pct=Math.round(course.completed/course.total*100);return <div className="course-row" key={course.id}><div className="course-info"><div className="course-name"><b>{course.title}</b>{course.completed===course.total&&<span className="complete-tag">완강</span>}</div><div className="course-progress"><i style={{width:`${pct}%`}}/></div></div><div className="course-count"><b>{course.total}강</b><small>{course.completed}강 수강</small></div><div className="course-actions"><button className="lecture-complete" disabled={course.completed>=course.total} onClick={()=>completeLecture(course)}><Plus size={14}/> 1강 완료</button></div></div>})}</section>})}</>}
      {tab === '학습 통계 및 진도' && <><div className="page-title"><div className="eyebrow">YOUR PROGRESS</div><h1>학습 통계</h1><p>시간보다 중요한 건 꾸준히 쌓이는 실력이에요.</p></div><div className="week-switch"><button className="icon-button" onClick={()=>setWeekShift(weekShift-1)}><ChevronLeft size={18}/></button><b>{new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric'}).format(weekDates[0])} – {new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric'}).format(weekDates[6])}</b><button className="icon-button" onClick={()=>setWeekShift(weekShift+1)}><ChevronRight size={18}/></button><button className="today-button" onClick={()=>setWeekShift(0)}>이번 주</button></div><div className="analytics-top"><div className="panel analytic-total"><div className="eyebrow">{weekShift===0?'THIS WEEK':'SELECTED WEEK'} STUDY TIME</div><b>{fmt(weekMinutes)}</b><span>목표 {fmtHours(weekTargetHours)}시간 중 {Math.round((weekTargetMinutes ? weekMinutes/weekTargetMinutes*100 : 0))}% 달성</span><div className="progress"><i style={{width:`${Math.min((weekTargetMinutes ? weekMinutes/weekTargetMinutes*100 : 0),100)}%`}}/></div></div><div className="panel analytic-total soft"><div className="eyebrow">STUDY SESSIONS</div><b>{weekSessions.length}<small>회</small></b><span>{weekShift===0?'이번 주':'선택한 주'} 학습 기록 횟수</span><div className="spark-bars">{weekDates.map((d,i)=>{const m=weekSessions.filter(s=>s.date===dateKey(d)).reduce((a,s)=>a+Number(s.minutes),0);return <i key={i} style={{height:`${Math.max(m/540*100,6)}%`}} title={`${weekdays[i]} ${fmt(m)}`}/>})}</div></div></div><div className="panel analytics-panel"><div className="panel-heading"><div><div className="eyebrow">BY SUBJECT</div><h2>과목별 공부 시간</h2></div></div><div className="analytics-subjects">{subjects.map((s,i)=>{const mins=weekSessions.filter(x=>x.subject===s).reduce((a,x)=>a+Number(x.minutes),0);return <div className="analytics-subject" key={s}><div><span className={`subject-icon color-${i}`}>{['A','국','법','행','한'][i]}</span><b>{s}</b><strong>{fmt(mins)}</strong></div><div className="large-bar"><i style={{width:`${Math.min(weekMinutes?mins/weekMinutes*100:0,100)}%`}}/></div></div>})}</div></div></>}
      {tab === '설정' && <><div className="page-title"><div className="eyebrow">PREFERENCES</div><h1>설정</h1><p>나의 수험 계획과 데이터를 관리해.</p></div><section className="panel connection-panel"><div className="panel-heading"><div><div className="eyebrow">SUPABASE</div><h2>기기 간 기록 동기화</h2></div><span className={`connection-status ${syncStatus}`}>{syncStatus==='synced'?'연결됨':syncStatus==='syncing'?'동기화 중':syncStatus==='error'?'확인 필요':supabaseConfigured?'로그인 전':'설정 필요'}</span></div>{!supabaseConfigured?<div className="connection-copy"><p>Vercel 프로젝트 환경변수에 아래 두 항목을 추가하고 새 배포를 만들어줘.</p><code>VITE_SUPABASE_URL</code><code>VITE_SUPABASE_PUBLISHABLE_KEY</code><small>Supabase 프로젝트 URL과 Publishable key를 사용해. Secret 또는 service_role 키는 넣지 마.</small></div>:authUser&&authMode==='set-password'?<form className="connection-form" onSubmit={updatePassword}><p>새 비밀번호를 정해줘. 이메일 링크 인증이 완료된 계정에 적용돼.</p><label>새 비밀번호<input type="password" required minLength={8} autoComplete="new-password" value={authPassword} onChange={event=>setAuthPassword(event.target.value)}/></label><label>새 비밀번호 확인<input type="password" required minLength={8} autoComplete="new-password" value={confirmPassword} onChange={event=>setConfirmPassword(event.target.value)}/></label><button className="primary-button" type="submit" disabled={authBusy}>{authBusy?'저장 중':'비밀번호 저장'}</button></form>:authUser?<div className="connection-account"><p><b>{authUser.email}</b> 계정으로 기록을 동기화하고 있어.</p><p>현재 상태: {syncStatus==='synced'?'모든 기록이 저장됐어.':syncStatus==='syncing'?'기록을 저장하는 중이야.':syncStatus==='error'?'동기화 오류가 있어. SQL 적용과 네트워크를 확인해줘.':'연결을 준비 중이야.'}</p><button className="export-button" onClick={signOut}><LogOut size={15}/> 로그아웃</button></div>:<div className="connection-form"><p>{authMode==='signup'?'이메일과 비밀번호로 계정을 만들자. 이메일 확인이 켜져 있으면 확인 메일 링크를 눌러야 가입이 완료돼.':authMode==='reset'?'가입한 이메일을 입력하면 비밀번호 재설정 링크를 보내줄게.':'가입한 이메일과 비밀번호를 입력해 로그인해.'}</p><form onSubmit={authMode==='signup'?signUpWithPassword:authMode==='reset'?sendPasswordReset:signInWithPassword}><label>이메일 주소<input type="email" required autoComplete="email" placeholder="name@example.com" value={authEmail} onChange={event=>setAuthEmail(event.target.value)}/></label>{authMode!=='reset'&&<label>비밀번호<input type="password" required minLength={authMode==='signup'?8:1} autoComplete={authMode==='signup'?'new-password':'current-password'} value={authPassword} onChange={event=>setAuthPassword(event.target.value)}/></label>}{authMode==='signup'&&<label>비밀번호 확인<input type="password" required minLength={8} autoComplete="new-password" value={confirmPassword} onChange={event=>setConfirmPassword(event.target.value)}/></label>}<button className="primary-button" type="submit" disabled={authBusy}>{authBusy?'잠시만…':authMode==='signup'?'가입하기':authMode==='reset'?'재설정 메일 받기':'로그인'}</button></form><div className="auth-mode-links">{authMode==='login'?<><button type="button" onClick={()=>{setAuthMode('signup');setAuthMessage('');}}>새 계정 만들기</button><button type="button" onClick={()=>{setAuthMode('reset');setAuthMessage('');}}>비밀번호 잊어버렸어</button></>:<button type="button" onClick={()=>{setAuthMode('login');setAuthMessage('');}}>로그인으로 돌아가기</button>}</div></div>}{authMessage&&<p className="auth-message" role="status">{authMessage}</p>}</section><div className="panel settings-panel goal-panel"><div className="panel-heading"><div><div className="eyebrow">GOAL</div><h2>목표 설정</h2></div></div>{examList.map(exam=><div className="setting-row" key={exam.id}><div className="setting-icon"><Target size={18}/></div><div><b>{exam.name}</b><small>{exam.track?`${exam.track} · `:''}{examDateText(exam)}</small></div><span className="setting-value dday-value">{ddayLabel(exam.date)}</span><button className="export-button exam-edit" type="button" onClick={()=>openExamForm(exam)}>수정</button><button className="delete-button" type="button" aria-label="시험 삭제" onClick={()=>deleteExam(exam)}><X size={15}/></button></div>)}<div className="setting-row exam-add-row"><button className="export-button" type="button" onClick={()=>openExamForm(null)}><Plus size={15}/> 시험 추가</button></div></div><div className="panel settings-panel work-panel"><div className="panel-heading"><div><div className="eyebrow">WORK</div><h2>근무와 특별 일정</h2></div></div><div className="setting-row"><div className="setting-icon"><BriefcaseBusiness size={18}/></div><div><b>정기 근무</b><small>월–수 20:00–24:00 (편의점) · 이동 {TRAVEL_MINUTES}분</small></div></div>{eventList.map(entry=><div className="setting-row" key={entry.id}><div className="setting-icon"><CalendarDays size={18}/></div><div><b>{entry.title}</b><small>{entry.date.slice(5).replace('-','/')}({['일','월','화','수','목','금','토'][new Date(entry.date+'T00:00:00').getDay()]}) · {entry.allDay?'하루 종일':`${entry.start}–${entry.end} · 이동 ${entry.travel??TRAVEL_MINUTES}분`}</small></div><button className="export-button exam-edit" type="button" onClick={()=>openEventForm(entry)}>수정</button><button className="delete-button" type="button" aria-label="일정 삭제" onClick={()=>deleteEvent(entry)}><X size={15}/></button></div>)}<div className="setting-row exam-add-row"><button className="export-button" type="button" onClick={()=>openEventForm(null)}><Plus size={15}/> 특별 일정 추가</button></div></div><div className="panel settings-panel plan-panel"><div className="panel-heading"><div><div className="eyebrow">STUDY PLAN</div><h2>학습 계획 추가</h2></div></div><p className="settings-copy">기본이론 말고 새로 듣는 강의(심화강의 등)나 문제풀이·복습 시간을 추가해. 추가하면 일정, 오늘의 시간표, 완강 일정에 바로 반영돼.</p>{planItems.map(plan=>{const course=plan.kind==='lecture'?allCourses.find(c=>c.id===plan.id):null;const dayNames=['일','월','화','수','목','금','토'];return <div className="setting-row" key={plan.id}><div className="setting-icon">{plan.kind==='lecture'?<BookOpen size={18}/>:<Clock3 size={18}/>}</div><div><b>{plan.title}</b><small>{plan.kind==='lecture'?`${plan.subject} · 강의 ${course?course.completed:plan.done}/${plan.total}강 · ${plan.start.slice(5).replace('-','/')}부터 ${plan.method==='perDay'?`하루 ${plan.perDay}강`:`${plan.end.slice(5).replace('-','/')} 완강`}`:`${plan.subject} · 하루 ${fmtMinutes(Number(plan.minutes))} · ${plan.start.slice(5).replace('-','/')}~${plan.end.slice(5).replace('-','/')} · ${(plan.weekdays||[]).length===7?'매일':(plan.weekdays||[]).map(n=>dayNames[n]).join('')}`}</small></div><button className="export-button exam-edit" type="button" onClick={()=>openPlanForm(plan.kind,plan)}>수정</button><button className="delete-button" type="button" aria-label="학습 계획 삭제" onClick={()=>deletePlan(plan)}><X size={15}/></button></div>})}<div className="setting-row exam-add-row"><button className="export-button" type="button" onClick={()=>openPlanForm('lecture',null)}><Plus size={15}/> 강의 추가</button><button className="export-button" type="button" onClick={()=>openPlanForm('time',null)}><Plus size={15}/> 시간 계획 추가</button></div></div><div className="panel settings-panel"><div className="panel-heading"><div><div className="eyebrow">DATA</div><h2>내 기록</h2></div></div><p className="settings-copy">현재 기록은 이 브라우저에 자동 저장돼. 다른 기기에서도 쓰려면 Supabase 연결이 필요해.</p><button className="export-button" onClick={()=>{const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='합격기록장-백업.json';a.click();URL.revokeObjectURL(a.href);}}>기록 백업 다운로드 <ArrowRight size={15}/></button><label className="export-button import-button">백업에서 기록 불러오기<input type="file" accept="application/json,.json" hidden onChange={importBackup}/></label></div></>}
      </div><footer className="footer"><span>합격 기록장 <i>·</i> 하루씩 쌓는 나의 합격 기록</span><span>STAY STEADY, KEEP GOING.</span></footer></main>
      {mobileMenuOpen&&<div className="sidebar-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)setMobileMenuOpen(false)}}/>}
      <nav className="mobile-nav">{menu.map(({label,icon:Icon})=><button className={tab===label?'selected':''} key={label} onClick={()=>setTab(label)}><Icon size={19}/><small>{label}</small></button>)}</nav>
      {(modal==='session'||modal==='trip') && <div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)setModal('')}}><div className="modal"><div className="modal-head"><div><div className="eyebrow">{modal==='session'?'STUDY LOG':'WALKING ROUTE'}</div><h2>{modal==='session'?'공부 기록 추가':'이동 경로 추가'}</h2></div><button className="icon-button" onClick={()=>setModal('')}><X size={18}/></button></div>{modal==='session'?<form onSubmit={addSession}>{form.kind!=='인강 시청'&&<label>과목<select value={form.subject} onChange={e=>setForm({...form,subject:e.target.value})}>{subjects.map(s=><option key={s}>{s}</option>)}</select></label>}<label>학습 종류<select value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}><option>복습·문제풀이</option><option>인강 시청</option><option>단어 암기</option><option>모의고사</option></select></label>{form.kind==='인강 시청'&&<><label>강의 과정<select value={formCourse?.id||''} onChange={e=>setForm({...form,courseId:e.target.value,lecture:''})}>{allCourses.map(c=><option value={c.id} key={c.id}>{c.subject} · {c.title.replace(/^\[\d+\]\s*/, '')}</option>)}</select></label><label>수료한 강의<select value={formLecture||''} onChange={e=>setForm({...form,lecture:e.target.value})}>{formLectureOptions.length?formLectureOptions.map(n=><option value={n} key={n}>{n}강</option>):<option value="">모두 수료했어요</option>}</select></label></>}<label>공부 시간<select value={form.minutes} onChange={e=>setForm({...form,minutes:e.target.value})}>{[25,30,45,60,90,120,150,180].map(n=><option value={n} key={n}>{n<60?`${n}분`:`${Math.floor(n/60)}시간${n%60?` ${n%60}분`:''}`}</option>)}</select></label><label>오늘 공부한 내용 <textarea placeholder="예: 행정법 기본강의 3강, 처분성 기출 10문제" value={form.memo} onChange={e=>setForm({...form,memo:e.target.value})}/></label><button className="primary-button submit-button" type="submit"><Check size={16}/> 기록 저장</button></form>:<form onSubmit={addTrip}><label>이동 경로<input required placeholder="예: 집 → 도서관" value={tripForm.route} onChange={e=>setTripForm({...tripForm,route:e.target.value})}/></label><label>소요 시간<select value={tripForm.minutes} onChange={e=>setTripForm({...tripForm,minutes:e.target.value})}>{[2,5,9,10,12,13,15,20,25,30,40,60].map(n=><option value={n} key={n}>{n}분</option>)}</select></label><label>메모<input value={tripForm.note} onChange={e=>setTripForm({...tripForm,note:e.target.value})}/></label><button className="primary-button submit-button" type="submit"><Check size={16}/> 이동 기록 저장</button></form>}</div></div>}{modal==='exam'&&<div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)setModal('')}}><div className="modal"><div className="modal-head"><div><div className="eyebrow">TARGET EXAM</div><h2>{examForm.id?'시험 수정':'시험 추가'}</h2></div><button className="icon-button" onClick={()=>setModal('')}><X size={18}/></button></div><form onSubmit={saveExam}><label>시험 이름<input required placeholder="예: 서울시 9급 공무원 시험" value={examForm.name} onChange={e=>setExamForm({...examForm,name:e.target.value})}/></label><label>직렬<input placeholder="예: 일반행정" value={examForm.track} onChange={e=>setExamForm({...examForm,track:e.target.value})}/></label><label>시험 날짜<input type="date" value={examForm.date} onChange={e=>setExamForm({...examForm,date:e.target.value})}/></label><p className="daily-goal-help">날짜를 정하지 않았다면 비워 두세요. 일정 미정으로 표시돼요.</p><button className="primary-button submit-button" type="submit"><Check size={16}/> 저장</button></form></div></div>}{replanAsk&&<div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)setReplanAsk(null)}}><div className="modal"><div className="modal-head"><div><div className="eyebrow">REPLAN</div><h2>일정을 다시 만들까요?</h2></div><button className="icon-button" onClick={()=>setReplanAsk(null)}><X size={18}/></button></div><p className="daily-goal-help">{replanAsk.skipToday?'오늘은 영단어만 남기고 내일부터':'오늘부터'} 12월 24일까지, 아직 못 들은 모든 강의(미완료 포함)를 날짜별로 다시 나눠요. 근무와 이동 시간을 고려해 배정하고, 지난 날짜의 미완료 강의는 새 일정에 포함돼요.</p><div className="replan-actions"><button className="primary-button" type="button" onClick={()=>performReplan(replanAsk.skipToday)}><Check size={16}/> 다시 만들기</button><button className="export-button" type="button" onClick={()=>setReplanAsk(null)}>취소</button></div></div></div>}{modal==='event'&&<div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)setModal('')}}><div className="modal"><div className="modal-head"><div><div className="eyebrow">SPECIAL SCHEDULE</div><h2>{eventForm.id?'특별 일정 수정':'특별 일정 추가'}</h2></div><button className="icon-button" onClick={()=>setModal('')}><X size={18}/></button></div><form onSubmit={saveEvent}><label>이름<input placeholder="예: 편의점 추가 근무, 병원, 약속" value={eventForm.title} onChange={e=>setEventForm({...eventForm,title:e.target.value})}/></label><label>날짜<input type="date" required value={eventForm.date} onChange={e=>setEventForm({...eventForm,date:e.target.value})}/></label><label className="check-label"><input type="checkbox" checked={eventForm.allDay} onChange={e=>setEventForm({...eventForm,allDay:e.target.checked})}/> 하루 종일 (그날은 공부를 배정하지 않아요)</label>{!eventForm.allDay&&<><label>시작 시간<input type="time" required value={eventForm.start} onChange={e=>setEventForm({...eventForm,start:e.target.value})}/></label><label>종료 시간<input type="time" required value={eventForm.end} onChange={e=>setEventForm({...eventForm,end:e.target.value})}/></label><label>이동 시간(분, 갈 때와 올 때 각각)<input type="number" min="0" step="5" value={eventForm.travel} onChange={e=>setEventForm({...eventForm,travel:e.target.value})}/></label></>}<p className="daily-goal-help">자정까지면 종료 시간을 00:00으로 넣어줘. 저장하면 오늘의 시간표, 일정, 완강 일정이 바로 다시 계산돼. 이른 시간에 시작하는 일정은 그 전에 들어갈 수 있는 강의만 배정해.</p><button className="primary-button submit-button" type="submit"><Check size={16}/> 저장</button></form></div></div>}{modal==='plan'&&<div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)setModal('')}}><div className="modal"><div className="modal-head"><div><div className="eyebrow">STUDY PLAN</div><h2>{planForm.id?'학습 계획 수정':planForm.kind==='lecture'?'강의 추가':'시간 계획 추가'}</h2></div><button className="icon-button" onClick={()=>setModal('')}><X size={18}/></button></div><form onSubmit={savePlan}><label>과목<select value={planForm.subject} onChange={e=>setPlanForm({...planForm,subject:e.target.value})}>{subjects.map(s=><option key={s}>{s}</option>)}</select></label><label>이름<input required placeholder={planForm.kind==='lecture'?'예: 국어 심화강의':'예: 행정법 기출 문제풀이'} value={planForm.title} onChange={e=>setPlanForm({...planForm,title:e.target.value})}/></label>{planForm.kind==='lecture'?<><label>총 강의 수<input type="number" min="1" required value={planForm.total} onChange={e=>setPlanForm({...planForm,total:e.target.value})}/></label><label>이미 들은 강의 수<input type="number" min="0" value={planForm.done} onChange={e=>setPlanForm({...planForm,done:e.target.value})}/></label><label>시작 날짜<input type="date" required value={planForm.start} onChange={e=>setPlanForm({...planForm,start:e.target.value})}/></label><label>일정 방식<select value={planForm.method} onChange={e=>setPlanForm({...planForm,method:e.target.value})}><option value="deadline">완강 목표일로 정하기</option><option value="perDay">하루 N강으로 정하기</option></select></label>{planForm.method==='deadline'?<label>목표 완강일<input type="date" required value={planForm.end} onChange={e=>setPlanForm({...planForm,end:e.target.value})}/></label>:<label>하루에 듣는 강의 수<input type="number" min="1" required value={planForm.perDay} onChange={e=>setPlanForm({...planForm,perDay:e.target.value})}/></label>}</>:<><label>하루 공부 시간(분)<input type="number" min="10" step="10" required value={planForm.minutes} onChange={e=>setPlanForm({...planForm,minutes:e.target.value})}/></label><label>시작 날짜<input type="date" required value={planForm.start} onChange={e=>setPlanForm({...planForm,start:e.target.value})}/></label><label>종료 날짜<input type="date" required value={planForm.end} onChange={e=>setPlanForm({...planForm,end:e.target.value})}/></label><div className="weekday-picks">공부할 요일{['일','월','화','수','목','금','토'].map((name,n)=><label className="check-label" key={name}><input type="checkbox" checked={planForm.weekdays.includes(n)} onChange={e=>setPlanForm({...planForm,weekdays:e.target.checked?[...planForm.weekdays,n].sort():planForm.weekdays.filter(x=>x!==n)})}/>{name}</label>)}</div></>}<p className="daily-goal-help">{planForm.kind==='lecture'?'기본이론이 끝나는 12월 13일 이후로 시작하면 기본이론 일정은 그대로 두고 이어서 배정해. 저장하면 일정이 바로 다시 계산돼.':'정한 요일마다 강의 뒤에 이 시간이 시간표에 들어가. 못 한 시간은 미완료 공부에 쌓여.'}</p><button className="primary-button submit-button" type="submit"><Check size={16}/> 저장</button></form></div></div>}{toast&&<div className="toast"><Check size={15}/>{toast}</div>}
    </div>
}
function dayTarget(d, lecturePlan){const key=dateKey(d);if(isNoStudyDay(key))return 0;const planned=lecturePlan.find(day=>dateKey(day.date)===key);if(planned)return planned.goal+planned.wordMinutes/60+(planned.timeMinutes||0)/60;if(key>='2026-11-11'&&key<=lecturePlanEnd)return 1;return baseHours[(d.getDay()+6)%7]}
function topSubject(sessions){if(!sessions.length)return '—';return subjects.map(s=>[s,sessions.filter(x=>x.subject===s).reduce((a,x)=>a+Number(x.minutes),0)]).sort((a,b)=>b[1]-a[1])[0][0]}
function legacyTodaySchedule(d){const day=(d.getDay()+6)%7;const schedule=day>=3?[['기본이론 강의 · 복습','집중 학습 · 3시간','행정법','13:15–16:15','study']]:[['영어 단어 암기','매일 루틴 · 1시간','영어','09:15–10:15','study'],['기본이론 강의','집중 학습','국어 · 행정법 · 행정학','10:30–12:30','study']];return schedule.map(([title,sub,subject,time,type])=>({title,sub,subject,time,type})).concat(day<3?[{title:'편의점 근무',sub:'정기 근무',time:'20:00–24:00',type:'work'}]:[])}
function todaySchedule(d, lecturePlan){
  const key=dateKey(d), planned=lecturePlan.find(day=>dateKey(day.date)===key);
  if(noStudyDates.has(key))return [{title:'예비군',sub:'학습 배정 없음',time:'종일',type:'break'}];
  const dayEvents=specialEvents[key]||[];
  if(dayEvents.some(e=>e.allDay))return dayEvents.map(e=>({title:e.title,sub:e.allDay?'하루 종일 · 학습 배정 없음':'특별 일정',time:e.allDay?'종일':`${e.start}–${e.end}`,type:'work'}));
  if(!planned)return legacyTodaySchedule(d);
  // Days before today show what was really watched and recorded, not what the plan said.
  const past=key<todayKey();
  const out=layoutDay({date:d,wordMinutes:past?Math.max(0,planned.wordMinutes-(planned.missedWordMinutes||0)):planned.wordMinutes,wordSub:'신규 단어와 누적 복습',tasks:past?(planned.watchedTasks||[]):planned.tasks,timeBlocks:past?[]:(planned.timeBlocks||[])});
  const schedule=out.rows.slice();
  // Shifts and appointments, with the travel time before and after them.
  dayBusy(d).forEach(b=>{
    schedule.push({title:b.title,sub:b.sub,time:`${showClock(b.from)}–${showClock(Math.min(1440,b.to))}`,type:'work'});
    if(b.travel>0){
      schedule.push({title:'이동',sub:`${b.title} 가는 시간 ${b.travel}분`,time:`${showClock(b.from-b.travel)}–${showClock(b.from)}`,type:'break'});
      if(b.to+b.travel<=1440)schedule.push({title:'이동',sub:`${b.title} 다녀오는 시간 ${b.travel}분`,time:`${showClock(b.to)}–${showClock(b.to+b.travel)}`,type:'break'});
    }
  });
  if(past&&out.unplacedLectures)schedule.push({title:'기록 일부는 표시하지 못했어',sub:`수강 기록 ${out.unplacedLectures}강은 시간이 겹쳐서 시간표에 넣지 못했어`,time:'22:30–22:30',type:'warn'});
  if(!past&&(out.unplacedLectures||out.unplacedBlocks))schedule.push({title:'시간이 부족해요',sub:`${out.unplacedLectures?`강의 ${out.unplacedLectures}강`:''}${out.unplacedLectures&&out.unplacedBlocks?' · ':''}${out.unplacedBlocks?`시간 계획 ${out.unplacedBlocks}개`:''}은 근무와 이동 시간 때문에 이 날 시간표에 넣지 못했어`,time:'22:30–22:30',type:'warn'});
  return schedule.sort((a,b)=>a.time.localeCompare(b.time));
}function RecordRow({item,onDelete}){return <div className="record-row"><div className={`record-subject ${subjects.indexOf(item.subject)>=0?`color-${subjects.indexOf(item.subject)}`:''}`}>{item.subject==='영어'?'A':item.subject.slice(0,1)}</div><div className="record-detail"><b>{item.subject} <span>· {item.kind}</span></b><small>{cleanMemo(item.memo)||'기록한 공부 시간'}</small></div><div className="record-time"><b>{fmt(Number(item.minutes))}</b><small>{new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric'}).format(new Date(item.date+'T00:00:00'))}</small></div><button className="delete-button" aria-label="기록 삭제" onClick={()=>onDelete(item.at)}><X size={15}/></button></div>}
export default App;


"use strict";

const STORAGE_KEY = "pypData";
const OLD_STORAGE_KEY = "levelUpData";

const $ = (id) => document.getElementById(id);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const isoDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const weekStartFor = (value) => {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return isoDate(date);
};
const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));
const dateLabel = (value) => {
  if (!value) return "";
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
};
const minutesLabel = (n) => {
  n = Math.max(0, Math.round(Number(n) || 0));
  return n >= 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n} min`;
};

const defaultChallenges = [
  { id: "move", name: "20 Minuten bewegen", xp: 20 },
  { id: "water", name: "Genug Wasser trinken", xp: 10 },
  { id: "learn", name: "15 Minuten etwas lernen", xp: 15 },
  { id: "workout", name: "Eine Bewegungseinheit absolvieren", xp: 20 },
  { id: "plan", name: "Den nächsten Tag planen", xp: 10 }
];

function initialState() {
  return {
    version: 2,
    xp: 0,
    challenges: defaultChallenges,
    challengeDone: {},
    habits: [],
    quests: [],
    workouts: [],
    runs: [],
    plans: [],
    projects: [],
    schedule: [],
    screenTime: [],
    createdAt: new Date().toISOString()
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalize(JSON.parse(raw));

    // Migration: Daten aus der bisherigen LEVELUP-Version übernehmen.
    const oldRaw = localStorage.getItem(OLD_STORAGE_KEY);
    if (oldRaw) {
      const old = JSON.parse(oldRaw);
      const migrated = initialState();
      migrated.xp = Number(old.xp) || 0;

      if (Array.isArray(old.workouts)) migrated.workouts = old.workouts;

      // Bisherige Challenges soweit möglich in das neue Tagesformat übertragen.
      if (old.completedChallenges && typeof old.completedChallenges === "object") {
        migrated.challengeDone = old.completedChallenges;
      } else if (old.challenges && typeof old.challenges === "object" && !Array.isArray(old.challenges)) {
        migrated.challengeDone = old.challenges;
      }
      return normalize(migrated);
    }
  } catch (error) {
    console.error("PYP-Daten konnten nicht geladen werden:", error);
  }
  return initialState();
}

function normalize(input) {
  const base = initialState();
  const data = { ...base, ...(input || {}) };

  for (const key of ["challenges", "habits", "quests", "workouts", "runs", "plans", "projects", "schedule", "screenTime"]) {
    if (!Array.isArray(data[key])) data[key] = base[key];
  }
  if (!data.challengeDone || typeof data.challengeDone !== "object" || Array.isArray(data.challengeDone)) {
    data.challengeDone = {};
  }
  data.xp = Math.max(0, Number(data.xp) || 0);
  data.challenges = data.challenges.length ? data.challenges : defaultChallenges;
  data.habits = data.habits.map(item => ({
    ...item,
    weeklyGoal: Math.min(7, Math.max(1, Math.floor(Number(item.weeklyGoal) || 7)))
  }));
  return data;
}

let state = loadState();
let timerInterval = null;
let timerRemaining = 90;
let timerEndAt = null;
let audioContext = null;
let liveWorkout = null;
let liveWorkoutInterval = null;
let screenWakeLock = null;
let calendarCursor = new Date();
let selectedCalendarDate = today();
let habitWeekStart = weekStartFor(today());

function saveState(syncCloud = true) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (syncCloud) window.dispatchEvent(new CustomEvent("pyp:local-save", { detail: { state } }));
    return true;
  } catch (error) {
    console.error("Speichern fehlgeschlagen:", error);
    alert("Die Daten konnten nicht gespeichert werden. Exportiere ein Backup und prüfe den verfügbaren Browser-Speicher.");
    return false;
  }
}

function levelInfo() {
  const xp = Math.max(0, state.xp);
  const level = Math.floor(xp / 100) + 1;
  return { xp, level, inLevel: xp % 100, next: 100 - (xp % 100) };
}

function addXP(amount) {
  state.xp = Math.max(0, state.xp + amount);
}

function dateDone(date, id, category) {
  const key = `${category}:${id}`;
  return Array.isArray(state.challengeDone[date]) && state.challengeDone[date].includes(key);
}

function todayDone(id, category) {
  return dateDone(today(), id, category);
}

function setDateDone(date, id, category, checked) {
  if (!Array.isArray(state.challengeDone[date])) state.challengeDone[date] = [];
  const key = `${category}:${id}`;
  const list = state.challengeDone[date];
  const exists = list.includes(key);
  if (checked && !exists) list.push(key);
  if (!checked && exists) list.splice(list.indexOf(key), 1);
}

function toggleDaily(item, category, checked) {
  toggleDailyForDate(item, category, today(), checked);
}

function toggleDailyForDate(item, category, date, checked) {
  if (dateDone(date, item.id, category) === checked) return;
  setDateDone(date, item.id, category, checked);
  addXP(checked ? Number(item.xp || 0) : -Number(item.xp || 0));
  saveState();
  renderAll();
  if (checked) playTone();
}

function escapeNewlines(value) {
  return String(value || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function emptyMessage(text) {
  return `<div class="empty-state">${esc(text)}</div>`;
}

function renderHeader() {
  const date = new Date();
  $("today-label").textContent = date.toLocaleDateString("de-DE", {
    weekday: "long", day: "numeric", month: "long", year: "numeric"
  }).toUpperCase();

  const info = levelInfo();
  $("header-level").textContent = info.level;
  $("hero-level").textContent = String(info.level).padStart(2, "0");
  $("hero-xp").textContent = `${info.xp} XP`;
  $("xp-bar").style.width = `${info.inLevel}%`;
  $("xp-next").textContent = `${info.next} XP bis zum nächsten Level`;
}

function streakCount() {
  let count = 0;
  const d = new Date();
  // Wenn heute noch nichts abgehakt ist, darf die Serie vom Vortag weiterlaufen.
  if (!(state.challengeDone[today()] || []).length) d.setDate(d.getDate() - 1);

  while (count < 500) {
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (!(state.challengeDone[key] || []).length) break;
    count++;
    d.setDate(d.getDate() - 1);
  }
  return count;
}

function projectProgress(project) {
  const tasks = Array.isArray(project.tasks) ? project.tasks : [];
  if (!tasks.length) return 0;
  return Math.round(tasks.filter(t => t.done).length / tasks.length * 100);
}

function renderChallenges() {
  const items = state.challenges;
  const done = items.filter(item => todayDone(item.id, "challenge")).length;
  $("dashboard-challenges").innerHTML = items.length
    ? items.map(item => `
      <div class="list-item ${todayDone(item.id, "challenge") ? "completed" : ""}">
        <input class="check-control daily-check" type="checkbox"
          data-id="${esc(item.id)}" data-category="challenge"
          ${todayDone(item.id, "challenge") ? "checked" : ""}
          aria-label="${esc(item.name)} abhaken">
        <div class="list-item-main"><strong class="item-title">${esc(item.name)}</strong><small>Tägliche Challenge</small></div>
        <span class="xp-tag">${Number(item.xp) || 0} XP</span>
      </div>`).join("")
    : emptyMessage("Noch keine Challenges vorhanden.");

  $("dash-habits").textContent = `${done}/${items.length}`;
}

function renderDailyList(containerId, items, category) {
  const container = $(containerId);
  if (!items.length) {
    container.innerHTML = emptyMessage(category === "habit"
      ? "Noch keine Gewohnheiten. Erstelle oben deine erste."
      : "Noch keine Quests. Erstelle oben deine erste Aufgabe.");
    return;
  }

  container.innerHTML = items.map(item => `
    <div class="list-item ${todayDone(item.id, category) ? "completed" : ""}">
      <input class="check-control daily-check" type="checkbox" data-id="${esc(item.id)}"
        data-category="${category}" ${todayDone(item.id, category) ? "checked" : ""}
        aria-label="${esc(item.name)} abhaken">
      <div class="list-item-main"><strong class="item-title">${esc(item.name)}</strong>
        <small>${category === "habit" ? "Tägliche Gewohnheit" : "Eigene Quest"}</small>
      </div>
      <span class="xp-tag">${Number(item.xp) || 0} XP</span>
      <button class="icon-button delete-daily" data-id="${esc(item.id)}" data-category="${category}" aria-label="Löschen">×</button>
    </div>`).join("");
}

function renderHabitWeek() {
  const weekDates = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(`${habitWeekStart}T12:00:00`);
    date.setDate(date.getDate() + index);
    return isoDate(date);
  });
  const weekEnd = weekDates[6];
  const labelOptions = { day: "numeric", month: "short" };
  const startLabel = new Date(`${habitWeekStart}T12:00:00`).toLocaleDateString("de-DE", labelOptions);
  const endLabel = new Date(`${weekEnd}T12:00:00`).toLocaleDateString("de-DE", { ...labelOptions, year: "numeric" });
  const currentWeekStart = weekStartFor(today());

  $("habit-week-label").textContent = `${startLabel} – ${endLabel}`;
  $("habit-week-next").disabled = habitWeekStart >= currentWeekStart;

  if (!state.habits.length) {
    $("habit-week-table").innerHTML = emptyMessage("Erstelle deine erste Gewohnheit, damit sie hier erscheint.");
    return;
  }

  const headings = weekDates.map(date => {
    const day = new Date(`${date}T12:00:00`);
    const weekday = day.toLocaleDateString("de-DE", { weekday: "short" }).replace(".", "");
    return `<th scope="col"><span>${weekday}</span><small>${day.getDate()}</small></th>`;
  }).join("");
  const rows = state.habits.map(item => {
    const completed = weekDates.filter(date => dateDone(date, item.id, "habit")).length;
    const goalMet = completed >= item.weeklyGoal;
    const cells = weekDates.map(date => {
      const checked = dateDone(date, item.id, "habit");
      const future = date > today();
      return `<td><input class="habit-day-check" type="checkbox" data-id="${esc(item.id)}" data-date="${date}"
        ${checked ? "checked" : ""} ${future ? "disabled" : ""}
        aria-label="${esc(item.name)}: ${dateLabel(date)}${future ? ", noch nicht verfügbar" : ""}"></td>`;
    }).join("");
    return `<tr>
      <th scope="row"><strong>${esc(item.name)}</strong><small>${completed}/${item.weeklyGoal} · ${goalMet ? "Ziel erreicht" : "noch " + (item.weeklyGoal - completed)}</small></th>
      ${cells}
      <td><label class="sr-only" for="habit-goal-${esc(item.id)}">Wochenziel für ${esc(item.name)} (1 bis 7 Tage)</label>
        <input class="habit-goal-input" id="habit-goal-${esc(item.id)}" type="number" min="1" max="7" step="1" value="${item.weeklyGoal}"
          data-id="${esc(item.id)}" aria-label="Wochenziel für ${esc(item.name)} in Tagen"></td>
      <td><button class="icon-button delete-daily" data-id="${esc(item.id)}" data-category="habit" aria-label="${esc(item.name)} löschen">×</button></td>
    </tr>`;
  }).join("");

  $("habit-week-table").innerHTML = `<div class="habit-table-scroll"><table class="habit-table">
    <thead><tr><th scope="col">Gewohnheit</th>${headings}<th scope="col">Ziel</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function renderWorkouts() {
  const sorted = [...state.workouts].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const total = state.workouts.reduce((sum, w) => sum + (Number(w.minutes) || 0), 0) +
    state.runs.reduce((sum, run) => sum + (Number(run.minutes) || 0), 0);
  $("total-minutes").textContent = `${total} Min.`;

  $("workout-list").innerHTML = sorted.length ? sorted.slice(0, 50).map(w => {
    const detail = [];
    if (w.weight !== "" && w.weight != null && Number(w.weight) > 0) detail.push(`${esc(w.weight)} kg`);
    if (w.sets) detail.push(`${esc(w.sets)} Sätze`);
    if (w.reps) detail.push(`${esc(w.reps)} Wdh.`);
    if (Number(w.holdSeconds) > 0) detail.push(`${esc(w.holdSeconds)} Sek. Halten`);
    if (w.intensity) detail.push(esc(w.intensity));
    const duration = Number(w.minutes) > 0 ? `${Number(w.minutes)} Min.` : "";
    return `<div class="list-item">
      <div class="list-item-main"><strong>${esc(w.exercise || "Training")}</strong>
      <small>${dateLabel(w.date)}${duration ? ` · ${duration}` : ""} ${detail.length ? "· " + detail.join(" · ") : ""}</small></div>
      <button class="icon-button edit-workout" data-id="${esc(w.id)}" type="button">Bearbeiten</button>
      <button class="icon-button delete-workout" data-id="${esc(w.id)}" aria-label="Training löschen">×</button>
    </div>`;
  }).join("") : emptyMessage("Noch keine Trainingseinheiten gespeichert.");

  const sessions = new Set(state.workouts.map(workout => workout.sessionId || workout.id));
  $("dash-workouts").textContent = sessions.size + state.runs.length;
  $("stat-minutes").textContent = total.toLocaleString("de-DE");
}

function paceLabel(minutes, distance) {
  if (!(Number(distance) > 0) || !(Number(minutes) > 0)) return "—";
  const seconds = Math.round(Number(minutes) * 60 / Number(distance));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} min/km`;
}

function renderRunning() {
  const distance = state.runs.reduce((sum, run) => sum + (Number(run.distance) || 0), 0);
  const minutes = state.runs.reduce((sum, run) => sum + (Number(run.minutes) || 0), 0);
  $("run-total-distance").textContent = `${distance.toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`;
  $("run-average-pace").textContent = paceLabel(minutes, distance);

  const sorted = [...state.runs].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  $("run-list").innerHTML = sorted.length ? sorted.slice(0, 50).map(run => `
    <div class="list-item">
      <div class="list-item-main"><strong>${Number(run.distance).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km · ${paceLabel(run.minutes, run.distance)}</strong>
      <small>${dateLabel(run.date)} · ${Number(run.minutes) || 0} Min.${run.route ? ` · ${esc(run.route)}` : ""}</small></div>
      <button class="icon-button delete-run" data-id="${esc(run.id)}" aria-label="Lauf löschen">×</button>
    </div>`).join("") : emptyMessage("Noch keine Läufe protokolliert.");
}

function planSettingsLabel(plan) {
  const sets = Number(plan.sets) || (plan.type === "mobility" ? 2 : 3);
  const reps = Number(plan.reps) || (plan.type === "mobility" ? 8 : 10);
  const rest = Number(plan.restSeconds) || (plan.type === "mobility" ? 30 : 90);
  const exercises = Array.isArray(plan.exercises) && plan.exercises.length ? plan.exercises : [plan.name];
  const exerciseReps = exercises.map((exercise, index) => ({
    exercise,
    reps: Number(plan.exerciseReps?.[index]) || reps
  }));
  const repsLabel = exerciseReps.every(item => item.reps === exerciseReps[0].reps)
    ? `${exerciseReps[0].reps} Wdh.`
    : exerciseReps.map(item => `${esc(item.exercise)} ${item.reps} Wdh.`).join(" · ");
  if (plan.type === "mobility") {
    const holds = exercises.map((exercise, index) =>
      `${esc(exercise)} ${Math.max(0, Number(plan.exerciseHoldSeconds?.[index]) || 0)} Sek.`
    ).join(" · ");
    return `${sets} Sätze · ${repsLabel} · Pause ${rest} Sek. · Halten: ${holds}`;
  }
  const weights = exercises.map((exercise, index) => {
    const weight = plan.exerciseWeights?.[index];
    return Number(weight) > 0 ? `${esc(exercise)} ${esc(weight)} kg` : "";
  }).filter(Boolean);
  return `${sets} Sätze · ${repsLabel} · Pause ${rest} Sek.${weights.length ? ` · ${weights.join(" · ")}` : ""}`;
}

function renderPlans() {
  const strengthPlans = state.plans.filter(plan => plan.type !== "mobility");
  const mobilityPlans = state.plans.filter(plan => plan.type === "mobility");
  $("plan-list").innerHTML = strengthPlans.length ? strengthPlans.map(plan => `
    <div class="list-item">
      <div class="list-item-main"><strong>${esc(plan.name)}</strong>
      <small>${(plan.exercises || []).map(esc).join(" · ") || "Keine Übungen eingetragen"}</small>
      <small>${planSettingsLabel(plan)}</small></div>
      <button class="button button-quiet start-plan" data-id="${esc(plan.id)}" type="button">Live starten</button>
      <button class="icon-button delete-plan" data-id="${esc(plan.id)}" aria-label="Plan löschen">×</button>
    </div>`).join("") : emptyMessage("Erstelle einen Trainingsplan, um ihn hier zu sehen.");
  $("mobility-plan-list").innerHTML = mobilityPlans.length ? mobilityPlans.map(plan => `
    <div class="list-item">
      <div class="list-item-main"><strong>${esc(plan.name)}</strong>
      <small>${(plan.exercises || []).map(esc).join(" · ") || "Keine Übungen eingetragen"}</small>
      <small>${planSettingsLabel(plan)}</small></div>
      <button class="button button-quiet start-plan" data-id="${esc(plan.id)}" type="button">Mobilität starten</button>
      <button class="icon-button delete-plan" data-id="${esc(plan.id)}" aria-label="Mobilitätsplan löschen">×</button>
    </div>`).join("") : emptyMessage("Erstelle einen Mobilitätsplan, um ihn hier zu sehen.");
}

function renderProjects() {
  const target = $("project-list");
  target.innerHTML = state.projects.length ? state.projects.map(project => {
    const percent = projectProgress(project);
    return `<article class="project-card">
      <div class="section-heading"><div><h3>${esc(project.name)}</h3></div><span class="xp-tag">${percent}%</span></div>
      <p>${esc(project.description || "Dein persönliches Projekt.")}</p>
      <div class="project-progress-label"><span>Fortschritt</span><span>${(project.tasks || []).filter(t => t.done).length}/${(project.tasks || []).length}</span></div>
      <div class="progress-track"><div class="progress-fill" style="width:${percent}%"></div></div>
      <div class="task-list">${(project.tasks || []).map(task => `
        <div class="task-row">
          <input type="checkbox" class="project-task-check" data-project="${esc(project.id)}" data-task="${esc(task.id)}"
            ${task.done ? "checked" : ""} id="task-${esc(project.id)}-${esc(task.id)}">
          <label for="task-${esc(project.id)}-${esc(task.id)}">${esc(task.name)}</label>
        </div>`).join("")}</div>
      <div class="project-actions"><button class="icon-button delete-project" data-id="${esc(project.id)}">Projekt löschen</button></div>
    </article>`;
  }).join("") : emptyMessage("Du hast noch keine Projekte. Erstelle dein erstes Projekt.");

  const dashboard = $("dashboard-projects");
  const few = state.projects.slice(0, 2);
  dashboard.innerHTML = few.length ? few.map(p => `
    <div class="project-card"><h3>${esc(p.name)}</h3>
    <div class="project-progress-label"><span>Fortschritt</span><strong>${projectProgress(p)}%</strong></div>
    <div class="progress-track"><div class="progress-fill" style="width:${projectProgress(p)}%"></div></div></div>`).join("")
    : emptyMessage("Deine Projekte werden hier angezeigt.");
}

function calendarEventsFor(date) {
  const planned = state.schedule.filter(item => item.date === date).map(item => {
    const project = state.projects.find(entry => entry.id === item.projectId);
    return { ...item, source: "schedule", projectName: project?.name || "", details: "" };
  });
  const workouts = state.workouts.filter(item => item.date === date).map(item => ({
    id: item.id, date, time: "", kind: "training", title: item.exercise || "Training",
    source: "workout", details: `${Number(item.minutes) || 0} Min.`
  }));
  const runs = state.runs.filter(item => item.date === date).map(item => ({
    id: item.id, date, time: "", kind: "running", title: `Laufen · ${Number(item.distance).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`,
    source: "run", details: `${Number(item.minutes) || 0} Min. · ${paceLabel(item.minutes, item.distance)}`
  }));
  return [...planned, ...workouts, ...runs].sort((a, b) => (a.time || "23:59").localeCompare(b.time || "23:59"));
}

function renderCalendar() {
  const year = calendarCursor.getFullYear();
  const month = calendarCursor.getMonth();
  $("calendar-month").textContent = calendarCursor.toLocaleDateString("de-DE", { month: "long", year: "numeric" });

  const projectSelect = $("schedule-project");
  const selectedProject = projectSelect.value;
  projectSelect.innerHTML = `<option value="">Kein Projekt</option>` + state.projects.map(project =>
    `<option value="${esc(project.id)}">${esc(project.name)}</option>`
  ).join("");
  if (state.projects.some(project => project.id === selectedProject)) projectSelect.value = selectedProject;

  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const cells = [];
  for (let index = 0; index < cellCount; index++) {
    const date = new Date(year, month, index - firstWeekday + 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const events = calendarEventsFor(key);
    const classes = ["calendar-day"];
    if (date.getMonth() !== month) classes.push("outside-month");
    if (key === selectedCalendarDate) classes.push("selected");
    if (key === today()) classes.push("is-today");
    const dots = events.slice(0, 3).map(item => `<i class="calendar-dot calendar-dot-${esc(item.kind)}"></i>`).join("");
    const extra = events.length > 3 ? `<small>+${events.length - 3}</small>` : "";
    cells.push(`<button class="${classes.join(" ")}" type="button" data-date="${key}" aria-label="${dateLabel(key)}${events.length ? `, ${events.length} Einträge` : ""}">
      <span class="calendar-day-number">${date.getDate()}</span><span class="calendar-day-events">${dots}${extra}</span></button>`);
  }
  $("calendar-grid").innerHTML = cells.join("");

  const selectedDate = new Date(`${selectedCalendarDate}T12:00:00`);
  $("agenda-date").textContent = selectedDate.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
  const labels = { project: "Projektzeit", training: "Training", focus: "Fokuszeit", running: "Laufen" };
  const events = calendarEventsFor(selectedCalendarDate);
  $("calendar-agenda").innerHTML = events.length ? events.map(item => `
    <div class="list-item calendar-agenda-item">
      <i class="calendar-dot calendar-dot-${esc(item.kind)}"></i>
      <div class="list-item-main"><strong>${item.time ? `${esc(item.time)} · ` : ""}${esc(item.title)}</strong>
        <small>${labels[item.kind] || "Termin"}${item.projectName ? ` · ${esc(item.projectName)}` : ""}${item.details ? ` · ${esc(item.details)}` : ""}</small></div>
      ${item.source === "schedule" ? `<button class="icon-button delete-schedule" data-id="${esc(item.id)}" aria-label="Termin löschen">×</button>` : ""}
    </div>`).join("") : emptyMessage("Für diesen Tag ist noch nichts geplant.");
}

function screenMap() {
  return new Map(state.screenTime.map(row => [row.date, Number(row.minutes) || 0]));
}

function lastSevenDays() {
  const list = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    list.push({ date, label: d.toLocaleDateString("de-DE", { weekday: "short" }) });
  }
  return list;
}

function chartHTML(rows, suffix, emptyText = "Noch keine Daten für diesen Zeitraum.") {
  const valid = rows.filter(r => r.value !== null && r.value !== undefined && Number.isFinite(Number(r.value)));
  if (!valid.length) return emptyMessage(emptyText);
  const max = Math.max(1, ...valid.map(r => Number(r.value)));
  return rows.map(r => {
    if (r.value === null || r.value === undefined || !Number.isFinite(Number(r.value))) {
      return `<div class="chart-row"><span class="chart-label">${esc(r.label)}</span><div class="chart-track"></div><span class="chart-value">—</span></div>`;
    }
    const value = Math.max(0, Number(r.value));
    const width = value === 0 ? 0 : Math.max(2, value / max * 100);
    return `<div class="chart-row"><span class="chart-label">${esc(r.label)}</span>
      <div class="chart-track"><div class="chart-bar" style="width:${width}%"></div></div>
      <span class="chart-value">${esc(value)} ${suffix}</span></div>`;
  }).join("");
}

function renderScreenTime() {
  const map = screenMap();
  const days = lastSevenDays();
  const rows = days.map(d => ({ ...d, value: map.has(d.date) ? map.get(d.date) : null }));
  const valid = rows.filter(r => r.value !== null);
  const avg = valid.length ? Math.round(valid.reduce((sum, r) => sum + r.value, 0) / valid.length) : null;

  $("screen-chart").innerHTML = chartHTML(rows.map(r => ({ label: `${r.label} ${r.date.slice(8)}`, value: r.value })), "min");
  $("stats-screen-chart").innerHTML = chartHTML(rows.map(r => ({ label: `${r.label} ${r.date.slice(8)}`, value: r.value })), "min");
  $("screen-average").textContent = avg === null ? "Ø —" : `Ø ${minutesLabel(avg)}`;

  const sorted = [...state.screenTime].sort((a, b) => b.date.localeCompare(a.date));
  $("screen-history").innerHTML = sorted.length ? sorted.slice(0, 30).map(row => `
    <div class="list-item"><div class="list-item-main"><strong>${dateLabel(row.date)}</strong>
    <small>${minutesLabel(row.minutes)} Bildschirmzeit</small></div>
    <button class="icon-button delete-screen" data-date="${esc(row.date)}" aria-label="Eintrag löschen">×</button></div>`).join("")
    : emptyMessage("Noch keine Bildschirmzeit erfasst.");

  const last = [...state.screenTime].sort((a, b) => b.date.localeCompare(a.date))[0];
  $("dash-screen-time").textContent = last ? minutesLabel(last.minutes) : "Noch keine Daten";

  const mini = $("dash-screen-bars");
  const max = Math.max(1, ...rows.map(r => r.value || 0));
  mini.innerHTML = rows.map(r => `
    <div class="mini-bar-wrap" title="${esc(r.date)}: ${r.value === null ? "keine Daten" : minutesLabel(r.value)}">
      <div class="mini-bar" style="height:${r.value === null ? 3 : Math.max(3, (r.value / max) * 55)}px;opacity:${r.value === null ? .2 : 1}"></div>
      <small>${esc(r.label)}</small>
    </div>`).join("");
}

function renderStats() {
  const info = levelInfo();
  $("stat-xp").textContent = info.xp.toLocaleString("de-DE");
  $("stat-habits").textContent = String(
    state.habits.filter(x => todayDone(x.id, "habit")).length +
    state.quests.filter(x => todayDone(x.id, "quest")).length +
    state.challenges.filter(x => todayDone(x.id, "challenge")).length
  );
  const projects = state.projects;
  const avg = projects.length ? Math.round(projects.reduce((sum, p) => sum + projectProgress(p), 0) / projects.length) : 0;
  $("stat-projects").textContent = `${avg}%`;

  const rows = lastSevenDays().map(d => ({
    label: `${d.label} ${d.date.slice(8)}`,
    value: state.workouts.filter(w => w.date === d.date).reduce((sum, w) => sum + (Number(w.minutes) || 0), 0) +
      state.runs.filter(run => run.date === d.date).reduce((sum, run) => sum + (Number(run.minutes) || 0), 0)
  }));
  $("workout-chart").innerHTML = chartHTML(rows, "min", "Noch keine Trainingsdaten für diese Woche.");
  renderTrainingTrends();
}

function trendChartHTML(rows, formatValue, lowerIsBetter = false) {
  if (!rows.length) return emptyMessage("Protokolliere weitere Einheiten, um den Verlauf zu sehen.");
  const width = 640, height = 240;
  const padding = { top: 20, right: 24, bottom: 42, left: 58 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const values = rows.map(row => row.value);
  const dataMin = Math.min(...values), dataMax = Math.max(...values);
  const range = dataMax - dataMin || Math.max(1, dataMax * 0.1);
  const min = Math.max(0, dataMin - range * 0.15);
  const max = dataMax + range * 0.15 || 1;
  const x = index => padding.left + (rows.length === 1 ? plotWidth / 2 : index / (rows.length - 1) * plotWidth);
  const y = value => padding.top + (max - value) / (max - min) * plotHeight;
  const points = rows.map((row, index) => `${x(index)},${y(row.value)}`).join(" ");
  const grid = Array.from({ length: 4 }, (_, index) => {
    const value = min + (max - min) * index / 3;
    const position = y(value);
    return `<line class="trend-grid-line" x1="${padding.left}" y1="${position}" x2="${width - padding.right}" y2="${position}"></line>
      <text class="trend-axis-label" x="${padding.left - 8}" y="${position + 4}" text-anchor="end">${esc(formatValue(value))}</text>`;
  }).join("");
  const labels = rows.map((row, index) => {
    const label = new Date(`${row.date}T12:00:00`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
    const showLabel = rows.length <= 8 || index === 0 || index === rows.length - 1 ||
      index % Math.ceil(rows.length / 6) === 0;
    return `${showLabel ? `<text class="trend-axis-label" x="${x(index)}" y="${height - 12}" text-anchor="middle">${label}</text>` : ""}
      <circle class="trend-point" cx="${x(index)}" cy="${y(row.value)}" r="5"><title>${dateLabel(row.date)}: ${esc(formatValue(row.value))}</title></circle>`;
  }).join("");
  const difference = rows[rows.length - 1].value - rows[0].value;
  const direction = Math.abs(difference) < 0.0001 ? "unverändert"
    : lowerIsBetter
      ? difference < 0 ? "verbessert (schneller)" : "verschlechtert (langsamer)"
      : difference > 0 ? "gestiegen" : "gesunken";
  return `<p class="trend-direction">Zuletzt ${direction}: ${esc(formatValue(rows[rows.length - 1].value))} (${rows.length} Einheiten)</p>
    <svg class="trend-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Verlauf über ${rows.length} Trainingseinheiten">
      ${grid}<polyline class="trend-line" points="${points}"></polyline>${labels}
    </svg>
    <ol class="trend-data">${rows.map(row => `<li>${dateLabel(row.date)}: ${esc(formatValue(row.value))}</li>`).join("")}</ol>`;
}

function renderTrainingTrends() {
  const exerciseSelect = $("weight-trend-exercise");
  const exercises = [...new Set(state.workouts
    .filter(workout => workout.exercise && Number(workout.weight) > 0)
    .map(workout => workout.exercise))].sort((a, b) => a.localeCompare(b, "de"));
  const selectedExercise = exercises.includes(exerciseSelect.value) ? exerciseSelect.value : exercises[0] || "";
  exerciseSelect.innerHTML = exercises.map(exercise =>
    `<option value="${esc(exercise)}">${esc(exercise)}</option>`
  ).join("");
  exerciseSelect.value = selectedExercise;
  const weightRows = state.workouts
    .filter(workout => workout.exercise === selectedExercise && Number(workout.weight) > 0 && validISODate(workout.date))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(workout => ({ date: workout.date, value: Number(workout.weight) }));
  $("weight-trend").innerHTML = weightRows.length
    ? trendChartHTML(weightRows, value => `${value.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg`)
    : emptyMessage(exercises.length ? "Noch keine Einträge für diese Übung." : "Protokolliere Trainingseinheiten mit Gewicht, um den Verlauf zu sehen.");

  const metric = $("run-trend-metric").value;
  const runRows = state.runs
    .filter(run => validISODate(run.date) && Number(run.distance) > 0 && Number(run.minutes) > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(run => ({ date: run.date, value: metric === "distance"
      ? Number(run.distance)
      : Number(run.minutes) / Number(run.distance) }));
  $("run-trend").innerHTML = runRows.length
    ? trendChartHTML(runRows, value => metric === "distance"
      ? `${value.toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`
      : paceLabel(value, 1), metric === "pace")
    : emptyMessage("Protokolliere Läufe mit Strecke und Dauer, um den Verlauf zu sehen.");
}

function renderAll() {
  renderHeader();
  renderChallenges();
  renderHabitWeek();
  renderDailyList("quest-list", state.quests, "quest");
  renderWorkouts();
  renderRunning();
  renderPlans();
  renderProjects();
  renderCalendar();
  renderScreenTime();
  renderStats();
  $("dash-streak").textContent = `${streakCount()} Tage`;
  const totalChallenges = state.challenges.filter(item => todayDone(item.id, "challenge")).length;
  const totalHabits = state.habits.filter(item => todayDone(item.id, "habit")).length;
  const totalQuests = state.quests.filter(item => todayDone(item.id, "quest")).length;
  const totalItems = state.challenges.length + state.habits.length + state.quests.length;
  $("dash-habits").textContent = `${totalChallenges + totalHabits + totalQuests}/${totalItems}`;
}

function showPage(page) {
  const valid = ["dashboard", "calendar", "habits", "training", "projects", "screen-time", "stats", "settings"];
  if (!valid.includes(page)) page = "dashboard";

  document.querySelectorAll(".page").forEach(el => el.classList.toggle("active", el.id === `page-${page}`));
  document.querySelectorAll("[data-page]").forEach(el => {
    const active = el.dataset.page === page;
    el.classList.toggle("active", active);
    if (el.classList.contains("nav-link")) {
      if (active) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    }
  });

  const titles = {
    dashboard: "Dashboard", calendar: "Kalender", habits: "Habits & Quests", training: "Training",
    projects: "Projekte", "screen-time": "Bildschirmzeit", stats: "Statistiken", settings: "Einstellungen"
  };
  $("page-title").textContent = titles[page];
  if (location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
}

document.querySelectorAll("[data-page]").forEach(link => {
  link.addEventListener("click", event => {
    event.preventDefault();
    showPage(link.dataset.page);
  });
});
window.addEventListener("hashchange", () => showPage(location.hash.slice(1)));

$("calendar-prev").addEventListener("click", () => {
  calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() - 1, 1);
  renderCalendar();
});
$("calendar-next").addEventListener("click", () => {
  calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + 1, 1);
  renderCalendar();
});
$("calendar-today").addEventListener("click", () => {
  calendarCursor = new Date();
  calendarCursor.setDate(1);
  selectedCalendarDate = today();
  $("schedule-date").value = selectedCalendarDate;
  renderCalendar();
});
$("calendar-grid").addEventListener("click", event => {
  const day = event.target.closest(".calendar-day");
  if (!day) return;
  selectedCalendarDate = day.dataset.date;
  calendarCursor = new Date(`${selectedCalendarDate}T12:00:00`);
  calendarCursor.setDate(1);
  $("schedule-date").value = selectedCalendarDate;
  renderCalendar();
});

$("schedule-form").addEventListener("submit", event => {
  event.preventDefault();
  const title = $("schedule-title").value.trim();
  const date = $("schedule-date").value;
  if (!title || !date) return;
  state.schedule.push({
    id: uid(), title, date, time: $("schedule-time").value,
    kind: $("schedule-kind").value, projectId: $("schedule-project").value
  });
  selectedCalendarDate = date;
  calendarCursor = new Date(`${date}T12:00:00`);
  calendarCursor.setDate(1);
  $("schedule-form").reset();
  $("schedule-date").value = selectedCalendarDate;
  saveState(); renderAll();
});

$("habit-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = $("habit-name").value.trim();
  const weeklyGoal = Number($("habit-goal").value);
  if (!name || !Number.isInteger(weeklyGoal) || weeklyGoal < 1 || weeklyGoal > 7) {
    alert("Bitte gib ein Wochenziel zwischen 1 und 7 Tagen ein.");
    return;
  }
  state.habits.push({ id: uid(), name, xp: Number($("habit-xp").value) || 10, weeklyGoal });
  $("habit-form").reset();
  $("habit-xp").value = "10";
  $("habit-goal").value = "4";
  saveState(); renderAll();
});

$("quest-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = $("quest-name").value.trim();
  if (!name) return;
  state.quests.push({ id: uid(), name, xp: Number($("quest-xp").value) || 20 });
  $("quest-form").reset();
  $("quest-xp").value = "20";
  saveState(); renderAll();
});

document.addEventListener("change", event => {
  const target = event.target;

  if (target.matches(".habit-day-check")) {
    const item = state.habits.find(habit => habit.id === target.dataset.id);
    const date = target.dataset.date;
    if (item && date <= today()) toggleDailyForDate(item, "habit", date, target.checked);
  }

  if (target.matches(".habit-goal-input")) {
    const item = state.habits.find(habit => habit.id === target.dataset.id);
    const weeklyGoal = Number(target.value);
    if (!item) return;
    if (!Number.isInteger(weeklyGoal) || weeklyGoal < 1 || weeklyGoal > 7) {
      alert("Das Wochenziel muss zwischen 1 und 7 Tagen liegen.");
      renderAll();
      return;
    }
    item.weeklyGoal = weeklyGoal;
    saveState(); renderAll();
  }

  if (target.matches(".daily-check")) {
    const category = target.dataset.category;
    const id = target.dataset.id;
    const list = category === "habit" ? state.habits : category === "quest" ? state.quests : state.challenges;
    const item = list.find(x => x.id === id);
    if (item) toggleDaily(item, category, target.checked);
  }

  if (target.matches(".project-task-check")) {
    const project = state.projects.find(p => p.id === target.dataset.project);
    const task = project && project.tasks.find(t => t.id === target.dataset.task);
    if (task && task.done !== target.checked) {
      task.done = target.checked;
      saveState(); renderAll();
    }
  }
});

$("habit-week-prev").addEventListener("click", () => {
  const date = new Date(`${habitWeekStart}T12:00:00`);
  date.setDate(date.getDate() - 7);
  habitWeekStart = isoDate(date);
  renderHabitWeek();
});
$("habit-week-next").addEventListener("click", () => {
  if (habitWeekStart >= weekStartFor(today())) return;
  const date = new Date(`${habitWeekStart}T12:00:00`);
  date.setDate(date.getDate() + 7);
  habitWeekStart = isoDate(date);
  renderHabitWeek();
});
$("habit-week-current").addEventListener("click", () => {
  habitWeekStart = weekStartFor(today());
  renderHabitWeek();
});

document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;

  if (button.matches(".delete-schedule")) {
    state.schedule = state.schedule.filter(item => item.id !== button.dataset.id);
    saveState(); renderAll();
  }

  if (button.matches(".delete-run")) {
    const run = state.runs.find(item => item.id === button.dataset.id);
    if (run && confirm("Diesen Lauf löschen?")) {
      state.runs = state.runs.filter(item => item.id !== run.id);
      saveState(); renderAll();
    }
  }

  if (button.matches(".delete-daily")) {
    const category = button.dataset.category;
    const list = category === "habit" ? state.habits : state.quests;
    const item = list.find(x => x.id === button.dataset.id);
    if (item && confirm(`"${item.name}" wirklich löschen?`)) {
      // Bereits vergebene XP bleiben bestehen, da das Löschen keine abgeschlossene Aufgabe rückgängig macht.
      const key = `${category}:${item.id}`;
      for (const day of Object.keys(state.challengeDone)) {
        state.challengeDone[day] = state.challengeDone[day].filter(x => x !== key);
      }
      const index = list.findIndex(x => x.id === item.id);
      if (index >= 0) list.splice(index, 1);
      saveState(); renderAll();
    }
  }

  if (button.matches(".delete-workout")) {
    const workout = state.workouts.find(w => w.id === button.dataset.id);
    if (workout && confirm("Dieses Training löschen?")) {
      state.workouts = state.workouts.filter(w => w.id !== workout.id);
      saveState(); renderAll();
    }
  }

  if (button.matches(".edit-workout")) {
    const workout = state.workouts.find(item => item.id === button.dataset.id);
    if (workout) openWorkoutEditor(workout);
  }

  if (button.matches(".delete-plan")) {
    const plan = state.plans.find(p => p.id === button.dataset.id);
    if (plan && confirm(`Trainingsplan "${plan.name}" löschen?`)) {
      state.plans = state.plans.filter(p => p.id !== plan.id);
      saveState(); renderAll();
    }
  }

  if (button.matches(".start-plan")) {
    const plan = state.plans.find(p => p.id === button.dataset.id);
    if (plan) startLiveWorkout(plan);
  }

  if (button.matches(".delete-project")) {
    const project = state.projects.find(p => p.id === button.dataset.id);
    if (project && confirm(`Projekt "${project.name}" löschen?`)) {
      state.projects = state.projects.filter(p => p.id !== project.id);
      saveState(); renderAll();
    }
  }

  if (button.matches(".delete-screen")) {
    if (confirm(`Bildschirmzeit für ${dateLabel(button.dataset.date)} löschen?`)) {
      state.screenTime = state.screenTime.filter(r => r.date !== button.dataset.date);
      saveState(); renderAll();
    }
  }
});

$("workout-form").addEventListener("submit", event => {
  event.preventDefault();
  const exercise = $("exercise").value.trim();
  const minutes = Number($("minutes").value);
  if (!exercise || !Number.isFinite(minutes) || minutes < 1) return;

  state.workouts.push({
    id: uid(), exercise, minutes, intensity: $("intensity").value,
    weight: $("weight").value === "" ? "" : Number($("weight").value),
    sets: Number($("sets").value) || 0,
    reps: Number($("reps").value) || 0,
    date: today()
  });
  // XP für Workouts ist bewusst nicht automatisch vergeben, um doppelte Belohnungen zu vermeiden.
  $("exercise").value = "";
  $("weight").value = "";
  $("sets").value = "3";
  $("reps").value = "10";
  saveState(); renderAll();
});

$("run-form").addEventListener("submit", event => {
  event.preventDefault();
  const distance = Number($("run-distance").value);
  const minutes = Number($("run-minutes").value);
  const date = $("run-date").value;
  if (!Number.isFinite(distance) || distance <= 0 || !Number.isFinite(minutes) || minutes < 1 || !date) return;

  state.runs.push({
    id: uid(), distance, minutes, date, route: $("run-route").value.trim()
  });
  $("run-form").reset();
  $("run-date").value = today();
  saveState(); renderAll();
});

$("plan-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = $("plan-name").value.trim();
  if (!name) return;
  const exercises = escapeNewlines($("plan-exercises").value);
  state.plans.push({ id: uid(), name, exercises });
  const plan = state.plans[state.plans.length - 1];
  plan.type = "strength";
  plan.sets = Number($("plan-sets").value) || 3;
  plan.reps = Number($("plan-reps").value) || 10;
  plan.restSeconds = Number($("plan-rest").value) || 90;
  const planExercises = exercises.length ? exercises : [name];
  plan.exerciseWeights = planExercises.map(() => $("plan-weight").value === "" ? "" : Number($("plan-weight").value));
  plan.exerciseReps = planExercises.map(() => plan.reps);
  plan.exerciseHoldSeconds = [];
  $("plan-form").reset();
  $("plan-sets").value = "3";
  $("plan-reps").value = "10";
  $("plan-rest").value = "90";
  saveState(); renderAll();
});

$("mobility-plan-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = $("mobility-plan-name").value.trim();
  const exercises = escapeNewlines($("mobility-plan-exercises").value);
  if (!name || !exercises.length) {
    alert("Bitte gib einen Namen und mindestens eine Mobilitätsübung ein.");
    return;
  }
  state.plans.push({
    id: uid(), name, exercises, type: "mobility",
    sets: Number($("mobility-plan-sets").value) || 2,
    reps: Number($("mobility-plan-reps").value) || 8,
    restSeconds: Number($("mobility-plan-rest").value) || 30,
    exerciseWeights: [],
    exerciseReps: exercises.map(() => Number($("mobility-plan-reps").value) || 8),
    exerciseHoldSeconds: exercises.map(() => Number($("mobility-plan-hold").value) || 0)
  });
  $("mobility-plan-form").reset();
  $("mobility-plan-sets").value = "2";
  $("mobility-plan-reps").value = "8";
  $("mobility-plan-rest").value = "30";
  $("mobility-plan-hold").value = "30";
  saveState(); renderAll();
});

$("project-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = $("project-name").value.trim();
  const tasks = escapeNewlines($("project-tasks").value);
  if (!name || !tasks.length) return;
  state.projects.push({
    id: uid(),
    name,
    description: $("project-description").value.trim(),
    tasks: tasks.map(task => ({ id: uid(), name: task, done: false })),
    createdAt: today()
  });
  $("project-form").reset();
  saveState(); renderAll();
});

$("screen-date").value = today();
$("schedule-date").value = selectedCalendarDate;
$("run-date").value = today();
$("screen-form").addEventListener("submit", event => {
  event.preventDefault();
  const date = $("screen-date").value;
  const minutes = Number($("screen-minutes").value);
  if (!date || !Number.isFinite(minutes) || minutes < 0 || minutes > 1440) {
    alert("Bitte gib ein gültiges Datum und 0 bis 1440 Minuten ein.");
    return;
  }
  const existing = state.screenTime.find(r => r.date === date);
  if (existing) existing.minutes = minutes;
  else state.screenTime.push({ date, minutes, source: "manual" });
  $("screen-minutes").value = "";
  saveState(); renderAll();
});

function parseCSVLine(line) {
  const out = [];
  let field = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && quoted && line[i + 1] === '"') { field += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { out.push(field.trim()); field = ""; }
    else field += ch;
  }
  out.push(field.trim());
  return out;
}

function parseDuration(value) {
  const s = String(value ?? "").trim().replace(",", ".");
  if (/^\d+:\d{1,2}$/.test(s)) {
    const [h, m] = s.split(":").map(Number);
    return h * 60 + m;
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function validISODate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + "T12:00:00");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

$("csv-import").addEventListener("click", async () => {
  const file = $("screen-csv").files[0];
  const status = $("csv-status");
  if (!file) { status.textContent = "Bitte wähle zuerst eine CSV-Datei aus."; return; }

  try {
    const text = (await file.text()).replace(/^\uFEFF/, "");
    const lines = text.split(/\r?\n/).filter(line => line.trim());
    if (lines.length < 1) throw new Error("Die Datei ist leer.");

    const first = parseCSVLine(lines[0]).map(s => s.toLowerCase());
    const dateNames = ["date", "datum", "day"];
    const timeNames = ["minutes", "minuten", "duration", "dauer", "screen time", "bildschirmzeit", "total minutes"];
    let dateIndex = first.findIndex(x => dateNames.includes(x));
    let timeIndex = first.findIndex(x => timeNames.includes(x));
    let startIndex = 0;

    if (dateIndex >= 0 && timeIndex >= 0) startIndex = 1;
    else { dateIndex = 0; timeIndex = 1; }

    let imported = 0, skipped = 0;
    const byDate = new Map(state.screenTime.map(r => [r.date, r]));

    for (const line of lines.slice(startIndex)) {
      const cells = parseCSVLine(line);
      const date = (cells[dateIndex] || "").trim();
      const minutes = parseDuration(cells[timeIndex]);
      if (!validISODate(date) || minutes === null || minutes > 1440) { skipped++; continue; }
      byDate.set(date, { date, minutes, source: "csv" });
      imported++;
    }

    state.screenTime = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    saveState(); renderAll();
    status.textContent = `${imported} Einträge importiert, ${skipped} Zeilen übersprungen. Prüfe bitte, ob Datum und Minuten richtig zugeordnet wurden.`;
  } catch (error) {
    status.textContent = `Import fehlgeschlagen: ${error.message}`;
  }
});

$("backup-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `PYP-backup-${today()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  $("backup-status").textContent = "Backup wurde zum Speichern bereitgestellt.";
});

$("backup-import").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const imported = normalize(JSON.parse(await file.text()));
    if (!confirm("Das Backup ersetzt deine aktuell gespeicherten PYP-Daten. Vorher am besten ein Backup exportieren. Fortfahren?")) {
      event.target.value = "";
      return;
    }
    state = imported;
    saveState(); renderAll();
    $("backup-status").textContent = "Backup importiert.";
  } catch (error) {
    $("backup-status").textContent = `Import fehlgeschlagen: ${error.message}`;
  }
  event.target.value = "";
});

function playTone(frequency = 660, volume = 0.035, duration = 0.15, type = "sine") {
  // Sound erst nach einer bewussten Nutzeraktion; bei nicht unterstützten Browsern still bleiben.
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioContext) audioContext = new AudioCtx();
    if (audioContext.state === "suspended") audioContext.resume();
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(volume, audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + duration);
    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start();
    oscillator.stop(audioContext.currentTime + duration);
  } catch (error) {
    console.info("Sound ist in diesem Browser nicht verfügbar.");
  }
}

function playRestFinishedSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioContext) audioContext = new AudioCtx();
    if (audioContext.state === "suspended") audioContext.resume();

    const notes = [196, 246.94, 293.66, 392];
    const startAt = audioContext.currentTime;
    notes.forEach((frequency, index) => {
      const start = startAt + index * 0.19;
      const end = start + (index === notes.length - 1 ? 0.72 : 0.48);
      const oscillator = audioContext.createOscillator();
      const overtone = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const overtoneGain = audioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start);
      overtone.type = "sine";
      overtone.frequency.setValueAtTime(frequency * 2, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      overtoneGain.gain.setValueAtTime(0.0001, start);
      overtoneGain.gain.exponentialRampToValueAtTime(0.012, start + 0.05);
      overtoneGain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain);
      overtone.connect(overtoneGain);
      gain.connect(audioContext.destination);
      overtoneGain.connect(audioContext.destination);
      oscillator.start(start);
      overtone.start(start);
      oscillator.stop(end);
      overtone.stop(end);
    });
  } catch (error) {
    console.info("Pausen-Sound ist in diesem Browser nicht verfügbar.");
  }
}

function playStartSound() {
  playTone(523);
  window.setTimeout(() => playTone(784), 120);
}

function startLiveWorkout(plan) {
  stopTimer();
  const exercises = Array.isArray(plan.exercises) ? plan.exercises.filter(Boolean) : [];
  const workoutExercises = exercises.length ? [...exercises] : [plan.name];
  const isMobility = plan.type === "mobility";
  const lastEntryFor = exercise => [...state.workouts]
    .filter(entry => entry.exercise === exercise && (isMobility ? entry.type === "mobility" : entry.type !== "mobility"))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))[0];
  const exerciseWeights = workoutExercises.map((exercise, index) => {
    if (Array.isArray(plan.exerciseWeights) && plan.exerciseWeights[index] !== undefined) return plan.exerciseWeights[index];
    const previous = lastEntryFor(exercise);
    return previous && previous.weight !== undefined ? previous.weight : $("weight").value;
  });
  const exerciseHoldSeconds = workoutExercises.map((exercise, index) => {
    if (Array.isArray(plan.exerciseHoldSeconds) && plan.exerciseHoldSeconds[index] !== undefined) {
      return Number(plan.exerciseHoldSeconds[index]) || 0;
    }
    const previous = lastEntryFor(exercise);
    return previous ? Number(previous.holdSeconds) || 0 : Number($("mobility-plan-hold").value) || 0;
  });
  const exerciseReps = workoutExercises.map((exercise, index) => {
    if (Array.isArray(plan.exerciseReps) && plan.exerciseReps[index] !== undefined) {
      return Math.max(1, Math.min(1000, Number(plan.exerciseReps[index]) || 1));
    }
    const previous = lastEntryFor(exercise);
    return Math.max(1, Math.min(1000, Number(previous?.reps) || Number(plan.reps) || (isMobility ? 8 : 10)));
  });
  liveWorkout = {
    name: plan.name,
    planId: plan.id,
    type: isMobility ? "mobility" : "strength",
    exercises: workoutExercises,
    exerciseIndex: 0,
    completedSets: 0,
    completedReps: 0,
    completedSetsByExercise: [],
    sets: Math.max(1, Math.min(100, Number(plan.sets) || (isMobility ? 2 : 3))),
    reps: exerciseReps[0],
    exerciseReps,
    exerciseWeights: isMobility ? [] : exerciseWeights,
    exerciseHoldSeconds: isMobility ? exerciseHoldSeconds : [],
    restSeconds: Math.max(1, Math.min(3600, Number(plan.restSeconds) || (isMobility ? 30 : 90))),
    startedAt: Date.now(),
    restEndsAt: null,
    emomActive: false,
    emomScope: plan.emomScope === "exercise" ? "exercise" : "workout",
    emomExerciseIndexes: [],
    emomSetCompleted: false,
    emomIntervalSeconds: Math.max(15, Math.min(600, Number(plan.emomIntervalSeconds) || 60)),
    phase: "ready",
    complete: false
  };

  $("live-mode").value = "standard";
  $("emom-scope").value = liveWorkout.emomScope;
  $("emom-interval").value = liveWorkout.emomIntervalSeconds;
  $("emom-exercise").replaceChildren(...workoutExercises.map((exercise, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = exercise;
    return option;
  }));
  $("emom-exercise").value = "0";
  $("emom-exercise-field").hidden = liveWorkout.emomScope !== "exercise";
  $("emom-settings").hidden = false;
  $("emom-start").hidden = false;
  $("live-plan-name").textContent = plan.name;
  $("live-workout").classList.toggle("mobility-workout", isMobility);
  $("live-weight").value = liveWorkout.exerciseWeights[0] || "";
  $("live-sets").value = liveWorkout.sets;
  $("live-reps").value = liveWorkout.reps;
  $("live-rest").value = liveWorkout.restSeconds;
  $("live-hold").value = liveWorkout.exerciseHoldSeconds[0] || 0;
  $("live-hold").closest(".field").hidden = !isMobility;
  $("live-workout").hidden = false;
  $("live-workout").setAttribute("aria-hidden", "false");
  document.body.classList.add("workout-in-progress");
  renderLiveWorkout();
  $("live-end").focus();
  playStartSound();
  requestScreenWakeLock();
  requestWorkoutNotifications();
}

function renderLiveWorkout() {
  if (!liveWorkout) return;
  const workout = liveWorkout;
  const isResting = workout.phase === "rest";
  const isHolding = workout.phase === "hold";
  const isEmomWork = workout.phase === "emom-work";
  const isEmomRest = workout.phase === "emom-rest";
  const isEmom = workout.emomActive;
  const isMobility = workout.type === "mobility";
  $("live-workout").classList.toggle("emom-workout", isEmom);
  $("live-mode").disabled = isEmom;
  $("emom-scope").disabled = isEmom;
  $("emom-exercise").disabled = isEmom;
  $("emom-interval").disabled = isEmom;
  $("emom-start").hidden = isEmom || $("live-mode").value !== "emom";
  $("emom-settings").hidden = $("live-mode").value !== "emom" && !isEmom;
  $("emom-exercise-field").hidden = $("emom-scope").value !== "exercise";
  $("live-rest").closest(".field").hidden = isEmom;
  $("live-exercise-count").textContent = workout.complete
    ? "Alle Übungen abgeschlossen"
    : `Übung ${workout.exerciseIndex + 1} von ${workout.exercises.length}`;
  $("live-exercise-name").textContent = workout.complete
    ? "Stark gemacht!"
    : workout.exercises[workout.exerciseIndex];
  $("live-set-progress").textContent = workout.complete
    ? `${workout.completedSetsByExercise.reduce((sum, sets) => sum + sets, 0)} Sätze abgeschlossen`
    : isEmom
      ? `EMOM · Satz ${Math.min((workout.completedSetsByExercise[workout.exerciseIndex] || 0) + 1, workout.sets)} von ${workout.sets} · ${workout.emomScope === "workout" ? `Übung ${workout.exerciseIndex + 1} von ${workout.exercises.length}` : "Eine Übung"}`
      : isMobility
      ? `Satz ${Math.min(workout.completedSets + 1, workout.sets)} von ${workout.sets}${workout.exerciseHoldSeconds[workout.exerciseIndex] > 0 ? ` · Halten ${Math.min(workout.completedReps, workout.reps)} von ${workout.reps}` : ` · ${workout.reps} Wiederholungen`}`
      : `Satz ${Math.min(workout.completedSets + 1, workout.sets)} von ${workout.sets} · ${workout.reps} Wiederholungen`;
  $("live-timer-display").textContent = workout.complete
    ? "Fertig"
    : isResting || isHolding || isEmomWork || isEmomRest
      ? formatTimer(Math.max(0, Math.ceil((workout.restEndsAt - Date.now()) / 1000)))
      : "Bereit";
  $("live-status").textContent = workout.complete
    ? "Dein Training ist abgeschlossen. Beende die Einheit, um sie zu speichern."
    : isResting ? "Pause läuft …"
      : isHolding ? "Halte die Position …"
        : isEmomWork ? "EMOM-Minute läuft. Schließe den Satz ab, sobald du fertig bist."
          : isEmomRest ? "Satz erledigt. Erhole dich bis zum nächsten Intervall."
        : isMobility ? workout.exerciseHoldSeconds[workout.exerciseIndex] > 0
          ? "Bereit für die nächste Halte-Wiederholung."
          : "Führe den Satz aus und bestätige ihn danach."
          : "Bereit für deinen nächsten Satz.";
  $("live-set-done").textContent = workout.complete ? "Einheit speichern & beenden"
    : isEmomWork ? "Runde abschließen"
      : isEmomRest ? "Nächster Start läuft …"
        : isMobility ? isHolding ? "Haltezeit läuft …"
      : workout.exerciseHoldSeconds[workout.exerciseIndex] > 0 ? "Haltezeit starten" : "Satz abschließen"
      : "Satz abschließen";
  $("live-set-done").disabled = isResting || isHolding || isEmomRest || (isEmom && !isEmomWork && !workout.complete);
  $("live-skip-rest").textContent = isHolding ? "Halten überspringen" : isEmomRest ? "Intervall überspringen" : "Pause überspringen";
  $("live-skip-rest").hidden = !isResting && !isHolding && !isEmomRest;
}

function finishLiveRest() {
  if (!liveWorkout) return;
  if (liveWorkout.phase === "emom-rest") {
    beginEmomInterval();
    playRestFinishedSound();
    return;
  }
  if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
  liveWorkoutInterval = null;
  liveWorkout.restEndsAt = null;
  liveWorkout.phase = "ready";
  if (liveWorkout.completedSets >= liveWorkout.sets) {
    liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex] = liveWorkout.completedSets;
    if (liveWorkout.exerciseIndex + 1 >= liveWorkout.exercises.length) {
      liveWorkout.complete = true;
    } else {
      liveWorkout.exerciseIndex++;
      liveWorkout.completedSets = 0;
      liveWorkout.completedReps = 0;
      liveWorkout.reps = liveWorkout.exerciseReps[liveWorkout.exerciseIndex];
      $("live-reps").value = liveWorkout.reps;
      $("live-weight").value = liveWorkout.exerciseWeights[liveWorkout.exerciseIndex] || "";
      $("live-hold").value = liveWorkout.exerciseHoldSeconds[liveWorkout.exerciseIndex] || 0;
    }
  } else if (liveWorkout.type === "mobility") {
    liveWorkout.completedReps = 0;
  }
  renderLiveWorkout();
  notifyWorkoutRestFinished();
  if (document.visibilityState === "visible") requestScreenWakeLock();
}

function requestScreenWakeLock() {
  if (!("wakeLock" in navigator)) return;
  navigator.wakeLock.request("screen").then(lock => {
    screenWakeLock = lock;
    lock.addEventListener("release", () => {
      if (screenWakeLock === lock) screenWakeLock = null;
      if (liveWorkout && liveWorkout.phase !== "rest" && document.visibilityState === "visible") requestScreenWakeLock();
    }, { once: true });
  }).catch(error => {
    console.info("Bildschirm kann während des Trainings nicht wach gehalten werden:", error);
  });
}

async function requestWorkoutNotifications() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  try {
    await Notification.requestPermission();
  } catch (error) {
    console.info("Mitteilungen sind in diesem Browser nicht verfügbar:", error);
  }
}

function notifyWorkoutRestFinished() {
  $("live-status").textContent = "Pause vorbei. Bereit für den nächsten Satz.";
  playRestFinishedSound();
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const options = {
    body: "Pause vorbei. Du kannst mit deinem nächsten Satz weitermachen.",
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: "pyp-workout-rest",
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200]
  };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.getRegistration().then(registration => {
      if (registration) return registration.showNotification("Pause vorbei", options);
      return new Notification("Pause vorbei", options);
    }).catch(error => console.info("Workout-Mitteilung konnte nicht angezeigt werden:", error));
  } else {
    new Notification("Pause vorbei", options);
  }
}

function releaseScreenWakeLock() {
  const wakeLock = screenWakeLock;
  screenWakeLock = null;
  if (wakeLock) wakeLock.release();
}

function saveLivePlanDefaults() {
  if (!liveWorkout) return;
  const plan = state.plans.find(item => item.id === liveWorkout.planId);
  if (!plan) return;
  plan.sets = liveWorkout.sets;
  plan.reps = liveWorkout.exerciseReps[0];
  plan.exerciseReps = [...liveWorkout.exerciseReps];
  plan.restSeconds = liveWorkout.restSeconds;
  plan.emomIntervalSeconds = liveWorkout.emomIntervalSeconds;
  plan.emomScope = liveWorkout.emomScope;
  if (liveWorkout.type === "mobility") {
    plan.exerciseHoldSeconds = [...liveWorkout.exerciseHoldSeconds];
  } else {
    plan.exerciseWeights = [...liveWorkout.exerciseWeights];
  }
  saveState();
}

function openWorkoutEditor(workout) {
  $("edit-workout-id").value = workout.id;
  $("edit-workout-name").textContent = workout.exercise || "Training";
  $("edit-workout-date").value = workout.date || today();
  $("edit-workout-weight").value = workout.weight ?? "";
  $("edit-workout-sets").value = Number(workout.sets) || 1;
  $("edit-workout-reps").value = Number(workout.reps) || 1;
  $("edit-workout-hold").value = Number(workout.holdSeconds) || 0;
  $("edit-workout-weight").closest(".field").hidden = workout.type === "mobility";
  $("edit-workout-hold").closest(".field").hidden = workout.type !== "mobility";
  $("edit-workout-dialog").showModal();
}

function updatePlanFromEditedWorkout(workout) {
  const plans = workout.planId
    ? state.plans.filter(plan => plan.id === workout.planId)
    : state.plans.filter(plan => plan.type === (workout.type === "mobility" ? "mobility" : "strength") &&
      (plan.exercises || []).includes(workout.exercise));
  for (const plan of plans) {
    plan.sets = workout.sets;
    const index = (plan.exercises || []).indexOf(workout.exercise);
    if (index < 0) continue;
    if (!Array.isArray(plan.exerciseReps)) plan.exerciseReps = [];
    plan.exerciseReps[index] = workout.reps;
    plan.reps = plan.exerciseReps[0] || workout.reps;
    if (workout.type === "mobility") {
      if (!Array.isArray(plan.exerciseHoldSeconds)) plan.exerciseHoldSeconds = [];
      plan.exerciseHoldSeconds[index] = Number(workout.holdSeconds) || 0;
    } else {
      if (!Array.isArray(plan.exerciseWeights)) plan.exerciseWeights = [];
      plan.exerciseWeights[index] = workout.weight === "" ? "" : Number(workout.weight);
    }
  }
}

$("edit-workout-form").addEventListener("submit", event => {
  event.preventDefault();
  const workout = state.workouts.find(item => item.id === $("edit-workout-id").value);
  if (!workout) {
    $("edit-workout-dialog").close();
    return;
  }
  workout.date = $("edit-workout-date").value;
  workout.sets = Number($("edit-workout-sets").value);
  workout.reps = Number($("edit-workout-reps").value);
  if (workout.type === "mobility") {
    workout.holdSeconds = Number($("edit-workout-hold").value) || 0;
  } else {
    workout.weight = $("edit-workout-weight").value === "" ? "" : Number($("edit-workout-weight").value);
  }
  updatePlanFromEditedWorkout(workout);
  saveState();
  renderAll();
  $("edit-workout-dialog").close();
});

$("edit-workout-cancel").addEventListener("click", () => $("edit-workout-dialog").close());

function endLiveWorkout() {
  if (!liveWorkout) return;
  const setsByExercise = [...liveWorkout.completedSetsByExercise];
  if (!liveWorkout.complete) setsByExercise[liveWorkout.exerciseIndex] = liveWorkout.completedSets;
  const totalSets = setsByExercise.reduce((sum, sets) => sum + (Number(sets) || 0), 0);
  if (!liveWorkout.complete && !confirm(totalSets
    ? "Training beenden und die abgeschlossenen Sätze speichern?"
    : "Training ohne gespeicherte Sätze beenden?")) return;

  if (totalSets > 0) {
    const minutes = Math.max(1, Math.round((Date.now() - liveWorkout.startedAt) / 60000));
    const sessionId = uid();
    let minutesAssigned = false;
    liveWorkout.exercises.forEach((exercise, index) => {
      const sets = Number(setsByExercise[index]) || 0;
      if (!sets) return;
      const weight = liveWorkout.exerciseWeights[index] || "";
      state.workouts.push({
        id: uid(), sessionId, planId: liveWorkout.planId, exercise, type: liveWorkout.type, minutes: minutesAssigned ? 0 : minutes,
        intensity: $("intensity").value, weight: weight === "" ? "" : Number(weight),
        sets, reps: liveWorkout.exerciseReps[index], holdSeconds: liveWorkout.exerciseHoldSeconds[index] || 0, date: today()
      });
      minutesAssigned = true;
    });
    saveState();
    renderAll();
  }

  if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
  liveWorkoutInterval = null;
  liveWorkout = null;
  releaseScreenWakeLock();
  $("live-workout").hidden = true;
  $("live-workout").setAttribute("aria-hidden", "true");
  document.body.classList.remove("workout-in-progress");
  $("live-end").blur();
  if (totalSets > 0) playTone(880);
}

function completeLiveSet() {
  if (!liveWorkout || liveWorkout.restEndsAt !== null || liveWorkout.complete) return;
  liveWorkout.completedSets++;
  liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex] = liveWorkout.completedSets;
  startLiveTimer("rest", liveWorkout.restSeconds);
}

function completeMobilityRep() {
  if (!liveWorkout || liveWorkout.type !== "mobility" || liveWorkout.complete) return;
  if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
  liveWorkoutInterval = null;
  liveWorkout.phase = "ready";
  liveWorkout.restEndsAt = null;
  liveWorkout.completedReps++;
  if (liveWorkout.completedReps >= liveWorkout.reps) {
    liveWorkout.completedSets++;
    liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex] = liveWorkout.completedSets;
    startLiveTimer("rest", liveWorkout.restSeconds);
    return;
  }
  renderLiveWorkout();
}

function completeMobilitySet() {
  if (!liveWorkout || liveWorkout.type !== "mobility" || liveWorkout.complete || liveWorkout.phase !== "ready") return;
  liveWorkout.completedSets++;
  liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex] = liveWorkout.completedSets;
  liveWorkout.completedReps = 0;
  startLiveTimer("rest", liveWorkout.restSeconds);
}

function startEmom() {
  if (!liveWorkout || liveWorkout.complete || $("live-mode").value !== "emom") return;
  const intervalSeconds = Math.max(15, Math.min(600, Number($("emom-interval").value) || 60));
  const scope = $("emom-scope").value === "exercise" ? "exercise" : "workout";
  liveWorkout.emomActive = true;
  liveWorkout.emomScope = scope;
  liveWorkout.emomIntervalSeconds = intervalSeconds;
  liveWorkout.emomExerciseIndexes = scope === "exercise"
    ? [Math.max(0, Math.min(liveWorkout.exercises.length - 1, Number($("emom-exercise").value) || 0))]
    : liveWorkout.exercises.map((_, index) => index);
  liveWorkout.completedSetsByExercise = liveWorkout.exercises.map((_, index) =>
    Math.max(Number(liveWorkout.completedSetsByExercise[index]) || 0,
      index === liveWorkout.exerciseIndex ? liveWorkout.completedSets : 0)
  );
  const firstExercise = liveWorkout.emomExerciseIndexes.find(index =>
    liveWorkout.completedSetsByExercise[index] < liveWorkout.sets
  );
  if (firstExercise === undefined) {
    liveWorkout.complete = true;
    renderLiveWorkout();
    return;
  }
  prepareEmomExercise(firstExercise);
  saveLivePlanDefaults();
  beginEmomInterval();
}

function nextEmomExerciseIndex() {
  const indexes = liveWorkout.emomExerciseIndexes;
  const currentPosition = indexes.indexOf(liveWorkout.exerciseIndex);
  if (currentPosition < 0) return indexes.find(index =>
    liveWorkout.completedSetsByExercise[index] < liveWorkout.sets
  );
  if (liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex] < liveWorkout.sets) {
    return liveWorkout.exerciseIndex;
  }
  for (let position = currentPosition + 1; position < indexes.length; position++) {
    const index = indexes[position];
    if (liveWorkout.completedSetsByExercise[index] < liveWorkout.sets) return index;
  }
  return undefined;
}

function prepareEmomExercise(index) {
  liveWorkout.exerciseIndex = index;
  liveWorkout.completedSets = Number(liveWorkout.completedSetsByExercise[index]) || 0;
  liveWorkout.completedReps = 0;
  $("live-reps").value = liveWorkout.exerciseReps[index];
  $("live-weight").value = liveWorkout.exerciseWeights[index] || "";
  $("live-hold").value = liveWorkout.exerciseHoldSeconds[index] || 0;
}

function beginEmomInterval() {
  if (!liveWorkout || liveWorkout.complete) return;
  liveWorkout.emomSetCompleted = false;
  startLiveTimer("emom-work", liveWorkout.emomIntervalSeconds);
}

function completeEmomSet() {
  if (!liveWorkout || !liveWorkout.emomActive || liveWorkout.emomSetCompleted || liveWorkout.complete) return;
  liveWorkout.emomSetCompleted = true;
  liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex] =
    (Number(liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex]) || 0) + 1;
  liveWorkout.completedSets = liveWorkout.completedSetsByExercise[liveWorkout.exerciseIndex];
  const nextIndex = nextEmomExerciseIndex();
  if (nextIndex === undefined) {
    liveWorkout.complete = true;
    liveWorkout.phase = "ready";
    liveWorkout.restEndsAt = null;
    if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
    liveWorkoutInterval = null;
    renderLiveWorkout();
    playTone(784);
    return;
  }
  prepareEmomExercise(nextIndex);
  if (Date.now() >= liveWorkout.restEndsAt) {
    beginEmomInterval();
    playRestFinishedSound();
  } else {
    liveWorkout.phase = "emom-rest";
    renderLiveWorkout();
  }
}

function expireEmomInterval() {
  if (!liveWorkout || !liveWorkout.emomActive || liveWorkout.complete) return;
  const nextIndex = nextEmomExerciseIndex();
  if (nextIndex === undefined) {
    liveWorkout.complete = true;
    liveWorkout.phase = "ready";
    liveWorkout.restEndsAt = null;
    if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
    liveWorkoutInterval = null;
    renderLiveWorkout();
    return;
  }
  prepareEmomExercise(nextIndex);
  beginEmomInterval();
  playRestFinishedSound();
}

function startLiveTimer(phase, seconds) {
  if (!liveWorkout) return;
  if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
  liveWorkoutInterval = null;
  liveWorkout.phase = phase;
  liveWorkout.restEndsAt = Date.now() + seconds * 1000;
  if (phase === "rest") releaseScreenWakeLock();
  renderLiveWorkout();
  liveWorkoutInterval = window.setInterval(() => {
    if (!liveWorkout) return;
    if (Date.now() >= liveWorkout.restEndsAt) {
      if (liveWorkout.phase === "rest") finishLiveRest();
      else if (liveWorkout.phase === "hold") completeMobilityRep();
      else if (liveWorkout.phase === "emom-work") expireEmomInterval();
      else if (liveWorkout.phase === "emom-rest") finishLiveRest();
    }
    else renderLiveWorkout();
  }, 250);
}

$("live-end").addEventListener("click", endLiveWorkout);
$("live-mode").addEventListener("change", renderLiveWorkout);
$("emom-scope").addEventListener("change", renderLiveWorkout);
$("emom-start").addEventListener("click", startEmom);
$("live-set-done").addEventListener("click", () => {
  if (liveWorkout && liveWorkout.complete) endLiveWorkout();
  else if (liveWorkout?.emomActive && liveWorkout.phase === "emom-work") completeEmomSet();
  else if (liveWorkout?.type === "mobility") {
    if (liveWorkout.phase === "hold") return;
    const holdSeconds = liveWorkout.exerciseHoldSeconds[liveWorkout.exerciseIndex] || 0;
    if (holdSeconds > 0) startLiveTimer("hold", holdSeconds);
    else completeMobilitySet();
  } else completeLiveSet();
});
$("live-skip-rest").addEventListener("click", () => {
  if (liveWorkout?.phase === "hold") completeMobilityRep();
  else if (liveWorkout?.phase === "emom-rest") finishLiveRest();
  else finishLiveRest();
});
$("live-weight").addEventListener("input", () => {
  if (liveWorkout) liveWorkout.exerciseWeights[liveWorkout.exerciseIndex] = $("live-weight").value;
});
$("live-weight").addEventListener("change", saveLivePlanDefaults);
$("live-sets").addEventListener("change", () => {
  if (!liveWorkout) return;
  const minimum = liveWorkout.completedSets + (liveWorkout.restEndsAt === null ? 1 : 0);
  liveWorkout.sets = Math.max(minimum, Math.min(100, Number($("live-sets").value) || minimum));
  $("live-sets").value = liveWorkout.sets;
  saveLivePlanDefaults();
  renderLiveWorkout();
});
$("live-reps").addEventListener("change", () => {
  if (!liveWorkout) return;
  liveWorkout.reps = Math.max(1, Math.min(1000, Number($("live-reps").value) || 1));
  liveWorkout.exerciseReps[liveWorkout.exerciseIndex] = liveWorkout.reps;
  $("live-reps").value = liveWorkout.reps;
  saveLivePlanDefaults();
  renderLiveWorkout();
});
$("live-rest").addEventListener("change", () => {
  if (!liveWorkout) return;
  liveWorkout.restSeconds = Math.max(1, Math.min(3600, Number($("live-rest").value) || 90));
  $("live-rest").value = liveWorkout.restSeconds;
  $("timer-seconds").value = liveWorkout.restSeconds;
  saveLivePlanDefaults();
  if (liveWorkout.restEndsAt !== null) {
    liveWorkout.restEndsAt = Date.now() + liveWorkout.restSeconds * 1000;
  }
  renderLiveWorkout();
});
$("live-hold").addEventListener("change", () => {
  if (!liveWorkout || liveWorkout.type !== "mobility") return;
  const holdSeconds = Math.max(0, Math.min(3600, Number($("live-hold").value) || 0));
  liveWorkout.exerciseHoldSeconds[liveWorkout.exerciseIndex] = holdSeconds;
  $("live-hold").value = holdSeconds;
  saveLivePlanDefaults();
});
$("weight-trend-exercise").addEventListener("change", renderTrainingTrends);
$("run-trend-metric").addEventListener("change", renderTrainingTrends);
document.addEventListener("visibilitychange", () => {
  if (liveWorkout && document.visibilityState === "visible") {
    if (liveWorkout.phase === "rest" && Date.now() >= liveWorkout.restEndsAt) finishLiveRest();
    else if (liveWorkout.phase !== "rest" && !screenWakeLock) requestScreenWakeLock();
  }
});

function formatTimer(seconds) {
  const mins = Math.floor(Math.max(0, seconds) / 60);
  const secs = Math.max(0, seconds) % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function updateTimerDisplay() {
  $("timer-display").textContent = formatTimer(timerRemaining);
}

function stopTimer() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = null;
  timerEndAt = null;
}

$("timer-start").addEventListener("click", () => {
  if (timerInterval) {
    stopTimer();
    $("timer-start").textContent = "Weiter";
    $("timer-status").textContent = "Timer pausiert.";
    return;
  }

  if (timerRemaining <= 0) {
    const entered = Number($("timer-seconds").value);
    timerRemaining = Math.max(1, Math.min(3600, Number.isFinite(entered) ? entered : 90));
  }

  timerEndAt = Date.now() + timerRemaining * 1000;
  $("timer-start").textContent = "Pause";
  $("timer-status").textContent = "Pause läuft …";

  timerInterval = setInterval(() => {
    timerRemaining = Math.max(0, Math.ceil((timerEndAt - Date.now()) / 1000));
    updateTimerDisplay();
    if (timerRemaining <= 0) {
      stopTimer();
      $("timer-start").textContent = "Erneut starten";
      $("timer-status").textContent = "Pause vorbei. Bereit für den nächsten Satz.";
      playRestFinishedSound();
    }
  }, 250);
});

$("timer-reset").addEventListener("click", () => {
  stopTimer();
  const entered = Number($("timer-seconds").value);
  timerRemaining = Math.max(1, Math.min(3600, Number.isFinite(entered) && entered > 0 ? entered : 90));
  updateTimerDisplay();
  $("timer-start").textContent = "Start";
  $("timer-status").textContent = "Bereit für deinen nächsten Satz.";
});

$("timer-seconds").addEventListener("change", () => {
  if (timerInterval) return;
  const entered = Number($("timer-seconds").value);
  timerRemaining = Math.max(1, Math.min(3600, Number.isFinite(entered) && entered > 0 ? entered : 90));
  updateTimerDisplay();
});

window.addEventListener("beforeunload", () => {
  stopTimer();
  if (liveWorkoutInterval) clearInterval(liveWorkoutInterval);
});
window.addEventListener("pyp:cloud-state", event => {
  state = normalize(event.detail.state);
  if (saveState(false)) renderAll();
});
window.addEventListener("pyp:cloud-reset", () => {
  state = initialState();
  if (saveState(false)) renderAll();
});

renderAll();
updateTimerDisplay();
showPage(location.hash.slice(1) || "dashboard");

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      console.error("PYP konnte nicht für Offline-Nutzung eingerichtet werden:", error);
    });
  });
}

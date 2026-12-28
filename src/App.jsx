import React, { useState, useEffect, useMemo } from "react";
import { computePriorities, computeOkazje, computeExpiring, computeRedFlags, computeStyleCorrelations, computeRecentValidation, adjLevel, contractMonthsLeft, isBenched, BENCH_MIN } from "./analytics.js";

// ============================ TOKENS ============================
// Paleta „Apple clean" w barwach Rakowa — błękit wiodący + czerwień jako drugi
// akcent klubowy. Dwa motywy: jasny (domyślny) i ciemny. Semantyka tokenów zachowana
// (ink=tło, panel=powierzchnia, bone=tekst), więc cała apka dziedziczy oba motywy
// bez zmian w JSX. Wszystkie tokeny to 6-/8-cyfrowy hex, więc wzorzec `${C.x}NN`
// (doklejanie alfy) działa w obu motywach.
const LIGHT = {
  ink: "#EDF1F9", panel: "#FFFFFF", panel2: "#F5F8FD", panelHi: "#E9EFF8",
  line: "#DEE6F2", bone: "#0F1B33", steel: "#93A0B8", steelHi: "#54627E",
  red: "#2456D8", redHi: "#12306E", redDim: "#2456D8",
  club: "#E4022B",
  good: "#1BA05E", warn: "#B8730A", bad: "#D63A2C", proxy: "#B8730A",
  blue: "#2456D8", blueHi: "#12306E", blueDim: "#2456D814",
  rcLo: "#9EC1D4", rcMid: "#2E93B6", rcHi: "#12BEB0",
};
const DARK = {
  ink: "#0A1120", panel: "#131D31", panel2: "#182339", panelHi: "#1F2E49",
  line: "#2A3A57", bone: "#EAF1FB", steel: "#6E7E9C", steelHi: "#AAB9D7",
  red: "#4E86FF", redHi: "#8FB2FF", redDim: "#4E86FF",
  club: "#FF3B4E",
  good: "#30D158", warn: "#E5A93A", bad: "#FF453A", proxy: "#E5A93A",
  blue: "#4E86FF", blueHi: "#8FB2FF", blueDim: "#4E86FF26",
  rcLo: "#3A5A72", rcMid: "#3FA6C6", rcHi: "#33D6C6",
};
// C jest mutowalną kopią aktywnego motywu — komponenty czytają C.x w czasie renderu,
// więc podmiana wartości + wymuszony re-render przełącza cały interfejs.
const C = { ...LIGHT };
function applyTheme(t) { Object.assign(C, t === "dark" ? DARK : LIGHT); }
// Kolor liczby/etykiety RC wg progu — czytelny w obu motywach.
function rcTextColor(v) {
  if (!Number.isFinite(Number(v))) return C.steel;
  const n = Number(v);
  if (n >= 72) return C.rcHi;
  if (n >= 58) return C.rcMid;
  return C.steelHi;   // niski RC: neutralny, czytelny w obu motywach (nie ciemny bar-token)
}

const pctToRC = (p) => Math.round((Number(p) || 0) / 10);
const tmUrl = (name) => `https://www.transfermarkt.com/schnellsuche/ergebnis/schnellsuche?query=${encodeURIComponent(name || "")}`;
// Link do Transfermarktu: jeśli zawodnik ma dokładny link z danych (p.tm — z arkusza
// Raków, najbardziej aktualny), używamy go; inaczej fallback do wyszukiwarki po nazwisku.
const tmLink = (p) => (p && typeof p.tm === "string" && p.tm) ? p.tm : tmUrl(p && p.name);
// Ważony kosinus profili stylu (z-score) → 0-100. Wagi per wymiar pozwalają
// trenerowi ręcznie przeważyć/wyciszyć cechy (uwaga #1 Igora: „ręczna modyfikacja
// poszukiwanego profilu"). To client-side re-ranking stylu — NIE zmienia RC.
const wcosStyle = (a, b, w) => {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const wi = (w && w[i] != null) ? w[i] : 1;
    const ai = (Number(a[i]) || 0) * wi, bi = (Number(b[i]) || 0) * wi;
    dot += ai * bi; na += ai * ai; nb += bi * bi;
  }
  if (na === 0 || nb === 0) return null;
  return Math.max(0, Math.min(100, Math.round((dot / Math.sqrt(na * nb) + 1) / 2 * 100)));
};
// Normalizacja tekstu do wyszukiwania: zdejmuje znaki diakrytyczne (ł→l, ż→z, ó→o…)
// i sprowadza do małych liter. Bez tego trener wpisujący „rubezic" nie znajdzie
// „Rubežić", a to głównie zawodnicy Ekstraklasy (polskie/bałkańskie nazwiska).
const foldTxt = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/Ł/g, "l").toLowerCase().trim();
// Mnożnik poziomu rynkowego ligi do estymacji ceny (heurystyka: droższe ligi = wyższy
// mnożnik). Nazwy MUSZĄ zgadzać się z LEAGUE_CONFIG (wcześniej były nieaktualne —
// „Championship (EN)"/„Liga Portugalska" — przez co mnożnik dla większości lig = 1).
const LIG_TIER = {
  "Eredivisie (NL)": 1.15, "Primeira Liga (PT)": 1.15, "Jupiler Pro League (BE)": 1.10,
  "2. Bundesliga (DE)": 1.05, "Super League (CH)": 1.00, "Bundesliga (AT)": 0.95,
  "Ekstraklasa (PL)": 0.95, "Superliga (DK)": 0.95, "Czech Liga (CZ)": 0.90,
  "Eliteserien (NO)": 0.90, "Super League (GR)": 0.90, "Liga I (RO)": 0.85,
  "1. HNL (HR)": 0.85, "Super Liga (RS)": 0.80, "Niké Liga (SK)": 0.78,
  "1. SNL (SI)": 0.75, "First League (BG)": 0.75,
};

// ============================ WATCHLISTA (localStorage) ============================
// Trwała lista obserwowanych — per przeglądarka (nie współdzielona; upgrade do backendu
// możliwy później bez utraty danych). Wpis: id -> {s:status, n:notatka, nm,pos,lg,mv,ts}.
// Statusy: "obserwowany" | "sprawdzic" | "odrzucony". To ich własna apka (nie artefakt),
// więc localStorage działa normalnie.
const WATCH_KEY = "rk_watch_v1";
const WATCH_STATUSES = {
  obserwowany: { label: "Obserwowany", short: "obs.", icon: "★" },
  sprawdzic:   { label: "Do sprawdzenia", short: "sprawdź", icon: "?" },
  odrzucony:   { label: "Odrzucony", short: "odrzuc.", icon: "✕" },
};
function _loadWatch() {
  try { return JSON.parse(localStorage.getItem(WATCH_KEY)) || {}; } catch { return {}; }
}
function useWatchlist() {
  const [wl, setWl] = useState(_loadWatch);
  useEffect(() => {
    try { localStorage.setItem(WATCH_KEY, JSON.stringify(wl)); } catch { /* quota/prywatny tryb */ }
  }, [wl]);
  // item = {id, name, pos, lg, mv}; status=null usuwa wpis.
  const setStatus = (item, status) => setWl((w) => {
    const id = item.id; if (!id) return w;
    const next = { ...w };
    if (!status) { delete next[id]; return next; }
    const prev = next[id] || {};
    next[id] = { ...prev, s: status,
      nm: item.name || prev.nm || "", pos: item.pos || prev.pos || "",
      lg: item.lg || prev.lg || "", mv: Number(item.mv) || prev.mv || 0,
      ts: Date.now() };
    return next;
  });
  const setNote = (id, note) => setWl((w) => (w[id] ? { ...w, [id]: { ...w[id], n: note } } : w));
  return { wl, setStatus, setNote };
}
const LINE_MAP = { GK: "Bramka", RCB: "Obrona", CCB: "Obrona", LCB: "Obrona", RWB: "Obrona",
  LWB: "Obrona", DM: "Pomoc", CM: "Pomoc", AM: "Pomoc", ST: "Atak" };
const lineOfPos = (pos) => {
  if (LINE_MAP[pos]) return LINE_MAP[pos];
  const s = String(pos || "").toUpperCase();
  if (s.includes("GK")) return "Bramka";
  if (/B$/.test(s) || s.includes("CB") || s === "RB" || s === "LB") return "Obrona";
  if (s.includes("ST") || s.includes("CF") || s === "FW") return "Atak";
  if (/[LR]?W$/.test(s) || s.includes("M")) return "Pomoc";
  return "Pomoc";
};
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

// Dopasowanie nazwisk zdjęć (photos.json z rakow.com) do nazwisk w składzie.
// Klub bywa pełniejszy ("Efstratios Svarnas" vs "Stratos Svarnas",
// "Jean Carlos Silva Rocha" vs "Jean Carlos Silva"), więc dopasowujemy po
// nakładaniu się tokenów (bez ogonków), a nie po dokładnym stringu.
function _nameTokens(s) {
  return (s || "")
    .replace(/[łŁ]/g, "l").replace(/[øØ]/g, "o")
    .replace(/[đðĐ]/g, "d").replace(/ß/g, "ss")
    .replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z\s-]/g, " ").split(/[\s-]+/).filter(Boolean);
}
function makePhotoResolver(photos) {
  const entries = Object.entries(photos || {}).map(([name, url]) => ({ url, tk: _nameTokens(name) }));
  return (name) => {
    if (!name) return null;
    if (photos && photos[name]) return photos[name];
    const pn = _nameTokens(name);
    if (!pn.length) return null;
    const plast = pn[pn.length - 1];
    let best = null, bestScore = 0;
    for (const e of entries) {
      const set = new Set(e.tk);
      let shared = 0;
      for (const t of pn) if (set.has(t)) shared++;
      const lastEq = e.tk[e.tk.length - 1] === plast;
      const single = pn.length === 1 && set.has(pn[0]);
      if (!(shared >= 2 || lastEq || single)) continue;
      const score = shared + (lastEq ? 0.5 : 0) + (single ? 0.25 : 0);
      if (score > bestScore) { bestScore = score; best = e.url; }
    }
    return best;
  };
}

// Etykiety profilu stylu — KOLEJNOŚĆ musi zgadzać się z UNIVERSAL_STYLE
// w scripts/coherence.py (wektor "profile" w data.json). Wartości to z-score
// względem Ekstraklasy: >0 = powyżej średniej ligi, <0 = poniżej.
const STYLE_LABELS = [
  "Podania (wolumen)", "Celność podań", "Podania do przodu", "Podania w tercji ataku",
  "Odbiory i przechwyty", "Gra w powietrzu", "Drybling", "Podania kluczowe",
  "Asysty oczekiwane (xA)", "Groźność pod bramką (xG)", "Udział w akcjach (xGChain)",
  "Dystans / intensywność", "Liczba sprintów", "Prędkość maksymalna", "Biegi bez piłki",
  "Śr. długość podania", "Zaangażowanie z piłką",
];

// Grupy PROFILU STYLU (od 11.2026): profil pozycyjny (profile_pos) liczony per grupa ról
// zamiast per linia — p.sline (Bramka / ŚO / Wahadła / 6-8 / 10-9). Starsze dane mają tylko
// p.line (Bramka/Obrona/Pomoc/Atak) — styleKey() obsługuje oba warianty.
const styleKey = (p) => (p && (p.sline || p.line)) || null;
const STYLE_ORDER = ["Bramka", "ŚO", "Wahadła", "6-8", "10-9", "Obrona", "Pomoc", "Atak"];
const STYLE_GROUP_LABEL = {
  Bramka: "Bramkarze", "ŚO": "Środkowi obrońcy", "Wahadła": "Wahadła / skrzydłowi",
  "6-8": "Środek pola (6/8)", "10-9": "Ofensywa (10/9)", Obrona: "Obrona", Pomoc: "Pomoc", Atak: "Atak",
};
const STYLE_OF_ROLE = { Bramka: "Bramka", "ŚO": "ŚO", Boczny: "Wahadła", "Skrzydłowy": "Wahadła", "6-8": "6-8", "10-9": "10-9" };
// Wskaźniki fazowe pisane „per linia" → grupy, które tę linię dziś tworzą.
const LEGACY_LINE_GROUPS = { Bramka: ["Bramka"], Obrona: ["Obrona", "ŚO", "Wahadła"], Pomoc: ["Pomoc", "6-8"], Atak: ["Atak", "10-9", "Wahadła"] };

// Definicje atrybutów (uwaga sztabu: „czym różnią się odbiory i przechwyty od odzysków?").
// Pokazywane jako podpowiedź (title) przy etykietach profilu.
const ATTR_DEF = {
  "Odbiory i przechwyty": "Udane odbiory + przechwycenia podań rywala na 90 min, skorygowane o posiadanie (PAdj). Akcja wprost przeciw zawodnikowi z piłką lub podaniu.",
  "Odzyski piłki": "Każde przejęcie wolnej / niczyjej piłki (zbieranie odbić, drugie piłki) na 90 min. Nie wymaga odbioru — mierzy czytanie gry i reakcję.",
  "Pressing (PAdj)": "Akcje pressingowe (doskok do zawodnika z piłką) na 90 min, skorygowane o posiadanie — drużyny długo przy piłce nie są karane za mniej okazji do pressingu.",
  "Pressing (liczba)": "Surowa liczba akcji pressingowych na 90 min (bez korekty o posiadanie).",
  "Pressing na połowie rywala": "Akcje pressingowe na połowie przeciwnika na 90 min — wysoki pressing.",
  "Kontrpressing": "Pressing w ciągu 5 s od straty piłki na 90 min.",
  "Skuteczność odbioru": "Odsetek wygranych prób odbioru (pojedynków na ziemi).",
  "Celność podań pod presją": "Celność podań zagrywanych, gdy rywal naciska zawodnika.",
  "Podania łamiące linie": "Podania, które mijają linię zawodników rywala (line-breaking passes) na 90 min.",
  "Progresja piłki": "Podania i prowadzenia piłki w tercję ataku na 90 min.",
  "Biegi za plecy obrony": "Biegi bez piłki za linię obrony (SkillCorner) na mecz.",
  "Dośrodkowania": "Udane dośrodkowania na 90 min.",
  "Celność dośrodkowań": "Odsetek celnych dośrodkowań.",
  "Asysty oczekiwane (xA)": "Suma xG strzałów oddanych po podaniach zawodnika na 90 min.",
  "Udział w akcjach (xGChain)": "xG akcji, w których zawodnik brał udział (podanie, strzał) na 90 min.",
  "Budowanie akcji (xGBuildup)": "xGChain bez podań kluczowych i strzałów — udział w budowie akcji.",
  "Wartość działań (OBV)": "On-Ball Value: o ile działania z piłką zwiększają szansę na gola drużyny (minus szanse rywala).",
  "Groźność pod bramką (xG)": "Oczekiwane gole bez karnych na 90 min.",
  "Jakość strzałów (xG/strzał)": "Średnie xG jednego strzału — z jak dobrych pozycji zawodnik strzela.",
};
const attrTitle = (label) => ATTR_DEF[label] || undefined;

// ============ OCENY SKAUTINGU RAKOWA (A–D) ============
// Skala klubu: A = koniecznie ściągnąć, B = pozytywna rekomendacja, C = opcja awaryjna,
// D = rekomendacja negatywna. „R" = zawodnik Rakowa (np. wypożyczony). Źródło: mail
// działu skautingu 12.2026. Dopisuj kolejne — dopasowanie po imieniu i nazwisku
// (bez znaków diakrytycznych; pełne imiona z danych, np. „Olle Julius Samuelsson", też pasują).
const SCOUT_GRADES = [
  ["Naïm García", "A", "poza ligami w danych (Hiszpania)"], ["Olle Samuelsson", "A"], ["Yllan Okou", "A"],
  ["Leo Rimac", "A"], ["Artur Shakh", "B"],
  ["Sebastian Jarl", "A"], ["Nikodem Leśniak-Paduch", "B"], ["Rio Hillen", "A"], ["Ron Raci", "B"],
  ["Malte Frejd Pålsson", "A"], ["Andrej Đurić", "A"], ["Philip Bonde", "A"],
  ["Kacper Nowakowski", "R"], ["William Milovanović", "A"], ["Aksel Baran Potur", "A"], ["Tomáš Jelínek", "A"],
  ["Daniel Braut", "B"],
  ["Momoh Ibrahim Kamara", "A"], ["Oskar Fallenius", "A"],
  ["Jan Mierzwa", "B"], ["Marcus Baggesen", "B"], ["Miska Ylitolva", "B"], ["Bartosz Martosz", "B"],
  ["Marius Söderbäck", "B"],
  ["Taha Ayari", "B"], ["Emil Tsenov", "B"],
];
const GRADE_META = {
  A: { label: "A — koniecznie ściągnąć", col: "#1F9D55" }, B: { label: "B — pozytywna rekomendacja", col: "#3B82C4" },
  C: { label: "C — opcja awaryjna", col: "#C9921E" }, D: { label: "D — rekomendacja negatywna", col: "#C2413B" },
  R: { label: "Zawodnik Rakowa", col: "#7A8599" },
};
const _gFold = (x) => String(x || "").replace(/[đĐ]/g, "dj").replace(/[łŁ]/g, "l").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
const _GRADE_TOK = SCOUT_GRADES.map(([n, g, note]) => ({ name: n, g, note, toks: _gFold(n).split(" ") }));
const _gradeCache = new Map();
function gradeOf(p) {
  const nm = p && p.name; if (!nm) return null;
  if (_gradeCache.has(nm)) return _gradeCache.get(nm);
  const toks = new Set(_gFold(nm).split(" "));
  const hit = _GRADE_TOK.find((e) => e.toks.every((t) => toks.has(t))) || null;
  _gradeCache.set(nm, hit);
  return hit;
}
// Minuty w BIEŻĄCYM sezonie (poziom/RC liczony jest z sezonu bazowego StatsBomb).
function CurMin({ p, compact = false }) {
  if (!p || p.min_now == null) return null;
  const benched = isBenched(p);
  const where = p.team_cur ? ` (${p.team_cur})` : "";
  const title = benched
    ? `W bieżącym sezonie ${p.min_now}′ — poziom liczony z poprzedniego sezonu${p.min_base ? ` (${p.min_base}′)` : ""}, więc może być nieaktualny. Zawodnik nie gra albo zmienił ligę na spoza danych.`
    : `Minuty w bieżącym sezonie${where}. Poziom liczony z sezonu bazowego${p.min_base ? ` (${p.min_base}′)` : ""}.`;
  return (
    <span title={title} style={{ display: "inline-block", marginLeft: compact ? 4 : 6, fontSize: 10, fontWeight: 700,
      padding: "1px 6px", borderRadius: 5, cursor: "help", verticalAlign: "middle",
      color: benched ? "#fff" : C.steelHi, background: benched ? C.bad : "transparent",
      border: `1px solid ${benched ? C.bad : C.line}`, whiteSpace: "nowrap" }}>
      {benched ? `nie gra: ${p.min_now}′` : `${p.min_now}′ w sez.`}
    </span>
  );
}
// AKTUALNY KLUB (uwaga Rakowa 12.2026): poziom/RC liczony jest z sezonu bazowego, więc
// „team"/„lg" to klub z TAMTEGO sezonu. Po letnim transferze pokazujemy obecny klub:
// najpierw z Transfermarktu (club_tm), potem z bieżącego sezonu StatsBomb (team_cur).
const _clubFold = (x) => _gFold(x).replace(/\b(fc|fk|sk|nk|kf|cf|sc|ac|if|bk|ik|ff|club|klub)\b/g, " ").replace(/\s+/g, " ").trim();
function clubNow(p) {
  if (!p) return null;
  // Bieżący sezon StatsBomb jest pewniejszy (ta sama pisownia klubów co w danych);
  // Transfermarkt tylko gdy zawodnika nie ma w żadnej lidze z danych.
  const useTm = !p.team_cur && !!p.club_tm;
  const TM_SPECIAL = { "without club": "bez klubu", "retired": "zakończył karierę", "unknown": null, "career break": "przerwa w karierze" };
  const tmKey = String(p.club_tm || "").trim().toLowerCase();
  const tmName = tmKey in TM_SPECIAL ? TM_SPECIAL[tmKey] : p.club_tm;
  const cur = p.team_cur || tmName || null;
  const lg = useTm ? (p.club_tm_lg || null) : (p.lg_cur || null);
  const a = _clubFold(cur), b = _clubFold(p.team);
  const ta = new Set(a.split(" ").filter((w) => w.length >= 4));
  const shared = b.split(" ").some((w) => w.length >= 4 && ta.has(w));
  const moved = !!(cur && b && a && !(a.includes(b) || b.includes(a) || shared));
  const unknownGone = !cur && p.min_now === 0 && !p.team_cur;
  return { cur, lg, moved, unknownGone, src: useTm ? "Transfermarkt" : (p.team_cur ? "StatsBomb (bieżący sezon)" : null) };
}
function ClubNow({ p }) {
  const c = clubNow(p);
  if (!c || (!c.moved && !c.unknownGone)) return null;
  if (c.moved) {
    return (
      <span title={`Zmiana klubu. Obecnie: ${c.cur}${c.lg ? ` (${c.lg})` : ""} — źródło: ${c.src}. Poziom liczony z sezonu bazowego w: ${p.team || "?"} (${p.lg}).`}
        style={{ display: "inline-block", marginLeft: 6, fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 5,
          color: "#fff", background: C.warn, cursor: "help", verticalAlign: "middle", whiteSpace: "nowrap" }}>
        teraz: {c.cur}{c.lg ? ` · ${c.lg}` : ""}
      </span>
    );
  }
  return (
    <span title={`W bieżącym sezonie zawodnika nie ma w żadnej lidze z naszych danych (0′). Możliwy transfer poza te ligi — sprawdź w Transfermarkcie. Poziom z sezonu bazowego: ${p.team || "?"} (${p.lg}).`}
      style={{ display: "inline-block", marginLeft: 6, fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 5,
        color: C.warn, border: `1px solid ${C.warn}`, cursor: "help", verticalAlign: "middle", whiteSpace: "nowrap" }}>
      możliwy transfer
    </span>
  );
}
function GradeBadge({ p, size = 11 }) {
  const g = gradeOf(p); if (!g) return null;
  const m = GRADE_META[g.g] || GRADE_META.R;
  return (
    <span title={`Ocena skautingu Rakowa: ${m.label}${g.note ? ` (${g.note})` : ""}`}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: size + 7, height: size + 7,
        padding: "0 4px", borderRadius: 5, background: m.col, color: "#fff", fontSize: size, fontWeight: 800,
        lineHeight: 1, marginLeft: 6, verticalAlign: "middle", cursor: "help", flexShrink: 0 }}>{g.g === "R" ? "RKS" : g.g}</span>
  );
}

// ============================ LOGOWANIE / OCENY ============================
// Wspólne hasło do aplikacji (NAMIASTKA — kod jest w bundlu, więc to miękka bramka,
// nie realna ochrona; dane chroni dopiero hasło na poziomie Netlify). ZMIEŃ na własne.
const ACCESS_CODE = "*-a8*PPUVWkRTh4m";
const AUTH_KEY = "rk_auth_v1";
const EVAL_KEY = "rk_eval_v1";
const EXPECT_KEY = "rk_expect_v1";   // oczekiwanie trenera per zawodnik (mocna/słaba strona okiem trenera)
// Lista sztabu do podpisania ocen. Uzupełnij/popraw wg realnych trenerów.
const STAFF = [
  "Igor Rybiński", "Robert Chwastek", "Marek", "Filip", "Michał Dziwniel",
  "Tomasz Kaczmarek", "Serdal Güvenç", "Dawid Szulczek", "Dawid Szwarga",
];

// Formacja 3-4-3. Kolejność = priorytet obsadzania (najpierw najwęższe pule:
// bramka, środek obrony, napastnik). x/y = pozycja na boisku w % (y: 0=góra/atak).
const FORMATION_343 = [
  { id: "GK",  label: "GK",  line: "Bramka", pos: ["GK"],        x: 50, y: 90 },
  { id: "LCB", label: "LCB", line: "Obrona", pos: ["CB"],        x: 27, y: 70 },
  { id: "CCB", label: "CB",  line: "Obrona", pos: ["CB"],        x: 50, y: 73 },
  { id: "RCB", label: "RCB", line: "Obrona", pos: ["CB"],        x: 73, y: 70 },
  { id: "ST",  label: "ST",  line: "Atak",   pos: ["ST"],        x: 50, y: 13 },
  { id: "LWB", label: "LWB", line: "Obrona", pos: ["WB", "WM"],  x: 10, y: 45 },
  { id: "RWB", label: "RWB", line: "Obrona", pos: ["WB", "WM"],  x: 90, y: 45 },
  { id: "LCM", label: "CM",  line: "Pomoc",  pos: ["DM", "CM"],  x: 37, y: 49 },
  { id: "RCM", label: "CM",  line: "Pomoc",  pos: ["CM", "DM", "AM"], x: 63, y: 49 },
  { id: "LW",  label: "LW",  line: "Pomoc",  pos: ["W", "AM"],   x: 21, y: 23 },
  { id: "RW",  label: "RW",  line: "Pomoc",  pos: ["W", "AM"],   x: 79, y: 23 },
];

export default function App() {
  const [data, setData] = useState(null);
  const [photos, setPhotos] = useState({});   // { "Imię Nazwisko": url } z public/photos.json
  const [navOpen, setNavOpen] = useState(false);   // szuflada menu na mobile
  // Motyw: jasny (domyślny) / ciemny, zapamiętany per przeglądarka.
  const [theme, setTheme] = useState(() => {
    try { const t = localStorage.getItem("rk_theme"); return t === "dark" || t === "light" ? t : "dark"; }
    catch { return "dark"; }
  });
  const toggleTheme = () => setTheme((t) => {
    const nt = t === "dark" ? "light" : "dark";
    try { localStorage.setItem("rk_theme", nt); } catch {}
    return nt;
  });
  // Logowanie: wspólne hasło (namiastka bramki) + podpis nazwiskiem trenera.
  // Sesja per przeglądarka. Realną ochronę danych daje hasło na poziomie Netlify.
  const [auth, setAuth] = useState(() => {
    try { const j = JSON.parse(localStorage.getItem(AUTH_KEY) || "null"); return (j && j.ok && j.evaluator) ? j : null; }
    catch { return null; }
  });
  const doLogin = (evaluator) => { const a = { ok: true, evaluator, ts: Date.now() };
    try { localStorage.setItem(AUTH_KEY, JSON.stringify(a)); } catch {} setAuth(a); };
  const doLogout = () => { try { localStorage.removeItem(AUTH_KEY); } catch {} setAuth(null); };
  const [err, setErr] = useState(null);
  const [view, setView] = useState("twin");
  const [sel, setSel] = useState(null);
  // Pozycja, wg której szukamy odpowiedników. Domyślnie podstawowa; dla zawodników
  // grających też na innej (alt_pos, np. Makuch AM→ST) można przełączyć, żeby szukać
  // bliźniaka dla właściwej roli. Reset przy zmianie zawodnika.
  const [matchPos, setMatchPos] = useState(null);
  useEffect(() => { setMatchPos(null); }, [sel && sel.id]);
  // Wybrany przeciwnik — współdzielony między „Przeciwnik" a „Drużyna cieni",
  // żeby rekomendacje i tooltipy pod rywala były spójne w obu widokach.
  const [oppTeam, setOppTeam] = useState("");
  const [loading, setLoading] = useState(false);
  const [sortBy, setSortBy] = useState("coherence");
  // Watchlista (localStorage). „short" = obserwowani (zgodność ze starą gwiazdką).
  const { wl, setStatus, setNote } = useWatchlist();
  const short = useMemo(() => Object.keys(wl).filter((id) => wl[id].s === "obserwowany"), [wl]);
  // toggleShort przyjmuje OBIEKT zawodnika (żeby zapisać meta do watchlisty offline).
  const toggleShort = (item) => setStatus(item, wl[item.id] && wl[item.id].s === "obserwowany" ? null : "obserwowany");
  const [query, setQuery] = useState("");   // wyszukiwarka ręczna (po nazwisku, cała pula)
  // --- FILTRY kandydatów (widok "Odpowiednicy") ---
  const FILTERS_DEFAULT = {
    ageMin: 16, ageMax: 45,
    priceMax: 50,          // mln EUR; 50 = bez ograniczenia
    showUnpriced: true,    // wariant C: pokazywać kandydatów bez wyceny
    cohMin: 0,             // minimalna koherencja %
    levelMin: 0,           // minimalny poziom
    onlyReliable: false,   // ukryj kandydatów z niepełnymi danymi
    leagues: [],           // [] = wszystkie
    heightTol: 0,          // maks. różnica wzrostu (cm); 0 = bez limitu
    // Minuty w BIEŻĄCYM sezonie (prośba sztabu 12.2026): mały zakres = niegrający pod
    // wypożyczenie (np. 2. Bundesliga), duży = tylko regularnie grający (np. II liga czeska).
    minNowMin: 0, minNowMax: 3000,   // 3000 = bez górnego limitu
    showNoMinutes: true,   // pokaż zawodników bez danych bieżącego sezonu
  };
  // Filtry aplikowane na przycisk „Szukaj": draft = edycja, filters = zastosowane.
  const [filters, setFilters] = useState(FILTERS_DEFAULT);
  const [draft, setDraft] = useState(FILTERS_DEFAULT);
  const [filtersOpen, setFiltersOpen] = useState(true);   // filtry (wiek/cena) widoczne od razu
  const setF = (patch) => setDraft((f) => ({ ...f, ...patch }));
  const applyFilters = () => setFilters(draft);
  const resetFilters = () => { setDraft(FILTERS_DEFAULT); setFilters(FILTERS_DEFAULT); };
  const filtersDirty = JSON.stringify(draft) !== JSON.stringify(filters);

  useEffect(() => { loadData("data.json"); }, []);

  function loadData(url, live = false) {
    setLoading(true); setErr(null);
    // Cache-busting: bez tego przeglądarka / CDN Netlify potrafią podać stary
    // data.json (trenerzy widzą nieaktualny skład po odświeżeniu składu). Dokładamy
    // znacznik czasu i no-store, żeby zawsze zaciągnąć świeże dane.
    const bust = url.includes("?") ? url : `${url}?v=${Date.now()}`;
    fetch(bust, { cache: "no-store" })
      .then((r) => {
        const ct = r.headers.get("content-type") || "";
        if (!r.ok || !ct.includes("json")) throw new Error(`Zła odpowiedź (${r.status})`);
        return r.json();
      })
      .then((d) => {
        const ok = d && Array.isArray(d.squad) && d.squad.length > 0
          && Array.isArray(d.leagues) && Array.isArray(d.pool)
          && d.correlations && typeof d.correlations === "object";
        if (!ok) throw new Error("Niekompletne dane");
        // Deduplikacja puli: ten sam zawodnik potrafi wystąpić w dwóch ligach
        // (transfer w trakcie sezonu) → zostawiamy jeden wpis, z wyższym poziomem
        // (a przy remisie — ten z wyceną). Naprawia duplikaty kandydatów.
        const seen = new Map();
        for (const p of d.pool) {
          const prev = seen.get(p.id);
          const rNew = Number(p.raw) || 0, rOld = prev ? (Number(prev.raw) || 0) : -1;
          const better = !prev || rNew > rOld
            || (rNew === rOld && (Number(p.mv) || 0) > (Number(prev.mv) || 0));
          if (better) seen.set(p.id, p);
        }
        const dd = { ...d, pool: [...seen.values()] };
        // Ujednolicenie nazwisk zawodników Rakowa między źródłami (recent/StatsBomb
        // używa dłuższych wariantów niż kanon ze składu) — spójne w każdej zakładce.
        try {
          const toCanon = makeCanonName(dd.squad);
          if (dd.recent && Array.isArray(dd.recent.players)) {
            dd.recent = { ...dd.recent, players: dd.recent.players.map((p) => ({ ...p, name: toCanon(p.name) })) };
          }
        } catch { /* nie blokuj danych */ }
        setData(dd);
        setSel(dd.squad.find((p) => p.real) || dd.squad[0]);
        // Zdjęcia kadry (wolne licencyjnie, Wikimedia) — best-effort, nie blokują danych.
        fetch("photos.json")
          .then((r) => (r.ok && (r.headers.get("content-type") || "").includes("json") ? r.json() : {}))
          .then((pm) => setPhotos(pm && typeof pm === "object" ? pm : {}))
          .catch(() => {});
      })
      .catch(() => {
        setErr(live
          ? "Tryb live jest jeszcze niedostępny — zostają dane zapisane."
          : "Nie udało się wczytać danych.");
      })
      .finally(() => setLoading(false));
  }


  const adjusted = (p) => {
    const lg = data.leagues.find((l) => l.lg === p.lg);
    const line = lineOfPos(p.pos);
    const hc = Number(lg ? lg[line] : 0) || 0;
    const raw = Number(p.raw) || 0;
    return { adj: raw + pctToRC(hc) * 2, hcRC: pctToRC(hc), pct: hc, line };
  };
  const matchScore = (player, p) => {
    if (p.pos !== player.pos) return null;
    const { adj } = adjusted(p);
    const rc = Number(player.rc) || 0;
    const diff = adj - rc;
    const coherence = typeof p.coherence === "number" ? p.coherence
      : Math.max(0, 100 - Math.abs(diff) * 7);
    const level = typeof p.raw === "number" ? p.raw : adj;
    return { adj, diff, level, coherence, ref: p.coherence_ref || null,
             fit: coherence };
  };
  // Kalibracja: mediana fee/wartość z REALNYCH transferów (transfers.csv na Kaggle),
  // rozbita wg wieku. Gdy jest — używamy jej zamiast ręcznego mnożnika wieku, więc
  // wycena jest oparta na rzeczywistych kwotach, a nie na zgadywaniu.
  const CAL = (data && data.meta && data.meta.price_calibration) || null;
  const calAgeMult = (age) => {
    const bucket = age <= 21 ? "u21" : age <= 25 ? "a22_25" : age <= 29 ? "a26_29" : "a30p";
    if (CAL && typeof CAL[bucket] === "number") return CAL[bucket];
    if (CAL && typeof CAL.all === "number") return CAL.all;
    // Fallback (brak kalibracji): dawny ręczny mnożnik.
    return age <= 23 ? 1.25 : age <= 26 ? 1.05 : age <= 29 ? 0.85 : 0.65;
  };
  const estimatePrice = (player, p) => {
    const { adj } = adjusted(p);
    const base = Number(p.mv) || 0;
    const rc = Number(player.rc) || 0;
    const levelF = 1 + Math.max(-0.3, (adj - rc) * 0.04);
    const ageF = calAgeMult(Number(p.age) || 0);
    const yearsLeft = Math.max(0, (p.contract || 2026) - 2026);
    const contractF = yearsLeft >= 3 ? 1.2 : yearsLeft === 2 ? 1.0 : yearsLeft === 1 ? 0.75 : 0.5;
    const ligF = LIG_TIER[p.lg] || 1;
    const est = base * levelF * ageF * contractF * ligF;
    return { est, lo: est * 0.8, hi: est * 1.25, calibrated: !!CAL };
  };

  // Skuteczność / forma: percentyl G+A na 90 minut W OBRĘBIE POZYCJI, liczony na
  // CAŁEJ puli. Świadomie ODDZIELONY od RC (RC zostaje czyste, jednoźródłowe). Tylko
  // dla zawodników z wiarygodną próbką minut — poniżej per-90 to szum. Pozycje z małą
  // liczbą zawodników z outputem (n<6) pomijamy — percentyl byłby niereprezentatywny.
  const FORM_MIN_MINUTES = 450;
  const formIndex = useMemo(() => {
    if (!data) return {};
    const byPos = {};
    for (const p of data.pool) {
      const mn = Number(p.minutes) || 0;
      if (mn < FORM_MIN_MINUTES) continue;
      const ga = (Number(p.goals) || 0) + (Number(p.assists) || 0);
      (byPos[p.pos] = byPos[p.pos] || []).push({ id: p.id, ga90: ga / (mn / 90) });
    }
    const out = {};
    for (const pos in byPos) {
      const arr = byPos[pos].sort((a, b) => a.ga90 - b.ga90);
      const n = arr.length;
      if (n < 6) continue;
      arr.forEach((x, i) => { out[x.id] = { ga90: x.ga90, pct: Math.round((i / (n - 1)) * 100), n }; });
    }
    return out;
  }, [data]);

  // Efektywny zawodnik do szukania odpowiedników: sel z ewentualnie nadpisaną pozycją
  // (gdy wybrano alternatywną). role/line dostosowane, żeby etykiety i porównania grały.
  const effSel = useMemo(() => {
    if (!sel) return null;
    const valid = matchPos && (matchPos === sel.pos || (Array.isArray(sel.alt_pos) && sel.alt_pos.includes(matchPos)));
    if (!valid) return sel;
    return { ...sel, pos: matchPos, role: ROLE_OF_POS[matchPos] || sel.role, line: lineOfPos(matchPos) };
  }, [sel, matchPos]);

  const candidates = useMemo(() => {
    if (!data || !effSel) return [];
    let rows = data.pool.filter((p) => !p.provisional).map((p) => ({ p, m: matchScore(effSel, p) }))
      .filter((x) => x.m).map((x) => ({
        ...x, price: estimatePrice(effSel, x.p), form: formIndex[x.p.id] || null,
        heightDelta: (Number(effSel.height) && Number(x.p.height)) ? Number(x.p.height) - Number(effSel.height) : null,
        hPen: heightPenalty(effSel, x.p),
      }));
    // --- filtrowanie ---
    const F = filters;
    rows = rows.filter(({ p, m, price, heightDelta }) => {
      const age = Number(p.age) || 0;
      if (age > 0 && (age < F.ageMin || age > F.ageMax)) return false;
      // Cena: kandydaci BEZ wyceny (mv=0) traktowani osobno — wariant C.
      const hasPrice = Number(p.mv) > 0;
      if (!hasPrice && !F.showUnpriced) return false;
      if (hasPrice && F.priceMax < 50 && Number(p.mv) > F.priceMax) return false;
      if (m.coherence < F.cohMin) return false;
      if (m.level < F.levelMin) return false;
      if (F.onlyReliable && p.level_estimated) return false;
      if (F.leagues.length > 0 && !F.leagues.includes(p.lg)) return false;
      if (!passMinNow(p, F)) return false;
      // Tolerancja wzrostu (gdy znamy oba) — np. nie proponuj 180 cm dla wysokiego profilu.
      if (F.heightTol > 0 && heightDelta != null && Math.abs(heightDelta) > F.heightTol) return false;
      return true;
    });
    const fpct = (r) => (r.form ? r.form.pct : -1);   // bez formy = na koniec
    // „Dopasowanie" = koherencja stylu skorygowana o różnicę wzrostu (kara wg roli).
    const fitScore = (r) => r.m.coherence - (r.hPen || 0);
    const s = { fit: (a, b) => fitScore(b) - fitScore(a),
      coherence: (a, b) => fitScore(b) - fitScore(a),
      price: (a, b) => (Number(a.p.mv) || 1e9) - (Number(b.p.mv) || 1e9),
      price_desc: (a, b) => (Number(b.p.mv) || 0) - (Number(a.p.mv) || 0),
      form: (a, b) => fpct(b) - fpct(a),
      level: (a, b) => b.m.level - a.m.level };
    return rows.sort(s[sortBy] || s.coherence);
  }, [data, effSel, sortBy, filters, formIndex]);

  // Wyszukiwarka ręczna: po nazwisku, w CAŁEJ puli (niezależnie od pozycji).
  const searchResults = useMemo(() => {
    if (!data || !query.trim()) return null;
    // Dopasowanie po SŁOWACH (kolejność i środkowe imiona bez znaczenia): „Olle Samuelsson"
    // znajduje „Olle Julius Samuelsson", „Đurić"/„Djuric"/„Duric" — to samo nazwisko.
    const qt = _gFold(query).split(" ").filter(Boolean);
    const hay = (nm) => { const f = _gFold(nm); return [f, f.replace(/dj/g, "d")]; };
    const hit = (nm) => { const hs = hay(nm); return qt.every((t) => hs.some((h) => h.includes(t) || h.includes(t.replace(/dj/g, "d")))); };
    return data.pool
      .filter((p) => !p.provisional && p.name && p.name !== "?" && hit(p.name))
      .sort((a, b) => (Number(b.coherence) || 0) - (Number(a.coherence) || 0))
      .slice(0, 60);
  }, [data, query]);

  const fmt = (v) => `€${v.toFixed(1)}M`;
  const shortRows = useMemo(() => candidates.filter((c) => short.includes(c.p.id)), [candidates, short]);
  const photoOf = useMemo(() => makePhotoResolver(photos), [photos]);   // przed early-return (Rules of Hooks)
  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y);
    const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  // (Drużyna cieni liczona jest wewnątrz ShadowView — obsługuje ręczny skład.)

  // Ustaw aktywny motyw ZANIM render odczyta tokeny C (mutacja + re-render przełącza
  // cały interfejs; idempotentne, więc bezpieczne w ciele renderu).
  applyTheme(theme);

  if (!auth) return <LoginGate theme={theme} toggleTheme={toggleTheme} onLogin={doLogin} />;

  if (err && !data) return <Splash>{err}</Splash>;
  if (!data) return <Splash>Wczytywanie…</Splash>;

  const isLive = data.meta.source && data.meta.source.includes("live");
  const realCount = data.squad.filter((p) => p.real).length;
  // Szacowana wartość rynkowa kadry = suma mv zawodników (Scoutastic/Transfermarkt + Kaggle).
  // Uczciwie: to suma po WYCENIONYCH; część zawodników może nie mieć ceny w bazie.
  const squadPriced = data.squad.filter((p) => Number(p.mv) > 0);
  const squadValue = squadPriced.reduce((s, p) => s + (Number(p.mv) || 0), 0);
  // Nawigacja jak na rakow.com: 4 sekcje w górnym pasku, szczegóły w „pigułkach".
  const SECTIONS = [
    { id: "kadra",    label: "Kadra",    views: [["twin", "Skład"], ["digest", "Podsumowanie"], ["squadprofile", "Profil kadry"], ["problems", "Problemy zespołu"], ["planpracy", "Plan pracy"], ["wypozyczeni", "Wypożyczeni"], ["contracts", "Kontrakty"], ["values", "Wartości"], ["eval", "Ocena trenera"], ["mecze", "Ostatnie mecze"], ["flags", "Czerwone flagi"]] },
    { id: "skauting", label: "Skauting", views: [["match", "Odpowiednicy"], ["priorities", "Priorytety"], ["okazje", "Okazje"], ["shortlist", "Shortlista"], ["search", "Szukaj"], ["watch", "Watchlista"], ["raport", "Raport / PDF"]] },
    { id: "taktyka",  label: "Taktyka",  views: [["raportmeczu", "Raport meczowy"], ["shadow", "Drużyna cieni"], ["corr", "Zależności"], ["opponent", "Przeciwnik"], ["compare", "Porównanie"], ["fixtures", "Terminarz"]] },
    { id: "model",    label: "Model",    views: [["events", "Dane eventowe"], ["leagues", "Handicapy lig"], ["metrics", "Multikolinearność"], ["stability", "Stabilność metryk"], ["help", "Jak to działa"]] },
  ];
  const curSection = SECTIONS.find((s) => s.views.some(([k]) => k === view)) || SECTIONS[0];

  return (
    <div style={{ minHeight: "100vh", background: C.ink, color: C.bone,
      fontFamily: "-apple-system,BlinkMacSystemFont,'SF Pro Text','SF Pro Display','Segoe UI',system-ui,Roboto,sans-serif",
      WebkitFontSmoothing: "antialiased", colorScheme: theme === "dark" ? "dark" : "light", display: "flex" }} className="shell">
      <style>{`
        *{box-sizing:border-box;}
        body{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;}
        ::selection{background:${C.blue};color:#fff;}
        /* Typografia „Apple": jeden font systemowy (SF Pro), różne role przez wagę/spacing. */
        .disp{font-family:inherit;font-weight:640;letter-spacing:-.021em;}
        .cond{font-family:inherit;text-transform:uppercase;letter-spacing:.05em;font-weight:640;}
        .mono{font-family:ui-monospace,'SF Mono',Menlo,monospace;font-variant-numeric:tabular-nums;}
        .navq{transition:background .14s ease,color .14s ease;}
        .navq:hover{background:${C.panelHi};color:${C.bone};}
        .card{transition:box-shadow .18s ease, transform .18s ease;}
        .card:hover{box-shadow:0 2px 6px rgba(20,20,50,.06),0 22px 48px -22px rgba(20,30,80,.22);transform:translateY(-1px);}
        .rowh:hover{background:${C.panel2};}
        .trow:hover{background:${C.panel2};}
        button:focus-visible{outline:2px solid ${C.blue};outline-offset:2px;}
        @media (prefers-reduced-motion:no-preference){.bar{transition:width .6s cubic-bezier(.2,.8,.2,1);}}
        /* Subtelna klubowa tekstura pod treścią (prześwituje ~8% spod granatu). */
        .bgwall{position:fixed;inset:0;z-index:0;pointer-events:none;
          background:url('/bg-rakow.webp') center/cover no-repeat;opacity:.035;filter:saturate(.6);}
        .shell > .mobabar, .shell > .rail, .shell > main{position:relative;z-index:1;}
        .mobabar{display:none;}
        .hscroll{overflow-x:auto;-webkit-overflow-scrolling:touch;}
        @media(max-width:900px){
          .shell{flex-direction:column;}
          .mobabar{display:flex;}
          .rail{position:static!important;width:100%!important;min-height:auto!important;
            border-right:none!important;border-bottom:1px solid ${C.line};}
          .rail.closed{display:none!important;}
          .pagehead{padding:16px 18px 14px!important;}
          .deskonly{display:none!important;}
          .content{padding:18px 18px 0!important;}
          h1.disp{font-size:26px!important;}
        }
        @media(max-width:480px){ .content{padding:14px 14px 0!important;} }
        .printonly { display:none; }
        /* DRUK / EKSPORT PDF: chowamy chrome aplikacji, zostaje sam raport. */
        @media print {
          .rail, .mobabar, .pagehead, .bgwall, .noprint { display:none !important; }
          .printonly { display:block !important; }
          /* Białe tło na WSZYSTKICH warstwach (inaczej ciemny wrapper appki przebija na nadmiarowej stronie). */
          html, body, #root, body > div { background:#fff !important; }
          /* Raport meczowy: jasny dokument zamiast ciemnego motywu. */
          .mreport { background:#fff !important; color:#14202f !important; }
          .mreport .rp-card { background:#fff !important; border:1px solid #d4d9e2 !important; break-inside:avoid; }
          .mreport .rp-section { break-inside:avoid; }
          .mreport .rp-ink { color:#14202f !important; }
          .mreport .rp-dim { color:#5a6578 !important; }
          .mreport .rp-link { color:#1a4fd0 !important; }
          .mreport .rp-track { background:#e4e8ef !important; }
          .mreport .rp-head { border-bottom-color:#bcc4d2 !important; }
          .mreport .rp-foot { border-top-color:#bcc4d2 !important; }
          .shell, .content, main { display:block !important; padding:0 !important; margin:0 !important; background:#fff !important; }
          .report-print { color:#111 !important; }
          .report-print .rp-muted { color:#444 !important; }
          .report-print .rp-card { border:1px solid #ccc !important; break-inside:avoid; }
          .report-print .rp-section { break-inside:avoid; }
          /* Raport przeciwnika: chowamy ciemny ekran, pokazujemy jasny dokument. */
          .opp-screen { display:none !important; }
          .opp-print { display:block !important; color:#111 !important; }
          .opp-print .rp-muted { color:#444 !important; }
          .opp-print .rp-section { break-inside:avoid; }
          * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
          @page { margin:12mm; size:A4; }
        }
      `}</style>

      <div className="bgwall" aria-hidden="true" />

      {/* ===================== MOBILE TOP BAR (hamburger) ===================== */}
      <div className="mobabar" style={{ position: "sticky", top: 0, zIndex: 40,
        background: C.panel, borderBottom: `1px solid ${C.line}`,
        alignItems: "center", gap: 12, padding: "10px 16px" }}>
        <button onClick={() => setNavOpen((o) => !o)} aria-label="Menu" style={{
          background: C.panel2, border: `1px solid ${C.line}`, color: C.bone, borderRadius: 8,
          width: 40, height: 40, cursor: "pointer", fontSize: 18, lineHeight: 1 }}>{navOpen ? "✕" : "☰"}</button>
        <img src="/logo-rakow.webp" alt="Herb Raków" style={{ width: 26, height: 32, objectFit: "contain" }} />
        <div className="cond" style={{ fontWeight: 800, fontSize: 17 }}>RAKÓW</div>
        <span className="cond" style={{ marginLeft: "auto", fontSize: 12, color: C.steelHi, letterSpacing: 1 }}>{curSection.label}</span>
        <button onClick={toggleTheme} aria-label="Przełącz motyw" title="Przełącz motyw jasny/ciemny" style={{
          background: C.panel2, border: `1px solid ${C.line}`, color: C.bone, borderRadius: 8,
          width: 40, height: 40, cursor: "pointer", fontSize: 16, lineHeight: 1 }}>{theme === "dark" ? "☀︎" : "☾"}</button>
      </div>

      {/* ===================== LEFT SIDEBAR (styl Football Manager) ===================== */}
      <aside className={"rail" + (navOpen ? "" : " closed")} style={{ width: 236, flexShrink: 0, minHeight: "100vh", position: "sticky", top: 0,
        background: C.panel, borderRight: `1px solid ${C.line}`,
        display: "flex", flexDirection: "column", padding: "20px 0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "0 20px 18px",
          borderBottom: `1px solid ${C.line}`, marginBottom: 14 }}>
          <img src="/logo-rakow.webp" alt="Herb Raków Częstochowa"
            style={{ width: 36, height: 43, objectFit: "contain", display: "block" }} />
          <div>
            <div className="disp" style={{ fontWeight: 640, fontSize: 20, lineHeight: 1 }}>Raków</div>
            <div style={{ fontSize: 12, color: C.steel, marginTop: 3, fontWeight: 500 }}>Scout</div>
          </div>
        </div>
        <nav className="railnav" style={{ padding: "0 12px", display: "flex", flexDirection: "column", gap: 3 }}>
          {SECTIONS.map((s) => (
            <div key={s.id} style={{ marginBottom: 14 }}>
              <div className="cond" style={{ fontSize: 11, letterSpacing: ".06em", color: C.steel, padding: "2px 12px 8px", fontWeight: 640 }}>{s.label}</div>
              {s.views.map(([k, label]) => {
                const on = view === k;
                return (
                  <button key={k} className="navq" onClick={() => { setView(k); setNavOpen(false); }} style={{
                    display: "flex", alignItems: "center", gap: 11, width: "100%", textAlign: "left",
                    background: on ? C.blueDim : "transparent", color: on ? C.blue : C.steelHi,
                    border: "none", padding: "10px 13px", borderRadius: 13, cursor: "pointer",
                    fontSize: 15, fontWeight: on ? 600 : 500 }}>
                    <NavIcon k={k} /><span>{label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div style={{ marginTop: "auto", padding: "16px 20px 0", display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <div className="cond" style={{ fontSize: 11, letterSpacing: ".06em", color: C.steel, fontWeight: 640, marginBottom: 8 }}>Rozgrywki w bazie</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <CompChip name="Ekstraklasa" code="PL1" tint="#0A2A5E" abbr="EK" />
              <CompChip name="Liga Konf." code="UCOL" tint="#0B7A3B" abbr="LK" />
            </div>
          </div>
          <div className="mono" style={{ fontSize: 10, letterSpacing: 1, display: "flex", flexDirection: "column", gap: 5 }}>
            <span>{isLive
              ? <span style={{ color: C.good }}>● live</span>
              : <span style={{ color: C.proxy }}>● snapshot (zapis)</span>}</span>
            {(() => {
              const g = (data.meta && data.meta.generated) || "";
              if (!g) return null;
              const fmt = /^\d{4}-\d{2}-\d{2}/.test(g) ? g.slice(0, 10).split("-").reverse().join(".") : g;
              const d = new Date(g.length <= 10 ? g + "T00:00:00" : g);
              let ago = "";
              if (!isNaN(d)) {
                const n = Math.floor((Date.now() - d.getTime()) / 86400000);
                ago = n <= 0 ? "dziś" : n === 1 ? "wczoraj" : `${n} dni temu`;
              }
              return (
                <span title={`Ostatnia aktualizacja danych: ${fmt}${ago ? ` (${ago})` : ""}`}
                  style={{ color: C.steel }}>
                  ⟳ Dane: <span style={{ color: C.steelHi }}>{fmt}</span>{ago ? ` · ${ago}` : ""}
                </span>
              );
            })()}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 4, borderTop: `1px solid ${C.line}` }}>
            <span style={{ fontSize: 11.5, color: C.steelHi, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
              title={`Zalogowany: ${auth.evaluator}`}>
              <span style={{ color: C.steel }}>Zalogowany:</span> {auth.evaluator}
            </span>
            <button onClick={doLogout} title="Wyloguj" style={{ flexShrink: 0, background: "transparent", color: C.steel,
              border: `1px solid ${C.line}`, borderRadius: 8, padding: "3px 9px", fontSize: 11, cursor: "pointer" }}>Wyloguj</button>
          </div>
        </div>
      </aside>

      {/* ===================== MAIN ===================== */}
      <main style={{ flex: 1, minWidth: 0, padding: "0 0 60px" }}>
        <div className="pagehead" style={{ position: "relative", borderBottom: `1px solid ${C.line}`, background: C.panel, padding: "20px 30px 18px" }}>
          <div className="noprint deskonly" style={{ position: "absolute", top: 18, right: 30, zIndex: 5 }}>
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
          </div>
          <div className="cond" style={{ fontSize: 11, letterSpacing: ".14em", color: C.club, fontWeight: 700 }}>{curSection.label}</div>
          <h1 className="disp" style={{ margin: "3px 0 0", fontSize: "clamp(24px, 3vw, 34px)", lineHeight: 1 }}>
            {view === "twin" && "Obecny skład"}
            {view === "digest" && "Podsumowanie"}
            {view === "squadprofile" && "Profil kadry"}
            {view === "problems" && "Problemy zespołu"}
            {view === "planpracy" && "Plan pracy zawodników"}
            {view === "wypozyczeni" && "Wypożyczeni zawodnicy"}
            {view === "contracts" && "Kalendarz kontraktów"}
            {view === "values" && "Monitoring wartości"}
            {view === "eval" && "Ocena trenera"}
            {view === "fixtures" && "Terminarz"}
            {view === "shortlist" && "Shortlista skauta"}
            {view === "mecze" && "Ostatnie mecze — walidator"}
            {view === "match" && "Odpowiednicy z Europy"}
            {view === "priorities" && "Priorytety transferowe"}
            {view === "okazje" && "Okazje — jakość za euro"}
            {view === "flags" && "Czerwone flagi składu"}
            {view === "leagues" && "Handicapy lig"}
            {view === "metrics" && "Multikolinearność metryk stylu"}
            {view === "stability" && "Stabilność metryk (test-retest)"}
            {view === "corr" && "Zależności formacji"}
            {view === "opponent" && "Analiza przeciwnika"}
            {view === "compare" && "Porównanie zespołów"}
            {view === "events" && "Dane eventowe (Faza 2)"}
            {view === "raportmeczu" && "Raport meczowy"}
            {view === "shadow" && "Drużyna cieni · 3-4-3"}
            {view === "search" && "Wyszukiwarka zawodników"}
            {view === "watch" && "Watchlista skauta"}
            {view === "raport" && "Raport skautingowy"}
            {view === "help" && "Jak korzystać"}
          </h1>
          {view === "digest" && (
            <div style={{ display: "flex", gap: 22, marginTop: 14, flexWrap: "wrap" }}>
              <Stat n={data.squad.length} l="zawodników" />
              <Stat n={realCount} l="realnych profili" accent />
              <Stat n={data.leagues.length} l="lig w puli" />
              <Stat n={data.pool.length} l="kandydatów" />
              {squadValue > 0 && (
                <Stat n={`~€${squadValue.toFixed(1)}M`}
                  l={squadPriced.length < data.squad.length
                    ? `wartość kadry (${squadPriced.length}/${data.squad.length})`
                    : "wartość kadry"} />
              )}
            </div>
          )}
        </div>

        {err && <div style={{ margin: "16px 34px 0", fontSize: 12.5, color: C.warn }}>{err}</div>}

        <div className="content" style={{ padding: "26px 34px 0", maxWidth: 1180, margin: "0 auto" }}>
          {view === "twin" && <TwinView data={data} photoOf={photoOf} sel={sel} setSel={setSel} setView={setView} />}
          {view === "digest" && <DigestView data={data} fmt={fmt} setSel={setSel} setView={setView} />}
          {view === "squadprofile" && <SquadProfileView data={data} fmt={fmt} setSel={setSel} setView={setView} />}
          {view === "problems" && <ProblemsView data={data} />}
          {view === "planpracy" && <WorkPlanView data={data} />}
          {view === "wypozyczeni" && <LoanedView data={data} fmt={fmt} setSel={setSel} setView={setView} />}
          {view === "contracts" && <ContractsView data={data} fmt={fmt} setSel={setSel} setView={setView} />}
          {view === "values" && <ValuesView data={data} fmt={fmt} setSel={setSel} setView={setView} />}
          {view === "eval" && <EvalView data={data} evaluator={auth.evaluator} />}
          {view === "fixtures" && <FixturesView data={data} oppTeam={oppTeam} setOppTeam={setOppTeam} setView={setView} />}
          {view === "shortlist" && <ShortlistView {...{ data, fmt, photoOf, wl, setStatus, short, toggleShort, setSel, setView }} />}
          {view === "mecze" && <RecentView data={data} setSel={setSel} setView={setView} />}
          {view === "match" && <MatchView {...{ data, photoOf, sel, setSel, candidates, sortBy, setSortBy,
            short, toggleShort, shortRows, adjusted, fmt, median, matchPos, setMatchPos,
            filters: draft, applied: filters, setF, applyFilters, resetFilters, filtersDirty,
            FILTERS_DEFAULT, filtersOpen, setFiltersOpen }} />}
          {view === "priorities" && <PrioritiesView {...{ data, setSel, setView, fmt }} />}
          {view === "okazje" && <OkazjeView {...{ data, fmt, short, toggleShort, setSel, setView }} />}
          {view === "flags" && <FlagsView {...{ data, setSel, setView }} />}
          {view === "search" && <SearchView {...{ data, query, setQuery, searchResults, short, toggleShort, fmt }} />}
          {view === "watch" && <WatchlistView {...{ data, wl, setStatus, setNote, setSel, setView, fmt }} />}
          {view === "raport" && <ReportView {...{ data, wl, fmt }} />}
          {view === "raportmeczu" && <MatchReportView {...{ data, fmt, setSel, setView }} />}
          {view === "shadow" && <ShadowView {...{ data, photoOf, fmt, estimatePrice, matchScore, adjusted, filters, setSel, setView, oppTeam, setOppTeam, short }} />}
          {view === "leagues" && <LeaguesView data={data} />}
          {view === "metrics" && <MetricsView data={data} />}
          {view === "stability" && <StabilityView data={data} />}
          {view === "corr" && <CorrView data={data} />}
          {view === "opponent" && <OpponentView data={data} oppTeam={oppTeam} setOppTeam={setOppTeam} />}
          {view === "compare" && <CompareView data={data} />}
          {view === "events" && <EventsView data={data} photoOf={photoOf} setSel={setSel} setView={setView} />}
          {view === "help" && <HelpView data={data} setView={setView} />}
        </div>
      </main>
    </div>
  );
}

// ============================ SUBVIEWS ============================
function TwinView({ data, photoOf = () => null, sel, setSel, setView }) {
  const byLine = { Bramka: [], Obrona: [], Pomoc: [], Atak: [] };
  // Wypożyczonych („poza klubem") NIE pokazujemy w obecnym składzie — mają osobną zakładkę.
  data.squad.filter((p) => !p.loaned).forEach((p) => { (byLine[p.line || lineOfPos(p.pos)] || byLine.Pomoc).push(p); });
  // Sortowanie wg RC malejąco (jak tabela składu w FM). „b.d." na dół.
  Object.values(byLine).forEach((arr) => arr.sort((a, b) =>
    (a.rc_estimated - b.rc_estimated) || ((Number(b.rc) || 0) - (Number(a.rc) || 0))));
  const order = ["Bramka", "Obrona", "Pomoc", "Atak"];
  // Atrybut, w którym zawodnik najbardziej wyróżnia się nad średnią Ekstraklasy.
  const topStrength = (p) => {
    const labs = data.meta && data.meta.style_labels ? data.meta.style_labels[styleKey(p)] : null;
    const usePos = labs && labs.length && Array.isArray(p.profile_pos);
    const vec = usePos ? p.profile_pos : p.profile;
    const L = usePos ? labs : STYLE_LABELS;
    if (!Array.isArray(vec)) return null;
    let bi = -1, bv = 0.5;
    for (let i = 0; i < vec.length; i++) { const z = Number(vec[i]) || 0; if (z > bv) { bv = z; bi = i; } }
    return bi >= 0 ? L[bi] : null;
  };
  const COLS = "54px 1.5fr 58px 108px 1.3fr 26px";
  return (
    <div>
      <Lead>Skład ułożony liniami — jak na tablicy taktycznej. Kliknij zawodnika, by znaleźć jego odpowiedników w Europie.</Lead>
      {data.squad.some((p) => p.rc_estimated) && (
        <div style={{ marginTop: 10, display: "inline-flex", alignItems: "center", gap: 7,
          background: `${C.warn}14`, border: `1px solid ${C.warn}44`, borderRadius: 9,
          padding: "7px 12px", fontSize: 12, color: C.steelHi }}>
          <span style={{ color: C.warn, fontSize: 14 }}>⚠</span>
          <b style={{ color: C.warn }}>b.d.</b>&nbsp;w miejscu RC oznacza <b style={{ color: C.bone }}>brak dostatecznych danych</b> — zawodnik nie ma wystarczającej próbki meczowej, więc poziomu nie da się policzyć.
        </div>
      )}
      {data.squad.some((p) => p.rc_source === "historical") && (
        <div style={{ marginTop: 10, display: "inline-flex", alignItems: "center", gap: 7,
          background: `${C.blueHi}14`, border: `1px solid ${C.blueHi}44`, borderRadius: 9,
          padding: "7px 12px", fontSize: 12, color: C.steelHi }}>
          <b className="mono" style={{ color: C.blueHi, fontSize: 11 }}>hist.</b>
          &nbsp;oznacza RC policzone z <b style={{ color: C.bone }}>danych poprzedniego sezonu</b> — zawodnik nie ma jeszcze próbki w bieżącym, więc ocena jest orientacyjna.
        </div>
      )}
      {data.squad.some((p) => p.rc_partial) && (
        <div style={{ marginTop: 10, display: "inline-flex", alignItems: "center", gap: 7,
          background: `${C.warn}14`, border: `1px solid ${C.warn}44`, borderRadius: 9,
          padding: "7px 12px", fontSize: 12, color: C.steelHi }}>
          <b className="mono" style={{ color: C.warn, fontSize: 11 }}>dane cząstkowe</b>
          &nbsp;= RC policzone na <b style={{ color: C.bone }}>małej próbie minut</b> (liga + doliczone puchary), mocno ściągnięte w stronę średniej — wstępne, dopełni się z minutami.
        </div>
      )}
      {data.squad.some((p) => p.rc_source === "other_league") && (
        <div style={{ marginTop: 10, display: "inline-flex", alignItems: "center", gap: 7,
          background: `${C.proxy}14`, border: `1px solid ${C.proxy}44`, borderRadius: 9,
          padding: "7px 12px", fontSize: 12, color: C.steelHi }}>
          <b className="mono" style={{ color: C.proxy, fontSize: 11 }}>prognoza</b>
          &nbsp;= RC z gry zawodnika w <b style={{ color: C.bone }}>poprzednim klubie</b> (nie ma jeszcze minut w Rakowie) — orientacyjne, zweryfikuje się z pierwszymi występami.
        </div>
      )}
      <RcExplainer />
      <div style={{ display: "flex", flexDirection: "column", gap: 18, marginTop: 18 }}>
        {order.map((line) => (
          byLine[line].length > 0 && (
          <div key={line}>
            <div className="cond" style={{ fontSize: 12, letterSpacing: 2, color: C.steelHi, fontWeight: 700,
              marginBottom: 8, display: "flex", alignItems: "center", gap: 10 }}>
              {line}<span style={{ color: C.steel, fontWeight: 400 }}>· {byLine[line].length}</span>
              <span style={{ flex: 1, height: 1, background: C.line }} />
            </div>
            <div className="hscroll"><div style={{ minWidth: 560, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 18, overflow: "hidden", boxShadow: "0 1px 3px rgba(20,20,50,.04),0 14px 34px -18px rgba(20,30,80,.14)" }}>
              <div className="cond" style={{ display: "grid", gridTemplateColumns: COLS, gap: 12,
                padding: "12px 18px", background: C.panel2, borderBottom: `1px solid ${C.line}`,
                fontSize: 11, letterSpacing: ".05em", color: C.steel, fontWeight: 640 }}>
                <div>Poz.</div><div>Zawodnik</div><div style={{ textAlign: "center" }}>RC</div>
                <div>Forma</div><div>Wyróżnia się</div><div />
              </div>
              {byLine[line].map((p) => {
                const est = p.rc_estimated;
                const tc = est ? C.steel : tierColor(p.rc);
                const seld = sel?.id === p.id;
                const ts = topStrength(p);
                return (
                  <button key={p.id} className="trow" onClick={() => { setSel(p); setView("match"); }}
                    style={{ display: "grid", gridTemplateColumns: COLS, gap: 12, alignItems: "center",
                      width: "100%", textAlign: "left", color: C.bone, cursor: "pointer",
                      background: seld ? C.blueDim : "transparent", border: "none",
                      borderBottom: `1px solid ${C.line}`, borderLeft: `3px solid ${seld ? C.blue : "transparent"}`,
                      padding: "14px 18px 14px 15px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                      <span className="cond" style={{ fontSize: 12, fontWeight: 640, color: "#fff",
                        background: C.blue, borderRadius: 7, padding: "2px 9px" }}>{p.pos}</span>
                      {roleName(p) && (
                        <span className="cond" title="Rola w modelu (RC + koherencja)"
                          style={{ fontSize: 10, fontWeight: 700, color: C.steelHi, background: "transparent",
                            border: `1px solid ${C.line}`, borderRadius: 4, padding: "0px 5px" }}>{roleName(p)}</span>
                      )}
                      {Array.isArray(p.alt_pos) && p.alt_pos.length > 0 && (
                        <span className="cond" title={`Gra też na: ${p.alt_pos.join(", ")} (pozycja alternatywna)`}
                          style={{ fontSize: 10, fontWeight: 700, color: C.steelHi, background: "transparent",
                            border: `1px solid ${C.line}`, borderRadius: 4, padding: "0px 5px", cursor: "help" }}>
                          {p.alt_pos.join("/")}
                        </span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                      <Face name={p.name} src={photoOf(p.name)} size={40} ring={tc} />
                      <span style={{ fontWeight: 580, fontSize: 15.5, letterSpacing: "-.01em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.name}</span>
                    </div>
                    <div style={{ textAlign: "center" }}>
                      {est ? <span className="mono" title="Brak dostatecznych danych — zawodnik nie ma wystarczającej próbki meczowej, więc poziomu nie da się policzyć."
                        style={{ fontSize: 12, color: C.warn, fontWeight: 700, cursor: "help" }}>b.d.</span>
                        : <span className="disp" style={{ fontSize: 26, color: tc }}>{p.rc}</span>}
                      {p.rc_source === "historical" && <div style={{ marginTop: 2 }}><HistBadge p={p} fontSize={8} ml={0} /></div>}
                      {p.rc_source === "other_league" && <div style={{ marginTop: 2 }}><ForecastBadge p={p} fontSize={8} ml={0} /></div>}
                      {p.rc_partial && <div style={{ marginTop: 2 }}><PartialBadge p={p} fontSize={8} ml={0} /></div>}
                    </div>
                    <div style={{ height: 7, background: C.panelHi, borderRadius: 4, overflow: "hidden" }}>
                      <div className="bar" style={{ width: est ? "0%" : `${p.rc}%`, height: "100%", borderRadius: 4,
                        background: est ? C.warn : `linear-gradient(90deg, ${C.rcLo}, ${tierColor(p.rc)})` }} />
                    </div>
                    <div style={{ fontSize: 13.5, color: C.steelHi, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {ts || <span style={{ color: C.steel }}>—</span>}
                    </div>
                    <div style={{ textAlign: "center", color: C.steel, fontSize: 18 }}>›</div>
                  </button>
                );
              })}
            </div></div>
          </div>
          )
        ))}
      </div>
    </div>
  );
}

// Chipy: output bieżącego sezonu (G/A/min z appearances.csv) + sygnał „OKAZJA",
// gdy szczyt wartości kariery (highest_market_value) jest istotnie wyższy niż
// obecna wycena — zawodnik po spadku ceny, potencjalne odbicie. Dane z Kaggle.
function OutputChips({ p, fmt, form = null }) {
  const g = Number(p.goals) || 0, as = Number(p.assists) || 0, mn = Number(p.minutes) || 0;
  const peak = Number(p.peak) || 0, mv = Number(p.mv) || 0;
  const okazja = peak > 0 && mv > 0 && peak >= mv * 1.6 && (peak - mv) >= 1.5;
  const hasOut = mn > 0 || g > 0 || as > 0;
  const fc = form ? (form.pct >= 70 ? C.good : form.pct >= 45 ? C.warn : C.steelHi) : null;
  if (!hasOut && !okazja && !form) return null;
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 5, alignItems: "center" }}>
      {hasOut && (
        <span className="mono" title="Output w bieżącym sezonie: gole · asysty · rozegrane minuty (dane meczowe)."
          style={{ fontSize: 10.5, color: C.steelHi, background: C.panel2, borderRadius: 5, padding: "2px 7px" }}>
          {g}G · {as}A · {mn}′
        </span>
      )}
      {form && (
        <span className="mono"
          title={`Skuteczność: ${form.ga90.toFixed(2)} G+A na 90 min — wyżej niż ${form.pct}% zawodników na tej pozycji (próba ${form.n}). Liczone osobno, NIE wchodzi do RC.`}
          style={{ fontSize: 10.5, color: fc, background: `${fc}1c`, border: `1px solid ${fc}55`,
            borderRadius: 5, padding: "2px 7px", fontWeight: 700 }}>
          forma {form.pct}%
        </span>
      )}
      {okazja && (
        <span className="mono" title={`Szczyt wyceny w karierze ${fmt(peak)}, teraz ${fmt(mv)}. Możliwa okazja — cena po spadku, potencjał odbicia.`}
          style={{ fontSize: 10.5, color: C.good, background: `${C.good}1c`, border: `1px solid ${C.good}55`,
            borderRadius: 5, padding: "2px 7px", fontWeight: 700 }}>
          OKAZJA · szczyt {fmt(peak)}
        </span>
      )}
    </div>
  );
}

function MatchView({ data, photoOf = () => null, sel, setSel, candidates, sortBy, setSortBy, short, toggleShort, shortRows, adjusted, fmt, median, matchPos, setMatchPos,
  filters, applied, setF, applyFilters, resetFilters, filtersDirty, FILTERS_DEFAULT, filtersOpen, setFiltersOpen }) {
  const [openCmp, setOpenCmp] = useState(null);   // id kandydata z rozwiniętym porównaniem
  const [tunerOpen, setTunerOpen] = useState(false);   // panel „dostrój profil" (uwaga #1 Igora)
  const [profW, setProfW] = useState({});              // idx wymiaru -> waga (0..2), brak = 1
  useEffect(() => { setProfW({}); setTunerOpen(false); }, [sel && sel.id]);
  if (!sel) return null;
  // Pozycje, wg których można szukać odpowiednika: podstawowa + alternatywne (alt_pos).
  const searchPositions = [sel.pos, ...((Array.isArray(sel.alt_pos) ? sel.alt_pos : []).filter((x) => x && x !== sel.pos))];
  const activePos = (matchPos && searchPositions.includes(matchPos)) ? matchPos : sel.pos;
  const totalForPos = data.pool.filter((p) => p.pos === activePos).length;
  const activeCount = countActiveFilters(applied, FILTERS_DEFAULT);
  // Etykiety atrybutów dopasowanych do pozycji (z data.json). Wektor profile_pos
  // ma tę samą kolejność. Brak (stare dane) → panele użyją profilu uniwersalnego.
  const posLabels = data.meta && data.meta.style_labels ? data.meta.style_labels[styleKey(sel)] : null;
  const selVec = (Array.isArray(sel.profile_pos) && posLabels && posLabels.length) ? sel.profile_pos : sel.profile;
  const selLabs = (Array.isArray(sel.profile_pos) && posLabels && posLabels.length) ? posLabels : STYLE_LABELS;
  // --- Dostrojenie profilu (uwaga #1 Igora) ---
  const wArr = (Array.isArray(selVec) ? selVec : []).map((_, i) => (profW[i] == null ? 1 : profW[i]));
  const tuned = wArr.some((w) => w !== 1);
  // profile_pos porównujemy tylko w obrębie tej samej grupy stylu (różne grupy = różne atrybuty).
  const alignVec = (p) => (selVec === sel.profile_pos && Array.isArray(p.profile_pos) && styleKey(p) === styleKey(sel) && p.profile_pos.length === selVec.length)
    ? p.profile_pos : (Array.isArray(p.profile) && Array.isArray(selVec) && p.profile.length === selVec.length ? p.profile : null);
  const tunedScore = (p) => wcosStyle(selVec, alignVec(p), wArr);
  const viewCands = tuned
    ? candidates.map((c) => ({ ...c, tw: tunedScore(c.p) }))
        .sort((a, b) => (b.tw == null ? -1 : b.tw) - (a.tw == null ? -1 : a.tw))
    : candidates;
  const resetTuner = () => setProfW({});
  return (
    <div>
      <Lead>Kandydaci z lig europejskich na pozycji <b className="mono" style={{ color: C.redHi }}>{activePos}</b>. Poziom = surowy + handicap ligi. Cena z Transfermarktu. <b>Koherencja</b> odpowiada na pytanie „czy gra TAK SAMO jak nasz zawodnik?" (podobieństwo stylu: sposób podawania, aktywność defensywna, fizyka) — nie mówi, czy jest LEPSZY. Jakość mierzy RC/poziom. Szukamy obu naraz: wysokiej koherencji (wpasuje się w system bez przebudowy) i wysokiego poziomu.</Lead>
      <RcExplainer compact />

      {/* Wybrany zawodnik — twarz + tożsamość (dla kogo szukamy następcy) */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, margin: "16px 0 4px",
        background: `linear-gradient(120deg, ${C.panel}, ${C.ink})`, border: `1px solid ${C.line}`,
        borderRadius: 14, padding: "12px 16px" }}>
        <Face name={sel.name} src={photoOf(sel.name)} size={64}
          ring={sel.rc_estimated ? C.line : tierColor(sel.rc)} />
        <div style={{ minWidth: 0 }}>
          <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.steel }}>SZUKAMY NASTĘPCY DLA</div>
          <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.15 }}>{sel.name}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 3 }}>
            <span className="cond" style={{ fontSize: 12, fontWeight: 800, color: "#fff", background: C.red, borderRadius: 4, padding: "1px 7px" }}>{sel.pos}</span>
            {roleName(sel) && (
              <span className="cond" title="Rola w modelu — na niej liczone są RC i koherencja (dobór KPI wg analityków)"
                style={{ fontSize: 11, fontWeight: 700, color: C.steelHi, background: C.panel2,
                  border: `1px solid ${C.line}`, borderRadius: 4, padding: "1px 6px", cursor: "help" }}>{roleName(sel)}</span>
            )}
            {Array.isArray(sel.alt_pos) && sel.alt_pos.length > 0 && (
              <span className="cond" title={`Gra też na: ${sel.alt_pos.join(", ")} (pozycja alternatywna)`}
                style={{ fontSize: 11, fontWeight: 700, color: C.steelHi, border: `1px solid ${C.line}`,
                  borderRadius: 4, padding: "1px 6px", cursor: "help" }}>{sel.alt_pos.join("/")}</span>
            )}
            {sel.rc_estimated
              ? <span className="mono" title="Brak dostatecznych danych" style={{ fontSize: 11, color: C.warn, fontWeight: 700 }}>b.d.</span>
              : <span className="disp" style={{ fontSize: 20, color: tierColor(sel.rc) }}>{sel.rc}<span style={{ fontSize: 10, color: C.steel }}> RC</span></span>}
            <HistBadge p={sel} fontSize={10} />
            <ForecastBadge p={sel} fontSize={10} ml={2} />
            <PartialBadge p={sel} fontSize={10} ml={2} />
          </div>
          <div style={{ fontSize: 11.5, color: C.steel, marginTop: 4 }}>
            {(Number(sel.age) > 0 ? `${sel.age} lat` : "wiek —")} · wzrost {sel.height ? `${sel.height} cm` : "—"} · noga {footLabel(sel) || "—"} · {sel.contract ? (() => { const m = contractMonthsLeft(sel.contract, data); const lab = m != null ? (m > 0 ? `~${m} mies.` : "ostatnie miesiące") : null; return `kontrakt do ${sel.contract}${lab ? ` (${lab})` : ""}`; })() : "kontrakt —"}
          </div>
        </div>
      </div>

      {/* Wybór pozycji do szukania odpowiednika — gdy zawodnik gra też gdzie indziej
          (alt_pos). Rozwiązuje „Makuch AM, a realnie ST": szukasz bliźniaka dla ST. */}
      {searchPositions.length > 1 && (
        <div style={{ display: "flex", alignItems: "center", gap: 7, margin: "10px 0 2px", flexWrap: "wrap" }}>
          <span className="mono" style={{ fontSize: 10.5, letterSpacing: 1, color: C.steel }}>SZUKAJ JAKO</span>
          {searchPositions.map((ps) => {
            const on = ps === activePos;
            return (
              <button key={ps} onClick={() => setMatchPos && setMatchPos(ps)}
                title={`Znajdź odpowiedników na pozycji ${ps}`}
                style={{ background: on ? C.red : "transparent", color: on ? "#fff" : C.steel,
                  border: `1px solid ${on ? C.red : C.line}`, borderRadius: 8, padding: "5px 11px",
                  cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                {ps}{ps === sel.pos ? " (podstawowa)" : ""}
              </button>
            );
          })}
        </div>
      )}

      <div style={{ display: "flex", gap: 10, margin: "14px 0", flexWrap: "wrap", alignItems: "center" }}>
        <select value={sel.id} onChange={(e) => setSel(data.squad.find((p) => p.id === e.target.value))}
          style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 9,
            padding: "10px 13px", fontSize: 13, fontWeight: 600 }}>
          {data.squad.map((p) => <option key={p.id} value={p.id}>{p.pos} — {p.name}</option>)}
        </select>
        <div style={{ display: "flex", gap: 5, marginLeft: "auto", alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, color: C.steel }}>sortuj</span>
          {[["coherence", "koherencja"], ["level", "poziom"], ["form", "forma"]].map(([k, l]) => (
            <button key={k} onClick={() => setSortBy(k)} style={{ background: sortBy === k ? C.panelHi : "transparent",
              color: sortBy === k ? C.bone : C.steel, border: `1px solid ${sortBy === k ? C.redHi : C.line}`,
              padding: "7px 12px", borderRadius: 8, cursor: "pointer", fontSize: 12, fontWeight: 600 }}>{l}</button>
          ))}
          {(() => {
            const active = sortBy === "price" || sortBy === "price_desc";
            const next = sortBy === "price" ? "price_desc" : "price";
            const arrow = sortBy === "price_desc" ? " ↓" : sortBy === "price" ? " ↑" : " ↑";
            return (
              <button onClick={() => setSortBy(next)}
                title={sortBy === "price" ? "Od najtańszego — kliknij, by odwrócić" : sortBy === "price_desc" ? "Od najdroższego — kliknij, by odwrócić" : "Sortuj po cenie"}
                style={{ background: active ? C.panelHi : "transparent",
                  color: active ? C.bone : C.steel, border: `1px solid ${active ? C.redHi : C.line}`,
                  padding: "7px 12px", borderRadius: 8, cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
                cena<span className="mono" style={{ marginLeft: 3 }}>{arrow}</span>
              </button>
            );
          })()}
        </div>
      </div>

      {Array.isArray(selVec) && selVec.length > 0 && selLabs.length === selVec.length && (
        <div style={{ margin: "4px 0 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button onClick={() => setTunerOpen((o) => !o)}
              title="Ręcznie przeważ cechy profilu — lista odpowiedników przeliczy styl (nie zmienia RC)"
              style={{ background: tuned ? C.blueDim : "transparent", color: tuned ? C.blue : C.steelHi,
                border: `1px solid ${tuned ? C.blue : C.line}`, borderRadius: 9, padding: "7px 13px",
                fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
              🎛 Dostrój profil{tuned ? ` · ${wArr.filter((w) => w !== 1).length} zmian` : ""} {tunerOpen ? "▲" : "▼"}
            </button>
            {tuned && (
              <button onClick={resetTuner} style={{ background: "transparent", color: C.steel,
                border: `1px solid ${C.line}`, borderRadius: 8, padding: "6px 11px", fontSize: 11.5, cursor: "pointer" }}>
                Reset
              </button>
            )}
            {tuned && <span style={{ fontSize: 11, color: C.blue }}>lista odpowiedników posortowana wg dostrojonego stylu</span>}
          </div>
          {tunerOpen && (
            <div style={{ marginTop: 10, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
              padding: "14px 16px" }}>
              <div style={{ fontSize: 11.5, color: C.steel, marginBottom: 12 }}>
                Przeważ cechy istotniejsze w tym przypadku (np. gdy trener zmienił styl gry i szukasz zawodnika o trochę innym profilu). 1.0 = jak w modelu, 0 = pomiń cechę, 2.0 = podwójna waga. Zmienia tylko ranking stylu, nie RC.
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: "10px 22px",
                maxHeight: 320, overflowY: "auto" }}>
                {selLabs.map((lab, i) => {
                  const w = wArr[i];
                  return (
                    <label key={i} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5 }}>
                      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                        color: w === 1 ? C.steelHi : (w > 1 ? C.good : C.bad) }} title={attrTitle(lab) ? `${lab} — ${attrTitle(lab)}` : lab}>{lab}</span>
                      <input type="range" min={0} max={2} step={0.1} value={w}
                        onChange={(e) => { const v = +e.target.value; setProfW((m) => ({ ...m, [i]: v })); }}
                        style={{ width: 96 }} />
                      <span className="mono" style={{ width: 30, textAlign: "right", fontWeight: 700,
                        color: w === 1 ? C.steel : (w > 1 ? C.good : C.bad) }}>{w.toFixed(1)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <SectionLabel>{`W czym ${sel.name} jest mocny`}</SectionLabel>
      {(() => {
        const tb = topBottomAttr(selVec, selLabs);
        if (!tb || (!tb.top && !tb.bottom)) return null;
        return (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, margin: "0 0 10px" }}>
            {tb.top && <span style={{ fontSize: 12, fontWeight: 600, color: C.good, background: C.panel,
              border: `1px solid ${C.line}`, borderRadius: 999, padding: "4px 12px" }}>
              ▲ Najmocniej: {tb.top.label}</span>}
            {tb.bottom && <span style={{ fontSize: 12, fontWeight: 600, color: C.bad, background: C.panel,
              border: `1px solid ${C.line}`, borderRadius: 999, padding: "4px 12px" }}>
              ▼ Najsłabiej: {tb.bottom.label}</span>}
            <span style={{ fontSize: 10.5, color: C.steel, alignSelf: "center" }}>wg danych modelu</span>
          </div>
        );
      })()}
      <StrengthsPanel profile={selVec} labels={selLabs} name={sel.name} />
      <CoachExpectation playerId={sel.id} playerName={sel.name} />

      <FilterPanel {...{ data, filters, setF, applyFilters, resetFilters, filtersDirty, FILTERS_DEFAULT,
        filtersOpen, setFiltersOpen, activeCount, shown: candidates.length, total: totalForPos }} />

      {candidates.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, marginBottom: 18 }}>
          <Kpi l="Kandydatów" v={candidates.length} />
          {(() => { const mvs = candidates.map((c) => Number(c.p.mv) || 0).filter((v) => v > 0);
            return <>
              <Kpi l="Najtańszy" v={mvs.length ? fmt(Math.min(...mvs)) : "—"} c={C.good} />
              <Kpi l="Mediana (TM)" v={mvs.length ? fmt(median(mvs)) : "—"} c={C.proxy} />
            </>; })()}
          <Kpi l="Najlepsza koh." v={`${Math.round(Math.max(...candidates.map((c) => c.m.coherence)))}%`} c={C.redHi} />
        </div>
      )}

      {candidates.length > 0 && (
        <Top5Panel candidates={candidates} sel={sel} short={short} toggleShort={toggleShort} fmt={fmt} />
      )}

      {candidates.length === 0 && (
        <Empty>
          {activeCount > 0 ? (
            <>Żaden kandydat na pozycji <b className="mono">{activePos}</b> nie spełnia ustawionych filtrów
            {totalForPos > 0 ? <> (w puli jest ich {totalForPos})</> : null}.{" "}
            <button onClick={resetFilters}
              style={{ background: "none", border: "none", color: C.redHi, cursor: "pointer",
                fontSize: 13.5, textDecoration: "underline", padding: 0 }}>Wyczyść filtry</button></>
          ) : (
            <>Brak kandydatów na pozycji <b className="mono">{activePos}</b> w obecnej puli.</>
          )}
        </Empty>
      )}

      <div className="hscroll"><div style={{ display: "grid", gap: 9, minWidth: 680 }}>
        {viewCands.map(({ p, m, price, form, tw, heightDelta }) => {
          const a = adjusted(p);
          const open = openCmp === p.id;
          const hGap = heightDelta != null && Math.abs(heightDelta) >= 6;   // istotna różnica wzrostu
          const cs = (tuned && tw != null) ? tw : m.coherence;   // dostrojony styl lub koherencja modelu
          return (
           <div key={p.id} style={{ background: C.panel, border: `1px solid ${open ? `${C.redHi}88` : C.line}`,
             borderRadius: 12, overflow: "hidden" }}>
            <div className="rowh" style={{ padding: "15px 18px", display: "grid",
              gridTemplateColumns: "1.5fr 0.9fr 1fr 1fr auto", gap: 16, alignItems: "center" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap", rowGap: 3 }}>
                  <Crest id={data.meta && data.meta.ekstra_crests && p.team_now ? data.meta.ekstra_crests[p.team_now] : null} size={18} />
                  <span style={{ fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name && p.name !== "?" ? p.name : p.lg}</span>
                  <GradeBadge p={p} /><CurMin p={p} /><ClubNow p={p} />
                </div>
                <div style={{ fontSize: 11, color: C.steel, marginTop: 2 }}>{p.lg} · {p.pos}{p.side ? `·${p.side}` : ""}{roleName(p) ? ` · ${roleName(p)}` : ""} · {p.age} lat · do {p.contract}{p.height ? <>{" · "}<span style={{ color: hGap ? C.warn : C.steel }} title={heightDelta != null ? `Różnica wzrostu vs ${sel.name}: ${heightDelta > 0 ? "+" : ""}${heightDelta} cm` : undefined}>{p.height} cm{heightDelta != null && heightDelta !== 0 ? ` (${heightDelta > 0 ? "+" : ""}${heightDelta})` : ""}</span></> : ""}{footLabel(p) ? ` · noga ${footLabel(p)}` : ""}</div>
                {p.name && p.name !== "?" && (
                  <a href={tmLink(p)} target="_blank" rel="noopener noreferrer"
                    style={{ fontSize: 10.5, color: C.steelHi, textDecoration: "none", marginTop: 3, display: "inline-block" }}>
                    Transfermarkt ↗
                  </a>
                )}
                <OutputChips p={p} fmt={fmt} form={form} />
              </div>
              <div>
                <div className="disp" style={{ fontSize: 26, lineHeight: 0.9,
                  display: "flex", alignItems: "flex-start", gap: 2 }}>
                  {p.level_estimated ? (
                    <span className="mono" title="Brak dostatecznych danych — brak wystarczającej próbki meczowej, poziomu nie da się policzyć."
                      style={{ fontSize: 13, color: C.warn, cursor: "help", fontWeight: 700 }}>b.d.</span>
                  ) : m.level}
                </div>
                <div style={{ fontSize: 10, color: C.steel }}>poziom</div>
              </div>
              <div>
                <div style={{ fontSize: 11.5, color: C.steel, marginBottom: 5 }}>
                  {tuned && tw != null ? <span style={{ color: C.blue }}>styl (dostrojony)</span>
                    : <>koherencja{m.ref ? <span style={{ color: C.steelHi }}> · {m.ref}</span> : ""}</>}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <div style={{ flex: 1, height: 5, background: C.panel2, borderRadius: 3, overflow: "hidden" }}>
                    <div className="bar" style={{ width: `${cs}%`, height: "100%",
                      background: cs > 70 ? C.good : cs > 45 ? C.warn : C.bad }} />
                  </div>
                  <span className="mono" style={{ fontSize: 11, fontWeight: 700,
                    color: cs > 70 ? C.good : cs > 45 ? C.warn : C.bad }}>{Math.round(cs)}%</span>
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                {Number(p.mv) > 0 ? (
                  <>
                    <div className="disp" style={{ fontSize: 22, color: mvStale(p.mv_src) ? C.steelHi : C.proxy, lineHeight: 0.9 }}
                      title={mvStale(p.mv_src) ? STALE_MV_TITLE : undefined}>{mvStale(p.mv_src) ? "≈" : ""}{fmt(Number(p.mv))}</div>
                    <div style={{ fontSize: 10, color: mvStale(p.mv_src) ? C.warn : C.steel }}>{mvSrcLabel(p.mv_src)}</div>
                  </>
                ) : (
                  <>
                    <div style={{ fontSize: 12.5, color: C.steel, lineHeight: 1.2 }}>brak wyceny</div>
                    <div style={{ fontSize: 10, color: C.steel, opacity: 0.7 }}>brak w Transfermarkt</div>
                  </>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button onClick={() => setOpenCmp(open ? null : p.id)} title="W czym lepszy/słabszy od naszego zawodnika"
                  style={{ background: open ? C.panelHi : "transparent", color: open ? C.bone : C.steelHi,
                    border: `1px solid ${open ? C.redHi : C.line}`, borderRadius: 9, height: 38, padding: "0 11px",
                    cursor: "pointer", fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>
                  vs {surnameU(sel.name)}
                </button>
                <button onClick={() => toggleShort(p)} title="Lista obserwowanych"
                  style={{ background: short.includes(p.id) ? C.red : "transparent",
                    color: short.includes(p.id) ? "#fff" : C.steel, border: `1px solid ${short.includes(p.id) ? C.red : C.line}`,
                    borderRadius: 9, width: 38, height: 38, cursor: "pointer", fontSize: 17 }}>
                  {short.includes(p.id) ? "★" : "☆"}
                </button>
              </div>
            </div>
            {open && <ComparePanel sel={sel} cand={p} labels={posLabels} />}
           </div>
          );
        })}
      </div></div>

      {shortRows.length > 0 && (
        <div style={{ marginTop: 20, background: `linear-gradient(120deg, ${C.panel}, ${C.ink})`,
          border: `1px solid ${C.red}`, borderRadius: 14, padding: "18px 20px" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
            <span className="disp" style={{ fontSize: 17, color: C.redHi }}>★ LISTA OBSERWOWANYCH</span>
            <span className="mono" style={{ fontSize: 12, color: C.steel }}>{shortRows.length} zawodn.</span>
            <span style={{ marginLeft: "auto", fontSize: 12, color: C.steel }}>
              łączna wartość (TM) <b className="disp" style={{ fontSize: 20, color: C.proxy }}>
                {fmt(shortRows.reduce((s, c) => s + (Number(c.p.mv) || 0), 0))}</b>
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {shortRows.map((c) => (
              <span key={c.p.id} style={{ fontSize: 12, background: C.panel2, border: `1px solid ${C.line}`,
                borderRadius: 8, padding: "6px 11px" }}>
                {c.p.name && c.p.name !== "?" ? c.p.name : c.p.lg} · <b style={{ color: C.proxy }}>{Number(c.p.mv) > 0 ? fmt(Number(c.p.mv)) : "—"}</b>
              </span>
            ))}
          </div>
        </div>
      )}

      <Note>Cena = oficjalna wartość rynkowa z <b>Transfermarktu</b> (przez Scoutastic). Wartości oznaczone <b>≈ (wyc. archiwalna)</b> pochodzą z zapasowego, starszego zrzutu (Kaggle) — dla lig spoza zasięgu Scoutastica — i mogą być nieaktualne (np. z poprzedniego sezonu); traktuj je orientacyjnie. „brak wyceny" = zawodnika nie ma w żadnym źródle (pokrycie Transfermarktu rośnie z każdym odświeżeniem). Wzrost ze StatsBomb; noga z Transfermarktu, gdy dostępna.</Note>
    </div>
  );
}

function SearchView({ data, query, setQuery, searchResults, short, toggleShort, fmt }) {
  const cohColor = (v) => (v > 70 ? C.good : v > 45 ? C.warn : C.bad);
  const [roleF, setRoleF] = useState("");
  const [sideF, setSideF] = useState("");   // "" dowolna · L lewy · C środek · P prawy (np. LCB/RCB)
  const crestId = (p) => (data.meta && data.meta.ekstra_crests && p.team_now ? data.meta.ekstra_crests[p.team_now] : null);
  const sideOk = (p) => !sideF || (sideF === "C" ? !(p.side) : (p.side || "") === sideF);
  const shown = (searchResults || []).filter((p) => (!roleF || roleKey(p) === roleF) && sideOk(p));
  return (
    <div>
      <Lead>Wyszukaj dowolnego zawodnika po nazwisku — w całej puli, niezależnie od pozycji. Poziom i koherencja pochodzą z modelu; „Transfermarkt" otwiera profil.</Lead>
      <div style={{ display: "flex", gap: 10, margin: "18px 0 10px", alignItems: "center", flexWrap: "wrap" }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} autoFocus
          placeholder="Wpisz nazwisko zawodnika…"
          style={{ flex: "1 1 320px", background: C.panel, color: C.bone, border: `1px solid ${C.line}`,
            borderRadius: 9, padding: "11px 14px", fontSize: 14 }} />
        {query && (
          <button onClick={() => setQuery("")}
            style={{ background: "transparent", color: C.steel, border: `1px solid ${C.line}`,
              borderRadius: 8, padding: "9px 14px", cursor: "pointer", fontSize: 12 }}>Wyczyść</button>
        )}
      </div>
      {/* Filtr po roli modelu */}
      <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <span className="mono" style={{ fontSize: 10.5, letterSpacing: 1, color: C.steel, marginRight: 2 }}>ROLA</span>
        {["", ...OPP_ROLE_ORDER].map((r) => {
          const on = roleF === r;
          return (
            <button key={r || "all"} onClick={() => setRoleF(r)}
              style={{ background: on ? C.red : "transparent", color: on ? "#fff" : C.steel,
                border: `1px solid ${on ? C.red : C.line}`, borderRadius: 8, padding: "5px 10px",
                cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
              {r ? (ROLE_LABEL[r] || r) : "wszystkie"}</button>
          );
        })}
      </div>
      {/* Filtr strony boiska — rozwiązuje „LCB vs RCB": grupa pozycji zostaje jedna
          (np. CB), a tu wybierasz lewą/prawą/środek. */}
      <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <span className="mono" style={{ fontSize: 10.5, letterSpacing: 1, color: C.steel, marginRight: 2 }}>STRONA</span>
        {[["", "dowolna"], ["L", "lewa"], ["C", "środek"], ["P", "prawa"]].map(([v, lab]) => {
          const on = sideF === v;
          return (
            <button key={v || "any"} onClick={() => setSideF(v)}
              style={{ background: on ? C.red : "transparent", color: on ? "#fff" : C.steel,
                border: `1px solid ${on ? C.red : C.line}`, borderRadius: 8, padding: "5px 10px",
                cursor: "pointer", fontSize: 12, fontWeight: 600 }}>{lab}</button>
          );
        })}
      </div>

      {!query.trim() && <Empty>Zacznij pisać, by wyszukać zawodnika po nazwisku.</Empty>}
      {query.trim() && searchResults && shown.length === 0 && (
        <Empty>Brak zawodnika „{query}"{roleF ? ` w roli ${ROLE_LABEL[roleF] || roleF}` : ""}{sideF ? ` (strona: ${{ L: "lewa", C: "środek", P: "prawa" }[sideF]})` : ""} w puli {data.pool.length} kandydatów.</Empty>
      )}

      {shown.length > 0 && (
        <>
          <div className="mono" style={{ fontSize: 11, color: C.steel, marginBottom: 10 }}>
            {shown.length}{searchResults && searchResults.length === 60 ? "+" : ""} wynik(ów)
          </div>
          <div className="hscroll"><div style={{ display: "grid", gap: 9, minWidth: 640 }}>
            {shown.map((p) => (
              <div key={p.id} className="rowh" style={{ background: C.panel, border: `1px solid ${C.line}`,
                borderRadius: 12, padding: "14px 18px", display: "grid",
                gridTemplateColumns: "1.6fr 0.7fr 1fr 1fr auto", gap: 14, alignItems: "center" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap", rowGap: 3 }}>
                    <Crest id={crestId(p)} size={18} />
                    <span style={{ fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span><GradeBadge p={p} /><CurMin p={p} /><ClubNow p={p} />
                  </div>
                  <div style={{ fontSize: 11, color: C.steel, marginTop: 2 }}>{p.lg} · {p.pos}{p.side ? `·${p.side}` : ""}{roleName(p) ? ` · ${roleName(p)}` : ""} · {p.age} lat · do {p.contract}{p.height ? ` · ${p.height} cm` : ""}{footLabel(p) ? ` · noga ${footLabel(p)}` : ""}</div>
                  <a href={tmLink(p)} target="_blank" rel="noopener noreferrer"
                    style={{ fontSize: 10.5, color: C.steelHi, textDecoration: "none", marginTop: 3, display: "inline-block" }}>Transfermarkt ↗</a>
                </div>
                <div>
                  <div className="disp" style={{ fontSize: 24, lineHeight: 0.9, display: "flex", gap: 2 }}>
                    {p.level_estimated ? (
                      <span className="mono" title="Brak dostatecznych danych — brak wystarczającej próbki meczowej, poziomu nie da się policzyć."
                        style={{ fontSize: 12, color: C.warn, cursor: "help", fontWeight: 700 }}>b.d.</span>
                    ) : p.raw}
                  </div>
                  <div style={{ fontSize: 10, color: C.steel }}>poziom</div>
                </div>
                <div>
                  <div style={{ fontSize: 11.5, color: C.steel, marginBottom: 5 }}>
                    koherencja{p.coherence_ref ? <span style={{ color: C.steelHi }}> · {p.coherence_ref}</span> : ""}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <div style={{ flex: 1, height: 5, background: C.panel2, borderRadius: 3, overflow: "hidden" }}>
                      <div style={{ width: `${p.coherence || 0}%`, height: "100%", background: cohColor(p.coherence || 0) }} />
                    </div>
                    <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: cohColor(p.coherence || 0) }}>{Math.round(p.coherence || 0)}%</span>
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  {Number(p.mv) > 0
                    ? <div className="disp" style={{ fontSize: 20, color: C.proxy }}>{fmt(Number(p.mv))}</div>
                    : <div style={{ fontSize: 12, color: C.steel }}>brak wyceny</div>}
                  <div style={{ fontSize: 10, color: C.steel }}>wartość rynkowa</div>
                </div>
                <button onClick={() => toggleShort(p)} title="Lista obserwowanych"
                  style={{ background: short.includes(p.id) ? C.red : "transparent",
                    color: short.includes(p.id) ? "#fff" : C.steel, border: `1px solid ${short.includes(p.id) ? C.red : C.line}`,
                    borderRadius: 9, width: 38, height: 38, cursor: "pointer", fontSize: 17 }}>
                  {short.includes(p.id) ? "★" : "☆"}
                </button>
              </div>
            ))}
          </div></div>
        </>
      )}
    </div>
  );
}

// ============================ RAPORT / EKSPORT PDF ============================
// Drukowalny raport skautingowy. Źródło: watchlista (obserwowani + do sprawdzenia)
// albo TOP per pozycja z puli. „Zapisz jako PDF" = window.print() + CSS @media print
// (czysty, zaznaczalny tekst, bez zależności). Układ jasny (na biały papier).
const RP_POS = ["GK", "CB", "WB", "DM", "CM", "AM", "WM", "W", "ST"];
function ReportView({ data, wl, fmt }) {
  const [source, setSource] = useState("watch");
  const [topN, setTopN] = useState(3);
  const lgIdx = useMemo(() => Object.fromEntries((data.leagues || []).map((l) => [l.lg, l])), [data]);
  const byId = useMemo(() => {
    const m = {}; for (const p of data.pool || []) m[p.id] = p; for (const s of data.squad || []) m[s.id] = s; return m;
  }, [data]);
  const today = (data.meta && data.meta.generated) || "";

  // Wiersze raportu, pogrupowane wg pozycji.
  const sections = useMemo(() => {
    const grp = {};
    if (source === "watch") {
      for (const id of Object.keys(wl)) {
        const e = wl[id]; if (e.s === "odrzucony") continue;
        const live = byId[id];
        const pos = (live && live.pos) || e.pos || "—";
        const rc = live ? (typeof live.raw === "number" ? Math.round(adjLevel(live, lgIdx)) : live.rc) : null;
        const coh = live && typeof live.coherence === "number" ? Math.round(live.coherence) : null;
        (grp[pos] = grp[pos] || []).push({
          name: e.nm || id, pos, lg: (live && live.lg) || e.lg || "", age: live && live.age,
          rc, coh, mv: Number((live && live.mv) || e.mv) || 0, note: e.n || "",
          status: e.s, ref: live && live.coherence_ref,
        });
      }
    } else {
      const byPos = {};
      for (const p of data.pool || []) {
        if (!p.pos || typeof p.raw !== "number") continue;
        (byPos[p.pos] = byPos[p.pos] || []).push(p);
      }
      for (const pos of Object.keys(byPos)) {
        const top = byPos[pos].map((p) => ({ p, adj: adjLevel(p, lgIdx) }))
          .sort((a, b) => b.adj - a.adj).slice(0, topN);
        grp[pos] = top.map(({ p, adj }) => ({
          name: p.name, pos, lg: p.lg, age: p.age, rc: Math.round(adj),
          coh: typeof p.coherence === "number" ? Math.round(p.coherence) : null,
          mv: Number(p.mv) || 0, note: "", ref: p.coherence_ref,
        }));
      }
    }
    return RP_POS.filter((pos) => grp[pos] && grp[pos].length).map((pos) => ({ pos, rows: grp[pos] }));
  }, [source, topN, wl, data, byId, lgIdx]);

  const total = sections.reduce((s, x) => s + x.rows.length, 0);

  return (
    <div>
      {/* Pasek narzędzi — NIE drukuje się */}
      <div className="noprint" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 6 }}>
          {[["watch", "Z watchlisty"], ["top", "TOP per pozycja"]].map(([k, lab]) => (
            <button key={k} onClick={() => setSource(k)}
              style={{ background: source === k ? C.red : "transparent", color: source === k ? "#fff" : C.steelHi,
                border: `1px solid ${source === k ? C.red : C.line}`, borderRadius: 9, padding: "8px 14px", fontSize: 13, cursor: "pointer", fontWeight: 600 }}>
              {lab}
            </button>
          ))}
        </div>
        {source === "top" && (
          <label className="mono" style={{ fontSize: 12, color: C.steel, display: "flex", alignItems: "center", gap: 7 }}>
            TOP
            <select value={topN} onChange={(e) => setTopN(Number(e.target.value))}
              style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 7, padding: "5px 8px" }}>
              {[3, 5, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            per pozycja
          </label>
        )}
        <button onClick={() => window.print()}
          style={{ marginLeft: "auto", background: C.red, color: "#fff", border: "none", borderRadius: 9,
            padding: "9px 18px", fontSize: 13.5, cursor: "pointer", fontWeight: 700 }}>
          ⭳ Zapisz jako PDF
        </button>
      </div>
      <div className="noprint" style={{ fontSize: 12, color: C.steel, marginBottom: 14 }}>
        Podgląd raportu (jasny — pod druk). „Zapisz jako PDF" otwiera okno drukowania — wybierz „Zapisz jako PDF" jako drukarkę. {source === "watch" && "Bierze obserwowanych i do sprawdzenia z watchlisty (bez odrzuconych)."}
      </div>

      {/* DOKUMENT (drukowalny) */}
      <div className="report-print" style={{ background: "#fff", color: "#111", borderRadius: 8, padding: "28px 30px", maxWidth: 900 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: "2px solid #E4022B", paddingBottom: 12, marginBottom: 18 }}>
          <div>
            <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: ".01em" }}>Raków Częstochowa — raport skautingowy</div>
            <div className="rp-muted" style={{ fontSize: 12.5, marginTop: 3 }}>
              {source === "watch" ? "Lista obserwowanych (watchlista)" : `TOP ${topN} kandydatów per pozycja`} · {total} zawodników{today ? ` · dane: ${today}` : ""}
            </div>
          </div>
          <div style={{ fontSize: 11, color: "#E4022B", fontWeight: 800, letterSpacing: 1 }}>RAKÓW SCOUT</div>
        </div>

        {total === 0 && (
          <div className="rp-muted" style={{ fontSize: 13 }}>
            {source === "watch" ? "Watchlista jest pusta — oznacz zawodników gwiazdką, żeby weszli do raportu." : "Brak kandydatów w puli."}
          </div>
        )}

        {sections.map(({ pos, rows }) => (
          <div key={pos} className="rp-section" style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: "#E4022B", borderBottom: "1px solid #eee", paddingBottom: 4, marginBottom: 8 }}>
              {POS_LABEL[pos] || pos} <span style={{ color: "#999", fontWeight: 600 }}>· {rows.length}</span>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ color: "#666", textAlign: "left", fontSize: 10.5, textTransform: "uppercase", letterSpacing: ".04em" }}>
                  <th style={{ padding: "3px 6px" }}>Zawodnik</th><th style={{ padding: "3px 6px" }}>Liga</th>
                  <th style={{ padding: "3px 6px" }}>Wiek</th><th style={{ padding: "3px 6px" }}>RC</th>
                  <th style={{ padding: "3px 6px" }}>Koh.</th><th style={{ padding: "3px 6px" }}>Wycena</th>
                  {source === "watch" && <th style={{ padding: "3px 6px" }}>Notatka</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} style={{ borderTop: "1px solid #f0f0f0" }}>
                    <td style={{ padding: "4px 6px", fontWeight: 600 }}>
                      {r.name}{r.status === "sprawdzic" ? <span className="rp-muted" style={{ fontWeight: 400 }}> (do sprawdzenia)</span> : ""}
                    </td>
                    <td className="rp-muted" style={{ padding: "4px 6px" }}>{r.lg}</td>
                    <td className="rp-muted" style={{ padding: "4px 6px" }}>{r.age || "—"}</td>
                    <td style={{ padding: "4px 6px", fontWeight: 700 }}>{r.rc != null ? r.rc : "—"}</td>
                    <td style={{ padding: "4px 6px" }}>{r.coh != null ? `${r.coh}%` : "—"}</td>
                    <td style={{ padding: "4px 6px" }}>{r.mv > 0 ? fmt(r.mv) : "—"}</td>
                    {source === "watch" && <td className="rp-muted" style={{ padding: "4px 6px", fontStyle: r.note ? "normal" : "italic" }}>{r.note || "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

        <div className="rp-muted" style={{ fontSize: 10, marginTop: 18, borderTop: "1px solid #eee", paddingTop: 8 }}>
          RC = poziom skorygowany o handicap ligi (percentyl vs Ekstraklasa). Koh. = dopasowanie stylu do zawodnika Rakowa{sections[0] && sections[0].rows[0] && sections[0].rows[0].ref ? "" : ""}. Wycena = wartość rynkowa (Transfermarkt/Scoutastic). Raport generowany z narzędzia skautingowego Rakowa.
        </div>
      </div>
    </div>
  );
}

// ============================ WATCHLISTA — WIDOK ============================
const WATCH_COL = { obserwowany: "#E4022B", sprawdzic: "#E8A13A", odrzucony: "#7C90B0" };
function WatchlistView({ data, wl, setStatus, setNote, setSel, setView, fmt }) {
  // Indeks żywych danych (pula + skład) do odświeżenia RC/koherencji.
  const byId = useMemo(() => {
    const m = {};
    for (const p of data.pool || []) m[p.id] = p;
    for (const s of data.squad || []) m[s.id] = s;
    return m;
  }, [data]);
  const ids = Object.keys(wl);
  const entries = ids.map((id) => ({ id, ...wl[id], live: byId[id] || null }))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const order = ["obserwowany", "sprawdzic", "odrzucony"];
  const groups = order.map((st) => ({ st, items: entries.filter((e) => e.s === st) }));
  const jump = (e) => {
    if (!e.live) return;
    const cand = data.pool.find((p) => p.id === e.id);
    if (cand) { setSel(cand); setView("match"); }
  };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
        <Lead>Twoja lista obserwowanych — zapisywana lokalnie w tej przeglądarce (nie współdzielona między osobami). Gwiazdką w „Odpowiednikach", „Okazjach" i „Szukaj" dodajesz zawodnika; tu zmieniasz status i dopisujesz notatki. RC i koherencja odświeżają się z aktualnych danych.</Lead>
        {Object.keys(wl).length > 0 && (
          <button onClick={() => setView("raport")}
            style={{ flexShrink: 0, background: "transparent", color: C.redHi, border: `1px solid ${C.red}66`,
              borderRadius: 9, padding: "8px 14px", fontSize: 13, cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" }}>
            ⭳ Eksportuj do PDF
          </button>
        )}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, margin: "16px 0 8px" }}>
        {order.map((st) => (
          <Kpi key={st} l={WATCH_STATUSES[st].label} v={groups.find((g) => g.st === st).items.length}
            c={groups.find((g) => g.st === st).items.length ? WATCH_COL[st] : C.steel} />
        ))}
      </div>

      {ids.length === 0 && <Empty>Watchlista jest pusta. Oznacz zawodników gwiazdką ☆ w Odpowiednikach / Okazjach / Szukaj — pojawią się tutaj.</Empty>}

      {groups.map(({ st, items }) => items.length > 0 && (
        <div key={st}>
          <SectionLabel>{WATCH_STATUSES[st].label} · {items.length}</SectionLabel>
          <div style={{ display: "grid", gap: 9 }}>
            {items.map((e) => {
              const rc = e.live ? (typeof e.live.raw === "number" ? Math.round(e.live.raw) : e.live.rc) : null;
              const coh = e.live && typeof e.live.coherence === "number" ? Math.round(e.live.coherence) : null;
              const mv = Number((e.live && e.live.mv) || e.mv) || 0;
              return (
                <div key={e.id} style={{ background: C.panel, border: `1px solid ${WATCH_COL[st]}44`, borderRadius: 12, padding: "13px 16px" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 14, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 14.5, fontWeight: 600, color: C.bone }}>{e.nm || e.id}</span>
                        {e.pos && <span className="mono" style={{ fontSize: 10.5, color: C.redHi, fontWeight: 700 }}>{e.pos}</span>}
                        {e.lg && <span style={{ fontSize: 11, color: C.steel }}>{e.lg}</span>}
                        {!e.live && <span className="mono" style={{ fontSize: 10.5, color: C.warn }}>poza pulą</span>}
                      </div>
                      <div className="mono" style={{ display: "flex", gap: 14, marginTop: 6, fontSize: 11.5, color: C.steel }}>
                        {rc != null && <span>RC <b style={{ color: C.bone }}>{rc}</b></span>}
                        {coh != null && <span>koh. <b style={{ color: C.bone }}>{coh}%</b></span>}
                        {mv > 0 && <span>{fmt(mv)}</span>}
                      </div>
                      <textarea value={e.n || ""} onChange={(ev) => setNote(e.id, ev.target.value)}
                        placeholder="Notatka skauta…" rows={2}
                        style={{ width: "100%", marginTop: 9, background: C.ink, color: C.bone,
                          border: `1px solid ${C.line}`, borderRadius: 8, padding: "7px 10px",
                          fontSize: 12.5, fontFamily: "inherit", resize: "vertical" }} />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
                      <div style={{ display: "flex", gap: 5 }}>
                        {order.map((s2) => (
                          <button key={s2} onClick={() => setStatus({ id: e.id, name: e.nm, pos: e.pos, lg: e.lg, mv }, s2)}
                            title={WATCH_STATUSES[s2].label}
                            style={{ background: e.s === s2 ? WATCH_COL[s2] : "transparent",
                              color: e.s === s2 ? "#fff" : C.steel, border: `1px solid ${e.s === s2 ? WATCH_COL[s2] : C.line}`,
                              borderRadius: 8, padding: "5px 9px", fontSize: 12, cursor: "pointer", fontWeight: 700 }}>
                            {WATCH_STATUSES[s2].icon}
                          </button>
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: 5 }}>
                        {e.live && (
                          <button onClick={() => jump(e)} style={{ flex: 1, background: "transparent", color: C.redHi,
                            border: `1px solid ${C.red}66`, borderRadius: 8, padding: "5px 9px", fontSize: 11.5, cursor: "pointer", fontWeight: 600 }}>
                            Odpowiednicy →
                          </button>
                        )}
                        <button onClick={() => setStatus({ id: e.id }, null)} title="Usuń z watchlisty"
                          style={{ background: "transparent", color: C.steel, border: `1px solid ${C.line}`,
                            borderRadius: 8, padding: "5px 10px", fontSize: 11.5, cursor: "pointer" }}>
                          Usuń
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <Note>Dane zapisane lokalnie w przeglądarce (klucz <span className="mono">{WATCH_KEY}</span>) — nie synchronizują się między osobami ani urządzeniami. Gdy dopniemy backend, przeniesiemy je do wersji współdzielonej bez utraty notatek. „poza pulą" = zawodnik wypadł z bieżących danych (np. za mało minut po odświeżeniu) — notatka zostaje, RC/koherencji chwilowo brak.</Note>
    </div>
  );
}

function ShadowView({ data, photoOf = () => null, fmt, estimatePrice, matchScore = () => null, adjusted = () => ({ adj: 0 }), filters = {}, setSel, setView, oppTeam = "", setOppTeam = () => {}, short = [] }) {
  const squad = data.squad, pool = data.pool;
  // --- Pod przeciwnika (współdzielone z modułem „Przeciwnik") ---
  const BASE = "Ekstraklasa (PL)";
  const labelsFor = (line) => (data.meta && data.meta.style_labels ? data.meta.style_labels[line] : null);
  const useNow = useMemo(() => pool.some((p) => p.lg === BASE && p.team_now), [pool]);
  const teamOf = (p) => (useNow ? p.team_now : p.team);
  const isRakow = (t) => /^\s*rak[oó]w\b/i.test(t || "");
  const oppTeams = useMemo(() => {
    const s = new Set();
    pool.forEach((p) => { const t = teamOf(p); if (p.lg === BASE && t && !isRakow(t)) s.add(t); });
    const crests = (data.meta && data.meta.ekstra_crests) || {};
    Object.keys(crests).forEach((t) => { if (t && !isRakow(t)) s.add(t); });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [pool, useNow, data]);
  const oppPlayers = useMemo(() => (oppTeam ? pool.filter((p) => p.lg === BASE && teamOf(p) === oppTeam) : []), [pool, oppTeam, useNow]);
  const oppAn = useMemo(() => (oppPlayers.length ? computeTeamProfile(oppPlayers, labelsFor) : null), [oppPlayers]);
  const leagueCtx = useMemo(() => computeLeagueRoleRC(pool.filter((p) => p.lg === BASE), teamOf), [pool, useNow]);
  const oppRec = useMemo(() => computeOpponentRecommendations(squad, oppAn, labelsFor, leagueCtx), [squad, oppAn, leagueCtx]);
  const roleRec = (p) => (oppRec && p ? oppRec.byOurRole[roleKey(p)] : null);
  const recTint = (r) => (!r ? C.steel : r.kind === "atak" ? C.good : r.kind === "uwaga" ? C.warn : C.steel);
  const crestOf = (t) => (data.meta && data.meta.ekstra_crests ? data.meta.ekstra_crests[t] : null);
  // Domyślna jedenastka wg sztabu (12.2026): Makuch–Emreli–Pieńko; Otieno–Kochergin–Repka–Carlos;
  // Svarnas–Racovițan–Tudor; Karić. Dopasowanie po nazwisku — brak zawodnika = slot auto.
  const [lineup, setLineup] = useState(() => {
    const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").toLowerCase();
    const find = (key) => { const k = fold(key); const p = squad.find((s) => fold(s.name).split(/\s+/).includes(k) || fold(s.name) === k); return p ? p.id : null; };
    const want = { GK: "karic", LCB: "svarnas", CCB: "racovitan", RCB: "tudor", LWB: "otieno", LCM: "kochergin",
      RCM: "repka", RWB: "carlos", LW: "makuch", ST: "emreli", RW: "pienko" };
    const out = {};
    Object.entries(want).forEach(([slot, key]) => { const id = find(key); if (id) out[slot] = id; });
    return out;
  });
  const [excluded, setExcluded] = useState([]);   // id zawodników wykluczonych ze składu (np. na wylocie)
  const [inserted, setInserted] = useState({});   // slotId -> true: wstaw cień (transfer) zamiast naszego zawodnika
  const toggleInsert = (id) => setInserted((m) => { const n = { ...m }; if (n[id]) delete n[id]; else n[id] = true; return n; });
  // Domyślny budżet cienia: filtr z „Odpowiedników" jeśli ustawiony, inaczej
  // rozsądny pułap klubowy (5 mln €) — żeby cienie od razu były w realiach Rakowa,
  // nie €20M+. Suwak niżej pozwala zmienić aż do „bez limitu".
  const [budget, setBudget] = useState(
    Number.isFinite(filters.priceMax) && filters.priceMax < 50 ? filters.priceMax : 5);
  // --- Cienie z shortlisty (obserwowani) ---
  // Trener przegląda kandydatów, dodaje wybranych do obserwowanych („short"), a tu
  // ci zawodnicy są PREFEROWANI jako cienie w swoich pozycjach. Przełącznik pozwala
  // ograniczyć cienie wyłącznie do shortlisty.
  const shortSet = useMemo(() => new Set(short || []), [short]);
  const [onlyShort, setOnlyShort] = useState(false);
  const shortlisted = useMemo(() => pool.filter((p) => shortSet.has(p.id)), [pool, shortSet]);
  const cohColor = (v) => (v > 70 ? C.good : v > 45 ? C.warn : C.bad);
  const surname = (nm) => { const t = String(nm || "").trim().split(" "); return t[t.length - 1]; };
  const isExcluded = (id) => excluded.includes(id);
  const toggleExclude = (id) => setExcluded((e) => e.includes(id) ? e.filter((x) => x !== id) : [...e, id]);

  // Cień musi TRZYMAĆ SIĘ FILTRÓW (budżet + aktywne filtry z „Odpowiedników").
  const passes = (p, price) => {
    const F = filters;
    const age = Number(p.age) || 0;
    if (age > 0 && ((F.ageMin && age < F.ageMin) || (F.ageMax && age > F.ageMax))) return false;
    const hasPrice = Number(p.mv) > 0;
    if (!hasPrice && F.showUnpriced === false) return false;
    if (hasPrice && budget < 50 && Number(p.mv) > budget) return false;     // budżet cienia (wartość TM)
    if (F.cohMin && (Number(p.coherence) || 0) < F.cohMin) return false;
    if (F.levelMin && (Number(p.raw) || 0) < F.levelMin) return false;
    if (F.onlyReliable && p.level_estimated) return false;
    if (Array.isArray(F.leagues) && F.leagues.length > 0 && !F.leagues.includes(p.lg)) return false;
    if (!passMinNow(p, F)) return false;
    return true;
  };

  const xi = useMemo(() => {
    const used = new Set();
    const byRc = (a, b) => (a.rc_estimated ? 1 : 0) - (b.rc_estimated ? 1 : 0) || (b.rc - a.rc);
    const chosen = {};
    for (const slot of FORMATION_343) {
      const p = lineup[slot.id] && squad.find((s) => s.id === lineup[slot.id]);
      if (p && !used.has(p.id) && !isExcluded(p.id)) { chosen[slot.id] = p; used.add(p.id); }
    }
    // AUTO: najpierw na pozycji PODSTAWOWEJ zawodnika, a jeśli brak — na jego
    // pozycji ALTERNATYWNEJ (alt_pos, np. Fran WB→CB). Wciąż bez wpadania po całej
    // linii, więc stoper nie ląduje na wahadle. Brak pasującego = pusty slot.
    const pickAuto = (slot) => {
      const free = squad.filter((p) => !used.has(p.id) && !isExcluded(p.id));
      for (const pos of slot.pos) { const c = free.filter((p) => p.pos === pos).sort(byRc); if (c.length) return c[0]; }
      for (const pos of slot.pos) { const c = free.filter((p) => (p.alt_pos || []).includes(pos)).sort(byRc); if (c.length) return c[0]; }
      return null;
    };
    const usedShadows = new Set();
    return FORMATION_343.map((slot) => {
      let starter = chosen[slot.id];
      if (!starter && !(slot.id in lineup)) { starter = pickAuto(slot); if (starter) used.add(starter.id); }
      let shadow = null, price = null;
      if (starter) {
        let cands = pool
          .filter((p) => p.pos === starter.pos && typeof p.coherence === "number" && !usedShadows.has(p.id))
          .map((p) => ({ p, price: estimatePrice(starter, p) }))
          .filter(({ p, price }) => passes(p, price));
        // Tryb „tylko z shortlisty" — cienie wyłącznie spośród obserwowanych.
        if (onlyShort) cands = cands.filter(({ p }) => shortSet.has(p.id));
        // Priorytet: 1) obserwowani (shortlista), 2) odpowiednik konkretnego zawodnika,
        // 3) reszta puli — zawsze wg najwyższej koherencji.
        const shortHere = cands.filter(({ p }) => shortSet.has(p.id));
        const refPref = cands.filter(({ p }) => p.coherence_ref === starter.name);
        const pref = shortHere.length ? shortHere : refPref;
        const list = (pref.length ? pref : cands).sort((a, b) => b.p.coherence - a.p.coherence);
        if (list[0]) { shadow = list[0].p; price = list[0].price; usedShadows.add(shadow.id); }
      }
      return { slot, starter, shadow, price, ins: !!inserted[slot.id] && !!shadow,
        fromShort: !!shadow && shortSet.has(shadow.id) };
    });
  }, [data, lineup, excluded, budget, filters, inserted, onlyShort, shortSet]);

  const filled = xi.filter((s) => s.starter);
  const real = filled.filter((s) => !s.starter.rc_estimated);
  const shadows = xi.filter((s) => s.shadow);
  const avgCoh = shadows.length ? Math.round(mean(shadows.map((s) => s.shadow.coherence))) : null;
  const totalCost = shadows.reduce((a, s) => a + (s.shadow ? (Number(s.shadow.mv) || 0) : 0), 0);
  const isManual = Object.keys(lineup).length > 0;

  // --- WSTAWIANIE ODPOWIEDNIKA: efektywny skład (nasz zawodnik lub wstawiony cień) ---
  // Poziom cienia liczony jako poziom surowy + handicap ligi (adjusted), żeby był
  // porównywalny z RC naszych zawodników.
  const effWho = (s) => (s.ins && s.shadow) ? s.shadow : s.starter;
  const effLevel = (s) => (s.ins && s.shadow) ? Math.round(adjusted(s.shadow).adj)
    : (s.starter && !s.starter.rc_estimated ? s.starter.rc : null);
  const effProfile = (s) => { const w = effWho(s); return Array.isArray(w && w.profile) ? w.profile : null; };
  const nowLevels = xi.map(effLevel).filter((v) => typeof v === "number");
  const avgNow = nowLevels.length ? Math.round(mean(nowLevels)) : null;
  const baseLevels = real.map((s) => s.starter.rc);
  const avgBase = baseLevels.length ? Math.round(mean(baseLevels)) : null;
  const avgRC = avgBase;
  const nIns = xi.filter((s) => s.ins).length;
  const insCost = xi.filter((s) => s.ins && s.shadow).reduce((a, s) => a + (Number(s.shadow.mv) || 0), 0);
  const lvlDelta = (avgNow != null && avgBase != null) ? avgNow - avgBase : 0;
  // Lista wyboru: najpierw zawodnicy NA pozycję slotu (podstawową LUB alternatywną),
  // potem pozostali (można wstawić kogo się chce — np. Tudora na wahadło). Bramkarze
  // tylko na GK. „Na pozycji" uwzględnia alt_pos, więc Fran wejdzie też do slotu CB.
  const playsSlot = (p, slot) => slot.pos.includes(p.pos)
    || (p.alt_pos || []).some((a) => slot.pos.includes(a))
    || (slot.line === "Bramka" && p.pos === "GK");
  const onPos = (slot) => squad.filter((p) => !isExcluded(p.id) && playsSlot(p, slot));
  const offPos = (slot) => squad.filter((p) => !isExcluded(p.id) && p.pos !== "GK" && !playsSlot(p, slot));
  const excludedPlayers = squad.filter((p) => isExcluded(p.id));

  // --- macierz koherencji (podobieństwo stylu) między zawodnikami pola ---
  // Używa EFEKTYWNEGO zawodnika (naszego lub wstawionego cienia), więc wprowadzenie
  // transferu zmienia też koherencję zespołu.
  const wp = xi.map((s) => ({ slot: s.slot, who: effWho(s), prof: effProfile(s), ins: s.ins }))
    .filter((x) => x.slot.line !== "Bramka" && x.who && Array.isArray(x.prof) && x.prof.some((v) => v !== 0));
  const cos = (a, b) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } if (!na || !nb) return 50; return Math.round((d / (Math.sqrt(na) * Math.sqrt(nb)) + 1) / 2 * 100); };
  const hasProfiles = wp.length >= 2;
  const pairSim = (i, j) => cos(wp[i].prof, wp[j].prof);
  const avgWith = (i) => { const o = []; for (let j = 0; j < wp.length; j++) if (j !== i) o.push(pairSim(i, j)); return o.length ? Math.round(mean(o)) : 0; };
  let teamCoh = null;
  if (hasProfiles) { const ps = []; for (let i = 0; i < wp.length; i++) for (let j = i + 1; j < wp.length; j++) ps.push(pairSim(i, j)); teamCoh = ps.length ? Math.round(mean(ps)) : null; }

  const selStyle = { background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 6,
    padding: "3px 4px", fontSize: 11, fontWeight: 600, width: "100%", cursor: "pointer" };

  return (
    <div>
      <Lead>Skład Rakowa w formacji <b className="mono" style={{ color: C.redHi }}>3-4-3</b> — ustaw go ręcznie (rozwijane listy na kartach), a pod każdym zawodnikiem zobaczysz jego najlepszy <b style={{ color: C.bone }}>cień</b>. Niżej macierz koherencji: jak podobnie stylem grają wybrani zawodnicy względem siebie.</Lead>

      {/* Cienie z shortlisty — obserwowani zawodnicy preferowani jako cienie */}
      {(() => {
        const usedShort = xi.filter((s) => s.fromShort).length;
        return (
          <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
            padding: "12px 16px", margin: "14px 0 4px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.blue, fontWeight: 700 }}>
                CIENIE Z TWOJEJ SHORTLISTY {shortlisted.length ? `· ${usedShort}/${shortlisted.length} w składzie` : ""}
              </div>
              {shortlisted.length > 0 && (
                <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: C.steelHi, cursor: "pointer" }}>
                  <input type="checkbox" checked={onlyShort} onChange={(e) => setOnlyShort(e.target.checked)} />
                  Tylko z shortlisty
                </label>
              )}
            </div>
            {shortlisted.length === 0 ? (
              <div style={{ fontSize: 12, color: C.steel, marginTop: 8 }}>
                Dodaj kandydatów do <b style={{ color: C.bone }}>obserwowanych</b> (ikona listy w „Odpowiednikach", „Szukaj" czy „Okazjach"), a pojawią się tu jako <b style={{ color: C.bone }}>preferowani cienie</b> na swoich pozycjach — kilku naraz, wcześniej wybranych z przeglądanej listy.
              </div>
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                {shortlisted.map((p) => {
                  const used = xi.some((s) => s.shadow && s.shadow.id === p.id);
                  return (
                    <button key={p.id} onClick={() => { setSel(p); setView("match"); }}
                      title="Otwórz kartę zawodnika"
                      style={{ display: "flex", alignItems: "center", gap: 7, background: used ? C.blueDim : C.ink,
                        border: `1px solid ${used ? C.blue : C.line}`, borderRadius: 999, padding: "4px 11px",
                        fontSize: 12, color: C.bone, cursor: "pointer" }}>
                      <span style={{ fontWeight: 600 }}>{surname(p.name)}</span>
                      <span className="mono" style={{ fontSize: 10, color: C.steel }}>{p.pos}</span>
                      {typeof p.coherence === "number" && <span style={{ fontSize: 11, fontWeight: 700, color: cohColor(p.coherence) }}>{Math.round(p.coherence)}%</span>}
                      {used && <span style={{ fontSize: 10, color: C.blue }}>✓ cień</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      <div style={{ display: "flex", alignItems: "center", gap: 14, margin: "14px 0 4px", flexWrap: "wrap" }}>
        <span className="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.steel }}>
          SKŁAD: <b style={{ color: isManual ? C.redHi : C.steelHi }}>{isManual ? "ręczny" : "automatyczny"}</b>
        </span>
        {isManual && (
          <button onClick={() => setLineup({})} style={{ background: "transparent", color: C.redHi,
            border: `1px solid ${C.red}66`, borderRadius: 8, padding: "5px 12px", fontSize: 12, cursor: "pointer", fontWeight: 600 }}>
            Przywróć automatyczny
          </button>
        )}
        {/* Budżet cienia — cienie trzymają się tego limitu (plus aktywne filtry) */}
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.steelHi }}>
          <span className="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.steel }}>BUDŻET CIENIA</span>
          <input type="range" min={0} max={50} step={0.5} value={budget}
            onChange={(e) => setBudget(+e.target.value)} style={{ width: 130 }} />
          <b style={{ color: C.proxy, minWidth: 62 }}>{budget >= 50 ? "bez limitu" : `≤ €${budget}M`}</b>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.steelHi }}>
          <span className="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.steel }}>POD PRZECIWNIKA</span>
          {(() => { const cid = oppTeam && crestOf(oppTeam); return cid ? <Crest id={cid} size={20} /> : null; })()}
          <select value={oppTeam} onChange={(e) => setOppTeam(e.target.value)}
            style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 8, padding: "6px 10px", fontSize: 12.5, minWidth: 180 }}>
            <option value="">— brak —</option>
            {oppTeams.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      </div>

      {oppTeam && oppRec && oppRec.hasData && (
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", margin: "2px 0 4px",
          background: `${C.blue}12`, border: `1px solid ${C.blueHi}44`, borderRadius: 12, padding: "10px 15px", fontSize: 12.5, color: C.steelHi }}>
          <span className="cond" style={{ fontSize: 11, letterSpacing: ".05em", color: C.blueHi, fontWeight: 700 }}>Rekomendacje pod {oppTeam}</span>
          <span><b style={{ color: C.good }}>{oppRec.attack.length}</b> stref przewagi</span>
          <span><b style={{ color: C.warn }}>{oppRec.caution.length}</b> stref ryzyka</span>
          <span style={{ color: C.steel }}>Kropka przy pozycji = dopasowanie roli vs rywal (najedź, by zobaczyć wniosek).</span>
          <button onClick={() => setView("opponent")} style={{ marginLeft: "auto", background: "transparent",
            color: C.blueHi, border: `1px solid ${C.blueHi}66`, borderRadius: 8, padding: "5px 12px", fontSize: 12, cursor: "pointer", fontWeight: 600 }}>
            Pełna analiza →
          </button>
        </div>
      )}
      {oppTeam && (!oppRec || !oppRec.hasData) && (
        <div style={{ margin: "2px 0 4px", fontSize: 12, color: C.steel }}>
          Brak profilu StatsBomb dla „{oppTeam}" — rekomendacje pojawią się, gdy drużyna uzbiera dane (zob. moduł „Przeciwnik").
        </div>
      )}

      {excludedPlayers.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "6px 0 2px" }}>
          <span className="mono" style={{ fontSize: 10.5, letterSpacing: 1, color: C.steel }}>USUNIĘCI ZE SKŁADU:</span>
          {excludedPlayers.map((p) => (
            <button key={p.id} onClick={() => toggleExclude(p.id)} title="Przywróć do składu"
              style={{ background: C.panel2, border: `1px solid ${C.line}`, color: C.steelHi, borderRadius: 8,
                padding: "3px 9px", fontSize: 11.5, cursor: "pointer" }}>
              {surname(p.name)} <span style={{ color: C.good }}>↺</span>
            </button>
          ))}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, margin: "12px 0 12px" }}>
        <Kpi l={nIns > 0 ? "Poziom XI (z transferami)" : "Śr. poziom XI"}
          v={avgNow != null ? `${avgNow}${nIns > 0 && lvlDelta !== 0 ? ` (${lvlDelta > 0 ? "+" : ""}${lvlDelta})` : ""}` : "—"}
          c={nIns > 0 && lvlDelta !== 0 ? (lvlDelta > 0 ? C.good : C.bad) : undefined} />
        <Kpi l="Koherencja składu" v={teamCoh != null ? `${teamCoh}%` : "—"} c={C.redHi} />
        <Kpi l="Śr. koherencja cieni" v={avgCoh != null ? `${avgCoh}%` : "—"} c={C.proxy} />
        <Kpi l="Koszt cieni (łącznie)" v={fmt(totalCost)} c={C.proxy} />
      </div>

      {nIns > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", margin: "0 0 16px",
          background: `${C.blue}1A`, border: `1px solid ${C.blueHi}55`, borderRadius: 12, padding: "10px 15px" }}>
          <span className="cond" style={{ fontSize: 12, letterSpacing: 1, color: C.blueHi, fontWeight: 800 }}>SYMULACJA TRANSFERÓW</span>
          <span style={{ fontSize: 13, color: C.steelHi }}>
            Wprowadzono <b style={{ color: C.bone }}>{nIns}</b>, poziom XI <b style={{ color: C.bone }}>{avgBase}</b> →{" "}
            <b style={{ color: lvlDelta >= 0 ? C.good : C.bad }}>{avgNow}</b>{" "}
            <b style={{ color: lvlDelta >= 0 ? C.good : C.bad }}>({lvlDelta > 0 ? "+" : ""}{lvlDelta})</b>,
            koszt <b style={{ color: C.proxy }}>{fmt(insCost)}</b>
          </span>
          <button onClick={() => setInserted({})} style={{ marginLeft: "auto", background: "transparent",
            color: C.blueHi, border: `1px solid ${C.blueHi}66`, borderRadius: 8, padding: "5px 12px",
            fontSize: 12, cursor: "pointer", fontWeight: 600 }}>Wyczyść transfery</button>
        </div>
      )}

      <div style={{ overflowX: "auto" }}>
        <div style={{ position: "relative", width: "100%", minWidth: 660, maxWidth: 940, margin: "0 auto",
          aspectRatio: "10 / 12",
          background: "repeating-linear-gradient(180deg,#1f8a47 0,#1f8a47 8.33%,#1a7d3f 8.33%,#1a7d3f 16.66%)",
          border: `2px solid rgba(255,255,255,0.45)`, borderRadius: 16, overflow: "hidden",
          boxShadow: "inset 0 0 60px rgba(0,0,0,0.35)" }}>
          {/* linie boiska */}
          <div style={{ position: "absolute", left: 0, right: 0, top: "50%", height: 2, background: "rgba(255,255,255,0.55)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", width: 130, height: 130, marginLeft: -65, marginTop: -65, border: "2px solid rgba(255,255,255,0.5)", borderRadius: "50%" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", width: 7, height: 7, marginLeft: -3.5, marginTop: -3.5, background: "rgba(255,255,255,0.6)", borderRadius: "50%" }} />
          <div style={{ position: "absolute", left: "24%", right: "24%", top: 0, height: "15%", border: "2px solid rgba(255,255,255,0.5)", borderTop: "none" }} />
          <div style={{ position: "absolute", left: "38%", right: "38%", top: 0, height: "6.5%", border: "2px solid rgba(255,255,255,0.45)", borderTop: "none" }} />
          <div style={{ position: "absolute", left: "24%", right: "24%", bottom: 0, height: "15%", border: "2px solid rgba(255,255,255,0.5)", borderBottom: "none" }} />
          <div style={{ position: "absolute", left: "38%", right: "38%", bottom: 0, height: "6.5%", border: "2px solid rgba(255,255,255,0.45)", borderBottom: "none" }} />

          {xi.map(({ slot, starter, shadow, price, ins }) => {
            const effCand = ins && shadow;   // po „wstaw" na karcie widać KANDYDATA, nie naszego
            const effName = effCand ? shadow.name : (starter ? starter.name : null);
            const effLvl = effCand ? Math.round(adjusted(shadow).adj)
              : (starter && !starter.rc_estimated ? starter.rc : null);
            return (
            <div key={slot.id} style={{ position: "absolute", left: `${slot.x}%`, top: `${slot.y}%`,
              transform: "translate(-50%,-50%)", width: 172, background: ins ? `${C.blue}22` : `${C.panel}F2`,
              border: `1px solid ${ins ? C.blueHi : (starter && !starter.rc_estimated ? `${tierColor(starter.rc)}66` : C.line)}`,
              borderRadius: 11, padding: "8px 10px", color: C.bone }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                <span className="mono" style={{ fontSize: 9, fontWeight: 800, color: "#fff", background: C.blue, borderRadius: 4, padding: "1px 5px", flexShrink: 0 }}>{slot.label}</span>
                {(() => { const rr = roleRec(starter); return rr ? (
                  <span title={`${rr.headline}\n\n${rr.why}`}
                    style={{ width: 9, height: 9, borderRadius: "50%", background: recTint(rr), flexShrink: 0,
                      cursor: "help", boxShadow: `0 0 0 2px ${recTint(rr)}33` }} />
                ) : null; })()}
                <select value={starter ? starter.id : ""} title="Zmień zawodnika (dowolny z kadry)"
                  onChange={(e) => setLineup((l) => ({ ...l, [slot.id]: e.target.value || "" }))}
                  style={selStyle}>
                  <option value="">— puste —</option>
                  <optgroup label={`Na pozycję (${slot.label})`}>
                    {onPos(slot).map((p) => {
                      const viaAlt = !slot.pos.includes(p.pos) && p.pos !== "GK";
                      return (
                        <option key={p.id} value={p.id}>
                          {p.pos}{viaAlt ? `→${slot.label}` : ""} {surname(p.name)} · {p.rc_estimated ? "b.d." : p.rc}
                        </option>
                      );
                    })}
                  </optgroup>
                  <optgroup label="Inne pozycje">
                    {offPos(slot).map((p) => (
                      <option key={p.id} value={p.id}>{p.pos} {surname(p.name)} · {p.rc_estimated ? "b.d." : p.rc}</option>
                    ))}
                  </optgroup>
                </select>
                {starter && (
                  <button onClick={() => toggleExclude(starter.id)} title="Usuń zawodnika ze składu"
                    style={{ background: "transparent", color: C.steel, border: `1px solid ${C.line}`,
                      borderRadius: 6, width: 20, height: 20, lineHeight: 1, fontSize: 11, cursor: "pointer", flexShrink: 0 }}>✕</button>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <Face name={effName || ""} src={effCand ? photoOf(shadow.name) : (starter ? photoOf(starter.name) : null)}
                  size={40} ring={effCand ? C.blueHi : (starter && !starter.rc_estimated ? tierColor(starter.rc) : C.line)} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                    color: effCand ? C.blueHi : C.bone }}>
                    {effName ? surname(effName) : "—"}
                  </div>
                  <span className="disp" style={{ fontSize: 15 }}>
                    {effCand
                      ? <>{effLvl}<span style={{ fontSize: 9, color: C.steel }}> poz.</span></>
                      : (starter ? (starter.rc_estimated
                        ? <span className="mono" title="Brak dostatecznych danych" style={{ fontSize: 10, color: C.warn }}>b.d.</span>
                        : <>{starter.rc}<span style={{ fontSize: 9, color: C.steel }}> RC</span>{!effCand && <HistBadge p={starter} fontSize={8} ml={4} />}</>) : "")}
                  </span>
                </div>
                {starter && (
                  <button onClick={() => { setSel(starter); setView("match"); }}
                    style={{ background: "transparent", color: C.steelHi, border: `1px solid ${C.line}`,
                      borderRadius: 6, padding: "2px 7px", fontSize: 10, cursor: "pointer", flexShrink: 0 }}>odp. →</button>
                )}
              </div>
              <div style={{ height: 1, background: C.line, margin: "0 0 6px" }} />
              {shadow ? (
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                    <span className="mono" style={{ fontSize: 8.5, letterSpacing: 1, color: ins ? C.blueHi : C.steel, textTransform: "uppercase" }}>
                      {ins ? "✓ w składzie" : "cień"}
                    </span>
                    {starter && !starter.rc_estimated && (
                      <span className="mono" style={{ fontSize: 9, color: (Math.round(adjusted(shadow).adj) - starter.rc) >= 0 ? C.good : C.bad }}>
                        {(() => { const d = Math.round(adjusted(shadow).adj) - starter.rc; return `${starter.rc}→${Math.round(adjusted(shadow).adj)} (${d > 0 ? "+" : ""}${d})`; })()}
                      </span>
                    )}
                    <button onClick={() => toggleInsert(slot.id)} title={ins ? "Cofnij transfer" : "Wstaw ten transfer do składu i przelicz poziom zespołu"}
                      style={{ marginLeft: "auto", background: ins ? C.blue : "transparent", color: ins ? "#fff" : C.blueHi,
                        border: `1px solid ${C.blueHi}${ins ? "" : "77"}`, borderRadius: 5, padding: "1px 6px", fontSize: 9.5, cursor: "pointer", fontWeight: 700, flexShrink: 0 }}>
                      {ins ? "cofnij" : "wstaw ⇄"}
                    </button>
                  </div>
                  <a href={tmLink(shadow)} target="_blank" rel="noopener noreferrer" title="Otwórz profil w Transfermarkt"
                    style={{ fontSize: 11.5, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                      display: "block", color: C.bone, textDecoration: "none" }}
                    onMouseOver={(e) => { e.currentTarget.style.color = C.redHi; e.currentTarget.style.textDecoration = "underline"; }}
                    onMouseOut={(e) => { e.currentTarget.style.color = C.bone; e.currentTarget.style.textDecoration = "none"; }}>
                    {shadow.name} <span style={{ fontSize: 9, color: C.steel }}>↗</span>
                  </a>
                  <div style={{ fontSize: 9.5, color: C.steel, margin: "1px 0 0" }}>{shadow.lg} · {shadow.age || "?"} lat</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
                    <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: cohColor(shadow.coherence) }}>{Math.round(shadow.coherence)}%</span>
                    <span style={{ fontSize: 10, color: C.steel }}>koh.</span>
                    <span style={{ marginLeft: "auto", fontSize: 11, color: C.proxy }}>
                      {Number(shadow.mv) > 0 ? fmt(Number(shadow.mv)) : "—"}
                    </span>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 10.5, color: C.steel }}>brak cienia w puli</div>
              )}
            </div>
            );
          })}
        </div>
      </div>

      <SectionLabel>Koherencja składu — podobieństwo stylu</SectionLabel>
      {!hasProfiles ? (
        <Empty>Macierz włączy się po najbliższym odświeżeniu danych ze StatsBomb — pipeline dołoży wtedy profile stylu zawodników do <span className="mono">data.json</span>. Na razie brak profili.</Empty>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", fontSize: 11 }}>
            <thead>
              <tr>
                <th></th>
                {wp.map((s) => <th key={s.slot.id} className="mono" style={{ padding: 6, color: s.ins ? C.blueHi : C.steel, fontWeight: 700 }} title={s.who.name}>{s.slot.label}</th>)}
                <th className="mono" style={{ padding: 6, color: C.steelHi }}>śr.</th>
              </tr>
            </thead>
            <tbody>
              {wp.map((s, i) => (
                <tr key={s.slot.id}>
                  <td className="mono" style={{ padding: "6px 8px", color: C.steelHi, whiteSpace: "nowrap", fontWeight: 600 }} title={s.who.name}>
                    <span style={{ color: s.ins ? C.blueHi : C.redHi }}>{s.slot.label}</span> {surname(s.who.name)}{s.ins ? " ⇄" : ""}
                  </td>
                  {wp.map((_, j) => {
                    const v = i === j ? 100 : pairSim(i, j);
                    return (
                      <td key={j} className="mono" title={`${surname(wp[i].who.name)} ↔ ${surname(wp[j].who.name)}: ${v}`}
                        style={{ width: 40, height: 34, textAlign: "center", fontWeight: 600,
                          background: i === j ? C.panelHi : `rgba(214,0,28,${0.08 + (v / 100) * 0.7})`,
                          color: i === j ? C.steel : (v > 55 ? "#fff" : C.steelHi), border: `2px solid ${C.ink}`, borderRadius: 4 }}>
                        {i === j ? "—" : v}
                      </td>
                    );
                  })}
                  <td className="mono" style={{ padding: "6px 8px", textAlign: "center", fontWeight: 700, color: C.proxy }}>{avgWith(i)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Note>Podobieństwo stylu (0-100) liczone z profilu ruchu i akcji (StatsBomb + SkillCorner), znormalizowanego względem Ekstraklasy. Wysokie = zawodnicy grają podobnie; niskie = uzupełniają się rolami. To podgląd spójności stylistycznej składu, nie ocena jakości. Bramkarz pominięty (metryki nieporównywalne). „Koszt cieni" = suma estymacji cen.</Note>
    </div>
  );
}

function LeaguesView({ data }) {
  return (
    <div>
      <Lead>Ile dana liga różni się poziomem od Ekstraklasy — osobno dla każdej linii. Te korekty przeliczają surowy poziom kandydata. Przykład: pomoc +10% = RC+1.</Lead>
      <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 8 }}>
        {data.leagues.map((l) => (
          <div key={l.lg} style={{ background: l.base ? `linear-gradient(90deg, ${C.redDim}33, ${C.panel})` : C.panel,
            border: `1px solid ${l.base ? C.red : C.line}`, borderRadius: 12, padding: "16px 20px",
            display: "grid", gridTemplateColumns: "1.4fr repeat(4, 1fr)", gap: 14, alignItems: "center" }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>
              {l.lg}
              {l.base && <span style={{ marginLeft: 8, fontSize: 9, fontWeight: 800, color: C.redHi,
                border: `1px solid ${C.red}`, borderRadius: 4, padding: "2px 6px" }}>BAZA</span>}
            </div>
            {["Bramka", "Obrona", "Pomoc", "Atak"].map((k) => (
              <div key={k} style={{ textAlign: "center" }}>
                <div className="mono" style={{ fontSize: 9, color: C.steel, letterSpacing: 1, marginBottom: 3 }}>{k.toUpperCase()}</div>
                {l.base ? <span style={{ color: C.steel }}>—</span> : (
                  <div>
                    <span className="disp" style={{ fontSize: 20, color: l[k] > 0 ? C.bone : C.steel }}>
                      {l[k] > 0 ? "+" : ""}{l[k]}<span style={{ fontSize: 10, color: C.steel }}>%</span>
                    </span>
                    <div className="mono" style={{ fontSize: 9.5, color: C.proxy }}>RC+{pctToRC(l[k])}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <Note>Handicapy liczy metoda porównująca metrykę danej linii z Ekstraklasą (moduł handicap.py). Wybór metryki reprezentującej linię ustala analityk.</Note>
    </div>
  );
}

const POS_LABEL = { GK: "Bramkarz", CB: "Środek obrony", WB: "Wahadło", WM: "Pomoc boczna",
  DM: "Defen. pomoc", CM: "Środek pomocy", AM: "Ofens. pomoc", W: "Skrzydło", ST: "Napastnik" };

// ROLA MODELU (6 grup wg KPI Igora) — oś, na której liczone są RC i koherencja.
// Etykieta czytelna dla skauta; klucz = pole player.role z data.json.
// Nazewnictwo sztabu: „Wahadłowy" = systemy z trójką z tyłu (1-3-4-3 / 1-3-5-2),
// „Skrzydłowy" = systemy z czwórką (1-4-3-3 / 1-4-2-3-1 / 1-4-4-2).
const ROLE_LABEL = { "Bramka": "Bramka", "ŚO": "Środkowy obrońca", "Boczny": "Wahadłowy",
  "Skrzydłowy": "Skrzydłowy", "6-8": "Środek pola (6/8)", "10-9": "Ofensywa (10/9)" };
// Awaryjne mapowanie (gdy starszy data.json bez pola role) — lustro ROLE_OF_POS z modelu.
const ROLE_OF_POS = { GK: "Bramka", CB: "ŚO", WB: "Boczny", W: "Skrzydłowy", WM: "Boczny",
  DM: "6-8", CM: "6-8", AM: "10-9", ST: "10-9" };
const roleKey = (p) => (p && p.role) || (p && ROLE_OF_POS[p.pos]) || null;
const roleName = (p) => { const k = roleKey(p); return k ? (ROLE_LABEL[k] || k) : null; };
// Czytelna etykieta „ile do końca kontraktu" (miesiące mogą być ujemne gdy rok wygaśnięcia minął).
const monthsLabel = (monthsLeft, free) => {
  if (free) return "po terminie";
  if (monthsLeft == null) return null;
  if (monthsLeft <= 0) return "ostatnie miesiące";
  return `~${monthsLeft} mies. do końca`;
};
// Wycena z archiwalnego zrzutu Kaggle (nie bieżący Transfermarkt) → oznaczamy jako możliwą
// nieaktualną. Dotyczy głównie kandydatów z lig spoza zasięgu Scoutastica.
const mvStale = (src) => /^kaggle/i.test(src || "");
const mvSrcLabel = (src) => (src === "transfermarkt" ? "Transfermarkt" : mvStale(src) ? "wycena archiwalna (Kaggle)" : "wartość rynkowa");
const STALE_MV_TITLE = "Wycena z archiwalnego źródła (Kaggle) — może być nieaktualna (np. z poprzedniego sezonu). Świeże wyceny pochodzą z Transfermarktu i rosną z pokryciem.";
// Waga wzrostu w dopasowaniu wg roli — wysoki dla GK/ŚO/napastnika (gra głową, krycie),
// niski dla skrzydła/ofensywnej pomocy. Służy do kary za różnicę wzrostu kandydata.
const HEIGHT_W = { "Bramka": 1.0, "ŚO": 1.0, "10-9": 0.8, "Boczny": 0.5, "6-8": 0.5, "Skrzydłowy": 0.3 };
const heightWeight = (p) => { const w = HEIGHT_W[roleKey(p)]; return w == null ? 0.5 : w; };
// Kara do koherencji za różnicę wzrostu (≈1 pkt/cm × waga roli, maks. 15).
const heightPenalty = (target, cand) => {
  const ht = Number(target && target.height) || 0, hc = Number(cand && cand.height) || 0;
  if (!ht || !hc) return 0;
  return Math.min(15, Math.abs(hc - ht) * heightWeight(target));
};
// Noga (z Transfermarktu) — skrót do wyświetlenia: L / P / L+P. null gdy brak danych.
const FOOT_SHORT = { lewa: "L", prawa: "P", "obunożny": "L+P" };
const footLabel = (p) => (p && p.foot ? (FOOT_SHORT[p.foot] || p.foot) : null);

function CorrView({ data }) {
  const corr = (data && data.correlations) || {};
  const positions = Array.isArray(corr.positions) ? corr.positions : [];
  const sim = corr.sim || {};
  const counts = corr.counts || {};
  const cohesion = corr.cohesion || {};
  const within = corr.within, between = corr.between;
  const val = (a, b) => (a === b ? 1 : (sim[`${a}-${b}`] ?? sim[`${b}-${a}`] ?? null));

  // Fallback: brak policzonych zależności (stare data.json sprzed odświeżenia).
  if (positions.length < 2) {
    return (
      <div>
        <Lead>Podobieństwo stylu między pozycjami — jak blisko stylistycznie grają role w układzie.</Lead>
        <Empty>Zależności policzą się po najbliższym odświeżeniu danych — pipeline dołoży macierz podobieństwa stylu do <span className="mono">data.json</span>. Na razie brak danych do wyświetlenia.</Empty>
      </div>
    );
  }

  // Kontrast koloru: normalizacja po zakresie wartości POZA przekątną (czytelność).
  const off = [];
  for (const a of positions) for (const b of positions) if (a !== b) { const v = val(a, b); if (v != null) off.push(v); }
  const lo = Math.min(...off), hi = Math.max(...off);
  const shade = (v) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);

  // Insighty liczone z macierzy: najbardziej zbliżone i najbardziej odrębne role.
  let hiPair = null, loPair = null;
  for (let i = 0; i < positions.length; i++)
    for (let j = i + 1; j < positions.length; j++) {
      const v = val(positions[i], positions[j]); if (v == null) continue;
      if (!hiPair || v > hiPair.v) hiPair = { a: positions[i], b: positions[j], v };
      if (!loPair || v < loPair.v) loPair = { a: positions[i], b: positions[j], v };
    }
  // Pozycja najbardziej odrębna stylistycznie (najniższa średnia do reszty).
  let outlier = null;
  for (const a of positions) {
    const others = positions.filter((b) => b !== a).map((b) => val(a, b)).filter((x) => x != null);
    if (!others.length) continue;
    const avg = others.reduce((s, x) => s + x, 0) / others.length;
    if (!outlier || avg < outlier.avg) outlier = { a, avg };
  }
  const nm = (p) => POS_LABEL[p] || p;
  const cards = [];
  if (hiPair) cards.push(["Najbardziej zbliżone role", `${hiPair.a} ↔ ${hiPair.b}`, hiPair.v.toFixed(2),
    `${nm(hiPair.a)} i ${nm(hiPair.b)} mają najbardziej podobny profil stylu — grają najbliżej siebie rolą.`]);
  if (loPair) cards.push(["Najbardziej odrębne", `${loPair.a} ↔ ${loPair.b}`, loPair.v.toFixed(2),
    `${nm(loPair.a)} i ${nm(loPair.b)} najmocniej się różnią — role wyraźnie się uzupełniają.`]);
  if (outlier) cards.push(["Najbardziej wyjątkowa rola", outlier.a, outlier.avg.toFixed(2),
    `${nm(outlier.a)} stylistycznie najbardziej odstaje od reszty układu.`]);

  return (
    <div>
      <Lead>Podobieństwo stylu między pozycjami — policzone z profili stylu wszystkich zawodników puli. Ciemniejsze pole = role o zbliżonym stylu; jasne = role, które się uzupełniają.</Lead>
      <div style={{ display: "flex", gap: 24, marginTop: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse" }}>
            <thead><tr><th></th>{positions.map((p) => (
              <th key={p} className="mono"
                title={`${nm(p)} · n=${counts[p] ?? "?"}${cohesion[p] != null ? ` · spójność roli ${cohesion[p].toFixed(2)}` : ""}`}
                style={{ padding: 7, color: C.steel, fontSize: 11 }}>{p}</th>
            ))}</tr></thead>
            <tbody>
              {positions.map((a) => (
                <tr key={a}>
                  <td className="mono" title={nm(a)} style={{ padding: 7, color: C.steelHi, fontSize: 11, fontWeight: 700 }}>{a}</td>
                  {positions.map((b) => {
                    const v = val(a, b);
                    const self = a === b;
                    const sh = self ? 1 : (v == null ? 0 : shade(v));
                    return (
                      <td key={b} title={`${nm(a)} ↔ ${nm(b)}: ${v == null ? "—" : v.toFixed(2)}`} className="mono"
                        style={{ width: 52, height: 46, textAlign: "center", fontSize: 12, fontWeight: 600,
                          background: self ? C.panelHi : `rgba(228,2,43,${0.08 + sh * 0.82})`,
                          color: sh > 0.55 ? "#fff" : C.steelHi, border: `2px solid ${C.ink}`, borderRadius: 4 }}>
                        {self ? "—" : (v == null ? "" : v.toFixed(2))}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mono" style={{ fontSize: 10, color: C.steel, marginTop: 8 }}>
            0 = style odrębne · 1 = identyczny profil stylu. Kolor skalowany po zakresie macierzy dla czytelności.
          </div>
          {within != null && between != null && (
            <div style={{ marginTop: 10, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10,
              padding: "10px 13px", fontSize: 11.5, color: C.steelHi, maxWidth: 520, lineHeight: 1.5 }}>
              <b style={{ color: C.bone }}>Sygnał vs szum.</b> Spójność stylu wewnątrz ról śr.{" "}
              <b className="mono" style={{ color: within > between ? C.good : C.warn }}>{within.toFixed(2)}</b>,
              podobieństwo między rolami śr. <b className="mono" style={{ color: C.steelHi }}>{between.toFixed(2)}</b>.
              {within > between + 0.05
                ? " Role są wewnętrznie spójniejsze, niż podobne do siebie nawzajem — macierz niesie sygnał."
                : " Różnice między rolami są niewielkie względem rozrzutu wewnątrz nich — czytaj ostrożnie (dużo szumu)."}
              {" "}Najazd na nagłówek pozycji pokazuje jej spójność i próbę.
            </div>
          )}
        </div>
        <div style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 10 }}>
          {cards.map(([t, pair, v, d]) => (
            <div key={t} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
              <div className="mono" style={{ fontSize: 9.5, color: C.steel, letterSpacing: 1, textTransform: "uppercase" }}>{t}</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, margin: "5px 0 6px" }}>
                <span className="disp" style={{ fontSize: 17, color: C.redHi }}>{pair}</span>
                <span className="mono" style={{ fontSize: 13, color: C.proxy }}>{v}</span>
              </div>
              <div style={{ fontSize: 12, color: C.steel, lineHeight: 1.5 }}>{d}</div>
            </div>
          ))}
        </div>
      </div>
      <Note>Podobieństwo stylu ról = kosinus między średnimi profilami stylu pozycji (z-score względem Ekstraklasy, 17 wymiarów: podania, odbiory, gra w powietrzu, drybling, xG/xA, fizyka…), liczony z całej puli lig. To mapa <b>stylistycznego pokrewieństwa ról</b>, nie sieć podań — „kto z kim realnie gra" wymaga danych zdarzeniowych (pas po pasie) i jest naturalnym kolejnym krokiem, skoro dostęp do eventów StatsBomb jest.</Note>
    </div>
  );
}

// ============================ AKTUALNOŚĆ SKŁADU ============================
// Wykrywa rozjazd między squad.json a rzeczywistością: nowi zawodnicy, którzy już
// grają a nie ma ich w składzie; zawodnicy składu bez danych (b.d. — nowy transfer /
// pisownia); zawodnicy składu bez minut w ostatnich meczach (rotacja/kontuzja/odejście).
// Wszystko z data.json (recent.players + squad) — bez zmian w pipeline.
const _rn = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

function RosterView({ data }) {
  const recent = data.recent || {};
  const rp = Array.isArray(recent.players) ? recent.players : [];
  const squad = Array.isArray(data.squad) ? data.squad : [];

  const newcomers = rp.filter((p) => !p.in_squad && (p.minutes || 0) > 0)
    .sort((a, b) => (b.minutes || 0) - (a.minutes || 0));
  const noData = squad.filter((p) => p.rc_estimated && p.rc_source !== "historical");
  const playedNames = new Set(rp.filter((p) => (p.minutes || 0) > 0).map((p) => _rn(p.name)));
  const noApp = squad.filter((p) => !playedNames.has(_rn(p.name)));
  const nWin = recent.n_matches || 0;
  const withRC = squad.filter((p) => !p.rc_estimated).length;

  const hasRecent = recent.available !== false && rp.length > 0;

  return (
    <div>
      <Lead>Kontrola rozjazdu między składem w aplikacji (<span className="mono">squad.json</span>) a rzeczywistością na boisku. Nowi zawodnicy, którzy już grają, ale nie ma ich w składzie, wymagają dopisania — dopiero wtedy model policzy im RC.</Lead>

      {!hasRecent && (
        <InfoBanner>Brak danych z ostatnich meczów — panel wypełni się po najbliższym odświeżeniu (i gdy Scoutastic zwróci rozegrane mecze Rakowa).</InfoBanner>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, margin: "16px 0 6px" }}>
        <Tile label="Skład w aplikacji" val={squad.length} sub={`RC z modelu: ${withRC}/${squad.length}`} />
        <Tile label="Nowi na boisku, poza składem" val={newcomers.length}
          color={newcomers.length ? C.warn : C.good} hint="Grali w ostatnich meczach, ale nie ma ich w squad.json." />
        <Tile label="W składzie bez danych (b.d.)" val={noData.length}
          color={noData.length ? C.warn : C.good} hint="Są w składzie, ale model nie ma dla nich danych — nowy transfer albo błąd pisowni." />
        <Tile label="Okno" val={`${nWin} mecz.`} sub="ostatnie mecze" />
      </div>

      <SectionLabel>Nowi zawodnicy — grają, brak w składzie</SectionLabel>
      {newcomers.length ? (
        <div style={{ display: "grid", gap: 7, maxWidth: 720 }}>
          {newcomers.map((p, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
              background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${C.warn}`, borderRadius: 9, padding: "10px 13px" }}>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: C.bone }}>{p.name}</div>
                <div style={{ fontSize: 11, color: C.steel, marginTop: 2 }}>
                  {p.matches_played} mecz. · {Math.round(p.minutes)} min · {p.starts} w wyj.
                  {p.stats && (p.stats.goals || p.stats.assists) ? ` · ${p.stats.goals || 0}G ${p.stats.assists || 0}A` : ""}
                </div>
              </div>
              <a href={tmLink(p)} target="_blank" rel="noopener noreferrer"
                style={{ fontSize: 11, color: C.steelHi, textDecoration: "none", border: `1px solid ${C.line}`, borderRadius: 6, padding: "4px 8px" }}>
                Transfermarkt ↗</a>
            </div>
          ))}
        </div>
      ) : <Empty>Wszyscy grający są w składzie — brak nowych do dopisania.</Empty>}

      <SectionLabel>W składzie, brak danych (b.d.)</SectionLabel>
      {noData.length ? (
        <div style={{ display: "grid", gap: 7, maxWidth: 720 }}>
          {noData.map((p) => (
            <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
              background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${C.steel}`, borderRadius: 9, padding: "10px 13px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="cond" style={{ fontSize: 10.5, fontWeight: 800, color: "#fff", background: C.red, borderRadius: 4, padding: "1px 6px" }}>{p.pos}</span>
                <span style={{ fontSize: 13.5, color: C.bone }}>{p.name}</span>
              </div>
              <span style={{ fontSize: 11, color: C.steel }}>nowy transfer / pisownia — sprawdź w squad.json</span>
            </div>
          ))}
        </div>
      ) : <Empty>Każdy zawodnik składu ma policzone RC — brak „b.d.".</Empty>}

      {noApp.length ? (
        <>
          <SectionLabel>Bez minut w ostatnich {nWin} meczach</SectionLabel>
          <div style={{ fontSize: 11.5, color: C.steel, marginBottom: 8, maxWidth: 720 }}>
            Rotacja, kontuzja albo odejście z klubu. Przy krótkim oknie to często norma — sygnał, nie alarm.
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {noApp.map((p) => (
              <span key={p.id} style={{ fontSize: 12, background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 7, padding: "4px 9px", color: C.steelHi }}>
                {p.name}<span style={{ color: C.steel }}> · {p.pos}</span>
              </span>
            ))}
          </div>
        </>
      ) : null}

      <Note>Nowi wykrywani z realnych występów (Scoutastic): jeśli ktoś zagrał, a nie ma go w squad.json, pokazuje się tu. Zawodnik, który dopiero podpisał i jeszcze nie zagrał, pojawi się dopiero po pierwszych minutach — pełną listę transferów można by dociągnąć z osobnego źródła kadrowego (do dołożenia). Po dopisaniu do squad.json i odświeżeniu model policzy RC z jego danych (bieżąca liga lub sezon historyczny).</Note>
    </div>
  );
}

// ============================ ANALIZA PRZECIWNIKA ============================
// Profil stylu drużyny rywala per linia/rola + przewidywalność + mapa jakości/luk
// + wskazówki matchup, liczone NA ŻYWO z puli (Ekstraklasa). Wszystko z danych,
// które już są w data.json: profile_pos (styl vs Ekstraklasa), raw (RC), team.
// UCZCIWOŚĆ: to wsparcie analityczne, nie automatyczne ustawienie — trener decyduje.
const _mean = (a) => (a.length ? a.reduce((s, x) => s + (Number(x) || 0), 0) / a.length : 0);
const _cos = (a, b) => {
  let d = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { const x = Number(a[i]) || 0, y = Number(b[i]) || 0; d += x * y; na += x * x; nb += y * y; }
  return (na && nb) ? d / Math.sqrt(na * nb) : 0;
};
const OPP_ROLE_ORDER = ["Bramka", "ŚO", "Boczny", "Skrzydłowy", "6-8", "10-9"];
// Dopasowanie Rakowa — kotwiczone na początku nazwy, żeby NIE łapać klubów z Krakowa
// („Kraków" zawiera podciąg „raków").
const isRakowTeam = (t) => /^\s*rak[oó]w\b/i.test(t || "");

// Profil drużyny (RC per rola, styl per linia, przewidywalność, wskazówki) z listy
// zawodników. Używane przez „Przeciwnik" i „Porównanie zespołów" — jedno źródło prawdy.
// TYLKO ODCZYT policzonych już wartości (raw/profile_pos) — nie dotyka modelu RC.
// labelsFor(line) -> etykiety atrybutów profilu pozycyjnego dla danej linii.
function computeTeamProfile(players, labelsFor) {
  if (!players || !players.length) return null;
  const byLine = {}, byRole = {};
  players.forEach((p) => {
    const sk = styleKey(p); (byLine[sk] = byLine[sk] || []).push(p);
    const r = p.role || p.line; (byRole[r] = byRole[r] || []).push(p);
  });
  const roleRC = Object.entries(byRole).map(([role, ps]) => ({
    role, n: ps.length, rc: Math.round(_mean(ps.map((x) => x.raw))),
  })).sort((a, b) => (OPP_ROLE_ORDER.indexOf(a.role) - OPP_ROLE_ORDER.indexOf(b.role)));
  const rankByRC = [...roleRC].filter((r) => r.n >= 1).sort((a, b) => a.rc - b.rc);
  const weakest = rankByRC[0] || null;
  const strongest = rankByRC[rankByRC.length - 1] || null;
  // RC drużyny = średnia z NAJLEPSZEJ jedenastki (top-11 wg RC), nie z całej próbki.
  // Inaczej silne kluby (Lech) spadały do poziomu słabych (Wisła Płock), bo próbka
  // mieszała gwiazdy z rezerwowymi. Top-11 ≈ realna wyjściowa jakość pierwszego składu.
  const rawsSorted = players.map((p) => Number(p.raw)).filter(Number.isFinite).sort((a, b) => b - a);
  const topXI = rawsSorted.slice(0, Math.min(11, rawsSorted.length));
  const overallRC = topXI.length ? Math.round(_mean(topXI)) : Math.round(_mean(players.map((p) => p.raw)));
  const nPlayers = players.length;
  const squadMv = Math.round(players.reduce((s, p) => s + (Number(p.mv) > 0 ? Number(p.mv) : 0), 0) * 10) / 10;
  const lineStyle = Object.entries(byLine).map(([line, ps]) => {
    const labs = labelsFor(line);
    const label = STYLE_GROUP_LABEL[line] || line;
    const vecs = ps.map((x) => x.profile_pos).filter((v) => Array.isArray(v) && labs && v.length === labs.length);
    if (!labs || !vecs.length) return { line, label, n: ps.length, hi: [], lo: [], predict: null };
    const avg = labs.map((_, i) => _mean(vecs.map((v) => v[i])));
    const ranked = labs.map((l, i) => ({ l, z: avg[i] })).sort((a, b) => b.z - a.z);
    const hi = ranked.filter((x) => x.z > 0.3).slice(0, 3);
    const lo = ranked.filter((x) => x.z < -0.3).slice(-3).reverse();
    let sim = null;
    if (vecs.length >= 2) {
      const ps2 = [];
      for (let i = 0; i < vecs.length; i++) for (let j = i + 1; j < vecs.length; j++) ps2.push(_cos(vecs[i], vecs[j]));
      sim = _mean(ps2);
    }
    return { line, label, n: ps.length, hi, lo, all: ranked, predict: sim };
  }).sort((a, b) => (STYLE_ORDER.indexOf(a.line) - STYLE_ORDER.indexOf(b.line)));
  // Styl per ROLA (do konkretnych wskazówek 1v1): średni profil zawodników danej roli.
  const roleStyle = {};
  Object.entries(byRole).forEach(([role, ps]) => {
    const sk = styleKey(ps[0]); const labs = labelsFor(sk);
    const vecs = ps.filter((x) => styleKey(x) === sk).map((x) => x.profile_pos)
      .filter((v) => Array.isArray(v) && labs && v.length === labs.length);
    if (!labs || !vecs.length) return;
    const avg = labs.map((_, i) => _mean(vecs.map((v) => v[i])));
    roleStyle[role] = { role, n: vecs.length, all: labs.map((l, i) => ({ l, z: avg[i] })) };
  });
  const predVals = lineStyle.map((l) => l.predict).filter((v) => v != null);
  const predictability = predVals.length ? _mean(predVals) : null;
  const tips = [];
  if (weakest) tips.push({ k: "luka", t: `Najsłabsze ogniwo: rola ${roleName({ role: weakest.role }) || weakest.role} (śr. RC ${weakest.rc}, ${weakest.n} zaw.). Naturalny kierunek gry.` });
  if (strongest && strongest.rc - (weakest ? weakest.rc : 0) >= 6) tips.push({ k: "uwaga", t: `Najmocniejsza rola: ${roleName({ role: strongest.role }) || strongest.role} (RC ${strongest.rc}) — tu unikać strat i pojedynków 1v1.` });
  lineStyle.forEach((ls) => {
    if (ls.hi.length && ls.lo.length) {
      tips.push({ k: "tendencja", t: `${ls.label}: dużo „${ls.hi.map((h) => h.l).join(", ")}", mało „${ls.lo.map((h) => h.l).join(", ")}" — przestrzeń tam, gdzie robią mało.` });
    }
    if (ls.predict != null && ls.predict > 0.6 && ls.n >= 2) {
      tips.push({ k: "przewidywalnosc", t: `${ls.label}: grupa bardzo jednorodna (podobieństwo ${Math.round(ls.predict * 100)}%) — styl przewidywalny, łatwiejszy do rozpracowania.` });
    }
  });
  return { roleRC, weakest, strongest, overallRC, nPlayers, squadMv, lineStyle, roleStyle, predictability, tips };
}

// Mapa opozycji na boisku: rola rywala -> rola Rakowa, która się z nią mierzy.
// (skrzydło atakuje ich boczną obronę; nasze 10/9 grają przeciw ich środkowym obrońcom itd.)
// W 3-4-3 nasz wahadłowy mierzy się zarówno z ich wahadłowym/bocznym, jak i skrzydłowym.
const OPP_OPPOSE = { "Skrzydłowy": "Boczny", "Boczny": "Boczny", "10-9": "ŚO", "ŚO": "10-9", "6-8": "6-8", "Bramka": "Bramka" };
const OPP_LINE_OF_ROLE = { "Bramka": "Bramka", "ŚO": "Obrona", "Boczny": "Obrona", "6-8": "Pomoc", "Skrzydłowy": "Pomoc", "10-9": "Atak" };

// --- Konkretne wskazówki 1v1 (uwagi sztabu, D1) ---
// Słabość rywala → nasze atrybuty, które ją wykorzystują (+ co z tym zrobić).
const EXPLOIT = {
  "Odbiory i przechwyty": [["Drybling", "Skuteczność dryblingu", "Prowadzenia piłki"], "szukaj 1v1 i wejść z piłką"],
  "Skuteczność odbioru": [["Drybling", "Skuteczność dryblingu"], "atakuj dryblingiem, przegrywają pojedynki"],
  "Pojedynki powietrzne": [["Pojedynki powietrzne", "Dośrodkowania", "Skuteczność w powietrzu"], "graj na wrzutki i stałe fragmenty"],
  "Skuteczność w powietrzu": [["Pojedynki powietrzne", "Dośrodkowania"], "dośrodkowania i długa piłka na wygranie główki"],
  "Pressing (PAdj)": [["Podania (wolumen)", "Progresja piłki", "Podania łamiące linie", "Celność podań"], "spokojna budowa: mało nacisku, jest czas na rozegranie"],
  "Pressing na połowie rywala": [["Progresja piłki", "Podania łamiące linie"], "wyprowadzaj piłkę krótko, nie wybijaj"],
  "Celność podań pod presją": [["Pressing (PAdj)", "Pressing na połowie rywala", "Kontrpressing"], "naciskaj wysoko, gubią piłkę pod presją"],
  "Celność podań": [["Pressing (PAdj)", "Pressing na połowie rywala", "Kontrpressing", "Odbiory i przechwyty"], "pressing: wymuszaj błędy w rozegraniu"],
  "Prędkość maksymalna": [["Biegi za plecy obrony", "Prędkość maksymalna", "Liczba sprintów"], "piłki za plecy, gra na szybkość"],
  "Liczba sprintów": [["Biegi za plecy obrony", "Liczba sprintów"], "wymuszaj sprinty, dużo biegów w głąb"],
  "Dystans / intensywność": [["Dystans / intensywność", "Biegi za plecy obrony"], "wysokie tempo, szczególnie po przerwie"],
  "Wybicia (PAdj)": [["Dośrodkowania", "Podania w pole karne"], "dużo piłek w pole karne"],
  "Bloki strzałów": [["Strzały", "Groźność pod bramką (xG)"], "strzały z dystansu / z drugiej linii"],
  "Odzyski piłki": [["Drybling", "Prowadzenia piłki", "Podania (wolumen)"], "utrzymuj się przy piłce, słabo zbierają drugie piłki"],
};
// Siła rywala → nasze atrybuty potrzebne do jej neutralizacji.
const THREAT = {
  "Drybling": ["Odbiory i przechwyty", "Skuteczność odbioru"],
  "Skuteczność dryblingu": ["Odbiory i przechwyty", "Skuteczność odbioru"],
  "Pojedynki powietrzne": ["Pojedynki powietrzne", "Skuteczność w powietrzu"],
  "Dośrodkowania": ["Pojedynki powietrzne", "Skuteczność w powietrzu"],
  "Biegi za plecy obrony": ["Prędkość maksymalna", "Liczba sprintów"],
  "Prędkość maksymalna": ["Prędkość maksymalna"],
  "Pressing (PAdj)": ["Celność podań pod presją", "Podania łamiące linie"],
  "Pressing na połowie rywala": ["Celność podań pod presją"],
  "Podania prostopadłe": ["Odbiory i przechwyty", "Prędkość maksymalna"],
  "Podania łamiące linie": ["Odbiory i przechwyty", "Pressing (PAdj)"],
  "Groźność pod bramką (xG)": ["Bloki strzałów", "Odbiory i przechwyty"],
};
const _pctS = (z) => `${_zPct(z)}%`;
// z-score atrybutu `lab` u zawodnika (profil jego grupy stylu) lub null.
const _attrZ = (p, lab, labelsFor) => {
  const L = labelsFor(styleKey(p));
  if (!L || !Array.isArray(p.profile_pos) || p.profile_pos.length !== L.length) return null;
  const i = L.indexOf(lab); const z = i >= 0 ? p.profile_pos[i] : null;
  return typeof z === "number" ? z : null;
};
// RC per rola dla każdej drużyny ligi (kontekst „które miejsce w lidze").
function computeLeagueRoleRC(players, teamOf) {
  const by = {};
  (players || []).forEach((p) => {
    const t = teamOf(p); const r = p.role; const v = Number(p.raw);
    if (!t || !r || !Number.isFinite(v)) return;
    ((by[r] = by[r] || {})[t] = by[r][t] || []).push(v);
  });
  const out = {};
  Object.entries(by).forEach(([r, teams]) => { out[r] = Object.values(teams).map((xs) => _mean(xs)).sort((a, b) => a - b); });
  return out;
}
const _leagueRank = (ctx, role, rc) => {
  const xs = ctx && ctx[role]; if (!xs || xs.length < 4 || rc == null) return null;
  const worse = xs.filter((v) => v < rc - 0.5).length;   // ile drużyn ma słabiej
  return { pos: xs.length - worse, n: xs.length };        // 1 = najlepsze w lidze
};

const HINT_COL = (k) => (k === "exploit" ? C.good : k === "threat" ? C.bad : C.steel);
function HintList({ hints, size = 12 }) {
  if (!hints || !hints.length) return null;
  return (
    <div style={{ display: "grid", gap: 4, marginTop: 6 }}>
      {hints.map((h, i) => (
        <div key={i} style={{ display: "flex", gap: 7, fontSize: size, lineHeight: 1.45, color: C.steelHi }}>
          <span style={{ color: HINT_COL(h.k), flexShrink: 0 }}>{h.k === "threat" ? "!" : "→"}</span><span>{h.t}</span>
        </div>
      ))}
    </div>
  );
}
function LinkCards({ rec, team }) {
  if (!rec || (!rec.weakLink && !rec.strongLink)) return null;
  const Card = ({ l, kind }) => {
    if (!l) return null;
    const col = kind === "weak" ? C.good : C.bad;
    const attrs = kind === "weak" ? l.lo : l.hi;
    return (
      <div className="rp-card" style={{ background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${col}`, borderRadius: 11, padding: "12px 14px" }}>
        <div className="cond" style={{ fontSize: 10.5, letterSpacing: ".06em", color: col, fontWeight: 700 }}>{kind === "weak" ? "NAJSŁABSZE OGNIWO" : "NAJMOCNIEJSZE OGNIWO"}</div>
        <div style={{ fontSize: 14, fontWeight: 700, color: C.bone, margin: "3px 0 4px" }}>{l.label} <span className="disp" style={{ color: tierColor(l.rc), fontSize: 15 }}>RC {l.rc}</span></div>
        <div style={{ fontSize: 12, color: C.steelHi, lineHeight: 1.5 }}>
          {l.rank ? <>W lidze: <b>{l.rank.pos}. miejsce na {l.rank.n}</b> w tej roli. </> : null}
          {attrs && attrs.length
            ? <>Powód: {kind === "weak" ? "mało" : "dużo"} {attrs.map((a) => `„${a.l}" (${_zPct(a.z)}%)`).join(", ")}.</>
            : <>Profil stylu zbliżony do średniej ligi — różnicę robi jakość (RC).</>}
          {kind === "weak" ? " Naturalny kierunek naszej gry." : " Tu unikać strat i pojedynków 1v1."}
        </div>
      </div>
    );
  };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 10, margin: "4px 0 12px" }}>
      <Card l={rec.weakLink} kind="weak" />
      <Card l={rec.strongLink} kind="strong" />
    </div>
  );
}

// Rekomendacje pod KONKRETNEGO przeciwnika: profil rywala (an z computeTeamProfile)
// przełożony na decyzje składowe Rakowa — wskazówki per strefa, konkretni zawodnicy,
// dopasowania ról 1v1. TYLKO ODCZYT policzonych RC/stylu (nie dotyka modelu RC).
function computeOpponentRecommendations(squad, an, labelsFor, leagueCtx) {
  if (!an || !Array.isArray(squad) || !squad.length) return null;
  const LF = labelsFor || (() => null);
  const byRole = {};
  squad.forEach((p) => { const k = roleKey(p); if (k) (byRole[k] = byRole[k] || []).push(p); });
  const realIn = (k) => (byRole[k] || []).filter((p) => !p.rc_estimated && Number.isFinite(Number(p.rc)));
  const bestIn = (k, n = 2) => realIn(k).sort((a, b) => (Number(b.rc) || 0) - (Number(a.rc) || 0)).slice(0, n);
  const rakowRC = {};
  Object.keys(byRole).forEach((k) => { const r = realIn(k); if (r.length) rakowRC[k] = Math.round(_mean(r.map((p) => Number(p.rc)))); });
  const oppRC = {}; (an.roleRC || []).forEach((r) => { if (r && r.role != null && r.n >= 1) oppRC[r.role] = r.rc; });
  const styleByLine = {}; (an.lineStyle || []).forEach((ls) => { styleByLine[ls.line] = ls; });
  const weakRole = an.weakest && an.weakest.role, strongRole = an.strongest && an.strongest.role;

  const matchups = [];
  Object.keys(oppRC).forEach((oppRole) => {
    const ours = OPP_OPPOSE[oppRole];
    if (!ours || rakowRC[ours] == null) return;
    matchups.push({ oppRole, oursRole: ours, oppRC: oppRC[oppRole], oursRC: rakowRC[ours],
      delta: rakowRC[ours] - oppRC[oppRole], line: OPP_LINE_OF_ROLE[oppRole] });
  });
  matchups.sort((a, b) => b.delta - a.delta);

  const recs = matchups.map((m) => {
    const ourLabel = ROLE_LABEL[m.oursRole] || m.oursRole;
    const oppLabel = ROLE_LABEL[m.oppRole] || m.oppRole;
    const players = bestIn(m.oursRole, 2);
    const ls = styleByLine[STYLE_OF_ROLE[m.oppRole]] || styleByLine[m.line];
    const lo = ls && ls.lo && ls.lo.length ? ls.lo.map((x) => x.l).join(", ") : "";
    const predHi = ls && ls.predict != null && ls.predict > 0.6 && ls.n >= 2;
    let kind, headline, why;
    if (m.delta >= 4) {
      kind = "atak";
      headline = `Obciążaj: ich ${oppLabel} (RC ${m.oppRC}) — nasze ${ourLabel} ma RC ${m.oursRC} (+${m.delta})`;
      why = `Przewaga ${m.delta} pkt RC w tym pojedynku${m.oppRole === weakRole ? " — to ich najsłabsze ogniwo" : ""}. Kieruj grę w tę strefę.`
        + (lo ? ` W strefie „${(ls && ls.label) || m.line}" robią mało: „${lo}" — jest tam wolna przestrzeń.` : "")
        + (predHi ? ` Linia bardzo jednorodna (podob. ${Math.round(ls.predict * 100)}%) — styl przewidywalny.` : "");
    } else if (m.delta <= -4) {
      kind = "uwaga";
      headline = `Uważaj: ich ${oppLabel} (RC ${m.oppRC}) — nasze ${ourLabel} RC ${m.oursRC} (${m.delta})`;
      why = `Rywal ma przewagę ${Math.abs(m.delta)} pkt RC${m.oppRole === strongRole ? " — to ich najmocniejsza rola" : ""}. Unikaj pojedynków 1v1, rozważ asekurację lub podwojenie krycia.`;
    } else {
      kind = "rowno";
      headline = `Wyrównanie: nasze ${ourLabel} (RC ${m.oursRC}) vs ich ${oppLabel} (RC ${m.oppRC})`;
      why = `Różnica ${m.delta >= 0 ? "+" : ""}${m.delta} pkt RC — strefa neutralna, zdecydują detale i forma dnia.`;
    }
    // Konkretne wskazówki: słabe atrybuty TEJ roli rywala ↔ mocne atrybuty naszych w tej strefie.
    const hints = [];
    const rs = (an.roleStyle && an.roleStyle[m.oppRole]) || ls;
    const ours = bestIn(m.oursRole, 3);
    if (rs && Array.isArray(rs.all)) {
      const theirLo = rs.all.filter((x) => x.z < -0.25).sort((a, b) => a.z - b.z).slice(0, 4);
      const theirHi = rs.all.filter((x) => x.z > 0.4).sort((a, b) => b.z - a.z).slice(0, 4);
      // Nasi ŚO i bramkarz nie „atakują" słabości rywala — dla nich tylko ostrzeżenia.
      const canExploit = !["ŚO", "Bramka"].includes(m.oursRole);
      theirLo.forEach((w) => {
        if (!canExploit || hints.filter((h) => h.k === "exploit").length >= 2) return;
        const ex = EXPLOIT[w.l]; if (!ex) return;
        let best = null;
        ours.forEach((p) => ex[0].forEach((lab) => {
          const z = _attrZ(p, lab, LF); if (z != null && z > 0.25 && (!best || z > best.z)) best = { p, lab, z };
        }));
        if (best) hints.push({ k: "exploit", t: `Ich ${oppLabel.toLowerCase()} słabo: „${w.l}" (${_pctS(w.z)} ligi) → ${best.p.name} mocny w „${best.lab}" (${_pctS(best.z)}) — ${ex[1]}.` });
      });
      theirHi.forEach((h) => {
        if (hints.filter((x) => x.k === "threat").length >= 1) return;
        const need = THREAT[h.l]; if (!need) return;
        let worst = null;
        ours.forEach((p) => need.forEach((lab) => {
          const z = _attrZ(p, lab, LF); if (z != null && z < -0.25 && (!worst || z < worst.z)) worst = { p, lab, z };
        }));
        if (worst) hints.push({ k: "threat", t: `Uwaga: ich ${oppLabel.toLowerCase()} mocni w „${h.l}" (${_pctS(h.z)}), a ${worst.p.name} słabiej w „${worst.lab}" (${_pctS(worst.z)}) — asekuracja / podwojenie.` });
      });
      if (!hints.length && theirLo.length) hints.push({ k: "info", t: `Najsłabszy element ich roli „${oppLabel}": „${theirLo[0].l}" (${_pctS(theirLo[0].z)} ligi).` });
    }
    return { ...m, kind, ourLabel, oppLabel, players, headline, why, hints };
  });

  // Najsłabsze / najmocniejsze ogniwo rywala z POWODEM i kontekstem ligi.
  const linkOf = (r) => {
    if (!r) return null;
    const rs = an.roleStyle && an.roleStyle[r.role];
    const lo = rs ? rs.all.filter((x) => x.z < -0.25).sort((a, b) => a.z - b.z).slice(0, 2) : [];
    const hi = rs ? rs.all.filter((x) => x.z > 0.4).sort((a, b) => b.z - a.z).slice(0, 2) : [];
    return { role: r.role, label: ROLE_LABEL[r.role] || r.role, rc: r.rc, n: r.n, lo, hi, rank: _leagueRank(leagueCtx, r.role, r.rc) };
  };

  const byOurRole = {};
  recs.forEach((r) => { byOurRole[r.oursRole] = r; });
  return {
    recs,
    attack: recs.filter((r) => r.kind === "atak"),
    caution: recs.filter((r) => r.kind === "uwaga"),
    matchups, byOurRole, hasData: recs.length > 0,
    weakLink: linkOf(an.weakest), strongLink: linkOf(an.strongest),
  };
}

function OpponentView({ data, oppTeam, setOppTeam }) {
  const BASE = "Ekstraklasa (PL)";
  const pool = Array.isArray(data.pool) ? data.pool : [];
  const labelsFor = (line) => (data.meta && data.meta.style_labels ? data.meta.style_labels[line] : null);

  // Aktualny klub (team_now, z bieżącego sezonu) ma pierwszeństwo nad klubem z danych
  // bazowych (team, zeszły sezon) — żeby składy uwzględniały letnie transfery. Gdy mapy
  // aktualnych składów nie ma (np. brak tokenu), spadamy do danych bazowych.
  const useNow = useMemo(() => pool.some((p) => p.lg === BASE && p.team_now), [pool]);
  const teamOf = (p) => (useNow ? p.team_now : p.team);
  // Wyklucz TYLKO Raków — ale nie drużyny z Krakowa! „Kraków"/„Krakow" zawiera podciąg
  // „raków", więc luźne /raków/ omyłkowo wycinało Wieczystą i Wisłę Kraków. Kotwiczymy
  // na początku nazwy (Raków Częstochowa zaczyna się od „Raków"; kluby z Krakowa nie).
  const isRakow = (t) => /^\s*rak[oó]w\b/i.test(t || "");
  const teams = useMemo(() => {
    const s = new Set();
    pool.forEach((p) => { const t = teamOf(p); if (p.lg === BASE && t && !isRakow(t)) s.add(t); });
    // Dołóż WSZYSTKIE aktualne drużyny Ekstraklasy z rostera (herby) — także te bez
    // danych StatsBomb (Cracovia, Wisła Kraków: brak w bazie i w bieżącym feedzie).
    // Będą wybieralne, a przy braku danych pokażemy wyjaśnienie zamiast je chować.
    const crests = (data.meta && data.meta.ekstra_crests) || {};
    Object.keys(crests).forEach((t) => { if (t && !isRakow(t)) s.add(t); });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [pool, useNow, data]);

  const team = teams.includes(oppTeam) ? oppTeam : (teams[0] || "");
  const players = useMemo(() => pool.filter((p) => p.lg === BASE && teamOf(p) === team), [pool, team, useNow]);
  // Drużyna oparta na WSTĘPNYCH metrykach bieżącego sezonu (beniaminek / brak danych
  // bazowych) — mała próba, mocno ściągnięta. Front oznacza to wyraźnie.
  const provisional = useMemo(() => players.length > 0 && players.every((p) => p.provisional), [players]);

  const an = useMemo(() => computeTeamProfile(players, labelsFor), [players]);
  const leagueCtx = useMemo(() => computeLeagueRoleRC(pool.filter((p) => p.lg === BASE), teamOf), [pool, useNow]);
  const rec = useMemo(() => computeOpponentRecommendations(data.squad, an, labelsFor, leagueCtx), [data.squad, an, leagueCtx]);
  // Realna wartość CAŁEGO składu z Transfermarktu (pipeline: fetch_team_values.py) — gdy jest, bije próbkę.
  const realVal = (data.meta && data.meta.team_values && data.meta.team_values[team]) || null;

  const tipColor = (k) => (k === "luka" ? C.good : k === "uwaga" ? C.warn : k === "przewidywalnosc" ? C.blueHi : C.steelHi);
  const barRC = (rc) => `${Math.max(4, Math.min(100, rc))}%`;
  const crestOf = (t) => (data.meta && data.meta.ekstra_crests ? data.meta.ekstra_crests[t] : null);
  const generated = (data.meta && data.meta.generated) || "";

  return (
    <div>
     <div className="opp-screen">
      <Lead>Profil stylu rywala liczony na żywo z danych Ekstraklasy: jak grają per linia, gdzie mają jakość, gdzie lukę i jak przewidywalny jest ich styl. Wskazówki są <b>obserwacjami z danych</b> — ustawienie zostaje po stronie sztabu.</Lead>

      <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "18px 0 6px", flexWrap: "wrap" }}>
        <span className="mono" style={{ fontSize: 11, letterSpacing: 1.5, color: C.steel }}>PRZECIWNIK</span>
        {(() => { const cid = crestOf(team); return cid ? <Crest id={cid} size={26} /> : null; })()}
        <select value={team} onChange={(e) => setOppTeam(e.target.value)}
          style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 9, padding: "9px 13px", fontSize: 13.5, minWidth: 240 }}>
          {teams.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <span style={{ fontSize: 12, color: C.steel }}>{players.length} zawodników w danych</span>
        {an && (
          <button onClick={() => window.print()}
            style={{ marginLeft: "auto", background: C.red, color: "#fff", border: "none", borderRadius: 9,
              padding: "9px 16px", fontSize: 13, cursor: "pointer", fontWeight: 700, whiteSpace: "nowrap" }}>
            ⭳ Raport PDF
          </button>
        )}
      </div>

      {provisional && (
        <div style={{ marginTop: 12, display: "flex", alignItems: "flex-start", gap: 9,
          background: `${C.warn}14`, border: `1px solid ${C.warn}55`, borderRadius: 10,
          padding: "10px 14px", fontSize: 12.5, color: C.steelHi, lineHeight: 1.5, maxWidth: 860 }}>
          <span style={{ color: C.warn, fontSize: 15, flexShrink: 0 }}>⚠</span>
          <span><b style={{ color: C.warn }}>Dane wstępne.</b> Ta drużyna to beniaminek / brak danych z poprzedniego sezonu Ekstraklasy — profil liczony z <b style={{ color: C.bone }}>bieżącego sezonu</b> na małej próbie (mocno ściągnięty w stronę średniej). Traktuj jako orientacyjny; dopełni się z kolejnymi kolejkami.</span>
        </div>
      )}

      {!an ? (
        <div style={{ marginTop: 16, display: "flex", alignItems: "flex-start", gap: 10,
          background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "14px 16px",
          fontSize: 13, color: C.steelHi, lineHeight: 1.55, maxWidth: 780 }}>
          <span style={{ color: C.steel, fontSize: 15, flexShrink: 0 }}>ℹ</span>
          <span><b style={{ color: C.bone }}>Brak danych StatsBomb dla tej drużyny.</b> To beniaminek lub drużyna, której StatsBomb nie ma w danych zeszłego sezonu, a bieżącego jeszcze nie zebrał w całości (feed napełnia się kolejka po kolejce). Profil policzymy automatycznie, gdy pojawią się mecze tej drużyny — dołączy jako „dane wstępne". Drużyny z zebranym bieżącym sezonem (np. świeżo wprowadzone) już się liczą.</span>
        </div>
      ) : (
        <>
          {/* Kafle podsumowania */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, margin: "16px 0 6px" }}>
            <Tile label="Średnie RC drużyny" val={an.overallRC} color={tierColor(an.overallRC)}
              sub={`z ${an.nPlayers} zaw. z danymi`}
              hint="Średni percentyl zawodników z danymi StatsBomb. UWAGA: przy małej/nierównej próbce drużyny Ekstraklasy skupiają się blisko siebie — to zgrubny wskaźnik, nie precyzyjny ranking." />
            {realVal && Number(realVal.total) > 0 ? (
              <Tile label={realVal.src === "estimate" ? "Wartość rynkowa (szac.)" : "Wartość rynkowa (TM)"} val={`${realVal.src === "estimate" ? "≈" : ""}€${realVal.total}M`} color={C.proxy}
                sub={`cały skład${realVal.src === "estimate" ? " · szacunek" : ""}${realVal.n ? ` · ${realVal.n} zaw.` : ""}`}
                hint={realVal.src === "estimate" ? "Szacunkowa łączna wartość składu (brak pewnego źródła z Transfermarktu — klub beniaminek). Przybliżenie na bazie rankingu wartości Ekstraklasy; podaj dokładną liczbę z TM, a wpiszę ją na sztywno." : "Łączna wartość rynkowa CAŁEGO składu klubu z Transfermarktu (suma wycen wszystkich zawodników klubu), nie tylko próbki z danymi StatsBomb. Źródło: Transfermarkt przez pipeline."} />
            ) : (
              <Tile label="Wartość próbki (TM)" val={an.squadMv > 0 ? `≈€${an.squadMv}M` : "—"} color={C.steelHi}
                sub={`tylko ${an.nPlayers} zaw. z danymi`}
                hint="UWAGA: to NIE jest pełna wartość klubu z Transfermarktu — to suma wartości TYLKO tych zawodników, których mamy w danych StatsBomb (zwykle kilkunastu z ~25). Realna wartość całego składu na TM jest WYŻSZA. Pełna wartość dołączy po najbliższym odświeżeniu (pipeline dociąga ją z Transfermarktu)." />
            )}
            <Tile label="Przewidywalność stylu" val={an.predictability != null ? `${Math.round(an.predictability * 100)}%` : "—"}
              color={an.predictability != null && an.predictability > 0.6 ? C.blueHi : C.steelHi}
              hint="Podobieństwo stylu w liniach — wysokie = jednorodni, przewidywalni." />
            <Tile label="Najsłabsza rola" val={an.weakest ? (roleName({ role: an.weakest.role }) || an.weakest.role) : "—"}
              sub={an.weakest ? `RC ${an.weakest.rc}` : ""} color={C.good} />
            <Tile label="Najmocniejsza rola" val={an.strongest ? (roleName({ role: an.strongest.role }) || an.strongest.role) : "—"}
              sub={an.strongest ? `RC ${an.strongest.rc}` : ""} color={C.warn} />
          </div>

          <SectionLabel>Jakość per rola (RC)</SectionLabel>
          <div style={{ display: "grid", gap: 7, maxWidth: 620 }}>
            {an.roleRC.map((r) => (
              <div key={r.role} style={{ display: "grid", gridTemplateColumns: "130px 1fr 64px", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 12.5, color: C.bone }}>{roleName({ role: r.role }) || r.role}
                  <span style={{ color: C.steel, fontSize: 11 }}> · {r.n}</span></span>
                <div style={{ height: 10, background: C.panel2, borderRadius: 5, overflow: "hidden" }}>
                  <div style={{ height: "100%", width: barRC(r.rc), background: tierColor(r.rc) }} />
                </div>
                <span className="disp" style={{ fontSize: 15, color: tierColor(r.rc) }}>{r.rc}</span>
              </div>
            ))}
          </div>

          <SectionLabel>Styl gry per linia (vs średnia Ekstraklasy)</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 12 }}>
            {an.lineStyle.map((ls) => (
              <div key={ls.line} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "13px 15px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
                  <b style={{ fontSize: 13.5, color: C.bone }}>{ls.label || ls.line}</b>
                  {ls.predict != null && (
                    <span className="mono" style={{ fontSize: 10.5, color: ls.predict > 0.6 ? C.blueHi : C.steel }}>
                      przewid. {Math.round(ls.predict * 100)}%</span>
                  )}
                </div>
                {ls.hi.length ? (
                  <div style={{ fontSize: 12, color: C.steelHi, marginBottom: 4 }}>
                    <span style={{ color: C.good, fontWeight: 700 }}>dużo:</span> {ls.hi.map((h) => h.l).join(", ")}
                  </div>
                ) : null}
                {ls.lo.length ? (
                  <div style={{ fontSize: 12, color: C.steelHi }}>
                    <span style={{ color: C.bad, fontWeight: 700 }}>mało:</span> {ls.lo.map((h) => h.l).join(", ")}
                  </div>
                ) : null}
                {!ls.hi.length && !ls.lo.length ? (
                  <div style={{ fontSize: 12, color: C.steel }}>Profil zbliżony do średniej ligi.</div>
                ) : null}
              </div>
            ))}
          </div>

          <SectionLabel>Wskazówki (z danych — sztab decyduje)</SectionLabel>
          <div style={{ display: "grid", gap: 8, maxWidth: 820 }}>
            {an.tips.length ? an.tips.map((tp, i) => (
              <div key={i} style={{ display: "flex", gap: 10, alignItems: "flex-start", background: C.panel,
                border: `1px solid ${C.line}`, borderLeft: `3px solid ${tipColor(tp.k)}`, borderRadius: 9, padding: "10px 13px" }}>
                <span style={{ color: tipColor(tp.k), fontSize: 14, flexShrink: 0 }}>▸</span>
                <span style={{ fontSize: 13, color: C.bone, lineHeight: 1.5 }}>{tp.t}</span>
              </div>
            )) : <Empty>Za mało sygnału, by wygenerować wskazówki dla tej drużyny.</Empty>}
          </div>

          {rec && rec.hasData && (
            <>
              <SectionLabel>Rekomendacje pod skład — {team}</SectionLabel>
              <div style={{ fontSize: 12.5, color: C.steel, marginBottom: 10, maxWidth: 820, lineHeight: 1.5 }}>
                Profil rywala przełożony na decyzje składowe: gdzie mamy przewagę (obciążać), gdzie rywal jest mocniejszy (asekuracja) i kogo wystawić w danej strefie. Aktualizuje się z wyborem przeciwnika. To wsparcie z danych — decyzja zostaje przy trenerze.
              </div>
              <div style={{ maxWidth: 820 }}><LinkCards rec={rec} team={team} /></div>
              <div style={{ display: "grid", gap: 10, maxWidth: 820 }}>
                {[...rec.attack, ...rec.caution].map((r, i) => (
                  <div key={i} style={{ background: C.panel, border: `1px solid ${C.line}`,
                    borderLeft: `3px solid ${r.kind === "atak" ? C.good : C.warn}`, borderRadius: 11, padding: "13px 15px" }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 9, marginBottom: 6, flexWrap: "wrap" }}>
                      <span className="cond" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: ".06em",
                        color: r.kind === "atak" ? C.good : C.warn, flexShrink: 0 }}>{r.kind === "atak" ? "Obciążaj" : "Uważaj"}</span>
                      <span style={{ fontSize: 14, fontWeight: 600, color: C.bone, lineHeight: 1.35 }}>{r.headline}</span>
                    </div>
                    <div style={{ fontSize: 12.5, color: C.steelHi, lineHeight: 1.55, marginBottom: r.players.length ? 9 : 0 }}>{r.why}<HintList hints={r.hints} /></div>
                    {r.players.length > 0 && (
                      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", alignItems: "center" }}>
                        <span style={{ fontSize: 11, color: C.steel }}>{r.kind === "atak" ? "Wystaw:" : "Zabezpiecz:"}</span>
                        {r.players.map((p) => (
                          <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.panel2,
                            border: `1px solid ${C.line}`, borderRadius: 8, padding: "3px 9px", fontSize: 12 }}>
                            <b style={{ color: C.bone, fontWeight: 600 }}>{p.name}</b>
                            <span style={{ color: C.steel }}>{p.pos}</span>
                            <span className="disp" style={{ color: tierColor(p.rc), fontSize: 13 }}>{p.rc}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {!rec.attack.length && !rec.caution.length && (
                  <Empty>Brak wyraźnych przewag/luk strefowych — pojedynki wyrównane (zob. dopasowania 1v1 niżej).</Empty>
                )}
                {rec.recs.filter((r) => r.kind === "rowno" && r.hints && r.hints.some((h) => h.k !== "info")).length > 0 && (
                  <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "12px 15px" }}>
                    <div className="cond" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: ".06em", color: C.warn, marginBottom: 4 }}>Strefy wyrównane — gdzie szukać detalu</div>
                    {rec.recs.filter((r) => r.kind === "rowno" && r.hints && r.hints.some((h) => h.k !== "info")).map((r, i) => (
                      <div key={i} style={{ marginTop: 6 }}>
                        <div style={{ fontSize: 12.5, color: C.bone, fontWeight: 600 }}>{r.ourLabel} vs {r.oppLabel}</div>
                        <HintList hints={r.hints.filter((h) => h.k !== "info")} />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ marginTop: 14, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px", maxWidth: 820 }}>
                <div className="cond" style={{ fontSize: 11, letterSpacing: ".05em", color: C.steel, fontWeight: 640, marginBottom: 12 }}>Dopasowania ról 1v1 — Raków vs {team}</div>
                <div style={{ display: "grid", gap: 9 }}>
                  {rec.recs.map((m, i) => {
                    const adv = m.delta >= 0, strong = Math.abs(m.delta) >= 4;
                    return (
                      <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 74px 1fr", alignItems: "center", gap: 12 }}>
                        <span style={{ fontSize: 12.5, color: C.bone, textAlign: "right", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {m.ourLabel} <b className="disp" style={{ color: tierColor(m.oursRC), fontSize: 14 }}>{m.oursRC}</b></span>
                        <span className="disp" style={{ textAlign: "center", fontSize: 15,
                          color: strong ? (adv ? C.good : C.warn) : C.steel }}>{adv ? "+" : ""}{m.delta}</span>
                        <span style={{ fontSize: 12.5, color: C.steelHi, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          <b className="disp" style={{ color: tierColor(m.oppRC), fontSize: 14 }}>{m.oppRC}</b> {m.oppLabel}</span>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11, color: C.steel, marginTop: 12, lineHeight: 1.5 }}>Różnica RC w opozycji pozycyjnej (nasze skrzydło ⟷ ich boczna obrona, nasze 10/9 ⟷ ich środkowi obrońcy itd.). ≥ +4 = realna przewaga strefy do obciążania; ≤ −4 = strefa ryzyka.</div>
              </div>
            </>
          )}

          <Note>RC = jakość względem Ekstraklasy (percentyl metryk per rola). „Dużo/mało" = odchylenie stylu (z-score) danej linii od średniej ligi — nazwy atrybutów z modelu. „Przewidywalność" = podobieństwo stylu zawodników w linii; wysokie oznacza jednorodność, nie słabość. To analiza opisowa rywala i punkty zaczepienia — wybór formacji i składu zostaje przy trenerze. Skład = zawodnicy grający w klubie w BIEŻĄCYM sezonie (z meczów PL1); metryki liczone z sezonu poprzedniego, bo bieżący ma jeszcze za mało danych. Uwaga: zawodnik, który latem przyszedł spoza Ekstraklasy, pojawi się dopiero, gdy uzbiera dość minut w tym sezonie.</Note>
        </>
      )}
     </div>

      {an && <OpponentReportDoc team={team} an={an} nPlayers={players.length} generated={generated} />}
    </div>
  );
}

// Drukowalny raport przeciwnika (jasny, pod biały papier). Widoczny wyłącznie przy druku
// (window.print()) — na ekranie schowany. Odbudowuje analizę z `an` w czytelnej formie.
function OpponentReportDoc({ team, an, nPlayers, generated }) {
  const rn = (role) => roleName({ role }) || role;
  return (
    <div className="opp-print" style={{ display: "none", background: "#fff", color: "#111", borderRadius: 8, padding: "28px 30px", maxWidth: 900 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: "2px solid #E4022B", paddingBottom: 12, marginBottom: 18 }}>
        <div>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: ".01em" }}>Raport przeciwnika — {team}</div>
          <div className="rp-muted" style={{ fontSize: 12.5, marginTop: 3 }}>
            Profil stylu i jakości · {nPlayers} zawodników w danych{generated ? ` · dane: ${generated}` : ""}
          </div>
        </div>
        <div style={{ fontSize: 11, color: "#E4022B", fontWeight: 800, letterSpacing: 1 }}>RAKÓW SCOUT</div>
      </div>

      {/* Podsumowanie */}
      <div className="rp-section" style={{ marginBottom: 16 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
          <tbody>
            <tr style={{ borderTop: "1px solid #f0f0f0" }}>
              <td className="rp-muted" style={{ padding: "5px 6px", width: 220 }}>Średnie RC drużyny</td>
              <td style={{ padding: "5px 6px", fontWeight: 800 }}>{an.overallRC}</td>
            </tr>
            <tr style={{ borderTop: "1px solid #f0f0f0" }}>
              <td className="rp-muted" style={{ padding: "5px 6px" }}>Przewidywalność stylu</td>
              <td style={{ padding: "5px 6px", fontWeight: 700 }}>{an.predictability != null ? `${Math.round(an.predictability * 100)}%` : "—"}</td>
            </tr>
            <tr style={{ borderTop: "1px solid #f0f0f0" }}>
              <td className="rp-muted" style={{ padding: "5px 6px" }}>Najsłabsza rola</td>
              <td style={{ padding: "5px 6px", fontWeight: 700 }}>{an.weakest ? `${rn(an.weakest.role)} (RC ${an.weakest.rc}, ${an.weakest.n} zaw.)` : "—"}</td>
            </tr>
            <tr style={{ borderTop: "1px solid #f0f0f0" }}>
              <td className="rp-muted" style={{ padding: "5px 6px" }}>Najmocniejsza rola</td>
              <td style={{ padding: "5px 6px", fontWeight: 700 }}>{an.strongest ? `${rn(an.strongest.role)} (RC ${an.strongest.rc})` : "—"}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Jakość per rola */}
      <div className="rp-section" style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: "#E4022B", borderBottom: "1px solid #eee", paddingBottom: 4, marginBottom: 8 }}>Jakość per rola (RC)</div>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ color: "#666", textAlign: "left", fontSize: 10.5, textTransform: "uppercase", letterSpacing: ".04em" }}>
              <th style={{ padding: "3px 6px" }}>Rola</th><th style={{ padding: "3px 6px" }}>Zaw.</th><th style={{ padding: "3px 6px" }}>RC</th>
            </tr>
          </thead>
          <tbody>
            {an.roleRC.map((r) => (
              <tr key={r.role} style={{ borderTop: "1px solid #f0f0f0" }}>
                <td style={{ padding: "4px 6px", fontWeight: 600 }}>{rn(r.role)}</td>
                <td className="rp-muted" style={{ padding: "4px 6px" }}>{r.n}</td>
                <td style={{ padding: "4px 6px", fontWeight: 700 }}>{r.rc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Styl per linia */}
      <div className="rp-section" style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: "#E4022B", borderBottom: "1px solid #eee", paddingBottom: 4, marginBottom: 8 }}>Styl gry per linia (vs średnia Ekstraklasy)</div>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ color: "#666", textAlign: "left", fontSize: 10.5, textTransform: "uppercase", letterSpacing: ".04em" }}>
              <th style={{ padding: "3px 6px" }}>Linia</th><th style={{ padding: "3px 6px" }}>Dużo</th>
              <th style={{ padding: "3px 6px" }}>Mało</th><th style={{ padding: "3px 6px" }}>Przewid.</th>
            </tr>
          </thead>
          <tbody>
            {an.lineStyle.map((ls) => (
              <tr key={ls.line} style={{ borderTop: "1px solid #f0f0f0" }}>
                <td style={{ padding: "4px 6px", fontWeight: 700 }}>{ls.label || ls.line}</td>
                <td style={{ padding: "4px 6px" }}>{ls.hi.length ? ls.hi.map((h) => h.l).join(", ") : "—"}</td>
                <td style={{ padding: "4px 6px" }}>{ls.lo.length ? ls.lo.map((h) => h.l).join(", ") : "—"}</td>
                <td className="rp-muted" style={{ padding: "4px 6px" }}>{ls.predict != null ? `${Math.round(ls.predict * 100)}%` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Wskazówki */}
      <div className="rp-section" style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: "#E4022B", borderBottom: "1px solid #eee", paddingBottom: 4, marginBottom: 8 }}>Wskazówki (z danych — sztab decyduje)</div>
        {an.tips.length ? (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.6 }}>
            {an.tips.map((tp, i) => <li key={i} style={{ marginBottom: 4 }}>{tp.t}</li>)}
          </ul>
        ) : <div className="rp-muted" style={{ fontSize: 12.5 }}>Za mało sygnału, by wygenerować wskazówki dla tej drużyny.</div>}
      </div>

      <div className="rp-muted" style={{ fontSize: 10, marginTop: 12, borderTop: "1px solid #eee", paddingTop: 8, lineHeight: 1.5 }}>
        RC = jakość względem Ekstraklasy (percentyl metryk per rola). „Dużo/mało" = odchylenie stylu (z-score) linii od średniej ligi. „Przewidywalność" = jednorodność stylu w linii (wysokie = łatwiejszy do rozpracowania). Analiza opisowa — wybór formacji i składu zostaje przy trenerze. Skład wg bieżącego sezonu, metryki z sezonu poprzedniego. Raport z narzędzia skautingowego Rakowa.
      </div>
    </div>
  );
}

// Kafel statystyki (podsumowanie przeciwnika)
function Tile({ label, val, sub, color = C.bone, hint }) {
  return (
    <div title={hint || ""} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "12px 14px" }}>
      <div className="mono" style={{ fontSize: 10, letterSpacing: 1, color: C.steel, textTransform: "uppercase" }}>{label}</div>
      <div className="disp" style={{ fontSize: 22, color, marginTop: 4, lineHeight: 1.1 }}>{val}</div>
      {sub ? <div style={{ fontSize: 11, color: C.steel, marginTop: 2 }}>{sub}</div> : null}
    </div>
  );
}

// ============================ PORÓWNANIE ZESPÓŁ-DO-ZESPOŁU ============================
// Dwie drużyny obok siebie (domyślnie Raków vs rywal). Czyta te same policzone profile
// co „Przeciwnik" (RC per rola, styl per linia, przewidywalność) — ZERO zmian w RC.
// Raków bierzemy ze składu (raw = rc, bez „b.d."), rywali z puli po aktualnym klubie.
// ============================ DANE EVENTOWE (Faza 2) ============================
// Packing, łamanie linii (B1/B2/B3) i strefy przyjęć — z danych eventowych + 360
// StatsBomb (moduł scripts/fetch_events_statsbomb.py, tryb 'season'). Osobny wymiar
// taktyczny, świadomie NIE wchodzi do RC. Percentyle liczone vs Ekstraklasa.
const EV_METRICS = [
  ["packing", "Packing /90", "Rywale minięci celnym podaniem (z 360) — ile obrońców wyłączono z gry."],
  ["linebreaks", "Łamanie linii /90", "Ile linii obrony rywala przecina podanie (B1/B2/B3)."],
  ["recv_final3", "Przyjęcia w tercji /90", "Przyjęcia piłki w ostatniej tercji boiska."],
  ["recv_box", "Przyjęcia w polu karnym /90", "Przyjęcia w polu karnym rywala."],
  ["passes_fwd", "Podania do przodu /90", "Celne podania progresujące (do przodu)."],
];
function EventsView({ data, photoOf = () => null, setSel, setView }) {
  const [metric, setMetric] = useState("packing");
  const [scope, setScope] = useState("rakow");   // rakow | liga
  const pctColor = (v) => (v == null ? C.steel : v >= 70 ? C.good : v >= 40 ? C.warn : C.bad);
  const evVal = (p) => (p.ev ? p.ev[metric + "_90"] : null);
  const evPct = (p) => (p.ev && p.ev.pct ? p.ev.pct[metric] : null);

  const rows = useMemo(() => {
    const squad = (data.squad || []).filter((s) => s.ev);
    const pool = (data.pool || []).filter((p) => p.ev && (p.lg || "").startsWith("Ekstraklasa"));
    const src = scope === "rakow" ? squad : pool;
    return [...src].sort((a, b) => (evPct(b) ?? -1) - (evPct(a) ?? -1)).slice(0, scope === "rakow" ? 40 : 60);
  }, [data, scope, metric]);

  if (!(data.meta && data.meta.ev_available)) {
    return (
      <div>
        <Lead>Dane eventowe (Faza 2): packing, łamanie linii B1/B2/B3 i strefy przyjęć — z eventów i danych 360 StatsBomb. Osobny wymiar taktyczny, świadomie <b>nie wchodzi do RC</b> (RC zostaje czysto techniczne).</Lead>
        <div style={{ marginTop: 16, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11,
          padding: "14px 16px", fontSize: 13, color: C.steelHi, lineHeight: 1.55, maxWidth: 780 }}>
          <b style={{ color: C.bone }}>Brak danych eventowych w tym zestawie.</b> Moduł jest gotowy — uruchom <span className="mono">python scripts/fetch_events_statsbomb.py probe</span> (walidacja na jednym meczu), potem <span className="mono">season</span> (pełna Ekstraklasa → CSV), i odśwież pipeline. Metryki pojawią się tutaj automatycznie.
        </div>
      </div>
    );
  }

  const mDef = EV_METRICS.find((m) => m[0] === metric) || EV_METRICS[0];
  return (
    <div>
      <Lead>Packing, łamanie linii i strefy przyjęć — z eventów i danych 360 StatsBomb. Percentyle względem Ekstraklasy. To wymiar <b>taktyczny/kreacyjny</b>, obok RC — pokazuje, kto realnie przełamuje linie i wchodzi w groźne strefy.</Lead>

      <div style={{ display: "flex", gap: 6, margin: "16px 0 10px", flexWrap: "wrap", alignItems: "center" }}>
        <span className="mono" style={{ fontSize: 10.5, letterSpacing: 1, color: C.steel, marginRight: 2 }}>ZBIÓR</span>
        {[["rakow", "Skład Rakowa"], ["liga", "Cała Ekstraklasa"]].map(([k, l]) => (
          <button key={k} onClick={() => setScope(k)} style={{ background: scope === k ? C.red : "transparent",
            color: scope === k ? "#fff" : C.steel, border: `1px solid ${scope === k ? C.red : C.line}`,
            borderRadius: 8, padding: "5px 11px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>{l}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
        <span className="mono" style={{ fontSize: 10.5, letterSpacing: 1, color: C.steel, marginRight: 2 }}>METRYKA</span>
        {EV_METRICS.map(([k, l]) => (
          <button key={k} onClick={() => setMetric(k)} style={{ background: metric === k ? C.red : "transparent",
            color: metric === k ? "#fff" : C.steel, border: `1px solid ${metric === k ? C.red : C.line}`,
            borderRadius: 8, padding: "5px 10px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>{l.replace(" /90", "")}</button>
        ))}
      </div>
      <div style={{ fontSize: 12, color: C.steel, marginBottom: 10 }}>{mDef[2]} Sortowanie: <b style={{ color: C.steelHi }}>{mDef[1]}</b> (percentyl vs liga).</div>

      {rows.length === 0 ? (
        <Empty>Brak zawodników z danymi eventowymi w tym zbiorze.</Empty>
      ) : (
        <div style={{ display: "grid", gap: 7 }}>
          {rows.map((p) => {
            const pct = evPct(p), val = evVal(p);
            const jump = () => { const s = (data.squad || []).find((x) => x.id === p.id); if (s) { setSel(s); setView("match"); } };
            return (
              <div key={p.id} className="rowh" style={{ background: C.panel, border: `1px solid ${C.line}`,
                borderRadius: 11, padding: "11px 14px", display: "grid",
                gridTemplateColumns: "1.4fr 1.4fr 0.5fr", gap: 12, alignItems: "center" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: C.bone, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {p.name}{p.pos ? <span className="mono" style={{ fontSize: 10.5, color: C.redHi, fontWeight: 700 }}> {p.pos}</span> : null}
                  </div>
                  <div style={{ fontSize: 10.5, color: C.steel, marginTop: 2 }}>
                    {scope === "liga" ? `${p.team_now || p.team || p.lg} · ` : ""}{roleName(p) || ""}{p.ev && p.ev.minutes ? ` · ${Math.round(p.ev.minutes)}′ ev` : ""}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <div style={{ flex: 1, height: 8, background: C.panel2, borderRadius: 4, overflow: "hidden" }}>
                    <div style={{ width: `${pct == null ? 0 : Math.max(3, pct)}%`, height: "100%", background: pctColor(pct) }} />
                  </div>
                  <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: pctColor(pct), width: 34, textAlign: "right" }}>
                    {pct == null ? "—" : `${pct}c`}
                  </span>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="disp" style={{ fontSize: 17, color: C.bone }}>{val == null ? "—" : val.toFixed(1)}</div>
                  <div style={{ fontSize: 9, color: C.steel }}>/90</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Note>Źródło: eventy + dane 360 StatsBomb (pozycje wszystkich zawodników w momencie akcji), przeliczone per 90 minut i na percentyl względem Ekstraklasy (np. „82c" = lepszy od 82% ligi). Packing i łamanie linii liczone z realnego ustawienia rywala (nie z przybliżenia). To wymiar <b>kreacji/przełamywania</b> — celowo oddzielony od RC, które zostaje czysto techniczne. Dane pojawiają się po uruchomieniu modułu Faza 2 (season) i odświeżeniu.</Note>
    </div>
  );
}

// ===================== PORÓWNANIE: DWA EDYTOWALNE BOISKA =====================
// Prośba sztabu (12.2026): Raków vs rywal — wybór struktury i personalny wybór graczy.
// x/y w % (y: 0 = bramka rywala / atak, 100 = własna bramka). pos = pozycje preferowane.
const PITCH_FORMATIONS = {
  "1-3-4-3": [
    ["GK", "GK", 50, 91, ["GK"]], ["LCB", "LŚO", 26, 73, ["CB"]], ["CCB", "ŚO", 50, 76, ["CB"]], ["RCB", "PŚO", 74, 73, ["CB"]],
    ["LWB", "LWB", 9, 47, ["WM", "WB"]], ["LCM", "ŚP", 37, 51, ["DM", "CM"]], ["RCM", "ŚP", 63, 51, ["CM", "DM"]], ["RWB", "PWB", 91, 47, ["WM", "WB"]],
    ["LW", "LS", 22, 22, ["AM", "W"]], ["ST", "N", 50, 14, ["ST"]], ["RW", "PS", 78, 22, ["AM", "W"]],
  ],
  "1-3-5-2": [
    ["GK", "GK", 50, 91, ["GK"]], ["LCB", "LŚO", 26, 73, ["CB"]], ["CCB", "ŚO", 50, 76, ["CB"]], ["RCB", "PŚO", 74, 73, ["CB"]],
    ["LWB", "LWB", 9, 45, ["WM", "WB"]], ["LCM", "ŚP", 31, 50, ["CM", "DM"]], ["DM", "6", 50, 56, ["DM", "CM"]], ["RCM", "ŚP", 69, 50, ["CM", "DM"]], ["RWB", "PWB", 91, 45, ["WM", "WB"]],
    ["LST", "N", 38, 16, ["ST", "AM"]], ["RST", "N", 62, 16, ["ST", "AM"]],
  ],
  "1-4-3-3": [
    ["GK", "GK", 50, 91, ["GK"]], ["LB", "LO", 12, 68, ["WB", "WM"]], ["LCB", "LŚO", 37, 74, ["CB"]], ["RCB", "PŚO", 63, 74, ["CB"]], ["RB", "PO", 88, 68, ["WB", "WM"]],
    ["DM", "6", 50, 56, ["DM"]], ["LCM", "8", 32, 45, ["CM", "DM"]], ["RCM", "8", 68, 45, ["CM", "AM"]],
    ["LW", "LS", 14, 20, ["W", "AM", "WM"]], ["ST", "N", 50, 14, ["ST"]], ["RW", "PS", 86, 20, ["W", "AM", "WM"]],
  ],
  "1-4-2-3-1": [
    ["GK", "GK", 50, 91, ["GK"]], ["LB", "LO", 12, 68, ["WB", "WM"]], ["LCB", "LŚO", 37, 74, ["CB"]], ["RCB", "PŚO", 63, 74, ["CB"]], ["RB", "PO", 88, 68, ["WB", "WM"]],
    ["LDM", "6", 37, 55, ["DM", "CM"]], ["RDM", "6", 63, 55, ["DM", "CM"]],
    ["LW", "LS", 15, 30, ["W", "WM", "AM"]], ["AM", "10", 50, 33, ["AM", "CM"]], ["RW", "PS", 85, 30, ["W", "WM", "AM"]], ["ST", "N", 50, 13, ["ST"]],
  ],
  "1-4-4-2": [
    ["GK", "GK", 50, 91, ["GK"]], ["LB", "LO", 12, 68, ["WB", "WM"]], ["LCB", "LŚO", 37, 74, ["CB"]], ["RCB", "PŚO", 63, 74, ["CB"]], ["RB", "PO", 88, 68, ["WB", "WM"]],
    ["LM", "LP", 13, 42, ["W", "WM"]], ["LCM", "ŚP", 38, 49, ["CM", "DM"]], ["RCM", "ŚP", 62, 49, ["CM", "DM"]], ["RM", "PP", 87, 42, ["W", "WM"]],
    ["LST", "N", 38, 15, ["ST", "AM"]], ["RST", "N", 62, 15, ["ST", "AM"]],
  ],
};
const PITCH_LINE_OF = (y) => (y >= 85 ? "Bramka" : y >= 60 ? "Obrona" : y >= 36 ? "Pomoc" : "Atak");
const _pitchSlots = (f) => (PITCH_FORMATIONS[f] || PITCH_FORMATIONS["1-3-4-3"]).map(([id, label, x, y, pos]) => ({ id, label, x, y, pos, line: PITCH_LINE_OF(y) }));
const _plRC = (p) => (p ? (typeof p.rc === "number" && !p.rc_estimated ? p.rc : (typeof p.raw === "number" && !p.level_estimated ? p.raw : null)) : null);
// Automatyczne obsadzenie: najwyższe RC na pozycji preferowanej, potem alternatywnej.
function autoFillPitch(formation, players, base = {}) {
  const used = new Set(Object.values(base).filter(Boolean));
  const out = { ...base };
  const order = _pitchSlots(formation).slice().sort((a, b) => a.pos.length - b.pos.length);
  for (const sl of order) {
    if (out[sl.id] && players.some((p) => p.id === out[sl.id])) continue;
    const free = players.filter((p) => !used.has(p.id));
    let best = null;
    for (const pos of sl.pos) {
      const c = free.filter((p) => p.pos === pos || (p.alt_pos || []).includes(pos)).sort((a, b) => (_plRC(b) ?? -1) - (_plRC(a) ?? -1));
      if (c.length) { best = c[0]; break; }
    }
    if (best) { out[sl.id] = best.id; used.add(best.id); } else delete out[sl.id];
  }
  return out;
}
const PITCH_KEY = "rk_compare_pitch_v1";
function usePitchState(team, players, defFormation, seed = null) {
  const load = () => { try { const all = JSON.parse(localStorage.getItem(PITCH_KEY) || "{}"); return all[team] || null; } catch (e) { return null; } };
  const [st, setSt] = useState(() => load());
  useEffect(() => { setSt(load()); }, [team]);   // eslint-disable-line react-hooks/exhaustive-deps
  const formation = (st && st.formation) || defFormation;
  const baseLu = (st && st.lineup) || (!st && seed && formation === defFormation ? seed : {});
  const lineup = useMemo(() => autoFillPitch(formation, players, baseLu), [formation, players, st, seed]);   // eslint-disable-line react-hooks/exhaustive-deps
  const save = (next) => {
    setSt(next);
    try { const all = JSON.parse(localStorage.getItem(PITCH_KEY) || "{}"); all[team] = next; localStorage.setItem(PITCH_KEY, JSON.stringify(all)); } catch (e) { /* brak storage */ }
  };
  return {
    formation, lineup,
    setFormation: (f) => save({ formation: f, lineup: {} }),
    setSlot: (slotId, pid) => {
      const lu = { ...lineup };
      Object.keys(lu).forEach((k) => { if (lu[k] === pid && k !== slotId) delete lu[k]; });   // zawodnik tylko raz
      if (pid) lu[slotId] = pid; else delete lu[slotId];
      save({ formation, lineup: lu });
    },
    reset: () => { setSt(null); try { const all = JSON.parse(localStorage.getItem(PITCH_KEY) || "{}"); delete all[team]; localStorage.setItem(PITCH_KEY, JSON.stringify(all)); } catch (e) { /* brak storage */ } },
  };
}
function PitchEditor({ title, crest, players, ps, accent }) {
  const slots = _pitchSlots(ps.formation);
  const byId = Object.fromEntries(players.map((p) => [p.id, p]));
  const sur = (nm) => { const t = String(nm || "").trim().split(/\s+/); return t.length > 1 ? t[t.length - 1] : t[0]; };
  const sel = { background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 7, padding: "4px 6px", fontSize: 11.5, width: "100%", minWidth: 0 };
  const optsFor = (sl) => {
    const pref = players.filter((p) => sl.pos.includes(p.pos)).sort((a, b) => (_plRC(b) ?? -1) - (_plRC(a) ?? -1));
    const rest = players.filter((p) => !sl.pos.includes(p.pos)).sort((a, b) => String(a.pos).localeCompare(String(b.pos)) || (_plRC(b) ?? -1) - (_plRC(a) ?? -1));
    return [pref, rest];
  };
  const xi = slots.map((sl) => ({ sl, p: byId[ps.lineup[sl.id]] || null }));
  const rcs = xi.map((x) => _plRC(x.p)).filter((v) => v != null);
  const avg = rcs.length ? Math.round(rcs.reduce((a, b) => a + b, 0) / rcs.length) : null;
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "12px 12px 14px", minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        {crest}
        <b style={{ fontSize: 14, color: C.bone, flex: 1, minWidth: 120 }}>{title}</b>
        <select value={ps.formation} onChange={(e) => ps.setFormation(e.target.value)} style={{ ...sel, width: "auto", fontSize: 12.5, padding: "5px 8px" }}>
          {Object.keys(PITCH_FORMATIONS).map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <button onClick={ps.reset} title="Przywróć automatyczne ustawienie" style={{ background: "transparent", color: C.steelHi, border: `1px solid ${C.line}`, borderRadius: 7, padding: "5px 9px", fontSize: 11.5, cursor: "pointer" }}>Auto</button>
      </div>
      <div style={{ position: "relative", width: "100%", aspectRatio: "10 / 12",
        background: "repeating-linear-gradient(180deg,#1f8a47 0,#1f8a47 8.33%,#1a7d3f 8.33%,#1a7d3f 16.66%)",
        border: "2px solid rgba(255,255,255,0.45)", borderRadius: 12, overflow: "hidden", boxShadow: "inset 0 0 50px rgba(0,0,0,0.3)" }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: "50%", height: 2, background: "rgba(255,255,255,0.5)" }} />
        <div style={{ position: "absolute", left: "50%", top: "50%", width: "22%", aspectRatio: "1", transform: "translate(-50%,-50%)", border: "2px solid rgba(255,255,255,0.45)", borderRadius: "50%" }} />
        <div style={{ position: "absolute", left: "24%", right: "24%", top: 0, height: "15%", border: "2px solid rgba(255,255,255,0.45)", borderTop: "none" }} />
        <div style={{ position: "absolute", left: "24%", right: "24%", bottom: 0, height: "15%", border: "2px solid rgba(255,255,255,0.45)", borderBottom: "none" }} />
        {xi.map(({ sl, p }) => {
          const rc = _plRC(p);
          return (
            <div key={sl.id} style={{ position: "absolute", left: `${sl.x}%`, top: `${sl.y}%`, transform: "translate(-50%,-50%)",
              display: "flex", flexDirection: "column", alignItems: "center", gap: 2, width: "22%", pointerEvents: "none" }}>
              <div style={{ width: 30, height: 30, borderRadius: "50%", background: p ? accent : "rgba(0,0,0,0.35)",
                border: "2px solid rgba(255,255,255,0.85)", display: "flex", alignItems: "center", justifyContent: "center",
                color: "#fff", fontSize: 11, fontWeight: 800 }} className="mono">{rc != null ? rc : (p ? "b.d." : sl.label)}</div>
              <div style={{ background: "rgba(8,16,30,0.78)", color: "#fff", fontSize: 10.5, fontWeight: 600, borderRadius: 5,
                padding: "1px 5px", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {p ? sur(p.name) : "—"}</div>
            </div>
          );
        })}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: "6px 8px", marginTop: 10 }}>
        {slots.map((sl) => {
          const [pref, rest] = optsFor(sl);
          const o = (p) => <option key={p.id} value={p.id}>{p.name} · {p.pos}{_plRC(p) != null ? ` · ${_plRC(p)}` : ""}</option>;
          return (
            <label key={sl.id} style={{ display: "grid", gridTemplateColumns: "38px 1fr", alignItems: "center", gap: 5, fontSize: 10.5, color: C.steel }}>
              <span className="mono" style={{ fontWeight: 700 }}>{sl.label}</span>
              <select value={ps.lineup[sl.id] || ""} onChange={(e) => ps.setSlot(sl.id, e.target.value || null)} style={sel}>
                <option value="">— pusto —</option>
                {pref.length > 0 && <optgroup label="Pozycja">{pref.map(o)}</optgroup>}
                {rest.length > 0 && <optgroup label="Inni">{rest.map(o)}</optgroup>}
              </select>
            </label>
          );
        })}
      </div>
      <div style={{ marginTop: 9, fontSize: 11.5, color: C.steelHi }}>
        Średnie RC wyjściowej jedenastki: <b className="disp" style={{ color: avg != null ? tierColor(avg) : C.steel, fontSize: 15 }}>{avg ?? "—"}</b>
        <span style={{ color: C.steel }}> ({rcs.length}/{slots.length} z RC)</span>
      </div>
    </div>
  );
}
function PitchCompare({ A, B }) {
  const lineAvg = (side) => {
    const out = {};
    _pitchSlots(side.ps.formation).forEach((sl) => {
      const p = side.players.find((x) => x.id === side.ps.lineup[sl.id]); const v = _plRC(p);
      if (v != null) (out[sl.line] = out[sl.line] || []).push(v);
    });
    return Object.fromEntries(Object.entries(out).map(([k, xs]) => [k, Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)]));
  };
  const a = lineAvg(A), b = lineAvg(B);
  const rows = ["Bramka", "Obrona", "Pomoc", "Atak"].filter((k) => a[k] != null || b[k] != null);
  if (!rows.length) return null;
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "12px 16px", marginTop: 10 }}>
      <div className="cond" style={{ fontSize: 11, letterSpacing: ".05em", color: C.steel, fontWeight: 640, marginBottom: 8 }}>Linie na boisku — średnie RC ustawionych zawodników</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 70px 70px 70px", gap: "6px 10px", fontSize: 12.5, alignItems: "center" }}>
        <span /><b style={{ textAlign: "right", color: C.steelHi, fontSize: 11 }}>{A.short}</b><b style={{ textAlign: "right", color: C.steelHi, fontSize: 11 }}>{B.short}</b><b style={{ textAlign: "right", color: C.steel, fontSize: 11 }}>różnica</b>
        {rows.map((k) => {
          const d = a[k] != null && b[k] != null ? a[k] - b[k] : null;
          return [
            <span key={k + "l"} style={{ color: C.bone }}>{k === "Pomoc" ? "Środek pola" : k}</span>,
            <span key={k + "a"} className="disp" style={{ textAlign: "right", color: a[k] != null ? tierColor(a[k]) : C.steel }}>{a[k] ?? "—"}</span>,
            <span key={k + "b"} className="disp" style={{ textAlign: "right", color: b[k] != null ? tierColor(b[k]) : C.steel }}>{b[k] ?? "—"}</span>,
            <span key={k + "d"} className="mono" style={{ textAlign: "right", fontWeight: 700, color: d == null ? C.steel : d >= 4 ? C.good : d <= -4 ? C.bad : C.warn }}>{d == null ? "—" : `${d > 0 ? "+" : ""}${d}`}</span>,
          ];
        })}
      </div>
    </div>
  );
}

function CompareView({ data }) {
  const BASE = "Ekstraklasa (PL)";
  const RAKOW = "Raków Częstochowa";
  const pool = Array.isArray(data.pool) ? data.pool : [];
  const squad = Array.isArray(data.squad) ? data.squad : [];
  const labelsFor = (line) => (data.meta && data.meta.style_labels ? data.meta.style_labels[line] : null);
  const crestOf = (t) => (data.meta && data.meta.ekstra_crests ? data.meta.ekstra_crests[t] : null);
  const useNow = useMemo(() => pool.some((p) => p.lg === BASE && p.team_now), [pool]);
  const teamOf = (p) => (useNow ? p.team_now : p.team);

  const teams = useMemo(() => {
    const s = new Set([RAKOW]);
    pool.forEach((p) => { const t = teamOf(p); if (p.lg === BASE && t) s.add(t); });
    Object.keys((data.meta && data.meta.ekstra_crests) || {}).forEach((t) => { if (t) s.add(t); });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [pool, useNow, data]);
  const others = teams.filter((t) => !isRakowTeam(t));

  const [teamA, setTeamA] = useState(RAKOW);
  const [teamB, setTeamB] = useState(others[0] || "");

  const playersOf = (team) => {
    if (isRakowTeam(team)) {
      // Raków ze składu: tylko z realnym RC (bez placeholderów „b.d."), raw = rc.
      return squad.filter((s) => !s.rc_estimated && typeof s.rc === "number")
        .map((s) => ({ ...s, raw: s.rc }));
    }
    return pool.filter((p) => p.lg === BASE && teamOf(p) === team);
  };
  // Boisko: Raków = cała kadra (bez wypożyczonych), rywal = zawodnicy z danymi.
  const pitchPlayersOf = (team) => (isRakowTeam(team) ? squad.filter((s) => !s.loaned) : pool.filter((p) => p.lg === BASE && teamOf(p) === team));
  const pitchA = useMemo(() => pitchPlayersOf(teamA), [teamA, pool, squad]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pitchB = useMemo(() => pitchPlayersOf(teamB), [teamB, pool, squad]);   // eslint-disable-line react-hooks/exhaustive-deps
  const rakowSeed = useMemo(() => {
    const fold = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").toLowerCase();
    const want = { GK: "karic", LCB: "svarnas", CCB: "racovitan", RCB: "tudor", LWB: "otieno", LCM: "kochergin", RCM: "repka", RWB: "carlos", LW: "makuch", ST: "emreli", RW: "pienko" };
    const out = {};
    Object.entries(want).forEach(([sl, k]) => { const p = squad.find((x) => fold(x.name).split(/\s+/).includes(k)); if (p) out[sl] = p.id; });
    return out;
  }, [squad]);
  const psA = usePitchState(teamA, pitchA, isRakowTeam(teamA) ? "1-3-4-3" : "1-4-2-3-1", isRakowTeam(teamA) ? rakowSeed : null);
  const psB = usePitchState(teamB, pitchB, isRakowTeam(teamB) ? "1-3-4-3" : "1-4-2-3-1", isRakowTeam(teamB) ? rakowSeed : null);
  const nA = useMemo(() => playersOf(teamA).length, [teamA, pool, squad]);
  const nB = useMemo(() => playersOf(teamB).length, [teamB, pool, squad]);
  const profA = useMemo(() => computeTeamProfile(playersOf(teamA), labelsFor), [teamA, pool, squad]);
  const profB = useMemo(() => computeTeamProfile(playersOf(teamB), labelsFor), [teamB, pool, squad]);
  const tvOf = (t) => (data.meta && data.meta.team_values && data.meta.team_values[t]) || null;
  const realA = tvOf(teamA), realB = tvOf(teamB);

  const pick = (t, set, other) => (
    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
      {crestOf(t) ? <Crest id={crestOf(t)} size={24} /> : null}
      <select value={t} onChange={(e) => set(e.target.value)}
        style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 9,
          padding: "9px 12px", fontSize: 13.5, minWidth: 180, flex: 1 }}>
        {teams.map((x) => <option key={x} value={x}>{x}{isRakowTeam(x) ? "" : ""}</option>)}
      </select>
    </div>
  );

  // Mapy rola->rc dla obu drużyn (do zestawienia w jednym rzędzie).
  const rcMap = (prof) => Object.fromEntries((prof ? prof.roleRC : []).map((r) => [r.role, r]));
  const aMap = rcMap(profA), bMap = rcMap(profB);
  const lineMap = (prof) => Object.fromEntries((prof ? prof.lineStyle : []).map((l) => [l.line, l]));
  const alA = lineMap(profA), alB = lineMap(profB);
  const LINES = STYLE_ORDER;
  const cmp = (a, b) => (a == null || b == null) ? C.steel : (a > b ? C.good : a < b ? C.bad : C.steelHi);

  return (
    <div>
      <Lead>Dwie drużyny obok siebie — Raków jako punkt odniesienia. Zestawiamy jakość per rola (RC), styl gry per linia i przewidywalność. To odczyt tych samych profili co „Przeciwnik" — sposób na szybkie „gdzie jesteśmy lepsi/słabsi" i gdzie rywal jest jednorodny.</Lead>

      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: 12, alignItems: "center", margin: "18px 0 10px" }}>
        {pick(teamA, setTeamA)}
        <span className="disp" style={{ fontSize: 16, color: C.steel }}>vs</span>
        {pick(teamB, setTeamB)}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: 12, fontSize: 11, color: C.steel, marginBottom: 14 }}>
        <span>{nA} zaw. w danych{isRakowTeam(teamA) ? " (skład)" : ""}</span><span />
        <span style={{ textAlign: "right" }}>{nB} zaw. w danych{isRakowTeam(teamB) ? " (skład)" : ""}</span>
      </div>

      <SectionLabel>Ustawienie na boisku — struktura i personalia</SectionLabel>
      <div style={{ fontSize: 12, color: C.steel, margin: "-2px 0 10px", lineHeight: 1.5, maxWidth: 860 }}>
        Wybierz strukturę i zawodnika na każdą pozycję (lista pod boiskiem). Puste pola uzupełniają się automatycznie najwyższym RC na pozycji. U rywala do wyboru są zawodnicy z danymi StatsBomb (bez nich pozycja może zostać pusta). Ustawienie zapisuje się w tej przeglądarce osobno dla każdej drużyny; „Auto" przywraca ustawienie domyślne. Kółko = RC zawodnika (Raków: RC ze składu, rywal: RC z danych ligi).
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(340px,1fr))", gap: 12 }}>
        <PitchEditor title={teamA} crest={crestOf(teamA) ? <Crest id={crestOf(teamA)} size={20} /> : null} players={pitchA} ps={psA} accent={C.red} />
        <PitchEditor title={teamB} crest={crestOf(teamB) ? <Crest id={crestOf(teamB)} size={20} /> : null} players={pitchB} ps={psB} accent="#B4453A" />
      </div>
      <PitchCompare A={{ ps: psA, players: pitchA, short: (teamA || "").split(" ")[0] }} B={{ ps: psB, players: pitchB, short: (teamB || "").split(" ")[0] }} />
      <div style={{ height: 8 }} />

      {(!profA || !profB) ? (
        <div style={{ marginTop: 8, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11,
          padding: "14px 16px", fontSize: 13, color: C.steelHi, lineHeight: 1.5 }}>
          {!profA && <div>„{teamA}" — brak danych StatsBomb (beniaminek / bieżący sezon jeszcze niezebrany).</div>}
          {!profB && <div>„{teamB}" — brak danych StatsBomb (beniaminek / bieżący sezon jeszcze niezebrany).</div>}
          <div style={{ marginTop: 6, color: C.steel }}>Wybierz drużyny z policzonym profilem, żeby zobaczyć porównanie.</div>
        </div>
      ) : (
        <>
          {/* Podsumowanie */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 6 }}>
            <Tile label={`Śr. RC — ${teamA}`} val={profA.overallRC} color={cmp(profA.overallRC, profB.overallRC)} sub={`z ${profA.nPlayers} zaw.`} />
            <Tile label={`Śr. RC — ${teamB}`} val={profB.overallRC} color={cmp(profB.overallRC, profA.overallRC)} sub={`z ${profB.nPlayers} zaw.`} />
            {realA && Number(realA.total) > 0
              ? <Tile label={`Wartość ${realA.src === "estimate" ? "(szac.)" : "rynkowa"} — ${teamA}`} val={`${realA.src === "estimate" ? "≈" : ""}€${realA.total}M`} color={cmp(realA.total, realB ? realB.total : 0)} sub={`cały skład${realA.src === "estimate" ? " · szacunek" : ""}${realA.n ? ` · ${realA.n} zaw.` : ""}`} />
              : <Tile label={`Wartość próbki — ${teamA}`} val={profA.squadMv > 0 ? `≈€${profA.squadMv}M` : "—"} color={cmp(profA.squadMv, profB.squadMv)} sub={`${profA.nPlayers} zaw.`} />}
            {realB && Number(realB.total) > 0
              ? <Tile label={`Wartość ${realB.src === "estimate" ? "(szac.)" : "rynkowa"} — ${teamB}`} val={`${realB.src === "estimate" ? "≈" : ""}€${realB.total}M`} color={cmp(realB.total, realA ? realA.total : 0)} sub={`cały skład${realB.src === "estimate" ? " · szacunek" : ""}${realB.n ? ` · ${realB.n} zaw.` : ""}`} />
              : <Tile label={`Wartość próbki — ${teamB}`} val={profB.squadMv > 0 ? `≈€${profB.squadMv}M` : "—"} color={cmp(profB.squadMv, profA.squadMv)} sub={`${profB.nPlayers} zaw.`} />}
          </div>
          <div style={{ fontSize: 10.5, color: C.steel, marginBottom: 10 }}>
            Śr. RC = średni percentyl zawodników z danymi StatsBomb — przy małej/nierównej próbce w Ekstraklasie drużyny skupiają się blisko siebie, więc to zgrubny wskaźnik. „Wartość rynkowa" (gdy dostępna) to łączna wartość całego składu klubu z Transfermarktu; „Wartość próbki" (fallback) to suma wartości tylko zawodników z danymi — niższa niż realna wartość klubu.
          </div>

          {/* Jakość per rola — lustrzane słupki (A w lewo, B w prawo) */}
          <SectionLabel>Jakość per rola (RC) — {teamA} vs {teamB}</SectionLabel>
          <div style={{ display: "grid", gap: 7 }}>
            {OPP_ROLE_ORDER.map((role) => {
              const a = aMap[role], b = bMap[role];
              const arc = a ? a.rc : null, brc = b ? b.rc : null;
              const bar = (rc) => `${Math.max(0, Math.min(100, rc || 0))}%`;
              return (
                <div key={role} style={{ display: "grid", gridTemplateColumns: "1fr 118px 1fr", alignItems: "center", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, justifyContent: "flex-end" }}>
                    <span className="disp" style={{ fontSize: 14, color: arc == null ? C.steel : cmp(arc, brc), width: 26, textAlign: "right" }}>{arc == null ? "—" : arc}</span>
                    <div style={{ flex: 1, maxWidth: 200, height: 9, background: C.panel2, borderRadius: 5, overflow: "hidden", display: "flex", justifyContent: "flex-end" }}>
                      <div style={{ width: bar(arc), height: "100%", background: arc == null ? C.line : tierColor(arc) }} />
                    </div>
                  </div>
                  <div style={{ textAlign: "center", fontSize: 11.5, color: C.bone }}>{roleName({ role }) || role}</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <div style={{ flex: 1, maxWidth: 200, height: 9, background: C.panel2, borderRadius: 5, overflow: "hidden" }}>
                      <div style={{ width: bar(brc), height: "100%", background: brc == null ? C.line : tierColor(brc) }} />
                    </div>
                    <span className="disp" style={{ fontSize: 14, color: brc == null ? C.steel : cmp(brc, arc), width: 26 }}>{brc == null ? "—" : brc}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Styl per linia — dwie kolumny */}
          <SectionLabel>Styl gry per linia (vs średnia Ekstraklasy)</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            {[[teamA, alA], [teamB, alB]].map(([tname, lm], ci) => (
              <div key={ci} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "12px 14px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 8 }}>
                  {crestOf(tname) ? <Crest id={crestOf(tname)} size={18} /> : null}
                  <b style={{ fontSize: 13, color: C.bone, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tname}</b>
                </div>
                {LINES.filter((ln) => lm[ln]).map((ln) => { const ls = lm[ln]; return (
                  <div key={ln} style={{ marginBottom: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                      <b style={{ fontSize: 12, color: C.steelHi }}>{STYLE_GROUP_LABEL[ln] || ln}</b>
                      {ls.predict != null && <span className="mono" style={{ fontSize: 10, color: ls.predict > 0.6 ? C.blueHi : C.steel }}>przewid. {Math.round(ls.predict * 100)}%</span>}
                    </div>
                    {ls.hi.length ? <div style={{ fontSize: 11.5, color: C.steelHi }}><span style={{ color: C.good, fontWeight: 700 }}>dużo:</span> {ls.hi.map((h) => h.l).join(", ")}</div> : null}
                    {ls.lo.length ? <div style={{ fontSize: 11.5, color: C.steelHi }}><span style={{ color: C.bad, fontWeight: 700 }}>mało:</span> {ls.lo.map((h) => h.l).join(", ")}</div> : null}
                    {!ls.hi.length && !ls.lo.length ? <div style={{ fontSize: 11.5, color: C.steel }}>≈ średnia ligi</div> : null}
                  </div>
                ); })}
              </div>
            ))}
          </div>

          <Note>RC = jakość względem Ekstraklasy (percentyl metryk per rola). Raków liczony ze składu (bez „b.d."), rywale z bieżącego składu (aktualny klub). „Dużo/mało" = odchylenie stylu (z-score) linii od średniej ligi. Przewidywalność = jednorodność stylu w linii. To odczyt policzonych profili — nie zmienia modelu RC. Drużyny bez danych (beniaminki / niezebrany sezon) mogą mieć profil częściowy albo brak.</Note>
        </>
      )}
    </div>
  );
}

function MetricsView({ data }) {
  const cr = useMemo(() => computeStyleCorrelations(data.pool), [data]);
  const { labels, M, NN, clusters, count } = cr;
  const mix = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
  const surf = [20, 49, 95], red = [228, 2, 43], blue = [62, 123, 236];
  const cellBg = (r) => { if (r === null) return "#0b1a33"; const t = Math.min(1, Math.abs(r)); return `rgb(${mix(surf, r >= 0 ? red : blue, t).join(",")})`; };
  const fmtR = (r) => (r === null ? "" : r.toFixed(2).replace("0.", ".").replace("-0.", "-."));
  const maxr = (c) => { let m = 0; for (let a = 0; a < c.length; a++) for (let b = a + 1; b < c.length; b++) { const r = Math.abs(M[c[a]][c[b]]); if (r > m) m = r; } return m; };
  return (
    <div>
      <Lead>Które metryki stylu w praktyce mierzą to samo (odpowiedź na pytanie o multikolinearność). Korelacja 17 wymiarów profilu, liczona z profili <b className="mono" style={{ color: C.redHi }}>{count}</b> zawodników puli — parami, bez strukturalnych zer. Czerwień = korelacja dodatnia (dublują się), niebieski = ujemna, ciemne = niezależne. Najedź na pole: para, r i próba.</Lead>
      <div style={{ display: "flex", gap: 24, marginTop: 18, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div className="hscroll">
          <table style={{ borderCollapse: "separate", borderSpacing: 2 }}>
            <thead><tr><th></th>{labels.map((l, j) => (
              <th key={j} style={{ height: 116, verticalAlign: "bottom" }}>
                <div style={{ writingMode: "vertical-rl", transform: "rotate(180deg)", color: C.steel, fontSize: 10, fontWeight: 600, whiteSpace: "nowrap" }}>{l}</div>
              </th>))}</tr></thead>
            <tbody>
              {labels.map((l, i) => (
                <tr key={i}>
                  <td className="mono" style={{ color: C.steelHi, fontSize: 10.5, textAlign: "right", paddingRight: 8, whiteSpace: "nowrap", fontWeight: 600 }}>{l}</td>
                  {labels.map((_, j) => {
                    const r = M[i][j], self = i === j, t = r === null ? 0 : Math.abs(r);
                    return (
                      <td key={j}>
                        <div title={`${l} ↔ ${labels[j]}:  r=${r === null ? "—" : r.toFixed(2)}  (n=${NN[i][j]})`}
                          className="mono" style={{ width: 32, height: 32, borderRadius: 4, textAlign: "center", lineHeight: "32px",
                            fontSize: 9.5, fontWeight: 700, color: "#fff", background: cellBg(r), opacity: (self || t > 0.45) ? 1 : 0.66 }}>
                          {self ? "1" : fmtR(r)}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mono" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, fontSize: 11, color: C.steel }}>
            <span>−1</span>
            <span style={{ height: 12, width: 180, borderRadius: 3, background: "linear-gradient(90deg,#3E7BEC,#14315F 50%,#E4022B)" }} />
            <span>+1</span><span style={{ marginLeft: 8 }}>korelacja (r)</span>
          </div>
        </div>
        <div style={{ flex: "1 1 300px", maxWidth: 440 }}>
          <SectionLabel>Klastry redundancji (|r| ≥ 0,70)</SectionLabel>
          <div style={{ display: "grid", gap: 8 }}>
            {clusters.map((c, k) => (
              <div key={k} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 9, padding: "9px 12px", fontSize: 13 }}>
                <b style={{ color: C.bone }}>{c.map((x) => labels[x]).join(" + ")}</b>
                <span className="mono" style={{ color: C.proxy, fontSize: 11, marginLeft: 8 }}>r≈{maxr(c).toFixed(2)}</span>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 14, background: `${C.warn}12`, border: `1px solid ${C.warn}44`, borderRadius: 12, padding: "14px 16px", fontSize: 12.5, color: C.steelHi, lineHeight: 1.55 }}>
            <b style={{ color: C.bone }}>Wniosek.</b> Część wymiarów zwija się do grup mierzących ten sam sygnał. Koherencja (kosinus na z-score) podwójnie waży te czynniki — np. „kreacja" (podania w tercji + kluczowe + xA) liczy się kilka razy, a niezależna „gra w powietrzu" tylko raz.<br /><br />
            <b style={{ color: C.bone }}>Kierunek naprawy.</b> Przyciąć duplikaty (po jednym reprezentancie na klaster) albo przejść koherencję na dystans Mahalanobisa, który sam odważa skorelowane wymiary przez macierz kowariancji.
          </div>
        </div>
      </div>
      <Note>Korelacja liczona parami, tylko po zawodnikach z niezerową wartością obu metryk (brak fizyki/GI = 0 nie zaniża sztucznie). Dotyczy przestrzeni profilu stylu (koherencja i „Zależności formacji"). Analogiczna diagnostyka dla metryk RC wymaga surowych wartości — do dołożenia jako log pipeline.</Note>
    </div>
  );
}

// ============================ STABILNOŚĆ METRYK (ICC / test-retest) ============================
const STAB_TIER = {
  stable:   { c: C.good,  label: "stabilna" },
  moderate: { c: C.proxy, label: "umiarkowana" },
  noisy:    { c: C.bad,   label: "szumna" },
};
function StabilityView({ data }) {
  const S = data.stability;
  if (!S || S.available === false || !Array.isArray(S.metrics) || !S.metrics.length) {
    return (
      <div>
        <Lead>Stabilność metryk wejściowych: mierzymy powtarzalność każdej metryki między sezonami (test-retest). Metryki niepowtarzalne wnoszą do modelu głównie szum — to kandydaci do obniżenia wagi albo usunięcia.</Lead>
        <InfoBanner>
          Analiza pojawi się po najbliższym odświeżeniu — pipeline liczy ją z zestawienia sezonu bieżącego i historycznego Ekstraklasy (<span className="mono">STABILITY</span>). Jeśli sezon historyczny nie jest dostępny, ekran pozostaje pusty, a reszta aplikacji działa bez zmian.
        </InfoBanner>
        <div style={{ marginTop: 16 }}>
          <Empty>Brak danych stabilności{S && S.reason ? ` (${S.reason})` : ""}. Uruchom odświeżenie danych.</Empty>
        </div>
      </div>
    );
  }
  const { metrics, summary, n_players, seasons } = S;
  const barW = (r) => `${Math.round(Math.max(0, Math.min(1, r)) * 100)}%`;

  return (
    <div>
      <Lead>Które metryki są <b>powtarzalne</b> (odpowiedź na p.7 audytu). Dla każdej metryki liczymy korelację rang (Spearman) tej samej wartości między sezonem bieżącym a poprzednim, na <b className="mono" style={{ color: C.redHi }}>{n_players}</b> zawodnikach Ekstraklasy z ≥{S.min_minutes} min w obu sezonach. Wysoka = sygnał (metryka mówi o zawodniku, nie o kontekście); niska = szum — kandydat do odchudzenia modelu.</Lead>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, margin: "16px 0 18px" }}>
        <Kpi l="Stabilne (≥0,60)" v={summary.stable} c={summary.stable ? C.good : C.steel} />
        <Kpi l="Umiarkowane" v={summary.moderate} c={summary.moderate ? C.proxy : C.steel} />
        <Kpi l="Szumne (<0,40)" v={summary.noisy} c={summary.noisy ? C.bad : C.steel} />
        <Kpi l="Zawodnicy" v={n_players} />
      </div>

      <div style={{ display: "grid", gap: 7 }}>
        {metrics.map((m) => {
          const t = STAB_TIER[m.tier] || STAB_TIER.moderate;
          return (
            <div key={m.key} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "10px 14px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600, color: C.bone }}>{m.label}</span>
                    {(m.lines || []).map((ln) => (
                      <span key={ln} className="mono" style={{ fontSize: 9.5, color: C.steel, border: `1px solid ${C.line}`, borderRadius: 4, padding: "0 5px" }}>{ln}</span>
                    ))}
                  </div>
                </div>
                <div style={{ flex: "2 1 260px", display: "flex", alignItems: "center", gap: 10, minWidth: 200 }}>
                  <div style={{ flex: 1, height: 8, background: C.ink, borderRadius: 5, overflow: "hidden" }}>
                    <div style={{ width: barW(m.rho), height: "100%", background: t.c, borderRadius: 5 }} />
                  </div>
                  <span className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: t.c, width: 46, textAlign: "right" }}>
                    {m.rho.toFixed(2).replace("0.", ".").replace("-0.", "-.")}
                  </span>
                  <span className="mono" style={{ fontSize: 10, color: t.c, background: `${t.c}18`, borderRadius: 5, padding: "1px 6px", width: 82, textAlign: "center" }}>{t.label}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 18, background: `${C.warn}12`, border: `1px solid ${C.warn}44`, borderRadius: 12, padding: "14px 16px", fontSize: 12.5, color: C.steelHi, lineHeight: 1.55, maxWidth: 820 }}>
        <b style={{ color: C.bone }}>Wniosek.</b> Metryki „szumne" (niskie ρ) słabo powtarzają się między sezonami — w równoważonym modelu RC wnoszą tyle samo, co stabilne, mimo że mierzą głównie kontekst/wariancję. To one są kandydatami do obniżenia wagi lub usunięcia.<br /><br />
        <b style={{ color: C.bone }}>Kierunek naprawy.</b> Zważyć metryki przez ich stabilność (albo odciąć poniżej progu ρ) — analogicznie do korekty multikolinearności. Zmiana jest zaplanowana jako przełączalna, żeby zwalidować wpływ na zgodność z ocenami trenerów przed włączeniem na stałe.
      </div>

      <Note>Test-retest MIĘDZY sezonami ({seasons ? `${seasons.previous_label} → bieżący` : "poprzedni → bieżący"}). To miara uczciwa, ale miesza prawdziwą niestabilność metryki z realną zmianą zawodnika (forma, rola, drużyna, wiek), więc bezwzględne wartości ρ traktujemy jako orientacyjne, a ranking metryk jako sygnał. Ściślejszy split-half w obrębie sezonu (po meczach) to naturalny, cięższy upgrade — wymaga danych meczowych całej populacji.</Note>
    </div>
  );
}

function HelpView({ data, setView }) {
  const steps = [
    ["Skład", "Zakładka „Skład” to obecny zespół ułożony liniami, jak na tablicy taktycznej. Każda karta ma poziom RC (Ekstraklasa = baza). Klik przenosi do odpowiedników."],
    ["Odpowiednicy", "Kandydaci z lig europejskich na tej samej pozycji. Dwie miary obok siebie: poziom (jak dobry jest zawodnik) i koherencja (jak podobnie gra do zawodnika Rakowa). Filtry (wiek, cena, koherencja, ligi) oraz preset Fragmentator (≤3 mln €, ≤26 lat) zatwierdzasz przyciskiem Szukaj — wyniki nie odświeżają się, dopóki nie klikniesz."],
    ["Szukaj", "Wyszukiwarka ręczna: wpisz nazwisko, a znajdziesz dowolnego zawodnika w całej puli, niezależnie od pozycji — z poziomem, koherencją, wartością rynkową i linkiem do Transfermarktu."],
    ["Lista obserwowanych", "Gwiazdka przy kandydacie dodaje go do listy na dole. Aplikacja sumuje łączny szacowany koszt zaznaczonych zawodników."],
    ["Handicapy", "Tabela: o ile każda liga różni się od Ekstraklasy, osobno per linia. To te korekty podnoszą lub obniżają surowy poziom kandydata."],
    ["Zależności", "Macierz podobieństwa stylu między pozycjami — liczona z profili stylu całej puli (kosinus centroidów). Ciemne = role grają podobnie, jasne = uzupełniają się. To pokrewieństwo stylu, nie sieć podań."],
    ["Dane live", "Przycisk w lewym panelu pobiera świeże dane, gdy źródło jest podpięte. Bez tego działają dane zapisane."],
  ];
  const sources = [
    ["StatsBomb", "Metryki techniczne zawodników — podstawa poziomów RC, handicapów lig i profilu koherencji.", C.good],
    ["SkillCorner", "Fizyka (dystans, sprinty, prędkość, dynamika) i Game Intelligence (biegi bez piłki, styl podań, pressing). Zasila koherencję (styl gry), NIE poziom RC.", C.redHi],
    ["Wartości rynkowe (Kaggle)", "Wartości rynkowe, wiek i kontrakty kandydatów — ze stabilnego, okresowo aktualizowanego zbioru danych.", C.proxy],
  ];
  const defs = [
    ["RC / poziom", "Skala 0–100. Percentyl metryk jakościowych zawodnika względem Ekstraklasy (baza). Wyższy = mocniejszy. Liczony automatycznie z metryk StatsBomb."],
    ["Poziom surowy vs skorygowany", "Surowy — poziom liczony w lidze zawodnika. Skorygowany — surowy podniesiony/obniżony o handicap jego ligi względem Ekstraklasy."],
    ["Handicap ligi", "O ile dana liga jest mocniejsza/słabsza od Ekstraklasy, osobno per linia (bramka/obrona/pomoc/atak). Reguła: 10% różnicy = RC ± 1."],
    ["Koherencja", "Skala 0–100. Jak podobnie kandydat GRA do konkretnego zawodnika Rakowa (podobieństwo profili). Obejmuje technikę (StatsBomb), fizykę i taktykę ruchu (SkillCorner). Nie myl z poziomem — to podobieństwo stylu, nie jakość."],
    ["Fizyka (SkillCorner)", "Dystans, biegi wysokiej intensywności, sprinty, prędkość szczytowa, przyspieszenia, zwroty. Wchodzi do koherencji (styl), nie do RC."],
    ["Game Intelligence (SkillCorner)", "Biegi bez piłki, styl i zasięg podań, oferowanie się, prowadzenie pod presją, pressing/odbiory. Wchodzi do koherencji (styl), nie do RC."],
    ["b.d. (brak danych)", "W miejscu poziomu/RC pojawia się b.d., gdy zawodnik nie ma wystarczającej próbki meczowej — poziomu nie da się policzyć. To nie ocena negatywna, tylko brak danych."],
    ["Cena (estymacja)", "Wartość rynkowa skorygowana o poziom vs RC, wiek, długość kontraktu i mnożnik ligi. Zwraca punkt i widełki (−20% / +25%). Placeholder do kalibracji na zrealizowanych transferach."],
  ];
  return (
    <div>
      <Lead>Krótki przewodnik po narzędziu i po tym, skąd biorą się liczby.</Lead>

      <SectionLabel>Ekrany</SectionLabel>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 12 }}>
        {steps.map(([t, d], i) => (
          <div key={t} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "16px 18px", display: "flex", gap: 13 }}>
            <div className="disp" style={{ flexShrink: 0, fontSize: 20, color: C.red, width: 26 }}>{String(i + 1).padStart(2, "0")}</div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 4 }}>{t}</div>
              <div style={{ fontSize: 12.5, color: C.steel, lineHeight: 1.5 }}>{d}</div>
            </div>
          </div>
        ))}
      </div>

      <SectionLabel>Skąd biorą się dane</SectionLabel>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 12 }}>
        {sources.map(([t, d, c]) => (
          <div key={t} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "16px 18px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: c }} />
              <span style={{ fontSize: 14, fontWeight: 700 }}>{t}</span>
            </div>
            <div style={{ fontSize: 12.5, color: C.steel, lineHeight: 1.5 }}>{d}</div>
          </div>
        ))}
      </div>

      <SectionLabel>Definicje</SectionLabel>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 10 }}>
        {defs.map(([t, d]) => (
          <div key={t} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 4, color: C.bone }}>{t}</div>
            <div style={{ fontSize: 12.5, color: C.steel, lineHeight: 1.5 }}>{d}</div>
          </div>
        ))}
      </div>

      <div style={{ marginTop: 18, background: `${C.proxy}12`, border: `1px solid ${C.proxy}44`, borderRadius: 12, padding: "16px 18px" }}>
        <b style={{ color: C.proxy, fontSize: 13 }}>Jak czytać liczby.</b>
        <span style={{ fontSize: 13, color: C.steelHi }}> Poziom RC jest liczony automatycznie z realnych metryk StatsBomb (percentyl względem Ekstraklasy) — to działający model, nie wpisywane ręcznie wartości. Dobór metryk oceniających zawodnika na danej pozycji to jednak przyjęte założenie, które warto potwierdzić od strony sportowej. Zawodnicy bez wystarczającej próbki meczowej mają poziom szacowany (znacznik ⚠). Wszystkie ekrany liczą się z realnych danych. Traktuj liczby jako mocną wersję roboczą, nie ostateczną.</span>
      </div>

      <SectionLabel>Status i ograniczenia modelu</SectionLabel>
      <div style={{ fontSize: 12.5, color: C.steel, lineHeight: 1.55, marginBottom: 12, maxWidth: 760 }}>
        Uczciwie o tym, czemu można ufać dziś, a co jest świadomie w wersji roboczej. Nic tu nie jest jeszcze zwalidowane pod <b style={{ color: C.steelHi }}>automatyczne</b> decyzje — to mocne wsparcie do zawężania i stawiania hipotez.
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 12 }}>
        <div style={{ background: C.panel, border: `1px solid ${C.good}44`, borderRadius: 12, padding: "14px 16px" }}>
          <div className="cond" style={{ fontSize: 12, letterSpacing: 1, color: C.good, fontWeight: 700, marginBottom: 8 }}>DZIAŁA</div>
          {[
            "Poziom RC — percentyl metryk StatsBomb vs Ekstraklasa (≥540 min)",
            "Possession-adjustment RC — metryki per-posiadanie (obrona, pomoc) + normalizacja wolumenu przez posiadanie drużyny",
            "Shrinkage RC — mała próba minut ściągana w stronę średniej",
            "Koherencja stylu — wybielony kosinus (Mahalanobis): odważa skorelowane metryki",
            "Handicapy lig — korekta poziomu o siłę ligi per linia",
            "Zależności formacji — podobieństwo stylu ról, z miarą sygnał/szum",
          ].map((t, i) => (
            <div key={i} style={{ fontSize: 12.5, color: C.steelHi, lineHeight: 1.5, marginBottom: 5, display: "flex", gap: 7 }}>
              <span style={{ color: C.good }}>✓</span><span>{t}</span></div>
          ))}
        </div>
        <div style={{ background: C.panel, border: `1px solid ${C.warn}44`, borderRadius: 12, padding: "14px 16px" }}>
          <div className="cond" style={{ fontSize: 12, letterSpacing: 1, color: C.warn, fontWeight: 700, marginBottom: 8 }}>W TOKU / ŚWIADOME OGRANICZENIA</div>
          {[
            "Brak analizy stabilności (ICC / test-retest) — powtarzalność metryk między połowami sezonu",
            "Handicap: jedna metryka reprezentuje linię (miesza tempo z jakością)",
            "„Spadek formy” w flagach: na razie migawka, bez okna czasowego",
            "Estymacja ceny: placeholder do kalibracji na realnych transferach",
            "Walidacja na ocenach trenerów: wstępna, mała próba",
          ].map((t, i) => (
            <div key={i} style={{ fontSize: 12.5, color: C.steelHi, lineHeight: 1.5, marginBottom: 5, display: "flex", gap: 7 }}>
              <span style={{ color: C.warn }}>•</span><span>{t}</span></div>
          ))}
        </div>
      </div>

      <button onClick={() => setView("twin")} style={{ marginTop: 18, background: C.red, color: "#fff",
        border: "none", padding: "11px 20px", borderRadius: 9, cursor: "pointer", fontSize: 13, fontWeight: 700 }}>
        Zacznij od składu →
      </button>
    </div>
  );
}

// ============================ FILTRY ============================
// Filtr minut bieżącego sezonu (wspólny dla Odpowiedników i Drużyny cieni).
function passMinNow(p, F) {
  const lo = Number.isFinite(F.minNowMin) ? F.minNowMin : 0;
  const hi = Number.isFinite(F.minNowMax) ? F.minNowMax : 3000;
  if (p.min_now == null) return F.showNoMinutes !== false;
  const m = Number(p.min_now) || 0;
  if (m < lo) return false;
  if (hi < 3000 && m > hi) return false;
  return true;
}
function countActiveFilters(f, d) {
  let n = 0;
  if ((f.minNowMin ?? 0) !== (d.minNowMin ?? 0) || (f.minNowMax ?? 3000) !== (d.minNowMax ?? 3000) || (f.showNoMinutes ?? true) !== (d.showNoMinutes ?? true)) n++;
  if (f.ageMin !== d.ageMin || f.ageMax !== d.ageMax) n++;
  if (f.priceMax !== d.priceMax) n++;
  if (f.showUnpriced !== d.showUnpriced) n++;
  if (f.cohMin !== d.cohMin) n++;
  if (f.levelMin !== d.levelMin) n++;
  if (f.onlyReliable !== d.onlyReliable) n++;
  if (f.leagues.length > 0) n++;
  return n;
}

function FilterPanel({ data, filters, setF, applyFilters, resetFilters, filtersDirty, FILTERS_DEFAULT,
  filtersOpen, setFiltersOpen, activeCount, shown, total }) {
  const F = filters;
  const leagues = [...new Set(data.pool.map((p) => p.lg))].filter(Boolean).sort();
  const AGE_PRESETS = [["do 23", { ageMin: 16, ageMax: 23 }], ["24-28", { ageMin: 24, ageMax: 28 }],
    ["29+", { ageMin: 29, ageMax: 45 }], ["każdy", { ageMin: 16, ageMax: 45 }]];
  const isPreset = (p) => F.ageMin === p.ageMin && F.ageMax === p.ageMax;

  return (
    <div style={{ marginBottom: 18, background: C.panel, border: `1px solid ${activeCount > 0 ? C.redHi : C.line}`,
      borderRadius: 12, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "stretch" }}>
        <button onClick={() => setFiltersOpen(!filtersOpen)}
          style={{ flex: 1, display: "flex", alignItems: "center", gap: 10, background: "transparent",
            border: "none", color: C.bone, padding: "12px 16px", cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
          <span className="mono" style={{ fontSize: 11, letterSpacing: 1.5, color: activeCount > 0 ? C.redHi : C.steel }}>
            FILTRY
          </span>
          {activeCount > 0 && (
            <span className="mono" style={{ fontSize: 10, fontWeight: 800, background: C.red, color: "#fff",
              borderRadius: 20, padding: "2px 8px" }}>{activeCount}</span>
          )}
          <span style={{ marginLeft: "auto", fontSize: 12, color: C.steel, fontWeight: 500 }}>
            {shown} z {total} kandydatów
          </span>
          <span className="mono" style={{ fontSize: 11, color: C.steel }}>{filtersOpen ? "▲" : "▼"}</span>
        </button>
        {filtersDirty && (
          <button onClick={applyFilters} title="Zastosuj zmienione filtry"
            style={{ background: C.red, color: "#fff", border: "none", padding: "0 18px",
              cursor: "pointer", fontSize: 13, fontWeight: 700, whiteSpace: "nowrap" }}>
            Szukaj ↵
          </button>
        )}
      </div>

      {filtersOpen && (
        <div style={{ padding: "4px 16px 16px", borderTop: `1px solid ${C.line}`,
          display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 18 }}>

          {/* PRESETY */}
          <div style={{ gridColumn: "1 / -1", display: "flex", flexWrap: "wrap", gap: 8,
            alignItems: "center", paddingTop: 12 }}>
            <span className="mono" style={{ fontSize: 10, letterSpacing: 1, color: C.steel, textTransform: "uppercase" }}>Preset</span>
            <button onClick={() => setF({ ageMin: 16, ageMax: 26, priceMax: 3, showUnpriced: true })}
              style={{ background: C.red, color: "#fff", border: "none", borderRadius: 8,
                padding: "6px 12px", fontSize: 12, cursor: "pointer", fontWeight: 700 }}>
              Fragmentator · ≤3 mln € · ≤26 lat
            </button>
            <span style={{ fontSize: 11, color: C.steel }}>ustawia filtry — zatwierdź „Szukaj"</span>
          </div>

          {/* WIEK */}
          <div style={{ paddingTop: 14 }}>
            <FLabel>Wiek: <b style={{ color: C.bone }}>{F.ageMin > 16 ? `${F.ageMin}-${F.ageMax}` : `do ${F.ageMax}`}</b> lat</FLabel>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 9 }}>
              {AGE_PRESETS.map(([lbl, p]) => (
                <button key={lbl} onClick={() => setF(p)} style={{
                  background: isPreset(p) ? C.red : "transparent", color: isPreset(p) ? "#fff" : C.steel,
                  border: `1px solid ${isPreset(p) ? C.red : C.line}`, borderRadius: 7,
                  padding: "4px 10px", fontSize: 11.5, cursor: "pointer", fontWeight: 600 }}>{lbl}</button>
              ))}
            </div>
            {/* Jeden suwak — górna granica wieku (dwa nakładające się rozjeżdżały się). */}
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <input type="range" min={16} max={45} value={F.ageMax}
                onChange={(e) => setF({ ageMax: Math.max(+e.target.value, F.ageMin) })}
                style={{ flex: 1, accentColor: C.red }} />
              <span className="mono" style={{ fontSize: 12, color: C.steelHi, width: 48, textAlign: "right" }}>{F.ageMax} lat</span>
            </div>
          </div>

          {/* CENA */}
          <div style={{ paddingTop: 14 }}>
            <FLabel>Cena maks.: <b style={{ color: C.bone }}>
              {F.priceMax >= 50 ? "bez limitu" : `€${F.priceMax}M`}</b></FLabel>
            <input type="range" min={0} max={50} step={0.5} value={F.priceMax}
              onChange={(e) => setF({ priceMax: +e.target.value })}
              style={{ width: "100%", accentColor: C.red, marginBottom: 8 }} />
            <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12,
              color: C.steelHi, cursor: "pointer" }}>
              <input type="checkbox" checked={F.showUnpriced}
                onChange={(e) => setF({ showUnpriced: e.target.checked })}
                style={{ accentColor: C.red, cursor: "pointer" }} />
              Pokaż też bez wyceny
            </label>
            <div style={{ fontSize: 10.5, color: C.steel, marginTop: 4, lineHeight: 1.4 }}>
              Część kandydatów nie ma wartości rynkowej w bazie — filtr ceny ich nie dotyczy.
            </div>
          </div>

          {/* MINUTY W BIEŻĄCYM SEZONIE */}
          <div style={{ paddingTop: 14 }}>
            <FLabel>Minuty w tym sezonie: <b style={{ color: C.bone }}>
              {(F.minNowMax ?? 3000) >= 3000 ? `od ${F.minNowMin ?? 0}′` : `${F.minNowMin ?? 0}–${F.minNowMax}′`}</b></FLabel>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 9 }}>
              {[["pod wypożyczenie", { minNowMin: 0, minNowMax: 450 }], ["gra regularnie", { minNowMin: 900, minNowMax: 3000 }],
                ["dowolnie", { minNowMin: 0, minNowMax: 3000 }]].map(([lbl, pr]) => {
                const on = (F.minNowMin ?? 0) === pr.minNowMin && (F.minNowMax ?? 3000) === pr.minNowMax;
                return (
                  <button key={lbl} onClick={() => setF(pr)} style={{
                    background: on ? C.red : "transparent", color: on ? "#fff" : C.steel,
                    border: `1px solid ${on ? C.red : C.line}`, borderRadius: 7,
                    padding: "4px 10px", fontSize: 11.5, cursor: "pointer", fontWeight: 600 }}>{lbl}</button>
                );
              })}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "34px 1fr 54px", gap: 8, alignItems: "center", fontSize: 11, color: C.steel }}>
              <span>od</span>
              <input type="range" min={0} max={3000} step={90} value={F.minNowMin ?? 0}
                onChange={(e) => setF({ minNowMin: Math.min(+e.target.value, F.minNowMax ?? 3000) })} style={{ accentColor: C.red }} />
              <span className="mono" style={{ textAlign: "right", color: C.steelHi }}>{F.minNowMin ?? 0}′</span>
              <span>do</span>
              <input type="range" min={0} max={3000} step={90} value={F.minNowMax ?? 3000}
                onChange={(e) => setF({ minNowMax: Math.max(+e.target.value, F.minNowMin ?? 0) })} style={{ accentColor: C.red }} />
              <span className="mono" style={{ textAlign: "right", color: C.steelHi }}>{(F.minNowMax ?? 3000) >= 3000 ? "bez" : `${F.minNowMax}′`}</span>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: C.steelHi, cursor: "pointer", marginTop: 6 }}>
              <input type="checkbox" checked={F.showNoMinutes !== false}
                onChange={(e) => setF({ showNoMinutes: e.target.checked })} style={{ accentColor: C.red, cursor: "pointer" }} />
              Pokaż też bez danych o bieżącym sezonie
            </label>
            <div style={{ fontSize: 10.5, color: C.steel, marginTop: 4, lineHeight: 1.4 }}>
              Minuty z bieżącego sezonu StatsBomb (liga zawodnika i inne ligi w danych). Poziom nadal liczony z sezonu bazowego.
            </div>
          </div>

          {/* KOHERENCJA + POZIOM */}
          <div style={{ paddingTop: 14 }}>
            <FLabel>Min. koherencja: <b style={{ color: C.bone }}>{F.cohMin}%</b></FLabel>
            <input type="range" min={0} max={100} value={F.cohMin}
              onChange={(e) => setF({ cohMin: +e.target.value })}
              style={{ width: "100%", accentColor: C.red, marginBottom: 12 }} />
            <FLabel>Min. poziom: <b style={{ color: C.bone }}>{F.levelMin}</b></FLabel>
            <input type="range" min={0} max={100} value={F.levelMin}
              onChange={(e) => setF({ levelMin: +e.target.value })}
              style={{ width: "100%", accentColor: C.red, marginBottom: 12 }} />
            <FLabel>Maks. różnica wzrostu: <b style={{ color: C.bone }}>{F.heightTol > 0 ? `±${F.heightTol} cm` : "bez limitu"}</b></FLabel>
            <input type="range" min={0} max={20} value={F.heightTol}
              onChange={(e) => setF({ heightTol: +e.target.value })}
              style={{ width: "100%", accentColor: C.red }} />
          </div>

          {/* JAKOSC DANYCH + LIGI */}
          <div style={{ paddingTop: 14 }}>
            <FLabel>Jakość danych</FLabel>
            <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12,
              color: C.steelHi, cursor: "pointer", marginBottom: 12 }}>
              <input type="checkbox" checked={F.onlyReliable}
                onChange={(e) => setF({ onlyReliable: e.target.checked })}
                style={{ accentColor: C.red, cursor: "pointer" }} />
              Tylko pełne dane (bez ⚠)
            </label>
            <FLabel>Ligi {F.leagues.length > 0 && <span style={{ color: C.redHi }}>({F.leagues.length})</span>}</FLabel>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 108, overflowY: "auto" }}>
              {leagues.map((lg) => {
                const on = F.leagues.includes(lg);
                return (
                  <button key={lg} onClick={() => setF({
                    leagues: on ? F.leagues.filter((x) => x !== lg) : [...F.leagues, lg] })}
                    title={lg} style={{ background: on ? C.red : "transparent", color: on ? "#fff" : C.steel,
                      border: `1px solid ${on ? C.red : C.line}`, borderRadius: 7, padding: "4px 9px",
                      fontSize: 11, cursor: "pointer", fontWeight: 600, maxWidth: 190,
                      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lg}</button>
                );
              })}
            </div>
          </div>

          <div style={{ gridColumn: "1 / -1", paddingTop: 4, display: "flex", gap: 10,
            alignItems: "center", flexWrap: "wrap" }}>
            <button onClick={applyFilters} disabled={!filtersDirty}
              style={{ background: filtersDirty ? C.red : C.panel2, color: filtersDirty ? "#fff" : C.steel,
                border: `1px solid ${filtersDirty ? C.red : C.line}`, borderRadius: 8, padding: "8px 20px",
                fontSize: 13, cursor: filtersDirty ? "pointer" : "default", fontWeight: 700 }}>
              Szukaj
            </button>
            {activeCount > 0 && (
              <button onClick={resetFilters}
                style={{ background: "transparent", color: C.redHi, border: `1px solid ${C.red}66`,
                  borderRadius: 8, padding: "8px 14px", fontSize: 12, cursor: "pointer", fontWeight: 600 }}>
                Wyczyść ({activeCount})
              </button>
            )}
            {filtersDirty && (
              <span style={{ fontSize: 11.5, color: C.warn }}>
                Zmieniono filtry — kliknij „Szukaj", by zastosować.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
function FLabel({ children }) {
  return <div className="mono" style={{ fontSize: 10, letterSpacing: 1, color: C.steel,
    textTransform: "uppercase", marginBottom: 7 }}>{children}</div>;
}

// ============================ PRIMITIVES ============================
function Splash({ children }) {
  return (
    <div style={{ minHeight: "100vh", background: C.ink, color: C.steel, display: "flex",
      alignItems: "center", justifyContent: "center", fontFamily: "'Inter',system-ui", fontSize: 14,
      padding: 24, textAlign: "center" }}>{children}</div>
  );
}
function Stat({ n, l, accent }) {
  return (
    <div>
      <div className="disp" style={{ fontSize: 32, lineHeight: 0.95, color: accent ? C.club : C.bone }}>{n}</div>
      <div style={{ fontSize: 11.5, color: C.steel, marginTop: 5, fontWeight: 500 }}>{l}</div>
    </div>
  );
}
// Przełącznik motywu (segment jasny/ciemny) — prawy górny róg nagłówka.
function ThemeToggle({ theme, onToggle }) {
  return (
    <div role="group" aria-label="Motyw" style={{ display: "inline-flex", gap: 3, padding: 3,
      background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 11 }}>
      {[["light", "☀︎", "Jasny"], ["dark", "☾", "Ciemny"]].map(([m, ic, lab]) => {
        const on = theme === m;
        return (
          <button key={m} onClick={() => { if (!on) onToggle(); }} aria-pressed={on} title={`Motyw ${lab.toLowerCase()}`}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 11px", borderRadius: 8,
              border: "none", cursor: "pointer", fontSize: 13, fontWeight: on ? 640 : 500,
              background: on ? C.panel : "transparent", color: on ? C.bone : C.steel,
              boxShadow: on ? "0 1px 2px rgba(20,20,50,.14)" : "none" }}>
            <span style={{ fontSize: 13, lineHeight: 1 }}>{ic}</span>{lab}
          </button>
        );
      })}
    </div>
  );
}
function Kpi({ l, v, c }) {
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "12px 15px" }}>
      <div className="mono" style={{ fontSize: 9.5, color: C.steel, letterSpacing: 1, textTransform: "uppercase" }}>{l}</div>
      <div className="disp" style={{ fontSize: 22, marginTop: 3, color: c || C.bone }}>{v}</div>
    </div>
  );
}
function Lead({ children }) {
  return <p style={{ fontSize: 14.5, color: C.steelHi, lineHeight: 1.55, maxWidth: 760, margin: 0 }}>{children}</p>;
}
function Note({ children }) {
  return <p style={{ fontSize: 11.5, color: C.steel, lineHeight: 1.55, marginTop: 18, maxWidth: 760 }}>{children}</p>;
}
function RcExplainer({ compact }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginTop: compact ? 12 : 16, maxWidth: 760 }}>
      <button onClick={() => setOpen((o) => !o)}
        style={{ display: "inline-flex", alignItems: "center", gap: 8, background: `${C.red}14`,
          border: `1px solid ${C.red}44`, borderRadius: 9, padding: "8px 13px", cursor: "pointer",
          color: C.bone, fontSize: 12.5, fontWeight: 600 }}>
        <span className="mono" style={{ fontSize: 10, fontWeight: 800, color: C.redHi,
          border: `1px solid ${C.red}`, borderRadius: 4, padding: "1px 5px" }}>RC</span>
        Co oznacza RC?
        <span className="mono" style={{ fontSize: 11, color: C.steel }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div style={{ marginTop: 8, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
          padding: "15px 17px", fontSize: 13, color: C.steelHi, lineHeight: 1.6 }}>
          <b style={{ color: C.bone }}>RC (Rating Class)</b> to poziom zawodnika w skali 0–100, gdzie punktem
          odniesienia jest <b style={{ color: C.bone }}>Ekstraklasa</b> — polska liga stanowi bazę (handicap 0%).
          Im wyższe RC, tym mocniejszy zawodnik.
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            <div>· <b style={{ color: C.bone }}>Surowy RC</b> — poziom zawodnika liczony w jego własnej lidze.</div>
            <div>· <b style={{ color: C.bone }}>Handicap ligi</b> — o ile dana liga jest mocniejsza/słabsza od Ekstraklasy,
              osobno per linia (bramka / obrona / pomoc / atak).</div>
            <div>· <b style={{ color: C.bone }}>Poziom skorygowany</b> — surowy RC podniesiony lub obniżony o handicap.
              Reguła: <span className="mono" style={{ color: C.proxy }}>10% różnicy ligi = RC+1</span>.</div>
          </div>
          {!compact && (
            <div style={{ marginTop: 10, fontSize: 12, color: C.steel }}>
              Przykład: zawodnik z RC 55 w lidze o handicapie pomocy +10% ma poziom skorygowany 57 względem Ekstraklasy.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
function Empty({ children }) {
  return (
    <div style={{ background: C.panel, border: `1px dashed ${C.line}`, borderRadius: 12, padding: 24,
      color: C.steel, fontSize: 13.5, lineHeight: 1.5 }}>{children}</div>
  );
}
// Kolor "tieru" karty (FIFA-like): złoto / srebro / brąz wg poziomu RC.
function tierColor(rc) {
  // Kolor liczby RC — teraz świadomy motywu (deleguje do rcTextColor na tokenach C).
  return rcTextColor(rc);
}
// Znacznik „ocena z danych historycznych" — dla zawodników, których RC policzono
// z poprzedniego sezonu (brak wystarczającej próbki w bieżącym). Odróżnia realną
// ocenę na świeżych danych od tej dociągniętej z historii.
function HistBadge({ p, fontSize = 9, ml = 5 }) {
  if (!p || p.rc_source !== "historical") return null;
  const s = p.rc_season || "poprz. sezonu";
  return (
    <span className="mono"
      title={`Ocena policzona na danych z sezonu ${s} — zawodnik nie ma jeszcze wystarczającej próbki meczowej w bieżącym sezonie.`}
      style={{ fontSize, color: C.blueHi, background: `${C.blueHi}1c`, border: `1px solid ${C.blueHi}66`,
        borderRadius: 4, padding: "1px 5px", fontWeight: 700, marginLeft: ml, whiteSpace: "nowrap", cursor: "help" }}>
      hist. {s}
    </span>
  );
}
// Znacznik „prognoza" — RC policzone z danych zawodnika w POPRZEDNIM KLUBIE/lidze
// (bieżący sezon), bo nie ma jeszcze minut w Rakowie. Skraca etykietę ligi do kodu w ().
function ForecastBadge({ p, fontSize = 9, ml = 5 }) {
  if (!p || p.rc_source !== "other_league") return null;
  const lg = p.rc_league || "";
  const m = /\(([^)]+)\)/.exec(lg);          // np. „1. HNL (HR)" -> HR
  const short = m ? m[1] : (lg.split(" ")[0] || "inna liga");
  return (
    <span className="mono"
      title={`Prognoza: RC policzone z gry zawodnika w poprzednim klubie${lg ? ` (${lg})` : ""} — nie ma jeszcze minut w Rakowie. Ocena orientacyjna, zweryfikuje się z pierwszymi występami.`}
      style={{ fontSize, color: C.proxy, background: `${C.proxy}1c`, border: `1px solid ${C.proxy}66`,
        borderRadius: 4, padding: "1px 5px", fontWeight: 700, marginLeft: ml, whiteSpace: "nowrap", cursor: "help" }}>
      prognoza · {short}
    </span>
  );
}
// Znacznik „dane cząstkowe" — RC policzone na małej próbie (poniżej pełnego progu
// minut), mocno ściągnięte shrinkage'em. Pokazywany zamiast „b.d.", gdy zawodnik ma
// realne, choć niepełne dane. Tooltip mówi z ilu minut i czy doliczono puchary.
function PartialBadge({ p, fontSize = 8, ml = 0 }) {
  if (!p || !p.rc_partial) return null;
  const mt = p.minutes_total != null ? Math.round(p.minutes_total) : null;
  const cup = p.cup_counted && p.minutes_cup ? Math.round(p.minutes_cup) : 0;
  const tip = "Dane cząstkowe — RC policzone na małej próbie minut"
    + (mt != null ? ` (${mt}′${cup ? `, w tym ${cup}′ w pucharach` : ""})` : "")
    + ", mocno ściągnięte w stronę średniej. Traktuj jako wstępne — dopełni się z minutami.";
  return (
    <span className="mono" title={tip}
      style={{ fontSize, color: C.warn, background: `${C.warn}1c`, border: `1px solid ${C.warn}66`,
        borderRadius: 4, padding: "1px 5px", fontWeight: 700, marginLeft: ml, whiteSpace: "nowrap", cursor: "help" }}>
      dane cząstkowe
    </span>
  );
}
// Pojedynczy słupek atrybutu (z-score → szerokość, kolor wg znaku).
function AttrBar({ label, z, better }) {
  const col = better === false ? C.bad : better === true ? C.good : (z >= 0 ? C.good : C.bad);
  const w = Math.min(Math.abs(z) / 3, 1) * 100;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
      <span style={{ fontSize: 11.5, color: C.steelHi, width: 152, flexShrink: 0,
        whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={label}>{label}</span>
      <div style={{ flex: 1, height: 6, background: C.panel2, borderRadius: 3, overflow: "hidden" }}>
        <div style={{ width: `${w}%`, height: "100%", background: col }} />
      </div>
      <span className="mono" style={{ fontSize: 10.5, color: col, width: 34, textAlign: "right", flexShrink: 0 }}>
        {z > 0 ? "+" : ""}{z.toFixed(1)}
      </span>
    </div>
  );
}
// Najmocniejszy i najsłabszy atrybut wg profilu stylu (z-score vs Ekstraklasa).
// Zwraca { top, bottom } albo null, gdy profil płaski/brak danych.
function topBottomAttr(profile, labels) {
  if (!Array.isArray(profile) || !profile.length) return null;
  const L = (Array.isArray(labels) && labels.length) ? labels : STYLE_LABELS;
  const items = profile.map((z, i) => ({ label: L[i], z: Number(z) || 0 }))
    .filter((x) => x.label && x.z !== 0);
  if (!items.length) return null;
  const top = items.reduce((a, b) => (b.z > a.z ? b : a));
  const bottom = items.reduce((a, b) => (b.z < a.z ? b : a));
  return { top: top.z >= 0.4 ? top : null, bottom: bottom.z <= -0.4 ? bottom : null };
}

// Oczekiwanie trenera: subiektywna najmocniejsza/najsłabsza strona zawodnika okiem
// sztabu — zapisywana lokalnie (per zawodnik), obok danych modelu. To celowo NIE
// wpływa na RC ani koherencję; to notatka trenerska do zestawienia z profilem.
function loadExpect() {
  try { return JSON.parse(localStorage.getItem(EXPECT_KEY) || "{}") || {}; } catch { return {}; }
}
function CoachExpectation({ playerId, playerName }) {
  const [store, setStore] = useState(loadExpect);
  const cur = (playerId && store[playerId]) || {};
  const [strong, setStrong] = useState(cur.strong || "");
  const [weak, setWeak] = useState(cur.weak || "");
  const [note, setNote] = useState(cur.note || "");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const c = (playerId && loadExpect()[playerId]) || {};
    setStrong(c.strong || ""); setWeak(c.weak || ""); setNote(c.note || ""); setSaved(false);
  }, [playerId]);
  let by = "", at = "";
  try { const a = JSON.parse(localStorage.getItem(AUTH_KEY) || "{}"); by = (a && a.evaluator) || ""; } catch {}
  const save = () => {
    if (!playerId) return;
    const rec = { strong: strong.trim(), weak: weak.trim(), note: note.trim(),
      by: by || cur.by || "", at: new Date().toISOString().slice(0, 10) };
    const next = { ...loadExpect(), [playerId]: rec };
    try { localStorage.setItem(EXPECT_KEY, JSON.stringify(next)); } catch {}
    setStore(next); at = rec.at; setSaved(true);
  };
  const dirty = strong !== (cur.strong || "") || weak !== (cur.weak || "") || note !== (cur.note || "");
  const field = { width: "100%", boxSizing: "border-box", background: C.ink, color: C.bone,
    border: `1px solid ${C.line}`, borderRadius: 8, padding: "8px 10px", fontSize: 12.5,
    fontFamily: "inherit", resize: "vertical", outline: "none" };
  const lab = { fontSize: 10.5, letterSpacing: 1.2, fontWeight: 700, marginBottom: 5, display: "block" };
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "16px 18px", marginTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12, gap: 10, flexWrap: "wrap" }}>
        <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.blue, fontWeight: 700 }}>OCZEKIWANIE TRENERA</div>
        <div style={{ fontSize: 10.5, color: C.steel }}>
          {cur.at ? `zapisano ${cur.by ? `przez ${cur.by} ` : ""}· ${cur.at}` : "notatka trenerska — nie wpływa na RC"}
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: "12px 20px" }}>
        <div>
          <span className="mono" style={{ ...lab, color: C.good }}>NAJMOCNIEJSZA STRONA</span>
          <textarea rows={2} style={field} value={strong} onChange={(e) => { setStrong(e.target.value); setSaved(false); }}
            placeholder="np. gra w powietrzu, 1v1 w obronie…" />
        </div>
        <div>
          <span className="mono" style={{ ...lab, color: C.bad }}>NAJSŁABSZA STRONA</span>
          <textarea rows={2} style={field} value={weak} onChange={(e) => { setWeak(e.target.value); setSaved(false); }}
            placeholder="np. gra pod presją, wykończenie…" />
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <span className="mono" style={{ ...lab, color: C.steel }}>UWAGI / OCZEKIWANIE</span>
        <textarea rows={2} style={field} value={note} onChange={(e) => { setNote(e.target.value); setSaved(false); }}
          placeholder="czego oczekujemy od zawodnika, w jakiej roli…" />
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12 }}>
        <button onClick={save} disabled={!dirty && !saved}
          style={{ background: dirty ? C.blue : C.panel2, color: dirty ? "#fff" : C.steel,
            border: `1px solid ${dirty ? C.blue : C.line}`, borderRadius: 8, padding: "7px 16px",
            fontSize: 12, fontWeight: 700, cursor: dirty ? "pointer" : "default" }}>
          {saved && !dirty ? "Zapisano ✓" : "Zapisz"}
        </button>
        {saved && !dirty && <span style={{ fontSize: 11, color: C.good }}>zapisano lokalnie</span>}
      </div>
    </div>
  );
}

// Mocne strony zawodnika — top atrybuty wg profilu stylu (z-score vs Ekstraklasa).
function StrengthsPanel({ profile, name, labels }) {
  if (!Array.isArray(profile) || profile.length === 0) {
    return <Empty>Profil stylu <b>{name}</b> pojawi się po najbliższym odświeżeniu danych ze StatsBomb (pipeline dokłada wektor atrybutów do <span className="mono">data.json</span>).</Empty>;
  }
  const L = (Array.isArray(labels) && labels.length) ? labels : STYLE_LABELS;
  const items = profile
    .map((z, i) => ({ label: L[i], z: Number(z) || 0 }))
    .filter((x) => x.label && x.z !== 0 && Math.abs(x.z) >= 0.5);
  const strong = items.filter((x) => x.z > 0).sort((a, b) => b.z - a.z).slice(0, 6);
  const weak = items.filter((x) => x.z < 0).sort((a, b) => a.z - b.z).slice(0, 4);
  if (!strong.length && !weak.length) {
    return <Empty>Profil <b>{name}</b> jest blisko średniej Ekstraklasy we wszystkich atrybutach — brak wyraźnych wychyleń.</Empty>;
  }
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "16px 18px" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: "8px 28px" }}>
        <div>
          <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.good, fontWeight: 700, marginBottom: 10 }}>MOCNE STRONY</div>
          {strong.length ? strong.map((x) => <AttrBar key={x.label} label={x.label} z={x.z} />)
            : <div style={{ fontSize: 12, color: C.steel }}>brak wyraźnych atutów nad średnią ligi</div>}
        </div>
        {weak.length > 0 && (
          <div>
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.bad, fontWeight: 700, marginBottom: 10 }}>DO POPRAWY</div>
            {weak.map((x) => <AttrBar key={x.label} label={x.label} z={x.z} />)}
          </div>
        )}
      </div>
      <div style={{ fontSize: 10.5, color: C.steel, marginTop: 10 }}>
        Skala: z-score względem Ekstraklasy (0 = średnia ligi). Atrybuty fizyczne (bieg, sprinty, prędkość) tylko dla zawodników z danymi SkillCorner.
      </div>
    </div>
  );
}
// "W czym kandydat lepszy od naszego" — różnica profili metryka po metryce.
// Preferuje profil dopasowany do pozycji (profile_pos + etykiety z data.json),
// z fallbackiem do profilu uniwersalnego, gdy danych pozycyjnych brak.
function ComparePanel({ sel, cand, labels }) {
  const usePos = Array.isArray(labels) && labels.length
    && Array.isArray(sel?.profile_pos) && Array.isArray(cand?.profile_pos);
  const a = usePos ? sel.profile_pos : (Array.isArray(sel?.profile) ? sel.profile : null);
  const b = usePos ? cand.profile_pos : (Array.isArray(cand?.profile) ? cand.profile : null);
  const L = usePos ? labels : STYLE_LABELS;
  if (!a || !b) {
    return (
      <div style={{ background: C.panel2, borderTop: `1px solid ${C.line}`, borderRadius: "0 0 12px 12px", padding: "12px 18px", fontSize: 12, color: C.steel }}>
        Porównanie atrybutów włączy się po najbliższym odświeżeniu danych ze StatsBomb — pipeline dokłada profil stylu {!a ? "naszego zawodnika" : "kandydata"} do <span className="mono">data.json</span>.
      </div>
    );
  }
  const diffs = L
    .map((label, i) => ({ label, d: (Number(b[i]) || 0) - (Number(a[i]) || 0), any: (Number(a[i]) || 0) !== 0 || (Number(b[i]) || 0) !== 0 }))
    .filter((x) => x.any && Math.abs(x.d) >= 0.4);
  const better = diffs.filter((x) => x.d > 0).sort((x, y) => y.d - x.d).slice(0, 4);
  const worse = diffs.filter((x) => x.d < 0).sort((x, y) => x.d - y.d).slice(0, 4);
  return (
    <div style={{ background: C.panel2, borderTop: `1px solid ${C.line}`, borderRadius: "0 0 12px 12px", padding: "14px 18px" }}>
      {(!better.length && !worse.length) ? (
        <div style={{ fontSize: 12, color: C.steel }}>Profile stylu obu zawodników są bardzo zbliżone — brak wyraźnych różnic w atrybutach.</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: "8px 28px" }}>
          <div>
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.good, fontWeight: 700, marginBottom: 10 }}>LEPSZY OD {surnameU(sel.name)}</div>
            {better.length ? better.map((x) => <AttrBar key={x.label} label={x.label} z={x.d} better={true} />)
              : <div style={{ fontSize: 12, color: C.steel }}>w żadnym atrybucie wyraźnie nie przewyższa</div>}
          </div>
          <div>
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.5, color: C.bad, fontWeight: 700, marginBottom: 10 }}>SŁABSZY</div>
            {worse.length ? worse.map((x) => <AttrBar key={x.label} label={x.label} z={x.d} better={false} />)
              : <div style={{ fontSize: 12, color: C.steel }}>nie ustępuje w żadnym istotnym atrybucie</div>}
          </div>
        </div>
      )}
      <div style={{ fontSize: 10.5, color: C.steel, marginTop: 10 }}>Różnica z-score: kandydat − {sel.name}. Porównywane tylko atrybuty z realną próbką.</div>
    </div>
  );
}
const surnameU = (nm) => { const t = String(nm || "").trim().split(" "); return (t[t.length - 1] || "").toUpperCase(); };
// TOP5 do obserwacji — najlepszy kompromis jakość / cena.
// skill = mieszanka poziomu i koherencji (dopasowania do naszego zawodnika),
// wartość = skill / pierwiastek z ceny (kara za cenę maleje przy droższych).
// Bramka jakości (skill>=62, luzowana), żeby nie promować taniej przypadkowości.
function Top5Panel({ candidates, sel, short, toggleShort, fmt }) {
  // Ranking: jakość (poziom) + dopasowanie stylu (koherencja) — tak samo jak propozycje
  // przy „Priorytetach", żeby najlepszy proponowany zawodnik był tu #1 (bez twardego limitu
  // ceny, który wcześniej ukrywał droższe, mocne propozycje). Stosunek jakość/cena ma
  // osobną zakładkę „Okazje". Profil: młodzi (≤27 lat) z wyceną.
  const AGE_CAP = 27;
  const scored = candidates
    .filter((c) => !c.p.level_estimated && (Number(c.p.mv) || 0) > 0
      && (Number(c.p.age) || 99) <= AGE_CAP)
    .map((c) => {
      const skill = 0.45 * (Number(c.m.level) || 0) + 0.55 * (Number(c.m.coherence) || 0);
      return { ...c, skill };
    });
  if (!scored.length) return (
    <div style={{ margin: "4px 0 20px", background: `linear-gradient(120deg, ${C.panel}, ${C.ink})`,
      border: `1px solid ${C.proxy}66`, borderRadius: 14, padding: "16px 18px" }}>
      <span className="disp" style={{ fontSize: 17, color: C.proxy }}>◆ TOP 5 DO OBSERWACJI</span>
      <div style={{ fontSize: 12.5, color: C.steel, marginTop: 8 }}>
        Brak kandydatów na pozycji <b className="mono" style={{ color: C.steelHi }}>{sel.pos}</b> spełniających profil obserwacji (do {AGE_CAP} lat, z wyceną). Poszerz kryteria w filtrach powyżej.
      </div>
    </div>
  );
  const gate = (f) => scored.filter((c) => c.skill >= f).sort((a, b) => b.skill - a.skill);
  let ranked = gate(62);
  if (ranked.length < 5) ranked = gate(52);
  if (ranked.length < 3) ranked = [...scored].sort((a, b) => b.skill - a.skill);
  const top = ranked.slice(0, 5);
  const maxV = Math.max(...top.map((c) => c.skill)) || 1;
  const cohCol = (v) => (v > 70 ? C.good : v > 45 ? C.warn : C.bad);
  return (
    <div style={{ margin: "4px 0 20px", background: `linear-gradient(120deg, ${C.panel}, ${C.ink})`,
      border: `1px solid ${C.proxy}66`, borderRadius: 14, padding: "16px 18px" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        <span className="disp" style={{ fontSize: 17, color: C.proxy }}>◆ TOP 5 DO OBSERWACJI</span>
        <span style={{ fontSize: 12, color: C.steel }}>najlepsi kandydaci na pozycji <b className="mono" style={{ color: C.steelHi }}>{sel.pos}</b> · ranking: <b style={{ color: C.steelHi }}>jakość + dopasowanie stylu</b> (do 27 lat)</span>
      </div>
      <div className="hscroll"><div style={{ display: "grid", gap: 7, minWidth: 600 }}>
        {top.map((c, i) => (
          <div key={c.p.id} style={{ display: "grid", gridTemplateColumns: "22px 1.5fr 0.7fr 0.8fr 0.9fr 1.1fr auto",
            gap: 12, alignItems: "center", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "10px 13px" }}>
            <span className="disp" style={{ fontSize: 18, color: C.proxy, textAlign: "center" }}>{i + 1}</span>
            <div style={{ minWidth: 0 }}>
              <a href={tmLink(c.p)} target="_blank" rel="noopener noreferrer" title="Otwórz profil w Transfermarkt"
                style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                  display: "block", color: C.bone, textDecoration: "none" }}
                onMouseOver={(e) => { e.currentTarget.style.color = C.blueHi; e.currentTarget.style.textDecoration = "underline"; }}
                onMouseOut={(e) => { e.currentTarget.style.color = C.bone; e.currentTarget.style.textDecoration = "none"; }}>
                {c.p.name && c.p.name !== "?" ? c.p.name : c.p.lg} <span style={{ fontSize: 9, color: C.steel }}>↗</span>
              </a>
              <div style={{ fontSize: 10.5, color: C.steel, marginTop: 1 }}>{c.p.lg} · {c.p.age} lat · do {c.p.contract}</div>
            </div>
            <div style={{ textAlign: "center" }}>
              <div className="disp" style={{ fontSize: 18, lineHeight: 0.9 }}>{c.m.level}</div>
              <div style={{ fontSize: 9, color: C.steel }}>poziom</div>
            </div>
            <div style={{ textAlign: "center" }}>
              <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: cohCol(c.m.coherence) }}>{Math.round(c.m.coherence)}%</div>
              <div style={{ fontSize: 9, color: C.steel }}>koh.</div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="disp" style={{ fontSize: 16, color: C.proxy, lineHeight: 0.9 }}>{fmt(Number(c.p.mv))}</div>
              <div style={{ fontSize: 9, color: C.steel }}>Transfermarkt</div>
            </div>
            <div title="Jakość + dopasowanie stylu = 0,45·poziom + 0,55·koherencja">
              <div style={{ height: 6, background: C.panel2, borderRadius: 3, overflow: "hidden" }}>
                <div style={{ width: `${(c.skill / maxV) * 100}%`, height: "100%", background: C.proxy }} />
              </div>
              <div style={{ fontSize: 9, color: C.steel, marginTop: 3 }}>jakość+styl</div>
            </div>
            <button onClick={() => toggleShort(c.p)} title="Lista obserwowanych"
              style={{ background: short.includes(c.p.id) ? C.red : "transparent",
                color: short.includes(c.p.id) ? "#fff" : C.steel, border: `1px solid ${short.includes(c.p.id) ? C.red : C.line}`,
                borderRadius: 9, width: 34, height: 34, cursor: "pointer", fontSize: 15 }}>
              {short.includes(c.p.id) ? "★" : "☆"}
            </button>
          </div>
        ))}
      </div></div>
      <div style={{ fontSize: 10.5, color: C.steel, marginTop: 10 }}>
        Ranking = jakość (poziom) + dopasowanie stylu (0,45·poziom + 0,55·koherencja) — ta sama logika, co propozycje przy „Priorytetach", więc najlepszy proponowany zawodnik jest tu #1 (bez ukrywania droższych). Cena pokazana obok; stosunek jakość/cena ma osobną zakładkę „Okazje". Podpowiedź do obserwacji, nie ostateczny ranking.
      </div>
    </div>
  );
}
// Twarz zawodnika: zdjęcie (Wikimedia) jeśli jest, w innym wypadku sylwetka.
function Face({ name, src, size = 44, ring = C.line }) {
  const [broken, setBroken] = useState(false);
  const show = src && !broken;
  return (
    <div style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", flexShrink: 0,
      background: `linear-gradient(160deg, ${C.panelHi}, ${C.panel2})`, border: `1px solid ${ring}`,
      boxShadow: "inset 0 0 0 1px rgba(0,0,0,.04)",
      display: "flex", alignItems: "center", justifyContent: "center", position: "relative" }}>
      {show ? (
        <img src={src} alt={name || ""} onError={() => setBroken(true)}
          style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top center" }} />
      ) : (
        <svg viewBox="0 0 24 24" width={size * 0.66} height={size * 0.66} aria-hidden="true"
          style={{ opacity: 0.42 }}>
          <circle cx="12" cy="8.2" r="3.9" fill={C.steelHi} />
          <path d="M4.2 20.5c0-4.3 3.5-6.8 7.8-6.8s7.8 2.5 7.8 6.8z" fill={C.steelHi} />
        </svg>
      )}
    </div>
  );
}
function SectionLabel({ children }) {
  // Odporność: children bywa tablicą węzłów (interpolacja `{...}`), a nie stringiem.
  const flat = Array.isArray(children) ? children : [children];
  const content = flat.every((c) => typeof c === "string")
    ? flat.join("").toUpperCase() : children;
  return (
    <div className="mono" style={{ fontSize: 11, letterSpacing: 2, color: C.red, fontWeight: 700,
      margin: "26px 0 12px", display: "flex", alignItems: "center", gap: 10 }}>
      {content}<span style={{ flex: 1, height: 1, background: C.line }} />
    </div>
  );
}

// ======================= MODUŁY DECYZYJNE =======================
// wspólny baner „dane pojawią się po odświeżeniu"
function InfoBanner({ children }) {
  return (
    <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 9,
      background: `${C.warn}14`, border: `1px solid ${C.warn}55`, borderRadius: 9,
      padding: "9px 13px", fontSize: 12.5, color: C.steelHi, maxWidth: 820 }}>
      <span style={{ color: C.warn, fontSize: 15, flexShrink: 0 }}>⚠</span>
      <span>{children}</span>
    </div>
  );
}
const sevColor = (s) => (s === "high" ? C.redHi : s === "med" ? C.warn : C.steel);

// ============================ PRIORYTETY TRANSFEROWE ============================
function PrioritiesView({ data, setSel, setView, fmt }) {
  const [maxBudget, setMaxBudget] = useState(50);   // 50 = bez limitu (jak budżet cienia)
  // Budżet filtruje pulę PRZED wyborem najlepszych kandydatów — wcześniej filtr działał
  // dopiero na gotowej czwórce (zwykle najdroższej), więc w budżecie lista była pusta.
  const { rows, hasContract, hasAge } = useMemo(() => computePriorities(data, { maxBudget: maxBudget >= 50 ? null : maxBudget }), [data, maxBudget]);
  const inBudget = (t) => maxBudget >= 50 || !(Number(t.mv) > 0) || Number(t.mv) <= maxBudget;
  const jump = (squadId) => { const s = data.squad.find((x) => x.id === squadId); if (s) { setSel(s); setView("match"); } };
  const uColor = (u) => (u >= 30 ? C.redHi : u >= 15 ? C.warn : C.steel);
  const uLabel = (u) => (u >= 30 ? "pilne" : u >= 15 ? "warto" : "spokojnie");
  const urgent = rows.filter((r) => r.urgency >= 30).length;
  const fmtMv = (v) => (v > 0 ? fmt(v) : "—");

  return (
    <div>
      <Lead>Które pozycje najpilniej wzmocnić — z modelu: głębokość składu, poziom zawodników, braki danych{(hasContract || hasAge) ? ", wygasające kontrakty i wiek" : ""}. Pod każdą pozycją propozycje z puli. Klik „kandydaci" przenosi do Odpowiedników.</Lead>
      {!(hasContract && hasAge) && (
        <InfoBanner>
          Pełna pilność (wygasające kontrakty i wiek zawodników Rakowa) włączy się po najbliższym odświeżeniu — pipeline dołoży te pola do składu. Na razie liczymy z głębokości, poziomu i braków danych.
        </InfoBanner>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, margin: "16px 0 18px" }}>
        <Kpi l="Pozycji pilnych" v={urgent} c={urgent > 0 ? C.redHi : C.good} />
        <Kpi l="Najpilniejsza" v={rows[0] ? rows[0].label : "—"} c={C.redHi} />
        <Kpi l="Analizowane pozycje" v={rows.length} />
      </div>

      {/* Filtr budżetu — ogranicza propozycje z puli do zawodników w zasięgu kwoty (jak Fragmentator). */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", margin: "0 0 18px",
        background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "11px 16px" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 12, color: C.steelHi }}>
          <span className="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.steel }}>BUDŻET TRANSFERU</span>
          <input type="range" min={0} max={50} step={0.5} value={maxBudget}
            onChange={(e) => setMaxBudget(+e.target.value)} style={{ width: 160 }} />
          <b style={{ color: C.proxy, minWidth: 74 }}>{maxBudget >= 50 ? "bez limitu" : `≤ €${maxBudget}M`}</b>
        </label>
        {/* Preset Fragmentator — spójny z zakładką „Odpowiednicy". */}
        <button onClick={() => setMaxBudget(maxBudget === 3 ? 50 : 3)}
          style={{ background: maxBudget === 3 ? C.red : "transparent", color: maxBudget === 3 ? "#fff" : C.steelHi,
            border: `1px solid ${maxBudget === 3 ? C.red : C.line}`, borderRadius: 8, padding: "6px 12px",
            fontSize: 12, cursor: "pointer", fontWeight: 700 }}>
          Fragmentator · ≤3 mln €
        </button>
        <span style={{ fontSize: 11.5, color: C.steel }}>
          Ogranicza „Propozycje z puli" do zawodników w zasięgu kwoty (wyceny TM). Bez ceny w bazie — pokazywani zawsze.
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {rows.map((r) => (
          <div key={r.key} style={{ background: C.panel, border: `1px solid ${r.urgency >= 30 ? C.red : C.line}`,
            borderRadius: 14, padding: "16px 18px" }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 14, flexWrap: "wrap" }}>
              <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 9, flexWrap: "wrap" }}>
                  <span className="disp" style={{ fontSize: 20 }}>{r.label}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: C.steel, letterSpacing: 1 }}>{r.line.toUpperCase()}</span>
                </div>
                <div style={{ fontSize: 12, color: C.steel, marginTop: 4 }}>
                  pewnych <b style={{ color: C.bone }}>{r.reliableDepth}</b>/{r.starters} miejsc
                  {r.estimatedDepth > 0 && <> · <span style={{ color: C.warn }}>b.d. {r.estimatedDepth}</span></>}
                  {r.bestRc != null && <> · najlepszy poziom <b style={{ color: C.bone }}>{r.bestRc}</b></>}
                </div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                <div className="disp" style={{ fontSize: 30, lineHeight: 0.9, color: uColor(r.urgency) }}>{r.urgency}</div>
                <div className="mono" style={{ fontSize: 9.5, letterSpacing: 1, color: uColor(r.urgency), textTransform: "uppercase" }}>{uLabel(r.urgency)}</div>
              </div>
            </div>

            {r.reasons.length > 0 && (
              <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 12 }}>
                {r.reasons.map((rs, i) => (
                  <span key={i} style={{ fontSize: 11.5, color: C.steelHi, background: `${sevColor(rs.sev)}14`,
                    border: `1px solid ${sevColor(rs.sev)}44`, borderRadius: 7, padding: "4px 10px" }}>
                    {rs.text}
                  </span>
                ))}
              </div>
            )}

            {(() => { const tgts = r.targets.filter(inBudget); return tgts.length > 0 && (
              <div style={{ marginTop: 14, borderTop: `1px solid ${C.line}`, paddingTop: 12 }}>
                <div className="mono" style={{ fontSize: 9.5, letterSpacing: 1, color: C.steel, textTransform: "uppercase", marginBottom: 8 }}>
                  Propozycje z puli{maxBudget < 50 ? ` · w budżecie ≤ €${maxBudget}M` : ""}
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  {tgts.map((t) => (
                    <div key={t.id} style={{ display: "grid", gridTemplateColumns: "1.4fr 0.6fr 0.7fr auto", gap: 10,
                      alignItems: "center", fontSize: 12.5 }}>
                      <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        <b style={{ fontWeight: 600 }}>{t.name}</b><GradeBadge p={t} size={10} /><ClubNow p={t} />
                        <span style={{ color: C.steel }}> · {t.lg}{t.age ? ` · ${t.age} lat` : ""}</span>
                      </div>
                      <div><span className="disp" style={{ fontSize: 16 }}>{t.adj}</span><span style={{ fontSize: 9, color: C.steel }}> poz.</span></div>
                      <div style={{ color: t.mv > 0 ? C.proxy : C.steel }}>{fmtMv(t.mv)}</div>
                      <a href={tmLink(t)} target="_blank" rel="noopener noreferrer"
                        style={{ fontSize: 10.5, color: C.steelHi, textDecoration: "none", whiteSpace: "nowrap" }}>TM ↗</a>
                    </div>
                  ))}
                </div>
                {r.members.length > 0 && (
                  <button onClick={() => jump(r.members[0].id)}
                    style={{ marginTop: 12, background: "transparent", color: C.redHi, border: `1px solid ${C.red}66`,
                      borderRadius: 8, padding: "7px 13px", fontSize: 12, cursor: "pointer", fontWeight: 600 }}>
                    Wszyscy kandydaci na tę pozycję →
                  </button>
                )}
              </div>
            ); })()}
          </div>
        ))}
      </div>

      <Note>Pilność 0-100 = ważona suma: braki obsady (40%), luka jakości względem progu poziomu 55 (25%), brak danych/b.d. (20%), ryzyko kontraktu i wieku (15%). Propozycje: zawodnicy z puli na tej pozycji, do 27 lat, wg skorygowanego poziomu (surowy + handicap ligi). Model potrzeb oparty na formacji 3-4-3.</Note>
    </div>
  );
}

// ============================ OKAZJE / JAKOŚĆ ZA EURO ============================
function OkazjeView({ data, fmt, short, toggleShort, setSel, setView }) {
  const [tab, setTab] = useState("okazje");     // okazje | expiring
  const [posF, setPosF] = useState("all");
  const [minLevel, setMinLevel] = useState(55);
  // Okazje: wyłącznie zawodnicy do 30 lat (prośba Rakowa 12.2026) — suwak zawęża w dół.
  const OKAZJE_AGE_CAP = 30;
  const [maxAge, setMaxAge] = useState(OKAZJE_AGE_CAP);
  const [expOnly, setExpOnly] = useState(false); // tylko wygasające kontrakty (w zakł. Okazje)
  const [hideBenched, setHideBenched] = useState(true);   // ukryj niegrających w bieżącym sezonie
  const [gradedOnly, setGradedOnly] = useState(false);    // tylko ocenieni przez skauting Rakowa
  const okazje = useMemo(() => computeOkazje(data, { minLevel }), [data, minLevel]);
  const expiring = useMemo(() => computeExpiring(data, { minLevel }), [data, minLevel]);
  const positions = useMemo(() => [...new Set(data.pool.map((p) => p.pos))].filter(Boolean).sort(), [data]);
  const base = tab === "okazje" ? okazje : expiring;
  const rows = base.filter((r) => (posF === "all" || r.pos === posF)
    && (!r.age || r.age <= Math.min(maxAge, OKAZJE_AGE_CAP))
    && (!hideBenched || !isBenched(r))
    && (!gradedOnly || gradeOf(r))
    && (tab !== "okazje" || !expOnly || r.expiring)).slice(0, 60);
  const oColor = (o) => (o >= 40 ? C.good : o >= 15 ? C.proxy : o >= -15 ? C.steelHi : C.bad);
  const chip = (on) => ({ background: on ? C.red : "transparent", color: on ? "#fff" : C.steel,
    border: `1px solid ${on ? C.red : C.line}`, borderRadius: 7, padding: "5px 11px", fontSize: 12, cursor: "pointer", fontWeight: 600 });

  return (
    <div>
      <Lead>Zawodnicy, których model ceni wyżej, niż wskazywałaby ich cena. „Okazja" = percentyl jakości minus percentyl ceny w obrębie pozycji. Zakładka „Wygasające" to zawodnicy w ostatnich 9 miesiącach kontraktu (okno okazji) — z liczbą miesięcy do końca umowy.</Lead>
      <div className="mono" style={{ marginTop: 8, fontSize: 10.5, color: C.steel, lineHeight: 1.5, maxWidth: 720 }}>
        Wartości rynkowe pochodzą wyłącznie z <b>Transfermarktu</b> (przez Scoutastic) — snapshot z ostatniego odświeżenia, nie live. Zawodnicy bez wyceny w Transfermarkt nie wchodzą do „okazji". Link „Transfermarkt ↗" prowadzi do wersji live.
      </div>

      <div style={{ display: "flex", gap: 6, margin: "16px 0 14px", flexWrap: "wrap" }}>
        {[["okazje", "Jakość za euro"], ["expiring", "Wygasające kontrakty"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} style={{ background: tab === k ? C.panelHi : "transparent",
            color: tab === k ? C.bone : C.steel, border: `1px solid ${tab === k ? C.redHi : C.line}`,
            padding: "8px 15px", borderRadius: 9, cursor: "pointer", fontSize: 13, fontWeight: 600 }}>{l}</button>
        ))}
      </div>

      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px", marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
          <span className="mono" style={{ fontSize: 10, letterSpacing: 1, color: C.steel, textTransform: "uppercase", marginRight: 4 }}>Pozycja</span>
          <button onClick={() => setPosF("all")} style={chip(posF === "all")}>wszystkie</button>
          {positions.map((p) => <button key={p} onClick={() => setPosF(p)} style={chip(posF === p)}>{p}</button>)}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 16 }}>
          <div>
            <FLabel>Min. poziom: <b style={{ color: C.bone }}>{minLevel}</b></FLabel>
            <input type="range" min={0} max={90} value={minLevel} onChange={(e) => setMinLevel(+e.target.value)} style={{ width: "100%", accentColor: C.red }} />
          </div>
          <div>
            <FLabel>Maks. wiek: <b style={{ color: C.bone }}>{`${maxAge} lat`}</b> <span style={{ color: C.steel }}>(Okazje: do {OKAZJE_AGE_CAP})</span></FLabel>
            <input type="range" min={17} max={OKAZJE_AGE_CAP} value={maxAge} onChange={(e) => setMaxAge(+e.target.value)} style={{ width: "100%", accentColor: C.red }} />
          </div>
          {tab === "okazje" && (
            <div style={{ display: "flex", alignItems: "flex-end" }}>
              <button onClick={() => setExpOnly((v) => !v)} style={chip(expOnly)}
                title="Pokaż tylko zawodników z wygasającym kontraktem (ten lub przyszły rok)">
                {expOnly ? "✓ " : ""}tylko wygasające kontrakty
              </button>
            </div>
          )}
          <div style={{ display: "flex", alignItems: "flex-end", gap: 6, flexWrap: "wrap" }}>
            <button onClick={() => setHideBenched((v) => !v)} style={chip(hideBenched)}
              title={`Ukryj zawodników, którzy w bieżącym sezonie zagrali mniej niż ${BENCH_MIN}′ (poziom liczony z poprzedniego sezonu)`}>
              {hideBenched ? "✓ " : ""}tylko grający w tym sezonie
            </button>
            <button onClick={() => setGradedOnly((v) => !v)} style={chip(gradedOnly)}
              title="Pokaż tylko zawodników ocenionych przez skauting Rakowa (A–D)">
              {gradedOnly ? "✓ " : ""}tylko ocenieni przez skauting
            </button>
          </div>
        </div>
      </div>

      <div className="mono" style={{ fontSize: 11, color: C.steel, marginBottom: 10 }}>
        {rows.length}{base.length > rows.length ? ` z ${base.length}` : ""} zawodnik(ów)
      </div>

      {rows.length === 0 && <Empty>Brak zawodników spełniających filtry. Obniż „min. poziom" albo zmień pozycję.</Empty>}

      <div className="hscroll"><div style={{ display: "grid", gap: 9, minWidth: 640 }}>
        {rows.map((r) => (
          <div key={r.id} className="rowh" style={{ background: C.panel, border: `1px solid ${C.line}`,
            borderRadius: 12, padding: "14px 18px", display: "grid",
            gridTemplateColumns: "1.5fr 0.7fr 0.9fr 1fr auto", gap: 14, alignItems: "center" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{r.name}<GradeBadge p={r} /><CurMin p={r} /><ClubNow p={r} /></div>
              <div style={{ fontSize: 11, color: C.steel, marginTop: 2 }}>
                {r.lg} · {r.pos}{r.age ? ` · ${r.age} lat` : ""} · do {r.contract || "?"}{monthsLabel(r.monthsLeft, r.free) ? ` · ${monthsLabel(r.monthsLeft, r.free)}` : ""}
                {r.free ? <span style={{ color: C.good }}> · wolny</span> : (r.expiring && <span style={{ color: C.warn }}> · wygasa</span>)}
              </div>
              <a href={tmLink(r)} target="_blank" rel="noopener noreferrer"
                style={{ fontSize: 10.5, color: C.steelHi, textDecoration: "none", marginTop: 3, display: "inline-block" }}>Transfermarkt ↗</a>
            </div>
            <div>
              <div className="disp" style={{ fontSize: 24, lineHeight: 0.9 }}>{r.adj}</div>
              <div style={{ fontSize: 10, color: C.steel }}>poziom</div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="disp" style={{ fontSize: 19, color: r.mv > 0 && mvStale(r.mv_src) ? C.steelHi : C.proxy, lineHeight: 0.9 }}
                title={r.mv > 0 && mvStale(r.mv_src) ? STALE_MV_TITLE : undefined}>{r.mv > 0 ? `${mvStale(r.mv_src) ? "≈" : ""}${fmt(r.mv)}` : "—"}</div>
              <div style={{ fontSize: 10, color: r.mv > 0 && mvStale(r.mv_src) ? C.warn : C.steel }}>{r.mv > 0 ? (mvStale(r.mv_src) ? "wyc. archiwalna" : "wartość") : "wartość"}</div>
            </div>
            {tab === "okazje" ? (
              <div>
                <div style={{ fontSize: 11, color: C.steel, marginBottom: 4 }}>okazja</div>
                <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <div style={{ flex: 1, height: 6, background: C.panel2, borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ width: `${Math.max(0, r.okazja)}%`, height: "100%", background: oColor(r.okazja) }} />
                  </div>
                  <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: oColor(r.okazja) }}>
                    {r.okazja > 0 ? "+" : ""}{r.okazja}
                  </span>
                </div>
              </div>
            ) : (
              <div style={{ textAlign: "center" }}>
                <div className="disp" style={{ fontSize: 17, color: r.free ? C.good : C.warn }}>{r.free ? "wolny" : (r.monthsLeft != null && r.monthsLeft > 0 ? `${r.monthsLeft} mies.` : r.contract)}</div>
                <div style={{ fontSize: 10, color: C.steel }}>{r.free ? "po terminie" : (r.monthsLeft != null && r.monthsLeft <= 0 ? "ostatnie miesiące" : "do końca umowy")}</div>
              </div>
            )}
            <button onClick={() => toggleShort(r)} title="Lista obserwowanych"
              style={{ background: short.includes(r.id) ? C.red : "transparent",
                color: short.includes(r.id) ? "#fff" : C.steel, border: `1px solid ${short.includes(r.id) ? C.red : C.line}`,
                borderRadius: 9, width: 38, height: 38, cursor: "pointer", fontSize: 17 }}>
              {short.includes(r.id) ? "★" : "☆"}
            </button>
          </div>
        ))}
      </div></div>

      <Note>{tab === "okazje"
        ? "Okazja (−100…+100) = percentyl skorygowanego poziomu minus percentyl wartości rynkowej, liczony w obrębie pozycji. Dodatni = zawodnik gra powyżej swojej ceny. Bardzo niska cena przy wysokim poziomie bywa też sygnałem małej próbki — zweryfikuj minuty."
        : "Wygasające = okno okazji, czyli ostatnie 9 miesięcy umowy (można negocjować tanio / pre-contract). Pokazujemy ile miesięcy do końca (koniec sezonu = 30.06 roku wygaśnięcia). Wolny = kontrakt już po terminie, a nie tylko kończący się w tym roku. Sortowane po skorygowanym poziomie."}</Note>
    </div>
  );
}

// ============================ CZERWONE FLAGI (dla trenera) ============================
function FlagsView({ data, setSel, setView }) {
  const { players, counts, hasAge, hasContract } = useMemo(() => computeRedFlags(data), [data]);
  const jump = (squadId) => { const s = data.squad.find((x) => x.id === squadId); if (s) { setSel(s); setView("match"); } };
  const FLAG_META = {
    contract: { label: "Kontrakt" }, age: { label: "Wiek" }, level: { label: "Poziom" },
    nodata: { label: "Brak danych" }, valuedrop: { label: "Wartość" },
  };
  const KPIS = [["contract", C.redHi], ["age", C.warn], ["level", C.warn], ["nodata", C.steel], ["valuedrop", C.proxy]];

  return (
    <div>
      <Lead>Zawodnicy Rakowa, których warto mieć na oku — pogrupowani wg ryzyka. Dla trenera i dyrektora sportowego: gdzie planować następcę, z kim rozmawiać o kontrakcie, czyją formę monitorować. Klik zawodnika przenosi do jego odpowiedników w Europie.</Lead>
      {!(hasAge || hasContract) && (
        <InfoBanner>
          Flagi wieku, kontraktu i spadku wartości włączą się po najbliższym odświeżeniu — pipeline dołoży wiek/kontrakt/wartość do składu. Na razie widać flagi z modelu (poziom i braki danych).
        </InfoBanner>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, margin: "16px 0 18px" }}>
        {KPIS.map(([k, c]) => (
          <Kpi key={k} l={FLAG_META[k].label} v={counts[k] || 0} c={(counts[k] || 0) > 0 ? c : C.steel} />
        ))}
      </div>

      {players.length === 0 && <Empty>Brak czerwonych flag w składzie — albo dane składu nie są jeszcze wzbogacone.</Empty>}

      <div style={{ display: "grid", gap: 9 }}>
        {players.map((p) => (
          <div key={p.id} className="rowh" style={{ background: C.panel,
            border: `1px solid ${p.score >= 6 ? C.red : p.score >= 3 ? `${C.warn}66` : C.line}`,
            borderRadius: 12, padding: "14px 18px" }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 14, flexWrap: "wrap" }}>
              <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>{p.name}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: C.redHi, fontWeight: 700 }}>{p.pos}</span>
                  {p.rc_estimated
                    ? <span className="mono" style={{ fontSize: 11, color: C.warn }}>b.d.</span>
                    : <span className="mono" style={{ fontSize: 11, color: C.steel }}>poziom {p.rc}</span>}
                  {p.age && <span style={{ fontSize: 11, color: C.steel }}>· {p.age} lat</span>}
                  {p.contract && <span style={{ fontSize: 11, color: C.steel }}>· do {p.contract}</span>}
                </div>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 9 }}>
                  {p.flags.map((f, i) => (
                    <span key={i} title={f.detail} style={{ fontSize: 11.5, color: C.bone, background: `${sevColor(f.sev)}18`,
                      border: `1px solid ${sevColor(f.sev)}55`, borderRadius: 7, padding: "4px 10px", cursor: "help" }}>
                      <b style={{ color: sevColor(f.sev) }}>{f.label}</b>
                      <span style={{ color: C.steelHi }}> — {f.detail}</span>
                    </span>
                  ))}
                </div>
              </div>
              <button onClick={() => jump(p.id)}
                style={{ flexShrink: 0, background: "transparent", color: C.redHi, border: `1px solid ${C.red}66`,
                  borderRadius: 8, padding: "7px 13px", fontSize: 12, cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" }}>
                Znajdź następcę →
              </button>
            </div>
          </div>
        ))}
      </div>

      <Note>Flagi: wygasający kontrakt (do 1 rok), wiek schyłkowy (bramka 34+, obrona 31+, pomoc/atak 30+), poziom &gt;8 pkt poniżej mediany swojej linii, brak danych meczowych (b.d.), spadek wartości poniżej 60% szczytu. To migawka bieżącego ryzyka — śledzenie zmian w czasie dołożymy, gdy pipeline zacznie zapisywać historię odświeżeń.</Note>
    </div>
  );
}

// ============================ OSTATNIE MECZE (WALIDATOR) ============================
const RES_COLOR = { W: C.good, D: C.proxy, L: C.bad };
// Herb klubu z Transfermarktu po id (id = externalId ze Scoutastic = TM). Jeśli się
// nie załaduje (hotlink/404), obrazek chowamy w onError i zostaje sama nazwa.
const crestUrl = (id) => (id ? `https://tmssl.akamaized.net/images/wappen/head/${id}.png` : null);
function Crest({ id, size = 18 }) {
  if (!id) return null;
  return (
    <img src={crestUrl(id)} alt="" width={size} height={size} loading="lazy"
      onError={(e) => { e.currentTarget.style.display = "none"; }}
      style={{ objectFit: "contain", flexShrink: 0, verticalAlign: "middle" }} />
  );
}
// Plakietka rozgrywek (logo z Transfermarktu po kodzie rozgrywki). Jeśli logo się nie
// załaduje, zostaje kolorowy monogram — plakietka nigdy nie znika.
function CompChip({ name, code, tint = C.panel2, abbr }) {
  const [broken, setBroken] = React.useState(false);
  const url = `https://tmssl.akamaized.net/images/logo/header/${(code || "").toLowerCase()}.png`;
  return (
    <span title={name} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 11px 6px 7px",
      border: `1px solid ${C.line}`, borderRadius: 11, background: C.panel2, fontSize: 12, fontWeight: 560, color: C.steelHi }}>
      <span style={{ width: 22, height: 22, borderRadius: 6, flexShrink: 0, overflow: "hidden", display: "grid",
        placeItems: "center", background: broken ? tint : C.panel, boxShadow: "inset 0 0 0 1px rgba(0,0,0,.05)" }}>
        {broken || !code
          ? <span style={{ fontSize: 9, fontWeight: 700, color: "#fff" }}>{abbr}</span>
          : <img src={url} alt="" width={22} height={22} loading="lazy" onError={() => setBroken(true)}
              style={{ objectFit: "contain" }} />}
      </span>
      {name}
    </span>
  );
}
const VERDICT_META = {
  ok:      { label: "zgodne", c: C.good },
  watch:   { label: "obserwuj", c: C.warn },
  trusted: { label: "wybór trenera", c: C.blueHi },
  neutral: { label: "—", c: C.steel },
};
const ROLE_META = {
  filar:   { label: "filar", c: C.redHi },
  rotacja: { label: "rotacja", c: C.proxy },
  rezerwa: { label: "rezerwa", c: C.steel },
};

function RecentView({ data, setSel, setView }) {
  const V = useMemo(() => computeRecentValidation(data), [data]);
  const jump = (id) => { const s = data.squad.find((x) => x.id === id); if (s) { setSel(s); setView("match"); } };

  if (!V.available) {
    const seasons = (V.seasonsUsed || []).map((s) => s.season_id).join(", ");
    return (
      <div>
        <Lead>Ostatnie mecze Rakowa jako walidator modelu: zestawiamy <b>minuty</b> (kogo trener realnie wystawia) i <b>realny output</b> z naszym RC, i wskazujemy rozjazdy — kandydatów do rotacji oraz punkty do obserwacji.</Lead>
        {V.provisional ? (
          <>
            <div style={{ marginTop: 14, display: "flex", alignItems: "flex-start", gap: 10,
              background: `${C.red}14`, border: `1px solid ${C.red}66`, borderRadius: 10, padding: "12px 15px",
              fontSize: 13, color: C.steelHi, lineHeight: 1.55, maxWidth: 860 }}>
              <span style={{ color: C.redHi, fontSize: 16, flexShrink: 0 }}>■</span>
              <span>
                <b style={{ color: C.bone }}>Walidacja wstrzymana — feed StatsBomb nowego sezonu jest niespójny.</b> Wykryliśmy wpisy niemożliwe dla realnego terminarza (dwa mecze Rakowa tego samego dnia, wyniki/mecze, których nie było{seasons ? `; sezon(y): ${seasons}` : ""}). Świadomie <b>nie pokazujemy</b> tych meczów ani rekomendacji, żeby nie walidować modelu na zmyślonych danych.
                <br /><br />
                Gdy StatsBomb zbierze poprawnie bieżący sezon, ekran zadziała automatycznie. Można też wskazać właściwy sezon ręcznie: <span className="mono">RECENT_SEASON_ID=&lt;id&gt;</span> (a <span className="mono">RECENT_DEBUG=1</span> wypisze w logu listę sezonów i surowe mecze do zidentyfikowania poprawnego id).
              </span>
            </div>
          </>
        ) : (
          <>
            <InfoBanner>
              Dane meczowe pojawią się po najbliższym odświeżeniu pipeline'u (moduł „ostatnie mecze" pobiera je ze StatsBomb — <span className="mono">RECENT_MATCHES</span>). Jeśli endpoint meczowy nie jest dostępny na koncie, ten ekran pozostaje pusty, a reszta aplikacji działa bez zmian.
            </InfoBanner>
            <div style={{ marginTop: 16 }}>
              <Empty>Brak pobranych meczów{V.reason ? ` (${V.reason})` : ""}. Uruchom odświeżenie danych, żeby zasilić walidację.</Empty>
            </div>
          </>
        )}
      </div>
    );
  }

  const t = V.team || {};
  const form = (t.form || "").split("");
  const { rotate, observe } = V.recommendations;

  return (
    <div>
      <Lead>Ostatnie <b className="mono" style={{ color: C.redHi }}>{V.nMatches}</b> meczów Rakowa jako walidator. <b>Minuty</b> to ujawniona preferencja trenera — kto realnie gra. Zestawiamy je z RC i realnym outputem, żeby wyłapać rozjazdy: wysoki RC bez minut (do obserwacji), zaufanie trenera mimo niskiego RC (model może niedoszacowywać), oraz pełne obciążenie (do rotacji). Klik zawodnika → jego odpowiednicy w Europie.</Lead>

      {V.stale && (
        <InfoBanner>
          Uwaga: najświeższy zebrany mecz to <b>{V.newestDate}</b>{V.daysSince != null ? ` (${V.daysSince} dni temu)` : ""} — to końcówka poprzedniego sezonu. StatsBomb nie zebrał jeszcze meczów nowego sezonu, więc walidacja pokazuje ostatnie dostępne spotkania i będzie niemiarodajna dla bieżącej formy, dopóki nie pojawią się dane nowego sezonu. Odśwież po pierwszych kolejkach.
        </InfoBanner>
      )}
      {!V.stale && V.smallSample && (
        <InfoBanner>
          Nowy sezon ma dopiero <b>{V.nMatches}</b> {V.nMatches === 1 ? "mecz" : "mecze"} — próba jest mała. Minuty (kto gra) są już czytelne, ale output i formę traktuj ostrożnie; pełniejszy obraz po kilku kolejkach.
        </InfoBanner>
      )}

      {/* Podsumowanie drużyny */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, margin: "16px 0 14px" }}>
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "12px 15px" }}>
          <div className="mono" style={{ fontSize: 9.5, color: C.steel, letterSpacing: 1, textTransform: "uppercase" }}>Forma</div>
          <div className="disp" style={{ fontSize: 22, marginTop: 4, display: "flex", gap: 5 }}>
            {form.length ? form.map((r, i) => (
              <span key={i} style={{ color: RES_COLOR[r] || C.steel, width: 20, height: 20, lineHeight: "20px",
                textAlign: "center", fontSize: 13, fontWeight: 800, borderRadius: 5, background: `${RES_COLOR[r] || C.steel}1e` }}>{r}</span>
            )) : <span style={{ color: C.steel }}>—</span>}
          </div>
        </div>
        <Kpi l="Punkty" v={`${t.points ?? 0} / ${V.nMatches * 3}`} />
        <Kpi l="Pkt / mecz" v={t.ppg ?? 0} c={t.ppg >= 2 ? C.good : t.ppg >= 1.3 ? C.proxy : C.bad} />
        <Kpi l="Bilans bramek" v={`${t.gf ?? 0}:${t.ga ?? 0}`} c={(t.gf ?? 0) >= (t.ga ?? 0) ? C.good : C.bad} />
      </div>

      {/* Mecze — zawijane w rzędy (bez poziomego scrolla) */}
      <div style={{ display: "grid", gap: 8, marginBottom: 6,
        gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
        {V.matches.map((m, i) => (
          <div key={i} style={{ background: C.panel, border: `1px solid ${C.line}`,
            borderLeft: `3px solid ${RES_COLOR[m.result] || C.line}`, borderRadius: 9, padding: "8px 12px" }}>
            <div className="mono" style={{ fontSize: 10, color: C.steel, display: "flex", alignItems: "center", gap: 5 }}>
              <span>{m.home ? "dom" : "wyjazd"} · {m.date || ""}</span>
              {m.cup && (
                <span title={`Mecz pucharowy (${m.comp || "puchar"})`} style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: 0.5,
                  color: C.blueHi, border: `1px solid ${C.blueHi}66`, borderRadius: 3, padding: "0px 3px" }}>
                  {m.comp || "PUCHAR"}</span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, margin: "2px 0", minWidth: 0 }}>
              <Crest id={m.opp_id} size={18} />
              <span title={m.opponent || ""} style={{ fontSize: 13, fontWeight: 600, color: C.bone,
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{m.opponent || "—"}</span>
            </div>
            <div className="mono" style={{ fontSize: 12, color: RES_COLOR[m.result] || C.steel, fontWeight: 700 }}>
              {m.result || "?"} {m.gf != null ? `${m.gf}:${m.ga}` : ""}
            </div>
          </div>
        ))}
      </div>

      {/* Rekomendacje */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 14, marginTop: 20 }}>
        <div>
          <SectionLabel>Do rotacji · obciążenie</SectionLabel>
          {rotate.length === 0
            ? <Empty>Nikt nie gra kompletu minut we wszystkich meczach — obciążenie rozłożone.</Empty>
            : <div style={{ display: "grid", gap: 8 }}>
                {rotate.map((r, i) => (
                  <div key={i} style={{ background: C.panel, border: `1px solid ${sevColor(r.sev)}55`, borderRadius: 10, padding: "10px 13px" }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                      <b style={{ fontSize: 13.5, color: C.bone }}>{r.name}</b>
                      <span className="mono" style={{ fontSize: 10.5, color: C.redHi, fontWeight: 700 }}>{r.pos}</span>
                    </div>
                    <div style={{ fontSize: 12, color: C.steelHi, marginTop: 4, lineHeight: 1.5 }}>{r.reason}</div>
                  </div>
                ))}
              </div>}
        </div>
        <div>
          <SectionLabel>Punkty do obserwacji</SectionLabel>
          {observe.length === 0
            ? <Empty>Model i wybory trenera są zgodne — brak wyraźnych rozjazdów do obserwacji.</Empty>
            : <div style={{ display: "grid", gap: 8 }}>
                {observe.map((o, i) => (
                  <div key={i} style={{ background: C.panel, border: `1px solid ${sevColor(o.sev)}55`, borderRadius: 10, padding: "10px 13px" }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                      <b style={{ fontSize: 13.5, color: C.bone }}>{o.name}</b>
                      <span className="mono" style={{ fontSize: 10.5, color: C.redHi, fontWeight: 700 }}>{o.pos}</span>
                      {o.rc != null && <span className="mono" style={{ fontSize: 10.5, color: C.steel }}>RC {o.rc}</span>}
                    </div>
                    <div style={{ fontSize: 12, color: C.steelHi, marginTop: 4, lineHeight: 1.5 }}>{o.reason}</div>
                  </div>
                ))}
              </div>}
        </div>
      </div>

      {/* Tabela zawodników: minuty vs RC */}
      <SectionLabel>Zawodnicy · minuty vs RC</SectionLabel>
      <div style={{ display: "grid", gap: 7 }}>
        {V.players.filter((p) => p.inSquad).map((p) => {
          const vm = VERDICT_META[p.verdict] || VERDICT_META.neutral;
          const rm = ROLE_META[p.role] || ROLE_META.rezerwa;
          const pct = Math.round(Math.min(1, p.share) * 100);
          return (
            <div key={p.id || p.name} className="rowh" style={{ background: C.panel,
              border: `1px solid ${p.verdict === "watch" ? `${C.warn}66` : p.verdict === "trusted" ? `${C.blueHi}55` : C.line}`,
              borderRadius: 11, padding: "12px 15px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                <div style={{ minWidth: 0, flex: "1 1 210px" }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, fontWeight: 600, color: C.bone }}>{p.name}</span>
                    {p.pos && <span className="mono" style={{ fontSize: 10.5, color: C.redHi, fontWeight: 700 }}>{p.pos}</span>}
                    {p.rcEstimated
                      ? <span className="mono" style={{ fontSize: 11, color: C.warn }}>b.d.</span>
                      : <span className="mono" style={{ fontSize: 11, color: C.steel }}>RC {p.rc}</span>}
                    <span className="mono" style={{ fontSize: 10, color: rm.c, border: `1px solid ${rm.c}55`, borderRadius: 5, padding: "1px 6px" }}>{rm.label}</span>
                    <span className="mono" style={{ fontSize: 10, color: vm.c, background: `${vm.c}18`, borderRadius: 5, padding: "1px 6px" }}>{vm.label}</span>
                  </div>
                  {/* pasek udziału minut */}
                  <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 8 }}>
                    <div style={{ flex: "1 1 120px", maxWidth: 200, height: 6, background: C.ink, borderRadius: 4, overflow: "hidden" }}>
                      <div style={{ width: `${pct}%`, height: "100%", background: rm.c, borderRadius: 4 }} />
                    </div>
                    <span className="mono" style={{ fontSize: 10.5, color: C.steel, whiteSpace: "nowrap" }}>
                      {p.minutes}′ · {pct}% · {p.starts}/{V.nMatches} w wyjściowym
                    </span>
                  </div>
                  {p.signals.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                      {p.signals.map((s, i) => (
                        <span key={i} style={{ fontSize: 11.5, color: C.steelHi, background: `${s.sev === "ok" ? C.good : s.sev === "med" ? C.warn : C.steel}15`,
                          border: `1px solid ${s.sev === "ok" ? C.good : s.sev === "med" ? C.warn : C.steel}44`, borderRadius: 7, padding: "3px 9px" }}>{s.text}</span>
                      ))}
                    </div>
                  )}
                </div>
                {p.inSquad && p.id && (
                  <button onClick={() => jump(p.id)}
                    style={{ flexShrink: 0, background: "transparent", color: C.redHi, border: `1px solid ${C.red}66`,
                      borderRadius: 8, padding: "7px 13px", fontSize: 12, cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" }}>
                    Odpowiednicy →
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {(() => {
        const gone = V.players.filter((p) => !p.inSquad).sort((a, b) => b.minutes - a.minutes);
        return gone.length ? (
          <div style={{ marginTop: 10, fontSize: 11.5, color: C.steel, lineHeight: 1.6 }}>
            Pominięto <b style={{ color: C.steelHi }}>{gone.length}</b> zawodników, którzy grali w tych meczach, ale nie ma ich już w aktualnej kadrze (odeszli / poza składem):{" "}
            {gone.map((p) => `${p.name} (${p.minutes}′)`).join(", ")}.
          </div>
        ) : null;
      })()}

      <Note>Źródło danych meczowych: <b>{V.source === "scoutastic" ? "Scoutastic / Transfermarkt" : "StatsBomb"}</b>{V.source === "scoutastic" ? " (minuty, gole, asysty — bez xG/xA)" : ""}; RC i koherencja liczone ze StatsBomb. Walidator opiera się na tym, co odporne: <b>minuty</b> (ujawniona preferencja trenera) i <b>realny output</b> (miękko, bo próba {V.nMatches} meczów jest mała — traktujemy jako sygnał, nie wyrok). <b>Koherencji ten ekran nie waliduje wprost</b> — koherencja to podobieństwo stylu między zawodnikami, nie wielkość meczowa; walidujemy ją pośrednio przez to, że XI realnie wystawiane przez trenera to zestaw opisywany przez ekran „Zależności formacji". Output ofensywny komentujemy dopiero od ~180 minut.</Note>

      <EuropeanHistory matches={V.cupHistory} />
    </div>
  );
}

// Osobny blok: pełna historia meczów w europejskich pucharach (Liga Konferencji + eliminacje).
// Niezależny od okna „ostatnich meczów" — pokazuje wszystkie zebrane spotkania pucharowe.
function EuropeanHistory({ matches }) {
  if (!Array.isArray(matches) || matches.length === 0) return null;

  const rows = matches.slice();
  const wins = rows.filter((m) => m.result === "W").length;
  const draws = rows.filter((m) => m.result === "D").length;
  const losses = rows.filter((m) => m.result === "L").length;
  const gf = rows.reduce((a, m) => a + (m.gf != null ? m.gf : 0), 0);
  const ga = rows.reduce((a, m) => a + (m.ga != null ? m.ga : 0), 0);

  return (
    <div style={{ marginTop: 30, paddingTop: 22, borderTop: `1px solid ${C.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <SectionLabel>Historia europejska · Liga Konferencji</SectionLabel>
        <span className="mono" style={{ fontSize: 10.5, color: C.blueHi, border: `1px solid ${C.blueHi}66`,
          borderRadius: 5, padding: "1px 7px", marginBottom: 8 }}>{rows.length} {rows.length === 1 ? "mecz" : "meczów"}</span>
      </div>

      <div style={{ fontSize: 12.5, color: C.steelHi, marginTop: -4, marginBottom: 14, lineHeight: 1.55 }}>
        Wszystkie zebrane spotkania Rakowa w Lidze Konferencji i jej eliminacjach (StatsBomb) — niezależnie od okna „ostatnich meczów". Bilans:{" "}
        <b className="mono" style={{ color: C.good }}>{wins}</b>-<b className="mono" style={{ color: C.steel }}>{draws}</b>-<b className="mono" style={{ color: C.bad }}>{losses}</b>,{" "}
        bramki <b className="mono" style={{ color: gf >= ga ? C.good : C.bad }}>{gf}:{ga}</b>.
      </div>

      <div style={{ display: "grid", gap: 8,
        gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
        {rows.map((m, i) => (
          <div key={i} style={{ background: C.panel, border: `1px solid ${C.line}`,
            borderLeft: `3px solid ${RES_COLOR[m.result] || C.line}`, borderRadius: 9, padding: "8px 12px" }}>
            <div className="mono" style={{ fontSize: 10, color: C.steel, display: "flex", alignItems: "center", gap: 5 }}>
              <span>{m.home ? "dom" : "wyjazd"} · {m.date || ""}</span>
              <span title={`Mecz pucharowy (${m.comp || "puchar"})`} style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: 0.5,
                color: C.blueHi, border: `1px solid ${C.blueHi}66`, borderRadius: 3, padding: "0px 3px" }}>
                {m.comp || "LK"}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, margin: "2px 0", minWidth: 0 }}>
              <Crest id={m.opp_id} size={18} />
              <span title={m.opponent || ""} style={{ fontSize: 13, fontWeight: 600, color: C.bone,
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{m.opponent || "—"}</span>
            </div>
            <div className="mono" style={{ fontSize: 12, color: RES_COLOR[m.result] || C.steel, fontWeight: 700 }}>
              {m.result || "?"} {m.gf != null ? `${m.gf}:${m.ga}` : ""}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// NOWE MODUŁY (bez modelu RC) — kalendarz kontraktów, profil kadry, shortlista,
// podsumowanie. Wszystko czyta policzone już pola (contract, age, mv, minutes,
// coherence, profile). Nie dotyka liczenia RC.
// ============================================================================

// Eksport CSV po stronie klienta (z BOM pod Excel PL).
function downloadCSV(filename, rows) {
  const esc = (v) => { const s = String(v == null ? "" : v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 800);
}
function CsvBtn({ onClick, label = "Eksport CSV" }) {
  return (
    <button onClick={onClick} className="noprint" style={{ background: C.panel2, color: C.steelHi,
      border: `1px solid ${C.line}`, borderRadius: 9, padding: "8px 14px", fontSize: 12.5, cursor: "pointer",
      fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 7, whiteSpace: "nowrap" }}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"/></svg>{label}
    </button>
  );
}
// Rok „bieżącego sezonu" z meta.generated (fallback: rok systemowy).
function curYearOf(data) {
  const g = (data && data.meta && data.meta.generated) || "";
  const m = /(20\d{2})/.exec(g); return m ? +m[1] : new Date().getFullYear();
}
const yearsLeftColor = (yl) => (yl == null ? C.steel : yl <= 0 ? C.bad : yl === 1 ? C.warn : yl === 2 ? C.proxy : C.good);

// --------------------------------- KONTRAKTY --------------------------------
function ContractsView({ data, fmt, setSel, setView }) {
  const cur = curYearOf(data);
  const squad = (data.squad || []).filter((p) => p.contract).slice().sort((a, b) => a.contract - b.contract);
  const noC = (data.squad || []).filter((p) => !p.contract);
  const expiringNow = squad.filter((p) => p.contract <= cur);
  const lastYear = squad.filter((p) => p.contract === cur + 1);
  const avgLeft = squad.length ? (squad.reduce((s, p) => s + (p.contract - cur), 0) / squad.length) : null;
  const years = [];
  for (let y = Math.min(cur, squad[0] ? squad[0].contract : cur); y <= (squad.length ? squad[squad.length - 1].contract : cur); y++) years.push(y);
  const byYear = (y) => squad.filter((p) => p.contract === y);
  const targets = useMemo(() => { try { return computeExpiring(data, { minLevel: 55 }).slice(0, 14); } catch { return []; } }, [data]);
  const exportCsv = () => downloadCSV(`rakow-kontrakty.csv`, [
    ["Zawodnik", "Pozycja", "Rola", "Wiek", "Kontrakt do", "Lata do końca", "Wartość (M€)"],
    ...squad.map((p) => [p.name, p.pos, roleName(p) || "", p.age || "", p.contract, p.contract - cur, Number(p.mv) || 0]),
  ]);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <Lead>Kalendarz umów kadry — kto wchodzi w ostatni rok, kto może odejść za darmo i gdzie zrobi się luka. Bazuje na dacie końca kontraktu (bieżący sezon: {cur}/{cur + 1}). Bez modelu RC.</Lead>
        <CsvBtn onClick={exportCsv} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 12, margin: "16px 0 8px" }}>
        <Tile label="Wygasają w tym sezonie" val={expiringNow.length} color={expiringNow.length ? C.bad : C.good} sub={`do ${cur}`} />
        <Tile label="Ostatni pełny rok" val={lastYear.length} color={lastYear.length ? C.warn : C.good} sub={`do ${cur + 1}`} />
        <Tile label="Śr. lata do końca" val={avgLeft != null ? avgLeft.toFixed(1) : "—"} color={C.blueHi} />
        <Tile label="Bez daty kontraktu" val={noC.length} color={C.steel} />
      </div>

      <SectionLabel>Oś czasu wygaśnięć</SectionLabel>
      <div style={{ display: "grid", gap: 10 }}>
        {years.map((y) => {
          const ps = byYear(y); if (!ps.length) return null;
          const yl = y - cur;
          return (
            <div key={y} style={{ display: "grid", gridTemplateColumns: "72px 1fr", gap: 14, alignItems: "start" }}>
              <div style={{ textAlign: "right", paddingTop: 8 }}>
                <div className="disp" style={{ fontSize: 20, color: yearsLeftColor(yl) }}>{y}</div>
                <div style={{ fontSize: 10.5, color: C.steel }}>{yl <= 0 ? "wygasa" : yl === 1 ? "ostatni rok" : `za ${yl} lata`}</div>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, borderLeft: `2px solid ${yearsLeftColor(yl)}`, paddingLeft: 14, paddingBottom: 4 }}>
                {ps.map((p) => (
                  <button key={p.id} onClick={() => { setSel(p); setView("match"); }}
                    style={{ display: "inline-flex", alignItems: "center", gap: 8, background: C.panel, border: `1px solid ${C.line}`,
                      borderRadius: 10, padding: "7px 11px", cursor: "pointer", color: C.bone }}>
                    <span className="cond" style={{ fontSize: 10, fontWeight: 700, color: "#fff", background: C.blue, borderRadius: 5, padding: "1px 6px" }}>{p.pos}</span>
                    <b style={{ fontSize: 13.5, fontWeight: 600 }}>{p.name}</b>
                    <span style={{ fontSize: 11.5, color: C.steel }}>{p.age ? `${p.age} lat` : ""}</span>
                    {Number(p.mv) > 0 && <span style={{ fontSize: 11.5, color: C.proxy }}>{fmt(Number(p.mv))}</span>}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {targets.length > 0 && (
        <>
          <SectionLabel>Cele na wygaśnięciu (z puli — tani / wolni)</SectionLabel>
          <div style={{ fontSize: 12, color: C.steel, marginBottom: 8, maxWidth: 760 }}>
            Kandydaci z lig w puli w ostatnim roku umowy (poziom ≥ 55). Potencjalnie okazyjne wzmocnienia — pełna analiza w „Odpowiednikach".
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(220px,1fr))", gap: 8 }}>
            {targets.map((t) => (
              <div key={t.id} style={{ background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${t.free ? C.bad : C.warn}`, borderRadius: 10, padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <b style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.name}</b>
                  <span className="disp" style={{ fontSize: 15, color: tierColor(t.adj) }}>{t.adj}</span>
                </div>
                <div style={{ fontSize: 11, color: C.steel, marginTop: 2 }}>{t.pos} · {t.lg} · {t.age || "?"} lat</div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 5, fontSize: 11.5 }}>
                  <span style={{ color: t.free ? C.bad : C.warn, fontWeight: 600 }}>{(monthsLabel(t.monthsLeft, t.free) || "ostatni rok") + " (do " + t.contract + ")"}</span>
                  <span style={{ color: C.proxy }}>{Number(t.mv) > 0 ? fmt(Number(t.mv)) : "—"}</span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <Note>Kontrakt = rok zakończenia umowy (z danych Transfermarkt/Scoutastic). „Wygasa" = kończy się w bieżącym sezonie ({cur}) → możliwy wolny transfer latem. To zestawienie planistyczne — nie dotyka modelu RC.</Note>
    </div>
  );
}

// Scatter wiek × minuty — jeden punkt = zawodnik; kolor = poziom RC; etykieta na kluczowych.
function AgeMinutesScatter({ players, onPick }) {
  const [hover, setHover] = useState(null);
  // Minuty z bieżącego sezonu, gdy są dane (spójnie z przełącznikiem); inaczej poprzedni.
  const useCur = players.some((p) => Number(p.minutes_current) > 0);
  const minOf = (p) => Number(useCur ? p.minutes_current : p.minutes_total) || 0;
  const pts = players.filter((p) => Number(p.age) > 0)
    .map((p) => ({ p, age: Number(p.age), min: minOf(p) }));
  if (pts.length < 2) return <Empty>Za mało danych (wiek + minuty) do wykresu.</Empty>;
  const W = 660, H = 320, padL = 46, padR = 16, padT = 14, padB = 34;
  const ages = pts.map((d) => d.age), mins = pts.map((d) => d.min);
  const aMin = Math.min(16, ...ages), aMax = Math.max(...ages) + 1;
  const mMax = Math.max(900, ...mins) * 1.05;
  const x = (a) => padL + ((a - aMin) / (aMax - aMin || 1)) * (W - padL - padR);
  const y = (m) => padT + (1 - m / (mMax || 1)) * (H - padT - padB);
  const xticks = []; for (let a = Math.ceil(aMin / 2) * 2; a <= aMax; a += 2) xticks.push(a);
  const ystep = mMax > 2500 ? 500 : 250; const yticks = []; for (let m = 0; m <= mMax; m += ystep) yticks.push(m);
  // etykiety: najwięcej minut + najmłodszy z dużą liczbą minut
  const byMin = [...pts].sort((a, b) => b.min - a.min);
  const labelSet = new Set();
  byMin.slice(0, 2).forEach((d) => labelSet.add(d.p.id || d.p.name));
  const young = [...pts].filter((d) => d.age <= 21).sort((a, b) => b.min - a.min)[0];
  if (young) labelSet.add(young.p.id || young.p.name);
  const dotCol = (p) => (p.rc_estimated ? C.steel : tierColor(p.rc));
  return (
    <div style={{ position: "relative", width: "100%" }} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block", overflow: "visible" }} aria-hidden="true">
        {yticks.map((m) => (
          <g key={"y" + m}>
            <line x1={padL} x2={W - padR} y1={y(m)} y2={y(m)} stroke={C.line} strokeWidth="1" />
            <text x={padL - 6} y={y(m) + 3} textAnchor="end" fontSize="9.5" fill={C.steel}>{m}</text>
          </g>
        ))}
        {xticks.map((a) => (
          <text key={"x" + a} x={x(a)} y={H - padB + 15} textAnchor="middle" fontSize="9.5" fill={C.steel}>{a}</text>
        ))}
        <text x={(padL + W - padR) / 2} y={H - 3} textAnchor="middle" fontSize="10" fill={C.steelHi}>Wiek (lata)</text>
        <text x={12} y={(padT + H - padB) / 2} textAnchor="middle" fontSize="10" fill={C.steelHi} transform={`rotate(-90 12 ${(padT + H - padB) / 2})`}>{useCur ? "Minuty (bieżący sezon)" : "Minuty (poprzedni sezon)"}</text>
        {pts.map((d, i) => {
          const on = hover === i; const lab = labelSet.has(d.p.id || d.p.name);
          return (
            <g key={i}>
              <circle cx={x(d.age)} cy={y(d.min)} r={on ? 6 : 4.2} fill={dotCol(d.p)} stroke={C.panel} strokeWidth="1.5"
                style={{ cursor: "pointer" }} onMouseEnter={() => setHover(i)} onClick={() => onPick && onPick(d.p)} />
              {lab && !on && (
                <text x={x(d.age) + 7} y={y(d.min) + 3} fontSize="9.5" fill={C.steelHi}>{(d.p.name || "").split(" ").slice(-1)[0]}</text>
              )}
            </g>
          );
        })}
      </svg>
      {hover != null && (() => { const d = pts[hover]; return (
        <div style={{ position: "absolute", left: `${(x(d.age) / W) * 100}%`, top: `${(y(d.min) / H) * 100}%`,
          transform: "translate(-50%,-115%)", background: C.panelHi, border: `1px solid ${C.line}`, borderRadius: 8,
          padding: "5px 9px", pointerEvents: "none", fontSize: 11, color: C.bone, whiteSpace: "nowrap", zIndex: 2,
          boxShadow: "0 4px 14px -6px rgba(10,20,50,.4)" }}>
          <b>{d.p.name}</b><br />{d.age} lat · {Math.round(d.min)} min{d.p.rc_estimated ? " · RC b.d." : ` · RC ${d.p.rc}`}
        </div>
      ); })()}
    </div>
  );
}

// ------------------------------- PROFIL KADRY -------------------------------
function SquadProfileView({ data, fmt, setSel, setView }) {
  const cur = curYearOf(data);
  const squad = data.squad || [];
  const hasCurrentMin = squad.some((p) => Number(p.minutes_current) > 0);
  const curMin = (p) => Number(hasCurrentMin ? p.minutes_current : p.minutes_total) || 0;
  const [minPeriod, setMinPeriod] = useState("current");
  const minField = (minPeriod === "current" && hasCurrentMin) ? "minutes_current" : "minutes_total";
  const minOf = (p) => Number(p[minField]) || 0;
  const real = squad.filter((p) => !p.rc_estimated);
  const ages = squad.map((p) => p.age).filter((a) => a > 0);
  const avgAge = ages.length ? (ages.reduce((s, a) => s + a, 0) / ages.length) : null;
  const AGE_BUCKETS = [["≤ 20", (a) => a <= 20], ["21–23", (a) => a >= 21 && a <= 23], ["24–26", (a) => a >= 24 && a <= 26], ["27–29", (a) => a >= 27 && a <= 29], ["30+", (a) => a >= 30]];
  const ageDist = AGE_BUCKETS.map(([lab, f]) => {
    const ps = squad.filter((p) => Number(p.age) > 0 && f(Number(p.age)));
    const mins = ps.reduce((s, p) => s + curMin(p), 0);
    return { lab, n: ps.length, mins: Math.round(mins), avgMin: ps.length ? Math.round(mins / ps.length) : 0 };
  });
  const ageMax = Math.max(1, ...ageDist.map((b) => b.n));
  const ageMinsTotal = ageDist.reduce((s, b) => s + b.mins, 0);

  // W 3-4-3 wahadłowi są w danych zapisani jako skrzydłowi (pozycja WM), więc osobna
  // grupa „Boczny / wahadło" pokazywała 0. Łączymy obie w jedną — zgodnie z podziałem sztabu.
  const DEPTH_GROUPS = [
    { role: "Bramka", keys: ["Bramka"] },
    { role: "ŚO", keys: ["ŚO"] },
    { role: "Wahadła", label: "Wahadła / skrzydłowi", keys: ["Boczny", "Skrzydłowy"] },
    { role: "6-8", keys: ["6-8"] },
    { role: "10-9", keys: ["10-9"] },
  ];
  const depth = DEPTH_GROUPS.map((g) => {
    const ps = squad.filter((p) => g.keys.includes(roleKey(p)));
    const realN = ps.filter((p) => !p.rc_estimated).length;
    return { role: g.role, label: g.label || ROLE_LABEL[g.role] || g.role, n: ps.length, realN, thin: ps.length < 2 };
  });

  const withMin = squad.filter((p) => minOf(p) > 0).slice().sort((a, b) => minOf(b) - minOf(a));
  const minMax = Math.max(1, ...withMin.map(minOf));

  const feet = { lewa: 0, prawa: 0, "obunożny": 0, brak: 0 };
  squad.forEach((p) => { const f = p.foot; if (f === "lewa" || f === "prawa" || f === "obunożny") feet[f]++; else feet.brak++; });
  const heights = squad.map((p) => p.height).filter((h) => h > 0);
  const avgH = heights.length ? Math.round(heights.reduce((s, h) => s + h, 0) / heights.length) : null;

  const exportCsv = () => downloadCSV("rakow-profil-kadry.csv", [
    ["Zawodnik", "Pozycja", "Rola", "Wiek", "Wzrost (cm)", "Noga", "Minuty (sezon)", "Kontrakt do", "Wartość (M€)", "RC"],
    ...squad.map((p) => [p.name, p.pos, roleName(p) || "", p.age || "", p.height || "", p.foot || "", Math.round(p.minutes_total || 0), p.contract || "", Number(p.mv) || 0, p.rc_estimated ? "b.d." : p.rc]),
  ]);

  const Bar = ({ w, color }) => (
    <div style={{ height: 9, background: C.panelHi, borderRadius: 5, overflow: "hidden", flex: 1 }}>
      <div style={{ width: `${Math.max(2, w)}%`, height: "100%", background: color, borderRadius: 5 }} />
    </div>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <Lead>Struktura kadry na jednym ekranie: wiek, głębokość per rola, obciążenie minutami, profil fizyczny. Do planowania składu i transferów. Bez modelu RC.</Lead>
        <CsvBtn onClick={exportCsv} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 12, margin: "16px 0 8px" }}>
        <Tile label="Zawodników" val={squad.length} color={C.bone} />
        <Tile label="Średni wiek" val={avgAge != null ? avgAge.toFixed(1) : "—"} color={C.blueHi} />
        <Tile label="Śr. wzrost" val={avgH != null ? `${avgH} cm` : "—"} color={C.blueHi} />
        <Tile label="Cienkie pozycje" val={depth.filter((d) => d.thin).length} color={depth.some((d) => d.thin) ? C.warn : C.good} hint="Role z mniej niż 2 zawodnikami w kadrze." />
      </div>

      <div style={{ marginTop: 16 }}>
        <SectionLabel>Wiek × minuty</SectionLabel>
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
          <AgeMinutesScatter players={squad.filter((p) => !p.loaned)} onPick={(p) => { setSel(p); setView("match"); }} />
          <div style={{ fontSize: 10.5, color: C.steel, marginTop: 8 }}>
            Jeden punkt = zawodnik. Kolor = poziom RC (zielony wyższy, czerwony niższy, szary = b.d.). Prawy-górny róg = filary (dużo minut); lewy-górny = młodzi już grający; prawy-dolny przy starszych = zmiennicy/schyłek. Najedź po nazwisko, kliknij po profil.
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(320px,1fr))", gap: 18, marginTop: 18 }}>
        <div>
          <SectionLabel>Piramida wieku</SectionLabel>
          <div style={{ display: "grid", gap: 8 }}>
            {ageDist.map((b) => (
              <div key={b.lab} style={{ display: "grid", gridTemplateColumns: "54px 1fr 34px 96px", alignItems: "center", gap: 10 }}>
                <span style={{ fontSize: 12.5, color: C.steelHi, textAlign: "right" }}>{b.lab}</span>
                <Bar w={(b.n / ageMax) * 100} color={C.blue} />
                <span className="disp" style={{ fontSize: 14, textAlign: "right" }}>{b.n}</span>
                <span className="mono" style={{ fontSize: 10.5, color: C.steel, textAlign: "right" }}
                  title="Łączne minuty w tym przedziale wieku w bieżącym sezonie (liga + puchary)">
                  {b.mins ? `${b.mins.toLocaleString("pl-PL")}′` : "—"}{b.n ? <span style={{ opacity: 0.7 }}> · ⌀{b.avgMin}′</span> : null}
                </span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 10, color: C.steel, marginTop: 6 }}>
            Prawa kolumna: łączne minuty w przedziale ({hasCurrentMin ? "bieżący sezon, liga" : "poprzedni sezon, liga + puchary"}) oraz średnia na zawodnika (⌀). Razem {ageMinsTotal.toLocaleString("pl-PL")}′.
          </div>
        </div>
        <div>
          <SectionLabel>Głębokość per rola</SectionLabel>
          <div style={{ display: "grid", gap: 8 }}>
            {depth.map((d) => (
              <div key={d.role} style={{ display: "grid", gridTemplateColumns: "120px 1fr 54px", alignItems: "center", gap: 10 }}>
                <span style={{ fontSize: 12, color: C.steelHi, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{d.label}</span>
                <Bar w={(d.n / 8) * 100} color={d.thin ? C.warn : C.rcMid} />
                <span style={{ fontSize: 12, textAlign: "right", color: d.thin ? C.warn : C.bone }}>
                  <b className="disp" style={{ fontSize: 14 }}>{d.n}</b><span style={{ color: C.steel }}> ({d.realN})</span>
                </span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 10.5, color: C.steel, marginTop: 6 }}>Liczba = wszyscy w roli, w nawiasie z policzonym RC. Bursztyn = cienko (&lt; 2).</div>
        </div>
      </div>

      <SectionLabel>Obciążenie minutami{minField === "minutes_current" ? " (bieżący sezon 2026/27)" : " (sezon 2025/26)"}</SectionLabel>
      {hasCurrentMin && (
        <div style={{ display: "flex", gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
          {[["current", "Bieżący sezon (2026/27)"], ["prev", "Poprzedni sezon (2025/26)"]].map(([key, lab]) => {
            const on = minPeriod === key;
            return (
              <button key={key} onClick={() => setMinPeriod(key)}
                style={{ cursor: "pointer", border: `1px solid ${on ? C.rcMid : C.line}`, background: on ? C.rcMid : "transparent", color: on ? "#0b1220" : C.steelHi, borderRadius: 999, padding: "5px 12px", fontSize: 11.5, fontWeight: on ? 600 : 500, letterSpacing: 0.2 }}>
                {lab}
              </button>
            );
          })}
        </div>
      )}
      <div style={{ display: "grid", gap: 6 }}>
        {withMin.map((p) => (
          <div key={p.id} style={{ display: "grid", gridTemplateColumns: "170px 1fr 96px", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 12.5, color: C.bone, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              <span style={{ color: C.steel }}>{p.pos}</span> {p.name}</span>
            <Bar w={(minOf(p) / minMax) * 100} color={C.rcMid} />
            <span className="mono" style={{ fontSize: 11.5, textAlign: "right", color: C.steelHi }}>
              {Math.round(minOf(p))}′{minField === "minutes_total" && p.minutes_cup > 0 ? <span style={{ color: C.steel }}> (+{Math.round(p.minutes_cup)} puch.)</span> : null}</span>
          </div>
        ))}
        {!withMin.length && <Empty>{minField === "minutes_current" ? "Brak rozegranych minut w bieżącym sezonie (dane spłyną po odświeżeniu)." : "Brak danych o minutach w tym zestawie."}</Empty>}
      </div>

      <SectionLabel>Profil fizyczny</SectionLabel>
      <div style={{ display: "flex", gap: 22, flexWrap: "wrap", fontSize: 13, color: C.steelHi }}>
        <div><b style={{ color: C.bone }}>Noga:</b> lewa {feet.lewa} · prawa {feet.prawa} · obu {feet["obunożny"]}{feet.brak ? ` · b.d. ${feet.brak}` : ""}</div>
        <div><b style={{ color: C.bone }}>Średni wzrost:</b> {avgH != null ? `${avgH} cm` : "—"}</div>
      </div>
      <Note>Wszystkie metryki liczone z pól już obecnych w danych (wiek, minuty, wzrost, noga, kontrakt). Widok planistyczny — nie zmienia modelu RC.</Note>
    </div>
  );
}

// -------------------------------- SHORTLISTA --------------------------------
const CMP_COLORS = ["#2456D8", "#E4022B", "#12BEB0", "#B8730A"];
function ShortlistView({ data, fmt, photoOf = () => null, wl = {}, setStatus = () => {}, short = [], toggleShort = () => {}, setSel, setView }) {
  const poolById = useMemo(() => { const m = {}; (data.pool || []).forEach((p) => { m[p.id] = p; }); return m; }, [data]);
  // Shortlista = wszystkie wpisy watchlisty (obserwowani + do sprawdzenia).
  const items = useMemo(() => Object.keys(wl)
    .filter((id) => wl[id] && (wl[id].s === "obserwowany" || wl[id].s === "sprawdzic"))
    .map((id) => ({ id, meta: wl[id], p: poolById[id] || null }))
    .sort((a, b) => (b.p ? b.p.coherence || 0 : 0) - (a.p ? a.p.coherence || 0 : 0)), [wl, poolById]);

  const [sel, setSelCmp] = useState([]);
  const toggleCmp = (id) => setSelCmp((s) => s.includes(id) ? s.filter((x) => x !== id) : (s.length >= 4 ? s : [...s, id]));
  const cmp = sel.map((id) => items.find((it) => it.id === id)).filter((it) => it && it.p);

  const exportCsv = () => downloadCSV("rakow-shortlista.csv", [
    ["Zawodnik", "Liga", "Pozycja", "Rola", "Wiek", "Kontrakt", "Wartość (M€)", "Koherencja %", "Poziom (surowy)", "Status"],
    ...items.map(({ meta, p }) => [meta.nm || (p && p.name) || "", p ? p.lg : meta.lg || "", p ? p.pos : meta.pos || "",
      p ? (roleName(p) || "") : "", p ? p.age || "" : "", p ? p.contract || "" : "", p ? Number(p.mv) || 0 : (meta.mv || 0),
      p ? Math.round(p.coherence || 0) : "", p ? p.raw || "" : "", meta.s]),
  ]);

  // Radar stylu (17 osi, profile z-score) dla porównywanych.
  const Radar = ({ players }) => {
    const N = STYLE_LABELS.length, R = 92, cx = 130, cy = 118;
    const withProf = players.filter((it) => Array.isArray(it.p.profile) && it.p.profile.length === N);
    if (withProf.length < 1) return null;
    const ang = (i) => (Math.PI * 2 * i) / N - Math.PI / 2;
    const rad = (z) => Math.max(0, Math.min(1, (Number(z) + 3) / 6)) * R;
    const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r];
    const rings = [0.25, 0.5, 0.75, 1];
    return (
      <svg viewBox="0 0 260 236" style={{ width: "100%", maxWidth: 300, display: "block" }}>
        {rings.map((rr, k) => (
          <polygon key={k} points={STYLE_LABELS.map((_, i) => pt(i, R * rr).join(",")).join(" ")}
            fill="none" stroke={C.line} strokeWidth="1" />
        ))}
        {STYLE_LABELS.map((_, i) => { const [x, y] = pt(i, R); return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={C.line} strokeWidth="0.5" />; })}
        {withProf.map((it, k) => {
          const col = CMP_COLORS[sel.indexOf(it.id) % CMP_COLORS.length];
          const pts = it.p.profile.map((z, i) => pt(i, rad(z)).join(",")).join(" ");
          return <polygon key={it.id} points={pts} fill={col + "22"} stroke={col} strokeWidth="2" />;
        })}
      </svg>
    );
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <Lead>Twoja shortlista obserwowanych — zaznacz 2–4, żeby porównać styl (radar), cenę, wiek, kontrakt i koherencję obok siebie. Zawodników dodajesz gwiazdką w „Odpowiednikach", „Okazjach" i „Szukaj".</Lead>
        {items.length > 0 && <CsvBtn onClick={exportCsv} />}
      </div>

      {!items.length ? (
        <Empty>Shortlista jest pusta. Wejdź w „Odpowiednicy" lub „Okazje" i dodaj zawodników gwiazdką (☆) — pojawią się tutaj do porównania.</Empty>
      ) : (
        <>
          {cmp.length >= 1 && (
            <div style={{ display: "grid", gridTemplateColumns: cmp.length > 2 ? "260px 1fr" : "260px 1fr", gap: 18, alignItems: "start", margin: "14px 0 6px",
              background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "16px 18px", boxShadow: "var(--sl-shadow)" }}>
              <div>
                <div className="cond" style={{ fontSize: 11, letterSpacing: ".05em", color: C.steel, fontWeight: 640, marginBottom: 8 }}>Profil stylu (z-score vs liga)</div>
                <Radar players={cmp} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
                  {cmp.map((it) => (
                    <div key={it.id} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12 }}>
                      <span style={{ width: 11, height: 11, borderRadius: 3, background: CMP_COLORS[sel.indexOf(it.id) % CMP_COLORS.length] }} />
                      <span style={{ color: C.bone }}>{it.p.name}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12.5 }}>
                  <thead><tr>
                    <th style={{ textAlign: "left", color: C.steel, fontWeight: 600, padding: "4px 8px" }}>Atrybut</th>
                    {cmp.map((it) => <th key={it.id} style={{ textAlign: "right", color: C.bone, fontWeight: 600, padding: "4px 8px", whiteSpace: "nowrap" }}>{it.p.name.split(" ").slice(-1)[0]}</th>)}
                  </tr></thead>
                  <tbody>
                    {[["Liga", (p) => p.lg], ["Pozycja", (p) => p.pos + (p.side ? "·" + p.side : "")], ["Rola", (p) => roleName(p) || "—"],
                      ["Wiek", (p) => p.age ? p.age + " lat" : "—"], ["Kontrakt do", (p) => p.contract || "—"],
                      ["Wartość", (p) => Number(p.mv) > 0 ? fmt(Number(p.mv)) : "—"], ["Koherencja", (p) => (Math.round(p.coherence || 0)) + "%"],
                      ["Poziom (surowy)", (p) => p.raw || "—"]].map(([lab, f]) => (
                      <tr key={lab} style={{ borderTop: `1px solid ${C.line}` }}>
                        <td style={{ color: C.steelHi, padding: "6px 8px" }}>{lab}</td>
                        {cmp.map((it) => <td key={it.id} style={{ textAlign: "right", color: C.bone, padding: "6px 8px", whiteSpace: "nowrap" }}>{f(it.p)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <button onClick={() => setSelCmp([])} className="noprint" style={{ marginTop: 10, background: "transparent", color: C.steel, border: `1px solid ${C.line}`, borderRadius: 8, padding: "5px 12px", fontSize: 12, cursor: "pointer" }}>Wyczyść porównanie</button>
              </div>
            </div>
          )}

          <SectionLabel>Shortlista · {items.length}</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(260px,1fr))", gap: 10 }}>
            {items.map(({ id, meta, p }) => {
              const on = sel.includes(id);
              return (
                <div key={id} style={{ background: on ? C.blueDim : C.panel, border: `1px solid ${on ? C.blue : C.line}`, borderRadius: 12, padding: "12px 13px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Face name={meta.nm || (p && p.name)} src={p ? photoOf(p.name) : null} size={38} ring={p ? tierColor(p.raw) : C.line} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{meta.nm || (p && p.name) || id}</div>
                      <div style={{ fontSize: 11, color: C.steel }}>{p ? `${p.pos} · ${p.lg}` : (meta.pos ? `${meta.pos} · poza pulą` : "poza pulą")}</div>
                    </div>
                    {meta.s === "sprawdzic" && <span className="mono" style={{ fontSize: 9, color: C.warn, border: `1px solid ${C.warn}66`, borderRadius: 4, padding: "1px 4px" }}>sprawdź</span>}
                  </div>
                  {p && (
                    <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontSize: 11.5, color: C.steelHi }}>
                      <span>{p.age || "?"} lat · do {p.contract || "?"}</span>
                      <span><b style={{ color: cohShort(p.coherence) }}>{Math.round(p.coherence || 0)}%</b> koh.</span>
                      <span style={{ color: C.proxy }}>{Number(p.mv) > 0 ? fmt(Number(p.mv)) : "—"}</span>
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 6, marginTop: 10 }} className="noprint">
                    <button onClick={() => toggleCmp(id)} disabled={!p} title={p ? "" : "Poza aktualną pulą — brak profilu do porównania"}
                      style={{ flex: 1, background: on ? C.blue : "transparent", color: on ? "#fff" : (p ? C.blue : C.steel), border: `1px solid ${p ? C.blue : C.line}`,
                        borderRadius: 8, padding: "5px 8px", fontSize: 11.5, cursor: p ? "pointer" : "not-allowed", fontWeight: 600 }}>
                      {on ? "✓ w porównaniu" : "porównaj"}
                    </button>
                    {p && <button onClick={() => { setSel(p); setView("match"); }} style={{ background: "transparent", color: C.steelHi, border: `1px solid ${C.line}`, borderRadius: 8, padding: "5px 9px", fontSize: 11.5, cursor: "pointer" }}>odp. →</button>}
                    <button onClick={() => setStatus({ id }, null)} title="Usuń z shortlisty" style={{ background: "transparent", color: C.steel, border: `1px solid ${C.line}`, borderRadius: 8, padding: "5px 9px", fontSize: 11.5, cursor: "pointer" }}>✕</button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      <Note>Shortlista = obserwowani z watchlisty (zapis lokalny w przeglądarce). „Poza pulą" = zawodnik wypadł z bieżących danych, więc chwilowo bez profilu do porównania. Radar to styl (profile z-score vs liga), nie jakość — RC bez zmian.</Note>
    </div>
  );
}
function cohShort(c) { const v = Number(c) || 0; return v > 70 ? C.good : v > 45 ? C.warn : C.bad; }

// -------------------------------- PODSUMOWANIE ------------------------------
function DigestView({ data, fmt, setSel, setView }) {
  const cur = curYearOf(data);
  const squad = data.squad || [];
  const expiring = squad.filter((p) => p.contract && p.contract <= cur + 1).sort((a, b) => a.contract - b.contract);
  const okazje = useMemo(() => { try { return computeOkazje(data, { minLevel: 60 }).slice(0, 6); } catch { return []; } }, [data]);
  const flags = useMemo(() => { try { return computeRedFlags(data); } catch { return { players: [], counts: {} }; } }, [data]);
  const DG = [["Bramka", ["Bramka"]], ["ŚO", ["ŚO"]], ["Wahadła / skrzydłowi", ["Boczny", "Skrzydłowy"]], ["6-8", ["6-8"]], ["10-9", ["10-9"]]];
  const thin = DG.map(([r, keys]) => ({ role: r, label: ROLE_LABEL[r] || r, n: squad.filter((p) => keys.includes(roleKey(p))).length })).filter((d) => d.n < 2);
  const sqVal = squad.reduce((s, p) => s + (Number(p.mv) || 0), 0);
  const ages = squad.map((p) => p.age).filter((a) => a > 0);
  const avgAge = ages.length ? (ages.reduce((s, a) => s + a, 0) / ages.length).toFixed(1) : "—";

  const Card = ({ title, accent, count, view, children }) => (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderTop: `3px solid ${accent}`, borderRadius: 14, padding: "15px 17px", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 10 }}>
        <b style={{ fontSize: 15, color: C.bone }}>{title}</b>
        {count != null && <span className="disp" style={{ fontSize: 22, color: accent }}>{count}</span>}
      </div>
      <div style={{ flex: 1 }}>{children}</div>
      {view && <button onClick={() => setView(view)} className="noprint" style={{ marginTop: 12, alignSelf: "flex-start", background: "transparent", color: C.blue, border: `1px solid ${C.blue}44`, borderRadius: 8, padding: "5px 12px", fontSize: 12, cursor: "pointer", fontWeight: 600 }}>Otwórz →</button>}
    </div>
  );
  const Row = ({ left, right, rc, onClick }) => (
    <button onClick={onClick} disabled={!onClick} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%",
      background: "transparent", border: "none", borderTop: `1px solid ${C.line}`, padding: "7px 0", cursor: onClick ? "pointer" : "default", textAlign: "left", color: C.bone }}>
      <span style={{ fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{left}</span>
      <span style={{ fontSize: 12, color: C.steel, whiteSpace: "nowrap", flexShrink: 0 }}>{right}</span>
    </button>
  );

  return (
    <div>
      <Lead>Szybki przegląd stanu na dziś — co wymaga uwagi po stronie kadry i rynku. Wszystko liczone z bieżących danych; klik przenosi do modułu. Bez modelu RC.</Lead>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 12, margin: "16px 0 14px" }}>
        <Tile label="Wartość kadry" val={fmt(sqVal)} color={C.proxy} />
        <Tile label="Średni wiek" val={avgAge} color={C.blueHi} />
        <Tile label="Wygasające umowy" val={expiring.length} color={expiring.length ? C.warn : C.good} sub={`do ${cur + 1}`} />
        <Tile label="Czerwone flagi" val={(flags.players || []).length} color={(flags.players || []).length ? C.bad : C.good} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 14 }}>
        <Card title="Wygasające kontrakty" accent={C.warn} count={expiring.length} view="contracts">
          {expiring.length ? expiring.slice(0, 6).map((p) => (
            <Row key={p.id} left={<><span style={{ color: C.steel }}>{p.pos}</span> {p.name}</>} right={`do ${p.contract}`} onClick={() => { setSel(p); setView("match"); }} />
          )) : <div style={{ fontSize: 12.5, color: C.steel }}>Brak umów w ostatnim roku — spokojnie.</div>}
        </Card>

        <Card title="Najlepsze okazje" accent={C.good} count={okazje.length} view="okazje">
          {okazje.length ? okazje.map((o) => (
            <Row key={o.id} left={<><span style={{ color: C.steel }}>{o.pos}</span> {o.name}</>} right={`+${o.okazja} · ${Number(o.mv) > 0 ? fmt(Number(o.mv)) : "—"}`} onClick={() => { const p = (data.pool || []).find((x) => x.id === o.id); if (p) { setSel(p); setView("match"); } }} />
          )) : <div style={{ fontSize: 12.5, color: C.steel }}>Brak wycen — okazje pojawią się po odświeżeniu cen.</div>}
        </Card>

        <Card title="Czerwone flagi" accent={C.bad} count={(flags.players || []).length} view="flags">
          {(flags.players || []).length ? flags.players.slice(0, 6).map((p) => (
            <Row key={p.id} left={<><span style={{ color: C.steel }}>{p.pos}</span> {p.name}</>} right={p.flags.map((f) => f.label.split(" ")[0]).slice(0, 2).join(", ")} onClick={() => { const s = squad.find((x) => x.id === p.id); if (s) { setSel(s); setView("match"); } }} />
          )) : <div style={{ fontSize: 12.5, color: C.steel }}>Brak flag — kadra bez sygnałów ryzyka.</div>}
        </Card>

        <Card title="Cienkie pozycje" accent={C.warn} count={thin.length} view="squadprofile">
          {thin.length ? thin.map((d) => (
            <Row key={d.role} left={d.label} right={`${d.n} zaw.`} />
          )) : <div style={{ fontSize: 12.5, color: C.steel }}>Każda rola ma co najmniej 2 zawodników.</div>}
        </Card>
      </div>
      <Note>Podsumowanie zbiera sygnały z modułów Kontrakty, Okazje, Czerwone flagi i Profil kadry — bez zmian w modelu RC. Do cyklicznego digestu (np. co tydzień) można podpiąć zaplanowane zadanie.</Note>
    </div>
  );
}

// ------------------------- MONITORING WARTOŚCI (w czasie) -------------------
// Czyta public/value_history.json (migawki {data, values:{id:mv}}) zapisywane
// przez scripts/archive_values.py po każdym odświeżeniu. Pokazuje trend wartości
// kadry i największych rosnących/spadających. Bez modelu RC — sama wycena (mv).
function ValuesView({ data, fmt, setSel, setView }) {
  const [hist, setHist] = useState(undefined);   // undefined=ładowanie, null=brak pliku
  useEffect(() => {
    let ok = true;
    fetch("value_history.json").then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (ok) setHist(j && Array.isArray(j.snapshots) ? j.snapshots : null); })
      .catch(() => { if (ok) setHist(null); });
    return () => { ok = false; };
  }, []);
  const [scope, setScope] = useState("kadra");   // kadra | pula

  const idMap = useMemo(() => {
    const m = {};
    (data.squad || []).forEach((p) => { m[p.id] = { name: p.name, pos: p.pos, lg: "Raków", squad: true }; });
    (data.pool || []).forEach((p) => { if (!m[p.id]) m[p.id] = { name: p.name, pos: p.pos, lg: p.lg, squad: false }; });
    return m;
  }, [data]);

  const snaps = useMemo(() => (hist || []).slice().sort((a, b) => (a.date || "").localeCompare(b.date || "")), [hist]);
  const enough = snaps.length >= 2;
  const first = snaps[0], last = snaps[snaps.length - 1];

  const squadTrend = useMemo(() => {
    const t = snaps.map((s) => {
      let sum = 0; (data.squad || []).forEach((p) => { const v = s.values[p.id]; if (v > 0) sum += v; });
      return { date: s.date, sum: Math.round(sum * 10) / 10 };
    });
    // Ostatni punkt = BIEŻĄCA wartość z data.json, żeby liczba zgadzała się z Dashboardem
    // (migawki w value_history.json bywają o run starsze → stąd rozjazd 30,6 vs 30,7).
    if (t.length) {
      const cur = (data.squad || []).reduce((s, p) => s + (Number(p.mv) > 0 ? Number(p.mv) : 0), 0);
      t[t.length - 1] = { ...t[t.length - 1], sum: Math.round(cur * 10) / 10 };
    }
    return t;
  }, [snaps, data]);

  const changes = useMemo(() => {
    if (!enough) return [];
    const out = [];
    const wantSquad = scope === "kadra";
    Object.keys(last.values).forEach((id) => {
      const meta = idMap[id]; if (!meta) return;
      if (wantSquad && !meta.squad) return;
      if (!wantSquad && meta.squad) return;
      const now = last.values[id]; const base = first.values[id];
      if (!(now > 0) || !(base > 0)) return;
      const delta = Math.round((now - base) * 100) / 100;
      if (delta === 0) return;
      out.push({ id, ...meta, now, base, delta, pct: base ? delta / base : 0 });
    });
    out.sort((a, b) => b.delta - a.delta);
    return out;
  }, [enough, last, first, idMap, scope]);

  const risers = changes.filter((c) => c.delta > 0).slice(0, 10);
  const fallers = changes.filter((c) => c.delta < 0).slice(-10).reverse();
  const jump = (id) => { const p = (data.pool || []).find((x) => x.id === id) || (data.squad || []).find((x) => x.id === id); if (p) { setSel(p); setView("match"); } };

  const Spark = ({ pts, color }) => {
    if (pts.length < 2) return null;
    const w = 260, h = 46, pad = 4;
    const xs = pts.map((_, i) => pad + (i * (w - 2 * pad)) / (pts.length - 1));
    const mn = Math.min(...pts), mx = Math.max(...pts), rng = (mx - mn) || 1;
    const ys = pts.map((v) => h - pad - ((v - mn) / rng) * (h - 2 * pad));
    const dpath = xs.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");
    return (
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ width: "100%", height: 46, display: "block" }}>
        <path d={dpath} fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={xs[xs.length - 1]} cy={ys[ys.length - 1]} r="3.4" fill={C.rcHi} />
      </svg>
    );
  };
  const Row = ({ c }) => (
    <button onClick={() => jump(c.id)} style={{ display: "grid", gridTemplateColumns: "1fr 74px 66px", alignItems: "center", gap: 8, width: "100%",
      background: "transparent", border: "none", borderTop: `1px solid ${C.line}`, padding: "8px 0", cursor: "pointer", textAlign: "left", color: C.bone }}>
      <span style={{ fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        <span style={{ color: C.steel }}>{c.pos}</span> {c.name}{!c.squad && <span style={{ color: C.steel, fontSize: 10.5 }}> · {c.lg}</span>}</span>
      <span className="mono" style={{ fontSize: 12, textAlign: "right", color: c.delta >= 0 ? C.good : C.bad, fontWeight: 600 }}>
        {c.delta >= 0 ? "+" : ""}{fmt(Math.abs(c.delta)).replace("€", c.delta < 0 ? "−€" : "€")}</span>
      <span className="mono" style={{ fontSize: 11, textAlign: "right", color: C.steel }}>{c.base > 0 ? `${c.pct >= 0 ? "+" : ""}${Math.round(c.pct * 100)}%` : ""}</span>
    </button>
  );

  return (
    <div>
      <Lead>Jak zmienia się wartość rynkowa (Transfermarkt) w czasie — trend wartości kadry oraz najwięksi rosnący i spadający między migawkami. Historia zbiera się z każdym odświeżeniem cen. Bez modelu RC.</Lead>

      {hist === undefined ? (
        <div style={{ marginTop: 16, color: C.steel, fontSize: 13 }}>Ładowanie historii…</div>
      ) : !enough ? (
        <div style={{ marginTop: 16, display: "flex", alignItems: "flex-start", gap: 10, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px", fontSize: 13, color: C.steelHi, lineHeight: 1.55, maxWidth: 820 }}>
          <span style={{ color: C.blueHi, fontSize: 15, flexShrink: 0 }}>ℹ</span>
          <span><b style={{ color: C.bone }}>Gromadzimy historię wycen.</b> Mamy {snaps.length} {snaps.length === 1 ? "migawkę" : "migawki"} — trend i ranking zmian pojawią się po kolejnym odświeżeniu cen. Snapshoty dopisuje <span className="mono">scripts/archive_values.py</span> po każdym buildzie danych.</span>
        </div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 12, margin: "16px 0 8px" }}>
            <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 14, padding: "14px 16px" }}>
              <div style={{ fontSize: 12, color: C.steel, fontWeight: 560, marginBottom: 8 }}>Wartość kadry — trend</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span className="disp" style={{ fontSize: 26, color: C.proxy }}>{fmt(squadTrend[squadTrend.length - 1].sum)}</span>
                {(() => { const d = squadTrend[squadTrend.length - 1].sum - squadTrend[0].sum; return <span className="mono" style={{ fontSize: 12.5, color: d >= 0 ? C.good : C.bad, fontWeight: 600 }}>{d >= 0 ? "+" : "−"}{fmt(Math.abs(d))}</span>; })()}
              </div>
              <Spark pts={squadTrend.map((s) => s.sum)} color={C.proxy} />
            </div>
            <Tile label="Rosnący (kadra)" val={changes.filter((c) => c.squad && c.delta > 0).length} color={C.good} />
            <Tile label="Spadający (kadra)" val={changes.filter((c) => c.squad && c.delta < 0).length} color={C.bad} />
            <Tile label="Okno" val={`${snaps.length} migawek`} color={C.blueHi} sub={`${first.date} → ${last.date}`} />
          </div>

          <div style={{ display: "flex", gap: 7, margin: "10px 0 4px" }}>
            {[["kadra", "Kadra"], ["pula", "Cała pula"]].map(([k, l]) => (
              <button key={k} onClick={() => setScope(k)} style={{ background: scope === k ? C.blue : "transparent", color: scope === k ? "#fff" : C.steel,
                border: `1px solid ${scope === k ? C.blue : C.line}`, borderRadius: 8, padding: "5px 12px", fontSize: 12.5, cursor: "pointer", fontWeight: 600 }}>{l}</button>
            ))}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 18, marginTop: 6 }}>
            <div>
              <SectionLabel>Najwięksi rosnący ▲</SectionLabel>
              {risers.length ? risers.map((c) => <Row key={c.id} c={c} />) : <Empty>Brak wzrostów w tym oknie.</Empty>}
            </div>
            <div>
              <SectionLabel>Najwięksi spadający ▼</SectionLabel>
              {fallers.length ? fallers.map((c) => <Row key={c.id} c={c} />) : <Empty>Brak spadków w tym oknie.</Empty>}
            </div>
          </div>
        </>
      )}
      <Note>Wartości z Transfermarkt (przez Scoutastic), zapisywane jako migawki po każdym odświeżeniu. Zmiana liczona między najstarszą a najnowszą migawką w oknie. To śledzenie ceny rynkowej — nie dotyka modelu RC.</Note>
    </div>
  );
}

// ------------------------------- TERMINARZ ----------------------------------
// Czyta public/fixtures.json (lista meczów). Dopasowuje nazwę rywala do drużyn
// z danych (rozmyte), pokazuje herb i przycisk do analizy/rekomendacji pod tego
// rywala. Zawsze dostępny „szybki wybór rywala", nawet bez wypełnionego terminarza.
function _normTeam(s) {
  return String(s || "").toLowerCase()
    .replace(/ł/g, "l").replace(/đ/g, "d")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(rks|ks|mks|gks|ks\.|sa|s\.a\.|fc|sc)\b/g, " ")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
function FixturesView({ data, oppTeam, setOppTeam, setView }) {
  const [fx, setFx] = useState(undefined);
  useEffect(() => {
    let ok = true;
    fetch("fixtures.json").then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (ok) setFx(j || null); })
      .catch(() => { if (ok) setFx(null); });
    return () => { ok = false; };
  }, []);
  const isRakow = (t) => /^\s*rak[oó]w\b/i.test(t || "");
  const teams = useMemo(() => {
    const crests = (data.meta && data.meta.ekstra_crests) || {};
    return Object.keys(crests).filter((t) => t && !isRakow(t)).sort((a, b) => a.localeCompare(b));
  }, [data]);
  const crestOf = (t) => (data.meta && data.meta.ekstra_crests ? data.meta.ekstra_crests[t] : null);
  // Rozmyte dopasowanie nazwy rywala z terminarza do drużyny z danych.
  const matchTeam = useMemo(() => {
    const idx = teams.map((t) => ({ t, toks: new Set(_normTeam(t).split(" ").filter(Boolean)) }));
    return (opp) => {
      const q = _normTeam(opp); if (!q) return null;
      const qt = new Set(q.split(" ").filter(Boolean));
      let best = null, bestScore = 0;
      for (const { t, toks } of idx) {
        let inter = 0; qt.forEach((x) => { if (toks.has(x)) inter++; });
        const score = inter / Math.max(1, Math.min(qt.size, toks.size));
        if (score > bestScore) { bestScore = score; best = t; }
      }
      return bestScore >= 0.5 ? best : null;
    };
  }, [teams]);

  const pickOpp = (team) => { if (team) { setOppTeam(team); setView("opponent"); } };

  const today = new Date().toISOString().slice(0, 10);
  const fixtures = (fx && Array.isArray(fx.fixtures)) ? fx.fixtures.slice() : [];
  const parsed = fixtures.map((m) => ({ ...m, team: matchTeam(m.opp) })).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const upcoming = parsed.filter((m) => !m.date || m.date >= today);
  const past = parsed.filter((m) => m.date && m.date < today).reverse();

  const FxRow = ({ m, next }) => (
    <div style={{ display: "flex", alignItems: "center", gap: 12, background: next ? `${C.blue}12` : C.panel,
      border: `1px solid ${next ? C.blueHi + "55" : C.line}`, borderRadius: 12, padding: "12px 15px" }}>
      <div style={{ minWidth: 96 }}>
        <div className="mono" style={{ fontSize: 12.5, color: C.bone }}>{m.date || "—"}</div>
        <div style={{ fontSize: 10.5, color: C.steel }}>{m.comp || "Ekstraklasa"}</div>
      </div>
      <span className="cond" style={{ fontSize: 10, fontWeight: 700, color: m.home ? C.good : C.steelHi,
        border: `1px solid ${m.home ? C.good + "66" : C.line}`, borderRadius: 5, padding: "2px 7px", flexShrink: 0 }}>{m.home ? "DOM" : "WYJAZD"}</span>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        {m.team && crestOf(m.team) ? <Crest id={crestOf(m.team)} size={22} /> : null}
        <b style={{ fontSize: 14, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.team || m.opp}</b>
        {!m.team && <span style={{ fontSize: 10.5, color: C.warn }}>(brak dopasowania)</span>}
      </div>
      {m.score ? (
        <span className="mono" title="Wynik (Raków : rywal)" style={{ fontSize: 13, fontWeight: 700, flexShrink: 0, padding: "2px 8px", borderRadius: 6,
          color: m.res === "W" ? C.good : m.res === "L" ? C.warn : C.steelHi,
          border: `1px solid ${(m.res === "W" ? C.good : m.res === "L" ? C.warn : C.steel)}55` }}>{m.score}</span>
      ) : null}
      {m.team ? (
        <button onClick={() => pickOpp(m.team)} style={{ flexShrink: 0, background: next ? C.blue : "transparent", color: next ? "#fff" : C.blue,
          border: `1px solid ${C.blue}${next ? "" : "66"}`, borderRadius: 8, padding: "6px 13px", fontSize: 12.5, cursor: "pointer", fontWeight: 600 }}>
          {next ? "Rekomendacje →" : "Analiza →"}
        </button>
      ) : null}
    </div>
  );

  return (
    <div>
      <Lead>Terminarz Rakowa spięty z modułem rekomendacji — klik przy meczu ustawia rywala i przenosi do analizy pod ten skład. Bez terminarza działa „szybki wybór rywala" niżej. Bez modelu RC.</Lead>

      <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "16px 0 6px", flexWrap: "wrap",
        background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "12px 15px" }}>
        <span className="mono" style={{ fontSize: 11, letterSpacing: 1, color: C.steel }}>SZYBKI WYBÓR RYWALA</span>
        <select value={teams.includes(oppTeam) ? oppTeam : ""} onChange={(e) => pickOpp(e.target.value)}
          style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 8, padding: "8px 12px", fontSize: 13, minWidth: 220 }}>
          <option value="">— wybierz drużynę —</option>
          {teams.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <span style={{ fontSize: 12, color: C.steel }}>→ przenosi do analizy i rekomendacji pod skład</span>
      </div>

      {fx === undefined ? (
        <div style={{ marginTop: 16, color: C.steel, fontSize: 13 }}>Ładowanie terminarza…</div>
      ) : upcoming.length ? (
        <>
          <SectionLabel>Najbliższe mecze</SectionLabel>
          <div style={{ display: "grid", gap: 8 }}>
            {upcoming.map((m, i) => <FxRow key={i} m={m} next={i === 0} />)}
          </div>
          {past.length > 0 && (
            <>
              <SectionLabel>Rozegrane</SectionLabel>
              <div style={{ display: "grid", gap: 8, opacity: 0.75 }}>
                {past.slice(0, 6).map((m, i) => <FxRow key={i} m={m} next={false} />)}
              </div>
            </>
          )}
        </>
      ) : (
        <div style={{ marginTop: 16, display: "flex", alignItems: "flex-start", gap: 10, background: C.panel, border: `1px dashed ${C.line2}`, borderRadius: 12, padding: "14px 16px", fontSize: 13, color: C.steelHi, lineHeight: 1.6, maxWidth: 860 }}>
          <span style={{ color: C.blueHi, fontSize: 15, flexShrink: 0 }}>ℹ</span>
          <span><b style={{ color: C.bone }}>Terminarz jest pusty.</b> Uzupełnij <span className="mono">public/fixtures.json</span> — tablica <span className="mono">fixtures</span>, każdy wpis: <span className="mono">{"{ \"date\":\"2026-09-14\", \"opp\":\"Cracovia\", \"home\":true, \"comp\":\"Ekstraklasa\" }"}</span>. Nazwa rywala dopasuje się rozmyta do drużyn z danych (herb dołączy automatycznie). Można podpiąć automat nadpisujący ten plik. Do czasu uzupełnienia korzystaj z „szybkiego wyboru rywala" powyżej.</span>
        </div>
      )}
      <Note>Terminarz czytany z public/fixtures.json. Dopasowanie nazwy rywala do drużyn z danych jest rozmyte (tokeny nazwy); gdy się nie uda, pokazujemy „brak dopasowania" — popraw nazwę w pliku. Ten moduł tylko wybiera rywala do analizy — nie dotyka modelu RC.</Note>
    </div>
  );
}

// ============================ LOGOWANIE (ekran) ============================
function LoginGate({ theme, toggleTheme, onLogin }) {
  const [code, setCode] = useState("");
  const [who, setWho] = useState("");
  const [custom, setCustom] = useState("");
  const [err, setErr] = useState("");
  const submit = (e) => {
    if (e) e.preventDefault();
    const name = who === "__inny__" ? custom.trim() : who;
    if (code !== ACCESS_CODE) { setErr("Nieprawidłowe hasło."); return; }
    if (!name) { setErr("Wybierz lub wpisz swoje nazwisko."); return; }
    onLogin(name);
  };
  return (
    <div style={{ minHeight: "100vh", background: C.ink, color: C.bone, display: "grid", placeItems: "center", padding: 20,
      fontFamily: "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',system-ui,sans-serif",
      colorScheme: theme === "dark" ? "dark" : "light" }}>
      <div className="noprint" style={{ position: "fixed", top: 18, right: 20 }}>
        <ThemeToggle theme={theme} onToggle={toggleTheme} />
      </div>
      <form onSubmit={submit} style={{ width: "100%", maxWidth: 380, background: C.panel, border: `1px solid ${C.line}`,
        borderRadius: 20, padding: "30px 28px", boxShadow: "0 1px 3px rgba(20,20,50,.06),0 24px 60px -24px rgba(20,30,80,.35)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 6 }}>
          <img src="/logo-rakow.webp" alt="Raków" style={{ width: 38, height: 45, objectFit: "contain" }} />
          <div>
            <div className="disp" style={{ fontSize: 22, fontWeight: 640, lineHeight: 1 }}>Raków Scout</div>
            <div style={{ fontSize: 12.5, color: C.steel, marginTop: 3 }}>Logowanie</div>
          </div>
        </div>
        <div style={{ fontSize: 12.5, color: C.steelHi, margin: "14px 0 18px", lineHeight: 1.5 }}>
          Wpisz hasło dostępu i wybierz swoje nazwisko — będzie podpisywać Twoje oceny.
        </div>
        <label style={{ display: "block", fontSize: 12, color: C.steel, marginBottom: 6, fontWeight: 600 }}>Hasło</label>
        <input type="password" value={code} onChange={(e) => { setCode(e.target.value); setErr(""); }} autoFocus
          style={{ width: "100%", background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 11,
            padding: "11px 13px", fontSize: 14, marginBottom: 16, fontFamily: "inherit" }} />
        <label style={{ display: "block", fontSize: 12, color: C.steel, marginBottom: 6, fontWeight: 600 }}>Kto ocenia</label>
        <select value={who} onChange={(e) => { setWho(e.target.value); setErr(""); }}
          style={{ width: "100%", background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 11,
            padding: "11px 13px", fontSize: 14, marginBottom: who === "__inny__" ? 10 : 18 }}>
          <option value="">— wybierz —</option>
          {STAFF.map((s) => <option key={s} value={s}>{s}</option>)}
          <option value="__inny__">Inny (wpisz)…</option>
        </select>
        {who === "__inny__" && (
          <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Imię i nazwisko"
            style={{ width: "100%", background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 11,
              padding: "11px 13px", fontSize: 14, marginBottom: 18, fontFamily: "inherit" }} />
        )}
        {err && <div style={{ fontSize: 12.5, color: C.bad, marginBottom: 12 }}>{err}</div>}
        <button type="submit" style={{ width: "100%", background: C.blue, color: "#fff", border: "none", borderRadius: 12,
          padding: "12px", fontSize: 15, fontWeight: 600, cursor: "pointer" }}>Wejdź</button>
        <div style={{ fontSize: 11, color: C.steel, marginTop: 14, lineHeight: 1.5 }}>
          Hasło to miękka bramka wejścia (identyfikacja ocen). Realną ochronę danych ustawia się na poziomie Netlify.
        </div>
      </form>
    </div>
  );
}

// ============================ OCENA TRENERA ============================
// Trener ocenia skład NA ŚLEPO (bez RC), w kilku wymiarach. Zapis lokalny per
// oceniający + eksport CSV do zebrania „danych wjazdowych" do walidacji RC.
function EvalView({ data, evaluator }) {
  const loadAll = () => { try { return JSON.parse(localStorage.getItem(EVAL_KEY) || "{}") || {}; } catch { return {}; } };
  const [store, setStore] = useState(loadAll);
  const mine = store[evaluator] || {};
  const persist = (nextMine) => {
    const all = { ...store, [evaluator]: nextMine };
    setStore(all); try { localStorage.setItem(EVAL_KEY, JSON.stringify(all)); } catch {}
  };
  const setField = (pid, field, val) => {
    const cur = mine[pid] || {};
    persist({ ...mine, [pid]: { ...cur, [field]: val, ts: Date.now() } });
  };
  const clampNum = (v) => { if (v === "" || v == null) return ""; const n = Math.max(0, Math.min(100, Math.round(Number(v)))); return Number.isFinite(n) ? n : ""; };

  const squad = data.squad || [];
  const byLine = { Bramka: [], Obrona: [], Pomoc: [], Atak: [] };
  squad.forEach((p) => { (byLine[p.line || lineOfPos(p.pos)] || byLine.Pomoc).push(p); });
  const order = ["Bramka", "Obrona", "Pomoc", "Atak"];
  const done = squad.filter((p) => { const e = mine[p.id]; return e && (e.lvl === 0 || e.lvl); }).length;
  const pct = squad.length ? Math.round((done / squad.length) * 100) : 0;

  const exportCsv = () => {
    const date = new Date().toISOString().slice(0, 10);
    const rows = [["Trener", "Data", "Zawodnik", "Pozycja", "Rola", "Wiek", "Obecny poziom", "Potencjał", "Pewność (1-5)", "Notatka"]];
    squad.forEach((p) => {
      const e = mine[p.id] || {};
      if (e.lvl === "" || e.lvl == null) return;   // tylko ocenieni
      rows.push([evaluator, date, p.name, p.pos, roleName(p) || "", p.age || "", e.lvl, e.pot ?? "", e.conf ?? "", (e.note || "").replace(/\n/g, " ")]);
    });
    downloadCSV(`oceny-${evaluator.replace(/\s+/g, "_")}-${date}.csv`, rows);
  };
  const resetMine = () => { if (window.confirm("Wyczyścić WSZYSTKIE Twoje oceny?")) persist({}); };

  const numInput = (pid, field, ph) => {
    const e = mine[pid] || {};
    return (
      <input type="number" min={0} max={100} inputMode="numeric" placeholder={ph}
        value={e[field] === 0 ? 0 : (e[field] || "")}
        onChange={(ev) => setField(pid, field, clampNum(ev.target.value))}
        style={{ width: "100%", background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 8,
          padding: "7px 9px", fontSize: 14, fontFamily: "inherit", textAlign: "center" }} />
    );
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <Lead>Oceniasz jako <b style={{ color: C.bone }}>{evaluator}</b>. Oceń zawodników <b style={{ color: C.bone }}>na ślepo</b> — celowo bez liczby RC, żeby model nie sugerował oceny. Zapis jest automatyczny (lokalnie w przeglądarce); na koniec <b style={{ color: C.bone }}>wyeksportuj CSV</b> i odeślij.</Lead>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={resetMine} className="noprint" style={{ background: "transparent", color: C.steel, border: `1px solid ${C.line}`, borderRadius: 9, padding: "8px 12px", fontSize: 12.5, cursor: "pointer" }}>Wyczyść</button>
          <CsvBtn onClick={exportCsv} label="Eksport ocen (CSV)" />
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "16px 0 6px", maxWidth: 620 }}>
        <div style={{ flex: 1, height: 9, background: C.panelHi, borderRadius: 5, overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: `linear-gradient(90deg, ${C.rcMid}, ${C.rcHi})`, borderRadius: 5 }} />
        </div>
        <span className="mono" style={{ fontSize: 12.5, color: C.steelHi }}>{done}/{squad.length} ocenionych</span>
      </div>

      <div style={{ fontSize: 11.5, color: C.steel, marginBottom: 6 }}>
        Skala „obecny poziom”: 85–100 klasa TOP · 70–84 pewny starter · 55–69 rotacja · 40–54 zaplecze · 0–39 poniżej I zespołu. Pewność 1 (niska) – 5 (wysoka).
      </div>

      {order.map((line) => byLine[line].length > 0 && (
        <div key={line} style={{ marginTop: 6 }}>
          <SectionLabel>{line} · {byLine[line].length}</SectionLabel>
          <div className="hscroll"><div style={{ minWidth: 720, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, overflow: "hidden" }}>
            <div className="cond" style={{ display: "grid", gridTemplateColumns: "1.4fr 92px 92px 128px 1.5fr", gap: 12,
              padding: "10px 16px", background: C.panel2, borderBottom: `1px solid ${C.line}`, fontSize: 11, letterSpacing: ".04em", color: C.steel, fontWeight: 640 }}>
              <div>Zawodnik</div><div style={{ textAlign: "center" }}>Poziom</div><div style={{ textAlign: "center" }}>Potencjał</div><div style={{ textAlign: "center" }}>Pewność</div><div>Notatka</div>
            </div>
            {byLine[line].map((p) => {
              const e = mine[p.id] || {};
              return (
                <div key={p.id} style={{ display: "grid", gridTemplateColumns: "1.4fr 92px 92px 128px 1.5fr", gap: 12, alignItems: "center",
                  padding: "10px 16px", borderTop: `1px solid ${C.line}` }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span className="cond" style={{ fontSize: 11, fontWeight: 640, color: "#fff", background: C.blue, borderRadius: 6, padding: "2px 8px", flexShrink: 0 }}>{p.pos}</span>
                    <span style={{ fontWeight: 560, fontSize: 14.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.name}</span>
                  </div>
                  {numInput(p.id, "lvl", "0–100")}
                  {numInput(p.id, "pot", "0–100")}
                  <div style={{ display: "flex", gap: 3, justifyContent: "center" }}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} onClick={() => setField(p.id, "conf", e.conf === n ? "" : n)} title={`Pewność ${n}`}
                        style={{ width: 20, height: 24, borderRadius: 6, cursor: "pointer", fontSize: 11.5, fontWeight: 600,
                          border: `1px solid ${e.conf === n ? C.blue : C.line}`, background: e.conf === n ? C.blue : "transparent",
                          color: e.conf === n ? "#fff" : C.steel }}>{n}</button>
                    ))}
                  </div>
                  <input value={e.note || ""} onChange={(ev) => setField(p.id, "note", ev.target.value)} placeholder="opcjonalnie…"
                    style={{ width: "100%", background: C.panel2, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 8,
                      padding: "7px 9px", fontSize: 13, fontFamily: "inherit" }} />
                </div>
              );
            })}
          </div></div>
        </div>
      ))}
      <Note>Oceny zapisują się lokalnie w Twojej przeglądarce (klucz {EVAL_KEY}) — nie synchronizują się między osobami. Żeby trafiły do wspólnej bazy walidacyjnej, wyeksportuj CSV i odeślij. Ocena jest „na ślepo” (bez RC) celowo — dzięki temu zestawienie ocen z RC jest uczciwym testem modelu.</Note>
    </div>
  );
}

// ============================ IKONY NAWIGACJI ============================
// Jedna ikona (stroke, dziedziczy currentColor) na pozycję menu. 17x17.
// ANALIZA PROBLEMÓW ZESPOŁU — łączy wynik ostatnich meczów (bramki za/przeciw, forma,
// trend) z profilem stylu/jakości kadry vs Ekstraklasa (agregacja per linia, minuto-ważona),
// i wskazuje główne słabości w ataku i obronie. Wszystko z danych, które już mamy
// (recent + squad.profile_pos + style_labels). Nie dotyka RC.
const _DEF_RE = /obron|przechwyt|odbior|odbiór|powietrz|wybici|blok|odzysk|pressing|interwencj|gsaa/i;
const _ATT_RE = /xg|xa|gol|strza|wykończ|wykoncz|pole karn|asyst|drybling|kluczow|xgchain|xgbuildup|wymuszone|do przodu|progresj|tercji ataku|dośrodk|dosrodk|łamiąc|prostopadł|za plecy/i;
function _phaseOf(label) {
  if (_DEF_RE.test(label)) return "def";   // obrona najpierw (np. „Bloki strzałów")
  if (_ATT_RE.test(label)) return "att";
  return null;                              // neutralne (wolumen podań, fizyka) — pomijamy
}

// z-score → przybliżony percentyl 0-100 (dystrybuanta normalna, aproksymacja A&S 7.1.26).
function _erf(x) {
  const s = x < 0 ? -1 : 1; x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
const _zPct = (z) => Math.max(0, Math.min(100, Math.round(50 * (1 + _erf(z / Math.SQRT2)))));

// Słownik wskazówek treningowych: atrybut profilu (słowo-klucz w etykiecie) → konkretna praca.
const _CUE_MAP = [
  [/wykończ/i, "trening wykończenia i jakości ostatniego podania"],
  [/pressing/i, "koordynacja pressingu i wyzwalaczy (kiedy atakujemy piłkę)"],
  [/odzysk/i, "reakcja po stracie — gegenpressing w pierwszych 5 sekundach"],
  [/odbior|odbiór|przechwyt/i, "timing wejścia w pojedynek i ustawianie ciała"],
  [/powietrz/i, "gra głową: ustawianie, timing wyskoku, pojedynki powietrzne"],
  [/blok/i, "blokowanie strzałów i ustawianie w polu karnym"],
  [/wybici/i, "czystość wybicia i wyprowadzenie piłki po nim"],
  [/do przodu|progresj|tercji ataku/i, "odważne podanie do przodu, łamanie linii rywala"],
  [/celno/i, "dokładność podań pod presją i szybkość decyzji"],
  [/drybling/i, "pojedynki 1v1 i eliminacja rywala dryblingiem"],
  [/xa|kluczow|pole karn|asyst/i, "kreowanie: podania kluczowe i dogranie w pole karne"],
  [/xg|gol|strza|wykoncz/i, "pozycjonowanie w polu karnym i finalizacja"],
  [/xgchain|xgbuildup|udział w akcjach/i, "udział w rozegraniu i łączenie gry"],
  [/prowadzen/i, "prowadzenie piłki z progresją na połowę rywala"],
  [/dystans|intensywn|sprint|prędkość/i, "wytrzymałość biegowa i powtarzalność sprintów"],
  [/wymuszone/i, "gra ciałem, utrzymanie piłki i prowokowanie fauli"],
  [/gsaa|obron|interwencj/i, "pozycjonowanie bramkarza i interwencje w polu karnym"],
  [/długie|dystrybucj|podania/i, "jakość wyprowadzenia i dystrybucji piłki"],
];
const _cue = (label) => { for (const [re, c] of _CUE_MAP) if (re.test(label)) return c; return "praca indywidualna nad tym elementem"; };

// Ujednolicenie nazwisk: źródła meczowe/pula bywają dłuższe niż kanon ze składu
// (np. "Mohamed Lamine Diaby Fadiga" → "Lamine Diaby-Fadiga").
function _nameToks(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/gi, "l")
    .toLowerCase().replace(/[-.]/g, " ").split(/\s+/).filter(Boolean);
}
function makeCanonName(squad) {
  const idx = (squad || []).map((p) => ({ name: p.name, toks: new Set(_nameToks(p.name)) }));
  return (name) => {
    const t = _nameToks(name); if (!t.length) return name;
    let best = null, bestC = 0;
    for (const e of idx) {
      let c = 0; for (const x of t) if (e.toks.has(x)) c++;
      const subset = c === t.length || c === e.toks.size;   // jeden zbiór zawiera się w drugim
      if (c >= 2 && (subset || c > bestC) && c > bestC) { best = e.name; bestC = c; }
    }
    return best || name;
  };
}

// Lekki wykres liniowy (inline SVG, 1–2 serie) — trend w czasie. Reaguje na motyw przez C.
function TrendChart({ series, xLabels, height = 190, yStep = 1, yMin = 0, baseline0 = true }) {
  const [hover, setHover] = useState(null);
  const N = xLabels.length;
  if (!N || !series.length) return <Empty>Za mało danych do wykresu.</Empty>;
  const W = 640, padL = 30, padR = 54, padT = 16, padB = 22;
  const allV = series.flatMap((s) => s.values.filter((v) => typeof v === "number"));
  const rawMax = allV.length ? Math.max(...allV) : 1;
  const lo = baseline0 ? Math.min(yMin, ...allV, 0) : Math.min(...allV);
  const hi = Math.ceil((rawMax + yStep * 0.4) / yStep) * yStep || 1;
  const span = hi - lo || 1;
  const xAt = (i) => padL + (N === 1 ? 0 : (i * (W - padL - padR)) / (N - 1));
  const yAt = (v) => padT + (1 - (v - lo) / span) * (height - padT - padB);
  const ticks = []; for (let t = lo; t <= hi + 1e-9; t += yStep) ticks.push(t);
  return (
    <div style={{ position: "relative", width: "100%" }}
      onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${height}`} width="100%" style={{ display: "block", overflow: "visible" }} aria-hidden="true">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={yAt(t)} y2={yAt(t)} stroke={C.line} strokeWidth="1" />
            <text x={padL - 6} y={yAt(t) + 3} textAnchor="end" fontSize="9.5" fill={C.steel}>{Number.isInteger(t) ? t : t.toFixed(1)}</text>
          </g>
        ))}
        {series.map((s) => {
          const pts = s.values.map((v, i) => (typeof v === "number" ? `${xAt(i)},${yAt(v)}` : null)).filter(Boolean).join(" ");
          const last = s.values.length - 1;
          return (
            <g key={s.name}>
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth="2.2"
                strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dash ? "5 4" : "none"} />
              {s.values.map((v, i) => typeof v === "number" ? (
                <circle key={i} cx={xAt(i)} cy={yAt(v)} r={hover === i ? 4 : 2.6} fill={C.panel} stroke={s.color} strokeWidth="2" />
              ) : null)}
              {typeof s.values[last] === "number" && (
                <text x={xAt(last) + 7} y={yAt(s.values[last]) + 3.5} fontSize="10.5" fontWeight="700" fill={s.color}>{s.name}</text>
              )}
            </g>
          );
        })}
        {hover != null && <line x1={xAt(hover)} x2={xAt(hover)} y1={padT} y2={height - padB} stroke={C.steel} strokeWidth="1" strokeDasharray="3 3" />}
        {[0, Math.floor((N - 1) / 2), N - 1].filter((v, i, a) => a.indexOf(v) === i && v >= 0).map((i) => (
          <text key={i} x={xAt(i)} y={height - 7} textAnchor="middle" fontSize="9" fill={C.steel}>{xLabels[i]}</text>
        ))}
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex" }}>
        {xLabels.map((_, i) => (
          <div key={i} style={{ flex: 1, cursor: "default" }} onMouseEnter={() => setHover(i)} />
        ))}
      </div>
      {hover != null && (
        <div style={{ position: "absolute", top: 4, left: `${(xAt(hover) / W) * 100}%`, transform: "translateX(-50%)",
          background: C.panelHi, border: `1px solid ${C.line}`, borderRadius: 8, padding: "5px 9px", pointerEvents: "none",
          fontSize: 11, color: C.bone, whiteSpace: "nowrap", boxShadow: "0 4px 14px -6px rgba(10,20,50,.4)", zIndex: 2 }}>
          <div style={{ color: C.steelHi, fontSize: 10, marginBottom: 2 }}>{xLabels[hover]}</div>
          {series.map((s) => (
            <div key={s.name} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 9, height: 2.5, background: s.color, borderRadius: 2, flexShrink: 0 }} />
              {s.name}: <b className="mono">{typeof s.values[hover] === "number" ? s.values[hover].toFixed(s.int ? 0 : 2) : "—"}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function ChartLegend({ series }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 14, margin: "2px 0 8px" }}>
      {series.map((s) => (
        <span key={s.name} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: C.steelHi }}>
          <span style={{ width: 16, height: 0, borderTop: `2.5px ${s.dash ? "dashed" : "solid"} ${s.color}` }} />{s.name}
        </span>
      ))}
    </div>
  );
}

function ProblemsView({ data }) {
  const squad = data.squad || [];
  const canon = makeCanonName(squad);
  const labs = (data.meta && data.meta.style_labels) || {};
  const recent = data.recent || {};
  const team = recent.team || {};
  const sumK = (arr, k) => arr.reduce((s, m) => s + (Number(m[k]) || 0), 0);

  // Okno „ostatnich meczów" (liga + puchary) — do formy i statystyk zawodników.
  const winMatches = (recent.matches || []).slice()
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  const winN = winMatches.length;
  const winGf = typeof team.gf === "number" ? team.gf : sumK(winMatches, "gf");
  const winGa = typeof team.ga === "number" ? team.ga : sumK(winMatches, "ga");
  const winForm = team.form || "";

  // Pełny sezon Ekstraklasy (wszystkie kolejki) — bilans bramkowy headline.
  // Fallback do okna, jeśli pipeline nie dostarczył league_season (np. ścieżka StatsBomb).
  const ls = recent.league_season || null;
  const seasonMatches = ls && Array.isArray(ls.matches)
    ? ls.matches.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")))
    : winMatches;
  const isSeason = !!(ls && seasonMatches.length);
  const n = isSeason ? (ls.rounds || seasonMatches.length) : winN;
  const gf = isSeason ? ls.gf : winGf;
  const ga = isSeason ? ls.ga : winGa;
  const pts = isSeason ? ls.points : (typeof team.points === "number" ? team.points : null);
  const form = isSeason ? (ls.form || "") : winForm;
  const scopeLabel = isSeason ? "Ekstraklasa — sezon" : "Ostatnie mecze";
  const gfpm = n ? gf / n : null, gapm = n ? ga / n : null;

  // Trend: ostatnie 5 vs wcześniejsze kolejki (w ramach tego samego źródła).
  const trN = seasonMatches.length;
  const last5 = seasonMatches.slice(-5), prev = seasonMatches.slice(0, Math.max(0, trN - 5));
  const pmd = (arr, k) => (arr.length ? sumK(arr, k) / arr.length : null);
  const gfTrend = (pmd(last5, "gf") != null && pmd(prev, "gf") != null && prev.length) ? pmd(last5, "gf") - pmd(prev, "gf") : null;
  const gaTrend = (pmd(last5, "ga") != null && pmd(prev, "ga") != null && prev.length) ? pmd(last5, "ga") - pmd(prev, "ga") : null;

  // Agregacja z-score per linia (minuto-ważona), tylko zawodnicy z realnym profilem.
  const lineAgg = {};
  Object.keys(labs).forEach((line) => {
    const L = labs[line] || []; const d = L.length;
    const sz = new Array(d).fill(0), w = new Array(d).fill(0);
    squad.filter((p) => styleKey(p) === line && !p.rc_estimated && Array.isArray(p.profile_pos) && p.profile_pos.length === d)
      .forEach((p) => {
        const mw = Math.max(1, Number(p.minutes_total) || 0);
        p.profile_pos.forEach((z, i) => { if (typeof z === "number") { sz[i] += z * mw; w[i] += mw; } });
      });
    lineAgg[line] = L.map((label, i) => ({ label, line, z: w[i] ? sz[i] / w[i] : null }));
  });
  const LINE_SHORT = { Bramka: "bramka", Obrona: "obrona", Pomoc: "pomoc", Atak: "atak" };
  const pool = [];
  Object.values(lineAgg).forEach((arr) => arr.forEach((a) => {
    if (a.z == null) return; const ph = _phaseOf(a.label); if (ph) pool.push({ ...a, ph });
  }));
  // problemy = najbardziej poniżej średniej ligi (z<0); mocne strony = najwyżej (z>0)
  const attProblems = pool.filter((a) => a.ph === "att" && a.z < -0.1).sort((a, b) => a.z - b.z).slice(0, 6);
  const defProblems = pool.filter((a) => a.ph === "def" && a.z < -0.1).sort((a, b) => a.z - b.z).slice(0, 6);
  const attStrong = pool.filter((a) => a.ph === "att" && a.z > 0.3).sort((a, b) => b.z - a.z).slice(0, 3);
  const defStrong = pool.filter((a) => a.ph === "def" && a.z > 0.3).sort((a, b) => b.z - a.z).slice(0, 3);

  // Najsłabsze role wg RC (realne) — kontekst do problemów.
  const realRC = squad.filter((p) => !p.rc_estimated && typeof p.rc === "number");
  const weakRoles = (() => {
    const by = {}; realRC.forEach((p) => { const r = roleKey(p); (by[r] = by[r] || []).push(p.rc); });
    return Object.entries(by).map(([r, xs]) => ({ r, label: ROLE_LABEL[r] || r, avg: xs.reduce((s, x) => s + x, 0) / xs.length, n: xs.length }))
      .sort((a, b) => a.avg - b.avg);
  })();

  // Strzelcy/kreatorzy z ostatnich meczów (nazwiska ujednolicone do kanonu ze składu).
  const rpl = (recent.players || []).map((p) => ({ ...p, name: canon(p.name), ga: (p.stats && (Number(p.stats.goals) || 0) + (Number(p.stats.assists) || 0)) || 0 }))
    .filter((p) => p.ga > 0).sort((a, b) => b.ga - a.ga).slice(0, 6);
  const recentContribNames = new Set(rpl.slice(0, 3).map((p) => p.name));

  // --- Intuicyjne wskaźniki fazowe: średni z-score składowych → percentyl vs Ekstraklasa ---
  const gaugeZ = (specs) => {
    const zs = [], seen = new Set();
    specs.forEach(([line, re]) => (LEGACY_LINE_GROUPS[line] || [line]).forEach((g) => (lineAgg[g] || []).forEach((a) => {
      const k = `${g}|${a.label}`;
      if (a.z != null && re.test(a.label) && !seen.has(k)) { seen.add(k); zs.push(a.z); }
    })));
    return zs.length ? zs.reduce((s, x) => s + x, 0) / zs.length : null;
  };
  const defGauges = [
    { name: "Zaangażowanie: pressing i odzyski", z: gaugeZ([["Obrona", /pressing|odzysk/i]]) },
    { name: "Udaremnianie podań / skuteczność odbioru", z: gaugeZ([["Obrona", /odbior|odbiór|przechwyt/i]]) },
    { name: "Krycie: pojedynki powietrzne, bloki", z: gaugeZ([["Obrona", /powietrz|blok/i]]) },
  ].filter((g) => g.z != null);
  const attGauges = [
    { name: "Kreatywność: xA, podania kluczowe, w pole karne", z: gaugeZ([["Pomoc", /xa|kluczow|pole karn/i], ["Atak", /xa|kluczow|pole karn/i]]) },
    { name: "Agresywność: drybling, pressing, wymuszone faule", z: gaugeZ([["Pomoc", /drybling|pressing|wymuszone/i], ["Atak", /drybling|wymuszone/i]]) },
    { name: "Skuteczność podań", z: gaugeZ([["Pomoc", /celno/i]]) },
    { name: "Panowanie nad środkiem: xGChain/Buildup, progresja", z: gaugeZ([["Pomoc", /xgchain|xgbuildup|progresj|prowadzen/i]]) },
  ].filter((g) => g.z != null);

  // --- Najbardziej problematyczni zawodnicy per faza (realny profil, ≥600 min — próg podniesiony na prośbę sztabu) ---
  const playerPhaseZ = (p, phase) => {
    const L = labs[styleKey(p)]; if (!Array.isArray(p.profile_pos) || !L || p.profile_pos.length !== L.length) return null;
    const zs = []; p.profile_pos.forEach((z, i) => { if (typeof z === "number" && _phaseOf(L[i]) === phase) zs.push(z); });
    return zs.length ? zs.reduce((s, x) => s + x, 0) / zs.length : null;
  };
  const problemPlayers = (phase, roles) => squad
    .filter((p) => !p.rc_estimated && Array.isArray(p.profile_pos) && roles.has(roleKey(p)) && (Number(p.minutes_total) || 0) >= 600)
    .map((p) => ({ p, z: playerPhaseZ(p, phase) }))
    .filter((x) => x.z != null).sort((a, b) => a.z - b.z).slice(0, 3)
    .map((x) => {
      const L = labs[styleKey(x.p)]; let worst = null;
      x.p.profile_pos.forEach((z, i) => { if (typeof z === "number" && _phaseOf(L[i]) === phase && (worst == null || z < worst.z)) worst = { label: L[i], z }; });
      return { ...x, worst };
    });
  const attBadPlayers = problemPlayers("att", new Set(["10-9", "Skrzydłowy", "Boczny"]));
  const defBadPlayers = problemPlayers("def", new Set(["Bramka", "ŚO", "6-8", "Skrzydłowy", "Boczny"]));

  // --- Inne intuicyjne słabości (cała drużyna, poza wskaźnikami fazowymi) — tylko te poniżej średniej ligi ---
  const extraGauges = [
    { name: "Finalizacja: marnowanie sytuacji", hint: "Skuteczność wykończenia, gole bez karnych, strzały na kontakt — ile z okazji zamienia się w gole.", z: gaugeZ([["Atak", /wykończ|gole|strzały na kontakt/i]]) },
    { name: "Intensywność biegowa obrony i pomocy", hint: "Dystans, sprinty i prędkość w dwóch pierwszych liniach — ile zespół „przejeżdża” bez piłki.", z: gaugeZ([["Obrona", /dystans|intensywn|sprint/i], ["Pomoc", /dystans|intensywn|sprint/i]]) },
    { name: "Pressing i wysoki odbiór (obrona + pomoc)", hint: "Liczba akcji pressingowych i odzysków w defensywie i środku pola.", z: gaugeZ([["Obrona", /pressing|odzysk/i], ["Pomoc", /pressing|odzysk/i]]) },
    { name: "Gra w powietrzu w ataku", hint: "Pojedynki powietrzne i ich skuteczność u napastników — gra na dośrodkowaniach.", z: gaugeZ([["Atak", /powietrz/i]]) },
    { name: "Wyprowadzenie piłki do przodu z obrony", hint: "Podania do przodu zakładane przez obrońców — rozbijanie pressingu podaniem.", z: gaugeZ([["Obrona", /podania do przodu/i]]) },
    { name: "Prowokowanie fauli / gra ciałem w ataku", hint: "Wymuszone faule przez napastników — wywalczanie stałych fragmentów.", z: gaugeZ([["Atak", /wymuszone/i]]) },
  ].filter((g) => g.z != null && _zPct(g.z) < 50).sort((a, b) => a.z - b.z);

  // --- Komentarz opisowy: automatyczna narracja syntezująca policzone wskaźniki w prozę ---
  const _joinPl = (arr) => (arr.length <= 1 ? (arr[0] || "") : arr.slice(0, -1).join(", ") + " i " + arr[arr.length - 1]);
  const _gLow = (gauges) => gauges.filter((g) => _zPct(g.z) < 45).sort((a, b) => a.z - b.z);
  const _gHigh = (gauges) => gauges.filter((g) => _zPct(g.z) >= 55).sort((a, b) => b.z - a.z);
  const _gName = (g) => `${g.name.split(":")[0].trim().toLowerCase()} (${_zPct(g.z)}%)`;
  const _f2 = (x) => (x == null ? "—" : x.toFixed(2));
  const narrative = (() => {
    if (!n && !pool.length) return [];
    const paras = [];
    // 1) Obraz ogólny — bilans, forma, trend
    const rec = isSeason
      ? { w: ls.w, d: ls.d, l: ls.l }
      : seasonMatches.reduce((o, m) => {
          const f = Number(m.gf), a = Number(m.ga);
          if (Number.isFinite(f) && Number.isFinite(a)) { if (f > a) o.w++; else if (f === a) o.d++; else o.l++; }
          return o;
        }, { w: 0, d: 0, l: 0 });
    const scopeTxt = isSeason ? `W ${n} kolejkach Ekstraklasy` : `W ostatnich ${n} meczach`;
    let head = n
      ? `${scopeTxt} Raków ma bilans ${rec.w}-${rec.d}-${rec.l} (forma ${form || "—"}, od najstarszej kolejki): strzela ${_f2(gfpm)} i traci ${_f2(gapm)} gola na mecz (${gf}:${ga}).`
      : "Brak danych wynikowych — diagnoza opiera się wyłącznie na profilu kadry względem Ekstraklasy.";
    if (isSeason && winN) head += ` Dla porównania ostatnie ${winN} meczów (z pucharami): forma ${winForm || "—"}, bilans ${winGf}:${winGa}.`;
    const tr = [];
    if (gfTrend != null && Math.abs(gfTrend) >= 0.3) tr.push(gfTrend > 0 ? "ofensywa w ostatnich 5 meczach przyspieszyła" : "ofensywa wyhamowała");
    if (gaTrend != null && Math.abs(gaTrend) >= 0.3) tr.push(gaTrend < 0 ? "obrona złapała równowagę (mniej traconych)" : "obrona zaczęła tracić więcej");
    if (tr.length) head += ` Tendencja: ${_joinPl(tr)}.`;
    paras.push({ t: "Obraz ogólny", c: C.steelHi, body: head });

    // 2) Atak
    {
      const bits = [], low = _gLow(attGauges), high = _gHigh(attGauges);
      if (low.length) bits.push(`najniżej wypada ${_joinPl(low.map(_gName))} — poniżej średniej ligi`);
      if (attProblems.length) bits.push(`w profilu najmocniej ciągną w dół: ${_joinPl(attProblems.slice(0, 2).map((a) => a.label.toLowerCase()))}`);
      // „Obniżają profil" liczy styl (vs liga), NIE bramki — więc wyłączamy aktualnych strzelców,
      // żeby ten sam zawodnik nie był naraz problemem i motorem ofensywy.
      const attBadNoScorers = attBadPlayers.filter((x) => !recentContribNames.has(x.p.name));
      if (attBadNoScorers.length) bits.push(`słaby profil stylu ofensywnego (mimo bramek zespołu) mają zwłaszcza ${_joinPl(attBadNoScorers.slice(0, 2).map((x) => x.p.name))}`);
      let body = bits.length
        ? `W fazie ataku ${bits.join("; ")}.`
        : "W fazie ataku kadra nie wykazuje wyraźnych luk profilowych względem Ekstraklasy.";
      if (high.length) body += ` Mocną stroną pozostaje ${_joinPl(high.map(_gName))}.`;
      else if (attStrong.length) body += ` Atutem jest ${_joinPl(attStrong.slice(0, 2).map((a) => a.label.toLowerCase()))}.`;
      if (rpl.length) body += ` Ofensywę w ostatnich meczach napędzają głównie ${_joinPl(rpl.slice(0, 2).map((p) => p.name))}.`;
      body += " (Profil = styl gry vs liga; strzelcy mogą mieć niższy profil, a i tak zdobywać bramki.)";
      paras.push({ t: "⚔ Atak", c: C.good, body });
    }

    // 3) Obrona
    {
      const bits = [], low = _gLow(defGauges), high = _gHigh(defGauges);
      if (low.length) bits.push(`najsłabiej wypada ${_joinPl(low.map(_gName))}`);
      if (defProblems.length) bits.push(`w profilu obronnym pod średnią ligi są: ${_joinPl(defProblems.slice(0, 2).map((a) => a.label.toLowerCase()))}`);
      if (defBadPlayers.length) bits.push(`indywidualnie najwięcej odejmują ${_joinPl(defBadPlayers.slice(0, 2).map((x) => x.p.name))}`);
      let body = bits.length
        ? `W fazie obrony ${bits.join("; ")}.`
        : "W fazie obrony kadra trzyma poziom Ekstraklasy — bez wyraźnych słabości profilowych.";
      if (high.length) body += ` Lepiej wygląda ${_joinPl(high.map(_gName))}.`;
      else if (defStrong.length) body += ` Atutem jest ${_joinPl(defStrong.slice(0, 2).map((a) => a.label.toLowerCase()))}.`;
      if (weakRoles.length) { const wr = weakRoles[0]; body += ` Najsłabszym ogniwem wg RC pozostaje formacja „${wr.label}" (śr. ${Math.round(wr.avg)}).`; }
      paras.push({ t: "🛡 Obrona", c: C.bad, body });
    }

    // 4) Inne intuicyjne słabości (przekrojowe, poza podziałem na fazy)
    if (extraGauges.length) {
      const top = extraGauges.slice(0, 3).map((g) => `${g.name.split(":")[0].split("(")[0].trim().toLowerCase()} (${_zPct(g.z)}%)`);
      let body = `Poza samym podziałem na fazy, w intuicyjnych statystykach Raków najbardziej odstaje od Ekstraklasy w: ${_joinPl(top)}.`;
      if (extraGauges.length > 3) body += ` Pełne zestawienie (${extraGauges.length} wskaźników) niżej.`;
      paras.push({ t: "Inne słabe punkty", c: C.warn, body });
    }
    return paras;
  })();

  if (!recent.available && !Object.keys(lineAgg).length) {
    return <Empty>Brak danych ostatnich meczów i profilu kadry — moduł pojawi się po najbliższym odświeżeniu.</Empty>;
  }

  const fmt2 = (x) => (x == null ? "—" : x.toFixed(2));
  const sdLabel = (z) => `${z > 0 ? "+" : ""}${z.toFixed(1)} SD`;
  const maxAbs = Math.max(0.6, ...[...attProblems, ...defProblems].map((a) => Math.abs(a.z)));

  const Problem = ({ a }) => (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 72px", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: `1px solid ${C.line}` }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12.5, color: C.bone, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: attrTitle(a.label) ? "help" : undefined }} title={attrTitle(a.label)}>{a.label}</div>
        <div style={{ fontSize: 10, color: C.steel, marginTop: 1 }}>{LINE_SHORT[a.line] || (STYLE_GROUP_LABEL[a.line] || a.line).toLowerCase()}</div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
        <div style={{ flex: 1, height: 5, background: C.panel2, borderRadius: 3, overflow: "hidden" }}>
          <div style={{ width: `${Math.min(100, Math.abs(a.z) / maxAbs * 100)}%`, height: "100%", background: C.bad, marginLeft: "auto" }} />
        </div>
        <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: C.bad, minWidth: 40, textAlign: "right" }}>{sdLabel(a.z)}</span>
      </div>
    </div>
  );

  const Phase = ({ title, tint, perMatch, perMatchLabel, trend, trendGood, problems, strong, interp }) => (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 14, padding: "16px 18px" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <div className="disp" style={{ fontSize: 17, fontWeight: 800, color: tint }}>{title}</div>
        <div style={{ textAlign: "right" }}>
          <div className="disp" style={{ fontSize: 24, lineHeight: 1, color: C.bone }}>{fmt2(perMatch)}</div>
          <div style={{ fontSize: 10, color: C.steel }}>{perMatchLabel}</div>
        </div>
      </div>
      {trend != null && (
        <div style={{ fontSize: 11, marginTop: 6, color: trendGood ? C.good : C.bad }}>
          Ostatnie 5 meczów: {trend > 0 ? "+" : ""}{trend.toFixed(2)}/mecz vs wcześniej {trendGood ? "▲ lepiej" : "▼ gorzej"}
        </div>
      )}
      <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.3, color: C.steel, fontWeight: 700, margin: "14px 0 4px" }}>GŁÓWNE PROBLEMY (vs Ekstraklasa)</div>
      {problems.length ? problems.map((a) => <Problem key={a.line + a.label} a={a} />)
        : <div style={{ fontSize: 12, color: C.steel, padding: "6px 0" }}>Brak wyraźnych słabości profilowych w tej fazie — zespół powyżej średniej ligi.</div>}
      {strong.length > 0 && (
        <div style={{ fontSize: 11, color: C.steel, marginTop: 10 }}>
          Atuty: {strong.map((a) => a.label).join(", ")}.
        </div>
      )}
      <div style={{ fontSize: 11.5, color: C.steelHi, marginTop: 10, lineHeight: 1.45 }}>{interp}</div>
    </div>
  );

  const topList = (arr) => arr.slice(0, 2).map((a) => a.label.toLowerCase()).join(" i ");
  const attInterp = `Raków strzela ${fmt2(gfpm)} gola na mecz (${gf} w ${n} meczach).` +
    (attProblems.length ? ` Najsłabsze ogniwa w ataku: ${topList(attProblems)} — tu kadra jest wyraźnie poniżej średniej Ekstraklasy.` : " W ataku brak wyraźnych luk profilowych.");
  const defInterp = `Raków traci ${fmt2(gapm)} gola na mecz (${ga} w ${n} meczach).` +
    (defProblems.length ? ` Najsłabsze ogniwa w obronie: ${topList(defProblems)}.` : " W obronie brak wyraźnych luk profilowych.");

  // --- Dane do wykresów trendów (mecze sezonu / okna, od najstarszego) ---
  const chartMatches = seasonMatches;
  const oppShort = (m) => { const o = String(m.opponent || "").trim(); return o.length > 12 ? o.slice(0, 11) + "…" : (o || "—"); };
  const xLabels = chartMatches.map((m, i) => `${i + 1}. ${oppShort(m)} (${m.gf}:${m.ga})`);
  const goalSeries = [
    { name: "Strzelone", color: C.good, int: true, values: chartMatches.map((m) => Number(m.gf)) },
    { name: "Stracone", color: C.bad, dash: true, int: true, values: chartMatches.map((m) => Number(m.ga)) },
  ];
  const _ptsOf = (r) => (r === "W" ? 3 : r === "D" ? 1 : 0);
  const ppg = chartMatches.map((m, i) => {
    const w = chartMatches.slice(Math.max(0, i - 4), i + 1);
    return w.reduce((s, x) => s + _ptsOf(x.result), 0) / (w.length || 1);
  });
  const formSeries = [{ name: "PPG (okno 5)", color: C.blue, values: ppg }];

  // --- Wskazówki dla trenera (automatyczne, z metryk) ---
  const coachTips = (() => {
    const out = [];
    const defWorse = (gapm != null && gfpm != null) ? gapm >= gfpm : !!defProblems.length;
    if (defWorse && defProblems.length) {
      out.push({ prio: "Priorytet", area: "Obrona", text: `Obrona jest większym problemem niż atak (traci ${fmt2(gapm)} vs strzela ${fmt2(gfpm)} gola/mecz). Najpierw faza obronna: najsłabsze ${defProblems.slice(0, 2).map((a) => a.label.toLowerCase()).join(" i ")} → ${_cue(defProblems[0].label)}.` });
    } else if (!defWorse && attProblems.length) {
      out.push({ prio: "Priorytet", area: "Atak", text: `Atak jest słabszą stroną profilu. Najsłabsze ${attProblems.slice(0, 2).map((a) => a.label.toLowerCase()).join(" i ")} → ${_cue(attProblems[0].label)}.` });
    }
    const fin = extraGauges.find((g) => /finalizacj/i.test(g.name));
    if (fin) out.push({ prio: "Wysoki", area: "Atak", text: `Finalizacja na ${_zPct(fin.z)}% ligi — dużo sytuacji, słaba konwersja. Trenuj jakość okazji i wykończenie, nie samą liczbę strzałów.` });
    const intG = extraGauges.find((g) => /intensywno/i.test(g.name));
    if (intG) out.push({ prio: "Wysoki", area: "Kondycja", text: `Intensywność biegowa obrony i pomocy na ${_zPct(intG.z)}% — ${_cue("dystans")}; pilnuj kompaktowości i pressingu bez piłki.` });
    if (gaTrend != null && gaTrend >= 0.3) out.push({ prio: "Uwaga", area: "Obrona", text: `Obrona traci coraz więcej w ostatnich 5 meczach (+${gaTrend.toFixed(2)}/mecz) — zatrzymaj trend, zanim się utrwali.` });
    if (gfTrend != null && gfTrend <= -0.3) out.push({ prio: "Uwaga", area: "Atak", text: `Skuteczność ofensywna spada w ostatnich 5 meczach (${gfTrend.toFixed(2)}/mecz) — odśwież wzorce kreowania sytuacji.` });
    const air = extraGauges.find((g) => /powietrz/i.test(g.name));
    if (air) out.push({ prio: "Średni", area: "Atak", text: `Słaba gra w powietrzu w ataku (${_zPct(air.z)}%) — dośrodkowania mało opłacalne; graj niżej / na dogranie do nogi albo wprowadź grę głową.` });
    if (defBadPlayers.length) out.push({ prio: "Średni", area: "Kadra", text: `Profil obrony najbardziej obniżają ${defBadPlayers.slice(0, 2).map((x) => x.p.name).join(" i ")} — indywidualny plan pracy (zakładka „Plan pracy") i dobór ustawienia.` });
    return out.slice(0, 7);
  })();

  return (
    <div>
      <Lead>Główne problemy Rakowa w ataku i obronie — {isSeason ? `wynik całego sezonu Ekstraklasy (${n} kolejek)` : `wynik ostatnich ${n} meczów`} (bramki, forma, trend) zestawiony z profilem kadry względem Ekstraklasy. Słabości profilowe liczone jako minuto-ważona średnia atrybutów zawodników vs średnia ligi (z-score &lt; 0 = poniżej ligi). Bilans bramkowy = {isSeason ? "pełna tabela ligowa (bez pucharów)" : "okno ostatnich meczów"}; profil = bieżący sezon. Bez modelu RC.</Lead>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 12, margin: "16px 0 10px" }}>
        <Tile label={isSeason ? "Kolejki (Ekstraklasa)" : "Mecze (próbka)"} val={n} color={C.bone} hint={isSeason ? "Rozegrane kolejki bieżącego sezonu ligowego." : undefined} />
        <Tile label={isSeason ? "Forma (ostatnie 10)" : "Forma"} val={<span className="mono" style={{ fontSize: 15, letterSpacing: 1 }}>{form || "—"}</span>} color={C.steelHi} hint={isSeason ? "Najstarsza → najnowsza kolejka ligi." : "Najstarszy → najnowszy mecz."} />
        <Tile label={isSeason ? "Bilans bramek (sezon)" : "Bilans bramek"} val={`${gf}:${ga}`} color={gf >= ga ? C.good : C.bad} hint={isSeason ? "Cała Ekstraklasa, bez pucharów." : undefined} />
        <Tile label={isSeason ? "Punkty (Ekstraklasa)" : "Punkty"} val={typeof pts === "number" ? pts : "—"} color={C.blueHi} />
      </div>

      {narrative.length > 0 && (
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 14, padding: "16px 18px", margin: "6px 0 2px" }}>
          <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.3, color: C.steel, fontWeight: 700, marginBottom: 11 }}>KOMENTARZ ANALITYCZNY (automatyczny)</div>
          <div style={{ display: "grid", gap: 11 }}>
            {narrative.map((p) => (
              <div key={p.t} style={{ display: "grid", gridTemplateColumns: "4px 1fr", gap: 12 }}>
                <div style={{ background: p.c, borderRadius: 2, opacity: 0.85 }} />
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: p.c, marginBottom: 3 }}>{p.t}</div>
                  <div style={{ fontSize: 12.5, color: C.steelHi, lineHeight: 1.5 }}>{p.body}</div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 10, color: C.steel, marginTop: 12 }}>
            Tekst generowany automatycznie z policzonych wskaźników (wynik ostatnich meczów + profil kadry vs Ekstraklasa). Skrót diagnozy — nie zastępuje oceny trenera.
          </div>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(320px,1fr))", gap: 16, marginTop: 6 }}>
        <Phase title="⚔ Atak" tint={C.good} perMatch={gfpm} perMatchLabel="gole / mecz" trend={gfTrend} trendGood={(gfTrend || 0) >= 0}
          problems={attProblems} strong={attStrong} interp={attInterp} />
        <Phase title="🛡 Obrona" tint={C.bad} perMatch={gapm} perMatchLabel="stracone / mecz" trend={gaTrend} trendGood={(gaTrend || 0) <= 0}
          problems={defProblems} strong={defStrong} interp={defInterp} />
      </div>

      {(defGauges.length > 0 || attGauges.length > 0) && (() => {
        const gcol = (p) => (p >= 60 ? C.good : p >= 45 ? C.warn : C.bad);
        const Gauge = ({ name, z }) => {
          const p = _zPct(z);
          return (
            <div style={{ padding: "8px 0", borderBottom: `1px solid ${C.line}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 5 }}>
                <span style={{ fontSize: 12, color: C.bone }}>{name}</span>
                <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: gcol(p) }}>{p}%</span>
              </div>
              <div style={{ height: 6, background: C.panel2, borderRadius: 4, overflow: "hidden" }}>
                <div style={{ width: `${p}%`, height: "100%", background: gcol(p) }} />
              </div>
            </div>
          );
        };
        return (
          <div style={{ marginTop: 20 }}>
            <SectionLabel>Intuicyjne wskaźniki fazowe (percentyl vs Ekstraklasa)</SectionLabel>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 16 }}>
              <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
                <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.3, color: C.bad, fontWeight: 700, marginBottom: 6 }}>OBRONA</div>
                {defGauges.map((g) => <Gauge key={g.name} {...g} />)}
              </div>
              <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
                <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.3, color: C.good, fontWeight: 700, marginBottom: 6 }}>ATAK</div>
                {attGauges.map((g) => <Gauge key={g.name} {...g} />)}
              </div>
            </div>
            <div style={{ fontSize: 10.5, color: C.steel, marginTop: 8 }}>
              Percentyl = pozycja Rakowa wśród zawodników Ekstraklasy dla składowych danego wskaźnika (minuto-ważony profil). 50% = średnia ligi; poniżej 45% (czerwone) = realna słabość. To <b>profil sezonowy</b> (cały sezon StatsBomb), nie forma z ostatnich meczów — np. „Zaangażowanie" opisuje, jak często drużyna pressuje i odzyskuje w sezonie, a nie w konkretnym spotkaniu.
            </div>
            <details style={{ marginTop: 10, fontSize: 11.5, color: C.steelHi }}>
              <summary style={{ cursor: "pointer", color: C.bone, fontWeight: 600 }}>Słowniczek atrybutów (co dokładnie mierzymy)</summary>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: "6px 18px", marginTop: 8 }}>
                {Object.entries(ATTR_DEF).map(([k, v]) => (
                  <div key={k} style={{ lineHeight: 1.45 }}><b style={{ color: C.bone }}>{k}</b> — {v}</div>
                ))}
              </div>
            </details>
          </div>
        );
      })()}

      {extraGauges.length > 0 && (() => {
        const gcol = (p) => (p >= 45 ? C.warn : C.bad);
        return (
          <div style={{ marginTop: 20 }}>
            <SectionLabel>Inne słabe punkty — intuicyjne statystyki (cała drużyna, percentyl vs Ekstraklasa)</SectionLabel>
            <div style={{ display: "grid", gap: 10 }}>
              {extraGauges.map((g) => {
                const p = _zPct(g.z);
                return (
                  <div key={g.name} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, padding: "12px 15px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, marginBottom: 6 }}>
                      <span style={{ fontSize: 13, color: C.bone, fontWeight: 600 }}>{g.name}</span>
                      <span className="mono" style={{ fontSize: 13, fontWeight: 800, color: gcol(p) }}>{p}%</span>
                    </div>
                    <div style={{ height: 6, background: C.panel2, borderRadius: 4, overflow: "hidden" }}>
                      <div style={{ width: `${p}%`, height: "100%", background: gcol(p) }} />
                    </div>
                    <div style={{ fontSize: 11, color: C.steel, marginTop: 6, lineHeight: 1.4 }}>{g.hint}</div>
                  </div>
                );
              })}
            </div>
            <div style={{ fontSize: 10.5, color: C.steel, marginTop: 8 }}>
              Przekrojowe wskaźniki spoza podziału fazowego, policzone z profilu stylu (minuto-ważony z-score składowych → percentyl). Pokazane tylko te poniżej średniej ligi (50%). Niższy słupek = większa słabość względem Ekstraklasy.
            </div>
          </div>
        );
      })()}

      {(attBadPlayers.length > 0 || defBadPlayers.length > 0) && (() => {
        const Bad = ({ x }) => (
          <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 10, alignItems: "center",
            padding: "8px 12px", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 9 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, color: C.bone, fontWeight: 600 }}>{x.p.name}
                <span style={{ color: C.steel, fontWeight: 400, fontSize: 11 }}> · {roleName(x.p) || x.p.pos} · {Math.round(x.p.minutes_total || 0)} min</span>
              </div>
              {x.worst && <div style={{ fontSize: 10.5, color: C.steel, marginTop: 1 }}>najsłabszy atrybut: {x.worst.label}</div>}
              {recentContribNames.has(x.p.name) && <div style={{ fontSize: 10, color: C.good, marginTop: 1 }}>tworzy ofensywę mimo słabszego profilu stylu</div>}
            </div>
            <span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: C.bad, whiteSpace: "nowrap" }}>
              {x.z > 0 ? "+" : ""}{x.z.toFixed(1)} SD
            </span>
          </div>
        );
        return (
          <div style={{ marginTop: 20 }}>
            <SectionLabel>Najbardziej problematyczni zawodnicy (profil vs Ekstraklasa, ≥600 min)</SectionLabel>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 16 }}>
              <div>
                <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.3, color: C.good, fontWeight: 700, marginBottom: 6 }}>W ATAKU</div>
                <div style={{ display: "grid", gap: 7 }}>
                  {attBadPlayers.length ? attBadPlayers.map((x) => <Bad key={x.p.id || x.p.name} x={x} />)
                    : <div style={{ fontSize: 12, color: C.steel }}>Brak wyraźnie słabych zawodników ofensywnych.</div>}
                </div>
              </div>
              <div>
                <div className="mono" style={{ fontSize: 10.5, letterSpacing: 1.3, color: C.bad, fontWeight: 700, marginBottom: 6 }}>W OBRONIE</div>
                <div style={{ display: "grid", gap: 7 }}>
                  {defBadPlayers.length ? defBadPlayers.map((x) => <Bad key={x.p.id || x.p.name} x={x} />)
                    : <div style={{ fontSize: 12, color: C.steel }}>Brak wyraźnie słabych zawodników defensywnych.</div>}
                </div>
              </div>
            </div>
            <div style={{ fontSize: 10.5, color: C.steel, marginTop: 8 }}>
              Ranking: średni z-score zawodnika w atrybutach danej fazy (atak / obrona), od najniższego. To zawodnicy, którzy najbardziej ciągną profil w dół w swojej roli — do zestawienia z oceną trenera.
            </div>
          </div>
        );
      })()}

      {weakRoles.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <SectionLabel>Najsłabsze ogniwa wg RC (poziom vs Ekstraklasa)</SectionLabel>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {weakRoles.slice(0, 4).map((r) => (
              <span key={r.r} style={{ fontSize: 12, color: C.bone, background: C.panel, border: `1px solid ${C.line}`,
                borderRadius: 999, padding: "5px 12px" }}>
                {r.label}: <b style={{ color: tierColor(Math.round(r.avg)) }}>{Math.round(r.avg)}</b> <span style={{ color: C.steel }}>(n{r.n})</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {rpl.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <SectionLabel>Kto tworzy ofensywę (ostatnie mecze: gole + asysty)</SectionLabel>
          <div style={{ display: "grid", gap: 7 }}>
            {rpl.map((p) => (
              <div key={p.id || p.name} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 12, alignItems: "center",
                padding: "7px 12px", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 9 }}>
                <span style={{ fontSize: 13, color: C.bone, fontWeight: 600 }}>{p.name} <span style={{ color: C.steel, fontWeight: 400, fontSize: 11 }}>· {roleName(p) || p.pos}</span></span>
                <span style={{ fontSize: 11.5, color: C.steel }}>{Math.round(p.minutes || 0)} min</span>
                <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: C.good }}>
                  {Math.round((p.stats && p.stats.goals) || 0)}G / {Math.round((p.stats && p.stats.assists) || 0)}A
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ marginTop: 22 }}>
        <SectionLabel>Wskazówki dla trenera (wynikające z danych)</SectionLabel>
        <div style={{ display: "grid", gap: 8 }}>
          {coachTips.length ? coachTips.map((t, i) => {
            const pc = t.prio === "Priorytet" ? C.bad : (t.prio === "Wysoki" || t.prio === "Uwaga") ? C.warn : C.blue;
            return (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "76px 1fr", gap: 11, alignItems: "start",
                padding: "10px 13px", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, borderLeft: `3px solid ${pc}` }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <span className="mono" style={{ fontSize: 9, fontWeight: 800, letterSpacing: 0.5, color: pc, textTransform: "uppercase" }}>{t.prio}</span>
                  <span style={{ fontSize: 10.5, color: C.steel }}>{t.area}</span>
                </div>
                <div style={{ fontSize: 12.5, color: C.steelHi, lineHeight: 1.45 }}>{t.text}</div>
              </div>
            );
          }) : <div style={{ fontSize: 12, color: C.steel }}>Brak wyraźnych wskazań — profil i wyniki blisko średniej ligi.</div>}
        </div>
        <div style={{ fontSize: 10, color: C.steel, marginTop: 8 }}>
          Wskazówki generowane automatycznie z metryk (profil vs Ekstraklasa + wyniki). To hipotezy do weryfikacji na boisku, nie gotowe decyzje.
        </div>
      </div>

      {chartMatches.length >= 3 && (
        <div style={{ marginTop: 22 }}>
          <SectionLabel>Wykresy trendów</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(330px,1fr))", gap: 18 }}>
            <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ fontSize: 12.5, color: C.bone, fontWeight: 700, marginBottom: 2 }}>Bramki na mecz</div>
              <ChartLegend series={goalSeries} />
              <TrendChart series={goalSeries} xLabels={xLabels} yStep={1} />
            </div>
            <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ fontSize: 12.5, color: C.bone, fontWeight: 700, marginBottom: 10 }}>Forma — punkty na mecz (okno 5)</div>
              <TrendChart series={formSeries} xLabels={xLabels} yStep={0.5} />
            </div>
          </div>
          <div style={{ fontSize: 10, color: C.steel, marginTop: 8 }}>
            {isSeason ? "Kolejki Ekstraklasy, od najstarszej. " : "Ostatnie mecze, od najstarszego. "}Najedź kursorem, by zobaczyć konkretny mecz. PPG = średnia punktów z 5 ostatnich meczów (3 = komplet).
          </div>
        </div>
      )}

      <div style={{ fontSize: 10.5, color: C.steel, marginTop: 16, lineHeight: 1.5 }}>
        Jak czytać: {isSeason
          ? `bilans bramkowy, forma, punkty i „gole/stracone na mecz" obejmują cały sezon Ekstraklasy (${n} kolejek, bez pucharów; źródło: ${recent.source || "—"}). Statystyki zawodników i strzelcy liczone są z okna ostatnich ${winN} meczów (liga + puchary).`
          : `„gole/stracone na mecz" i forma pochodzą z ostatnich ${n} meczów (liga + puchary, źródło: ${recent.source || "—"}).`}
        {" "}„Główne problemy" to atrybuty, w których kadra jest średnio poniżej Ekstraklasy (minuto-ważony z-score profilu stylu),
        pogrupowane w fazę ataku i obrony. To diagnoza tendencji, nie ocena pojedynczego meczu.
      </div>
    </div>
  );
}

// Indywidualny plan pracy dla każdego zawodnika — z profilu vs Ekstraklasa (atrybuty).
function WorkPlanView({ data }) {
  const squad = data.squad || [];
  const labs = (data.meta && data.meta.style_labels) || {};
  const ORDER = STYLE_ORDER;
  const LBL = STYLE_GROUP_LABEL;

  const planOf = (p) => {
    const L = labs[styleKey(p)];
    if (!Array.isArray(p.profile_pos) || !L || p.profile_pos.length !== L.length) return null;
    const rows = [];
    p.profile_pos.forEach((z, i) => { if (typeof z === "number") rows.push({ label: L[i], z }); });
    if (!rows.length) return null;
    const weak = rows.slice().sort((a, b) => a.z - b.z).filter((r) => r.z < -0.15).slice(0, 3);
    const weakFallback = weak.length ? weak : rows.slice().sort((a, b) => a.z - b.z).slice(0, 2);
    const strong = rows.slice().sort((a, b) => b.z - a.z).filter((r) => r.z > 0.3).slice(0, 2);
    return { weak: weakFallback, strong };
  };

  const withPlan = [], noData = [];
  squad.forEach((p) => {
    const pl = planOf(p);
    if (pl && !p.rc_estimated) withPlan.push({ p, pl }); else noData.push(p);
  });
  const grouped = ORDER.map((ln) => ({ ln, items: withPlan.filter((x) => styleKey(x.p) === ln)
    .sort((a, b) => (Number(b.p.minutes_total) || 0) - (Number(a.p.minutes_total) || 0)) })).filter((g) => g.items.length);

  if (!withPlan.length) return <Empty>Brak zawodników z pełnym profilem — plany pojawią się po zebraniu próbki meczowej.</Empty>;

  const Card = ({ p, pl }) => (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "13px 15px" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginBottom: 2 }}>
        <span style={{ fontSize: 13.5, color: C.bone, fontWeight: 700 }}>{p.name}</span>
        {typeof p.rc === "number" && <span className="disp" style={{ fontSize: 15, color: tierColor(p.rc) }}>{p.rc}<span style={{ fontSize: 9, color: C.steel }}> RC</span></span>}
      </div>
      <div style={{ fontSize: 10.5, color: C.steel, marginBottom: 9 }}>{roleName(p) || p.pos}{p.minutes_total ? ` · ${Math.round(p.minutes_total)} min` : ""}</div>

      <div className="mono" style={{ fontSize: 9.5, letterSpacing: 1, color: C.bad, fontWeight: 700, marginBottom: 5 }}>MANKAMENTY</div>
      <div style={{ display: "grid", gap: 7, marginBottom: pl.strong.length ? 10 : 2 }}>
        {pl.weak.map((w) => (
          <div key={w.label}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12, color: C.bone, cursor: attrTitle(w.label) ? "help" : undefined }} title={attrTitle(w.label)}>{w.label}</span>
              <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: w.z < -0.15 ? C.bad : C.warn }}>{_zPct(w.z)}%</span>
            </div>
            <div style={{ fontSize: 10.5, color: C.steel, marginTop: 1, lineHeight: 1.35 }}>→ {_cue(w.label)}</div>
          </div>
        ))}
      </div>

      {pl.strong.length > 0 && (
        <div>
          <div className="mono" style={{ fontSize: 9.5, letterSpacing: 1, color: C.good, fontWeight: 700, marginBottom: 4 }}>ATUT — WYKORZYSTAJ</div>
          <div style={{ fontSize: 11.5, color: C.steelHi, lineHeight: 1.4 }}>
            {pl.strong.map((s) => `${s.label.toLowerCase()} (${_zPct(s.z)}%)`).join(", ")}.
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div>
      <Lead>Indywidualny plan pracy dla każdego zawodnika z profilem — na podstawie atrybutów względem Ekstraklasy (percentyl; &lt; 50% = poniżej średniej ligi). „Mankamenty" to 2–3 najsłabsze elementy z konkretną wskazówką treningową; „Atut" to elementy do wykorzystania w grze. To punkt wyjścia do rozmowy trenera z zawodnikiem, nie ocena ostateczna.</Lead>
      {grouped.map((g) => (
        <div key={g.ln} style={{ marginTop: 18 }}>
          <SectionLabel>{LBL[g.ln] || g.ln}</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(290px,1fr))", gap: 14 }}>
            {g.items.map(({ p, pl }) => <Card key={p.id || p.name} p={p} pl={pl} />)}
          </div>
        </div>
      ))}
      {noData.length > 0 && (
        <div style={{ fontSize: 11, color: C.steel, marginTop: 18, lineHeight: 1.5 }}>
          Za mało danych na plan (zbyt mała próbka / brak profilu): {noData.map((p) => p.name).join(", ")}.
        </div>
      )}
    </div>
  );
}

// Wypożyczeni / „poza klubem" — zawodnicy z kontraktem Rakowa grający gdzie indziej.
function LoanedView({ data, fmt, setSel, setView }) {
  const squad = data.squad || [];
  const loaned = squad.filter((p) => p.loaned)
    .slice().sort((a, b) => (a.rc_estimated - b.rc_estimated) || ((Number(b.rc) || 0) - (Number(a.rc) || 0)));

  if (!loaned.length) {
    return (
      <div>
        <Lead>Wypożyczeni / poza klubem — zawodnicy z kontraktem Rakowa grający w innym klubie, z ich poziomem RC i podstawowym kontekstem. Oznaczani w arkuszu klubu kolumną „W klubie" = „Poza Klubem".</Lead>
        <Empty>Brak oznaczonych wypożyczonych w arkuszu. Zaznacz zawodnika „Poza Klubem" w kolumnie „W klubie" i odśwież dane — pojawi się tutaj z RC i kontekstem.</Empty>
      </div>
    );
  }

  const seasonCtx = (p) => p.rc_season || (data.meta && data.meta.base_season) || "sezon bazowy (2025/26)";
  const Row = ({ p }) => {
    const est = p.rc_estimated;
    const m = contractMonthsLeft(p.contract, data);
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "13px 16px",
        display: "grid", gridTemplateColumns: "1fr auto", gap: 14, alignItems: "center" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: C.bone }}>{p.name}</span>
            <span className="cond" style={{ fontSize: 10, fontWeight: 700, color: "#fff", background: C.warn, borderRadius: 4, padding: "1px 6px" }}>POZA KLUBEM</span>
            {roleName(p) && <span style={{ fontSize: 11, color: C.steelHi }}>· {roleName(p)}</span>}
          </div>
          <div style={{ fontSize: 11, color: C.steel, marginTop: 3 }}>
            {p.pos}{p.age ? ` · ${p.age} lat` : ""}{p.height ? ` · ${p.height} cm` : ""}{footLabel(p) ? ` · noga ${footLabel(p)}` : ""}
            {p.contract ? ` · kontrakt do ${p.contract}${m != null ? ` (${m > 0 ? `~${m} mies.` : "ostatnie miesiące"})` : ""}` : ""}
          </div>
          <div style={{ fontSize: 10.5, color: C.steel, marginTop: 3 }}>
            {Number(p.minutes_total) > 0 ? `${Math.round(p.minutes_total)} min (${seasonCtx(p)})` : `RC z: ${seasonCtx(p)}`}
            {Number(p.mv) > 0 ? <> · wartość {mvStale(p.mv_src) ? "≈" : ""}{fmt(Number(p.mv))}</> : ""}
          </div>
          <a href={tmLink(p)} target="_blank" rel="noopener noreferrer"
            style={{ fontSize: 10.5, color: C.steelHi, textDecoration: "none", marginTop: 3, display: "inline-block" }}>Transfermarkt ↗</a>
        </div>
        <div style={{ textAlign: "right" }}>
          {est
            ? <span className="mono" title="Brak dostatecznej próbki — poziomu nie da się policzyć" style={{ fontSize: 13, color: C.warn, fontWeight: 700 }}>b.d.</span>
            : <div className="disp" style={{ fontSize: 26, color: tierColor(p.rc), lineHeight: 0.9 }}>{p.rc}<span style={{ fontSize: 10, color: C.steel }}> RC</span></div>}
          <button onClick={() => { setSel(p); setView("match"); }} title="Profil / odpowiednicy"
            style={{ marginTop: 6, background: "transparent", color: C.steel, border: `1px solid ${C.line}`, borderRadius: 7, padding: "3px 9px", cursor: "pointer", fontSize: 11 }}>profil →</button>
        </div>
      </div>
    );
  };

  return (
    <div>
      <Lead>Wypożyczeni / poza klubem — zawodnicy z kontraktem Rakowa grający gdzie indziej, z poziomem RC i kontekstem. Nie liczą się do obecnego składu. RC liczone z dostępnej próbki StatsBomb (sezon bazowy / bieżący / I liga, jeśli tam grają).</Lead>
      <div style={{ fontSize: 12, color: C.steel, margin: "6px 0 12px" }}>{loaned.length} zawodnik(ów) poza klubem.</div>
      <div style={{ display: "grid", gap: 10 }}>
        {loaned.map((p) => <Row key={p.id || p.name} p={p} />)}
      </div>
      <div style={{ fontSize: 10.5, color: C.steel, marginTop: 14, lineHeight: 1.5 }}>
        Źródło listy: kolumna „W klubie" = „Poza Klubem" w arkuszu klubu. „b.d." = StatsBomb nie ma jeszcze wystarczającej próbki (nowe wypożyczenie / liga poza pipeline). I liga (2. poziom) jest dociągana, więc wypożyczeni tam dostają realne RC.
      </div>
    </div>
  );
}

// Raport meczowy dla trenera — składa z naszych danych: wynik + kontekst sezonu,
// profil rywala (RC/styl), starcie ról, nasza ofensywa, wnioski. Eksport przez druk → PDF.
function MatchReportView({ data, fmt, setSel, setView }) {
  const recent = data.recent || {};
  const ls = recent.league_season || {};
  const squad = (data.squad || []).filter((p) => !p.loaned);
  const labelsFor = (line) => (data.meta && data.meta.style_labels ? data.meta.style_labels[line] : null);
  const crestOf = (t) => (data.meta && data.meta.ekstra_crests ? data.meta.ekstra_crests[t] : null);
  const foldT = (t) => _rn(t);
  const mean = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);

  const matches = useMemo(() => {
    const lg = (ls.matches || []).map((m) => ({ ...m, comp: "Ekstraklasa", cup: false }));
    const cup = (recent.cup_history || []).map((m) => ({ ...m, comp: m.comp || "Puchar", cup: true }));
    return [...lg, ...cup].filter((m) => m.opponent)
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  }, [data]);
  const [idx, setIdx] = useState(0);
  const M = matches[idx] || null;

  // Notatka trenera do przebiegu meczu — zapisywana per mecz (localStorage), trafia do PDF.
  const noteKey = M ? `rk_mnote_${M.date}_${foldT(M.opponent)}` : "";
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!noteKey) { setNote(""); return; }
    try { setNote(localStorage.getItem(noteKey) || ""); } catch (e) { setNote(""); }
  }, [noteKey]);
  const saveNote = (v) => { setNote(v); try { if (noteKey) localStorage.setItem(noteKey, v); } catch (e) {} };

  const oppPlayers = useMemo(() => {
    if (!M) return [];
    const pool = (data.pool || []).filter((p) => (p.lg || "").startsWith("Ekstraklasa"));
    // Ta sama logika co na zakładce Przeciwnik: gdy pula ma bieżące kluby (team_now),
    // liczymy WYŁĄCZNIE po nich — inaczej do rywala wpadali zawodnicy, którzy już odeszli.
    const useNow = pool.some((p) => p.team_now);
    const teamOf = (p) => (useNow ? p.team_now : p.team);
    const tgt = foldT(M.opponent);
    return pool.filter((p) => { const t = foldT(teamOf(p)); return t && (t === tgt || t.includes(tgt) || tgt.includes(t)); });
  }, [M, data]);

  const oppProfile = useMemo(() => (oppPlayers.length >= 3 ? computeTeamProfile(oppPlayers, labelsFor) : null), [oppPlayers]);
  const leagueCtx = useMemo(() => {
    const pool = (data.pool || []).filter((p) => (p.lg || "").startsWith("Ekstraklasa"));
    const useNow = pool.some((p) => p.team_now);
    return computeLeagueRoleRC(pool, (p) => (useNow ? p.team_now : p.team));
  }, [data]);
  const rec = useMemo(() => (oppProfile ? computeOpponentRecommendations(squad, oppProfile, labelsFor, leagueCtx) : null), [oppProfile, squad, leagueCtx]);

  // Nasze RC per rola (z p.rc, tylko realne — squad nie ma p.raw jak pula).
  const oursRCd = useMemo(() => {
    const by = {};
    squad.forEach((p) => { const r = roleKey(p); const v = Number(p.rc); if (r && !p.rc_estimated && Number.isFinite(v)) (by[r] = by[r] || []).push(v); });
    const o = {}; Object.entries(by).forEach(([r, vs]) => { o[r] = mean(vs); }); return o;
  }, [squad]);
  const oppRCd = useMemo(() => { const o = {}; (oppProfile ? oppProfile.roleRC : []).forEach((r) => { if (r && r.n >= 1) o[r.role] = r.rc; }); return o; }, [oppProfile]);
  // Nasze RC drużyny liczone tak samo jak rywala: top-11 wg RC (najlepsza jedenastka).
  const ourReal = squad.filter((p) => !p.rc_estimated && Number.isFinite(Number(p.rc)));
  const ourTopXI = ourReal.map((p) => Number(p.rc)).sort((a, b) => b - a).slice(0, 11);
  const ourOverall = ourTopXI.length ? Math.round(ourTopXI.reduce((s, v) => s + v, 0) / ourTopXI.length) : null;

  // Fazy GRY (modelowe, nie minutowe): każda liczona z RC ról, które w niej dominują.
  const PHASES = [
    { key: "wyprow", name: "Wyprowadzenie od tyłu", desc: "Gra pod presją, wyjście spod pressingu rywala.", ours: ["Bramka", "ŚO", "Boczny", "6-8"], opp: ["Skrzydłowy", "10-9", "6-8"] },
    { key: "srodek", name: "Panowanie w środku pola", desc: "Kontrola tempa, druga piłka, przewaga w centrum.", ours: ["6-8", "10-9"], opp: ["6-8", "10-9"] },
    { key: "atak", name: "Atak pozycyjny i finalizacja", desc: "Kończenie akcji przeciw ich defensywie.", ours: ["Skrzydłowy", "10-9"], opp: ["ŚO", "Boczny", "Bramka"], tie: "gf" },
    { key: "skrzydla", name: "Gra skrzydłami i wahadła", desc: "Pojedynki na bokach, dośrodkowania, zdwojenia.", ours: ["Boczny", "Skrzydłowy"], opp: ["Boczny", "Skrzydłowy"] },
    { key: "obrona", name: "Obrona i faza bez piłki", desc: "Zatrzymanie ich ataku i obrona własnego pola karnego.", ours: ["Bramka", "ŚO", "Boczny"], opp: ["Skrzydłowy", "10-9", "6-8"], tie: "ga" },
  ];
  const phases = PHASES.map((ph) => {
    const ov = mean(ph.ours.map((r) => oursRCd[r]).filter(Number.isFinite));
    const pv = mean(ph.opp.map((r) => oppRCd[r]).filter(Number.isFinite));
    const delta = ov != null && pv != null ? ov - pv : null;
    const edge = delta == null ? null : delta >= 4 ? "raz" : delta <= -4 ? "riv" : "row";
    return { ...ph, ov, pv, delta, edge };
  });
  const scored = phases.filter((p) => p.delta != null);
  const worst = scored.length ? scored.reduce((a, b) => (b.delta < a.delta ? b : a)) : null;
  const best = scored.length ? scored.reduce((a, b) => (b.delta > a.delta ? b : a)) : null;

  const rpl = (recent.players || []).map((p) => ({ ...p, ga: ((p.stats && (Number(p.stats.goals) || 0) + (Number(p.stats.assists) || 0)) || 0) }));
  const squadById = {}; squad.forEach((p) => { squadById[p.id] = p; });
  const ourKey = rpl.filter((p) => p.in_squad !== false).sort((a, b) => (b.ga - a.ga) || ((b.minutes || 0) - (a.minutes || 0))).slice(0, 6);
  const theirKey = [...oppPlayers].sort((a, b) => (Number(b.raw) || 0) - (Number(a.raw) || 0)).slice(0, 6);

  if (!matches.length) return <Empty>Brak meczów w danych. Raport pojawi się po najbliższym odświeżeniu (recent/league_season).</Empty>;

  const played = M && M.result;
  const resWord = M && (M.result === "W" ? "wygrał z" : M.result === "D" ? "zremisował z" : M.result === "L" ? "przegrał z" : "zagrał z");
  const resCol = M && (M.result === "W" ? C.good : M.result === "D" ? C.warn : M.result === "L" ? C.bad : C.steel);
  const gf = Number(M && M.gf), ga = Number(M && M.ga);
  const goalWord = (n) => (n === 1 ? "bramkę" : n >= 2 && n <= 4 ? "bramki" : "bramek");
  const edgeWord = (e) => (e === "raz" ? "przewagę Rakowa" : e === "riv" ? "przewagę rywala" : e === "row" ? "wyrównanie" : "brak danych");
  const edgePhrase = (e) => (e === "raz" ? "lepszy był Raków" : e === "riv" ? "lepszy był rywal" : "siły były wyrównane");

  // OPIS SPOTKANIA — kilka akapitów składanych z policzonych wartości.
  const narrative = (() => {
    if (!M) return [];
    const out = [];
    if (played) {
      let p1 = `Raków ${resWord} ${M.opponent} ${gf}:${ga} ${M.home ? "u siebie" : "na wyjeździe"}`;
      p1 += M.week ? `, ${M.week}. kolejka ${M.comp}.` : `, ${M.comp}.`;
      if (ourOverall != null && oppProfile) {
        const d = ourOverall - oppProfile.overallRC;
        if (M.result === "L" && d >= 3) p1 += ` Wg profilu jakości (śr. RC ${ourOverall} vs ${oppProfile.overallRC}) byliśmy wyżej notowani o ${d} pkt — porażka poniżej oczekiwań papierowych.`;
        else if (M.result === "L" && d <= -3) p1 += ` Rywal był wyżej notowany (RC ${oppProfile.overallRC} vs ${ourOverall}) — porażka zgodna z różnicą jakości.`;
        else if (M.result === "W" && d <= -3) p1 += ` Wygrana z wyżej notowanym rywalem (RC ${oppProfile.overallRC} vs ${ourOverall}) — rezultat powyżej oczekiwań.`;
        else if (M.result === "W" && d >= 3) p1 += ` Wygrana zgodna z przewagą jakości (śr. RC ${ourOverall} vs ${oppProfile.overallRC}).`;
        else p1 += ` Poziomy zespołów zbliżone (śr. RC ${ourOverall} vs ${oppProfile.overallRC}) — mecz z gatunku tych, które rozstrzygają detale.`;
      }
      out.push(p1);
    } else {
      out.push(`Mecz z ${M.opponent} (${M.comp}${M.week ? `, ${M.week}. kolejka` : ""}) — raport przedmeczowy, brak wyniku w danych.`);
    }
    if (ls && ls.rounds) out.push(`Kontekst sezonu: po ${ls.rounds} kolejkach bilans ${ls.w}-${ls.d}-${ls.l}, bramki ${ls.gf}:${ls.ga}, ${ls.points} pkt, forma ${ls.form || "—"}.`);
    if (played) {
      const af = phases.find((p) => p.key === "atak"), ob = phases.find((p) => p.key === "obrona");
      let p2 = "";
      if (af && af.delta != null) p2 += `W ataku pozycyjnym ${edgePhrase(af.edge)} (RC ${af.ov} vs ${af.pv}); zdobyliśmy ${gf} ${goalWord(gf)}.`;
      if (ob && ob.delta != null) p2 += ` W obronie ${edgePhrase(ob.edge)} (RC ${ob.ov} vs ${ob.pv}); straciliśmy ${ga} ${goalWord(ga)}${M.result === "L" && ga >= 2 ? " — to główna oś porażki." : "."}`;
      if (p2) out.push(p2.trim());
    }
    if (worst && best) {
      let p3 = `Rozkład sił po fazach: największa nasza słabość to „${worst.name}" (${worst.delta >= 0 ? "+" : ""}${worst.delta} RC)`;
      const bestLbl = best.delta >= 4 ? "największy atut" : best.delta >= 0 ? "najbardziej wyrównana strefa" : "najmniej słaba strefa";
      p3 += `, ${bestLbl} to „${best.name}" (${best.delta >= 0 ? "+" : ""}${best.delta} RC).`;
      if (played && M.result === "L" && worst.delta < 0) p3 += ` Jeśli szukać przyczyn straty punktów, naturalny kierunek pracy to właśnie „${worst.name}".`;
      if (played && M.result === "W" && best.delta > 0) p3 += ` Zwycięstwo opieraliśmy na strefie „${best.name}" — warto to utrwalać w planie gry.`;
      out.push(p3);
    }
    if (oppProfile && oppProfile.weakest && oppProfile.strongest) {
      out.push(`Profil rywala: najsłabsze ogniwo „${ROLE_LABEL[oppProfile.weakest.role] || oppProfile.weakest.role}" (RC ${oppProfile.weakest.rc}), najmocniejsze „${ROLE_LABEL[oppProfile.strongest.role] || oppProfile.strongest.role}" (RC ${oppProfile.strongest.rc}). Styl ${oppProfile.predictability != null && oppProfile.predictability > 0.6 ? "jednorodny i przewidywalny" : "zróżnicowany"}.`);
    } else {
      out.push(`Zastrzeżenie: w StatsBomb jest mało zawodników ${M.opponent} (próbka ${oppPlayers.length}), więc profil fazowy rywala jest orientacyjny.`);
    }
    return out;
  })();

  // KOMENTARZ DO PRZEBIEGU — rekonstrukcja z wyniku + wzorca sezonu + faz (brak danych minutowych).
  const flow = (() => {
    if (!M || !played) return [];
    const out = [];
    const host = M.home ? "Raków" : M.opponent;
    const guest = M.home ? M.opponent : "Raków";
    const inityBy = oppProfile && ourOverall != null
      ? (oppProfile.overallRC - ourOverall >= 3 ? M.opponent : ourOverall - oppProfile.overallRC >= 3 ? "Raków" : null)
      : null;
    const strongOpp = oppProfile && oppProfile.strongest ? `${ROLE_LABEL[oppProfile.strongest.role] || oppProfile.strongest.role} (RC ${oppProfile.strongest.rc})` : null;
    let a = `Mecz rozegrany ${M.home ? "u siebie" : "na wyjeździe"} (gospodarz: ${host}).`;
    if (inityBy) a += ` Wg profilu inicjatywa była najpewniej po stronie ${inityBy === "Raków" ? "Rakowa" : inityBy}${strongOpp && inityBy === M.opponent ? `, który budował przewagę przez ${strongOpp}` : ""}.`;
    else a += " Profile zespołów zbliżone — o przebiegu decydowały detale i dyspozycja dnia.";
    out.push(a);

    const avgGf = ls && ls.rounds ? ls.gf / ls.rounds : null, avgGa = ls && ls.rounds ? ls.ga / ls.rounds : null;
    if (avgGf != null) {
      const cmp = (v, avg) => (v > avg + 0.3 ? "powyżej" : v < avg - 0.3 ? "poniżej" : "na poziomie");
      out.push(`Bilans bramkowy ${gf}:${ga} wpisuje się w sezonowy wzorzec (średnio zdobywamy ${avgGf.toFixed(1)}, tracimy ${avgGa.toFixed(1)} na mecz): strata ${ga} ${cmp(ga, avgGa)} normy, a ${gf} strzelona ${cmp(gf, avgGf)} średniej.`);
    }
    let c = "";
    if (worst) c += `Najwięcej problemów sprawiała faza „${worst.name}"${worst.delta < 0 ? ` (−${Math.abs(worst.delta)} RC)` : ""}.`;
    if (ourKey[0]) c += ` Punktem zaczepienia w ofensywie pozostawał ${ourKey[0].name} (${Math.round((ourKey[0].stats && ourKey[0].stats.goals) || 0)}G/${Math.round((ourKey[0].stats && ourKey[0].stats.assists) || 0)}A w sezonie).`;
    if (theirKey[0]) c += ` Po drugiej stronie największe zagrożenie to ${theirKey[0].name} (${ROLE_LABEL[theirKey[0].role] || theirKey[0].pos}, RC ${Number(theirKey[0].raw)}).`;
    if (c) out.push(c.trim());
    return out;
  })();

  const recsAll = rec ? rec.recs : [];
  const advs = recsAll.filter((r) => r.kind === "atak");
  const risks = recsAll.filter((r) => r.kind === "uwaga");
  const evens = recsAll.filter((r) => r.kind === "rowno");
  const LINE_COL = { Bramka: C.blue, Obrona: C.good, Pomoc: C.warn, Atak: C.bad };
  const lineCol = (p) => LINE_COL[p && p.line] || C.steel;

  const Sec = ({ title, note, children }) => (
    <div style={{ marginTop: 20 }} className="rp-section">
      <SectionLabel>{title}</SectionLabel>
      {note && <div className="rp-dim" style={{ fontSize: 11.5, color: C.steel, margin: "2px 0 8px", lineHeight: 1.4 }}>{note}</div>}
      {children}
    </div>
  );
  const edgeCol = (e) => (e === "raz" ? C.good : e === "riv" ? C.bad : e === "row" ? C.warn : C.steel);
  const edgeLbl = (e) => (e === "raz" ? "RAKÓW" : e === "riv" ? "RYWAL" : e === "row" ? "RÓWNO" : "—");

  const RcBar = ({ who, val, col }) => (
    <div style={{ display: "grid", gridTemplateColumns: "52px 1fr 30px", gap: 8, alignItems: "center" }}>
      <span className="rp-dim" style={{ fontSize: 10.5, color: C.steel, textTransform: "uppercase", letterSpacing: 0.4 }}>{who}</span>
      <div className="rp-track" style={{ height: 9, background: C.line, borderRadius: 5, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${Math.max(0, Math.min(100, val || 0))}%`, background: col, borderRadius: 5 }} />
      </div>
      <span className="mono rp-ink" style={{ fontSize: 12, fontWeight: 700, color: C.bone, textAlign: "right" }}>{val != null ? val : "—"}</span>
    </div>
  );

  const RoleRow = ({ r }) => (
    <div className="rp-card" style={{ padding: "10px 13px", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, borderLeft: `3px solid ${r.kind === "atak" ? C.good : r.kind === "uwaga" ? C.bad : C.warn}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}>
        <span style={{ fontSize: 12.5, color: r.kind === "atak" ? C.good : r.kind === "uwaga" ? C.bad : C.warn, fontWeight: 700 }}>{r.headline}</span>
        <span className="mono rp-dim" style={{ fontSize: 11, color: C.steel, whiteSpace: "nowrap" }}>Δ {r.delta >= 0 ? "+" : ""}{r.delta}</span>
      </div>
      <div className="rp-dim" style={{ fontSize: 11.5, color: C.steel, lineHeight: 1.45, marginTop: 4 }}>{r.why}</div>
      <HintList hints={r.hints} size={11.5} />
      {r.players && r.players.length > 0 && (
        <div className="rp-dim" style={{ fontSize: 11, color: C.steelHi, marginTop: 6 }}>
          Nasi: {r.players.map((p, i) => (
            <span key={p.id || i}>
              <span className="rp-link" onClick={() => { setSel(p); setView("match"); }} style={{ cursor: "pointer", color: C.blueHi, borderBottom: `1px dotted ${C.blueHi}` }}>{p.name}</span>
              <span className="rp-dim" style={{ color: C.steel }}> (RC {p.rc})</span>{i < r.players.length - 1 ? ", " : ""}
            </span>
          ))}
        </div>
      )}
    </div>
  );

  const rakowCrest = crestOf("Raków Częstochowa");

  return (
    <div className="mreport">
      <div className="noprint" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <span style={{ fontSize: 12, color: C.steel }}>mecz</span>
        <select value={idx} onChange={(e) => setIdx(+e.target.value)}
          style={{ background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 9, padding: "9px 12px", fontSize: 13, fontWeight: 600 }}>
          {matches.map((m, i) => <option key={i} value={i}>{m.opponent} {m.result ? `${m.gf}:${m.ga}` : "(nierozegrany)"} · {m.date} · {m.comp}</option>)}
        </select>
        <button onClick={() => window.print()}
          style={{ background: C.red, color: "#fff", border: "none", borderRadius: 9, padding: "9px 15px", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
          Eksport PDF
        </button>
      </div>

      {/* Nagłówek raportu */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", borderBottom: `2px solid ${C.line}`, paddingBottom: 12 }} className="rp-head">
        {crestOf(M.opponent) && <Crest id={crestOf(M.opponent)} size={34} />}
        <div>
          <div className="disp rp-ink" style={{ fontSize: 22, fontWeight: 800 }}>{M.opponent} <span className="rp-dim" style={{ color: C.steel }}>vs</span> Raków Częstochowa</div>
          <div className="rp-dim" style={{ fontSize: 12.5, color: C.steel, marginTop: 2 }}>{M.comp}{M.week ? ` · ${M.week}. kolejka` : ""} · {M.date}{M.home ? " · u siebie" : " · wyjazd"}</div>
        </div>
        {played && (
          <div className="disp" style={{ marginLeft: "auto", fontSize: 30, fontWeight: 800, color: resCol }}>
            {gf}:{ga} <span style={{ fontSize: 14 }}>{M.result === "W" ? "WYGRANA" : M.result === "D" ? "REMIS" : "PORAŻKA"}</span>
          </div>
        )}
      </div>

      <Sec title="Opis spotkania">
        <div style={{ display: "grid", gap: 9 }}>
          {narrative.map((c, i) => (
            <p key={i} className={i === 0 ? "rp-card rp-ink" : "rp-ink"} style={{ margin: 0, fontSize: 13, color: C.steelHi, lineHeight: 1.6,
              padding: i === 0 ? "11px 14px" : 0, background: i === 0 ? C.panel : "transparent",
              border: i === 0 ? `1px solid ${C.line}` : "none", borderRadius: i === 0 ? 10 : 0,
              borderLeft: i === 0 ? `3px solid ${resCol}` : "none", fontWeight: i === 0 ? 600 : 400 }}>{c}</p>
          ))}
        </div>
      </Sec>

      {(flow.length > 0 || played) && (
        <Sec title="Komentarz do przebiegu" note="Rekonstrukcja z wyniku, wzorca sezonu i faz gry (brak danych minutowych). Poniżej miejsce na własny komentarz trenera — trafia do PDF.">
          {flow.length > 0 && (
            <div style={{ display: "grid", gap: 8, marginBottom: 12 }}>
              {flow.map((c, i) => (
                <p key={i} className="rp-ink" style={{ margin: 0, fontSize: 13, color: C.steelHi, lineHeight: 1.6 }}>{c}</p>
              ))}
            </div>
          )}
          <div className="rp-dim" style={{ fontSize: 11, color: C.steel, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Notatka trenera</div>
          <textarea className="noprint" value={note} onChange={(e) => saveNote(e.target.value)}
            placeholder="Wpisz własny komentarz do przebiegu meczu (np. kluczowe momenty, zmiany, dyspozycja) — pojawi się w eksporcie PDF. Zapisywane automatycznie w tej przeglądarce."
            style={{ width: "100%", minHeight: 96, boxSizing: "border-box", background: C.panel, color: C.bone, border: `1px solid ${C.line}`, borderRadius: 10, padding: "10px 12px", fontSize: 13, lineHeight: 1.5, fontFamily: "inherit", resize: "vertical", outline: "none" }} />
          {note.trim() && (
            <div className="printonly rp-card rp-ink" style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.6, padding: "10px 12px", border: `1px solid ${C.line}`, borderRadius: 10 }}>{note}</div>
          )}
        </Sec>
      )}

      {scored.length > 0 && (
        <Sec title="Analiza faz gry — oczekiwany obraz z profili (przed meczem)" note="To nie jest zapis przebiegu meczu: fazy są modelowe, liczone z RC ról, które w danej fazie decydują — nasza wartość vs rywal, tak jak wyglądało to PRZED spotkaniem. Przewaga od 4 pkt RC.">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 10 }}>
            {phases.map((ph) => (
              <div key={ph.key} className="rp-card" style={{ padding: "12px 14px", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 11, borderLeft: `3px solid ${edgeCol(ph.edge)}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 2 }}>
                  <span className="rp-ink" style={{ fontSize: 13.5, fontWeight: 700, color: C.bone }}>{ph.name}</span>
                  <span style={{ fontSize: 10, fontWeight: 800, color: edgeCol(ph.edge), border: `1px solid ${edgeCol(ph.edge)}`, borderRadius: 6, padding: "2px 7px", whiteSpace: "nowrap" }}>
                    {edgeLbl(ph.edge)}{ph.delta != null ? ` ${ph.delta >= 0 ? "+" : ""}${ph.delta}` : ""}
                  </span>
                </div>
                <div className="rp-dim" style={{ fontSize: 11.5, color: C.steel, lineHeight: 1.4, marginBottom: 9 }}>{ph.desc}</div>
                <div style={{ display: "grid", gap: 6 }}>
                  <RcBar who="Raków" val={ph.ov} col={C.blueHi} />
                  <RcBar who="Rywal" val={ph.pv} col={C.steel} />
                </div>
              </div>
            ))}
          </div>
        </Sec>
      )}

      {recsAll.length > 0 && (
        <Sec title="Pojedynki ról — szczegółowo" note="Zestawienie 1v1 po rolach: nasza rola vs rola rywala, różnica RC, konkretni zawodnicy w strefie i wskazówki z profili (słabość rywala ↔ nasza mocna strona). Procent = pozycja vs zawodnicy tej samej grupy w Ekstraklasie.">
          <LinkCards rec={rec} />
          {advs.length > 0 && <div style={{ fontSize: 11.5, color: C.good, fontWeight: 700, margin: "4px 0 6px" }}>Przewagi</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 9 }}>
            {advs.map((r, i) => <RoleRow key={`a${i}`} r={r} />)}
          </div>
          {risks.length > 0 && <div style={{ fontSize: 11.5, color: C.bad, fontWeight: 700, margin: "12px 0 6px" }}>Ryzyka</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 9 }}>
            {risks.map((r, i) => <RoleRow key={`r${i}`} r={r} />)}
          </div>
          {evens.length > 0 && <div style={{ fontSize: 11.5, color: C.warn, fontWeight: 700, margin: "12px 0 6px" }}>Strefy wyrównane</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 9 }}>
            {evens.map((r, i) => <RoleRow key={`e${i}`} r={r} />)}
          </div>
        </Sec>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 16 }}>
        {ourKey.length > 0 && (
          <Sec title="Nasi kluczowi (forma sezonu)" note="Najwyższy wkład bramkowy (G+A) w rozegranych meczach — na nich opieraliśmy ofensywę.">
            <div style={{ display: "grid", gap: 6 }}>
              {ourKey.map((p) => {
                const sp = squadById[p.id];
                return (
                  <div key={p.id || p.name} className="rp-card" style={{ display: "grid", gridTemplateColumns: "10px 1fr auto auto", gap: 10, alignItems: "center", padding: "7px 12px", background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${lineCol(p)}`, borderRadius: 9 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: lineCol(p) }} title={p.line} />
                    <span className={sp ? "rp-link" : "rp-ink"} style={{ fontSize: 12.5, fontWeight: 600, color: sp ? C.blueHi : C.bone, cursor: sp ? "pointer" : "default", borderBottom: sp ? `1px dotted ${C.blueHi}` : "none" }}
                      onClick={() => { if (sp) { setSel(sp); setView("match"); } }}>
                      {p.name} <span className="rp-dim" style={{ color: C.steel, fontWeight: 400, fontSize: 11 }}>· {ROLE_LABEL[p.role] || p.pos}</span>
                    </span>
                    <span className="rp-dim" style={{ fontSize: 11, color: C.steel }}>{Math.round(p.minutes || 0)}′</span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: C.good }}>{Math.round((p.stats && p.stats.goals) || 0)}G/{Math.round((p.stats && p.stats.assists) || 0)}A</span>
                  </div>
                );
              })}
            </div>
          </Sec>
        )}
        {theirKey.length > 0 && (
          <Sec title="Ich zagrożenia (do pilnowania)" note="Najwyżej oceniani zawodnicy rywala wg RC — newralgiczne punkty do neutralizacji.">
            <div style={{ display: "grid", gap: 6 }}>
              {theirKey.map((p, i) => {
                const tc = tierColor(Number(p.raw));
                return (
                  <div key={p.id || i} className="rp-card" style={{ display: "grid", gridTemplateColumns: "10px 1fr auto", gap: 10, alignItems: "center", padding: "7px 12px", background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${lineCol(p)}`, borderRadius: 9 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: lineCol(p) }} title={p.line} />
                    <span className="rp-ink" style={{ fontSize: 12.5, fontWeight: 600, color: C.bone }}>
                      {p.name} <span className="rp-dim" style={{ color: C.steel, fontWeight: 400, fontSize: 11 }}>· {ROLE_LABEL[p.role] || p.pos}</span>
                      {i === 0 && <span style={{ marginLeft: 6, fontSize: 9.5, fontWeight: 800, color: C.bad, border: `1px solid ${C.bad}`, borderRadius: 5, padding: "1px 5px", verticalAlign: "middle" }}>GŁÓWNE</span>}
                    </span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 800, color: tc, background: `${tc}22`, border: `1px solid ${tc}55`, borderRadius: 6, padding: "2px 8px", whiteSpace: "nowrap" }}>RC {Number(p.raw)}</span>
                  </div>
                );
              })}
            </div>
          </Sec>
        )}
      </div>

      {/* Stopka z herbem klubu */}
      <div className="rp-foot" style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 24, paddingTop: 12, borderTop: `1px solid ${C.line}` }}>
        {rakowCrest && <Crest id={rakowCrest} size={26} />}
        <span className="rp-ink" style={{ fontSize: 12, fontWeight: 800, color: C.bone }}>Raków Częstochowa</span>
        <span className="rp-dim" style={{ fontSize: 11, color: C.steel }}>· Cyfrowy Bliźniak — raport meczowy</span>
        <span className="rp-dim" style={{ marginLeft: "auto", fontSize: 11, color: C.steel }}>{M.date}</span>
      </div>

      <div className="rp-dim" style={{ fontSize: 10.5, color: C.steel, marginTop: 10, lineHeight: 1.55 }}>
        Raport analityczny post factum na danych StatsBomb (profil stylu + RC vs Ekstraklasa) i wynikach ({recent.source || "—"}). „Analiza faz gry" to fazy MODELOWE liczone z jakości (RC) ról, które w danej fazie decydują — nie minutowy przebieg meczu. Dane zdarzeniowe (xG po minutach, mapa strzałów, momentum) nie wchodzą w ten wariant. Profil fazowy rywala liczony z zawodników rywala obecnych w StatsBomb (próbka {oppPlayers.length} zaw.), nie z całego składu. Eksport: „Eksport PDF" → w oknie druku wybierz „Zapisz jako PDF".
      </div>
    </div>
  );
}

const NAV_SVG = {
  twin: (<><circle cx="9" cy="8" r="3.3"/><path d="M3.5 20v-1a5 5 0 0 1 5-5h1a5 5 0 0 1 5 5v1"/><path d="M16 5.4a3 3 0 0 1 0 5.6"/><path d="M20.5 20v-1a4 4 0 0 0-2.6-3.7"/></>),
  digest: (<><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="11" width="8" height="10" rx="1.5"/><rect x="3" y="14" width="8" height="7" rx="1.5"/></>),
  squadprofile: (<><rect x="3.5" y="11" width="3.6" height="9" rx="1"/><rect x="10.2" y="5" width="3.6" height="15" rx="1"/><rect x="16.9" y="14" width="3.6" height="6" rx="1"/></>),
  problems: (<><path d="M12 3 2 20h20L12 3z"/><line x1="12" y1="10" x2="12" y2="14"/><line x1="12" y1="17" x2="12" y2="17"/></>),
  planpracy: (<><rect x="5" y="3.5" width="14" height="17" rx="2"/><rect x="9" y="2" width="6" height="3.2" rx="1"/><path d="M8.5 11l2 2 4-4.5"/><line x1="8.5" y1="16.5" x2="15.5" y2="16.5"/></>),
  wypozyczeni: (<><path d="M10 7H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-5"/><path d="M14 4h6v6"/><path d="M20 4l-9 9"/></>),
  contracts: (<><rect x="3" y="4.5" width="18" height="16" rx="2"/><line x1="3" y1="9.2" x2="21" y2="9.2"/><line x1="8" y1="2.5" x2="8" y2="6"/><line x1="16" y1="2.5" x2="16" y2="6"/></>),
  values: (<><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></>),
  eval: (<><rect x="6" y="4" width="12" height="16.5" rx="2"/><rect x="9" y="2.4" width="6" height="3.2" rx="1"/><path d="M9.3 13l2 2 3.6-3.8"/></>),
  mecze: (<path d="M3 12h4l3 8 4-16 3 8h4"/>),
  roster: (<><path d="M21 12a9 9 0 1 1-2.6-6.3"/><path d="M21 3.5v4h-4"/></>),
  flags: (<><path d="M5 21V4"/><path d="M5 4.2h11l-2 3 2 3H5"/></>),
  match: (<><circle cx="10.5" cy="10.5" r="6.5"/><line x1="20.5" y1="20.5" x2="15.5" y2="15.5"/></>),
  priorities: (<><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.4"/><circle cx="12" cy="12" r="0.8" fill="currentColor"/></>),
  okazje: (<><circle cx="7.2" cy="7.2" r="2.1"/><circle cx="16.8" cy="16.8" r="2.1"/><line x1="18.5" y1="5.5" x2="5.5" y2="18.5"/></>),
  shortlist: (<><line x1="8.5" y1="6" x2="21" y2="6"/><line x1="8.5" y1="12" x2="21" y2="12"/><line x1="8.5" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.2" fill="currentColor" stroke="none"/></>),
  search: (<><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.3" y2="16.3"/></>),
  watch: (<><path d="M2.2 12S6 5.5 12 5.5 21.8 12 21.8 12 18 18.5 12 18.5 2.2 12 2.2 12z"/><circle cx="12" cy="12" r="3"/></>),
  raport: (<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="16.5" x2="15" y2="16.5"/></>),
  raportmeczu: (<><path d="M14 2.5H7a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5z"/><path d="M14 2.5v5h5"/><circle cx="12" cy="15" r="3.1"/><path d="M12 11.9l2.95 2.14-1.13 3.46h-3.64L9.05 14.04z"/></>),
  shadow: (<><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="12" x2="21" y2="12"/><circle cx="12" cy="12" r="2.4"/></>),
  corr: (<><circle cx="6" cy="6" r="2.3"/><circle cx="18" cy="7" r="2.3"/><circle cx="12" cy="18" r="2.3"/><line x1="7.6" y1="7.6" x2="10.6" y2="15.8"/><line x1="16.4" y1="8.8" x2="13.2" y2="16.2"/><line x1="8.2" y1="6.2" x2="15.7" y2="6.8"/></>),
  opponent: (<path d="M12 3l8 3v5c0 5-3.4 8-8 10-4.6-2-8-5-8-10V6z"/>),
  compare: (<><rect x="3.5" y="4" width="7" height="16" rx="1.5"/><rect x="13.5" y="4" width="7" height="16" rx="1.5"/></>),
  fixtures: (<><rect x="3" y="4.5" width="18" height="16" rx="2"/><line x1="3" y1="9.2" x2="21" y2="9.2"/><line x1="8" y1="2.5" x2="8" y2="6"/><line x1="16" y1="2.5" x2="16" y2="6"/><circle cx="8" cy="14" r="0.9" fill="currentColor" stroke="none"/><circle cx="12" cy="14" r="0.9" fill="currentColor" stroke="none"/><circle cx="16" cy="14" r="0.9" fill="currentColor" stroke="none"/></>),
  events: (<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11.5H12z"/>),
  leagues: (<><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="13"/><line x1="12" y1="9" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1.8" y1="12" x2="6.2" y2="12"/><line x1="9.8" y1="11" x2="14.2" y2="11"/><line x1="17.8" y1="14" x2="22.2" y2="14"/></>),
  metrics: (<><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></>),
  stability: (<><path d="M17 2.5l3.5 3.5L17 9.5"/><path d="M3.5 11V9a3.5 3.5 0 0 1 3.5-3.5h13.5"/><path d="M7 21.5L3.5 18 7 14.5"/><path d="M20.5 13v2a3.5 3.5 0 0 1-3.5 3.5H3.5"/></>),
  help: (<><circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.5 2.5 0 0 1 4.9.6c0 1.7-2.4 2-2.4 3.4"/><circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none"/></>),
};
function NavIcon({ k }) {
  const inner = NAV_SVG[k] || (<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>);
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9"
      strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.95 }} aria-hidden="true">
      {inner}
    </svg>
  );
}

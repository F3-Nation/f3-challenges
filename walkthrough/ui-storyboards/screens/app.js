// The Iron Clad mock: one page, every screen. #scene picks a starting state.
{
const { T, add, dow, AOS, LINES, MINE, PAX, entriesFor } = window.D;
const ME = "Hubcap", TIERS = [["Bronze", 50], ["Silver", 75], ["Gold", 100]];
const $app = document.getElementById("app");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ic = (n) => `<svg class="ic" viewBox="0 0 256 256" aria-hidden="true"><path d="${ICON[n]}"/></svg>`;
const fmt = (d, o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(new Date(d));
const short = (d) => fmt(d, { month: "short", day: "numeric" }), full = (d) => fmt(d, { weekday: "short" }) + ", " + short(d);
const s1 = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`, sum = (a) => a.reduce((t, x) => t + x.p, 0);
const kind = (ao) => AOS.find((a) => a.name === ao)?.kind, isPost = (e) => ["post", "outpost", "dr"].includes(e.line);
const label = (e) => e.line === "fix" ? "Correction by an organizer" : isPost(e) && e.ao ? `Posted at ${e.ao}` : LINES[e.line].n + (e.ao ? `, ${e.ao}` : "");

let S, timer, clip = 0, shown = {}; // shown: the sheet and notice on screen, so only new ones slide in
function fresh(over = {}) {
  const P = {}; PAX.forEach((x, i) => { P[x.name] = entriesFor(x.pts, i, x.quiet); });
  return { r: "log", day: T, ao: {}, E: MINE.slice(), P, pins: ["Dial Tone"], g: "a", b: "a", goal: "Bronze", miles: 11, open: {}, sheet: null, note: null, saving: null, fail: 0, seen: 1, last: 0,
    out: ["Porch Light", "Flat Tire", "Loose Change"], made: [], copied: {}, q: "",
    sp: [{ id: "ruck", n: "Ruck 28", p: 5, d: "28 miles in February", type: "up", unit: "miles", target: 28, from: "2027-02-01", to: "2027-02-28", live: 1, logged: 1 },
      { id: "mar", n: "March special", p: "", d: "", type: "tap", from: "2027-03-01", to: "2027-03-31", live: 0 },
      { id: "hero", n: "Hero WOD", p: 5, d: "Once this season", type: "tap", from: "", to: "", live: 0 }, { id: "ruck13", n: "13.1-mile ruck", p: 10, d: "Once this season", type: "tap", from: "", to: "", live: 0 },
      { id: "nt", n: "Read the New Testament", p: 10, d: "Once this season", type: "tap", from: "", to: "", live: 1, logged: 1 }, { id: "ftl", n: "Read Freed to Lead", p: 10, d: "Once this season", type: "tap", from: "", to: "", live: 1, logged: 1 }, { id: "qs", n: "Q a Q-Source", p: 5, d: "Once this season", type: "tap", from: "", to: "", live: 1 }],
    ...over };
}
const total = () => sum(S.E), others = () => Object.entries(S.P).map(([name, E]) => ({ name, pts: sum(E) })).filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts || (a.name < b.name ? -1 : 1));
const rank = (t) => 1 + others().filter((o) => o.pts > t).length + (total() > t ? 1 : 0), th = (n) => n + ([, "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th");
const tier = (t) => TIERS.filter((x) => t >= x[1]).at(-1)?.[0], next = (t) => TIERS.find((x) => t < x[1]);
const setPts = (map) => { const P = {}; Object.entries(map).forEach(([n, v], i) => { P[n] = entriesFor(v, i); }); return P; };

/* The crest. Its right wing is the climb: Bronze, then Silver, then Gold. */
function climb(t, head) {
  const bars = [["gold", "0 48 224 0 190 68 0 102", 224, (t - 75) / 25], ["silver", "0 122 172 92 144 148 0 162", 172, (t - 50) / 25], ["bronze", "0 182 128 166 98 208 0 224", 128, t / 50]];
  const wing = bars.map(([k, p, w, f]) => { const id = "c" + ++clip; return `<clipPath id="${id}"><polygon points="${p}"/></clipPath><rect clip-path="url(#${id})" width="${w * Math.max(0, Math.min(1, f))}" height="230" fill="var(--tier-${k})"/><polygon points="${p}" fill="none" stroke="var(--plate-line)" stroke-width="5"/>`; }).join("");
  return head ? `<svg class="mk" viewBox="16 40 634 750" aria-hidden="true"><path fill="var(--on-plate)" fill-rule="evenodd" d="${CREST}"/><g transform="translate(418 312) scale(1.02)">${wing}</g></svg>` : `<svg class="wg" viewBox="-4 -4 234 234" aria-hidden="true">${wing}</svg>`;
}
const toGo = (t, E) => { const n = next(t); return t === 0 ? "Your first post starts it" : t < 10 ? `${s1(E.filter(isPost).length, "post")} in. Bronze is at 50` : n ? `${n[1] - t} to ${n[0]}` : "Gold, the top tier"; };
const plate = (name) => { const t = total(); return `<section class="plate full" aria-label="Your total"><div>${name ? `<h1>${name}</h1>` : ""}<p class="num">${t}<span class="sr"> points</span></p><p class="to">${tier(t) && next(t) ? tier(t) + ". " : ""}${toGo(t, S.E)}</p></div>${climb(t, 1)}${climb(t)}</section>`; };

/* Log */
const onDay = (d) => S.E.filter((e) => e.day === d), when = () => S.day === T ? "today" : full(S.day);
function aoNow() {
  if (S.ao[S.day]) return S.ao[S.day];
  const done = onDay(S.day).filter((e) => e.ao && isPost(e)).at(-1); if (done) return done.ao;
  const recent = S.E.filter((e) => e.ao && kind(e.ao) !== "outpost").sort((a, b) => a.day < b.day ? 1 : -1);
  return recent.find((e) => AOS.find((a) => a.name === e.ao).days.includes(dow(S.day)))?.ao || null;
}
function strip() {
  const mon = add(S.day, -((dow(S.day) + 6) % 7)), days = [...Array(7)].map((_, i) => add(mon, i)), posted = (d) => onDay(d).some(isPost), here = days.includes(T);
  return `<div class="wk"><span>${here ? "This week" : "Week of " + short(mon)}</span><span>${mon > "2027-01-01" ? `<button data-a="week:-7">Earlier</button>` : ""}${here ? "" : ` <button data-a="day:${T}">Today</button>`}</span></div>
  <ol class="strip">${days.map((d) => { const off = d > T || d < "2027-01-01"; return `<li><button data-a="day:${d}" ${off ? "disabled" : `aria-pressed="${d === S.day}"`} aria-label="${fmt(d, { weekday: "long", month: "long", day: "numeric" })}, ${off ? "not open yet" : posted(d) ? "posted" : "nothing logged"}"><span>${d === T ? "Today" : fmt(d, { weekday: "short" })}</span><span class="d">${posted(d) ? ic("check") : d.slice(8).replace(/^0/, "")}</span></button></li>`; }).join("")}</ol>${days.slice(0, 6).every(posted) ? `<p class="six">6 Pack</p>` : ""}`;
}
function mainButton() {
  const ao = aoNow(), out = kind(ao) === "outpost", line = out ? "outpost" : "post", pts = s1(LINES[line].p, "point");
  const mine = ao && onDay(S.day).find((e) => e.line === line && e.ao === ao);
  const first = !S.E.length ? `<p class="sm mu">Signed-in PAX can see what you log. Notes stay between you and organizers.</p>` : "";
  if (!ao) return `<button class="go" data-k="go" data-a="aos"><b>Pick your AO</b><span>Then one tap logs your post</span></button><div class="under">${first}</div>`;
  if (mine) return `<div class="go done" tabindex="-1" data-k="go"><b>${ic("check")}Logged</b><span>${ao}, ${when()}, ${pts}</span></div><div class="under"><span class="sm mu">${mine.src ? "Logged by an organizer" : "Second AO? Change it above."}</span>${mine.src ? "" : `<button data-a="undo:${mine.id}" aria-label="Undo ${ao}, ${when()}">Undo</button>`}</div>`;
  return `<button class="go" data-k="go" data-a="log:${line}"><b>${S.saving === line ? "Saving" : "I was there"}</b><span>${ao}, ${when()}, ${pts}</span></button><div class="under">${first}</div>`;
}
function lineRow(id) {
  const L = LINES[id], ao = aoNow(), out = kind(ao) === "outpost"; if (id === "q" && out) return "";
  const hits = S.E.filter((e) => e.line === id && (L.month ? e.day.slice(0, 7) === S.day.slice(0, 7) : e.day === S.day) && (!L.ao || e.ao === ao)), e = hits.at(-1), cap = L.cap || 1, more = hits.length < cap;
  const det = e ? (cap > 1 ? `${hits.length} of ${cap} logged` : e.src ? "Logged by an organizer" : e.day !== S.day ? `Logged ${short(e.day)}` : "Logged") : id === "q" && ao ? `At ${ao}` : L.d;
  return `<li><span class="g"><b>${L.n}</b><small>${det}</small></span>${e && !e.src && e.day === S.day ? `<button class="tx" data-a="undo:${e.id}" aria-label="Undo ${L.n}, ${when()}">Undo</button>` : ""}${more ? `<button class="plus" data-k="${id}" data-a="${L.note ? "ask" : "log"}:${id}" aria-label="Log ${L.n}, ${s1(L.p, "point")}">${S.saving === id ? "..." : "+" + L.p}</button>` : `<span class="ck">${ic("check")}</span>`}</li>`;
}
const group = (g) => Object.keys(LINES).filter((k) => LINES[k].g === g);
const fold = (k, name, det, body) => `<button class="fold" data-k="f${k}" data-a="fold:${k}" aria-expanded="${!!S.open[k]}"><span class="g"><b>${name}</b>${det ? `<small>${det}</small>` : ""}</span>${ic("right")}</button>${S.open[k] ? body : ""}`;
const goalsDone = () => group("goal").filter((k) => S.E.some((e) => e.line === k)).length;
const link = (a, name, det = "") => `<div class="tap"><button data-k="l${a}" data-a="${a}"><span class="g"><b>${name}</b>${det ? `<small>${det}</small>` : ""}</span>${ic("right")}</button></div>`;
const rule = `<div style="border-bottom:1px solid var(--line)"></div>`;
function log() {
  const gd = `${goalsDone()} of 5 done`, dated = !S.E.some((e) => e.line === "ruck");
  const goal = S.g === "a" ? fold("goals", "Season goals", gd + (dated ? ". Ruck 28 ends Feb 28" : ""), goals()) : S.g === "c" ? link("go:goals", "Season goals", gd + (dated ? ". Ruck 28 ends Feb 28" : "")) + rule : dated ? link("go:me", "Ruck 28", "Season goal, ends Feb 28") + rule : "";
  return `<main class="two"><h1 class="sr">Log</h1><div>${plate()}${strip()}<button class="ao" data-k="ao" data-a="aos">${ic("place")}<span>${aoNow() || "No AO picked"}</span><u>${aoNow() ? "Change" : "Pick"}</u></button>${mainButton()}</div>
  <div><h2 style="margin-top:0">Also ${S.day === T ? "today" : "on " + full(S.day)}</h2><ul class="rows">${group("also").map(lineRow).join("")}</ul>${fold("more", "More ways to earn", "Serve, FNG, downrange and 3 more", `<ul class="rows">${group("more").map(lineRow).join("")}</ul>`)}${goal}</div></main>`;
}

/* Season goals */
function goals() {
  const feb = new Set(S.E.filter((e) => isPost(e) && e.day >= "2027-02-01" && kind(e.ao) === "regular").map((e) => e.ao)).size, mon = add(T, -((dow(T) + 6) % 7));
  const six = [...Array(6)].filter((_, i) => S.E.some((e) => e.day === add(mon, i) && isPost(e))).length;
  return `<ul class="rows">${group("goal").sort((a, b) => (LINES[b].dated ? 1 : 0) - (LINES[a].dated ? 1 : 0)).map((k) => { const L = LINES[k], e = S.E.find((x) => x.line === k);
    if (L.target) return `<li><span class="g"><b>${L.n}</b><small>${e ? "Target reached, +5" : `${S.miles} of 28 miles, 5 points. Ends Feb 28`}</small><div class="meter" aria-hidden="true"><i style="width:${Math.min(100, S.miles / 28 * 100)}%"></i></div></span>${e ? `<span class="ck">${ic("check")}</span>` : `<button class="btn" data-k="ruck" data-a="miles" aria-label="Add miles to ${L.n}">Add</button>`}</li>`;
    return `<li><span class="g"><b>${L.n}</b><small>${e ? `Done ${short(e.day)}, +${L.p}` : `${L.p} points`}</small></span>${e ? (e.day === T ? `<button class="tx" data-a="undo:${e.id}" aria-label="Undo ${L.n}">Undo</button>` : "") + `<span class="ck">${ic("check")}</span>` : L.closed ? `<span class="mu sm">${L.d}</span>` : `<button class="btn" data-k="${k}" data-a="log:${k}" aria-label="Mark ${L.n} done, ${L.p} points">${S.saving === k ? "Saving" : "Mark done"}</button>`}</li>`; }).join("")}
  <li><span class="g"><b>Gauntlet</b><small>${feb} of 8 AOs in February for 10 points, or all 8 by March 31 for 5</small></span></li><li><span class="g"><b>6 Pack</b><small>${six} of 6 days this week, 5 points. Up to 2 a season</small></span></li></ul><p class="sm mu" style="margin-top:8px">The Gauntlet and 6 Pack are worked out from your posts.</p>`;
}
const goalsPage = () => `<main>${back("log", "Log")}<h1>Season goals</h1><p class="mu">Tick one when you finish it. You have until March 31.</p>${goals()}</main>`;
const back = (r, name) => `<button class="back" data-a="go:${r}">${ic("left")}${name}</button>`;

/* Board */
const names = (g) => g.length === 1 ? g[0].name : g.length === 2 ? `${g[0].name} and ${g[1].name}` : `${g[0].name} and ${g.length - 1} others`;
const paxRow = (n, det, pts, rk = "", cls = "") => `<li class="tap ${cls}"><button data-a="pax:${esc(n)}">${rk === "" ? "" : `<span class="rk">${rk}</span>`}<span class="g"><b>${esc(n)}</b><small>${det}</small></span><span class="pt">${pts}</span></button></li>`;
const gap = (o, t) => o === t ? "Tied with you" : o > t ? `${o - t} ahead` : `${t - o} back`;
function around() {
  const t = total(), O = others(); if (!t) return `<div class="info"><p class="b">Log one post to join the board.</p><p class="sm">Your place shows here once you have a point.</p></div>`;
  const up = O.filter((o) => o.pts > t), dn = O.filter((o) => o.pts < t), tie = O.filter((o) => o.pts === t), a = up.filter((o) => o.pts === up.at(-1).pts), b = dn.filter((o) => o.pts === dn[0].pts);
  const say = !up.length ? (tie.length ? `Tied for first with ${names(tie)}` : `Out front by ${t - dn[0].pts}`) : tie.length ? `Tied with ${names(tie)}` : toGo(t, S.E);
  const row = (g) => g.length ? (g.length === 1 ? paxRow(g[0].name, gap(g[0].pts, t), g[0].pts, rank(g[0].pts)) : `<li><span class="rk">${rank(g[0].pts)}</span><span class="g"><b>${names(g)}</b><small>${gap(g[0].pts, t)}</small></span><span class="pt">${g[0].pts}</span></li>`) : "";
  return `<ul class="rows">${row(a)}<li class="you"><span class="rk">${rank(t)}</span><span class="g"><b>You</b><small>${say}</small></span><span class="pt">${t}</span></li>${row(b)}</ul>`;
}
const pinned = () => S.pins.length ? `<ul class="rows">${S.pins.map((n) => { const p = sum(S.P[n] || []); return paxRow(n, total() ? gap(p, total()) : s1(p, "point"), p, rank(p)); }).join("")}</ul>` : `<p class="mu">Open any PAX and pin them to track them here. Only you see your pins.</p>`;
const everyone = (tap = 1) => { const t = total(), all = [...others(), ...(t ? [{ name: tap ? "You" : ME, pts: t, me: 1 }] : [])].sort((a, b) => b.pts - a.pts || (a.name < b.name ? -1 : 1)); return `<ol class="rows">${all.map((o) => tap && !o.me ? paxRow(o.name, tier(o.pts) || `${50 - o.pts} to Bronze`, o.pts, rank(o.pts)) : `<li class="${tap ? "you" : ""}"><span class="rk">${rank(o.pts)}</span><span class="g"><b>${o.name}</b><small>${tier(o.pts) || (tap ? `${50 - o.pts} to Bronze` : "On the way to Bronze")}</small></span><span class="pt">${o.pts}</span></li>`).join("")}</ol>`; };
const boardPlate = () => { const all = [total(), ...others().map((o) => o.pts)].filter((n) => n > 0); return `<section class="plate full" aria-label="Everyone together"><div><h1>Board</h1><p class="num">${all.reduce((a, b) => a + b, 0).toLocaleString("en-US")}<span class="sr"> points</span></p><p class="to">points from ${all.length} PAX</p></div>${climb(100, 1)}${climb(100)}</section>`; };
const board = () => S.b === "b" ? `<main>${boardPlate()}<p class="mu" style="margin-top:16px">Tap a PAX to see what they have logged.</p>${everyone()}</main>` : `<main class="two">${boardPlate()}<div><h2>Around you</h2>${around()}<h2>Pinned</h2>${pinned()}</div><div><h2>Everyone</h2>${everyone()}</div></main>`;
const pub = () => `<main class="pub"><section class="plate"><div><h1>Iron Clad 2027</h1><p class="mu">F3 Muletown<br>January 1 to March 31</p></div>${climb(100, 1)}</section><h2>Board</h2>${everyone(0)}<div class="info"><p class="b">PAX: open your personal link to log.</p><p class="sm">Lost it? Ask an organizer for a new one.</p></div></main>`;

/* One PAX page: mine and everyone else's */
const stats = (E) => { const c = (k) => E.filter((e) => e.line === k).length, ao = new Set(E.filter((e) => isPost(e) && e.ao).map((e) => e.ao)).size; return `<section class="stats" aria-label="Season so far">${[[E.filter(isPost).length, "post"], [c("q"), "Q"], [ao, "AO"], [c("fng"), "FNG"]].map(([n, w]) => `<div><p class="num">${n}</p><p class="sm mu">${w}${n === 1 ? "" : "s"}</p></div>`).join("")}</section>`; };
function history(E, mode, lim = 5) {
  const days = [...new Set(E.map((e) => e.day))].sort().reverse(), show = S.open.all ? days : days.slice(0, lim);
  return show.map((d) => `<h3 class="day sm">${full(d)}</h3><ul class="rows">${E.filter((e) => e.day === d).map((e) => `<li><span class="g"><b>${esc(label(e))}</b>${e.src && mode !== "pax" && e.line !== "fix" ? "<small>Logged by an organizer</small>" : ""}${e.note && mode !== "pax" ? `<small>Note: ${esc(e.note)}</small>` : ""}</span><span class="pt">${e.p < 0 ? "" : "+"}${e.p}</span>${mode === "me" && !e.src ? `<button class="tx" data-a="undo:${e.id}" aria-label="Undo ${esc(label(e))}, ${full(d)}">Undo</button>` : mode === "org" ? `<button class="tx" data-a="void:${e.id}" aria-label="Void ${esc(label(e))}, ${full(d)}">Void</button>` : ""}</li>`).join("")}</ul>`).join("") + (days.length > lim && !S.open.all ? `<button class="tx" data-a="fold:all">Show ${days.length - lim} earlier days</button>` : "");
}
function aoList(E, mine) {
  const seen = [...new Set(E.filter((e) => isPost(e) && e.ao).map((e) => e.ao))].sort(), left = AOS.filter((a) => a.kind === "regular" && !seen.includes(a.name)).map((a) => a.name);
  return seen.length ? fold("aos", mine ? "AOs you have posted at" : "AOs posted at", s1(seen.length, "AO") + (mine && left.length ? `, ${left.length} to go for the season Gauntlet` : ""), `<ul class="rows">${seen.map((a) => `<li><span class="g"><b>${a}</b></span>${ic("check")}</li>`).join("")}${mine ? left.map((a) => `<li><span class="g mu">${a}</span><span class="sm mu">To go</span></li>`).join("") : ""}</ul>`) : "";
}
function me() {
  const t = total(), n = next(t), want = TIERS.find((x) => x[0] === S.goal), aim = want[1] > t ? want : n, pace = aim && Math.ceil((aim[1] - t) / 7);
  const h2h = `<h2>Around you</h2>${around()}<h2>Pinned</h2>${pinned()}`;
  return `<main class="two"><div>${plate(ME)}${S.E.length ? stats(S.E) + aoList(S.E, 1) : ""}${S.b !== "a" ? h2h : ""}${S.b === "c" ? fold("board", "Everyone", "The full leaderboard", everyone()) : ""}${S.g === "b" ? `<h2>Season goals</h2>${goals()}` : S.g === "c" ? link("go:goals", "Season goals", `${goalsDone()} of 5 done`) + rule : ""}</div>
  <div><h2 tabindex="-1" data-k="hist">Your history</h2><p class="sm mu">Signed-in PAX can see this list. Notes stay between you and organizers.</p>${S.E.length ? history(S.E, "me", 4) : "<p>Nothing logged yet.</p>"}
  <h2 id="goal">Your goal</h2><div class="seg" role="radiogroup" aria-labelledby="goal">${TIERS.map((x) => `<button role="radio" aria-checked="${S.goal === x[0]}" data-k="g${x[0]}" data-a="aim:${x[0]}">${x[0]}<br><span class="sm">${x[1]}</span></button>`).join("")}</div>${pace && pace <= 10 ? `<p style="margin-top:8px">About ${s1(pace, "point")} a week from here gets you to ${aim[0]}.</p>` : ""}
  <h2>More</h2>${link("go:score", "Scorecard", "Every way to earn points")}${rule}${link("theme", "Theme", document.documentElement.dataset.theme === "dark" ? "Dark" : "Light")}${rule}${link("mock:A calendar reminder downloads here", "Daily reminder", "Adds one to your calendar")}${rule}${link("mock:The install steps open here", "Put Iron Clad on your home screen")}${rule}</div></main>`;
}
function paxPage() {
  const n = S.arg, E = S.P[n] || [], p = sum(E), t = total(), on = S.pins.includes(n), from = S.b === "c" ? ["me", "Me"] : ["board", "Board"];
  return `<main class="two"><div>${back(...from)}<section class="plate" aria-label="Their total"><div><h1>${esc(n)}</h1><p class="num">${p}<span class="sr"> points</span></p><p class="to">${p ? th(rank(p)) : "No points yet"}${tier(p) ? `, ${tier(p)}` : ""}</p></div>${climb(p, 1)}${climb(p)}</section>${t && p ? `<p class="b" style="margin-top:12px">${p === t ? "Tied with you" : p > t ? `${p - t} ahead of you` : `${t - p} behind you`}</p>` : ""}<button class="btn w" style="margin-top:12px" data-k="pin" data-a="pin:${esc(n)}">${ic("pin")}${on ? "Unpin" : "Pin to track"}</button>${stats(E)}${aoList(E)}</div><div><h2>Activity</h2>${history(E, "pax", 6)}<p class="sm mu" style="margin-top:12px">Notes are only for ${esc(n)} and organizers.</p></div></main>`;
}
const score = () => `<main>${back("me", "Me")}<h1>Scorecard</h1><h2>Any day</h2><ul class="rows"><li><span class="g"><b>Post at an AO</b><small>Once per AO a day. Black Ops AOs count</small></span><span class="pt">1</span></li><li><span class="g"><b>Post at an Outpost</b><small>Pick it as your AO</small></span><span class="pt">3</span></li>${[...group("also"), ...group("more")].map((k) => `<li><span class="g"><b>${LINES[k].n}</b><small>${LINES[k].d}</small></span><span class="pt">${LINES[k].p}</span></li>`).join("")}</ul><h2>Season goals</h2><ul class="rows">${group("goal").map((k) => `<li><span class="g"><b>${LINES[k].n}</b></span><span class="pt">${LINES[k].p}</span></li>`).join("")}<li><span class="g"><b>Gauntlet</b><small>Every AO in one month</small></span><span class="pt">10</span></li><li><span class="g"><b>Modified Gauntlet</b><small>Every AO over the season</small></span><span class="pt">5</span></li><li><span class="g"><b>6 Pack</b><small>Monday to Saturday, up to 2 a season</small></span><span class="pt">5</span></li></ul><h2>Tiers</h2><ul class="rows">${TIERS.map((x) => `<li><span class="g"><b>${x[0]}</b></span><span class="pt">${x[1]}</span></li>`).join("")}</ul></main>`;

/* Organizer */
const lastDay = (n) => (S.P[n] || []).map((e) => e.day).sort().at(-1), quiet = () => Object.keys(S.P).filter((n) => lastDay(n) && lastDay(n) < add(T, -13));
function orgHome() {
  const need = S.clear ? [] : [S.out.length && ["go:orgout", `${S.out.length} PAX have not signed in yet`, "Make each a new link"], !S.sp.find((x) => x.id === "mar").p && ["sp:mar", "March special has no points yet", "It opens March 1"], ["go:orgatt", "Attendance sync stopped", "It last ran Monday"], quiet().length && ["go:orgquiet", `${quiet().length} PAX quiet for two weeks`, "Worth a text"]].filter(Boolean);
  return `<main><p class="mu">Organizer</p><h1>Home</h1><h2>Needs attention</h2>${need.length ? `<div>${need.map((x) => link(...x) + rule).join("")}</div>` : `<div class="info"><p class="b">Nothing needs you.</p><p class="sm">New things show here as they come up.</p></div>`}<div class="pair"><button class="btn solid" data-a="go:orgadd">Add PAX</button><button class="btn" data-a="sp:new">New special</button></div><p class="mu">${others().length} of ${Object.keys(S.P).length + S.out.length} PAX have logged this season.</p></main>`;
}
const copyRow = (n) => `<li><span class="g"><b>${esc(n)}</b><small>${S.copied[n] ? "Copied. Paste it in a text or Slack" : "Personal link ready"}</small></span><button class="btn" data-k="c${esc(n)}" data-a="copy:${esc(n)}" aria-label="Copy the link for ${esc(n)}">${S.copied[n] ? ic("check") + "Copied" : ic("copy") + "Copy link"}</button></li>`;
const orgAdd = () => `<main>${back("orghome", "Home")}<h1>Add PAX</h1>${S.made.length ? `<div role="status"><h2>${s1(S.made.length, "link")} to send</h2><p class="mu">Each link shows once. Copy it now and send it to that PAX.${S.skip ? ` ${S.skip} already on the roster.` : ""}</p><ul class="rows">${S.made.map(copyRow).join("")}</ul></div><button class="btn w" style="margin-top:16px" data-a="again">Add more PAX</button>` : `<label for="names">F3 names, one per line</label><textarea class="in" id="names" rows="5">${esc(S.draft || "")}</textarea>${S.err ? `<p class="err" role="alert">${S.err}</p>` : ""}<p class="sm mu" style="margin:8px 0 16px">Names already on the roster are skipped.</p><button class="btn solid w" data-a="addpax">Add and make links</button>`}</main>`;
const orgOut = () => `<main>${back("orghome", "Home")}<h1>Not signed in yet</h1><p class="mu">Making a new link stops the old one from working. Send the new one.</p><ul class="rows">${S.out.map((n) => S.copied[n] !== undefined ? copyRow(n) : `<li><span class="g"><b>${esc(n)}</b><small>Added Feb 5</small></span><button class="btn" data-k="n${esc(n)}" data-a="newlink:${esc(n)}" aria-label="Make a new link for ${esc(n)}">New link</button></li>`).join("")}</ul></main>`;
const orgQuiet = () => `<main>${back("orghome", "Home")}<h1>Quiet for two weeks</h1><ul class="rows">${quiet().map((n) => orgPaxRow(n)).join("")}</ul></main>`;
const orgPaxRow = (n) => `<li class="tap"><button data-a="orgpax:${esc(n)}"><span class="g"><b>${esc(n)}</b><small>${lastDay(n) ? "Last logged " + full(lastDay(n)) : "Has not signed in yet"}</small></span><span class="pt">${sum(S.P[n] || [])}</span></button></li>`;
const roster = () => [...Object.keys(S.P), ...S.out].filter((n) => n.toLowerCase().includes(S.q.toLowerCase())).sort().map(orgPaxRow).join("") || "<li>No PAX by that name.</li>";
const orgList = () => `<main><h1>PAX</h1><label for="find">Find a PAX</label><input class="in" id="find" type="search" autocomplete="off" value="${esc(S.q)}"><ul class="rows" id="roster" style="margin-top:8px">${roster()}</ul><div class="pair"><button class="btn solid" data-a="go:orgadd">Add PAX</button></div></main>`;
function orgPax() {
  const n = S.arg, E = S.P[n] || [], p = sum(E);
  return `<main class="two"><div>${back("orglist", "PAX")}<h1>${esc(n)}</h1><p class="mu">${p ? `${s1(p, "point")}, ${th(rank(p))}. Last logged ${full(lastDay(n))}` : "Nothing logged yet"}</p><div style="margin-top:12px">${S.copied[n] !== undefined ? `<ul class="rows">${copyRow(n)}</ul>` : link(`newlink:${esc(n)}`, "Make a new link", "The old link stops working")}${rule}${link("osheet:fix", "Correct points", "Add or take away, with a reason")}${rule}${link("osheet:for", "Log for them", "Any day of the season")}${rule}${link("osheet:name", "Rename or hide")}${rule}</div></div><div><h2>History</h2>${E.length ? history(E, "org", 5) : "<p>Nothing logged yet.</p>"}</div></main>`;
}
const spSum = (x) => x.p === "" ? "No points yet" : `${s1(+x.p, "point")}, ${x.type === "up" ? `once you reach ${x.target || "?"} ${esc(x.unit || "")}` : "once this season"}`;
const spDates = (x) => x.from || x.to ? `${x.from ? short(x.from) : "Jan 1"} to ${x.to ? short(x.to) : "Mar 31"}` : "All season";
const orgSp = () => `<main><h1>Specials</h1><div class="pair"><button class="btn solid" data-a="sp:new">New special</button></div>${[["Live", 1], ["Hidden", 0]].map(([h, v]) => `<h2>${h}</h2>${S.sp.filter((x) => !!x.live === !!v).map((x) => link("sp:" + x.id, esc(x.n), `${spSum(x)}. ${spDates(x)}`) + rule).join("")}`).join("")}<h2>Daily lines</h2>${link("mock:The daily lines open here, with the same form", "Posts, Qs, 2ndF and 8 more", "Points and wording")}${rule}</main>`;
const spPreview = (x) => `<h2 style="margin-top:0">PAX will see</h2><div style="border:1px solid var(--line-strong);border-radius:var(--radius);padding:0 12px;margin-top:8px"><div class="row" style="border:0"><span class="g"><b>${esc(x.n || "Name")}</b><small>${x.type === "up" ? `0 of ${x.target || "?"} ${esc(x.unit || "")}, ` : ""}${x.p === "" ? "No points yet" : s1(+x.p, "point")}</small>${x.d ? `<small>${esc(x.d)}</small>` : ""}</span><span class="btn" aria-hidden="true">${x.type === "up" ? "Add" : "Mark done"}</span></div></div><p class="sm mu" style="margin-top:6px">${spDates(x)}. ${x.live ? "Live." : "Hidden from PAX."}${x.logged && x.p !== "" && String(x.p) !== String(x.was) ? ` Shows ${s1(+x.was, "point")} until tomorrow.` : ""}</p>`;
function spEdit() {
  const x = S.ed, f = (k, l, o = "") => `<div><label for="${k}">${l}</label><input class="in" id="${k}" data-f="${k}" value="${esc(x[k] ?? "")}" ${o}></div>`, seg = (k, l, a) => `<div><label id="l${k}">${l}</label><div class="seg" role="radiogroup" aria-labelledby="l${k}">${a.map(([v, t]) => `<button role="radio" aria-checked="${String(x[k] ?? 0) === String(v)}" data-k="${k}${v}" data-a="seg:${k}:${v}">${t}</button>`).join("")}</div></div>`;
  return `<main class="two sp"><div class="full">${back("orgsp", "Specials")}<h1>${x.id ? esc(x.n) : "New special"}</h1></div><div class="form">${f("n", "Name")}${x.logged ? `<p class="sm mu" style="margin-top:16px">PAX ${x.type === "up" ? `add up to ${x.target} ${x.unit}` : "log it with one tap"}. This cannot change now that it has been logged.</p>` : seg("type", "How PAX log it", [["tap", "One tap"], ["up", "Add up"]])}${x.type === "up" && !x.logged ? `<div class="two-in">${f("target", "Target", 'inputmode="numeric"')}${f("unit", "Counted in", 'placeholder="miles"')}</div>` : ""}${f("p", "Points", 'inputmode="numeric"')}<p class="sm mu" id="when" style="margin-top:6px">${whenText()}</p><div class="two-in">${f("from", "First day", 'type="date" min="2027-01-01" max="2027-03-31"')}${f("to", "Last day", 'type="date" min="2027-01-01" max="2027-03-31"')}</div>${f("d", "The rule, in one sentence")}${seg("live", "Who can see it", [["0", "Hidden"], ["1", "Live"]])}${fold("spmore", "More options", "", `<div class="row"><label for="nt" style="margin:0" class="g">PAX must add a short note</label><input type="checkbox" id="nt" style="width:24px;height:24px"></div>${x.id ? `<button class="tx" data-a="mock:Retire asks once, then moves it off the log. Points already earned stay">Retire this special</button>` : ""}`)}${S.err ? `<p class="err" role="alert">${S.err}</p>` : ""}<button class="btn solid w" style="margin-top:16px" data-a="spsave">Save</button></div><div class="pre"><div class="info" id="preview">${spPreview(x)}</div></div></main>`;
}
const whenText = () => S.ed.logged ? (String(S.ed.p) !== String(S.ed.was) && S.ed.p !== "" ? `${s1(+S.ed.was, "point")} today, ${S.ed.p} from tomorrow. Points already earned stay.` : "PAX have logged this. A new number starts tomorrow.") : "Between 0 and 100.";
const orgMore = () => `<main><h1>More</h1>${link("go:orgaos", "AOs", "Names, days and Outposts")}${rule}${link("go:orgact", "Activity", "The latest entries, with who made them")}${rule}${link("go:orgatt", "Attendance", "Stopped since Monday")}${rule}${link("theme", "Theme", document.documentElement.dataset.theme === "dark" ? "Dark" : "Light")}${rule}${link("mock:You would be signed out here", "Sign out")}${rule}</main>`;
const DN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const orgAos = () => `<main>${back("orgmore", "More")}<h1>AOs</h1>${AOS.map((a) => link("osheet:ao:" + a.name, a.name, a.days.map((d) => DN[d]).join(", ") + (a.kind === "black" ? ". Black Ops" : a.kind === "outpost" ? ". Outpost, 3 points" : "")) + rule).join("")}</main>`;
const orgAct = () => `<main>${back("orgmore", "More")}<h1>Activity</h1><ul class="rows">${Object.entries(S.P).flatMap(([n, E]) => E.map((e) => ({ n, e }))).sort((a, b) => a.e.day < b.e.day ? 1 : -1).slice(0, 14).map(({ n, e }) => paxRowOrg(n, `${label(e)}, ${full(e.day)}`, "+" + e.p)).join("")}</ul></main>`;
const paxRowOrg = (n, det, v) => `<li class="tap"><button data-a="orgpax:${esc(n)}"><span class="g"><b>${esc(n)}</b><small>${esc(det)}</small></span><span class="pt">${v}</span></button></li>`;
const orgAtt = () => `<main>${back("orghome", "Home")}<h1>Attendance</h1><div class="info"><p class="b">The daily sync last ran Monday, Feb 8.</p><p class="sm">It reads backblasts from F3 Nation. PAX can still log, and no points are lost.</p></div><div class="pair"><button class="btn" data-a="mock:The sync would run here">Run it now</button></div></main>`;

/* Sheets */
function sheet() {
  const x = S.sheet; if (!x) return ""; let h, b;
  if (x === "aos") { const all = S.open.allaos, L = AOS.filter((a) => all || a.days.includes(dow(S.day))); h = `Where, ${when()}?`;
    b = `<ul class="rows">${L.map((a) => `<li class="tap"><button data-a="ao:${a.name}"><span class="g"><b>${a.name}</b>${a.kind === "black" ? "<small>Black Ops</small>" : ""}</span><span class="${a.kind === "outpost" ? "b" : "mu sm"}">${a.kind === "outpost" ? "3 points" : "1 point"}</span>${a.name === aoNow() ? ic("check") : ""}</button></li>`).join("")}</ul>${all ? "" : `<button class="tx" data-a="fold:allaos">Show all AOs</button>`}`; }
  else if (x.startsWith("ask:")) { const L = LINES[x.slice(4)]; h = L.n; b = `<p class="mu">${L.d}</p><label for="nn">${L.note}</label><input class="in" id="nn" autocomplete="off"><p class="sm mu" style="margin:6px 0 16px">Only you and organizers see this.</p><p class="err" role="alert" id="nerr"></p><button class="btn solid w" data-a="asked:${x.slice(4)}">Log it, ${s1(L.p, "point")}</button>`; }
  else if (x === "miles") { h = "Ruck 28"; b = `<p class="mu">${S.miles} of 28 miles so far</p><label for="nn">Miles to add</label><input class="in" id="nn" inputmode="decimal" autocomplete="off"><p class="err" role="alert" id="nerr"></p><button class="btn solid w" style="margin-top:16px" data-a="milesadd">Add miles</button>`; }
  else if (x === "fix") { h = "Correct points"; b = `<div class="seg" role="radiogroup" aria-label="Add or take away" style="margin-top:12px">${[["1", "Add"], ["-1", "Take away"]].map(([v, t]) => `<button role="radio" aria-checked="${(S.sign || "1") === v}" data-k="s${v}" data-a="sign:${v}">${t}</button>`).join("")}</div><div class="two-in"><div><label for="fp">Points</label><input class="in" id="fp" inputmode="numeric"></div><div><label for="fd">Day</label><input class="in" id="fd" type="date" value="${T}"></div></div><label for="nn">Reason</label><input class="in" id="nn"><p class="sm mu" style="margin:6px 0 16px">${esc(S.arg)} sees the reason. Other PAX do not.</p><p class="err" role="alert" id="nerr"></p><button class="btn solid w" data-a="fixsave">Save correction</button>`; }
  else if (x === "for") { h = `Log for ${esc(S.arg)}`; b = `<label for="fl">What</label><select class="in" id="fl">${["post", ...group("also"), ...group("more")].map((k) => `<option value="${k}">${LINES[k].n}, ${LINES[k].p}</option>`).join("")}</select><div class="two-in"><div><label for="fa">AO</label><select class="in" id="fa">${AOS.map((a) => `<option>${a.name}</option>`).join("")}</select></div><div><label for="fd">Day</label><input class="in" id="fd" type="date" value="${T}"></div></div><button class="btn solid w" style="margin-top:16px" data-a="forsave">Log it</button>`; }
  else if (x === "name") { h = "Rename or hide"; b = `<label for="nn">F3 name</label><input class="in" id="nn" value="${esc(S.arg)}"><div class="row" style="margin-top:12px"><label for="hd" class="g" style="margin:0">Hide from the board and block sign-in</label><input type="checkbox" id="hd" style="width:24px;height:24px"></div><button class="btn solid w" style="margin-top:16px" data-a="mock:The new name would be saved">Save</button>`; }
  else { const a = AOS.find((y) => "ao:" + y.name === x); h = a.name; b = `<label id="lk">Kind</label><div class="seg" role="radiogroup" aria-labelledby="lk">${[["regular", "Regular"], ["black", "Black Ops"], ["outpost", "Outpost"]].map(([v, t]) => `<button role="radio" aria-checked="${a.kind === v}">${t}</button>`).join("")}</div><label id="ld">Meets on</label><div class="seg" aria-labelledby="ld" style="gap:4px">${DN.map((d, i) => `<button role="checkbox" aria-checked="${a.days.includes(i)}" aria-label="${d}">${d}</button>`).join("")}</div><button class="btn solid w" style="margin-top:16px" data-a="mock:The AO would be saved">Save</button>`; }
  return `<div class="shade" data-shade><section class="sheet ${x === shown.sheet ? "" : "enter"}" role="dialog" aria-modal="true" aria-label="${h}"><header><h2 tabindex="-1" data-k="sheet">${h}</h2><button data-a="close" aria-label="Close">${ic("x")}</button></header>${b}</section></div>`;
}
const note = () => S.note ? `<div class="note ${S.note.bad ? "bad" : ""} ${S.note === shown.note ? "" : "enter"}">${ic(S.note.bad ? "warn" : S.note.i || "check")}<p>${esc(S.note.t)}</p>${S.note.a ? `<button class="tx" data-a="${S.note.a[0]}">${S.note.a[1]}</button>` : ""}<button class="tx" data-a="hush" aria-label="Close this message">${ic("x")}</button></div>` : "";
const bar = () => { const org = S.r.startsWith("org") || S.r === "sp"; if (S.r === "pub") return "";
  const L = org ? [["orghome", "Home", "home", ["orgadd", "orgout", "orgquiet"]], ["orglist", "PAX", "pax", ["orgpax"]], ["orgsp", "Specials", "star", ["sp"]], ["orgmore", "More", "more", ["orgaos", "orgact", "orgatt"]]] : [["log", "Log", "log", []], ...(S.b === "c" ? [] : [["board", "Board", "board", ["pax"]]]), ["me", "Me", "me", ["score", ...(S.b === "c" ? ["pax"] : [])]]];
  return `<nav class="bar" aria-label="${org ? "Organizer" : "Main"}"><div class="brand">${climb(org ? 0 : total(), 1)}<div>Iron Clad 2027</div></div>${L.map(([r, n, i, also]) => `<button data-k="t${r}" data-a="go:${r}" ${S.r === r || also.includes(S.r) ? 'aria-current="page"' : ""}>${ic(i)}${n}</button>`).join("")}</nav>`; };
const PAGES = { log, goals: goalsPage, board, pub, me, pax: paxPage, score, orghome: orgHome, orgadd: orgAdd, orgout: orgOut, orgquiet: orgQuiet, orglist: orgList, orgpax: orgPax, orgsp: orgSp, sp: spEdit, orgmore: orgMore, orgaos: orgAos, orgact: orgAct, orgatt: orgAtt };

function draw(focus) {
  if (focus === "sheet") S.from = document.activeElement?.dataset?.k;
  const k = focus || document.activeElement?.dataset?.k, id = document.activeElement?.id, y = scrollY; clip = 0;
  $app.innerHTML = `<div class="app"><div style="flex:1" ${S.sheet ? "inert" : ""}>${PAGES[S.r]()}</div><div ${S.sheet ? "inert" : ""} style="display:contents">${bar()}</div></div>${note()}${sheet()}`;
  shown = { sheet: S.sheet, note: S.note };
  scrollTo(0, y); const el = k ? $app.querySelector(`[data-k="${CSS.escape(k)}"]`) : id ? document.getElementById(id) : null; el?.focus({ preventScroll: true });
}
const say = (t) => { document.getElementById("live").textContent = t; };
const go = (r, more = {}) => { Object.assign(S, { r, sheet: null, note: null, err: null }, more); S.open.all = 0; draw(); scrollTo(0, 0); };

function save(line, extra = {}) {
  if (S.saving) return; S.saving = line; S.note = null; draw(); const L = LINES[line], was = tier(total());
  clearTimeout(timer); timer = setTimeout(() => {
    S.saving = null;
    if (S.fail) { S.fail = 0; S.note = { bad: 1, t: "That did not save. Check your signal.", a: ["log:" + line, "Try again"] }; say(S.note.t); return draw(); }
    const goal = L.g === "goal", ao = ["post", "outpost", "q"].includes(line) ? aoNow() : null, day = goal ? T : S.day;
    S.E = [...S.E, { id: line + Date.now(), day, line, ao, p: L.p, ...extra }]; S.last = Date.now();
    const now = tier(total()); if (now !== was) S.note = { i: "medal", t: `You reached ${now}. ${total()} points.` };
    say(`Logged ${L.n}, ${s1(L.p, "point")}.${now !== was ? ` You reached ${now}.` : ""}`); draw();
  }, 450);
}
const A = {
  go: (r) => go(r, r === "log" ? { day: T } : {}), day: (d) => { S.day = d; draw(); }, week: (n) => { const d = add(S.day, +n); S.day = d < "2027-01-01" ? "2027-01-01" : d; draw(); },
  aos: () => { S.sheet = "aos"; S.open.allaos = 0; draw("sheet"); }, ao: (n) => { S.ao[S.day] = n; S.sheet = null; draw("go"); }, close: () => { S.sheet = null; draw(S.from); }, hush: () => { S.note = null; draw(); },
  log: (l) => save(l), fold: (k) => { S.open[k] = !S.open[k]; draw(); },
  undo: (id) => { if (Date.now() - S.last < 1000) return; const e = S.E.find((x) => x.id === id); S.E = S.E.filter((x) => x.id !== id); S.note = S.r === "log" ? null : { t: `Undone: ${label(e)}, ${short(e.day)}.` }; say(`Undone. ${label(e)}.`); draw(S.r !== "log" ? "hist" : isPost(e) && e.line !== "dr" ? "go" : e.line); },
  ask: (l) => { S.sheet = "ask:" + l; draw("sheet"); }, asked: (l) => { const v = val("nn"); if (!v) return bad("Add a short note first."); S.sheet = null; save(l, { note: v }); },
  miles: () => { S.sheet = "miles"; draw("sheet"); }, milesadd: () => { const v = +val("nn"); if (!(v > 0)) return bad("Enter miles above 0, like 3 or 2.5."); S.miles += v; S.sheet = null; if (S.miles >= 28) save("ruck"); else { S.note = { t: `${S.miles} of 28 miles.` }; draw(); } },
  pax: (n) => go("pax", { arg: n }), pin: (n) => { const on = S.pins.includes(n); S.pins = on ? S.pins.filter((x) => x !== n) : [...S.pins, n]; say(on ? "Unpinned" : "Pinned"); draw(); }, aim: (t) => { S.goal = t; draw(); },
  theme: () => { const r = document.documentElement; r.dataset.theme = r.dataset.theme === "dark" ? "light" : "dark"; draw(); }, mock: (t) => { S.sheet = null; S.note = { t: t + "." }; draw(); },
  addpax: () => { const all = val("names").split("\n").map((x) => x.trim()).filter(Boolean), have = [...Object.keys(S.P), ...S.out, ME].map((x) => x.toLowerCase()), add2 = [...new Set(all)].filter((x) => !have.includes(x.toLowerCase())); if (!add2.length) { S.draft = val("names"); S.err = all.length ? "Everyone on that list is already on the roster." : "Type at least one F3 name."; return draw(); } S.err = null; S.made = add2; S.skip = all.length - add2.length; S.out = [...S.out, ...add2]; draw(); }, again: () => { S.made = []; S.draft = ""; draw(); },
  copy: (n) => { S.copied[n] = 1; say(`Link for ${n} copied`); draw(); }, newlink: (n) => { S.copied[n] = 0; draw("c" + n); }, orgpax: (n) => go("orgpax", { arg: n }), osheet: (x) => { S.sheet = x; draw("sheet"); }, sign: (v) => { const p = val("fp"), r = val("nn"); S.sign = v; draw(); document.getElementById("fp").value = p; document.getElementById("nn").value = r; },
  fixsave: () => { const p = Math.round(+val("fp")), why = val("nn"); if (!(p > 0)) return bad("Enter points, from 1 up."); if (!why) return bad("Add a reason."); S.P[S.arg] = [...(S.P[S.arg] || []), { id: "fix" + Date.now(), day: val("fd"), line: "fix", p: p * +(S.sign || 1), note: why, src: "org" }]; S.sheet = null; S.note = { t: "Correction saved." }; draw(); },
  forsave: () => { const l = val("fl"), ao = ["post", "q"].includes(l) ? val("fa") : null, line = l === "post" && kind(ao) === "outpost" ? "outpost" : l; S.P[S.arg] = [...(S.P[S.arg] || []), { id: "for" + Date.now(), day: val("fd"), line, ao, p: LINES[line].p, src: "org" }]; S.sheet = null; S.note = { t: `Logged for ${S.arg}.` }; draw(); },
  void: (id) => { S.P[S.arg] = S.P[S.arg].filter((e) => e.id !== id); S.note = { t: "Entry voided." }; draw(); },
  sp: (id) => { const x = S.sp.find((y) => y.id === id); go("sp", { ed: x ? { ...x, was: x.p } : { n: "", p: "", d: "", type: "tap", from: "", to: "", live: 0 } }); },
  seg: (a) => { const [k, v] = a.split(":"); S.ed[k] = k === "live" ? +v : v; draw(); },
  spsave: () => { const x = S.ed, p = String(x.p).trim(); S.err = !x.n.trim() ? "Give it a name." : x.live && p === "" ? "Set points before it goes live." : p !== "" && !/^\d{1,3}$/.test(p) || +p > 100 ? "Points are a whole number from 0 to 100." : x.type === "up" && !(+x.target > 0) ? "Set a target above 0." : null; if (S.err) return draw(); const id = x.id || "n" + Date.now(); S.sp = [...S.sp.filter((y) => y.id !== id), { ...x, id }]; go("orgsp", {}); S.note = { t: `${x.n} saved. ${x.live ? "PAX can see it." : "Still hidden."}` }; draw(); },
};
const val = (id) => document.getElementById(id).value.trim(), bad = (t) => { document.getElementById("nerr").textContent = t; document.getElementById("nn").focus(); };
document.addEventListener("click", (ev) => { if (ev.target.dataset?.shade !== undefined) return A.close(); const b = ev.target.closest("[data-a]"); if (!b || b.disabled) return; const i = b.dataset.a.indexOf(":"), k = i < 0 ? b.dataset.a : b.dataset.a.slice(0, i); A[k](i < 0 ? "" : b.dataset.a.slice(i + 1)); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && S.sheet) A.close(); });
document.addEventListener("input", (ev) => { if (ev.target.id === "find") { S.q = ev.target.value; document.getElementById("roster").innerHTML = roster(); } const f = ev.target.dataset?.f; if (f) { S.ed[f] = ev.target.value; document.getElementById("preview").innerHTML = spPreview(S.ed); document.getElementById("when").textContent = whenText(); } });

/* Scenes: where each mock starts */
const base = () => MINE.filter((e) => e.day < "2027-01-10" && e.line === "post").slice(0, 4), logged = (l, ao) => ({ id: "x" + l, day: T, line: l, ao, p: LINES[l].p });
const lead = { "Dial Tone": 34, "Paper Jam": 33, "Wet Cement": 30, "Speed Bump": 30, "Left Sock": 28 }, behind = { "Dial Tone": 78, "Paper Jam": 71, "Junk Drawer": 34, "Waffle Cone": 22, "Rain Delay": 9 };
const SCENES = {
  log: {}, "log-ao": { sheet: "aos" }, "log-outpost": { ao: { [T]: "Outpost: Ridge Line" } }, "log-done": () => ({ E: [...MINE, logged("post", "The Foundry"), logged("pre")] }), "log-past": { day: "2027-02-09", ao: {} }, "log-error": { note: { bad: 1, t: "That did not save. Check your signal.", a: ["log:post", "Try again"] } },
  "log-first": { E: [], pins: [] }, "log-more": { open: { more: 1 } }, "log-note": { open: { more: 1 }, sheet: "ask:fng" }, "log-tier": () => ({ E: [...MINE, logged("nt")], note: { i: "medal", t: "You reached Bronze. 51 points." } }),
  "goals-a": { g: "a", open: { goals: 1 }, at: "fgoals" }, "goals-b": { r: "me", g: "b", at: "Season goals" }, "goals-c": { r: "goals", g: "c" }, "goals-a-log": { g: "a", at: "fgoals" }, "goals-c-log": { g: "c" },
  me: { r: "me" }, "me-new": { r: "me", E: [], pins: [] }, "me-behind": () => ({ r: "me", E: base(), P: setPts(behind) }),
  board: { r: "board" }, "board-b": { r: "board", b: "b" }, "board-b-me": { r: "me", b: "b", at: "Around you" }, "board-c": { r: "me", b: "c", at: "Around you" }, public: { r: "pub" },
  "h2h-first": () => ({ r: "board", P: setPts(lead) }), "h2h-last": () => ({ r: "board", E: base(), P: setPts(behind), pins: ["Rain Delay"] }), "h2h-tie": () => ({ r: "board", P: { ...fresh().P, "Lint Trap": entriesFor(41, 7) } }), "h2h-nopins": { r: "board", pins: [] }, "h2h-new": { r: "board", E: [], pins: [] },
  pax: { r: "pax", arg: "Dial Tone" }, score: { r: "score" },
  "org-home": { r: "orghome" }, "org-clear": { r: "orghome", clear: 1 }, "org-add": { r: "orgadd", draft: "Garden Hose\nSpare Tire\nDial Tone" }, "org-links": { r: "orgadd", made: ["Garden Hose", "Spare Tire"], skip: 1, copied: { "Garden Hose": 1 } }, "org-out": { r: "orgout" }, "org-pax": { r: "orgpax", arg: "Lint Trap" }, "org-fix": { r: "orgpax", arg: "Lint Trap", sheet: "fix" }, "org-list": { r: "orglist" }, "org-specials": { r: "orgsp" }, "org-special": () => ({ r: "sp", ed: { ...fresh().sp[0], was: 5, p: 8 } }), "org-new": { r: "sp", ed: { n: "", p: "", d: "", type: "tap", from: "", to: "", live: 0 } }, "org-more": { r: "orgmore" },
};
function start() {
  document.documentElement.classList.toggle("still", !!window.__CF_SEED__?.scene);
  const seed = window.__CF_SEED__ || {}, raw = (seed.scene || location.hash.slice(1) || "log").split("."), sc = SCENES[raw[0]] || {};
  const th2 = raw.find((x) => x === "dark" || x === "light"); if (th2) document.documentElement.dataset.theme = th2;
  S = fresh(typeof sc === "function" ? sc() : JSON.parse(JSON.stringify(sc))); draw(); scrollTo(0, 0);
  if (S.at) document.fonts.ready.then(() => { const el = [...document.querySelectorAll("h2, [data-k]")].find((h) => h.dataset.k === S.at || h.textContent === S.at); if (el) scrollTo(0, el.getBoundingClientRect().top + scrollY - 12); });
}
window.SCENES = Object.keys(SCENES); window.mockState = () => S;
addEventListener("hashchange", start); start();
}

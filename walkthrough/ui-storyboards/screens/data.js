// Invented PAX, AOs and entries. Nothing here is a real person or place.
{
const DAY = 864e5, T = "2027-02-10";
const add = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const dow = (d) => new Date(d).getUTCDay();
const AOS = [
  ["The Foundry", [1, 3, 5]], ["Old Mill", [1, 3]], ["Gravel Pit", [2, 4, 6]], ["Water Tower", [2, 4]],
  ["Boxcar", [5]], ["Quarry Road", [3, 6]], ["Depot Steps", [2, 5]], ["Lantern Hill", [1, 4]],
  ["Night Shift", [4, 6], "black"], ["Outpost: Ridge Line", [3], "outpost"], ["Outpost: County Line", [6], "outpost"], ["Outpost: River Bend", [6], "outpost"],
].map(([name, days, kind = "regular"]) => ({ name, days, kind }));
// Mirrors db/scorecard-2027.ts: every line has one place on the screens.
const LINES = {
  post: { n: "Post", p: 1, v: "Posted" }, outpost: { n: "Outpost", p: 3, v: "Posted" },
  pre: { n: "Pre-party", p: 1, d: "30 minutes", g: "also" }, q: { n: "Q a beatdown", p: 2, d: "Adds to the post point", g: "also", ao: 1, v: "Q" },
  secondf: { n: "2ndF event", p: 2, d: "Once a day", g: "also" }, one: { n: "1-on-1", p: 2, d: "Not with a 2.0", g: "also" },
  serve: { n: "Serve in the community", p: 3, d: "Not regular church activities", g: "more" },
  fng: { n: "Bring an FNG", p: 3, d: "Up to 3 a day. A 2.0 is not an FNG", g: "more", note: "FNG's F3 name", cap: 3 },
  dr: { n: "Post downrange", p: 3, d: "At least 1 hour away", g: "more", note: "Where did you post?" },
  blackq: { n: "Organize and Q a Black Ops", p: 3, d: "A new one, not a standing one", g: "more", note: "Which one?" },
  eight: { n: "8-mile ruck or run", p: 3, d: "Outside an AO", g: "more" },
  shield: { n: "Shieldlock", p: 3, d: "30 minutes, once a month", g: "more", month: 1 },
  ruck: { n: "Ruck 28", p: 5, d: "28 miles in February", g: "goal", dated: "2027-02-28", unit: "miles", target: 28 },
  burpees: { n: "100-Burpee Challenge", p: 10, d: "Closed Jan 31", g: "goal", closed: "2027-01-31" },
  nt: { n: "Read the New Testament", p: 10, d: "10 points", g: "goal" }, ftl: { n: "Read Freed to Lead", p: 10, d: "10 points", g: "goal" },
  qs: { n: "Q a Q-Source", p: 5, d: "5 points", g: "goal" },
};
const e = (day, line, ao, more = {}) => ({ id: day + line + (ao || "") + (more.i || ""), day, line, ao, p: LINES[line].p, ...more });
const F = "The Foundry", O = "Old Mill", G = "Gravel Pit", B = "Boxcar", Q = "Quarry Road";
const posts = [["01-01", F], ["01-04", F], ["01-06", F], ["01-08", B], ["01-09", G], ["01-11", F], ["01-13", Q], ["01-15", F], ["01-16", G], ["01-18", O], ["01-20", F], ["01-22", B], ["01-25", F], ["01-27", O], ["01-29", F], ["01-30", G], ["02-01", O], ["02-03", Q], ["02-06", G], ["02-08", F]];
const MINE = [...posts.map(([d, a]) => e("2027-" + d, "post", a)), e("2027-01-15", "q", F), e("2027-02-03", "q", Q), e("2027-01-16", "fng", null, { note: "Left Lane" }), e("2027-01-21", "secondf"), e("2027-02-06", "one", null, { src: "org" }), e("2027-01-28", "burpees")];
const PAX = [["Dial Tone", 78], ["Paper Jam", 71], ["Wet Cement", 66], ["Speed Bump", 66], ["Left Sock", 58], ["Spare Key", 52], ["Cul-de-sac", 47], ["Lint Trap", 43], ["Snooze Bar", 40], ["Junk Drawer", 34], ["Waffle Cone", 22, 16], ["Rain Delay", 9, 20]].map(([name, pts, quiet = 0]) => ({ name, pts, quiet }));
/** Entries for another PAX that add up to exactly their points. */
function entriesFor(pts, seed, quiet = 0) {
  const out = []; let left = pts;
  const put = (day, line, ao) => { if (LINES[line].p <= left) { out.push(e(day, line, ao)); left -= LINES[line].p; } };
  if (pts > 60) put("2027-02-07", "nt");
  if (pts > 45) put("2027-01-" + (20 + seed), "burpees");
  for (let i = quiet || seed % 2, n = 0; left > 0 && i < 41; i++) {
    const day = add(T, -i); if (dow(day) === 0) continue;
    const at = AOS.filter((a) => a.kind !== "outpost" && a.days.includes(dow(day))), ao = at[(i + seed) % at.length].name;
    if (pts < 60 && (i + seed) % 3 === 2) continue;
    put(day, "post", ao); n++;
    if (n % 4 === 2) put(day, "q", ao); if (n % 5 === 3) put(day, "secondf"); if (n % 7 === 4) put(day, "serve");
  }
  for (let i = quiet; left > 0 && i < 41; i++) put(add(T, -i), "pre");
  return out;
}
window.D = { T, add, dow, AOS, LINES, MINE, PAX, entriesFor, e };
}

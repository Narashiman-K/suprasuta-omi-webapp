// Minutes of meeting (same rules as the Windows app): transcript only, owners must be attendees,
// every line keeps its recording times, anything unsaid is "Not stated".
export const NS = 'Not stated';
export const hms = t => { t = Math.max(0, Math.floor(t)); return [t / 3600 | 0, (t / 60 | 0) % 60, t % 60].map(x => String(x).padStart(2, '0')).join(':'); };
const people = segs => Object.fromEntries(segs.map(s => [s.label, /^Speaker (\d+)$/.test(s.label) ? `Participant ${s.label.split(' ')[1]} (unnamed)` : s.label]));
export function prompt(rec, segs, language) {
  const names = people(segs), att = [...new Set(Object.values(names))].sort(), d = new Date(rec.started);
  const lines = segs.filter(s => s.text).map(s => `[${hms(s.o0)}] ${names[s.label]}: ${s.text}`).join('\n');
  return { attendees: att, text: `You are writing formal minutes of meeting (MoM) from a meeting transcript.
Write in ${language}, in plain professional British English style if English. Never use the words "Speaker 1", "Speaker 2" and so on; refer to people by the names in the attendee list.
STRICT RULES
- Use only what is said in the transcript. Do not invent names, dates, numbers, decisions or tasks.
- If something is not mentioned (venue, due date, next meeting, owner), write exactly "${NS}".
- An owner must be one of these attendees: ${att.join(', ')}; otherwise write "To be confirmed".
- Convert relative dates to a date using the meeting date ${d.toISOString().slice(0, 10)} (${d.toLocaleDateString('en-GB', { weekday: 'long' })}), keeping the original words in brackets.
- Every topic, decision, action and open issue must list the transcript times [hh:mm:ss] it is based on.
Return JSON only: {"title":"","purpose":"","venue":"","summary":"3 to 5 sentences","attendees_present":[],"topics":[{"topic":"","points":[],"times":[]}],"decisions":[{"decision":"","times":[]}],"actions":[{"action":"","owner":"","due":"","how":"","report_to":"","times":[]}],"open_issues":[{"issue":"","owner":"","times":[]}],"parking_lot":[],"next_meeting":{"when":"","where":"","agenda":[]},"conclusion":""}
MEETING DATE: ${d.toLocaleString('en-GB')}
ATTENDEES: ${att.join(', ')}
TRANSCRIPT
${lines}` };
}
export function clean(m, attendees, segs) {
  const valid = new Set(segs.map(s => hms(s.o0))), ok = new Set(attendees);
  for (const k of ['topics', 'decisions', 'actions', 'open_issues']) m[k] = (m[k] || []).filter(x => x && typeof x === 'object').map(x => ({ ...x, times: (x.times || []).filter(t => valid.has(t)) }));
  for (const x of [...m.actions, ...m.open_issues]) { if (!ok.has(x.owner) && x.owner !== NS) x.owner = 'To be confirmed'; for (const k of ['due', 'how', 'report_to']) x[k] ||= NS; }
  m.next_meeting = { when: NS, where: NS, agenda: [], ...(m.next_meeting || {}) };
  for (const k of ['title', 'purpose', 'summary', 'conclusion', 'venue']) m[k] ||= NS;
  m.parking_lot ||= []; m.unnamed = attendees.filter(a => a.endsWith('(unnamed)'));
  return m;
}
export function markdown(m, rec) {
  const t = x => x.times?.length ? ` _(at ${x.times.join(', ')})_` : '', d = new Date(rec.started);
  const L = [`# Minutes of meeting: ${m.title}`, '', '| | |', '|---|---|', `| Date and time | ${d.toLocaleString('en-GB')} |`, `| Venue / mode | ${m.venue} |`, `| Present | ${(m.attendees_present || []).join(', ')} |`, `| Purpose | ${m.purpose} |`, '', '## Summary', m.summary, '', '## Topics discussed'];
  m.topics.forEach((x, i) => { L.push(`**${i + 1}. ${x.topic}**${t(x)}`, ...(x.points || []).map(p => `- ${p}`), ''); });
  L.push('## Decisions', ...(m.decisions.length ? m.decisions.map((x, i) => `${i + 1}. ${x.decision}${t(x)}`) : [NS]), '', '## Action items', '| # | Action | Owner | Due | How / tracking | Reports to |', '|---|---|---|---|---|---|',
    ...(m.actions.length ? m.actions.map((x, i) => `| ${i + 1} | ${x.action}${t(x)} | ${x.owner} | ${x.due} | ${x.how} | ${x.report_to} |`) : [`| | ${NS} | | | | |`]),
    '', '## Open issues and risks', ...(m.open_issues.length ? m.open_issues.map(x => `- ${x.issue} (owner: ${x.owner})${t(x)}`) : [NS]));
  if (m.parking_lot.length) L.push('', '## Parking lot', ...m.parking_lot.map(p => `- ${p}`));
  L.push('', '## Next meeting', `- When: ${m.next_meeting.when}`, `- Where: ${m.next_meeting.where}`, ...m.next_meeting.agenda.map(a => `- Agenda: ${a}`), '', '## Conclusion', m.conclusion, '', '---',
    `_Prepared from the recording of ${d.toLocaleDateString('en-GB')}. Please send corrections within two working days; otherwise these minutes stand as agreed._`);
  return L.join('\n');
}

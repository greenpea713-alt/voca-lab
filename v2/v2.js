'use strict';
{
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uidOf = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ================= 저장: Claude 데이터베이스(내 계정, 모든 기기) + 이 브라우저 백업 ================= */
const LS = 'voca-v2';
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(LS + k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch {} };
let known = new Set(), wrong = new Set(), tests = [], stamp = 0;
let sents = [], memos = [], scripts = [], usages = [];
let db = null, uid = null, sample = null;
const P = () => 'data/users/' + uid;
const syncMsg = t => { $('sync').textContent = t; };

function loadLocal() {
  const s = lsGet(':state', {});
  known = new Set(s.known || []); wrong = new Set(s.wrong || []); tests = s.tests || []; stamp = s.stamp || 0;
  sents = lsGet(':sents', []); memos = lsGet(':memos', []); scripts = lsGet(':scripts', []); usages = lsGet(':usages', []);
}
const stateObj = () => ({ known: [...known], wrong: [...wrong], tests: tests.slice(-300), stamp });
let saveTimer, saving = false, again = false;
function saveState() {
  stamp = Date.now(); lsSet(':state', stateObj());
  clearTimeout(saveTimer); saveTimer = setTimeout(pushState, 700);
}
async function pushState() {
  if (!db) return;
  if (saving) { again = true; return; }
  saving = true;
  try { await db.doc(P() + '/state').set(stateObj()); syncMsg('✓ 저장됨 ' + new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })); }
  catch (e) { syncMsg('저장 실패 · 이 브라우저에만 저장 중'); }
  saving = false;
  if (again) { again = false; pushState(); }
}
// 예문·질문·스크립트: 항목마다 문서 하나
async function putItem(list, item) {
  const arr = { sent: sents, memo: memos, script: scripts, usage: usages }[list];
  const k = arr.findIndex(x => x.id === item.id);
  if (k >= 0) arr[k] = item; else arr.push(item);
  lsSet(':' + list + 's', arr);
  if (db) try { await db.doc(`${P()}/lists/${list}/${item.id}`).set(item); } catch { syncMsg('저장 실패 · 이 브라우저에만 저장 중'); }
}
async function delItem(list, id) {
  const arr = { sent: sents, memo: memos, script: scripts, usage: usages }[list];
  const k = arr.findIndex(x => x.id === id); if (k >= 0) arr.splice(k, 1);
  lsSet(':' + list + 's', arr);
  if (db) try { await db.doc(`${P()}/lists/${list}/${id}`).delete(); } catch {}
}
async function pullAll() {
  try {
    const snap = await db.doc(P() + '/state').get();
    if (snap.exists) {
      const r = snap.data(), seen = new Set();
      tests = [...tests, ...(r.tests || [])].filter(x => x && !seen.has(x.at) && seen.add(x.at)).sort((a, b) => a.at.localeCompare(b.at));
      if ((r.stamp || 0) > stamp) { known = new Set(r.known || []); wrong = new Set(r.wrong || []); stamp = r.stamp; }
    }
    for (const [list, key] of [['sent', ':sents'], ['memo', ':memos'], ['script', ':scripts'], ['usage', ':usages']]) {
      const qs = await db.collection(`${P()}/lists/${list}`).get();
      const arr = { sent: sents, memo: memos, script: scripts, usage: usages }[list], have = new Set(arr.map(x => x.id));
      const remote = qs.docs.map(d => d.data());
      for (const x of remote) if (!have.has(x.id)) arr.push(x);
      const rid = new Set(remote.map(x => x.id));
      for (const x of arr) if (!rid.has(x.id)) db.doc(`${P()}/lists/${list}/${x.id}`).set(x).catch(() => {});
      lsSet(key, arr);
    }
    lsSet(':state', stateObj()); await pushState();
    syncMsg('☁️ 내 계정에 저장 중 · 모든 기기에서 이어서');
    renderAll();
  } catch { syncMsg('불러오기 실패 · 이 브라우저에만 저장 중'); }
}

/* ================= 단어 데이터와 채점 (모바일판과 같은 규칙) ================= */
let D;
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
const synInList = i => (D.cards[i].syn || []).filter(w => D.byWord.has(w.toLowerCase()));
const acceptedFor = i => new Set([D.cards[i].w, ...synInList(i)].map(norm));
const basicFor = i => new Set((D.cards[i].syn || []).map(norm));
function editDist(a, b) {
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}
function typoOf(input, i) {
  const x = norm(input), c = D.cards[i]; let best = null, bd = 99;
  for (const w of [c.w, ...synInList(i)]) { const d = editDist(x, norm(w)); if (d < bd) { bd = d; best = w; } }
  return bd > 0 && bd <= (norm(best).length <= 5 ? 1 : 2) ? best : null;
}
const KO_END = /(스러운|스럽다|스럽게|스레|적이다|적으로|적인|적|해지다|해진|하다|하는|하게|한|히|되다|되는|된|롭다|로운|이다|인|함|의|을|를|은|는|이|가|게|다)$/;
function stemsKo(s) {
  const x = String(s).replace(/\([^)]*\)/g, '').replace(/~/g, '').replace(/[^가-힣a-z0-9]/gi, '');
  const y = x.replace(KO_END, ''); return x ? [...new Set([x, y || x])] : [];
}
function dice(a, b) {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bg = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = bg(a), B = bg(b); let hit = 0; for (const [k, n] of A) hit += Math.min(n, B.get(k) || 0);
  return 2 * hit / (a.length - 1 + b.length - 1);
}
const splitKo = t => String(t).split(/[,;·\/]+/).map(stemsKo).filter(a => a.length);
const glossesOf = i => splitKo(D.cards[i].meaning);
const koMatch1 = (x, g) => x === g || (Math.min(x.length, g.length) >= 2 && (x.includes(g) || g.includes(x))) || dice(x, g) >= 0.6;
const koMatch = (X, G) => X.some(x => G.some(g => koMatch1(x, g)));
function gradeKo(input, i) {
  const parts = splitKo(input); if (!parts.length) return false;
  const own = glossesOf(i);
  if (parts.some(x => own.some(g => koMatch(x, g)))) return true;
  const synG = synInList(i).flatMap(w => glossesOf(D.byWord.get(w.toLowerCase())));
  return parts.some(x => synG.some(g => koMatch(x, g)));
}
// 영어 답: 단어장에 있는 동의어까지 정답, 쉬운 동의어는 '뜻은 맞음', 한두 글자 틀리면 철자 표시
function gradeEn(input, i) {
  const parts = input.split(/[,;\/]+/).map(x => x.trim()).filter(Boolean), acc = acceptedFor(i);
  if (!parts.length) return { ok: false };
  if (parts.every(x => acc.has(norm(x)))) return { ok: true };
  if (parts.every(x => acc.has(norm(x)) || basicFor(i).has(norm(x)))) return { ok: false, hint: '뜻은 맞음 · GRE 단어로 써 보세요' };
  const t = parts.length === 1 ? typoOf(parts[0], i) : null;
  if (t) return { ok: false, hint: '철자 확인 → ' + t };
  const o = parts.length === 1 ? D.byNorm.get(norm(parts[0])) : undefined;
  if (o !== undefined && o !== i) return { ok: false, hint: `다른 단어: ${D.cards[o].w} = ${D.cards[o].meaning}` };
  return { ok: false };
}

/* ================= 자세한 설명 ================= */
const LIKE = new Map();
function lookalikes(i) {
  if (LIKE.has(i)) return LIKE.get(i);
  const a = norm(D.cards[i].w), lim = a.length <= 4 ? 1 : 2, out = [];
  if (a.length >= 4) D.cards.forEach((c, j) => {
    const b = norm(c.w);
    if (j === i || b === a || b.length < 4 || Math.abs(a.length - b.length) > lim) return;
    const dd = editDist(a, b); if (dd <= lim) out.push([dd, j]);
  });
  const r = out.sort((x, y) => x[0] - y[0]).slice(0, 4).map(x => x[1]); LIKE.set(i, r); return r;
}
function detailHTML(i) {
  const c = D.cards[i], row = (l, v) => v ? `<p><b>${l}</b> ${esc(v)}</p>` : '';
  const ex = (e, k) => e ? `<p>${esc(e)}${k ? `<br><span class="muted">${esc(k)}</span>` : ''}</p>` : '';
  const like = lookalikes(i).map(j => `<a href="#" data-act="goword" data-i="${j}">${esc(D.cards[j].w)}</a> <span class="muted">(${esc(D.cards[j].meaning)})</span>`).join(' · ');
  return `<div class="det"><h3 style="font-size:28px">${esc(c.w)}</h3><p class="muted" style="margin-top:2px">${esc(c.pron || '')}${c.pos ? ' · ' + esc(c.pos) : ''} <button class="ghost" data-act="say" data-i="${i}">🔊 발음</button></p>
${row('뜻', c.meaning + (c.gloss ? ` (${c.gloss})` : ''))}${row('어원', c.etym)}${row('뉘앙스', c.note)}
${c.vs ? `<p><b>뭐가 다른지</b></p><ul class="vs">${c.vs.split(' · ').map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
${c.ex || c.ex2 ? '<p><b>예문</b></p>' : ''}${ex(c.ex, c.ko)}${ex(c.ex2, c.ko2)}
${row('자주 쓰는 표현', c.combo)}${row('동의어', (c.syn || []).join(', '))}${like ? `<p><b>헷갈리는 단어</b> ${like}</p>` : ''}</div>`;
}

/* ================= 내 예문 · 질문 (Claude가 바로 답함) ================= */
const noClaude = '<p class="tiny">Claude 기능은 claude.ai에서 열었을 때 쓸 수 있어요.</p>';
function sentHTML(s, withWord) {
  const f = s.fb;
  return `<div class="note" data-sid="${s.id}">${withWord ? `<p><a href="#" data-act="goword" data-i="${D.byWord.get(s.w.toLowerCase()) ?? ''}"><b>${esc(s.w)}</b></a> <span class="tiny">${new Date(s.at).toLocaleDateString('ko-KR')}</span></p>` : ''}
<p style="margin:0">✍️ ${esc(s.text)}</p>
${f ? `<div class="fb">${f.ok ? '<b>✓ 단어를 맞게 썼어요</b>' : '<b>△ 고칠 점이 있어요</b>'}<br>${f.register ? ` ${regTag(f.register)}` : ''}<br>고친 문장: ${esc(f.corrected)}<br>말하듯: <i>${esc(f.spoken)}</i>${f.alt ? `<br>업무에선 대신: <b>${esc(f.alt)}</b>` : ''}<br><span class="muted">${esc(f.why)}</span></div>`
 : s.busy ? '<div class="fb">Claude가 보는 중…</div>' : `<button class="ghost" data-act="fb" data-sid="${s.id}">Claude에게 봐 달라기</button>`}
<button class="ghost" data-act="delsent" data-sid="${s.id}">지우기</button></div>`;
}
function memoHTML(m, withWord) {
  return `<div class="note">${withWord ? `<p><a href="#" data-act="goword" data-i="${D.byWord.get(m.w.toLowerCase()) ?? ''}"><b>${esc(m.w)}</b></a></p>` : ''}
<p style="margin:0">💬 ${esc(m.q)}</p>${m.a ? `<div class="fb" style="white-space:pre-wrap">${esc(m.a)}</div>` : m.busy ? `<div class="fb" data-ans="${m.id}">Claude가 답하는 중…</div>` : ''}
<button class="ghost" data-act="delmemo" data-mid="${m.id}">지우기</button></div>`;
}
const regTag = r => `<span class="reg ${/시험/.test(r) ? 'r0' : /격식|문어/.test(r) ? 'r1' : 'r2'}">${esc(r)}</span>`;
function usageHTML(i) {
  const w = D.cards[i].w, u = usages.find(x => x.w === w);
  const head = `<h3 style="font-size:20px">💼 업무에서 쓰기</h3><p class="tiny" style="margin:2px 0 8px">이집트·자메이카 KSP, 태양광 PF 회의·메일·설명에서 쓸 수 있는지와 예문</p>`;
  if (!u) return `<div class="cardbox" style="padding:18px 22px;margin-bottom:14px">${head}${sample ? `<button data-act="usage" data-i="${i}">업무 예문 만들기</button>` : noClaude}</div>`;
  if (u.busy) return `<div class="cardbox" style="padding:18px 22px;margin-bottom:14px">${head}<div class="fb">Claude가 만드는 중…</div></div>`;
  return `<div class="cardbox" style="padding:18px 22px;margin-bottom:14px">${head}
<p style="margin:0 0 6px">${regTag(u.register)} <span class="muted">${esc(u.why)}</span></p>
${u.uses.map(x => `<div class="fb"><b>${esc(x.ctx)}</b> <span class="tiny">${esc(x.topic || '')}</span><br>${esc(x.en)}<br><span class="muted">${esc(x.ko)}</span></div>`).join('')}
${u.avoid ? `<div class="fb"><b>이렇게는 쓰지 마세요</b><br>${esc(u.avoid)}</div>` : ''}
${u.alts.length ? `<p style="margin:10px 0 0"><b>업무에선 이렇게</b></p>${u.alts.map(x => `<div class="fb"><b>${esc(x.word)}</b><br>${esc(x.en)}<br><span class="muted">${esc(x.ko)}</span></div>`).join('')}` : ''}
${sample ? `<button class="ghost" data-act="usage" data-i="${i}">다시 만들기</button>` : ''}</div>`;
}
async function makeUsage(i) {
  const c = D.cards[i], old = usages.find(x => x.w === c.w), u = { id: 'u-' + norm(c.w), w: c.w, busy: true };
  if (old) Object.assign(old, { busy: true }); else usages.push(u);
  refreshNotes();
  try {
    const r = await sample.json(`너는 한국인 직장인의 업무 영어 코치야. ${STYLE}\n${WORK}\n${REG}\n\n${wordCtx(c)}\n\n이 단어를 학습자의 실제 업무(${TOPICS.join(', ')})에서 ${CTX.join(', ')} 상황에 쓸 수 있는지 판단해 줘.\n- "업무 OK"면 세 상황 각각 하나씩, 실제로 할 법한 영어 문장을 만들어 줘(주제는 세 업무 중 자연스러운 것으로 골라서).\n- "격식·문어적"이면 어울리는 상황(주로 메일·보고서)에만 예문을 주고, 말로 할 때 대신 쓸 표현을 alternatives에 넣어 줘.\n- "시험용"이면 uses는 비우고, avoid에 왜 어색한지 쓰고, alternatives에 같은 뜻을 업무에서 자연스럽게 말하는 표현과 예문을 2개 넣어 줘.\n\nJSON만 출력: {"register": "업무 OK | 격식·문어적 | 시험용", "why": "판단 이유 한 문장", "uses": [{"ctx": "회의 진행|메일|설명·발표", "topic": "세 업무 중 하나", "en": "영어 문장", "ko": "번역"}], "avoid": "어색한 경우 이유, 없으면 빈 문자열", "alternatives": [{"word": "대신 쓸 표현", "en": "영어 문장", "ko": "번역"}]}`, { modelTier: 'default' });
    const arr = (a, f) => (Array.isArray(a) ? a : []).map(f);
    const val = { id: 'u-' + norm(c.w), w: c.w, at: new Date().toISOString(), register: String(r.register || ''), why: String(r.why || ''), avoid: String(r.avoid || ''),
      uses: arr(r.uses, x => ({ ctx: String(x.ctx || ''), topic: String(x.topic || ''), en: String(x.en || ''), ko: String(x.ko || '') })),
      alts: arr(r.alternatives, x => ({ word: String(x.word || ''), en: String(x.en || ''), ko: String(x.ko || '') })) };
    const k = usages.findIndex(x => x.w === c.w); usages.splice(k, 1);
    await putItem('usage', val);
  } catch (e) {
    const k = usages.findIndex(x => x.w === c.w); if (k >= 0 && !usages[k].uses) usages.splice(k, 1); else if (k >= 0) delete usages[k].busy;
    syncMsg(e?.code === 'rate_limited' ? '잠시 뒤에 다시 눌러 주세요 (사용량 제한)' : '업무 예문을 만들지 못했어요');
  }
  refreshNotes();
}
function practiceHTML(i) {
  const w = D.cards[i].w, mine = sents.filter(s => s.w === w), qs = memos.filter(m => m.w === w);
  return `${usageHTML(i)}<div class="cardbox" style="padding:18px 22px"><h3 style="font-size:20px">✍️ ${esc(w)}로 예문 써 보기</h3>
<textarea class="sent-in" placeholder="${esc(w)}를 넣어 문장을 써 보세요. 회의·메일에서 할 말로 쓰면, 업무에 자연스러운지(아니면 공부용인지)도 알려 줘요."></textarea>
<div class="bar" style="margin:8px 0 0"><button data-act="addsent" data-i="${i}">저장하고 Claude에게 보기</button><button class="alt" data-act="addsent" data-i="${i}" data-nofb="1">저장만</button></div>
${mine.slice().reverse().map(s => sentHTML(s, false)).join('')}
<h3 style="font-size:20px;margin-top:18px">💬 질문·메모</h3>
<textarea class="memo-in" placeholder="궁금한 점을 적으면 Claude가 여기서 바로 답해요. 예: 이거 회의에서 써도 돼? ○○랑 차이는?"></textarea>
<div class="bar" style="margin:8px 0 0"><button data-act="ask" data-i="${i}">Claude에게 묻기</button><button class="alt" data-act="memo" data-i="${i}">메모만 저장</button></div>
${qs.slice().reverse().map(m => memoHTML(m, false)).join('')}${sample ? '' : noClaude}</div>`;
}
const wordCtx = c => `단어: ${c.w} (${c.pos || ''})\n뜻: ${c.meaning} / ${c.gloss || ''}\n어원: ${c.etym || ''}\n뉘앙스: ${c.note || ''}\n비교: ${c.vs || ''}\n예문: ${c.ex || ''}`;
const STYLE = '한국어로 답해. 비유나 예시 이야기 말고 직접 설명해. 짧고 정확하게.';
const WORK = `학습자 배경: 한국수출입은행 MDB사업부 KSP팀 심사역. 담당 업무: (1) 이집트 수에즈운하경제구역(SCZONE) 디지털화·제도개선 KSP (EBRD 공동 컨설팅), (2) 자메이카 GIS 기반 도로교통 데이터 관리 KSP (IDB 공동 컨설팅), (3) 태양광·BESS 프로젝트 파이낸스와 재생에너지 정책 연구. 대화 상대: 협력국 정부 관계자, MDB 담당자, 컨설턴트, 동료. 말투는 상대를 가르치지 않는 협력적인 톤.`;
const REG = '말투 판단 기준: "업무 OK"(회의·메일에서 자연스러움), "격식·문어적"(보고서·공식 메일엔 되지만 말로 하면 딱딱함), "시험용"(실제 업무 대화에선 어색하거나 과장됨, GRE 공부용으로만). 억지로 끼워 넣지 말고, 어색하면 솔직하게 쓰지 말라고 하고 대신 쓸 쉬운 표현을 알려 줘.';
const CTX = ['회의 진행', '메일', '설명·발표'];
const TOPICS = ['이집트 수에즈운하경제구역 KSP', '자메이카 도로교통 데이터 KSP', '태양광·BESS 프로젝트 파이낸스'];
async function feedback(s) {
  if (!sample) return;
  const c = D.cards[D.byWord.get(s.w.toLowerCase())];
  s.busy = true; refreshNotes();
  try {
    const r = await sample.json(`너는 GRE 단어를 공부하는 한국인 직장인의 영어 코치야. ${STYLE}\n${WORK}\n${REG}\n\n${wordCtx(c)}\n\n학습자가 쓴 예문: "${s.text}"\n\n다음 JSON만 출력해:\n{"ok": 단어를 의미·문법상 맞게 썼으면 true, "corrected": "자연스럽게 고친 문장 (고칠 게 없으면 원문)", "spoken": "같은 내용을 회의나 대화에서 실제로 말하듯 자연스럽게 바꾼 문장 (이 단어가 말로 하기 어색하면 쉬운 단어로 바꿔서)", "register": "업무 OK | 격식·문어적 | 시험용 중 하나", "alt": "격식·문어적이거나 시험용이면 실제 업무에서 대신 쓸 표현, 아니면 빈 문자열", "why": "무엇을 왜 고쳤는지, 이 단어의 뉘앙스와 말투가 상황에 맞는지 한국어 2~3문장"}`, { modelTier: 'default' });
    s.fb = { ok: !!r.ok, corrected: String(r.corrected || ''), spoken: String(r.spoken || ''), why: String(r.why || ''), register: String(r.register || ''), alt: String(r.alt || '') };
  } catch (e) { s.err = 1; if (e?.code === 'rate_limited') alertMsg('잠시 뒤에 다시 눌러 주세요 (사용량 제한)'); }
  delete s.busy; await putItem('sent', s); refreshNotes();
}
async function askClaude(m) {
  const c = D.cards[D.byWord.get(m.w.toLowerCase())];
  const prev = memos.filter(x => x.w === m.w && x.a && x.id !== m.id).slice(-4).map(x => `Q: ${x.q}\nA: ${x.a}`).join('\n\n');
  m.busy = true; refreshNotes();
  try {
    const r = await sample(`너는 GRE 단어를 공부하는 한국인 직장인을 돕는 영어 선생님이야. ${STYLE}\n${WORK}\n${REG}\n필요하면 학습자 업무 상황에 맞는 영어 예문을 1~2개 들고, 업무에서 쓰기 어색한 단어면 그렇다고 말하고 대신 쓸 표현을 알려 줘.\n\n${wordCtx(c)}\n\n${prev ? '이전 질문과 답:\n' + prev + '\n\n' : ''}질문: ${m.q}`, {
      modelTier: 'default', cache: false,
      onText: ({ text }) => { document.querySelectorAll(`[data-ans="${m.id}"]`).forEach(e => { e.textContent = text; }); },
    });
    m.a = r.text;
  } catch (e) { m.a = e?.code === 'rate_limited' ? '사용량 제한에 걸렸어요. 잠시 뒤 다시 물어봐 주세요.' : 'Claude에게 묻지 못했어요. 다시 시도해 주세요.'; }
  delete m.busy; await putItem('memo', m); refreshNotes();
}
function alertMsg(t) { syncMsg(t); }

/* ================= 시험지: 주차 하나 = 종이 셀프 테스트 한 장 ================= */
let sh = null, popMarks = false; // {key, dir, items, ans, marks, hints, graded, at, sel, onlyMiss}
function sheetPool(key) {
  if (key === 'wrong') return D.cards.map((c, i) => wrong.has(c.w) ? i : -1).filter(i => i >= 0).slice(0, 90);
  const wk = +key.slice(1); return D.cards.map((c, i) => c.week === wk ? i : -1).filter(i => i >= 0);
}
function sheetName(key) { return key === 'wrong' ? '오답·헷갈림 시험지' : `셀프 테스트 ${key.slice(1).padStart(2, '0')} · ${D.weeks[+key.slice(1) - 1]}`; }
function newSheet(keep) {
  const key = $('sheet-key').value, dir = $('sheet-dir').value;
  let items = sheetPool(key);
  if ($('sheet-shuf').checked) items = shuffle(items.slice());
  const draft = keep ? lsGet(':draft', null) : null;
  if (draft && draft.key === key && draft.dir === dir && draft.items?.length) sh = draft;
  else sh = { key, dir, items, ans: items.map(() => ''), marks: items.map(() => null), hints: items.map(() => ''), graded: false, sel: null };
  renderSheet();
}
const saveDraft = () => lsSet(':draft', sh);
function renderSheet() {
  if (!sh) return;
  $('sheet-title').textContent = sheetName(sh.key);
  $('sheet-sub').textContent = `${sh.items.length}단어 · ${sh.dir === 'ko' ? '영어 보고 뜻 쓰기' : '뜻 보고 영어 쓰기'}`;
  if (!sh.items.length) { $('sheet-rows').innerHTML = '<p class="muted">이 시험지에 들어갈 단어가 없어요.</p>'; return; }
  const ko = sh.dir === 'ko';
  $('sheet-rows').innerHTML = sh.items.map((i, k) => {
    const c = D.cards[i], m = sh.marks[k];
    if (sh.onlyMiss && sh.graded && m === 2) return '';
    return `<div class="row${ko ? '' : ' en'}${sh.sel === k ? ' sel' : ''}" data-r="${k}"><span class="n">${k + 1}</span>
<span class="w" data-act="pick" data-k="${k}">${esc(ko ? c.w : c.meaning)}</span>
<input id="a${k}" data-k="${k}" value="${esc(sh.ans[k])}" autocomplete="off" spellcheck="false" autocapitalize="off" aria-label="${k + 1}번 답">
<button class="mk ${m === null ? '' : 'm' + m}" data-act="mark" data-k="${k}" aria-label="채점 표시">${m === null ? '·' : ['✗', '△', '○'][m]}</button>
${sh.graded && m !== 2 ? `<span class="hint">${esc(ko ? c.meaning : c.w)}${sh.hints[k] ? ' · ' + esc(sh.hints[k]) : ''}</span>` : ''}</div>`;
  }).join('');
  $('sheet-rows').classList.toggle('graded', popMarks);
  if (popMarks) $('sheet-rows').querySelectorAll('.mk').forEach((b, n) => b.style.setProperty('--d', Math.min(n * 0.012, 0.9) + 's'));
  renderSheetSum();
}
function renderSheetSum() {
  const o = sh.marks.filter(m => m === 2).length, t = sh.marks.filter(m => m === 1).length, x = sh.marks.filter(m => m === 0).length;
  const score = Math.round((o + t / 2) / sh.items.length * 100);
  $('sheet-score').textContent = sh.graded ? score + '점' : '';
  $('sheet-sum').innerHTML = sh.graded ? `<div class="sum"><b>○ ${o}</b><b style="color:var(--warn)">△ ${t}</b><b style="color:var(--bad)">✗ ${x}</b><span class="tiny">△는 0.5점 · 틀린 단어는 오답 목록에 들어가요 · 단어를 누르면 오른쪽에 설명</span></div>` : '';
  $('sheet-onlymiss').hidden = !sh.graded;
  $('sheet-onlymiss').textContent = sh.onlyMiss ? '전체 보기' : '틀린 것만 보기';
  $('sheet-grade').textContent = sh.graded ? '다시 채점' : '채점하기';
  return score;
}
function gradeSheet() {
  sh.items.forEach((i, k) => {
    let a = (sh.ans[k] || '').trim(); const unsure = /[?？]\s*$/.test(a); a = a.replace(/[?？]+\s*$/, '').trim();
    let ok = false, hint = '';
    if (a) { if (sh.dir === 'ko') ok = gradeKo(a, i); else { const g = gradeEn(a, i); ok = g.ok; hint = g.hint || ''; } }
    sh.marks[k] = ok ? (unsure ? 1 : 2) : 0; sh.hints[k] = hint;
  });
  sh.graded = true; sh.at = sh.at || new Date().toISOString();
  recordSheet(); popMarks = true; renderSheet(); popMarks = false;
  countUp($('sheet-score'), renderSheetSum());
  const first = sh.marks.findIndex(m => m !== 2); if (first >= 0) pick(first);
  scrollTo({ top: 0, behavior: 'smooth' });
}
function recordSheet() {
  sh.items.forEach((i, k) => { if (sh.marks[k] !== 2) wrong.add(D.cards[i].w); });
  const o = sh.marks.filter(m => m === 2).length, t = sh.marks.filter(m => m === 1).length;
  const rec = { at: sh.at, key: sh.key, name: sheetName(sh.key), dir: sh.dir, n: sh.items.length, o, t, x: sh.items.length - o - t,
    score: Math.round((o + t / 2) / sh.items.length * 100), miss: sh.items.filter((_, k) => sh.marks[k] !== 2).map(i => D.cards[i].w) };
  const k = tests.findIndex(r => r.at === rec.at); if (k >= 0) tests[k] = rec; else tests.push(rec);
  saveState(); saveDraft();
}
function pick(k) {
  sh.sel = k; document.querySelectorAll('#sheet-rows .row').forEach(r => r.classList.toggle('sel', +r.dataset.r === k));
  const changed = sideWord !== sh.items[k]; sideWord = sh.items[k]; renderSheetSide(); if (changed) pickAnim();
}
let sideWord = null;
function renderSheetSide() { if (sideWord !== null) $('sheet-side').innerHTML = detailHTML(sideWord) + '<div style="margin-top:14px"></div>' + practiceHTML(sideWord); }
function pickAnim() { anim($('sheet-side'), 'fade'); }

/* ================= 단어 카드 ================= */
let idx = [], ci = 0, reveal = false, cardDir = 0;
function resetCards() {
  const wk = +$('card-week').value, mode = $('card-mode').value, q = $('card-q').value.trim().toLowerCase();
  idx = [];
  D.cards.forEach((c, i) => {
    if (q) { if (!(c.w + ' ' + c.meaning + ' ' + (c.gloss || '')).toLowerCase().includes(q)) return; }
    else if (wk && c.week !== wk) return;
    if (mode === 'wrong' && !wrong.has(c.w)) return;
    if (mode === 'unknown' && known.has(c.w)) return;
    idx.push(i);
  });
  ci = 0; reveal = false; renderCard();
}
function renderCard() {
  if (!D) return;
  if (!idx.length) { $('card-main').innerHTML = '<p class="muted">이 범위에 단어가 없어요.</p>'; $('card-practice').innerHTML = $('card-side').innerHTML = ''; $('card-stat').textContent = ''; return; }
  ci = Math.min(ci, idx.length - 1); const i = idx[ci], c = D.cards[i];
  $('card-stat').textContent = `${ci + 1} / ${idx.length} · 외운 단어 ${known.size}개 · 오답 ${wrong.size}개`;
  $('card-prog').style.width = Math.round(100 * (ci + 1) / idx.length) + '%';
  $('card-main').innerHTML = `<span class="chip">WEEK ${c.week}</span>${known.has(c.w) ? ' <span class="chip">외움</span>' : ''}${wrong.has(c.w) ? ' <span class="chip" style="color:var(--bad)">오답</span>' : ''}
<div class="cw">${esc(c.w)}</div><p class="muted" style="margin:0">${esc(c.pron || '')}${c.pos ? ' · ' + esc(c.pos) : ''} <button class="ghost" data-act="say" data-i="${i}">🔊 발음</button></p>
${reveal ? `<p class="mean fade"><b>${esc(c.meaning)}</b> <span class="muted" style="font-size:1rem">${esc(c.gloss || '')}</span></p>` : '<p class="muted" style="margin-top:14px">뜻을 떠올려 본 뒤 해설을 열어 보세요.</p>'}
<div class="cnav"><button class="alt" data-act="prev">← 이전</button>${reveal ? '' : '<button data-act="reveal">해설 보기</button>'}<button class="alt" data-act="next">다음 →</button>
<button class="alt" data-act="again">다시 보기</button><button data-act="ok">✓ 외웠어요</button></div>`;
  $('card-side').innerHTML = reveal ? detailHTML(i) : '<p class="muted">해설 보기를 누르면 뜻·어원·뉘앙스·비교·예문이 여기에 나와요.</p>';
  $('card-practice').innerHTML = practiceHTML(i);
  if (cardDir) anim($('card-main'), cardDir > 0 ? 'enter-l' : 'enter-r');
  anim($('card-side'), 'fade');
}
function moveCard(n) { ci = (ci + n + idx.length) % idx.length; reveal = false; cardDir = n; renderCard(); cardDir = 0; }
function markCard(ok) { const w = D.cards[idx[ci]].w; if (ok) { known.add(w); wrong.delete(w); } else { wrong.add(w); known.delete(w); } saveState(); moveCard(1); }
function goWord(i) {
  if (!(i >= 0)) return;
  tab('cards'); $('card-q').value = ''; $('card-week').value = '0'; $('card-mode').value = 'all';
  resetCards(); ci = idx.indexOf(i); reveal = true; renderCard();
}

/* ================= 내 예문·질문 / 기록 ================= */
function renderNotes() {
  $('notes-sents').innerHTML = sents.slice().reverse().map(s => sentHTML(s, true)).join('') || '<p class="muted">아직 쓴 예문이 없어요. 단어 카드 아래 칸에서 써 보세요.</p>';
  $('notes-memos').innerHTML = memos.slice().reverse().map(m => memoHTML(m, true)).join('') || '<p class="tiny">아직 질문이 없어요.</p>';
  $('scr-out').innerHTML = scripts.slice().reverse().map(s => `<div class="script"><b>${esc(s.topic || '말하기 스크립트')}</b> <span class="tiny">${new Date(s.at).toLocaleDateString('ko-KR')} · ${esc((s.words || []).join(', '))}</span>\n\n${esc(s.en)}\n\n<span class="muted">${esc(s.ko)}</span>${(s.skipped || []).length ? `\n\n<b>뺀 단어 (공부용)</b>\n${s.skipped.map(x => `· ${esc(x.word)}: ${esc(x.why)}`).join('\n')}` : ''}\n<button class="ghost" data-act="delscr" data-id="${s.id}">지우기</button></div>`).join('') + (sample ? '' : noClaude);
}
function refreshNotes() {
  if ($('v-notes').classList.contains('on')) renderNotes();
  if ($('v-cards').classList.contains('on') && idx.length) $('card-practice').innerHTML = practiceHTML(idx[ci]);
  if ($('v-sheet').classList.contains('on')) renderSheetSide();
}
async function makeScript() {
  if (!sample) return;
  const n = +$('scr-n').value, use = sents.slice(-n);
  if (!use.length) { $('scr-out').insertAdjacentHTML('afterbegin', '<p class="tiny">먼저 예문을 몇 개 써 주세요.</p>'); return; }
  const topic = $('scr-topic').value.trim() || $('scr-preset').value, ctx = $('scr-ctx').value;
  $('scr-go').disabled = true; $('scr-go').textContent = '만드는 중…';
  try {
    const r = await sample.json(`${WORK}\n${REG}\n\n학습자가 GRE 단어로 쓴 예문들이야. 상황: ${ctx}. 주제: ${topic}.\n이 상황에서 자연스러운 단어만 골라 넣어서, 실제로 ${ctx === '메일' ? '보낼 법한 업무 메일 본문' : '말하듯 이어지는 영어 문단'}(150~220단어)을 만들어 줘. 짧은 문장만 나열하지 말고 연결어로 길게 이어지게. 어색하거나 너무 문어적인 단어는 억지로 넣지 말고 skipped에 이유와 함께 적어 줘.\n\n예문:\n${use.map(s => `- [${s.w}] ${s.fb?.corrected || s.text}`).join('\n')}\n\nJSON만 출력: {"en": "영어", "ko": "한국어 번역", "words": ["실제로 넣은 단어들"], "skipped": [{"word": "뺀 단어", "why": "왜 이 상황에 어색한지 (예: 너무 문어적, 시험용)"}]}`, { modelTier: 'default' });
    await putItem('script', { id: uidOf(), at: new Date().toISOString(), topic: `${ctx} · ${topic}`, en: String(r.en || ''), ko: String(r.ko || ''), words: (r.words || []).map(String),
      skipped: (Array.isArray(r.skipped) ? r.skipped : []).map(x => ({ word: String(x.word || ''), why: String(x.why || '') })) });
  } catch (e) { syncMsg(e?.code === 'rate_limited' ? '잠시 뒤에 다시 눌러 주세요 (사용량 제한)' : '스크립트를 만들지 못했어요'); }
  $('scr-go').disabled = false; $('scr-go').textContent = '만들기'; renderNotes();
}
function renderHist() {
  const h = tests.slice().reverse();
  $('hist-list').innerHTML = h.map(r => `<div class="hrow"><span class="tiny">${new Date(r.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
<span><b>${esc(r.name || r.key || (r.dir ? '모바일판 시험' : '시험'))}</b> <span class="tiny">${r.dir === 'en' ? '뜻→영어' : r.dir === 'ko' ? '영어→뜻' : esc(r.dir || '')} · ${r.n || r.count}단어${r.o !== undefined ? ` · ○${r.o} △${r.t} ✗${r.x}` : ''}</span></span><b style="text-align:end">${r.score}점</b></div>`).join('') || '<p class="muted">아직 기록이 없어요.</p>';
  const best = {};
  for (const r of tests) if (r.key && (!best[r.key] || r.score > best[r.key])) best[r.key] = r.score;
  $('hist-best').innerHTML = D.weeks.map((w, k) => { const s = best['w' + (k + 1)]; return `<div class="hrow" style="grid-template-columns:60px minmax(0,1fr) 46px"><span class="tiny">${k + 1}주</span><div class="hbar"><div style="width:${s || 0}%"></div></div><span class="tiny">${s === undefined ? '-' : s + '점'}</span></div>`; }).join('');
}
async function importOld(file) {
  try {
    const r = JSON.parse(await file.text()), seen = new Set(tests.map(x => x.at));
    (r.known || []).forEach(w => known.add(w)); (r.wrong || []).forEach(w => wrong.add(w));
    for (const x of r.history || []) if (x && !seen.has(x.at)) tests.push({ at: x.at, name: '모바일판 시험', dir: x.dir || 'en', n: x.count, score: x.score });
    tests.sort((a, b) => a.at.localeCompare(b.at)); saveState(); renderHist();
    $('imp-msg').textContent = '✓ 가져와서 합쳤어요';
  } catch { $('imp-msg').textContent = '가져오기 실패: 모바일판 백업 파일이 맞는지 확인해 주세요'; }
}

/* ================= 공통 ================= */
// 모션: 같은 클래스를 다시 붙여 애니메이션을 처음부터 재생
function anim(el, cls) { if (!el) return; el.classList.remove('enter', 'enter-l', 'enter-r', 'fade'); void el.offsetWidth; el.classList.add(cls); }
function countUp(el, to) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = to + '점'; return; }
  const t0 = performance.now(), dur = 700;
  const step = t => { const p = Math.min(1, (t - t0) / dur), e = 1 - (1 - p) ** 3; el.textContent = Math.round(to * e) + '점'; if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }
function say(t) { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'en-US'; u.rate = .9; speechSynthesis.speak(u); } catch {} }
function tab(v) {
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
  if (v === 'cards') renderCard(); if (v === 'notes') renderNotes(); if (v === 'hist') renderHist(); if (v === 'sheet') renderSheetSide();
}
function renderAll() { renderSheet(); if (idx.length) renderCard(); renderNotes(); renderHist(); }

const ACT = {
  pick: b => { pick(+b.dataset.k); if (innerWidth < 1020) $('sheet-side').scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  mark: b => { const k = +b.dataset.k; if (!sh.graded) return pick(k); sh.marks[k] = sh.marks[k] === 2 ? 1 : sh.marks[k] === 1 ? 0 : 2; recordSheet(); renderSheet(); pick(k); },
  say: b => say(D.cards[+b.dataset.i].w),
  goword: b => goWord(+b.dataset.i),
  prev: () => moveCard(-1), next: () => moveCard(1), reveal: () => { reveal = true; renderCard(); },
  ok: () => markCard(true), again: () => markCard(false),
  addsent: b => {
    const t = b.closest('.cardbox').querySelector('.sent-in').value.trim(); if (!t) return;
    const s = { id: uidOf(), w: D.cards[+b.dataset.i].w, text: t, at: new Date().toISOString() };
    putItem('sent', s).then(() => { refreshNotes(); if (!b.dataset.nofb) feedback(s); });
  },
  fb: b => { const s = sents.find(x => x.id === b.dataset.sid); if (s) feedback(s); },
  delsent: b => delItem('sent', b.dataset.sid).then(refreshNotes),
  ask: b => {
    const q = b.closest('.cardbox').querySelector('.memo-in').value.trim(); if (!q) return;
    const m = { id: uidOf(), w: D.cards[+b.dataset.i].w, q, a: '', at: new Date().toISOString() };
    putItem('memo', m).then(() => { if (sample) askClaude(m); else refreshNotes(); });
  },
  memo: b => { const q = b.closest('.cardbox').querySelector('.memo-in').value.trim(); if (!q) return; putItem('memo', { id: uidOf(), w: D.cards[+b.dataset.i].w, q, a: '', at: new Date().toISOString() }).then(refreshNotes); },
  delmemo: b => delItem('memo', b.dataset.mid).then(refreshNotes),
  usage: b => makeUsage(+b.dataset.i),
  delscr: b => delItem('script', b.dataset.id).then(renderNotes),
};
document.addEventListener('click', e => {
  const nb = e.target.closest('#nav button'); if (nb) return tab(nb.dataset.v);
  const b = e.target.closest('[data-act]'); if (!b || !D) return;
  if (b.tagName === 'A') e.preventDefault();
  ACT[b.dataset.act]?.(b);
});
document.addEventListener('input', e => { if (sh && e.target.closest('#sheet-rows') && e.target.dataset.k !== undefined) { sh.ans[+e.target.dataset.k] = e.target.value; saveDraft(); } });
document.addEventListener('focusin', e => { const k = e.target.dataset?.k; if (e.target.tagName === 'INPUT' && k !== undefined && e.target.closest('#sheet-rows') && sh.graded) pick(+k); });
document.addEventListener('keydown', e => {
  const t = e.target;
  if (t.closest?.('#sheet-rows') && t.tagName === 'INPUT' && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault(); const nx = $('a' + (+t.dataset.k + 1)); if (nx) nx.focus(); else $('sheet-grade').focus(); return;
  }
  if (!$('v-cards').classList.contains('on') || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
  if (e.key === 'ArrowRight') moveCard(1); else if (e.key === 'ArrowLeft') moveCard(-1);
  else if (e.key === ' ' && !reveal) { e.preventDefault(); reveal = true; renderCard(); }
});

/* ================= 시작 ================= */
(async function init() {
  loadLocal();
  try {
    let res = await fetch('words.json'); if (!res.ok) res = await fetch('../words.json');
    D = await res.json();
  } catch { $('sheet-rows').innerHTML = '<p>단어 파일을 불러오지 못했어요. 새로고침해 주세요.</p>'; return; }
  D.byWord = new Map(D.cards.map((c, i) => [c.w.toLowerCase(), i]));
  D.byNorm = new Map(D.cards.map((c, i) => [norm(c.w), i]));
  $('sheet-key').innerHTML = D.weeks.map((w, k) => `<option value="w${k + 1}">셀프 테스트 ${String(k + 1).padStart(2, '0')} · ${k + 1}주 ${esc(w)} (${D.cards.filter(c => c.week === k + 1).length})</option>`).join('') + '<option value="wrong">오답·헷갈림 시험지</option>';
  $('card-week').innerHTML = '<option value="0">전체 주차</option>' + D.weeks.map((w, k) => `<option value="${k + 1}">${k + 1}주 · ${esc(w)}</option>`).join('');
  const d = lsGet(':draft', null);
  $('sheet-key').value = d?.key || 'w13'; $('sheet-dir').value = d?.dir || 'ko'; $('card-week').value = '13';
  $('sheet-key').onchange = $('sheet-dir').onchange = () => newSheet(true);
  $('sheet-new').onclick = () => { lsSet(':draft', null); newSheet(false); };
  $('sheet-grade').onclick = gradeSheet;
  $('sheet-onlymiss').onclick = () => { sh.onlyMiss = !sh.onlyMiss; renderSheet(); };
  $('card-week').onchange = $('card-mode').onchange = resetCards;
  let qt; $('card-q').oninput = () => { clearTimeout(qt); qt = setTimeout(resetCards, 150); };
  $('scr-go').onclick = makeScript;
  $('imp').onchange = e => e.target.files[0] && importOld(e.target.files[0]);
  newSheet(true); resetCards(); renderHist();
  syncMsg('이 브라우저에 저장 중');
  // Claude 기능: claude.ai에서 열었을 때만
  if (self.claude?.use) {
    claude.use('sample').then(s => { sample = s; refreshNotes(); });
    Promise.all([claude.use('db'), claude.use('user')]).then(async ([d, u]) => {
      if (!d || !u) return;
      try { uid = await u.id(); } catch { return; }
      if (!uid) return;
      db = d; pullAll();
    });
  }
})();
}

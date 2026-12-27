'use strict';
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const KEY = 'yumin-gre-split-v1';

/* ---------- 저장: 메모리는 Set, 저장은 배열(JSON) ---------- */
let known = new Set(), wrong = new Set(), hist = [], stamp = 0; // stamp: 마지막으로 기록이 바뀐 시각
function load() {
  try {
    const m = JSON.parse(localStorage.getItem(KEY) || '{}');
    known = new Set(m.known || []); wrong = new Set(m.wrong || []); hist = m.history || []; stamp = m.stamp || 0;
  } catch {}
}
function snapshot() { return { known: [...known], wrong: [...wrong], history: hist, stamp }; }
function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify(snapshot())); } catch {} }
function persist() { stamp = Date.now(); saveLocal(); scheduleCloud(); }

/* ---------- 클라우드 동기화 (Firebase: 할 일 앱과 같은 프로젝트·계정) ---------- */
// 브라우저에 공개되는 웹 설정값이라 비밀번호가 아님. 데이터 보호는 Firestore 보안 규칙(vocab/{uid})이 담당.
const FB_CONFIG = {
  apiKey: 'AIzaSyBt9Bangm-5IqMKnvkwIJtMbpFJVGwAVAM', authDomain: 'todoapp-41f4b.firebaseapp.com', projectId: 'todoapp-41f4b',
  storageBucket: 'todoapp-41f4b.firebasestorage.app', messagingSenderId: '715703015424', appId: '1:715703015424:web:44a5940cf0e49a0517a0e5',
};
const FB_URL = 'https://www.gstatic.com/firebasejs/10.12.2/';
let fb = null, user = null, cloudTimer;
async function fbInit() {
  if (fb) return fb;
  const [A, U, F] = await Promise.all(['app', 'auth', 'firestore'].map(m => import(FB_URL + `firebase-${m}.js`)));
  const app = A.initializeApp(FB_CONFIG);
  fb = { U, F, auth: U.getAuth(app), db: F.getFirestore(app) };
  return fb;
}
const cloudMsg = t => { const e = $('cloud-msg'); if (e) e.textContent = t; };
const myDoc = () => fb.F.doc(fb.db, 'vocab', user.uid);
function scheduleCloud() { if (user) { clearTimeout(cloudTimer); cloudTimer = setTimeout(pushCloud, 800); } }
async function pushCloud() {
  if (!user) return;
  try { await fb.F.setDoc(myDoc(), snapshot()); cloudMsg('✓ 저장됨 ' + new Date().toLocaleTimeString('ko-KR')); }
  catch (e) { cloudMsg('클라우드 저장 실패 (' + (e.code || e.message) + ')'); }
}
// 로그인 시: 시험 기록은 합치고, 외운 단어·오답 목록은 더 최근에 바뀐 쪽을 따름
async function pullCloud() {
  try {
    const snap = await fb.F.getDoc(myDoc());
    if (snap.exists()) {
      const r = snap.data(), seen = new Set();
      hist = [...hist, ...(r.history || [])].filter(x => x && !seen.has(x.at) && seen.add(x.at)).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-100);
      if ((r.stamp || 0) > stamp) { known = new Set(r.known || []); wrong = new Set(r.wrong || []); stamp = r.stamp; }
      saveLocal();
    }
    await pushCloud();
    if (D) { resetCards(); renderHistory(); }
  } catch (e) { cloudMsg('클라우드 불러오기 실패 (' + (e.code || e.message) + ')'); }
}
function renderSync() {
  $('cloud').innerHTML = user
    ? `<p>☁️ <b>${esc(user.email)}</b>로 로그인됨 · 기록이 모든 기기에 자동 저장돼.</p><div class="actions"><button class="btn alt" data-act="logout">로그아웃</button><span class="tiny" id="cloud-msg"></span></div>`
    : `<p class="tiny">로그인하면 기록이 클라우드에 저장돼서 폰·PC 어디서든 이어서 볼 수 있어. (할 일 앱과 같은 계정)</p>
<div class="actions"><input class="field" id="login-email" type="email" placeholder="이메일" autocomplete="username" style="max-width:220px"><input class="field" id="login-pw" type="password" placeholder="비밀번호" autocomplete="current-password" style="max-width:160px"><button class="btn" data-act="login">로그인</button><span class="tiny" id="cloud-msg"></span></div>`;
}
async function login() {
  try { await fbInit(); await fb.U.signInWithEmailAndPassword(fb.auth, $('login-email').value.trim(), $('login-pw').value); }
  catch (e) { cloudMsg('로그인 실패: 이메일·비밀번호를 확인해 줘 (' + (e.code || e.message) + ')'); }
}
async function logout() { if (fb) await fb.U.signOut(fb.auth); }

/* ---------- 데이터 ---------- */
let D;
// 비교용 정규화: 소문자, 악센트·공백·하이픈 제거 (bona fide = bona-fide = bonafide)
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
// 정답 인정: 단어 자체 + 같은 뜻 그룹의 GRE 단어(단어장에 있는 동의어)만
function acceptedFor(i) {
  return new Set([D.cards[i].w, ...synInList(i)].map(norm));
}
// 단어장에 없는 쉬운 동의어(praise, hinder 등): 뜻은 맞지만 점수에는 미반영
const basicFor = i => new Set((D.cards[i].syn || []).map(norm));
// 철자 거리(레벤슈타인)
function editDist(a, b) {
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
// 한두 글자만 틀렸으면 의도한 단어를 돌려줌 (짧은 단어는 1글자, 긴 단어는 2글자까지)
function typoOf(input, i) {
  const x = norm(input), c = D.cards[i];
  let best = null, bd = 99;
  for (const w of [c.w, ...synInList(i)]) { const d = editDist(x, norm(w)); if (d < bd) { bd = d; best = w; } }
  return bd > 0 && bd <= (norm(best).length <= 5 ? 1 : 2) ? best : null;
}
const synInList = i => (D.cards[i].syn || []).filter(w => D.byWord.has(w.toLowerCase()));

/* ---------- 영→한 채점: 뜻이 비슷하면 정답 ---------- */
// 끝말(하다·한·적인·스러운 등)을 떼고 핵심 말만 남김: 냉소적인 → 냉소, 의심스러운 → 의심
const KO_END = /(스러운|스럽다|스럽게|스레|적이다|적으로|적인|적|해지다|해진|하다|하는|하게|한|히|되다|되는|된|롭다|로운|이다|인|함|의|을|를|은|는|이|가|게|다)$/;
// 원래 말과 끝말 뗀 말 두 가지를 모두 비교 후보로 씀 (부인 ↔ 부인하다)
function stemsKo(s) {
  const x = String(s).replace(/\([^)]*\)/g, '').replace(/~/g, '').replace(/[^가-힣a-z0-9]/gi, '');
  const y = x.replace(KO_END, '');
  return x ? [...new Set([x, y || x])] : [];
}
// 글자 두 개씩 묶어 겹치는 비율 (0~1)
function dice(a, b) {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bg = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = bg(a), B = bg(b); let hit = 0;
  for (const [k, n] of A) hit += Math.min(n, B.get(k) || 0);
  return 2 * hit / (a.length - 1 + b.length - 1);
}
const splitKo = t => String(t).split(/[,;·\/]+/).map(stemsKo).filter(a => a.length);
const glossesOf = i => splitKo(D.cards[i].meaning);
const same = (X, G) => X.some(x => G.includes(x));
function koMatch(X, G) { return X.some(x => G.some(g => koMatch1(x, g))); }
function koMatch1(x, g) {
  if (x === g) return true;
  if (Math.min(x.length, g.length) >= 2 && (x.includes(g) || g.includes(x))) return true;
  return dice(x, g) >= 0.6;
}
// 결과: 'exact'(이 단어 뜻과 일치) · 'near'(비슷한 표현 또는 동의어의 뜻) · null(오답)
function gradeKo(input, i) {
  const parts = splitKo(input);
  if (!parts.length) return null;
  const own = glossesOf(i);
  if (parts.some(x => own.some(g => same(x, g)))) return 'exact';
  if (parts.some(x => own.some(g => koMatch(x, g)))) return 'near';
  const synG = synInList(i).flatMap(w => glossesOf(D.byWord.get(w.toLowerCase())));
  if (parts.some(x => synG.some(g => koMatch(x, g)))) return 'near';
  return null;
}

/* ---------- 자세한 설명 (틀리거나 헷갈린 단어) ---------- */
// 철자가 비슷한 단어: immure ↔ demure ↔ inure 처럼 헷갈리기 쉬운 것 (짧은 단어는 1글자, 나머지는 2글자 차이까지)
const LIKE = new Map();
// 강세 표기: 대문자 음절(강세)을 파랗게
const stHTML = c => c.st ? `<span class="st">[${esc(c.st).split(/([- ·]+)/).map(x => /[A-Z]/.test(x) && x === x.toUpperCase() ? `<b>${x}</b>` : x).join('')}]</span>` : '';
function lookalikes(i) {
  if (LIKE.has(i)) return LIKE.get(i);
  const a = norm(D.cards[i].w), lim = a.length <= 4 ? 1 : 2, out = [];
  if (a.length >= 4) D.cards.forEach((c, j) => {
    const b = norm(c.w);
    if (j === i || b === a || b.length < 4 || Math.abs(a.length - b.length) > lim) return;
    const dd = editDist(a, b);
    if (dd <= lim) out.push([dd, j]);
  });
  const r = out.sort((x, y) => x[0] - y[0]).slice(0, 4).map(x => x[1]);
  LIKE.set(i, r); return r;
}
function likeRow(i) {
  const like = lookalikes(i).map(j => `${esc(D.cards[j].w)} <span class="muted">(${esc(D.cards[j].meaning)})</span>`).join(' · ');
  return like ? `<p><strong>헷갈리는 단어</strong> ${like}</p>` : '';
}
// 뜻 · 어원 · 뉘앙스 · 예문 2개 · 표현 · 동의어 · 헷갈리는 단어
function detailHTML(i) {
  const c = D.cards[i], row = (l, v) => v ? `<p><strong>${l}</strong> ${esc(v)}</p>` : '';
  const ex = (e, k) => e ? `<p>${esc(e)}${k ? `<br><span class="muted">${esc(k)}</span>` : ''}</p>` : '';
  return `<div class="detail why-body"><p><strong>${esc(c.w)}</strong> ${stHTML(c)} <span class="muted">${esc(c.pron || '')}${c.pos ? ' · ' + esc(c.pos) : ''}</span></p>
${row('뜻', c.meaning + (c.gloss ? ` (${c.gloss})` : ''))}${row('어원', c.etym)}${row('뉘앙스', c.note)}${c.vs ? `<p><strong>뭐가 다른지</strong></p><ul class="vs">${c.vs.split(' · ').map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
${c.ex || c.ex2 ? '<p><strong>예문</strong></p>' : ''}${ex(c.ex, c.ko)}${ex(c.ex2, c.ko2)}
${row('자주 쓰는 표현', c.combo)}${row('동의어', (c.syn || []).join(', '))}${likeRow(i)}</div>`;
}
const whyBlock = w => `<details class="why" open><summary>자세한 설명</summary>${detailHTML(D.byWord.get(w.toLowerCase()))}</details>`;

/* ---------- 탭 ---------- */
function tab(id) {
  document.querySelectorAll('.screen').forEach(e => e.classList.toggle('active', e.id === id));
  scrollTo(0, 0);
  if (id === 'cards') renderCard();
  if (id === 'history') renderHistory();
}

/* ---------- 단어 카드 ---------- */
let indices = [], idx = 0, reveal = false;
let view = 'list'; try { view = localStorage.getItem('voca-view') || 'list'; } catch {}
let listShown = 0, listIO = null;
function setView(v) {
  view = v; try { localStorage.setItem('voca-view', v); } catch {}
  document.body.classList.toggle('listview', v === 'list');
  document.querySelectorAll('#viewseg button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  renderCard();
}
// 스크롤로 보기: 뜻·예문·비교가 펼쳐진 카드를 위에서 아래로 쭉 (40개씩 이어서 불러옴)
function listCard(i) {
  const c = D.cards[i], k = known.has(c.w), x = wrong.has(c.w);
  return `<article class="lcard${k ? ' known' : ''}${x ? ' wrong' : ''}" data-i="${i}">
<div class="lhead"><div class="lword">${esc(c.w)}</div><span class="chip">WEEK ${c.week}</span></div>
<div class="lpron"><button class="spk" data-act="sayw" data-w="${esc(c.w)}" aria-label="발음 듣기">🔊</button>${stHTML(c)}<span>${esc(c.pron || '')}${c.pos ? ' · ' + esc(c.pos) : ''}</span></div>
<div class="lmean">${esc(c.meaning)}${c.gloss ? ` <span class="muted">(${esc(c.gloss)})</span>` : ''}</div>
${detailHTML(i).replace(/<p><strong>[^<]*<\/strong>.*?<\/p>\n/, '').replace(/<p><strong>뜻<\/strong>[^\n]*?<\/p>/, '')}
<div class="lmark"><button class="btn alt${x ? ' on' : ''}" data-act="lmark" data-v="0">다시 볼래요</button><button class="btn${k ? ' on' : ' alt'}" data-act="lmark" data-v="1">✓ 외웠어요</button></div>
</article>`;
}
function renderList(more) {
  const box = $('card-list');
  if (!more) { listShown = 0; box.innerHTML = ''; }
  if (!indices.length) { box.innerHTML = '<div class="panel">이 범위에 표시할 단어가 없어.</div>'; return; }
  const next = indices.slice(listShown, listShown + 40);
  box.querySelector('.lmore')?.remove();
  box.insertAdjacentHTML('beforeend', next.map(listCard).join(''));
  listShown += next.length;
  if (listShown < indices.length) {
    box.insertAdjacentHTML('beforeend', `<div class="lmore muted">${listShown} / ${indices.length} · 더 불러오는 중…</div>`);
    listIO?.disconnect();
    listIO = new IntersectionObserver(es => { if (es[0].isIntersecting) renderList(true); }, { rootMargin: '600px' });
    listIO.observe(box.querySelector('.lmore'));
  }
}
function listMark(b) {
  const el = b.closest('.lcard'), w = D.cards[+el.dataset.i].w, ok = b.dataset.v === '1';
  if (ok) { if (known.has(w)) known.delete(w); else { known.add(w); wrong.delete(w); } }
  else { if (wrong.has(w)) wrong.delete(w); else { wrong.add(w); known.delete(w); } }
  persist();
  el.outerHTML = listCard(+el.dataset.i);
  $('card-stat').textContent = `${indices.length}개 · 외운 단어 ${known.size}개 · 오답 ${wrong.size}개`;
}
function resetCards() {
  const week = +$('week').value, mode = $('card-mode').value;
  indices = [];
  D.cards.forEach((c, i) => {
    if (week && c.week !== week) return;
    if (mode === 'wrong' && !wrong.has(c.w)) return;
    if (mode === 'unknown' && known.has(c.w)) return;
    indices.push(i);
  });
  idx = 0; reveal = false; renderCard();
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }
function renderCard() {
  if (!D) return;
  if (view === 'list') { $('card-reader').innerHTML = ''; $('card-stat').textContent = `${indices.length}개 · 외운 단어 ${known.size}개 · 오답 ${wrong.size}개`; renderList(false); return; }
  $('card-list').innerHTML = ''; listIO?.disconnect();
  if (!indices.length) { $('card-reader').innerHTML = '<div class="panel">이 범위에 표시할 단어가 없어.</div>'; $('card-stat').textContent = ''; $('card-progress').style.width = '0'; return; }
  idx = Math.min(idx, indices.length - 1);
  const c = D.cards[indices[idx]];
  $('card-progress').style.width = Math.round(100 * (idx + 1) / indices.length) + '%';
  $('card-stat').textContent = `${idx + 1} / ${indices.length} · 외운 단어 ${known.size}개 · 오답 ${wrong.size}개`;
  const row = (label, v) => v ? `<p><strong>${label}</strong> ${esc(v)}</p>` : '';
  $('card-reader').innerHTML = `<div class="quiz-main"><span class="chip">WEEK ${c.week}</span><div class="word">${esc(c.w)}</div>
<div class="flipst">${stHTML(c)}</div>
<button class="btn alt" data-act="say">🔊 발음 듣기</button>
${reveal ? detailHTML(indices[idx])
 : '<p class="muted">뜻과 예문을 떠올려 봐.</p>'}
<div class="cardnav first"><button class="btn alt" data-act="again">다시 보기</button><button class="btn" data-act="ok">✓ 외웠어요</button></div>
<div class="cardnav"><button class="btn alt" data-act="prev">← 이전</button>${reveal ? '' : '<button class="btn" data-act="reveal">해설 보기</button>'}<button class="btn alt" data-act="next">다음 →</button></div></div>`;
}
function moveCard(n) { idx = (idx + n + indices.length) % indices.length; reveal = false; renderCard(); keepCardInView(); }
// 카드를 넘길 때 카드 윗부분이 화면 밖이면 카드 시작점으로 올려줌 (스크롤 덜 하게)
function keepCardInView() { const r = $('card-reader').getBoundingClientRect(); if (r.top < 60) $('card-reader').scrollIntoView({ block: 'start' }); }
function mark(ok) {
  const w = D.cards[indices[idx]].w;
  if (ok) { known.add(w); wrong.delete(w); } else { wrong.add(w); known.delete(w); }
  persist(); moveCard(1);
}

/* ---------- 검색 ---------- */
let searchTimer;
function searchWords() {
  const q = $('word-search').value.trim().toLowerCase();
  if (!q) { $('word-results').innerHTML = ''; return; }
  const out = [];
  for (let i = 0; i < D.cards.length && out.length < 60; i++) {
    const x = D.cards[i];
    if ((x.w + ' ' + x.meaning + ' ' + x.gloss).toLowerCase().includes(q)) out.push(`<button data-word="${i}"><strong>${esc(x.w)}</strong><small>${esc(x.meaning)}</small></button>`);
  }
  $('word-results').innerHTML = out.join('') || '<span class="muted">검색 결과가 없어.</span>';
}
function openWord(i) {
  if (view === 'list') setView('flip');
  $('week').value = '0'; $('card-mode').value = 'all'; resetCards();
  idx = indices.indexOf(i); reveal = true; renderCard(); $('card-reader').scrollIntoView({ behavior: 'smooth' });
}

/* ---------- 시험 ---------- */
let quiz = [], qi = 0, correct = 0, answers = [], dir = 'en', lastRec = null, shown = false;
const DIR_LABEL = { en: '한→영', ko: '영→한', self: '셀프 체크' };
function startTest() {
  const week = +$('test-week').value, n = +$('test-count').value;
  const pool = [];
  D.cards.forEach((c, i) => { if (!week || c.week === week) pool.push(i); });
  if (!pool.length) return;
  dir = $('test-dir').value;
  quiz = shuffle(pool).slice(0, n); qi = 0; correct = 0; answers = []; shown = false;
  renderTest();
}
function renderTest() {
  if (dir === 'self') return renderSelf();
  $('test-reader').innerHTML = `<div class="quiz-main"><div class="tiny">${qi + 1}/${quiz.length}문항 · 현재 정답 ${correct}개</div>
<div class="progress"><div style="width:${Math.round(qi / quiz.length * 100)}%"></div></div>
${dir === 'ko'
  ? `<div class="word">${esc(D.cards[quiz[qi]].w)}</div><div class="tiny">${D.cards[quiz[qi]].pos ? esc(D.cards[quiz[qi]].pos) + ' · ' : ''}<button class="btn alt" data-act="sayq">🔊</button></div>
<input class="field" id="answer" placeholder="한국어 뜻을 입력하세요" autocomplete="off" spellcheck="false">`
  : `<h2 style="margin:26px 0">${esc(D.cards[quiz[qi]].meaning)}</h2>
<input class="field" id="answer" placeholder="영어 단어를 입력하세요" autocomplete="off" autocapitalize="off" spellcheck="false">`}
<div class="actions" style="justify-content:center"><button class="btn" data-act="submit">정답 확인 · 다음</button><button class="btn alt" data-act="unsure">△ 헷갈림 · 다음</button><button class="btn alt" data-act="skip">모름 · 다음</button></div>
<div class="tiny" style="margin-top:16px">답 입력 후 엔터를 누르면 다음 문제로 넘어가.</div></div>`;
  $('answer').focus();
}
// 셀프 체크: 영어 단어를 보고 뜻을 떠올린 뒤, 정답을 보고 스스로 ○(1점)·△(0.5점)·✗(0점)
function renderSelf() {
  const c = D.cards[quiz[qi]];
  $('test-reader').innerHTML = `<div class="quiz-main"><div class="tiny">${qi + 1}/${quiz.length}문항 · 현재 ${correct}점</div>
<div class="progress"><div style="width:${Math.round(qi / quiz.length * 100)}%"></div></div>
<div class="word">${esc(c.w)}</div><div class="tiny">${c.pos ? esc(c.pos) + ' · ' : ''}<button class="btn alt" data-act="sayq">🔊</button></div>
${shown ? `<h2 style="margin:18px 0 6px">${esc(c.meaning)}</h2><div class="tiny">${esc(c.gloss || '')}</div>
<div class="actions selfmark"><button class="btn ok" data-act="self" data-v="2">○ 알았어</button><button class="btn mid" data-act="self" data-v="1">△ 헷갈려</button><button class="btn no" data-act="self" data-v="0">✗ 몰랐어</button></div>
<div class="tiny kbd" style="margin-top:12px">키보드: 1 ○ · 2 △ · 3 ✗</div>`
 : `<p class="muted">뜻을 떠올려 본 뒤 정답을 확인해.</p><div class="actions" style="justify-content:center"><button class="btn" data-act="show">정답 보기</button></div><div class="tiny kbd" style="margin-top:12px">키보드: 엔터 또는 스페이스</div>`}</div>`;
}
function submitSelf(v) {
  const c = D.cards[quiz[qi]];
  correct += v / 2;
  if (v < 2) wrong.add(c.w);
  answers.push({ word: c.w, meaning: c.meaning, input: '', ok: v === 2, unsure: v === 1 });
  qi++; shown = false;
  if (qi >= quiz.length) return finishTest();
  persist(); renderSelf();
}
function renderSelfResult(rec) {
  const miss = answers.filter(x => !x.ok), un = miss.filter(x => x.unsure).length;
  const row = x => `<div class="why-item"><p><span class="tag ${x.unsure ? 'unsure' : 'typo'}">${x.unsure ? '△ 헷갈림' : '✗ 모름'}</span> <b>${esc(x.word)}</b> · ${esc(x.meaning)}</p>${whyBlock(x.word)}</div>`;
  $('test-reader').innerHTML = `<div class="quiz-main"><div class="eyebrow">TEST COMPLETE · 셀프 체크</div><h1>${rec.score}점</h1>
<p>${rec.count}문항 · ○ ${rec.count - miss.length}개 · △ ${un}개 · ✗ ${miss.length - un}개 <span class="muted">(△는 0.5점)</span></p>
${miss.length ? '<p class="tiny">△·✗ 단어는 오답 목록에 들어가서 단어 카드의 \'오답만\'에서 다시 볼 수 있어.</p>' : '<p>전부 알았어요! 🎉</p>'}
<div class="errors">${miss.map(row).join('')}</div>
<button class="btn" data-act="start">다시 시험 보기</button></div>`;
}
function submitTest(skip, unsure = false) {
  const i = quiz[qi], c = D.cards[i];
  const input = skip ? '' : $('answer').value.trim();
  if (dir === 'ko') {
    const g = skip ? null : gradeKo(input, i), ok = !!g;
    const prevWrong = wrong.has(c.w);
    if (ok) correct++; else wrong.add(c.w);
    if (unsure) wrong.add(c.w);
    answers.push({ word: c.w, meaning: c.meaning, input, ok, near: g === 'near', prevWrong, unsure });
    qi++;
    if (qi >= quiz.length) return finishTest();
    persist(); return renderTest();
  }
  const parts = input.split(/[,;\/]+/).map(x => x.trim()).filter(Boolean), accept = acceptedFor(i);
  const ok = parts.length > 0 && parts.every(x => accept.has(norm(x)));
  const otherIdx = !ok && parts.length === 1 ? D.byNorm.get(norm(parts[0])) : undefined;
  const other = otherIdx !== undefined && otherIdx !== i ? D.cards[otherIdx].w : null;
  const basic = !ok && parts.length > 0 && parts.every(x => accept.has(norm(x)) || basicFor(i).has(norm(x)));
  const typo = !ok && !other && !basic && parts.length === 1 ? typoOf(parts[0], i) : null;
  const viaSyn = ok && !parts.every(x => norm(x) === norm(c.w));
  if (ok) correct++; else wrong.add(c.w);
  if (unsure) wrong.add(c.w);
  answers.push({ word: c.w, meaning: c.meaning, input, ok, typo, other, viaSyn, basic, unsure });
  qi++;
  if (qi >= quiz.length) return finishTest();
  persist(); renderTest();
}
function finishTest() {
  const score = Math.round(correct / quiz.length * 100);
  const rec = { at: new Date().toISOString(), count: quiz.length, correct, score, week: +$('test-week').value, dir, errors: answers.filter(x => !x.ok) };
  hist = [...hist, rec].slice(-100); persist();
  if (dir === 'ko') { lastRec = rec; quiz = []; return renderKoResult(true); }
  if (dir === 'self') { quiz = []; renderSelfResult(rec); return $('test-reader').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  const typos = rec.errors.filter(x => x.typo).length, basics = rec.errors.filter(x => x.basic).length, syns = answers.filter(x => x.viaSyn);
  const errRow = x => {
    const i = D.byWord.get(x.word.toLowerCase()), others = synInList(i).slice(0, 4);
    return `<p><b>${esc(x.meaning)}</b><br>입력: ${esc(x.input || '(미입력)')}${x.basic ? ' <span class="tag basic">뜻은 맞음 · GRE 단어로 써보세요</span>' : ''}${x.typo ? ` <span class="tag typo">철자 오류 → ${esc(x.typo)}</span>` : ''}${x.other ? ` <span class="tag other">다른 단어: ${esc(x.other)} = ${esc(D.cards[D.byWord.get(x.other.toLowerCase())].meaning)}</span>` : ''}<br>정답: <b>${esc(x.word)}</b>${others.length ? ` <span class="muted">· 동의어도 정답: ${others.map(esc).join(', ')}</span>` : ''}${x.unsure ? ' <span class="tag unsure">△ 헷갈림</span>' : ''}</p>${whyBlock(x.word)}`;
  };
  $('test-reader').innerHTML = `<div class="quiz-main"><div class="eyebrow">TEST COMPLETE</div><h1>${score}점</h1><p>${quiz.length}문항 중 ${correct}개 정답${typos ? ` · 철자만 틀린 문제 ${typos}개` : ''}${basics ? ` · 쉬운 단어로 쓴 문제 ${basics}개` : ''}</p>
${syns.length ? `<p class="tiny">동의어로 맞힌 문제: ${syns.map(x => `${esc(x.input)} (= ${esc(x.word)})`).join(', ')}</p>` : ''}
<div class="errors">${answers.filter(x => !x.ok || x.unsure).map(errRow).join('')}</div>
<button class="btn" data-act="start">다시 시험 보기</button></div>`;
  quiz = [];
  $('test-reader').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// 영→한 결과: 자동 채점이 놓친 답은 '맞은 걸로'로 바로잡을 수 있음
function renderKoResult(scroll) {
  const rec = lastRec, near = answers.filter(x => x.ok && x.near);
  const errRow = (x, k) => `<p><b>${esc(x.word)}</b>${x.unsure ? ' <span class="tag unsure">△ 헷갈림</span>' : ''}<br>입력: ${esc(x.input || '(미입력)')}${x.input && !x.ok ? ` <button class="btn alt tag" data-act="override" data-i="${k}">맞은 걸로</button>` : ''}<br>정답: <b>${esc(x.meaning)}</b></p>${whyBlock(x.word)}`;
  $('test-reader').innerHTML = `<div class="quiz-main"><div class="eyebrow">TEST COMPLETE · 영→한</div><h1>${rec.score}점</h1><p>${rec.count}문항 중 ${rec.correct}개 정답</p>
${near.length ? `<p class="tiny">비슷한 표현으로 맞힌 문제: ${near.map(x => `${esc(x.word)} → ${esc(x.input)} (사전 뜻: ${esc(x.meaning)})`).join(' · ')}</p>` : ''}
${rec.errors.length ? '<p class="tiny">뜻은 맞는데 표현이 달라 오답 처리됐다면 \'맞은 걸로\'를 누르면 점수에 반영돼.</p>' : ''}
<div class="errors">${answers.map((x, k) => x.ok && !x.unsure ? '' : errRow(x, k)).join('')}</div>
<button class="btn" data-act="start">다시 시험 보기</button></div>`;
  if (scroll) $('test-reader').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function overrideKo(k) {
  const x = answers[k];
  if (!x || x.ok || !lastRec) return;
  x.ok = true; x.near = true;
  if (!x.prevWrong) wrong.delete(x.word);
  lastRec.correct++; lastRec.score = Math.round(lastRec.correct / lastRec.count * 100);
  lastRec.errors = answers.filter(a => !a.ok);
  persist(); renderKoResult(false);
}

/* ---------- 기록 ---------- */
function renderHistory() {
  const h = [...hist].reverse();
  $('history-reader').innerHTML = `<div class="statrow"><span>암기 표시 ${known.size}개</span><span>오답 ${wrong.size}개</span><span>완료 시험 ${h.length}회</span></div>
<div class="panel white" style="margin-top:20px"><h3>점수 추이 (최근 20회)</h3><div class="chart">${hist.slice(-20).map(r => `<div title="${r.score}점" style="height:${Math.max(2, r.score)}%"></div>`).join('')}</div></div>
${h.map(r => `<div class="panel" style="margin-top:11px"><strong>${new Date(r.at).toLocaleString('ko-KR')} · ${r.score}점</strong><div class="tiny">${DIR_LABEL[r.dir || 'en']} · ${r.count}문항 · 정답 ${r.correct}개 · ${r.week ? r.week + '주차' : '전체 범위'}</div></div>`).join('') || '<p class="muted">아직 시험 기록이 없어.</p>'}`;
}

/* ---------- 백업 내보내기/불러오기 (기기 간 이동용) ---------- */
function exportBackup() {
  const blob = new Blob([JSON.stringify(snapshot())], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `gre-vocab-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click(); URL.revokeObjectURL(a.href);
}
async function importBackup(file) {
  try {
    const r = JSON.parse(await file.text());
    (r.known || []).forEach(w => known.add(w));
    (r.wrong || []).forEach(w => wrong.add(w));
    const seen = new Set();
    hist = [...hist, ...(r.history || [])].filter(x => x && !seen.has(x.at) && seen.add(x.at)).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-100);
    persist(); resetCards(); renderHistory();
    $('backup-msg').textContent = '✓ 불러와서 합쳤어';
  } catch { $('backup-msg').textContent = '불러오기 실패: 올바른 백업 파일이 아니야'; }
}

/* ---------- 발음 ---------- */
// 발음 듣기
// - 크롬: cancel() 직후 바로 speak()하면 무시되는 경우가 있어 잠깐 쉬고 말함
// - iOS/크롬: 말하던 엔진이 '일시정지'에 걸려 있으면 resume()
// - 말하는 중인 문장 객체를 전역에 붙잡아 둬야 중간에 끊기지 않음(브라우저 버그)
// - 목소리 목록은 늦게 도착하므로 미리 불러 두고 영어(미국) 목소리를 고름
let VOICE = null, UTTER = null;
function pickVoice() {
  try {
    const vs = speechSynthesis.getVoices();
    VOICE = vs.find(v => /en-US/i.test(v.lang) && /Samantha|Ava|Allison|Google US English|Aria|Jenny/i.test(v.name))
      || vs.find(v => /en-US/i.test(v.lang)) || vs.find(v => /^en/i.test(v.lang)) || null;
  } catch {}
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function say(t) {
  if (!('speechSynthesis' in window)) { sayFallback(t); return; }
  try {
    const go = () => {
      if (!VOICE) pickVoice();
      UTTER = new SpeechSynthesisUtterance(t);
      UTTER.lang = 'en-US'; UTTER.rate = .85; UTTER.volume = 1;
      if (VOICE) UTTER.voice = VOICE;
      let started = false;
      UTTER.onstart = () => { started = true; };
      UTTER.onerror = () => { if (!started) sayFallback(t); };
      speechSynthesis.resume();
      speechSynthesis.speak(UTTER);
      // 1.2초 안에 시작을 못 하면(엔진이 멈춘 경우) 다시 한 번 깨워서 시도
      setTimeout(() => { if (!started && !speechSynthesis.speaking) { speechSynthesis.cancel(); speechSynthesis.resume(); speechSynthesis.speak(UTTER); } }, 1200);
    };
    if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); setTimeout(go, 80); } else go();
  } catch { sayFallback(t); }
}
// 음성 합성이 없거나 실패하면 사전 녹음 음성(dictionaryapi.dev)을 재생
const AUDIO = new Map();
async function sayFallback(t) {
  try {
    let url = AUDIO.get(t);
    if (url === undefined) {
      const r = await fetch('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(t));
      const j = r.ok ? await r.json() : [];
      url = (j.flatMap(e => e.phonetics || []).map(p => p.audio).filter(Boolean).sort((a, b) => /-us\./.test(b) - /-us\./.test(a))[0]) || '';
      AUDIO.set(t, url);
    }
    if (url) new Audio(url).play();
  } catch {}
}

/* ---------- 이벤트 (한 곳에서 위임 처리) ---------- */
const ACTIONS = {
  say: () => say(D.cards[indices[idx]].w), reveal: () => { reveal = true; renderCard(); },
  prev: () => moveCard(-1), next: () => moveCard(1), ok: () => mark(true), again: () => mark(false),
  shuffle: () => { shuffle(indices); idx = 0; reveal = false; renderCard(); },
  view: b => setView(b.dataset.v), sayw: b => say(b.dataset.w), lmark: b => listMark(b),
  login, logout: () => logout(),
  start: startTest, submit: () => submitTest(false), skip: () => submitTest(true),
  sayq: () => say(D.cards[quiz[qi]].w), override: b => overrideKo(+b.dataset.i),
  unsure: () => submitTest(false, true), show: () => { shown = true; renderSelf(); }, self: b => submitSelf(+b.dataset.v),
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-tab],[data-act],[data-word]');
  if (!b || !D) return;
  if (b.dataset.tab) tab(b.dataset.tab);
  else if (b.dataset.act) ACTIONS[b.dataset.act]?.(b);
  else openWord(+b.dataset.word);
});
// 한글 입력 중(조합 중) 엔터는 무시: 크롬에서 엔터가 두 번 처리돼 다음 문제가 빈칸으로 넘어가는 것 방지
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'login-pw') login(); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'answer' && !e.isComposing && e.keyCode !== 229) submitTest(false); });
// 셀프 체크 키보드: 엔터·스페이스 = 정답 보기, 1·2·3 = ○·△·✗
document.addEventListener('keydown', e => {
  if (dir !== 'self' || !quiz.length || qi >= quiz.length || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (!shown && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); shown = true; renderSelf(); }
  else if (shown && ['1', '2', '3'].includes(e.key)) submitSelf(2 - (+e.key - 1));
});

/* ---------- 시작 ---------- */
(async function init() {
  load();
  $('card-reader').innerHTML = '<div class="panel">단어 불러오는 중…</div>';
  try { D = await (await fetch('words.json')).json(); }
  catch { $('card-reader').innerHTML = '<div class="panel">단어 파일(words.json)을 불러오지 못했어. 새로고침해 봐.</div>'; return; }
  D.byWord = new Map(D.cards.map((c, i) => [c.w.toLowerCase(), i]));
  D.byNorm = new Map(D.cards.map((c, i) => [norm(c.w), i]));
  const opts = `<option value="0">전체 ${D.weeks.length}주</option>` + D.weeks.map((w, i) => `<option value="${i + 1}">${i + 1}주 · ${esc(w)}</option>`).join('');
  $('week').innerHTML = $('test-week').innerHTML = opts;
  $('week').value = $('test-week').value = '1';
  $('week').onchange = $('card-mode').onchange = resetCards;
  $('word-search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(searchWords, 120); };
  $('export').onclick = exportBackup;
  $('import').onchange = e => e.target.files[0] && importBackup(e.target.files[0]);
  setView(view); resetCards(); renderHistory();
  renderSync();
  try { await fbInit(); fb.U.onAuthStateChanged(fb.auth, u => { user = u; renderSync(); if (u) pullCloud(); }); }
  catch { cloudMsg('클라우드 연결 실패 · 이 기기에만 저장 중'); }
})();

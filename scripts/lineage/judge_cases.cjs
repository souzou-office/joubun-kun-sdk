// 改正で条が丸ごと書き換えられたときの判断し直し（月に 1 回の作り直しの中。docs/lineage.md「判例の週次・改正にこの判定を当てる仕組み」）
//
//   node scripts/lineage/judge_cases.cjs enqueue [--dry]   build の後（--dry は数えるだけで書かない）: 書き換えの出来事が新しく付いた今の条に載っていた判例を待ち行列に入れる（Opus を呼ばない）
//   node scripts/lineage/judge_cases.cjs run       待ち行列を 1 回の上限・月の上限まで Opus 5.5 で判断し、手元の載せる条件の材料（$LINEAGE_DATA/out/policy/）に書く
//   node scripts/lineage/judge_cases.cjs status    待ち行列と今月の費用を見る
//
// enqueue: 今の系譜（$LINEAGE_DATA/out/{法令ID}/lineage.json）から作った書き換えの出来事（lib/currefs.cjs の rewritesOf）を、R2 の前の表
//   （lineage_v1/tables/{法令ID}.json の rewrites）と比べ、新しく付いた出来事のある今の条 X を出す。手元の作り直し（out/hanrei_v2/currefs_*）で
//   (a) 系譜で X に載せていたのに書き換えで載らなくなった引用（hide: rewrite・判決の版がその出来事より前）、(b) Jev の受け皿・判例ごとの Opus の判断・
//   条番号の無い判例の判断した条で X に載せていて、その判断の日（asof）がその出来事より前のもの、(c) 判決のときの条が改正で別の規定に差し替え・削除され
//   （how: gone・hide: gone）どこにも載らず、まだ Opus の判断が無い引用で、同じ改正・同じ日にできた・書き直された今の条（受け継いだ先の候補）があるもの
//   （2026-12-27。旧プロ責法4条（開示請求）→ 今の5条 など）を R2 update_state/lineage_judge_queue.json に入れる。
// run: 1 件ごとに「判決の判断・論理が今の条 X にも通用するか」を、問い方を変えて 2 回聞く（共有ノートの judge_lost.cjs の 1 回目・2 回目と同じ問い）。
//   両方が X を選んだときだけ載せる（lost_judge.json・lost_judge2.json に asof つきで書く＝decideShow がその条に載せる）。(c) は候補を判決のときの条文と
//   字の近い順に並べ、上の GONE_CANDS 本は本文ごと、残りは見出しと書き出しだけを全部見せて「判決の規律を今受け継いでいる条」を選ばせ、2 回とも選んだ条だけ載せる。条番号の無い判例の分は、
//   両方が選ばなければ nonum_final.json の decided から X を外す。費用は 1 回 $5（vars JUDGE_RUN_USD）・月 $20（JUDGE_MONTH_USD）まで。溢れた分は翌月へ。
//   R2 update_state/lineage_judge_budget/{月}.json で数える（Jev の 1 日の上限とは別の財布）。
// 書いた材料は、続けて流す relink_hanrei.cjs build → upload が R2 lineage_v1/policy/ と hanrei_v2/ に入れる。ログには件数・判例 ID・費用だけ
'use strict';

const fs = require('fs');
const path = require('path');
const J = require('./lib/llm_jobs.cjs');
const C = require('./lib/currefs.cjs');

const REPO = path.join(__dirname, '..', '..');
const DATA = process.env.LINEAGE_DATA || path.join(REPO, 'lineage_data');
const QUEUE = 'update_state/lineage_judge_queue.json';
const ITEM_MAX_USD = 0.08;   // 1 件（2 回）の費用の見込みの上限
const GONE_CANDS = 3;        // (c) 本文ごと見せる受け継いだ先の候補の数（判決のときの条文と字の近い順）。残りの候補も見出しと書き出しを全部見せる
const GONE_HEAD_CHARS = 60;   // (c) 本文を見せない候補の書き出しの字数
const GONE_HEAD_USD = 0.0006; // (c) 見出しだけの候補 1 本あたりの費用の見込み（2 回分）
const GONE_TARGETS_MAX = 400; // (c) 同じ改正でできた・書き直された今の条がこれより多い引用は待ち行列に入れず保留（候補を切り捨てて並べると本当の後継を落とすため）
// 判断の日（材料の asof が無いもの）: 旧法の受け皿の判定と判例ごとの Opus の判断は 2026-10-16、条番号の無い判例の判断した条は 2026-10-17
const ASOF_DEFAULT = { jev: '2026-10-16', opus: '2026-10-16', nonum: '2026-10-17' };

const SYS1 = 'あなたは日本の判例と法令の改正に詳しい法律家です。旧法や改正前の条文を引いた判決について、その判決が示した法的な判断・論理が、今の条文の解釈にも通用するかを判断します。判決が実際に判断した法律問題（論点）を判示事項と判決文から読み取り、その論点を今定めている条を候補から選びます。条文同士が似ていても、判決の判断を支えていた前提（要件・効果・制度）が改正で変わっていれば、通用しないとします。判決が引いているのが別の法令の同じ番号の条なら misread とします。答えは JSON だけで返します。';
const SYS2 = 'あなたは日本の判例の評釈を書く法律家です。古い判決が今も先例として使えるかを点検します。手順は 2 段です。第 1 段: 判示事項と判決文から、その判決が実際に判断した法律上の論点を 1 文で書き出し、その論点についての判断の理由づけを 1 文でまとめます。第 2 段: 候補の今の条文のうち、その論点を今定めている条を選び、判決の理由づけを支えていた前提（要件・効果・制度）が今の条でも保たれているかを確かめます。保たれていれば、その条を選びます。前提が変わっていれば選びません。判決が引いているのが別の法令の同じ番号の条なら misread とします。答えは JSON だけで返します。';

const rd = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : d);
const wr = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
const policyPath = (f) => path.join(DATA, 'out', 'policy', f);

// ---------------------------------------------------------------- enqueue
/**
 * 新しく付いた書き換えの出来事 → 待ち行列に入れる項目
 * @param {Map<string,object>} oldTables R2 の前の表（法令 ID → 表）
 * @param {Map<string,object>} lineages 今の系譜（法令 ID → lineage.json）
 * @param {Iterable<[string, object[]]>} currefs 手元の作り直しの [判例 ID, curRefs]
 * @param {object} policy { judge, nonum }（asof を見る）
 */
function findQueueItems(oldTables, lineages, currefs, policy) {
  const fresh = new Map();   // 'lawId|art' → [[date, law]]（新しい出来事だけ）
  for (const [id, L] of lineages) {
    const T = oldTables.get(id);
    if (!T || !T.rewrites) continue;   // 前の表に rewrites が無い（初めて）: 比べる元が無いので入れない
    const now = C.rewritesOf(L);
    for (const [art, evs] of Object.entries(now)) {
      const before = new Set((T.rewrites[art] || []).map((e) => `${e[0]}|${e[1]}`));
      const add = evs.filter((e) => !before.has(`${e[0]}|${e[1]}`) && !/平成16年12月1日法律第147号|平成7年5月12日法律第91号/.test(e[1] || ''));
      if (add.length) fresh.set(`${id}|${art}`, add);
    }
  }
  const items = {};
  const held = {};   // 入れずに保留した数（gone_many: 候補が GONE_TARGETS_MAX より多い）
  const P = policy || {};
  const succMemo = new Map();
  for (const [cid, refs] of currefs) {
    for (const c of refs || []) {
      const fr = c.from || {};
      // (c) 改正で別の規定に差し替え・削除されてどこにも載らない（まだ Opus の判断が無い）
      if (c.how === 'gone' && c.hide === 'gone' && fr.lawId && fr.art) {
        const key = `${cid}|${fr.lawId}|${fr.art}`;
        if (P.judge && P.judge[key] !== undefined) continue;
        const rep = (Array.isArray(c.notes) ? c.notes : []).find((n) => n && n.k === 'replaced');
        if (!rep || !rep.d) continue;
        const sk = `${fr.lawId}|${rep.d}|${rep.law || ''}`;
        if (!succMemo.has(sk)) succMemo.set(sk, successorsOf(lineages.get(fr.lawId), fr.lawId, rep.d, rep.law));
        const targets = succMemo.get(sk);
        if (targets.length > GONE_TARGETS_MAX) { held.gone_many = (held.gone_many || 0) + 1; continue; }
        if (targets.length) items[key] = { cid, kind: 'gone', from: fr, targets, event: [rep.d, rep.law || ''] };
        continue;
      }
      // (a) 系譜で載せていたのに書き換えで載らなくなった
      if (c.hide === 'rewrite') {
        const X = `${c.lawId}|${c.art}`;
        const ev = (fresh.get(X) || []).find((e) => (e[0] || '') > (fr.ver || ''));
        if (ev) items[`${cid}|${fr.lawId}|${fr.art}`] = { cid, kind: 'rewrite', from: fr, target: X, event: ev };
        continue;
      }
      // (b) AI の判断で載せていた（判断の日より後に書き換え）
      for (const d of c.show || []) {
        if (!['jev', 'opus', 'nonum'].includes(d.by)) continue;
        const X = `${d.lawId}|${d.art}`;
        let asof = ASOF_DEFAULT[d.by];
        if (d.by === 'opus') { const j = P.judge && P.judge[`${cid}|${fr.lawId}|${fr.art}`]; if (j && j.asof) asof = j.asof; }
        if (d.by === 'nonum') { const n = P.nonum && P.nonum[cid]; if (n && n.asof) asof = n.asof; }
        const ev = (fresh.get(X) || []).find((e) => (e[0] || '') > asof);
        if (!ev) continue;
        const key = d.by === 'nonum' ? `${cid}|nonum|${X}` : `${cid}|${fr.lawId}|${fr.art}`;
        items[key] = { cid, kind: d.by === 'nonum' ? 'nonum' : 'redo', by: d.by, from: d.by === 'nonum' ? null : fr, target: X, event: ev };
      }
    }
  }
  return { fresh, items, held };
}

/**
 * (c) 受け継いだ先の候補: 判決のときの条が差し替え・削除されたのと同じ日・同じ改正で、新しくできた・書き直された今の条（'法令ID|条'）
 * @param {object} L 今の系譜（lineage.json の final: 今の条番号 → 規定・lineage: 規定 → 出来事）
 */
function successorsOf(L, lawId, d, law) {
  if (!L || !L.final || !L.lineage) return [];
  const out = [];
  for (const [num, pid] of Object.entries(L.final)) {
    const evs = L.lineage[pid] || [];
    if (evs.some((e) => e && e.date === d && (e.op === '新しい規定' || e.op === '書き直し') && (!law || !e.law || e.law === law))) out.push(`${lawId}|${String(num).replace(/_/g, 'の')}`);
  }
  return out;
}

/**
 * 待ち行列に今回の分を足す。(c) 差し替えでどこにも載らない引用は毎回全部の判例から求め直すので、待っている間に系譜が変わったら
 * 候補と改正を今のものに置き換え（改番された後継を落とさない）、今はもう対象でない（判断が付いた・載るようになった・候補が無い）ものは外す
 * @returns {{ added: number, refreshed: number, removed: number }}
 */
function mergeQueue(qItems, items, today) {
  let added = 0, refreshed = 0, removed = 0;
  for (const [k, v] of Object.entries(items)) {
    const cur = qItems[k];
    if (!cur) { qItems[k] = { ...v, added: today }; added++; continue; }
    // (c) が絡むとき（待っていた (c) が系譜の訂正で書き換えの判断し直しになった、その逆も）は種類ごと今のものに置き換える
    const same = (f) => JSON.stringify(cur[f]) === JSON.stringify(v[f]);
    if ((v.kind === 'gone' || cur.kind === 'gone') && !(same('kind') && same('targets') && same('target') && same('event') && same('from'))) {
      qItems[k] = { ...v, added: cur.added || today };   // 候補が変われば前の試した回数も数え直す
      refreshed++;
    }
  }
  for (const k of Object.keys(qItems)) if (qItems[k].kind === 'gone' && !items[k]) { delete qItems[k]; removed++; }
  return { added, refreshed, removed };
}

async function enqueue({ r2, dry = false, log = console.log }) {
  const ids = fs.readdirSync(path.join(DATA, 'out')).filter((x) => /^[0-9A-Za-z]+$/.test(x) && fs.existsSync(path.join(DATA, 'out', x, 'lineage.json')));
  const oldTables = new Map(), lineages = new Map();
  const { R2 } = require('../update/lib/r2.cjs');
  await R2.pmap(ids, 8, async (id) => { const t = await r2.getJson(`lineage_v1/tables/${id}.json`); if (t) oldTables.set(id, t); });
  for (const id of ids) lineages.set(id, rd(path.join(DATA, 'out', id, 'lineage.json'), null));
  const dir = path.join(DATA, 'out', 'hanrei_v2', 'hanrei_v2');
  function* currefs() { for (const f of fs.readdirSync(dir).filter((x) => /^currefs_\d+\.json$/.test(x))) yield* Object.entries(rd(path.join(dir, f), {})); }
  const policy = { judge: rd(policyPath('lost_judge.json'), {}), nonum: rd(policyPath('nonum_final.json'), {}) };
  const { fresh, items, held } = findQueueItems(oldTables, lineages, currefs(), policy);
  const q = (await r2.getJson(QUEUE)) || { v: 1, items: {} };
  const { added, refreshed, removed } = mergeQueue(q.items, items, J.today());
  q.updatedAt = new Date().toISOString();
  // 今月の書き換えの出来事の控え（R2 update_state/lineage_monthly/{月}.json。条と改正法と施行日・待ち行列に入れた件数だけ。判決文は置かない）
  const events = [...fresh].map(([k, evs]) => ({ article: k, events: evs.map((e) => ({ d: e[0], law: e[1] })) })).sort((a, b) => a.article.localeCompare(b.article));
  const byKind = {};
  for (const v of Object.values(items)) byKind[v.kind] = (byKind[v.kind] || 0) + 1;
  const report = { month: J.month(), at: new Date().toISOString(), fresh_articles: fresh.size, queued_new: added, queued_by_kind: byKind, queue_total: Object.keys(q.items).length, events };
  if (!dry) {
    await r2.put(QUEUE, JSON.stringify(q));
    // 同じ月にもう一度流したとき（手で流し直した・作り直しを 2 回）も、その月の出来事を消さずに足す
    const mkey = `update_state/lineage_monthly/${J.month()}.json`;
    const prev = await r2.getJson(mkey);
    if (prev && Array.isArray(prev.events)) {
      const have = new Map(prev.events.map((e) => [e.article, e]));
      for (const e of report.events) have.set(e.article, e);
      report.events = [...have.values()].sort((x, y) => x.article.localeCompare(y.article));
      report.fresh_articles = report.events.length;
      report.queued_new = (prev.queued_new || 0) + added;
      for (const [k, n] of Object.entries(prev.queued_by_kind || {})) report.queued_by_kind[k] = (report.queued_by_kind[k] || 0) + n;
      report.runs = (prev.runs || 1) + 1;
    }
    await r2.put(mkey, JSON.stringify(report));
  }
  log(`新しく書き換えの出来事が付いた今の条 ${fresh.size}・待ち行列に足した ${added} 件（${Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join('・') || 'なし'}・全部で ${Object.keys(q.items).length} 件）${refreshed ? `・系譜が変わって候補を置き換えた ${refreshed} 件` : ''}${removed ? `・もう対象でなく外した ${removed} 件` : ''}${held.gone_many ? `・候補が ${GONE_TARGETS_MAX} 本より多くて保留 ${held.gone_many} 件` : ''}${dry ? '（--dry: 書いていない）' : ''}`);
  for (const e of events.slice(0, 20)) log(`  ${e.article}: ${e.events.map((x) => `${x.d} ${x.law}`).join('、')}`);
  return { fresh: fresh.size, added, total: Object.keys(q.items).length, report };
}

// ---------------------------------------------------------------- run
const KAN = '〇一二三四五六七八九';
const kan = (n) => { let s = ''; for (const [v, u] of [[1000, '千'], [100, '百'], [10, '十']]) { const q = Math.floor(n / v); n %= v; if (q) s += (q === 1 ? '' : KAN[q]) + u; } return s + (n ? KAN[n] : ''); };
function passage(text, art) {
  const t = J.z2h(text);
  const b = Number(String(art || '').split(/[_の]/)[0]);
  if (!b) return '';
  for (const re of [new RegExp(`(?<!\\d)${b}条`), new RegExp(`${kan(b)}条`)]) { const m = t.match(re); if (m) return t.slice(Math.max(0, m.index - 300), m.index + 300).replace(/\s+/g, ''); }
  return '';
}
const artName = (a) => `第${String(a).replace(/_/g, 'の')}条`;

/** 1 件を 2 回判断する → { a1: boolean, a2: boolean, misread, usd, reason } */
async function judgeItem(it, ctx) {
  const { rec, text, oldText, cur } = ctx;
  const fr = it.from;
  const cited = fr ? `${fr.law || fr.lawId} ${artName(fr.art)}${fr.old ? '（旧法）' : '（判決のときの版）'}` : '（判決文に条番号は無い。判断した条として付けていた）';
  const head = `判決: ${rec.court || ''} ${rec.dateJp || ''} ${rec.caseNo || ''} ${rec.title || ''}\n判示事項: ${(rec.hanji || rec.yoshi || '（なし）').slice(0, 600)}\n判決文の該当箇所: ${(fr ? passage(text, fr.art) : J.judgePart(rec, J.cleanText(text)).slice(0, 4000)) || '（見つからない）'}\n\n判決が引いた条: ${cited}\n判決のときの条文: ${oldText || '（手元に無い）'}\n`;
  const candLine = cur ? `${cur.title} ${cur.caption} ${cur.text}` : `${it.target}（今の条文を取れなかった）`;
  const b1 = `${head}\n候補（今の条文。${it.event[0]} 施行の ${it.event[1]} で書き換えられた後）:\n[1] ${candLine}\n\n次の JSON だけを返してください: {"misread":true/false,"applies":["判決の判断・論理が今も通用する候補の番号。無ければ空"],"premise_changed":true/false（改正で判断の前提が変わったか）,"reason":"60字以内"}`;
  const b2 = `【判決】${rec.court || ''} ${rec.dateJp || ''} ${rec.caseNo || ''} ${rec.title || ''}\n${head.split('\n').slice(1).join('\n')}\n【今の条文の候補】（${it.event[0]} 施行の ${it.event[1]} で書き換えられた後）\n(A) ${candLine}\n\n次の JSON だけを返してください: {"issue":"判決が判断した論点（1文）","reasoning":"判断の理由づけ（1文）","misread":true/false,"select":["その論点を今定め、理由づけの前提も保たれている候補の記号（例: A）。無ければ空"],"why":"60字以内"}`;
  const spend = ctx.spend || (() => {});
  const o1 = await ctx.api.opus(SYS1, b1, 1500); spend(o1.usd);
  const o2 = await ctx.api.opus(SYS2, b2, 1800); spend(o2.usd);
  const r1 = J.parseJsonReply(o1.text), r2 = J.parseJsonReply(o2.text);
  const p1 = !!(r1 && !r1.misread && (r1.applies || []).map(String).includes('1'));
  // 「改正で判断の前提が変わった」と言いながら候補を選んだ答えは矛盾。1 回目を選ばなかった側に倒す（2 回目が選んでいれば decideShow で食い違い＝確認待ち）
  const contradict = !!(p1 && r1.premise_changed === true);
  const a1 = p1 && !contradict;
  const a2 = !!(r2 && !r2.misread && (r2.select || []).map((x) => String(x).trim().toUpperCase()).includes('A'));
  return { a1, a2, r1, r2, contradict, usd: o1.usd + o2.usd };
}

// 字の近さ（2 字ずつの組の Dice）。候補を判決のときの条文と近い順に並べるだけに使う
function bigrams(t) { const s = J.z2h(String(t || '')).replace(/[\s（）()「」、。，．]/g, ''); const m = new Map(); for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; }
function dice(a, b) {
  const A = bigrams(a), B = bigrams(b);
  let n = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  for (const [g, v] of A) if (B.has(g)) n += Math.min(v, B.get(g));
  return na + nb ? (2 * n) / (na + nb) : 0;
}
/** (c) 候補を判決のときの条文（無ければ判決文のその条の辺り）と字の近い順に全部並べる（上の GONE_CANDS 本だけ本文ごと見せる） */
function rankGone(base, cands) {
  return cands.map((c) => ({ ...c, s: dice(base, `${c.cur.caption} ${c.cur.text}`) })).sort((a, b) => b.s - a.s || a.t.localeCompare(b.t));
}
/** 1 件（2 回）の費用の見込み。(c) は見出しだけの候補の分を足す */
function itemEstUsd(it) {
  const n = it && it.kind === 'gone' && Array.isArray(it.targets) ? it.targets.length : 0;
  return ITEM_MAX_USD + Math.max(0, n - GONE_CANDS) * GONE_HEAD_USD;
}

/** (c) 差し替え・削除された条の判決を、受け継いだ先の候補（複数）から 2 回選ばせる → { p1: [X], p2: [X], r1, r2, usd } */
async function judgeGone(it, ctx) {
  const { rec, text, oldText, cands } = ctx;
  const fr = it.from;
  const cited = `${fr.law || fr.lawId} ${artName(fr.art)}（判決のときの版。${it.event[0]} 施行の ${it.event[1] || '改正'} で別の規定に差し替え・削除された）`;
  const head = `判決: ${rec.court || ''} ${rec.dateJp || ''} ${rec.caseNo || ''} ${rec.title || ''}\n判示事項: ${(rec.hanji || rec.yoshi || '（なし）').slice(0, 600)}\n判決文の該当箇所: ${passage(text, fr.art) || '（見つからない）'}\n\n判決が引いた条: ${cited}\n判決のときの条文: ${oldText || '（手元に無い）'}\n`;
  // 字の近い上の GONE_CANDS 本は本文ごと、残りは見出しと書き出しだけ（本当の後継が字の近さで下に来ても落とさない）
  const line = (c, i) => (i < GONE_CANDS ? `${c.cur.title} ${c.cur.caption} ${c.cur.text}` : `${c.cur.title} ${c.cur.caption} ${String(c.cur.text || '').slice(0, GONE_HEAD_CHARS)}…`);
  const more = cands.length > GONE_CANDS ? `（上の ${GONE_CANDS} 本は本文全部、残り ${cands.length - GONE_CANDS} 本は見出しと書き出しだけ）` : '';
  const b1 = `${head}\n候補（同じ改正でできた・書き直された今の条文）${more}:\n${cands.map((c, i) => `[${i + 1}] ${line(c, i)}`).join('\n')}\n\n判決の判断・論理が今も通用し、判決のときの条の規律を今受け継いでいる候補を選んでください。次の JSON だけを返してください: {"misread":true/false,"applies":["候補の番号。無ければ空"],"premise_changed":true/false（改正で判断の前提が変わったか）,"reason":"60字以内"}`;
  const b2 = `【判決】${rec.court || ''} ${rec.dateJp || ''} ${rec.caseNo || ''} ${rec.title || ''}\n${head.split('\n').slice(1).join('\n')}\n【今の条文の候補】（同じ改正でできた・書き直された条）${more}\n${cands.map((c, i) => `(C${i + 1}) ${line(c, i)}`).join('\n')}\n\n次の JSON だけを返してください: {"issue":"判決が判断した論点（1文）","reasoning":"判断の理由づけ（1文）","misread":true/false,"select":["その論点を今定め、理由づけの前提も保たれている候補の記号（例: C1）。無ければ空"],"why":"60字以内"}`;
  const spend = ctx.spend || (() => {});
  const o1 = await ctx.api.opus(SYS1, b1, 1500); spend(o1.usd);
  const o2 = await ctx.api.opus(SYS2, b2, 1800); spend(o2.usd);
  const r1 = J.parseJsonReply(o1.text), r2 = J.parseJsonReply(o2.text);
  const usd = o1.usd + o2.usd;
  // 形の欠けた答え（{} など）を「該当なし」と区別する: misread は真偽・選んだ候補は配列で、どれも候補の範囲の番号・記号
  const pick1 = (x) => { const v = String(x).trim(); return /^[1-9]\d*$/.test(v) ? cands[Number(v) - 1] : undefined; };
  const pick2 = (x) => { const m = /^C([1-9]\d*)$/.exec(String(x).trim().toUpperCase()); return m ? cands[Number(m[1]) - 1] : undefined; };
  const okShape = (r, f, pick) => !!r && typeof r === 'object' && typeof r.misread === 'boolean' && Array.isArray(r[f]) && r[f].every((x) => pick(x));
  if (!okShape(r1, 'applies', pick1) || typeof r1.premise_changed !== 'boolean' || !okShape(r2, 'select', pick2)) return { invalid: true, usd };
  const picked1 = r1.misread ? [] : [...new Set(r1.applies.map(pick1).map((c) => c.t))];
  // 「改正で判断の前提が変わった」と言いながら候補を選んだ答えは矛盾。1 回目は何も選ばなかった扱いにして載せない
  // （2 回目が選んでいれば decideShow で食い違い＝オーナーの確認待ち）。選んだ候補は記録に残す
  const contradict = !!(picked1.length && r1.premise_changed);
  const p1 = contradict ? [] : picked1;
  const p2 = r2.misread ? [] : [...new Set(r2.select.map(pick2).map((c) => c.t))];
  return { p1, p2, r1, r2, contradict, picked1, usd };
}

async function runQueue({ r2, api, runUsd, monthUsd, fetchImpl = fetch, log = console.log }) {
  const q = (await r2.getJson(QUEUE)) || { v: 1, items: {} };
  // 改正の判断し直し（rewrite・redo・nonum）を先に、(c) 差し替えでどこにも載らない引用（初めは数が多い）は後に。月の上限は同じ財布
  const pri = (k) => (q.items[k].kind === 'gone' ? 1 : 0);
  const keys = Object.keys(q.items).sort((a, b) => pri(a) - pri(b) || String(q.items[a].added || '').localeCompare(String(q.items[b].added || '')) || a.localeCompare(b));
  const budget = await J.loadBudget(r2);
  const jb = budget.doc.judge;
  const rid = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  jb.runs = jb.runs || {};
  let runSpent = 0, stopped = null;
  const L1 = rd(policyPath('lost_judge.json'), {}), L2 = rd(policyPath('lost_judge2.json'), {}), NF = rd(policyPath('nonum_final.json'), {});
  const memo = new Map();
  const artMemo = new Map();   // (c) 候補の今の条文（同じ改正の候補を多くの判例で使い回す）
  const textsMemo = new Map();
  const oldSrc = {};
  // 判決のときの条文の控え（texts.py）: 手元の $LINEAGE_DATA/out/texts/ か R2 lineage_v1/texts/
  const loadTexts = async (lawId) => {
    if (!textsMemo.has(lawId)) {
      const p = path.join(DATA, 'out', 'texts', `${lawId}.json`);
      let doc = null;
      try { doc = fs.existsSync(p) ? rd(p, null) : await r2.getJson(`lineage_v1/texts/${lawId}.json`); } catch { doc = null; }
      textsMemo.set(lawId, doc);
    }
    return textsMemo.get(lawId);
  };
  const done = [];
  const out = { keep: 0, drop: 0 };
  log(`待ち行列 ${keys.length} 件・今月の費用 $${(jb.usd || 0).toFixed(2)} / $${monthUsd}・1 回 $${runUsd}`);
  for (const k of keys) {
    const it = q.items[k];
    const est = itemEstUsd(it);
    if (runSpent + est > runUsd) { stopped = 'run_budget'; break; }
    if ((jb.usd || 0) + est > monthUsd) { stopped = 'month_budget'; break; }
    const sk = `hanrei_v1/cases_${String(Math.floor(parseInt(it.cid, 10) / 100)).padStart(4, '0')}.json`;
    if (!memo.has(sk)) memo.set(sk, (await r2.getJson(sk)) || {});
    const rec = memo.get(sk)[it.cid];
    if (!rec) { done.push(k); continue; }
    const ft = await r2.getJson(`hanrei_v2/fulltext/${it.cid}.json`);
    const text = (ft && ft.text) || (rec.sections || []).map((s) => (s && s.text) || '').join('\n');
    const at = await J.articleAtJudgment(it.from, rec.dateIso, loadTexts, fetchImpl);
    // 系譜の控えは名古屋大学のデータの改め文を当てて組み立てた文。e-Gov の版と食い違った条はそう添える（Opus が文の細部に頼りすぎない）
    const oldText = at.text && at.src === 'lineage' ? `${at.text}（改め文を当てて組み立て直した判決のときの文${at.approx ? '。この条は後の版との答え合わせで食い違いがあり、細かい改正が当たっていないことがある。参考にとどめる' : ''}）` : at.text;
    { const k = at.approx ? 'lineage_approx' : (at.src || 'none'); oldSrc[k] = (oldSrc[k] || 0) + 1; }
    let res;
    // 呼んだ分の費用は、2 回目が失敗しても数える（呼ぶたびに足す）
    let itemUsd = 0;
    const spend = (u) => { itemUsd += Number(u) || 0; };
    try {
      if (it.kind === 'gone') {
        // 候補の今の条文が 1 本でも取れなければ判断しない（本当の後継を落としたまま「該当なし」と書かない）。取れなかったものは覚えない
        const cands = [];
        let missing = 0;
        for (const t of it.targets || []) {
          if (!artMemo.has(t)) { const [l, a] = t.split('|'); const cur = await api.article(l, a); if (cur) artMemo.set(t, cur); }
          const cur = artMemo.get(t);
          if (cur) cands.push({ t, cur }); else missing++;
        }
        if (missing || !cands.length) { it.tries = (it.tries || 0) + 1; out.incomplete = (out.incomplete || 0) + 1; if (it.tries >= 3) done.push(k); continue; }
        // 比べる元（判決のときの条文・判決文のその条の辺り）が無いか、どの候補とも字が重ならないのに候補を絞るなら判断しない（根拠なく候補を落とさない）
        const base = at.text || passage(text, it.from.art);
        const ranked = rankGone(base, cands);
        if (cands.length > GONE_CANDS && (!base || !(ranked[0] && ranked[0].s > 0))) { it.tries = (it.tries || 0) + 1; out.nobase = (out.nobase || 0) + 1; if (it.tries >= 3) done.push(k); continue; }
        res = await judgeGone(it, { rec, text, oldText, cands: ranked, api, spend });
      } else {
        const [tl, ta] = it.target.split('|');
        res = await judgeItem(it, { rec, text, oldText, cur: await api.article(tl, ta), api, spend });
      }
    } catch (e) {
      runSpent += itemUsd;
      jb.usd = (jb.usd || 0) + itemUsd;
      it.tries = (it.tries || 0) + 1; if (it.tries >= 3) done.push(k); continue;
    }
    runSpent += itemUsd;
    jb.usd = (jb.usd || 0) + itemUsd;
    jb.items = (jb.items || 0) + 1;
    // 形の欠けた答え: 費用は数え、判断として書かずに待ち行列に残す（3 回で外す。判断が無いので次の作り直しでまた入る）
    if (res.invalid) { it.tries = (it.tries || 0) + 1; out.invalid = (out.invalid || 0) + 1; if (it.tries >= 3) done.push(k); continue; }
    const keep = it.kind === 'gone' ? res.p1.some((x) => res.p2.includes(x)) : res.a1 && res.a2;
    if (keep) out.keep++; else out.drop++;
    if (res.contradict) out.contradict = (out.contradict || 0) + 1;
    const cx = res.contradict ? { contradict: true, ...(res.picked1 ? { picked: res.picked1 } : {}) } : {};
    const asof = J.today();
    if (it.kind === 'gone') {
      // まだ判断の無い引用だけを入れているので、そのまま書く（decideShow が 2 回の applies の重なりに載せる）
      L1[k] = { applies: res.p1, misread: !!(res.r1 && res.r1.misread), reason: res.r1 && res.r1.reason ? String(res.r1.reason).slice(0, 300) : '', asof, event: it.event, kind: 'gone', ...cx };
      L2[k] = { applies: res.p2, misread: !!(res.r2 && res.r2.misread), why: res.r2 && res.r2.why ? String(res.r2.why).slice(0, 300) : '', asof };
    } else if (it.kind === 'nonum') {
      const n = NF[it.cid];
      if (n && !keep) { n.decided = (n.decided || []).filter((x) => String(x).replace(/_/g, 'の') !== it.target); n.redone = { asof, target: it.target, event: it.event }; }
      if (n && keep) n.asof = asof;
    } else {
      // 両方が今の条 X を選んだときだけ applies に X（decideShow が両方の applies の重なりに載せる）。前の判断のほかの条はそのまま残す
      const norm = (a) => String(a).replace(/_/g, 'の');
      const keepOthers = (e) => ((e && !e.misread && Array.isArray(e.applies)) ? e.applies.map(norm).filter((a) => a !== it.target) : []);
      const o1 = keepOthers(L1[k]), o2 = keepOthers(L2[k]);
      L1[k] = { applies: [...o1, ...(res.a1 ? [it.target] : [])], misread: !!(res.r1 && res.r1.misread) && !o1.length, reason: res.r1 && res.r1.reason ? String(res.r1.reason).slice(0, 300) : ((L1[k] && L1[k].reason) || ''), asof, event: it.event, kind: it.kind, ...cx };
      L2[k] = { applies: [...o2, ...(res.a2 ? [it.target] : [])], misread: !!(res.r2 && res.r2.misread) && !o2.length, why: res.r2 && res.r2.why ? String(res.r2.why).slice(0, 300) : '', asof };
    }
    done.push(k);
    log(`  ${it.cid} ${it.kind === 'gone' ? `${it.from.lawId}|${it.from.art} →${keep ? ` ${res.p1.filter((x) => res.p2.includes(x)).join(',')}` : ''}` : it.target}: ${keep ? '載せる' : '載せない'}（$${itemUsd.toFixed(3)}）`);
  }
  wr(policyPath('lost_judge.json'), L1);
  wr(policyPath('lost_judge2.json'), L2);
  wr(policyPath('nonum_final.json'), NF);
  for (const k of done) delete q.items[k];
  q.updatedAt = new Date().toISOString();
  await r2.put(QUEUE, JSON.stringify(q));
  jb.runs[rid] = runSpent;
  await J.saveBudget(r2, budget);
  log(`判決のときの条文: ${Object.entries(oldSrc).map(([k, n]) => `${{ lineage: '系譜の控え', lineage_approx: '系譜の控え（食い違いあり）', egov: 'e-Gov の版', none: '無し' }[k] || k} ${n}`).join('・') || '（判断なし）'}`);
  log(`判断した ${done.length} 件（載せる ${out.keep}・載せない ${out.drop}${out.invalid ? `・答えの形が欠けて判断しなかった ${out.invalid}` : ''}${out.incomplete ? `・候補の条文が取れず判断しなかった ${out.incomplete}` : ''}${out.nobase ? `・比べる元が無く候補を絞れず判断しなかった ${out.nobase}` : ''}${out.contradict ? `・前提が変わったと言いながら選んだ矛盾した答え（載せない） ${out.contradict}` : ''}）・この回 $${runSpent.toFixed(2)}・今月 $${(jb.usd || 0).toFixed(2)}・残り ${Object.keys(q.items).length} 件${stopped ? `・止めた理由 ${stopped}` : ''}`);
  return { judged: done.length, keep: out.keep, drop: out.drop, left: Object.keys(q.items).length, stopped };
}

module.exports = { GONE_CANDS, GONE_TARGETS_MAX, itemEstUsd, findQueueItems, mergeQueue, successorsOf, rankGone, enqueue, runQueue, judgeItem, judgeGone, QUEUE };

if (require.main === module) {
  (async () => {
    const mode = process.argv[2] || 'status';
    const { R2 } = require('../update/lib/r2.cjs');
    const r2 = new R2();
    if (mode === 'enqueue') { await enqueue({ r2, dry: process.argv.includes('--dry') }); return; }
    if (mode === 'run') {
      const api = J.makeApi({ url: process.env.JUDGE_URL, key: process.env.JUDGE_KEY });
      const r = await runQueue({ r2, api, runUsd: Number(process.env.JUDGE_RUN_USD || 5), monthUsd: Number(process.env.JUDGE_MONTH_USD || 20) });
      // 判断した件数を Actions に渡す（0 なら作り直しをもう一度流さない）
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `judged=${r.judged}\n`);
      return;
    }
    const q = (await r2.getJson(QUEUE)) || { items: {} };
    const b = await J.loadBudget(r2);
    console.log(`待ち行列 ${Object.keys(q.items || {}).length} 件・今月 $${(b.doc.judge.usd || 0).toFixed(2)}（${b.doc.judge.items || 0} 件）`);
  })().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
}

// ¥0 の確かめ: 条番号の無い判例の判断した条（nonum_cases.cjs）と、改正で書き換えられた条の判断し直し（judge_cases.cjs）。
//   Worker（/api/select・/api/jev-score・/api/chat・/api/articles）と e-Gov は呼ばない作り物、R2 は R2_FAKE_DIR（一時フォルダ）
//   node scripts/lineage/check_judge.cjs
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'check-judge-'));
process.env.LINEAGE_DATA = path.join(TMP, 'data');
const { R2 } = require('../update/lib/r2.cjs');
const N = require('./nonum_cases.cjs');
const JC = require('./judge_cases.cjs');
const J = require('./lib/llm_jobs.cjs');

let fails = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'OK ' : 'NG '} ${name}${ok ? '' : `  → ${JSON.stringify(detail).slice(0, 400)}`}`); if (!ok) fails++; };
const lex = { nameToId: new Map([['民法', '129AC0000000089'], ['刑法', '140AC0000000045']]) };

// 作り物の Worker: 候補は固定、Jev の点は判決文の言葉で決め、Opus は決まった JSON を返す
function fakeApi(opts = {}) {
  const calls = { select: 0, jev: 0, opus: 0, article: 0 };
  return {
    calls,
    async select() { calls.select++; return { jpy: 4, cands: [{ law: '129AC0000000089', art: '709', title: '民法第七百九条', caption: '（不法行為）', text: '故意又は過失によって…' }, { law: '140AC0000000045', art: '199', title: '刑法第百九十九条', caption: '（殺人）', text: '人を殺した者は…' }] }; },
    async jevScore(rec, text, cands) { calls.jev++; if (opts.jev429) { const e = new Error('HTTP 429'); e.budget = true; throw e; } const s = {}; for (const c of cands) s[`${c.law}|${c.art}`] = /損害賠償/.test(text) && c.art === '709' ? 0.91 : 0.2; return { scores: s, usd: 0.001 }; },
    async opus(sys, body) {
      calls.opus++;
      if (/旧法や改正前|評釈/.test(sys)) return { text: opts.judgeReply ? opts.judgeReply(sys) : '{"misread":false,"premise_changed":false,"applies":["1"],"select":["A"],"reason":"通用する","why":"保たれている"}', usd: 0.02 };
      return { text: '{"picks":[2],"other":["民法第七一〇条"],"none":"","reason":"殺人の故意を判断"}', usd: 0.03 };
    },
    async article(law, art) { calls.article++; return law === '129AC0000000089' && ['709', '710'].includes(String(art)) ? { law, art, title: `民法第${art}条`, caption: '', text: '…' } : null; },
  };
}

(async () => {
  // ---------------------------------------------------------------- decideCase
  {
    const api = fakeApi();
    let r = await N.decideCase({ court: '東京地方裁判所', hanji: '交通事故の損害賠償' }, '理由 被告は原告に損害賠償の責任を負う。', api, lex);
    check('Jev で 0.7 以上の候補を判断した条にする（how: Jev）', r.res.how === 'Jev' && r.res.decided.join() === '129AC0000000089|709' && api.calls.opus === 0, r);
    check('費用: 選定の円と Jev のドル', r.jpy === 4 && r.usd > 0, r);
    r = await N.decideCase({ court: '大阪地方裁判所' }, '理由 被告人は被害者を殺害した。', api, lex);
    check('Jev で決まらなければ Opus が候補から選び、候補の外の条は今の条があると確かめたものだけ（how: Opus・理由）', r.res.how === 'Opus' && r.res.decided.join() === '140AC0000000045|199,129AC0000000089|710' && r.res.reason === '殺人の故意を判断', r);
    r = await N.decideCase({ court: '最高裁判所' }, '本件上告の趣意は、上告の理由としてその適法要件を欠く。よって主文のとおり決定する。', api, lex);
    check('最高裁の上告理由に当たらない型の決定は載せない（Worker を呼ばない）', r.res.how === '上告理由に当たらない等' && !r.res.decided.length, r);
    r = await N.decideCase({ court: '東京地方裁判所' }, '理由 本件条例の解釈について判断する。', api, lex);
    check('Jev で決まらない条例の判決は載せない（Opus を呼ばない）', r.res.how === '条例' && !r.res.decided.length, r);
    r = await N.decideCase({ court: '東京地方裁判所' }, '', api, lex);
    check('判決文の無い判例は載せない', r.res.how === '判決文なし', r);
    check('待ち行列に入れる判定: 引用なし・「法令名＋第○条」の形なし', N.isNoNumCase({ lawRefs: [] }, '被告は損害を賠償する責任を負う。') && !N.isNoNumCase({ lawRefs: [] }, '民法七〇九条により責任を負う。') && !N.isNoNumCase({ lawRefs: [{ lawId: 'x', art: '1' }] }, '責任を負う。'));
  }

  // ---------------------------------------------------------------- runQueue（R2 は一時フォルダ）
  {
    const dir = path.join(TMP, 'r2a');
    const put = (k, v) => { const p = path.join(dir, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    const get = (k) => { const p = path.join(dir, ...k.split('/')); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; };
    put(N.QUEUE, { v: 1, items: { 90010: { added: '2026-10-18' }, 90011: { added: '2026-10-18' }, 90012: { added: '2026-10-19' } } });
    put('hanrei_v1/cases_0900.json', {
      90010: { id: '90010', court: '東京地方裁判所', dateJp: '令和8年10月1日', dateIso: '2026-10-01', title: '損害賠償請求事件', hanji: '交通事故の損害賠償', sections: [] },
      90011: { id: '90011', court: '大阪地方裁判所', dateJp: '令和8年10月2日', dateIso: '2026-10-02', title: '殺人被告事件', sections: [{ text: '被告人は被害者を殺害した。' }] },
      90012: { id: '90012', court: '東京地方裁判所', dateJp: '令和8年10月3日', dateIso: '2026-10-03', title: '損害賠償請求事件', sections: [{ text: '損害賠償' }] },
    });
    put('hanrei_v2/fulltext/90010.json', { id: '90010', text: '理由 被告は原告に損害賠償の責任を負う。' });
    put('hanrei_v2/index.json', { cases: 3 });
    put('hanrei_v2/links/129AC0000000089.json', { 709: { total: 1, items: [{ id: '80001', court: '最高裁判所', dateJp: '平成20年1月1日', url: 'u' }] } });
    const r2 = new R2({ fakeDir: dir });
    const logs = [];
    const res = await N.runQueue({ r2, api: fakeApi(), lex, weekJpy: 20, log: (s) => logs.push(s) });
    check('1 週の上限: 1 件 ¥12 の見込みで上限に当たる前に止め、残りは待ち行列に残す', res.stopped === 'week_budget' && res.left === 1 && Object.keys(get(N.QUEUE).items).join() === '90012', { res, q: get(N.QUEUE) });
    const pol = get(N.POLICY_KEY);
    check('結果を nonum_final.json に足す（asof つき）', pol && pol['90010'].how === 'Jev' && pol['90011'].how === 'Opus' && pol['90010'].asof, pol);
    const L = get('hanrei_v2/links/129AC0000000089.json');
    const it = L && L['709'] && L['709'].items.find((x) => x.id === '90010');
    check('hanrei_v2 の links に judge.by = nonum の item を足す（最高裁の後ろ・total を増やす）', it && it.judge.by === 'nonum' && it.judge.how === 'jev' && L['709'].total === 2 && L['709'].items[0].id === '80001', L);
    const L2 = get('hanrei_v2/links/140AC0000000045.json');
    check('Opus の分は理由を持つ', L2 && L2['199'].items[0].judge.how === 'opus' && L2['199'].items[0].judge.reason === '殺人の故意を判断', L2);
    const cr = get('hanrei_v2/currefs_0900.json');
    check('currefs に how: nonum', cr && cr['90010'][0].how === 'nonum' && cr['90010'][0].show[0].by === 'nonum', cr);
    const b = get(`${J.BUDGET_PREFIX}/${J.month()}.json`);
    check('費用の台帳（月・週）に数える', b && b.nonum.cases === 2 && b.nonum.weeks[J.isoWeek()] > 0, b);
    check('退避してから書き、作業中の印を外す', fs.readdirSync(path.join(dir, 'update_state', 'hanrei_v2_backup')).some((x) => x.startsWith('nonum-')) && !get('update_state/hanrei_apply_inprogress.json'));
    const r2b = new R2({ fakeDir: dir });
    const res2 = await N.runQueue({ r2: r2b, api: fakeApi({ jev429: true }), lex, weekJpy: 1000, log: () => {} });
    check('Jev の 1 日の上限（429）に当たったらその回は止め、待ち行列に残す', res2.stopped === 'jev_daily' && res2.left === 1, res2);
  }

  // ---------------------------------------------------------------- judge_cases: 待ち行列に入れるもの
  {
    const oldTables = new Map([['129AC0000000089', { rewrites: { 570: [['2020-04-01', '平成29年6月2日法律第44号']] } }]]);
    const lineages = new Map([['129AC0000000089', { final: { 570: 'P1', 415: 'P2', 709: 'P3' }, lineage: {
      P1: [{ date: '2020-04-01', op: '新しい規定', law: '平成29年6月2日法律第44号' }],
      P2: [{ date: '2027-04-01', op: '書き直し', law: '令和8年法律第1号' }],
      P3: [{ date: '2027-04-01', op: '書き直し', law: '令和8年法律第1号' }] } }]]);
    const currefs = [
      ['1', [{ lawId: '129AC0000000089', art: '415', how: 'same', from: { lawId: '129AC0000000089', art: '415', ver: '2010-01-01' }, show: [], hide: 'rewrite' }]],
      ['2', [{ lawId: '129AC0000000089', art: '570', how: 'same', from: { lawId: '129AC0000000089', art: '570', ver: '2010-01-01' }, show: [], hide: 'rewrite' }]],
      ['3', [{ lawId: null, art: null, how: 'gone', from: { lawId: '129AC0000000089', art: '43', ver: '1950-01-01' }, show: [{ lawId: '129AC0000000089', art: '709', by: 'opus' }] }]],
      ['4', [{ lawId: '129AC0000000089', art: '709', how: 'nonum', from: null, show: [{ lawId: '129AC0000000089', art: '709', by: 'nonum' }] }]],
      ['5', [{ lawId: '129AC0000000089', art: '709', how: 'same', from: { lawId: '129AC0000000089', art: '709', ver: '2028-01-01' }, show: [{ lawId: '129AC0000000089', art: '709', by: 'lineage' }] }]],
    ];
    const { fresh, items } = JC.findQueueItems(oldTables, lineages, currefs, { judge: {}, nonum: {} });
    check('新しく付いた書き換えの出来事だけ（前の表にある出来事は入れない）', fresh.size === 2 && fresh.has('129AC0000000089|415') && !fresh.has('129AC0000000089|570'), [...fresh]);
    check('待ち行列: 書き換えで載らなくなった引用・Opus の判断・条番号の無い判例の判断した条（系譜で載せたまま・書き換えより後の判決は入れない）',
      items['1|129AC0000000089|415'] && items['1|129AC0000000089|415'].kind === 'rewrite' && items['3|129AC0000000089|43'] && items['3|129AC0000000089|43'].kind === 'redo'
      && items['4|nonum|129AC0000000089|709'] && items['4|nonum|129AC0000000089|709'].kind === 'nonum' && !items['2|129AC0000000089|570'] && Object.keys(items).length === 3, items);
    const none = JC.findQueueItems(new Map([['129AC0000000089', {}]]), lineages, currefs, {});
    check('前の表に rewrites が無ければ（初めて）入れない', none.fresh.size === 0 && !Object.keys(none.items).length);

    // run: 2 回とも通用するなら載せる・片方だけなら載せない・上限
    const dir = path.join(TMP, 'r2b');
    const put = (k, v) => { const p = path.join(dir, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put(JC.QUEUE, { v: 1, items: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { ...v, added: '2026-11-02' }])) });
    put('hanrei_v1/cases_0000.json', { 1: { id: '1', court: '最高裁判所', dateJp: '平成22年1月1日', dateIso: '2010-01-01', sections: [{ text: '民法415条の債務不履行について判断する。' }] }, 3: { id: '3', court: '最高裁判所', dateIso: '1950-01-01', sections: [{ text: '民法43条' }] }, 4: { id: '4', court: '東京地方裁判所', dateIso: '2020-01-01', sections: [{ text: '損害賠償' }] } });
    fs.mkdirSync(path.join(process.env.LINEAGE_DATA, 'out', 'policy'), { recursive: true });
    fs.writeFileSync(path.join(process.env.LINEAGE_DATA, 'out', 'policy', 'nonum_final.json'), JSON.stringify({ 4: { how: 'Jev', decided: ['129AC0000000089|709'] } }));
    fs.writeFileSync(path.join(process.env.LINEAGE_DATA, 'out', 'policy', 'lost_judge.json'), JSON.stringify({ '3|129AC0000000089|43': { applies: ['129AC0000000089|34', '129AC0000000089|709'] } }));
    const r2 = new R2({ fakeDir: dir });
    // 1 回目の問いだけ「通用する」・2 回目は「通用しない」→ 条番号の無い判例（4）から 709 を外す。ほかは 2 回とも通用する
    const api = fakeApi({ judgeReply: (sys) => (/評釈/.test(sys) && api._n++ >= 2 ? '{"misread":false,"select":[],"why":"前提が変わった"}' : '{"misread":false,"premise_changed":false,"applies":["1"],"select":["A"],"reason":"通用する","why":"保たれている"}') });
    api._n = 0;
    const fetchImpl = async () => ({ ok: false, text: async () => '' });   // e-Gov を呼ばない
    const res = await JC.runQueue({ r2, api, runUsd: 5, monthUsd: 20, fetchImpl, log: () => {} });
    const rdp = (f) => JSON.parse(fs.readFileSync(path.join(process.env.LINEAGE_DATA, 'out', 'policy', f), 'utf8'));
    const L1 = rdp('lost_judge.json'), L2 = rdp('lost_judge2.json'), NF = rdp('nonum_final.json');
    check('2 回とも通用する: lost_judge と lost_judge2 の applies に今の条（asof つき）', L1['1|129AC0000000089|415'].applies.join() === '129AC0000000089|415' && L2['1|129AC0000000089|415'].applies.join() === '129AC0000000089|415' && L1['1|129AC0000000089|415'].asof, { L1, L2 });
    check('前の判断のほかの条は残す（34 条はそのまま・709 条を判断し直す）', L1['3|129AC0000000089|43'].applies.includes('129AC0000000089|34') && L1['3|129AC0000000089|43'].applies.includes('129AC0000000089|709'), L1);
    check('条番号の無い判例: 2 回目が通用しないとしたら decided から外す', NF['4'].decided.length === 0 && NF['4'].redone, NF);
    check('判断したものは待ち行列から外し、台帳に数える', res.judged === 3 && res.left === 0, res);
    const r2c = new R2({ fakeDir: dir });
    put(JC.QUEUE, { v: 1, items: { 'x|y|1': { cid: '1', kind: 'rewrite', from: { lawId: '129AC0000000089', art: '415', ver: '2010-01-01' }, target: '129AC0000000089|415', event: ['2027-04-01', 'x'] } } });
    const res3 = await JC.runQueue({ r2: r2c, api: fakeApi(), runUsd: 5, monthUsd: 0.1, fetchImpl, log: () => {} });
    check('月の上限に当たる前に止め、待ち行列に残す', res3.stopped === 'month_budget' && res3.left === 1, res3);
  }

  // ---------------------------------------------------------------- judge_cases (c): 改正で差し替え・削除されてどこにも載らない引用（2026-12-27）
  {
    const LAW = '413AC0000000137';
    const ACT = '令和3年4月28日法律第27号';
    const lineages = new Map([[LAW, { final: { 4: 'P4', 5: 'P6', 6: 'P7', 2: 'P2' }, lineage: {
      P2: [{ date: '2013-05-26', op: 'e-Gov の一番古い版', num: '2' }, { date: '2022-10-01', law: ACT, op: '文言の改正', num: '2' }],
      P4: [{ date: '2013-05-26', op: 'e-Gov の一番古い版', num: '3_2' }, { date: '2022-10-01', law: ACT, op: '番号の変更', from: '3_2', num: '4' }],
      P5: [{ date: '2013-05-26', op: 'e-Gov の一番古い版', num: '4' }, { date: '2022-10-01', law: ACT, op: '別の規定に差し替え・削除', num: '4' }],
      P6: [{ date: '2022-10-01', law: ACT, op: '新しい規定', num: '5' }],
      P7: [{ date: '2022-10-01', law: ACT, op: '新しい規定', num: '6' }] } }]]);
    check('受け継いだ先の候補: 同じ日・同じ改正で新しくできた・書き直された今の条だけ（番号の変更・文言の改正は入れない）', JC.successorsOf(lineages.get(LAW), LAW, '2022-10-01', ACT).sort().join() === `${LAW}|5,${LAW}|6`);
    const gone = (cid, notes, hide = 'gone') => [cid, [{ lawId: null, art: null, how: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, notes, show: [], hide }]];
    const currefs = [
      gone('10', [{ k: 'replaced', d: '2022-10-01', law: ACT }]),
      gone('11', [{ k: 'replaced', d: '2022-10-01', law: ACT }]),
      gone('12', [{ k: 'replaced' }]),
      gone('13', [{ k: 'replaced', d: '2022-10-01', law: ACT }], 'boiler'),
    ];
    const { items } = JC.findQueueItems(new Map(), lineages, currefs, { judge: { [`11|${LAW}|4`]: { applies: [] } } });
    check('待ち行列 (c): 差し替えでどこにも載らない引用（前の表が無くても・書き換えの出来事が無くても）。判断済み・日の無い差し替え・決まり文句は入れない',
      Object.keys(items).join() === `10|${LAW}|4` && items[`10|${LAW}|4`].kind === 'gone' && items[`10|${LAW}|4`].targets.sort().join() === `${LAW}|5,${LAW}|6` && items[`10|${LAW}|4`].event[0] === '2022-10-01', items);
    const rk = JC.rankGone('特定電気通信による情報の流通によって自己の権利を侵害されたとする者は発信者情報の開示を請求することができる', [
      { t: `${LAW}|6`, cur: { caption: '（開示関係役務提供者の義務等）', text: '開示関係役務提供者は、前条の規定による開示の請求を受けたときは、意見を聴かなければならない。' } },
      { t: `${LAW}|5`, cur: { caption: '（発信者情報の開示請求）', text: '特定電気通信による情報の流通によって自己の権利を侵害されたとする者は、発信者情報の開示を請求することができる。' } }]);
    check('候補は判決のときの条文と字の近い順', rk[0].t === `${LAW}|5` && rk.length === 2, rk.map((x) => [x.t, x.s]));

    const dir = path.join(TMP, 'r2g');
    const put = (k, v) => { const p = path.join(dir, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put(JC.QUEUE, { v: 1, items: {
      [`10|${LAW}|4`]: { ...items[`10|${LAW}|4`], added: '2026-12-27' },
      [`20|${LAW}|4`]: { cid: '20', kind: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, targets: [`${LAW}|5`, `${LAW}|6`], event: ['2022-10-01', ACT], added: '2026-12-27' } } });
    put('hanrei_v1/cases_0000.json', { 10: { id: '10', court: '最高裁判所', dateIso: '2010-04-08', sections: [{ text: '法4条1項に基づく発信者情報の開示請求' }] }, 20: { id: '20', court: '東京地方裁判所', dateIso: '2015-01-01', sections: [{ text: '法4条1項' }] } });
    const pol = path.join(process.env.LINEAGE_DATA, 'out', 'policy');
    fs.writeFileSync(path.join(pol, 'lost_judge.json'), '{}');
    fs.writeFileSync(path.join(pol, 'lost_judge2.json'), '{}');
    const bodies = [];
    const api = {
      async article(l, a) { return { law: l, art: a, title: `法第${a}条`, caption: a === '5' ? '（発信者情報の開示請求）' : '（意見の聴取）', text: a === '5' ? '発信者情報の開示を請求することができる。' : '意見を聴かなければならない。' }; },
      // 判例 10 は 2 回とも 5 条（1 回目 [1]・2 回目 A）。判例 20 は 1 回目 5 条・2 回目 6 条（食い違い）
      async opus(sys, body) { bodies.push(body); const one = /評釈/.test(sys); const c20 = /東京地方裁判所/.test(body); const first = /\[1\] 法第5条/.test(body) || /\(C1\) 法第5条/.test(body);
        if (!one) return { text: JSON.stringify({ misread: false, applies: [first ? '1' : '2'], premise_changed: false, reason: '開示請求の規律を受け継ぐ' }), usd: 0.02 };
        return { text: JSON.stringify({ misread: false, select: [c20 ? (first ? 'C2' : 'C1') : (first ? 'C1' : 'C2')], why: '同じ論点' }), usd: 0.02 }; },
    };
    const res = await JC.runQueue({ r2: new R2({ fakeDir: dir }), api, runUsd: 5, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    const rdp = (f) => JSON.parse(fs.readFileSync(path.join(pol, f), 'utf8'));
    const L1 = rdp('lost_judge.json'), L2 = rdp('lost_judge2.json');
    check('(c) の問い: 候補を複数並べ（字の近い 5 条が先）・差し替えの改正を書く', bodies.length === 4 && bodies.every((b) => /別の規定に差し替え・削除された/.test(b) && /法第5条[\s\S]*法第6条/.test(b)), bodies.map((b) => b.slice(-500)));
    check('(c) 2 回とも同じ条を選んだら lost_judge・lost_judge2 の applies に（decideShow が載せる）', L1[`10|${LAW}|4`].applies.join() === `${LAW}|5` && L2[`10|${LAW}|4`].applies.join() === `${LAW}|5` && L1[`10|${LAW}|4`].kind === 'gone', { L1, L2 });
    const C = require('./lib/currefs.cjs');
    const d1 = C.decideShow('10', currefs[0][1][0], () => null, { judge: L1, judge2: L2 });
    const d2 = C.decideShow('20', { ...currefs[0][1][0] }, () => null, { judge: L1, judge2: L2 });
    check('(c) decideShow: 2 回が重なった条に Opus の判断として載せる・食い違いは載せない（judge_split）', d1.show.length === 1 && d1.show[0].art === '5' && d1.show[0].by === 'opus' && !d2.show.length && d2.hide === 'judge_split', { d1, d2 });
    check('(c) 判断したものは待ち行列から外す', res.judged === 2 && res.left === 0, res);

    // 予算待ちの間に系譜が変わった (c): 候補と改正を今のものに置き換える（試した回数は数え直す・足した日は残す）・もう対象でないものは外す・ほかの種類は触らない
    const qm = { [`90|${LAW}|4`]: { cid: '90', kind: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, targets: [`${LAW}|5`, `${LAW}|6`], event: ['2022-10-01', ACT], added: '2026-12-01', tries: 2 },
      [`91|${LAW}|4`]: { cid: '91', kind: 'gone', from: { lawId: LAW, art: '4' }, targets: [`${LAW}|5`], event: ['2022-10-01', ACT], added: '2026-12-01' },
      [`92|${LAW}|4`]: { cid: '92', kind: 'gone', from: { lawId: LAW, art: '4' }, targets: [`${LAW}|5`], event: ['2022-10-01', ACT], added: '2026-12-01' },
      [`93|${LAW}|9`]: { cid: '93', kind: 'rewrite', from: { lawId: LAW, art: '9' }, target: `${LAW}|9`, event: ['2026-01-01', 'X'], added: '2026-12-01' } };
    const im = { [`90|${LAW}|4`]: { cid: '90', kind: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, targets: [`${LAW}|5の2`, `${LAW}|6`], event: ['2022-10-01', ACT] },
      [`92|${LAW}|4`]: { cid: '92', kind: 'gone', from: { lawId: LAW, art: '4' }, targets: [`${LAW}|5`], event: ['2022-10-01', ACT] },
      [`94|${LAW}|4`]: { cid: '94', kind: 'gone', from: { lawId: LAW, art: '4' }, targets: [`${LAW}|7`], event: ['2022-10-01', ACT] } };
    const mr = JC.mergeQueue(qm, im, '2026-12-28');
    check('(c) 予算待ちの間に後継が改番されたら候補を置き換える・対象でなくなった引用は外す・変わらないものと他の種類はそのまま',
      qm[`90|${LAW}|4`].targets.join() === `${LAW}|5の2,${LAW}|6` && qm[`90|${LAW}|4`].added === '2026-12-01' && !qm[`90|${LAW}|4`].tries
      && !qm[`91|${LAW}|4`] && qm[`92|${LAW}|4`].added === '2026-12-01' && qm[`93|${LAW}|9`] && qm[`94|${LAW}|4`].added === '2026-12-28'
      && mr.added === 1 && mr.refreshed === 1 && mr.removed === 1, { qm, mr });

    // 待っていた (c) が系譜の訂正で同じキーの書き換えの判断し直しになった: 種類ごと置き換える（試した回数も数え直す）
    const qk = { [`95|${LAW}|4`]: { cid: '95', kind: 'gone', from: { lawId: LAW, art: '4' }, targets: [`${LAW}|5`], event: ['2022-10-01', ACT], added: '2026-12-01', tries: 1 } };
    const ik = { [`95|${LAW}|4`]: { cid: '95', kind: 'rewrite', from: { lawId: LAW, art: '4' }, target: `${LAW}|4`, event: ['2024-04-01', 'Y'] } };
    const mk = JC.mergeQueue(qk, ik, '2026-12-28');
    const nk = qk[`95|${LAW}|4`];
    check('(c) 待っていた (c) が同じキーの書き換えの判断し直しになったら種類ごと置き換える', nk.kind === 'rewrite' && nk.target === `${LAW}|4` && !nk.targets && !nk.tries && nk.event[1] === 'Y' && nk.added === '2026-12-01' && mk.refreshed === 1 && mk.removed === 0, { qk, mk });

    // 候補が 4 本以上: 字の近い 3 本は本文ごと、残りは見出しと書き出しだけを全部見せる。字の近さで下に来た本当の後継（5 本目）も選べる
    const dir7 = path.join(TMP, 'r2g7');
    const put7 = (k, v) => { const p = path.join(dir7, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    const five = ['5', '6', '7', '8', '9'].map((a) => `${LAW}|${a}`);
    put7(JC.QUEUE, { v: 1, items: { [`96|${LAW}|4`]: { cid: '96', kind: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, targets: five, event: ['2022-10-01', ACT], added: '2026-12-28' } } });
    put7('hanrei_v1/cases_0000.json', { 96: { id: '96', court: 'X', dateIso: '2015-01-01', sections: [{ text: '法4条1項に基づく発信者情報の開示請求' }] } });
    fs.writeFileSync(path.join(pol, 'lost_judge.json'), '{}');
    fs.writeFileSync(path.join(pol, 'lost_judge2.json'), '{}');
    const long = 'あ'.repeat(200);
    const bodies7 = [];
    const api7 = {
      // 5〜8 条は判決の言葉（発信者情報の開示請求）と字が近い、9 条（本当の後継）は字が遠い
      async article(l, a) { return { law: l, art: a, title: `法第${a}条`, caption: a === '9' ? '（提供命令）' : '（発信者情報の開示請求）', text: a === '9' ? `裁判所は、提供を命ずることができる。${long}` : `発信者情報の開示を請求することができる。${a}${long}` }; },
      async opus(sys, body) { bodies7.push(body); const one = /評釈/.test(sys);
        const i9 = (one ? /\(C(\d)\) 法第9条/ : /\[(\d)\] 法第9条/).exec(body)[1];
        return { text: one ? JSON.stringify({ misread: false, select: [`C${i9}`], why: '提供命令の規律を受け継ぐ' }) : JSON.stringify({ misread: false, applies: [i9], premise_changed: false, reason: '同じ' }), usd: 0.02 }; } };
    await JC.runQueue({ r2: new R2({ fakeDir: dir7 }), api: api7, runUsd: 5, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    const L17 = rdp('lost_judge.json'), L27 = rdp('lost_judge2.json'), k7 = `96|${LAW}|4`;
    const b7 = bodies7[0] || '';
    const at9 = b7.indexOf('[5] 法第9条');
    check('(c) 候補が多いとき: 字の近い 3 本は本文ごと・残りは見出しと書き出しだけで全部並べ、5 本目の本当の後継も 2 回とも選べば載せる',
      bodies7.length === 2 && at9 > 0 && !b7.slice(at9).includes(long.slice(0, 80)) && /残り 2 本は見出しと書き出しだけ/.test(b7) && (b7.match(new RegExp(long, 'g')) || []).length === 3
      && /\(C5\) 法第9条/.test(bodies7[1]) && L17[k7].applies.join() === `${LAW}|9` && L27[k7].applies.join() === `${LAW}|9`, { b7: b7.slice(-900), L17, L27 });
    // 2 回目の記号は C1・C2…（前の A・B は読まない）
    const r7b = await JC.judgeGone({ cid: '97', kind: 'gone', from: { lawId: LAW, art: '4' }, event: ['2022-10-01', ACT] },
      { rec: {}, text: '', oldText: '', cands: [{ t: `${LAW}|5`, cur: { title: '法第5条', caption: '', text: '' } }],
        api: { async opus(sys) { return { text: /評釈/.test(sys) ? '{"misread":false,"select":["A"]}' : '{"misread":false,"premise_changed":false,"applies":["1"]}', usd: 0.01 }; } } });
    // 費用の見込み: 見出しだけの候補の分を足し、足りなければ呼ばずに止める
    const many = Array.from({ length: 103 }, (_, i) => `${LAW}|${100 + i}`);
    const dir8 = path.join(TMP, 'r2g8');
    const put8 = (k, v) => { const p = path.join(dir8, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put8(JC.QUEUE, { v: 1, items: { [`98|${LAW}|4`]: { cid: '98', kind: 'gone', from: { lawId: LAW, art: '4' }, targets: many, event: ['2022-10-01', ACT], added: '2026-12-28' } } });
    let opus8 = 0;
    const res8 = await JC.runQueue({ r2: new R2({ fakeDir: dir8 }), api: { async article() { return null; }, async opus() { opus8++; return { text: '{}', usd: 0 }; } }, runUsd: 0.1, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    check('(c) 2 回目の記号は C1 の形だけ読む・費用の見込みに見出しだけの候補の分を足す（103 本で $0.14・1 回 $0.1 なら呼ばずに止める）',
      r7b.invalid === true && Math.abs(JC.itemEstUsd({ kind: 'gone', targets: many }) - 0.14) < 1e-9 && JC.itemEstUsd({ kind: 'rewrite' }) === 0.08 && res8.stopped === 'run_budget' && opus8 === 0, { r7b, res8, opus8 });

    // 矛盾した答え（「改正で判断の前提が変わった」と言いながら候補を選んだ）は、2 回とも同じ条を選んでも載せない（食い違い＝確認待ち）
    const dir6 = path.join(TMP, 'r2g6');
    const put6 = (k, v) => { const p = path.join(dir6, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put6(JC.QUEUE, { v: 1, items: { [`80|${LAW}|4`]: { cid: '80', kind: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, targets: [`${LAW}|5`, `${LAW}|6`], event: ['2022-10-01', ACT], added: '2026-12-27' } } });
    put6('hanrei_v1/cases_0000.json', { 80: { id: '80', court: 'X', dateIso: '2015-01-01', sections: [{ text: '法4条1項' }] } });
    fs.writeFileSync(path.join(pol, 'lost_judge.json'), '{}');
    fs.writeFileSync(path.join(pol, 'lost_judge2.json'), '{}');
    const api6 = { article: api.article,
      async opus(sys, body) { const first = /\[1\] 法第5条/.test(body) || /\(C1\) 法第5条/.test(body);
        return { text: /評釈/.test(sys) ? JSON.stringify({ misread: false, select: [first ? 'C1' : 'C2'], why: '同じ論点' }) : JSON.stringify({ misread: false, applies: [first ? '1' : '2'], premise_changed: true, reason: '改正で要件が変わった' }), usd: 0.02 }; } };
    const logs6 = [];
    const res6 = await JC.runQueue({ r2: new R2({ fakeDir: dir6 }), api: api6, runUsd: 5, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: (m) => logs6.push(m) });
    const L16 = rdp('lost_judge.json'), L26 = rdp('lost_judge2.json'), k6 = `80|${LAW}|4`;
    const d6 = C.decideShow('80', { ...currefs[0][1][0] }, () => null, { judge: L16, judge2: L26 });
    check('(c) 矛盾した答え（前提が変わった＋候補を選んだ）は 2 回とも同じ条でも載せない（1 回目は選ばなかった扱い・選んだ条は記録・decideShow は judge_split で確認待ち）',
      L16[k6] && L16[k6].applies.length === 0 && L16[k6].contradict === true && L16[k6].picked.join() === `${LAW}|5` && L26[k6].applies.join() === `${LAW}|5`
      && !d6.show.length && d6.hide === 'judge_split' && res6.judged === 1 && logs6.some((m) => /矛盾した答え（載せない） 1/.test(m)), { L16, L26, d6, res6, logs6 });
    // premise_changed の無い答えは形が欠けた扱い（判断しない）
    const r6b = await JC.judgeGone({ cid: '81', kind: 'gone', from: { lawId: LAW, art: '4' }, event: ['2022-10-01', ACT] },
      { rec: {}, text: '', oldText: '', cands: [{ t: `${LAW}|5`, cur: { title: '法第5条', caption: '', text: '' } }],
        api: { async opus(sys) { return { text: /評釈/.test(sys) ? '{"misread":false,"select":["C1"]}' : '{"misread":false,"applies":["1"]}', usd: 0.01 }; } } });
    // 改正の判断し直し（1 候補）でも同じ: 矛盾した 1 回目は選ばなかった扱い
    const r6c = await JC.judgeItem({ cid: '82', kind: 'rewrite', from: { lawId: LAW, law: '法', art: '4' }, target: `${LAW}|4`, event: ['2022-10-01', ACT] },
      { rec: {}, text: '', oldText: '', cur: { title: '法第4条', caption: '', text: '' },
        api: { async opus(sys) { return { text: /評釈/.test(sys) ? '{"misread":false,"select":["A"]}' : '{"misread":false,"applies":["1"],"premise_changed":true}', usd: 0.01 }; } } });
    check('(c) premise_changed の無い答えは判断しない・改正の判断し直しでも矛盾した 1 回目は選ばなかった扱い',
      r6b.invalid === true && r6c.a1 === false && r6c.a2 === true && r6c.contradict === true, { r6b, r6c });

    // 形の欠けた答え（{}）は判断として書かない・費用は数える・待ち行列に残す。正しい形の「該当なし」は書く
    const dir2 = path.join(TMP, 'r2g2');
    const put2 = (k, v) => { const p = path.join(dir2, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    const g = (cid) => ({ cid, kind: 'gone', from: { lawId: LAW, art: '4', ver: '2013-05-26' }, targets: [`${LAW}|5`, `${LAW}|6`], event: ['2022-10-01', ACT], added: '2026-12-27' });
    put2(JC.QUEUE, { v: 1, items: { [`30|${LAW}|4`]: g('30'), [`31|${LAW}|4`]: g('31'), [`32|${LAW}|4`]: g('32'), [`33|${LAW}|4`]: g('33'), [`34|${LAW}|4`]: g('34') } });
    const cs = (id, court) => ({ id, court, dateIso: '2015-01-01', sections: [{ text: '法4条' }] });
    put2('hanrei_v1/cases_0000.json', { 30: cs('30', 'A'), 31: cs('31', 'B'), 32: cs('32', 'C'), 33: cs('33', 'D'), 34: cs('34', 'E') });
    fs.writeFileSync(path.join(pol, 'lost_judge.json'), '{}');
    fs.writeFileSync(path.join(pol, 'lost_judge2.json'), '{}');
    const api2 = {
      async article(l, a) { return { law: l, art: a, title: `法第${a}条`, caption: '', text: '…' }; },
      // 30: {}（形が欠けた）・31: 候補に無い番号 9・32: 正しい形で該当なし
      async opus(sys, body) { const one = /評釈/.test(sys);
        if (/判決: A|【判決】A/.test(body)) return { text: '{}', usd: 0.01 };
        if (/判決: B|【判決】B/.test(body)) return { text: one ? '{"misread":false,"select":["Z"]}' : '{"misread":false,"premise_changed":false,"applies":["9"]}', usd: 0.01 };
        // 33・34: 1 回目は候補 1 を選び、2 回目は空文字・複数文字の記号（候補 A に化けない）
        if (/判決: D|【判決】D/.test(body)) return { text: one ? '{"misread":false,"select":[""]}' : '{"misread":false,"premise_changed":false,"applies":["1"]}', usd: 0.01 };
        if (/判決: E|【判決】E/.test(body)) return { text: one ? '{"misread":false,"select":["AB"]}' : '{"misread":false,"premise_changed":false,"applies":["1"]}', usd: 0.01 };
        return { text: one ? '{"misread":false,"select":[],"why":"前提が変わった"}' : '{"misread":false,"premise_changed":false,"applies":[],"reason":"受け継ぐ条が無い"}', usd: 0.01 }; },
    };
    const b0 = JSON.parse(fs.readFileSync(path.join(dir, 'update_state', 'lineage_judge_budget', `${J.month()}.json`), 'utf8'));
    const res2 = await JC.runQueue({ r2: new R2({ fakeDir: dir2 }), api: api2, runUsd: 5, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    const M1 = rdp('lost_judge.json');
    const q2 = JSON.parse(fs.readFileSync(path.join(dir2, ...JC.QUEUE.split('/')), 'utf8'));
    const b2 = JSON.parse(fs.readFileSync(path.join(dir2, 'update_state', 'lineage_judge_budget', `${J.month()}.json`), 'utf8'));
    check('(c) 形の欠けた答え（{}・候補に無い番号・空文字・複数文字の記号）は判断として書かず待ち行列に残す（tries を数える）・正しい形の該当なしは書く',
      !M1[`30|${LAW}|4`] && !M1[`31|${LAW}|4`] && !M1[`33|${LAW}|4`] && !M1[`34|${LAW}|4`] && M1[`32|${LAW}|4`] && M1[`32|${LAW}|4`].applies.length === 0
      && q2.items[`30|${LAW}|4`].tries === 1 && q2.items[`31|${LAW}|4`].tries === 1 && q2.items[`33|${LAW}|4`].tries === 1 && q2.items[`34|${LAW}|4`].tries === 1 && !q2.items[`32|${LAW}|4`] && res2.left === 4, { M1, q2, res2 });
    check('(c) 形の欠けた答えの費用も数える', Math.abs(b2.judge.usd - 0.10) < 1e-9 && b0, b2.judge);

    // 1 回目が通って 2 回目で失敗: 1 回目の費用を数え、1 回の上限に当たれば止める
    const dir3 = path.join(TMP, 'r2g3');
    const put3 = (k, v) => { const p = path.join(dir3, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put3(JC.QUEUE, { v: 1, items: { [`50|${LAW}|4`]: g('50'), [`51|${LAW}|4`]: { ...g('51'), added: '2026-12-28' } } });
    put3('hanrei_v1/cases_0000.json', { 50: cs('50', 'F'), 51: cs('51', 'F') });
    const api3 = { async article(l, a) { return { law: l, art: a, title: `法第${a}条`, caption: '', text: '…' }; },
      async opus(sys) { if (/評釈/.test(sys)) throw new Error('HTTP 500'); return { text: '{"misread":false,"premise_changed":false,"applies":["1"]}', usd: 0.05 }; } };
    const res3 = await JC.runQueue({ r2: new R2({ fakeDir: dir3 }), api: api3, runUsd: 0.1, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    const b3 = JSON.parse(fs.readFileSync(path.join(dir3, 'update_state', 'lineage_judge_budget', `${J.month()}.json`), 'utf8'));
    const q3 = JSON.parse(fs.readFileSync(path.join(dir3, ...JC.QUEUE.split('/')), 'utf8'));
    check('(c) 2 回目の呼び出しが失敗しても 1 回目の費用を数え、1 回の上限で止める', Math.abs(b3.judge.usd - 0.05) < 1e-9 && res3.stopped === 'run_budget' && q3.items[`50|${LAW}|4`].tries === 1 && !M1[`50|${LAW}|4`], { b3: b3.judge, res3, q3 });

    // 候補の今の条文が一部取れない: 判断しない（Opus を呼ばない・書かない・待ち行列に残す）。取れなかった分は覚えず、次の判例では取り直す
    const dir4 = path.join(TMP, 'r2g4');
    const put4 = (k, v) => { const p = path.join(dir4, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put4(JC.QUEUE, { v: 1, items: { [`60|${LAW}|4`]: g('60'), [`61|${LAW}|4`]: { ...g('61'), added: '2026-12-28' } } });
    put4('hanrei_v1/cases_0000.json', { 60: cs('60', 'G'), 61: cs('61', 'G') });
    fs.writeFileSync(path.join(pol, 'lost_judge.json'), '{}');
    let art5 = 0, opus4 = 0;
    const api4 = { async article(l, a) { if (a === '5' && art5++ === 0) return null; return { law: l, art: a, title: `法第${a}条`, caption: '', text: '…' }; },
      async opus(sys) { opus4++; return { text: /評釈/.test(sys) ? '{"misread":false,"select":["C1"],"why":"同じ"}' : '{"misread":false,"premise_changed":false,"applies":["1"],"reason":"同じ"}', usd: 0.01 }; } };
    const res4 = await JC.runQueue({ r2: new R2({ fakeDir: dir4 }), api: api4, runUsd: 5, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    const M4 = rdp('lost_judge.json');
    const q4 = JSON.parse(fs.readFileSync(path.join(dir4, ...JC.QUEUE.split('/')), 'utf8'));
    check('(c) 候補の条文が一部取れない判例は判断しない（書かない・待ち行列に残す）・取れなかったものは覚えず次の判例で取り直して判断する',
      !M4[`60|${LAW}|4`] && q4.items[`60|${LAW}|4`].tries === 1 && M4[`61|${LAW}|4`] && M4[`61|${LAW}|4`].applies.length === 1 && opus4 === 2 && art5 === 2 && res4.left === 1, { M4, q4, res4, opus4, art5 });

    // 比べる元（判決のときの条文・判決文のその条の辺り）が無く候補が 4 本以上: 判断しない。3 本以下なら全部見せて判断する
    const dir5 = path.join(TMP, 'r2g5');
    const put5 = (k, v) => { const p = path.join(dir5, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    const four = [`${LAW}|5`, `${LAW}|6`, `${LAW}|7`, `${LAW}|8`];
    put5(JC.QUEUE, { v: 1, items: { [`70|${LAW}|4`]: { ...g('70'), targets: four }, [`71|${LAW}|4`]: { ...g('71'), targets: four.slice(0, 3), added: '2026-12-28' } } });
    const nob = (id) => ({ id, court: 'H', dateIso: '2015-01-01', sections: [{ text: '本件の請求を棄却する。' }] });
    put5('hanrei_v1/cases_0000.json', { 70: nob('70'), 71: nob('71') });
    fs.writeFileSync(path.join(pol, 'lost_judge.json'), '{}');
    let opus5 = 0;
    const api5 = { async article(l, a) { return { law: l, art: a, title: `法第${a}条`, caption: '', text: '…' }; },
      async opus(sys) { opus5++; return { text: /評釈/.test(sys) ? '{"misread":false,"select":[],"why":"無い"}' : '{"misread":false,"premise_changed":false,"applies":[],"reason":"無い"}', usd: 0.01 }; } };
    const res5 = await JC.runQueue({ r2: new R2({ fakeDir: dir5 }), api: api5, runUsd: 5, monthUsd: 20, fetchImpl: async () => ({ ok: false, text: async () => '' }), log: () => {} });
    const M5 = rdp('lost_judge.json');
    const q5 = JSON.parse(fs.readFileSync(path.join(dir5, ...JC.QUEUE.split('/')), 'utf8'));
    check('(c) 比べる元が無く候補が 4 本以上なら判断しない（書かない・Opus を呼ばない・待ち行列に残す）・3 本以下なら判断する',
      !M5[`70|${LAW}|4`] && q5.items[`70|${LAW}|4`].tries === 1 && M5[`71|${LAW}|4`] && opus5 === 2 && res5.left === 1, { M5, q5, res5, opus5 });

    // 候補が多くても切り捨てない（本当の後継が後ろにあっても残る）・GONE_TARGETS_MAX より多ければ保留
    const big = (n) => { const fin = {}, lin = {}; for (let i = 1; i <= n; i++) { fin[i + 100] = `Q${i}`; lin[`Q${i}`] = [{ date: '2022-10-01', law: ACT, op: '新しい規定', num: String(i + 100) }]; } return { final: fin, lineage: lin }; };
    const one = [gone('40', [{ k: 'replaced', d: '2022-10-01', law: ACT }])];
    const r130 = JC.findQueueItems(new Map(), new Map([[LAW, big(130)]]), one, {});
    check('(c) 候補 130 本はすべて待ち行列に（130 本目も残る）', r130.items[`40|${LAW}|4`].targets.length === 130 && r130.items[`40|${LAW}|4`].targets.includes(`${LAW}|230`));
    const rMany = JC.findQueueItems(new Map(), new Map([[LAW, big(JC.GONE_TARGETS_MAX + 1)]]), one, {});
    check('(c) 候補が GONE_TARGETS_MAX より多ければ入れずに保留（数える）', !Object.keys(rMany.items).length && rMany.held.gone_many === 1, rMany.held);
  }

  // ---------------------------------------------------------------- 判例の逆引きの 301 件目以降（lib/links_more.cjs・2026-10-18）
  {
    const LM = require('./lib/links_more.cjs');
    const it = (id, r, d) => ({ id: String(id), r, d });
    const sk = (v) => ({ r: v.r, d: v.d });
    const top = Array.from({ length: 300 }, (_, i) => it(1000 + i, 1, `2020-01-${String(1 + (i % 28)).padStart(2, '0')}`));
    const more = [it(10, 1, '1990-01-01'), it(11, 1, '1980-01-01')];
    const r1 = LM.mergeTop({ total: 302, items: top }, more, [it(5, 3, '2000-01-01'), it(1000, 1, '2020-01-01'), it(12, 1, '1970-01-01')], sk);
    const ids = [...r1.items, ...r1.more].map((x) => x.id);
    check('links_more: 上に入った判例の分だけ上位から押し出して続きの先頭に・下の判例は続きの末尾に・同じ id は足さない・total は足した分だけ',
      r1.items.length === 300 && r1.items[0].id === '5' && r1.added === 2 && r1.total === 304 && new Set(ids).size === 304 && r1.more.length === 4
      && r1.more[r1.more.length - 1].id === '12' && r1.more[r1.more.length - 2].id === '11' && !r1.items.some((x) => x.id === '12'), { more: r1.more.map((x) => x.id), added: r1.added });
    const r2 = LM.mergeTop({ total: 2, items: [it(1, 1, '2020-01-01'), it(2, 1, '2019-01-01')] }, [], [it(3, 2, '2000-01-01')], sk);
    check('links_more: 300 件に届かなければ続きは空', r2.items.length === 3 && r2.more.length === 0 && r2.items[0].id === '3' && r2.total === 3);
    check('links_more: 置き場所（「の」は「_」）', LM.moreKey('129AC0000000089', '709') === 'hanrei_v2/links_more/129AC0000000089/709.json' && LM.moreKey('X', '70の6の2') === 'hanrei_v2/links_more/X/70_6_2.json');
  }

  // ---------------------------------------------------------------- 判決のときの条文（texts.py の控え → 無ければ e-Gov の版）
  {
    const doc = { law_id: '129AC0000000089', asof: '2016-10-13', arts: {
      415: [['1896-04-27', '第四百十五條債務者カ其債務ノ本旨ニ從ヒタル履行ヲ爲ササルトキハ'], ['2004-12-01', '（債務不履行による損害賠償）第四百十五条債務者がその債務の本旨に従った履行をしないときは']],
      34: [['1896-04-27', '第三十四條祭祀、宗教'], ['2008-12-01', null]],
      '398_2': [['1971-06-03', '第三百九十八条ノ二抵当権ハ'], ['1971-06-03', '第三百九十八条ノ二抵当権は（同じ日の後の改正）']] } };
    check('控え: 判決の日より前で一番新しい版（2004 年の現代語化より前の判決は文語の文）・頭の条番号は外す（見出しは残す）', J.textAt(doc, '415', '2003-03-01') === '債務者カ其債務ノ本旨ニ從ヒタル履行ヲ爲ササルトキハ' && J.textAt(doc, '415', '2005-04-13') === '（債務不履行による損害賠償）債務者がその債務の本旨に従った履行をしないときは', [J.textAt(doc, '415', '2003-03-01'), J.textAt(doc, '415', '2005-04-13')]);
    check('控え: 番号を付け替えた条の頭に残る元の番号（第十八条ノ二）も外す', J.textAt({ arts: { 26: [['1983-01-01', '第十八条ノ二管理者は、共用部分を保存し']] } }, '26', '1990-01-01') === '管理者は、共用部分を保存し');
    check('控え: 無くなった後・作られる前は null・枝番は「の」でも引ける・同じ日は後に当てた方', J.textAt(doc, '34', '2010-01-01') === null && J.textAt(doc, '415', '1800-01-01') === null && /同じ日の後/.test(J.textAt(doc, '398の2', '1980-01-01')));
    const xml = '<Law><MainProvision><Article Num="415"><ArticleCaption>（債務不履行）</ArticleCaption><ArticleTitle>第四百十五条</ArticleTitle><Sentence>e-Gov の版の文</Sentence></Article></MainProvision></Law>';
    const egovCalls = [];
    const fetchImpl = async (u) => { egovCalls.push(u); return { ok: true, text: async () => xml }; };
    const load = async (id) => (id === '129AC0000000089' ? doc : null);
    const a = await J.articleAtJudgment({ lawId: '129AC0000000089', art: '415', ver: '2005-04-13' }, null, load, fetchImpl);
    const b = await J.articleAtJudgment({ lawId: '129AC0000000089', art: '415', ver: '2019-05-01' }, null, load, fetchImpl);
    const c = await J.articleAtJudgment({ lawId: '123AC0000000029', art: '89', ver: '1990-01-01', old: true }, null, load, fetchImpl);
    const d = await J.articleAtJudgment({ lawId: '129AC0000000089', art: '415' }, '2003-03-01', load, fetchImpl);
    const e = await J.articleAtJudgment({ lawId: '129AC0000000089', art: '415', ver: '2003-03-01' }, null, async () => ({ ...doc, low: ['415'] }), fetchImpl);
    check('答え合わせで食い違った条（low）は approx', e.approx === true && a.approx === false, { a, e });
    check('asof までの判決は控え（e-Gov を呼ばない）・それより後は e-Gov の版・旧法で控えが無ければ null（e-Gov に旧法は無い）・ver が無ければ判決の日',
      a.src === 'lineage' && b.src === 'egov' && b.text === 'e-Govの版の文' && c.src === null && c.text === null && d.src === 'lineage' && /^債務者カ/.test(d.text) && egovCalls.length === 1, { a, b, c, d, egovCalls });

    // runQueue が R2 lineage_v1/texts/ の控えを Opus への問いに入れる
    const dir = path.join(TMP, 'r2t');
    const put = (k, v) => { const p = path.join(dir, ...k.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    put(JC.QUEUE, { v: 1, items: { '1|129AC0000000089|415': { cid: '1', kind: 'rewrite', from: { lawId: '129AC0000000089', art: '415', ver: '2003-03-01' }, target: '129AC0000000089|415', event: ['2020-04-01', '平成29年法律第44号'], added: '2026-11-02' } } });
    put('hanrei_v1/cases_0000.json', { 1: { id: '1', court: '最高裁判所', dateIso: '2003-03-01', sections: [{ text: '民法415条の債務不履行について判断する。' }] } });
    put('lineage_v1/texts/129AC0000000089.json', doc);
    const bodies = [];
    const api = fakeApi();
    const opus0 = api.opus;
    api.opus = async (sys, body, n) => { bodies.push(body); return opus0(sys, body, n); };
    const logs = [];
    await JC.runQueue({ r2: new R2({ fakeDir: dir }), api, runUsd: 5, monthUsd: 20, fetchImpl: async () => { throw new Error('e-Gov を呼んだ'); }, log: (s) => logs.push(s) });
    check('段3 の問いに判決のときの条文（控えの文語の文）が入る・2 回とも・数だけログ', bodies.length === 2 && bodies.every((x) => /判決のときの条文: 債務者カ其債務ノ[^（]*（改め文を当てて組み立て直した判決のときの文）/.test(x)) && logs.some((s) => /判決のときの条文: 系譜の控え 1/.test(s)), { bodies: bodies.map((x) => x.slice(0, 300)), logs });
  }

  // ---------------------------------------------------------------- enqueue: 今月の書き換えの出来事の控え・--dry は書かない
  {
    const D = process.env.LINEAGE_DATA;
    const w = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
    w(path.join(D, 'out', 'LAWX', 'lineage.json'), { final: { 3: 'P3' }, lineage: { P3: [{ date: '2027-04-01', op: '書き直し', law: '令和8年法律第9号' }] } });
    w(path.join(D, 'out', 'hanrei_v2', 'hanrei_v2', 'currefs_0001.json'), { 100: [{ lawId: 'LAWX', art: '3', how: 'same', from: { lawId: 'LAWX', art: '3', ver: '2010-01-01' }, show: [], hide: 'rewrite' }] });
    const dir = path.join(TMP, 'r2c');
    const put = (k, v) => w(path.join(dir, ...k.split('/')), v);
    put('lineage_v1/tables/LAWX.json', { law_id: 'LAWX', rewrites: {} });
    const r2 = new R2({ fakeDir: dir });
    const d1 = await JC.enqueue({ r2, dry: true, log: () => {} });
    check('enqueue --dry: 数えるだけで待ち行列も控えも書かない', d1.fresh === 1 && d1.added === 1 && !fs.existsSync(path.join(dir, 'update_state', 'lineage_judge_queue.json')) && !fs.existsSync(path.join(dir, 'update_state', 'lineage_monthly')), d1);
    const d2 = await JC.enqueue({ r2, log: () => {} });
    const rep = JSON.parse(fs.readFileSync(path.join(dir, 'update_state', 'lineage_monthly', `${J.month()}.json`), 'utf8'));
    put('lineage_v1/tables/LAWX.json', { law_id: 'LAWX', rewrites: { 3: [['2027-04-01', '令和8年法律第9号']] } });   // 1 回目の後に表を書いた（2 回目には新しい出来事が無い）
    await JC.enqueue({ r2, log: () => {} });
    const rep2 = JSON.parse(fs.readFileSync(path.join(dir, 'update_state', 'lineage_monthly', `${J.month()}.json`), 'utf8'));
    check('enqueue: 同じ月にもう一度流しても、その月の出来事を消さない（足す）', rep2.events.length === 1 && rep2.events[0].article === 'LAWX|3' && rep2.runs === 2 && rep2.queued_new === 1, rep2);
    check('enqueue: 待ち行列に入れ、今月の書き換えの出来事の控え（条・改正法・施行日・件数だけ）を R2 に残す', d2.added === 1 && rep.fresh_articles === 1 && rep.events[0].article === 'LAWX|3' && rep.events[0].events[0].law === '令和8年法律第9号' && rep.queued_by_kind.rewrite === 1, rep);
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて通った');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

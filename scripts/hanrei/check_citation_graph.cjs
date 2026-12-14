// citation_graph.cjs の確かめ（¥0・LLM なし・R2 を読まない・作り物の判例だけ）
//   node scripts/hanrei/check_citation_graph.cjs
'use strict';
const assert = require('assert');
const G = require('./citation_graph.cjs');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };

ok('漢数字・全角・改行', () => {
  const cs = G.extractCites('最高裁昭和三九年（オ）第一〇一号同四一年六月二一日\n第三小法廷判決・民集二〇巻五号一〇七八頁参照');
  assert.strictEqual(cs.length, 1);
  assert.strictEqual(cs[0].court, '最高裁判所');
  assert.strictEqual(cs[0].caseNo, '昭和39(オ)101');
  assert.strictEqual(cs[0].iso, '1966-06-21');
  assert.strictEqual(cs[0].bench, '第三小法廷');
  assert.strictEqual(cs[0].reporter, '民集|20|5|1078');
});
ok('全角数字・法廷が前・判例集が括弧', () => {
  const cs = G.extractCites('最高裁判所第一小法廷平成１０年４月３０日判決（裁判集民事１８８号３８５頁）');
  assert.strictEqual(cs.length, 1);
  assert.strictEqual(cs[0].bench, '第一小法廷');
  assert.strictEqual(cs[0].iso, '1998-04-30');
  assert.strictEqual(cs[0].reporter, '集民||188|385');
});
ok('下級審・支部・決定', () => {
  const cs = G.extractCites('東京高裁平成5年3月29日判決、福岡高等裁判所宮崎支部令和2年1月7日決定');
  assert.deepStrictEqual(cs.map((c) => [c.court, c.iso]), [['東京高等裁判所', '1993-03-29'], ['福岡高等裁判所宮崎支部', '2020-01-07']]);
});
ok('略した形', () => {
  const cs = G.extractCites('最判昭和41年6月21日民集20巻5号1078頁、最一小判平10・4・30集民188号385頁、東京高判平5.3.29、大阪地堺支判令2・1・7、大判昭12・3・4民集16・3・100、最大判昭和48年4月4日刑集27巻3号265頁');
  assert.deepStrictEqual(cs.map((c) => [c.court, c.bench, c.iso, c.reporter]), [
    ['最高裁判所', null, '1966-06-21', '民集|20|5|1078'],
    ['最高裁判所', '第一小法廷', '1998-04-30', '集民||188|385'],
    ['東京高等裁判所', null, '1993-03-29', null],
    ['大阪地方裁判所堺支部', null, '2020-01-07', null],
    ['大審院', null, '1937-03-04', '民集|16|3|100'],
    ['最高裁判所', '大法廷', '1973-04-04', '刑集|27|3|265'],
  ]);
  // 正式な形と略した形を二重に拾わない・「最判断」などは拾わない
  assert.strictEqual(G.extractCites('最高裁平成10年4月30日第一小法廷判決').length, 1);
  assert.strictEqual(G.extractCites('最判断の基準は平成10年').length, 0);
});
ok('巻号頁だけの引用', () => {
  const cs = G.extractCites('前掲民集二四巻一〇号一四二四頁参照。また判例（民集24・10・1424）。最高裁昭和45年9月22日第三小法廷判決・民集24巻10号1424頁');
  assert.deepStrictEqual(cs.map((c) => [c.bare || false, c.reporter]), [[false, '民集|24|10|1424'], [true, '民集|24|10|1424'], [true, '民集|24|10|1424']]);
});
ok('判例集の欄の読み取り', () => {
  assert.deepStrictEqual(G.reporterKeysOf('民集　第７０巻８号２０８１頁'), ['民集|70|8|2081']);
  assert.deepStrictEqual(G.reporterKeysOf('集民 第250号1頁'), ['集民||250|1']);
  assert.deepStrictEqual(G.caseNoKeysOf('平成20(受)1234'), ['平成20(受)1234']);
});
ok('日付だけ・年月日の無い文は拾わない', () => {
  assert.strictEqual(G.extractCites('最高裁判所は、平成5年の改正について判断した').length, 0);
});

// 作り物の判例
const cases = [
  { id: '1', caseNo: '昭和39(オ)101', court: '最高裁判所', courtDetail: '最高裁判所第三小法廷', dateIso: '1966-06-21', dateJp: '昭和41年6月21日', hanreishu: '民集 第20巻5号1078頁', sections: [{ text: '' }] },
  { id: '2', caseNo: '平成9(オ)55', court: '最高裁判所', courtDetail: '最高裁判所第一小法廷', dateIso: '1998-04-30', hanreishu: '集民 第188号385頁', sections: [{ text: '最高裁昭和４１年６月２１日第三小法廷判決参照' }] },
  { id: '3', caseNo: '平成9(オ)77', court: '最高裁判所', courtDetail: '最高裁判所第二小法廷', dateIso: '1998-04-30', sections: [{ text: '民集20巻5号1078頁。最高裁平成10年4月30日第一小法廷判決' }] },
  // 同日・同じ裁判所で法廷の指定が無い → 絞れない
  { id: '4', caseNo: '令和2(ワ)1', court: '東京地方裁判所', dateIso: '2021-01-01', sections: [{ text: '最高裁平成10年4月30日判決。最高裁昭和三九年（オ）第一〇一号同四一年六月二一日判決' }] },
  // 自分自身と同じ事件（差戻し）
  // 前の語を巻き込んだ裁判所の表記
  { id: '6', caseNo: '令和3(ネ)9', court: '東京高等裁判所', dateIso: '2022-02-02', sections: [{ text: '' }] },
  { id: '7', caseNo: '令和4(ワ)9', court: '横浜地方裁判所', dateIso: '2023-03-03', sections: [{ text: '前記東京高裁令和4年2月2日判決' }] },
  { id: '5', caseNo: '平成9(オ)55', court: '大阪高等裁判所', dateIso: '1999-01-01', sections: [{ text: '最高裁平成九年（オ）第五五号同一〇年四月三〇日第一小法廷判決' }] },
];
const articles = new Map([['1', ['L|94']], ['2', ['L|94']], ['3', ['L|94']], ['4', ['L|709']]]);
ok('法廷が違う同じ日の判決には付けない', () => {
  const r = G.analyze([
    { id: '10', caseNo: '平成9(オ)1', court: '最高裁判所', courtDetail: '最高裁判所第二小法廷', dateIso: '1998-04-30', sections: [{ text: '' }] },
    { id: '11', caseNo: '令和1(ワ)1', court: '東京地方裁判所', dateIso: '2020-01-01', sections: [{ text: '最高裁平成10年4月30日第一小法廷判決' }] },
  ]);
  assert.strictEqual(r.cited.get('10'), undefined);
  assert.strictEqual(r.counts.unresolved, 1);
});
ok('同じ裁判所・同じ事件番号は同じ事件として数えない', () => {
  const r = G.analyze([
    { id: '40', caseNo: '令和2(ワ)5', court: '東京地方裁判所', courtDetail: '東京地方裁判所', dateIso: '2021-01-10', sections: [{ text: '' }] },
    { id: '41', caseNo: '令和2(ワ)5', court: '東京地方裁判所', courtDetail: '東京地方裁判所', dateIso: '2021-05-10', sections: [{ text: '東京地裁令和2年（ワ）第5号同3年1月10日判決' }] },
  ]);
  assert.strictEqual(r.counts.sameCase, 1);
  assert.strictEqual(r.cited.get('40'), undefined);
});
ok('裁判所が違う同じ事件番号は別の事件として数える', () => {
  const r = G.analyze([
    { id: '30', caseNo: '令和2(ワ)1', court: '東京地方裁判所', courtDetail: '東京地方裁判所', dateIso: '2021-03-01', sections: [{ text: '' }] },
    { id: '31', caseNo: '令和2(ワ)1', court: '大阪地方裁判所', courtDetail: '大阪地方裁判所', dateIso: '2021-06-01', sections: [{ text: '東京地裁令和2年（ワ）第1号同3年3月1日判決' }] },
  ]);
  assert.strictEqual(r.cited.get('30'), 1);
  assert.strictEqual(r.counts.sameCase, 0);
});
ok('事件番号や日付が合わない判決には付けない', () => {
  const r = G.analyze([
    { id: '60', caseNo: '令和2(ワ)1', court: '東京地方裁判所', courtDetail: '東京地方裁判所', dateIso: '2021-01-10', sections: [{ text: '' }] },
    { id: '61', caseNo: '令和4(ワ)1', court: '東京地方裁判所', courtDetail: '東京地方裁判所', dateIso: '2023-01-01', sections: [{ text: '東京地裁令和2年（ワ）第2号同3年1月10日判決。東京地裁令和2年（ワ）第1号同3年2月1日判決' }] },
  ]);
  assert.strictEqual(r.cited.get('60'), undefined);   // 番号違い（同じ日）・日付違い（同じ番号）のどちらも付けない
});
ok('大審院の民集を最高裁の民集と取り違えない', () => {
  const r = G.analyze([
    { id: '50', caseNo: '昭和36(オ)1', court: '最高裁判所', courtDetail: '最高裁判所第一小法廷', dateIso: '1962-03-01', hanreishu: '民集 第16巻3号100頁', sections: [{ text: '' }] },
    { id: '51', caseNo: '令和1(ワ)9', court: '東京地方裁判所', dateIso: '2020-01-01', sections: [{ text: '大判昭12・3・4民集16・3・100。大審院昭和12年3月4日判決（民集16巻3号100頁）。大判昭和12年3月4日の判断（前掲民集16巻3号100頁）' }] },
  ]);
  assert.strictEqual(r.cited.get('50'), undefined);
});
ok('支部の違いを区別する', () => {
  const r = G.analyze([
    { id: '20', caseNo: '令和1(ネ)1', court: '福岡高等裁判所', courtDetail: '福岡高等裁判所', dateIso: '2020-01-07', sections: [{ text: '' }] },
    { id: '21', caseNo: '令和3(ワ)1', court: '宮崎地方裁判所', dateIso: '2022-01-01', sections: [{ text: '福岡高等裁判所宮崎支部令和2年1月7日判決' }] },
    { id: '22', caseNo: '令和3(ワ)2', court: '福岡地方裁判所', dateIso: '2022-01-02', sections: [{ text: '福岡高裁令和2年1月7日判決' }] },
  ]);
  assert.strictEqual(r.cited.get('20'), 1);   // 22 からだけ（21 は宮崎支部の判決への引用なので付けない）
});
ok('突き合わせと数え上げ', () => {
  const r = G.analyze(cases, { articles });
  const c = r.counts;
  assert.strictEqual(c.cases, 7);
  assert.strictEqual(r.cited.get('6'), 1);
  assert.strictEqual(c.withHanreishu, 2);
  // 2→1（日付＋法廷）、3→1（巻号頁だけ）、3→2（日付＋法廷）、4→?（同日 2 件で絞れない）、4→1（事件番号）、5→2（事件番号は同じでも裁判所が違うので別の事件として数える）
  assert.strictEqual(c.ambiguous, 1);
  assert.strictEqual(c.sameCase, 0);
  assert.strictEqual(r.cited.get('1'), 3);   // 2（日付＋法廷）・3（巻号頁だけ）・4（事件番号）
  assert.strictEqual(r.cited.get('2'), 2);
  // 条ごと: L|94 で 1 は 2 から引かれる（4 は L|709 なので数えない）
  assert.strictEqual(r.citedInArt.get('L|94').get('1'), 2);
  const rank = G.rankForArticle(r, articles, 'L|94', 3);
  assert.strictEqual(rank.total, 3);
  assert.strictEqual(rank.rows[0].id, '1');
});

ok('重要度の段', () => {
  const sc = { court: '最高裁判所', detail: '最高裁判所第一小法廷', hanreishu: '民集 第20巻5号1078頁' };
  const big = { court: '最高裁判所', detail: '最高裁判所大法廷', hanreishu: '民集 第23巻11号2150頁' };
  const low = { court: '東京地方裁判所', detail: '東京地方裁判所', hanreishu: null };
  assert.strictEqual(G.levelOf(G.scoreOf(low, 0, 0)), 1);
  assert.strictEqual(G.levelOf(G.scoreOf(sc, 0, 0)), 3);
  assert.strictEqual(G.levelOf(G.scoreOf(big, 14, 14)), 10);
  const r = G.analyze(cases, { articles });
  const imp = G.importanceByLaw(r, articles);
  assert.ok(imp.get('L')['94']['1'][1] > imp.get('L')['94']['3'][1]);
});

ok('正解での採点', () => {
  const r = G.analyze(cases, { articles });
  const g = G.evalGold(r, articles, { articles: [{ law: 'L', art: '94', label: 'L94', cases: [
    { name: 'a', date: '1966-06-21', rep: '民集20巻5号1078頁' },   // 1: 紐付きあり・引かれている
    { name: 'b', date: '2021-01-01', rep: '' },                     // 4: 地裁なので日付では引かない → 見つからない
    { name: 'c', date: '1999-01-01', rep: '' } ] }] });             // 5: 高裁 → 見つからない
  assert.strictEqual(g.linked, 1);
  assert.strictEqual(g.notFound, 2);
  assert.strictEqual(g.rows[0].impRank, 1);
});

(async () => {
  // Opus の見直し（作り物の R2 と API）
  const r = G.analyze(cases, { articles });
  const imp = G.importanceByLaw(r, articles);
  const store = new Map();
  const r2 = { constructor: { pmap: async (xs, _n, fn) => { for (const x of xs) await fn(x); } }, getJson: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { store.set(k, v); } };
  let calls = 0;
  const api = { article: async () => ({ title: '法', caption: '（見出し）', text: '本文' }), opus: async (_s, content) => { calls++; const m = content.match(/c(\d+): 最高裁判所第二小法廷/); return { text: JSON.stringify({ picks: [m ? `c${m[1]}` : 'c1'], why: 'x' }), usd: 0.01 }; } };
  const o = await G.opusReview(r, articles, imp, { r2, api, maxArticles: 5, usdCap: 1, minCases: 2, log: () => {} });
  assert.strictEqual(o.called, 1);
  assert.deepStrictEqual(imp.get('L')['94']['3'], [10, 10000]);   // 3（第二小法廷）が先頭に
  assert.ok(store.has('update_state/hanrei_importance_opus/L.json'));
  const o2 = await G.opusReview(r, articles, G.importanceByLaw(r, articles), { r2, api, maxArticles: 5, usdCap: 1, minCases: 2, log: () => {} });
  assert.strictEqual(o2.called, 0); assert.strictEqual(o2.cached, 1);   // 候補が同じなら控えを使う
  // 控えを読めなかった（例外）法令は見直さず、書かない
  const bad = { ...r2, getJson: async (k) => { if (k.startsWith('update_state/hanrei_importance_opus/')) throw new Error('R2 down'); return null; }, put: async (k) => { throw new Error(`書いてはいけない: ${k}`); } };
  const o3 = await G.opusReview(r, articles, G.importanceByLaw(r, articles), { r2: bad, api, maxArticles: 5, usdCap: 1, minCases: 2, refresh: true, log: () => {} });
  assert.strictEqual(o3.called, 0); assert.strictEqual(o3.skippedUnreadable, 1);
  // 呼ぶ範囲（maxArticles）を 0 にしても、控えのある条は当てる
  const impZ = G.importanceByLaw(r, articles);
  const oz = await G.opusReview(r, articles, impZ, { r2, api: { opus: async () => { throw new Error('呼ばない'); }, article: async () => null }, maxArticles: 0, usdCap: 5, minCases: 2, log: () => {} });
  assert.strictEqual(oz.called, 0); assert.strictEqual(oz.cached, 1); assert.deepStrictEqual(impZ.get('L')['94']['3'], [10, 10000]);
  // 控えだけ当てる（上限 0・呼ばない）でも、前に選んだ結果は先頭に来る
  const impC = G.importanceByLaw(r, articles);
  const oc = await G.opusReview(r, articles, impC, { r2, api: { opus: async () => { throw new Error('呼ばない'); }, article: async () => null }, maxArticles: 5, usdCap: 0, minCases: 2, log: () => {} });
  assert.strictEqual(oc.cached, 1); assert.deepStrictEqual(impC.get('L')['94']['3'], [10, 10000]);
  // 上限 0 なら一度も呼ばない
  let paid = 0;
  const api0 = { ...api, opus: async () => { paid++; return { text: '{}', usd: 0 }; } };
  const store0 = new Map();
  const r2z = { ...r2, getJson: async (k) => (store0.has(k) ? JSON.parse(store0.get(k)) : null), put: async (k, v) => { store0.set(k, v); } };
  await G.opusReview(r, articles, G.importanceByLaw(r, articles), { r2: r2z, api: api0, maxArticles: 5, usdCap: 0, minCases: 2, refresh: true, log: () => {} });
  assert.strictEqual(paid, 0);
  // 失敗した呼び出しは見積もりの全額を使ったと数え、上限を超えて呼び続けない
  let tries = 0;
  const apiFail = { ...api, opus: async () => { tries++; throw new Error('network'); } };
  const store1 = new Map();
  const r2f = { ...r2, getJson: async (k) => (store1.has(k) ? JSON.parse(store1.get(k)) : null), put: async (k, v) => { store1.set(k, v); } };
  const of = await G.opusReview(r, articles, G.importanceByLaw(r, articles), { r2: r2f, api: apiFail, maxArticles: 5, usdCap: 1, minCases: 2, refresh: true, log: () => {} });
  assert.strictEqual(tries, 1); assert.ok(of.usd > 0);
  // 形の崩れた答えは控えに残さない・{"picks":[]} は正しい答えとして残す
  for (const [text, keep] of [['{"picks":[', false], ['{"why":"x"}', false], ['{"picks":[]}', true]]) {
    const st = new Map();
    const r2b = { ...r2, getJson: async (k) => (st.has(k) ? JSON.parse(st.get(k)) : null), put: async (k, v) => { st.set(k, v); } };
    const ob = await G.opusReview(r, articles, G.importanceByLaw(r, articles), { r2: r2b, api: { ...api, opus: async () => ({ text, usd: 0.01 }) }, maxArticles: 5, usdCap: 1, minCases: 2, refresh: true, log: () => {} });
    assert.strictEqual(st.has('update_state/hanrei_importance_opus/L.json'), keep, text);
    assert.strictEqual(ob.badReply, keep ? 0 : 1);
  }
  // 上位 300 件の外の重要判例を __top に持たせる
  const impT = new Map([['L', { '94': { '1': [10, 900], '2': [2, 20] } }]]);
  const stT = new Map([['hanrei_v2/links/L.json', JSON.stringify({ '94': { total: 301, items: [{ id: '2' }] } })], ['hanrei_v2/links_more/L/94.json', JSON.stringify({ total: 301, items: [{ id: '1', title: 'x' }] })]]);
  const r2T = { ...r2, getJson: async (k) => (stT.has(k) ? JSON.parse(stT.get(k)) : null) };
  const t = await G.attachTopItems(impT, r2T, 'hanrei_v2/links', () => {});
  assert.strictEqual(t.added, 1);
  assert.deepStrictEqual(impT.get('L').__top['94'].map((x) => x.id), ['1']);
  console.log('ok Opus の見直し');
  console.log(`${n + 1} 件 OK`);
})().catch((e) => { console.error(e); process.exit(1); });

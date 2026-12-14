// 判例どうしの引用関係（どの判決がどの判決を先例として引いたか）を判決文から拾い、判例 ID に突き合わせて数える（読むだけ・¥0・LLM なし）
// 判例の重要度（条ごとの 10 段階）を作る試しの 1 段目。ここでは測るだけで R2 には何も書かない。docs/hanrei_importance.md
//
//   node scripts/hanrei/citation_graph.cjs [--cases DIR | --cases-r2] [--currefs DIR | --currefs-r2] [--fulltext-r2] [--out DIR] [--sample 法令ID:条,...]
//     --cases DIR     判例の全件（R2 hanrei_v1/cases_*.json の写し）。--cases-r2 で R2 から直に読む
//     --currefs DIR   判例ごとの今の条への付け直し（R2 hanrei_v2/currefs_*.json の写し）。--currefs-r2 で R2 から。条ごとの数え上げに使う
//     --fulltext-r2   本文の区切り（sections）が切れている判例は R2 hanrei_v2/fulltext/{id}.json の全文で読む
//     --out DIR       出力（既定 ./out/hanrei_citations）。summary.json・report.md・cited.json・edges.ndjson
//     --sample        report.md に上位を並べる条（既定は民法 94・709・415・177、会社法 429・423、法人税法 22、憲法 14）
//
// 拾う形（全角・漢数字・改行を均してから）:
//   最高裁昭和41年（オ）第123号同43年1月23日第三小法廷判決・民集22巻1号1頁
//   最高裁判所第一小法廷平成10年4月30日判決（裁判集民事188号385頁）
//   東京高裁平成5年3月29日判決
// 突き合わせの順: ①判例集の巻号頁（判例の「判例集等巻・号・頁」）②事件番号＋裁判所 ③裁判所＋日付（＋最高裁は法廷）。
// 同じ判決から同じ判決への引用は 1 回に数える。自分自身・同じ事件番号（原審・差戻し）は数えない。
// ログ・出力には判例 ID・件数・判例の書誌（事件番号・裁判所・日付）だけを出す。
'use strict';

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

// ---------------------------------------------------------------- 文字の均し
const ERA_BASE = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018 };
const KD = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

// 全角英数・括弧を半角にし、空白・改行を消す（PDF の本文は引用の途中で改行される）
function norm(s) {
  return String(s || '')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[（]/g, '(').replace(/[）]/g, ')')
    .replace(/[\s　]+/g, '');
}
// 「41」「四一」「四十一」「元」→ 数
function num(s) {
  s = String(s || '');
  if (s === '元') return 1;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (!/[十百千]/.test(s)) {
    let o = '';
    for (const ch of s) { if (ch in KD) o += KD[ch]; else if (/\d/.test(ch)) o += ch; else return null; }
    return o ? parseInt(o, 10) : null;
  }
  let total = 0, cur = 0;
  for (const ch of s) {
    if (ch in KD) cur = cur * 10 + KD[ch];
    else if (/\d/.test(ch)) cur = cur * 10 + Number(ch);
    else if (ch === '十') { total += (cur || 1) * 10; cur = 0; }
    else if (ch === '百') { total += (cur || 1) * 100; cur = 0; }
    else if (ch === '千') { total += (cur || 1) * 1000; cur = 0; }
    else return null;
  }
  return total + cur;
}
const N = '(?:元|[0-9〇零一二三四五六七八九十百千]+)';
const ERA = '(?:明治|大正|昭和|平成|令和)';

// ---------------------------------------------------------------- 判例集の巻号頁
const SERIES = { 民集: '民集', 刑集: '刑集', 集民: '集民', 集刑: '集刑', 裁判集民事: '集民', 裁判集刑事: '集刑', 最高裁判所民事判例集: '民集', 最高裁判所刑事判例集: '刑集' };
const SERIES_RE = '(最高裁判所民事判例集|最高裁判所刑事判例集|裁判集民事|裁判集刑事|民集|刑集|集民|集刑)';
// 「民集22巻1号1頁」「民集第22巻第1号1頁」「集民250号1頁」
const REPORTER_RE = new RegExp(`${SERIES_RE}第?(${N})(?:巻第?(${N}))?号(?:第)?(${N})頁`, 'g');
function reporterKey(series, a, b, page) {
  const s = SERIES[series];
  if (!s) return null;
  const vol = b != null ? num(a) : null;
  const no = b != null ? num(b) : num(a);
  const pg = num(page);
  if (no == null || pg == null) return null;
  if ((s === '民集' || s === '刑集') && vol == null) return null;   // 民集・刑集は巻が要る
  return `${s}|${vol == null ? '' : vol}|${no}|${pg}`;
}
function reporterKeysOf(hanreishu) {
  const out = [];
  const t = norm(hanreishu);
  REPORTER_RE.lastIndex = 0;
  for (const m of t.matchAll(REPORTER_RE)) { const k = reporterKey(m[1], m[2], m[3], m[4]); if (k) out.push(k); }
  return out;
}

// ---------------------------------------------------------------- 事件番号・裁判所
function caseNoKey(era, y, mark, n) {
  const yy = num(y), nn = num(n);
  if (!yy || !nn || yy > 99) return null;
  return `${era}${yy}(${String(mark).replace(/\s/g, '')})${nn}`;
}
// 判例の caseNo（裁判所のサイトの表記「平成20(受)1234」など）→ 正規化。複数あれば全部
function caseNoKeysOf(caseNo) {
  const t = norm(caseNo);
  const out = [];
  for (const m of t.matchAll(new RegExp(`(${ERA})(${N})年?\\(([^()]{1,8})\\)第?(${N})号?`, 'g'))) {
    const k = caseNoKey(m[1], m[2], m[3], m[4]); if (k) out.push(k);
  }
  return out;
}
// 引用の裁判所の表記 → 正式名の頭（rec.court の前方一致に使う）
function courtFull(raw) {
  const s = String(raw || '');
  if (/^最高裁/.test(s)) return '最高裁判所';
  if (/^大審院/.test(s)) return '大審院';
  const m = s.match(/^(.*?)(高等裁判所|高裁|地方裁判所|地裁|家庭裁判所|家裁|簡易裁判所|簡裁)(.*)$/);
  if (!m) return null;
  const kind = { 高裁: '高等裁判所', 地裁: '地方裁判所', 家裁: '家庭裁判所', 簡裁: '簡易裁判所' }[m[2]] || m[2];
  return `${m[1]}${kind}${m[3] || ''}`;   // 支部はそのまま後ろに付ける（courtKey と同じ並び）
}
function benchOf(s) {
  const m = String(s || '').match(/(大法廷|第([一二三123])小法廷)/);
  if (!m) return null;
  if (m[1] === '大法廷') return '大法廷';
  return `第${{ 1: '一', 2: '二', 3: '三' }[m[2]] || m[2]}小法廷`;
}
function isoOf(era, y, mo, d) {
  const yy = num(y), mm = num(mo), dd = num(d);
  if (!yy || !mm || !dd || mm > 12 || dd > 31 || !(era in ERA_BASE)) return null;
  return `${ERA_BASE[era] + yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- 引用の読み取り
const COURT_RE = `(最高裁判所|最高裁|大審院|[一-龥]{1,6}?(?:高等裁判所|高裁|地方裁判所|地裁|家庭裁判所|家裁|簡易裁判所|簡裁)(?:[一-龥]{1,5}?支部)?)`;
const BENCH_RE = '(大法廷|第[一二三123]小法廷)';
const CITE_RE = new RegExp(
  COURT_RE +
  `${BENCH_RE}?` +                                                        // 最高裁判所第一小法廷平成…
  `(?:(${ERA})(${N})年\\(([^()]{1,8})\\)第(${N})号[、,]?)?` +             // 事件番号（任意）
  `(?:(同|${ERA})(${N})年(${N})月(${N})日)` +                              // 日付（同＝事件番号の元号）
  `${BENCH_RE}?` +
  '(判決|決定)' +
  `(?:[・、,]?\\(?${SERIES_RE}第?(${N})(?:巻第?(${N}))?号(?:第)?(${N})頁)?`,
  'g');

/**
 * 本文から先例の引用を拾う → [{ court, bench, caseNo, iso, reporter, raw }]
 */
// 略した形: 最判昭和41年6月21日民集20巻5号1078頁・最一小判平10・4・30集民188号385頁・東京高判平5.3.29・大阪地堺支判令2・1・7・大判昭12・3・4
const ERA_ABBR = { 明: '明治', 大: '大正', 昭: '昭和', 平: '平成', 令: '令和', M: '明治', T: '大正', S: '昭和', H: '平成', R: '令和' };
const ABBR_RE = new RegExp(
  '(最大|最[一二三123]小?|最|大連?|[一-龥]{1,6}?(?:高|地|家|簡)(?:[一-龥]{1,5}?支)?)(判|決)' +
  `(明治|大正|昭和|平成|令和|[明大昭平令MTSHR])(${N})(?:年(${N})月(${N})日|[・.](${N})[・.](${N}))` +
  `(?:[・、,]?\\(?${SERIES_RE}第?(${N})(?:(?:巻第?|[・.])(${N}))?(?:号第?|[・.])(${N})頁?)?`,
  'g');
// 判例集の巻号頁だけ: 民集24巻10号1424頁・民集二四巻一〇号一四二四頁・民集24・10・1424・集民188号385頁
const BARE_RE = new RegExp(`${SERIES_RE}第?(${N})(?:(?:巻第?|[・.])(${N}))?(?:号第?|[・.])(${N})頁?`, 'g');
function abbrCourt(c) {
  if (/^最/.test(c)) {
    const m = c.match(/^最([一二三123])/);
    return { court: '最高裁判所', bench: c === '最大' ? '大法廷' : m ? `第${{ 1: '一', 2: '二', 3: '三' }[m[1]] || m[1]}小法廷` : null };
  }
  if (c === '大' || c === '大連') return { court: '大審院', bench: null };
  const m = c.match(/^(.*?)(高|地|家|簡)(?:(.+?)支)?$/);
  if (!m) return null;
  const kind = { 高: '高等裁判所', 地: '地方裁判所', 家: '家庭裁判所', 簡: '簡易裁判所' }[m[2]];
  return { court: `${m[1]}${kind}${m[3] ? `${m[3]}支部` : ''}`, bench: null };
}

/**
 * 本文から先例の引用を拾う → [{ court, bench, caseNo, iso, reporter, raw }]
 */
function extractCites(text) {
  const t = norm(text);
  const out = [];
  const taken = [];   // 拾った範囲（正式な形と略した形が重ならないように）
  CITE_RE.lastIndex = 0;
  for (const m of t.matchAll(CITE_RE)) {
    const [raw, courtRaw, bench1, cnEra, cnY, cnMark, cnN, dEra, dY, dMo, dD, bench2, , rS, rA, rB, rP] = m;
    const court = courtFull(courtRaw);
    if (!court) continue;
    const caseNo = cnEra ? caseNoKey(cnEra, cnY, cnMark, cnN) : null;
    const era = dEra === '同' ? cnEra : dEra;
    const iso = era ? isoOf(era, dY, dMo, dD) : null;
    const reporter = rS ? reporterKey(rS, rA, rB, rP) : null;
    if (!iso && !caseNo && !reporter) continue;
    taken.push([m.index, m.index + raw.length]);
    out.push({ court, bench: benchOf(bench1 || bench2 || ''), caseNo, iso, reporter, raw: raw.slice(0, 120) });
  }
  ABBR_RE.lastIndex = 0;
  for (const m of t.matchAll(ABBR_RE)) {
    const [raw, c, , e, y, mo1, d1, mo2, d2, rS, rA, rB, rP] = m;
    if (taken.some(([a, b]) => m.index < b && m.index + raw.length > a)) continue;
    const ct = abbrCourt(c);
    if (!ct) continue;
    const iso = isoOf(ERA_ABBR[e] || e, y, mo1 || mo2, d1 || d2);
    if (!iso) continue;
    const reporter = rS ? reporterKey(rS, rA, rB, rP) : null;
    taken.push([m.index, m.index + raw.length]);
    out.push({ court: ct.court, bench: ct.bench, caseNo: null, iso, reporter, raw: raw.slice(0, 120) });
  }
  // 判例集の巻号頁だけの引用（裁判所・日付が離れている・「前掲民集24巻10号1424頁」「判例（民集24・10・1424）」など）。
  // 巻号頁は 1 つの判例を指すので、それだけで判例に突き合わせる（上の 2 つで拾った範囲は除く）
  BARE_RE.lastIndex = 0;
  for (const m of t.matchAll(BARE_RE)) {
    if (taken.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
    const reporter = reporterKey(m[1], m[2], m[3], m[4]);
    if (!reporter) continue;
    out.push({ court: null, bench: null, caseNo: null, iso: null, reporter, bare: true, raw: t.slice(Math.max(0, m.index - 40), m.index + m[0].length).slice(-120) });
  }
  return out;
}

const SAIKOSAI_START = '1947-05-03';
// ---------------------------------------------------------------- 判例の索引
function buildIndex() {
  return { byReporter: new Map(), byCaseNo: new Map(), byDate: new Map(), recs: new Map() };
}
const push = (map, k, v) => { if (!k) return; const a = map.get(k); if (a) { if (!a.includes(v)) a.push(v); } else map.set(k, [v]); };
function addToIndex(ix, rec) {
  const id = String(rec.id);
  const court = String(rec.court || '');
  const detail = norm(rec.courtDetail || rec.court || '');
  ix.recs.set(id, {
    id, court, detail, caseNo: rec.caseNo || null, dateIso: rec.dateIso || null, dateJp: rec.dateJp || null,
    hanreishu: rec.hanreishu || null, kind: rec.kind || null, title: rec.title || null,
    caseNoKeys: caseNoKeysOf(rec.caseNo),
  });
  // 大審院の民集（大審院民事判例集）と最高裁の民集は巻号が重なるので、巻号頁で引くのは最高裁の発足（1947-05-03）以後の判例だけ
  if (!(rec.dateIso && rec.dateIso < SAIKOSAI_START) && !/大審院/.test(String(rec.court || ''))) for (const k of reporterKeysOf(rec.hanreishu)) push(ix.byReporter, k, id);
  for (const k of caseNoKeysOf(rec.caseNo)) push(ix.byCaseNo, k, id);
  if (rec.dateIso) push(ix.byDate, rec.dateIso, id);
}
// 引用の裁判所の表記は前の語を巻き込むことがある（「前記東京高裁」→「前記東京高等裁判所」）ので、判例の裁判所名が引用の表記に含まれるかで見る
// 引用に支部があれば、判例の側も同じ支部のときだけ（本庁や別の支部の判決に付けない）
const courtOk = (r, court) => {
  if (!r || !r.court) return false;
  if (!(court.includes(norm(r.court)) || r.detail.startsWith(court))) return false;
  const br = court.match(/([一-龥]{1,5}支部)$/);
  return !br || r.detail.includes(br[1]);
};

/**
 * 1 つの引用を判例 ID に → { id, how } | { ambiguous: n } | null
 */
function resolveCite(ix, c) {
  // 大審院の判決（裁判所が大審院・最高裁の発足前の日付・巻号頁だけの引用で直前に大審院・大判とある）の巻号頁は最高裁の民集と取り違えるので使わない
  const oldReporter = c.court === '大審院' || (c.iso && c.iso < SAIKOSAI_START) || (c.bare && /大審院|大判|大決|大連判|大民集/.test(String(c.raw || '').slice(0, -10)));
  if (c.reporter && !oldReporter) {
    const ids = ix.byReporter.get(c.reporter) || [];
    if (ids.length === 1) return { id: ids[0], how: 'reporter' };
  }
  if (!c.court) return null;   // 巻号頁だけの引用で、巻号頁が 1 件に決まらなかった
  if (c.caseNo) {
    // 事件番号が書いてあれば、番号（と日付があれば日付も）が合う判決だけ。合わなければ収録外の判決への引用として、日付だけでは探さない
    const ids = (ix.byCaseNo.get(c.caseNo) || []).filter((id) => courtOk(ix.recs.get(id), c.court));
    const byDay = c.iso ? ids.filter((id) => ix.recs.get(id).dateIso === c.iso) : ids;
    if (byDay.length === 1) return { id: byDay[0], how: 'caseNo' };
    return byDay.length > 1 ? { ambiguous: byDay.length } : null;
  }
  if (c.iso) {
    let ids = (ix.byDate.get(c.iso) || []).filter((id) => courtOk(ix.recs.get(id), c.court));
    // 法廷の指定があれば、候補が 1 件でも法廷が合うものだけ（収録外の別の法廷の判決への引用を、同じ日の別の判決に数えない）
    if (c.bench) ids = ids.filter((id) => ix.recs.get(id).detail.includes(c.bench));
    if (ids.length === 1) return { id: ids[0], how: 'date' };
    if (ids.length > 1) return { ambiguous: ids.length };
  }
  return null;
}

// ---------------------------------------------------------------- 入力
const arr = (v) => (Array.isArray(v) ? v : []);
const textOf = (rec, ft) => ft || arr(rec.sections).map((s) => (s && s.text) || '').join('\n');

async function* iterShards(dir, r2, prefix, re) {
  if (r2) {
    const keys = (await r2.list(prefix)).map((o) => o.key).filter((k) => re.test(k)).sort();
    for (const k of keys) { const j = await r2.getJson(k); if (j) yield j; }
    return;
  }
  if (!dir || !fs.existsSync(dir)) throw new Error(`写しが無い: ${dir}`);
  for (const f of fs.readdirSync(dir).filter((x) => re.test(x)).sort()) yield JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
}

// 判例 ID → 載せた今の条（`${lawId}|${art}`）の一覧
async function loadArticles(dir, r2) {
  const out = new Map();
  for await (const shard of iterShards(dir, r2, 'hanrei_v2/currefs_', /currefs_\d{4}\.json$/)) {
    for (const [id, list] of Object.entries(shard || {})) {
      const set = new Set();
      for (const c of arr(list)) for (const s of arr(c && c.show)) if (s && s.lawId && s.art) set.add(`${s.lawId}|${s.art}`);
      if (set.size) out.set(String(id), [...set]);
    }
  }
  return out;
}

// ---------------------------------------------------------------- 本体（テストから呼べる純関数）
/**
 * 2 回に分けて流す（全文を全部は持たない）: addCase で書誌の索引を作り、全件を足してから readCase で本文の引用を読み、finish で数える
 */
function createAnalyzer() {
  const ix = buildIndex();
  const c = { cases: 0, withHanreishu: 0, citingCases: 0, cites: 0, resolved: 0, how: { reporter: 0, caseNo: 0, date: 0, bare: 0 }, ambiguous: 0, unresolved: 0, self: 0, sameCase: 0, edges: 0 };
  const edges = new Map();          // citing → Set(cited)
  const unresolvedSamples = [];
  return {
    ix,
    addCase(rec) { if (rec && rec.id) addToIndex(ix, rec); },
    readCase(rec, ft) {
      if (!rec || !rec.id) return;
      const id = String(rec.id);
      const cites = extractCites(textOf(rec, ft));
      if (!cites.length) return;
      c.citingCases++;
      const me = ix.recs.get(id);
      for (const ci of cites) {
        c.cites++;
        const res = resolveCite(ix, ci);
        if (!res) { if (ci.bare) { c.bareUnresolved = (c.bareUnresolved || 0) + 1; continue; } c.unresolved++; if (unresolvedSamples.length < 30) unresolvedSamples.push(ci.raw); continue; }
        if (res.ambiguous) { c.ambiguous++; continue; }
        if (res.id === id) { c.self++; continue; }
        const to = ix.recs.get(res.id);
        // 同じ事件（同じ裁判所・支部で同じ事件番号）への引用は数えない。事件番号は裁判所をまたぐと別の事件なので、裁判所も合わせて見る
        if (me && to && me.detail === to.detail && me.caseNoKeys.some((k) => to.caseNoKeys.includes(k))) { c.sameCase++; continue; }
        c.resolved++; c.how[ci.bare ? 'bare' : res.how]++;
        let s = edges.get(id); if (!s) edges.set(id, (s = new Set()));
        s.add(res.id);
      }
    },
    // 引かれた数（全体）と、条ごとの引かれた数（同じ条に載ったほかの判決から）
    finish(articles = new Map()) {
      c.cases = ix.recs.size;
      for (const r of ix.recs.values()) if (r.hanreishu) c.withHanreishu++;
      const cited = new Map();
      const citedInArt = new Map();     // `${lawId}|${art}` → Map(id → n)
      for (const [from, tos] of edges) {
        c.edges += tos.size;
        const fromArts = new Set(articles.get(from) || []);
        for (const to of tos) {
          cited.set(to, (cited.get(to) || 0) + 1);
          for (const a of articles.get(to) || []) {
            if (!fromArts.has(a)) continue;
            let m = citedInArt.get(a); if (!m) citedInArt.set(a, (m = new Map()));
            m.set(to, (m.get(to) || 0) + 1);
          }
        }
      }
      c.citedCases = cited.size;
      c.resolveRate = c.cites ? +(c.resolved / c.cites).toFixed(4) : 0;
      return { counts: c, ix, edges, cited, citedInArt, unresolvedSamples };
    },
  };
}
// 手元の配列で一度に（確かめ用）
function analyze(cases, { fullText = new Map(), articles = new Map() } = {}) {
  const a = createAnalyzer();
  for (const r of cases) a.addCase(r);
  for (const r of cases) if (r && r.id) a.readCase(r, fullText.get(String(r.id)));
  return a.finish(articles);
}

// 条ごとの並び（引かれた数 → 判例集登載 → 裁判所の格 → 新しい順）
function rankForArticle(res, articles, key, top = 10) {
  const ids = [];
  for (const [id, arts] of articles) if (arts.includes(key)) ids.push(id);
  const inArt = res.citedInArt.get(key) || new Map();
  const tier = (r) => (/最高裁判所/.test(r.court) ? (/大法廷/.test(r.detail) ? 4 : 3) : /高等裁判所/.test(r.court) ? 2 : 1);
  const rows = ids.map((id) => {
    const r = res.ix.recs.get(id) || { id, court: '', detail: '' };
    const nIn = inArt.get(id) || 0, nAll = res.cited.get(id) || 0;
    return { id, score: scoreOf(r, nIn, nAll), level: levelOf(scoreOf(r, nIn, nAll)), inArt: nIn, all: nAll, hanreishu: r.hanreishu || '', tier: tier(r), court: r.detail || r.court, date: r.dateJp || r.dateIso || '', caseNo: r.caseNo || '' };
  });
  rows.sort((a, b) => b.score - a.score || b.inArt - a.inArt || b.all - a.all || (b.hanreishu ? 1 : 0) - (a.hanreishu ? 1 : 0) || b.tier - a.tier || String(b.date).localeCompare(String(a.date)));
  return { total: ids.length, rows: rows.slice(0, top) };
}

// ---------------------------------------------------------------- 重要度（判例 × 今の条の 1〜10）
// 点 = 3×log(1+同じ条のほかの判決から引かれた数) ＋ log(1+全体で引かれた数) ＋ 判例集（民集・刑集 2・集民・集刑 1）＋ 法廷の格（大法廷 1.5・最高裁 1・高裁 0.5）
// 段 = 1 + round(点 × 9 / 14)（1〜10 に切る）。目安: 下級審で引用なし 1・最高裁の民集登載で引用なし 3・同じ条から 3 回引かれた民集 7・基本判例 10
function scoreOf(r, inArt, all) {
  const rep = /民集|刑集/.test(String(r.hanreishu || '')) ? 2 : /集民|集刑/.test(String(r.hanreishu || '')) ? 1 : 0;
  const tier = /最高裁判所/.test(r.court) ? (/大法廷/.test(r.detail) ? 1.5 : 1) : /高等裁判所/.test(r.court) ? 0.5 : 0;
  return 3 * Math.log1p(inArt) + Math.log1p(all) + rep + tier;
}
const levelOf = (score) => Math.max(1, Math.min(10, 1 + Math.round(score * 9 / 14)));
/** → Map(法令ID → { 条キー: { 判例 ID: [段, 点×10] } }) */
function importanceByLaw(res, articles) {
  const out = new Map();
  for (const [id, arts] of articles) {
    const r = res.ix.recs.get(id);
    if (!r) continue;
    const all = res.cited.get(id) || 0;
    for (const a of arts) {
      const [lawId, art] = a.split('|');
      const inArt = (res.citedInArt.get(a) && res.citedInArt.get(a).get(id)) || 0;
      let law = out.get(lawId); if (!law) out.set(lawId, (law = {}));
      const sc = scoreOf(r, inArt, all);
      (law[art] = law[art] || {})[id] = [levelOf(sc), Math.round(sc * 10)];   // [段 1〜10, 点 ×10]。並べるのは点の順（段は見せる用・上の方は 10 に張り付くため）
    }
  }
  return out;
}

// ---------------------------------------------------------------- 正解（条ごとの基本判例）での採点
// gold: { articles: [{ law, art, label, cases: [{ name, date: 'YYYY-MM-DD', rep: '民集24巻10号1424頁' }] }] }
// 比べる並び: 重要度（段の高い順・同じ段は今の並び）と、今の並び（裁判所の格 → 新しい順 → id の大きい順。hanrei_v2/links と同じ）
function evalGold(res, articles, gold, impMap = null) {
  const byArt = new Map();
  for (const [id, arts] of articles) for (const a of arts) { let l = byArt.get(a); if (!l) byArt.set(a, (l = [])); l.push(id); }
  const rank = (r) => (/最高裁判所/.test(r.court) ? 3 : /高等裁判所/.test(r.court) ? 2 : 1);
  const findId = (g) => {
    const rk = reporterKeysOf(g.rep || '')[0];
    if (rk) { const ids = res.ix.byReporter.get(rk) || []; if (ids.length === 1) return ids[0]; }
    const ids = (res.ix.byDate.get(g.date) || []).filter((id) => /最高裁判所/.test(res.ix.recs.get(id).court));
    return ids.length === 1 ? ids[0] : null;
  };
  const tot = { gold: 0, linked: 0, notLinked: 0, notFound: 0, imp: { h5: 0, h10: 0, rr: 0 }, base: { h5: 0, h10: 0, rr: 0 } };
  const rows = [];
  for (const a of (gold && gold.articles) || []) {
    const key = `${a.law}|${a.art}`;
    const ids = byArt.get(key) || [];
    const recs = ids.map((id) => res.ix.recs.get(id) || { id, court: '', detail: '' });
    const lv = (r) => levelOf(scoreOf(r, (res.citedInArt.get(key) && res.citedInArt.get(key).get(r.id)) || 0, res.cited.get(r.id) || 0));
    const base = recs.slice().sort((x, y) => rank(y) - rank(x) || String(y.dateIso || '').localeCompare(String(x.dateIso || '')) || (parseInt(y.id, 10) - parseInt(x.id, 10)));
    const bpos = new Map(base.map((r, i) => [r.id, i]));
    const fixed = impMap && impMap.get(a.law) && impMap.get(a.law)[a.art];   // Opus の見直しの後の点（あれば）
    const sc = (r) => (fixed && fixed[r.id] ? fixed[r.id][1] / 10 : scoreOf(r, (res.citedInArt.get(key) && res.citedInArt.get(key).get(r.id)) || 0, res.cited.get(r.id) || 0));
    const imp = recs.slice().sort((x, y) => Math.round(sc(y) * 10) - Math.round(sc(x) * 10) || bpos.get(x.id) - bpos.get(y.id));
    const ipos = new Map(imp.map((r, i) => [r.id, i]));
    for (const g of a.cases || []) {
      tot.gold++;
      const id = findId(g);
      const row = { label: a.label, name: g.name, date: g.date, total: ids.length };
      if (!id) { tot.notFound++; rows.push({ ...row, status: '収録に見つからない' }); continue; }
      if (!bpos.has(id)) { tot.notLinked++; rows.push({ ...row, status: 'この条に紐付いていない' }); continue; }
      tot.linked++;
      const pi = ipos.get(id) + 1, pb = bpos.get(id) + 1;
      for (const [k, p] of [['imp', pi], ['base', pb]]) { if (p <= 5) tot[k].h5++; if (p <= 10) tot[k].h10++; tot[k].rr += 1 / p; }
      rows.push({ ...row, status: '紐付きあり', level: lv(res.ix.recs.get(id)), impRank: pi, baseRank: pb, inArt: (res.citedInArt.get(key) && res.citedInArt.get(key).get(id)) || 0, all: res.cited.get(id) || 0 });
    }
  }
  const m = (k) => ({ recall5: tot.linked ? +(tot[k].h5 / tot.linked).toFixed(3) : 0, recall10: tot.linked ? +(tot[k].h10 / tot.linked).toFixed(3) : 0, mrr: tot.linked ? +(tot[k].rr / tot.linked).toFixed(3) : 0 });
  return { gold: tot.gold, linked: tot.linked, notLinked: tot.notLinked, notFound: tot.notFound, importance: m('imp'), current: m('base'), rows };
}

// ---------------------------------------------------------------- Opus での見直し（各条の基本判例を最大 5 件選ばせて先頭に置く）
// 引用の数では拾えない基本判例（判決の中では引かれない・新しい）を補う。候補は点の上位 20 件と、点が低い最高裁の民集・刑集登載判例（10 件まで）。
// Opus には点を見せない（日付の順で渡す）。選ばれた判例は点を 1000 − 順位×10 に、段を 10・9・8・7・6 以上にする。選ばれない判例は今の点のまま。
// 結果は R2 update_state/hanrei_importance_opus/{法令ID}.json に控え、候補が同じなら次から呼ばない（--opus-refresh で呼び直す）。費用は --opus-usd で止める。
const OPUS_SYS = [
  'あなたは日本の法律実務家です。ある条について、実務・教科書で基本判例・重要判例として扱われる判例を、候補の中から選びます。',
  '- 選ぶのは、その条の解釈・適用の基本となる判断を示した判例だけ。判示事項がその条の論点に当たらないもの・事例判断にとどまるものは選ばない。',
  '- 候補に無い判例は選ばない（候補の番号だけで答える）。該当が無ければ空でよい。最大 5 件、重要な順。',
  '- 答えは JSON だけ: {"picks":["c3","c1"],"why":"40 字以内"}',
].join('\n');
const CAND_TOP = 20, CAND_EXTRA = 10, PICK_MAX = 5, OUT_MAX_TOK = 600;
const OPUS_IN_USD = 4, OPUS_OUT_USD = 20;   // $/MTok（scripts/lineage/lib/llm_jobs.cjs と同じ）
const callUsd = (chars) => (chars * 3 * OPUS_IN_USD + OUT_MAX_TOK * OPUS_OUT_USD) / 1e6;   // 1 字 = 3 トークンと見る（まれな字が何トークンにも割れても超えない多めの見積もり。実際の費用は返ってきた使用量で数える）
function opusCandidates(res, key, ids, law) {
  const rows = ids.map((id) => ({ id, r: res.ix.recs.get(id), sc: law[id] ? law[id][1] : 0 })).filter((x) => x.r);
  rows.sort((a, b) => b.sc - a.sc);
  const top = rows.slice(0, CAND_TOP);
  const extra = rows.slice(CAND_TOP).filter((x) => /最高裁判所/.test(x.r.court) && /民集|刑集/.test(String(x.r.hanreishu || ''))).slice(0, CAND_EXTRA);
  return [...top, ...extra].sort((a, b) => String(a.r.dateIso || '').localeCompare(String(b.r.dateIso || '')));
}
const candHash = (cands) => require('crypto').createHash('sha1').update(cands.map((c) => c.id).sort().join(',')).digest('hex').slice(0, 12);
async function loadSummaries(r2, ids) {
  const out = new Map();
  const shards = [...new Set(ids.map((id) => (/^\d{1,7}$/.test(id) ? String(Math.floor(parseInt(id, 10) / 100)).padStart(4, '0') : null)).filter(Boolean))];
  await r2.constructor.pmap(shards, 16, async (sh) => {
    let t = null; try { t = await r2.getJson(`summary_v1/hanrei/${sh}.json`); } catch { t = null; }
    if (t) for (const [k, v] of Object.entries(t)) if (typeof v === 'string') out.set(k, v);
  });
  return out;
}
/**
 * imp（Map 法令ID → { 条: { id: [段, 点×10] } }）を Opus の選びで直す。直した条の数・費用を返す
 */
async function opusReview(res, articles, imp, { r2, api, maxArticles, usdCap, refresh = false, gold = null, minCases = 5, log = console.log }) {
  // 条ごとの判例
  const byArt = new Map();
  for (const [id, arts] of articles) for (const a of arts) { let l = byArt.get(a); if (!l) byArt.set(a, (l = [])); l.push(id); }
  // 見直す条: 正解の条 → 判例の多い条の順
  const goldKeys = new Set(((gold && gold.articles) || []).map((a) => `${a.law}|${a.art}`));
  const keys = [...byArt.keys()].filter((k) => byArt.get(k).length >= minCases || goldKeys.has(k));
  keys.sort((a, b) => (goldKeys.has(b) - goldKeys.has(a)) || byArt.get(b).length - byArt.get(a).length);
  // 呼んでよいのは先頭 maxArticles 条まで。それより後ろの条も、前に選んだ結果の控えがあれば当てる（一部の条だけ見直しても、ほかの条の選びが消えないように）
  const target = keys;   // 控えは全部の条で見る（上限を置かない＝前に選んだ結果が消えない）
  // 候補と判示事項
  const work = [];
  target.forEach((key, i) => {
    const [lawId, art] = key.split('|');
    const law = (imp.get(lawId) || {})[art] || {};
    const cands = opusCandidates(res, key, byArt.get(key), law);
    if (cands.length >= 2) work.push({ key, lawId, art, cands, hash: candHash(cands), callable: i < maxArticles });
  });
  const summaries = await loadSummaries(r2, [...new Set(work.filter((w) => w.callable).flatMap((w) => w.cands.map((c) => c.id)))]);
  // 控え
  const cacheByLaw = new Map();
  // 読めなかった（無いのではなく失敗した）法令は、その回は見直さず控えも書かない（前の控えを退避なしに上書きしないため）
  const unreadable = new Set();
  for (const lawId of new Set(work.map((w) => w.lawId))) {
    let j = null;
    try { j = await r2.getJson(`update_state/hanrei_importance_opus/${lawId}.json`); } catch { unreadable.add(lawId); }
    cacheByLaw.set(lawId, j || {});
  }
  let usd = 0, reserved = 0, called = 0, cached = 0, skippedUnreadable = 0, badReply = 0, stopped = null;
  const before = new Map([...cacheByLaw].map(([k, v]) => [k, JSON.stringify(v)]));
  const apply = (w, picks) => {
    const law = imp.get(w.lawId)[w.art];
    picks.slice(0, PICK_MAX).forEach((id, i) => { if (law[id]) law[id] = [Math.max(law[id][0], 10 - i), 10000 - i * 100]; });
  };
  await r2.constructor.pmap(work, 4, async (w) => {
    if (unreadable.has(w.lawId)) { skippedUnreadable++; return; }
    const c = cacheByLaw.get(w.lawId)[w.art];
    // refresh は呼ぶ範囲の条だけ（範囲の外の条は控えを当てる）
    if ((!refresh || !w.callable) && c && c.hash === w.hash && Array.isArray(c.picks)) { apply(w, c.picks); cached++; return; }
    if (!w.callable) return;   // 呼ぶ範囲の外（控えが無いか候補が変わった条はそのまま）
    if (usd + reserved >= usdCap) { stopped = 'usd'; return; }
    let text = '';
    try { const a = await api.article(w.lawId, w.art); text = a ? `${a.title || ''}${a.caption || ''} ${a.text || ''}`.slice(0, 400) : ''; } catch { text = ''; }
    const lines = w.cands.map((x, i) => {
      const r = x.r;
      return `c${i + 1}: ${r.detail || r.court} ${r.dateJp || r.dateIso || ''} ${r.caseNo || ''}${r.hanreishu ? `（${r.hanreishu}）` : ''} ${r.title || ''}${summaries.get(x.id) ? `\n   判示事項: ${summaries.get(x.id).slice(0, 160)}` : ''}`;
    });
    const label = (gold && (gold.articles || []).find((g) => `${g.law}|${g.art}` === w.key) || {}).label || w.key;
    const content = `条: ${label}\n条文（頭）: ${text || '（取れなかった）'}\n\n候補:\n${lines.join('\n')}`;
    // 並んで呼ぶので、呼ぶ前にこの呼び出しの最大の費用を取っておく（入力の字数をそのままトークン数と見る保守的な見積もり＋出力の上限）。
    // 失敗した呼び出しは、課金されたか分からないので見積もりの全額を使ったものとして数える
    const est = callUsd(OPUS_SYS.length + content.length);
    if (usd + reserved + est > usdCap) { stopped = 'usd'; return; }
    reserved += est;
    let out;
    try { out = await api.opus(OPUS_SYS, content, OUT_MAX_TOK); } catch (e) { reserved -= est; usd += est; log(`Opus 失敗 ${w.key}: ${e.message}`); return; }
    reserved -= est; usd += Math.max(Number(out.usd) || 0, 0); called++;
    // 答えの形が崩れていたら（途中切れ・JSON でない・picks が無い）、選んでいないのと区別して控えに残さない（次の回に呼び直す）
    const j = parseJsonReply(out.text);
    if (!j || !Array.isArray(j.picks)) { badReply++; return; }
    const picks = j.picks.map((p) => { const n = parseInt(String(p).replace(/^c/, ''), 10); return w.cands[n - 1] && w.cands[n - 1].id; }).filter(Boolean);
    cacheByLaw.get(w.lawId)[w.art] = { hash: w.hash, picks, why: String(j.why || '').slice(0, 80), asof: new Date().toISOString().slice(0, 10) };
    apply(w, picks);
  });
  // 控えを書く（呼んだ条のある法令だけ）
  // 変わった法令だけ書く。前の控えがあれば update_state/hanrei_importance_backup/opus/{日時}/ に退避してから
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  for (const [lawId, j] of cacheByLaw) {
    if (unreadable.has(lawId)) continue;
    const now = JSON.stringify(j), was = before.get(lawId);
    if (now === was || !Object.keys(j).length) continue;
    if (was && was !== '{}') await r2.put(`update_state/hanrei_importance_backup/opus/${ts}/${lawId}.json`, was);
    await r2.put(`update_state/hanrei_importance_opus/${lawId}.json`, now);
  }
  log(`Opus の見直し: 対象 ${work.filter((w) => w.callable).length} 条（控えを見る ${work.length} 条）・呼んだ ${called}・控えを使った ${cached}・控えを読めず飛ばした ${skippedUnreadable}・答えの形が崩れた ${badReply}・費用 $${usd.toFixed(2)}${stopped ? '（上限で止めた）' : ''}`);
  return { articles: work.filter((w) => w.callable).length, checked: work.length, called, cached, skippedUnreadable, badReply, usd: +usd.toFixed(2), stopped };
}
const parseJsonReply = (text) => { try { return JSON.parse(String(text || '').replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')); } catch { return null; } };

// 上位 300 件の外（hanrei_v2/links_more）にある重要判例の item を、重要度のファイルの __top に持たせる（Worker が足して並べる）
const TOP_K = 30;
async function attachTopItems(imp, r2, linksPrefix = 'hanrei_v2/links', log = console.log) {
  const { moreKey } = require('../lineage/lib/links_more.cjs');
  let added = 0, laws = 0;
  await r2.constructor.pmap([...imp.keys()], 8, async (lawId) => {
    const law = imp.get(lawId);
    let links = null;
    for (const [art, m] of Object.entries(law)) {
      if (art === '__top') continue;
      const top = Object.entries(m).sort((a, b) => b[1][1] - a[1][1]).slice(0, TOP_K).map(([id]) => id);
      if (!links) links = (await r2.getJson(`${linksPrefix}/${lawId}.json`)) || {};
      const entry = links[art];
      if (!entry || !Array.isArray(entry.items) || (entry.total || 0) <= entry.items.length) continue;   // 300 件以内の条は全部 links にある
      const have = new Set(entry.items.map((it) => String(it.id)));
      const miss = top.filter((id) => !have.has(id));
      if (!miss.length) continue;
      const more = (await r2.getJson(moreKey(lawId, art))) || {};
      const byId = new Map((more.items || []).map((it) => [String(it.id), it]));
      const items = miss.map((id) => byId.get(id)).filter(Boolean);
      if (!items.length) continue;
      (law.__top = law.__top || {})[art] = items;
      added += items.length;
    }
    if (law.__top) laws++;
  });
  log(`上位 300 件の外の重要判例: ${laws} 法令・${added} 件を __top に持たせた`);
  return { laws, added };
}

// ---------------------------------------------------------------- main
const DEFAULT_SAMPLE = [
  ['129AC0000000089', '94', '民法94条'], ['129AC0000000089', '709', '民法709条'], ['129AC0000000089', '415', '民法415条'], ['129AC0000000089', '177', '民法177条'],
  ['417AC0000000086', '429', '会社法429条'], ['417AC0000000086', '423', '会社法423条'],
  ['340AC0000000034', '22', '法人税法22条'], ['321CONSTITUTION', '14', '憲法14条'],
];

async function main() {
  const OUT = opt('--out', path.join(process.cwd(), 'out', 'hanrei_citations'));
  const useR2 = flag('--cases-r2') || flag('--currefs-r2') || flag('--fulltext-r2');
  let r2 = null;
  if (useR2) { const { R2 } = require('../update/lib/r2.cjs'); r2 = new R2(); }
  const t0 = Date.now();
  const casesDir = opt('--cases');
  const casesR2 = flag('--cases-r2') ? r2 : null;
  const an = createAnalyzer();
  // 1 回目: 書誌の索引（本文は持たない）。R2 から読むときは写しを手元に置き、2 回目はそれを読む（R2 を 2 回読まない）
  const cacheDir = casesR2 ? fs.mkdtempSync(path.join(require('os').tmpdir(), 'hanrei_cases_')) : casesDir;
  let k = 0;
  for await (const shard of iterShards(casesDir, casesR2, 'hanrei_v1/cases_', /cases_\d{4}\.json$/)) {
    if (casesR2) fs.writeFileSync(path.join(cacheDir, `cases_${String(k++).padStart(4, '0')}.json`), JSON.stringify(shard));
    for (const r of Object.values(shard || {})) an.addCase(r);
  }
  console.log(`判例 ${an.ix.recs.size} 件の索引を作った`);
  const shards = () => iterShards(cacheDir, null, '', /cases_\d{4}\.json$/);
  // 2 回目: 本文の引用を読む（区切りが切れている判例は全文で）
  let ftCount = 0, ftFail = 0;
  for await (const shard of shards()) {
    const recs = Object.values(shard || {}).filter((r) => r && r.id);
    const ft = new Map();
    if (flag('--fulltext-r2')) {
      const cut = recs.filter((r) => r.pdf && r.pdf.chars > 0 && arr(r.sections).reduce((a, x) => a + ((x && x.text) || '').length, 0) < 0.8 * r.pdf.chars);
      // 読めなかった全文は区切り（sections）で読む（1 件の失敗で全体を止めない）
      await r2.constructor.pmap(cut.map((r) => String(r.id)), 16, async (id) => {
        try { const j = await r2.getJson(`hanrei_v2/fulltext/${id}.json`); if (j && typeof j.text === 'string' && j.text) ft.set(id, j.text); } catch { ftFail++; }
      });
      ftCount += ft.size;
    }
    for (const r of recs) an.readCase(r, ft.get(String(r.id)));
  }
  console.log(`本文を読んだ（全文で読んだ ${ftCount} 件・全文を読めず区切りで読んだ ${ftFail} 件）`);
  let articles = new Map();
  if (opt('--currefs') || flag('--currefs-r2')) articles = await loadArticles(opt('--currefs'), flag('--currefs-r2') ? r2 : null);
  console.log(`今の条に載った判例 ${articles.size} 件`);
  const res = an.finish(articles);

  const sample = opt('--sample') ? opt('--sample').split(',').map((s) => { const [l, a] = s.split(':'); return [l, a, `${l}:${a}`]; }) : DEFAULT_SAMPLE;
  fs.mkdirSync(OUT, { recursive: true });
  const top = [...res.cited.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50).map(([id, n]) => { const r = res.ix.recs.get(id); return { id, n, court: r.detail || r.court, date: r.dateJp, caseNo: r.caseNo, hanreishu: r.hanreishu }; });
  const samples = sample.map(([l, a, label]) => ({ label, key: `${l}|${a}`, ...rankForArticle(res, articles, `${l}|${a}`) }));
  const summary = { builtAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), counts: res.counts, top, samples, unresolvedSamples: res.unresolvedSamples };
  fs.writeFileSync(path.join(OUT, 'cited.json'), JSON.stringify(Object.fromEntries(res.cited)));
  fs.writeFileSync(path.join(OUT, 'cited_in_article.json'), JSON.stringify(Object.fromEntries([...res.citedInArt].map(([k, m]) => [k, Object.fromEntries(m)]))));
  fs.writeFileSync(path.join(OUT, 'edges.ndjson'), [...res.edges].map(([from, tos]) => JSON.stringify({ from, to: [...tos] })).join('\n') + '\n');
  // 重要度（判例 × 今の条）を法令ごとのファイルに
  const imp = importanceByLaw(res, articles);
  const gold = opt('--gold') ? JSON.parse(fs.readFileSync(opt('--gold'), 'utf8')) : null;
  if (gold) summary.goldCitation = evalGold(res, articles, gold);   // 引用の数だけの並び
  const opusMax = parseInt(opt('--opus', '0'), 10) || 0;
  if (opusMax === 0 && opt('--upload-prefix')) {
    // Opus を呼ばずに書き直すときも、前に Opus が選んだ結果（R2 の控え）は当てる（控えを使うだけ・費用 0・書かない）
    if (!r2) { const { R2 } = require('../update/lib/r2.cjs'); r2 = new R2(); }
    const noCall = { opus: async () => { throw new Error('呼ばない'); }, article: async () => null };
    summary.opus = await opusReview(res, articles, imp, { r2, api: noCall, maxArticles: 0, usdCap: 0, gold });
  }
  if (opusMax > 0) {
    if (process.env.HANREI_IMPORTANCE_WRITE !== '1') throw new Error('Opus の見直し（有料・R2 に控えを書く）は HANREI_IMPORTANCE_WRITE=1 のときだけ');
    if (!r2) { const { R2 } = require('../update/lib/r2.cjs'); r2 = new R2(); }
    const J = require('../lineage/lib/llm_jobs.cjs');
    const api = J.makeApi({ url: process.env.JUDGE_URL, key: process.env.JUDGE_KEY });
    const usdCap = Number(opt('--opus-usd', '10'));
    if (!Number.isFinite(usdCap) || usdCap < 0) throw new Error(`--opus-usd は 0 以上の数: ${opt('--opus-usd')}`);
    summary.opus = await opusReview(res, articles, imp, { r2, api, maxArticles: opusMax, usdCap, refresh: flag('--opus-refresh'), gold });
  }
  const hist = {};
  for (const law of imp.values()) for (const [art, m] of Object.entries(law)) if (art !== '__top') for (const v of Object.values(m)) hist[v[0]] = (hist[v[0]] || 0) + 1;
  summary.importance = { laws: imp.size, histogram: hist };
  const IMP = path.join(OUT, 'importance');
  fs.mkdirSync(IMP, { recursive: true });
  for (const [lawId, law] of imp) fs.writeFileSync(path.join(IMP, `${lawId}.json`), JSON.stringify(law));
  if (gold) summary.gold = evalGold(res, articles, gold, imp);   // Opus の見直しの後（見直していなければ引用の数だけと同じ）
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
  fs.writeFileSync(path.join(OUT, 'report.md'), report(summary));
  // --upload-prefix P: R2 の P/ に書く（新しい置き場だけ。本番が読む hanrei_v1・hanrei_v2 には書かない）
  const up = opt('--upload-prefix');
  if (up) {
    if (!/^hanrei_importance_v\d+$/.test(up)) throw new Error(`書く先は hanrei_importance_v{N} だけ: ${up}`);
    if (process.env.HANREI_IMPORTANCE_WRITE !== '1') throw new Error('R2 に書くのは HANREI_IMPORTANCE_WRITE=1 のときだけ（Actions を main から手で流したとき）');
    // Opus の控えを読めなかった法令があれば書かない（前に選んだ基本判例が抜けた並びで本番を上書きしないため）
    if (summary.opus && summary.opus.skippedUnreadable > 0) throw new Error(`Opus の控えを読めなかった条が ${summary.opus.skippedUnreadable} あるので書かない（R2 を確かめて流し直す）`);
    if (!r2) { const { R2 } = require('../update/lib/r2.cjs'); r2 = new R2(); }
    summary.top = await attachTopItems(imp, r2);
    const entries = [...imp];
    // 書き直す前に、今ある置き場の中身を全部 update_state/hanrei_importance_backup/{日時}/ に退避する（戻すときはそこから書き戻す）。
    // index.json は全部の法令を書き終えてから書く（途中で落ちたら index.json の builtAt が古いままなので分かる）
    const existing = (await r2.list(`${up}/`)).map((o) => o.key);
    if (existing.length) {
      const bk = `update_state/hanrei_importance_backup/${summary.builtAt.replace(/[:.]/g, '-')}`;
      await r2.constructor.pmap(existing, 8, async (k) => { const j = await r2.getJson(k); if (j != null) await r2.put(`${bk}/${k}`, JSON.stringify(j)); });
      console.log(`今ある ${existing.length} 件を ${bk}/ に退避した`);
    }
    await r2.constructor.pmap(entries, 8, async ([lawId, law]) => { await r2.put(`${up}/${lawId}.json`, JSON.stringify(law)); });
    // 今回の結果に無い法令のファイル（前回だけにあったもの）は消さずに残す（並べ替えに使われるだけで害はない。index.json に今回の法令の数を書く）
    await r2.put(`${up}/index.json`, JSON.stringify({ builtAt: summary.builtAt, laws: imp.size, histogram: hist, counts: res.counts }));
    console.log(`R2 ${up}/ に ${entries.length} 法令を書いた`);
  }
  console.log(JSON.stringify(res.counts));
  console.log(`書いた: ${OUT}`);
}

function report(s) {
  const c = s.counts;
  const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : '-');
  const L = [];
  L.push('# 判例の引用関係（試し・読むだけ）', '');
  L.push(`- 判例 ${c.cases} 件・判例集の巻号頁のある判例 ${c.withHanreishu}（${pct(c.withHanreishu, c.cases)}）`);
  L.push(`- 先例を引いている判例 ${c.citingCases}・拾った引用 ${c.cites}`);
  L.push(`- 判例に突き合わせできた ${c.resolved}（${pct(c.resolved, c.cites)}。巻号頁 ${c.how.reporter}・事件番号 ${c.how.caseNo}・日付 ${c.how.date}・巻号頁だけ ${c.how.bare || 0}）・巻号頁だけで収録外 ${c.bareUnresolved || 0}・同日で絞れない ${c.ambiguous}・収録外か読めない ${c.unresolved}・自分自身 ${c.self}・同じ事件 ${c.sameCase}`);
  L.push(`- 引用の組（判決→判決・重複なし）${c.edges}・1 回以上引かれた判例 ${c.citedCases}`);
  if (s.importance) L.push(`- 重要度（判例 × 条）の段の分布: ${Object.entries(s.importance.histogram).sort((a, b) => b[0] - a[0]).map(([k, v]) => `${k}: ${v}`).join('・')}`);
  L.push('');
  L.push('## 全体で多く引かれた判例（上位 20）', '', '| 回 | 裁判所 | 日付 | 事件番号 | 判例集 |', '|---|---|---|---|---|');
  for (const t of s.top.slice(0, 20)) L.push(`| ${t.n} | ${t.court || ''} | ${t.date || ''} | ${t.caseNo || ''} | ${t.hanreishu || ''} |`);
  for (const sm of s.samples) {
    L.push('', `## ${sm.label}（載っている判例 ${sm.total}）`, '', '| 段 | 同じ条から | 全体 | 裁判所 | 日付 | 事件番号 | 判例集 |', '|---|---|---|---|---|---|---|');
    for (const r of sm.rows) L.push(`| ${r.level} | ${r.inArt} | ${r.all} | ${r.court} | ${r.date} | ${r.caseNo} | ${r.hanreishu} |`);
  }
  if (s.gold) {
    const g = s.gold;
    if (s.opus) L.push('', `Opus の見直し: 対象 ${s.opus.articles} 条・呼んだ ${s.opus.called}・控えを使った ${s.opus.cached}・費用 $${s.opus.usd}${s.opus.stopped ? '（上限で止めた）' : ''}`);
    L.push('', '## 正解（条ごとの基本判例）での採点', '', `正解 ${g.gold} 件・その条に紐付きあり ${g.linked}・紐付いていない ${g.notLinked}・収録に見つからない ${g.notFound}`, '',
      '| 並び | 上位 5 件に入った割合 | 上位 10 件 | MRR |', '|---|---|---|---|',
      ...(s.goldCitation ? [`| 引用の数だけ | ${s.goldCitation.importance.recall5} | ${s.goldCitation.importance.recall10} | ${s.goldCitation.importance.mrr} |`] : []),
      `| 重要度${s.opus ? '（Opus の見直し込み）' : ''} | ${g.importance.recall5} | ${g.importance.recall10} | ${g.importance.mrr} |`, `| 今の並び（裁判所の格 → 新しい順） | ${g.current.recall5} | ${g.current.recall10} | ${g.current.mrr} |`,
      '', '| 条 | 判例 | 日付 | 状態 | 段 | 同じ条から | 全体 | 重要度の順位 | 今の順位 | 条の判例数 |', '|---|---|---|---|---|---|---|---|---|---|');
    for (const r of g.rows) L.push(`| ${r.label} | ${r.name} | ${r.date} | ${r.status} | ${r.level || ''} | ${r.inArt ?? ''} | ${r.all ?? ''} | ${r.impRank || ''} | ${r.baseRank || ''} | ${r.total} |`);
  }
  L.push('', '## 突き合わせできなかった引用（見本）', '');
  for (const u of s.unresolvedSamples) L.push(`- ${u}`);
  return L.join('\n') + '\n';
}

module.exports = { norm, num, extractCites, reporterKeysOf, caseNoKeysOf, courtFull, createAnalyzer, analyze, rankForArticle, scoreOf, levelOf, importanceByLaw, evalGold, opusCandidates, opusReview, attachTopItems };

if (require.main === module) main().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });

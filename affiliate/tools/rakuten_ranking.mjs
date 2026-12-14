// 楽天市場の週間ランキングを読み取って、Markdownの表にまとめる道具。
// 使い方（Mac）：
//   1) Chromeを「読み取り用」に開く（README の手順1）
//   2) node rakuten_ranking.mjs 出力先フォルダ
// 楽天のページを1つ開くごとに数秒待ちます（楽天に負担をかけないため）。

import fs from 'node:fs';
import path from 'node:path';

const OUTDIR = process.argv[2] || '.';
const TOP = 15;
const PORT = 9333;

// 読み取るジャンル（名前 = 楽天のジャンル番号）
const GENRES = {
  防災関連グッズ: 111519,
  防災セット: 111523,
  保存水: 501129,
  非常食: 501122,
  懐中電灯: 508514,
  防災ラジオ: 501141,
  簡易毛布寝袋: 401655,
  火災ガス警報器: 501165,
  モバイルバッテリー: 564277,
  ソーラーチャージャー: 509437,
  ポータブル電源: 569423,
  乾電池: 212634,
  カセットコンロ: 301609,
  ライトランタン: 201894,
  ヘッドライト: 201896,
  寝袋: 302379,
  アウトドアストーブ: 302414,
  キャンプバーナー: 565799,
  タイヤチェーン: 210013,
  スノーショベル: 564855,
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = list.find(t => t.type === 'page');
if (!page) throw new Error('Chromeのタブが見つかりません。READMEの手順1をやり直してください。');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

const EXTRACT = `(() => {
  const out = [];
  [...document.querySelectorAll('.rnkRanking_itemName a')].forEach((a, i) => {
    const box = a.closest('.rnkRanking_upperbox');
    let wrap = box; for (let k = 0; k < 4 && wrap && !/円/.test(wrap.innerText); k++) wrap = wrap.parentElement;
    const on = box ? box.querySelectorAll('.rnkRanking_starON').length : 0;
    const half = box ? box.querySelectorAll('[class*=starHALF]').length : 0;
    const rv = box ? (box.innerText.match(/レビュー\\(([\\d,]+)件\\)/) || [])[1] : null;
    out.push({ rank: i + 1, name: a.innerText.trim(), url: a.href,
      reviews: rv ? Number(rv.replace(/,/g, '')) : 0, stars: on + half * 0.5,
      shop: box && box.querySelector('.rnkRanking_shop') ? box.querySelector('.rnkRanking_shop').innerText.trim() : '',
      price: wrap ? ((wrap.innerText.match(/([\\d,]+円～?)/) || [])[1] || '') : '' });
  });
  return { title: document.title, period: (document.body.innerText.match(/集計日：[^）)]+/) || [''])[0], items: out };
})()`;

const clean = s => s.replace(/【[^】]*】|＼[^／]*／|★[^★]*★|「[^」]*」|[|｜]/g, '').replace(/\s+/g, ' ').trim().slice(0, 45);
const result = {};
const md = [];
const today = new Date().toISOString().slice(0, 10);
let period = '';
for (const [name, gid] of Object.entries(GENRES)) {
  await send('Page.navigate', { url: `https://ranking.rakuten.co.jp/weekly/${gid}/` });
  await sleep(6000);
  const r = await send('Runtime.evaluate', { expression: EXTRACT, returnByValue: true });
  const v = r.result?.result?.value || { items: [] };
  v.items = v.items.slice(0, TOP);
  result[name] = { genreId: gid, ...v };
  period = period || v.period;
  console.log(`${name}: ${v.items.length}件`);
  md.push(`\n### ${name}（ジャンル番号 ${gid}）\n\n| 順位 | 商品 | レビュー数 | 星 | 値段 | お店 |\n|---|---|---|---|---|---|`);
  for (const i of v.items) md.push(`| ${i.rank} | [${clean(i.name)}](${i.url}) | ${i.reviews.toLocaleString()} | ${i.stars || '-'} | ${i.price} | ${i.shop.replace(/[|｜]/g, '')} |`);
  await sleep(2500);
}
ws.close();
fs.mkdirSync(OUTDIR, { recursive: true });
fs.writeFileSync(path.join(OUTDIR, `${today}_楽天週間ランキング.json`), JSON.stringify(result, null, 1));
fs.writeFileSync(path.join(OUTDIR, `${today}_楽天週間ランキング.md`),
  `# 楽天 週間ランキングの読み取り結果（${today}）\n\n- ${period}\n- 各ジャンルの上位${TOP}位\n- 売れた個数とアクセス数は楽天が公開していないため、順位・レビュー数・星で判断する\n` + md.join('\n') + '\n');
console.log('保存しました:', OUTDIR);

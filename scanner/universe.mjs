// Index member lists (S&P 500, Nasdaq 100, S&P MidCap 400) from Wikipedia.
// Falls back to the list saved by the previous run, then to a public S&P 500 CSV.

import fs from 'node:fs';

const UA = 'CandleDesk-scanner/1.0 (GitHub Actions; personal paper-trading tool)';
const PAGES = [
  { idx: 'S&P 500', page: 'List_of_S&P_500_companies', min: 450 },
  { idx: 'Nasdaq 100', page: ['Nasdaq-100', 'List_of_Nasdaq-100_companies'], min: 90 },
  { idx: 'S&P 400', page: 'List_of_S&P_400_companies', min: 350 },
];
const SP500_CSV = 'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv';

const decode = s => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
const cleanSym = s => s.toUpperCase().replace(/\s/g, '').replace(/[^A-Z0-9.\-]/g, '');

// Finds the biggest table with a ticker column and returns [{sym, name, sector}]
export function parseTable(html) {
  let best = [];
  for (const tm of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [...tm[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(r => [...r[0].matchAll(/<t([hd])(?=[\s>])[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => ({ th: c[1].toLowerCase() === 'h', text: decode(c[2]) })));
    const hi = rows.findIndex(r => r.length > 1 && r.every(c => c.th));
    if (hi < 0) continue;
    const head = rows[hi].map(c => c.text.toLowerCase());
    const iSym = head.findIndex(h => /^(symbol|ticker)/.test(h));
    const iName = head.findIndex(h => /security|company/.test(h));
    const iSec = head.findIndex(h => /gics sector|^sector/.test(h));
    if (iSym < 0) continue;
    const out = [];
    for (const r of rows.slice(hi + 1)) {
      if (r.length < head.length - 1) continue;
      const sym = cleanSym(r[iSym]?.text || '');
      if (!/^[A-Z][A-Z0-9.\-]{0,6}$/.test(sym)) continue;
      out.push({ sym, name: iName >= 0 ? r[iName]?.text || '' : '', sector: iSec >= 0 ? r[iSec]?.text || '' : '' });
    }
    if (out.length > best.length) best = out;
  }
  return best;
}

export function parseCsv500(text) {
  const lines = text.trim().split(/\r?\n/).slice(1);
  return lines.map(l => {
    const cols = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
    return { sym: cleanSym(cols[0]), name: cols[1], sector: cols[2] };
  }).filter(x => x.sym);
}

async function get(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

// prev: { date, list:[{sym,name,sector,idx:[...]}] } from the last run, or null
export async function loadUniverse(prev, log) {
  const by = new Map();
  const add = (x, idx) => {
    const o = by.get(x.sym) || { sym: x.sym, name: x.name, sector: x.sector, idx: [] };
    if (!o.name && x.name) o.name = x.name;
    if (!o.sector && x.sector) o.sector = x.sector;
    if (!o.idx.includes(idx)) o.idx.push(idx);
    by.set(x.sym, o);
  };
  const problems = [];
  for (const p of PAGES) {
    let list = [];
    let html = '';
    for (const page of [].concat(p.page)) {
      if (list.length >= p.min) break;
      try { html = await get('https://en.wikipedia.org/api/rest_v1/page/html/' + encodeURIComponent(page)); list = parseTable(html); }
      catch (e) { problems.push(`${p.idx} (${page}): ${e.message}`); }
    }
    if (list.length < p.min && p.idx === 'Nasdaq 100') {
      try {
        const j = JSON.parse(await get('https://api.nasdaq.com/api/quote/list-type/nasdaq100', { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' }));
        const rows = j?.data?.data?.rows || [];
        const alt = rows.map(r => ({ sym: cleanSym(String(r.symbol || '').replace('/', '.')), name: decode(String(r.companyName || '')), sector: '' })).filter(x => x.sym);
        if (alt.length >= p.min) { list = alt; html = ''; log(`Nasdaq 100 list from nasdaq.com (${alt.length})`); }
        else problems.push(`Nasdaq 100 from nasdaq.com: ${alt.length} names`);
      } catch (e) { problems.push('Nasdaq 100 from nasdaq.com: ' + e.message); }
    }
    if (list.length < p.min && p.idx === 'S&P 500') {
      try { const alt = parseCsv500(await get(SP500_CSV)); if (alt.length >= p.min) { list = alt; log(`S&P 500 list from the backup CSV (${alt.length})`); } } catch (e) { problems.push('S&P 500 backup: ' + e.message); }
    }
    if (list.length < p.min && html) {
      // help diagnose a changed page layout: the first header row of each big table
      const heads = [...html.matchAll(/<table[\s\S]*?<\/table>/gi)].filter(t => (t[0].match(/<tr/gi) || []).length > 20)
        .map(t => decode((t[0].match(/<tr[\s\S]*?<\/tr>/i) || [''])[0]).slice(0, 80));
      problems.push(`${p.idx} page: ${html.length} chars, big tables: ${heads.join(' | ') || 'none'}`);
    }
    if (list.length < p.min && p.idx === 'Nasdaq 100') {
      const builtIn = fs.readFileSync(new URL('./nasdaq100.txt', import.meta.url), 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      const old = (prev?.list || []).filter(x => x.idx.includes(p.idx));
      if (old.length >= p.min) { list = old; problems.push(`${p.idx}: using the list saved by an earlier scan (${old.length})`); }
      else { list = builtIn.map(sym => ({ sym, name: '', sector: '' })); problems.push(`${p.idx}: no online source worked, using the built-in list (${list.length}, may be out of date)`); }
    }
    if (list.length < p.min) {
      const old = (prev?.list || []).filter(x => x.idx.includes(p.idx));
      problems.push(`${p.idx}: got ${list.length} names, using the previous list (${old.length})`);
      list = old;
    }
    for (const x of list) add(x, p.idx);
    log(`${p.idx}: ${list.length}`);
  }
  return { list: [...by.values()].sort((a, b) => a.sym.localeCompare(b.sym)), problems };
}

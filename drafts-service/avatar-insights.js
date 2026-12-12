'use strict';
// What the office assistant NOTICES: remarks worked out from the snapshot and the review inbox, in code — never by a model. The avatar (Matrix) only decides
// which of them to say, when, and in what tone for the person in front of it. Every figure in a remark is computed here.
//
//   forPerson(...)  what is worth knowing when the person opens the assistant (their rejected / waiting drafts, a quiet stretch, overdue customers, stock running out)
//   forRecord(...)  what a transaction they just described means against the books (price against the last one, stock, the party's balance, a likely duplicate)
//   background()    how the office's data hangs together, for the avatar's model (what a deal moves, which way a balance points)
//
// A remark is {level: 'warn' | 'info', topic, text}; `text` is one spoken sentence in Egyptian Arabic. Scopes are respected: nobody hears about what they may not ask.

const Q = require('./query-engine');

const fmtN = n => Math.round(+n || 0).toLocaleString('en-US');
const num = v => (Number.isFinite(+v) ? +v : 0);
const kg = (qty, unit) => num(qty) * (/طن|ton/i.test(String(unit || '')) ? 1000 : 1);
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : 0);
const iso = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const byDateDesc = (a, b) => String(b.date).localeCompare(String(a.date));
const same = (a, b) => Q.norm(a) === Q.norm(b);
const TYPE_AR = { purchase: 'شراء', sale: 'بيع', expense: 'مصروف', collection: 'تحصيل', supplierPay: 'دفعة لمورد' };

const dealsOf = (snap, kind, material) => ((snap && snap.deals) || []).filter(d => d.kind === kind && (!material || Q.nameMatch(d.material, material)) && num(d.price) > 0).sort(byDateDesc);
const balanceOf = (snap, side, party) => (((snap && snap.balances && snap.balances[side]) || []).find(b => Q.nameMatch(b.name, party)) || null);
const stockOf = (snap, material) => ((snap && snap.inventory) || []).find(r => Q.nameMatch(r.material, material)) || null;

// The names the office knows that look like what was said: an exact hit, or the near ones to offer.
function matchName(list, said) {
  const names = (list || []).map(x => (typeof x === 'string' ? x : x && x.name)).filter(Boolean);
  const exact = names.find(n => same(n, said));
  if (exact) return { exact, near: [] };
  const near = names.filter(n => Q.nameMatch(n, said));
  return { exact: near.length === 1 ? near[0] : null, near: near.length > 1 ? near.slice(0, 5) : [] };
}

function forRecord(rec, { snap, allowed, drafts, reference, today }) {
  const out = [], f = rec.fields || {}, say = (level, topic, text) => out.push({ level, topic, text });
  const can = s => allowed.has(s), data = snap || {};
  const deal = rec.type === 'purchase' || rec.type === 'sale';
  // names against the office's own lists
  if (reference) {
    const partyList = rec.type === 'purchase' || rec.type === 'supplierPay' ? reference.suppliers : rec.type === 'sale' || rec.type === 'collection' ? reference.customers : null;
    if (partyList && f.party) {
      const m = matchName(partyList, f.party);
      if (!m.exact && m.near.length) say('warn', 'name', `الاسم «${f.party}» قريب من أكتر من اسم عندنا: ${m.near.join('، ')}. قصدك مين؟`);
      else if (!m.exact) say('warn', 'name', `«${f.party}» مش في قايمة ${rec.type === 'purchase' || rec.type === 'supplierPay' ? 'الموردين' : 'العملاء'} عندنا، هيتسجّل اسم جديد.`);
    }
    if (deal && f.material && !matchName(reference.materials, f.material).exact) say('warn', 'name', `الخامة «${f.material}» مش في قايمة الخامات عندنا، هتتسجّل خامة جديدة.`);
  }
  // the date
  if (iso(f.date) && today) {
    const d = daysBetween(f.date, today);
    if (d < 0) say('warn', 'date', `التاريخ ${Q.dayLabel(f.date)} لسه ما جاش.`);
    else if (d > 14) say('info', 'date', `الحركة دي بتاريخ ${Q.dayLabel(f.date)}، يعني من ${d} يوم.`);
  }
  // a likely duplicate among what this person already sent
  const dup = (drafts || []).find(d => d.status !== 'rejected' && d.type === rec.type && d.fields && same(d.fields.party || '', f.party || '') && same(d.fields.material || '', f.material || '') &&
    num(d.fields.qty) === num(f.qty) && num(d.fields.amount) === num(f.amount) && num(d.fields.price) === num(f.price) && (d.fields.date || '') === (f.date || ''));
  if (dup) say('warn', 'duplicate', `بعتّ قبل كده ${TYPE_AR[rec.type]} بنفس البيانات بتاريخ ${Q.dayLabel(dup.fields.date)} (${dup.status === 'pending' ? 'لسه في المراجعة' : 'اتعتمدت'}). دي حركة تانية ولا نفسها؟`);

  if (deal && f.material && num(f.price) > 0 && can('deals')) {
    const lastSame = dealsOf(data, rec.type, f.material)[0];
    if (lastSame) {
      const p = pct(num(f.price), num(lastSame.price));
      if (Math.abs(p) >= 3) say(Math.abs(p) >= 15 ? 'warn' : 'info', 'price', `آخر ${TYPE_AR[rec.type]} ${f.material} كان بسعر ${fmtN(lastSame.price)} (${Q.dayLabel(lastSame.date)}${lastSame.party ? '، ' + lastSame.party : ''})، يعني السعر ده ${p > 0 ? 'أعلى' : 'أقل'} ${Math.abs(p)}%.`);
      else say('info', 'price', `السعر زي آخر ${TYPE_AR[rec.type]} ${f.material} تقريباً (${fmtN(lastSame.price)}).`);
    } else say('info', 'price', `دي أول ${TYPE_AR[rec.type]} ${f.material} في البيانات اللي عندي.`);
    if (rec.type === 'sale') {
      const cost = dealsOf(data, 'purchase', f.material)[0];
      if (cost) {
        const m = pct(num(f.price), num(cost.price));
        if (m < 0) say('warn', 'margin', `السعر ده أقل من آخر سعر شراء لـ${f.material} (${fmtN(cost.price)}): بيع بخسارة ${Math.abs(m)}%.`);
        else say('info', 'margin', `آخر سعر شراء لـ${f.material} كان ${fmtN(cost.price)}، يعني هامش ${m}%.`);
      }
    }
  }
  if (rec.type === 'sale' && f.material && num(f.qty) > 0 && can('inventory') && snap) {
    const st = stockOf(data, f.material), want = kg(f.qty, f.unit);
    if (!st) say('warn', 'stock', `مفيش مخزون مسجّل من ${f.material} في آخر بيانات المكتب.`);
    else if (kg(st.stock, st.unit) < want) say('warn', 'stock', `المخزون المسجّل من ${f.material} ${fmtN(st.stock)} ${st.unit || 'كجم'}، أقل من الكمية دي.`);
    else say('info', 'stock', `بعد البيع ده هيفضل من ${f.material} حوالي ${fmtN(kg(st.stock, st.unit) - want)} كيلو.`);
  }
  if (f.party && can('money') && snap) {
    const custSide = rec.type === 'sale' || rec.type === 'collection';
    if (rec.type !== 'expense') {
      const b = balanceOf(data, custSide ? 'customers' : 'suppliers', f.party), bal = b ? Math.round(num(b.balance)) : 0;
      if (custSide) {
        if (b && num(b.overdue) > 0.5) say('warn', 'balance', `${b.name} عليه ${fmtN(bal)} جنيه، منهم ${fmtN(b.overdue)} متأخرين عن ميعاد السداد${iso(b.oldest) && today ? ' (أقدم فاتورة من ' + daysBetween(b.oldest, today) + ' يوم)' : ''}.`);
        else if (bal > 0) say('info', 'balance', `${b.name} عليه دلوقتي ${fmtN(bal)} جنيه.`);
        if (rec.type === 'collection' && num(f.amount) > 0) {
          if (!b || bal <= 0) say('warn', 'balance', `${f.party} مفيش عليه رصيد مسجّل عندنا، التحصيل ده هيبقى مقدّم.`);
          else if (num(f.amount) > bal + 0.5) say('warn', 'balance', `المبلغ أكبر من اللي عليه بـ${fmtN(num(f.amount) - bal)} جنيه.`);
          else say('info', 'balance', `بعد التحصيل ده هيفضل عليه ${fmtN(bal - num(f.amount))} جنيه.`);
        }
        if (rec.type === 'sale' && num(f.qty) > 0 && num(f.price) > 0) {
          const unpaid = num(f.qty) * num(f.price) - num(f.paid);
          if (unpaid > 0.5 && bal > 0) say('info', 'balance', `بالبيع ده الآجل عليه هيبقى ${fmtN(bal + unpaid)} جنيه.`);
        }
      } else {
        if (bal > 0) say('info', 'balance', `لـ${b.name} علينا دلوقتي ${fmtN(bal)} جنيه${num(b.overdue) > 0.5 ? '، منهم ' + fmtN(b.overdue) + ' عدّى ميعادهم' : ''}.`);
        if (rec.type === 'supplierPay' && num(f.amount) > 0) {
          if (bal <= 0) say('warn', 'balance', `مفيش علينا رصيد مسجّل لـ${f.party}، الدفعة دي هتبقى مقدّم.`);
          else if (num(f.amount) > bal + 0.5) say('warn', 'balance', `المبلغ أكبر من اللي علينا له بـ${fmtN(num(f.amount) - bal)} جنيه.`);
          else say('info', 'balance', `بعد الدفعة دي هيفضل له علينا ${fmtN(bal - num(f.amount))} جنيه.`);
        }
      }
    }
  }
  if (rec.type === 'expense' && num(f.amount) > 0 && f.cat && can('expenses') && today) {
    const from = new Date(Date.parse(today + 'T00:00:00Z') - 60 * 864e5).toISOString().slice(0, 10);
    const prev = ((data.expenses) || []).filter(e => same(e.cat, f.cat) && e.date >= from && num(e.amount) > 0);
    if (prev.length >= 2) {
      const avg = prev.reduce((a, e) => a + num(e.amount), 0) / prev.length;
      if (num(f.amount) > avg * 1.5) say('warn', 'expense', `متوسط مصروف «${f.cat}» في آخر شهرين ${fmtN(avg)} جنيه (${prev.length} مرات)، والمبلغ ده أعلى منه ${pct(num(f.amount), avg)}%.`);
      else say('info', 'expense', `متوسط مصروف «${f.cat}» في آخر شهرين ${fmtN(avg)} جنيه.`);
    }
  }
  return out;
}

function forPerson({ name, drafts, snap, snapAt, allowed, today }) {
  const out = [], say = (level, topic, text) => out.push({ level, topic, text }), can = s => allowed.has(s), rows = drafts || [], data = snap || {};
  const now = Date.now(), t = d => new Date(d.updatedAt || d.createdAt).getTime();
  rows.filter(d => d.status === 'rejected' && now - t(d) < 5 * 864e5).slice(0, 3).forEach(d =>
    say('warn', 'rejected', `الـ${TYPE_AR[d.type] || 'حركة'} اللي بعتّها${d.fields && d.fields.party ? ' (' + d.fields.party + ')' : ''} اترفضت${d.review && d.review.note ? ': ' + d.review.note : ''}.`));
  const waiting = rows.filter(d => d.status === 'pending'), old = waiting.filter(d => now - new Date(d.createdAt).getTime() > 2 * 864e5);
  if (old.length) say('info', 'waiting', `عندك ${old.length === 1 ? 'حركة' : old.length + ' حركات'} في المراجعة من أكتر من يومين ولسه المكتب ما ردّش.`);
  else if (waiting.length) say('info', 'waiting', `عندك ${waiting.length === 1 ? 'حركة واحدة' : waiting.length + ' حركات'} لسه في المراجعة.`);
  const approved = rows.filter(d => d.status === 'approved' && now - t(d) < 3 * 864e5).length;
  if (approved) say('info', 'approved', `${approved === 1 ? 'حركة' : approved + ' حركات'} من اللي بعتّهم اتعتمدوا.`);
  if (rows.length >= 3 && today) {                                    // someone who records regularly and then goes quiet probably has things not told yet
    const last = rows.map(d => new Date(d.createdAt).getTime()).sort((a, b) => b - a)[0];
    const quiet = Math.floor((now - last) / 864e5);
    if (quiet >= 3) say('info', 'quiet', `آخر حركة سجّلتها كانت من ${quiet} أيام. لو فيه حاجات حصلت في الأيام دي ولسه ما اتقالتش، قولّي عليها.`);
  }
  if (!snap) say('info', 'data', 'المكتب لسه ما رفعش بيانات للأسئلة، فمش هقدر أقارن الأرقام.');
  else if (snapAt && now - new Date(snapAt).getTime() > 2 * 864e5) say('info', 'data', `آخر تحديث لبيانات المكتب من ${Math.floor((now - new Date(snapAt).getTime()) / 864e5)} أيام، فالأرصدة والمخزون ممكن يكونوا اتغيّروا.`);
  if (snap && can('money')) {
    const od = Q.runQuery({ entity: 'balances', overdueOnly: true, balanceSide: 'customers', limit: 3, today }, data, allowed);
    if (od.rows && od.rows.length) say('warn', 'overdue', `${od.count === 1 ? 'عميل واحد متأخر' : od.count + ' عملاء متأخرين'} في السداد بإجمالي ${fmtN(od.totalOverdue)} جنيه، أكبرهم ${od.rows.map(r => `${r.party} (${fmtN(r.overdue)}، من ${r.days} يوم)`).join('، ')}.`);
    const ours = Q.runQuery({ entity: 'balances', overdueOnly: true, balanceSide: 'suppliers', limit: 2, today }, data, allowed);
    if (ours.rows && ours.rows.length) say('info', 'overdue', `إحنا متأخرين لـ${ours.rows.map(r => `${r.party} بـ${fmtN(r.overdue)}`).join(' و')}.`);
  }
  if (snap && can('inventory') && can('deals') && today) {             // stock that the recent pace of selling will finish soon
    const from = new Date(Date.parse(today + 'T00:00:00Z') - 14 * 864e5).toISOString().slice(0, 10), sold = new Map();
    (data.deals || []).filter(d => d.kind === 'sale' && d.date >= from).forEach(d => sold.set(Q.norm(d.material), { name: d.material, qty: (sold.get(Q.norm(d.material)) || { qty: 0 }).qty + kg(d.qty, d.unit) }));
    const low = [...sold.values()].map(s => ({ ...s, st: stockOf(data, s.name) })).map(s => ({ ...s, left: s.st ? kg(s.st.stock, s.st.unit) : 0 })).filter(s => s.qty > 0 && s.left < s.qty).sort((a, b) => a.left / a.qty - b.left / b.qty).slice(0, 2);
    low.forEach(s => say('warn', 'stock', `${s.name}: الباقي ${fmtN(s.left)} كيلو، وإحنا بعنا منه ${fmtN(s.qty)} كيلو في آخر أسبوعين، يعني مش هيكفّي بنفس المعدل.`));
  }
  const rank = { warn: 0, info: 1 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]).slice(0, 7);
}

// How the office's data hangs together: read by the avatar's model on every turn, so it reasons like someone who works there.
const background = () => [
  'A plastic raw-materials trading office in Egypt. It buys materials (ABS, PP, HDPE …) from suppliers and sells them to customers, by weight: quantities in kilograms (a ton = 1000 kg), prices per kilogram, money in Egyptian pounds.',
  'Five kinds of transaction: purchase (from a supplier: stock goes up; what was not paid in cash is owed to the supplier), sale (to a customer: stock goes down; what was not paid is owed by the customer), expense (rent, transport, labour …; a transport cost of one deal belongs to that deal as txExpenses, not as a separate expense), collection (cash received from a customer: his balance goes down), supplierPay (cash paid to a supplier: what we owe him goes down).',
  'Balances: a customer balance is what he owes us; a supplier balance is what we owe him. "آجل" / "على الحساب" means nothing was paid now (paid = 0). A balance has an age: the part older than the party\'s credit days is overdue.',
  'Margin of a sale = its price against the last purchase price of the same material. Stock is per material. The same person can be a supplier and a customer (linked).',
  'The field people only DESCRIBE what happened; every record waits in the review inbox until the office approves it, and only then reaches the books. The figures you can read are the office\'s last upload (see asOf): newer transactions may not be in them yet.',
].join(' ');

const QUERY_GUIDE = 'query = {entity, ...}. entity: deals (purchases and sales) | money (collections and supplier payments) | expenses | balances (who owes whom) | inventory (stock per material) | finance (only if allowed) | all ("what happened"). ' +
  'Filters: kinds [purchase|sale|collection|supplierPay|expense], party, material (names from the lists), from / to (yyyy-MM-dd), minAmount, maxAmount. aggregate: list (default) | sum | count | group_party | group_day | group_material. sort: newest (default) | oldest | largest. limit 1-30. ' +
  'balances: balanceSide customers (they owe us) | suppliers (we owe them) | both; party for one account ("حساب فلان"); A person who is both customer and supplier comes back as one row side=unified: balance is the net of the unified account (+ = he owes us), asCustomer/asSupplier are the two parts; give the net first. overdueOnly true for who is late. finance: topic cash | profit | balance_sheet | distribution (amount) | partners | pl (from/to) | closings. ' +
  'One query per question; for two different things call read twice.';

const RECORD_KINDS = [
  { type: 'purchase', label: 'شراء', required: ['party', 'material', 'qty', 'price'], fields: 'party (supplier), material, qty, unit (كيلوجرام default | طن), price (per kg), paid (cash paid now; آجل = 0), color, date, txExpenses [{desc, amount}], location, note, cashHolder (whose cash paid, from the holders list)' },
  { type: 'sale', label: 'بيع', required: ['party', 'material', 'qty', 'price'], fields: 'party (customer), material, qty, unit, price (per kg), paid (cash received now; آجل = 0), color, date, txExpenses [{desc, amount}], note, cashHolder (who received the cash)' },
  { type: 'expense', label: 'مصروف', required: ['amount'], fields: 'cat (one of the expense categories), desc, amount, date, cashHolder (whose cash paid)' },
  { type: 'collection', label: 'تحصيل', required: ['party', 'amount'], fields: 'party (customer), amount, date, note, cashHolder (who received it)' },
  { type: 'supplierPay', label: 'دفعة لمورد', required: ['party', 'amount'], fields: 'party (supplier), amount, date, note, cashHolder (whose cash paid)' },
];

module.exports = { forRecord, forPerson, background, matchName, QUERY_GUIDE, RECORD_KINDS };

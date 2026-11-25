# -*- coding: utf-8 -*-
"""Cash custody (العُهد): who holds the business cash. Headless Chrome on the synthetic ledger.
The rule under test everywhere: holders + unassigned == the till, and custody never changes the till, profit or balances.

    python tests/e2e_custody.py
"""
import datetime as dt
import sys

from playwright.sync_api import sync_playwright

import synthetic_ledger
from _harness import Report, go, load_ledger, open_app, serve, set_field

STATE = '''() => { const c=custody(), k=computedCash(), p=computed();
  return {total:k.cashBalance, net:p.net, rec:k.receivable, pay:k.payable, un:c.unassigned,
          held:Object.fromEntries(c.rows.map(r=>[r.name,r.balance])), sum:c.rows.reduce((a,r)=>a+r.balance,0)+c.unassigned}; }'''
A, N, E = 'شريك ألف', 'شريك باء', 'شريك جيم'


def main():
    rep = Report('e2e_custody')
    ledger = synthetic_ledger.build(dt.date.today())
    for i, p in enumerate(ledger['partners']):
        p['name'] = [A, N, E, 'شريك دال', 'شريك هاء'][i]
    srv = serve()
    with sync_playwright() as pw:
        browser, ctx, page, errors = open_app(pw)
        load_ledger(page, ledger)
        st = lambda: page.evaluate(STATE)
        save = lambda: page.click('#save-btn')
        closed = lambda: page.evaluate('() => DB.modal===null')
        last = lambda lst: page.evaluate('k => DB[k][DB[k].length-1]', lst)

        before = st()
        rep.near('an old file has everything unassigned', before['un'], before['total'])

        go(page, 'balance')
        page.click('#custody-card >> text=اعمل عُهدة لكل شريك')
        ids = page.evaluate('() => Object.fromEntries(DB.holders.map(h=>[h.name,h.id]))')
        a, n = ids[A], ids[N]
        s = st()
        rep.check('a holder per partner, all at zero, till unchanged', len(ids) == len(ledger['partners']) and s['total'] == before['total'] and all(v == 0 for v in s['held'].values()))

        # ── stocktake: the real money counted; the difference stays unassigned ──
        page.click('#custody-card >> text=جرد العُهد')
        page.fill(f'#modal-body [data-count="{a}"]', '26350')
        page.fill(f'#modal-body [data-count="{n}"]', '150000')
        save()
        s = st()
        rep.near('stocktake: first holder', s['held'][A], 26350)
        rep.near('stocktake: second holder', s['held'][N], 150000)
        rep.near('stocktake: the rest is unassigned', s['un'], before['total'] - 176350)
        rep.near('stocktake does not move the till', s['total'], before['total'])

        # ── a purchase: custody is required, expense line paid by someone else ──
        page.evaluate('() => openModal("purchase")')
        set_field(page, 'qty', 10)
        set_field(page, 'price', 100)
        set_field(page, 'paid', 600)
        save()
        rep.check('a new paid purchase without a holder is refused', not closed() and page.evaluate('() => !!DB.form._errors.cashHolder'))
        set_field(page, 'cashHolder', a)
        page.fill('#modal-body input[aria-label="بيان مصروف الصفقة"]', 'نقل')
        page.fill('#modal-body input[aria-label="مبلغ مصروف الصفقة"]', '50')
        page.click('#modal-body >> text="+ إضافة"')
        page.select_option('#modal-body [data-txholder="0"]', str(n))
        page.wait_for_function('() => document.querySelector("#impact-panel").innerText.includes("عُهدة")')
        s0 = st()
        save()
        s = st()
        rep.check('the purchase saved', closed())
        rep.near('paid amount left the chosen holder', s['held'][A], s0['held'][A] - 600)
        rep.near('the expense line left its own holder', s['held'][N], s0['held'][N] - 50)
        rep.near('unassigned untouched', s['un'], s0['un'])
        rep.near('invariant after purchase', s['sum'], s['total'])

        # editing a saved deal and cancelling never changes the saved record
        pid = last('purchases')['id']
        page.evaluate('id => openEditModal("purchase", DB.purchases.find(x=>x.id===id))', pid)
        page.select_option('#modal-body [data-txholder="0"]', str(a))
        page.evaluate('() => closeModal()')
        rep.check('cancelled edit leaves the expense holder as saved', last('purchases')['txExpenses'][0]['holderId'] == n)

        # ── split sale ──
        page.evaluate('() => openModal("sale")')
        set_field(page, 'qty', 1)
        set_field(page, 'price', 1000)
        set_field(page, 'paid', 1000)
        set_field(page, 'cashHolder', 'split')
        page.fill(f'#modal-body [data-split="{a}"]', '300')
        save()
        rep.check('a split that does not add up is refused', not closed())
        page.fill(f'#modal-body [data-split="{n}"]', '700')
        s0 = st()
        save()
        s = st()
        rep.check('split sale saved', closed())
        rep.near('split: first part', s['held'][A], s0['held'][A] + 300)
        rep.near('split: second part', s['held'][N], s0['held'][N] + 700)

        # ── every other money form ──
        for kind, sign in [('expense', -1), ('collection', 1), ('supplierPay', -1), ('traderAdv', -1), ('workerLiq', -1)]:
            s0 = st()
            page.evaluate('t => openModal(t)', kind)
            if kind == 'expense':
                set_field(page, 'desc', 'اختبار')
            if kind in ('traderAdv', 'workerLiq'):
                set_field(page, 'name', 'اختبار')
            set_field(page, 'amount', 100)
            set_field(page, 'cashHolder', a)
            save()
            s = st()
            rep.near(f'{kind}: holder moves by the amount', s['held'][A], s0['held'][A] + sign * 100)
            rep.near(f'{kind}: invariant', s['sum'], s['total'])

        # a returned advance can come back to another holder
        wid = last('workerLiquidity')['id']
        s0 = st()
        page.evaluate('id => openEditModal("workerLiq", {...DB.workerLiquidity.find(x=>x.id===id), returned:true})', wid)
        set_field(page, 'returnHolder', n)
        save()
        s = st()
        rep.near('returned money lands with the chosen holder', s['held'][N], s0['held'][N] + 100)
        rep.near('and does not come back to the first one', s['held'][A], s0['held'][A])
        rep.near('invariant after return', s['sum'], s['total'])

        # partner draw (the 100,000 case): cash and holder drop, profit unchanged
        s0 = st()
        page.evaluate('() => openModal("workerLiq")')
        set_field(page, 'name', A)
        set_field(page, 'amount', 5000)
        set_field(page, 'cashHolder', a)
        set_field(page, 'partnerId', ledger['partners'][0]['id'])
        save()
        s = st()
        rep.near('partner draw leaves the till', s['total'], s0['total'] - 5000)
        rep.near('partner draw leaves the holder', s['held'][A], s0['held'][A] - 5000)
        rep.near('partner draw does not change profit', s['net'], s0['net'])

        # distribution
        s0 = st()
        page.evaluate('() => openModal("distribution")')
        set_field(page, 'amount', 10000)
        save()
        rep.check('a distribution without a source per partner is refused', not closed())
        for p in ledger['partners']:
            sel = page.locator(f'#modal-body [data-distcash="{p["id"]}"]')
            sel.select_option(str(n))
        save()
        s = st()
        paid = sum(b['gross'] - b['drawsAbsorbed'] for b in last('distributions')['breakdown'])
        rep.near('the net of the distribution left the chosen holder', s['held'][N], s0['held'][N] - paid)
        rep.near('invariant after distribution', s['sum'], s['total'])

        # transfer and offset never move the till
        s0 = st()
        page.evaluate('() => openModal("transfer")')
        set_field(page, 'fromId', n)
        set_field(page, 'toId', a)
        set_field(page, 'amount', 1234)
        save()
        s = st()
        rep.near('transfer: from', s['held'][N], s0['held'][N] - 1234)
        rep.near('transfer: to', s['held'][A], s0['held'][A] + 1234)
        rep.near('transfer: till unchanged', s['total'], s0['total'])
        rep.near('transfer: receivables unchanged', s['rec'], s0['rec'])

        # an old record edited without choosing stays unassigned
        s0 = st()
        page.evaluate('() => openEditModal("expense", DB.expenses[0])')
        save()
        rep.check('editing an old record does not force a holder', closed() and st()['held'] == s0['held'])

        # statement, deletion guard, save / reload
        go(page, 'balance')
        page.click('#custody-card >> text=كشف حركة >> nth=0')
        rep.check('the statement lists the movements', 'كشف حركة عُهدة' in page.inner_text('#custody-card') and 'تحويل من' in page.inner_text('#custody-card'))
        page.evaluate('id => deleteHolder(id)', a)
        rep.check('a holder with movements cannot be deleted', page.evaluate('id => !!holderById(id)', a))
        s0 = st()
        ok = page.evaluate('() => loadJsonText(JSON.stringify(buildPayload()), "again")')
        s = st()
        rep.check('save and reload keeps every custody balance', ok and s['held'] == s0['held'] and s['un'] == s0['un'])

        # draft from the field naming the holder
        form = page.evaluate('n => _draftToForm({type:"expense",fields:{amount:5,desc:"x",cashHolder:n}}).form.cashHolder', N)
        rep.check('a field draft fills the holder by name', form == n)
        rep.check('finance block carries custody', page.evaluate('() => buildFinanceBlock().custody.holders.length') == len(ids))
        for view in ('balance', 'purchases', 'sales', 'accounts', 'expenses', 'followup', 'distribution'):
            go(page, view)
        rep.check('no script errors', not errors, errors[:3])

        browser.close()
        browser, ctx, page, errors = open_app(pw, width=390, height=800, mobile=True)
        load_ledger(page, ledger)
        page.evaluate('() => { createPartnerHolders(); DB.view="balance"; render(); }')
        rep.check('the custody card fits a phone', page.evaluate('() => document.documentElement.scrollWidth <= window.innerWidth + 1'))
        browser.close()
    srv.shutdown()
    return rep.done()


if __name__ == '__main__':
    sys.exit(main())

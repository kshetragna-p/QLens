"""Clicks every visible action of the QLens frontend against the running server and PostgreSQL.

Optional. Needs Python 3.10+ and Playwright (pip install playwright, then playwright install chromium),
`npm run dev` running, and the small PostgreSQL dataset loaded. It was written for a setup where
MongoDB is NOT running, to test the disconnected paths: with MongoDB up, the checks marked
"MongoDB down" fail by design.

It changes the database it runs against the way a user would: it creates and drops QLens
indexes, clears the query history, runs Demo Lab experiment 1 and saves and deletes a query.
So it refuses to run unless the server uses a separate PostgreSQL database named qlens_e2e:

    $env:POSTGRES_DB='qlens_e2e'; npm run db:seed small postgres     (PowerShell; creates it)
    $env:POSTGRES_DB='qlens_e2e'; npm run dev
    python e2e/ui_check.py

On macOS or Linux write POSTGRES_DB=qlens_e2e in front of each npm command instead.
--allow-working-database runs it against any database, yours included."""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = 'http://127.0.0.1:5173/'
results = []

def check(name, condition, detail=''):
    results.append((name, bool(condition), detail))
    print(('PASS ' if condition else 'FAIL ') + name + (f' -- {detail}' if detail and not condition else ''), flush=True)

def api(method, path, body=None):
    req = urllib.request.Request('http://127.0.0.1:4000/api' + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json'})
    try:
        r = urllib.request.urlopen(req); raw = r.read(); return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        return json.load(e)

def drop_qlens_indexes():
    for i in api('GET', '/indexes/postgres')['indexes']:
        if i['createdByQLens']:
            prep = api('POST', '/indexes/postgres/prepare', {'action': 'drop', 'target': i['target'], 'indexName': i['name']})
            api('POST', '/indexes/postgres/apply', {'confirmationToken': prep['confirmationToken']})

E2E_DATABASE = 'qlens_e2e'
serving = (api('GET', '/health') or {}).get('databases', {}).get('postgres', {}).get('database')
if serving != E2E_DATABASE and '--allow-working-database' not in sys.argv:
    sys.exit(f"The server uses the PostgreSQL database {serving!r}, not {E2E_DATABASE!r}. This check deletes indexes, "
             "history and benchmarks, so it does not run there. See the instructions at the top of this file.")

drop_qlens_indexes()
api('DELETE', '/history')
api('DELETE', '/benchmarks?tag=lab:pg-index-scan:')
for saved in api('GET', '/saved-queries') or []:
    if saved['name'].startswith('ui check'):
        api('DELETE', f"/saved-queries/{saved['id']}")
import os
os.makedirs('e2e/screenshots', exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, permissions=['clipboard-read', 'clipboard-write'])
    pg = ctx.new_page(); errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    pg.goto(BASE); pg.locator('.monaco-editor').first.wait_for(timeout=60000); pg.wait_for_timeout(800)
    clip = lambda: pg.evaluate('navigator.clipboard.readText()')
    editor = pg.locator('.monaco-editor').first

    def set_query(text):
        editor.click(); pg.keyboard.press('Control+A'); pg.keyboard.press('Delete'); pg.keyboard.insert_text(text); pg.wait_for_timeout(200)

    # ---- Shell
    check('opens in the workspace', pg.locator('h1').inner_text() == 'Query Workspace')
    for i, name in enumerate(['Overview', 'Query Workspace', 'Execution Plans', 'Index Advisor', 'Benchmarks', 'Monitoring', 'Schema Explorer', 'Query History', 'Demo Lab', 'Settings']):
        pg.get_by_role('link', name=name).click(); pg.wait_for_timeout(250)
        check(f'nav link {name}', pg.locator('h1').inner_text() == name)
    pg.keyboard.press('Alt+0'); pg.wait_for_timeout(300)
    check('Alt+0 opens the tenth section', pg.locator('h1').inner_text() == 'Settings')
    pg.keyboard.press('Alt+2'); pg.wait_for_timeout(300)
    check('Alt+2 opens the workspace', pg.locator('h1').inner_text() == 'Query Workspace')
    pg.get_by_role('button', name='Keyboard shortcuts').click(); pg.wait_for_timeout(200)
    check('shortcuts dialog opens', pg.locator('dialog[open]').count() == 1)
    pg.locator('dialog[open]').get_by_role('button', name='Close').click(); pg.wait_for_timeout(200)
    check('shortcuts dialog closes', pg.locator('dialog[open]').count() == 0)
    pg.locator('h1').click(); pg.keyboard.press('?'); pg.wait_for_timeout(200)
    check('? opens shortcuts', pg.locator('dialog[open]').count() == 1)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
    check('Esc closes shortcuts', pg.locator('dialog[open]').count() == 0)

    # ---- Workspace: run, format, copy, limit
    set_query('select id, status from orders where customer_id = 42 order by id')
    pg.get_by_role('button', name='Run', exact=True).click()
    pg.get_by_text('30 rows in').wait_for(timeout=15000)
    check('Run shows rows', pg.get_by_role('tab', name=re.compile('Results')).inner_text().strip().endswith('30'))
    pg.get_by_role('button', name='Format the query').click(); pg.wait_for_timeout(300)
    check('Format button formats SQL', 'SELECT' in editor.inner_text() and 'FROM' in editor.inner_text())
    set_query('select   1 as one')
    editor.click(); pg.keyboard.press('Shift+Alt+F'); pg.wait_for_timeout(300)
    check('Shift+Alt+F formats', 'SELECT' in editor.inner_text())
    pg.get_by_role('button', name='Copy the query').click(); pg.wait_for_timeout(200)
    check('Copy the query', 'SELECT' in clip())
    set_query('select id from orders order by id')
    pg.get_by_label('Limit').select_option('500'); editor.click(); pg.keyboard.press('Control+Enter')
    pg.get_by_text('First 500 rows').wait_for(timeout=15000)
    check('Limit 500 and Ctrl+Enter', True)
    pg.get_by_role('button', name='Copy the result').click(); pg.wait_for_timeout(200)
    check('Copy the result as TSV', clip().split('\n')[0] == 'id' and len(clip().split('\n')) == 501)
    pg.get_by_label('Limit').select_option('100')

    # ---- Error message and mark
    set_query('select idd from orders')
    pg.get_by_role('button', name='Run', exact=True).click(); pg.get_by_role('alert').first.wait_for(timeout=10000)
    check('SQL error is shown', 'idd' in pg.get_by_role('alert').first.inner_text())
    # Monaco draws its decorations a moment after the model changes.
    pg.wait_for_function("document.querySelectorAll('.squiggly-error').length > 0", timeout=3000) if pg.locator('.squiggly-error').count() == 0 else None
    check('error mark in the editor', pg.locator('.squiggly-error').count() > 0)

    # ---- Analyze: plan, profile, raw, inspector
    set_query('SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42 ORDER BY ordered_at DESC LIMIT 10')
    editor.click(); pg.keyboard.press('Control+Shift+Enter')
    pg.get_by_text('index recommended').first.wait_for(timeout=20000); pg.wait_for_timeout(600)
    check('Ctrl+Shift+Enter analyzes and opens the plan', pg.get_by_role('tab', name=re.compile('Execution plan')).get_attribute('aria-selected') == 'true')
    check('plan shows category labels', pg.locator('.plan-node[data-category]').count() >= 2)
    pg.locator('.plan-node').first.click(); pg.wait_for_timeout(300)
    check('select a plan node', pg.locator('.plan-node[data-selected]:visible').count() == 1)
    pg.get_by_role('tab', name='Profile').click(); pg.wait_for_timeout(300)
    check('Profile shows execution time', 'Execution time' in pg.locator('#output-panel').inner_text())
    pg.locator('#output-panel tbody button').first.click(); pg.wait_for_timeout(500)
    check('Profile step opens it in the plan', pg.get_by_role('tab', name=re.compile('Execution plan')).get_attribute('aria-selected') == 'true' and pg.locator('.plan-node[data-selected]:visible').count() == 1)
    pg.get_by_role('tab', name='Raw response').click(); pg.wait_for_timeout(300)
    raw_group = pg.get_by_role('group', name='Response')
    raw_group.get_by_role('button', name='Run').click(); pg.wait_for_timeout(200)
    check('Raw shows run JSON', '"rowCount"' in pg.locator('#output-panel pre').inner_text())
    raw_group.get_by_role('button', name='Analyze').click(); pg.wait_for_timeout(200)
    check('Raw shows analyze JSON', '"recommendations"' in pg.locator('#output-panel pre').inner_text())
    pg.get_by_role('button', name='Copy the JSON').click(); pg.wait_for_timeout(200)
    check('Copy the JSON', '"recommendations"' in clip())
    pg.get_by_role('tab', name='Results').focus(); pg.keyboard.press('ArrowRight'); pg.wait_for_timeout(200)
    check('tabs move with arrow keys', pg.get_by_role('tab', name=re.compile('Execution plan')).get_attribute('aria-selected') == 'true')
    pg.get_by_role('group', name='Plan type').get_by_role('button', name='Estimated').click()
    pg.wait_for_timeout(1500)
    check('Estimated plan', 'EXPLAIN:' in pg.locator('#output-panel').inner_text())
    pg.get_by_role('group', name='Plan type').get_by_role('button', name='Actual').click(); pg.wait_for_timeout(500)
    inspector = pg.locator('aside[aria-labelledby="inspector-title"]')
    inspector.get_by_role('button', name='Show in plan').first.click(); pg.wait_for_timeout(500)
    check('inspector Show in plan selects the step', pg.locator('.plan-node[data-selected]:visible').count() == 1)
    # The workspace Explain button follows the setting.
    pg.get_by_role('button', name='Explain', exact=True).click(); pg.wait_for_timeout(1500)
    check('Explain button', 'EXPLAIN:' in pg.locator('#output-panel').inner_text())

    # ---- Create the recommended index from the inspector, then analyze again
    inspector.get_by_role('button', name='Create this index').first.click()
    pg.get_by_role('button', name='Create index').wait_for(timeout=10000)
    pg.get_by_role('button', name='Create index').click()
    inspector.get_by_role('button', name='Analyze again to see the new plan').wait_for(timeout=15000)
    inspector.get_by_role('button', name='Analyze again to see the new plan').click()
    pg.get_by_text('No index recommended').wait_for(timeout=20000)
    check('index created, new plan uses it', pg.locator('.plan-node[data-category="index"]').count() >= 1)

    # ---- Stale notice
    editor.click(); pg.keyboard.press('Control+End'); pg.keyboard.type(' -- edited')
    pg.wait_for_timeout(400)
    check('stale notice in the inspector', pg.get_by_text('The query changed since this analysis').count() == 1, editor.inner_text()[-80:])
    pg.get_by_role('button', name='Explain the new query').click(); pg.wait_for_timeout(1500)
    check('Explain the new query', pg.get_by_role('button', name='Explain the new query').count() == 0)

    # ---- Panels
    pg.get_by_role('button', name='Hide the schema').click(); pg.wait_for_timeout(400)
    check('hide the schema', pg.get_by_role('button', name='Show the schema').count() == 1)
    pg.get_by_role('button', name='Show the schema').click(); pg.wait_for_timeout(400)
    pg.get_by_role('button', name='Hide recommendations').click(); pg.wait_for_timeout(400)
    check('hide recommendations', pg.get_by_role('button', name='Show recommendations').count() == 1)
    pg.get_by_role('button', name='Show recommendations').click(); pg.wait_for_timeout(400)
    handle = pg.locator('[role=separator]').first; box = handle.bounding_box()
    pg.mouse.move(box['x'] + 0.5, box['y'] + 200); pg.mouse.down(); pg.mouse.move(box['x'] + 80, box['y'] + 200, steps=5); pg.mouse.up(); pg.wait_for_timeout(300)
    check('drag to resize the schema panel', pg.locator('[role=separator]').first.bounding_box()['x'] > box['x'] + 40)

    # ---- Schema sidebar
    sidebar = pg.locator('aside[aria-label="PostgreSQL schema"]')
    sidebar.get_by_text('customers', exact=True).click(); pg.wait_for_timeout(200)
    sidebar.get_by_role('button', name='Query this').first.click(); pg.wait_for_timeout(300)
    check('Query this puts a query in the editor', 'customers' in editor.inner_text())
    sidebar.get_by_role('button', name='Count exactly').click(); pg.wait_for_timeout(1500)
    check('Count exactly', 'about' not in sidebar.inner_text().split('customers')[1][:30])
    sidebar.get_by_role('button', name='Reload').click(); pg.wait_for_timeout(1500)
    check('Reload', 'about' in sidebar.inner_text())

    # ---- Execution Plans page
    set_query('SELECT c.country_code, count(*) FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.country_code ORDER BY 2 DESC LIMIT 5')
    pg.get_by_role('link', name='Execution Plans').click(); pg.wait_for_timeout(400)
    pg.get_by_role('button', name='Analyze', exact=True).click(); pg.wait_for_timeout(3500)
    cats = pg.eval_on_selector_all('.plan-node[data-category]', 'els => els.map(e => e.dataset.category)')
    check('plans page: join, scan, sort and aggregate distinguished', {'join', 'scan', 'sort', 'aggregate'} <= set(cats), str(cats))
    pg.get_by_role('button', name='Explain', exact=True).click(); pg.wait_for_timeout(1500)
    check('plans page Explain shows estimated', 'EXPLAIN:' in pg.locator('main').inner_text())
    pg.screenshot(path='e2e/screenshots/plans.png')
    pg.get_by_role('button', name='Edit').click(); pg.wait_for_timeout(300)
    check('Edit opens the workspace', pg.locator('h1').inner_text() == 'Query Workspace')

    # ---- Index Advisor page: analyze, estimated, show in plan, drop through controls
    set_query('SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42 ORDER BY ordered_at DESC LIMIT 10')
    pg.get_by_role('link', name='Index Advisor').click(); pg.wait_for_timeout(300)
    pg.get_by_role('button', name='Analyze', exact=True).click(); pg.wait_for_timeout(2500)
    check('advisor: nothing more once indexed', pg.get_by_text('No index recommended').count() >= 1)
    pg.get_by_role('group', name='Plan to advise on').get_by_role('button', name='Estimated').click(); pg.wait_for_timeout(2000)
    check('advisor estimated mode', 'Applies the rules to the estimated plan' in pg.locator('main').inner_text())
    pg.get_by_role('button', name='Drop', exact=True).first.click()
    pg.get_by_role('button', name='Drop index').wait_for(timeout=10000); pg.get_by_role('button', name='Drop index').click(); pg.wait_for_timeout(1500)
    check('drop the index from the controls', not any(i['createdByQLens'] for i in api('GET', '/indexes/postgres')['indexes']))
    pg.get_by_role('button', name='Analyze', exact=True).click(); pg.locator('main').get_by_text('1 index recommended').last.wait_for(timeout=15000)
    pg.get_by_role('button', name='Show in plan').first.click(); pg.wait_for_timeout(800)
    check('advisor Show in plan opens Execution Plans', pg.locator('h1').inner_text() == 'Execution Plans' and pg.locator('.plan-node[data-selected]:visible').count() == 1)

    # ---- Benchmarks: mismatch fix, baseline, index, after, compare, exports, start over
    pg.get_by_role('link', name='Benchmarks').click(); pg.wait_for_timeout(500)
    pg.get_by_label('Measured runs').fill('8'); pg.get_by_label('Warm-up runs').fill('1')
    pg.get_by_label('Loaded dataset').select_option('large')
    pg.get_by_role('button', name='Run baseline').click()
    pg.get_by_role('button', name=re.compile('Set the dataset to small')).wait_for(timeout=20000)
    pg.get_by_role('button', name=re.compile('Set the dataset to small')).click()
    pg.get_by_role('button', name='Run baseline').click()
    pg.locator('#baseline-title').wait_for(timeout=60000)
    check('baseline benchmark', 'Median' in pg.locator('main').inner_text())
    prep = api('POST', '/indexes/postgres/prepare', {'action': 'create', 'target': 'orders', 'columns': [{'name': 'customer_id', 'order': 'asc'}, {'name': 'ordered_at', 'order': 'asc'}]})
    api('POST', '/indexes/postgres/apply', {'confirmationToken': prep['confirmationToken']})
    pg.get_by_role('button', name='Run after').click()
    pg.locator('#comparison-title').wait_for(timeout=60000); pg.wait_for_timeout(500)
    verdict = pg.locator('#comparison-title + p').inner_text()
    check('comparison verdict', 'faster' in verdict or 'as fast' in verdict, verdict)
    check('side-by-side charts', pg.locator('.recharts-wrapper').count() >= 2)
    with pg.expect_download() as d: pg.get_by_role('button', name='CSV, one row per run').click()
    check('CSV export', d.value.suggested_filename.endswith('.csv'))
    with pg.expect_download() as d: pg.get_by_role('button', name='JSON, everything recorded').click()
    check('JSON export', d.value.suggested_filename.endswith('.json'))
    pg.get_by_role('button', name='Recorded settings and environment').click() if pg.get_by_role('button', name='Recorded settings and environment').count() else pg.get_by_text('Recorded settings and environment').click()
    check('recorded environment', 'Database' in pg.locator('main').inner_text())
    pg.screenshot(path='e2e/screenshots/benchmarks.png', full_page=False)
    pg.get_by_role('button', name='Start over').click(); pg.wait_for_timeout(300)
    check('Start over unlocks the settings', pg.get_by_role('button', name='Run baseline').count() == 1)
    # Cancel a running benchmark. A query that sleeps 20 ms keeps it running long enough to cancel.
    pg.get_by_role('link', name='Query Workspace').click(); pg.wait_for_timeout(300)
    set_query('SELECT pg_sleep(0.02)')
    pg.get_by_role('link', name='Benchmarks').click(); pg.wait_for_timeout(500)
    pg.get_by_label('Measured runs').fill('100'); pg.get_by_label('Warm-up runs').fill('20')
    pg.get_by_role('button', name='Run baseline').click(); pg.get_by_role('button', name='Cancel').wait_for(timeout=10000)
    check('status bar shows a running benchmark', 'Benchmark running' in pg.locator('footer[aria-label="Status"]').inner_text())
    pg.get_by_role('button', name='Cancel').click(); pg.get_by_text(re.compile('Cancelled after')).wait_for(timeout=20000)
    check('Cancel a benchmark', True)
    drop_qlens_indexes()

    # ---- Schema Explorer page
    pg.get_by_role('link', name='Schema Explorer').click(); pg.wait_for_timeout(800)
    pg.locator('nav[aria-label="Tables"]').get_by_role('button', name=re.compile('^orders')).click(); pg.wait_for_timeout(200)
    check('schema: select a table', 'orders' in pg.locator('main article:visible h2').inner_text())
    pg.locator('nav[aria-label="Tables"]').get_by_role('button', name='Count exactly').click(); pg.wait_for_timeout(1500)
    check('schema: count exactly', 'exact count' in pg.locator('main article:visible').inner_text())
    pg.get_by_role('button', name='Reload the schema').click(); pg.wait_for_timeout(1500)
    check('schema: reload', 'estimate from the catalog' in pg.locator('main article:visible').inner_text())
    pg.get_by_role('button', name='Query in workspace').click(); pg.wait_for_timeout(400)
    check('schema: query in workspace', pg.locator('h1').inner_text() == 'Query Workspace' and 'orders' in editor.inner_text())

    # ---- MongoDB disconnected
    pg.get_by_role('group', name='Database').get_by_role('button', name=re.compile('MongoDB')).click(); pg.wait_for_timeout(500)
    pg.get_by_role('button', name='Run', exact=True).click(); pg.wait_for_timeout(5000)
    check('MongoDB down: run reports it', 'listening' in pg.locator('#output-panel').inner_text() or 'not' in pg.locator('#output-panel').inner_text().lower())
    pg.get_by_role('link', name='Schema Explorer').click(); pg.wait_for_timeout(5000)
    check('MongoDB down: schema reports it', pg.get_by_role('button', name='Try again').count() == 1)
    pg.get_by_role('group', name='Database').get_by_role('button', name=re.compile('PostgreSQL')).click(); pg.wait_for_timeout(300)

    # ---- Save a query from the workspace
    pg.get_by_role('link', name='Query Workspace').click(); pg.wait_for_timeout(300)
    set_query('SELECT id, total_cents FROM orders WHERE customer_id = 9')
    pg.get_by_role('button', name='Save the query').click(); pg.locator('dialog[open]').get_by_label('Name').fill('ui check workspace')
    pg.locator('dialog[open]').get_by_role('button', name='Save query').click(); pg.wait_for_timeout(500)
    check('workspace Save query', 'Saved as' in pg.locator('main').inner_text())
    pg.get_by_role('button', name='Save the query').click(); pg.locator('dialog[open]').get_by_label('Name').fill('ui check workspace')
    pg.locator('dialog[open]').get_by_role('button', name='Save query').click(); pg.wait_for_timeout(500)
    check('duplicate saved-query name refused', 'already' in pg.locator('dialog[open]').inner_text())
    pg.locator('dialog[open]').get_by_role('button', name='Cancel').click()

    # ---- Query History
    pg.get_by_role('link', name='Query History').click(); pg.wait_for_timeout(800)
    check('history storage is labelled', 'Stored in PostgreSQL' in pg.locator('main').inner_text() or 'In memory only' in pg.locator('main').inner_text())
    total = pg.locator('main tbody tr').count()
    check('history lists requests', total >= 10, str(total))
    pg.get_by_label('Outcome').select_option('failed'); pg.wait_for_timeout(600)
    failed = pg.locator('main tbody tr').count()
    check('history filter by outcome (server side)', 0 < failed < total, f'{failed}/{total}')
    pg.get_by_label('Outcome').select_option('all'); pg.get_by_label('Database').select_option('mongodb'); pg.wait_for_timeout(600)
    check('history filter by database', pg.locator('main tbody tr').count() >= 1 and all('MongoDB' in t for t in pg.locator('main tbody tr td:nth-child(2)').all_inner_texts()))
    pg.get_by_label('Database').select_option('all'); pg.get_by_label('Action').select_option('advise'); pg.wait_for_timeout(600)
    check('history filter by action', all('Analyze' in t for t in pg.locator('main tbody tr td:nth-child(3)').all_inner_texts()))
    pg.get_by_label('Outcome').select_option('succeeded'); pg.wait_for_timeout(600)
    pg.locator('main tbody tr button').first.click(); pg.wait_for_timeout(200)
    pg.get_by_role('button', name='Open stored plan').click(); pg.wait_for_timeout(800)
    check('history Open stored plan', pg.locator('h1').inner_text() == 'Execution Plans' and pg.locator('.plan-node:visible').count() >= 1)
    pg.get_by_role('link', name='Query History').click(); pg.wait_for_timeout(600)
    pg.get_by_label('Action').select_option('all'); pg.get_by_label('Outcome').select_option('all'); pg.get_by_label('Search query text').fill('idd'); pg.wait_for_timeout(900)
    check('history search', pg.locator('main tbody tr').count() == 1)
    pg.locator('main tbody tr button').first.click(); pg.wait_for_timeout(200)
    check('history detail shows the error', 'idd' in pg.locator('aside[aria-labelledby="history-detail-title"]').inner_text())
    pg.locator('aside[aria-labelledby="history-detail-title"]').get_by_role('button', name='Copy the query').click(); pg.wait_for_timeout(200)
    check('history copy query', 'idd' in clip())
    pg.get_by_role('button', name='Run again').click(); pg.wait_for_timeout(1500)
    check('history Run again', pg.locator('h1').inner_text() == 'Query Workspace' and 'idd' in editor.inner_text())
    pg.get_by_role('link', name='Query History').click(); pg.wait_for_timeout(500)
    pg.get_by_label('Search query text').fill(''); pg.wait_for_timeout(900)
    pg.locator('main tbody tr button').first.click()
    pg.get_by_role('button', name='Save query').click(); pg.locator('dialog[open]').get_by_label('Name').fill('ui check history')
    pg.locator('dialog[open]').get_by_role('button', name='Save query').click(); pg.wait_for_timeout(500)
    check('history Save query', 'Saved as' in pg.locator('aside[aria-labelledby="history-detail-title"]').inner_text())
    before_delete = pg.locator('nav[aria-label="History pages"]').inner_text()
    pg.get_by_role('button', name='Delete this entry').click(); pg.get_by_role('button', name='Delete entry').click(); pg.wait_for_timeout(800)
    check('history delete one entry', pg.locator('nav[aria-label="History pages"]').inner_text() != before_delete, before_delete)
    pg.locator('main tbody tr button').first.click()
    pg.get_by_role('button', name='Open in workspace').click(); pg.wait_for_timeout(300)
    check('history Open in workspace', pg.locator('h1').inner_text() == 'Query Workspace')
    # Pagination: more than one page of entries.
    for n in range(52):
        api('POST', '/databases/postgres/query', {'query': f'SELECT {n} AS page_check'})
    pg.get_by_role('link', name='Query History').click(); pg.wait_for_timeout(500)
    pg.get_by_role('button', name='Refresh').click(); pg.wait_for_timeout(800)
    check('history first page holds 50', pg.locator('main tbody tr').count() == 50)
    pg.get_by_role('button', name='Older entries').click(); pg.wait_for_timeout(800)
    check('history Older shows the next page', pg.locator('nav[aria-label="History pages"]').inner_text().startswith('51'), pg.locator('nav[aria-label="History pages"]').inner_text())
    pg.get_by_role('button', name='Newer entries').click(); pg.wait_for_timeout(800)
    pg.get_by_role('tab', name='Saved queries').click(); pg.wait_for_timeout(500)
    saved = pg.locator('#history-panel li', has_text='ui check history')
    check('saved queries are listed', saved.count() == 1 and pg.locator('#history-panel li', has_text='ui check workspace').count() == 1)
    saved.get_by_role('button', name='Run').click(); pg.wait_for_timeout(1200)
    check('saved query Run', pg.locator('h1').inner_text() == 'Query Workspace')
    pg.get_by_role('link', name='Query History').click(); pg.wait_for_timeout(400)
    pg.get_by_role('tab', name='Saved queries').click(); pg.wait_for_timeout(500)
    for name in ('ui check history', 'ui check workspace'):
        pg.get_by_role('button', name=f'Delete the saved query {name}').click(); pg.wait_for_timeout(500)
    check('saved query Delete', pg.locator('#history-panel li', has_text='ui check').count() == 0)
    pg.get_by_role('tab', name='History').click(); pg.wait_for_timeout(500)
    pg.get_by_role('button', name='Clear history').click(); pg.get_by_role('button', name='Keep').click()
    check('history Keep', pg.locator('main tbody tr').count() > 0)
    pg.get_by_role('button', name='Clear history').click(); pg.get_by_role('button', name='Delete', exact=True).click(); pg.wait_for_timeout(800)
    check('history Clear', pg.get_by_text('Nothing yet').count() == 1)

    # ---- Monitoring
    pg.get_by_role('link', name='Monitoring').click(); pg.get_by_text('Right now').wait_for(timeout=15000)
    text = pg.locator('main').inner_text()
    check('monitoring: gauges and counters are separate', 'Gauges, measured at' in text and 'Since the statistics were reset' in text)
    check('monitoring: tables and indexes listed', 'shop.orders' in text.replace('shop.\n', 'shop.') or 'orders' in text)
    check('monitoring: pg_stat_statements state shown', 'Statements (pg_stat_statements)' in text and ('Calls' in text or 'not loaded' in text or 'not created' in text or 'No statements' in text))
    check('monitoring: rate charts', pg.locator('figure').count() >= 4)
    pg.get_by_role('group', name='Time window').get_by_role('button', name='1 hour').click(); pg.wait_for_timeout(1000)
    check('monitoring: window switch', 'in this window' in pg.locator('main').inner_text())
    pg.get_by_role('group', name='Database').get_by_role('button', name=re.compile('MongoDB')).click(); pg.wait_for_timeout(6000)
    check('monitoring: MongoDB down is reported', 'MongoDB' in pg.locator('main').inner_text() and ('failed' in pg.locator('main').inner_text() or 'No MongoDB statistics' in pg.locator('main').inner_text()))
    pg.get_by_role('group', name='Database').get_by_role('button', name=re.compile('PostgreSQL')).click(); pg.wait_for_timeout(300)
    pg.screenshot(path='e2e/screenshots/monitoring.png')

    # ---- Demo Lab experiment, end to end
    drop_qlens_indexes()
    pg.get_by_role('link', name='Demo Lab').click(); pg.locator('#lab-step-baseline').wait_for(timeout=10000); pg.wait_for_timeout(1500)
    check('lab: six experiments listed', pg.locator('nav[aria-label="Experiments"] li').count() == 6)
    step = lambda name: pg.locator(f'#lab-step-{name}')
    check('lab: create disabled before a baseline', step('optimization').get_by_role('button', name='Create the index').is_disabled())
    step('baseline').get_by_role('button', name='Measure the baseline').click()
    step('baseline').get_by_text('Plan of the profiling run').wait_for(timeout=60000)
    check('lab: baseline shows a sequential scan', 'Seq Scan' in step('baseline').inner_text())
    step('optimization').get_by_role('button', name='Create the index').click()
    pg.locator('dialog[open] pre').get_by_text('CREATE INDEX').wait_for(timeout=10000)
    pg.locator('dialog[open]').get_by_role('button', name='Cancel').click(); pg.wait_for_timeout(300)
    check('lab: cancelling the confirmation creates nothing', 'Not created' in step('optimization').inner_text())
    step('optimization').get_by_role('button', name='Create the index').click()
    pg.locator('dialog[open]').get_by_role('button', name='Create index').click()
    step('optimization').get_by_text('Exists').wait_for(timeout=20000)
    step('optimized').get_by_role('button', name='Measure with the index').click()
    step('comparison').get_by_text('Median before').wait_for(timeout=60000); pg.wait_for_timeout(500)
    comparison = step('comparison').inner_text()
    check('lab: measured comparison with expected and actual plan', 'Expected' in comparison and 'Actual plan' in comparison and 'p-value' in comparison, comparison[:200])
    pg.reload(); pg.locator('#lab-step-comparison').wait_for(timeout=60000); pg.wait_for_timeout(2500)
    check('lab: results survive a reload', 'Median before' in step('comparison').inner_text())
    step('reset').get_by_role('button', name='Reset the experiment').click()
    pg.locator('dialog[open] pre').get_by_text('DROP INDEX').wait_for(timeout=10000)
    pg.locator('dialog[open]').get_by_role('button', name='Drop index').click(); pg.wait_for_timeout(2000)
    check('lab: reset drops the index and the results', 'Not measured yet' in step('baseline').inner_text() and not any(i['createdByQLens'] for i in api('GET', '/indexes/postgres')['indexes']))
    pg.get_by_role('group', name='Demo Lab view').get_by_role('button', name='Interview demo').click(); pg.wait_for_timeout(500)
    check('interview: checklist before start', 'The experiment starts clean' in pg.locator('main').inner_text())
    pg.get_by_role('button', name='Start the timer', exact=True).click(); pg.wait_for_timeout(1300)
    check('interview: timer runs', pg.locator('section[aria-labelledby="interview-title"]').get_by_role('button', name='Pause').count() == 1)
    interview = pg.locator('section[aria-labelledby="interview-title"]')
    interview.get_by_role('button', name='Next').click(); pg.wait_for_timeout(600)
    check('interview: Next highlights the baseline step', 'ring-1' in (step('baseline').get_attribute('class') or ''))
    pg.screenshot(path='e2e/screenshots/interview.png')
    interview.get_by_role('button', name='Restart the timer and the script').click()
    pg.get_by_role('group', name='Demo Lab view').get_by_role('button', name='Scenario library').click(); pg.wait_for_timeout(400)

    # ---- Demo Lab scenario library
    lab = pg.locator('section[aria-labelledby="lab-postgres"]')
    # The lab stays mounted, so a row opened earlier is still open: open it, never toggle it.
    def open_row(title):
        row = lab.locator('li', has_text=title).first
        row.locator('details').evaluate('d => { d.open = true }'); pg.wait_for_timeout(200)
        return row
    row = open_row('Range: orders in one week')
    row.get_by_role('button', name='Analyze').click(); pg.get_by_text('index recommended').first.wait_for(timeout=20000)
    check('lab Analyze opens the plan in the workspace', pg.locator('h1').inner_text() == 'Query Workspace' and 'ordered_at' in editor.inner_text())
    pg.get_by_role('link', name='Demo Lab').click(); pg.wait_for_timeout(300)
    pg.get_by_role('group', name='Demo Lab view').get_by_role('button', name='Scenario library').click(); pg.wait_for_timeout(300)
    lab = pg.locator('section[aria-labelledby="lab-postgres"]')
    row = open_row('Sort: the 20 largest orders')
    row.get_by_role('button', name='Open').click(); pg.wait_for_timeout(300)
    check('lab Open', 'total_cents' in editor.inner_text())
    pg.get_by_role('link', name='Demo Lab').click(); pg.wait_for_timeout(300)
    pg.get_by_role('group', name='Demo Lab view').get_by_role('button', name='Scenario library').click(); pg.wait_for_timeout(300)
    lab = pg.locator('section[aria-labelledby="lab-postgres"]')
    row = open_row('Sort: the 20 largest orders')
    row.get_by_role('button', name='Benchmark').click(); pg.wait_for_timeout(300)
    check('lab Benchmark', pg.locator('h1').inner_text() == 'Benchmarks' and 'total_cents' in pg.locator('main').inner_text())
    pg.get_by_role('link', name='Demo Lab').click(); pg.wait_for_timeout(300)
    pg.get_by_role('group', name='Demo Lab view').get_by_role('button', name='Scenario library').click(); pg.wait_for_timeout(300)
    mongo_row = pg.locator('section[aria-labelledby="lab-mongodb"] li').first
    mongo_row.locator('details').evaluate('d => { d.open = true }')
    check('lab MongoDB actions disabled while down', mongo_row.get_by_role('button', name='Analyze').is_disabled())

    # ---- Settings take effect
    pg.get_by_role('link', name='Settings').click(); pg.wait_for_timeout(400)
    pg.get_by_label('Rows to return').select_option('1000')
    pg.get_by_role('group', name='Explain button').get_by_role('button', name='Measured').click()
    pg.get_by_label('Editor font size').fill('16'); pg.get_by_label('Wrap long lines in the editor').check()
    pg.get_by_label('Time limit per query').fill('2000')
    pg.get_by_label('Measured runs').fill('12')
    pg.get_by_role('link', name='Query Workspace').click(); pg.wait_for_timeout(400)
    check('setting: row limit', pg.get_by_label('Limit').input_value() == '1000')
    check('setting: font size', '16px' in pg.locator('.monaco-editor .view-lines').first.get_attribute('style'))
    set_query('select pg_sleep(3)')
    pg.get_by_role('button', name='Run', exact=True).click(); pg.get_by_role('alert').first.wait_for(timeout=10000)
    check('setting: query time limit', 'limit' in pg.get_by_role('alert').first.inner_text().lower() or 'time' in pg.get_by_role('alert').first.inner_text().lower(), pg.get_by_role('alert').first.inner_text())
    set_query('SELECT id FROM orders WHERE customer_id = 7')
    pg.get_by_role('button', name='Explain', exact=True).click(); pg.wait_for_timeout(1500)
    check('setting: Explain measured', 'EXPLAIN ANALYZE' in pg.locator('#output-panel').inner_text())
    pg.get_by_role('link', name='Benchmarks').click(); pg.wait_for_timeout(300)
    check('setting: benchmark default runs', pg.get_by_label('Measured runs').input_value() == '12')
    pg.reload(); pg.locator('h1').wait_for(timeout=60000)
    pg.get_by_role('link', name='Settings').click(); pg.wait_for_timeout(400)
    check('settings persist after reload', pg.get_by_label('Rows to return').input_value() == '1000')
    pg.get_by_role('button', name='Reset panel sizes').click()
    check('reset panel sizes', 'Reset' in pg.get_by_role('button', name=re.compile('Reset')).first.inner_text())
    pg.get_by_role('button', name='Restore defaults').click(); pg.wait_for_timeout(200)
    check('restore defaults', pg.get_by_label('Rows to return').input_value() == '100')
    pg.get_by_role('group', name='Database').get_by_role('button', name='MongoDB').click(); pg.wait_for_timeout(500)
    pg.get_by_text('What can I run?').click(); pg.wait_for_timeout(200)
    pg.locator('details[open]').get_by_role('button').first.click(); pg.wait_for_timeout(400)
    check('operations example opens in the workspace', pg.locator('h1').inner_text() == 'Query Workspace' and '{' in editor.inner_text())

    # ---- Overview
    pg.get_by_role('link', name='Overview').click(); pg.wait_for_timeout(1500)
    check('overview connections', 'Connected' in pg.locator('main').inner_text() and 'Not connected' in pg.locator('main').inner_text())
    check('overview activity chart', pg.locator('.recharts-bar-rectangle').count() >= 3)
    check('overview benchmarks list', 'median' in pg.locator('section[aria-label="Recent benchmarks"]').inner_text())
    check('overview index changes', 'Dropped' in pg.locator('section[aria-label="Recent index changes"]').inner_text())
    pg.get_by_role('button', name='Check the connections now').click(); pg.wait_for_timeout(800)
    pg.get_by_role('button', name='Open Query History').click(); pg.wait_for_timeout(300)
    check('overview link to history', pg.locator('h1').inner_text() == 'Query History')
    pg.get_by_role('link', name='Overview').click(); pg.wait_for_timeout(800)
    pg.screenshot(path='e2e/screenshots/overview.png')

    # ---- Reduced motion and small laptop
    pg.set_viewport_size({'width': 1280, 'height': 720}); pg.get_by_role('link', name='Query Workspace').click(); pg.wait_for_timeout(600)
    check('1280x720: no page scrollbar', not pg.evaluate('document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight'))
    pg.screenshot(path='e2e/screenshots/workspace-1280.png')
    pg.set_viewport_size({'width': 1100, 'height': 700}); pg.wait_for_timeout(400)
    check('1100: nav collapses to icons', pg.locator('nav[aria-label="Sections"]').bounding_box()['width'] < 80)
    pg.screenshot(path='e2e/screenshots/workspace-1100.png')

    check('no console errors', not errors, '; '.join(errors[:5]))
    b.close()

failed = [r for r in results if not r[1]]
print(f'\n{len(results) - len(failed)} of {len(results)} checks passed')
drop_qlens_indexes()
sys.exit(1 if failed else 0)

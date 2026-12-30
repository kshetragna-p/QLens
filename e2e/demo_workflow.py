"""Runs the QLens demonstration workflow in a browser, end to end, on PostgreSQL.

1 open QLens, 2 inspect the schema, 3 run an unoptimized query, 4 analyze its plan,
5 identify the bottleneck, 6 review the recommendation, 7 take a baseline benchmark,
8 create the index after confirmation, 9 run and benchmark again, 10 compare,
11 inspect the history, 12 reset with `npm run lab:reset`.

Optional. Needs Python 3.10+ and Playwright (pip install playwright, then playwright install chromium),
the small PostgreSQL dataset, and QLens running. It creates and drops an index and adds history,
so like ui_check.py it refuses to run unless the server uses the separate database qlens_e2e:

    $env:POSTGRES_DB='qlens_e2e'; npm run db:seed small postgres     (PowerShell; creates it)
    $env:POSTGRES_DB='qlens_e2e'; npm start
    python e2e/demo_workflow.py

Screenshots of each step go to e2e/screenshots/demo-*.png."""
import json, os, re, subprocess, sys, urllib.request
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:5173/'
QUERY = 'SELECT id, status, total_cents, ordered_at FROM orders WHERE customer_id = 42'
INDEX = 'qlens_orders_customer_id_idx'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
results = []

def check(name, condition, detail=''):
    results.append((name, bool(condition)))
    print(('PASS ' if condition else 'FAIL ') + name + (f' -- {detail}' if detail and not condition else ''), flush=True)

def api(method, path, body=None):
    req = urllib.request.Request('http://127.0.0.1:4000/api' + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json'})
    try:
        r = urllib.request.urlopen(req); raw = r.read(); return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        return json.load(e)

def qlens_indexes():
    return [i['name'] for i in api('GET', '/indexes/postgres')['indexes'] if i['createdByQLens']]

serving = (api('GET', '/health') or {}).get('databases', {}).get('postgres', {}).get('database')
if serving != 'qlens_e2e':
    sys.exit(f"The server uses the PostgreSQL database {serving!r}, not 'qlens_e2e'. See the instructions at the top of this file.")

# Start from the state a new user has: no QLens index.
subprocess.run(['node', os.path.join(ROOT, 'scripts', 'reset-lab.mjs')], check=True, capture_output=True)
os.makedirs(os.path.join(ROOT, 'e2e', 'screenshots'), exist_ok=True)
shot = lambda pg, n: pg.screenshot(path=os.path.join(ROOT, 'e2e', 'screenshots', f'demo-{n}.png'))

with sync_playwright() as p:
    browser = p.chromium.launch()
    pg = browser.new_context(viewport={'width': 1440, 'height': 900}).new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    editor = pg.locator('.monaco-editor').first

    # 1. Open QLens
    pg.goto(BASE); editor.wait_for(timeout=60000)
    pg.locator('footer[aria-label="Status"]').get_by_text('PostgreSQL').first.wait_for(timeout=15000)
    status = pg.locator('footer[aria-label="Status"]').inner_text()
    check('1 open: workspace shown, PostgreSQL connected', pg.locator('h1').inner_text() == 'Query Workspace' and 'PostgreSQL' in status, status)
    shot(pg, '01-open')

    # 2. Inspect the schema
    pg.get_by_role('link', name='Schema Explorer').click(); pg.wait_for_timeout(500)
    pg.locator('nav[aria-label="Tables"]').get_by_role('button', name=re.compile('^orders')).click(); pg.wait_for_timeout(1000)
    schema = pg.locator('main').inner_text()
    check('2 schema: orders has customer_id and no QLens index', 'customer_id' in schema and INDEX not in schema)
    shot(pg, '02-schema')

    # 3. Run an unoptimized query
    pg.get_by_role('link', name='Query Workspace').click(); pg.wait_for_timeout(300)
    editor.click(); pg.keyboard.press('Control+A'); pg.keyboard.press('Delete'); pg.keyboard.insert_text(QUERY); pg.wait_for_timeout(200)
    pg.get_by_role('button', name='Run', exact=True).click()
    pg.get_by_text('30 rows in').wait_for(timeout=15000)
    check('3 run: 30 rows returned', True)

    # 4. Analyze the execution plan
    editor.click(); pg.keyboard.press('Control+Shift+Enter')
    pg.get_by_role('tab', name=re.compile('Execution plan')).wait_for(timeout=15000); pg.wait_for_timeout(2500)
    pg.get_by_role('tab', name=re.compile('Execution plan')).click(); pg.wait_for_timeout(800)
    output = pg.locator('#output-panel').inner_text()
    check('4 plan: a sequential scan on orders', 'Seq Scan' in output and 'orders' in output, output[:300])
    shot(pg, '04-plan')

    # 5. Identify the bottleneck
    signal = re.search(r'Read 10,000 rows to keep 30 \([0-9.]+%\)', pg.locator('main').inner_text())
    check('5 bottleneck: the selective-scan signal names 10,000 read for 30 kept', signal is not None)

    # 6. Review the recommendation
    inspector = pg.locator('aside[aria-labelledby="inspector-title"]')
    advice = inspector.inner_text()
    check('6 recommendation: index on orders (customer_id)', 'customer_id' in advice and 'Index the equality filter' in advice, advice[:300])
    shot(pg, '06-recommendation')

    # 7. Baseline benchmark: 3 warm-up and 20 measured runs, database time
    pg.get_by_role('link', name='Benchmarks').click(); pg.wait_for_timeout(500)
    pg.get_by_label('Measured runs').fill('20'); pg.get_by_label('Warm-up runs').fill('3')
    pg.get_by_label('Loaded dataset').select_option('small')
    pg.get_by_role('button', name='Run baseline').click()
    pg.locator('#baseline-title').wait_for(timeout=60000); pg.wait_for_timeout(500)
    check('7 baseline: measured', 'Median' in pg.locator('main').inner_text())

    # 8. Create the index after confirmation, from the recommendation
    pg.get_by_role('link', name='Query Workspace').click(); pg.wait_for_timeout(500)
    inspector.get_by_role('button', name='Create this index').first.click()
    dialog = pg.locator('dialog[open]'); dialog.get_by_text('CREATE INDEX').first.wait_for(timeout=10000)
    command = dialog.inner_text()
    check('8a confirmation shows the generated command', f'CREATE INDEX "{INDEX}" ON "shop"."orders"' in command, command[:300])
    check('8b nothing is created before confirming', INDEX not in qlens_indexes())
    shot(pg, '08-confirm')
    dialog.get_by_role('button', name='Create index').click()
    inspector.get_by_role('button', name='Analyze again to see the new plan').wait_for(timeout=15000)
    check('8c index created after confirming', INDEX in qlens_indexes())

    # 9. Run and benchmark again
    inspector.get_by_role('button', name='Analyze again to see the new plan').click()
    pg.get_by_text('No index recommended').first.wait_for(timeout=20000); pg.wait_for_timeout(800)
    check('9a new plan uses the index', pg.locator('.plan-node[data-category="index"]').count() >= 1)
    pg.get_by_role('link', name='Benchmarks').click(); pg.wait_for_timeout(500)
    pg.get_by_role('button', name='Run after').click()
    pg.locator('#comparison-title').wait_for(timeout=60000); pg.wait_for_timeout(800)
    check('9b after benchmark measured', True)

    # 10. Compare
    main = pg.locator('main').inner_text()
    verdict = pg.locator('#comparison-title + p').inner_text()
    check('10a verdict: after is faster, p < 0.05', ('as fast' in verdict or 'faster' in verdict) and 'p < 0.001' in verdict, verdict)
    check('10b same rows (fingerprints match)', re.search(r'[Ss]ame (rows|result)', main) is not None)
    print('   comparison:', verdict.replace('\n', ' ')[:200])
    shot(pg, '10-compare')

    # 11. Inspect the history
    pg.get_by_role('link', name='Query History').click(); pg.wait_for_timeout(1500)
    history = pg.locator('main').inner_text()
    actions = [e['action'] for e in api('GET', '/history?limit=50')['entries']]
    check('11 history lists the run, analysis and benchmarks', 'customer_id = 42' in history and {'run', 'advise', 'benchmark'} <= set(actions), str(set(actions)))
    shot(pg, '11-history')

    # 12. Reset safely: QLens indexes dropped, history kept
    before = len(api('GET', '/history?limit=200')['entries'])
    out = subprocess.run(['node', os.path.join(ROOT, 'scripts', 'reset-lab.mjs')], capture_output=True, text=True)
    print('   ' + out.stdout.strip().replace('\n', '\n   '))
    check('12a npm run lab:reset succeeded', out.returncode == 0, out.stderr)
    check('12b no QLens index remains', qlens_indexes() == [])
    check('12c history kept', len(api('GET', '/history?limit=200')['entries']) >= before)
    pg.get_by_role('link', name='Schema Explorer').click(); pg.get_by_role('button', name='Reload').first.click() if pg.get_by_role('button', name='Reload').count() else None
    pg.wait_for_timeout(1000)
    check('no page errors', not errors, '; '.join(errors[:3]))
    browser.close()

failed = [n for n, ok in results if not ok]
print(f'\n{len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)

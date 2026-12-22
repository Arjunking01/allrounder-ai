import json,http.server,threading,functools,os
from playwright.sync_api import sync_playwright
H=json.load(open('vercel.json'))['headers'][0]['headers']
class Hd(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        for h in H: self.send_header(h['key'],h['value'])
        super().end_headers()
    def log_message(self,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',4190),functools.partial(Hd,directory='dist')); threading.Thread(target=srv.serve_forever,daemon=True).start()
with sync_playwright() as p:
    b=p.chromium.launch(args=['--no-sandbox']); pg=b.new_page(); con=[]; reqs=[]
    pg.on('console',lambda m:con.append(m.text[:200])); pg.on('request',lambda r:reqs.append(r.url)); pg.on('requestfailed',lambda r:con.append('FAILED '+r.url[:80]))
    pg.goto('http://127.0.0.1:4190/'); pg.wait_for_timeout(1500)
    print('requests to fonts:',[u for u in reqs if 'font' in u]); print([c for c in con if 'font' in c.lower() or 'Content Security' in c][:3])
    print('computed body font:',pg.evaluate("getComputedStyle(document.body).fontFamily")[:120]); b.close()

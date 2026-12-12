"""Run the shipped includes against a disposable native rc.52 and loopback model."""
from contextlib import ExitStack, closing, contextmanager
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parent
NAV = {'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document'}
FRAME = {**NAV, 'Sec-Fetch-Dest': 'iframe'}
CSP = 'frame-ancestors https://unihub.quukk.com'
MODEL = 'gpt-4o-mini'
ORIGIN = 'https://llmrouter.quukk.com'
APP_ID = 'b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab'
HANDOFF_BASE = (
    f'https://unihub.quukk.com/handoff?app_id={APP_ID}'
    '&redirect_uri=https%3A%2F%2Fllmrouter.quukk.com%2F'
)


def handoff_url(action, state, extra=''):
    return f'{HANDOFF_BASE}&action={action}&state={state}{extra}#'


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def request(port, path, *, method='GET', headers=None, data=None):
    h = {'Host': 'llmrouter.quukk.com', **(headers or {})}
    if data is not None:
        h['Content-Type'] = 'application/json'
    with closing(HTTPConnection('127.0.0.1', port, timeout=10)) as conn:
        conn.request(method, path, headers=h, body=None if data is None else json.dumps(data))
        response = conn.getresponse()
        return response.status, response.headers, response.read()


def api(port, path, *, expected=200, **kwargs):
    status, headers, body = request(port, path, **kwargs)
    assert status == expected, (path, status, expected)
    payload = json.loads(body)
    assert payload.get('success', True) == (expected == 200), (path, payload.get('message'))
    return payload, headers


def login(port, account):
    result, headers = api(port, '/api/user/login', method='POST', data=account)
    cookie = SimpleCookie()
    for raw in headers.get_all('Set-Cookie', []):
        cookie.load(raw)
    token = result['data']['access_token']
    return {'Authorization': 'Bearer ' + token,
            'Cookie': 'new_api_refresh=' + cookie['new_api_refresh'].value,
            'Origin': ORIGIN, 'X-Auth-Session': result['data']['session']['sid']}


@contextmanager
def running(command, directory, port, env=None):
    with tempfile.TemporaryFile() as log:
        proc = subprocess.Popen(command, cwd=directory, env=env, stdout=log, stderr=log)
        try:
            for _ in range(150):
                if proc.poll() is not None:
                    raise RuntimeError(f'{command[0]} exited with {proc.returncode}')
                try:
                    if request(port, '/api/status')[0] == 200:
                        break
                except OSError:
                    pass
                time.sleep(.1)
            else:
                raise RuntimeError(f'{command[0]} did not become ready')
            yield
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


class Provider(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path != '/about' or self.headers.get('Upgrade') != 'websocket':
            self.send_error(400)
            return
        self.send_response(101)
        self.send_header('Connection', 'upgrade')
        self.send_header('Upgrade', 'websocket')
        self.end_headers()
        self.wfile.write(b'fixture-upgraded')
        self.close_connection = True

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path != '/v1/chat/completions' or payload.get('model') != MODEL:
            self.send_error(400)
            return
        body = json.dumps({'id': 'chatcmpl-fixture', 'object': 'chat.completion', 'model': MODEL,
                           'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': 'loopback-ok'},
                                        'finish_reason': 'stop'}],
                           'usage': {'prompt_tokens': 4, 'completion_tokens': 1, 'total_tokens': 5}}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def check_navigation(native, edge):
    legacy = {'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8'}

    # Public landing, docs, about, brand, and legal pages remain directly accessible on llmrouter.quukk.com.
    for public_path in ['/', '/?utm=mail', '/?ref=UH7K9M2P', '/docs', '/about', '/privacy-policy', '/user-agreement',
                        '/brand.html']:
        for client in (NAV, legacy):
            status, h, page = request(edge, public_path, headers=client)
            assert status == 200 and '<html' in page.decode(), (public_path, status)
            assert h['Content-Security-Policy'] == CSP
    for brand_path in ['/docs/', '/brand', '/brand/', '/en/brand', '/en/brand/', '/brand-guide']:
        es, eh, _ = request(edge, brand_path, headers=NAV)
        ns, nh, _ = request(native, brand_path, headers=NAV)
        assert (es, eh['Location']) == (ns, nh['Location']), (brand_path, es, eh['Location'], ns, nh['Location'])
        assert 'unihub.quukk.com' not in (eh['Location'] or ''), (brand_path, eh['Location'])

    # Auth, keys, pricing/store, models, wallet, and native user console routes hand off to UniHub.
    destinations = {
        '/sign-up': handoff_url('issue_key', 'llmrouter-signup', '&intent=register'),
        '/sign-up?ref=UH7K9M2P&utm=mail': handoff_url('issue_key', 'llmrouter-signup', '&intent=register&ref=UH7K9M2P'),
        '/sign-up?ref=bad<script>': handoff_url('issue_key', 'llmrouter-signup', '&intent=register'),
        '/sign-in?utm=mail': handoff_url('issue_key', 'llmrouter-signin'),
        '/keys': handoff_url('issue_key', 'llmrouter-keys'),
        '/tokens': handoff_url('issue_key', 'llmrouter-keys'),
        '/console/token': handoff_url('issue_key', 'llmrouter-keys'),
        '/pricing': handoff_url('checkout', 'llmrouter-store'),
        '/pricing/gpt-4o-mini': handoff_url('checkout', 'llmrouter-store'),
        '/store': handoff_url('checkout', 'llmrouter-store'),
        '/models': handoff_url('models', 'llmrouter-models'),
        '/rankings': handoff_url('models', 'llmrouter-models'),
        '/wallet': handoff_url('recharge', 'llmrouter-wallet'),
        '/wallet?pay=success&token=fixture': handoff_url('recharge', 'llmrouter-wallet'),
        '/console/topup?show_history=true': handoff_url('recharge', 'llmrouter-wallet'),
        '/dashboard': handoff_url('issue_key', 'llmrouter-console'),
        '/dashboard/overview?utm=mail': handoff_url('issue_key', 'llmrouter-console'),
        '/usage-logs': handoff_url('issue_key', 'llmrouter-console'),
        '/usage-logs/?pay=success': handoff_url('issue_key', 'llmrouter-console'),
        '/new-ui/deep/page?token=fixture': handoff_url('issue_key', 'llmrouter-console'),
    }
    for path, destination in destinations.items():
        for client in (NAV, legacy):
            status, headers, _ = request(edge, path, headers=client)
            assert (status, headers['Location']) == (302, destination), (path, headers['Location'], destination)
            assert headers['Cache-Control'] == 'no-store' and headers['Referrer-Policy'] == 'no-referrer'
            assert {'Accept', 'Sec-Fetch-Mode', 'Sec-Fetch-Dest', 'Upgrade', 'Cookie'} <= set(headers['Vary'].split(', '))

    for headers in [{**legacy, **FRAME}, {}, {'Accept': '*/*'}, {'Accept': 'application/json'},
                    {'Accept': 'application/json, text/html;q=0.0'}, {**legacy, 'Sec-Fetch-Dest': 'document'},
                    {**legacy, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty'}]:
        status, h, page = request(edge, '/dashboard', headers=headers)
        assert status == 200 and h['Content-Security-Policy'] == CSP and '<html' in page.decode()
        assert 'Sec-Fetch-Dest' in h['Vary'] and request(native, '/dashboard', headers=headers)[2] == page
    assert request(edge, '/', method='HEAD', headers=NAV)[0] == request(native, '/', method='HEAD')[0]

    # Native protocols win even when a browser opens the URL as an HTML document.
    for path in ['/oauth/oidc?code=fixture&state=fixture', '/oauth/github?code=fixture&state=fixture', '/oauth/plugin/fixture/callback',
                 '/user/reset?token=fixture', '/reset', '/dashboard/billing/usage', '/v1/models?x=1',
                 '/api/status', '/%61pi/status', '/x/../api/status', '/api/subscription/epay/return',
                 '/brand/wanliu-tab.svg', '/logo.png']:
        status, h, data = request(edge, path, headers={**NAV, **legacy})
        direct, dh, body = request(native, path, headers=NAV)
        assert (status, h['Location'], h['Content-Type']) == (direct, dh['Location'], dh['Content-Type']), path
        if 'json' not in h['Content-Type']:
            assert data == body, path
        if path == '/logo.png':
            assert h['Content-Security-Policy'] is None and h['Cache-Control'] == dh['Cache-Control']
    print('PASS public pages, UniHub handoff redirects, referral allowlist, native iframe, callbacks and assets')


def check_operator_entry(native, edge):
    status, headers, _ = request(edge, '/operator-console?next=https://example.invalid', headers=NAV)
    assert (status, headers['Location']) == (302, ORIGIN + '/dashboard#')
    assert headers['Cache-Control'] == 'no-store' and headers['Referrer-Policy'] == 'no-referrer'
    cookie = SimpleCookie(headers['Set-Cookie'])['wanliu_native_ui']
    assert cookie.value == '1' and cookie['path'] == '/' and cookie['samesite'] == 'Lax'
    assert cookie['secure'] and cookie['httponly'] and not any(cookie[k] for k in ('domain', 'expires', 'max-age'))
    marker = {'Cookie': 'wanliu_native_ui=1'}
    for path in ('/dashboard', '/sign-in', '/channel', '/oauth/oidc'):
        status, h, page = request(edge, path, headers={**NAV, **marker})
        assert status == 200 and page == request(native, path)[2], path
        if path != '/oauth/oidc':
            assert 'Cookie' in h['Vary']
    assert request(edge, '/dashboard', headers={**NAV, 'Cookie': 'wanliu_native_ui=0'})[0] == 302
    status, h, _ = request(edge, '/operator-console', method='POST')
    assert status == 405 and h['Set-Cookie'] is None
    api(edge, '/api/channel/', headers=marker, expected=401)
    print('PASS operator entry, fixed destination, native login and anonymous channel authorization')


def check_upgrade(edge):
    # Even a presentation-route match must preserve the existing upgrade proxy.
    with socket.create_connection(('127.0.0.1', edge), timeout=5) as sock:
        sock.sendall(b'GET /about HTTP/1.1\r\nHost: llmrouter.quukk.com\r\nConnection: Upgrade\r\n'
                     b'Upgrade: websocket\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n')
        with sock.makefile('rb') as stream:
            assert stream.readline().startswith(b'HTTP/1.1 101')
            while (line := stream.readline()) not in (b'\r\n', b''):
                pass
            assert stream.read(16) == b'fixture-upgraded'
    print('PASS 101 upgrade and tunnel payload')


def main():
    executable = Path(os.environ['WANLIU_GATEWAY_BIN']).resolve(strict=True)
    nginx = os.environ.get('NGINX_BIN', 'nginx')
    with ExitStack() as stack:
        directory = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        (directory / 'logs').mkdir()
        provider = ThreadingHTTPServer(('127.0.0.1', 0), Provider)
        threading.Thread(target=provider.serve_forever, daemon=True).start()
        stack.callback(provider.server_close)
        stack.callback(provider.shutdown)
        native = free_port()
        db = directory / 'wanliu.sqlite'
        env = {'PATH': os.environ['PATH'], 'HOST': '127.0.0.1', 'PORT': str(native), 'SQLITE_PATH': str(db),
               'SESSION_SECRET': secrets.token_hex(32), 'SESSION_COOKIE_SECURE': 'true',
               'SESSION_COOKIE_TRUSTED_URL': ORIGIN, 'TRUSTED_PROXIES': 'none',
               'HTTP_PROXY': 'http://127.0.0.1:1', 'HTTPS_PROXY': 'http://127.0.0.1:1', 'NO_PROXY': '127.0.0.1'}
        stack.enter_context(running([executable], directory, native, env))
        admin = {'username': 'fixtureadmin', 'password': secrets.token_urlsafe(24)}
        member = {'username': 'fixtureuser', 'password': secrets.token_urlsafe(24)}
        api(native, '/api/setup', method='POST', data={**admin, 'confirmPassword': admin['password']})
        api(native, '/api/user/register', method='POST', data=member)
        prior = login(native, member)
        root = login(native, admin)
        model_key = secrets.token_hex(24)
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute('UPDATE users SET quota=1000000 WHERE username=?', (member['username'],))
            conn.execute('INSERT INTO tokens(user_id, key, name, unlimited_quota) '
                         'SELECT id, ?, ?, 1 FROM users WHERE username=?', (model_key, 'fixture', member['username']))
        api(native, '/api/channel/', method='POST', headers=root, data={
            'mode': 'single', 'channel': {'type': 1, 'name': 'fixture', 'key': 'fixture', 'models': MODEL,
                                          'group': 'default', 'base_url': f'http://127.0.0.1:{provider.server_port}'}})

        edge = free_port()
        conf = directory / 'nginx.conf'
        conf.write_text(f'''daemon off;
pid logs/nginx.pid;
events {{}}
http {{
    access_log off;
    client_body_temp_path body;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    uwsgi_temp_path uwsgi;
    scgi_temp_path scgi;
    include "{ROOT}/navigation.http.conf";
    map $http_upgrade $fixture_connection {{ default upgrade; "" close; }}
    map $http_upgrade $fixture_backend {{ default 127.0.0.1:{native}; websocket 127.0.0.1:{provider.server_port}; }}
    server {{
        listen 127.0.0.1:{edge};
        server_name llmrouter.quukk.com;
        include "{ROOT}/navigation.server.conf";
        include "{ROOT}/headers.inc";
        location / {{
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection $fixture_connection;
            proxy_pass http://$fixture_backend;
        }}
    }}
}}''')
        args = [nginx, '-p', str(directory) + '/', '-c', str(conf)]
        subprocess.run([*args, '-t'], check=True)
        stack.enter_context(running(args, directory, edge))
        check_operator_entry(native, edge)
        check_navigation(native, edge)
        check_upgrade(edge)

        api(edge, '/api/user/self', headers={**prior, **NAV})
        fresh = login(edge, member)
        api(edge, '/api/channel/', headers={**fresh, **FRAME}, expected=403)
        api(edge, '/api/channel/', headers={**fresh, 'Cookie': fresh['Cookie'] + '; wanliu_native_ui=1'}, expected=403)
        api(edge, '/api/channel/', headers=root)
        api(edge, '/api/user/auth/refresh', method='POST', headers={**fresh, 'Origin': 'https://wrong.invalid'},
            expected=403)
        refreshed, h = api(edge, '/api/user/auth/refresh', method='POST', headers=prior)
        assert refreshed['data']['user']['username'] == member['username'] and 'HttpOnly' in h['Set-Cookie']
        api(edge, '/api/user/auth/logout', method='POST', headers=fresh)
        api(edge, '/api/user/self', headers=fresh, expected=401)
        api(edge, '/api/user/auth/refresh', method='POST', headers=fresh, expected=401)
        print('PASS existing and new ordinary sessions, operator channel list, RBAC, origin, refresh and logout')

        key = {'Authorization': 'Bearer sk-' + model_key}
        api(edge, '/v1/models', headers=key)
        relay, _ = api(edge, '/v1/chat/completions', method='POST', headers=key, data={
            'model': MODEL, 'messages': [{'role': 'user', 'content': 'ping'}], 'max_tokens': 8})
        assert relay['choices'][0]['message']['content'] == 'loopback-ok'
        assert request(edge, '/v1/models', headers=NAV)[0] == 401
        print('PASS native API key, model list, inference via local provider, missing key')


if __name__ == '__main__':
    main()

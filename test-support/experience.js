import assert from 'node:assert/strict';

// Each fixture owns an issuer and signs its own ID tokens after the interaction.
export function mockExperience(onAuthorization, code) {
  let callback;
  return async (request, response) => {
    const url = new URL(request.url, 'http://' + request.headers.host);
    if (url.pathname === '/oidc/auth') {
      onAuthorization(url);
      callback = new URL(url.searchParams.get('redirect_uri'));
      callback.search = new URLSearchParams({ state: url.searchParams.get('state'), code });
      response.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=fixture; Path=/; HttpOnly' }).end();
      return true;
    }
    if (url.pathname === '/oidc/auth/resume') {
      assert.equal(request.headers.cookie, 'interaction=fixture');
      response.writeHead(303, { location: callback.href }).end();
      return true;
    }
    if (!url.pathname.startsWith('/api/experience')) return false;
    assert.equal(request.headers.cookie, 'interaction=fixture');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    let result;
    if (url.pathname === '/api/experience') {
      assert.equal(request.method, 'PUT');
      assert.ok(['Register', 'SignIn'].includes(body.interactionEvent));
    } else if (url.pathname.includes('/verification/')) {
      assert.equal(body.identifier.type, 'username');
      if (body.password !== 'fixture-password') {
        response.writeHead(422).end('{}');
        return true;
      }
      result = { verificationId: 'fixture-id' };
    } else if (url.pathname.endsWith('/identification')) {
      assert.equal(body.verificationId, 'fixture-id');
    } else if (url.pathname.endsWith('/submit')) {
      result = { redirectTo: new URL('/oidc/auth/resume', url).href };
    } else {
      throw new Error('Unexpected experience endpoint');
    }
    response.writeHead(result ? 200 : 204, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    return true;
  };
}

export async function startLogin(app, url = '/login') {
  const form = await app.inject(url);
  assert.equal(form.statusCode, 200);
  assert.equal(form.headers.location, undefined);
  const csrf = form.body.match(/name="csrf" value="([^"]+)"/)[1];
  const cookie = form.cookies[0];
  const response = await app.inject({
    method: 'POST', url: url.split('?')[0], cookies: { [cookie.name]: cookie.value },
    payload: { csrf, username: 'fixture-user', password: 'fixture-password' },
  });
  assert.equal(response.statusCode, 303);
  assert.match(response.headers.location, /^\/auth\/callback\?/);
  return response;
}

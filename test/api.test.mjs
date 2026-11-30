import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../src/api.mjs';

const admin = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const member = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const env = {
  CIG_ADMIN_IDS: admin,
  CIG_ALLOWED_ORIGINS: 'http://localhost:5173',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_test',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test'
};
const fixture = () => {
  const users = new Map([[admin, { id: admin }], [member, { id: member }]]);
  const handle = createApi(env, async (url, options) => {
    const path = url.pathname.replace('/auth/v1', '');
    if (path === '/user') {
      assert.equal(options.headers.apikey, env.SUPABASE_PUBLISHABLE_KEY);
      const id = options.headers.Authorization.slice(7);
      return users.has(id) ? Response.json({ id }) : Response.json({}, { status: 401 });
    }
    assert.equal(options.headers.apikey, env.SUPABASE_SECRET_KEY);
    assert.equal(options.headers.Authorization, undefined);
    if (path === '/admin/users') {
      assert.equal(url.searchParams.get('per_page'), '50');
      return Response.json({ users: [...users.values()] });
    }
    const user = users.get(path.split('/').at(-1));
    if (!user) return Response.json({}, { status: 404 });
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      if (body.app_metadata) {
        user.app_metadata = { ...user.app_metadata, ...body.app_metadata };
      } else {
        user.banned_until = body.ban_duration === 'none'
          ? null : new Date(Date.now() + 3600000).toISOString();
      }
    }
    return Response.json(user);
  });
  return (path, { token, blocked, method = 'GET', headers = {}, body } = {}) => {
    if (token) headers.Authorization = `Bearer ${token}`;
    const payload = body ?? (blocked === undefined ? undefined : { blocked });
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    return handle(new Request(`http://localhost${path}`, {
      method, headers, body: payload === undefined ? undefined : JSON.stringify(payload)
    }));
  };
};

test('public health, CORS and authentication boundaries', async () => {
  const request = fixture();
  assert.equal((await request('/api/health')).status, 200);
  assert.equal((await request('/api/me')).status, 401);
  assert.equal((await request('/api/me', { token: 'invalid' })).status, 401);
  const preflight = await request('/api/admin/users', {
    method: 'OPTIONS', headers: { Origin: 'http://localhost:5173' }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.equal((await request('/api/health', { headers: { Origin: 'https://other.test' } })).status, 403);
});

test('admins can list, block and reactivate members, including active sessions', async () => {
  const request = fixture();
  const list = '/api/admin/users';
  const update = (id, blocked, token = admin) => request(`${list}?id=${id}`, {
    token, blocked, method: 'PATCH'
  });

  assert.equal((await request(list, { token: member })).status, 403);
  assert.equal((await update(member, true, member)).status, 403);
  assert.equal((await update(admin, true)).status, 403);
  assert.equal((await update(member, 'true')).status, 400);
  const accounts = await (await request(list, { token: admin })).json();
  assert.deepEqual(accounts.users.map(user => user.role), ['admin', 'member']);
  assert.equal((await (await update(member, true)).json()).blocked, true);
  assert.equal((await request('/api/me', { token: member })).status, 403);
  assert.equal((await (await update(member, false)).json()).blocked, false);
  assert.equal((await request('/api/me', { token: member })).status, 200);
});

test('only the initial admin can grant or revoke admin rights, effective on the same session', async () => {
  const request = fixture();
  const route = '/api/admin/users';
  const changeRole = (token, id, role) => request(`${route}?id=${id}`, {
    token, method: 'PATCH', body: { role }
  });

  assert.equal((await changeRole(member, member, 'admin')).status, 403);
  assert.equal((await changeRole(admin, admin, 'member')).status, 403);
  const promoted = await (await changeRole(admin, member, 'admin')).json();
  assert.equal(promoted.role, 'admin');
  assert.equal(promoted.canManageRoles, false);
  assert.equal((await request(route, { token: member })).status, 200);
  assert.equal((await changeRole(member, member, 'member')).status, 403);
  assert.equal((await (await changeRole(admin, member, 'member')).json()).role, 'member');
  assert.equal((await request(route, { token: member })).status, 403);
});

test('a read-only admin can list accounts but cannot invite, block or delete them', async () => {
  const request = fixture();
  const route = '/api/admin/users';
  const target = route + '?id=' + member;
  const assigned = await request(target, {
    token: admin, method: 'PATCH', body: { role: 'admin', permissions: 'read' }
  });
  assert.equal((await assigned.json()).permissions, 'read');
  assert.equal((await request(route, { token: member })).status, 200);
  assert.equal((await request(route, { token: member, method: 'POST', body: { email: 'test@example.com' } })).status, 403);
  assert.equal((await request(route + '?id=' + admin, { token: member, method: 'PATCH', blocked: true })).status, 403);
  assert.equal((await request(route + '?id=' + admin, { token: member, method: 'DELETE' })).status, 403);
});

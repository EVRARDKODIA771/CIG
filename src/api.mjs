const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const csv = (value = '') => new Set(value.split(',').map(item => item.trim()).filter(Boolean));

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function account(user, admins) {
  const canManageRoles = admins.has(user.id) || user.app_metadata?.cig_role === 'super_admin';
  return {
    id: user.id,
    email: user.email ?? null,
    role: canManageRoles || user.app_metadata?.cig_role === 'admin' ? 'admin' : 'member',
    canManageRoles,
    protectedAdmin: admins.has(user.id),
    permissions: canManageRoles ? 'write' : user.app_metadata?.cig_permissions === 'read' ? 'read' : 'write',
    fullName: typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : null,
    blocked: Date.parse(user.banned_until) > Date.now(),
    createdAt: user.created_at ?? null,
    lastSignInAt: user.last_sign_in_at ?? null
  };
}

export function createApi(env = process.env, fetchAuth = fetch) {
  const admins = csv(env.CIG_ADMIN_IDS?.toLowerCase());
  const origins = csv(env.CIG_ALLOWED_ORIGINS);

  async function auth(path, { method = 'GET', token, body, admin = false } = {}) {
    const key = admin ? env.SUPABASE_SECRET_KEY : env.SUPABASE_PUBLISHABLE_KEY;
    if (!env.SUPABASE_URL || !key || (admin && !key.startsWith('sb_secret_'))) {
      throw new ApiError(503, 'auth_not_configured');
    }

    const headers = { apikey: key };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';

    const response = await fetchAuth(new URL(`/auth/v1${path}`, env.SUPABASE_URL), {
      method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      if (response.status === 429) throw new ApiError(429, 'try_again_later');
      if (!admin && [401, 403, 404].includes(response.status)) {
        throw new ApiError(401, 'invalid_session');
      }
      if (admin && [400, 409, 422].includes(response.status)) throw new ApiError(response.status, 'account_operation_rejected');
      if (admin && response.status === 404) throw new ApiError(404, 'user_not_found');
      throw new ApiError(502, 'auth_unavailable');
    }
    const data = await response.text();
    return data ? JSON.parse(data) : null;
  }

  async function currentAccount(request) {
    const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '');
    if (!token) throw new ApiError(401, 'missing_session');
    const identity = await auth('/user', { token: token[1] });
    if (!uuid.test(identity.id)) throw new ApiError(401, 'invalid_session');

    const user = await auth(`/admin/users/${identity.id}`, { admin: true }).catch(error => {
      if (error instanceof ApiError && error.status === 404) {
        throw new ApiError(401, 'invalid_session');
      }
      throw error;
    });
    const current = account(user, admins);
    if (current.blocked) throw new ApiError(403, 'account_blocked');
    return current;
  }

  return async function handle(request) {
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    const origin = request.headers.get('origin');
    const respond = (body, status = 200) => Response.json(body, { status, headers });

    if (origin && !origins.has(origin)) return respond({ error: 'origin_denied' }, 403);
    if (origin) headers.set('Access-Control-Allow-Origin', origin);
    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      return new Response(null, { status: 204, headers });
    }

    const { pathname, searchParams } = new URL(request.url);

    try {
      if (request.method === 'GET' && pathname === '/api/health') return respond({ ok: true });
      if (request.method === 'GET' && pathname === '/api/me') {
        return respond(await currentAccount(request));
      }

      const list = request.method === 'GET' && pathname === '/api/admin/users';
      const update = ['POST', 'PATCH', 'DELETE'].includes(request.method) && pathname === '/api/admin/users';
      if (!list && !update) return respond({ error: 'route_not_found' }, 404);

      const current = await currentAccount(request);
      if (current.role !== 'admin') throw new ApiError(403, 'admin_required');

      if (list) {
        const page = Number(searchParams.get('page') ?? '1');
        if (!Number.isSafeInteger(page) || page < 1 || page > 10000) {
          throw new ApiError(400, 'invalid_page');
        }
        const { users } = await auth(`/admin/users?page=${page}&per_page=50`, { admin: true });
        // Keep the same page size on each upstream request so offsets stay consistent.
        return respond({ page, hasMore: users.length === 50, users: users.map(user => account(user, admins)) });
      }

      if (current.permissions !== 'write') throw new ApiError(403, 'write_required');

      if (request.method === 'POST') {
        const payload = await request.json().catch(() => null);
        const email = typeof payload?.email === 'string' ? payload.email.trim() : '';
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new ApiError(400, 'invalid_email');
        }
        await auth('/invite', { method: 'POST', admin: true, body: { email } });
        return respond({ invited: true }, 201);
      }

      const id = (searchParams.get('id') ?? '').toLowerCase();
      if (!uuid.test(id)) throw new ApiError(400, 'invalid_user_id');
      if (admins.has(id) || current.id === id) throw new ApiError(403, 'admin_account_protected');

      if (request.method === 'DELETE') {
        if (!current.canManageRoles) throw new ApiError(403, 'role_management_required');
        const target = await auth(`/admin/users/${id}`, { admin: true });
        if (account(target, admins).role === 'admin') throw new ApiError(403, 'admin_account_protected');
        await auth(`/admin/users/${id}`, { method: 'DELETE', admin: true });
        return respond({ deleted: true });
      }
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
        throw new ApiError(415, 'json_required');
      }
      const payload = await request.json().catch(() => null);
      const keys = Object.keys(payload ?? {});
      if (keys.length !== 1 && !(keys.length === 2 && keys.includes('role') && keys.includes('permissions'))) {
        throw new ApiError(400, 'invalid_update');
      }

      let body;
      if (keys.includes('role') && ['super_admin', 'admin', 'member'].includes(payload.role)) {
        if (!current.canManageRoles) throw new ApiError(403, 'role_management_required');
        const permissions = payload.permissions ?? 'write';
        if (!['read', 'write'].includes(permissions)) throw new ApiError(400, 'invalid_update');
        if (payload.role === 'super_admin') {
          const target = await auth(`/admin/users/${id}`, { admin: true });
          if (account(target, admins).blocked) throw new ApiError(403, 'account_blocked');
        }
        body = { app_metadata: { cig_role: payload.role, cig_permissions: permissions } };
      } else if (keys[0] === 'blocked' && typeof payload.blocked === 'boolean') {
        const target = account(await auth(`/admin/users/${id}`, { admin: true }), admins);
        if (target.canManageRoles || (!current.canManageRoles && target.role === 'admin')) {
          throw new ApiError(403, 'admin_account_protected');
        }
        body = { ban_duration: payload.blocked ? '876000h' : 'none' };
      } else if (keys[0] === 'fullName' && typeof payload.fullName === 'string') {
        if (!current.canManageRoles) throw new ApiError(403, 'role_management_required');
        const fullName = payload.fullName.trim();
        if (fullName.length < 2 || fullName.length > 120) throw new ApiError(400, 'invalid_update');
        const target = await auth(`/admin/users/${id}`, { admin: true });
        if (account(target, admins).role === 'admin') throw new ApiError(403, 'admin_account_protected');
        body = { user_metadata: { full_name: fullName } };
      } else {
        throw new ApiError(400, 'invalid_update');
      }

      const user = await auth(`/admin/users/${id}`, {
        method: 'PUT', admin: true, body
      });
      return respond(account(user, admins));
    } catch (error) {
      if (error instanceof ApiError) return respond({ error: error.message }, error.status);
      return respond({ error: 'auth_unavailable' }, 502);
    }
  };
}

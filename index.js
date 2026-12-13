const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query, ensureSchema } = require('../lib/db');

const COOKIE = 'bl_session';
const MAX_AGE = 60 * 60 * 24 * 7; // 7 days
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET must be set (32+ characters)');
  return s;
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(token, maxAge = MAX_AGE) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

async function currentUser(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  try {
    const { uid } = jwt.verify(token, secret());
    const rows = await query('select id, name, email, business, role, active from users where id = $1', [uid]);
    return rows[0] && rows[0].active ? rows[0] : null;
  } catch {
    return null;
  }
}

function requireUser(user) {
  if (!user) throw new HttpError(401, 'Please sign in');
  return user;
}
function requireAdmin(user) {
  requireUser(user);
  if (user.role !== 'superadmin') throw new HttpError(403, 'Admins only');
  return user;
}

function str(v, name, min, max) {
  if (typeof v !== 'string') throw new HttpError(400, `${name} is required`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `${name} must be ${min}-${max} characters`);
  return s;
}

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, business: u.business, role: u.role };
}

const TX_COLS = `id, type, amount::float8 as amount, category, description, date::text as date`;

async function listTransactions(userId) {
  return query(`select ${TX_COLS} from transactions where user_id = $1 order by date desc, id desc limit 5000`, [userId]);
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
  const parts = path.split('/');
  const method = req.method;
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    // Together with SameSite=Strict cookies this blocks cross-site form posts.
    if (!(req.headers['content-type'] || '').includes('application/json') && method !== 'DELETE') {
      throw new HttpError(415, 'JSON required');
    }
  }

  await ensureSchema();

  // ---------- auth ----------
  if (path === 'auth/register' && method === 'POST') {
    const name = str(body.name, 'Name', 2, 80);
    const business = str(body.business || 'My Business', 'Business name', 1, 80);
    const email = str(body.email, 'Email', 5, 120).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
    if (password.length < 8 || password.length > 100) throw new HttpError(400, 'Password must be 8-100 characters');
    const exists = await query('select 1 from users where email = $1', [email]);
    if (exists.length) throw new HttpError(409, 'An account with that email already exists');
    const hash = await bcrypt.hash(password, 11);
    const rows = await query(
      `insert into users (name, email, business, password_hash) values ($1,$2,$3,$4)
       on conflict (email) do nothing
       returning id, name, email, business, role`,
      [name, email, business, hash]
    );
    if (!rows[0]) throw new HttpError(409, 'An account with that email already exists');
    const token = jwt.sign({ uid: rows[0].id }, secret(), { expiresIn: MAX_AGE });
    return send(res, 201, { user: publicUser(rows[0]) }, { 'Set-Cookie': sessionCookie(token) });
  }

  if (path === 'auth/login' && method === 'POST') {
    const email = str(body.email, 'Email', 3, 120).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const recent = await query(
      `select count(*)::int as n from login_attempts where email = $1 and created_at > now() - interval '15 minutes'`,
      [email]
    );
    if (recent[0].n >= 8) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    const rows = await query('select * from users where email = $1', [email]);
    const u = rows[0];
    // Always run a compare so response time doesn't reveal whether the email exists.
    const ok = await bcrypt.compare(password, u ? u.password_hash : '$2a$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi');
    if (!u || !ok) {
      await query('insert into login_attempts (email) values ($1)', [email]);
      await query(`delete from login_attempts where created_at < now() - interval '1 day'`);
      throw new HttpError(401, 'Incorrect email or password');
    }
    if (!u.active) throw new HttpError(403, 'This account has been suspended');
    const token = jwt.sign({ uid: u.id }, secret(), { expiresIn: MAX_AGE });
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(token) });
  }

  if (path === 'auth/logout' && method === 'POST') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (path === 'me' && method === 'GET') {
    const user = await currentUser(req);
    return send(res, 200, { user: user ? publicUser(user) : null });
  }

  // ---------- transactions (own data only) ----------
  if (path === 'transactions' && method === 'GET') {
    const user = requireUser(await currentUser(req));
    return send(res, 200, { transactions: await listTransactions(user.id) });
  }

  if (path === 'transactions' && method === 'POST') {
    const user = requireUser(await currentUser(req));
    const type = body.type;
    if (type !== 'income' && type !== 'expense') throw new HttpError(400, 'Type must be income or expense');
    const amount = Number(body.amount);
    if (!isFinite(amount) || amount <= 0 || amount > 1e12) throw new HttpError(400, 'Enter an amount greater than zero');
    const category = str(body.category, 'Category', 1, 40);
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';
    if (!validDate(body.date)) throw new HttpError(400, 'Enter a valid date');
    const rows = await query(
      `insert into transactions (user_id, type, amount, category, description, date)
       values ($1,$2,$3,$4,$5,$6) returning ${TX_COLS}`,
      [user.id, type, Math.round(amount * 100) / 100, category, description, body.date]
    );
    return send(res, 201, { transaction: rows[0] });
  }

  if (parts[0] === 'transactions' && parts[1] && method === 'DELETE') {
    const user = requireUser(await currentUser(req));
    const id = parseInt(parts[1], 10);
    if (!id) throw new HttpError(400, 'Bad id');
    await query('delete from transactions where id = $1 and user_id = $2', [id, user.id]);
    return send(res, 200, { ok: true });
  }

  // ---------- super admin ----------
  if (path === 'admin/users' && method === 'GET') {
    requireAdmin(await currentUser(req));
    const users = await query(
      `select u.id, u.name, u.email, u.business, u.role, u.active, u.created_at::text as created_at,
              count(t.id)::int as tx_count,
              coalesce(sum(case when t.type='income' then t.amount end),0)::float8 as income,
              coalesce(sum(case when t.type='expense' then t.amount end),0)::float8 as expense
       from users u left join transactions t on t.user_id = u.id
       group by u.id order by u.created_at desc`
    );
    return send(res, 200, { users });
  }

  if (parts[0] === 'admin' && parts[1] === 'users' && parts[2]) {
    const admin = requireAdmin(await currentUser(req));
    const id = parseInt(parts[2], 10);
    if (!id) throw new HttpError(400, 'Bad id');
    const target = (await query('select id, role from users where id = $1', [id]))[0];
    if (!target) throw new HttpError(404, 'User not found');

    if (parts[3] === 'transactions' && method === 'GET') {
      return send(res, 200, { transactions: await listTransactions(id) });
    }
    if (target.id === admin.id || target.role === 'superadmin') {
      throw new HttpError(400, 'The super admin account cannot be changed here');
    }
    if (parts[3] === 'status' && method === 'POST') {
      await query('update users set active = $1 where id = $2', [!!body.active, id]);
      return send(res, 200, { ok: true });
    }
    if (!parts[3] && method === 'DELETE') {
      await query('delete from users where id = $1', [id]);
      return send(res, 200, { ok: true });
    }
  }

  throw new HttpError(404, 'Not found');
}

module.exports = async (req, res) => {
  try {
    await route(req, res);
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: 'Something went wrong on the server' });
  }
};

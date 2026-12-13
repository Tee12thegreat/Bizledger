const { neon } = require('@neondatabase/serverless');
const bcrypt = require('bcryptjs');

let sql;
function getSql() {
  if (!sql) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}

// Parameterised queries only: query('select * from users where id=$1', [id])
async function query(text, params = []) {
  return getSql().query(text, params);
}

const SCHEMA = [
  `create table if not exists users (
    id serial primary key,
    name text not null,
    email text not null unique,
    business text not null default '',
    password_hash text not null,
    role text not null default 'user' check (role in ('user','superadmin')),
    active boolean not null default true,
    created_at timestamptz not null default now()
  )`,
  `create table if not exists transactions (
    id serial primary key,
    user_id int not null references users(id) on delete cascade,
    type text not null check (type in ('income','expense')),
    amount numeric(14,2) not null check (amount > 0),
    category text not null,
    description text not null default '',
    date date not null,
    created_at timestamptz not null default now()
  )`,
  `create index if not exists tx_user_date on transactions (user_id, date desc)`,
  `create table if not exists login_attempts (
    id serial primary key,
    email text not null,
    created_at timestamptz not null default now()
  )`,
  `create index if not exists la_email_time on login_attempts (email, created_at)`
];

// The super admin is created / kept in sync from environment variables.
async function seedSuperAdmin() {
  const email = (process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD || '';
  if (!email || !password) return;
  const rows = await query('select id, role, password_hash from users where email = $1', [email]);
  if (rows[0] && rows[0].role === 'superadmin' && (await bcrypt.compare(password, rows[0].password_hash))) return;
  const hash = await bcrypt.hash(password, 11);
  await query(
    `insert into users (name, email, business, password_hash, role, active)
     values ('Super Admin', $1, 'Platform', $2, 'superadmin', true)
     on conflict (email) do update
       set password_hash = excluded.password_hash, role = 'superadmin', active = true`,
    [email, hash]
  );
}

let ready;
function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      for (const stmt of SCHEMA) await query(stmt);
      await seedSuperAdmin();
    })().catch((err) => {
      ready = null; // retry on next request
      throw err;
    });
  }
  return ready;
}

module.exports = { query, ensureSchema };

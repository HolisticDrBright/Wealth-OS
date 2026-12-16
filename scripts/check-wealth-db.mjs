// Disposable in-memory Postgres only. Supply PGLITE_MODULE when installed outside the repository.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const {PGlite}=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')
const db=new PGlite()
const a='11111111-1111-4111-8111-111111111111', b='22222222-2222-4222-8222-222222222222'
const run=sql=>db.exec(sql)
const val=async sql=>Object.values((await db.query(sql)).rows[0])[0]
await run(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; grant usage on schema auth to authenticated;
create function auth.uid() returns uuid language sql as 'select current_setting(''app.uid'')::uuid';
create table auth.users(id uuid primary key);
insert into auth.users values ('${a}'),('${b}');
create table transactions(user_id uuid,date date,type text,amount numeric);
create table alerts(user_id uuid,type text,title text,body text,severity text,action_url text);
grant select on transactions to service_role;
grant insert on alerts to service_role;
create table user_followed_traders(user_id uuid,trader_id uuid,max_daily_copy_usd numeric,auto_copy_enabled boolean);
create table user_copied_positions(user_id uuid,trader_id uuid,trader_trade_id uuid,notional_value numeric,opened_at timestamptz);
insert into user_followed_traders values ('${a}','${b}',100,true);`)
for(const path of ['20261215_copy_reservation.sql','20261216_wealth_reviews.sql'])
  await run(readFileSync(new URL('../supabase/migrations/'+path,import.meta.url),'utf8'))
const insert=(id,n)=>run(`insert into user_copied_positions values ('${a}','${b}',${id},${n},now()-interval '1 day')`)
await insert("'"+a+"'",60)
await assert.rejects(insert("'"+a+"'",1),/duplicate/)
await assert.rejects(insert('gen_random_uuid()',41),/limit exceeded/)
await insert('gen_random_uuid()',40)
await assert.rejects(insert('gen_random_uuid()',-10),/invalid/)
await run(`insert into transactions values ('${a}',date_trunc('month',now())::date-1,'income',200),('${b}',date_trunc('month',now())::date-1,'expense',40);
set role service_role;`)
assert.equal(Number(await val('select refresh_wealth_reviews()')),2)
assert.equal(Number(await val('select refresh_wealth_reviews()')),0)
await run(`reset role; insert into transactions values ('${a}',date_trunc('month',now())::date-1,'expense',30); set role service_role;`)
assert.equal(Number(await val('select refresh_wealth_reviews()')),0)
await run('reset role')
assert.equal(Number(await val('select count(*) from alerts')),2)
await run(`set role authenticated; set app.uid='${a}';`)
assert.equal(Number(await val('select count(*) from wealth_reviews')),1)
assert.equal(Number(await val('select income-expenses from wealth_reviews')),170)
await assert.rejects(run('select refresh_wealth_reviews()'),/permission denied/)
const book=id=>run(`insert into wealth_books values ('${id}','2026-11-01','Practice',500,10,200,50,0,now())`)
await book(a)
await assert.rejects(book(b),/row-level/)
await run(`set app.uid='${b}'`)
assert.equal(Number(await val('select count(*) from wealth_books')),0)
await run('reset role; set role anon')
await assert.rejects(run('select * from wealth_books'),/permission denied/)
await db.close()
console.log('PASS: copy reservations, duplicate and cap checks, two owners, monthly refresh, late posting, alert deduplication, role isolation')

-- 069 call-outs: the row-security rules, against a REAL Postgres.
--
-- Run with:  bash test/sql/run.sh
--
-- These are not in `npm test` because they need a live Postgres, the same
-- reason the permissions browser harness sits outside that glob. They are the
-- only proof that the one permission widening in this project — a rep may
-- create a call-out — is as narrow as it is meant to be. 26 assertions.
--
-- TWO TRAPS this file was written around, both of which produced a confident
-- wrong answer first:
--   * An UPDATE inside a helper function and a SELECT of its result CANNOT
--     share one statement. The subquery reads the statement's snapshot, taken
--     BEFORE the function ran, so it sees the old value, the assertion raises,
--     and the UPDATE rolls back with it — which reads exactly like "the policy
--     refused the write". Split them.
--   * A mutation that fails to APPLY reports a full pass, which is
--     indistinguishable from "this guard does not matter". Assert the
--     mutation landed before trusting what the run says.

\set ON_ERROR_STOP on
SET client_min_messages = notice;

CREATE OR REPLACE FUNCTION ok(cond BOOLEAN, what TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF cond THEN RAISE NOTICE 'ok   %', what;
  ELSE RAISE EXCEPTION 'FAIL %', what; END IF;
END $$;
-- Did this statement get refused? Returns true when it threw.
CREATE OR REPLACE FUNCTION refused(sql TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN EXECUTE sql; RETURN FALSE; EXCEPTION WHEN OTHERS THEN RETURN TRUE; END $$;

-- Roster: an admin, a challenger, an invitee, and a bystander.
DELETE FROM competitions; DELETE FROM profiles; DELETE FROM auth.users;
INSERT INTO auth.users (id,email) VALUES
 ('00000000-0000-0000-0000-0000000000a1','a@t.com'),
 ('00000000-0000-0000-0000-0000000000b1','r1@t.com'),
 ('00000000-0000-0000-0000-0000000000b2','r2@t.com'),
 ('00000000-0000-0000-0000-0000000000b3','r3@t.com');
INSERT INTO profiles (id, auth_id, name, email, role, is_admin, active) VALUES
 ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000a1','Admin','a@t.com','admin',TRUE,TRUE),
 ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b1','Challenger','r1@t.com','rep',FALSE,TRUE),
 ('00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000b2','Invitee','r2@t.com','rep',FALSE,TRUE),
 ('00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000b3','Bystander','r3@t.com','rep',FALSE,TRUE);

-- An ordinary admin contest, as every existing row looks after 069.
INSERT INTO competitions (id, name, metric, type, start_date, end_date)
VALUES ('00000000-0000-0000-0000-00000000c001','Admin Contest','revenue','individual','2027-01-01','2027-01-31');

\echo '--- a REP creating a call-out ---'
SET ROLE authenticated; SET test.uid = '00000000-0000-0000-0000-0000000000b1';

SELECT ok(NOT refused($x$
  INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state,callout_invites,callout_rule)
  VALUES ('00000000-0000-0000-0000-00000000c002','Duel','revenue','matchup','2027-01-01','2027-01-31',
          'callout','00000000-0000-0000-0000-0000000000b1','pending_accept',
          '["00000000-0000-0000-0000-0000000000b2"]'::jsonb,'all') $x$),
  'a rep CAN create their own call-out');

SELECT ok(refused($x$
  INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state)
  VALUES ('00000000-0000-0000-0000-00000000c003','Self approved','revenue','matchup','2027-01-01','2027-01-31',
          'callout','00000000-0000-0000-0000-0000000000b1','active') $x$),
  'a rep CANNOT self-approve (insert straight to active)');

SELECT ok(refused($x$
  INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state)
  VALUES ('00000000-0000-0000-0000-00000000c004','Fake admin','revenue','individual','2027-01-01','2027-01-31',
          'admin','00000000-0000-0000-0000-0000000000b1','pending_accept') $x$),
  'a rep CANNOT create an admin contest');

SELECT ok(refused($x$
  INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state)
  VALUES ('00000000-0000-0000-0000-00000000c005','Forged','revenue','matchup','2027-01-01','2027-01-31',
          'callout','00000000-0000-0000-0000-0000000000b2','pending_accept') $x$),
  'a rep CANNOT create one in someone else''s name');

UPDATE competitions SET name='Hacked' WHERE id='00000000-0000-0000-0000-00000000c001';
SELECT ok((SELECT name FROM competitions WHERE id='00000000-0000-0000-0000-00000000c001') = 'Admin Contest',
  'a rep CANNOT edit an admin contest (the row-security policy matches nothing)');

UPDATE competitions SET name='Duel v2' WHERE id='00000000-0000-0000-0000-00000000c002';
SELECT ok((SELECT name FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002')='Duel v2',
  'the challenger CAN edit their own call-out while pending');

SELECT ok(refused($x$ UPDATE competitions SET callout_state='active' WHERE id='00000000-0000-0000-0000-00000000c002' $x$),
  'flipping your own call-out to active is REFUSED by the WITH CHECK');
SELECT ok((SELECT callout_state FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002') = 'pending_accept',
  'and it really is still pending afterwards');

\echo '--- who can SEE a pending call-out ---'
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002')=1, 'the challenger sees their own');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002')=1, 'the INVITEE sees it');
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002')=0, 'a BYSTANDER does NOT see a pending call-out');
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c001')=1, 'control: the bystander DOES see the admin contest');
SET test.uid = '00000000-0000-0000-0000-0000000000a1';
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002')=1, 'an ADMIN sees it');

\echo '--- responding ---'
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok(refused($x$ SELECT respond_to_callout('00000000-0000-0000-0000-00000000c002',TRUE) $x$),
  'someone NOT invited cannot answer');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c002',TRUE)='pending_approval',
  'the invitee accepting moves it to pending_approval (gate is on)');
SELECT ok(refused($x$ SELECT respond_to_callout('00000000-0000-0000-0000-00000000c002',TRUE) $x$),
  'answering twice is refused');

\echo '--- approving ---'
SET test.uid = '00000000-0000-0000-0000-0000000000b1';
SELECT ok(refused($x$ SELECT approve_callout('00000000-0000-0000-0000-00000000c002',TRUE) $x$),
  'the CHALLENGER cannot approve their own call-out');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok(refused($x$ SELECT approve_callout('00000000-0000-0000-0000-00000000c002',TRUE) $x$),
  'the invitee cannot approve it either');
SET test.uid = '00000000-0000-0000-0000-0000000000a1';
SELECT ok(approve_callout('00000000-0000-0000-0000-00000000c002',TRUE)='active', 'an admin CAN approve it');
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c002')=1,
  'once ACTIVE the bystander sees it — everyone can watch a running call-out');

\echo '--- a decline is quiet ---'
SET test.uid = '00000000-0000-0000-0000-0000000000b1';
INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state,callout_invites,callout_rule)
VALUES ('00000000-0000-0000-0000-00000000c006','Team 3v3','deals','squads','2027-01-01','2027-01-31',
        'callout','00000000-0000-0000-0000-0000000000b1','pending_accept',
        '["00000000-0000-0000-0000-0000000000b2"]'::jsonb,'all');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c006',FALSE)='declined',
  'a TEAM call-out needs everyone, so one decline kills it');
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c006')=0,
  'DECLINING IS QUIET — a bystander never sees the refused call-out');
SET test.uid = '00000000-0000-0000-0000-0000000000b1';
SELECT ok((SELECT count(*) FROM competitions WHERE id='00000000-0000-0000-0000-00000000c006')=1,
  'only the challenger (and the invitee and admins) see the decline');

\echo '--- PARITY with utils/callout.js nextCalloutState ---'
-- The JS mirror in `nextCalloutState` exists only because DEMO MODE has no
-- database. These pin the branches it claims, so the two copies of the rule
-- are provably in step — the same arrangement as dealManagerId/schDealManager_.
-- CHANGE ONE AND CHANGE THE OTHER.

-- A TEAM call-out of two: the first yes is NOT enough.
SET test.uid = '00000000-0000-0000-0000-0000000000b1';
INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state,callout_invites,callout_rule)
VALUES ('00000000-0000-0000-0000-00000000c008','Team of two','deals','squads','2027-01-01','2027-01-31',
        'callout','00000000-0000-0000-0000-0000000000b1','pending_accept',
        '["00000000-0000-0000-0000-0000000000b2","00000000-0000-0000-0000-0000000000b3"]'::jsonb,'all');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c008',TRUE)='pending_accept',
  'parity: rule=all, one of two in — still waiting');
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c008',TRUE)='pending_approval',
  'parity: rule=all, everyone in — goes to the admin');

-- A FREE-FOR-ALL of three: a decline is one fewer player, not the end.
SET test.uid = '00000000-0000-0000-0000-0000000000b1';
INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state,callout_invites,callout_rule)
VALUES ('00000000-0000-0000-0000-00000000c009','Free for all','revenue','individual','2027-01-01','2027-01-31',
        'callout','00000000-0000-0000-0000-0000000000b1','pending_accept',
        '["00000000-0000-0000-0000-0000000000b2","00000000-0000-0000-0000-0000000000b3","00000000-0000-0000-0000-0000000000a1"]'::jsonb,'any2');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c009',FALSE)='pending_accept',
  'parity: rule=any2, a decline just means fewer players');
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c009',TRUE)='pending_accept',
  'parity: rule=any2, still waiting on the last answer');
SET test.uid = '00000000-0000-0000-0000-0000000000a1';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c009',FALSE)='pending_approval',
  'parity: rule=any2, one yes plus the challenger IS a contest');

-- ...but if everyone invited says no there is nothing to run.
SET test.uid = '00000000-0000-0000-0000-0000000000b1';
INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state,callout_invites,callout_rule)
VALUES ('00000000-0000-0000-0000-00000000c00a','Nobody in','revenue','individual','2027-01-01','2027-01-31',
        'callout','00000000-0000-0000-0000-0000000000b1','pending_accept',
        '["00000000-0000-0000-0000-0000000000b2","00000000-0000-0000-0000-0000000000b3"]'::jsonb,'any2');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT respond_to_callout('00000000-0000-0000-0000-00000000c00a',FALSE);
SET test.uid = '00000000-0000-0000-0000-0000000000b3';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c00a',FALSE)='declined',
  'parity: rule=any2, everyone said no — declined');

\echo '--- the approval gate is a SETTING ---'
RESET ROLE;
UPDATE app_settings SET value='false'::jsonb WHERE key='callout_requires_approval';
SET ROLE authenticated; SET test.uid = '00000000-0000-0000-0000-0000000000b1';
INSERT INTO competitions (id,name,metric,type,start_date,end_date,kind,created_by,callout_state,callout_invites,callout_rule)
VALUES ('00000000-0000-0000-0000-00000000c007','No gate','revenue','matchup','2027-01-01','2027-01-31',
        'callout','00000000-0000-0000-0000-0000000000b1','pending_accept',
        '["00000000-0000-0000-0000-0000000000b2"]'::jsonb,'all');
SET test.uid = '00000000-0000-0000-0000-0000000000b2';
SELECT ok(respond_to_callout('00000000-0000-0000-0000-00000000c007',TRUE)='active',
  'with the gate OFF an accepted call-out goes straight to active');
RESET ROLE;
UPDATE app_settings SET value='true'::jsonb WHERE key='callout_requires_approval';

\echo '--- existing contests are untouched ---'
SET ROLE authenticated; SET test.uid = '00000000-0000-0000-0000-0000000000a1';
SELECT ok((SELECT kind FROM competitions WHERE id='00000000-0000-0000-0000-00000000c001')='admin'
      AND (SELECT callout_state FROM competitions WHERE id='00000000-0000-0000-0000-00000000c001')='active'
      AND (SELECT prizes FROM competitions WHERE id='00000000-0000-0000-0000-00000000c001')='[]'::jsonb
      AND (SELECT exclusions FROM competitions WHERE id='00000000-0000-0000-0000-00000000c001')='{}'::jsonb,
  'an existing contest defaults to admin/active with empty prizes and exclusions');
SELECT ok(NOT refused($x$ UPDATE competitions SET prizes='[{"place":1,"prize":"Steak"}]'::jsonb
          WHERE id='00000000-0000-0000-0000-00000000c001' $x$),
  'an admin can still write every contest column');
RESET ROLE;

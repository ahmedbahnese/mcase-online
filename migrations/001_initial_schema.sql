-- NOTE (audit 2026-11-30, H7): the AUTHORITATIVE schema is
-- supabase/migrations/0000_premium_phalanx.sql (+ 0001/0002) and the
-- Drizzle schema in lib/db/src/schema/. This legacy migrations/ folder is
-- kept for history; do not treat it as the source of truth for new setups.
-- ============================================================
-- Migration 001 — Initial Schema
-- BSCH — نظام إدارة الحالات الطبية
-- Applied: initial setup
-- ============================================================

-- ─── Enums ────────────────────────────────────────────────────────────────────

DO $$ BEGIN
  CREATE TYPE department_type AS ENUM (
    'intensive_care_high','intensive_care_medium','picu',
    'incubator_a','incubator_b','incubator_c'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE case_type AS ENUM (
    'intensive_care_high','intensive_care_medium','picu','incubator'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE artificial_respiration AS ENUM (
    'high_frequency','vent','cpap','hfnc','standby','box','no'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE case_status AS ENUM ('active','recovering','discharged','critical');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE discharge_reason AS ENUM ('improved','request','transferred','death');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE waiting_care_type AS ENUM (
    'intensive_care_high','intensive_care_medium','picu','incubator'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE waiting_respiration AS ENUM (
    'high_frequency','vent','cpap','hfnc','standby','box','no'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE waiting_section AS ENUM ('servo','reception');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE waiting_status AS ENUM ('waiting','admitted','cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── Tables ───────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS departments (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  code            TEXT NOT NULL UNIQUE,
  description     TEXT,
  capacity        INTEGER NOT NULL DEFAULT 10,
  department_type department_type NOT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS medical_cases (
  id                     SERIAL PRIMARY KEY,
  patient_name           TEXT NOT NULL,
  department_id          INTEGER NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  age                    TEXT,
  diagnosis              TEXT,
  symptoms               TEXT,
  treatment              TEXT,
  notes                  TEXT,
  parent_name            TEXT,
  parent_phone           TEXT,
  national_id            TEXT,
  file_number            TEXT,
  case_type              case_type NOT NULL DEFAULT 'intensive_care_high',
  artificial_respiration artificial_respiration NOT NULL DEFAULT 'no',
  status                 case_status NOT NULL DEFAULT 'active',
  mobe                   TEXT,
  ventilation_start_date TIMESTAMP,
  ventilation_end_date   TIMESTAMP,
  discharge_reason       discharge_reason,
  admission_date         TIMESTAMP NOT NULL DEFAULT NOW(),
  discharge_date         TIMESTAMP,
  created_at             TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiting_cases (
  id                    SERIAL PRIMARY KEY,
  patient_name          TEXT NOT NULL,
  age                   TEXT,
  diagnosis             TEXT,
  parent_phone          TEXT,
  national_id           TEXT,
  care_type             waiting_care_type NOT NULL,
  central_room_required BOOLEAN NOT NULL DEFAULT FALSE,
  central_room_code     TEXT,
  artificial_respiration waiting_respiration NOT NULL DEFAULT 'no',
  section               waiting_section NOT NULL DEFAULT 'reception',
  status                waiting_status NOT NULL DEFAULT 'waiting',
  created_at            TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settings (
  id         SERIAL PRIMARY KEY,
  key        TEXT NOT NULL UNIQUE,
  value      TEXT,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id           SERIAL PRIMARY KEY,
  action       TEXT NOT NULL,
  entity_type  TEXT NOT NULL,
  entity_id    INTEGER,
  entity_name  TEXT,
  details      TEXT,
  performed_by TEXT DEFAULT 'المستخدم',
  created_at   TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS incident_reports (
  id                       SERIAL PRIMARY KEY,
  incident_type            TEXT NOT NULL,
  incident_location        TEXT NOT NULL,
  report_date              TIMESTAMP NOT NULL,
  report_day               TEXT,
  report_time              TEXT,
  total_injured            INTEGER NOT NULL DEFAULT 0,
  total_deaths             INTEGER NOT NULL DEFAULT 0,
  hospitals_transferred_to TEXT,
  cases_json               TEXT NOT NULL DEFAULT '[]',
  created_at               TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS backups (
  id           SERIAL PRIMARY KEY,
  backup_name  TEXT NOT NULL,
  backup_data  TEXT NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMP NOT NULL DEFAULT NOW()
);

-- ─── Indexes ──────────────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_medical_cases_dept     ON medical_cases(department_id);
CREATE INDEX IF NOT EXISTS idx_medical_cases_status   ON medical_cases(status);
CREATE INDEX IF NOT EXISTS idx_medical_cases_admitted ON medical_cases(admission_date DESC);
CREATE INDEX IF NOT EXISTS idx_medical_cases_resp     ON medical_cases(artificial_respiration);
CREATE INDEX IF NOT EXISTS idx_waiting_cases_status   ON waiting_cases(status);
CREATE INDEX IF NOT EXISTS idx_waiting_cases_section  ON waiting_cases(section);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created     ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_settings_key           ON settings(key);

-- ─── Seed data ────────────────────────────────────────────────────────────────

INSERT INTO departments (name, code, description, capacity, department_type) VALUES
  ('العناية المركزة عالية',    'ICU-HIGH', 'وحدة العناية المركزة عالية',    12, 'intensive_care_high'),
  ('العناية المركزة متوسطة',   'ICU-MED',  'وحدة العناية المركزة متوسطة',   10, 'intensive_care_medium'),
  ('العناية المركزة للأطفال',  'PICU',     'وحدة العناية المركزة للأطفال',   8, 'picu'),
  ('الحاضنات أ',               'INC-A',    'وحدة الحاضنات أ',               15, 'incubator_a'),
  ('الحاضنات ب',               'INC-B',    'وحدة الحاضنات ب',               15, 'incubator_b'),
  ('الحاضنات ج',               'INC-C',    'وحدة الحاضنات ج',               15, 'incubator_c')
ON CONFLICT (code) DO NOTHING;

INSERT INTO settings (key, value) VALUES
  ('hospital_name',       'مجمع بن صالح الصحي'),
  ('hospital_logo',       NULL),
  ('login_password',      'bsch2024'),
  ('shift_morning_start', '07:00'),
  ('shift_morning_end',   '14:00'),
  ('shift_evening_start', '14:00'),
  ('shift_evening_end',   '21:00'),
  ('shift_night_start',   '21:00'),
  ('shift_night_end',     '07:00')
ON CONFLICT (key) DO NOTHING;

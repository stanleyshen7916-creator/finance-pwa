-- 記帳軟體 019：照片辨識逾時重試次數（2026-12-03，Stanley：逾時自動放回待辨識，連續 3 次才標失敗）。
-- n8n WF-FIN-1 在 Ollama 逾時／連不上時把 retries 加 1 並放回 pending；達 3 次才標 failed。
-- 還原：alter table ledger.statement_uploads drop column retries;
alter table ledger.statement_uploads add column if not exists retries int not null default 0 check (retries >= 0);

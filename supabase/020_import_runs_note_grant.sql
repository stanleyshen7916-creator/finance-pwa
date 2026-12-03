-- 記帳軟體 020：自動對帳備註的權限（2026-12-03）。
-- WF-FIN-1 用 service_role 把對帳結果寫進 import_runs.note；原本 service_role 對這張表沒有權限，寫入被拒（流程設為失敗不中斷，所以備註一直是空的）。只給 note 欄位的 UPDATE。
-- 還原：revoke update (note) on ledger.import_runs from service_role; revoke select on ledger.import_runs from service_role;
grant select on ledger.import_runs to service_role;
grant update (note) on ledger.import_runs to service_role;

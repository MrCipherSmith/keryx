// Frozen dump of a Hub database produced by the code of commit aedb4fb5e7c54021d2c1a9646fb4bece37976ca4
// (branch docs/hub-session-sync, the base of the session-sync flow), BEFORE any session-sync table existed.
// Produced by running that commit's createHubApplication with per-person sign-in: a person signed in, created a
// project, imported one document and stored a preference; the store was then closed and reopened by the same code
// (a fixed point: nothing changed) and dumped. Identities are placeholders and no sign-in credential or
// personal token is in the dump. The one secret-shaped row, `cursor-secret` in hub_work_settings, is a random value the
// store generated for that throwaway database; it protected nothing and is kept only because the dump is frozen.
// Never update this file: it is the proof that opening an old database with newer code changes nothing it held.
export type FrozenValue = null | number | string | { $blob: string };
export type FrozenSchemaEntry = { type: string; name: string; sql: string };
export type FrozenTable = { columns: string[]; rows: FrozenValue[][] };
export const PRE_SESSION_SYNC_SCHEMA: FrozenSchemaEntry[] = [
  {"type":"table","name":"hub_state","sql":"CREATE TABLE hub_state (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)"},
  {"type":"table","name":"remote_schema_version","sql":"CREATE TABLE remote_schema_version(version INTEGER NOT NULL)"},
  {"type":"table","name":"remote_project_ref","sql":"CREATE TABLE \"remote_project_ref\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)))"},
  {"type":"index","name":"remote_project_ref_project","sql":"CREATE INDEX remote_project_ref_project ON remote_project_ref(projectId,id)"},
  {"type":"index","name":"remote_project_ref_machine","sql":"CREATE INDEX remote_project_ref_machine ON remote_project_ref(machineId,seq)"},
  {"type":"index","name":"remote_project_ref_session","sql":"CREATE INDEX remote_project_ref_session ON remote_project_ref(sessionId,seq)"},
  {"type":"index","name":"remote_project_ref_run","sql":"CREATE INDEX remote_project_ref_run ON remote_project_ref(runId,seq)"},
  {"type":"table","name":"remote_machine","sql":"CREATE TABLE \"remote_machine\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_machine_project","sql":"CREATE INDEX remote_machine_project ON remote_machine(projectId,id)"},
  {"type":"index","name":"remote_machine_machine","sql":"CREATE INDEX remote_machine_machine ON remote_machine(machineId,seq)"},
  {"type":"index","name":"remote_machine_session","sql":"CREATE INDEX remote_machine_session ON remote_machine(sessionId,seq)"},
  {"type":"index","name":"remote_machine_run","sql":"CREATE INDEX remote_machine_run ON remote_machine(runId,seq)"},
  {"type":"table","name":"remote_pairing","sql":"CREATE TABLE \"remote_pairing\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_pairing_project","sql":"CREATE INDEX remote_pairing_project ON remote_pairing(projectId,id)"},
  {"type":"index","name":"remote_pairing_machine","sql":"CREATE INDEX remote_pairing_machine ON remote_pairing(machineId,seq)"},
  {"type":"index","name":"remote_pairing_session","sql":"CREATE INDEX remote_pairing_session ON remote_pairing(sessionId,seq)"},
  {"type":"index","name":"remote_pairing_run","sql":"CREATE INDEX remote_pairing_run ON remote_pairing(runId,seq)"},
  {"type":"table","name":"remote_inventory","sql":"CREATE TABLE \"remote_inventory\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_inventory_project","sql":"CREATE INDEX remote_inventory_project ON remote_inventory(projectId,id)"},
  {"type":"index","name":"remote_inventory_machine","sql":"CREATE INDEX remote_inventory_machine ON remote_inventory(machineId,seq)"},
  {"type":"index","name":"remote_inventory_session","sql":"CREATE INDEX remote_inventory_session ON remote_inventory(sessionId,seq)"},
  {"type":"index","name":"remote_inventory_run","sql":"CREATE INDEX remote_inventory_run ON remote_inventory(runId,seq)"},
  {"type":"table","name":"remote_capability_page","sql":"CREATE TABLE \"remote_capability_page\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_capability_page_project","sql":"CREATE INDEX remote_capability_page_project ON remote_capability_page(projectId,id)"},
  {"type":"index","name":"remote_capability_page_machine","sql":"CREATE INDEX remote_capability_page_machine ON remote_capability_page(machineId,seq)"},
  {"type":"index","name":"remote_capability_page_session","sql":"CREATE INDEX remote_capability_page_session ON remote_capability_page(sessionId,seq)"},
  {"type":"index","name":"remote_capability_page_run","sql":"CREATE INDEX remote_capability_page_run ON remote_capability_page(runId,seq)"},
  {"type":"table","name":"remote_projection","sql":"CREATE TABLE \"remote_projection\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_projection_project","sql":"CREATE INDEX remote_projection_project ON remote_projection(projectId,id)"},
  {"type":"index","name":"remote_projection_machine","sql":"CREATE INDEX remote_projection_machine ON remote_projection(machineId,seq)"},
  {"type":"index","name":"remote_projection_session","sql":"CREATE INDEX remote_projection_session ON remote_projection(sessionId,seq)"},
  {"type":"index","name":"remote_projection_run","sql":"CREATE INDEX remote_projection_run ON remote_projection(runId,seq)"},
  {"type":"table","name":"remote_session","sql":"CREATE TABLE \"remote_session\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_session_project","sql":"CREATE INDEX remote_session_project ON remote_session(projectId,id)"},
  {"type":"index","name":"remote_session_machine","sql":"CREATE INDEX remote_session_machine ON remote_session(machineId,seq)"},
  {"type":"index","name":"remote_session_session","sql":"CREATE INDEX remote_session_session ON remote_session(sessionId,seq)"},
  {"type":"index","name":"remote_session_run","sql":"CREATE INDEX remote_session_run ON remote_session(runId,seq)"},
  {"type":"table","name":"remote_operation","sql":"CREATE TABLE \"remote_operation\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_operation_project","sql":"CREATE INDEX remote_operation_project ON remote_operation(projectId,id)"},
  {"type":"index","name":"remote_operation_machine","sql":"CREATE INDEX remote_operation_machine ON remote_operation(machineId,seq)"},
  {"type":"index","name":"remote_operation_session","sql":"CREATE INDEX remote_operation_session ON remote_operation(sessionId,seq)"},
  {"type":"index","name":"remote_operation_run","sql":"CREATE INDEX remote_operation_run ON remote_operation(runId,seq)"},
  {"type":"table","name":"remote_queue","sql":"CREATE TABLE \"remote_queue\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_queue_project","sql":"CREATE INDEX remote_queue_project ON remote_queue(projectId,id)"},
  {"type":"index","name":"remote_queue_machine","sql":"CREATE INDEX remote_queue_machine ON remote_queue(machineId,seq)"},
  {"type":"index","name":"remote_queue_session","sql":"CREATE INDEX remote_queue_session ON remote_queue(sessionId,seq)"},
  {"type":"index","name":"remote_queue_run","sql":"CREATE INDEX remote_queue_run ON remote_queue(runId,seq)"},
  {"type":"table","name":"remote_controller_release","sql":"CREATE TABLE \"remote_controller_release\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_controller_release_project","sql":"CREATE INDEX remote_controller_release_project ON remote_controller_release(projectId,id)"},
  {"type":"index","name":"remote_controller_release_machine","sql":"CREATE INDEX remote_controller_release_machine ON remote_controller_release(machineId,seq)"},
  {"type":"index","name":"remote_controller_release_session","sql":"CREATE INDEX remote_controller_release_session ON remote_controller_release(sessionId,seq)"},
  {"type":"index","name":"remote_controller_release_run","sql":"CREATE INDEX remote_controller_release_run ON remote_controller_release(runId,seq)"},
  {"type":"table","name":"remote_confirmation","sql":"CREATE TABLE \"remote_confirmation\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_confirmation_project","sql":"CREATE INDEX remote_confirmation_project ON remote_confirmation(projectId,id)"},
  {"type":"index","name":"remote_confirmation_machine","sql":"CREATE INDEX remote_confirmation_machine ON remote_confirmation(machineId,seq)"},
  {"type":"index","name":"remote_confirmation_session","sql":"CREATE INDEX remote_confirmation_session ON remote_confirmation(sessionId,seq)"},
  {"type":"index","name":"remote_confirmation_run","sql":"CREATE INDEX remote_confirmation_run ON remote_confirmation(runId,seq)"},
  {"type":"table","name":"remote_run","sql":"CREATE TABLE \"remote_run\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_run_project","sql":"CREATE INDEX remote_run_project ON remote_run(projectId,id)"},
  {"type":"index","name":"remote_run_machine","sql":"CREATE INDEX remote_run_machine ON remote_run(machineId,seq)"},
  {"type":"index","name":"remote_run_session","sql":"CREATE INDEX remote_run_session ON remote_run(sessionId,seq)"},
  {"type":"index","name":"remote_run_run","sql":"CREATE INDEX remote_run_run ON remote_run(runId,seq)"},
  {"type":"table","name":"remote_command","sql":"CREATE TABLE \"remote_command\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_command_project","sql":"CREATE INDEX remote_command_project ON remote_command(projectId,id)"},
  {"type":"index","name":"remote_command_machine","sql":"CREATE INDEX remote_command_machine ON remote_command(machineId,seq)"},
  {"type":"index","name":"remote_command_session","sql":"CREATE INDEX remote_command_session ON remote_command(sessionId,seq)"},
  {"type":"index","name":"remote_command_run","sql":"CREATE INDEX remote_command_run ON remote_command(runId,seq)"},
  {"type":"table","name":"remote_event","sql":"CREATE TABLE \"remote_event\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_event_project","sql":"CREATE INDEX remote_event_project ON remote_event(projectId,id)"},
  {"type":"index","name":"remote_event_machine","sql":"CREATE INDEX remote_event_machine ON remote_event(machineId,seq)"},
  {"type":"index","name":"remote_event_session","sql":"CREATE INDEX remote_event_session ON remote_event(sessionId,seq)"},
  {"type":"index","name":"remote_event_run","sql":"CREATE INDEX remote_event_run ON remote_event(runId,seq)"},
  {"type":"table","name":"remote_session_event","sql":"CREATE TABLE \"remote_session_event\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_session_event_project","sql":"CREATE INDEX remote_session_event_project ON remote_session_event(projectId,id)"},
  {"type":"index","name":"remote_session_event_machine","sql":"CREATE INDEX remote_session_event_machine ON remote_session_event(machineId,seq)"},
  {"type":"index","name":"remote_session_event_session","sql":"CREATE INDEX remote_session_event_session ON remote_session_event(sessionId,seq)"},
  {"type":"index","name":"remote_session_event_run","sql":"CREATE INDEX remote_session_event_run ON remote_session_event(runId,seq)"},
  {"type":"table","name":"remote_history","sql":"CREATE TABLE \"remote_history\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_history_project","sql":"CREATE INDEX remote_history_project ON remote_history(projectId,id)"},
  {"type":"index","name":"remote_history_machine","sql":"CREATE INDEX remote_history_machine ON remote_history(machineId,seq)"},
  {"type":"index","name":"remote_history_session","sql":"CREATE INDEX remote_history_session ON remote_history(sessionId,seq)"},
  {"type":"index","name":"remote_history_run","sql":"CREATE INDEX remote_history_run ON remote_history(runId,seq)"},
  {"type":"table","name":"remote_approval_projection","sql":"CREATE TABLE \"remote_approval_projection\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_approval_projection_project","sql":"CREATE INDEX remote_approval_projection_project ON remote_approval_projection(projectId,id)"},
  {"type":"index","name":"remote_approval_projection_machine","sql":"CREATE INDEX remote_approval_projection_machine ON remote_approval_projection(machineId,seq)"},
  {"type":"index","name":"remote_approval_projection_session","sql":"CREATE INDEX remote_approval_projection_session ON remote_approval_projection(sessionId,seq)"},
  {"type":"index","name":"remote_approval_projection_run","sql":"CREATE INDEX remote_approval_projection_run ON remote_approval_projection(runId,seq)"},
  {"type":"table","name":"remote_authorization_grant","sql":"CREATE TABLE \"remote_authorization_grant\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_authorization_grant_project","sql":"CREATE INDEX remote_authorization_grant_project ON remote_authorization_grant(projectId,id)"},
  {"type":"index","name":"remote_authorization_grant_machine","sql":"CREATE INDEX remote_authorization_grant_machine ON remote_authorization_grant(machineId,seq)"},
  {"type":"index","name":"remote_authorization_grant_session","sql":"CREATE INDEX remote_authorization_grant_session ON remote_authorization_grant(sessionId,seq)"},
  {"type":"index","name":"remote_authorization_grant_run","sql":"CREATE INDEX remote_authorization_grant_run ON remote_authorization_grant(runId,seq)"},
  {"type":"table","name":"remote_reconciliation","sql":"CREATE TABLE \"remote_reconciliation\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_reconciliation_project","sql":"CREATE INDEX remote_reconciliation_project ON remote_reconciliation(projectId,id)"},
  {"type":"index","name":"remote_reconciliation_machine","sql":"CREATE INDEX remote_reconciliation_machine ON remote_reconciliation(machineId,seq)"},
  {"type":"index","name":"remote_reconciliation_session","sql":"CREATE INDEX remote_reconciliation_session ON remote_reconciliation(sessionId,seq)"},
  {"type":"index","name":"remote_reconciliation_run","sql":"CREATE INDEX remote_reconciliation_run ON remote_reconciliation(runId,seq)"},
  {"type":"table","name":"remote_result_receipt","sql":"CREATE TABLE \"remote_result_receipt\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_result_receipt_project","sql":"CREATE INDEX remote_result_receipt_project ON remote_result_receipt(projectId,id)"},
  {"type":"index","name":"remote_result_receipt_machine","sql":"CREATE INDEX remote_result_receipt_machine ON remote_result_receipt(machineId,seq)"},
  {"type":"index","name":"remote_result_receipt_session","sql":"CREATE INDEX remote_result_receipt_session ON remote_result_receipt(sessionId,seq)"},
  {"type":"index","name":"remote_result_receipt_run","sql":"CREATE INDEX remote_result_receipt_run ON remote_result_receipt(runId,seq)"},
  {"type":"table","name":"remote_run_check","sql":"CREATE TABLE \"remote_run_check\" (id TEXT PRIMARY KEY, projectId TEXT, machineId TEXT, sessionId TEXT, runId TEXT, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)),FOREIGN KEY(projectId) REFERENCES remote_project_ref(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(machineId) REFERENCES remote_machine(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(sessionId) REFERENCES remote_session(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(runId) REFERENCES remote_run(id) DEFERRABLE INITIALLY DEFERRED)"},
  {"type":"index","name":"remote_run_check_project","sql":"CREATE INDEX remote_run_check_project ON remote_run_check(projectId,id)"},
  {"type":"index","name":"remote_run_check_machine","sql":"CREATE INDEX remote_run_check_machine ON remote_run_check(machineId,seq)"},
  {"type":"index","name":"remote_run_check_session","sql":"CREATE INDEX remote_run_check_session ON remote_run_check(sessionId,seq)"},
  {"type":"index","name":"remote_run_check_run","sql":"CREATE INDEX remote_run_check_run ON remote_run_check(runId,seq)"},
  {"type":"index","name":"remote_event_sequence","sql":"CREATE UNIQUE INDEX remote_event_sequence ON remote_event(runId,seq)"},
  {"type":"index","name":"remote_session_event_sequence","sql":"CREATE UNIQUE INDEX remote_session_event_sequence ON remote_session_event(sessionId,seq)"},
  {"type":"index","name":"remote_command_sequence","sql":"CREATE UNIQUE INDEX remote_command_sequence ON remote_command(machineId,seq)"},
  {"type":"table","name":"hub_work_git_observations","sql":"CREATE TABLE hub_work_git_observations(project_id TEXT NOT NULL,subject_id TEXT NOT NULL,id TEXT NOT NULL,generation INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,id))"},
  {"type":"index","name":"hub_work_git_subject","sql":"CREATE INDEX hub_work_git_subject ON hub_work_git_observations(project_id,subject_id,generation)"},
  {"type":"table","name":"hub_work_observation_generations","sql":"CREATE TABLE hub_work_observation_generations(project_id TEXT NOT NULL,subject_id TEXT NOT NULL,generation INTEGER NOT NULL,PRIMARY KEY(project_id,subject_id))"},
  {"type":"table","name":"hub_work_observation_jobs","sql":"CREATE TABLE hub_work_observation_jobs(project_id TEXT NOT NULL,actor_id TEXT NOT NULL,operation_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,actor_id,operation_id))"},
  {"type":"table","name":"hub_work_execution_reservations","sql":"CREATE TABLE hub_work_execution_reservations(operation_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,attempt_id TEXT NOT NULL,run_id TEXT UNIQUE,body TEXT NOT NULL)"},
  {"type":"index","name":"hub_work_reservations_attempt","sql":"CREATE INDEX hub_work_reservations_attempt ON hub_work_execution_reservations(project_id,attempt_id)"},
  {"type":"table","name":"hub_work_conversions","sql":"CREATE TABLE hub_work_conversions(project_id TEXT NOT NULL,legacy_flow_id TEXT NOT NULL,managed_flow_id TEXT NOT NULL,PRIMARY KEY(project_id,legacy_flow_id))"},
  {"type":"index","name":"hub_work_conversion_legacy","sql":"CREATE INDEX hub_work_conversion_legacy ON hub_work_conversions(legacy_flow_id)"},
  {"type":"table","name":"hub_work_legacy_previews","sql":"CREATE TABLE hub_work_legacy_previews(project_id TEXT NOT NULL,actor_id TEXT NOT NULL,receipt_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,actor_id,receipt_id))"},
  {"type":"table","name":"hub_work_settings","sql":"CREATE TABLE hub_work_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)"},
  {"type":"table","name":"hub_work_records","sql":"CREATE TABLE hub_work_records(project_id TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,id))"},
  {"type":"table","name":"hub_work_events","sql":"CREATE TABLE hub_work_events(project_id TEXT NOT NULL,sequence INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,sequence))"},
  {"type":"table","name":"hub_work_operations","sql":"CREATE TABLE hub_work_operations(project_id TEXT NOT NULL,actor_id TEXT NOT NULL,operation_id TEXT NOT NULL,state_key TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,actor_id,operation_id))"},
  {"type":"table","name":"hub_work_documents","sql":"CREATE TABLE hub_work_documents(project_id TEXT NOT NULL,document_id TEXT NOT NULL,version INTEGER NOT NULL,content_digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_id,document_id,version))"},
  {"type":"table","name":"hub_work_outbox","sql":"CREATE TABLE hub_work_outbox(project_id TEXT NOT NULL,sequence INTEGER NOT NULL,body TEXT NOT NULL,delivered_at TEXT,PRIMARY KEY(project_id,sequence))"},
  {"type":"table","name":"hub_work_cursors","sql":"CREATE TABLE hub_work_cursors(project_id TEXT PRIMARY KEY,sequence INTEGER NOT NULL,pruned_through INTEGER NOT NULL)"},
  {"type":"index","name":"hub_work_record_kind","sql":"CREATE INDEX hub_work_record_kind ON hub_work_records(project_id,json_extract(body,'$.kind'))"},
  {"type":"index","name":"hub_work_record_flowId","sql":"CREATE INDEX hub_work_record_flowId ON hub_work_records(project_id,json_extract(body,'$.flowId'))"},
  {"type":"index","name":"hub_work_record_intentId","sql":"CREATE INDEX hub_work_record_intentId ON hub_work_records(project_id,json_extract(body,'$.intentId'))"},
  {"type":"index","name":"hub_work_record_attemptId","sql":"CREATE INDEX hub_work_record_attemptId ON hub_work_records(project_id,json_extract(body,'$.attemptId'))"},
  {"type":"index","name":"hub_work_record_subjectId","sql":"CREATE INDEX hub_work_record_subjectId ON hub_work_records(project_id,json_extract(body,'$.subjectId'))"},
  {"type":"index","name":"hub_work_record_targetId","sql":"CREATE INDEX hub_work_record_targetId ON hub_work_records(project_id,json_extract(body,'$.targetId'))"},
  {"type":"index","name":"hub_work_record_runId","sql":"CREATE INDEX hub_work_record_runId ON hub_work_records(project_id,json_extract(body,'$.runId'))"},
  {"type":"index","name":"hub_work_decision_target","sql":"CREATE INDEX hub_work_decision_target ON hub_work_records(project_id,json_extract(body,'$.targetId'),json_extract(body,'$.targetType'),json_extract(body,'$.kind'))"},
  {"type":"index","name":"hub_work_record_state","sql":"CREATE INDEX hub_work_record_state ON hub_work_records(project_id,json_extract(body,'$.kind'),json_extract(body,'$.state'))"},
  {"type":"index","name":"hub_work_revision_flow","sql":"CREATE INDEX hub_work_revision_flow ON hub_work_records(project_id,json_extract(body,'$.kind'),json_extract(body,'$.flowId'),json_extract(body,'$.revision'))"},
  {"type":"index","name":"hub_work_revision_intent","sql":"CREATE INDEX hub_work_revision_intent ON hub_work_records(project_id,json_extract(body,'$.kind'),json_extract(body,'$.intentId'),json_extract(body,'$.revision'))"},
  {"type":"table","name":"hub_work_usage","sql":"CREATE TABLE hub_work_usage(project_id TEXT PRIMARY KEY,records INTEGER NOT NULL DEFAULT 0,operations INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0)"},
  {"type":"trigger","name":"hub_work_record_insert","sql":"CREATE TRIGGER hub_work_record_insert AFTER INSERT ON hub_work_records BEGIN INSERT INTO hub_work_usage(project_id,records,bytes) VALUES(new.project_id,1,length(CAST(new.body AS BLOB))) ON CONFLICT(project_id) DO UPDATE SET records=records+1,bytes=bytes+length(CAST(new.body AS BLOB)); END"},
  {"type":"trigger","name":"hub_work_record_update","sql":"CREATE TRIGGER hub_work_record_update AFTER UPDATE ON hub_work_records BEGIN UPDATE hub_work_usage SET bytes=bytes+length(CAST(new.body AS BLOB))-length(CAST(old.body AS BLOB)) WHERE project_id=new.project_id; END"},
  {"type":"trigger","name":"hub_work_operation_insert","sql":"CREATE TRIGGER hub_work_operation_insert AFTER INSERT ON hub_work_operations BEGIN INSERT INTO hub_work_usage(project_id,operations,bytes) VALUES(new.project_id,1,length(CAST(new.body AS BLOB))) ON CONFLICT(project_id) DO UPDATE SET operations=operations+1,bytes=bytes+length(CAST(new.body AS BLOB)); END"},
  {"type":"table","name":"hub_work_first_approval","sql":"CREATE TABLE hub_work_first_approval(project_id TEXT NOT NULL,flow_id TEXT NOT NULL,decision_id TEXT NOT NULL,PRIMARY KEY(project_id,flow_id))"},
  {"type":"table","name":"hub_work_pending_amendment","sql":"CREATE TABLE hub_work_pending_amendment(project_id TEXT NOT NULL,flow_id TEXT NOT NULL,amendment_id TEXT NOT NULL,PRIMARY KEY(project_id,amendment_id))"},
  {"type":"index","name":"hub_work_pending_flow","sql":"CREATE INDEX hub_work_pending_flow ON hub_work_pending_amendment(project_id,flow_id)"},
  {"type":"trigger","name":"hub_work_approval_projection","sql":"CREATE TRIGGER hub_work_approval_projection AFTER INSERT ON hub_work_records WHEN json_extract(new.body,'$.kind')='decision' AND json_extract(new.body,'$.decision')='approve' AND json_extract(new.body,'$.targetType')='flow-revision' BEGIN INSERT OR IGNORE INTO hub_work_first_approval SELECT new.project_id,json_extract(body,'$.flowId'),new.id FROM hub_work_records WHERE project_id=new.project_id AND id=json_extract(new.body,'$.targetId'); END"},
  {"type":"trigger","name":"hub_work_amendment_projection","sql":"CREATE TRIGGER hub_work_amendment_projection AFTER INSERT ON hub_work_records WHEN json_extract(new.body,'$.kind')='amendment' BEGIN INSERT INTO hub_work_pending_amendment VALUES(new.project_id,json_extract(new.body,'$.flowId'),new.id); END"},
  {"type":"trigger","name":"hub_work_amendment_resolved","sql":"CREATE TRIGGER hub_work_amendment_resolved AFTER INSERT ON hub_work_records WHEN json_extract(new.body,'$.kind')='decision' AND json_extract(new.body,'$.targetType')='amendment' AND json_extract(new.body,'$.decision') IN ('approve','withdraw') BEGIN DELETE FROM hub_work_pending_amendment WHERE project_id=new.project_id AND amendment_id=json_extract(new.body,'$.targetId'); END"},
  {"type":"table","name":"hub_work_incidents","sql":"CREATE TABLE hub_work_incidents(project_id TEXT NOT NULL,evidence_id TEXT NOT NULL,intent_id TEXT NOT NULL,attempt_id TEXT NOT NULL,flow_id TEXT NOT NULL,PRIMARY KEY(project_id,evidence_id))"},
  {"type":"index","name":"hub_work_incident_flow","sql":"CREATE INDEX hub_work_incident_flow ON hub_work_incidents(project_id,flow_id)"},
  {"type":"index","name":"hub_work_incident_intent","sql":"CREATE INDEX hub_work_incident_intent ON hub_work_incidents(project_id,intent_id)"},
  {"type":"index","name":"hub_work_incident_attempt","sql":"CREATE INDEX hub_work_incident_attempt ON hub_work_incidents(project_id,attempt_id)"},
  {"type":"trigger","name":"hub_work_incident_evidence","sql":"CREATE TRIGGER hub_work_incident_evidence AFTER INSERT ON hub_work_records WHEN json_extract(new.body,'$.kind')='evidence' AND json_extract(new.body,'$.result')<>'pass' BEGIN INSERT OR IGNORE INTO hub_work_incidents SELECT e.project_id,e.id,i.id,a.id,json_extract(a.body,'$.flowId') FROM hub_work_records e JOIN hub_work_records a ON a.project_id=e.project_id AND a.id=json_extract(e.body,'$.attemptId') JOIN hub_work_records i ON i.project_id=a.project_id AND i.id=json_extract(a.body,'$.intentId') WHERE json_extract(e.body,'$.kind')='evidence' AND json_extract(e.body,'$.result')<>'pass' AND EXISTS(SELECT 1 FROM hub_work_records s WHERE s.project_id=e.project_id AND json_extract(s.body,'$.kind')='submission' AND json_extract(s.body,'$.attemptId')=a.id AND json_extract(s.body,'$.subjectId')=json_extract(e.body,'$.subjectId') AND json_extract(s.body,'$.subjectDigest')=json_extract(e.body,'$.subjectDigest') AND NOT EXISTS(SELECT 1 FROM json_each(s.body,'$.evidenceIds') WHERE value=e.id) AND EXISTS(SELECT 1 FROM hub_work_records d WHERE d.project_id=e.project_id AND json_extract(d.body,'$.kind')='decision' AND json_extract(d.body,'$.targetType')='intent-review' AND json_extract(d.body,'$.targetId')=i.id AND json_extract(d.body,'$.targetDigest')=json_extract(s.body,'$.contentDigest') AND json_extract(d.body,'$.decision')='accept') AND NOT EXISTS(SELECT 1 FROM hub_work_records replacement JOIN hub_work_records selected ON selected.project_id=replacement.project_id AND selected.id=json_extract(i.body,'$.selectedSubmissionId') WHERE replacement.project_id=e.project_id AND replacement.id=json_extract(i.body,'$.acceptanceDecisionId') AND json_extract(replacement.body,'$.decision')='accept' AND json_extract(replacement.body,'$.targetDigest')=json_extract(selected.body,'$.contentDigest') AND selected.id<>s.id)) AND e.project_id=new.project_id AND e.id=new.id; END"},
  {"type":"trigger","name":"hub_work_incident_replaced","sql":"CREATE TRIGGER hub_work_incident_replaced AFTER INSERT ON hub_work_records WHEN json_extract(new.body,'$.kind')='decision' AND json_extract(new.body,'$.targetType')='intent-review' AND json_extract(new.body,'$.decision')='accept' BEGIN DELETE FROM hub_work_incidents WHERE project_id=new.project_id AND intent_id=json_extract(new.body,'$.targetId') AND NOT EXISTS(SELECT e.project_id,e.id,i.id,a.id,json_extract(a.body,'$.flowId') FROM hub_work_records e JOIN hub_work_records a ON a.project_id=e.project_id AND a.id=json_extract(e.body,'$.attemptId') JOIN hub_work_records i ON i.project_id=a.project_id AND i.id=json_extract(a.body,'$.intentId') WHERE json_extract(e.body,'$.kind')='evidence' AND json_extract(e.body,'$.result')<>'pass' AND EXISTS(SELECT 1 FROM hub_work_records s WHERE s.project_id=e.project_id AND json_extract(s.body,'$.kind')='submission' AND json_extract(s.body,'$.attemptId')=a.id AND json_extract(s.body,'$.subjectId')=json_extract(e.body,'$.subjectId') AND json_extract(s.body,'$.subjectDigest')=json_extract(e.body,'$.subjectDigest') AND NOT EXISTS(SELECT 1 FROM json_each(s.body,'$.evidenceIds') WHERE value=e.id) AND EXISTS(SELECT 1 FROM hub_work_records d WHERE d.project_id=e.project_id AND json_extract(d.body,'$.kind')='decision' AND json_extract(d.body,'$.targetType')='intent-review' AND json_extract(d.body,'$.targetId')=i.id AND json_extract(d.body,'$.targetDigest')=json_extract(s.body,'$.contentDigest') AND json_extract(d.body,'$.decision')='accept') AND NOT EXISTS(SELECT 1 FROM hub_work_records replacement JOIN hub_work_records selected ON selected.project_id=replacement.project_id AND selected.id=json_extract(i.body,'$.selectedSubmissionId') WHERE replacement.project_id=e.project_id AND replacement.id=json_extract(i.body,'$.acceptanceDecisionId') AND json_extract(replacement.body,'$.decision')='accept' AND json_extract(replacement.body,'$.targetDigest')=json_extract(selected.body,'$.contentDigest') AND selected.id<>s.id)) AND e.project_id=hub_work_incidents.project_id AND e.id=hub_work_incidents.evidence_id); END"},
  {"type":"table","name":"hub_work_document_usage","sql":"CREATE TABLE hub_work_document_usage(id INTEGER PRIMARY KEY CHECK(id=1),bytes INTEGER NOT NULL,count INTEGER NOT NULL)"},
  {"type":"trigger","name":"hub_work_document_insert","sql":"CREATE TRIGGER hub_work_document_insert AFTER INSERT ON hub_work_documents BEGIN UPDATE hub_work_document_usage SET bytes=bytes+length(CAST(new.body AS BLOB)),count=count+1 WHERE id=1; END"},
  {"type":"table","name":"hub_legacy_records","sql":"CREATE TABLE hub_legacy_records(kind TEXT NOT NULL,id TEXT NOT NULL,project_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(kind,id))"},
  {"type":"index","name":"hub_legacy_project","sql":"CREATE INDEX hub_legacy_project ON hub_legacy_records(project_id,kind)"},
  {"type":"index","name":"hub_legacy_id","sql":"CREATE INDEX hub_legacy_id ON hub_legacy_records(project_id,id)"},
  {"type":"table","name":"hub_sessions","sql":"CREATE TABLE hub_sessions(id TEXT PRIMARY KEY,body TEXT NOT NULL)"},
  {"type":"table","name":"hub_user_preferences","sql":"CREATE TABLE hub_user_preferences (actor_id TEXT PRIMARY KEY, theme TEXT, language TEXT)"},
  {"type":"index","name":"remote_queue_managed_operation","sql":"CREATE INDEX remote_queue_managed_operation ON remote_queue(sessionId,json_extract(body,'$.item.operationId'))"},
  {"type":"index","name":"remote_queue_managed_replacement","sql":"CREATE INDEX remote_queue_managed_replacement ON remote_queue(sessionId,json_extract(body,'$.item.replacesOperationId'))"},
  {"type":"index","name":"remote_command_managed_operation","sql":"CREATE INDEX remote_command_managed_operation ON remote_command(sessionId,json_extract(body,'$.operationId'))"},
  {"type":"index","name":"remote_operation_managed_queue","sql":"CREATE INDEX remote_operation_managed_queue ON remote_operation(sessionId,json_extract(body,'$.request.queueItemId'))"},
  {"type":"index","name":"remote_operation_message_delivery","sql":"CREATE INDEX remote_operation_message_delivery ON remote_operation(\n      sessionId,projectId,json_extract(body,'$.actorId'),json_extract(body,'$.messageDelivery.submittedAt') DESC)\n      WHERE json_type(body,'$.messageDelivery')='object'"},
  {"type":"index","name":"hub_work_reservation_pending_session","sql":"CREATE INDEX hub_work_reservation_pending_session ON hub_work_execution_reservations(json_extract(body,'$.sessionId')) WHERE json_extract(body,'$.state')='reserved'"},
  {"type":"table","name":"hub_delivery_jobs","sql":"CREATE TABLE hub_delivery_jobs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL)"},
  {"type":"index","name":"hub_delivery_active","sql":"CREATE INDEX hub_delivery_active ON hub_delivery_jobs(status,project_id)"},
  {"type":"table","name":"hub_delivery_jobs_archive","sql":"CREATE TABLE hub_delivery_jobs_archive(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,body TEXT NOT NULL)"},
  {"type":"index","name":"hub_delivery_archive_project","sql":"CREATE INDEX hub_delivery_archive_project ON hub_delivery_jobs_archive(project_id,id)"},
  {"type":"table","name":"hub_revision_blobs","sql":"CREATE TABLE hub_revision_blobs(digest TEXT PRIMARY KEY,content_base64 TEXT NOT NULL)"},
  {"type":"table","name":"hub_revision_blob_usage","sql":"CREATE TABLE hub_revision_blob_usage(id INTEGER PRIMARY KEY CHECK(id=1),bytes INTEGER NOT NULL,count INTEGER NOT NULL)"},
  {"type":"trigger","name":"hub_revision_blob_insert","sql":"CREATE TRIGGER hub_revision_blob_insert AFTER INSERT ON hub_revision_blobs BEGIN UPDATE hub_revision_blob_usage SET bytes=bytes+length(new.content_base64),count=count+1 WHERE id=1; END"},
  {"type":"table","name":"hub_legacy_review_decisions","sql":"CREATE TABLE hub_legacy_review_decisions(\n      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, flow_id TEXT NOT NULL,\n      subject_revision_id TEXT NOT NULL, flow_version INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),\n      UNIQUE(project_id,flow_id,flow_version))"},
  {"type":"table","name":"hub_legacy_review_guards","sql":"CREATE TABLE hub_legacy_review_guards(project_id TEXT NOT NULL,flow_id TEXT NOT NULL,decision_id TEXT NOT NULL,flow_version INTEGER NOT NULL,PRIMARY KEY(project_id,flow_id))"},
  {"type":"index","name":"hub_legacy_review_subject","sql":"CREATE INDEX hub_legacy_review_subject ON hub_legacy_review_decisions(project_id,flow_id,subject_revision_id)"},
  {"type":"trigger","name":"hub_legacy_review_no_update","sql":"CREATE TRIGGER hub_legacy_review_no_update BEFORE UPDATE ON hub_legacy_review_decisions BEGIN SELECT RAISE(ABORT,'Immutable legacy review decision'); END"},
  {"type":"trigger","name":"hub_legacy_review_no_delete","sql":"CREATE TRIGGER hub_legacy_review_no_delete BEFORE DELETE ON hub_legacy_review_decisions BEGIN SELECT RAISE(ABORT,'Immutable legacy review decision'); END"},
];
export const PRE_SESSION_SYNC_DATA: Record<string, FrozenTable> = {
  "hub_delivery_jobs": { columns: ["id","project_id","status","body"], rows: [
  ] },
  "hub_delivery_jobs_archive": { columns: ["id","project_id","body"], rows: [
  ] },
  "hub_legacy_records": { columns: ["kind","id","project_id","body"], rows: [
    ["projects","d26ea9a8-c6e6-4ee1-a285-983329856e2c","d26ea9a8-c6e6-4ee1-a285-983329856e2c","{\"id\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"name\":\"Example project\",\"version\":2,\"lineRevisionId\":null,\"lineVersion\":0,\"contextRevision\":1}"],
    ["documents","1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5","d26ea9a8-c6e6-4ee1-a285-983329856e2c","{\"id\":\"1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5\",\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"path\":\"wiki/architecture.md\",\"kind\":\"wiki\",\"content\":\"# Architecture\\nStatus: accepted\\nLocal apps stay local.\",\"contentDigest\":\"f7b62a1c35e6edb9acbe5ea916fe30c9a99a906c902ec12c182e1123c468769b\",\"version\":1,\"approval\":\"unreviewed\",\"sourceRevision\":\"local-source-1\"}"],
  ] },
  "hub_legacy_review_decisions": { columns: ["id","project_id","flow_id","subject_revision_id","flow_version","body"], rows: [
  ] },
  "hub_legacy_review_guards": { columns: ["project_id","flow_id","decision_id","flow_version"], rows: [
  ] },
  "hub_revision_blob_usage": { columns: ["id","bytes","count"], rows: [
    [1,0,0],
  ] },
  "hub_revision_blobs": { columns: ["digest","content_base64"], rows: [
  ] },
  "hub_sessions": { columns: ["id","body"], rows: [
    ["6af0c1b41c5a80c42ff317e7f1654c2d0c8b5f513730de3d98ee2537fedb997c","{\"principal\":{\"id\":\"cloudflare:51de41ec4f0ce02382c9ec36cedc2ef04884093a783fe7737269d54172c2fc79\",\"kind\":\"human\",\"role\":\"operator\",\"email\":\"owner@example.com\",\"issuer\":\"https://team.cloudflareaccess.com\",\"subject\":\"person-1\"},\"accessIdentity\":{\"issuer\":\"https://team.cloudflareaccess.com\",\"subject\":\"person-1\",\"email\":\"owner@example.com\",\"expiresAt\":1796122800000},\"expiresAt\":1796122800000}"],
  ] },
  "hub_state": { columns: ["id","body"], rows: [
    [1,"{\"projects\":[{\"id\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"name\":\"Example project\",\"version\":2,\"lineRevisionId\":null,\"lineVersion\":0,\"contextRevision\":1}],\"documents\":[{\"id\":\"1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5\",\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"path\":\"wiki/architecture.md\",\"kind\":\"wiki\",\"content\":\"# Architecture\\nStatus: accepted\\nLocal apps stay local.\",\"contentDigest\":\"f7b62a1c35e6edb9acbe5ea916fe30c9a99a906c902ec12c182e1123c468769b\",\"version\":1,\"approval\":\"unreviewed\",\"sourceRevision\":\"local-source-1\"}],\"proposals\":[],\"flows\":[],\"evidence\":[],\"revisions\":[],\"deliveries\":[],\"events\":[{\"sequence\":1,\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"type\":\"project-created\",\"entityId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"actorId\":\"cloudflare:51de41ec4f0ce02382c9ec36cedc2ef04884093a783fe7737269d54172c2fc79\",\"actorRole\":\"operator\",\"createdAt\":\"2026-12-06T22:13:50.579Z\"},{\"sequence\":2,\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"type\":\"documents-imported\",\"entityId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"actorId\":\"agent:connector\",\"actorRole\":\"agent\",\"createdAt\":\"2026-12-06T22:13:50.580Z\"}],\"documentChanges\":[{\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"revision\":1,\"document\":{\"id\":\"1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5\",\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"path\":\"wiki/architecture.md\",\"kind\":\"wiki\",\"content\":\"# Architecture\\nStatus: accepted\\nLocal apps stay local.\",\"contentDigest\":\"f7b62a1c35e6edb9acbe5ea916fe30c9a99a906c902ec12c182e1123c468769b\",\"version\":1,\"approval\":\"unreviewed\",\"sourceRevision\":\"local-source-1\"}}],\"sessions\":{\"6af0c1b41c5a80c42ff317e7f1654c2d0c8b5f513730de3d98ee2537fedb997c\":{\"principal\":{\"id\":\"cloudflare:51de41ec4f0ce02382c9ec36cedc2ef04884093a783fe7737269d54172c2fc79\",\"kind\":\"human\",\"role\":\"operator\",\"email\":\"owner@example.com\",\"issuer\":\"https://team.cloudflareaccess.com\",\"subject\":\"person-1\"},\"accessIdentity\":{\"issuer\":\"https://team.cloudflareaccess.com\",\"subject\":\"person-1\",\"email\":\"owner@example.com\",\"expiresAt\":1796122800000},\"expiresAt\":1796122800000}},\"replays\":{\"1fefc18f80fcfe342f1ef85fce8c6e36a6551da721977905cead459d2fe08798\":{\"digest\":\"7d5a558fc9cfd7d4b127355ce9652e896103cae8f25f6d732af46de2b80912e8\",\"status\":200,\"body\":{\"id\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"name\":\"Example project\",\"version\":1,\"lineRevisionId\":null,\"lineVersion\":0,\"contextRevision\":0}},\"3b8a109439bccddd05035cc16cf313bdc96166358bb821a8b1284789452ddafb\":{\"digest\":\"a1b192823c114e88627d43f759e2a8c1c0e3dbd3956e445458461f2b17a9968d\",\"status\":200,\"body\":{\"project\":{\"id\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"name\":\"Example project\",\"version\":2,\"lineRevisionId\":null,\"lineVersion\":0,\"contextRevision\":1},\"documents\":[{\"id\":\"1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5\",\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"path\":\"wiki/architecture.md\",\"kind\":\"wiki\",\"content\":\"# Architecture\\nStatus: accepted\\nLocal apps stay local.\",\"contentDigest\":\"f7b62a1c35e6edb9acbe5ea916fe30c9a99a906c902ec12c182e1123c468769b\",\"version\":1,\"approval\":\"unreviewed\",\"sourceRevision\":\"local-source-1\"}],\"proposals\":[],\"receipt\":{\"id\":\"41a6187d-2b90-47ef-b253-beec081a7587\",\"actorId\":\"agent:connector\",\"createdAt\":\"2026-12-06T22:13:50.580Z\"}}}}}"],
  ] },
  "hub_user_preferences": { columns: ["actor_id","theme","language"], rows: [
    ["cloudflare:51de41ec4f0ce02382c9ec36cedc2ef04884093a783fe7737269d54172c2fc79","dark","en"],
  ] },
  "hub_work_conversions": { columns: ["project_id","legacy_flow_id","managed_flow_id"], rows: [
  ] },
  "hub_work_cursors": { columns: ["project_id","sequence","pruned_through"], rows: [
  ] },
  "hub_work_document_usage": { columns: ["id","bytes","count"], rows: [
    [1,362,1],
  ] },
  "hub_work_documents": { columns: ["project_id","document_id","version","content_digest","body"], rows: [
    ["d26ea9a8-c6e6-4ee1-a285-983329856e2c","1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5",1,"f7b62a1c35e6edb9acbe5ea916fe30c9a99a906c902ec12c182e1123c468769b","{\"id\":\"1e3e81d5-6d17-476b-82bf-fd9ef56e3ba5\",\"projectId\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\",\"path\":\"wiki/architecture.md\",\"kind\":\"wiki\",\"content\":\"# Architecture\\nStatus: accepted\\nLocal apps stay local.\",\"contentDigest\":\"f7b62a1c35e6edb9acbe5ea916fe30c9a99a906c902ec12c182e1123c468769b\",\"version\":1,\"approval\":\"unreviewed\",\"sourceRevision\":\"local-source-1\"}"],
  ] },
  "hub_work_events": { columns: ["project_id","sequence","body"], rows: [
  ] },
  "hub_work_execution_reservations": { columns: ["operation_id","project_id","attempt_id","run_id","body"], rows: [
  ] },
  "hub_work_first_approval": { columns: ["project_id","flow_id","decision_id"], rows: [
  ] },
  "hub_work_git_observations": { columns: ["project_id","subject_id","id","generation","body"], rows: [
  ] },
  "hub_work_incidents": { columns: ["project_id","evidence_id","intent_id","attempt_id","flow_id"], rows: [
  ] },
  "hub_work_legacy_previews": { columns: ["project_id","actor_id","receipt_id","body"], rows: [
  ] },
  "hub_work_observation_generations": { columns: ["project_id","subject_id","generation"], rows: [
  ] },
  "hub_work_observation_jobs": { columns: ["project_id","actor_id","operation_id","body"], rows: [
  ] },
  "hub_work_operations": { columns: ["project_id","actor_id","operation_id","state_key","body"], rows: [
  ] },
  "hub_work_outbox": { columns: ["project_id","sequence","body","delivered_at"], rows: [
  ] },
  "hub_work_pending_amendment": { columns: ["project_id","flow_id","amendment_id"], rows: [
  ] },
  "hub_work_records": { columns: ["project_id","id","body"], rows: [
  ] },
  "hub_work_settings": { columns: ["key","value"], rows: [
    ["incidents-projection-v1","1"],
    ["legacy-artifacts-v1","1"],
    ["cursor-secret","R8Pc6egfo2TeoOCPYx_IspxvFKR77nES9xBWA66-c-0"],
    ["legacy-projection-digest","b0d51441c53e5ad8690cafb5cbd7b094a6afe0a3e288561a22c1957f6de38615"],
  ] },
  "hub_work_usage": { columns: ["project_id","records","operations","bytes"], rows: [
  ] },
  "remote_approval_projection": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_authorization_grant": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_capability_page": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_command": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_confirmation": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_controller_release": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_event": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_history": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_inventory": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_machine": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_operation": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_pairing": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_project_ref": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
    ["d26ea9a8-c6e6-4ee1-a285-983329856e2c",null,null,null,null,null,"{\"id\":\"d26ea9a8-c6e6-4ee1-a285-983329856e2c\"}"],
  ] },
  "remote_projection": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_queue": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_reconciliation": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_result_receipt": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_run": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_run_check": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_schema_version": { columns: ["version"], rows: [
    [5],
  ] },
  "remote_session": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
  "remote_session_event": { columns: ["id","projectId","machineId","sessionId","runId","seq","body"], rows: [
  ] },
};

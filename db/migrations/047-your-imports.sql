-- When you imported a job yourself (the extension, or Import a job). The place rule never hides one of these: on
-- of 9 imports were in neither To decide nor Pipeline ("DAYTONA IMC", "Remote CA - R1"). Set by the worker.
ALTER TABLE jobs ADD COLUMN yours_at INTEGER;
UPDATE jobs SET yours_at=x.at FROM (SELECT e.value AS id, max(t.created_at) AS at FROM tasks t, json_each(t.payload_json,'$.jobIds') e
  WHERE t.kind='import' AND t.entity_id='manual' AND t.state='succeeded'
    AND t.input_key NOT LIKE 'post:%' AND t.input_key NOT LIKE 'tsenta:%' AND t.input_key NOT LIKE 'ledger:%' GROUP BY e.value) x WHERE x.id=jobs.id;

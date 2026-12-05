-- The scenario generator may read and modify the synthetic application data.
GRANT USAGE ON SCHEMA shop, lemondba_demo_meta TO lemondba_workload;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA shop TO lemondba_workload;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA shop TO lemondba_workload;
GRANT SELECT ON lemondba_demo_meta.marker TO lemondba_workload;

-- The monitoring role gets nothing here on purpose: it cannot read application rows.
REVOKE ALL ON SCHEMA shop FROM lemondba_monitor;

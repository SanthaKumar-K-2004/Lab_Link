-- ==============================================================================
-- Migration: 20261130100000_realtime_and_performance.sql
-- Description:
-- 1. Ensure core workflow tables are added to supabase_realtime publication
-- 2. Add performance indexes for borrow/return/dashboard queries
-- ==============================================================================

DO $$
DECLARE
  t TEXT;
  tables_to_publish TEXT[] := ARRAY[
    'borrow_requests',
    'return_requests',
    'issued_items',
    'items',
    'notifications',
    'borrow_messages',
    'maintenance_records',
    'damage_reports'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY tables_to_publish LOOP
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = t
      ) AND NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END $$;

-- Indexes for faster borrow/return/analytics queries
CREATE INDEX IF NOT EXISTS idx_borrow_requests_status_created
  ON public.borrow_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_borrow_requests_dept_status
  ON public.borrow_requests(item_department_id, status);

CREATE INDEX IF NOT EXISTS idx_return_requests_status_created
  ON public.return_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_issued_items_status_returned
  ON public.issued_items(status, returned_date);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON public.notifications(user_id, is_read, created_at DESC);

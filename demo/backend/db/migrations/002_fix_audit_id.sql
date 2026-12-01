-- 修正 audit_logs.id 类型：BIGSERIAL -> TEXT（与 store.addAuditLog 的 randomId('a') 对齐）
-- 幂等：通过 DO 块判断当前类型，仅不匹配时转换。
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='km_demo' AND table_name='audit_logs'
      AND column_name='id' AND data_type='bigint'
  ) THEN
    ALTER TABLE km_demo.audit_logs ALTER COLUMN id TYPE TEXT USING id::text;
  END IF;
END $$;

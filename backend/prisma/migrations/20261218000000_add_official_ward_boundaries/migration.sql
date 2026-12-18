-- Add verified KGIS boundary identifiers to wards.
-- Existing demo wards keep their ids, names, reports, users, and risk history.
ALTER TABLE "wards"
  ADD COLUMN "kgis_ward_no" INTEGER,
  ADD COLUMN "kgis_ward_code" TEXT,
  ADD COLUMN "official_name" TEXT,
  ADD COLUMN "boundary_source" TEXT,
  ADD COLUMN "is_official" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "wards_kgis_ward_no_key" ON "wards"("kgis_ward_no");
CREATE UNIQUE INDEX "wards_kgis_ward_code_key" ON "wards"("kgis_ward_code");
CREATE INDEX "wards_is_official_idx" ON "wards"("is_official");
